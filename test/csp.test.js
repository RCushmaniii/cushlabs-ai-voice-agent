const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const server = read("server.js");
const allowed = (directive) =>
  new RegExp(`"${directive} ([^"]+)"`).exec(server)[1].split(" ");
const files = [
  ...fs.readdirSync(path.join(root, "public")).map((f) => `public/${f}`),
  ...fs.readdirSync(path.join(root, "public/js")).map((f) => `public/js/${f}`),
].filter((f) => /\.(html|js)$/.test(f));

// A blocked address fails silently: the booking page said "No available times"
// for every date because its service was missing from this list.
describe("the browser may reach every service the pages use", () => {
  for (const file of files) {
    const text = read(file);
    const called = [
      ...text.matchAll(
        /(?:fetch\(\s*|API(?:_BASE)?\s*=\s*)["'`](https:\/\/[^/"'`]+)/g,
      ),
    ].map((m) => m[1]);
    for (const origin of new Set(called)) {
      it(`${file} may call ${origin}`, () => {
        assert.ok(allowed("connect-src").includes(origin));
      });
    }
    const loaded = [
      ...text.matchAll(/<script[^>]*\ssrc="(https:\/\/[^/"]+)/g),
    ].map((m) => m[1]);
    for (const origin of new Set(loaded)) {
      it(`${file} may load scripts from ${origin}`, () => {
        assert.ok(allowed("script-src").includes(origin));
      });
    }
  }

  it("lets the booking page run its human check", () => {
    // The booking service refuses every request that skipped this check.
    const check = "https://challenges.cloudflare.com";
    assert.ok(read("public/consultation.html").includes(`src="${check}/`));
    assert.ok(allowed("script-src").includes(check));
    assert.ok(allowed("frame-src").includes(check));
  });

  it("still finds the booking service, so this test is checking something", () => {
    const pages = files.map(read).join("\n");
    assert.match(pages, /API(?:_BASE)?\s*=\s*["']https:\/\/cushlabs-booking/);
  });
});
