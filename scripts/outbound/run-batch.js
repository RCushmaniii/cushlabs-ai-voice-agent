#!/usr/bin/env node
/**
 * Call a small batch of approved businesses, one at a time.
 *
 *   node scripts/outbound/run-batch.js --limit 5            (dry run: dials nobody)
 *   node scripts/outbound/run-batch.js --limit 5 --live     (places the calls)
 *
 * A dry run is the default and prints exactly who would be called and why
 * everyone else would be skipped. --limit is capped at 10 per run in code.
 *
 * Environment:
 *   OUTBOUND_ASSISTANT_ID       the setter assistant (scripts/outbound/create-assistant.js)
 *   OUTBOUND_PHONE_NUMBER_ID    the Vapi phone number to call from
 *   OUTBOUND_CAP_USD            campaign spend cap (default 40, hard maximum 100)
 *   OUTBOUND_MAX_CALLS_PER_DAY  default 15, hard maximum 30; 0 switches calling off
 *   OUTBOUND_MAX_CALL_SECONDS   default 240, hard maximum 300
 */

const store = require("../../services/outbound/store");
const vapi = require("../../services/outbound/vapi");
const {
  limitsFromEnv,
  spentUsd,
  worstCaseCallUsd,
} = require("../../services/outbound/budget");
const { runBatch } = require("../../services/outbound/runner");

const CAMPAIGN = "selling-test-2026-12";

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

async function main() {
  const live = process.argv.includes("--live");
  const limit = Number(arg("--limit", "5"));
  const limits = limitsFromEnv();

  const before = await store.listCalls(CAMPAIGN);
  console.log(`campaign ${CAMPAIGN} | ${live ? "LIVE" : "dry run"}`);
  console.log(
    `cap $${limits.campaignCapUsd} | counted so far $${spentUsd(before, limits.maxCallSeconds)} | ` +
      `worst case per call $${worstCaseCallUsd(limits.maxCallSeconds)} | ` +
      `max ${limits.callsPerDay} calls/day | max ${limits.maxCallSeconds}s per call`,
  );

  const out = await runBatch(
    {
      store,
      vapi,
      now: () => new Date(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      log: (line) => console.log(line),
    },
    {
      live,
      limit,
      campaign: CAMPAIGN,
      limits,
      assistantId: process.env.OUTBOUND_ASSISTANT_ID,
      phoneNumberId: process.env.OUTBOUND_PHONE_NUMBER_ID,
    },
  );

  if (!live) {
    console.log(`\nWould call ${out.plan.eligible.length}:`);
    for (const e of out.plan.eligible) {
      console.log(
        `  #${e.prospect.id} ${e.prospect.business_name} (${e.prospect.city}), attempt ${e.verdict.attempt}`,
      );
    }
    console.log(`\nWould skip ${out.plan.skipped.length}:`);
    for (const s of out.plan.skipped) {
      console.log(
        `  #${s.prospect.id} ${s.prospect.business_name}: ${s.code}${s.detail ? ` (${s.detail})` : ""}`,
      );
    }
    console.log("\nNobody was called. Add --live to place the calls.");
    return;
  }

  const after = await store.listCalls(CAMPAIGN);
  console.log(
    `\n${out.results.length} processed | counted so far $${spentUsd(after, limits.maxCallSeconds)} of $${limits.campaignCapUsd}`,
  );
}

main().catch((err) => {
  console.error(`STOPPED: ${err.message}`);
  process.exit(1);
});
