// Memory plugin.
// Browser test (run `npm run build` first, then `npm run test:browser`).
const browserSuite = require("../../../../tests/helpers/browser-suite.cjs");
const { test, assert, page, site, skip, finish } = browserSuite();

test("memory shows who is online across browsers", { skip }, async () => {
  const a = await page(), b = await page();
  await a.goto(`${site.origin}/memory`);
  await a.fill("#playerName", "Alice");
  await a.click("button:has-text('Meedoen')");
  await b.goto(`${site.origin}/memory`);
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

test("memory: matching all pairs reports a result to everyone", { skip }, async () => {
  const a = await page(), b = await page();
  await b.goto(`${site.origin}/memory`);
  await b.fill("#playerName", "Watcher");
  await b.click("button:has-text('Meedoen')");
  await a.goto(`${site.origin}/memory`);
  await a.fill("#playerName", "Solver");
  await a.click("button:has-text('Meedoen')");
  // Solve by reading the symbols from the DOM.
  const symbols = await a.$$eval(".memory-tile-back", els => els.map(e => e.textContent));
  const seen = new Map();
  for (let i = 0; i < symbols.length; i++) {
    if (!seen.has(symbols[i])) { seen.set(symbols[i], i); continue; }
    await a.click(`.memory-tile >> nth=${seen.get(symbols[i])}`);
    await a.click(`.memory-tile >> nth=${i}`);
  }
  await a.waitForSelector(".alert-success:has-text('Opgelost in 8 zetten')");
  await b.waitForSelector("td:has-text('Solver')");
  await a.context().close(); await b.context().close();
});

finish();
