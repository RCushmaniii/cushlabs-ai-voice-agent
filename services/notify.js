/**
 * Email the business about a lead or a booking that failed.
 *
 * Each client has their own Formspree form (`alertForm` in their settings), and
 * Formspree decides which address it goes to. A client's callers never go through
 * the demo form, which delivers to Robert.
 *
 * "Accepted" is all Formspree reports. It holds back messages it takes for spam,
 * and stops emailing past the plan's monthly limit, without telling us. The
 * request stays in the ledger either way.
 *
 * The demos use the same Formspree form as the public contact page, so it arrives where
 * contact messages already arrive and needs no new key. It deliberately does not
 * depend on Google Calendar: a calendar outage is when this matters most.
 */

const { allow } = require("./booking-limits");

const { DEMO_FORM } = require("./businesses");

const MAX_PER_DAY = 20; // a public demo must not be able to flood the inbox
const CLIENT_MAX_PER_DAY = 100;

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
  const client = business && !business.isDemo ? business : null;
  // The subject holds the caller's name, so a client's is never logged.
  const label = client ? `an alert for ${client.id}` : `"${subject}"`;
  const inLimit = client
    ? await allow(`${client.id}:notify`, CLIENT_MAX_PER_DAY)
    : await allow("notify", MAX_PER_DAY);
  if (!inLimit) {
    console.warn(`[Notify] Daily limit reached, not sent: ${label}`);
    return false;
  }
  try {
    const res = await fetch(`https://formspree.io/f/${client ? client.alertForm : DEMO_FORM}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Origin: "https://voice.cushlabs.ai",
        Referer: "https://voice.cushlabs.ai/contact",
      },
      body: JSON.stringify({ _subject: `[${client ? client.name : "Voice demo"}] ${subject}`, ...emailBody(subject, fields) }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw new Error(`Formspree ${res.status}`);
    return true;
  } catch (err) {
    console.error(`[Notify] Could not send ${label}: ${err.message}`);
    return false;
  }
}

module.exports = { notifyOwner, emailBody };
