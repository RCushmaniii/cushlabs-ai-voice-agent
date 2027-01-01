/** Converts between an instant and what a zone's clock shows. */

const pad = (n) => String(n).padStart(2, '0');

/** Wall-clock parts of an instant in a zone, with that zone's UTC offset at the time. */
function wallClock(instant, timezone) {
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-US', {
            timeZone: timezone,
            hourCycle: 'h23',
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit',
        }).formatToParts(instant).map((p) => [p.type, p.value]),
    );
    const { year, month, day, hour, minute, second } = parts;
    const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
    const offsetMin = Math.round((asUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60000);
    const abs = Math.abs(offsetMin);
    return {
        date: `${year}-${month}-${day}`,
        minuteOfDay: Number(hour) * 60 + Number(minute),
        weekday: new Date(asUtc).getUTCDay(),
        offsetMin,
        offset: `${offsetMin < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`,
    };
}

/** The instant at which a zone's clock shows this date and minute of day. */
function instantAt(dateStr, minuteOfDay, timezone) {
    const naive = Date.parse(`${dateStr}T00:00:00Z`) + minuteOfDay * 60000;
    // Two passes, because the offset on the far side of a clock change differs
    // from the one at the first guess.
    let instant = new Date(naive);
    for (let i = 0; i < 2; i++) {
        instant = new Date(naive - wallClock(instant, timezone).offsetMin * 60000);
    }
    return instant;
}

module.exports = { wallClock, instantAt };
