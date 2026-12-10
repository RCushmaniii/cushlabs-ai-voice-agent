const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const { normalizeMxNumber } = require("../services/outbound/phone");
const {
  checkCallingWindow,
  timezoneForCity,
  greetingFor,
} = require("../services/outbound/hours");
const budget = require("../services/outbound/budget");
const { detectDoNotCall } = require("../services/outbound/dnc-detect");
const { preflight } = require("../services/outbound/gate");
const {
  buildOwnerCallSlots,
  validateSlot,
} = require("../services/outbound/slots");
const {
  createOutboundTools,
  cleanEmail,
  cleanWhatsapp,
} = require("../services/outbound/tools");
const {
  planBatch,
  runBatch,
  buildCallRequest,
  HARD_MAX_PER_RUN,
} = require("../services/outbound/runner");
const script = require("../services/outbound/script");
const { buildSetterAssistant } = require("../services/outbound/assistant");
const {
  validate: validateImport,
} = require("../scripts/outbound/import-prospects");

// Wednesday 2026-12-09, 10:30 in Guadalajara, 11:30 in Cancún.
const WED_1030_GDL = new Date("2026-12-09T16:30:00Z");
const LIMITS = { campaignCapUsd: 40, callsPerDay: 15, maxCallSeconds: 240 };

function prospect(over = {}) {
  return {
    id: 1,
    business_name: "Clínica Ejemplo",
    city: "Ajijic",
    timezone: null,
    phone_e164: "+523331234567",
    phone_source_url: "https://example.com/contacto",
    approved_at: new Date("2026-12-08T20:00:00Z"),
    status: "new",
    owner_name: null,
    ...over,
  };
}

function ctx(over = {}) {
  return {
    now: WED_1030_GDL,
    doNotCall: new Set(),
    callsForProspect: [],
    campaignCalls: [],
    callsToday: 0,
    limits: LIMITS,
    ...over,
  };
}

describe("phone numbers", () => {
  test("reduces every published format to +52 and ten digits", () => {
    for (const raw of [
      "+52 1 33 2938 1425",
      "+52 33 2938 1425",
      "33 2938 1425",
      "(33) 2938-1425",
      "044 33 2938 1425",
      "01 33 2938 1425",
      "0052 33 2938 1425",
    ]) {
      assert.deepEqual(
        normalizeMxNumber(raw),
        { ok: true, e164: "+523329381425" },
        raw,
      );
    }
  });

  test("refuses what cannot or should not be dialed", () => {
    assert.equal(normalizeMxNumber("").ok, false);
    assert.equal(normalizeMxNumber("33 2938 142").ok, false);
    assert.equal(
      normalizeMxNumber("01 800 123 4567").reason,
      "toll-free-or-premium",
    );
    assert.equal(
      normalizeMxNumber("33 2938 1425 ext. 12").reason,
      "has-extension",
    );
    assert.equal(normalizeMxNumber("+1 307 284 2785").ok, false);
  });
});

describe("calling hours in the business's local time", () => {
  test("Cancún is an hour ahead of Guadalajara", () => {
    const at0930Gdl = new Date("2026-12-09T15:30:00Z");
    assert.equal(
      checkCallingWindow(at0930Gdl, timezoneForCity("Ajijic")).reason,
      "outside-calling-hours",
    );
    assert.equal(
      checkCallingWindow(at0930Gdl, timezoneForCity("Cancún")).ok,
      true,
    );
    const at1730Gdl = new Date("2026-12-09T23:30:00Z");
    assert.equal(
      checkCallingWindow(at1730Gdl, timezoneForCity("Puerto Vallarta")).ok,
      true,
    );
    assert.equal(
      checkCallingWindow(at1730Gdl, timezoneForCity("Playa del Carmen")).reason,
      "outside-calling-hours",
    );
  });

  test("no calls at lunch, on weekends, or outside the campaign dates", () => {
    const tz = "America/Mexico_City";
    assert.equal(
      checkCallingWindow(new Date("2026-12-09T20:00:00Z"), tz).reason,
      "outside-calling-hours",
    ); // 14:00
    assert.equal(
      checkCallingWindow(new Date("2026-12-12T16:30:00Z"), tz).reason,
      "weekend",
    );
    assert.equal(
      checkCallingWindow(new Date("2026-12-08T16:30:00Z"), tz).reason,
      "outside-campaign-dates",
    );
    assert.equal(
      checkCallingWindow(new Date("2026-12-24T16:30:00Z"), tz).reason,
      "outside-campaign-dates",
    );
    assert.equal(
      checkCallingWindow(WED_1030_GDL, null).reason,
      "unknown-timezone",
    );
  });

  test("greeting follows the local clock", () => {
    const at1130Gdl = new Date("2026-12-09T17:30:00Z");
    assert.equal(
      greetingFor(at1130Gdl, "America/Mexico_City").es,
      "Buenos días",
    );
    assert.equal(greetingFor(at1130Gdl, "America/Cancun").es, "Buenas tardes");
  });
});

describe("spend cap", () => {
  test("an unfinished call is charged at its worst case", () => {
    const worst = budget.worstCaseCallUsd(240);
    assert.equal(worst, 0.7092);
    assert.equal(
      budget.chargeForCall({ status: "dialing", cost_usd: null }, 240),
      worst,
    );
    assert.equal(
      budget.chargeForCall({ status: "ended", cost_usd: null }, 240),
      worst,
    );
    assert.equal(
      budget.chargeForCall(
        { status: "ended", cost_usd: "0.12", duration_seconds: 61 },
        240,
      ),
      0.2146,
    );
    assert.equal(
      budget.chargeForCall(
        { status: "error", cost_usd: 0, duration_seconds: 0 },
        240,
      ),
      0,
    );
  });

  test("refuses the call that would cross the cap", () => {
    const calls = Array.from({ length: 55 }, () => ({
      status: "dialing",
      cost_usd: null,
    }));
    assert.equal(
      budget.checkBudget({ calls, callsToday: 0, limits: LIMITS }).ok,
      true,
    ); // 56th fits: 39.72
    calls.push({ status: "dialing", cost_usd: null });
    assert.equal(
      budget.checkBudget({ calls, callsToday: 0, limits: LIMITS }).reason,
      "campaign-spend-cap-reached",
    );
  });

  test("daily cap, and zero means off", () => {
    assert.equal(
      budget.checkBudget({ calls: [], callsToday: 15, limits: LIMITS }).reason,
      "daily-call-cap-reached",
    );
    const off = budget.limitsFromEnv({ OUTBOUND_MAX_CALLS_PER_DAY: "0" });
    assert.equal(off.callsPerDay, 0);
    assert.equal(
      budget.checkBudget({ calls: [], callsToday: 0, limits: off }).reason,
      "calling-switched-off",
    );
  });

  test("the environment can lower a limit but not raise it past the hard maximum", () => {
    const l = budget.limitsFromEnv({
      OUTBOUND_CAP_USD: "5000",
      OUTBOUND_MAX_CALLS_PER_DAY: "999",
      OUTBOUND_MAX_CALL_SECONDS: "3600",
    });
    assert.deepEqual(l, {
      campaignCapUsd: 100,
      callsPerDay: 30,
      maxCallSeconds: 300,
    });
    assert.equal(
      budget.limitsFromEnv({ OUTBOUND_CAP_USD: "abc" }).campaignCapUsd,
      40,
    );
    assert.equal(
      budget.limitsFromEnv({ OUTBOUND_CAP_USD: "10" }).campaignCapUsd,
      10,
    );
  });
});

describe("do-not-call detection", () => {
  const yes = [
    "User: No me vuelvan a llamar.",
    "User: por favor ya no me llamen",
    "User: no vuelva a marcar a este número",
    "User: quiten mi número de su lista",
    "User: dejen de llamar, por favor",
    "User: no queremos que nos llamen",
    "User: no nos molesten",
    "User: bórrenme de su base de datos",
    "User: Please don't call here again.",
    "User: stop calling this office",
    "User: take us off your list",
    "User: do not call this number",
    "User: put me on your do not call list",
    "AI: Buenos días\nUser: ¿quién habla?\nAI: Clara, de CushLabs\nUser: mire, no nos\nvuelvan a llamar",
  ];
  const no = [
    "User: No me interesa, gracias.",
    "User: llámeme mañana a las diez",
    "User: don't call me today, call tomorrow morning",
    "User: la doctora no está, ¿quiere dejar un recado?",
    "User: mándeme la información por correo",
    "AI: Ya quedó anotado, no volveremos a llamar.\nUser: gracias",
    "AI: If you'd rather we not call again, I'll note that right now.\nUser: no, it's fine",
    "",
  ];
  for (const t of yes)
    test(`flags: ${t.split("\n").pop()}`, () =>
      assert.equal(detectDoNotCall(t).requested, true));
  for (const t of no)
    test(`ignores: ${t.split("\n").pop() || "(empty)"}`, () =>
      assert.equal(detectDoNotCall(t).requested, false));
});

describe("pre-dial gate", () => {
  test("lets an approved, published, in-hours business through", () => {
    assert.deepEqual(preflight(prospect(), ctx()), {
      ok: true,
      e164: "+523331234567",
      timezone: "America/Mexico_City",
      attempt: 1,
      localDate: "2026-12-09",
    });
  });

  const blocked = [
    ["do-not-call", {}, { doNotCall: new Set(["+523331234567"]) }],
    [
      "do-not-call",
      { phone_e164: "+52 1 333 123 4567" },
      { doNotCall: new Set(["+523331234567"]) },
    ],
    ["number-not-published", { phone_source_url: "" }, {}],
    [
      "number-not-published",
      { phone_source_url: "a friend gave it to me" },
      {},
    ],
    ["not-approved", { approved_at: null }, {}],
    ["finished", { status: "booked" }, {}],
    ["finished", { status: "not_interested" }, {}],
    ["unknown-city", { city: "Monterrey" }, {}],
    ["invalid-phone", { phone_e164: "12345" }, {}],
    [
      "outside-calling-hours",
      { city: "Cancún" },
      { now: new Date("2026-12-09T19:30:00Z") },
    ], // 13:30 GDL, 14:30 Cancún
    [
      "max-attempts-reached",
      {},
      {
        callsForProspect: [
          { local_date: "2026-12-02" },
          { local_date: "2026-12-03" },
          { local_date: "2026-12-04" },
        ],
      },
    ],
    [
      "already-called-today",
      {},
      { callsForProspect: [{ status: "ended", local_date: "2026-12-09" }] },
    ],
    [
      "call-in-flight",
      {},
      { callsForProspect: [{ status: "dialing", local_date: "2026-12-08" }] },
    ],
    ["daily-call-cap-reached", {}, { callsToday: 15 }],
    [
      "campaign-spend-cap-reached",
      {},
      { limits: { ...LIMITS, campaignCapUsd: 0.5 } },
    ],
  ];
  for (const [code, p, c] of blocked) {
    test(`blocks: ${code} ${JSON.stringify(p)}`, () => {
      const v = preflight(prospect(p), ctx(c));
      assert.equal(v.ok, false);
      assert.equal(v.code, code);
    });
  }

  test("do-not-call wins over every other reason", () => {
    const v = preflight(
      prospect({ approved_at: null, phone_source_url: "" }),
      ctx({ doNotCall: new Set(["+523331234567"]), callsToday: 99 }),
    );
    assert.equal(v.code, "do-not-call");
  });
});

describe("owner-call slots", () => {
  const now = new Date("2026-12-09T15:00:00Z"); // 09:00 Guadalajara

  test("offers Robert's hours, labelled on the owner's clock", () => {
    const gdl = buildOwnerCallSlots({
      now,
      busy: [],
      prospectTimezone: "America/Mexico_City",
    });
    const cun = buildOwnerCallSlots({
      now,
      busy: [],
      prospectTimezone: "America/Cancun",
    });
    assert.equal(gdl.length, 9);
    assert.equal(gdl[0].iso, "2026-12-09T18:00:00.000Z"); // noon, three hours out
    assert.equal(gdl[0].iso, cun[0].iso);
    assert.match(gdl[0].labelEn, /Wednesday, December 9 at 12:00 PM/);
    assert.match(cun[0].labelEn, /Wednesday, December 9 at 1:00 PM/);
    assert.match(cun[0].labelEs, /miércoles, 9 de diciembre a las 1:00/);
    // Saturday the 12th and Sunday are never offered.
    assert.ok(
      gdl.every(
        (s) =>
          !s.iso.startsWith("2026-12-12") && !s.iso.startsWith("2026-12-13"),
      ),
    );
  });

  test("skips busy time", () => {
    const busy = [
      {
        start: new Date("2026-12-09T18:00:00Z"),
        end: new Date("2026-12-09T23:00:00Z"),
      },
    ];
    const slots = buildOwnerCallSlots({
      now,
      busy,
      prospectTimezone: "America/Mexico_City",
    });
    assert.ok(slots.every((s) => !s.iso.startsWith("2026-12-09")));
  });

  test("rejects a time the model made up", () => {
    const busy = [
      {
        start: new Date("2026-12-10T16:00:00Z"),
        end: new Date("2026-12-10T17:00:00Z"),
      },
    ];
    assert.equal(
      validateSlot("2026-12-10T17:00:00.000Z", { now, busy }).ok,
      true,
    );
    assert.equal(
      validateSlot("2026-12-10T16:30:00.000Z", { now, busy }).reason,
      "taken",
    );
    assert.equal(
      validateSlot("2026-12-10T17:10:00.000Z", { now, busy }).reason,
      "off-grid",
    );
    assert.equal(
      validateSlot("2026-12-10T02:00:00.000Z", { now, busy }).reason,
      "outside-roberts-hours",
    );
    assert.equal(
      validateSlot("2026-12-12T17:00:00.000Z", { now, busy }).reason,
      "weekend",
    );
    assert.equal(
      validateSlot("2026-12-09T15:30:00.000Z", { now, busy }).reason,
      "too-soon",
    );
    assert.equal(
      validateSlot("mañana a las diez", { now, busy }).reason,
      "not-a-date",
    );
  });
});

function fakeStore(seed = {}) {
  const s = {
    prospects: seed.prospects || [prospect()],
    calls: seed.calls || [],
    dnc: seed.dnc || [],
    contacts: [],
    bookings: [],
    statuses: [],
    listProspects: async () => s.prospects,
    listCalls: async () => s.calls,
    listDoNotCall: async () => s.dnc.map((phone_e164) => ({ phone_e164 })),
    addDoNotCall: async (d) => void s.dnc.push(d.phone),
    reserveCall: async (r) => {
      const row = {
        id: s.calls.length + 1,
        prospect_id: r.prospectId,
        phone_e164: r.phone,
        status: "dialing",
        cost_usd: null,
        local_date: r.localDate,
        created_at: WED_1030_GDL,
      };
      s.calls.push(row);
      return row.id;
    },
    attachVapiCall: async (id, vapiId) =>
      void (s.calls.find((c) => c.id === id).vapi_call_id = vapiId),
    finishCall: async (id, f) =>
      Object.assign(
        s.calls.find((c) => c.id === id),
        {
          status: f.status,
          cost_usd: f.costUsd,
          outcome: f.outcome,
          duration_seconds: f.durationSeconds,
        },
      ),
    findCallByVapiId: async (vapiId) => {
      const c = s.calls.find((x) => x.vapi_call_id === vapiId);
      return c
        ? {
            ...c,
            business_name: "Clínica Ejemplo",
            city: "Ajijic",
            timezone: "America/Mexico_City",
          }
        : null;
    },
    saveContact: async (id, c) => void s.contacts.push({ id, ...c }),
    saveBooking: async (id, b) => void s.bookings.push({ id, ...b }),
    setProspectStatus: async (id, status) =>
      void s.statuses.push({ id, status }),
  };
  return s;
}

describe("tools the agent calls mid-conversation", () => {
  const now = () => new Date("2026-12-09T15:00:00Z");
  const liveCall = {
    id: 1,
    prospect_id: 1,
    vapi_call_id: "call-1",
    phone_e164: "+523331234567",
  };
  const okCalendar = () => ({
    created: [],
    async getBusyPeriods() {
      return [];
    },
    async createOwnerCallEvent(e) {
      this.created.push(e);
      return {
        eventId: "evt-1",
        meetLink: "https://meet.example/x",
        inviteSent: Boolean(e.ownerEmail),
      };
    },
  });
  const raw = { callId: "call-1", customerNumber: "+523331234567" };

  test("email as dictated over the phone", () => {
    assert.equal(
      cleanEmail("Maria arroba clinica punto com"),
      "maria@clinica.com",
    );
    assert.equal(
      cleanEmail("dr dot smith at gmail dot com"),
      "dr.smith@gmail.com",
    );
    assert.equal(cleanEmail("no tengo"), null);
    assert.equal(cleanWhatsapp("33 1234 5678"), "+523312345678");
    assert.equal(cleanWhatsapp("+1 (415) 555-0100"), "+14155550100");
    assert.equal(cleanWhatsapp("no"), null);
  });

  test("books, sends the invitation and marks the business booked", async () => {
    const store = fakeStore({ calls: [liveCall] });
    const calendar = okCalendar();
    const tools = createOutboundTools({ store, calendar, now });
    const result = await tools.run(
      "book_owner_call",
      {
        slot_iso: "2026-12-10T17:00:00.000Z",
        owner_name: "Dra. Ruiz",
        owner_email: "ruiz arroba clinica punto mx",
      },
      raw,
    );
    assert.match(result, /^Booked\. A calendar invitation/);
    assert.equal(calendar.created[0].ownerEmail, "ruiz@clinica.mx");
    assert.deepEqual(store.statuses, [{ id: 1, status: "booked" }]);
    assert.equal(store.bookings.length, 1);
  });

  test("never says booked when the calendar fails", async () => {
    const store = fakeStore({ calls: [liveCall] });
    const calendar = {
      getBusyPeriods: async () => [],
      createOwnerCallEvent: async () => {
        throw new Error("Calendar API 500");
      },
    };
    const tools = createOutboundTools({ store, calendar, now });
    const result = await tools.run(
      "book_owner_call",
      {
        slot_iso: "2026-12-10T17:00:00.000Z",
        owner_name: "Dra. Ruiz",
        owner_whatsapp: "33 1234 5678",
      },
      raw,
    );
    assert.match(result, /^Not booked/);
    assert.equal(store.bookings.length, 0);
    assert.equal(store.contacts.length, 1); // the owner's details are not lost

    const down = createOutboundTools({
      store,
      calendar: {
        getBusyPeriods: async () => {
          throw new Error("FreeBusy 503");
        },
      },
      now,
    });
    assert.match(
      await down.run("check_owner_call_slots", {}, raw),
      /Do NOT offer or invent a time/,
    );
  });

  test("refuses an invented time, a missing contact and a bad email", async () => {
    const tools = createOutboundTools({
      store: fakeStore({ calls: [liveCall] }),
      calendar: okCalendar(),
      now,
    });
    assert.match(
      await tools.run(
        "book_owner_call",
        {
          slot_iso: "2026-12-10T17:10:00.000Z",
          owner_name: "Ana",
          owner_email: "ana@x.mx",
        },
        raw,
      ),
      /Not booked: that time is not available/,
    );
    assert.match(
      await tools.run(
        "book_owner_call",
        { slot_iso: "2026-12-10T17:00:00.000Z", owner_name: "Ana" },
        raw,
      ),
      /Not booked: an email address or a WhatsApp/,
    );
    assert.match(
      await tools.run(
        "book_owner_call",
        {
          slot_iso: "2026-12-10T17:00:00.000Z",
          owner_name: "Ana",
          owner_email: "ana",
        },
        raw,
      ),
      /Not booked: that email address is not valid/,
    );
    assert.match(
      await tools.run(
        "book_owner_call",
        {
          slot_iso: "2026-12-10T17:00:00.000Z",
          owner_name: "Ana",
          owner_email: "ana@x.mx",
        },
        { callId: "unknown" },
      ),
      /Not booked: this call is not on record/,
    );
  });

  test("mark_do_not_call lists the number even when the call row is missing", async () => {
    const store = fakeStore({ calls: [liveCall] });
    const tools = createOutboundTools({ store, calendar: okCalendar(), now });
    assert.match(
      await tools.run("mark_do_not_call", { reason: "no llamen" }, raw),
      /on the do-not-call list/,
    );
    assert.deepEqual(store.dnc, ["+523331234567"]);

    const orphan = fakeStore({ calls: [] });
    await createOutboundTools({
      store: orphan,
      calendar: okCalendar(),
      now,
    }).run(
      "mark_do_not_call",
      {},
      { callId: "x", customerNumber: "+52 1 333 123 4567" },
    );
    assert.deepEqual(orphan.dnc, ["+523331234567"]);
  });

  test("a crash inside a tool never reports success", async () => {
    const store = fakeStore();
    store.findCallByVapiId = async () => {
      throw new Error("db down");
    };
    const tools = createOutboundTools({ store, calendar: okCalendar(), now });
    assert.match(
      await tools.run("book_owner_call", {}, raw),
      /Do not claim it was done/,
    );
  });
});

describe("batch runner", () => {
  const deps = (store, vapi) => ({
    store,
    vapi,
    now: () => WED_1030_GDL,
    sleep: async () => {},
    log: () => {},
  });
  const opts = (over = {}) => ({
    live: true,
    limit: 5,
    campaign: "t",
    limits: LIMITS,
    assistantId: "asst",
    phoneNumberId: "pn",
    ...over,
  });
  const endedCall = (over = {}) => ({
    id: "v1",
    status: "ended",
    endedReason: "customer-ended-call",
    cost: 0.11,
    startedAt: "2026-12-09T16:30:00Z",
    endedAt: "2026-12-09T16:31:00Z",
    transcript: "AI: Buenos días\nUser: no me interesa",
    analysis: {
      structuredData: {
        outcome: "not_interested",
        owner_reached: false,
        do_not_call_requested: false,
      },
    },
    ...over,
  });

  test("a dry run dials nobody", async () => {
    let dialed = 0;
    const out = await runBatch(
      deps(fakeStore(), { createCall: async () => void dialed++ }),
      opts({ live: false }),
    );
    assert.equal(out.live, false);
    assert.equal(out.plan.eligible.length, 1);
    assert.equal(dialed, 0);
  });

  test("a run is capped at ten businesses whatever is asked", () => {
    const prospects = Array.from({ length: 25 }, (_, i) =>
      prospect({ id: i + 1, phone_e164: `+52333123${String(4000 + i)}` }),
    );
    const plan = planBatch({
      prospects,
      calls: [],
      doNotCall: new Set(),
      now: WED_1030_GDL,
      limits: LIMITS,
      limit: 500,
    });
    assert.equal(plan.eligible.length, HARD_MAX_PER_RUN);
  });

  test("the do-not-call list is re-read immediately before each dial", async () => {
    const store = fakeStore({
      prospects: [
        prospect({ id: 1 }),
        prospect({ id: 2, phone_e164: "+523339876543" }),
      ],
    });
    const dialed = [];
    const vapi = {
      createCall: async (body) => {
        dialed.push(body.customer.number);
        store.dnc.push("+523339876543"); // second business asks to be removed while the first call is live
        return endedCall();
      },
      getCall: async () => endedCall(),
    };
    const out = await runBatch(deps(store, vapi), opts());
    assert.deepEqual(dialed, ["+523331234567"]);
    assert.equal(out.results[1].skipped, "do-not-call");
  });

  test("a spoken removal request lands on the list even if the model missed it", async () => {
    const store = fakeStore();
    const call = endedCall({
      transcript: "AI: Buenos días\nUser: ya no me llamen, por favor",
      analysis: {
        structuredData: {
          outcome: "not_interested",
          do_not_call_requested: false,
        },
      },
    });
    const out = await runBatch(
      deps(store, { createCall: async () => call, getCall: async () => call }),
      opts(),
    );
    assert.deepEqual(store.dnc, ["+523331234567"]);
    assert.equal(out.results[0].outcome, "do_not_call");
  });

  test("stops at the spend cap instead of dialing", async () => {
    const store = fakeStore({
      prospects: [
        prospect({ id: 1 }),
        prospect({ id: 2, phone_e164: "+523339876543" }),
      ],
    });
    let dialed = 0;
    const vapi = {
      createCall: async () => (dialed++, endedCall({ cost: undefined })),
      getCall: async () => endedCall({ cost: undefined }),
    };
    await runBatch(
      deps(store, vapi),
      opts({ limits: { ...LIMITS, campaignCapUsd: 1 } }),
    );
    assert.equal(dialed, 1); // first call ended with no cost on record → worst case → no room for a second
  });

  test("the request carries the duration limit and leaves voicemail only once", () => {
    const base = {
      prospect: prospect(),
      now: WED_1030_GDL,
      assistantId: "a",
      phoneNumberId: "p",
      limits: LIMITS,
      campaign: "t",
      rowId: 7,
    };
    const first = buildCallRequest({
      ...base,
      verdict: {
        e164: "+523331234567",
        timezone: "America/Mexico_City",
        attempt: 1,
      },
    });
    const second = buildCallRequest({
      ...base,
      verdict: {
        e164: "+523331234567",
        timezone: "America/Mexico_City",
        attempt: 2,
      },
    });
    assert.equal(first.assistantOverrides.maxDurationSeconds, 240);
    assert.equal(first.customer.number, "+523331234567");
    assert.match(
      first.assistantOverrides.voicemailMessage,
      /^Buenos días, habla Clara, de CushLabs.*Clínica Ejemplo/,
    );
    assert.equal(second.assistantOverrides.voicemailMessage, undefined);
  });

  test("a live run without an assistant or a number refuses to start", async () => {
    await assert.rejects(
      runBatch(deps(fakeStore(), {}), opts({ assistantId: undefined })),
      /OUTBOUND_ASSISTANT_ID/,
    );
  });
});

describe("the script (golden set)", () => {
  const all = `${script.SYSTEM_PROMPT}\n${script.VOICEMAIL_MESSAGE}`;

  test("answers the AI question honestly and never claims to be a person", () => {
    assert.match(
      script.SYSTEM_PROMPT,
      /Soy la asistente de inteligencia artificial de CushLabs/,
    );
    assert.match(script.SYSTEM_PROMPT, /I'm CushLabs' AI assistant/);
    assert.match(
      script.SYSTEM_PROMPT,
      /Nunca digas ni des a entender que eres una persona/,
    );
    assert.doesNotMatch(
      all,
      /soy una persona|I am a (real )?person|I'm (a )?human/i,
    );
  });

  test("quotes no price and makes no absolute claim", () => {
    assert.doesNotMatch(
      all,
      /\$|\bpesos\b|\bUSD\b|\bMXN\b|\d+\s*(dólares|dollars)/i,
    );
    assert.doesNotMatch(
      all,
      /\b(garantiz|guarantee|nunca se equivoca|never invents|100\s*%)/i,
    );
    assert.match(script.SYSTEM_PROMPT, /Nunca digas una cifra/);
  });

  test("covers each objection Robert listed", () => {
    for (const phrase of [
      "Mándeme la información por correo",
      "Ya tenemos quien nos lleva las redes sociales",
      "¿Cuánto cuesta?",
      "No me interesa",
      "¿Quién le dio este número?",
      "¿Es un robot?",
      "Send me an email",
      "How much is it?",
      "Not interested",
      "Who gave you this number?",
      "Are you a robot?",
    ]) {
      assert.ok(script.SYSTEM_PROMPT.includes(phrase), phrase);
    }
  });

  test("only books what the booking tool confirmed, and removes on request", () => {
    assert.match(
      script.SYSTEM_PROMPT,
      /Solo di que la cita quedó agendada si la herramienta book_owner_call te confirmó/,
    );
    assert.match(script.SYSTEM_PROMPT, /Llama a mark_do_not_call de inmediato/);
  });

  test("Spanish is Mexican: usted throughout, no Iberian markers", () => {
    assert.doesNotMatch(
      all,
      /\b(vosotros|vuestr\w*|habéis|sois|tenéis|coger|ordenador|aparcar|gafas|zumo|vale|coche|conducir|patata|ascensor)\b/i,
    );
    const spoken = [...all.matchAll(/"([^"]+)"/g)].map((m) => m[1]).join("\n");
    assert.doesNotMatch(
      spoken,
      /\b(tú|tienes|quieres|puedes|te llamo|te agendo|tu negocio)\b/i,
    );
  });

  test("hangs up only on its own farewell", () => {
    assert.deepEqual(script.END_CALL_PHRASES, [
      "que tenga buen día",
      "have a good day",
    ]);
    assert.ok(!script.END_CALL_PHRASES.some((p) => /gracias|thank/i.test(p)));
  });

  test("says its farewell in full: the phrase ends the call, not the tool", () => {
    // 2026-12-10 test call: the agent called endCall while saying goodbye and
    // the callee heard "Gracias por su tiempo. Que tenga".
    assert.match(
      script.SYSTEM_PROMPT,
      /Cuando te despidas, NO uses la función para terminar la llamada/,
    );
    assert.doesNotMatch(
      script.SYSTEM_PROMPT,
      /Luego usa la función para terminar la llamada/,
    );
    // The do-not-call apology must also end on a hang-up phrase.
    assert.match(
      script.SYSTEM_PROMPT,
      /Disculpe la molestia, que tenga buen día/,
    );
    assert.match(
      script.SYSTEM_PROMPT,
      /Sorry for the interruption, have a good day/,
    );
  });

  test("the assistant records every call and waits for the callee to speak", () => {
    const a = buildSetterAssistant(
      {
        model: {
          provider: "anthropic",
          model: "m",
          tools: [{ old: true }],
          messages: [{ role: "system", content: "old" }],
        },
        voice: { provider: "cartesia", voiceId: "v" },
      },
      { webhookSecret: "s" },
    );
    assert.equal(a.artifactPlan.recordingEnabled, true);
    assert.equal(a.firstMessageMode, "assistant-waits-for-user");
    assert.equal(a.voicemailMessage, undefined);
    // One-word sounds ("¿Bueno?", "ok", "sí") must not cut the agent off.
    assert.equal(a.stopSpeakingPlan.numWords, 2);
    assert.equal(a.model.messages[0].content, script.SYSTEM_PROMPT);
    assert.deepEqual(
      a.model.tools.map((t) => t.function?.name || t.type),
      [
        "check_owner_call_slots",
        "book_owner_call",
        "save_owner_contact",
        "mark_do_not_call",
        "endCall",
        "dtmf",
      ],
    );
  });
});

describe("prospect import", () => {
  test("rejects a business with no published source for its number", () => {
    const base = {
      business_name: "X",
      city: "Chapala",
      phone: "376 123 4567",
      phone_source_url: "https://x.mx/contacto",
    };
    assert.equal(validateImport(base).ok, true);
    assert.equal(validateImport(base).row.phone_e164, "+523761234567");
    assert.equal(
      validateImport({ ...base, phone_source_url: "" }).reason,
      "missing-phone-source-url",
    );
    assert.match(
      validateImport({ ...base, city: "Tulum" }).reason,
      /unknown-city/,
    );
    assert.match(validateImport({ ...base, phone: "123" }).reason, /^phone:/);
  });
});
