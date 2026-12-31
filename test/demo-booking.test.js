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
    assert.deepEqual(Object.keys(body), ["What to do", "Name", "Email", "Requested time", "_replyto"]);
    assert.match(body["Requested time"], /Thursday, December 31.*10:00 AM/);
  });
});

describe("who receives an alert", () => {
  const { mock } = require("node:test");
  const { notifyOwner } = require("../services/notify");
  const client = { id: "peach", name: "Peach Roofing", alertForm: "peachform" };

  it("uses the client's own form, and the demo form for everything else", async () => {
    const posts = [];
    const fetched = mock.method(global, "fetch", async (url, { body }) => {
      posts.push([url, JSON.parse(body)._subject]);
      return { ok: true };
    });
    assert.equal(await notifyOwner("New lead: Ana", {}, client), true);
    assert.equal(await notifyOwner("New lead: Ana", {}, { isDemo: true }), true);
    assert.equal(await notifyOwner("New lead: Ana", {}), true);
    fetched.mock.restore();
    assert.deepEqual(posts, [
      ["https://formspree.io/f/peachform", "[Peach Roofing] New lead: Ana"],
      ["https://formspree.io/f/mlgwnqky", "[Voice demo] New lead: Ana"],
      ["https://formspree.io/f/mlgwnqky", "[Voice demo] New lead: Ana"],
    ]);
  });

  it("reports a refusal without logging the client caller's name", async () => {
    const fetched = mock.method(global, "fetch", async () => ({ ok: false, status: 429 }));
    const logged = mock.method(console, "error", () => {});
    assert.equal(await notifyOwner("New lead: Ana", {}, client), false);
    const lines = JSON.stringify(logged.mock.calls.map((c) => c.arguments));
    fetched.mock.restore();
    logged.mock.restore();
    assert.match(lines, /429/);
    assert.doesNotMatch(lines, /Ana/);
  });
});

describe("the email box", () => {
  const { readFileSync } = require("node:fs");
  const page = (name) => readFileSync(require.resolve(`../public/${name}.html`), "utf8");

  it("is on every page with a web call, and only those assistants mention it", () => {
    for (const name of ["index", "medspa", "trades", "nyc-coaching", "roofing"]) {
      assert.match(page(name), /attachEmailBox\(vapi\)/, name);
    }
    for (const [name, config] of Object.entries(WEB_ASSISTANTS)) {
      const told = prompt(buildModel(live(), config)).includes("TYPED EMAIL");
      assert.equal(told, name !== "VAPI_ASSISTANT_ID_REALESTATE", name);
    }
  });
});
