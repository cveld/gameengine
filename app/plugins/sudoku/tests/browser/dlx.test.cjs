// The dancing links page. Browser test (run `npm run build` first, then `npm run test:browser`).
const browserSuite = require("../../../../tests/helpers/browser-suite.cjs");
const { test, assert, page, site, skip, finish } = browserSuite();

test("dancing links: step through the search, play it to the end, on every grid", { skip }, async () => {
  const p = await page({ viewport: { width: 1100, height: 900 } });
  await p.goto(`${site.origin}/sudoku/dancing-links`);
  await p.click("#dlxStep");
  assert.equal(await p.textContent("#dlxMoves"), "1");
  assert.match(await p.textContent("#dlxMessage"), /Choose the constraint/);
  await p.fill("#dlxSpeed", "100");
  for (const size of [4, 6, 9]) {
    await p.click(`#dlxSize${size}`);
    assert.equal(await p.locator("#dlxGrid > div").count(), size * size);
    await p.click("#dlxPlay");
    await p.waitForSelector("#dlxMessage:has-text('Solved')", { timeout: 30000 });
    assert.equal(await p.textContent("#dlxColumns"), "0");
    assert.equal(await p.locator("#dlxGrid > div:empty").count(), 0);
  }
  await p.screenshot({ path: process.env.DLX_SHOT || "/dev/null", type: "png" });
  await p.click("#dlxSize4");
  for (let i = 0; i < 5; i++) await p.click("#dlxStep");
  if (process.env.DLX_SHOT) await p.screenshot({ path: process.env.DLX_SHOT });
  await p.setViewportSize({ width: 360, height: 700 });
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= 360), "no sideways scroll on a phone");
  await p.context().close();
});

finish();
