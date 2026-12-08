/**
 * The spend cap for outbound calling.
 *
 * Vapi has no spending limit, no monthly budget and no way to lower
 * concurrency (docs/COST-CONTROLS.md, read from the dashboard 2026-08-07). The
 * only ceiling the vendor offers is the prepaid credit balance, and only while
 * auto reload is off. So the cap that actually stops a batch lives here, in the
 * one code path that can place a call, and it is enforced BEFORE each dial.
 *
 * It is deliberately pessimistic: a call that has been reserved but has not
 * reported its cost yet is charged at its worst case. A runner that crashes
 * mid-call therefore leaves the budget smaller, never larger.
 */

// Vapi's own charge per minute. Measured on this account 2026-12-06 to 12-08:
// $0.110, $0.124 and $0.115 per minute. Rounded up.
const VAPI_USD_PER_MINUTE = 0.13;

// Twilio's rate to a Mexican mobile, read from the Twilio pricing API
// 2026-12-08 ($0.0473). Landlines are $0.016; the mobile rate is used for
// every call because a published number does not say which it is.
const TWILIO_USD_PER_MINUTE = 0.0473;

// Ceilings an environment variable may lower but never raise.
const HARD_MAX_CAMPAIGN_USD = 100;
const HARD_MAX_CALLS_PER_DAY = 30;
const HARD_MAX_CALL_SECONDS = 300;

const DEFAULT_CAMPAIGN_USD = 40;
const DEFAULT_CALLS_PER_DAY = 15;
const DEFAULT_CALL_SECONDS = 240;

/**
 * Read a non-negative number from the environment, clamped to a hard maximum.
 * A missing, blank or unparsable value yields the default; 0 is honoured and
 * means zero (the `Number(x) || fallback` form silently turns 0 into the
 * fallback, which is how OUTBOUND_CALLS_PER_DAY=0 failed to switch calling off
 * in August).
 */
function cappedFromEnv(name, fallback, hardMax, env = process.env) {
  const raw = env[name];
  if (raw === undefined || String(raw).trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return fallback;
  return Math.min(value, hardMax);
}

function limitsFromEnv(env = process.env) {
  return {
    campaignCapUsd: cappedFromEnv(
      "OUTBOUND_CAP_USD",
      DEFAULT_CAMPAIGN_USD,
      HARD_MAX_CAMPAIGN_USD,
      env,
    ),
    callsPerDay: Math.floor(
      cappedFromEnv(
        "OUTBOUND_MAX_CALLS_PER_DAY",
        DEFAULT_CALLS_PER_DAY,
        HARD_MAX_CALLS_PER_DAY,
        env,
      ),
    ),
    maxCallSeconds: Math.floor(
      cappedFromEnv(
        "OUTBOUND_MAX_CALL_SECONDS",
        DEFAULT_CALL_SECONDS,
        HARD_MAX_CALL_SECONDS,
        env,
      ),
    ),
  };
}

const roundCents = (usd) => Math.round(usd * 10000) / 10000;

/** The most one call can cost if it runs to its duration limit. */
function worstCaseCallUsd(maxCallSeconds) {
  const minutes = Math.ceil(maxCallSeconds / 60); // Twilio bills whole minutes
  return roundCents(minutes * (VAPI_USD_PER_MINUTE + TWILIO_USD_PER_MINUTE));
}

/**
 * What one recorded call counts for against the cap.
 * @param {{status: string, cost_usd: number|string|null, duration_seconds: number|null}} call
 */
function chargeForCall(call, maxCallSeconds) {
  const finished = call.status === "ended" || call.status === "error";
  const vapiCost =
    call.cost_usd === null || call.cost_usd === undefined
      ? null
      : Number(call.cost_usd);

  if (!finished || vapiCost === null || !Number.isFinite(vapiCost)) {
    // Reserved, in flight, or ended without a cost on record: assume the worst.
    return worstCaseCallUsd(maxCallSeconds);
  }
  const seconds = Number(call.duration_seconds) || 0;
  const twilio = Math.ceil(seconds / 60) * TWILIO_USD_PER_MINUTE;
  return roundCents(vapiCost + twilio);
}

function spentUsd(calls, maxCallSeconds) {
  return roundCents(
    calls.reduce((sum, c) => sum + chargeForCall(c, maxCallSeconds), 0),
  );
}

/**
 * May one more call be placed?
 * @returns {{ok: true, spentUsd: number, remainingUsd: number} | {ok: false, reason: string, spentUsd: number}}
 */
function checkBudget({ calls, callsToday, limits }) {
  const spent = spentUsd(calls, limits.maxCallSeconds);
  const next = worstCaseCallUsd(limits.maxCallSeconds);

  if (limits.campaignCapUsd <= 0 || limits.callsPerDay <= 0) {
    return { ok: false, reason: "calling-switched-off", spentUsd: spent };
  }
  if (callsToday >= limits.callsPerDay) {
    return { ok: false, reason: "daily-call-cap-reached", spentUsd: spent };
  }
  if (spent + next > limits.campaignCapUsd) {
    return { ok: false, reason: "campaign-spend-cap-reached", spentUsd: spent };
  }
  return {
    ok: true,
    spentUsd: spent,
    remainingUsd: roundCents(limits.campaignCapUsd - spent),
  };
}

module.exports = {
  VAPI_USD_PER_MINUTE,
  TWILIO_USD_PER_MINUTE,
  HARD_MAX_CAMPAIGN_USD,
  HARD_MAX_CALLS_PER_DAY,
  HARD_MAX_CALL_SECONDS,
  DEFAULT_CAMPAIGN_USD,
  DEFAULT_CALLS_PER_DAY,
  DEFAULT_CALL_SECONDS,
  cappedFromEnv,
  limitsFromEnv,
  worstCaseCallUsd,
  chargeForCall,
  spentUsd,
  checkBudget,
};
