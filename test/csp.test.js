const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

describe("the browser may reach every service the pages call", () => {
  // A blocked address fails silently: the booking page said "No available
  // times" for every date because its service was missing from this list.
  const allowed = /"connect-src ([^"]+)"/.exec(read("server.js"))[1].split(" ");
  const files = [
    ...fs.readdirSync(path.join(root, "public")).map((f) => `public/${f}`),
    ...fs.readdirSync(path.join(root, "public/js")).map((f) => `public/js/${f}`),
  ].filter((f) => /\.(html|js)$/.test(f));

  for (const file of files) {
    const called = [
      ...read(file).matchAll(
        /(?:fetch\(\s*|API(?:_BASE)?\s*=\s*)["'`](https:\/\/[^/"'`]+)/g,
      ),
    ].map((m) => m[1]);
    for (const origin of new Set(called)) {
      it(`${file} may call ${origin}`, () => {
        assert.ok(allowed.includes(origin));
      });
    }
  }

  it("still finds the booking service, so this test is checking something", () => {
    const pages = files.map(read).join("\n");
    assert.match(pages, /API(?:_BASE)?\s*=\s*["']https:\/\/cushlabs-booking/);
  });
});
