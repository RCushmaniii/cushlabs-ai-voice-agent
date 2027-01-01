/**
 * What happens when a caller books, cancels or leaves their details.
 *
 * Each function returns the instruction the voice assistant gets back. The rule
 * for every one of them: it may only claim what has been confirmed. Storing a
 * request, telling the business about it, and putting it on a calendar are three
 * separate facts and are reported separately.
 *
 * `ctx` is { business, callId, toolCallId, demo, startedAt }.
 */

const crypto = require("node:crypto");
const ledger = require("./ledger");
const recovery = require("./recovery");
const {
  bookAppointment,
  cancelEvent,
  findEvent,
  spokenTime,
} = require("./calendar");
const { storeLeadData } = require("./redis");
const { saveLead, saveBooking } = require("./db");
const { notifyOwner } = require("./notify");
const { reserveBooking } = require("./booking-limits");
const { isEmail, isPhone, digits, listed } = require("./businesses");

const HOUR_MS = 3600000;
const MAX_CHANGES = 2;

/** A Map whose entries last an hour, longer than any call. */
function hourlyMap() {
  const map = new Map();
  return {
    get: (key) => map.get(key),
    delete: (key) => map.delete(key),
    set(key, value) {
      map.set(key, value);
      setTimeout(() => {
        if (map.get(key) === value) map.delete(key);
      }, HOUR_MS).unref();
    },
  };
}

const answered = hourlyMap(); // answers already given, so a repeat gets the same one
const madeThisCall = hourlyMap(); // the booking each live call has made

const callKey = ({ business, callId }) => `${business.id}:${callId}`;

/**
 * Do a request once, however many times it is delivered.
 *
 * The request is written down before `work` runs. `work` receives that row, or
 * null when it could not be stored, and returns { result, ...fields to save }.
 */
function once(ctx, kind, details, work) {
  const { business, callId, toolCallId } = ctx;
  const key = callId && toolCallId ? `${callId}:${toolCallId}` : null;
  const fullKey = `${business.id}:${key || crypto.randomUUID()}`;
  if (answered.get(fullKey)) return answered.get(fullKey);

  const answer = (async () => {
    // Google accepts 0-9 and a-v in an event ID, which covers hexadecimal.
    const eventId =
      kind === "booking"
        ? crypto.createHash("sha256").update(fullKey).digest("hex")
        : null;
    let row = null;
    if (key) {
      // Before anything can fail: even a write that timed out may have landed.
      recovery.schedule();
      try {
        const saved = await ledger.begin({
          businessId: business.id,
          callId,
          key,
          kind,
          details,
          startsAt: details.date_time ? toIso(details.date_time) : null,
          eventId,
          assignedTo: business.escalation[0].name,
        });
        if (!saved.isNew) {
          return (
            saved.row.result ||
            `This request was already received and its outcome is not known yet. Do not say it is done and do not try again. Say ${business.followUp.name} will confirm it.`
          );
        }
        row = saved.row;
      } catch (err) {
        console.error(`[Ledger] ${kind} not recorded:`, err.message);
      }
    }

    const { result, ...outcome } = await work(row, eventId);
    if (row) {
      try {
        await ledger.update(row.id, { ...outcome, result });
      } catch (err) {
        console.error(`[Ledger] ${kind} outcome not saved:`, err.message);
      }
    }
    return result;
  })();
  answered.set(fullKey, answer);
  answer.catch(() => answered.delete(fullKey));
  return answer;
}

function toIso(dateTime) {
  const at = new Date(dateTime);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

// ── What the assistant may say ────────────────────────────────────────────

/** An email alone is not a commitment: nothing would show it had been missed. */
const sentOnly = ({ name, fallback }) =>
  `A message was sent to ${name}, but the request is not on record. Say only that a message was sent. Do not promise that anyone will get back to them. ${fallback}`;

/**
 * What to promise after a failure, depending on what is actually in place.
 * Only a stored request, which names the person responsible, allows a promise.
 */
function followUp({ business }, { notified, stored }) {
  const { name, fallback } = business.followUp;
  if (notified && !stored) return sentOnly(business.followUp);
  if (notified) {
    return business.isDemo
      ? `Their name, email and requested time have been sent to ${name}, who will confirm by email.`
      : `Their details and requested time have been sent to ${name}, who will contact them.`;
  }
  if (stored) {
    return `Their request is recorded for ${name}, who has not been alerted yet. Do not promise when they will hear back. If it is urgent: ${fallback}`;
  }
  return `Their details could NOT be sent. ${fallback}`;
}

/** What the assistant should do after a booking failed. It must never sound booked. */
function describeBookingFailure(ctx, err, saved) {
  if (err.code === "needs-offset") {
    return "Not booked yet. Send date_time again with the date and offset shown in the availability list, for example 2027-01-05T10:00:00-05:00. If you have no list, check availability first. Don't mention this to the caller.";
  }
  if (err.code === "unavailable") {
    return "That time is not available, so nothing is booked. Check availability again and offer the caller another time.";
  }
  if (err.code === "unconfirmed") {
    return `The calendar did not confirm the booking, so it may or may not exist. Do not say it is booked and do not try again. Tell the caller plainly you could not confirm it. ${followUp(ctx, saved)}`;
  }
  return `The booking failed and nothing is booked. Tell the caller plainly that you could not book it. ${followUp(ctx, saved)}`;
}

/** The zone's spoken name, only when it agrees with the offset being booked. */
function zoneLabel(dateTime, timezone) {
  const offset = /([+-]\d{2}:\d{2})$/.exec(String(dateTime))?.[1];
  if (!offset) return "";
  try {
    const part = (style) =>
      new Intl.DateTimeFormat("en-US", {
        timeZone: timezone,
        timeZoneName: style,
      })
        .formatToParts(new Date(dateTime))
        .find((p) => p.type === "timeZoneName").value;
    const zoneOffset = part("longOffset").replace("GMT", "") || "+00:00";
    if (timezone && zoneOffset === offset) return ` ${part("long")}`;
  } catch {
    // An unknown zone falls through to the offset, which is always right.
  }
  return ` (UTC${offset})`;
}

function describeBooked(ctx, details, friendlyTime) {
  const what = details.what || "appointment";
  const when = `${friendlyTime}${zoneLabel(details.date_time, details.timezone)}`;
  if (ctx.business.isDemo) {
    return `The ${what} is booked for ${when}. A calendar invite has been sent to ${details.caller_email}. Tell the caller the date, time and time zone, and to check their email for the invite.`;
  }
  const invite = details.caller_email
    ? ` The calendar is emailing an invitation to ${details.caller_email}.`
    : " No message goes to the caller, so say the details clearly.";
  return `The ${what} is booked for ${when}.${invite} Tell the caller the date, time and time zone.`;
}

// ── Booking ───────────────────────────────────────────────────────────────

/** What is still missing before a client booking can be tried, or null. */
function missingForClient({ business, callId, toolCallId }, d) {
  if (!callId || !toolCallId) {
    return `This call cannot be identified, so nothing can be booked. Say so plainly. ${business.followUp.fallback}`;
  }
  if (!d.caller_name || !d.date_time) {
    return "Nothing is booked. Ask for the caller's full name and the date and time they want.";
  }
  if (d.caller_email && !isEmail(d.caller_email)) {
    return "Nothing is booked. That email address is incomplete. Ask for it again, or use a phone number instead.";
  }
  if (!d.caller_email && !isPhone(d.caller_phone)) {
    return "Nothing is booked. Ask for a complete phone number with area code, and read it back. Never fill in digits yourself.";
  }
  const services = business.services.join(", ");
  if (!listed(business.services, d.service)) {
    return `Nothing is booked. ${business.name} books only: ${services}. If the caller needs something else, say it is not on the list, take their details with save_lead, and do not promise the work.`;
  }
  if (!listed(business.serviceAreas, d.service_area)) {
    return `Nothing is booked. The areas served are: ${business.serviceAreas.join(", ")}. Ask where the visit is. If it is outside them, say so and take their details with save_lead.`;
  }
  return null;
}

/** The booking this call already made. The ledger covers a restart mid-call. */
async function earlierBooking(ctx, row) {
  const known = madeThisCall.get(callKey(ctx));
  if (known || !row) return known;
  const rows = (
    await ledger.bookingsInCall(ctx.business.id, ctx.callId)
  ).filter((r) => r.id !== row.id);
  if (!rows.length) return undefined;
  const [last] = rows;
  return {
    eventId: last.event_id,
    name: last.details.caller_name,
    start: new Date(last.starts_at).getTime(),
    who: whoIs(last.details),
    // After a restart the calendar is asked again before anything is repeated.
    unconfirmed: true,
    unresolved: rows.length > 1,
    alsoMaybe: rows[1]?.event_id,
    changes: rows.length - 1,
  };
}

/** Everything on the event besides its time. Any difference is a correction. */
const whoIs = (d) =>
  [
    d.caller_name,
    d.caller_email,
    d.caller_phone,
    d.service,
    d.service_area,
    d.notes,
  ]
    .map((v) =>
      String(v || "")
        .trim()
        .toLowerCase(),
    )
    .join("|");

const bookingNotice = (ctx, d) => ({
  subject: `Booking NOT confirmed: ${d.caller_name}`,
  fields: {
    name: d.caller_name,
    email: d.caller_email,
    phone: d.caller_phone || "",
    requested_time: d.date_time,
    time_zone: d.timezone || "not given",
    service: d.service || "",
    service_area: d.service_area || "",
    notes: d.notes || "",
    assistant: ctx.demo || ctx.business.name,
  },
});

/** Book a time. A second booking in the same call replaces the first. */
function book(ctx, details) {
  if (!ctx.business.isDemo) {
    const missing = missingForClient(ctx, details);
    if (missing) return missing;
  }
  const notice = bookingNotice(ctx, details);
  return once(ctx, "booking", { ...details, notice }, (row, eventId) =>
    placeBooking(ctx, details, notice, row, eventId),
  );
}

async function placeBooking(ctx, details, notice, row, eventId) {
  const { business, callId } = ctx;
  const saved = { stored: Boolean(row) };
  const tellOwner = async () => {
    saved.notified = await notifyOwner(notice.subject, notice.fields, business);
    return saved.notified;
  };
  const fail = async (text) => {
    await tellOwner();
    return {
      status: "failed",
      notified: saved.notified,
      result: `${text} ${followUp(ctx, saved)}`,
    };
  };

  // Without a record there is no way to recover a lost reply from Google. The
  // demos have always carried on; a client's calendar is not touched.
  let earlier;
  try {
    earlier = await earlierBooking(ctx, row);
    if (!row && !business.isDemo) throw new Error("the request is not stored");
  } catch (err) {
    console.error("[Booking] Stopped before the calendar:", err.message);
    if (!business.isDemo) {
      return fail(
        "The booking system is not available, so nothing is booked. Tell the caller plainly.",
      );
    }
  }
  if (earlier?.unresolved) {
    return fail(
      "An earlier change in this call is still being checked, so this one was not made. Do not say anything was changed. Tell the caller plainly.",
    );
  }

  const start = new Date(details.date_time).getTime();
  const who = whoIs(details);
  const remember = (more) => {
    if (callId)
      madeThisCall.set(callKey(ctx), {
        eventId,
        name: details.caller_name,
        start,
        who,
        changes,
        ...more,
      });
  };
  const changes = earlier ? earlier.changes + 1 : 0;

  const same = earlier?.eventId && earlier.start === start;
  // Whether the caller's own event is what occupies this time.
  let holdsTime = Boolean(same && !earlier.unconfirmed);
  if (same && earlier.unconfirmed) {
    try {
      holdsTime = Boolean(await findEvent(business, earlier.eventId));
    } catch (err) {
      console.error("[Calendar] Could not look up the booking:", err.message);
    }
  }
  if (holdsTime && earlier.who === who) {
    if (!earlier.unconfirmed)
      return { status: "duplicate", result: earlier.result };
    const result = describeBooked(ctx, details, spokenTime(details.date_time));
    if (row) {
      try {
        // An earlier attempt to cancel it must not remove it later.
        await ledger.keepEvent(business.id, earlier.eventId);
      } catch (err) {
        console.error("[Ledger] Booking not kept:", err.message);
        return fail(
          "It could not be confirmed that this booking will stay on the calendar. Do not say it is booked. Tell the caller plainly.",
        );
      }
    }
    madeThisCall.set(callKey(ctx), { ...earlier, result, unconfirmed: false });
    return { status: "duplicate", result };
  }

  // A replacement still counts against the contact and daily limits, but not the
  // one-per-call limit.
  const limit =
    changes > MAX_CHANGES
      ? { ok: false }
      : await reserveBooking({
          business,
          callId: earlier ? undefined : callId,
          contact: details.caller_email || details.caller_phone,
        });
  if (!limit.ok) {
    return fail(
      business.isDemo
        ? "This demo's booking limit has been reached, so nothing is booked. Tell the caller plainly."
        : "No more bookings can be taken automatically right now, so nothing is booked. Tell the caller plainly.",
    );
  }

  // Written down before the new event is sent, so that stopping at any point
  // leaves a record of both. Recovery removes the old one only if the new exists.
  if (row && earlier?.eventId) {
    try {
      await ledger.update(row.id, { cleanupEventId: earlier.eventId });
    } catch (err) {
      console.error("[Ledger] Change not recorded:", err.message);
      if (!business.isDemo) {
        await limit.release();
        return fail(
          "The booking system is not available, so nothing was changed. Tell the caller plainly.",
        );
      }
    }
  }

  let booked;
  try {
    booked = await bookAppointment(business, {
      ...details,
      demo: ctx.demo,
      event_id: eventId,
      started_at: ctx.startedAt,
      replaces: holdsTime ? start : undefined,
    });
  } catch (err) {
    console.error("[Calendar] Error booking:", err.message);
    if (err.code === "unavailable" || err.code === "needs-offset") {
      await limit.release();
      return {
        status: "failed",
        cleanupEventId: null,
        result: describeBookingFailure(ctx, err, saved),
      };
    }
    const unconfirmed = err.code === "unconfirmed";
    // An unconfirmed event may exist, so it keeps its place in the limits.
    if (!unconfirmed) await limit.release();
    else if (earlier?.eventId) {
      madeThisCall.set(callKey(ctx), {
        ...earlier,
        unresolved: true,
        alsoMaybe: eventId,
      });
    } else remember({ unconfirmed: true });
    await tellOwner();
    return {
      status: unconfirmed ? "unconfirmed" : "failed",
      notified: saved.notified,
      // Removed only once the new event is known to exist. See recovery.js.
      cleanupEventId: (unconfirmed && earlier?.eventId) || null,
      result: describeBookingFailure(ctx, err, saved),
    };
  }

  let result = describeBooked(ctx, details, booked.friendlyTime);
  const leftOver = earlier?.eventId
    ? await removeReplaced(ctx, details, earlier.eventId, row)
    : null;
  if (leftOver) {
    result += ` The earlier time could NOT be removed yet and may still show on the calendar. Tell the caller the new time is the right one${row ? ` and that ${business.followUp.name} will remove the earlier one` : ""}.`;
  }
  remember({ result, eventId: booked.eventId });
  if (business.isDemo) await keepDemoRecords(ctx, details);
  return { status: "confirmed", cleanupEventId: leftOver, result };
}

/**
 * Remove the event a new booking replaced. New first, old second: a failure
 * never leaves the caller with neither. Returns the event ID if it is still there.
 */
async function removeReplaced({ business }, details, oldEventId, row) {
  if (row) {
    await quietly(ledger.update(row.id, { status: "confirmed" }));
    await quietly(ledger.setEventStatus(business.id, oldEventId, "replaced"));
  }
  try {
    await cancelEvent(business, oldEventId);
    return null;
  } catch (err) {
    console.error("[Calendar] Old booking not cancelled:", err.message);
    await notifyOwner(
      `Delete a duplicate booking: ${details.caller_name}`,
      {
        event_id: oldEventId,
        notes:
          "The caller moved to a new time. The old one could not be removed. It will be retried automatically.",
      },
      business,
    );
    return oldEventId;
  }
}

async function quietly(promise) {
  try {
    await promise;
  } catch (err) {
    console.error("[Ledger]", err.message);
  }
}

/** The tables and cache the demos wrote to before the ledger existed. */
async function keepDemoRecords({ callId }, d) {
  if (callId) {
    await storeLeadData(callId, {
      ...d,
      notes: d.notes || "",
      call_id: callId,
    }).catch((err) =>
      console.error("[Redis] Failed to store booking lead:", err.message),
    );
  }
  await saveBooking({ call_id: callId, ...d }).catch((err) =>
    console.error("[DB] Failed to save booking:", err.message),
  );
}

// ── Cancelling ────────────────────────────────────────────────────────────

/** Cancel the booking made in this call. Nobody can touch anyone else's. */
function cancel(ctx) {
  const { business } = ctx;
  const { name } = business.followUp;
  const fields = { assistant: ctx.demo || business.name };
  const notice = { subject: "Cancel a booking by hand", fields };
  const describe = (booking) => {
    fields.name = booking.name;
    fields.event_id = [booking.eventId, booking.alsoMaybe]
      .filter(Boolean)
      .join(", ");
  };
  const known = madeThisCall.get(callKey(ctx));
  if (known?.eventId) describe(known);

  return once(ctx, "cancel", { notice }, async (row) => {
    /** Nothing was sent to the calendar. A person has to do it. */
    const notDone = async () => {
      const saved = { stored: Boolean(row) };
      saved.notified = await notifyOwner(notice.subject, fields, business);
      return {
        status: "failed",
        notified: saved.notified,
        notice,
        cleanupEventId: null,
        result: `The booking is NOT cancelled. Say so plainly. ${followUp(ctx, saved)}`,
      };
    };

    let earlier;
    try {
      earlier = await earlierBooking(ctx, row);
      if (!row && !business.isDemo)
        throw new Error("the request is not stored");
    } catch (err) {
      console.error("[Booking] Stopped before cancelling:", err.message);
      if (!business.isDemo || !earlier) return notDone();
    }
    if (!earlier?.eventId) {
      return {
        status: "failed",
        result: `You can only cancel a booking made during this call, and there is none. Take their name, ${business.isDemo ? "email" : "phone number"} and the appointment time, and send them with save_lead for ${name}. Promise only what its answer allows. Do not say it is cancelled.`,
      };
    }
    const { eventId } = earlier;
    describe(earlier);
    // With two possible events, which one to remove is a person's decision.
    if (earlier.unresolved) return notDone();

    // Which event is being removed is written down before it is removed, so a
    // lost reply or a restart leaves something to finish from.
    if (row) {
      try {
        await ledger.update(row.id, { cleanupEventId: eventId, notice });
      } catch (err) {
        console.error("[Ledger] Cancellation not recorded:", err.message);
        if (!business.isDemo) return notDone();
      }
    }
    try {
      await cancelEvent(business, eventId);
    } catch (err) {
      console.error("[Calendar] Error cancelling:", err.message);
      const saved = { stored: Boolean(row) };
      saved.notified = await notifyOwner(notice.subject, fields, business);
      // The event may or may not still be there, so a repeat must look first.
      madeThisCall.set(callKey(ctx), { ...earlier, unconfirmed: true });
      return {
        status: "unconfirmed",
        notified: saved.notified,
        notice,
        cleanupEventId: eventId,
        result: `The cancellation could not be confirmed, so the appointment may still be on the calendar. Say so plainly and do not say it is cancelled. ${followUp(ctx, saved)}`,
      };
    }
    madeThisCall.set(callKey(ctx), {
      ...earlier,
      eventId: null,
      start: undefined,
    });
    if (row)
      await quietly(ledger.setEventStatus(business.id, eventId, "cancelled"));
    return {
      status: "confirmed",
      cleanupEventId: null,
      result: business.isDemo
        ? "The booking is cancelled and the cancellation has been emailed. Tell the caller."
        : "The booking is cancelled. Tell the caller.",
    };
  });
}

// ── Leads ─────────────────────────────────────────────────────────────────

/**
 * Whether the text holds a complete email address or phone number. Assistants
 * send things like "ana@example.com (WhatsApp)" or two numbers together.
 */
function hasContact(contact) {
  const text = String(contact || "");
  if (/[^\s@<>(),;:]+@[^\s@<>(),;:]+\.[^\s@<>(),;:]+/.test(text)) return true;
  const runs = text.match(/\+?\d[\d\s().-]*\d/g) || [];
  return runs.some((run) => digits(run).length >= 10);
}

/**
 * Keep a caller's details for a person to follow up.
 * @param {object} lead     name, contact, interest, business_type, source
 * @param {string} subject  what the email to the business is called
 * @param {object} fields   what that email shows
 */
function takeDetails(ctx, lead, subject, fields) {
  const { business, callId } = ctx;
  const { name } = business.followUp;
  if (!hasContact(lead.contact)) {
    return "NOT saved: there is no way to reach this caller yet. Ask for an email address or a complete phone number with area code, and read it back. Never fill in missing digits yourself. If they will not give one, do not promise that anyone will follow up.";
  }
  const notice = { subject, fields };
  return once(ctx, "lead", { ...lead, notice }, async (row) => {
    let stored = Boolean(row);
    if (business.isDemo) {
      if (callId) {
        await storeLeadData(callId, { ...fields, call_id: callId }).catch(
          (err) => console.error("[Redis] Failed to store lead:", err.message),
        );
      }
      try {
        await saveLead({
          call_id: callId,
          caller_name: lead.name,
          contact_info: lead.contact,
          business_type: lead.business_type,
          interest: lead.interest,
          source: lead.source,
        });
        stored = true;
      } catch (err) {
        console.error("[DB] Failed to save lead:", err.message);
      }
    }
    const notified = await notifyOwner(subject, fields, business);
    let result;
    if (stored && notified) {
      result = `Lead saved and sent to ${name}. Thank the caller and say ${name} will follow up.`;
    } else if (notified) {
      result = sentOnly(business.followUp);
    } else if (stored) {
      result = `The details are saved, but ${name} has not been alerted yet. Say the request is recorded for ${name}. Do not promise when they will hear back.`;
    } else {
      result = `The lead could not be sent. ${followUp(ctx, {})}`;
    }
    return { status: "confirmed", notified, result };
  });
}

module.exports = { book, cancel, takeDetails, hasContact, hourlyMap };
