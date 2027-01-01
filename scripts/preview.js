#!/usr/bin/env node
/**
 * The site on this machine, with its real pages and headers and no real accounts:
 *   node scripts/preview.js [port]
 *
 * The local .env holds live credentials, so this runs where dotenv cannot find
 * it and uses placeholders. Calls, emails, bookings and the database do not work.
 */
const os = require("node:os");

process.chdir(os.tmpdir());
Object.assign(process.env, {
  PORT: process.argv[2] || "3100",
  DATABASE_URL: "placeholder",
  VAPI_API_PUBLIC_KEY: "placeholder",
  VAPI_API_PRIVATE_KEY: "placeholder",
  VAPI_ASSISTANT_ID_CUSHLABS: "placeholder-clara",
  VAPI_ASSISTANT_ID_TRADES: "placeholder-mike",
  VAPI_ASSISTANT_ID_TRADES_ES: "placeholder-miguel",
});
require("../services/db").initDb = async () => {};
require("../server");
