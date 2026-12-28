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
  // Rows and columns stay equal, also a row without any digit.
  for (const size of [4, 6, 9]) {
    await p.click(`#dlxSize${size}`);
    const boxes = await p.locator("#dlxGrid > div").evaluateAll(cells => cells.map(c => c.getBoundingClientRect()).map(r => [r.width, r.height]));
    for (const side of [0, 1]) {
      const all = boxes.map(b => b[side]);
      assert.ok(Math.max(...all) - Math.min(...all) < 1.5, `${size}x${size}: equal cells`);
    }
  }
  await p.context().close();
});

test("dancing links: a hard puzzle makes the search go back many times", { skip }, async () => {
  const p = await page({ viewport: { width: 360, height: 700 } });
  await p.goto(`${site.origin}/sudoku/dancing-links`);
  await p.click("#dlxHard");
  assert.equal(await p.locator("#dlxGrid > div").count(), 81);
  const first = await p.textContent("#dlxGrid");
  await p.fill("#dlxSpeed", "100");
  await p.click("#dlxPlay");
  await p.waitForSelector("#dlxMessage:has-text('Solved')", { timeout: 30000 });
  assert.ok(Number(await p.textContent("#dlxBacktracks")) > 200);
  await p.click("#dlxHard");
  assert.notEqual(await p.textContent("#dlxGrid"), first, "the next one");
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= 360), "no sideways scroll on a phone");
  await p.context().close();
});

test("dancing links: the room's menu links to it, and the way back returns to the room", { skip }, async () => {
  const p = await page({ viewport: { width: 390, height: 800 } });
  await p.goto(`${site.origin}/sudoku?room=DLXM`);
  await p.fill("#sudokuName", "Ann");
  await p.click("#sudokuJoin");
  await p.click("#sudokuTogether");
  await p.waitForSelector("#sudokuStartHere", { timeout: 15000 });
  await p.click("#sudokuStartHere");
  // Fill in one digit: the solver gets the board as it is now.
  const board = await p.evaluate(() => {
    const game = document.querySelector("sudoku-game"), round = game.sudoku.round;
    const cell = round.puzzle.givens.indexOf(0);
    game.sudoku.fill(cell, round.puzzle.solution[cell]);
    return { values: round.values().map(v => (v ? String(v) : "")), cell };
  });
  await p.click("#sudokuMenu");
  await p.click("#sudokuMenuDancing");
  await p.waitForSelector("#dlxGrid");
  assert.deepEqual((await p.locator("#dlxGrid > div").allTextContents()).map(t => t.trim()), board.values);
  assert.equal(await p.locator("#dlxGrid > div.entered").count(), 1);
  assert.equal(await p.getAttribute(`#dlxGrid > div[data-cell="${board.cell}"]`, "class").then(c => c.includes("entered")), true);
  await p.click('a[href="/sudoku"]');
  await p.waitForSelector(".sdk-board", { timeout: 15000 });
  await p.context().close();
});

finish();
