// Shared setup for the browser tests that run against the built site (dist/).
// Core and plugin test files call `browserSuite()` at the top of the file:
//
//   const { test, assert, page, site, skip, finish } = browserSuite();
//   test("...", { skip }, async () => { await (await page()).goto(site.origin + "/x"); });
//
// Run `npm run build` first. Each file gets its own browser and its own local
// SignalR stand-in, so test files are independent of each other.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const startSite = require("./fake-site-server.cjs");

module.exports = function browserSuite() {
  const root = path.resolve(process.env.SITE_TEST_ROOT || path.join(__dirname, "../../dist"));
  const skip = !fs.existsSync(path.join(root, "index.html")) && "build the site first (npm run build)";
  const state = { site: undefined, browser: undefined };
  const errors = [];

  before(async () => {
    if (skip) return;
    const { chromium } = require(process.env.ORBIT_PLAYWRIGHT_MODULE || "playwright");
    state.site = await startSite(root);
    state.browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  });
  after(async () => {
    await state.browser?.close();
    await state.site?.close();
  });

  return {
    assert,
    skip,
    root,
    test,
    /** The local site: `site.origin` is valid inside tests. */
    site: { get origin() { return state.site.origin; } },
    get browser() { return state.browser; },
    async page(options = {}) {
      const context = await state.browser.newContext({ viewport: { width: 1100, height: 800 }, ...options });
      const p = await context.newPage();
      p.on("pageerror", e => errors.push(e.message));
      return p;
    },
    /** Last test of a file: no uncaught page errors happened. */
    finish: () => test("no page errors", { skip }, () => assert.deepEqual(errors, []))
  };
};
