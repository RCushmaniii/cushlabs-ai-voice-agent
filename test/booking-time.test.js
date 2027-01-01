const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");

// Newer ICU data puts a narrow no-break space before AM and PM.
const plain = (text) => text.replace(/[\u202f\u00a0]/g, " ");

describe("booking times on the visitor's clock", () => {
  let t;
  before(async () => {
    t = await import("../public/js/booking-time.js");
  });

  it("shows a Mexico City slot in New York time, winter and summer", () => {
    const label = (day) =>
      plain(t.slotLabel(day, "09:00", "America/New_York", "en"));
    assert.equal(label("2027-01-05"), "10:00 AM");
    assert.equal(label("2027-07-06"), "11:00 AM");
  });

  it("names the weekday when the slot falls on another day for the visitor", () => {
    assert.equal(
      plain(t.slotLabel("2027-01-04", "18:00", "Europe/Madrid", "en")),
      "Tue 1:00 AM",
    );
  });

  it("says the visitor's own date in full, not the Mexico City one", () => {
    assert.match(
      plain(t.slotSentence("2027-01-04", "18:00", "Europe/Madrid", "en")),
      /^Tuesday, January 5, 2027.*1:00 AM$/,
    );
  });

  it("names the time zone in effect on the day booked", () => {
    const name = (day) => t.zoneName(day, "America/New_York", "en");
    assert.equal(name("2027-01-05"), "Eastern Standard Time");
    assert.equal(name("2027-07-06"), "Eastern Daylight Time");
  });

  it("keeps the day the visitor clicked, in any time zone", () => {
    assert.equal(t.dayKey(new Date(2027, 0, 5)), "2027-01-05");
  });
});
