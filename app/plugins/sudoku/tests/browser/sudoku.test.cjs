// Multiplayer Sudoku plugin.
// Browser test (run `npm run build` first, then `npm run test:browser`).
const browserSuite = require("../../../../tests/helpers/browser-suite.cjs");
const { test, assert, page, site, skip, finish } = browserSuite();
// A room nobody is in shows "Nobody is here"; start a game there (a room with players syncs by itself).
const enterRoom = async p => {
  await p.click("#sudokuTogether");
  await p.waitForSelector(".sdk-board, #sudokuStartHere", { timeout: 15000 });
  if (await p.$("#sudokuStartHere")) await p.click("#sudokuStartHere");
  await p.waitForSelector(".sdk-board", { timeout: 15000 });
};

test("sudoku: players share a puzzle, claim cells, lose points on mistakes and late joiners catch up", { skip }, async () => {
  const join = async (p, name, room) => {
    await p.goto(`${site.origin}/sudoku?room=${room}`);
    await p.fill("#sudokuName", name);
    await p.click("#sudokuJoin");
    await enterRoom(p);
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
  for (const p of [a, b]) await p.waitForSelector(".sdk-strip li[data-player] >> nth=1");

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
  await a.click("#sudokuStartNew");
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
  await c.click("#sudokuLeave");
  await c.waitForSelector("#sudokuRoom");
  await a.waitForSelector('[data-player="Cy"]', { state: "detached" });
  await c.goBack();
  await c.click("#sudokuTogether");
  await c.waitForSelector(".sdk-board");
  for (const p of [a, b, c, other]) await p.context().close();
});

test("sudoku: a link to a puzzle opens it elsewhere, without or with the digits filled in", { skip }, async () => {
  const a = await page({ viewport: { width: 390, height: 800 } });
  await a.goto(`${site.origin}/sudoku?room=LINK`);
  await a.fill("#sudokuName", "Ann");
  await a.click("#sudokuJoin");
  await enterRoom(a);
  const board = p => p.evaluate(() => document.querySelector("sudoku-game").sudoku.round.values().join(""));
  const givens = await board(a);
  // Without a share sheet the link goes to the clipboard; here we catch it.
  const link = async id => {
    await a.evaluate(() => {
      navigator.share = async data => { window.sharedUrl = data.url; };
    });
    await a.click(`#${id}`);
    return a.evaluate(() => window.sharedUrl);
  };
  await a.click("#sudokuMenu");
  assert.ok(await a.isDisabled("#sudokuShareFilled"), "nothing filled in yet");
  const empty = await link("sudokuSharePuzzle");
  await a.keyboard.press("Escape");
  const cell = givens.indexOf("0");
  await a.evaluate(c => {
    const game = document.querySelector("sudoku-game");
    game.sudoku.fill(c, game.sudoku.round.puzzle.solution[c]);
  }, cell);
  const filled = await board(a);
  await a.click("#sudokuMenu");
  const full = await link("sudokuShareFilled");
  assert.match(empty, /\/sudoku\?puzzle=9-[a-z]+-[0-9a-z]+$/);
  assert.ok(full.startsWith(`${empty}&filled=`), full);

  // Somebody without a name yet is asked for one first.
  const b = await page({ viewport: { width: 390, height: 800 } });
  await b.goto(empty);
  await b.fill("#sudokuName", "Bob");
  await b.click("#sudokuLinkedOpen");
  await b.waitForSelector(".sdk-board");
  assert.equal(await board(b), givens);
  assert.match(b.url(), /\/sudoku\?room=[A-Z0-9]{4}$/);

  // With a name it opens at once, also while in another room.
  await b.goto(full);
  await b.waitForSelector(`.sdk-board [data-cell="${cell}"].claimed`);
  assert.equal(await board(b), filled);
  assert.equal(await b.textContent('[data-player="Bob"] .sdk-points'), "0", "no points for digits that came along");
  await b.reload();
  await b.waitForSelector(".sdk-board");
  assert.equal(await board(b), filled, "kept after a reload");
  for (const p of [a, b]) await p.context().close();
});

test("sudoku: a link with the givens of a puzzle from elsewhere opens it, also for who joins the room", { skip }, async () => {
  const board = p => p.evaluate(() => document.querySelector("sudoku-game").sudoku.round.values().join(""));
  const givens = "000080000080200300004005207015030800040000090006070520108500600009006070000040000";
  const a = await page({ viewport: { width: 390, height: 800 } });
  await a.goto(`${site.origin}/sudoku?puzzle=${givens}`);
  await a.fill("#sudokuName", "Ann");
  await a.click("#sudokuLinkedOpen");
  await a.waitForSelector(".sdk-board");
  assert.equal(await board(a), givens);
  await a.reload();
  await a.waitForSelector(".sdk-board");
  assert.equal(await board(a), givens, "kept after a reload");

  const b = await page({ viewport: { width: 390, height: 800 } });
  await b.goto(a.url());
  await b.fill("#sudokuName", "Bob");
  await b.click("#sudokuJoin");
  await enterRoom(b);
  assert.equal(await board(b), givens);
  for (const p of [a, b]) await p.context().close();
});

test("sudoku: past solves lists a solved puzzle with its time, and plays it again", { skip }, async () => {
  const a = await page({ viewport: { width: 390, height: 800 } });
  await a.goto(`${site.origin}/sudoku?puzzle=9-easy-abc`);
  await a.fill("#sudokuName", "Ann");
  await a.click("#sudokuLinkedOpen");
  await a.waitForSelector(".sdk-board");
  const board = () => a.evaluate(() => document.querySelector("sudoku-game").sudoku.round.values().join(""));
  const givens = await board();
  await a.evaluate(() => {
    const game = document.querySelector("sudoku-game").sudoku;
    game.round.puzzle.solution.forEach((digit, cell) => game.round.isGiven(cell) || game.fill(cell, digit));
  });
  await a.goto(`${site.origin}/sudoku?room=PAST`);
  await a.click("#sudokuHomePast");
  assert.equal(await a.locator("[data-past]").count(), 1);
  assert.match(await a.textContent(".sdk-past-best"), /^\d+:\d\d$/);
  await a.click("#sudokuHistoryBack");
  await a.click("#sudokuHomePast");
  await a.click(".sdk-replay");
  await a.waitForSelector(".sdk-board");
  assert.equal(await board(), givens, "empty again");
  await a.goBack();
  await a.context().close();
});

test("sudoku: the room clock stands still while the app is out of sight or closed", { skip }, async () => {
  const a = await page({ viewport: { width: 1100, height: 900 } });
  await a.goto(`${site.origin}/sudoku?room=IDLE`);
  await a.fill("#sudokuName", "Ann");
  await a.click("#sudokuJoin");
  await enterRoom(a);
  const played = () => a.evaluate(() => document.querySelector("sudoku-game").sudoku.playedMs());
  const show = visibility => a.evaluate(v => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => v });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => v === "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visibility);
  await a.waitForTimeout(1200);

  await show("hidden");
  const stopped = await played();
  await a.waitForTimeout(2500);
  assert.equal(await played(), stopped, "stands still while hidden");
  await show("visible");
  assert.ok(await played() < stopped + 1000, "the time away does not count");
  await a.waitForTimeout(1200);
  assert.ok(await played() >= stopped + 1000, "and goes on");

  // Closing the page (here: going elsewhere) and coming back much later.
  const before = await played();
  await a.goto("about:blank");
  await a.waitForTimeout(3000);
  await a.goto(`${site.origin}/sudoku?room=IDLE`);
  await a.waitForSelector("#sudokuTogether, #sudokuRoomClock");
  if (await a.$("#sudokuTogether")) await a.click("#sudokuTogether");
  await a.waitForSelector("#sudokuRoomClock");
  const after = await played();
  assert.ok(after >= before && after < before + 2500, `the time it was closed does not count (${before} / ${after})`);
  await a.context().close();
});

test("sudoku: the room has one clock for the puzzle, the same for late joiners and after a reload, and it stops when the puzzle is solved", { skip }, async () => {
  const join = async (p, name) => {
    await p.goto(`${site.origin}/sudoku?room=CLKR`);
    await p.fill("#sudokuName", name);
    await p.click("#sudokuJoin");
    await enterRoom(p);
  };
  const played = p => p.evaluate(() => document.querySelector("sudoku-game").sudoku.playedMs());
  const a = await page({ viewport: { width: 1100, height: 900 } }), b = await page({ viewport: { width: 1100, height: 900 } });
  await join(a, "Ann");
  assert.match(await a.textContent("#sudokuRoomClock"), /\d:\d\d/);
  await a.waitForFunction(() => document.querySelector("sudoku-game").sudoku.playedMs() >= 3000, null, { timeout: 8000 });
  await a.waitForFunction(() => !document.querySelector("#sudokuRoomClock").textContent.includes("0:00"));

  // Bob comes in later and still sees how long the puzzle has been going.
  await join(b, "Bob");
  await b.waitForFunction(() => document.querySelector("sudoku-game").sudoku.playedMs() >= 3000, null, { timeout: 8000 });
  const [x, y] = [await played(a), await played(b)];
  assert.ok(Math.abs(x - y) < 2500, `the clocks agree (${x} / ${y})`);

  // A reload does not restart the clock.
  const before = await played(a);
  await a.reload();
  await a.waitForSelector("#sudokuRoomClock");
  assert.ok(await played(a) >= before, "the clock goes on after a reload");

  // Solving the puzzle stops it for everybody and puts the time in the banner.
  await a.evaluate(() => {
    const game = document.querySelector("sudoku-game"), round = game.sudoku.round;
    for (let cell = 0; cell < 81; cell++) if (round.value(cell) === 0) game.sudoku.fill(cell, round.puzzle.solution[cell]);
  });
  await b.waitForSelector(".sdk-solved:has-text('solved in')");
  const stopped = await played(b);
  await b.waitForTimeout(1300);
  assert.equal(await played(b), stopped, "the clock stands still");
  assert.ok(Math.abs(stopped - await played(a)) < 2500, "everybody has about the same time");
  await b.waitForSelector("#sudokuRoomClock.stopped");
  for (const p of [a, b]) await p.context().close();
});

test("sudoku: in a game of turns players place a digit one after the other and the lowest total time wins", { skip }, async () => {
  let a = await page({ viewport: { width: 1100, height: 900 } }), b = await page({ viewport: { width: 1100, height: 900 } });
  await a.goto(`${site.origin}/sudoku?room=TURN`);
  await a.fill("#sudokuName", "Ann");
  await a.click("#sudokuJoin");
  await a.click("#sudokuTogether");
  await a.waitForSelector("#sudokuStartHere", { timeout: 15000 });
  await a.click('text=In turns');
  await a.click("#sudokuStartHere");
  await a.waitForSelector("#sudokuReady");
  await b.goto(`${site.origin}/sudoku?room=TURN`);
  await b.fill("#sudokuName", "Bob");
  await b.click("#sudokuJoin");
  await b.click("#sudokuTogether");
  await b.waitForSelector("#sudokuReady", { timeout: 15000 });
  await a.waitForSelector('[data-player="Bob"]');
  await a.click("#sudokuReady");
  await b.click("#sudokuReady");
  // Chance picks who begins: from here on `a` is that player and `b` the other.
  for (const p of [a, b]) await p.waitForSelector("#sudokuTurn", { timeout: 15000 });
  if (!(await a.$("#sudokuTurn.mine"))) [a, b] = [b, a];
  const nameOf = p => p.evaluate(() => document.querySelector("sudoku-game").sudoku.name);
  const [starter, second] = [await nameOf(a), await nameOf(b)];
  await b.waitForSelector(`#sudokuTurn:has-text('${starter}')`);

  const empty = p => p.evaluate(() => {
    const round = document.querySelector("sudoku-game").sudoku.round;
    const cell = round.puzzle.givens.findIndex((d, i) => d === 0 && round.value(i) === 0);
    return { cell, right: round.puzzle.solution[cell] };
  });
  const place = async (p, { cell, right }) => {
    await p.click(`[data-cell="${cell}"]`);
    await p.click(`.sdk-pad [data-digit="${right}"]`);
  };
  // Bob has to wait: nothing happens on his press.
  const first = await empty(b);
  await place(b, first);
  await b.waitForSelector(`[data-cell="${first.cell}"].empty`);
  await a.waitForTimeout(1200);
  await place(a, first);
  await b.waitForSelector("#sudokuTurn:has-text('Your turn')");
  await a.waitForSelector(`#sudokuTurn:has-text('${second}')`);
  await place(b, await empty(b));
  await a.waitForSelector("#sudokuTurn:has-text('Your turn')");
  assert.match(await a.textContent(`.sdk-strip [data-player="${starter}"] .sdk-points`), /0:0[1-9]/);

  // Solving the rest turn by turn ends in the list of times.
  for (let turn = 0; turn < 81; turn++) {
    const p = turn % 2 ? b : a;
    if (await p.$("#sudokuDone")) break;
    await p.waitForFunction(() => document.querySelector("#sudokuDone") || document.querySelector("#sudokuTurn.mine"));
    await p.evaluate(() => {
      const game = document.querySelector("sudoku-game"), round = game.sudoku.round;
      const cell = round.puzzle.givens.findIndex((d, i) => d === 0 && round.value(i) === 0);
      if (cell >= 0) game.sudoku.fill(cell, round.puzzle.solution[cell]);
    });
  }
  for (const p of [a, b]) await p.waitForSelector(`.sdk-solved:has-text('Winner: ${second}')`);
  assert.equal(await a.locator("#sudokuDone li").first().getAttribute("data-done-player"), second, "the lowest time on top");
  // The next puzzle is begun by the other player.
  await a.click("#sudokuStartPuzzle");
  for (const p of [a, b]) await p.click("#sudokuReady");
  await b.waitForSelector("#sudokuTurn.mine", { timeout: 15000 });
  await a.waitForSelector(`#sudokuTurn:has-text('${second}')`);
  for (const p of [a, b]) await p.context().close();
});

test("sudoku: the first digit can be found together before the clock and the turns start", { skip }, async () => {
  const a = await page({ viewport: { width: 1100, height: 900 } }), b = await page({ viewport: { width: 1100, height: 900 } });
  const join = async (p, name) => {
    await p.goto(`${site.origin}/sudoku?room=OPEN`);
    await p.fill("#sudokuName", name);
    await p.click("#sudokuJoin");
    await p.click("#sudokuTogether");
  };
  await join(a, "Ann");
  await a.waitForSelector("#sudokuStartHere", { timeout: 15000 });
  await a.click('text=In turns');
  await a.check("#sudokuOpening");
  await a.click("#sudokuStartHere");
  await a.waitForSelector("#sudokuReady");
  await join(b, "Bob");
  await a.waitForSelector('[data-player="Bob"]');
  for (const p of [a, b]) await p.click("#sudokuReady");
  for (const p of [a, b]) await p.waitForSelector("#sudokuTurn:has-text('together')", { timeout: 15000 });
  await a.waitForTimeout(1300);
  assert.match(await a.textContent("#sudokuRoomClock"), /0:00/, "the clock waits");
  const { cell, right } = await b.evaluate(() => {
    const round = document.querySelector("sudoku-game").sudoku.round;
    const c = round.puzzle.givens.findIndex((d, i) => d === 0 && round.value(i) === 0);
    return { cell: c, right: round.puzzle.solution[c] };
  });
  // A wrong try costs nothing; Bob finds the digit, so Ann has the first turn.
  await b.click(`[data-cell="${cell}"]`);
  await b.click(`.sdk-pad [data-digit="${right % 9 + 1}"]`);
  await b.click(`.sdk-pad [data-digit="${right}"]`);
  await a.waitForSelector("#sudokuTurn:has-text('Your turn')");
  await b.waitForSelector("#sudokuTurn:has-text('Ann')");
  await a.waitForFunction(() => !document.querySelector("#sudokuRoomClock").textContent.includes("0:00"));
  assert.match(await a.textContent('.sdk-strip [data-player="Bob"] .sdk-points'), /0:00/);
  assert.equal(await a.evaluate(() => document.querySelector("sudoku-game").sudoku.round.scores().reduce((n, s) => n + s.mistakes, 0)), 0);
  for (const p of [a, b]) await p.context().close();
});

test("sudoku: a digit pressed without a selection lights up every cell with that digit", { skip }, async () => {
  const p = await page({ viewport: { width: 390, height: 800 } });
  await p.goto(`${site.origin}/sudoku?room=LITD`);
  await p.fill("#sudokuName", "Ann");
  await p.click("#sudokuJoin");
  await enterRoom(p);
  const count = digit => p.evaluate(d => {
    const round = document.querySelector("sudoku-game").sudoku.round;
    return round.values().filter(v => v === d).length;
  }, digit);
  await p.click('.sdk-pad [data-digit="5"]');
  assert.equal(await p.locator(".sdk-cell.same").count(), await count(5));
  await p.click('.sdk-pad [data-digit="3"]');
  assert.equal(await p.locator(".sdk-cell.same").count(), await count(3), "the other digit takes over");
  await p.click('.sdk-pad [data-digit="3"]');
  assert.equal(await p.locator(".sdk-cell.same").count(), 0, "again to stop");

  // Cells that show the digit as a note light up as well.
  const [one, two] = await p.evaluate(() => {
    const round = document.querySelector("sudoku-game").sudoku.round;
    return round.values().flatMap((v, i) => (v === 0 ? [i] : [])).slice(0, 2);
  });
  for (const [cell, mode] of [[one, "corner"], [two, "centre"]]) {
    await p.click(`[data-cell="${cell}"]`);
    await p.click(`.sdk-mode[data-mode="${mode}"]`);
    await p.click('.sdk-pad [data-digit="5"]');
    await p.keyboard.press("Escape");
  }
  await p.click('.sdk-mode[data-mode="digit"]');
  await p.click('.sdk-pad [data-digit="5"]');
  assert.equal(await p.locator(".sdk-cell.same").count(), await count(5) + 2);
  for (const cell of [one, two]) assert.equal(await p.locator(`[data-cell="${cell}"].same`).count(), 1);
  await p.context().close();
});

test("sudoku: with several cells selected only the cells that see all of them light up", { skip }, async () => {
  const p = await page({ viewport: { width: 1100, height: 900 } });
  await p.goto(`${site.origin}/sudoku?room=PEER`);
  await p.fill("#sudokuName", "Ann");
  await p.click("#sudokuJoin");
  await enterRoom(p);
  const lit = async () => (await p.locator(".sdk-cell.peer").evaluateAll(cells => cells.map(c => Number(c.dataset.cell)))).sort((a, b) => a - b);
  await p.click('[data-cell="0"]');
  assert.equal((await lit()).length, 20);
  // Two cells of one row and box: the rest of the row and of the box.
  await p.click('[data-cell="1"]', { modifiers: ["Control"] });
  assert.deepEqual(await lit(), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 18, 19, 20]);
  assert.equal(await p.locator(".sdk-cell.same:not(.selected)").count(), 0);
  // A third one further along the row: only the row is common to all.
  await p.click('[data-cell="5"]', { modifiers: ["Control"] });
  assert.deepEqual(await lit(), [2, 3, 4, 6, 7, 8]);
  await p.context().close();
});

// Everything below uses a single player. The grid, the solution and the board
// state are read from the component, like a cheater would.
const setup = async (viewport, room, name = "Solo", options = {}) => {
  const p = await page({ viewport, ...options });
  await p.goto(`${site.origin}/sudoku?room=${room}`);
  await p.fill("#sudokuName", name);
  await p.click("#sudokuJoin");
  await enterRoom(p);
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
  await p.click("#sudokuNew");
  await p.selectOption("#sudokuNewRules", "free");
  await p.click("#sudokuStartNew");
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

  // The right digit can be taken back with erase and undo; the cell then earns no points any more.
  await p.click(".sdk-mode[data-mode='digit']");
  await pick(p, cell);
  await p.click(`.sdk-key[data-digit='${right}']`);
  await p.waitForSelector(`[data-cell="${cell}"].claimed`);
  const points = () => p.evaluate(() => { const g = document.querySelector("sudoku-game"); return g.sudoku.round.scores().reduce((n, s) => n + s.correct, 0); });
  assert.equal(await points(), 1);
  await p.click("#sudokuErase");
  await p.waitForSelector(`[data-cell="${cell}"].empty`);
  await p.click(".sdk-undo");
  await p.waitForSelector(`[data-cell="${cell}"].claimed`);
  assert.equal((await p.textContent(`[data-cell="${cell}"] .sdk-digit`)).trim(), String(right));
  assert.equal(await points(), 0);
  await p.click(".sdk-undo");
  await p.waitForSelector(`[data-cell="${cell}"].empty`);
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
  await p.click("#sudokuLeave");
  await p.waitForSelector("#sudokuRoom");
  await p.goto(site.origin + "/");
  await p.goto(site.origin + "/sudoku");
  await p.waitForSelector("#sudokuRoom");
  assert.equal(await p.locator(".sdk-board").count(), 0);
  await p.context().close();
});

test("sudoku: several cells can be selected by dragging, Ctrl/Shift-click, the Multi switch or Shift+arrows, and input applies to all of them", { skip }, async () => {
  const p = await setup({ width: 390, height: 700 }, "SDKM");
  const selected = () => p.$$eval(".sdk-cell.selected", els => els.map(e => Number(e.dataset.cell)));
  const centre = async cell => { const b = await p.locator(`[data-cell="${cell}"]`).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const emptyIn = cells => p.evaluate(list => { const r = document.querySelector("sudoku-game").sudoku.round; return list.filter(c => r.value(c) === 0); }, cells);

  // Dragging over a row selects every cell on the way, touch-style (pointer events).
  const [x1, y1] = await centre(19), [x2, y2] = await centre(22);
  await p.mouse.move(x1, y1); await p.mouse.down(); await p.mouse.move(x2, y2, { steps: 20 }); await p.mouse.up();
  assert.deepEqual((await selected()).sort((a, b) => a - b), [19, 20, 21, 22]);
  const row = await emptyIn([19, 20, 21, 22]);

  // A note goes to all empty selected cells, pressing it again removes it from all of them.
  await p.click(".sdk-mode[data-mode='corner']");
  await p.click(".sdk-key[data-digit='6']");
  assert.equal(await p.locator(".sdk-corner").count(), row.length);
  await p.click(".sdk-key[data-digit='6']");
  assert.equal(await p.locator(".sdk-corner").count(), 0);
  await p.click(".sdk-key[data-digit='6']");
  assert.equal(await p.locator(".sdk-corner").count(), row.length);
  // A single undo step takes it back from every cell.
  await p.click(".sdk-undo");
  assert.equal(await p.locator(".sdk-corner").count(), 0);
  await p.click(".sdk-redo");
  assert.equal(await p.locator(".sdk-corner").count(), row.length);

  // Colors too: one press, several cells, one undo.
  await p.click(".sdk-mode[data-mode='colour']");
  await p.click(".sdk-swatch[data-colour='3']");
  assert.equal(await p.locator(".sdk-colour").count(), 4);
  await p.click(".sdk-undo");
  assert.equal(await p.locator(".sdk-colour").count(), 0);

  // Ctrl-click and Shift-click add and remove single cells; a plain click starts over.
  await p.click('[data-cell="40"]', { modifiers: ["Control"] });
  assert.equal((await selected()).length, 5);
  await p.click('[data-cell="40"]', { modifiers: ["Control"] });
  assert.equal((await selected()).length, 4);
  await p.click('[data-cell="60"]', { modifiers: ["Shift"] });
  assert.ok((await selected()).includes(60));
  await p.click('[data-cell="3"]');
  assert.deepEqual(await selected(), [3]);

  // The Multi switch makes plain taps add and remove cells (no keyboard needed on a phone).
  await p.click("#sudokuMulti");
  await p.click('[data-cell="5"]'); await p.click('[data-cell="50"]');
  assert.deepEqual((await selected()).sort((a, b) => a - b), [3, 5, 50]);
  await p.click('[data-cell="5"]');
  assert.deepEqual((await selected()).sort((a, b) => a - b), [3, 50]);
  assert.equal(await p.getAttribute("#sudokuMulti", "aria-pressed"), "true");
  await p.click("#sudokuMulti");
  await p.click('[data-cell="30"]');
  assert.deepEqual(await selected(), [30]);

  // Shift+arrows extend the selection.
  await p.keyboard.press("Shift+ArrowRight"); await p.keyboard.press("Shift+ArrowRight"); await p.keyboard.press("Shift+ArrowDown");
  assert.deepEqual((await selected()).sort((a, b) => a - b), [30, 31, 32, 41]);
  await p.keyboard.press("ArrowLeft");
  assert.deepEqual(await selected(), [40]);
  await p.context().close();
});

test("sudoku: a digit goes into every selected cell in free entry and one undo takes it out again", { skip }, async () => {
  const p = await setup({ width: 390, height: 700 }, "SDKD");
  p.on("dialog", d => d.accept());
  await p.click("#sudokuMenu");
  await p.click("#sudokuNew");
  await p.selectOption("#sudokuNewRules", "free");
  await p.click("#sudokuStartNew");
  await p.waitForSelector(".sdk-board[data-rules='free']");
  const pick2 = await p.evaluate(() => {
    const r = document.querySelector("sudoku-game").sudoku.round;
    const empty = []; for (let c = 0; c < 81 && empty.length < 2; c++) if (!r.value(c)) empty.push(c);
    const digit = [1, 2, 3, 4, 5, 6, 7, 8, 9].find(d => empty.every(c => d !== r.puzzle.solution[c]));
    return { empty, digit };
  });
  await p.click("#sudokuMulti");
  for (const c of pick2.empty) await p.click(`[data-cell="${c}"]`);
  await p.click(`.sdk-key[data-digit='${pick2.digit}']`);
  for (const c of pick2.empty) assert.equal((await p.textContent(`[data-cell="${c}"] .sdk-digit`)).trim(), String(pick2.digit));
  await p.click(".sdk-undo");
  for (const c of pick2.empty) await p.waitForSelector(`[data-cell="${c}"].empty`);
  await p.click(".sdk-redo");
  for (const c of pick2.empty) await p.waitForSelector(`[data-cell="${c}"] .sdk-digit`);
  await p.context().close();
});

test("sudoku: on a touch screen dragging a finger over cells selects them, and the pad keys follow the input mode", { skip }, async () => {
  const p = await setup({ width: 390, height: 700 }, "SDKT2", "Solo", { hasTouch: true, isMobile: true });
  const cdp = await p.context().newCDPSession(p);
  const centre = async cell => { const b = await p.locator(`[data-cell="${cell}"]`).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const selected = () => p.$$eval(".sdk-cell.selected", els => els.map(e => Number(e.dataset.cell)).sort((a, b) => a - b));
  const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });

  // A finger down on one cell and dragged along a diagonal path selects every cell it touches.
  const path = [10, 20, 30, 31, 32];
  const points = await Promise.all(path.map(centre));
  await touch("touchStart", [points[0]]);
  for (let i = 1; i < points.length; i++) {
    for (let step = 1; step <= 6; step++) {
      const a = points[i - 1], b = points[i];
      await touch("touchMove", [{ x: a.x + ((b.x - a.x) * step) / 6, y: a.y + ((b.y - a.y) * step) / 6 }]);
    }
  }
  await touch("touchEnd", []);
  assert.deepEqual(await selected(), path.slice().sort((a, b) => a - b));
  // The page did not scroll or zoom meanwhile.
  assert.equal(await p.evaluate(() => [scrollX, scrollY, visualViewport.scale].join()), "0,0,1");
  // A tap afterwards starts a new selection.
  await p.tap('[data-cell="44"]');
  assert.deepEqual(await selected(), [44]);

  // The pad keys change with the mode: big digit, corner position, centred small digit.
  const keyBox = async d => p.evaluate(digit => {
    const key = document.querySelector(`.sdk-key[data-digit="${digit}"]`), label = key.querySelector(".kl, :scope > :not(small)") ?? key;
    const k = key.getBoundingClientRect(), range = document.createRange();
    const node = key.querySelector(".kl") ?? key.firstChild; range.selectNodeContents(node);
    const r = range.getBoundingClientRect();
    return { size: parseFloat(getComputedStyle(key.querySelector(".kl") ?? key).fontSize), dx: (r.x + r.width / 2 - k.x) / k.width, dy: (r.y + r.height / 2 - k.y) / k.height, remaining: !!key.querySelector("small") };
  }, d);
  const big = await keyBox(5);
  assert.equal(big.remaining, true, "digit mode shows how many are left");
  await p.tap(".sdk-mode[data-mode='corner']");
  const corners = { 1: [0, 0], 3: [1, 0], 5: [0.5, 0.5], 7: [0, 1], 9: [1, 1] };
  for (const [d, [fx, fy]] of Object.entries(corners)) {
    const k = await keyBox(d);
    assert.ok(k.size < big.size * 0.8 && !k.remaining, `corner key ${d} is small`);
    assert.ok(Math.abs(k.dx - (fx === 0.5 ? 0.5 : fx ? 0.78 : 0.22)) < 0.14 && Math.abs(k.dy - (fy === 0.5 ? 0.5 : fy ? 0.78 : 0.22)) < 0.14, `corner key ${d} sits in its corner (${k.dx.toFixed(2)}, ${k.dy.toFixed(2)})`);
  }
  await p.tap(".sdk-mode[data-mode='centre']");
  for (const d of [1, 5, 9]) {
    const k = await keyBox(d);
    assert.ok(k.size < big.size * 0.8 && Math.abs(k.dx - 0.5) < 0.1 && Math.abs(k.dy - 0.5) < 0.1, `centre key ${d} is small and centred`);
  }
  await p.tap(".sdk-mode[data-mode='digit']");
  assert.ok((await keyBox(5)).size >= big.size * 0.99);
  await p.context().close();
});

test("sudoku: pressing beside the board and the controls, or Escape, deselects", { skip }, async () => {
  for (const viewport of [{ width: 390, height: 700 }, { width: 1100, height: 800 }]) {
    const p = await setup(viewport, "SDKX2");
    const selected = () => p.locator(".sdk-cell.selected").count();
    const { cell } = await emptyCellOf(p);
    await p.click(`[data-cell="${cell}"]`);
    assert.equal(await selected(), 1);
    // Controls keep the selection and work on it.
    await p.click(".sdk-mode[data-mode='corner']");
    await p.click(".sdk-key[data-digit='3']");
    await p.click("#sudokuMulti"); await p.click("#sudokuMulti");
    assert.equal(await selected(), 1, "controls do not deselect");
    // The header, and on wide screens the empty space beside the board.
    await p.click(".sdk-head .sdk-room");
    assert.equal(await selected(), 0, `${viewport.width}: header (the room code chip) deselects`);
    await p.click(`[data-cell="${cell}"]`);
    const stage = await p.locator(".sdk-stage").boundingBox(), board = await p.locator(".sdk-board").boundingBox();
    if (stage.x + stage.width - (board.x + board.width) > 20) {
      await p.mouse.click(board.x + board.width + 10, board.y + board.height / 2);
      assert.equal(await selected(), 0, "space beside the board deselects");
      await p.click(`[data-cell="${cell}"]`);
    }
    await p.keyboard.press("Escape");
    assert.equal(await selected(), 0, "Escape deselects");
    // Others no longer see a cursor either, and digits go nowhere without a selection.
    await p.click(".sdk-key[data-digit='4']");
    assert.equal(await p.locator(".sdk-corner").count(), 1, "nothing was added without a selection");
    await p.context().close();
  }
});

finish();
