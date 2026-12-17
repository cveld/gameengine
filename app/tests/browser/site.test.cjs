// Core site: navigation derived from the plugin manifests.
// Browser test (run `npm run build` first, then `npm run test:browser`).
const browserSuite = require("../helpers/browser-suite.cjs");
const { test, assert, page, site, skip, finish } = browserSuite();
const path = require("node:path");

test("home lists every visible plugin in order and each tile opens its page", { skip }, async () => {
  // The expectations come from the plugin manifests, so adding a plugin needs no change here.
  const { loadPlugins } = require("../../scripts/plugins.cjs");
  const tiles = loadPlugins(path.resolve(__dirname, "../..")).filter(p => !p.hidden);
  const p = await page();
  await p.goto(site.origin + "/");
  const links = await p.$$eval(".tile", els => els.map(t => t.closest("a").getAttribute("href")));
  assert.deepEqual(links, tiles.map(t => t.route));
  assert.match(await p.textContent(".build-version"), /Commit: [0-9a-f]{7}/);
  for (const tile of tiles) {
    await p.goto(site.origin + "/");
    await p.click(`a[href='${tile.route}']`);
    await p.waitForURL(site.origin + tile.route);
    // An embedded game shows its frame; every other page renders into #app.
    await p.waitForSelector(tile.embed ? `iframe[src='${tile.embed.src}']` : "#app > *");
  }
  await p.context().close();
});

test("unknown URLs show the home page", { skip }, async () => {
  const p = await page();
  await p.goto(site.origin + "/does-not-exist");
  await p.waitForSelector("h1:has-text('Game engine')");
  await p.context().close();
});

finish();
