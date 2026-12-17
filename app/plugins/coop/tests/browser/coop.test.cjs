// Tandem Ruimteschip plugin.
// Browser test (run `npm run build` first, then `npm run test:browser`).
const browserSuite = require("../../../../tests/helpers/browser-suite.cjs");
const { test, assert, page, site, skip, finish } = browserSuite();

test("coop: two players share a room, the host counts down and the guest follows", { skip }, async () => {
  const touch = { viewport: { width: 400, height: 800 } };
  const a = await page(touch), b = await page(touch);
  await a.goto(`${site.origin}/coop`);
  await a.fill("#coopName", "Host");
  await a.fill("#coopRoom", "TEST");
  await a.click("button:has-text('Meedoen')");
  await a.waitForURL(`${site.origin}/coop?room=TEST`);
  await b.goto(`${site.origin}/coop?room=TEST`);
  await b.fill("#coopName", "Guest");
  await b.click("button:has-text('Meedoen')");
  await a.waitForSelector(".coop-hint:has-text('met Guest')");
  await b.waitForSelector(".coop-hint:has-text('met Host')");
  assert.match(await a.textContent(".coop-hint strong"), /links \/ rechts/);
  assert.match(await b.textContent(".coop-hint strong"), /omhoog \/ omlaag/);
  // The host's simulation reaches the guest: the countdown ends and items fall.
  await b.waitForFunction(() => document.querySelector("coop-game").gameState.phase === "playing", null, { timeout: 15000 });
  // The guest's steering reaches the host.
  const before = await a.evaluate(() => document.querySelector("coop-game").gameState.shipY);
  await b.keyboard.down("ArrowUp");
  await a.waitForFunction(y => document.querySelector("coop-game").gameState.shipY < y - 20, before);
  await b.keyboard.up("ArrowUp");
  // The browser's back button leaves the room (the host joined from the lobby).
  await a.goBack();
  await a.waitForURL(`${site.origin}/coop`);
  await a.waitForSelector("#coopRoom");
  await b.waitForFunction(() => !document.querySelector(".coop-hint").textContent.includes("Host"), null, { timeout: 15000 });
  // Forward re-joins it.
  await a.goForward();
  await a.waitForSelector(".coop-hint:has-text('met Guest')");
  await a.context().close(); await b.context().close();
});

finish();
