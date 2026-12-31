#!/usr/bin/env node
/**
 * Check or save a client's settings.
 *
 *   node scripts/business.js example                 print a file to fill in
 *   node scripts/business.js check clients/x.json    look for mistakes, change nothing
 *   node scripts/business.js save clients/x.json     store it, switched off
 *   node scripts/business.js on clients/x.json       store it and start answering calls
 *
 * Keep the files in clients/, which git ignores: this repository is public.
 */

require("dotenv").config({ quiet: true });
const { readFileSync } = require("node:fs");
const { profileErrors, conflicts } = require("../services/businesses");

const EXAMPLE = {
  id: "REPLACE-business-id",
  name: "REPLACE business name as the assistant says it",
  publicNumber: "REPLACE number their customers dial",
  timezone: "America/New_York",
  hours: {
    mon: ["08:00", "17:00"],
    tue: ["08:00", "17:00"],
    wed: ["08:00", "17:00"],
    thu: ["08:00", "17:00"],
    fri: ["08:00", "17:00"],
  },
  appointment: { minutes: 60, noticeMinutes: 120, title: "Roof inspection" },
  services: ["Roof inspection"],
  serviceAreas: ["REPLACE city"],
  languages: ["en"],
  calendarId: "REPLACE Google calendar ID, shared with the booking account",
  busyCalendarIds: [],
  assistantIds: ["REPLACE Vapi assistant ID"],
  phoneNumberIds: ["REPLACE Vapi phone number ID"],
  notifyEmails: ["REPLACE email"],
  followUp: {
    name: "the office",
    fallback: "Ask them to call REPLACE a number that does not forward here.",
  },
  escalation: [{ name: "REPLACE name", phone: "REPLACE direct number" }],
  limits: {
    bookingsPerDay: 20,
    bookingsPerContactPerDay: 2,
    minutesPerMonth: 400,
    warnAtMinutes: 300,
  },
};

async function main([command, file]) {
  if (command === "example") {
    console.log(JSON.stringify(EXAMPLE, null, 2));
    return;
  }
  if (!["check", "save", "on"].includes(command) || !file) {
    throw new Error(
      "Usage: node scripts/business.js example | check FILE | save FILE | on FILE",
    );
  }
  const text = readFileSync(file, "utf8");
  const profile = JSON.parse(text);
  const errors = profileErrors(profile);
  if (text.includes("REPLACE"))
    errors.push("some REPLACE values are not filled in");
  if (command !== "check") {
    const others = (
      await require("../services/ledger").activeProfiles()
    ).filter((p) => p.id !== profile.id);
    errors.push(...conflicts([...others, profile]));
  }
  if (command === "on" && !require("../services/notify").CLIENT_ALERTS_READY) {
    errors.push("clients cannot be switched on yet: there is no email sender for their alerts");
  }
  if (errors.length) {
    throw new Error(`Not usable:\n- ${errors.join("\n- ")}`);
  }
  if (command === "check") {
    console.log(`${profile.name}: no mistakes found. Nothing was saved.`);
    return;
  }
  await require("../services/ledger").saveProfile(profile, command === "on");
  console.log(
    `${profile.name}: saved and ${command === "on" ? "ON. Calls are answered within a minute" : "switched off"}.`,
  );
}

main(process.argv.slice(2)).catch((err) => {
  console.error(err.message);
  process.exit(1);
});
