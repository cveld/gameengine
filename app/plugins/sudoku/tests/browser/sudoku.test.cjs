// Multiplayer Sudoku plugin.
// Browser test (run `npm run build` first, then `npm run test:browser`).
const browserSuite = require("../../../../tests/helpers/browser-suite.cjs");
const { test, assert, page, site, skip, finish } = browserSuite();

test("sudoku: players share a puzzle, claim cells, lose points on mistakes and late joiners catch up", { skip }, async () => {
  const join = async (p, name, room) => {
    await p.goto(`${site.origin}/sudoku?room=${room}`);
    await p.fill("#sudokuName", name);
    await p.click("button:has-text('Join')");
    await p.waitForSelector(".sdk-board", { timeout: 15000 });
  };
  const points = (p, name) => p.textContent(`[data-player="${name}"] .sdk-points`);
  // The puzzle's solution is only in memory; read it from the component like a cheater would.
  const emptyCell = (p, skipCells = []) => p.evaluate(skipped => {
    const round = document.querySelector("sudoku-game").sudoku.round;
    const cell = round.puzzle.givens.findIndex((d, i) => d === 0 && round.value(i) === 0 && !skipped.includes(i));
    return { cell, right: round.puzzle.solution[cell] };
  }, skipCells);

  const a = await page({ viewport: { width: 1100, height: 900 } }), b = await page({ viewport: { width: 1100, height: 900 } });
  await join(a, "Ann", "SDKT");
  await join(b, "Bob", "SDKT");
  // Bob receives Ann's puzzle, and both see two players.
  assert.equal(await b.getAttribute(".sdk-board", "data-round"), await a.getAttribute(".sdk-board", "data-round"));
  for (const p of [a, b]) await p.waitForSelector(".sdk-strip li >> nth=1");

  // Ann claims a cell: it is locked for Bob and she scores 10.
  const first = await emptyCell(a);
  await a.click(`[data-cell="${first.cell}"]`);
  await a.click(`.sdk-pad [data-digit="${first.right}"]`);
  await b.waitForSelector(`[data-cell="${first.cell}"].claimed`);
  await b.waitForFunction(() => document.querySelector('[data-player="Ann"] .sdk-points')?.textContent === "10");
  assert.equal(await points(a, "Ann"), "10");

  // Bob's wrong digit is a mistake for him only; Ann sees it on the scoreboard.
  const second = await emptyCell(b, [first.cell]);
  await b.click(`[data-cell="${second.cell}"]`);
  await b.click(`.sdk-pad [data-digit="${second.right % 9 + 1}"]`);
  await b.waitForSelector(`[data-cell="${second.cell}"].empty`);
  await a.waitForFunction(() => document.querySelector("sudoku-game").sudoku.round.scores().some(s => s.mistakes === 1));
  assert.equal(await points(b, "Bob"), "0");
  // Ann sees Bob's selected cell outlined.
  await a.waitForSelector(`[data-cell="${second.cell}"][data-other-cursor]`);

  // A late joiner receives the claim and both scores.
  const c = await page({ viewport: { width: 1100, height: 900 } });
  await join(c, "Cy", "SDKT");
  await c.waitForSelector(`[data-cell="${first.cell}"].claimed`);
  await c.waitForFunction(() => document.querySelector('[data-player="Ann"] .sdk-points')?.textContent === "10");
  assert.equal(await c.getAttribute(".sdk-board", "data-round"), await a.getAttribute(".sdk-board", "data-round"));

  // A new puzzle replaces the grid for everyone in the room, but not in other rooms.
  const other = await page(); await join(other, "Dee", "SDKX");
  const before = await a.getAttribute(".sdk-board", "data-round");
  const otherBefore = await other.getAttribute(".sdk-board", "data-round");
  a.once("dialog", d => d.accept());
  await a.click("#sudokuMenu");
  await a.click("#sudokuNew");
  for (const p of [a, b, c]) await p.waitForFunction(r => document.querySelector(".sdk-board").dataset.round !== r, before);
  assert.equal(await b.getAttribute(".sdk-board", "data-round"), await a.getAttribute(".sdk-board", "data-round"));
  assert.equal(await other.getAttribute(".sdk-board", "data-round"), otherBefore);
  await b.waitForFunction(() => document.querySelector('[data-player="Ann"] .sdk-points')?.textContent === "0");

  // Solving every cell ends the game and names the winner.
  await a.evaluate(() => {
    const game = document.querySelector("sudoku-game");
    const round = game.sudoku.round;
    for (let cell = 0; cell < 81; cell++) if (round.value(cell) === 0) game.sudoku.fill(cell, round.puzzle.solution[cell]);
  });
  await b.waitForSelector(".sdk-solved:has-text('Winner: Ann')");

  // Leaving the room shows the lobby and the others lose that player; browser back re-joins.
  await a.waitForSelector('[data-player="Cy"]');
  await c.click("#sudokuMenu");
  await c.click("button:has-text('Leave room')");
  await c.waitForSelector("#sudokuRoom");
  await a.waitForSelector('[data-player="Cy"]', { state: "detached" });
  await c.goBack();
  await c.waitForSelector(".sdk-board");
  for (const p of [a, b, c, other]) await p.context().close();
});

// Everything below uses a single player. The grid, the solution and the board
// state are read from the component, like a cheater would.
const setup = async (viewport, room, name = "Solo") => {
  const p = await page({ viewport });
  await p.goto(`${site.origin}/sudoku?room=${room}`);
  await p.fill("#sudokuName", name);
  await p.click("button:has-text('Join')");
  await p.waitForSelector(".sdk-board", { timeout: 15000 });
  return p;
};
const pick = (p, cell) => p.click(`[data-cell="${cell}"]`);
const emptyCellOf = (p, from = 0) => p.evaluate(start => {
  const round = document.querySelector("sudoku-game").sudoku.round;
  const cell = round.puzzle.givens.findIndex((d, i) => i >= start && d === 0 && round.value(i) === 0);
  return { cell, right: round.puzzle.solution[cell] };
}, from);

test("sudoku: board and controls fit one screen without scrolling", { skip }, async () => {
  for (const viewport of [{ width: 390, height: 640 }, { width: 360, height: 560 }, { width: 1100, height: 800 }, { width: 844, height: 390 }]) {
    const p = await setup(viewport, "SDKS");
    const fit = await p.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const doc = document.scrollingElement;
      return {
        scrollsY: doc.scrollHeight > innerHeight, scrollsX: doc.scrollWidth > innerWidth,
        board: box(".sdk-board"), controls: box(".sdk-controls"), height: innerHeight, width: innerWidth
      };
    });
    const label = `${viewport.width}x${viewport.height}`;
    assert.equal(fit.scrollsY, false, `${label}: page scrolls vertically`);
    assert.equal(fit.scrollsX, false, `${label}: page scrolls horizontally`);
    assert.ok(fit.controls.bottom <= fit.height && fit.controls.right <= fit.width, `${label}: controls inside the screen`);
    assert.ok(fit.board.bottom <= fit.height && fit.board.right <= fit.width, `${label}: board inside the screen`);
    assert.ok(Math.abs(fit.board.width - fit.board.height) < 1.5, `${label}: board is square`);
    assert.ok(fit.board.width >= Math.min(fit.width, fit.height) * 0.45, `${label}: board is not tiny (${Math.round(fit.board.width)}px)`);
    // Every control is reachable on the same screen.
    for (const selector of [".sdk-key[data-digit='9']", ".sdk-undo", ".sdk-redo", "#sudokuErase", "#sudokuMenu", ".sdk-mode[data-mode='colour']"]) {
      const r = await p.locator(selector).boundingBox();
      assert.ok(r && r.y + r.height <= fit.height && r.x + r.width <= fit.width, `${label}: ${selector} on screen`);
    }
    await p.context().close();
  }
});

test("sudoku: corner notes alternate left/right from the top down and never use the middle; centre notes, colors, undo and redo", { skip }, async () => {
  const p = await setup({ width: 390, height: 700 }, "SDKN");
  const { cell } = await emptyCellOf(p);
  await pick(p, cell);
  const cellBox = await p.locator(`[data-cell="${cell}"]`).boundingBox();

  await p.click(".sdk-mode[data-mode='corner']");
  for (const d of [7, 1, 5, 3, 9]) await p.click(`.sdk-key[data-digit='${d}']`);
  const corners = await p.$$eval(`[data-cell="${cell}"] .sdk-corner`, els => els.map(e => {
    const r = e.getBoundingClientRect();
    return { text: e.textContent, x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }));
  assert.deepEqual(corners.map(c => c.text), ["1", "3", "5", "7", "9"], "corner notes are kept in digit order");
  const mid = cellBox.x + cellBox.width / 2;
  for (const c of corners) assert.ok(Math.abs(c.x - mid) > cellBox.width * 0.25, `corner note ${c.text} is not in the middle column`);
  assert.ok(corners[0].x < mid && corners[1].x > mid && corners[0].y === corners[1].y, "1 top-left, 3 top-right");
  assert.ok(corners[2].x < mid && corners[3].x > mid && corners[2].y > corners[0].y && corners[2].y === corners[3].y, "5 and 7 on the next row");
  assert.ok(corners[4].x < mid && corners[4].y > corners[2].y, "9 starts the row below");
  // Pressing a note again removes it.
  await p.click(".sdk-key[data-digit='9']");
  assert.equal(await p.locator(`[data-cell="${cell}"] .sdk-corner`).count(), 4);

  await p.click(".sdk-mode[data-mode='centre']");
  for (const d of [6, 2, 4]) await p.click(`.sdk-key[data-digit='${d}']`);
  assert.equal((await p.textContent(`[data-cell="${cell}"] .sdk-centre`)).trim(), "246");
  const centre = await p.locator(`[data-cell="${cell}"] .sdk-centre`).boundingBox();
  assert.ok(Math.abs(centre.x + centre.width / 2 - mid) < cellBox.width * 0.1, "centre notes are in the middle");

  await p.click(".sdk-mode[data-mode='colour']");
  assert.equal(await p.locator(".sdk-swatch").count(), 9, "the pad becomes a palette");
  await p.click(".sdk-swatch[data-colour='2']");
  await p.click(".sdk-swatch[data-colour='5']");
  assert.equal(await p.locator(`[data-cell="${cell}"] .sdk-colour`).count(), 1);
  assert.match(await p.getAttribute(`[data-cell="${cell}"] .sdk-colour`, "style"), /conic-gradient/, "two colors split the cell");

  // Undo walks back through colors, then centre notes, then corner notes; redo goes forward again.
  const state = () => p.evaluate(c => ({
    colour: !!document.querySelector(`[data-cell="${c}"] .sdk-colour`), centre: document.querySelector(`[data-cell="${c}"] .sdk-centre`)?.textContent.trim() ?? "",
    corners: document.querySelectorAll(`[data-cell="${c}"] .sdk-corner`).length
  }), cell);
  await p.click(".sdk-undo"); await p.click(".sdk-undo");
  assert.deepEqual(await state(), { colour: false, centre: "246", corners: 4 });
  for (let i = 0; i < 3; i++) await p.click(".sdk-undo");
  assert.deepEqual(await state(), { colour: false, centre: "", corners: 4 });
  // Four more steps back: the removal of the 9, then the notes 9, 3 and 5.
  for (let i = 0; i < 4; i++) await p.keyboard.press("Control+z");
  assert.equal((await state()).corners, 2);
  for (let i = 0; i < 4; i++) await p.click(".sdk-redo");
  assert.equal((await state()).corners, 4);
  await p.keyboard.press("Control+Shift+Z");
  assert.equal((await state()).centre, "6");
  // A new action drops the redo history.
  await p.click(".sdk-mode[data-mode='digit']");
  await p.keyboard.press("Shift+Digit8");
  assert.equal(await p.locator(".sdk-redo").isDisabled(), true);
  assert.equal(await p.locator(`[data-cell="${cell}"] .sdk-corner`).count(), 5);
  // Erase clears the notes of the current mode only.
  await p.click(".sdk-mode[data-mode='corner']");
  await p.click("#sudokuErase");
  assert.deepEqual(await state(), { colour: false, centre: "6", corners: 0 });
  await p.context().close();
});

test("sudoku: hints and undo in a free-entry game, wrong digits stay on the board", { skip }, async () => {
  const p = await setup({ width: 390, height: 700 }, "SDKF");
  p.on("dialog", d => d.accept());
  await p.click("#sudokuMenu");
  await p.selectOption("#sudokuRules", "free");
  await p.click("#sudokuNew");
  await p.waitForSelector(".sdk-board[data-rules='free']");

  // A wrong digit is placed and stays; nothing flags it until the hint is switched on.
  const { cell, right } = await emptyCellOf(p);
  const wrong = right % 9 + 1;
  await pick(p, cell);
  await p.click(`.sdk-key[data-digit='${wrong}']`);
  assert.equal((await p.textContent(`[data-cell="${cell}"] .sdk-digit`)).trim(), String(wrong));
  assert.equal(await p.locator(`[data-cell="${cell}"].wrong`).count(), 0, "no hint, no flag");
  assert.equal(await p.locator(".sdk-cell.bad, .sdk-cell.pop").count(), 0, "free entry gives no right/wrong animation");
  await p.click("#sudokuHints");
  await p.waitForSelector(`[data-cell="${cell}"].wrong`);
  assert.equal(await p.getAttribute("#sudokuHints", "aria-pressed"), "true");

  // Undo takes it back, redo puts it back; a digit can also be erased.
  await p.click(".sdk-undo");
  await p.waitForSelector(`[data-cell="${cell}"].empty`);
  await p.click(".sdk-redo");
  await p.waitForSelector(`[data-cell="${cell}"].wrong`);
  await p.click("#sudokuErase");
  await p.waitForSelector(`[data-cell="${cell}"].empty`);

  // Notes that clash with a placed digit in the row, column or box are flagged (with the hint on).
  const clash = await p.evaluate(() => {
    const round = document.querySelector("sudoku-game").sudoku.round;
    for (let c = 0; c < 81; c++) {
      if (round.value(c)) continue;
      for (let digit = 1; digit <= 9; digit++) if (round.conflictsWith(c, digit)) return { cell: c, digit };
    }
  });
  await pick(p, clash.cell);
  await p.click(".sdk-mode[data-mode='corner']");
  await p.click(`.sdk-key[data-digit='${clash.digit}']`);
  assert.equal(await p.locator(`[data-cell="${clash.cell}"] .sdk-corner.bad`).count(), 1);
  await p.click("#sudokuHints");
  assert.equal(await p.locator(`[data-cell="${clash.cell}"] .sdk-corner.bad`).count(), 0, "hints off: no flag");

  // The right digit locks the cell: it can be neither erased nor undone.
  await p.click(".sdk-mode[data-mode='digit']");
  await pick(p, cell);
  await p.click(`.sdk-key[data-digit='${right}']`);
  await p.waitForSelector(`[data-cell="${cell}"].claimed`);
  await p.click("#sudokuErase");
  await p.click(".sdk-undo");
  assert.equal((await p.textContent(`[data-cell="${cell}"] .sdk-digit`)).trim(), String(right));
  await p.context().close();
});

test("sudoku: back from the home menu continues the same puzzle, notes included", { skip }, async () => {
  const p = await setup({ width: 390, height: 700 }, "SDKR");
  const round = await p.getAttribute(".sdk-board", "data-round");
  const { cell, right } = await emptyCellOf(p);
  await pick(p, cell);
  await p.click(`.sdk-key[data-digit='${right}']`);
  await p.waitForSelector(`[data-cell="${cell}"].claimed`);
  const other = (await emptyCellOf(p, cell + 1)).cell;
  await pick(p, other);
  await p.click(".sdk-mode[data-mode='corner']");
  await p.click(".sdk-key[data-digit='4']");
  await p.click(".sdk-key[data-digit='8']");
  const colourCell = (await emptyCellOf(p, other + 1)).cell;
  await pick(p, colourCell);
  await p.click(".sdk-mode[data-mode='colour']");
  await p.click(".sdk-swatch[data-colour='1']");

  // Home, then Sudoku again, without a room in the URL.
  await p.goto(site.origin + "/");
  await p.waitForSelector(".tile");
  await p.goto(site.origin + "/sudoku");
  await p.waitForSelector(".sdk-board", { timeout: 15000 });
  assert.equal(await p.getAttribute(".sdk-board", "data-round"), round, "the same puzzle");
  assert.equal(new URL(p.url()).searchParams.get("room"), "SDKR");
  await p.waitForSelector(`[data-cell="${cell}"].claimed`);
  assert.equal(await p.textContent('[data-player="Solo"] .sdk-points'), "10", "score and identity survive");
  assert.equal(await p.locator(`[data-cell="${other}"] .sdk-corner`).count(), 2, "notes survive");
  assert.equal(await p.locator(`[data-cell="${colourCell}"] .sdk-colour`).count(), 1, "colors survive");
  // Leaving the room on purpose forgets it.
  await p.click("#sudokuMenu");
  await p.click("button:has-text('Leave room')");
  await p.waitForSelector("#sudokuRoom");
  await p.goto(site.origin + "/");
  await p.goto(site.origin + "/sudoku");
  await p.waitForSelector("#sudokuRoom");
  assert.equal(await p.locator(".sdk-board").count(), 0);
  await p.context().close();
});

finish();
