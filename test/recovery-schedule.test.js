/**
 * When recovery looks again, on a clock the test controls. The database's own
 * NOW() follows the same clock, so ages and timers agree. Google and email are
 * fakes; the ledger runs on a real Postgres engine in memory.
 */
process.env.DATABASE_URL = "in-memory";

const { describe, it, before, beforeEach, after, mock } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { PGlite } = require("@electric-sql/pglite");

const stub = (id, exports) => {
  const file = require.resolve(id);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
const service = (name) => path.join(__dirname, "..", "services", name);

const pg = new PGlite();
let queries = 0;
let databaseUp = true;
stub("@neondatabase/serverless", {
  neon:
    () =>
    async (strings, ...values) => {
      queries++;
      if (!databaseUp) throw new Error("database is down");
      await pg.query("UPDATE fake.clock SET at = $1", [new Date()]);
      const text = strings.reduce((sql, part, i) => `${sql}$${i}${part}`);
      return (await pg.query(text, values)).rows;
    },
});

let looked = [];
let onLook = null;
let calendarUp = true;
stub(service("calendar.js"), {
  findEvent: async (_business, eventId) => {
    looked.push(eventId);
    await onLook?.(eventId);
    if (!calendarUp) throw new Error("calendar is down");
    return { id: eventId };
  },
  cancelEvent: async () => {},
});
stub(service("notify.js"), { notifyOwner: async () => true });

const START = new Date("2027-01-04T14:00:00Z").getTime();
const load = () => {
  delete require.cache[service("recovery.js")];
  return require("../services/recovery");
};
let ledger;
let recovery;

/** Let everything already due finish, without moving the clock. */
async function settle() {
  for (let i = 0; i < 15; i++) {
    await new Promise((done) => setImmediate(done));
    await pg.query("SELECT 1");
  }
}
/** Move the clock forward in small steps, as real time would. */
async function wait(seconds) {
  for (let left = seconds; left > 0; left -= 10) {
    mock.timers.tick(Math.min(left, 10) * 1000);
    await settle();
  }
}
/** A booking Google never answered. */
async function unconfirmed(id) {
  const { row } = await ledger.begin({
    businessId: "cushlabs-demo",
    callId: id,
    key: id,
    kind: "booking",
    details: { caller_name: "Ana", notice: { subject: "s", fields: {} } },
    eventId: id,
  });
  await ledger.update(row.id, { status: "unconfirmed" });
}
const open = async () =>
  (await ledger.openRequests({ olderThanSeconds: 0, all: true })).length;

before(async () => {
  await pg.exec(`
    CREATE SCHEMA fake;
    CREATE TABLE fake.clock (at TIMESTAMPTZ);
    INSERT INTO fake.clock VALUES (NOW());
    CREATE FUNCTION fake.now() RETURNS TIMESTAMPTZ LANGUAGE sql STABLE
      AS 'SELECT at FROM fake.clock';
    SET search_path = public, fake, pg_catalog;`);
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: START });
  ledger = require("../services/ledger");
  await ledger.openRequests();
});
beforeEach(async () => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: START });
  databaseUp = calendarUp = true;
  onLook = null;
  looked = [];
  await pg.exec("DELETE FROM voice_requests");
  recovery = load();
});
after(async () => {
  mock.timers.reset();
  await pg.close();
});

describe("recovery always looks again while something is open", () => {
  it("does not strand a request that was too recent for the first look", async () => {
    recovery.schedule(); // request A, which finishes normally
    await wait(100);
    await unconfirmed("b");
    recovery.schedule(); // a look is already due, at 130 seconds
    await wait(30);
    assert.deepEqual(looked, []); // B is only 30 seconds old
    await wait(110);
    assert.deepEqual(looked, ["b"]);
    assert.equal(await open(), 0);
  });

  it("settles several requests arriving inside one window", async () => {
    for (const id of ["a", "b", "c", "d"]) {
      await unconfirmed(id);
      recovery.schedule();
      await wait(50);
    }
    await wait(200);
    assert.deepEqual([...looked].sort(), ["a", "b", "c", "d"]);
    assert.equal(await open(), 0);
  });

  it("settles a request that arrives while recovery is running", async () => {
    await unconfirmed("a");
    recovery.schedule();
    onLook = async (id) => {
      if (id !== "a") return;
      await unconfirmed("during");
      recovery.schedule();
    };
    await wait(130);
    assert.deepEqual(looked, ["a"]);
    await wait(140);
    assert.deepEqual(looked, ["a", "during"]);
    assert.equal(await open(), 0);
  });

  it("waits for a request that was updated again, then settles it", async () => {
    await unconfirmed("a");
    recovery.schedule();
    await wait(100);
    await pg.query("UPDATE voice_requests SET updated_at = $1", [new Date()]);
    await wait(100);
    assert.deepEqual(looked, []);
    await wait(40);
    assert.deepEqual(looked, ["a"]);
  });

  it("finds outstanding requests after a restart, however recent", async () => {
    await unconfirmed("old");
    await wait(100);
    await unconfirmed("recent");
    mock.timers.reset(); // the process stops, and its timers with it
    mock.timers.enable({ apis: ["Date", "setTimeout"], now: START + 100000 });
    recovery = load();
    recovery.schedule(); // what server.js does at startup
    await wait(150);
    assert.deepEqual([...looked].sort(), ["old", "recent"]);
    assert.equal(await open(), 0);
  });

  it("works through more requests than one batch holds", async () => {
    await pg.query(
      `INSERT INTO voice_requests (business_id, call_id, request_key, kind, status, details, event_id, updated_at)
       SELECT 'cushlabs-demo', 'x', 'k' || n, 'booking', 'unconfirmed',
              '{"notice":{"subject":"s","fields":{}}}', 'e' || n, $1
       FROM generate_series(1, 450) n`,
      [new Date()],
    );
    recovery.schedule();
    await wait(200);
    for (let i = 0; (await open()) && i < 50; i++) await wait(10);
    assert.equal(await open(), 0);
    assert.equal(new Set(looked).size, 450);
    assert.equal(looked.length, 450);
  });

  it("is not held up by a later look when a new request arrives", async () => {
    calendarUp = false;
    await unconfirmed("stuck");
    recovery.schedule();
    await wait(130); // failed, so its next look is ten minutes away
    calendarUp = true;
    looked = [];
    await unconfirmed("new");
    recovery.schedule();
    await wait(140);
    assert.deepEqual(looked, ["new"]); // and the failed one keeps its own pace
    await wait(600);
    assert.equal(await open(), 0);
  });

  it("tries again after the database was down", async () => {
    await unconfirmed("a");
    recovery.schedule();
    databaseUp = false;
    await wait(130);
    databaseUp = true;
    await wait(610);
    assert.equal(await open(), 0);
  });
});

describe("recovery leaves the database alone when nothing is left", () => {
  it("stops after the last request is settled", async () => {
    await unconfirmed("a");
    recovery.schedule();
    await wait(140);
    const before = queries;
    await wait(3600);
    assert.equal(queries, before);
  });

  it("stops when only requests handed to a person remain", async () => {
    calendarUp = false;
    await unconfirmed("a");
    recovery.schedule();
    await wait(7200);
    assert.equal(looked.length, 10);
    const before = queries;
    await wait(3600);
    assert.equal(queries, before);
    assert.equal(await open(), 1); // still listed for a person
  });
});
