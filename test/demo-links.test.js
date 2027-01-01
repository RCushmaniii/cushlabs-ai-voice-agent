const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");

delete process.env.UPSTASH_REDIS_REST_URL;
const file = require.resolve("../services/db");
const asked = [];
require.cache[file] = {
  id: file,
  filename: file,
  loaded: true,
  exports: {
    prospectDemos: {
      async open(code) {
        asked.push(code);
        if (code === "down22222222") throw new Error("down");
        return code === "abcdefgh2345"
          ? { company: "Acme Roofing", city: "Austin, Texas" }
          : null;
      },
    },
  },
};
const express = require("express");
const { WEB_ASSISTANTS, buildModel } = require("../services/web-assistants");

let server;
let base;
before(() => {
  const app = express().use(require("../routes/demo"));
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

describe("private demo links", () => {
  it("shows the page and keeps it out of search engines", async () => {
    const page = await fetch(`${base}/demo/abcdefgh2345`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("x-robots-tag"), /noindex/);
    assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  });

  it("names the company only for a working code", async () => {
    const ask = async (code) => {
      const answer = await fetch(`${base}/api/demo/${code}`);
      return [answer.status, await answer.json()];
    };
    assert.deepEqual(await ask("abcdefgh2345"), [
      200,
      { company: "Acme Roofing", city: "Austin, Texas" },
    ]);
    assert.equal((await ask("zzzzzzzz2345"))[0], 404);
    assert.equal((await ask("down22222222"))[0], 503);
    const before = asked.length;
    assert.equal((await ask("x';--"))[0], 404);
    assert.equal(asked.length, before, "a malformed code is never looked up");
  });

  it("has Mike say who made the demo, in both languages", () => {
    for (const name of [
      "VAPI_ASSISTANT_ID_TRADES",
      "VAPI_ASSISTANT_ID_TRADES_ES",
    ]) {
      const prompt = buildModel({ tools: [] }, WEB_ASSISTANTS[name]).messages[0]
        .content;
      assert.equal(prompt.match(/\{% if company %\}/g).length, 3, name);
      assert.equal(prompt.match(/\{% endif %\}/g).length, 3, name);
      assert.match(
        prompt,
        /CushLabs (made for|hizo para) \{\{company\}\}/,
        name,
      );
      assert.match(
        WEB_ASSISTANTS[name].settings.firstMessage,
        /default: "Summit Home Services"/,
      );
    }
  });
});
