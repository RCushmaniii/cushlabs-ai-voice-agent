/**
 * The batch runner: decides which approved businesses may be called right now,
 * and, only when told to go live, calls them one at a time.
 *
 * One call at a time is deliberate. Robert's capacity for owner calls is the
 * limit of the selling test, not the dialing speed, and a serial runner cannot
 * overshoot the spend cap by more than the one call in flight.
 */

const { preflight } = require("./gate");
const { localParts, greetingFor } = require("./hours");
const { detectDoNotCall } = require("./dnc-detect");
const { VOICEMAIL_MESSAGE } = require("./script");

const HARD_MAX_PER_RUN = 10;
const POLL_MS = 4000;
const PAUSE_BETWEEN_CALLS_MS = 15000;
const HOME_TIMEZONE = "America/Mexico_City";

const fill = (template, vars) =>
  template.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? "");

function callsPlacedToday(calls, now) {
  const today = localParts(now, HOME_TIMEZONE).date;
  return calls.filter(
    (c) => localParts(new Date(c.created_at), HOME_TIMEZONE).date === today,
  ).length;
}

function buildContext({ prospect, calls, doNotCall, now, limits }) {
  return {
    now,
    doNotCall,
    callsForProspect: calls.filter((c) => c.prospect_id === prospect.id),
    campaignCalls: calls,
    callsToday: callsPlacedToday(calls, now),
    limits,
  };
}

/**
 * Decide, without calling anyone, what a run would do.
 * @returns {{eligible: Array, skipped: Array}}
 */
function planBatch({ prospects, calls, doNotCall, now, limits, limit }) {
  const max = Math.max(0, Math.min(Number(limit) || 0, HARD_MAX_PER_RUN));
  const eligible = [];
  const skipped = [];

  // Businesses never called come first, then the ones with fewest attempts.
  const attempts = (p) => calls.filter((c) => c.prospect_id === p.id).length;
  const ordered = [...prospects].sort(
    (a, b) => attempts(a) - attempts(b) || a.id - b.id,
  );

  for (const prospect of ordered) {
    const verdict = preflight(
      prospect,
      buildContext({ prospect, calls, doNotCall, now, limits }),
    );
    if (!verdict.ok) {
      skipped.push({ prospect, code: verdict.code, detail: verdict.detail });
    } else if (eligible.length < max) {
      eligible.push({ prospect, verdict });
    } else {
      skipped.push({ prospect, code: "over-run-limit" });
    }
  }
  return { eligible, skipped };
}

function buildCallRequest({
  prospect,
  verdict,
  now,
  assistantId,
  phoneNumberId,
  limits,
  campaign,
  rowId,
}) {
  const greeting = greetingFor(now, verdict.timezone);
  const vars = {
    business_name: prospect.business_name,
    city: prospect.city,
    greeting_es: greeting.es,
    greeting_en: greeting.en,
    owner_name: prospect.owner_name || "no se conoce el nombre",
  };
  return {
    assistantId,
    phoneNumberId,
    customer: {
      number: verdict.e164,
      name: String(prospect.business_name).slice(0, 40),
    },
    metadata: { campaign, prospectId: prospect.id, outboundCallRow: rowId },
    assistantOverrides: {
      variableValues: vars,
      maxDurationSeconds: limits.maxCallSeconds,
      // A voicemail is left once per business. Later attempts hang up.
      ...(verdict.attempt === 1
        ? { voicemailMessage: fill(VOICEMAIL_MESSAGE, vars) }
        : {}),
    },
  };
}

function outcomeFrom(call, structured) {
  if (structured?.outcome) return structured.outcome;
  const reason = String(call.endedReason || "");
  if (/voicemail/.test(reason)) return "voicemail";
  if (/no-answer|busy|did-not-answer|failed-to-connect/.test(reason))
    return "no_answer_or_hangup";
  return "other";
}

/** Record a finished call and apply its consequences. */
async function settleCall({ store, rowId, prospect, phone, call }) {
  const structured = call.analysis?.structuredData || null;
  const transcript = call.transcript || call.artifact?.transcript || "";
  const started = call.startedAt ? new Date(call.startedAt) : null;
  const ended = call.endedAt ? new Date(call.endedAt) : null;
  const outcome = outcomeFrom(call, structured);

  await store.finishCall(rowId, {
    status: "ended",
    endedReason: call.endedReason,
    outcome,
    ownerReached:
      typeof structured?.owner_reached === "boolean"
        ? structured.owner_reached
        : null,
    costUsd: typeof call.cost === "number" ? call.cost : null,
    durationSeconds:
      started && ended ? Math.round((ended - started) / 1000) : 0,
    recordingUrl: call.recordingUrl || call.artifact?.recordingUrl || null,
    transcript,
    summary: call.analysis?.summary || call.summary || null,
    structured,
  });

  // Do-not-call: the model's own flag, or the words themselves. Either is enough.
  const scan = detectDoNotCall(transcript);
  if (
    structured?.do_not_call_requested === true ||
    outcome === "do_not_call" ||
    scan.requested
  ) {
    await store.addDoNotCall({
      phone,
      reason: scan.match || "flagged by call analysis",
      source: scan.requested ? "transcript-scan" : "call-analysis",
      callId: call.id,
    });
    return { outcome: "do_not_call", doNotCall: true };
  }

  const row = await store.findCallByVapiId(call.id);
  let status = "called";
  if (row?.booked_slot) status = "booked";
  else if (row?.owner_email || row?.owner_whatsapp) status = "contact_captured";
  else if (outcome === "not_interested" || outcome === "wrong_number")
    status = outcome;
  await store.setProspectStatus(prospect.id, status);

  return { outcome, doNotCall: false, status };
}

/**
 * @param {object} deps
 * @param {object} deps.store   services/outbound/store
 * @param {object} deps.vapi    services/outbound/vapi
 * @param {() => Date} deps.now
 * @param {(ms: number) => Promise<void>} deps.sleep
 * @param {(line: string) => void} deps.log
 * @param {object} opts
 * @param {boolean} opts.live   Without it nothing is dialed.
 */
async function runBatch(
  { store, vapi, now, sleep, log },
  { live, limit, campaign, limits, assistantId, phoneNumberId },
) {
  const load = async () => ({
    prospects: await store.listProspects(),
    calls: await store.listCalls(campaign),
    doNotCall: new Set((await store.listDoNotCall()).map((r) => r.phone_e164)),
  });

  const plan = planBatch({ ...(await load()), now: now(), limits, limit });
  const results = [];

  if (!live) return { live: false, plan, results };
  if (!assistantId || !phoneNumberId) {
    throw new Error(
      "A live run needs OUTBOUND_ASSISTANT_ID and OUTBOUND_PHONE_NUMBER_ID",
    );
  }

  let consecutiveErrors = 0;

  for (const [index, item] of plan.eligible.entries()) {
    // Everything is re-read and re-decided immediately before each dial: a
    // business that said "don't call again" two minutes ago, on another line of
    // the same clinic group, must not be dialed because an earlier plan said so.
    const fresh = await load();
    const prospect = fresh.prospects.find((p) => p.id === item.prospect.id);
    const verdict = prospect
      ? preflight(
          prospect,
          buildContext({
            prospect,
            calls: fresh.calls,
            doNotCall: fresh.doNotCall,
            now: now(),
            limits,
          }),
        )
      : { ok: false, code: "prospect-removed" };

    if (!verdict.ok) {
      log(
        `skip  #${item.prospect.id} ${item.prospect.business_name}: ${verdict.code}`,
      );
      results.push({ prospectId: item.prospect.id, skipped: verdict.code });
      if (/cap-reached|switched-off/.test(verdict.code)) break;
      continue;
    }

    const rowId = await store.reserveCall({
      prospectId: prospect.id,
      phone: verdict.e164,
      campaign,
      attempt: verdict.attempt,
      localDate: verdict.localDate,
    });

    let call;
    try {
      call = await vapi.createCall(
        buildCallRequest({
          prospect,
          verdict,
          now: now(),
          assistantId,
          phoneNumberId,
          limits,
          campaign,
          rowId,
        }),
      );
      await store.attachVapiCall(rowId, call.id);
      consecutiveErrors = 0;
    } catch (err) {
      // Nothing was dialed, so nothing was spent: record the error at zero cost.
      await store.finishCall(rowId, {
        status: "error",
        endedReason: String(err.message).slice(0, 300),
        costUsd: 0,
        durationSeconds: 0,
      });
      log(`ERROR #${prospect.id} ${prospect.business_name}: ${err.message}`);
      results.push({ prospectId: prospect.id, error: err.message });
      if (++consecutiveErrors >= 2)
        throw new Error("Two calls in a row failed to start. Batch stopped.");
      continue;
    }

    log(
      `dial  #${prospect.id} ${prospect.business_name} (${prospect.city}), attempt ${verdict.attempt}`,
    );

    const deadline = now().getTime() + (limits.maxCallSeconds + 120) * 1000;
    while (call.status !== "ended" && now().getTime() < deadline) {
      await sleep(POLL_MS);
      call = await vapi.getCall(call.id);
    }
    if (call.status !== "ended") {
      // Left as 'dialing': it keeps counting at worst case against the cap and
      // blocks another attempt on this business until a person looks at it.
      throw new Error(
        `Call ${call.id} did not end within its limit. Batch stopped; check it in Vapi.`,
      );
    }
    // Vapi fills in cost and analysis a few seconds after the call ends.
    for (
      let i = 0;
      i < 4 && (typeof call.cost !== "number" || !call.analysis);
      i++
    ) {
      await sleep(POLL_MS);
      call = await vapi.getCall(call.id);
    }

    const settled = await settleCall({
      store,
      rowId,
      prospect,
      phone: verdict.e164,
      call,
    });
    log(
      `ended #${prospect.id}: ${settled.outcome} | ${call.endedReason} | $${call.cost ?? "?"}`,
    );
    results.push({ prospectId: prospect.id, vapiCallId: call.id, ...settled });

    if (index < plan.eligible.length - 1) await sleep(PAUSE_BETWEEN_CALLS_MS);
  }

  return { live: true, plan, results };
}

module.exports = {
  HARD_MAX_PER_RUN,
  planBatch,
  buildCallRequest,
  settleCall,
  runBatch,
  callsPlacedToday,
};
