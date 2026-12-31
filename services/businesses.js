/**
 * Which business a call belongs to, and that business's settings.
 *
 * The CushLabs demos are defined here. Every client is a row in the
 * `business_profiles` table, because this repository is public and a client's
 * contacts must not be in it. `scripts/business.js` checks and saves a row.
 *
 * A call that cannot be matched to exactly one active, valid business is
 * refused. It never falls back to another business's calendar.
 */

const { assistants, assistantsEs } = require("./assistants");

const WEEKDAY = [1, 2, 3, 4, 5];
const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const LANGUAGES = ["en", "es"];
const PROFILE_TTL_MS = 60000;

const DEMO_ID = "cushlabs-demo";
const ALERT_EMAIL = "robert@cushlabs.ai"; // demo alerts and contact messages

/** Every web and phone demo, with the values they have always had. */
const DEMO = {
  id: DEMO_ID,
  isDemo: true,
  name: "CushLabs",
  timezone: "America/Mexico_City",
  hours: Object.fromEntries(
    WEEKDAY.map((d) => [DAY_NAMES[d], ["09:00", "17:00"]]),
  ),
  appointment: { minutes: 30, noticeMinutes: 210 },
  services: [],
  serviceAreas: [],
  languages: ["en", "es"],
  // Read at call time so a missing setting fails the booking, not the startup.
  get calendarId() {
    return process.env.CALENDAR_ID;
  },
  get busyCalendarIds() {
    return [process.env.PERSONAL_CALENDAR_ID].filter(Boolean);
  },
  followUp: {
    name: "Robert",
    fallback: "Ask them to email robert@cushlabs.ai.",
  },
  escalation: [{ name: "Robert" }],
};

const minutes = (hhmm) => {
  const m = /^([01]\d|2[0-4]):([0-5]\d)$/.exec(String(hhmm));
  const total = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  return total <= 1440 ? total : NaN;
};

/** Opening and closing minute for a weekday (0 = Sunday), or null when closed. */
function hoursOn(business, weekday) {
  const pair = business.hours[DAY_NAMES[weekday]];
  return pair ? { open: minutes(pair[0]), close: minutes(pair[1]) } : null;
}

const digits = (phone) => String(phone || "").replace(/\D/g, "");
const isEmail = (s) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || "").trim());
/** Ten digits is a complete number in both the United States and Mexico. */
const isPhone = (s) => digits(s).length >= 10 && digits(s).length <= 15;

const isText = (v) => typeof v === "string" && v.trim() !== "";
const isTextList = (v) => Array.isArray(v) && v.length > 0 && v.every(isText);
const isCount = (v) => Number.isInteger(v) && v > 0;

/** Everything wrong with a client's settings, in words. Empty means usable. */
function profileErrors(p) {
  if (!p || typeof p !== "object" || Array.isArray(p))
    return ["the settings are not an object"];
  const errors = [];
  const need = (ok, message) => ok || errors.push(message);

  need(
    /^[a-z0-9][a-z0-9-]{1,40}$/.test(p.id || ""),
    "id: lowercase letters, digits and hyphens",
  );
  need(p.id !== DEMO_ID, "id: reserved for the demos");
  need(isText(p.name), "name: missing");
  need(
    isPhone(p.publicNumber),
    "publicNumber: the number their customers dial",
  );

  let zoneOk = isText(p.timezone);
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: p.timezone });
  } catch {
    zoneOk = false;
  }
  need(zoneOk, "timezone: not a real time zone name");

  const hours =
    p.hours && typeof p.hours === "object" ? Object.entries(p.hours) : [];
  need(hours.length > 0, "hours: missing");
  const length = p.appointment?.minutes;
  need(
    Number.isInteger(length) && length >= 10 && length <= 480,
    "appointment.minutes: 10 to 480",
  );
  for (const [day, pair] of hours) {
    const open = minutes(pair?.[0]);
    const close = minutes(pair?.[1]);
    need(
      DAY_NAMES.includes(day),
      `hours: "${day}" is not one of ${DAY_NAMES.join(", ")}`,
    );
    need(
      close - open >= (length || 0) && close > open,
      `hours.${day}: needs opening and closing times that fit one appointment`,
    );
  }
  const notice = p.appointment?.noticeMinutes;
  need(
    Number.isInteger(notice) && notice >= 0,
    "appointment.noticeMinutes: missing",
  );
  need(isText(p.appointment?.title), "appointment.title: missing");

  need(isTextList(p.services), "services: list at least one");
  need(isTextList(p.serviceAreas), "serviceAreas: list at least one");
  need(
    isTextList(p.languages) && p.languages.every((l) => LANGUAGES.includes(l)),
    `languages: any of ${LANGUAGES.join(", ")}`,
  );

  need(isText(p.calendarId), "calendarId: missing");
  need(
    !p.calendarId || p.calendarId !== process.env.CALENDAR_ID,
    "calendarId: this is the demo calendar",
  );
  need(
    p.busyCalendarIds === undefined ||
      (Array.isArray(p.busyCalendarIds) && p.busyCalendarIds.every(isText)),
    "busyCalendarIds: must be a list",
  );

  const routes = [...(p.assistantIds || []), ...(p.phoneNumberIds || [])];
  need(isTextList(p.assistantIds), "assistantIds: missing");
  need(
    p.phoneNumberIds === undefined || Array.isArray(p.phoneNumberIds),
    "phoneNumberIds: must be a list",
  );
  need(
    !routes.some((id) => demoAssistantIds().includes(id)),
    "assistantIds: includes a demo assistant",
  );

  need(
    isTextList(p.alertEmails) &&
      p.alertEmails.length <= 3 &&
      p.alertEmails.every(isEmail),
    "alertEmails: one to three of the client's own email addresses",
  );
  need(
    isText(p.followUp?.name),
    'followUp.name: who calls back, such as "the office"',
  );
  need(
    isText(p.followUp?.fallback),
    "followUp.fallback: what to tell a caller when nothing could be saved",
  );

  const contacts = Array.isArray(p.escalation) ? p.escalation : [];
  need(
    contacts.length > 0 &&
      contacts.every((c) => isText(c?.name) && isPhone(c?.phone)),
    "escalation: at least one name and phone number",
  );
  // A transfer back to the forwarded line would ring the assistant again.
  const last10 = (n) => digits(n).slice(-10);
  need(
    !contacts.some(
      (c) => c?.phone && last10(c.phone) === last10(p.publicNumber),
    ),
    "escalation: a contact uses the public number, which forwards back to the assistant",
  );

  for (const key of [
    "bookingsPerDay",
    "bookingsPerContactPerDay",
    "minutesPerMonth",
    "warnAtMinutes",
  ])
    need(isCount(p.limits?.[key]), `limits.${key}: a whole number above zero`);
  need(
    !(p.limits?.warnAtMinutes > p.limits?.minutesPerMonth),
    "limits.warnAtMinutes: above minutesPerMonth",
  );
  return errors;
}

/** Routes, calendars and ids that two businesses both claim. */
function conflicts(profiles) {
  const found = [];
  for (const field of ["assistantIds", "phoneNumberIds", "calendarId", "alertEmails"]) {
    const owner = new Map();
    for (const p of profiles) {
      for (const value of [].concat(p[field] || [])) {
        if (owner.has(value) && owner.get(value) !== p.id)
          found.push(`${field}: ${owner.get(value)} and ${p.id} share a value`);
        owner.set(value, p.id);
      }
    }
  }
  return found;
}

function demoAssistantIds() {
  return [...Object.values(assistants), ...Object.values(assistantsEs)].filter(
    Boolean,
  );
}

let cache = { at: 0, profiles: [] };

/** Active client settings. A database outage keeps the last set that was read. */
async function clientProfiles() {
  if (cache.at && Date.now() - cache.at < PROFILE_TTL_MS) return cache.profiles;
  try {
    const profiles = await require("./ledger").activeProfiles();
    cache = { at: Date.now(), profiles };
  } catch (err) {
    console.error("[Business] Settings could not be read:", err.message);
    if (!cache.at) throw err;
  }
  return cache.profiles;
}

/** The assistant a message came from, wherever this payload shape put it. */
function assistantIdOf(message) {
  return (
    message.call?.assistantId ||
    message.call?.assistant?.id ||
    message.assistant?.id ||
    message.chat?.assistantId ||
    null
  );
}

const phoneNumberIdOf = (message) =>
  message.call?.phoneNumberId || message.phoneNumber?.id || null;

const isDemoCall = (message) =>
  demoAssistantIds().includes(assistantIdOf(message));

/** Ask Vapi which assistant took a call when the message did not say. */
async function lookUpAssistant(callId) {
  const key = process.env.VAPI_API_PRIVATE_KEY;
  if (!callId || !key) return null;
  try {
    const res = await fetch(
      `https://api.vapi.ai/call/${encodeURIComponent(callId)}`,
      {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(2000),
      },
    );
    return res.ok ? (await res.json()).assistantId || null : null;
  } catch {
    return null;
  }
}

/**
 * @returns {Promise<{business?: object, assistantId: string|null, refused?: string}>}
 *          `refused` says why, for the log. Nothing the caller says is used.
 */
async function resolveBusiness(message) {
  const assistantId =
    assistantIdOf(message) || (await lookUpAssistant(message.call?.id));
  const phoneNumberId = phoneNumberIdOf(message);
  const refuse = (refused) => ({ assistantId, refused });

  if (!assistantId) return refuse("the call has no assistant ID");
  if (demoAssistantIds().includes(assistantId))
    return { business: DEMO, assistantId };

  // The webhook skips its signature check when no secret is set. That is
  // tolerable for a demo and not for a client's calendar.
  if (!process.env.VAPI_WEBHOOK_SECRET)
    return refuse("client calls need VAPI_WEBHOOK_SECRET");

  let profiles;
  try {
    profiles = await clientProfiles();
  } catch {
    return refuse("client settings could not be read");
  }
  const matches = profiles.filter((p) => p.assistantIds?.includes(assistantId));
  if (matches.length !== 1)
    return refuse(`${matches.length} businesses match this assistant`);
  const [business] = matches;

  const errors = [
    ...profileErrors(business),
    ...conflicts(profiles).filter((c) => c.includes(business.id)),
  ];
  if (errors.length)
    return refuse(`${business.id} has invalid settings: ${errors.join("; ")}`);
  // A call that arrived by phone must have come in on this business's number.
  if (phoneNumberId && !business.phoneNumberIds?.includes(phoneNumberId))
    return refuse(`the dialed number does not belong to ${business.id}`);
  return { business, assistantId };
}

const plain = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();

/** The listed value that matches what the assistant sent, or null. */
const listed = (list, value) =>
  list.find((x) => plain(x) === plain(value)) || null;

module.exports = {
  DEMO,
  DEMO_ID,
  ALERT_EMAIL,
  profileErrors,
  conflicts,
  resolveBusiness,
  isDemoCall,
  hoursOn,
  listed,
  isEmail,
  isPhone,
  digits,
  forgetProfiles: () => (cache = { at: 0, profiles: [] }),
};
