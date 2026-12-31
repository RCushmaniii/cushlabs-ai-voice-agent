/**
 * The permanent record of what every call asked for and what came of it.
 *
 * `voice_calls`       one row per finished call, whether or not anything was asked
 * `voice_requests`    one row per booking, cancellation or lead, written BEFORE
 *                     anything is sent to Google, so a crash or a lost reply
 *                     leaves something to recover from
 * `business_profiles` each client's settings
 *
 * Request status:
 *   pending      started; if it stays here the process stopped partway
 *   confirmed    the calendar event exists, or the lead was stored
 *   unconfirmed  sent to Google, no answer; the event may exist
 *   failed       nothing was booked
 *   replaced     the caller moved to a later booking in the same call
 *   cancelled    the event was removed
 *   duplicate    asked again for a booking already made
 *
 * `cleanup_event_id` holds an old event that should have been removed and was
 * not. `services/recovery.js` works through everything left open.
 */

const { neon } = require("@neondatabase/serverless");

// Together with Google's limits this stays inside the 20 seconds Vapi waits.
const DB_TIMEOUT_MS = 2500;
const MAX_ATTEMPTS = 10;
const FIRST_LOOK_S = 120; // long enough for the call itself to finish a request
const RETRY_S = 590;

let sql = null;
let ready = null;

function db() {
  if (!sql) {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
    sql = neon(process.env.DATABASE_URL);
  }
  return sql;
}

/** Create the tables once per process. Additive only; never alters or drops. */
function ensureTables() {
  ready ??= (async () => {
    const q = db();
    await q`
      CREATE TABLE IF NOT EXISTS business_profiles (
        id TEXT PRIMARY KEY,
        active BOOLEAN NOT NULL DEFAULT FALSE,
        profile JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`;
    await q`
      CREATE TABLE IF NOT EXISTS voice_requests (
        id BIGSERIAL PRIMARY KEY,
        business_id TEXT NOT NULL,
        call_id TEXT NOT NULL,
        request_key TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        details JSONB NOT NULL,
        starts_at TIMESTAMPTZ,
        event_id TEXT,
        cleanup_event_id TEXT,
        assigned_to TEXT,
        notified BOOLEAN,
        result TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (business_id, request_key)
      )`;
    await q`CREATE INDEX IF NOT EXISTS voice_requests_call ON voice_requests (business_id, call_id)`;
    await q`
      CREATE TABLE IF NOT EXISTS voice_calls (
        call_id TEXT PRIMARY KEY,
        business_id TEXT,
        assistant_id TEXT,
        channel TEXT,
        started_at TIMESTAMPTZ NOT NULL,
        duration_seconds INTEGER,
        cost_usd NUMERIC(10, 4),
        ended_reason TEXT,
        summary TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`;
  })().catch((err) => {
    ready = null; // let the next caller retry instead of caching a failure
    throw err;
  });
  return ready;
}

/** Run a query with a time limit, because a hung database would hold up the caller. */
async function run(work) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("database timed out")),
      DB_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([ensureTables().then(() => work(db())), limit]);
  } finally {
    clearTimeout(timer);
  }
}

// ── Business settings ─────────────────────────────────────────────────────

const activeProfiles = () =>
  run(async (q) =>
    (
      await q`SELECT id, profile FROM business_profiles WHERE active ORDER BY id`
    ).map((row) => ({ ...row.profile, id: row.id })),
  );

const saveProfile = (profile, active) =>
  run(
    (q) => q`
    INSERT INTO business_profiles (id, active, profile)
    VALUES (${profile.id}, ${active}, ${JSON.stringify(profile)}::jsonb)
    ON CONFLICT (id) DO UPDATE
      SET active = EXCLUDED.active, profile = EXCLUDED.profile, updated_at = NOW()`,
  );

// ── Requests ──────────────────────────────────────────────────────────────

/**
 * Record a request before acting on it.
 * @returns {Promise<{row: object, isNew: boolean}>} isNew is false when this
 *          exact request was already received, and `row` is then the first one.
 */
const begin = ({
  businessId,
  callId,
  key,
  kind,
  details,
  startsAt,
  eventId,
  assignedTo,
}) =>
  run(async (q) => {
    const [created] = await q`
      INSERT INTO voice_requests
        (business_id, call_id, request_key, kind, details, starts_at, event_id, assigned_to)
      VALUES (${businessId}, ${callId}, ${key}, ${kind}, ${JSON.stringify(details)}::jsonb,
              ${startsAt || null}, ${eventId || null}, ${assignedTo || null})
      ON CONFLICT (business_id, request_key) DO NOTHING
      RETURNING *`;
    if (created) return { row: created, isNew: true };
    const [row] = await q`
      SELECT * FROM voice_requests
      WHERE business_id = ${businessId} AND request_key = ${key}`;
    return { row, isNew: false };
  });

/** Change some fields of a request. Fields left out keep their value. */
const update = (id, { status, notified, result, cleanupEventId, notice }) =>
  run(
    (q) => q`
    UPDATE voice_requests SET
      status = COALESCE(${status ?? null}, status),
      notified = COALESCE(${notified ?? null}, notified),
      result = COALESCE(${result ?? null}, result),
      cleanup_event_id = CASE WHEN ${cleanupEventId === undefined}
        THEN cleanup_event_id ELSE ${cleanupEventId ?? null} END,
      details = details || ${JSON.stringify(notice ? { notice } : {})}::jsonb,
      updated_at = NOW()
    WHERE id = ${id}`,
  );

const setEventStatus = (businessId, eventId, status) =>
  run(
    (q) => q`
    UPDATE voice_requests SET status = ${status}, updated_at = NOW()
    WHERE business_id = ${businessId} AND event_id = ${eventId} AND kind = 'booking'`,
  );

/** The caller is keeping this event, so nothing still open may remove it. */
const keepEvent = (businessId, eventId) =>
  run(
    (q) => q`
    UPDATE voice_requests SET
      status = CASE WHEN kind = 'cancel' THEN 'failed' ELSE 'confirmed' END,
      cleanup_event_id = NULL, updated_at = NOW()
    WHERE business_id = ${businessId}
      AND ((kind = 'cancel' AND cleanup_event_id = ${eventId})
        OR (kind = 'booking' AND event_id = ${eventId}))`,
  );

/** Whether a removal is still wanted, asked just before doing it. */
const stillToRemove = (id, eventId) =>
  run(
    async (q) =>
      (
        await q`SELECT 1 FROM voice_requests WHERE id = ${id} AND cleanup_event_id = ${eventId}`
      ).length > 0,
  );

/** Bookings this call has made that may still be on the calendar, newest first. */
const bookingsInCall = (businessId, callId) =>
  run(
    (q) => q`
    SELECT * FROM voice_requests
    WHERE business_id = ${businessId} AND call_id = ${callId} AND kind = 'booking'
      AND status IN ('confirmed', 'unconfirmed', 'pending')
    ORDER BY id DESC`,
  );

/**
 * Requests that still need work, a batch at a time. Recent ones are left for the
 * call to finish, and ones that just failed are left for a while.
 * Automatic retries stop after MAX_ATTEMPTS; `all` includes those too, so that
 * nothing open is ever hidden from a person looking.
 */
const openRequests = ({ olderThanSeconds, all = false } = {}) => {
  const first = olderThanSeconds ?? FIRST_LOOK_S;
  const retry = olderThanSeconds ?? (all ? FIRST_LOOK_S : RETRY_S);
  return run(
    (q) => q`
    SELECT * FROM voice_requests
    WHERE (${all} OR attempts < ${MAX_ATTEMPTS})
      AND updated_at <= NOW() - make_interval(secs =>
        CASE WHEN attempts = 0 THEN ${first}::float8 ELSE ${retry}::float8 END)
      AND (status IN ('pending', 'unconfirmed') OR cleanup_event_id IS NOT NULL OR notified = FALSE)
    ORDER BY id LIMIT 200`,
  );
};

/**
 * Seconds until openRequests() will next return something, counting requests too
 * recent to be returned now. Null when nothing is left for automatic recovery.
 */
const nextDue = () =>
  run(async (q) => {
    const [{ due }] = await q`
      SELECT EXTRACT(EPOCH FROM MIN(updated_at + make_interval(secs =>
        CASE WHEN attempts = 0 THEN ${FIRST_LOOK_S}::float8 ELSE ${RETRY_S}::float8 END)) - NOW())::float8 AS due
      FROM voice_requests
      WHERE attempts < ${MAX_ATTEMPTS}
        AND (status IN ('pending', 'unconfirmed') OR cleanup_event_id IS NOT NULL OR notified = FALSE)`;
    return due === null ? null : Math.max(0, Number(due));
  });

/** @returns {Promise<boolean>} true when this was the last automatic try. */
const countAttempt = (id) =>
  run(async (q) => {
    const [row] = await q`
      UPDATE voice_requests SET attempts = attempts + 1, updated_at = NOW()
      WHERE id = ${id} RETURNING attempts`;
    return row?.attempts === MAX_ATTEMPTS;
  });

// ── Calls and usage ───────────────────────────────────────────────────────

/** Record a finished call. A repeated report changes nothing already known. */
const recordCall = (c) =>
  run(
    (q) => q`
    INSERT INTO voice_calls
      (call_id, business_id, assistant_id, channel, started_at, duration_seconds, cost_usd, ended_reason, summary)
    VALUES (${c.callId}, ${c.businessId || null}, ${c.assistantId || null}, ${c.channel || null},
            ${c.startedAt || new Date().toISOString()}, ${c.durationSeconds ?? null},
            ${c.costUsd ?? null}, ${c.endedReason || null}, ${c.summary || null})
    ON CONFLICT (call_id) DO UPDATE SET
      business_id = COALESCE(voice_calls.business_id, EXCLUDED.business_id),
      duration_seconds = COALESCE(EXCLUDED.duration_seconds, voice_calls.duration_seconds),
      cost_usd = COALESCE(EXCLUDED.cost_usd, voice_calls.cost_usd),
      ended_reason = COALESCE(EXCLUDED.ended_reason, voice_calls.ended_reason),
      summary = COALESCE(EXCLUDED.summary, voice_calls.summary)`,
  );

/** Minutes a business has used in the calendar month, on its own clock. */
const monthUsage = (businessId, timezone, at = new Date()) =>
  run(async (q) => {
    const [row] = await q`
      SELECT to_char(${at.toISOString()}::timestamptz AT TIME ZONE ${timezone}, 'YYYY-MM') AS month,
             COALESCE(SUM(duration_seconds), 0)::int AS seconds,
             COUNT(call_id)::int AS calls,
             (COUNT(*) FILTER (WHERE call_id IS NOT NULL AND duration_seconds IS NULL))::int AS unmeasured
      FROM voice_calls
      WHERE business_id = ${businessId}
        AND to_char(started_at AT TIME ZONE ${timezone}, 'YYYY-MM')
          = to_char(${at.toISOString()}::timestamptz AT TIME ZONE ${timezone}, 'YYYY-MM')`;
    return { ...row, minutes: Math.ceil(row.seconds / 60) };
  });

/** Every call since a date with what came of it. No request is an outcome too. */
const callOutcomes = (businessId, since) =>
  run(
    (q) => q`
    SELECT c.call_id, c.started_at, c.channel, c.duration_seconds, c.ended_reason,
           COALESCE(string_agg(r.kind || ':' || r.status, ', ' ORDER BY r.id), 'no request') AS outcome
    FROM voice_calls c
    LEFT JOIN voice_requests r ON r.call_id = c.call_id AND r.business_id = c.business_id
    WHERE c.business_id = ${businessId} AND c.started_at >= ${since}
    GROUP BY c.call_id ORDER BY c.started_at`,
  );

const knownCalls = (ids) =>
  run(async (q) =>
    (await q`SELECT call_id FROM voice_calls WHERE call_id = ANY(${ids})`).map(
      (r) => r.call_id,
    ),
  );

module.exports = {
  activeProfiles,
  saveProfile,
  begin,
  update,
  setEventStatus,
  keepEvent,
  stillToRemove,
  bookingsInCall,
  openRequests,
  nextDue,
  countAttempt,
  recordCall,
  monthUsage,
  callOutcomes,
  knownCalls,
};
