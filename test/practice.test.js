const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

delete process.env.VAPI_WEBHOOK_SECRET;
delete process.env.DATABASE_URL;
delete process.env.UPSTASH_REDIS_REST_URL;
process.env.VAPI_ASSISTANT_ID_CUSHLABS = "clara";
process.env.VAPI_ASSISTANT_ID_MEDSPA = "medspa";
process.env.VAPI_ASSISTANT_ID_TRADES = "mike";
process.env.VAPI_ASSISTANT_ID_TRADES_ES = "mike-es";

const stub = (name, exports) => {
  const file = require.resolve(path.join(__dirname, "..", "services", name));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
let emails = [];
let delivered = true;
let saved = true;
let calendar = 0;
stub("notify.js", {
  notifyOwner: async (subject, fields) => {
    emails.push({ subject, fields });
    return delivered;
  },
});
stub("redis.js", {
  storeLeadData: async () => {},
  deleteLeadData: async () => {},
});
stub("db.js", {
  saveLead: async () => {
    if (!saved) throw new Error("down");
  },
  saveBooking: async () => ({}),
  updateLeadWithCallData: async () => {},
});
const touched = async () => {
  calendar++;
  return { friendlyTime: "Tuesday", eventId: "ev", timezone: "x", days: [] };
};
stub("calendar.js", {
  getAvailableSlots: touched,
  cancelEvent: touched,
  bookAppointment: touched,
});

const express = require("express");
const { openings } = require("../services/practice");

let server;
let url;
let note;
before(async () => {
  note = (await import("../public/js/call-note.js")).buildNote;
  const app = express();
  app.use(express.json());
  app.use("/", require("../routes/webhook"));
  server = app.listen(0);
  url = `http://127.0.0.1:${server.address().port}/`;
});
after(() => server.close());
beforeEach(() => {
  emails = [];
  calendar = 0;
  delivered = saved = true;
});

let count = 0;
/** One phone call: remembers what Mike did, the way the page does. */
function phone(assistantId = "mike") {
  const callId = `call-${++count}`;
  const filed = [];
  const answers = {};
  return {
    async tool(name, details = {}, id = `tool-${++count}`) {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: {
            type: "tool-calls",
            call: { id: callId, assistantId },
            toolCallList: [{ id, function: { name, arguments: details } }],
          },
        }),
      });
      const { result } = (await response.json()).results[0];
      filed.push({ id, name, details });
      answers[id] = result;
      return result;
    },
    note: () => note(filed, answers),
  };
}

const visit = (start, more) => ({
  caller_name: "Dana Lee",
  caller_phone: "404-555-0142",
  property_address: "218 Maple Street, Marietta",
  request: "Missing shingles",
  date_time: start.toISOString(),
  ...more,
});
const lead = {
  caller_name: "Dana Lee",
  contact_info: "404-555-0142",
  property_address: "218 Maple Street, Marietta",
  interest: "URGENT: leak in the ceiling",
};
const times = () => openings().flatMap((d) => d.times);
const row = (n, label) => n.rows.find(([l]) => l === label)?.[1];

describe("the practice calendar", () => {
  it("opens working days only, in Eastern time, with some times taken", () => {
    // A Friday evening in winter and the weekend the clocks change.
    for (const now of ["2027-01-08T23:00:00Z", "2027-03-12T15:00:00Z"]) {
      const days = openings(new Date(now));
      assert.equal(days.length, 7);
      for (const { date, times } of days) {
        assert.ok(![0, 6].includes(new Date(`${date}T12:00Z`).getUTCDay()));
        assert.ok(times.length >= 1 && times.length < 5);
        for (const t of times) {
          assert.ok(t > new Date(now));
          const hour = t.toLocaleString("en-US", {
            timeZone: "America/New_York",
            hour: "numeric",
            hourCycle: "h23",
          });
          assert.ok(hour >= 9 && hour <= 16, `${date} ${hour}`);
        }
      }
      assert.deepEqual(days, openings(new Date(now)));
    }
  });

  it("books, moves and cancels without touching the real calendar or an inbox", async () => {
    for (const assistant of ["mike", "mike-es"]) {
      const call = phone(assistant);
      const [first, second] = times();
      assert.match(
        await call.tool("check_availability"),
        /^Open times, in Eastern time/,
      );
      assert.match(
        await call.tool("book_appointment", visit(first)),
        /^The appointment is booked for .+ Eastern time\. .*nobody will really come, and no email/,
      );
      assert.equal(call.note().status, "Booked");
      assert.match(
        await call.tool("book_appointment", visit(second)),
        /It replaces the one on/,
      );
      const day = second.toLocaleString("en-US", {
        timeZone: "America/New_York",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
      const [number, clock] =
        day.split(" at ").length > 1 ? day.split(" at ") : day.split(", ");
      const shown = row(call.note(), "Booked for");
      assert.ok(
        shown.includes(number) && shown.includes(clock),
        `${shown} | ${day}`,
      );
      assert.match(
        await call.tool("cancel_booking"),
        /^The booking is cancelled/,
      );
      assert.equal(call.note().status, "Cancelled");
      assert.match(await call.tool("cancel_booking"), /^NOT cancelled/);
      assert.equal(call.note().status, "Cancelled");
    }
    assert.equal(calendar, 0);
    assert.equal(emails.length, 0);
  });

  it("refuses times that are not open and keeps an earlier booking", async () => {
    const call = phone();
    const [open] = times();
    const shut = [
      new Date(Date.now() - 86400000),
      new Date(open.getTime() + 7 * 60000),
      new Date(Date.now() + 90 * 86400000),
    ];
    for (const time of shut) {
      const answer = await call.tool("book_appointment", visit(time));
      assert.match(answer, /^NOT booked: .*Nothing is booked/);
    }
    assert.match(
      await call.tool(
        "book_appointment",
        visit(open, { date_time: "Thursday" }),
      ),
      /^NOT booked/,
    );
    assert.equal(call.note().status, "Not booked");
    await call.tool("book_appointment", visit(open));
    assert.match(
      await call.tool("book_appointment", visit(shut[1])),
      /still stands/,
    );
    assert.equal(call.note().status, "Booked");
  });

  it("reads a time without an offset as Eastern time", async () => {
    const [
      {
        date,
        times: [start],
      },
    ] = openings();
    const clock = start.toLocaleTimeString("en-GB", {
      timeZone: "America/New_York",
    });
    const call = phone();
    await call.tool(
      "book_appointment",
      visit(start, { date_time: `${date}T${clock}` }),
    );
    assert.equal(call.note().status, "Booked");
    assert.match(row(call.note(), "Booked for"), /Eastern time$/);
  });

  it("is closed on fixed holidays", () => {
    for (const day of ["2027-12-24", "2027-12-31"]) {
      const dates = openings(new Date(`${day}T12:00Z`)).map(({ date }) => date);
      assert.ok(!dates.includes("2027-12-25") && !dates.includes("2028-01-01"));
    }
    const dates = openings(new Date("2026-12-31T12:00Z")).map(
      ({ date }) => date,
    );
    assert.equal(dates[1], "2027-01-04", "New Year's Day is a Friday");
  });

  it("needs an address, and has no other tools", async () => {
    const call = phone();
    const answer = await call.tool(
      "book_appointment",
      visit(times()[0], { property_address: "" }),
    );
    assert.match(answer, /^NOT booked: .*address/);
    const other = await call.tool("qualify_lead", {
      user_name: "x",
      contact_info: "404-555-0142",
    });
    assert.match(other, /Nothing was done/);
    assert.equal(emails.length, 0);
  });

  it("gives an example that can really be booked", async () => {
    const call = phone();
    const [, example] = /for example (\S+) for/.exec(
      await call.tool("check_availability"),
    );
    assert.match(
      await call.tool(
        "book_appointment",
        visit(new Date(), { date_time: example }),
      ),
      /^The appointment is booked/,
    );
  });

  it("asks for a complete phone number", async () => {
    const [start] = times();
    assert.match(
      await phone().tool(
        "book_appointment",
        visit(start, { caller_phone: "555-0142" }),
      ),
      /^NOT booked: .*complete phone number/,
    );
  });

  it("gives a repeated request the same answer", async () => {
    const call = phone();
    const [first] = times();
    await call.tool("book_appointment", visit(first));
    const once = await call.tool("cancel_booking", {}, "same");
    assert.equal(await call.tool("cancel_booking", {}, "same"), once);
  });

  it("is only for Mike", async () => {
    for (const assistant of ["clara", "medspa"]) {
      await phone(assistant).tool("check_availability", {});
    }
    assert.equal(calendar, 2);
    const stranger = await phone("unknown").tool("check_availability");
    assert.match(stranger, /not set up/);
    assert.match(await phone(undefined).tool("book_appointment"), /^The|^NOT/);
  });
});

describe("the note after a call", () => {
  it("says callback only when the details were passed on", async () => {
    const call = phone();
    const answer = await call.tool("save_lead", lead);
    assert.match(answer, /^Lead saved/);
    assert.doesNotMatch(answer, /Robert/);
    assert.equal(emails[0].fields.property_address, lead.property_address);
    assert.equal(call.note().status, "Callback needed");
    assert.equal(row(call.note(), "Address"), lead.property_address);
  });

  it("says so when nothing was passed on", async () => {
    delivered = saved = false;
    const call = phone();
    const answer = await call.tool("save_lead", lead);
    assert.match(answer, /^NOT confirmed/);
    assert.doesNotMatch(answer, /Robert/);
    assert.equal(call.note().status, "Not passed on");
  });

  it("does not trust a request without an answer", () => {
    const filed = (name, details) => [{ id: "1", name, details }];
    assert.equal(note(filed("save_lead", lead), {}).status, "Not passed on");
    const booking = visit(new Date("2027-01-07T18:00:00Z"));
    const unsure = note(filed("book_appointment", booking), {});
    assert.equal(unsure.status, "Not booked");
    assert.equal(
      row(unsure, "Asked for"),
      "Thursday, January 7 at 1:00 PM Eastern time",
    );
    assert.equal(note([], {}), null);
  });

  it("claims nothing when a cancellation gets no answer", async () => {
    const booked = {
      id: "1",
      name: "book_appointment",
      details: visit(new Date()),
    };
    const answers = {
      1: "The appointment is booked for Thursday, January 7 at 1:00 PM Eastern time. x",
    };
    const filed = [booked, { id: "2", name: "cancel_booking", details: {} }];
    assert.equal(note(filed, answers).status, "Not confirmed");
    answers[2] = "NOT cancelled: x";
    assert.equal(note(filed, answers).status, "Booked");
  });

  it("asks for the area code, never for an email", async () => {
    const answer = await phone().tool("save_lead", {
      ...lead,
      contact_info: "555-0142",
    });
    assert.match(answer, /^NOT saved: .*area code/);
    assert.doesNotMatch(answer, /email/i);
  });

  it("shows a new booking made after a cancellation", async () => {
    const call = phone();
    const [first, second] = times();
    await call.tool("book_appointment", visit(first));
    await call.tool("cancel_booking");
    await call.tool("book_appointment", visit(second));
    assert.equal(call.note().status, "Booked");
  });

  it("shows a callback and the cancelled time together", async () => {
    const call = phone();
    await call.tool("book_appointment", visit(times()[0]));
    await call.tool("cancel_booking");
    await call.tool("save_lead", lead);
    assert.equal(call.note().status, "Callback needed");
    assert.ok(row(call.note(), "Cancelled"));
  });

  it("keeps a booking when a later note fails", async () => {
    const call = phone();
    await call.tool("book_appointment", visit(times()[0]));
    delivered = saved = false;
    await call.tool("save_lead", lead);
    assert.equal(call.note().status, "Booked");
  });
});

describe("the phone number on the note", () => {
  it("is easy to read, and is never changed when it is not a US number", () => {
    const shown = (contact_info) =>
      Object.fromEntries(
        note([{ id: "1", name: "save_lead", details: { contact_info } }], {
          1: "Lead saved.",
        }).rows,
      ).Phone;
    assert.equal(shown("4045550142"), "(404) 555-0142");
    assert.equal(shown("+1 404-555-0142"), "(404) 555-0142");
    assert.equal(shown("+52 33 1234 5678"), "+52 33 1234 5678");
    assert.equal(shown("dana@example.com"), "dana@example.com");
  });
});
