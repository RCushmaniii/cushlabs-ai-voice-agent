/**
 * Google Calendar service for appointment scheduling.
 * Uses OAuth2 refresh token flow (same credentials as cushlabs booking system).
 */

const TIMEZONE = 'America/Mexico_City';
const SESSION_DURATION_MIN = 30;
const MIN_ADVANCE_MIN = 210; // 3.5 hours minimum advance booking
const NOTICE_GRACE_MIN = 30;
const SEARCH_DAYS = 21;
const DAYS_OFFERED = 5;
const BUSINESS_HOURS = { start: 9, end: 17 }; // 9 AM - 5 PM CST, weekdays only
const COACH_EMAIL = process.env.COACH_EMAIL || 'rcushmaniii@gmail.com';

// Without a limit a hung request waits for minutes, and bookings queue behind it.
// A booking makes all three calls, so together they stay under the 20 seconds
// Vapi waits for a tool result.
const GOOGLE_TIMEOUT_MS = { token: 5000, freeBusy: 5000, insert: 8000 };

// Token cache
let cachedToken = null;
let tokenExpiresAt = 0;

/**
 * Get a valid Google OAuth2 access token (auto-refreshes).
 */
async function getAccessToken() {
    const now = Date.now();
    if (cachedToken && tokenExpiresAt > now + 300000) {
        return cachedToken;
    }

    const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN } = process.env;
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REFRESH_TOKEN) {
        throw new Error('Google OAuth credentials not configured');
    }

    const body = `client_id=${encodeURIComponent(GOOGLE_CLIENT_ID)}&client_secret=${encodeURIComponent(GOOGLE_CLIENT_SECRET)}&refresh_token=${encodeURIComponent(GOOGLE_REFRESH_TOKEN)}&grant_type=refresh_token`;

    const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS.token),
    });

    if (!res.ok) throw new Error(`OAuth error: ${await res.text()}`);
    const tokenData = await res.json();
    if (!tokenData?.access_token) throw new Error('No access_token returned by Google');

    cachedToken = tokenData.access_token;
    tokenExpiresAt = now + (tokenData.expires_in || 3600) * 1000;
    return cachedToken;
}

/**
 * A booking or availability failure the caller-facing handler can explain.
 *   needs-offset  date_time had no UTC offset, so the instant is unknown
 *   unavailable   the time is taken, too soon, or outside bookable hours
 *   unconfirmed   the event was sent and Google never confirmed it, so it may exist
 * Any other error means the calendar itself could not be reached.
 */
class SlotError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'SlotError';
        this.code = code;
    }
}

/** The caller's zone if it is one we can compute with, otherwise the calendar's own. */
function resolveTimezone(timezone) {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: timezone || TIMEZONE });
        return timezone || TIMEZONE;
    } catch {
        console.warn(`[Calendar] Unknown timezone "${timezone}", using ${TIMEZONE}`);
        return TIMEZONE;
    }
}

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

function calendarId() {
    if (!process.env.CALENDAR_ID) throw new Error('CALENDAR_ID is not set');
    return process.env.CALENDAR_ID;
}

/** Busy periods between two instants, across the work and personal calendars. */
async function getBusy(accessToken, timeMin, timeMax) {
    const ids = [...new Set([calendarId(), process.env.PERSONAL_CALENDAR_ID].filter(Boolean))];
    const res = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            timeMin: timeMin.toISOString(),
            timeMax: timeMax.toISOString(),
            timeZone: TIMEZONE,
            items: ids.map((id) => ({ id })),
        }),
        signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS.freeBusy),
    });
    if (!res.ok) throw new Error(`FreeBusy API: ${res.status}`);
    const data = await res.json();

    return ids.flatMap((id) => {
        const cal = data?.calendars?.[id];
        // Google answers 200 and reports an unreadable calendar here. Reading that
        // as "nothing busy" would offer every hour of the day.
        if (!cal || cal.errors?.length) {
            throw new Error(`FreeBusy could not read a calendar: ${cal?.errors?.[0]?.reason || 'missing'}`);
        }
        return (cal.busy || []).map((b) => ({ start: new Date(b.start), end: new Date(b.end) }));
    });
}

const slotEnd = (start) => new Date(start.getTime() + SESSION_DURATION_MIN * 60000);
const isFree = (start, busy) => !busy.some((b) => start < b.end && slotEnd(start) > b.start);

/**
 * Get available 30-min appointment slots for the next 5 business days that have any.
 *
 * Hours are generated on the calendar's clock and labelled on the CALLER's clock.
 * `offset` is the caller's UTC offset on that day; a booking has to send it back,
 * so the time spoken and the time booked are the same instant.
 *
 * Throws when the calendar cannot be read. A made-up list of open hours is worse
 * than no list: the caller is promised a time nobody checked.
 *
 * @returns {Promise<{timezone: string, days: Array<{dayLabel: string, date: string, offset: string, times: string[]}>}>}
 */
async function getAvailableSlots(timezone) {
    const callerZone = resolveTimezone(timezone);
    const accessToken = await getAccessToken();
    const now = new Date();
    const earliest = new Date(now.getTime() + MIN_ADVANCE_MIN * 60000);
    const busy = await getBusy(accessToken, now, new Date(now.getTime() + SEARCH_DAYS * 86400000));

    const today = wallClock(now, TIMEZONE).date;
    const days = new Map();
    let daysFound = 0;

    for (let i = 0; i < SEARCH_DAYS && daysFound < DAYS_OFFERED; i++) {
        const day = new Date(Date.parse(`${today}T00:00:00Z`) + i * 86400000);
        if (day.getUTCDay() === 0 || day.getUTCDay() === 6) continue;
        const dateStr = day.toISOString().slice(0, 10);

        let found = false;
        for (let m = BUSINESS_HOURS.start * 60; m + SESSION_DURATION_MIN <= BUSINESS_HOURS.end * 60; m += SESSION_DURATION_MIN) {
            const start = instantAt(dateStr, m, TIMEZONE);
            if (start < earliest || !isFree(start, busy)) continue;
            found = true;

            // Grouped by the caller's own date, which can differ from the calendar's.
            const local = wallClock(start, callerZone);
            const key = `${local.date}${local.offset}`;
            if (!days.has(key)) {
                days.set(key, {
                    dayLabel: start.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: callerZone }),
                    date: local.date,
                    offset: local.offset,
                    times: [],
                });
            }
            days.get(key).times.push(start.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: callerZone }));
        }
        if (found) daysFound++;
    }

    return { timezone: callerZone, days: [...days.values()] };
}

/**
 * Read a date_time as an exact instant.
 *
 * It must carry a numeric offset ("2027-01-05T10:00:00-05:00"). Without one the
 * model has said "ten o'clock" and not whose. "Z" is refused too: models append it
 * to local times out of habit, and it would move a New York booking by five hours.
 */
function parseDateTime(dateTime) {
    const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?[+-]\d{2}:\d{2}$/.exec(String(dateTime).trim());
    const start = match ? new Date(String(dateTime).trim()) : null;
    if (!start || Number.isNaN(start.getTime())) {
        throw new SlotError('needs-offset', 'date_time must include a UTC offset');
    }
    // Spoken back exactly as the caller chose it, on their own clock.
    const friendlyTime = new Date(`${match[1]}:00Z`).toLocaleString('en-US', {
        weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC',
    });
    return { start, friendlyTime };
}

/** Refuse a time this service would not have offered, whatever the model asks for. */
function assertBookable(start, now = new Date()) {
    const { weekday, minuteOfDay } = wallClock(start, TIMEZONE);
    // The caller spends a few minutes choosing, so a slot that was just inside the
    // notice period when it was offered is still accepted.
    const earliest = now.getTime() + (MIN_ADVANCE_MIN - NOTICE_GRACE_MIN) * 60000;
    const inHours = minuteOfDay >= BUSINESS_HOURS.start * 60 &&
        minuteOfDay + SESSION_DURATION_MIN <= BUSINESS_HOURS.end * 60;

    if (start.getTime() < earliest) throw new SlotError('unavailable', 'too soon');
    if (weekday === 0 || weekday === 6 || !inHours) throw new SlotError('unavailable', 'outside bookable hours');
    if (start.getTime() % (SESSION_DURATION_MIN * 60000) !== 0) throw new SlotError('unavailable', 'not a bookable start time');
}

// Bookings run one at a time, so two callers choosing the same slot in the same
// second cannot both pass the free check. This covers one process, which is how the
// service is deployed; running a second instance would need a shared lock.
let bookingQueue = Promise.resolve();

/**
 * Book a 30-minute session on Google Calendar.
 * Creates event with attendees (sends email invites) and Google Meet link.
 *
 * Resolves only when Google has created the event. Every other outcome throws, so
 * no caller is told they are booked when they are not.
 */
function bookAppointment(details) {
    const booking = bookingQueue.then(() => createBooking(details));
    bookingQueue = booking.catch(() => {});
    return booking;
}

async function createBooking({ caller_name, caller_email, date_time, notes, demo, replaces }) {
    const { start, friendlyTime } = parseDateTime(date_time);
    assertBookable(start);

    const accessToken = await getAccessToken();
    const end = slotEnd(start);
    // `replaces` is the start of this caller's own booking: keeping that time while
    // correcting a detail must not fail because their old event occupies it.
    if (replaces !== start.getTime() && !isFree(start, await getBusy(accessToken, start, end))) {
        throw new SlotError('unavailable', 'already taken');
    }

    // Every persona books onto one calendar, so the title has to say which
    // demo took the call. The meeting is a CushLabs AI strategy consultation
    // in all cases — the caller reached a demonstration business, and that
    // is what the tag records. No label (Clara, or an assistant ID we
    // cannot resolve) reproduces exactly the title this service produced
    // before.
    const demoTag = demo ? ` (${demo})` : '';

    const eventBody = {
        summary: `AI Strategy Consultation — CushLabs${demoTag}: ${caller_name}`,
        description: `AI Strategy Consultation — CushLabs.ai${demo ? `\nDemo: ${demo}` : ''}\nName: ${caller_name}\nEmail: ${caller_email}${notes ? `\nNotes: ${notes}` : ''}`,
        start: { dateTime: start.toISOString(), timeZone: TIMEZONE },
        end: { dateTime: end.toISOString(), timeZone: TIMEZONE },
        attendees: [
            { email: caller_email },
            { email: COACH_EMAIL },
        ],
        conferenceData: {
            createRequest: {
                requestId: `cushlabs-voice-${Date.now()}-${Math.random().toString(36).substring(7)}`,
                conferenceSolutionKey: { type: 'hangoutsMeet' },
            },
        },
        reminders: {
            useDefault: false,
            overrides: [
                { method: 'email', minutes: 24 * 60 },
                { method: 'email', minutes: 60 },
            ],
        },
    };

    let res;
    let event;
    try {
        res = await fetch(
            `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId())}/events?conferenceDataVersion=1&sendUpdates=all`,
            {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${accessToken}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(eventBody),
                signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS.insert),
            }
        );
        if (res.ok) event = await res.json();
    } catch (err) {
        throw new SlotError('unconfirmed', `no answer to the event insert: ${err.message}`);
    }

    if (!res.ok) {
        throw new Error(`Calendar API ${res.status}: ${await res.text()}`);
    }
    if (!event?.id) {
        throw new SlotError('unconfirmed', 'Google answered without an event id');
    }

    const meetLink = event.hangoutLink ||
        event?.conferenceData?.entryPoints?.find(p => p?.uri)?.uri || null;

    console.log('[Calendar] Event created:', event.id, '| Meet:', meetLink);

    return {
        success: true,
        friendlyTime,
        meetLink,
        eventId: event.id,
        attendees: [caller_email, COACH_EMAIL],
    };
}

/** Remove an event and send its guests the cancellation. */
async function cancelEvent(eventId) {
    const res = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId())}/events/${encodeURIComponent(eventId)}?sendUpdates=all`,
        {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${await getAccessToken()}` },
            signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS.insert),
        }
    );
    // 410 means it was already gone, which is what was asked for.
    if (!res.ok && res.status !== 410) throw new Error(`Calendar API ${res.status} on delete`);
}

function pad(n) {
    return String(n).padStart(2, '0');
}

// getAccessToken is exported for services/outbound/owner-calendar.js, which books
// the outbound owner call through its own code path and shares only the access
// cache with this file.
module.exports = { getAvailableSlots, bookAppointment, cancelEvent, getAccessToken, SlotError, GOOGLE_TIMEOUT_MS };
