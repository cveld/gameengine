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

test("dancing links: scrub the timeline, jump to what happens and follow the algorithm", { skip }, async () => {
  for (const viewport of [{ width: 1100, height: 900 }, { width: 360, height: 700 }]) {
    const p = await page({ viewport });
    await p.goto(`${site.origin}/sudoku/dancing-links`);
    await p.click("#dlxHard");
    const moves = async () => Number(await p.textContent("#dlxMoves"));
    const length = Number(await p.textContent("#dlxLength"));
    assert.ok(length > 5000);
    const start = await p.textContent("#dlxGrid");

    // Scrubbing goes both ways.
    await p.fill("#dlxScrub", "3000");
    assert.equal(await moves(), 3000);
    const there = await p.textContent("#dlxGrid");
    const rows = await p.textContent("#dlxRows");
    await p.fill("#dlxGoto", String(length));
    await p.press("#dlxGoto", "Enter");
    assert.match(await p.textContent("#dlxMessage"), /Solved/);
    await p.fill("#dlxScrub", "3000");
    assert.deepEqual([await p.textContent("#dlxGrid"), await p.textContent("#dlxRows")], [there, rows]);
    await p.fill("#dlxScrub", "0");
    assert.equal(await p.textContent("#dlxGrid"), start);

    // A press on the overview, one notch of the wheel and the arrow keys.
    const overview = await p.locator("#dlxOverview").boundingBox();
    await p.mouse.click(overview.x + overview.width / 2, overview.y + overview.height / 2);
    const half = await moves();
    assert.ok(Math.abs(half - length / 2) < length / 50, `${half} of ${length}`);
    const close = await p.locator("#dlxCloseUp").boundingBox();
    await p.mouse.move(close.x + close.width / 2, close.y + close.height / 2);
    await p.mouse.wheel(0, 100);
    await p.waitForFunction(m => document.querySelector("#dlxMoves").textContent === m, String(half + 1));
    await p.locator("body").click({ position: { x: 2, y: 2 } });
    await p.keyboard.press("ArrowLeft");
    assert.equal(await moves(), half);
    // Pressing a bar right of the middle, and dragging the bars to the right (back in time).
    await p.mouse.click(close.x + close.width / 2 + 35, close.y + 20);
    assert.equal(await moves(), half + 5);
    await p.mouse.move(close.x + close.width / 2, close.y + 20);
    await p.mouse.down();
    await p.mouse.move(close.x + close.width / 2 + 70, close.y + 20, { steps: 5 });
    await p.mouse.up();
    assert.equal(await moves(), half - 5);

    // A move about a constraint lights up its part of the grid.
    await p.fill("#dlxScrub", "0");
    await p.click("#dlxForward");
    const about = (await p.textContent("#dlxMessage")).match(/"(.*)"/)[1];
    assert.equal(await p.locator("#dlxGrid > div.unit").count(), /^cell/.test(about) ? 1 : 9, about);
    assert.ok(await p.locator("#dlxGrid .ghost").count(), "and shows where it can still go");

    // Pointing at the matrix says what a column is, and shows it on the grid.
    const matrix = p.locator(".dlx-matrix canvas");
    await matrix.scrollIntoViewIfNeeded();
    await matrix.click({ position: { x: 1.5, y: 60 } });
    // On a narrow screen a column is about a pixel wide: one of the first cells of the top row.
    const [, pointed] = (await p.textContent("#dlxHover")).match(/^cell r1c(\d) is filled: /);
    assert.equal(await p.locator("#dlxGrid > div.unit").getAttribute("data-cell"), String(pointed - 1));
    await p.mouse.move(0, 0);

    // Jumping to events, with the algorithm and its stack alongside.
    await p.check("#dlxFollow");
    await p.fill("#dlxScrub", "0");
    await p.click('[data-event="guess"] .dlx-next');
    assert.match(await p.textContent(".dlx-code li.now"), /fewest options/);
    assert.ok(await p.locator(".dlx-stack li.now.guess").count());
    await p.click('[data-event="dead"] .dlx-next');
    assert.match(await p.textContent(".dlx-code li.now"), /dead end/);
    assert.match(await p.textContent("#dlxMessage"), /Dead end/);
    // Down in the search the r that is in the solution stays marked, also while columns are covered.
    await p.fill("#dlxScrub", "3000");
    assert.equal(await p.locator("#dlxGrid > div.current").count(), 1);
    assert.match(await p.textContent("#dlxNow"), /r\d c\d|r\dc\d = \d/);
    await p.click('[data-event="retreat"] .dlx-next');
    assert.match(await p.textContent(".dlx-code li.now"), /remove r/);
    assert.ok(await p.locator(".dlx-rows .tried").count());
    await p.click('[data-event="solved"] .dlx-next');
    assert.equal(await moves(), length);
    await p.click('[data-event="guess"] .dlx-previous');
    assert.ok(await moves() < length);
    await p.click(".dlx-column >> nth=0");
    assert.match(await p.textContent(".dlx-code li.now"), /fewest options/);
    assert.ok(await p.evaluate(w => document.documentElement.scrollWidth <= w, viewport.width), "no sideways scroll");
    // The grid and the running line are on screen together.
    await p.locator("#dlxGrid").scrollIntoViewIfNeeded();
    const [grid, code] = [await p.locator("#dlxGrid").boundingBox(), await p.locator(".dlx-code").boundingBox()];
    if (viewport.width > 800) assert.ok(code.x > grid.x + grid.width && Math.abs(code.y - grid.y) < 20, "the algorithm beside the grid");
    if (process.env.DLX_SHOTS) {
      await p.fill("#dlxScrub", String(Math.floor(length * 0.6)));
      await p.screenshot({ path: `${process.env.DLX_SHOTS}/dlx-${viewport.width}.png`, fullPage: true });
    }
    await p.context().close();
  }
});

test("dancing links: a long search is worked out in pieces, visibly, and the page stays usable", { skip }, async () => {
  const p = await page({ viewport: { width: 360, height: 700 } });
  await p.goto(`${site.origin}/sudoku/dancing-links`);
  await p.click("#dlxHard");
  await p.uncheck("#dlxSmallest");
  await p.waitForSelector("#dlxRecording");
  await p.click("#dlxStep");
  assert.equal(await p.textContent("#dlxMoves"), "1");
  assert.ok(await p.locator("#dlxRecording").count(), "still working while the step was made");
  await p.waitForSelector("#dlxRecording", { state: "detached", timeout: 60000 });
  assert.equal(await p.textContent("#dlxLength"), "1000000");
  assert.equal(await p.textContent("#dlxMoves"), "1", "stays where we were");
  await p.context().close();
});

test("dancing links: the puzzle has a code, and a link opens it at the same move", { skip }, async () => {
  const p = await page({ viewport: { width: 360, height: 700 } });
  await p.goto(`${site.origin}/sudoku/dancing-links`);
  await p.click("#dlxHard");
  const code = await p.textContent("#dlxCode");
  assert.match(code, /^\d{81}$/);
  await p.check("#dlxFollow");
  await p.fill("#dlxScrub", "1234");
  await p.evaluate(() => { navigator.clipboard.writeText = async text => { window.copied = text; }; });
  await p.click("#dlxCopy");
  await p.waitForSelector("#dlxCopy:has-text('Link copied')");
  const link = await p.evaluate(() => window.copied), grid = await p.textContent("#dlxGrid");
  assert.ok(link.includes(`puzzle=${code}`) && link.endsWith("move=1234"), link);
  await p.goto("about:blank");
  await p.goto(link);
  assert.equal(await p.textContent("#dlxMoves"), "1234");
  assert.equal(await p.textContent("#dlxGrid"), grid);
  assert.ok(await p.isChecked("#dlxFollow"));
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= 360), "no sideways scroll");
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
