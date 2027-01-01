/**
 * Email the business about a lead or a booking that failed.
 *
 * A client's alerts go to the addresses in their settings (`alertEmails`), and
 * the demos' go to Robert. The request is in the ledger either way, and recovery
 * tries again when an alert was refused. It deliberately does not depend on
 * Google Calendar: a calendar outage is when this matters most.
 */

const { allow } = require("./booking-limits");

const { sendEmail, isEmail } = require("./email");
const { ALERT_EMAIL } = require("./businesses");

const MAX_PER_DAY = 20; // a public demo must not be able to flood the inbox
const CLIENT_MAX_PER_DAY = 40; // the Resend account allows 100 a day in all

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
  property_address: "Address",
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
  return body;
}

/** @returns {Promise<boolean>} true only if the message was accepted for delivery. */
async function notifyOwner(subject, fields, business) {
  const client = business && !business.isDemo ? business : null;
  // The subject holds the caller's name, so it is never logged.
  const label = `alert for ${client ? client.id : "the demos"}`;
  const inLimit = client
    ? await allow(`${client.id}:notify`, CLIENT_MAX_PER_DAY)
    : await allow("notify", MAX_PER_DAY);
  if (!inLimit) {
    console.warn(`[Notify] Daily limit reached, not sent: ${label}`);
    return false;
  }
  return sendEmail({
    kind: label,
    to: client ? client.alertEmails : ALERT_EMAIL,
    replyTo: [fields.email, fields.contact_info].find(isEmail),
    subject: `[${client ? client.name : "Voice demo"}] ${subject}`,
    heading: subject,
    rows: Object.entries(emailBody(subject, fields)),
  });
}

module.exports = { notifyOwner, emailBody };
