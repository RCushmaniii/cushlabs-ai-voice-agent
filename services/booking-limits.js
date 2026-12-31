/**
 * Limits on what one visitor to the public web demo can book.
 *
 * Each client business has its own counters and its own maximums, so a busy demo
 * or another client can never use up its bookings.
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

/** One spelling per person: "+1 (404) 555-0100" and "404-555-0100" are the same. */
function contactKey(contact) {
  const text = String(contact).trim().toLowerCase();
  return text.includes("@") ? text : text.replace(/\D/g, "").slice(-10);
}

/**
 * Take a booking slot from the limits before booking.
 * @returns {Promise<{ok: boolean, release: () => Promise<void>}>} release() gives
 *          the slot back when nothing was booked.
 */
async function reserveBooking({ business, callId, contact }) {
  const own = business && !business.isDemo ? business : null;
  const prefix = own ? `${own.id}:` : "";
  const who = contactKey(contact);
  const limits = [
    [
      `${prefix}bookings:all`,
      own ? own.limits.bookingsPerDay : intFromEnv("BOOKINGS_PER_DAY", 10),
    ],
    [
      `${prefix}bookings:email:${who}`,
      own ? own.limits.bookingsPerContactPerDay : PER_EMAIL_PER_DAY,
    ],
  ];
  if (callId) limits.push([`${prefix}bookings:call:${callId}`, PER_CALL]);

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
