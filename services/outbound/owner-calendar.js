/**
 * Google Calendar access for the 15-minute owner call.
 *
 * Kept apart from services/calendar.js on purpose. That file books the 30-minute
 * demo consultations every public persona shares, and it answers "success" when
 * Google is not configured so a demo never breaks. A real clinic owner must
 * never be told a meeting exists when it does not, so everything here throws
 * instead of pretending.
 */

const { getAccessToken, GOOGLE_TIMEOUT_MS } = require("../calendar");
const { SLOT_MINUTES, ROBERT_TIMEZONE } = require("./slots");

const OWNER_EMAIL = process.env.COACH_EMAIL || "robert@cushlabs.ai";

function calendarIds() {
  const work = process.env.CALENDAR_ID;
  if (!work) throw new Error("CALENDAR_ID is not set");
  const personal = process.env.PERSONAL_CALENDAR_ID;
  return personal && personal !== work ? [work, personal] : [work];
}

/** Robert's busy periods between two instants, across both of his calendars. */
async function getBusyPeriods(timeMin, timeMax) {
  const ids = calendarIds();
  const token = await getAccessToken();
  const res = await fetch("https://www.googleapis.com/calendar/v3/freeBusy", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      timeZone: ROBERT_TIMEZONE,
      items: ids.map((id) => ({ id })),
    }),
    signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS.freeBusy),
  });
  if (!res.ok) throw new Error(`FreeBusy API ${res.status}`);
  const data = await res.json();

  const busy = [];
  for (const id of ids) {
    const cal = data?.calendars?.[id];
    if (cal?.errors?.length)
      throw new Error(
        `FreeBusy could not read a calendar: ${cal.errors[0].reason}`,
      );
    for (const b of cal?.busy || [])
      busy.push({ start: new Date(b.start), end: new Date(b.end) });
  }
  return busy;
}

/**
 * Put the owner call on Robert's calendar.
 *
 * With an email address the owner is added as a guest and Google sends the
 * invitation, which is the confirmation they receive. Without one the event is
 * created for Robert alone and he confirms by WhatsApp.
 */
async function createOwnerCallEvent({
  slotIso,
  ownerName,
  ownerEmail,
  ownerWhatsapp,
  businessName,
  city,
  phone,
  callId,
}) {
  const [calendarId] = calendarIds();
  const token = await getAccessToken();
  const start = new Date(slotIso);
  const end = new Date(start.getTime() + SLOT_MINUTES * 60000);

  const event = {
    summary: `CushLabs intro call with Robert Cushman: ${businessName || ownerName}`,
    // The owner reads this in their invitation, so it carries nothing internal.
    description: [
      `A ${SLOT_MINUTES}-minute video call with Robert Cushman, founder of CushLabs AI Services.`,
      "Robert will show how the assistant answers customer messages on Facebook Messenger.",
      "The call is in English. Join with the Google Meet link in this invitation.",
      "Questions before the call: robert@cushlabs.ai",
    ].join("\n"),
    start: { dateTime: start.toISOString(), timeZone: ROBERT_TIMEZONE },
    end: { dateTime: end.toISOString(), timeZone: ROBERT_TIMEZONE },
    // The event lives on Robert's own calendar, so he is the organizer and
    // needs no guest entry.
    attendees: ownerEmail
      ? [{ email: ownerEmail, displayName: ownerName }]
      : [],
    conferenceData: {
      createRequest: {
        requestId: `cushlabs-outbound-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        conferenceSolutionKey: { type: "hangoutsMeet" },
      },
    },
    reminders: {
      useDefault: false,
      overrides: [
        { method: "email", minutes: 24 * 60 },
        { method: "popup", minutes: 15 },
      ],
    },
    // Visible to Robert through the API and the database report, not to guests.
    extendedProperties: {
      private: {
        source: "outbound-voice-agent",
        business: String(businessName || ""),
        city: String(city || ""),
        businessPhone: String(phone || ""),
        ownerWhatsapp: String(ownerWhatsapp || ""),
        vapiCallId: String(callId || ""),
      },
    },
  };

  const url =
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events` +
    `?conferenceDataVersion=1&sendUpdates=${ownerEmail ? "all" : "none"}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(event),
    signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS.insert),
  });
  if (!res.ok)
    throw new Error(
      `Calendar API ${res.status}: ${(await res.text()).slice(0, 300)}`,
    );

  const created = await res.json();
  if (!created?.id) throw new Error("Calendar API answered without an event id");
  return {
    eventId: created.id,
    meetLink:
      created.hangoutLink ||
      created?.conferenceData?.entryPoints?.find((p) => p?.uri)?.uri ||
      null,
    inviteSent: Boolean(ownerEmail),
  };
}

module.exports = { getBusyPeriods, createOwnerCallEvent };
