/**
 * Counts what visitors do on the roofing and booking pages (public/js/steps.js).
 *
 * Everything is checked against a fixed list, so no name, number or sentence can
 * end up here. Read the totals with scripts/page-report.js.
 */

const express = require("express");
const { savePageEvent } = require("../services/db");

const EVENTS = {
  sample_played: [],
  call_started: ["inspection", "leak", "price", "change", "spanish", "human"],
  call_failed: [],
  // How the office's note ended up, or that there was none.
  call_finished: [
    "booked",
    "callback",
    "cancelled",
    "not-booked",
    "not-confirmed",
    "not-passed-on",
    "nothing",
    "not-heard",
  ],
  consultation_opened: ["roofing", "other"],
  time_chosen: [],
  consultation_booked: [],
};
const PAGES = ["/roofing", "/consultation", "/demo"]; // never which demo link
const VISIT = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The event as it may be stored, or null when anything in it is not on the list. */
function readEvent({ event, outcome, page, lang, visit } = {}) {
  if (
    typeof event !== "string" ||
    !Object.hasOwn(EVENTS, event) ||
    !PAGES.includes(page)
  )
    return null;
  if (outcome != null && !EVENTS[event].includes(outcome)) return null;
  return {
    event,
    page,
    outcome: outcome ?? null,
    lang: lang === "es" ? "es" : "en",
    visit: typeof visit === "string" && VISIT.test(visit) ? visit : null,
  };
}

const router = express.Router();

router.post("/", (req, res) => {
  const event = readEvent(req.body);
  if (!event) return res.status(400).end();
  // The visitor never waits for this, and never sees it fail.
  res.status(204).end();
  savePageEvent(event).catch((err) =>
    console.error("[Events] Not saved:", err.message),
  );
});

module.exports = router;
module.exports.readEvent = readEvent;
