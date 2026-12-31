/**
 * Limits on what one visitor to the public web demo can book.
 *
 * A booking arrives from Vapi, not from the visitor's browser, so there is no
 * visitor IP to limit. The limits are per call, per email address, and a daily
 * total across everyone, which is the one that cannot be walked around.
 */

const { redisConfigured, intFromEnv } = require("./rate-limit");

const DAY = 86400;
const PER_CALL = 1;
const PER_EMAIL_PER_DAY = 2;

let redis = null;
if (redisConfigured) {
  const { Redis } = require("@upstash/redis");
  redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
  });
}

// Used when Redis is missing or unreachable, so the limits still apply.
const memory = new Map();

async function add(key, by) {
  if (redis) {
    try {
      const n = await redis.incrby(`limit:${key}`, by);
      if (n === by && by > 0) await redis.expire(`limit:${key}`, DAY);
      return n;
    } catch (err) {
      console.error(
        `[Limits] Redis failed, counting in process: ${err.message}`,
      );
    }
  }
  const now = Date.now();
  let entry = memory.get(key);
  if (!entry || now - entry.start >= DAY * 1000) {
    entry = { start: now, count: 0 };
    memory.set(key, entry);
  }
  entry.count += by;
  return entry.count;
}

/** Count one use of `name` today and say whether it is within `max`. */
async function allow(name, max) {
  return (await add(name, 1)) <= max;
}

/**
 * Take a booking slot from the limits before booking.
 * @returns {Promise<{ok: boolean, release: () => Promise<void>}>} release() gives
 *          the slot back when nothing was booked.
 */
async function reserveBooking({ callId, email }) {
  const limits = [
    ["bookings:all", intFromEnv("BOOKINGS_PER_DAY", 10)],
    [`bookings:email:${String(email).trim().toLowerCase()}`, PER_EMAIL_PER_DAY],
  ];
  if (callId && callId !== "unknown")
    limits.push([`bookings:call:${callId}`, PER_CALL]);

  const taken = [];
  const release = async () => {
    for (const key of taken) await add(key, -1);
  };
  for (const [key, max] of limits) {
    taken.push(key);
    if ((await add(key, 1)) > max) {
      await release();
      return { ok: false, release: async () => {} };
    }
  }
  return { ok: true, release };
}

module.exports = { allow, reserveBooking };
