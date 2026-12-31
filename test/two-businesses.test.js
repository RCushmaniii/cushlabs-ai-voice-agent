/**
 * Two fictional client businesses and the demo, through the real webhook, the
 * real calendar code and a real Postgres engine running in memory. Only Google,
 * the cache and outgoing email are fakes. Nothing here uses the network.
 */
process.env.VAPI_ASSISTANT_ID_CUSHLABS = "demo-clara";
process.env.VAPI_ASSISTANT_ID_MEDSPA = "demo-medspa";
process.env.VAPI_WEBHOOK_SECRET = "s";
process.env.DATABASE_URL = "postgres://in-memory";
process.env.CALENDAR_ID = "demo-calendar";
for (const k of [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REFRESH_TOKEN",
])
  process.env[k] = "x";
delete process.env.PERSONAL_CALENDAR_ID;
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.VAPI_API_PRIVATE_KEY;

const { describe, it, before, after, beforeEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { PGlite } = require("@electric-sql/pglite");

const stub = (id, exports) => {
  const file = require.resolve(id);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
const service = (name) => path.join(__dirname, "..", "services", name);

const pg = new PGlite();
let databaseUp = true;
stub("@neondatabase/serverless", {
  neon:
    () =>
    async (strings, ...values) => {
      if (!databaseUp) throw new Error("database is down");
      const text = strings.reduce((sql, part, i) => `${sql}$${i}${part}`);
      return (await pg.query(text, values)).rows;
    },
});

let cacheUp = true;
const cache = async () => {
  if (!cacheUp) throw new Error("cache is down");
};
stub(service("redis.js"), {
  storeLeadData: cache,
  getLeadData: cache,
  deleteLeadData: cache,
});

let demoTablesUp = true;
const demoTable = async () => {
  if (!demoTablesUp) throw new Error("database is down");
  return {};
};
stub(service("db.js"), {
  saveLead: demoTable,
  saveBooking: demoTable,
  updateLeadWithCallData: demoTable,
});

let emails = [];
let emailUp = true;
stub(service("notify.js"), {
  notifyOwner: async (subject, fields, business) => {
    if (!emailUp) return false;
    emails.push({ subject, fields, to: business?.id });
    return true;
  },
});

const express = require("express");
const router = require("../routes/webhook");
const ledger = require("../services/ledger");
const { recover } = require("../services/recovery");
const { recordMissingCalls } = require("../services/calls");
const {
  profileErrors,
  conflicts,
  forgetProfiles,
} = require("../services/businesses");

const weekdays = (open, close) =>
  Object.fromEntries(
    ["mon", "tue", "wed", "thu", "fri"].map((d) => [d, [open, close]]),
  );

const ROOFER = {
  id: "peach-roofing",
  name: "Peach Roofing",
  publicNumber: "+1 404 555 0100",
  timezone: "America/New_York",
  hours: weekdays("08:00", "17:00"),
  appointment: { minutes: 60, noticeMinutes: 120, title: "Roof inspection" },
  services: ["Roof inspection"],
  serviceAreas: ["Atlanta", "Marietta"],
  languages: ["en"],
  calendarId: "calendar-a",
  assistantIds: ["assistant-a"],
  phoneNumberIds: ["number-a"],
  alertEmails: ["office@peach.example"],
  followUp: { name: "the office", fallback: "Ask them to call 404-555-0199." },
  escalation: [{ name: "Dana", phone: "+14045550199" }],
  limits: {
    bookingsPerDay: 50,
    bookingsPerContactPerDay: 2,
    minutesPerMonth: 400,
    warnAtMinutes: 300,
  },
};
const HVAC = {
  ...ROOFER,
  id: "clima-tapatio",
  alertEmails: ["oficina@clima.example"],
  name: "Clima Tapatío",
  publicNumber: "+52 33 5555 0100",
  timezone: "America/Mexico_City",
  hours: weekdays("09:00", "18:00"),
  appointment: { minutes: 30, noticeMinutes: 60, title: "Visita técnica" },
  services: ["Mantenimiento", "Reparación"],
  serviceAreas: ["Guadalajara", "Zapopan"],
  languages: ["es"],
  calendarId: "calendar-b",
  assistantIds: ["assistant-b"],
  phoneNumberIds: ["number-b"],
  followUp: { name: "la oficina", fallback: "Ask them to call 33-5555-0199." },
  escalation: [{ name: "Luis", phone: "+523355550199" }],
  
};

// ── A Google that remembers, and can fail in the ways Google does ──────────

let google;
let unexpected;
const nodeFetch = global.fetch;
const events = (calendar) => [...(google.calendars[calendar]?.values() || [])];

async function fakeGoogle(url, { method = "GET", body } = {}) {
  const reply = (status, data = {}) => ({
    ok: status < 300,
    status,
    json: async () => data,
    text: async () => "error",
  });
  if (url.includes("oauth2"))
    return reply(200, { access_token: "t", expires_in: 3600 });
  google.requests.push(`${method} ${new URL(url).pathname}`);
  if (google.down) return reply(503);
  if (url.includes("freeBusy")) {
    const q = JSON.parse(body);
    return reply(200, {
      calendars: Object.fromEntries(
        q.items.map(({ id }) => [
          id,
          {
            busy: events(id)
              .filter(
                (e) =>
                  e.start.dateTime < q.timeMax && e.end.dateTime > q.timeMin,
              )
              .map((e) => ({ start: e.start.dateTime, end: e.end.dateTime })),
          },
        ]),
      ),
    });
  }
  const [, calendar, eventId] = /calendars\/([^/]+)\/events\/?([^/?]*)/.exec(
    url,
  );
  const entries = (google.calendars[calendar] ??= new Map());
  if (method === "POST") {
    const event = JSON.parse(body);
    google.onInsert?.();
    if (google.slow) await new Promise((done) => setTimeout(done, google.slow));
    if (google.insert === "lost-before")
      throw new DOMException("timed out", "TimeoutError");
    if (entries.has(event.id)) return reply(409);
    entries.set(event.id, event);
    if (google.insert === "lost-after")
      throw new DOMException("timed out", "TimeoutError");
    return reply(200, event);
  }
  if (method === "DELETE") {
    await google.onDelete?.();
    if (google.deleteFails) return reply(500);
    if (google.deleteLost) {
      entries.delete(eventId);
      throw new DOMException("timed out", "TimeoutError");
    }
    return reply(entries.delete(eventId) ? 204 : 404);
  }
  return entries.has(eventId) ? reply(200, entries.get(eventId)) : reply(404);
}

let server;
let url;
before(async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-04T14:00:00Z") });
  global.fetch = (target, options) => {
    if (String(target).startsWith("http://127.0.0.1"))
      return nodeFetch(target, options);
    if (String(target).includes("googleapis.com"))
      return fakeGoogle(String(target), options);
    unexpected.push(String(target));
    throw new Error(`unexpected request to ${target}`);
  };
  const app = express();
  app.use(express.json());
  app.use("/", router);
  server = app.listen(0);
  url = `http://127.0.0.1:${server.address().port}/`;
  await ledger.saveProfile(ROOFER, true);
  await ledger.saveProfile(HVAC, true);
});
after(async () => {
  server.close();
  global.fetch = nodeFetch;
  mock.timers.reset();
  await pg.close();
});
beforeEach(async () => {
  mock.timers.setTime(new Date("2027-01-04T14:00:00Z").getTime()); // Monday 09:00 in Atlanta
  databaseUp = cacheUp = demoTablesUp = emailUp = true;
  emails = [];
  unexpected = [];
  google = {
    calendars: {},
    requests: [],
    insert: null,
    deleteFails: false,
    down: false,
  };
  await pg.exec("DELETE FROM voice_requests; DELETE FROM voice_calls;");
  forgetProfiles();
});

let n = 0;
const newCall = () => `call-${++n}`;
const send = async (message, secret = "s") => {
  const res = await nodeFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-vapi-secret": secret },
    body: JSON.stringify({ message }),
  });
  const text = await res.text();
  return text.startsWith("{") ? JSON.parse(text) : text;
};
const tool = async (
  assistantId,
  callId,
  name,
  args,
  { id = `tool-${++n}`, call = {} } = {},
) => {
  const body = await send({
    type: "tool-calls",
    call: { id: callId, assistantId, ...call },
    toolCallList: [{ id, function: { name, arguments: args } }],
  });
  return body.results[0].result;
};

// Each caller has their own number, because a client also limits bookings per contact.
const roofVisit = (more) => ({
  caller_name: "Ana Ruiz",
  caller_phone: `404555${String(1000 + ++n)}`,
  date_time: "2027-01-05T15:00:00-05:00",
  timezone: "America/New_York",
  service: "Roof inspection",
  service_area: "Marietta",
  ...more,
});
const acVisit = (more) => ({
  caller_name: "Luz Mora",
  caller_phone: `33555${String(10000 + ++n)}`,
  date_time: "2027-01-05T09:30:00-06:00",
  timezone: "America/Mexico_City",
  service: "Mantenimiento",
  service_area: "Zapopan",
  ...more,
});
const bookRoof = (callId, more, options) =>
  tool("assistant-a", callId, "book_appointment", roofVisit(more), options);
const requests = async () =>
  (await pg.query("SELECT * FROM voice_requests ORDER BY id")).rows;
const onlyClientA = () =>
  assert.deepEqual(Object.keys(google.calendars), ["calendar-a"]);

describe("choosing the business", () => {
  it("books each business on its own calendar, in its own words", async () => {
    assert.match(
      await bookRoof(newCall()),
      /booked for Tuesday, January 5.*3:00 PM Eastern/,
    );
    onlyClientA();
    assert.match(
      await tool("assistant-b", newCall(), "book_appointment", acVisit()),
      /booked for Tuesday, January 5.*9:30 AM Central/,
    );
    const [a] = events("calendar-a");
    const [b] = events("calendar-b");
    assert.equal(a.start.dateTime, "2027-01-05T20:00:00.000Z");
    assert.equal(a.end.dateTime, "2027-01-05T21:00:00.000Z"); // 60 minutes
    assert.equal(b.end.dateTime, "2027-01-05T16:00:00.000Z"); // 30 minutes
    assert.equal(a.summary, "Roof inspection: Ana Ruiz");
    assert.equal(b.summary, "Visita técnica: Luz Mora");
    assert.doesNotMatch(JSON.stringify([a, b]), /CushLabs|cushman/i);
    assert.deepEqual(
      (await requests()).map((r) => [r.business_id, r.status, r.event_id]),
      [
        ["peach-roofing", "confirmed", a.id],
        ["clima-tapatio", "confirmed", b.id],
      ],
    );
  });

  it("does not let one business's booking take the other's time", async () => {
    await bookRoof(newCall(), { date_time: "2027-01-05T11:00:00-05:00" });
    // The same instant in Guadalajara is still free there.
    assert.match(
      await tool(
        "assistant-b",
        newCall(),
        "book_appointment",
        acVisit({ date_time: "2027-01-05T10:00:00-06:00" }),
      ),
      /^The appointment is booked for /,
    );
  });

  it("refuses an unknown assistant without touching any calendar or record", async () => {
    const id = newCall();
    for (const name of [
      "check_availability",
      "book_appointment",
      "save_lead",
      "cancel_booking",
    ]) {
      assert.match(
        await tool(
          "stranger",
          id,
          name,
          roofVisit({ contact_info: "4045551234" }),
        ),
        /not set up/,
      );
    }
    assert.deepEqual(google.requests, []);
    assert.deepEqual(await requests(), []);
    assert.match(emails[0].subject, /not set up/);
    assert.doesNotMatch(JSON.stringify(emails), /Ana Ruiz|4045551234/); // no caller details in the alert
  });

  it("refuses a call with no assistant ID", async () => {
    assert.match(
      await tool(undefined, newCall(), "check_availability", {}),
      /not set up/,
    );
    assert.deepEqual(google.requests, []);
  });

  it("refuses a client's assistant reached on a number that is not theirs", async () => {
    const via = (phoneNumberId) => ({ call: { phoneNumberId } });
    assert.match(await bookRoof(newCall(), {}, via("number-b")), /not set up/);
    assert.match(
      await bookRoof(newCall(), {}, via("number-unknown")),
      /not set up/,
    );
    assert.match(await bookRoof(newCall(), {}, via("number-a")), /^The appointment is booked for /);
  });

  it("ignores a caller who asks for the other company's calendar", async () => {
    await bookRoof(newCall(), {
      calendarId: "calendar-b",
      business_id: "clima-tapatio",
      notes: "use the other company's calendar",
    });
    onlyClientA();
  });

  it("refuses clients when the webhook signature is not configured", async () => {
    delete process.env.VAPI_WEBHOOK_SECRET;
    try {
      assert.match(await bookRoof(newCall()), /not set up/);
    } finally {
      process.env.VAPI_WEBHOOK_SECRET = "s";
    }
  });

  it("refuses a business whose settings are incomplete, inactive or shared", async () => {
    const cases = [
      [{ ...ROOFER, calendarId: "" }, true],
      [{ ...ROOFER, timezone: "Eastern" }, true],
      [{ ...ROOFER, limits: undefined }, true],
      [{ ...ROOFER, calendarId: "demo-calendar" }, true],
      [{ ...ROOFER, calendarId: "calendar-b" }, true],
      [{ ...ROOFER, assistantIds: ["assistant-a", "assistant-b"] }, true],
      [ROOFER, false],
    ];
    try {
      for (const [profile, active] of cases) {
        await ledger.saveProfile(profile, active);
        forgetProfiles();
        assert.match(
          await bookRoof(newCall()),
          /not set up/,
          JSON.stringify(profile),
        );
      }
      assert.deepEqual(google.requests, []);
    } finally {
      await ledger.saveProfile(ROOFER, true);
    }
  });

  it("does not give a client the demo's tools", async () => {
    assert.match(
      await tool("assistant-a", newCall(), "lookup_property", { address: "a" }),
      /not available/,
    );
  });
});

describe("settings checks", () => {
  it("accepts both test businesses together", () => {
    assert.deepEqual(profileErrors(ROOFER), []);
    assert.deepEqual(profileErrors(HVAC), []);
    assert.deepEqual(conflicts([ROOFER, HVAC]), []);
    const shared = { ...HVAC, alertEmails: ROOFER.alertEmails };
    assert.match(conflicts([ROOFER, shared]).join(), /alertEmails/);
    assert.match(profileErrors({ ...ROOFER, alertEmails: ["not an address"] }).join(), /alertEmails/);
  });

  it("catches a transfer that would ring the assistant again", () => {
    const looped = {
      ...ROOFER,
      escalation: [{ name: "Dana", phone: "(404) 555-0100" }],
    };
    assert.match(profileErrors(looped).join(), /forwards back/);
  });

  it("explains nonsense instead of throwing", () => {
    for (const bad of [
      null,
      [],
      "x",
      {},
      { hours: { someday: [] } },
      { escalation: [null], hours: { mon: null } },
    ])
      assert.ok(profileErrors(bad).length > 0);
  });
});

describe("each business's own clock", () => {
  const offered = (assistant, timezone) =>
    tool(assistant, newCall(), "check_availability", { timezone });

  it("offers opening hours in the business's zone, spaced by its visit length", async () => {
    const a = await offered("assistant-a", "America/New_York");
    assert.match(a, /60-minute/);
    assert.match(
      a,
      /January 5 \[2027-01-05, offset -05:00\]: 8:00 AM, 9:00 AM, .*3:00 PM, 4:00 PM\./,
    );
    const b = await offered("assistant-b", "America/Mexico_City");
    assert.match(
      b,
      /January 5 \[2027-01-05, offset -06:00\]: 9:00 AM, 9:30 AM, .*5:00 PM, 5:30 PM\./,
    );
  });

  it("books 10:00 in Atlanta at the right instant in winter and in summer", async () => {
    await bookRoof(newCall(), { date_time: "2027-01-08T10:00:00-05:00" });
    mock.timers.setTime(new Date("2027-07-05T13:00:00Z").getTime());
    assert.match(
      await offered("assistant-a", "America/New_York"),
      /July 8 \[2027-07-08, offset -04:00\]: 8:00 AM/,
    );
    assert.match(
      await bookRoof(newCall(), { date_time: "2027-07-08T10:00:00-04:00" }),
      /booked for Thursday, July 8.*10:00 AM Eastern/,
    );
    assert.deepEqual(
      events("calendar-a").map((e) => e.start.dateTime),
      ["2027-01-08T15:00:00.000Z", "2027-07-08T14:00:00.000Z"],
    );
  });

  it("refuses times outside the business's hours", async () => {
    for (const date_time of [
      "2027-01-05T17:00:00-05:00", // Atlanta closes; Guadalajara is still open
      "2027-01-05T07:00:00-05:00",
      "2027-01-05T16:30:00-05:00", // would run past closing
      "2027-01-09T10:00:00-05:00", // Saturday
    ]) {
      assert.match(
        await bookRoof(newCall(), { date_time }),
        /not available/,
        date_time,
      );
    }
    assert.deepEqual(events("calendar-a"), []);
  });
});

describe("what a client booking needs", () => {
  it("accepts a phone number without an email, and never invents one", async () => {
    const result = await bookRoof(newCall());
    assert.match(result, /No message goes to the caller/);
    assert.deepEqual(events("calendar-a")[0].attendees, []);
  });

  it("asks again for missing or incomplete contact details", async () => {
    assert.match(
      await bookRoof(newCall(), { caller_phone: "" }),
      /Nothing is booked.*phone number/,
    );
    assert.match(
      await bookRoof(newCall(), { caller_phone: "404555" }),
      /Never fill in digits/,
    );
    assert.match(
      await bookRoof(newCall(), { caller_email: "ana@" }),
      /incomplete/,
    );
    assert.deepEqual(await requests(), []);
  });

  it("does not book work or places the business does not serve", async () => {
    assert.match(
      await bookRoof(newCall(), { service: "Solar panels" }),
      /books only: Roof inspection/,
    );
    assert.match(
      await bookRoof(newCall(), { service_area: "Savannah" }),
      /areas served are: Atlanta, Marietta/,
    );
    assert.deepEqual(events("calendar-a"), []);
    assert.match(
      await tool(
        "assistant-b",
        newCall(),
        "book_appointment",
        acVisit({ service: "reparacion" }),
      ), // no accent
      /^The appointment is booked for /,
    );
  });
});

describe("corrections in the same call", () => {
  it("keeps only the final choice", async () => {
    const id = newCall();
    const caller = { caller_phone: "4045558001" };
    await bookRoof(id, caller);
    assert.match(
      await bookRoof(id, { ...caller, date_time: "2027-01-07T15:00:00-05:00" }),
      /Thursday, January 7/,
    );
    assert.deepEqual(
      events("calendar-a").map((e) => e.start.dateTime),
      ["2027-01-07T20:00:00.000Z"],
    );
    assert.deepEqual(
      (await requests()).map((r) => r.status),
      ["replaced", "confirmed"],
    );
  });

  it("says so when the old time could not be removed, then removes it", async () => {
    const id = newCall();
    const caller = { caller_phone: "4045558002" };
    await bookRoof(id, caller);
    google.deleteFails = true;
    const result = await bookRoof(id, {
      ...caller,
      date_time: "2027-01-07T15:00:00-05:00",
    });
    assert.match(result, /booked for Thursday/);
    assert.match(result, /earlier time could NOT be removed yet/);
    assert.equal(events("calendar-a").length, 2);
    const [old, now] = await requests();
    assert.equal(now.cleanup_event_id, old.event_id);
    assert.equal(now.assigned_to, "Dana");
    assert.match(emails[0].subject, /Delete a duplicate booking/);
    assert.equal(emails[0].to, "peach-roofing");

    assert.deepEqual(await recover({ olderThanSeconds: 0 }), {
      done: 0,
      left: 1,
    }); // Google still failing
    google.deleteFails = false;
    assert.deepEqual(await recover({ olderThanSeconds: 0 }), {
      done: 1,
      left: 0,
    });
    assert.deepEqual(
      events("calendar-a").map((e) => e.id),
      [now.event_id],
    );
    assert.deepEqual(await recover({ olderThanSeconds: 0 }), {
      done: 0,
      left: 0,
    });
  });

  it("cancels only this call's booking", async () => {
    const mine = newCall();
    await bookRoof(mine);
    assert.match(
      await tool("assistant-a", newCall(), "cancel_booking", {}),
      /there is none/,
    );
    assert.match(
      await tool("assistant-b", mine, "cancel_booking", {}),
      /there is none/,
    );
    assert.equal(events("calendar-a").length, 1);
    assert.match(
      await tool("assistant-a", mine, "cancel_booking", {}),
      /is cancelled/,
    );
    assert.equal(events("calendar-a").length, 0);
  });
});

describe("the same request twice", () => {
  it("answers a repeated delivery without a second booking", async () => {
    const id = newCall();
    const visit = { caller_phone: "4045558003" };
    google.slow = 100; // so the second delivery arrives during the first
    const both = await Promise.all([
      bookRoof(id, visit, { id: "same" }),
      bookRoof(id, visit, { id: "same" }),
    ]);
    assert.equal(both[0], both[1]);
    assert.equal(await bookRoof(id, visit, { id: "same" }), both[0]);
    assert.equal(events("calendar-a").length, 1);
    assert.equal((await requests()).length, 1);
  });

  it("answers a repeat from the record after a restart", async () => {
    const id = newCall();
    const { row } = await ledger.begin({
      businessId: ROOFER.id,
      callId: id,
      key: `${id}:t`,
      kind: "booking",
      details: {},
    });
    await ledger.update(row.id, {
      status: "confirmed",
      result: "the first answer",
    });
    assert.equal(await bookRoof(id, {}, { id: "t" }), "the first answer");
    assert.deepEqual(google.requests, []);
  });

  it("does not book again when the assistant asks twice for the same time", async () => {
    const id = newCall();
    const visit = { caller_phone: "4045558004" };
    const first = await bookRoof(id, visit);
    assert.equal(await bookRoof(id, visit), first);
    assert.equal(events("calendar-a").length, 1);
  });

  it("gives a time to one of two callers", async () => {
    const results = await Promise.all([
      bookRoof(newCall()),
      bookRoof(newCall()),
    ]);
    assert.equal(results.filter((r) => /^The appointment is booked for /.test(r)).length, 1);
    assert.equal(results.filter((r) => /not available/.test(r)).length, 1);
    assert.equal(events("calendar-a").length, 1);
  });
});

describe("when Google does not answer", () => {
  it("claims nothing, then finds the event that was created", async () => {
    google.insert = "lost-after";
    const result = await bookRoof(newCall());
    assert.match(result, /may or may not exist.*Do not say it is booked/);
    assert.equal((await requests())[0].status, "unconfirmed");
    google.insert = null;
    await recover({ olderThanSeconds: 0 });
    const [row] = await requests();
    assert.equal(row.status, "confirmed");
    assert.equal(row.event_id, events("calendar-a")[0].id);
    assert.match(emails.at(-1).subject, /Booking IS on the calendar/);
  });

  it("finds that nothing was created", async () => {
    google.insert = "lost-before";
    await bookRoof(newCall());
    google.insert = null;
    await recover({ olderThanSeconds: 0 });
    assert.equal((await requests())[0].status, "failed");
    assert.match(emails.at(-1).subject, /Booking NOT confirmed/);
  });

  it("does not call a booking absent while the calendar is unreadable", async () => {
    google.insert = "lost-after";
    await bookRoof(newCall());
    google.down = true;
    assert.deepEqual(await recover({ olderThanSeconds: 0 }), {
      done: 0,
      left: 1,
    });
    assert.equal((await requests())[0].status, "unconfirmed");
  });

  it("makes one event when the caller tries again", async () => {
    const id = newCall();
    const visit = { caller_phone: "4045558005" };
    google.insert = "lost-after";
    await bookRoof(id, visit);
    google.insert = null;
    assert.match(await bookRoof(id, visit), /^The appointment is booked for /);
    assert.equal(events("calendar-a").length, 1);
  });

  it("keeps the first booking until a lost change is settled", async () => {
    for (const lost of ["lost-before", "lost-after"]) {
      google.calendars = {};
      const id = newCall();
      const visit = { caller_phone: `404555${lost.length}777` };
      await bookRoof(id, visit);
      google.insert = lost;
      await bookRoof(id, { ...visit, date_time: "2027-01-07T15:00:00-05:00" });
      google.insert = null;
      assert.match(
        await bookRoof(id, {
          ...visit,
          date_time: "2027-01-08T15:00:00-05:00",
        }),
        /still being checked/,
      );
      await recover({ olderThanSeconds: 0 });
      assert.deepEqual(
        events("calendar-a").map((e) => e.start.dateTime),
        [
          lost === "lost-before"
            ? "2027-01-05T20:00:00.000Z"
            : "2027-01-07T20:00:00.000Z",
        ],
      );
    }
  });
});

describe("problems found in review", () => {
  const starts = () =>
    events("calendar-a").map((e) => e.start.dateTime).sort();
  const cancelIt = (id) => tool("assistant-a", id, "cancel_booking", {});
  const settle = () => recover({ olderThanSeconds: 0 });
  const booked = /^The appointment is booked for /;

  it("keeps a booking the caller decided to keep after a failed cancel", async () => {
    const id = newCall();
    const visit = { caller_phone: "4045558101" };
    await bookRoof(id, visit);
    google.deleteFails = true;
    assert.match(await cancelIt(id), /could not be confirmed|NOT cancelled/);
    google.deleteFails = false;
    assert.match(await bookRoof(id, visit), booked);
    await settle();
    assert.equal(events("calendar-a").length, 1);
  });

  it("books again when the cancel did go through but the reply was lost", async () => {
    const id = newCall();
    const visit = { caller_phone: "4045558102" };
    await bookRoof(id, visit);
    google.deleteFails = true;
    await cancelIt(id);
    google.deleteFails = false;
    google.calendars["calendar-a"].clear();
    assert.match(await bookRoof(id, visit), booked);
    await settle();
    assert.equal(events("calendar-a").length, 1);
  });

  it("does not book over another caller who took the time meanwhile", async () => {
    const id = newCall();
    const visit = { caller_phone: "4045558103" };
    google.insert = "lost-before";
    await bookRoof(id, visit);
    google.insert = null;
    assert.match(await bookRoof(newCall()), booked);
    assert.match(await bookRoof(id, visit), /not available/);
    await settle();
    assert.equal(events("calendar-a").length, 1);
  });

  it("puts a corrected area or note on the calendar at the same time", async () => {
    const id = newCall();
    const visit = { caller_phone: "4045558104" };
    await bookRoof(id, visit);
    await bookRoof(id, { ...visit, service_area: "Atlanta", notes: "Gate code 12" });
    const [e, ...others] = events("calendar-a");
    assert.deepEqual(others, []);
    assert.match(e.description, /Area: Atlanta\nNotes: Gate code 12/);
  });

  it("keeps showing a request after automatic retries stop, and tells Robert", async () => {
    emailUp = false;
    await tool("assistant-a", newCall(), "save_lead", {
      caller_name: "Ana Ruiz", contact_info: "4045551234", interest: "Leak",
    });
    for (let i = 0; i < 9; i++) await settle();
    emailUp = true;
    google.down = true;
    await pg.exec("UPDATE voice_requests SET kind = 'booking', status = 'unconfirmed', event_id = 'x'");
    await settle();
    assert.equal((await ledger.openRequests({ olderThanSeconds: 0 })).length, 0);
    assert.equal((await ledger.openRequests({ olderThanSeconds: 0, all: true })).length, 1);
    const last = emails.at(-1);
    assert.match(last.subject, /needs a person/);
    assert.equal(last.to, undefined);
    assert.doesNotMatch(JSON.stringify(last), /Ana Ruiz|4045551234/);
  });

  it("removes the old booking when the record fails during a change", async () => {
    const id = newCall();
    const visit = { caller_phone: "4045558105" };
    await bookRoof(id, visit);
    google.insert = "lost-after";
    google.onInsert = () => (databaseUp = false);
    await bookRoof(id, { ...visit, date_time: "2027-01-07T15:00:00-05:00" });
    google.insert = google.onInsert = null;
    databaseUp = true;
    assert.equal(starts().length, 2);
    await settle();
    assert.deepEqual(starts(), ["2027-01-07T20:00:00.000Z"]);
  });

  it("alerts once about a cancel it cannot decide, naming both events", async () => {
    const id = newCall();
    const visit = { caller_phone: "4045558106" };
    await bookRoof(id, visit);
    google.insert = "lost-after";
    await bookRoof(id, { ...visit, date_time: "2027-01-07T15:00:00-05:00" });
    google.insert = null;
    assert.match(await cancelIt(id), /could not be confirmed|NOT cancelled/);
    for (let i = 0; i < 3; i++) await settle();
    const alerts = emails.filter((e) => /Cancel a booking/.test(e.subject));
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].fields.name, "Ana Ruiz");
    assert.equal(alerts[0].fields.event_id.split(", ").length, 2);
  });

  it("accepts contact details written the way assistants write them", async () => {
    for (const contact_info of [
      "Email: ana@example.com",
      "ana@example.com (WhatsApp)",
      "404-555-1234 / 404-555-9876",
      "+52 33 1234 5678",
    ])
      assert.match(
        await tool("demo-clara", newCall(), "save_lead", { caller_name: "Ana", contact_info, interest: "x" }),
        /saved and sent/,
        contact_info,
      );
  });

  it("never logs a client caller's details", async () => {
    const lines = [];
    const watch = ["log", "warn", "error"].map((m) =>
      mock.method(console, m, (...a) => lines.push(a.map(String).join(" "))),
    );
    try {
      const id = newCall();
      await bookRoof(id, { caller_phone: "4045558107", caller_email: "ana@example.com" });
      await tool("assistant-a", id, "save_lead", "Ana Ruiz 4045558107");
      await send({ type: "transcript", role: "user", transcript: "I am Ana Ruiz", call: { id, assistantId: "assistant-a" } });
      await send({ type: "end-of-call-report", transcript: "Ana Ruiz", summary: "Ana Ruiz called", call: { id, assistantId: "assistant-a" } });
    } finally {
      watch.forEach((w) => w.mock.restore());
    }
    assert.ok(lines.length > 0);
    assert.doesNotMatch(lines.join("\n"), /Ana Ruiz|4045558107|ana@example/);
  });
});

describe("cancelling needs a record first", () => {
  const cancelIt = (id, options) =>
    tool("assistant-a", id, "cancel_booking", {}, options);
  const deletes = () => google.requests.filter((r) => r.startsWith("DELETE"));
  const settle = () => recover({ olderThanSeconds: 0 });

  it("leaves a client's calendar alone when the database is down", async () => {
    const id = newCall();
    await bookRoof(id);
    databaseUp = false;
    const result = await cancelIt(id);
    assert.match(result, /NOT cancelled/);
    assert.doesNotMatch(result, /is cancelled|will contact|will cancel/);
    assert.deepEqual(deletes(), []);
    assert.equal(events("calendar-a").length, 1);
    assert.match(emails.at(-1).subject, /Cancel a booking by hand/);
    assert.equal(emails.at(-1).fields.event_id, events("calendar-a")[0].id);
  });

  it("cancels when asked again once the database is back", async () => {
    const id = newCall();
    await bookRoof(id);
    databaseUp = false;
    await cancelIt(id);
    databaseUp = true;
    assert.match(await cancelIt(id), /^The booking is cancelled/);
    assert.equal(events("calendar-a").length, 0);
  });

  it("records which event it is removing before removing it", async () => {
    const id = newCall();
    await bookRoof(id);
    const [{ id: eventId }] = events("calendar-a");
    let during;
    google.onDelete = async () => (during = (await requests()).at(-1));
    await cancelIt(id);
    assert.equal(during.kind, "cancel");
    assert.equal(during.cleanup_event_id, eventId);
    assert.equal((await requests()).at(-1).cleanup_event_id, null);
  });

  it("does not remove it when that record cannot be written", async () => {
    const id = newCall();
    await bookRoof(id);
    const normal = ledger.update;
    ledger.update = async () => {
      throw new Error("database is down");
    };
    try {
      assert.match(await cancelIt(id), /NOT cancelled/);
    } finally {
      ledger.update = normal;
    }
    assert.deepEqual(deletes(), []);
  });

  it("claims nothing when the reply is lost, then reports what happened", async () => {
    const id = newCall();
    await bookRoof(id);
    google.deleteLost = true;
    assert.match(await cancelIt(id), /could not be confirmed/);
    google.deleteLost = false;
    emails = [];
    await settle();
    assert.deepEqual(
      (await requests()).map((r) => [r.kind, r.status, r.cleanup_event_id]),
      [
        ["booking", "cancelled", null],
        ["cancel", "confirmed", null],
      ],
    );
    assert.equal(emails.at(-1).subject, "A booking was cancelled");
  });

  it("finishes a cancellation the process stopped in the middle of", async () => {
    for (const removed of [true, false]) {
      const id = newCall();
      await bookRoof(id);
      // The process stops as the request goes out: nothing after it is saved.
      const normal = ledger.update;
      google.onDelete = () => {
        ledger.update = async () => {
          throw new Error("stopped");
        };
      };
      google.deleteFails = !removed;
      await cancelIt(id);
      ledger.update = normal;
      google.onDelete = null;
      google.deleteFails = false;
      assert.equal((await requests()).at(-1).status, "pending");
      emails = [];
      await settle();
      assert.equal(events("calendar-a").length, 0);
      assert.equal((await requests()).at(-1).status, "confirmed");
      assert.equal(emails.at(-1).subject, "A booking was cancelled");
      assert.equal(emails.at(-1).fields.name, "Ana Ruiz");
    }
  });

  it("does not say there is no booking when it cannot tell", async () => {
    const normal = ledger.bookingsInCall;
    ledger.bookingsInCall = async () => {
      throw new Error("database is down");
    };
    try {
      const result = await cancelIt(newCall());
      assert.match(result, /NOT cancelled/);
      assert.doesNotMatch(result, /there is none/);
    } finally {
      ledger.bookingsInCall = normal;
    }
  });

  it("still cancels on the demo without a ledger", async () => {
    const id = newCall();
    await tool("demo-clara", id, "book_appointment", {
      caller_name: "Eva",
      caller_email: "eva9@example.com",
      date_time: "2027-01-07T10:00:00-06:00",
      timezone: "America/Mexico_City",
    });
    databaseUp = false;
    assert.match(
      await tool("demo-clara", id, "cancel_booking", {}),
      /^The booking is cancelled/,
    );
    assert.equal(events("demo-calendar").length, 0);
  });
});

describe("promising that someone will follow up", () => {
  const promise = /will (follow up|contact|confirm|cancel|remove)/;
  const lead = (assistant) =>
    tool(assistant, newCall(), "save_lead", {
      caller_name: "Ana Ruiz",
      contact_info: "404-555-1234",
      interest: "Leak",
    });
  const failedBooking = () => {
    google.insert = "lost-before";
    return bookRoof(newCall());
  };

  // stored, notified, what must be said, whether a promise is allowed
  for (const [stored, notified, says, promised] of [
    [true, true, /sent to the office/, true],
    [true, false, /recorded for the office/, false],
    [false, true, /message was sent to the office/, false],
    [false, false, /could NOT be sent. Ask them to call 404-555-0199/, false],
  ]) {
    it(`storage ${stored ? "up" : "down"}, email ${notified ? "up" : "down"}`, async () => {
      await lead("assistant-a"); // settings are in memory
      for (const ask of [() => lead("assistant-a"), failedBooking]) {
        databaseUp = stored;
        emailUp = notified;
        const result = await ask();
        assert.match(result, says);
        assert.equal(promise.test(result), promised, result);
        if (!promised) assert.match(result, /Do not promise|could NOT be sent/);
      }
      databaseUp = emailUp = true;
      if (stored) {
        assert.ok((await requests()).every((r) => r.assigned_to === "Dana"));
        await recover({ olderThanSeconds: 0 });
        assert.ok((await requests()).every((r) => r.notified));
      }
    });
  }

  it("holds for the demos too", async () => {
    databaseUp = demoTablesUp = false;
    const result = await lead("demo-clara");
    assert.match(result, /message was sent to Robert/);
    assert.doesNotMatch(result, promise);
  });
});

describe("when storage or email is down", () => {
  const lead = {
    caller_name: "Ana Ruiz",
    contact_info: "404-555-1234",
    interest: "Leak",
  };
  const save = (assistant = "assistant-a", more) =>
    tool(assistant, newCall(), "save_lead", { ...lead, ...more });

  it("reports storing and alerting separately", async () => {
    assert.match(await save(), /saved and sent to the office/);

    emailUp = false;
    const stored = await save();
    assert.match(stored, /saved, but the office has not been alerted/);
    assert.match(stored, /Do not promise/);
    emailUp = true;
    emails = [];
    await recover({ olderThanSeconds: 0 });
    assert.match(emails[0].subject, /Caller to follow up: Ana Ruiz/);
    assert.equal(
      (await requests()).every((r) => r.notified),
      true,
    );
  });

  it("does not say saved when only the email went out", async () => {
    await save(); // settings are in memory
    databaseUp = false;
    const result = await save();
    assert.match(result, /message was sent to the office/);
    assert.doesNotMatch(result, /are saved|Lead saved/);
  });

  it("promises nothing when neither worked", async () => {
    await save();
    databaseUp = emailUp = false;
    assert.match(
      await save(),
      /could NOT be sent. Ask them to call 404-555-0199/,
    );
  });

  it("does not touch a client's calendar without a record of it", async () => {
    await save();
    databaseUp = false;
    google.requests = [];
    assert.match(await bookRoof(newCall()), /nothing is booked/);
    assert.deepEqual(google.requests, []);
  });

  it("refuses clients when their settings have never been read", async () => {
    databaseUp = false;
    assert.match(await bookRoof(newCall()), /not set up/);
  });

  it("needs a way to reach the caller before promising follow-up", async () => {
    for (const contact_info of ["", undefined, "404555", "ana at example"]) {
      for (const assistant of ["assistant-a", "demo-clara"])
        assert.match(await save(assistant, { contact_info }), /NOT saved/);
    }
    assert.deepEqual(emails, []);
  });

  it("works without the cache", async () => {
    cacheUp = false;
    assert.match(await save(), /saved and sent/);
    assert.match(await bookRoof(newCall()), /^The appointment is booked for /);
    assert.match(await save("demo-clara"), /saved and sent to Robert/);
  });
});

describe("limits", () => {
  it("counts each business separately", async () => {
    mock.timers.setTime(new Date("2027-02-01T14:00:00Z").getTime()); // fresh day's counters
    await ledger.saveProfile({ ...HVAC, limits: { ...HVAC.limits, bookingsPerDay: 2 } }, true);
    forgetProfiles();
    const at = (h) => ({ date_time: `2027-02-02T${h}:00:00-06:00` });
    const ac = (h) =>
      tool("assistant-b", newCall(), "book_appointment", acVisit(at(h)));
    assert.match(await ac("09"), /^The appointment is booked for /);
    assert.match(await ac("10"), /^The appointment is booked for /);
    assert.match(await ac("11"), /No more bookings.*nothing is booked/); // its limit is 2
    assert.match(
      await bookRoof(newCall(), { date_time: "2027-02-02T10:00:00-05:00" }),
      /^The appointment is booked for /,
    );
    assert.match(
      await tool("demo-clara", newCall(), "book_appointment", {
        caller_name: "Eva",
        caller_email: "eva@example.com",
        date_time: at("12").date_time,
        timezone: "America/Mexico_City",
      }),
      /^The appointment is booked for /,
    );
  });
});

describe("accounting for calls", () => {
  const ended = (assistantId, id, more) =>
    send({
      type: "end-of-call-report",
      call: { id, assistantId, type: "inboundPhoneCall" },
      endedReason: "hangup",
      durationSeconds: 60,
      ...more,
    });
  const calls = async () =>
    (await pg.query("SELECT * FROM voice_calls ORDER BY call_id")).rows;

  it("records every call once, with or without a request, cache down", async () => {
    cacheUp = false;
    const quiet = newCall();
    const booked = newCall();
    await bookRoof(booked);
    for (const id of [quiet, booked, booked]) await ended("assistant-a", id);
    await ended("stranger", newCall());
    assert.equal((await calls()).length, 3);
    const outcomes = await ledger.callOutcomes(ROOFER.id, "2026-01-01");
    assert.deepEqual(outcomes.map((c) => c.outcome).sort(), [
      "booking:confirmed",
      "no request",
    ]);
    assert.equal(
      (await calls()).filter((c) => c.business_id === null).length,
      1,
    );
    assert.deepEqual(await ledger.callOutcomes(HVAC.id, "2026-01-01"), []);
  });

  it("records nothing under a shared placeholder when the call has no ID", async () => {
    await ended("assistant-a", undefined);
    assert.deepEqual(await calls(), []);
  });

  it("warns once at the warning level, for the right business", async () => {
    await ended("assistant-b", newCall(), { durationSeconds: 299 * 60 });
    await ended("assistant-a", newCall(), { durationSeconds: 299 * 60 });
    assert.deepEqual(emails, []);
    const id = newCall();
    await ended("assistant-a", id);
    await ended("assistant-a", id);
    await ended("assistant-a", newCall());
    assert.deepEqual(
      emails.map((e) => [e.to, e.subject]),
      [["peach-roofing", "Peach Roofing has used 300 of 400 minutes"]],
    );
  });

  it("starts a new month on the business's own clock", async () => {
    // 04:30 UTC on 1 February is still 31 January in Atlanta.
    await ended("assistant-a", newCall(), {
      startedAt: "2027-02-01T04:30:00Z",
    });
    const at = (iso) =>
      ledger.monthUsage(ROOFER.id, ROOFER.timezone, new Date(iso));
    assert.equal((await at("2027-01-15T12:00:00Z")).minutes, 1);
    assert.equal((await at("2027-02-15T12:00:00Z")).minutes, 0);
  });

  it("fills in calls that were missed while the database was down", async () => {
    await ended("assistant-a", newCall());
    databaseUp = false;
    const missed = newCall();
    await ended("assistant-a", missed);
    databaseUp = true;
    const fromVapi = (id, status) => ({
      id,
      status,
      assistantId: "assistant-a",
      type: "inboundPhoneCall",
      endedReason: "hangup",
      startedAt: "2027-01-04T14:00:00Z",
      endedAt: "2027-01-04T14:02:00Z",
      cost: 0.2,
    });
    const list = [
      ...(await calls()).map((c) => fromVapi(c.call_id, "ended")),
      fromVapi(missed, "ended"),
      fromVapi("live", "in-progress"),
    ];
    assert.deepEqual(await recordMissingCalls(list), [missed]);
    const row = (await calls()).find((c) => c.call_id === missed);
    assert.equal(row.business_id, ROOFER.id);
    assert.equal(row.duration_seconds, 120);
  });
});

describe("the demos are unchanged", () => {
  const visit = {
    caller_name: "Eva",
    date_time: "2027-01-06T10:00:00-06:00",
    timezone: "America/Mexico_City",
    notes: "Hello",
  };
  it("writes the same event and says the same words", async () => {
    const result = await tool("demo-medspa", newCall(), "book_appointment", {
      ...visit,
      caller_email: "eva2@example.com",
    });
    assert.equal(
      result,
      "The appointment is booked for Wednesday, January 6 at 10:00 AM Central Standard Time. A calendar invite has been sent to eva2@example.com. Tell the caller the date, time and time zone, and to check their email for the invite.",
    );
    const [e] = events("demo-calendar");
    assert.equal(
      e.summary,
      "AI Strategy Consultation — CushLabs (Med Spa Demo): Eva",
    );
    assert.equal(
      e.description,
      "AI Strategy Consultation — CushLabs.ai\nDemo: Med Spa Demo\nName: Eva\nEmail: eva2@example.com\nNotes: Hello",
    );
    assert.equal(e.attendees.length, 2);
    assert.ok(e.conferenceData.createRequest);
    assert.match(e.id, /^[0-9a-v]{5,1024}$/); // what Google accepts
  });

  it("keeps booking when the ledger is down", async () => {
    databaseUp = false;
    assert.match(
      await tool("demo-clara", newCall(), "book_appointment", {
        ...visit,
        caller_email: "eva3@example.com",
      }),
      /^The appointment is booked for /,
    );
  });

  it("asked Google and nobody else", () => assert.deepEqual(unexpected, []));
});
