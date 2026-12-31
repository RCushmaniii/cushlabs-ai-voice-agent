/**
 * Email the business about a lead or a booking that failed.
 *
 * Only the demos can send today. The form below always delivers to Robert, so a
 * client's callers must not go through it, and no email sender has been chosen
 * for clients. Until one is, a client alert reports "not delivered" and stays
 * open in the ledger.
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
  phone: "Phone",
  service: "Service",
  service_area: "Area",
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
  if (subject.startsWith("Booking IS on the calendar")) {
    body["What to do"] =
      "Tell the caller they are booked. During the call it could not be confirmed.";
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
async function notifyOwner(subject, fields, business) {
  if (business && !business.isDemo) {
    console.error(`[Notify] No email sender for ${business.id}; alert not sent`);
    return false;
  }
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

/** True once notifyOwner can reach a client. scripts/business.js checks it. */
const CLIENT_ALERTS_READY = false;

module.exports = { notifyOwner, emailBody, CLIENT_ALERTS_READY };
