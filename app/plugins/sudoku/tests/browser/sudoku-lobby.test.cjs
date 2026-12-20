// Multiplayer Sudoku lobby: open games, set-up options (6x6/9x9, start together or
// freely, one puzzle or a series of five), the ready check with its countdown, and series scoring.
// Browser test (run `npm run build` first, then `npm run test:browser`).
const browserSuite = require("../../../../tests/helpers/browser-suite.cjs");
const { test, assert, page, site, skip, finish } = browserSuite();

const open = async (name, options = {}) => {
  const p = await page({ viewport: { width: 1100, height: 800 }, ...options });
  await p.goto(`${site.origin}/sudoku`);
  await p.fill("#sudokuName", name);
  return p;
};
/** Fills the "set up a game" form and creates the game. */
const create = async (p, { size = 9, start = "free", series = 1, difficulty = "medium", rules = "check", race = false } = {}) => {
  if (race) await p.click('#sudokuPlay [data-value="race"]');
  await p.click(`#sudokuSize [data-value="${size}"]`);
  await p.click(`#sudokuStart [data-value="${start}"]`);
  if (!race) {
    await p.click(`#sudokuSeries [data-value="${series}"]`);
    await p.selectOption("#sudokuRules", rules);
  }
  await p.selectOption("#sudokuDifficulty", difficulty);
  await p.click("#sudokuCreate");
};
const round = p => p.getAttribute(".sdk-board", "data-round");
const solve = p => p.evaluate(() => {
  const game = document.querySelector("sudoku-game"), r = game.sudoku.round;
  for (let c = 0; c < r.cells; c++) if (!r.isLocked(c)) game.sudoku.fill(c, r.puzzle.solution[c]);
});
const listed = (p, text) => p.waitForSelector(`#sudokuGames .sdk-game:has-text("${text}")`, { timeout: 15000 });

test("sudoku lobby: games appear with their setup and joining opens them", { skip }, async () => {
  const host = await open("Hana");
  assert.equal(await host.locator("#sudokuNoGames").count(), 1, "an empty lobby says so");
  await create(host, { size: 6, series: 5, difficulty: "easy" });
  await host.waitForSelector(".sdk-board[data-size='6']");
  assert.equal(await host.locator(".sdk-cell").count(), 36);
  assert.deepEqual(await host.$$eval(".sdk-key", keys => keys.map(k => k.dataset.digit)), ["1", "2", "3", "4", "5", "6"], "a 6x6 pad has six digits");
  assert.equal((await host.textContent("#sudokuSeries")).trim(), "Puzzle 1/5");
  assert.equal(await host.locator(".sdk-cell.box-right").count() > 0, true);
  // Boxes are 2 rows by 3 columns: thick lines after column 3 and after rows 2 and 4.
  const edges = await host.$$eval(".sdk-cell", cells => cells.map((c, i) => [i % 6, Math.floor(i / 6), c.classList.contains("box-right"), c.classList.contains("box-bottom")]));
  assert.ok(edges.every(([col, row, right, bottom]) => right === (col === 2) && bottom === (row === 1 || row === 3)));

  const guest = await open("Gus");
  await listed(guest, "Hana's game");
  const row = guest.locator("#sudokuGames .sdk-game", { hasText: "Hana's game" });
  const text = await row.textContent();
  for (const part of ["6×6", "Series of 5", "Join anytime", "Easy", "Instant check", "1 player"]) assert.ok(text.includes(part), `${part} in "${text.replace(/\s+/g, " ").trim()}"`);

  // A second game with other options is listed next to it.
  const other = await open("Ivo");
  await create(other, { size: 9, series: 1 });
  await other.waitForSelector(".sdk-board[data-size='9']");
  await listed(guest, "Ivo's game");
  assert.equal(await guest.locator("#sudokuGames .sdk-game").count(), 2);

  await row.locator(".sdk-join").click();
  await guest.waitForSelector(".sdk-board[data-size='6']");
  assert.equal(await round(guest), await round(host), "the guest plays the host's puzzle");
  assert.equal((await guest.textContent("#sudokuSeries")).trim(), "Puzzle 1/5");
  await host.waitForSelector("#sudokuGames, .sdk-strip li:nth-child(2)");
  await host.waitForFunction(() => document.querySelectorAll(".sdk-strip li").length === 2);

  // A game disappears from the lobby when its last player leaves.
  await other.click("#sudokuMenu");
  await other.click("#sudokuLeave");
  await guest.click("#sudokuMenu");
  await guest.click("#sudokuLeave");
  await guest.waitForSelector("#sudokuGames");
  await guest.waitForFunction(() => document.querySelectorAll("#sudokuGames .sdk-game").length === 1);
  for (const p of [host, guest, other]) await p.context().close();
});

test("sudoku lobby: a game that starts together waits for everyone to be ready, counts down 5 seconds, and can be called off", { skip }, async () => {
  const host = await open("Hana");
  await create(host, { size: 6, start: "together", series: 1 });
  await host.waitForSelector("#sudokuWait");
  assert.equal(await host.locator(".sdk-board").count(), 0, "no puzzle before the start");
  const guest = await open("Gus");
  await listed(guest, "waiting for players");
  assert.match(await guest.textContent("#sudokuGames .sdk-game"), /Start together/);
  await guest.locator("#sudokuGames .sdk-join").click();
  for (const p of [host, guest]) {
    await p.waitForFunction(() => document.querySelectorAll("#sudokuWait [data-player]").length === 2);
    assert.equal(await p.locator("#sudokuWait [data-ready='yes']").count(), 0);
  }

  await host.click("#sudokuReady");
  await guest.waitForSelector("#sudokuWait [data-player='Hana'][data-ready='yes']");
  assert.equal(await guest.locator("#sudokuCountdown").count(), 0, "one ready player is not enough");
  await guest.click("#sudokuReady");
  for (const p of [host, guest]) await p.waitForSelector("#sudokuCountdown");
  const shown = Number(await host.textContent("#sudokuCountdown"));
  assert.ok(shown >= 4 && shown <= 5, `countdown starts at 5 (saw ${shown})`);

  // Stepping back during the countdown calls it off.
  await guest.click("#sudokuReady");
  for (const p of [host, guest]) await p.waitForSelector("#sudokuCountdown", { state: "detached" });
  assert.equal(await host.locator(".sdk-board").count(), 0);
  await guest.click("#sudokuReady");
  await host.waitForSelector("#sudokuCountdown");

  // Everybody starts together when it reaches zero.
  const began = Date.now();
  for (const p of [host, guest]) await p.waitForSelector(".sdk-board[data-size='6']", { timeout: 12000 });
  const waited = Date.now() - began;
  assert.ok(waited > 2000 && waited < 7500, `about the rest of 5 seconds (${waited} ms)`);
  assert.equal(await round(guest), await round(host));
  // A game in progress that started together is closed to newcomers in the lobby.
  const late = await open("Lia");
  await listed(late, "Hana's game");
  await late.waitForSelector("#sudokuGames .sdk-join:disabled");
  assert.equal((await late.textContent("#sudokuGames .sdk-join")).trim(), "Started");
  // Players can now fill cells, and the leader's puzzle is shared.
  const { cell, right } = await host.evaluate(() => { const r = document.querySelector("sudoku-game").sudoku.round; const c = r.puzzle.givens.findIndex((d, i) => !d && !r.value(i)); return { cell: c, right: r.puzzle.solution[c] }; });
  await host.click(`[data-cell="${cell}"]`);
  await host.click(`.sdk-key[data-digit="${right}"]`);
  await guest.waitForSelector(`[data-cell="${cell}"].claimed`);
  for (const p of [host, guest, late]) await p.context().close();
});

test("sudoku lobby: a series of five moves on by itself, scores add up, and a late joiner sees the earlier results", { skip }, async () => {
  const host = await open("Hana");
  await create(host, { size: 6, series: 5, difficulty: "easy" });
  await host.waitForSelector(".sdk-board[data-size='6']");
  const first = await round(host);
  const givens = await host.evaluate(() => document.querySelector("sudoku-game").sudoku.round.puzzle.givens.filter(Boolean).length);
  const perPuzzle = (36 - givens) * 10;
  const points = p => p.textContent('.sdk-strip [data-player="Hana"] .sdk-points').then(Number);

  await solve(host);
  await host.waitForSelector("#sudokuBanner:has-text('Puzzle 1 of 5 solved')");
  assert.equal(await points(host), perPuzzle);
  const began = Date.now();
  await host.waitForFunction(first => document.querySelector(".sdk-board")?.dataset.round !== first && !document.querySelector("#sudokuBanner"), first, { timeout: 12000 });
  const waited = Date.now() - began;
  assert.ok(waited > 3000 && waited < 7500, `5 seconds between puzzles (${waited} ms)`);
  assert.equal((await host.textContent("#sudokuSeries")).trim(), "Puzzle 2/5");
  assert.equal(await points(host), perPuzzle, "the total carries over");
  assert.equal(await host.locator(".sdk-cell.claimed").count(), 0, "a fresh grid");

  // A player who joins in the middle of the series gets the standing so far.
  const guest = await open("Gus");
  await listed(guest, "puzzle 2 of 5");
  await guest.locator("#sudokuGames .sdk-join").click();
  await guest.waitForSelector(".sdk-board[data-size='6']");
  await guest.waitForFunction(() => document.querySelector('.sdk-strip [data-player="Hana"] .sdk-points')?.textContent !== "0");
  assert.equal(await guest.textContent('.sdk-strip [data-player="Hana"] .sdk-points'), String(perPuzzle));
  assert.equal(await round(guest), await round(host));

  // Puzzles 2 to 4: solve, skip the wait (it is the same timer), and check the series moves along.
  for (let index = 2; index <= 4; index++) {
    await solve(host);
    await host.waitForSelector(`#sudokuBanner:has-text('Puzzle ${index} of 5 solved')`);
    await host.evaluate(() => { document.querySelector("sudoku-game").sudoku.endsAt = Date.now(); });
    await host.waitForSelector(`#sudokuSeries:has-text('Puzzle ${index + 1}/5')`);
    await guest.waitForSelector(`#sudokuSeries:has-text('Puzzle ${index + 1}/5')`, { timeout: 12000 });
  }
  assert.equal(await points(host), perPuzzle * 4, "four puzzles done, the fifth is still empty");
  // The last puzzle ends the series with a winner and the total of all five.
  await solve(host);
  await host.waitForSelector("#sudokuBanner:has-text('Series finished')");
  assert.match(await host.textContent("#sudokuBanner"), new RegExp(`Winner: Hana \\(${perPuzzle * 5} in total\\)`));
  assert.equal(await points(host), perPuzzle * 5);
  await guest.waitForSelector("#sudokuBanner:has-text('Series finished')", { timeout: 10000 });
  assert.equal(await guest.locator("#sudokuSeries").textContent().then(t => t.trim()), "Puzzle 5/5");
  for (const p of [host, guest]) await p.context().close();
});

test("sudoku lobby: every screen of a 6x6 series game fits a small phone without scrolling", { skip }, async () => {
  const p = await open("Solo", { viewport: { width: 360, height: 560 }, hasTouch: true, isMobile: true });
  await create(p, { size: 6, start: "together", series: 5 });
  await p.waitForSelector("#sudokuWait");
  const fits = () => p.evaluate(() => {
    const doc = document.scrollingElement;
    const box = s => document.querySelector(s)?.getBoundingClientRect();
    return { y: doc.scrollHeight > innerHeight, x: doc.scrollWidth > innerWidth, board: box(".sdk-board"), controls: box(".sdk-controls"), h: innerHeight, w: innerWidth };
  });
  let f = await fits();
  assert.equal(f.y || f.x, false, "the waiting room fits");
  assert.ok(await p.locator("#sudokuReady").isVisible());
  await p.click("#sudokuReady");
  await p.waitForSelector(".sdk-board[data-size='6']", { timeout: 12000 });
  f = await fits();
  assert.equal(f.y || f.x, false, "the board screen fits");
  assert.ok(f.controls.bottom <= f.h && f.board.right <= f.w && f.board.width >= 250, `board ${Math.round(f.board.width)}px wide`);
  // The nine-colour palette (three rows) fits as well, and the header is two lines at most.
  await p.tap(".sdk-mode[data-mode='colour']");
  assert.equal(await p.locator(".sdk-swatch").count(), 9);
  f = await fits();
  assert.equal(f.y || f.x, false, "the palette fits");
  assert.ok(f.board.bottom <= f.controls.top, "board above controls");
  const head = await p.locator(".sdk-head").boundingBox();
  assert.ok(head.height < 130, `header height ${head.height}`);
  await p.context().close();
});

test("sudoku lobby: an empty room does not guess a puzzle; the earlier game shows up when its player comes back", { skip }, async () => {
  const host = await open("Hana");
  await create(host, { size: 6, difficulty: "easy" });
  await host.waitForSelector(".sdk-board[data-size='6']");
  const code = new URL(host.url()).searchParams.get("room");
  const hostRound = await round(host);
  // Hana goes to the home page: nobody is in the room now.
  await host.goto(site.origin + "/");
  await host.waitForSelector(".tile");

  const guest = await page({ viewport: { width: 1100, height: 800 } });
  await guest.goto(`${site.origin}/sudoku?room=${code}`);
  await guest.fill("#sudokuName", "Ivo");
  await guest.click("#sudokuJoin");
  await guest.waitForSelector("#sudokuEmpty", { timeout: 15000 });
  assert.equal(await guest.locator(".sdk-board").count(), 0, "no 9x9 puzzle is made up for a room nobody is in");
  assert.match(await guest.textContent("#sudokuEmpty"), /Nobody is in room/);

  // Hana comes back (her browser resumes the room): the guest's screen shows her 6x6 puzzle.
  await host.goto(site.origin + "/sudoku");
  await guest.waitForSelector(".sdk-board[data-size='6']", { timeout: 15000 });
  assert.equal(await round(guest), hostRound, "the same puzzle");
  assert.equal(await guest.locator("#sudokuEmpty").count(), 0);
  for (const p of [host, guest]) await p.context().close();
});

test("sudoku lobby: in an empty room you can set up a game of your own", { skip }, async () => {
  const guest = await page({ viewport: { width: 1100, height: 800 } });
  await guest.goto(`${site.origin}/sudoku?room=NOBD`);
  await guest.fill("#sudokuName", "Ivo");
  await guest.click("#sudokuJoin");
  await guest.waitForSelector("#sudokuEmpty", { timeout: 15000 });
  await guest.click('#sudokuSize [data-value="6"]');
  await guest.click("#sudokuStartHere");
  await guest.waitForSelector(".sdk-board[data-size='6']");
  assert.equal(new URL(guest.url()).searchParams.get("room"), "NOBD");
  await guest.context().close();
});

test("sudoku lobby: points of every finished puzzle add up in a room, the banner names the winner of that puzzle", { skip }, async () => {
  const host = await open("Hana");
  host.on("dialog", d => d.accept());
  await create(host, { difficulty: "easy" });
  await host.waitForSelector(".sdk-board");
  const total = () => host.textContent('[data-player="Hana"] .sdk-points').then(Number);
  await solve(host);
  await host.waitForSelector("#sudokuBanner");
  const first = await total();
  assert.ok(first > 0);
  assert.match(await host.textContent("#sudokuBanner"), new RegExp(`Winner: Hana \\(${first}\\)`));

  // "New puzzle": the strip counts on from the total while the new puzzle is played (it used to stay on the old figure).
  // A solved puzzle shows the room's scores in place of the controls, with settings and Start.
  await host.waitForSelector("#sudokuDone");
  assert.equal(await host.locator(".sdk-controls").count(), 0);
  assert.equal(Number(await host.textContent('[data-done-player="Hana"] .sdk-total')), first);
  assert.equal(await host.locator("#sudokuDone select, #sudokuDone #sudokuNewSize").count(), 0, "no form here, just Start");
  await host.click("#sudokuStartPuzzle");
  await host.waitForFunction(() => !document.querySelector("#sudokuBanner"));
  assert.equal(await host.locator("#sudokuDone").count(), 0);
  assert.equal(await total(), first, "nothing played yet in the new puzzle");
  await host.evaluate(() => {
    const game = document.querySelector("sudoku-game"), r = game.sudoku.round;
    const cell = [...Array(r.cells).keys()].find(c => !r.isLocked(c));
    game.sudoku.fill(cell, r.puzzle.solution[cell]);
  });
  await host.waitForFunction(expected => Number(document.querySelector('[data-player="Hana"] .sdk-points').textContent) === expected, first + 10);

  // Solved: the banner shows the score of this puzzle, the strip the total of both.
  await solve(host);
  await host.waitForSelector("#sudokuBanner");
  const second = await total();
  assert.ok(second > first + 10, "the total grew with the second puzzle");
  const puzzle2 = second - first;
  assert.match(await host.textContent("#sudokuBanner"), new RegExp(`Winner: Hana \\(${puzzle2}\\)`));
  await host.context().close();
});

test("sudoku lobby: New game in a room offers the whole set-up again and replaces the game for everyone", { skip }, async () => {
  const host = await open("Hana");
  host.on("dialog", d => d.accept());
  await create(host, { size: 9, difficulty: "easy" });
  await host.waitForSelector(".sdk-board[data-size='9']");
  const code = new URL(host.url()).searchParams.get("room");
  const guest = await page({ viewport: { width: 1100, height: 800 } });
  guest.on("dialog", d => d.accept());
  await guest.goto(`${site.origin}/sudoku?room=${code}`);
  await guest.fill("#sudokuName", "Ivo");
  await guest.click("#sudokuJoin");
  await guest.waitForSelector(".sdk-board[data-size='9']", { timeout: 15000 });

  // The form shows the current set-up and has everything the lobby has.
  await host.click("#sudokuMenu");
  await host.click("#sudokuNew");
  await host.waitForSelector("#sudokuNewGame");
  assert.equal(await host.locator("#sudokuNewGame .sdk-board").count(), 0);
  assert.equal(await host.getAttribute('#sudokuNewSize [data-value="9"]', "aria-pressed"), "true", "starts from the current set-up");
  await host.click('#sudokuNewSize [data-value="6"]');
  await host.click('#sudokuNewStart [data-value="together"]');
  await host.click('#sudokuNewSeries [data-value="5"]');
  await host.click("#sudokuStartNew");

  // Everybody is in the waiting room of a 6x6 series that starts together.
  for (const p of [host, guest]) {
    await p.waitForSelector("#sudokuWait", { timeout: 15000 });
    assert.match(await p.textContent(".sdk-chips"), /6×6.*Series of 5/);
  }
  assert.equal(await guest.locator('[data-player="Hana"][data-ready="no"]').count(), 1);
  await host.click("#sudokuReady");
  await guest.click("#sudokuReady");
  for (const p of [host, guest]) await p.waitForSelector(".sdk-board[data-size='6']", { timeout: 20000 });
  assert.equal(await round(host), await round(guest), "the same puzzle");
  assert.equal((await guest.textContent("#sudokuSeries")).trim(), "Puzzle 1/5");

  // Cancel leaves the game as it is.
  await guest.click("#sudokuMenu");
  await guest.click("#sudokuNew");
  await guest.click("#sudokuCancelNew");
  await guest.waitForSelector(".sdk-board[data-size='6']");
  for (const p of [host, guest]) await p.context().close();
});

test("sudoku lobby: the settings icon of a solved puzzle changes the next round, Start puzzle plays it", { skip }, async () => {
  const host = await open("Hana");
  await create(host, { size: 9, difficulty: "easy" });
  await host.waitForSelector(".sdk-board[data-size='9']");
  await solve(host);
  await host.waitForSelector("#sudokuDone");
  await host.click("#sudokuSettings");
  await host.waitForSelector("#sudokuNewGame");
  assert.equal(await host.getAttribute('#sudokuNewSize [data-value="9"]', "aria-pressed"), "true", "the current settings");
  await host.click('#sudokuNewSize [data-value="6"]');
  await host.click("#sudokuStartNew");
  await host.waitForSelector(".sdk-board[data-size='6']");
  assert.equal(await host.locator("#sudokuDone").count(), 0);
  await host.context().close();
});

test("sudoku lobby: Reset scores and a new game from zero start the room's points over", { skip }, async () => {
  const host = await open("Hana");
  await create(host, { size: 9, difficulty: "easy" });
  await host.waitForSelector(".sdk-board[data-size='9']");
  const total = () => host.evaluate(() => Math.max(0, ...document.querySelector("sudoku-game").sudoku.standings().values()));
  host.on("dialog", d => d.accept());
  await solve(host);
  await host.waitForSelector("#sudokuDone");
  const first = await total();
  assert.ok(first > 0);
  // Start another puzzle with the same settings: the room's total keeps growing.
  await host.click("#sudokuStartPuzzle");
  await host.waitForSelector("#sudokuDone", { state: "detached" });
  await solve(host);
  await host.waitForSelector("#sudokuDone");
  assert.equal(await total(), 2 * first, "two puzzles add up");
  // Reset: everything counts from zero, from the solved screen.
  await host.click("#sudokuDoneReset");
  assert.equal(await total(), 0);
  await host.waitForFunction(() => document.querySelector("#sudokuDone .sdk-total")?.textContent.trim() === "0");
  // A new game from the settings, with and without the box: without it the points stay.
  await host.click("#sudokuStartPuzzle");
  await host.waitForSelector("#sudokuDone", { state: "detached" });
  await solve(host);
  await host.waitForSelector("#sudokuDone");
  assert.equal(await total(), first, "only the puzzle after the reset");
  await host.click("#sudokuSettings");
  await host.click("#sudokuNewZero");
  await host.click("#sudokuStartNew");
  await host.waitForSelector("#sudokuDone", { state: "detached" });
  assert.equal(await total(), 0, "a new game from zero");
  // Reset from the menu while playing: finished puzzles stop counting, the puzzle in play keeps its points.
  await solve(host);
  await host.waitForSelector("#sudokuDone");
  await host.click("#sudokuStartPuzzle");
  await host.waitForSelector("#sudokuDone", { state: "detached" });
  await host.click("#sudokuMenu");
  await host.click("#sudokuResetScores");
  assert.equal(await total(), 0);
  await host.context().close();
});

test("sudoku lobby: a race gives everybody their own board, times with mistakes, and hiscores", { skip }, async () => {
  const host = await open("Hana");
  await create(host, { size: 6, difficulty: "easy", race: true });
  await host.waitForSelector(".sdk-board[data-size='6']");
  assert.equal(await host.locator("#sudokuSeries").count(), 0, "a race is a single puzzle");

  const guest = await open("Gus");
  await listed(guest, "Hana's game");
  assert.ok((await guest.locator("#sudokuGames .sdk-game", { hasText: "Hana's game" }).textContent()).includes("Race"));
  await guest.locator("#sudokuGames .sdk-game", { hasText: "Hana's game" }).locator(".sdk-join").click();
  await guest.waitForSelector(".sdk-board[data-size='6']");
  assert.equal(await round(guest), await round(host), "the same puzzle");
  for (const p of [host, guest]) await p.waitForFunction(() => document.querySelectorAll(".sdk-strip li").length === 2);

  // Digits are not shared: the board of one player stays empty for the other.
  await host.evaluate(() => {
    const game = document.querySelector("sudoku-game"), r = game.sudoku.round;
    const cell = [...Array(r.cells).keys()].find(c => !r.isLocked(c));
    game.sudoku.fill(cell, r.puzzle.solution[cell]);
    window.__cell = cell;
  });
  const cell = await host.evaluate(() => window.__cell);
  assert.ok((await host.textContent(`.sdk-cell[data-cell="${cell}"]`)).trim().length > 0);
  await guest.waitForTimeout(600);
  assert.equal((await guest.textContent(`.sdk-cell[data-cell="${cell}"]`)).trim(), "", "nothing of the other board is shown");

  // The host finishes with no mistakes; the guest sees that, and is still playing.
  await solve(host);
  await host.waitForSelector("#sudokuDone");
  await guest.waitForFunction(() => document.querySelector('.sdk-strip li[data-player="Hana"] .sdk-points')?.textContent.includes(":"));
  assert.equal(await guest.locator("#sudokuDone").count(), 0, "the guest still plays");
  // The guest makes a mistake, then finishes: it costs 30 seconds.
  await guest.evaluate(() => {
    const game = document.querySelector("sudoku-game"), r = game.sudoku.round;
    const cell = [...Array(r.cells).keys()].find(c => !r.isLocked(c));
    game.sudoku.fill(cell, (r.puzzle.solution[cell] % r.size) + 1);
  });
  await solve(guest);
  await guest.waitForSelector("#sudokuDone");
  for (const p of [host, guest]) {
    await p.waitForFunction(() => document.querySelectorAll("#sudokuRaceResults li .sdk-total").length === 2);
    assert.deepEqual(await p.$$eval("#sudokuRaceResults li", rows => rows.map(r => r.dataset.donePlayer)), ["Hana", "Gus"], "ranked on time plus penalty");
    assert.ok((await p.textContent("#sudokuRaceResults li:nth-child(2)")).includes("1 ✗"), "the mistake is shown");
  }
  // The menu lists this puzzle and the hiscores seen by this browser, the lobby too.
  await guest.click("#sudokuMenu");
  await guest.waitForFunction(() => document.querySelectorAll("#sudokuHiscores li").length === 2);
  assert.equal(await guest.locator("#sudokuResetScores").count(), 0, "no points to reset in a race");
  await guest.click("#sudokuLeave");
  await guest.waitForSelector('.sdk-hiscore-cat[data-category="6/easy"]');
  assert.equal(await guest.locator('.sdk-hiscore-cat[data-category="6/easy"] li').count(), 2);
  for (const p of [host, guest]) await p.context().close();
});

finish();
