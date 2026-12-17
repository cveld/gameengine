// Orbit plugin: the chooser links to Classic Orbit, which embeds the sculpture page.
// Browser test (run `npm run build` first, then `npm run test:browser`).
const browserSuite = require("../../../../tests/helpers/browser-suite.cjs");
const { test, assert, page, site, skip, finish } = browserSuite();

test("orbit: the chooser opens Classic Orbit and Orbit Catch", { skip }, async () => {
  const p = await page();
  await p.goto(site.origin + "/orbit");
  await p.waitForSelector("text=Which Orbit do you want to play?");
  await p.click("a[href='/orbit/classic']");
  await p.frameLocator("orbit-classic iframe").locator("#scene").waitFor();
  await p.goto(site.origin + "/orbit");
  assert.equal(await p.getAttribute("a[href='/orbit/catch']", "href"), "/orbit/catch");
  await p.context().close();
});

finish();
