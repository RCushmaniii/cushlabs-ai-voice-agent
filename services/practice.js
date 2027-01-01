/**
 * The practice calendar behind Mike, the demo on /roofing and /trades.
 *
 * Visitors book, move and cancel made-up appointments with him. Nothing here
 * touches a real calendar, and nothing is emailed: an appointment lives in
 * memory for an hour, for the one call that made it. A caller's details are the
 * exception. They go to CushLabs the way every demo's do.
 *
 * The page (public/js/call-note.js) decides what to show from how these answers
 * begin: "The appointment is booked for", "The booking is cancelled" and
 * "Lead saved". test/practice.test.js runs the real answers through it.
 */

const { wallClock, instantAt } = require("./clock");
const { takeDetails, hourlyMap } = require("./requests");
const { isEmail, isPhone } = require("./businesses");

const ZONE = "America/New_York"; // the made-up company is in Marietta, Georgia
const TIMES = [9 * 60, 10 * 60 + 30, 13 * 60, 14 * 60 + 30, 16 * 60];
const DAYS_OFFERED = 7;
const NOTICE_MS = 3 * 3600000;
const DAY_MS = 86400000;
const HOLIDAYS = ["01-01", "07-04", "12-25"];

const calls = hourlyMap(); // call id -> { booking, answers by tool call id }

const spoken = (instant) =>
  instant.toLocaleString("en-US", {
    timeZone: ZONE,
    weekday: "long",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/**
 * Open times for the next seven working days. Two are taken each day, picked by
 * the date, so every caller sees the same calendar and some requests are refused.
 */
function openings(now = new Date()) {
  const today = Date.parse(`${wallClock(now, ZONE).date}T00:00:00Z`);
  const days = [];
  for (let i = 0; days.length < DAYS_OFFERED; i++) {
    const day = new Date(today + i * DAY_MS);
    if ([0, 6].includes(day.getUTCDay())) continue;
    const date = day.toISOString().slice(0, 10);
    if (HOLIDAYS.includes(date.slice(5))) continue;
    const number = day.getTime() / DAY_MS;
    const taken = [number % 5, (number + 2) % 5];
    const times = TIMES.filter((_, slot) => !taken.includes(slot))
      .map((minute) => instantAt(date, minute, ZONE))
      .filter((start) => start - now >= NOTICE_MS);
    if (times.length) days.push({ date, times });
  }
  return days;
}

const timeOf = (instant) =>
  instant.toLocaleTimeString("en-US", {
    timeZone: ZONE,
    hour: "numeric",
    minute: "2-digit",
  });

/** "2027-01-07T13:00:00-05:00", the form the model has to send back. */
function isoLocal(instant) {
  const { date, offset } = wallClock(instant, ZONE);
  const clock = instant.toLocaleTimeString("en-GB", { timeZone: ZONE });
  return `${date}T${clock}${offset}`;
}

const describe = ({ date, times }) => {
  const label = times[0].toLocaleDateString("en-US", {
    timeZone: ZONE,
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  return `${label} [${date}, offset ${wallClock(times[0], ZONE).offset}]: ${times.map(timeOf).join(", ")}`;
};

function checkAvailability() {
  const days = openings();
  return (
    `Open times, in Eastern time: ${days.map(describe).join(". ")}. ` +
    "Offer the two that best match what the caller asked for. If their day or time is not listed, say it is not open. You do not know why, so do not give a reason. " +
    "Never read the bracketed codes aloud. " +
    `To book, send date_time with that day's date and offset, for example ${isoLocal(days[0].times[0])} for ${timeOf(days[0].times[0])}.`
  );
}

/** The instant asked for, in milliseconds. Without an offset it is Eastern time. */
function readTime(text) {
  const local = /^(\d{4}-\d\d-\d\d)T(\d\d):(\d\d)(:\d\d(\.\d+)?)?$/.exec(text);
  return local
    ? instantAt(local[1], local[2] * 60 + Number(local[3]), ZONE).getTime()
    : Date.parse(text);
}

function bookAppointment(call, args) {
  const {
    caller_name,
    caller_phone,
    caller_email,
    property_address,
    date_time,
  } = args;
  // Before his instructions changed, Mike sent an email address and no street.
  const reachable =
    (isPhone(caller_phone) && property_address) || isEmail(caller_email);
  if (!caller_name || !date_time || !reachable) {
    return "NOT booked: a name, a complete phone number with area code, the property address and a time are needed. Ask for what is missing. Never fill in missing digits yourself.";
  }
  const wanted = readTime(String(date_time));

  const days = openings();
  const open = days
    .flatMap(({ times }) => times)
    .find((start) => start.getTime() === wanted);
  if (!open) {
    return `NOT booked: that time is not open. ${call.booking ? `The appointment on ${spoken(call.booking)} still stands. ` : "Nothing is booked. "}Say so, without giving a reason, and offer other times from this list. ${days.map(describe).join(". ")}.`;
  }

  const earlier = call.booking;
  call.booking = open;
  const moved =
    earlier && earlier.getTime() !== open.getTime()
      ? ` It replaces the one on ${spoken(earlier)}.`
      : "";
  return (
    `The appointment is booked for ${spoken(open)} Eastern time.${moved} ` +
    "Repeat the day and time. This is a practice calendar: nobody will really come, and no email, text or reminder is sent. Say once in this call that it is a demo booking and nobody will really come out. Do not promise a confirmation message."
  );
}

function cancelBooking(call) {
  if (!call.booking) {
    return "NOT cancelled: no appointment was made during this call, and you cannot see earlier ones. Say so plainly. Offer to book one, or to write their request down for the office with save_lead.";
  }
  call.booking = null;
  return "The booking is cancelled. Tell the caller. Nothing is sent to them. Ask if they want another time.";
}

/** The real answer names Robert and promises a follow-up. A homeowner has never heard of him. */
async function saveLead(ctx, args) {
  const { caller_name, interest, contact_info, property_address } = args;
  const answer = await takeDetails(
    ctx,
    {
      name: caller_name,
      contact: contact_info,
      interest: [interest, property_address]
        .filter(Boolean)
        .join(". Address: "),
      source: "trades",
    },
    `Caller to follow up: ${caller_name || "Not provided"}`,
    { caller_name, interest, contact_info, property_address },
  );
  if (/^(Lead saved|The details are saved|A message was sent)/.test(answer)) {
    return "Lead saved. Say the details are written down for the office. This is a demo company, so say once in this call that no roofer will really call or come out. Do not give a time for a callback.";
  }
  if (answer.startsWith("NOT saved:")) {
    return "NOT saved: the phone number is incomplete. Ask for the full number with area code, read it back, then call save_lead again. Never fill in missing digits yourself.";
  }
  return "NOT confirmed: the details may not have been saved. Say plainly that you could not pass them on. Do not promise that anyone will call, and do not try again. If it is urgent, repeat that they should call a local company now.";
}

/**
 * Answer one of Mike's tool calls. A request that is delivered twice gets the
 * same answer, so a retry cannot book or cancel a second time.
 */
function practise(name, ctx, args) {
  if (name === "check_availability") return checkAvailability();
  if (name === "save_lead") return saveLead(ctx, args);
  if (!ctx.callId) {
    return "NOT done: this call could not be identified, so nothing was booked or cancelled. Say so plainly.";
  }
  const call = calls.get(ctx.callId) || { booking: null, answers: {} };
  calls.set(ctx.callId, call);
  const act = name === "book_appointment" ? bookAppointment : cancelBooking;
  const key = ctx.toolCallId || Symbol("no id");
  return (call.answers[key] ??= act(call, args));
}

const PRACTICE_TOOLS = new Set([
  "check_availability",
  "book_appointment",
  "cancel_booking",
  "save_lead",
]);

module.exports = { practise, openings, PRACTICE_TOOLS };
