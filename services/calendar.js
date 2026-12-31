/**
 * Google Calendar service for appointment scheduling.
 * Uses OAuth2 refresh token flow (same credentials as cushlabs booking system).
 *
 * Every function takes the business whose calendar it works on, from
 * services/businesses.js. There is no default: a call that forgets to say which
 * business must fail, not book on somebody else's calendar.
 */

const { hoursOn } = require('./businesses');

const NOTICE_GRACE_MIN = 30;
const SEARCH_DAYS = 21;
const DAYS_OFFERED = 5;
const COACH_EMAIL = process.env.COACH_EMAIL || 'rcushmaniii@gmail.com';

// Without a limit a hung request waits for minutes, and bookings queue behind it.
// A booking makes all three calls, so together they stay under the 20 seconds
// Vapi waits for a tool result.
const GOOGLE_TIMEOUT_MS = { token: 5000, freeBusy: 5000, insert: 8000, lookup: 3000, remove: 4000 };

// Past this point an answer would reach Vapi too late to be spoken, so nothing
// new is sent to the calendar. Waiting behind another booking counts.
const LATEST_INSERT_MS = 9000;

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

/** The caller's zone if it is one we can compute with, otherwise the business's own. */
function resolveTimezone(business, timezone) {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: timezone || business.timezone });
        return timezone || business.timezone;
    } catch {
        console.warn(`[Calendar] Unknown timezone "${timezone}", using ${business.timezone}`);
        return business.timezone;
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

function calendarOf(business) {
    if (!business?.calendarId) throw new Error('No calendar is set for this business');
    return business.calendarId;
}

const eventUrl = (business, eventId) =>
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarOf(business))}/events/${encodeURIComponent(eventId)}`;

/** Busy periods between two instants, across every calendar the business is held to. */
async function getBusy(business, accessToken, timeMin, timeMax) {
    const ids = [...new Set([calendarOf(business), ...(business.busyCalendarIds || [])])];
    const res = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            timeMin: timeMin.toISOString(),
            timeMax: timeMax.toISOString(),
            timeZone: business.timezone,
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

const slotEnd = (business, start) => new Date(start.getTime() + business.appointment.minutes * 60000);
const isFree = (business, start, busy) => !busy.some((b) => start < b.end && slotEnd(business, start) > b.start);

/**
 * Get available appointment slots for the next 5 business days that have any.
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
async function getAvailableSlots(business, timezone) {
    const callerZone = resolveTimezone(business, timezone);
    const { minutes: length, noticeMinutes } = business.appointment;
    const accessToken = await getAccessToken();
    const now = new Date();
    const earliest = new Date(now.getTime() + noticeMinutes * 60000);
    const busy = await getBusy(business, accessToken, now, new Date(now.getTime() + SEARCH_DAYS * 86400000));

    const today = wallClock(now, business.timezone).date;
    const days = new Map();
    let daysFound = 0;

    for (let i = 0; i < SEARCH_DAYS && daysFound < DAYS_OFFERED; i++) {
        const day = new Date(Date.parse(`${today}T00:00:00Z`) + i * 86400000);
        const hours = hoursOn(business, day.getUTCDay());
        if (!hours) continue;
        const dateStr = day.toISOString().slice(0, 10);

        let found = false;
        for (let m = hours.open; m + length <= hours.close; m += length) {
            const start = instantAt(dateStr, m, business.timezone);
            if (start < earliest || !isFree(business, start, busy)) continue;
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
function assertBookable(business, start, now = new Date()) {
    const { weekday, minuteOfDay } = wallClock(start, business.timezone);
    const { minutes: length, noticeMinutes } = business.appointment;
    // The caller spends a few minutes choosing, so a slot that was just inside the
    // notice period when it was offered is still accepted.
    const earliest = now.getTime() + Math.max(0, noticeMinutes - NOTICE_GRACE_MIN) * 60000;
    const hours = hoursOn(business, weekday);

    if (start.getTime() < earliest) throw new SlotError('unavailable', 'too soon');
    if (!hours || minuteOfDay < hours.open || minuteOfDay + length > hours.close) {
        throw new SlotError('unavailable', 'outside bookable hours');
    }
    if (start.getTime() % 60000 !== 0 || (minuteOfDay - hours.open) % length !== 0) {
        throw new SlotError('unavailable', 'not a bookable start time');
    }
}

// Bookings on one calendar run one at a time, so two callers choosing the same slot in the same
// second cannot both pass the free check. This covers one process, which is how the
// service is deployed; running a second instance would need a shared lock.
const bookingQueues = new Map();

/**
 * Book an appointment on the business's Google Calendar.
 * `event_id` is chosen by whoever calls this, so an event whose confirmation was
 * lost can be looked up afterwards with findEvent().
 *
 * Resolves only when Google has created the event. Every other outcome throws, so
 * no caller is told they are booked when they are not.
 */
function bookAppointment(business, details) {
    const startedAt = details.started_at ?? Date.now();
    const queue = bookingQueues.get(business.id) || Promise.resolve();
    const booking = queue.then(() => createBooking(business, details, startedAt));
    bookingQueues.set(business.id, booking.catch(() => {}));
    return booking;
}

/** The event as the demos have always written it. */
function demoEvent({ caller_name, caller_email, notes, demo }) {
    // Every persona books onto one calendar, so the title has to say which
    // demo took the call. The meeting is a CushLabs AI strategy consultation
    // in all cases — the caller reached a demonstration business, and that
    // is what the tag records. No label (Clara) means no tag.
    const demoTag = demo ? ` (${demo})` : '';
    return {
        summary: `AI Strategy Consultation — CushLabs${demoTag}: ${caller_name}`,
        description: `AI Strategy Consultation — CushLabs.ai${demo ? `\nDemo: ${demo}` : ''}\nName: ${caller_name}\nEmail: ${caller_email}${notes ? `\nNotes: ${notes}` : ''}`,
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
    };
}

/** A client's event: a visit, with no video link and no CushLabs name on it. */
function clientEvent(business, { caller_name, caller_email, caller_phone, service, service_area, notes }) {
    const lines = [
        ['Name', caller_name], ['Phone', caller_phone], ['Email', caller_email],
        ['Service', service], ['Area', service_area], ['Notes', notes],
    ];
    return {
        summary: `${business.appointment.title}: ${caller_name}`,
        description: [business.name, ...lines.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`)].join('\n'),
        attendees: caller_email ? [{ email: caller_email }] : [],
    };
}

async function createBooking(business, details, startedAt) {
    const { date_time, replaces, event_id } = details;
    const { start, friendlyTime } = parseDateTime(date_time);
    assertBookable(business, start);

    const accessToken = await getAccessToken();
    const end = slotEnd(business, start);
    // `replaces` is the start of this caller's own booking: keeping that time while
    // correcting a detail must not fail because their old event occupies it.
    if (replaces !== start.getTime() && !isFree(business, start, await getBusy(business, accessToken, start, end))) {
        throw new SlotError('unavailable', 'already taken');
    }

    if (Date.now() - startedAt > LATEST_INSERT_MS) {
        throw new Error('the calendar was too slow, so nothing was sent to it');
    }

    const eventBody = {
        ...(event_id ? { id: event_id } : {}),
        ...(business.isDemo ? demoEvent(details) : clientEvent(business, details)),
        start: { dateTime: start.toISOString(), timeZone: business.timezone },
        end: { dateTime: end.toISOString(), timeZone: business.timezone },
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
            `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarOf(business))}/events?conferenceDataVersion=1&sendUpdates=all`,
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

    if (res.status === 409 && event_id) {
        // Our own ID is already on the calendar: this is the same booking, sent twice.
        event = await findEvent(business, event_id);
    } else if (res.status >= 500) {
        // Google may have saved the event before it failed.
        throw new SlotError('unconfirmed', `Calendar API ${res.status}: ${await res.text()}`);
    } else if (!res.ok) {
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
    };
}

/** Remove an event and send its guests the cancellation. */
async function cancelEvent(business, eventId) {
    const res = await fetch(`${eventUrl(business, eventId)}?sendUpdates=all`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${await getAccessToken()}` },
        signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS.remove),
    });
    // 410 means it was already gone, which is what was asked for. 404 is not
    // success: Google also answers 404 when it has lost access to the calendar.
    if (!res.ok && res.status !== 410) throw new Error(`Calendar API ${res.status} on delete`);
}

/**
 * Whether an event is on the calendar. Null means it is definitely not; a
 * calendar that cannot be read throws instead.
 */
async function findEvent(business, eventId) {
    const accessToken = await getAccessToken();
    const res = await fetch(eventUrl(business, eventId), {
        method: 'GET',
        headers: { 'Authorization': `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS.lookup),
    });
    if (res.ok) {
        const event = await res.json();
        return event?.id && event.status !== 'cancelled' ? event : null;
    }
    if (res.status === 410) return null;
    if (res.status !== 404) throw new Error(`Calendar API ${res.status} on lookup`);
    // A 404 is "no such event" only if the calendar itself still answers.
    const now = new Date();
    await getBusy(business, accessToken, now, new Date(now.getTime() + 3600000));
    return null;
}

/** A date_time as it is said aloud, on the clock it was chosen on. */
const spokenTime = (dateTime) => parseDateTime(dateTime).friendlyTime;

function pad(n) {
    return String(n).padStart(2, '0');
}

// getAccessToken is exported for services/outbound/owner-calendar.js, which books
// the outbound owner call through its own code path and shares only the access
// cache with this file.
module.exports = { getAvailableSlots, bookAppointment, cancelEvent, findEvent, spokenTime, getAccessToken, SlotError, GOOGLE_TIMEOUT_MS };
