/**
 * The note shown after a call with Mike: what the office would know.
 *
 * It is built from what Mike asked our server to do, in order, and what the
 * server answered. Only an answer proves anything. The sentences matched here
 * are the ones in services/practice.js, and test/practice.test.js runs the real
 * ones through this file.
 */

const BOOKED = /^The appointment is booked for (.+? Eastern time)/;
const CANCELLED = /^The booking is cancelled/;
const SAVED = /^Lead saved/;

/** The time Mike asked for, as written when it is not a complete date. */
function spokenTime(iso) {
  const at = new Date(iso);
  if (!/(Z|[+-]\d{2}:\d{2})$/.test(iso) || Number.isNaN(at.getTime()))
    return iso;
  const time = at.toLocaleString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/New_York",
  });
  return `${time} Eastern time`;
}

/** 4045550142 as (404) 555-0142. Anything else is shown as it was given. */
function readable(contact) {
  const [, area, first, last] =
    /^\+?1?(\d{3})(\d{3})(\d{4})$/.exec(
      String(contact || "").replace(/[\s().-]/g, ""),
    ) || [];
  return last ? `(${area}) ${first}-${last}` : contact;
}

/**
 * @param {{id: string, name: string, details: object}[]} calls  in the order Mike made them
 * @param {Record<string, string>} answers  our server's answer to each, by id
 * @returns {null | {status: string, rows: [string, string][], next: string, small: string}}
 */
export function buildNote(calls, answers) {
  let booking = null; // confirmed and still standing
  let cancelled = null;
  let refused = null; // the last booking that did not go through
  let unsure = false; // asked to cancel, and no answer came back
  let lead = null;
  let leadSaved = false;

  for (const { id, name, details } of calls) {
    const answer = answers[id] || "";
    if (name === "book_appointment") {
      const [, when] = BOOKED.exec(answer) || [];
      if (when) {
        booking = { ...details, when }; // the server's time, not the one asked for
        cancelled = null;
        refused = null;
        unsure = false;
      } else refused = details;
    } else if (name === "cancel_booking" && CANCELLED.test(answer)) {
      cancelled = booking;
      booking = null;
      refused = null;
      unsure = false;
    } else if (name === "cancel_booking" && !answer) {
      unsure = true;
    } else if (name === "save_lead") {
      const saved = SAVED.test(answer);
      // A later failure does not undo details that were already passed on.
      if (saved || !leadSaved) lead = details;
      leadSaved ||= saved;
    }
  }

  const visit = booking || cancelled || refused;
  const person = [
    ["Caller", visit?.caller_name || lead?.caller_name],
    ["Phone", readable(visit?.caller_phone || lead?.contact_info)],
    ["Address", visit?.property_address || lead?.property_address],
    ["Request", visit?.request || lead?.interest],
  ];

  const withCancelled = cancelled
    ? [...person, ["Cancelled", cancelled.when]]
    : person;

  if (booking && unsure) {
    return {
      status: "Not confirmed",
      rows: [...person, ["Was booked for", booking.when]],
      next: "Check whether this visit was cancelled",
      small:
        "Mike asked to cancel it, but the page got no confirmation. So the note doesn't claim either one.",
    };
  }
  if (booking) {
    return {
      status: "Booked",
      rows: [...person, ["Booked for", booking.when]],
      next: "Nothing. It's on the calendar.",
      small:
        "This is a practice calendar, so nobody will come. In your setup, Mike would book on your own calendar.",
    };
  }
  if (lead && leadSaved) {
    return {
      status: "Callback needed",
      rows: withCancelled,
      next: "Call the homeowner back",
      small:
        "No appointment is on the calendar, so the note doesn't claim one.",
    };
  }
  if (lead) {
    return {
      status: "Not passed on",
      rows: withCancelled,
      next: "Nothing reached the office",
      small:
        "Mike took these details, but the page got no confirmation that they were saved. So the note doesn't say anyone will call.",
    };
  }
  if (cancelled) {
    return {
      status: "Cancelled",
      rows: [...person, ["Was booked for", cancelled.when]],
      next: "Nothing. The time is free again.",
      small: "The homeowner cancelled during the call.",
    };
  }
  if (refused) {
    return {
      status: "Not booked",
      rows: [...person, ["Asked for", spokenTime(refused.date_time)]],
      next: "Nothing was booked",
      small: "That time wasn't confirmed, so the note doesn't claim it.",
    };
  }
  return null;
}

/** One word for the visit counter. The list is in routes/events.js. */
export const noteOutcome = (note) =>
  ({ "Callback needed": "callback" })[note?.status] ||
  note?.status.toLowerCase().replaceAll(" ", "-") ||
  "nothing";
