/**
 * Dates and times for the booking page. Open times arrive as a Mexico City day
 * and "HH:MM"; visitors see them on their own clock.
 */

/** The moment a slot starts. Mexico City is UTC-6 all year. */
export const slotStart = (day, time) => new Date(`${day}T${time}:00-06:00`);

/** A calendar day as YYYY-MM-DD, without the UTC shift of toISOString(). */
export const dayKey = (date) =>
  [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");

export const localeOf = (lang) => (lang === "es" ? "es-MX" : "en-US");

export const visitorZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
};

/**
 * "9:00 AM" on the visitor's clock. Far from Mexico the slot can fall on another
 * day, and then the weekday is part of the answer: "Tue 1:00 AM".
 */
export function slotLabel(day, time, zone, lang) {
  const at = slotStart(day, time);
  const locale = localeOf(lang);
  const label = at.toLocaleTimeString(locale, {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  const theirDay = at.toLocaleDateString("en-CA", { timeZone: zone });
  if (theirDay === day) return label;
  const weekday = at.toLocaleDateString(locale, {
    timeZone: zone,
    weekday: "short",
  });
  return `${weekday} ${label}`;
}

/** "Friday, January 1, 2027 at 9:00 AM" on the visitor's clock. */
export const slotSentence = (day, time, zone, lang) =>
  slotStart(day, time).toLocaleString(localeOf(lang), {
    timeZone: zone,
    dateStyle: "full",
    timeStyle: "short",
    hour12: true,
  });

/** "Eastern Standard Time" for the day being booked, so summer time is right. */
export const zoneName = (day, zone, lang) =>
  new Intl.DateTimeFormat(localeOf(lang), {
    timeZone: zone,
    timeZoneName: "long",
  })
    .formatToParts(slotStart(day, "12:00"))
    .find((part) => part.type === "timeZoneName").value;
