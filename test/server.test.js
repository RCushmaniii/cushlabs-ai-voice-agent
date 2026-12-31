const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");

// Set env vars before requiring any app modules
process.env.VAPI_API_PUBLIC_KEY = "test-public-key";
process.env.VAPI_API_PRIVATE_KEY = "test-private-key";
process.env.VAPI_ASSISTANT_ID_CUSHLABS = "test-cushlabs-id";
process.env.VAPI_ASSISTANT_ID_COACHING = "test-coaching-id";
process.env.VAPI_ASSISTANT_ID_MEDSPA = "test-medspa-id";
process.env.VAPI_ASSISTANT_ID_TRADES = "test-trades-id";
process.env.VAPI_ASSISTANT_ID_REALESTATE = "test-realestate-id";
process.env.VAPI_ASSISTANT_ID_CUSHLABS_ES = "test-cushlabs-es-id";
process.env.VAPI_ASSISTANT_ID_MEDSPA_ES = "test-medspa-es-id";
process.env.DATABASE_URL = "postgresql://fake:fake@localhost/fake";
process.env.VAPI_WEBHOOK_SECRET = "test-webhook-secret";
process.env.SENTRY_DSN = "";
process.env.NODE_ENV = "test";

// Nothing here may reach the real database or Vapi.
delete process.env.DATABASE_URL;
process.env.VAPI_ASSISTANT_ID_CUSHLABS ||= "clara";

// What the contact form saved and sent, and what is broken.
const contact = { saved: [], sent: [] };

require.cache[require.resolve("../services/email")] = {
  id: require.resolve("../services/email"),
  filename: require.resolve("../services/email"),
  loaded: true,
  exports: {
    isEmail: (t) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t),
    sendEmail: async (m) => {
      if (contact.emailDown) return false;
      contact.sent.push(m);
      return true;
    },
  },
};

// Pre-populate require cache with mock modules before anything imports them
const servicesDir = path.join(__dirname, "..", "services");

require.cache[require.resolve(path.join(servicesDir, "redis.js"))] = {
  id: require.resolve(path.join(servicesDir, "redis.js")),
  filename: require.resolve(path.join(servicesDir, "redis.js")),
  loaded: true,
  exports: {
    getRedisClient: async () => ({}),
    storeLeadData: async () => {},
    getLeadData: async () => null,
    deleteLeadData: async () => {},
  },
};

require.cache[require.resolve(path.join(servicesDir, "db.js"))] = {
  id: require.resolve(path.join(servicesDir, "db.js")),
  filename: require.resolve(path.join(servicesDir, "db.js")),
  loaded: true,
  exports: {
    initDb: async () => {},
    saveLead: async () => ({ id: 1 }),
    saveBooking: async () => ({ id: 1 }),
    saveContactMessage: async (m) => {
      if (contact.databaseDown) throw new Error("database is down");
      contact.saved.push(m);
    },
    updateLeadWithCallData: async () => {},
  },
};

require.cache[require.resolve(path.join(servicesDir, "calendar.js"))] = {
  id: require.resolve(path.join(servicesDir, "calendar.js")),
  filename: require.resolve(path.join(servicesDir, "calendar.js")),
  loaded: true,
  exports: {
    getAvailableSlots: async () => ({
      timezone: "America/New_York",
      days: [
        {
          dayLabel: "Monday, April 7",
          date: "2026-04-07",
          offset: "-04:00",
          times: ["10:00 AM", "2:00 PM"],
        },
      ],
    }),
    bookAppointment: async () => ({
      success: true,
      friendlyTime: "Monday, April 7, 10:00 AM",
      meetLink: "https://meet.google.com/test",
      eventId: "test-event-id",
    }),
  },
};

// No test sends real email.
require.cache[require.resolve(path.join(servicesDir, "notify.js"))] = {
  id: require.resolve(path.join(servicesDir, "notify.js")),
  filename: require.resolve(path.join(servicesDir, "notify.js")),
  loaded: true,
  exports: { notifyOwner: async () => true },
};

// Now require the webhook router (it will get mocked redis/db/calendar)
const express = require("express");
const cors = require("cors");
const compression = require("compression");
const webhookRouter = require("../routes/webhook");

// Helper to make HTTP requests
function request(server, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const opts = {
      hostname: "127.0.0.1",
      port: addr.port,
      path: urlPath,
      method,
      headers: { "Content-Type": "application/json", ...headers },
    };

    const req = http.request(opts, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        let parsed = data;
        try {
          parsed = JSON.parse(data);
        } catch {}
        resolve({ status: res.statusCode, headers: res.headers, body: parsed });
      });
    });

    req.on("error", reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

describe("Server", () => {
  let server;

  before(async () => {
    const app = express();

    // Security headers (mirrors server.js)
    app.use((req, res, next) => {
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Frame-Options", "DENY");
      res.setHeader(
        "Strict-Transport-Security",
        "max-age=63072000; includeSubDomains; preload",
      );
      res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
      res.setHeader("Permissions-Policy", "camera=(), geolocation=()");
      res.setHeader("X-XSS-Protection", "0");
      res.setHeader(
        "Content-Security-Policy",
        [
          "default-src 'self'",
          "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: https://cdn.jsdelivr.net https://vitals.cushlabs.ai https://*.daily.co",
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "font-src 'self' https://fonts.gstatic.com",
          "img-src 'self' data: blob:",
          "connect-src 'self' https://*.vapi.ai https://*.daily.co https://*.pluot.blue https://*.sentry.io https://cdn.jsdelivr.net https://vitals.cushlabs.ai wss:",
          "media-src 'self' blob: https://*.daily.co https://*.pluot.blue",
          "worker-src 'self' blob:",
          "frame-src 'none'",
        ].join("; "),
      );
      next();
    });

    app.use(compression());
    app.use(cors());
    app.use(express.json({ limit: "100kb" }));

    app.get("/healthz", (req, res) => res.status(200).send("OK"));
    app.get("/api/health", (req, res) =>
      res.json({ status: "ok", service: "cushlabs-ai-voice-agent" }),
    );

    const assistants = {
      cushlabs: process.env.VAPI_ASSISTANT_ID_CUSHLABS,
      coaching: process.env.VAPI_ASSISTANT_ID_COACHING,
      medspa: process.env.VAPI_ASSISTANT_ID_MEDSPA,
      trades: process.env.VAPI_ASSISTANT_ID_TRADES,
      realestate: process.env.VAPI_ASSISTANT_ID_REALESTATE,
    };
    const assistantsEs = {
      cushlabs: process.env.VAPI_ASSISTANT_ID_CUSHLABS_ES,
      coaching: process.env.VAPI_ASSISTANT_ID_COACHING_ES,
      medspa: process.env.VAPI_ASSISTANT_ID_MEDSPA_ES,
      trades: process.env.VAPI_ASSISTANT_ID_TRADES_ES,
    };
    app.get("/api/config", (req, res) => {
      const service = assistants[req.query.service]
        ? req.query.service
        : "cushlabs";
      const lang = req.query.lang === "es" ? "es" : "en";
      const assistantId =
        (lang === "es" && assistantsEs[service]) || assistants[service];
      res.json({
        publicKey: process.env.VAPI_API_PUBLIC_KEY,
        assistantId,
        lang,
      });
    });

    app.use("/api/contact", require("../routes/contact"));

    app.use("/api/webhook", webhookRouter);

    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", resolve);
    });
  });

  after(() => {
    server?.close();
  });

  // --- Health Endpoints ---
  describe("Health endpoints", () => {
    it("GET /healthz returns 200 OK", async () => {
      const res = await request(server, "GET", "/healthz");
      assert.equal(res.status, 200);
      assert.equal(res.body, "OK");
    });

    it("GET /api/health returns JSON status", async () => {
      const res = await request(server, "GET", "/api/health");
      assert.equal(res.status, 200);
      assert.equal(res.body.status, "ok");
      assert.equal(res.body.service, "cushlabs-ai-voice-agent");
    });
  });

  // --- Security Headers ---
  describe("Security headers", () => {
    it("returns all security headers", async () => {
      const res = await request(server, "GET", "/healthz");
      assert.equal(res.headers["x-content-type-options"], "nosniff");
      assert.equal(res.headers["x-frame-options"], "DENY");
      assert.ok(
        res.headers["strict-transport-security"].includes("max-age=63072000"),
      );
      assert.equal(
        res.headers["referrer-policy"],
        "strict-origin-when-cross-origin",
      );
      assert.ok(
        res.headers["content-security-policy"].includes("default-src 'self'"),
      );
      assert.ok(
        res.headers["content-security-policy"].includes("cdn.jsdelivr.net"),
      );
      assert.ok(
        res.headers["content-security-policy"].includes("fonts.googleapis.com"),
      );
      assert.ok(
        res.headers["content-security-policy"].includes("vitals.cushlabs.ai"),
      );
      // Vapi rides on Daily.co WebRTC — connect-src must allow Daily's media/TURN relays
      // (*.pluot.blue) and secure WebSockets (wss:) or calls time out at the join stage.
      const csp = res.headers["content-security-policy"];
      assert.ok(csp.includes("*.pluot.blue"));
      assert.ok(csp.includes("wss:"));
      // Daily's call-object bundle is eval'd; without 'unsafe-eval' it throws an EvalError
      // that surfaces only as a generic daily-error, and calls fail to start.
      assert.ok(csp.includes("'unsafe-eval'"));
    });
  });

  // --- Config Endpoint ---
  describe("GET /api/config", () => {
    it("returns default cushlabs assistant", async () => {
      const res = await request(server, "GET", "/api/config");
      assert.equal(res.status, 200);
      assert.equal(res.body.publicKey, "test-public-key");
      assert.equal(res.body.assistantId, "test-cushlabs-id");
    });

    it("returns service-specific assistant", async () => {
      const res = await request(server, "GET", "/api/config?service=medspa");
      assert.equal(res.body.assistantId, "test-medspa-id");
    });

    it("falls back to cushlabs for unknown service", async () => {
      const res = await request(
        server,
        "GET",
        "/api/config?service=nonexistent",
      );
      assert.equal(res.body.assistantId, "test-cushlabs-id");
    });

    it("returns the es-MX assistant when lang=es", async () => {
      const res = await request(server, "GET", "/api/config?lang=es");
      assert.equal(res.body.assistantId, "test-cushlabs-es-id");
      assert.equal(res.body.lang, "es");
    });

    it("returns service-specific es-MX assistant when lang=es", async () => {
      const res = await request(
        server,
        "GET",
        "/api/config?service=medspa&lang=es",
      );
      assert.equal(res.body.assistantId, "test-medspa-es-id");
    });

    it("falls back to English assistant when no es variant exists", async () => {
      // coaching has no _ES env var set in this test → English id
      const res = await request(
        server,
        "GET",
        "/api/config?service=coaching&lang=es",
      );
      assert.equal(res.body.assistantId, "test-coaching-id");
    });

    it("defaults to English (en) when lang omitted", async () => {
      const res = await request(server, "GET", "/api/config?service=medspa");
      assert.equal(res.body.assistantId, "test-medspa-id");
      assert.equal(res.body.lang, "en");
    });
  });

  // --- Contact Form ---
  describe("POST /api/contact", () => {
    const valid = {
      name: "Test User",
      email: "test@example.com",
      message: "Hello",
    };
    const post = async (body, broken = {}) => {
      Object.assign(contact, {
        saved: [],
        sent: [],
        databaseDown: false,
        emailDown: false,
        ...broken,
      });
      return request(server, "POST", "/api/contact", body);
    };

    it("saves the message and emails it, with replies going to the visitor", async () => {
      const res = await post(valid);
      assert.equal(res.status, 200);
      assert.equal(contact.saved.length, 1);
      assert.equal(contact.sent[0].to, "robert@cushlabs.ai");
      assert.equal(contact.sent[0].replyTo, "test@example.com");
    });

    it("reports failure only when the message is neither saved nor emailed", async () => {
      assert.equal((await post(valid, { databaseDown: true })).status, 200);
      assert.equal((await post(valid, { emailDown: true })).status, 200);
      const lost = await post(valid, { databaseDown: true, emailDown: true });
      assert.equal(lost.status, 502);
    });

    it("quietly drops a bot that fills in the hidden field", async () => {
      const res = await post({ ...valid, _gotcha: "x" });
      assert.equal(res.status, 200);
      assert.equal(contact.saved.length + contact.sent.length, 0);
    });

    it("rejects missing fields", async () => {
      const res = await request(server, "POST", "/api/contact", {
        name: "Test",
      });
      assert.equal(res.status, 400);
      assert.ok(res.body.error.includes("required"));
    });

    it("rejects invalid email", async () => {
      const res = await request(server, "POST", "/api/contact", {
        name: "Test",
        email: "bad",
        message: "Hello",
      });
      assert.equal(res.status, 400);
      assert.ok(res.body.error.includes("email"));
    });
  });

  // --- Webhook Auth ---
  describe("Webhook authentication", () => {
    it("rejects unauthenticated requests", async () => {
      const res = await request(server, "POST", "/api/webhook", {
        message: { type: "status-update", status: "in-progress" },
      });
      assert.equal(res.status, 401);
    });

    it("accepts Bearer token", async () => {
      const res = await request(
        server,
        "POST",
        "/api/webhook",
        {
          message: { type: "status-update", status: "in-progress" },
        },
        { Authorization: "Bearer test-webhook-secret" },
      );
      assert.equal(res.status, 200);
    });

    it("accepts legacy x-vapi-secret header", async () => {
      const res = await request(
        server,
        "POST",
        "/api/webhook",
        {
          message: { type: "status-update", status: "in-progress" },
        },
        { "x-vapi-secret": "test-webhook-secret" },
      );
      assert.equal(res.status, 200);
    });

    it("rejects wrong secret", async () => {
      const res = await request(
        server,
        "POST",
        "/api/webhook",
        {
          message: { type: "status-update", status: "in-progress" },
        },
        { Authorization: "Bearer wrong" },
      );
      assert.equal(res.status, 401);
    });
  });

  // --- Webhook Event Routing ---
  describe("Webhook events", () => {
    const AUTH = { Authorization: "Bearer test-webhook-secret" };

    it("rejects missing message", async () => {
      const res = await request(server, "POST", "/api/webhook", {}, AUTH);
      assert.equal(res.status, 400);
    });

    it("handles status-update", async () => {
      const res = await request(
        server,
        "POST",
        "/api/webhook",
        {
          message: { type: "status-update", status: "in-progress" },
        },
        AUTH,
      );
      assert.equal(res.status, 200);
    });

    it("handles transcript", async () => {
      const res = await request(
        server,
        "POST",
        "/api/webhook",
        {
          message: { type: "transcript", role: "user", transcript: "Hello" },
        },
        AUTH,
      );
      assert.equal(res.status, 200);
    });

    it("handles unknown event type", async () => {
      const res = await request(
        server,
        "POST",
        "/api/webhook",
        {
          message: { type: "future-event" },
        },
        AUTH,
      );
      assert.equal(res.status, 200);
    });

    it("handles check_availability", async () => {
      const res = await request(
        server,
        "POST",
        "/api/webhook",
        {
          message: {
            type: "function-call",
            call: { id: "call-1", assistantId: process.env.VAPI_ASSISTANT_ID_CUSHLABS },
            functionCall: {
              id: "fc-1",
              name: "check_availability",
              parameters: {},
            },
          },
        },
        AUTH,
      );
      assert.equal(res.status, 200);
      assert.ok(res.body.results[0].result.includes("[2026-04-07, offset -04:00]"));
    });

    it("handles book_appointment — missing params", async () => {
      const res = await request(
        server,
        "POST",
        "/api/webhook",
        {
          message: {
            type: "function-call",
            call: { id: "call-2", assistantId: process.env.VAPI_ASSISTANT_ID_CUSHLABS },
            functionCall: {
              id: "fc-2",
              name: "book_appointment",
              parameters: { caller_name: "Test" },
            },
          },
        },
        AUTH,
      );
      assert.equal(res.status, 200);
      assert.ok(res.body.results[0].result.includes("need"));
    });

    it("handles book_appointment — full params", async () => {
      const res = await request(
        server,
        "POST",
        "/api/webhook",
        {
          message: {
            type: "function-call",
            call: { id: "call-3", assistantId: process.env.VAPI_ASSISTANT_ID_CUSHLABS },
            functionCall: {
              id: "fc-3",
              name: "book_appointment",
              parameters: {
                caller_name: "Jane",
                caller_email: "j@test.com",
                date_time: "2026-04-07T10:00:00-06:00",
              },
            },
          },
        },
        AUTH,
      );
      assert.equal(res.status, 200);
      assert.ok(res.body.results[0].result.includes("booked"));
    });

    it("handles qualify_lead", async () => {
      const res = await request(
        server,
        "POST",
        "/api/webhook",
        {
          message: {
            type: "function-call",
            call: { id: "call-4", assistantId: process.env.VAPI_ASSISTANT_ID_CUSHLABS },
            functionCall: {
              id: "fc-4",
              name: "qualify_lead",
              parameters: {
                user_name: "John",
                contact_info: "john@test.com",
                business_type: "Plumbing",
                ai_interest: "Scheduling",
              },
            },
          },
        },
        AUTH,
      );
      assert.equal(res.status, 200);
      assert.ok(res.body.results[0].result.includes("saved"));
    });

    it("handles lookup_property — found", async () => {
      const mockMLS = require("../data/mock-mls.json");
      const res = await request(
        server,
        "POST",
        "/api/webhook",
        {
          message: {
            type: "function-call",
            call: { id: "call-5", assistantId: process.env.VAPI_ASSISTANT_ID_CUSHLABS },
            functionCall: {
              id: "fc-5",
              name: "lookup_property",
              parameters: { propertyId: mockMLS[0].id },
            },
          },
        },
        AUTH,
      );
      assert.equal(res.status, 200);
      assert.ok(res.body.results[0].result.includes(mockMLS[0].address));
    });

    it("handles lookup_property — not found", async () => {
      const res = await request(
        server,
        "POST",
        "/api/webhook",
        {
          message: {
            type: "function-call",
            call: { id: "call-6", assistantId: process.env.VAPI_ASSISTANT_ID_CUSHLABS },
            functionCall: {
              id: "fc-6",
              name: "lookup_property",
              parameters: { propertyId: "FAKE" },
            },
          },
        },
        AUTH,
      );
      assert.equal(res.status, 200);
      assert.ok(res.body.results[0].result.includes("could not find"));
    });

    it("handles end-of-call-report", async () => {
      const res = await request(
        server,
        "POST",
        "/api/webhook",
        {
          message: {
            type: "end-of-call-report",
            call: { id: "call-7", assistantId: process.env.VAPI_ASSISTANT_ID_CUSHLABS },
            transcript: "Hi. Hello!",
            summary: "Brief call.",
            endedReason: "hangup",
          },
        },
        AUTH,
      );
      assert.equal(res.status, 200);
    });

    it("handles unknown function call", async () => {
      const res = await request(
        server,
        "POST",
        "/api/webhook",
        {
          message: {
            type: "function-call",
            call: { id: "call-8", assistantId: process.env.VAPI_ASSISTANT_ID_CUSHLABS },
            functionCall: {
              id: "fc-8",
              name: "future_function",
              parameters: {},
            },
          },
        },
        AUTH,
      );
      assert.equal(res.status, 200);
      assert.ok(res.body.results[0].result.includes("acknowledged"));
    });
  });
});
