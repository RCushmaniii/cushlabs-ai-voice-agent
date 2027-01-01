const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { readEvent } = require("../routes/events");

const good = {
  event: "call_finished",
  outcome: "booked",
  page: "/roofing",
  lang: "es",
  visit: "7f0b6a0e-3c55-4a5e-9d3b-0a4a3f1f2b11",
};

describe("counting page steps", () => {
  it("keeps only what is on the list", () => {
    assert.deepEqual(readEvent({ ...good, name: "Dana" }), good);
    for (const bad of [
      { event: "toString" },
      { event: "other" },
      { outcome: "404-555-0142" },
      { page: "/roofing?email=a@b.c" },
    ])
      assert.equal(readEvent({ ...good, ...bad }), null, JSON.stringify(bad));
    assert.equal(readEvent(undefined), null);
    assert.equal(readEvent({ ...good, visit: "Dana" }).visit, null);
  });

  it("accepts every outcome the pages can send", async () => {
    const page = readFileSync("public/roofing.html", "utf8");
    const needs = [...page.matchAll(/name="need"\s+id="(\w+)"/g)];
    assert.equal(needs.length, 6);
    for (const [, outcome] of needs)
      assert.ok(
        readEvent({ ...good, event: "call_started", outcome }),
        outcome,
      );

    const { noteOutcome } = await import("../public/js/call-note.js");
    const source = readFileSync("public/js/call-note.js", "utf8");
    const statuses = [...source.matchAll(/status: "([^"]+)"/g)];
    assert.equal(statuses.length, 5);
    for (const [, status] of statuses)
      assert.ok(
        readEvent({ ...good, outcome: noteOutcome({ status }) }),
        status,
      );
    assert.ok(readEvent({ ...good, outcome: noteOutcome(null) }));
  });
});
