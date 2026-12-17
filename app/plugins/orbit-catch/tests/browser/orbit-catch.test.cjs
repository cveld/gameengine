// Orbit Catch plugin.
// Browser test (run `npm run build` first, then `npm run test:browser`).
const browserSuite = require("../../../../tests/helpers/browser-suite.cjs");
const { test, assert, page, site, skip, finish } = browserSuite();

test("/orbit/catch: the game's own back link navigates to /orbit", { skip }, async () => {
  const p = await page();
  await p.goto(site.origin + "/orbit/catch");
  await p.frameLocator("iframe").locator("#back-link").click();
  await p.waitForURL(site.origin + "/orbit");
  await p.context().close();
});

finish();
