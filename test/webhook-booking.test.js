const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

delete process.env.VAPI_WEBHOOK_SECRET;
delete process.env.DATABASE_URL;
delete process.env.VAPI_API_PRIVATE_KEY;
process.env.VAPI_ASSISTANT_ID_CUSHLABS = "clara";
delete process.env.UPSTASH_REDIS_REST_URL;

const stub = (name, exports) => {
  const file = require.resolve(path.join(__dirname, "..", "services", name));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
};

let sent = [];
let delivered = true;
let calendarError = null;
let cancelled = [];
let booked = 0;
stub("notify.js", {
  notifyOwner: async (subject, fields) => {
    sent.push({ subject, fields });
    return delivered;
  },
});
stub("redis.js", {
  storeLeadData: async () => {},
  getLeadData: async () => null,
  deleteLeadData: async () => {},
});
stub("db.js", {
  saveLead: async () => ({}),
  saveBooking: async () => ({}),
  updateLeadWithCallData: async () => {},
});
stub("calendar.js", {
  getAvailableSlots: async () => ({ timezone: "America/Chicago", days: [] }),
  cancelEvent: async (_business, id) => cancelled.push(id),
  bookAppointment: async () => {
    if (calendarError) throw calendarError;
    booked++;
    return { friendlyTime: "Tuesday, January 5, 11:00 AM", eventId: `ev${booked}` };
  },
});

const express = require("express");
const router = require("../routes/webhook");

let server;
let url;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/webhook", router);
  server = app.listen(0);
  url = `http://127.0.0.1:${server.address().port}/api/webhook`;
});
after(() => server.close());
beforeEach(() => {
  sent = [];
  delivered = true;
  calendarError = null;
  cancelled = [];
  booked = 0;
});

const post = async (message) =>
  (
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message }),
    })
  ).json();

let n = 0;
const toolCall = (name, args, id = `t${++n}`) => ({
  id,
  function: { name, arguments: args },
});
const book = async (callId, email) => {
  const body = await post({
    type: "tool-calls",
    call: { id: callId, assistantId: "clara" },
    toolCallList: [
      toolCall("book_appointment", {
        caller_name: "Ana",
        caller_email: email,
        date_time: "2027-01-05T11:00:00-06:00",
        timezone: "America/Chicago",
      }),
    ],
  });
  return body.results[0].result;
};

describe("booking through the webhook", () => {
  it("reads back the time zone with a confirmed booking", async () => {
    assert.match(
      await book("k1", "ana1@example.com"),
      /booked for .*11:00 AM Central Standard Time/,
    );
    assert.equal(sent.length, 0);
  });

  it("says a failed booking failed and emails the caller's details", async () => {
    calendarError = new Error("Calendar API 500");
    const result = await book("k2", "ana2@example.com");
    assert.match(result, /nothing is booked/);
    // There is no database here, so the email is all there is.
    assert.match(result, /message was sent to Robert/);
    assert.doesNotMatch(result, /will (confirm|follow up)/);
    assert.equal(sent[0].fields.email, "ana2@example.com");
    assert.equal(sent[0].fields.requested_time, "2027-01-05T11:00:00-06:00");
  });

  it("does not claim Robert has the details when the email failed too", async () => {
    calendarError = new Error("down");
    delivered = false;
    assert.match(
      await book("k3", "ana3@example.com"),
      /could NOT be sent.*robert@cushlabs\.ai/,
    );
  });

  it("replaces the earlier booking when the same call corrects the email", async () => {
    await book("k4", "ana4@example.com");
    assert.match(await book("k4", "right@example.com"), /appointment is booked for/);
    assert.deepEqual(cancelled, ["ev1"]);
  });

  it("keeps the earlier booking when the replacement fails", async () => {
    await book("k6", "ana6@example.com");
    calendarError = new Error("down");
    await book("k6", "new6@example.com");
    assert.deepEqual(cancelled, []);
  });

  it("cancels only what this call booked", async () => {
    const cancel = async (callId) =>
      (await post({ type: "tool-calls", call: { id: callId, assistantId: "clara" }, toolCallList: [toolCall("cancel_booking", {})] })).results[0].result;
    assert.match(await cancel("k7"), /there is none/);
    await book("k7", "ana7@example.com");
    assert.match(await cancel("k8"), /there is none/);
    assert.match(await cancel("k7"), /is cancelled/);
    assert.deepEqual(cancelled, ["ev1"]);
  });

  it("answers every tool called in one turn", async () => {
    const body = await post({
      type: "tool-calls",
      call: { id: "k5", assistantId: "clara" },
      toolCallList: [
        toolCall("check_availability", {}, "a"),
        toolCall(
          "save_lead",
          { caller_name: "Ana", contact_info: "a@b.co", interest: "demo" },
          "b",
        ),
      ],
    });
    assert.deepEqual(
      body.results.map((r) => r.toolCallId),
      ["a", "b"],
    );
    assert.equal(sent[0].fields.contact_info, "a@b.co");
  });
});
