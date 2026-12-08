/**
 * The pre-dial gate. Every outbound call passes through `preflight` and is
 * placed only if it returns ok. It is a pure function of its inputs so the
 * decision can be tested against real cases without a database, a clock or a
 * phone carrier.
 *
 * Order matters: the checks that protect people (do-not-call, published
 * numbers only, calling hours) run before the checks that protect money.
 */

const { normalizeMxNumber } = require("./phone");
const { timezoneForCity, checkCallingWindow } = require("./hours");
const { checkBudget } = require("./budget");

const MAX_ATTEMPTS_PER_BUSINESS = 3;

// A business in one of these states is finished and is never dialed again.
const TERMINAL_STATUSES = new Set([
  "booked",
  "contact_captured",
  "not_interested",
  "do_not_call",
  "wrong_number",
  "closed",
]);

/**
 * @param {object} prospect  A row of outbound_prospects.
 * @param {object} ctx
 * @param {Date}   ctx.now
 * @param {Set<string>} ctx.doNotCall        E.164 numbers on the do-not-call list.
 * @param {Array}  ctx.callsForProspect      This business's earlier outbound_calls rows.
 * @param {Array}  ctx.campaignCalls         Every outbound_calls row in the campaign.
 * @param {number} ctx.callsToday            Calls already placed today, all businesses.
 * @param {object} ctx.limits                From budget.limitsFromEnv().
 * @returns {{ok: true, e164: string, timezone: string, attempt: number, localDate: string}
 *          | {ok: false, code: string, detail?: string}}
 */
function preflight(prospect, ctx) {
  const phone = normalizeMxNumber(prospect.phone_e164 || prospect.phone || "");
  if (!phone.ok)
    return { ok: false, code: "invalid-phone", detail: phone.reason };

  if (ctx.doNotCall.has(phone.e164)) return { ok: false, code: "do-not-call" };

  if (!/^https?:\/\/\S+\.\S+/i.test(String(prospect.phone_source_url || ""))) {
    // Only a number the business itself publishes may be called. The source
    // URL is the evidence; without it the number is treated as private.
    return { ok: false, code: "number-not-published" };
  }

  if (!prospect.approved_at) return { ok: false, code: "not-approved" };

  if (TERMINAL_STATUSES.has(prospect.status)) {
    return { ok: false, code: "finished", detail: prospect.status };
  }

  const timezone = prospect.timezone || timezoneForCity(prospect.city);
  if (!timezone)
    return {
      ok: false,
      code: "unknown-city",
      detail: String(prospect.city || ""),
    };

  const window = checkCallingWindow(ctx.now, timezone);
  if (!window.ok)
    return { ok: false, code: window.reason, detail: window.localDate };

  const earlier = ctx.callsForProspect || [];
  if (earlier.length >= MAX_ATTEMPTS_PER_BUSINESS) {
    return { ok: false, code: "max-attempts-reached" };
  }
  if (earlier.some((c) => c.status === "dialing")) {
    return { ok: false, code: "call-in-flight" };
  }
  if (earlier.some((c) => c.local_date === window.localDate)) {
    // One attempt per business per day. A front desk called twice before lunch
    // remembers the company for the wrong reason.
    return { ok: false, code: "already-called-today" };
  }

  const budget = checkBudget({
    calls: ctx.campaignCalls || [],
    callsToday: ctx.callsToday || 0,
    limits: ctx.limits,
  });
  if (!budget.ok)
    return {
      ok: false,
      code: budget.reason,
      detail: `spent $${budget.spentUsd}`,
    };

  return {
    ok: true,
    e164: phone.e164,
    timezone,
    attempt: earlier.length + 1,
    localDate: window.localDate,
  };
}

module.exports = { preflight, MAX_ATTEMPTS_PER_BUSINESS, TERMINAL_STATUSES };
