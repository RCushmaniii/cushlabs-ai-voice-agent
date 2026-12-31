/**
 * The booking calendar, against a fake Google that remembers what it was sent.
 * Each case here is a way a caller was, or could have been, told something untrue.
 */
const { describe, it, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const { DEMO } = require("../services/businesses");

// Friday 2027-01-01, 08:00 in Guadalajara.
const NOW = new Date("2027-01-01T14:00:00Z");
const CREDS = {
  GOOGLE_CLIENT_ID: "x",
  GOOGLE_CLIENT_SECRET: "x",
  GOOGLE_REFRESH_TOKEN: "x",
  CALENDAR_ID: "work",
};
const person = { caller_name: "Test Caller", caller_email: "t@example.com" };

let calendar;
let google;
const realFetch = global.fetch;

beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  Object.assign(process.env, CREDS);
  delete process.env.PERSONAL_CALENDAR_ID;

  const file = require.resolve("../services/calendar");
  delete require.cache[file]; // drop the cached access token between tests
  // Every case below is the demo's behaviour, so all of them run as the demo.
  const real = require(file);
  calendar = {
    getAvailableSlots: (zone) => real.getAvailableSlots(DEMO, zone),
    bookAppointment: (details) => real.bookAppointment(DEMO, details),
  };

  google = { events: [], freeBusyStatus: 200, insertStatus: 200, unreadable: false, insertReply: null, hang: null };
  global.fetch = async (url, { body, signal }) => {
    // A hung request ends only if the caller set a time limit on it.
    if (google.hang && url.includes(google.hang)) {
      assert.ok(signal, `no time limit on ${url}`);
      throw new DOMException("timed out", "TimeoutError");
    }
    const reply = (status, data) => ({
      ok: status < 300,
      status,
      json: async () => data,
      text: async () => "error",
    });
    if (url.includes("oauth2")) return reply(200, { access_token: "t" });
    if (url.includes("freeBusy")) {
      const q = JSON.parse(body);
      const busy = google.events
        .filter((e) => e.start < q.timeMax && e.end > q.timeMin)
        .map((e) => ({ start: e.start, end: e.end }));
      const cal = google.unreadable ? { errors: [{ reason: "notFound" }] } : { busy };
      return reply(google.freeBusyStatus, {
        calendars: Object.fromEntries(q.items.map(({ id }) => [id, cal])),
      });
    }
    if (google.insertStatus !== 200) return reply(google.insertStatus);
    if (google.insertReply) return reply(200, google.insertReply);
    const e = JSON.parse(body);
    google.events.push({ start: e.start.dateTime, end: e.end.dateTime });
    return reply(200, { id: `event-${google.events.length}` });
  };
});

afterEach(() => {
  global.fetch = realFetch;
  mock.timers.reset();
  for (const key of Object.keys(CREDS)) delete process.env[key];
});

describe("availability", () => {
  it("labels times on the caller's clock, with the offset to send back", async () => {
    const ny = await calendar.getAvailableSlots("America/New_York");
    const monday = ny.days.find((d) => d.date === "2027-01-04");
    assert.equal(monday.offset, "-05:00");
    assert.equal(monday.times[0], "10:00 AM"); // 09:00 in Guadalajara
    assert.equal(monday.times.at(-1), "5:30 PM");
  });

  it("follows daylight saving in the caller's zone", async () => {
    mock.timers.setTime(new Date("2027-03-12T14:00:00Z").getTime()); // US clocks change on the 14th
    const { days } = await calendar.getAvailableSlots("America/New_York");
    const on = (date) => days.find((d) => d.date === date);
    assert.equal(on("2027-03-12").offset, "-05:00");
    assert.equal(on("2027-03-15").offset, "-04:00");
    assert.equal(on("2027-03-15").times[0], "11:00 AM");
  });

  it("skips weekends and busy times", async () => {
    google.events.push({ start: "2027-01-04T15:00:00.000Z", end: "2027-01-04T16:00:00.000Z" });
    const { days } = await calendar.getAvailableSlots("America/New_York");
    assert.ok(!days.some((d) => ["2027-01-02", "2027-01-03"].includes(d.date)));
    assert.equal(days.find((d) => d.date === "2027-01-04").times[0], "11:00 AM");
  });

  it("falls back to the calendar's zone when the caller's is not a real one", async () => {
    const { timezone } = await calendar.getAvailableSlots("Eastern-ish");
    assert.equal(timezone, "America/Mexico_City");
  });

  it("throws instead of inventing open hours", async () => {
    google.freeBusyStatus = 500;
    await assert.rejects(calendar.getAvailableSlots("America/New_York"));
    google.freeBusyStatus = 200;
    google.unreadable = true;
    await assert.rejects(calendar.getAvailableSlots("America/New_York"), /could not read/);
    delete process.env.GOOGLE_REFRESH_TOKEN;
    await assert.rejects(calendar.getAvailableSlots("America/New_York"));
  });
});

describe("booking", () => {
  const book = (date_time) => calendar.bookAppointment({ ...person, date_time });

  it("books the instant the caller chose and says it back on their clock", async () => {
    const result = await book("2027-01-04T10:00:00-05:00");
    assert.match(result.friendlyTime, /Monday, January 4.*10:00 AM/);
    assert.deepEqual(google.events, [
      { start: "2027-01-04T15:00:00.000Z", end: "2027-01-04T15:30:00.000Z" },
    ]);
  });

  it("books every time it offers", async () => {
    const { days } = await calendar.getAvailableSlots("America/New_York");
    const { date, offset, times } = days[1];
    for (const t of times) {
      const [, h, m, half] = /(\d+):(\d+) (AM|PM)/.exec(t);
      const hour = (Number(h) % 12) + (half === "PM" ? 12 : 0);
      await book(`${date}T${String(hour).padStart(2, "0")}:${m}:00${offset}`);
    }
    assert.equal(google.events.length, times.length);
  });

  it("refuses a time that is already taken", async () => {
    await book("2027-01-04T10:00:00-05:00");
    await assert.rejects(book("2027-01-04T10:00:00-05:00"), { code: "unavailable" });
    assert.equal(google.events.length, 1);
  });

  it("gives the slot to one of two callers who ask at the same moment", async () => {
    const results = await Promise.allSettled([
      book("2027-01-04T10:00:00-05:00"),
      book("2027-01-04T09:00:00-06:00"), // the same instant, from Chicago
    ]);
    assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected"]);
    assert.equal(google.events.length, 1);
  });

  it("asks for an offset rather than guessing whose clock was meant", async () => {
    for (const t of ["2027-01-04T10:00:00", "2027-01-04T10:00:00Z", "Monday at 10", "2027-13-45T10:00:00-05:00"]) {
      await assert.rejects(book(t), { code: "needs-offset" }, t);
    }
    assert.equal(google.events.length, 0);
  });

  it("refuses times it would never offer", async () => {
    for (const t of [
      "2027-01-01T09:00:00-06:00", // one hour from now
      "2027-01-02T10:00:00-06:00", // Saturday
      "2027-01-04T17:00:00-06:00", // after hours
      "2027-01-04T10:10:00-06:00", // off the half hour
    ]) {
      await assert.rejects(book(t), { code: "unavailable" }, t);
    }
  });

  it("never reports success without an event", async () => {
    google.insertStatus = 500;
    await assert.rejects(book("2027-01-04T10:00:00-05:00"), /Calendar API 500/);
    google.insertStatus = 200;
    assert.equal((await book("2027-01-04T10:00:00-05:00")).success, true); // the queue recovered

    delete process.env.CALENDAR_ID;
    await assert.rejects(book("2027-01-04T11:00:00-05:00"));
  });

  it("fails without calling Google when a sign-in setting is missing", async () => {
    let requests = 0;
    global.fetch = async () => {
      requests++;
    };
    for (const name of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN"]) {
      delete process.env[name];
      await assert.rejects(book("2027-01-04T10:00:00-05:00"), /not configured/, name);
      process.env[name] = CREDS[name];
    }
    assert.equal(requests, 0);
  });

  it("gives up on a hung request and lets the next booking through", async () => {
    for (const [hang, expected] of [
      ["oauth2", { name: "TimeoutError" }],
      ["freeBusy", { name: "TimeoutError" }],
      ["/events", { code: "unconfirmed" }],
    ]) {
      google.hang = hang;
      await assert.rejects(book("2027-01-04T10:00:00-05:00"), expected, hang);
    }
    google.hang = null;
    assert.equal((await book("2027-01-04T10:00:00-05:00")).success, true);
  });

  it("does not report success for a reply with no event id", async () => {
    google.insertReply = {};
    await assert.rejects(book("2027-01-04T10:00:00-05:00"), { code: "unconfirmed" });
  });
});

describe("what the public demo can see", () => {
  it("reads only free and busy times, never event details", async () => {
    google.events.push({ start: "2027-01-04T15:00:00.000Z", end: "2027-01-04T16:00:00.000Z", summary: "Private appointment" });
    const seen = [];
    const fake = global.fetch;
    global.fetch = (url, options) => {
      seen.push(new URL(url).pathname);
      return fake(url, options);
    };
    const slots = await calendar.getAvailableSlots("America/New_York");
    await calendar.bookAppointment({ ...person, date_time: "2027-01-04T12:00:00-05:00" });
    assert.doesNotMatch(JSON.stringify(slots), /Private/);
    // Sign-in, free/busy and creating the new event. Nothing that lists events.
    assert.deepEqual(
      [...new Set(seen)].filter((p) => p.startsWith("/calendar/")),
      ["/calendar/v3/freeBusy", "/calendar/v3/calendars/work/events"],
    );
  });
});
