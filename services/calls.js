/**
 * Accounting for finished calls: one row each, and each client's minutes.
 *
 * Nothing here ends a call. Vapi answers the phone before this service is asked
 * anything, so going over the allowance raises an alert and the caller is still
 * helped. Diverting calls needs Vapi's assistant-request webhook, which belongs
 * to the telephone phase.
 */

const ledger = require("./ledger");
const recovery = require("./recovery");
const { resolveBusiness } = require("./businesses");
const { notifyOwner } = require("./notify");

/** Seconds a call lasted, or null when Vapi did not say. Never guessed. */
function durationOf({ durationSeconds, startedAt, endedAt }) {
  if (Number.isFinite(durationSeconds)) return Math.round(durationSeconds);
  const seconds = (new Date(endedAt) - new Date(startedAt)) / 1000;
  return startedAt && endedAt && seconds >= 0 ? Math.round(seconds) : null;
}

/** The row for a finished call, from an end-of-call message or a Vapi call record. */
async function store(message) {
  const call = message.call || {};
  const { business, assistantId, refused } = await resolveBusiness(message);
  if (refused) console.error(`[Calls] ${call.id} has no business: ${refused}`);
  await ledger.recordCall({
    callId: call.id,
    businessId: business?.id,
    assistantId,
    channel: call.type,
    startedAt: message.startedAt || call.startedAt || call.createdAt,
    durationSeconds: durationOf({ ...call, ...message }),
    costUsd: message.cost ?? call.cost,
    endedReason: message.endedReason,
    // A demo caller's summary is kept with the lead already.
    summary: business?.isDemo ? null : message.summary,
  });
  return business;
}

async function recordFinishedCall(message) {
  try {
    const business = await store(message);
    if (business && !business.isDemo)
      await checkUsage(business, message.call.id);
  } catch (err) {
    // Vapi sends this report once. `node scripts/recover.js --calls` compares
    // Vapi's own list with the ledger and fills the gap.
    console.error(`[Calls] NOT RECORDED: ${message.call.id}: ${err.message}`);
  }
}

/** One alert a month at the warning level and one at the allowance. */
async function checkUsage(business, callId) {
  const { minutesPerMonth, warnAtMinutes } = business.limits;
  const { month, minutes } = await ledger.monthUsage(
    business.id,
    business.timezone,
  );
  const reached = [
    ["allowance", minutesPerMonth],
    ["warning", warnAtMinutes],
  ].find(([, level]) => minutes >= level);
  if (!reached) return;

  const notice = {
    subject: `${business.name} has used ${minutes} of ${minutesPerMonth} minutes`,
    fields: { notes: `Month: ${month}. Calls are still being answered.` },
  };
  const { row, isNew } = await ledger.begin({
    businessId: business.id,
    callId,
    key: `usage:${month}:${reached[0]}`,
    kind: "usage",
    details: { notice },
    assignedTo: business.escalation[0].name,
  });
  if (!isNew) return;
  const notified = await notifyOwner(notice.subject, notice.fields, business);
  await ledger.update(row.id, { status: "confirmed", notified });
  recovery.schedule();
}

/** Add calls Vapi knows about that the ledger does not. Reading Vapi is free. */
async function recordMissingCalls(calls) {
  const finished = calls.filter((c) => c.status === "ended");
  const known = new Set(await ledger.knownCalls(finished.map((c) => c.id)));
  const missing = finished.filter((c) => !known.has(c.id));
  for (const call of missing) {
    await store({ call, endedReason: call.endedReason, summary: call.summary });
  }
  return missing.map((c) => c.id);
}

module.exports = { recordFinishedCall, recordMissingCalls };
