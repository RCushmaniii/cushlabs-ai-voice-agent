/**
 * Slots for the 15-minute owner call with Robert.
 *
 * Robert takes calls 09:00–17:00 Guadalajara time on weekdays. The slots are
 * generated on his clock and LABELLED on the owner's clock, because an owner in
 * Cancún told "ten o'clock" will dial in an hour early or late depending on
 * whose ten it was.
 */

const { localParts } = require("./hours");

const ROBERT_TIMEZONE = "America/Mexico_City";
const ROBERT_UTC_OFFSET = "-06:00"; // fixed: Mexico dropped DST in 2022
const DAY_START_HOUR = 9;
const DAY_END_HOUR = 17;
const SLOT_MINUTES = 15;
const SLOT_STEP_MINUTES = 30; // offered on the hour and half hour
const MIN_ADVANCE_MINUTES = 180;

// Days Robert does not take owner calls.
const NO_MEETING_DATES = new Set([
  "2026-12-12",
  "2026-12-24",
  "2026-12-25",
  "2026-12-31",
  "2027-01-01",
]);

const pad = (n) => String(n).padStart(2, "0");

function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function labelFor(date, timezone, locale) {
  const day = new Intl.DateTimeFormat(locale, {
    timeZone: timezone,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(date);
  const time = new Intl.DateTimeFormat(locale, {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
  return locale.startsWith("es") ? `${day} a las ${time}` : `${day} at ${time}`;
}

const overlaps = (start, end, busy) =>
  busy.some((b) => start < b.end && end > b.start);

/** Every free slot start on one of Robert's days, as Date objects. */
function freeSlotsOnDay(dateStr, { now, busy }) {
  const earliest = new Date(now.getTime() + MIN_ADVANCE_MINUTES * 60000);
  const out = [];
  for (
    let m = DAY_START_HOUR * 60;
    m + SLOT_MINUTES <= DAY_END_HOUR * 60;
    m += SLOT_STEP_MINUTES
  ) {
    const start = new Date(
      `${dateStr}T${pad(Math.floor(m / 60))}:${pad(m % 60)}:00${ROBERT_UTC_OFFSET}`,
    );
    const end = new Date(start.getTime() + SLOT_MINUTES * 60000);
    if (start < earliest) continue;
    if (overlaps(start, end, busy)) continue;
    out.push(start);
  }
  return out;
}

/** Up to `count` slots spread across the day instead of bunched at 9 a.m. */
function spread(slots, count) {
  if (slots.length <= count) return slots;
  const picked = [];
  for (let i = 0; i < count; i++) {
    picked.push(slots[Math.round((i * (slots.length - 1)) / (count - 1))]);
  }
  return [...new Set(picked)];
}

/**
 * @param {object} opts
 * @param {Date}   opts.now
 * @param {Array<{start: Date, end: Date}>} opts.busy  Robert's busy periods.
 * @param {string} opts.prospectTimezone  The owner's IANA zone, for the labels.
 * @param {number} [opts.days=3]    How many of Robert's days to offer.
 * @param {number} [opts.perDay=3]  Slots per day.
 * @returns {Array<{iso: string, labelEs: string, labelEn: string}>}
 */
function buildOwnerCallSlots({
  now,
  busy,
  prospectTimezone,
  days = 3,
  perDay = 3,
}) {
  const tz = prospectTimezone || ROBERT_TIMEZONE;
  const today = localParts(now, ROBERT_TIMEZONE).date;
  const result = [];
  let daysFound = 0;

  for (let offset = 0; offset < 21 && daysFound < days; offset++) {
    const dateStr = addDays(today, offset);
    const weekday = new Date(`${dateStr}T12:00:00Z`).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    if (NO_MEETING_DATES.has(dateStr)) continue;

    const free = freeSlotsOnDay(dateStr, { now, busy });
    if (free.length === 0) continue;

    for (const start of spread(free, perDay)) {
      result.push({
        iso: start.toISOString(),
        labelEs: labelFor(start, tz, "es-MX"),
        labelEn: labelFor(start, tz, "en-US"),
      });
    }
    daysFound++;
  }
  return result;
}

/**
 * Is this instant a slot this module could have offered? Guards the booking
 * tool against a model that invents a time.
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
function validateSlot(iso, { now, busy }) {
  const start = new Date(iso);
  if (Number.isNaN(start.getTime())) return { ok: false, reason: "not-a-date" };

  const { date, minuteOfDay, weekday } = localParts(start, ROBERT_TIMEZONE);
  if (start.getTime() < now.getTime() + MIN_ADVANCE_MINUTES * 60000)
    return { ok: false, reason: "too-soon" };
  if (weekday === "Sat" || weekday === "Sun")
    return { ok: false, reason: "weekend" };
  if (NO_MEETING_DATES.has(date))
    return { ok: false, reason: "no-meeting-date" };
  if (
    minuteOfDay < DAY_START_HOUR * 60 ||
    minuteOfDay + SLOT_MINUTES > DAY_END_HOUR * 60
  ) {
    return { ok: false, reason: "outside-roberts-hours" };
  }
  if (minuteOfDay % SLOT_STEP_MINUTES !== 0 || start.getUTCSeconds() !== 0) {
    return { ok: false, reason: "off-grid" };
  }
  const end = new Date(start.getTime() + SLOT_MINUTES * 60000);
  if (overlaps(start, end, busy)) return { ok: false, reason: "taken" };
  return { ok: true };
}

module.exports = {
  ROBERT_TIMEZONE,
  SLOT_MINUTES,
  MIN_ADVANCE_MINUTES,
  NO_MEETING_DATES,
  buildOwnerCallSlots,
  validateSlot,
  labelFor,
};
