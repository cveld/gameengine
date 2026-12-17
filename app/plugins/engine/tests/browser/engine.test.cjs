// Card-game engine plugin.
// Browser test (run `npm run build` first, then `npm run test:browser`).
const browserSuite = require("../../../../tests/helpers/browser-suite.cjs");
const { test, assert, page, site, skip, finish } = browserSuite();

test("engine: /engine/tabs/<n> without tabs redirects to Create", { skip }, async () => {
  const p = await page();
  await p.goto(site.origin + "/engine/tabs/7");
  await p.waitForURL(site.origin + "/engine/create");
  await p.waitForSelector("a.nav-link.active:has-text('Create')");
  await p.context().close();
});

test("card engine: a game tab deals to two player tabs who play over SignalR", { skip }, async () => {
  const host = await page(), players = await page();
  await host.goto(`${site.origin}/engine`);
  await host.click("button:has-text('Create game')");
  await host.click("a.nav-link:has-text('Game')");
  await host.waitForURL(`${site.origin}/engine/tabs/0`);
  const gameId = (await host.textContent("p:has-text('game1 id')")).replace("game1 id:", "").trim();

  await players.goto(`${site.origin}/engine/create`);
  await players.click("button:has-text('Create player')");
  await players.click("button:has-text('Create player')");
  for (const tab of [0, 1]) {
    await players.click(`a[href='/engine/tabs/${tab}']`);
    await players.waitForSelector(`p:has-text('player1 id')`);
    await players.click("button:has-text('Query games')");
    await players.click(`p:has-text('${gameId}') button:has-text('Join')`);
  }
  await host.waitForFunction(() => document.querySelectorAll("game1-view ol")[1].children.length === 2);
  await host.click("button:has-text('Start game')");
  await host.waitForSelector("h2:has-text('Stack (count = ')");
  await players.click("a[href='/engine/tabs/0']");
  await players.waitForSelector("text=My turn = true");
  assert.equal(await players.locator("player1-view h1:has-text('My cards') ~ img").count(), 7);
  // Drawing a card passes the turn and grows the hand.
  await players.click("player1-view h1:has-text('Stack') + img");
  await players.waitForSelector("text=My turn = false");
  assert.ok(await players.locator("player1-view h1:has-text('My cards') ~ img").count() >= 8);
  await players.click("a[href='/engine/tabs/1']");
  await players.waitForSelector("text=My turn = true");
  // Tabs survive a reload of the page.
  await players.reload();
  await players.waitForSelector("a[href='/engine/tabs/1']");
  await host.context().close(); await players.context().close();
});

finish();
