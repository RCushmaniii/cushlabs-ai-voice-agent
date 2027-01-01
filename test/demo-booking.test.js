const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

delete process.env.UPSTASH_REDIS_REST_URL;
const { reserveBooking } = require("../services/booking-limits");
const {
  WEB_ASSISTANTS,
  buildModel,
  MARKER,
} = require("../services/web-assistants");

const live = () => ({
  provider: "anthropic",
  model: "m",
  messages: [{ role: "system", content: "You are a persona." }],
  tools: [{ type: "endCall" }],
});
const prompt = (model) => model.messages[0].content;
const toolNames = (model) => model.tools.map((t) => t.function?.name || t.type);

describe("web assistants", () => {
  it("gives every assistant a way to check and book", () => {
    for (const [name, config] of Object.entries(WEB_ASSISTANTS)) {
      const model = buildModel(live(), config);
      for (const tool of Object.values(config.names)) {
        assert.ok(toolNames(model).includes(tool), `${name} lacks ${tool}`);
        assert.ok(
          prompt(model).includes(tool),
          `${name} is not told about ${tool}`,
        );
      }
      assert.ok(
        toolNames(model).includes("endCall"),
        "unmanaged tools are kept",
      );
    }
  });

  it("tells every assistant who Robert is, without a year count", () => {
    for (const [name, config] of Object.entries(WEB_ASSISTANTS)) {
      const p = prompt(buildModel(live(), config));
      assert.match(
        p,
        /Robert Cushman (founded|lo fundó)|Robert Cushman founded it/,
        name,
      );
      assert.match(
        p,
        config.lang === "es" ? /una sola persona/ : /one-person business/,
        name,
      );
      assert.doesNotMatch(p, /\d+\+?\s*(years|años)/i, name);
      assert.doesNotMatch(
        p,
        /our (engineering )?team|nuestro equipo de ingeniería/i,
        name,
      );
    }
  });

  it("writes Spanish with usted and no Iberian words", () => {
    const p = prompt(
      buildModel(live(), WEB_ASSISTANTS.VAPI_ASSISTANT_ID_CUSHLABS_ES),
    );
    assert.doesNotMatch(
      p,
      /\b(vosotros|vuestr\w*|habéis|ordenador|vale|coger)\b/i,
    );
  });

  it("changes nothing when run twice", () => {
    const config = WEB_ASSISTANTS.VAPI_ASSISTANT_ID_MEDSPA;
    const once = buildModel(live(), config);
    assert.deepEqual(buildModel(once, config), once);
    assert.equal(prompt(once).split(MARKER).length, 2);
  });
});

describe("booking limits", () => {
  it("allows one booking a call and two a day per email", async () => {
    assert.equal(
      (await reserveBooking({ callId: "a", contact: "x@y.com" })).ok,
      true,
    );
    assert.equal(
      (await reserveBooking({ callId: "a", contact: "z@y.com" })).ok,
      false,
    );
    assert.equal(
      (await reserveBooking({ callId: "b", contact: "X@Y.com " })).ok,
      true,
    );
    assert.equal(
      (await reserveBooking({ callId: "c", contact: "x@y.com" })).ok,
      false,
    );
  });

  it("gives a released booking back, and caps the day for everyone", async () => {
    const first = await reserveBooking({ callId: "d", contact: "d@y.com" });
    await first.release();
    assert.equal(
      (await reserveBooking({ callId: "d", contact: "d@y.com" })).ok,
      true,
    );
    let allowed = 0;
    for (let i = 0; i < 20; i++) {
      if ((await reserveBooking({ callId: `e${i}`, contact: `e${i}@y.com` })).ok)
        allowed++;
    }
    assert.equal(allowed, 7); // 10 a day, 3 already held
  });
});

describe("the email about a failed booking", () => {
  const { emailBody } = require("../services/notify");

  it("leads with the task and reads like a note, not a database row", () => {
    const body = emailBody("Booking NOT confirmed: Ana", {
      name: "Ana",
      email: "ana@example.com",
      requested_time: "2026-12-31T10:00:00-06:00",
      time_zone: "America/Mexico_City",
      notes: "",
      call_id: "abc",
    });
    assert.deepEqual(Object.keys(body), ["What to do", "Name", "Email", "Requested time"]);
    assert.match(body["Requested time"], /Thursday, December 31.*10:00 AM/);
  });
});

describe("who receives an alert", () => {
  const { mock } = require("node:test");
  const { notifyOwner } = require("../services/notify");
  const client = { id: "peach", name: "Peach Roofing", alertEmails: ["office@peach.example"] };

  /** Answer every request to Resend with `reply` and return what was sent. */
  async function sending(reply, work) {
    const sent = [];
    process.env.RESEND_API_KEY = "test-key";
    const fetched = mock.method(global, "fetch", async (url, { body }) => {
      sent.push({ url, ...JSON.parse(body) });
      if (reply instanceof Error) throw reply;
      return { ok: reply.status === 200, status: reply.status, json: async () => reply.body };
    });
    const logged = mock.method(console, "error", () => {});
    try {
      await work();
    } finally {
      fetched.mock.restore();
      logged.mock.restore();
      delete process.env.RESEND_API_KEY;
    }
    return { sent, log: JSON.stringify(logged.mock.calls.map((c) => c.arguments)) };
  }
  const accepted = { status: 200, body: { id: "email-1" } };

  it("goes to the client's own address, and to Robert for everything else", async () => {
    const { sent } = await sending(accepted, async () => {
      assert.equal(await notifyOwner("New lead: Ana", {}, client), true);
      assert.equal(await notifyOwner("New lead: Ana", {}, { isDemo: true }), true);
      assert.equal(await notifyOwner("New lead: Ana", {}), true);
    });
    assert.deepEqual(
      sent.map((m) => [m.url, m.to, m.subject]),
      [
        ["https://api.resend.com/emails", ["office@peach.example"], "[Peach Roofing] New lead: Ana"],
        ["https://api.resend.com/emails", ["robert@cushlabs.ai"], "[Voice demo] New lead: Ana"],
        ["https://api.resend.com/emails", ["robert@cushlabs.ai"], "[Voice demo] New lead: Ana"],
      ],
    );
  });

  it("lets a reply reach the caller, but only at a real address", async () => {
    const { sent } = await sending(accepted, async () => {
      await notifyOwner("New lead: Ana", { contact_info: "ana@example.com" });
      await notifyOwner("New lead: Ana", { contact_info: "404-555-0142" });
    });
    assert.equal(sent[0].reply_to, "ana@example.com");
    assert.equal("reply_to" in sent[1], false);
    assert.match(sent[1].text, /Contact: 404-555-0142/);
  });

  it("shows what a caller said as text, never as markup", async () => {
    const { sent } = await sending(accepted, () =>
      notifyOwner("New lead: <b>Ana</b>\nBcc: x", { notes: '<img src="x">' }),
    );
    assert.doesNotMatch(sent[0].html, /<img|<b>/);
    assert.match(sent[0].html, /&lt;img src=&quot;x&quot;&gt;/);
    assert.doesNotMatch(sent[0].subject, /\n/);
  });

  it("reports a refusal without logging who called", async () => {
    const refusals = [
      { status: 429, body: { name: "daily_quota_exceeded", message: "for ana@example.com" } },
      { status: 200, body: {} },
      new Error("timed out"),
    ];
    for (const refusal of refusals) {
      const { log } = await sending(refusal, async () => {
        assert.equal(await notifyOwner("New lead: Ana", {}, client), false);
      });
      assert.match(log, /Not sent \(alert for peach\)/);
      assert.doesNotMatch(log, /Ana|ana@/);
    }
  });

  it("says no when the key is missing", async () => {
    const logged = mock.method(console, "error", () => {});
    assert.equal(await notifyOwner("New lead: Ana", {}, client), false);
    logged.mock.restore();
  });
});

describe("the email box", () => {
  const { readFileSync } = require("node:fs");
  const page = (file) => readFileSync(require.resolve(`../public/${file}`), "utf8");

  it("is on every page with a web call, and only those assistants mention it", () => {
    const callers = ["index.html", "medspa.html", "nyc-coaching.html"];
    for (const file of callers) {
      assert.match(page(file), /attachEmailBox\(vapi\)/, file);
    }
    // Mike books with a phone number, so his pages have no box.
    for (const file of ["trades.html", "roofing.html", "js/roofing.js"]) {
      assert.doesNotMatch(page(file), /email-box|attachEmailBox/, file);
    }
    for (const [name, config] of Object.entries(WEB_ASSISTANTS)) {
      const told = prompt(buildModel(live(), config)).includes("TYPED EMAIL");
      assert.equal(told, !/REALESTATE|TRADES/.test(name), name);
    }
  });
});

describe("Mike", () => {
  const mikes = ["VAPI_ASSISTANT_ID_TRADES", "VAPI_ASSISTANT_ID_TRADES_ES"];

  it("is told nothing about real bookings, email invitations or time zones", () => {
    for (const name of mikes) {
      const model = buildModel(live(), WEB_ASSISTANTS[name]);
      const p = prompt(model);
      assert.doesNotMatch(p, /America\/Mexico_City|SPELLED EMAIL|CORREOS DELETREADOS|A booking is real|La cita es real/, name);
      assert.doesNotMatch(p, /within the next few minutes|en los próximos minutos|business days|días hábiles|major insurance|15/, name);
      const booking = model.tools.find((t) => t.function?.name === "book_appointment").function.parameters;
      assert.ok(booking.required.includes("caller_phone"), name);
      assert.ok(!("caller_email" in booking.properties) && !("timezone" in booking.properties), name);
    }
  });

  it("keeps no leftover tool that could reach a real calendar", () => {
    const old = { ...live(), tools: [{ type: "endCall" }, { type: "function", function: { name: "qualify_lead" } }] };
    for (const name of mikes) {
      assert.deepEqual(toolNames(buildModel(old, WEB_ASSISTANTS[name])), [
        "endCall", "check_availability", "book_appointment", "cancel_booking", "save_lead",
      ]);
    }
  });

  it("speaks Mexican Spanish", () => {
    assert.doesNotMatch(
      prompt(buildModel(live(), WEB_ASSISTANTS[mikes[1]])),
      /\b(vosotros|vuestr\w*|habéis|ordenador|vale|coger|móvil|enchufes?)\b/i,
    );
  });
});
