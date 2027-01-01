#!/usr/bin/env node
/**
 * Private demo links for one company each. Runs in the production container:
 *
 *   docker exec voice-agent node scripts/prospect-demo.js add "Company name" "City, State"
 *   docker exec voice-agent node scripts/prospect-demo.js list
 *   docker exec voice-agent node scripts/prospect-demo.js stop CODE
 */
require("dotenv").config();
const { randomInt } = require("node:crypto");
const { prospectDemos } = require("../services/db");

const LETTERS = "abcdefghijkmnpqrstuvwxyz23456789"; // no 0, 1, l or o
// The name goes into what Mike is told, so it must be a name and nothing else.
const NAME = /^[\p{L}\p{N} .,'&()-]{2,60}$/u;

async function main([action, first, second]) {
  if (action === "add") {
    if (!NAME.test(first || "") || !NAME.test(second || ""))
      throw new Error(
        "Give a company name and a city, 2 to 60 characters each.",
      );
    const code = Array.from({ length: 12 }, () => LETTERS[randomInt(32)]).join(
      "",
    );
    await prospectDemos.add(code, first, second);
    console.log(`https://voice.cushlabs.ai/demo/${code}`);
  } else if (action === "stop") {
    console.log(
      (await prospectDemos.stop(first)) ? "Stopped." : "No such link.",
    );
  } else if (action === "list") {
    console.table(await prospectDemos.list());
  } else throw new Error('Use: add "Company" "City, State" | list | stop CODE');
}

main(process.argv.slice(2)).catch((err) => {
  console.error(err.message);
  process.exit(1);
});
