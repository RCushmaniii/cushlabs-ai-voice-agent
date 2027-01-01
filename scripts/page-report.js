#!/usr/bin/env node
/**
 * How many visits reached each step on /roofing and /consultation.
 *
 *   docker exec voice-agent node scripts/page-report.js [days]
 */
require("dotenv").config();
const { pageEventTotals } = require("../services/db");

const days = Number(process.argv[2]) || 30;
pageEventTotals(days)
  .then((rows) => {
    console.log(`Last ${days} days`);
    if (rows.length) console.table(rows);
    else console.log("Nothing counted yet.");
  })
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
