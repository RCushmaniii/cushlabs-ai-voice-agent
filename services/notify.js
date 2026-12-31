/**
 * Email the owner about a lead or a booking that failed.
 *
 * Uses the same Formspree form as the public contact page, so it arrives where
 * contact messages already arrive and needs no new key. It deliberately does not
 * depend on Google Calendar: a calendar outage is when this matters most.
 */

const { allow } = require("./booking-limits");

const FORM_URL = "https://formspree.io/f/mlgwnqky";
const MAX_PER_DAY = 20; // a public demo must not be able to flood the inbox

// How each field is labelled in the email. Anything not listed here is internal.
const LABELS = {
  name: "Name",
  caller_name: "Name",
  buyer_name: "Name",
  user_name: "Name",
  email: "Email",
  contact_info: "Contact",
  requested_time: "Requested time",
  assistant: "Assistant",
  business_type: "Business",
  interest: "Wants",
  ai_interest: "Wants",
  budget_range: "Budget",
  timeline: "Timeline",
  preferred_areas: "Areas",
  notes: "Notes",
  note: "Notes",
  event_id: "Calendar event ID",
};

/** "Thursday, December 31, 10:00 AM CST" on the caller's clock. */
function readableTime(dateTime, timeZone) {
  const at = new Date(dateTime);
  if (Number.isNaN(at.getTime())) return dateTime;
  const format = (zone) =>
    at.toLocaleString("en-US", {
      timeZone: zone,
      weekday: "long",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
  try {
    return `${format(timeZone)} (${timeZone})`;
  } catch {
    return format("America/Mexico_City"); // the caller gave no usable zone
  }
}

/** The email body: readable labels, empty values left out, the task first. */
function emailBody(subject, fields) {
  const body = {};
  if (subject.startsWith("Booking NOT confirmed")) {
    body["What to do"] = "Check your calendar, then email them to agree a time.";
  }
  for (const [key, value] of Object.entries(fields)) {
    if (!LABELS[key] || !value || value === "Not provided") continue;
    body[LABELS[key]] =
      key === "requested_time" ? readableTime(value, fields.time_zone) : value;
  }
  const reply = fields.email || fields.contact_info;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(reply || "")) body._replyto = reply;
  return body;
}

/** @returns {Promise<boolean>} true only if the message was accepted for delivery. */
async function notifyOwner(subject, fields) {
  if (!(await allow("notify", MAX_PER_DAY))) {
    console.warn(`[Notify] Daily limit reached, not sent: ${subject}`);
    return false;
  }
  try {
    const res = await fetch(FORM_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Origin: "https://voice.cushlabs.ai",
        Referer: "https://voice.cushlabs.ai/contact",
      },
      body: JSON.stringify({ _subject: `[Voice demo] ${subject}`, ...emailBody(subject, fields) }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw new Error(`Formspree ${res.status}`);
    return true;
  } catch (err) {
    console.error(`[Notify] Could not send "${subject}": ${err.message}`);
    return false;
  }
}

module.exports = { notifyOwner, emailBody };
