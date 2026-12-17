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
  for (const p of [a, b]) await p.waitForSelector(".sdk-scores li >> nth=1");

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
  await a.waitForFunction(() => document.querySelector('[data-player="Bob"]')?.textContent.includes("1 ✗"));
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
  await c.click("button:has-text('Leave room')");
  await c.waitForSelector("#sudokuRoom");
  await a.waitForSelector('[data-player="Cy"]', { state: "detached" });
  await c.goBack();
  await c.waitForSelector(".sdk-board");
  for (const p of [a, b, c, other]) await p.context().close();
});

finish();
