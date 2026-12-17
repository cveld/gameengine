// Simon plugin.
// Browser test (run `npm run build` first, then `npm run test:browser`).
const browserSuite = require("../../../../tests/helpers/browser-suite.cjs");
const { test, assert, page, site, skip, finish } = browserSuite();

test("simon shows who is online across browsers", { skip }, async () => {
  const a = await page(), b = await page();
  await a.goto(`${site.origin}/simon`);
  await a.fill("#playerName", "Alice");
  await a.click("button:has-text('Meedoen')");
  await b.goto(`${site.origin}/simon`);
  await b.fill("#playerName", "Bob");
  await b.press("#playerName", "Enter");
  for (const p of [a, b]) {
    await p.waitForSelector(".badge:has-text('2 spelers online')");
    assert.deepEqual((await p.$$eval(".list-group-item", li => li.map(x => x.textContent.trim()))).sort(), ["Alice", "Bob"]);
  }
  await b.close();
  await a.waitForSelector(".badge:has-text('1 speler online')");
  await a.context().close();
});

finish();
