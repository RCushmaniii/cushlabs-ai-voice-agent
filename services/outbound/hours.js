/**
 * Calling hours, in the BUSINESS's local time.
 *
 * Cancún and Playa del Carmen (Quintana Roo) are one hour ahead of Guadalajara
 * all year. Mexico dropped daylight saving time in 2022, so both zones are
 * fixed offsets, but the IANA names are used anyway so nothing here depends on
 * that staying true.
 */

const CITY_TIMEZONES = {
  "puerto vallarta": "America/Mexico_City",
  ajijic: "America/Mexico_City",
  chapala: "America/Mexico_City",
  guadalajara: "America/Mexico_City",
  zapopan: "America/Mexico_City",
  cancun: "America/Cancun",
  "playa del carmen": "America/Cancun",
};

// Local-time windows in which a front desk is staffed and not at lunch.
const CALL_WINDOWS = [
  { startMinute: 10 * 60, endMinute: 13 * 60 },
  { startMinute: 16 * 60, endMinute: 18 * 60 },
];

// Local dates on which nobody is called. 12-12 is the Virgen de Guadalupe.
const BLACKOUT_DATES = new Set(["2026-12-12", "2026-12-25", "2027-01-01"]);

// The selling test calls from 2026-12-09 to 2026-12-23 inclusive
// (operating-system/strategy/OUTBOUND-PLAYBOOK.md). Outside it, nothing dials.
const CAMPAIGN_FIRST_DAY = "2026-12-09";
const CAMPAIGN_LAST_DAY = "2026-12-23";

function normalizeCity(city) {
  return String(city || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();
}

/** @returns {string|null} IANA zone, or null for a city this module does not know. */
function timezoneForCity(city) {
  return CITY_TIMEZONES[normalizeCity(city)] || null;
}

/** Break an instant into the wall-clock parts of a zone. */
function localParts(now, timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    weekday: get("weekday"), // Mon, Tue, …
    minuteOfDay: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

/**
 * May a business in this zone be called at this instant?
 * @returns {{ok: true, localDate: string} | {ok: false, reason: string, localDate?: string}}
 */
function checkCallingWindow(now, timezone) {
  if (!timezone) return { ok: false, reason: "unknown-timezone" };
  const { date, weekday, minuteOfDay } = localParts(now, timezone);

  if (date < CAMPAIGN_FIRST_DAY || date > CAMPAIGN_LAST_DAY) {
    return { ok: false, reason: "outside-campaign-dates", localDate: date };
  }
  if (weekday === "Sat" || weekday === "Sun") {
    return { ok: false, reason: "weekend", localDate: date };
  }
  if (BLACKOUT_DATES.has(date)) {
    return { ok: false, reason: "blackout-date", localDate: date };
  }
  const open = CALL_WINDOWS.some(
    (w) => minuteOfDay >= w.startMinute && minuteOfDay < w.endMinute,
  );
  if (!open)
    return { ok: false, reason: "outside-calling-hours", localDate: date };

  return { ok: true, localDate: date };
}

/** The greeting a Mexican caller would use at this local time. */
function greetingFor(now, timezone) {
  const { minuteOfDay } = localParts(now, timezone);
  return minuteOfDay < 12 * 60
    ? { es: "Buenos días", en: "Good morning" }
    : { es: "Buenas tardes", en: "Good afternoon" };
}

module.exports = {
  CITY_TIMEZONES,
  CALL_WINDOWS,
  BLACKOUT_DATES,
  CAMPAIGN_FIRST_DAY,
  CAMPAIGN_LAST_DAY,
  timezoneForCity,
  localParts,
  checkCallingWindow,
  greetingFor,
};
