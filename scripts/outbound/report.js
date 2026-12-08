#!/usr/bin/env node
/**
 * Print every outbound call with its outcome, cost and recording link, so each
 * one can be listened to. Also prints the do-not-call list.
 *
 *   node scripts/outbound/report.js
 *   node scripts/outbound/report.js --transcripts
 */

const store = require("../../services/outbound/store");
const { limitsFromEnv, spentUsd } = require("../../services/outbound/budget");

const CAMPAIGN = "selling-test-2026-12";

async function main() {
  const withTranscripts = process.argv.includes("--transcripts");
  const limits = limitsFromEnv();
  const prospects = new Map(
    (await store.listProspects()).map((p) => [p.id, p]),
  );
  const calls = await store.listCalls(CAMPAIGN);

  for (const c of calls) {
    const p = prospects.get(c.prospect_id);
    console.log(
      `\n#${c.id} ${p?.business_name || "?"} (${p?.city || "?"}) | ${c.local_date} | attempt ${c.attempt}`,
    );
    console.log(
      `  status ${c.status} | outcome ${c.outcome || "-"} | owner reached ${c.owner_reached ?? "-"} | ${c.duration_seconds ?? "-"}s | $${c.cost_usd ?? "-"}`,
    );
    console.log(`  ended: ${c.ended_reason || "-"}`);
    if (c.booked_slot)
      console.log(`  BOOKED: ${new Date(c.booked_slot).toISOString()}`);
    if (c.owner_name || c.owner_email || c.owner_whatsapp || c.best_time) {
      console.log(
        `  contact: ${[c.owner_name, c.owner_email, c.owner_whatsapp, c.best_time].filter(Boolean).join(" | ")}`,
      );
    }
    if (c.contact_notes) console.log(`  notes: ${c.contact_notes}`);
    if (c.summary) console.log(`  summary: ${c.summary}`);
    console.log(`  recording: ${c.recording_url || "none"}`);
    if (withTranscripts && c.transcript)
      console.log(`  transcript:\n${c.transcript.replace(/^/gm, "    ")}`);
  }

  const ownerConversations = calls.filter(
    (c) => c.owner_reached === true,
  ).length;
  console.log(
    `\n${calls.length} calls | ${ownerConversations} owner conversations | counted $${spentUsd(calls, limits.maxCallSeconds)} of $${limits.campaignCapUsd}`,
  );

  const dnc = await store.listDoNotCall();
  console.log(`\nDo-not-call list: ${dnc.length}`);
  for (const d of dnc)
    console.log(`  ${d.phone_e164} | ${d.source} | ${d.reason || ""}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
