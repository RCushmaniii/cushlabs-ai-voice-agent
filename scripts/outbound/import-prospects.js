#!/usr/bin/env node
/**
 * Load businesses into the outbound prospect list from JSON on standard input.
 * The list is never a file in this repository: the repo is public.
 *
 *   Get-Content prospects.json | ssh deploy@HOST "docker exec -i voice-agent node scripts/outbound/import-prospects.js"
 *
 * Input: an array of
 *   { "business_name", "city", "phone", "phone_source_url", "segment",
 *     "website", "instagram", "english_signal", "owner_name", "notes" }
 *
 * Importing does NOT make a business callable. Each one must then be approved:
 *   node scripts/outbound/import-prospects.js --approve 1,2,3
 */

const store = require("../../services/outbound/store");
const { normalizeMxNumber } = require("../../services/outbound/phone");
const { timezoneForCity } = require("../../services/outbound/hours");

function validate(p) {
  if (!p || typeof p !== "object")
    return { ok: false, reason: "not-an-object" };
  if (!String(p.business_name || "").trim())
    return { ok: false, reason: "missing-business-name" };
  const timezone = timezoneForCity(p.city);
  if (!timezone) return { ok: false, reason: `unknown-city: ${p.city}` };
  const phone = normalizeMxNumber(String(p.phone || ""));
  if (!phone.ok) return { ok: false, reason: `phone: ${phone.reason}` };
  if (!/^https?:\/\/\S+\.\S+/i.test(String(p.phone_source_url || ""))) {
    return { ok: false, reason: "missing-phone-source-url" };
  }
  return { ok: true, row: { ...p, timezone, phone_e164: phone.e164 } };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function main() {
  const approveAt = process.argv.indexOf("--approve");
  if (approveAt !== -1) {
    const ids = String(process.argv[approveAt + 1] || "")
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (ids.length === 0)
      throw new Error("--approve needs a comma-separated list of ids");
    const approved = await store.approveProspects(ids);
    for (const a of approved)
      console.log(`approved #${a.id} ${a.business_name}`);
    console.log(`${approved.length} newly approved`);
    return;
  }

  const list = JSON.parse(await readStdin());
  if (!Array.isArray(list)) throw new Error("Input must be a JSON array");

  let imported = 0;
  for (const item of list) {
    const v = validate(item);
    if (!v.ok) {
      console.log(
        `REJECTED ${item?.business_name || "(no name)"}: ${v.reason}`,
      );
      continue;
    }
    if (await store.isDoNotCall(v.row.phone_e164)) {
      console.log(`REJECTED ${v.row.business_name}: on the do-not-call list`);
      continue;
    }
    const id = await store.upsertProspect(v.row);
    console.log(`imported #${id} ${v.row.business_name} (${v.row.city})`);
    imported++;
  }
  console.log(
    `${imported} of ${list.length} imported. None is callable until approved.`,
  );
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { validate };
