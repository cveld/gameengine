// Mist over Whitechapel plugin.
// Browser test (run `npm run build` first, then `npm run test:browser`).
const browserSuite = require("../../../../tests/helpers/browser-suite.cjs");
const { test, assert, page, site, skip, finish } = browserSuite();

test("mist over whitechapel: Fenwick Lane leads into the churchyard", { skip }, async () => {
  // Walkable areas are rectangles; adjacent ones must overlap by more than the player diameter.
  const p = await page();
  await p.addInitScript(() => localStorage.setItem("mist-whitechapel-v1", JSON.stringify({ S: { talked: {}, clues: [], q: {}, mice: 0, lit: [false, false, false], wrong: [], solved: false, t: 0, asked: {} }, player: { x: 0, z: -37, yaw: 0, pitch: 0 } })));
  await p.goto(site.origin + "/assets/mist-whitechapel/index.html");
  await p.click("#btnStart:not([disabled])", { timeout: 60000 });
  await p.waitForFunction(() => document.getElementById("start").hidden);
  // Hold W until the player is past the old dead zone at z = -40.1 (slow software rendering, so poll).
  await p.keyboard.down("w");
  await p.waitForFunction(() => window.__mistVR().player.z < -42, null, { timeout: 30000 }).catch(() => {});
  await p.keyboard.up("w");
  const z = await p.evaluate(() => window.__mistVR().player.z);
  assert.ok(z < -42, `player stopped at z=${z}`);
  await p.context().close();
});

finish();
