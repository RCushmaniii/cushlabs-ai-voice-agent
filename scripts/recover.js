#!/usr/bin/env node
/**
 * Look at, and finish, what calls left open.
 *
 *   node scripts/recover.js            list open requests, change nothing
 *   node scripts/recover.js --run      settle them now
 *   node scripts/recover.js --calls    record recent calls the ledger is missing
 *
 * Runs inside the production container:
 *   docker exec voice-agent node scripts/recover.js
 */

require("dotenv").config({ quiet: true });
const ledger = require("../services/ledger");
const { recover } = require("../services/recovery");
const { recordMissingCalls } = require("../services/calls");
const { listCalls } = require("../services/outbound/vapi");

async function main(flag) {
  if (flag === "--run") {
    const { done, left } = await recover({ all: true });
    console.log(`Settled ${done}. Still open: ${left}.`);
  } else if (flag === "--calls") {
    const calls = await listCalls(100);
    const added = await recordMissingCalls(calls);
    console.log(
      `Checked the last ${calls.length} calls. Added ${added.length}.`,
    );
  } else {
    const rows = await ledger.openRequests({ olderThanSeconds: 0, all: true });
    // No names or numbers: this output ends up in terminals and logs.
    for (const r of rows) {
      console.log(
        `#${r.id} ${r.business_id} ${r.kind} ${r.status} | for ${r.assigned_to} | tries ${r.attempts} | call ${r.call_id}`,
      );
    }
    console.log(`${rows.length} open.`);
  }
}

main(process.argv[2]).then(
  () => process.exit(0),
  (err) => {
    console.error(err.message);
    process.exit(1);
  },
);
