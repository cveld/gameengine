// Races: a fixed set of puzzles played alone against the clock, the best times on the server (replaced
// here by an in-memory stand-in), and switching between the shared board and a race in a room.
// Browser test (run `npm run build` first, then `npm run test:browser`).
const browserSuite = require("../../../../tests/helpers/browser-suite.cjs");
const { test, assert, page, site, skip, finish } = browserSuite();

const API = "https://func-gameengine-highscores.azurewebsites.net/api/racetimes";
/** puzzle -> player id -> { name, ms, mistakes, score } */
const server = new Map();
const posts = [];
const PENALTY = 30000;
/** Makes the server slow to take a result (a cold start), in ms. */
let postDelay = 0;
const ranked = puzzle => [...(server.get(puzzle) ?? new Map()).entries()].map(([id, e]) => ({ id, ...e })).sort((a, b) => a.score - b.score || a.ms - b.ms);
const view = (e, player) => ({ name: e.name, ms: e.ms, mistakes: e.mistakes, score: e.score, ...(e.id === player ? { mine: true } : {}) });
const board = (puzzle, player, players) => {
  const rows = ranked(puzzle), at = rows.findIndex(r => r.id === player);
  const members = players && rows.filter(r => players.includes(r.id)), roomAt = members ? members.findIndex(r => r.id === player) : -1;
  return {
    puzzle, count: rows.length, rows: rows.slice(0, 20).map(r => view(r, player)), ...(at >= 0 ? { rank: at + 1 } : {}),
    ...(members ? { room: { count: members.length, rows: members.map(r => view(r, player)), ...(roomAt >= 0 ? { rank: roomAt + 1 } : {}) } } : {})
  };
};
/** Answers the race times calls of one page from `server`. */
const mockApi = p => p.route(`${API}**`, async route => {
  const req = route.request(), url = new URL(req.url());
  const headers = { "access-control-allow-origin": "*", "content-type": "application/json" };
  if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
  const player = url.searchParams.get("player");
  if (req.method() === "GET" && url.searchParams.get("puzzle")) return route.fulfill({ headers, body: JSON.stringify(board(url.searchParams.get("puzzle"), player, url.searchParams.get("players")?.split(","))) });
  if (req.method() === "GET") {
    const category = url.searchParams.get("category");
    const numbers = Array.from({ length: 12 }, (_, i) => {
      const id = `${category}-${String(i + 1).padStart(2, "0")}`, rows = ranked(id), own = rows.find(r => r.id === player);
      return { number: i + 1, count: rows.length, ...(rows[0] ? { best: view(rows[0], player) } : {}), ...(own ? { own: view(own, player) } : {}) };
    });
    return route.fulfill({ headers, body: JSON.stringify({ category, numbers }) });
  }
  const body = JSON.parse(req.postData());
  posts.push(body);
  if (postDelay) await new Promise(r => setTimeout(r, postDelay));
  const rows = server.get(body.puzzle) ?? new Map();
  server.set(body.puzzle, rows);
  const score = body.ms + body.mistakes * PENALTY, old = rows.get(body.playerId);
  const improved = !old || score < old.score;
  if (improved) rows.set(body.playerId, { name: body.name, ms: body.ms, mistakes: body.mistakes, score });
  return route.fulfill({ status: improved ? 201 : 200, headers, body: JSON.stringify({ improved, ...board(body.puzzle, body.playerId) }) });
});

const open = async (name, options = {}) => {
  const p = await page({ viewport: { width: 1100, height: 800 }, ...options });
  await mockApi(p);
  await p.goto(`${site.origin}/sudoku`);
  await p.fill("#sudokuName", name);
  return p;
};
const solve = p => p.evaluate(() => {
  const game = document.querySelector("sudoku-game"), r = game.sudoku.round;
  for (let c = 0; c < r.cells; c++) if (!r.isLocked(c)) game.sudoku.fill(c, r.puzzle.solution[c]);
});
const mistake = p => p.evaluate(() => {
  const game = document.querySelector("sudoku-game"), r = game.sudoku.round;
  const cell = [...Array(r.cells).keys()].find(c => !r.isLocked(c));
  game.sudoku.fill(cell, (r.puzzle.solution[cell] % r.size) + 1);
});
const pick = async (p, size, difficulty, number) => {
  await p.click(`#sudokuSetSize [data-value="${size}"]`);
  await p.click(`#sudokuSetDifficulty [data-value="${difficulty}"]`);
  await p.click(`.sdk-puzzle[data-number="${number}"]`);
  await p.waitForSelector(`.sdk-board[data-size='${size}']`);
};
/** Creates a room and a game in it (a 9x9 one), and waits for the board. */
const newRoom = async p => {
  await p.click("#sudokuCreate");
  await p.click("#sudokuTogether");
  await p.click("#sudokuStartHere");
};
const digits = p => p.$$eval(".sdk-cell .sdk-digit", cells => cells.map(c => c.textContent).join(""));

test("sudoku race: pick a puzzle, play against the clock, the time goes to the server, and again", { skip }, async () => {
  const ann = await open("Ann");
  await ann.click("#sudokuRaceOpen");
  await ann.waitForSelector("#sudokuPicker");
  assert.equal(await ann.locator(".sdk-puzzle").count(), 12, "a set has twelve puzzles");
  await pick(ann, 6, "easy", 3);
  assert.ok((await ann.textContent("#sudokuRaceChip")).includes("6×6 Easy #3"));
  assert.equal(await ann.locator(".sdk-controls").count(), 1);
  await ann.waitForFunction(() => /^0:0[1-9]/.test(document.querySelector("#sudokuClock").textContent.trim()), null, { timeout: 5000 });

  // A reload goes on with the same puzzle and the same digits.
  await ann.evaluate(() => {
    const game = document.querySelector("sudoku-game"), r = game.sudoku.round;
    const cell = [...Array(r.cells).keys()].find(c => !r.isLocked(c));
    game.sudoku.fill(cell, r.puzzle.solution[cell]);
  });
  const before = await digits(ann);
  await ann.reload();
  await ann.waitForSelector(".sdk-board[data-size='6']");
  assert.equal(await digits(ann), before);
  assert.ok((await ann.textContent("#sudokuRaceChip")).includes("#3"));

  // One mistake costs 30 seconds; finishing sends the time.
  await mistake(ann);
  await solve(ann);
  await ann.waitForSelector("#sudokuDone");
  await ann.waitForSelector("#sudokuRaceBoard li.mine");
  assert.equal(posts.length, 1);
  assert.deepEqual([posts[0].puzzle, posts[0].name, posts[0].mistakes], ["6-easy-03", "Ann", 1]);
  assert.ok((await ann.textContent("#sudokuResult")).includes("1 × 30 s"));
  assert.ok((await ann.textContent("#sudokuRank")).includes("number 1 of 1"));
  assert.ok((await ann.textContent("#sudokuBanner")).includes("Solved"));
  const givens = p => p.evaluate(() => document.querySelector("sudoku-game").sudoku.round.puzzle.givens.join(""));
  const annGivens = await givens(ann);

  // A second player races the same puzzle, without a mistake, and is ahead of Ann's time with a mistake.
  const gus = await open("Gus");
  await gus.click("#sudokuRaceOpen");
  await gus.click('#sudokuSetSize [data-value="6"]');
  await gus.click('#sudokuSetDifficulty [data-value="easy"]');
  await gus.waitForFunction(() => document.querySelector('.sdk-puzzle[data-number="3"] small')?.textContent.includes("Ann"));
  await gus.click('.sdk-puzzle[data-number="3"]');
  await gus.waitForSelector(".sdk-board[data-size='6']");
  assert.equal(await givens(gus), annGivens, "the same puzzle for everybody");
  await solve(gus);
  await gus.waitForSelector("#sudokuRank");
  assert.ok((await gus.textContent("#sudokuRank")).includes("number 1 of 2"), "ranked on time plus mistakes");
  assert.equal(await gus.locator("#sudokuRaceBoard li").count(), 2);

  // Ann plays it again, without a mistake this time: her better time replaces the old one, still one time per player.
  await ann.click("#sudokuRaceRetry");
  await ann.waitForSelector(".sdk-controls");
  assert.equal(await givens(ann), annGivens, "the same puzzle again");
  await solve(ann);
  await ann.waitForSelector("#sudokuRank");
  assert.equal(posts.length, 3);
  assert.equal(server.get("6-easy-03").size, 2, "one time per player and puzzle");
  assert.equal(posts[2].mistakes, 0);

  // The best times of a puzzle can be looked at without playing it.
  await gus.click("#sudokuRacePick");
  await gus.waitForSelector("#sudokuPicker");
  await gus.click('[data-board="3"]');
  await gus.waitForFunction(() => document.querySelectorAll("#sudokuBoardList li").length === 2);
  await gus.click("#sudokuBoardClose");
  await gus.waitForSelector("#sudokuPuzzles");
  await gus.click("#sudokuPickBack");
  await gus.waitForSelector("#sudokuRaceOpen");
  for (const p of [ann, gus]) await p.context().close();
});

test("sudoku race: in a room one player races while the others play the shared board", { skip }, async () => {
  const host = await open("Hana");
  await newRoom(host);
  await host.waitForSelector(".sdk-board[data-size='9']");
  const guest = await open("Gus");
  await guest.waitForSelector("#sudokuGames .sdk-join:not([disabled])", { timeout: 15000 });
  await guest.click("#sudokuGames .sdk-join");
  await guest.click("#sudokuTogether");
  await guest.waitForSelector(".sdk-board[data-size='9']");
  for (const p of [host, guest]) await p.waitForFunction(() => document.querySelectorAll(".sdk-strip li[data-player]").length === 2);
  const coop = await host.getAttribute(".sdk-board", "data-round");

  await host.click("#sudokuMenu");
  await host.click("#sudokuRace");
  await host.waitForSelector("#sudokuPicker");
  await guest.waitForSelector('.sdk-strip li[data-player="Hana"] .sdk-racing');
  await pick(host, 6, "medium", 1);
  assert.equal(await guest.getAttribute(".sdk-board", "data-round"), coop, "the others stay on the shared board");

  // The others go on playing meanwhile.
  await guest.evaluate(() => {
    const game = document.querySelector("sudoku-game"), r = game.sudoku.round;
    const cell = [...Array(r.cells).keys()].find(c => !r.isLocked(c));
    game.sudoku.fill(cell, r.puzzle.solution[cell]);
  });
  await guest.waitForTimeout(300);

  // Back to the shared board: the same puzzle, with what the others filled in, and the flag is gone.
  await host.click("#sudokuMenu");
  await host.click("#sudokuBackToRoom");
  await host.waitForSelector("#sudokuRoomHome");
  await host.click("#sudokuTogether");
  await host.waitForSelector(".sdk-board[data-size='9']");
  assert.equal(await host.getAttribute(".sdk-board", "data-round"), coop);
  assert.equal(await digits(host), await digits(guest), "the shared board went on");
  await guest.waitForFunction(() => !document.querySelector(".sdk-racing"));
  // And the race is still there, with its clock running.
  await host.click("#sudokuMenu");
  await host.click("#sudokuRace");
  await host.waitForSelector(".sdk-board[data-size='6']");
  assert.ok((await host.textContent("#sudokuRaceChip")).includes("#1"));
  for (const p of [host, guest]) await p.context().close();
});

test("sudoku race: a shared link opens straight into that puzzle, and the puzzle can be shared", { skip }, async () => {
  const link = "6-medium-07";
  // Without a name the invitation waits for one.
  const ann = await page({ viewport: { width: 400, height: 800 } });
  await mockApi(ann);
  await ann.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await ann.goto(`${site.origin}/sudoku?race=${link}`);
  await ann.waitForSelector("#sudokuInvite");
  assert.ok((await ann.textContent("#sudokuInvite")).includes("6×6 Medium #7"));
  assert.equal(await ann.isDisabled("#sudokuInviteStart"), true, "a name is needed");
  await ann.fill("#sudokuName", "Ann");
  await ann.click("#sudokuInviteStart");
  await ann.waitForSelector(".sdk-board[data-size='6']");
  assert.ok((await ann.textContent("#sudokuRaceChip")).includes("Medium #7"));
  assert.ok(!new URL(ann.url()).searchParams.has("race"), "the link is taken out of the address");

  // The menu shares a link to this puzzle.
  await ann.click("#sudokuMenu");
  await ann.click("#sudokuRaceShare");
  await ann.waitForFunction(() => document.querySelector("#sudokuRaceShare")?.textContent.includes("copied"));
  const copied = await ann.evaluate(() => navigator.clipboard.readText());
  assert.equal(new URL(copied).searchParams.get("race"), link);
  assert.equal(new URL(copied).pathname, "/sudoku");
  await ann.click("button[aria-label='Close']");

  // Somebody who has played here before (so the name is known) goes straight to the puzzle.
  const before = await ann.getAttribute(".sdk-board", "data-round");
  await ann.goto(`${site.origin}/sudoku?race=${link}`);
  await ann.waitForSelector(".sdk-board[data-size='6']");
  assert.equal(await ann.getAttribute(".sdk-board", "data-round"), before, "the puzzle in progress goes on");
  assert.equal(await ann.locator("#sudokuInvite").count(), 0);
  // The best times of a puzzle can be shared too.
  ann.once("dialog", d => d.accept());
  await ann.click("#sudokuMenu");
  await ann.click("#sudokuRacePickMenu");
  await ann.waitForSelector("#sudokuPicker");
  await ann.click('[data-board="2"]');
  await ann.click("#sudokuBoardShare");
  await ann.waitForFunction(() => document.querySelector("#sudokuBoardShare")?.textContent.includes("copied"));
  assert.equal(new URL(await ann.evaluate(() => navigator.clipboard.readText())).searchParams.get("race"), "6-medium-02");
  await ann.context().close();
});

test("sudoku race: in a room the times of the room's players are ranked among themselves", { skip }, async () => {
  // Somebody outside the room has a very fast time on this puzzle.
  server.set("6-easy-05", new Map([["zzzzzzzz-0000", { name: "Zed", ms: 0, mistakes: 0, score: 0 }]]));
  const host = await open("Hana");
  await newRoom(host);
  await host.waitForSelector(".sdk-board[data-size='9']");
  const guest = await open("Gus");
  await guest.waitForSelector("#sudokuGames .sdk-join:not([disabled])", { timeout: 15000 });
  await guest.click("#sudokuGames .sdk-join");
  await guest.click("#sudokuTogether");
  await guest.waitForSelector(".sdk-board[data-size='9']");
  // A third player stays on the shared board and sees the others race.
  const watcher = await open("Cy");
  await watcher.waitForSelector("#sudokuGames .sdk-join:not([disabled])", { timeout: 15000 });
  await watcher.click("#sudokuGames .sdk-join");
  await watcher.click("#sudokuTogether");
  await watcher.waitForSelector(".sdk-board[data-size='9']");
  for (const p of [host, guest, watcher]) await p.waitForFunction(() => document.querySelectorAll(".sdk-strip li[data-player]").length === 3);

  for (const p of [host, guest]) {
    await p.click("#sudokuMenu");
    await p.click("#sudokuRace");
    await p.waitForSelector("#sudokuPicker");
    await pick(p, 6, "easy", 5);
  }
  // The others in the room see who races which puzzle.
  await watcher.waitForFunction(() => document.querySelector('.sdk-strip li[data-player="Gus"] .sdk-racing')?.textContent.includes("#5"));
  assert.ok((await watcher.getAttribute('.sdk-strip li[data-player="Gus"] .sdk-racing', "title")).includes("6×6 Easy #5"));

  // Somebody who races too sees how the others are doing: how far they are, and their time once they are done.
  await host.waitForFunction(() => document.querySelector('.sdk-strip li.sdk-other[data-player="Gus"]')?.dataset.state === "racing");
  assert.equal(await watcher.locator(".sdk-strip li.sdk-other").count(), 0, "the shared board has its own strip");
  await guest.evaluate(() => {
    const game = document.querySelector("sudoku-game"), r = game.sudoku.round;
    const cell = [...Array(r.cells).keys()].find(c => !r.isLocked(c));
    game.sudoku.fill(cell, r.puzzle.solution[cell]);
  });
  await host.waitForFunction(() => /\d+%/.test(document.querySelector('.sdk-strip li.sdk-other[data-player="Gus"]')?.textContent ?? ""));
  assert.equal(await host.locator('.sdk-strip li.sdk-other[data-player="Cy"]').getAttribute("data-state"), "board", "Cy stays on the shared board");
  await solve(host);
  await host.waitForSelector("#sudokuRoomRank");
  assert.ok((await host.textContent("#sudokuRoomRank")).includes("number 1 of 1 in the room"));
  const overall = await host.textContent("#sudokuRank");
  assert.ok(overall.includes("number 2 of 2 overall"), `Zed is ahead overall: ${overall}`);
  assert.equal(await host.locator("#sudokuRaceBoard li").count(), 1, "the list is the room's");

  await guest.waitForTimeout(1200);
  await solve(guest);
  await host.waitForFunction(() => document.querySelector('.sdk-strip li.sdk-other[data-player="Gus"]')?.dataset.state === "done");
  assert.match(await host.textContent('.sdk-strip li.sdk-other[data-player="Gus"]'), /\d+:\d\d/, "their time");
  await guest.waitForSelector("#sudokuRoomRank");
  assert.ok((await guest.textContent("#sudokuRoomRank")).includes("number 2 of 2 in the room"));
  assert.ok((await guest.textContent("#sudokuRank")).includes("number 3 of 3 overall"));
  await guest.click("#sudokuMenu");
  await guest.waitForFunction(() => document.querySelectorAll("#sudokuRaceRoomMenu li").length === 2);
  assert.deepEqual(await guest.$$eval("#sudokuRaceRoomMenu li .sdk-name", n => n.map(x => x.textContent.trim())), ["Hana", "Gus (you)"]);
  assert.equal(await guest.locator("#sudokuRaceBoardMenu li").count(), 3, "and everybody below it");
  for (const p of [host, guest, watcher]) await p.context().close();
});

test("sudoku race: a shared link can bring the invited player into the room as well", { skip }, async () => {
  const host = await open("Hana");
  await host.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await newRoom(host);
  await host.waitForSelector(".sdk-board[data-size='9']");
  const code = new URL(host.url()).searchParams.get("room");
  assert.ok(code);
  // In a room the share button offers to take the room along (on by default) and the link follows the choice.
  await host.click("#sudokuMenu");
  await host.click("#sudokuRace");
  await pick(host, 6, "easy", 4);
  await host.click("#sudokuMenu");
  assert.equal(await host.isChecked("#sudokuShareRoom"), true);
  await host.click("#sudokuRaceShare");
  await host.waitForFunction(() => document.querySelector("#sudokuRaceShare")?.textContent.includes("copied"));
  const withRoom = new URL(await host.evaluate(() => navigator.clipboard.readText()));
  assert.deepEqual([withRoom.searchParams.get("race"), withRoom.searchParams.get("room")], ["6-easy-04", code]);
  await host.uncheck("#sudokuShareRoom");
  await host.waitForFunction(() => document.querySelector("#sudokuRaceShare")?.textContent.includes("Share"));
  await host.click("#sudokuRaceShare");
  await host.waitForFunction(() => document.querySelector("#sudokuRaceShare")?.textContent.includes("copied"));
  const without = new URL(await host.evaluate(() => navigator.clipboard.readText()));
  assert.equal(without.searchParams.get("room"), null, "the room is optional");
  await host.click("button[aria-label='Close']");

  // The guest opens the link with the room: asked for a name, then in the room and racing the puzzle.
  const guest = await page({ viewport: { width: 400, height: 800 } });
  await mockApi(guest);
  await guest.goto(`${site.origin}/sudoku?race=6-easy-04&room=${code}`);
  await guest.waitForSelector("#sudokuInvite");
  assert.ok((await guest.textContent("#sudokuInvite")).includes(code));
  await guest.fill("#sudokuName", "Gus");
  await guest.click("#sudokuInviteStart");
  await guest.waitForSelector(".sdk-board[data-size='6']");
  assert.ok((await guest.textContent("#sudokuRaceChip")).includes("Easy #4"));
  assert.equal(new URL(guest.url()).searchParams.get("room"), code, "the room is in the address");
  assert.equal(new URL(guest.url()).searchParams.get("race"), null);
  await host.click("#sudokuMenu");
  await host.click("#sudokuBackToRoom");
  await host.waitForSelector("#sudokuRoomHome");
  await host.click("#sudokuTogether");
  await host.waitForSelector(".sdk-board[data-size='9']");
  await host.waitForFunction(() => document.querySelector('.sdk-strip li[data-player="Gus"] .sdk-racing')?.textContent.includes("#4"));
  // And back to the shared board of the room.
  await guest.click("#sudokuMenu");
  await guest.click("#sudokuBackToRoom");
  await guest.waitForSelector("#sudokuRoomHome");
  await guest.click("#sudokuTogether");
  await guest.waitForSelector(".sdk-board[data-size='9']");
  assert.equal(await guest.getAttribute(".sdk-board", "data-round"), await host.getAttribute(".sdk-board", "data-round"), "the same shared board");
  for (const p of [host, guest]) await p.context().close();
});

test("sudoku race: the race page can be shared too, and its link opens the choice of puzzles of that set", { skip }, async () => {
  const ann = await open("Ann");
  await ann.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await ann.click("#sudokuRaceOpen");
  await ann.waitForSelector("#sudokuPicker");
  await ann.click('#sudokuSetSize [data-value="9"]');
  await ann.click('#sudokuSetDifficulty [data-value="hard"]');
  assert.equal(await ann.locator("#sudokuShareRoom").count(), 0, "no room, nothing to take along");
  await ann.click("#sudokuPickShare");
  await ann.waitForFunction(() => document.querySelector("#sudokuPickShare")?.textContent.includes("copied"));
  const link = new URL(await ann.evaluate(() => navigator.clipboard.readText()));
  assert.equal(link.pathname, "/sudoku");
  assert.equal(link.searchParams.get("race"), "9-hard");

  const bob = await page({ viewport: { width: 400, height: 800 } });
  await mockApi(bob);
  await bob.goto(link.toString());
  await bob.waitForSelector("#sudokuInvite");
  assert.ok((await bob.textContent("#sudokuInvite")).includes("9×9 Hard puzzles"));
  await bob.fill("#sudokuName", "Bob");
  await bob.press("#sudokuName", "Enter");
  await bob.waitForSelector("#sudokuPicker");
  assert.equal(await bob.getAttribute('#sudokuSetSize [data-value="9"]', "aria-pressed"), "true");
  assert.equal(await bob.getAttribute('#sudokuSetDifficulty [data-value="hard"]', "aria-pressed"), "true");
  assert.equal(new URL(bob.url()).searchParams.get("race"), null);
  for (const p of [ann, bob]) await p.context().close();
});

test("sudoku race: the online badge lists who is here and which puzzles are being raced", { skip }, async () => {
  const host = await open("Hana");
  await newRoom(host);
  await host.waitForSelector(".sdk-board[data-size='9']");
  const join = async name => {
    const p = await open(name);
    await p.waitForSelector("#sudokuGames .sdk-join:not([disabled])", { timeout: 15000 });
    await p.click("#sudokuGames .sdk-join");
    await p.click("#sudokuTogether");
    await p.waitForSelector(".sdk-board[data-size='9']");
    return p;
  };
  const guest = await join("Gus"), watcher = await join("Cy");
  for (const p of [host, guest, watcher]) await p.waitForFunction(() => document.querySelectorAll(".sdk-strip li[data-player]").length === 3);

  await watcher.click("#sudokuOnline");
  await watcher.waitForSelector("#sudokuPlayers[open]");
  assert.equal(await watcher.locator("#sudokuWho li").count(), 3);
  assert.equal(await watcher.locator("#sudokuRacedNone").count(), 1, "nobody races yet");
  assert.equal(await watcher.locator("#sudokuRacedNow").count(), 0);
  await watcher.click("#sudokuPlayers .btn-outline-secondary.w-100");
  await watcher.waitForSelector("#sudokuPlayers", { state: "detached" });

  await host.click("#sudokuMenu");
  await host.click("#sudokuRace");
  await host.waitForSelector("#sudokuPicker");
  await pick(host, 6, "easy", 5);

  await watcher.click("#sudokuOnline");
  await watcher.waitForSelector('#sudokuWho li[data-who="Hana"][data-state="racing"]');
  assert.match(await watcher.textContent('#sudokuWho li[data-who="Hana"]'), /6×6 Easy #5/);
  assert.equal(await watcher.getAttribute('#sudokuWho li[data-who="Cy"]', "data-state"), "board");
  assert.match(await watcher.textContent('#sudokuWho li[data-who="Cy"] .sdk-name'), /\(you\)/);
  assert.match(await watcher.textContent('[data-raced="6-easy-05"]'), /Hana/);
  // Race along: the puzzle that somebody is racing.
  await watcher.click('[data-race-along="6-easy-05"]');
  await watcher.waitForSelector(".sdk-board[data-size='6']");
  assert.ok((await watcher.textContent("#sudokuRaceChip")).includes("6×6 Easy #5"));

  // The first racer now sees both of them, without a button for the puzzle they are on.
  await host.click("#sudokuOnline");
  await host.waitForFunction(() => /Cy/.test(document.querySelector('[data-raced="6-easy-05"]')?.textContent ?? ""));
  assert.match(await host.textContent('[data-raced="6-easy-05"]'), /Hana|you/);
  assert.equal(await host.locator("[data-race-along]").count(), 0);
  await host.click("#sudokuPlayers .btn-outline-secondary.w-100");

  // The choice of puzzles marks the puzzle that is being raced, with how many.
  await guest.click("#sudokuMenu");
  await guest.click("#sudokuRace");
  await guest.waitForSelector("#sudokuPicker");
  await guest.click('#sudokuSetSize [data-value="6"]');
  await guest.click('#sudokuSetDifficulty [data-value="easy"]');
  await guest.waitForSelector('.sdk-puzzle-item:has(.sdk-puzzle[data-number="5"]) .sdk-racers[data-racers="2"]');
  assert.equal(await guest.locator(".sdk-racers").count(), 1, "only that puzzle");
  assert.match(await guest.getAttribute(".sdk-racers", "title"), /Hana/);
  assert.equal(await guest.locator('.sdk-puzzle-item:has(.sdk-puzzle[data-number="5"]) .sdk-racers').count(), 1);
  // The other set has none.
  await guest.click('#sudokuSetDifficulty [data-value="hard"]');
  assert.equal(await guest.locator(".sdk-racers").count(), 0);
  for (const p of [host, guest, watcher]) await p.context().close();
});

test("sudoku race: a result shows at once, also when the server is slow, and the choice of puzzles keeps up", { skip }, async () => {
  postDelay = 1500;
  const ellen = await open("Ellen");
  await ellen.click("#sudokuRaceOpen");
  await ellen.waitForSelector("#sudokuPicker");
  await pick(ellen, 6, "easy", 3);
  await solve(ellen);
  // The server is still busy, but the result is on the list already.
  await ellen.waitForSelector("#sudokuRaceBoard li.mine");
  assert.equal(await ellen.locator("#sudokuBoardLoading").count(), 1, "the rest is on its way");
  assert.ok((await ellen.textContent("#sudokuResult")).trim().length > 0);
  // Back to the choice of puzzles at once: the time that is still on its way is waited for.
  await ellen.click("#sudokuRacePick");
  await ellen.waitForSelector("#sudokuPicker");
  await ellen.waitForFunction(() => /Ellen/.test(document.querySelector('.sdk-puzzle[data-number="3"] small')?.textContent ?? ""), null, { timeout: 8000 });
  // The server has it too by now (the picker waited for the slow post before asking).
  await ellen.waitForFunction(() => document.querySelector('.sdk-puzzle[data-number="3"] .sdk-you')?.textContent.trim() !== "–");
  for (let i = 0; i < 50 && !server.get("6-easy-03"); i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(posts.at(-1).name, "Ellen");
  // Somebody else sets a better time; the open choice of puzzles picks it up by itself.
  server.get("6-easy-03").set("other-0000", { name: "Otto", ms: 0, mistakes: 0, score: 0 });
  await ellen.waitForFunction(() => /Otto/.test(document.querySelector('.sdk-puzzle[data-number="3"] small')?.textContent ?? ""), null, { timeout: 20000 });
  postDelay = 0;
  await ellen.context().close();
});

test("sudoku race: the clock pauses while the puzzle is out of sight, also over a reload", { skip }, async () => {
  const ann = await open("Ann");
  await ann.click("#sudokuRaceOpen");
  await ann.waitForSelector("#sudokuPicker");
  await pick(ann, 6, "easy", 7);
  const ms = () => ann.evaluate(() => document.querySelector("sudoku-game").raceGame.elapsedMs());
  const hide = hidden => ann.evaluate(h => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  await ann.waitForTimeout(1200);
  // Another tab or app: the clock stands still.
  await hide(true);
  const stopped = await ms();
  await ann.waitForTimeout(1500);
  assert.equal(await ms(), stopped, "paused while hidden");
  await hide(false);
  await ann.waitForTimeout(1100);
  const after = await ms();
  assert.ok(after >= stopped + 1000 && after < stopped + 1500, `it goes on from where it was: ${stopped} -> ${after}`);
  // Reload: the time away does not count.
  await hide(true);
  const before = await ms();
  await ann.waitForTimeout(1500);
  await ann.reload();
  await ann.waitForSelector("#sudokuClock");
  const reloaded = await ms();
  assert.ok(reloaded >= before && reloaded < before + 1200, `the reload does not add the time away: ${before} -> ${reloaded}`);
  await ann.context().close();
});

test("sudoku race: leaving for the shared board of a room pauses the clock", { skip }, async () => {
  const host = await open("Hana");
  await newRoom(host);
  await host.waitForSelector(".sdk-board[data-size='9']");
  await host.click("#sudokuMenu");
  await host.click("#sudokuRace");
  await host.waitForSelector("#sudokuPicker");
  await pick(host, 6, "easy", 8);
  const ms = () => host.evaluate(() => document.querySelector("sudoku-game").raceGame.elapsedMs());
  await host.waitForTimeout(1200);
  await host.click("#sudokuMenu");
  await host.click("#sudokuBackToRoom");
  await host.waitForSelector("#sudokuRoomHome");
  await host.click("#sudokuTogether");
  await host.waitForSelector(".sdk-board[data-size='9']");
  const away = await ms();
  await host.waitForTimeout(1500);
  assert.equal(await ms(), away, "the clock waits on the shared board");
  await host.click("#sudokuMenu");
  await host.click("#sudokuRace");
  await host.waitForSelector(".sdk-board[data-size='6']");
  await host.waitForTimeout(1100);
  const back = await ms();
  assert.ok(back >= away + 1000 && back < away + 1600, `${away} -> ${back}`);
  await host.context().close();
});

test("sudoku race: the player list and the room's result list follow the others in real time", { skip }, async () => {
  const host = await open("Hana");
  await newRoom(host);
  await host.waitForSelector(".sdk-board[data-size='9']");
  const guest = await open("Gus");
  await guest.waitForSelector("#sudokuGames .sdk-join:not([disabled])", { timeout: 15000 });
  await guest.click("#sudokuGames .sdk-join");
  await guest.click("#sudokuTogether");
  await guest.waitForSelector(".sdk-board[data-size='9']");
  for (const p of [host, guest]) {
    await p.click("#sudokuMenu");
    await p.click("#sudokuRace");
    await p.waitForSelector("#sudokuPicker");
    await pick(p, 6, "easy", 9);
  }
  // The list of players stays open and follows the other: first a cell filled, then the result.
  await host.click("#sudokuOnline");
  await host.waitForSelector('#sudokuWho li[data-who="Gus"]');
  await guest.evaluate(() => {
    const game = document.querySelector("sudoku-game"), r = game.sudoku.round;
    const cell = [...Array(r.cells).keys()].find(c => !r.isLocked(c));
    game.sudoku.fill(cell, r.puzzle.solution[cell]);
  });
  await host.waitForFunction(() => /[1-9]\d?%/.test(document.querySelector('#sudokuWho li[data-who="Gus"]')?.textContent ?? ""), null, { timeout: 5000 });
  await host.click("#sudokuPlayers .btn-outline-secondary.w-100");
  await solve(host);
  await host.waitForSelector("#sudokuRoomRank");
  // The server is slow to take the guest's time, but the result list of the room shows it at once.
  postDelay = 15000;
  await host.click("#sudokuOnline");
  await solve(guest);
  await host.waitForFunction(() => /done in/.test(document.querySelector('#sudokuWho li[data-who="Gus"]')?.textContent ?? ""), null, { timeout: 10000 });
  await host.click("#sudokuPlayers .btn-outline-secondary.w-100");
  await host.waitForSelector('#sudokuRaceBoard li[data-done-player="Gus"]', { timeout: 6000 });
  assert.ok((await host.textContent("#sudokuRoomRank")).includes("of 2 in the room"));
  postDelay = 0;
  for (const p of [host, guest]) await p.context().close();
});

test("sudoku race: the overview shows everybody's times and follows them without a reload", { skip }, async () => {
  const ann = await open("Ann");
  await ann.click("#sudokuRaceOpen");
  await ann.waitForSelector("#sudokuPicker");
  await ann.click('#sudokuSetSize [data-value="6"]');
  await ann.click('#sudokuSetDifficulty [data-value="easy"]');
  assert.match(await ann.textContent('[data-board="6"]'), /Times/, "a visible way to the list of everybody");
  // Somebody else (no room, another browser) sets a time on puzzle 6.
  const bob = await open("Bob");
  await bob.click("#sudokuRaceOpen");
  await bob.waitForSelector("#sudokuPicker");
  await pick(bob, 6, "easy", 6);
  await solve(bob);
  await bob.waitForSelector("#sudokuRank");
  // Ann's overview picks it up by itself, also the list of that puzzle when it is open.
  await ann.waitForFunction(() => /Bob/.test(document.querySelector('.sdk-puzzle[data-number="6"] small')?.textContent ?? ""), null, { timeout: 20000 });
  assert.match(await ann.textContent('[data-board="6"]'), /1 time/);
  await ann.click('[data-board="6"]');
  await ann.waitForFunction(() => document.querySelectorAll("#sudokuBoardList li").length === 1);
  const cy = await open("Cy");
  await cy.click("#sudokuRaceOpen");
  await cy.waitForSelector("#sudokuPicker");
  await pick(cy, 6, "easy", 6);
  await cy.waitForTimeout(1200);
  await solve(cy);
  await cy.waitForSelector("#sudokuRank");
  await ann.waitForFunction(() => document.querySelectorAll("#sudokuBoardList li").length === 2, null, { timeout: 20000 });
  for (const p of [ann, bob, cy]) await p.context().close();
});

finish();
