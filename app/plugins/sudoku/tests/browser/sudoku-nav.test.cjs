// Navigation: the profile button, the rooms joined earlier, the start page of a room (play together or
// race), the back buttons of the board and of a race puzzle, and the browser's back button.
// Browser test (run `npm run build` first, then `npm run test:browser`).
const browserSuite = require("../../../../tests/helpers/browser-suite.cjs");
const { test, assert, page, site, skip, finish } = browserSuite();

const open = async (name, options = {}) => {
  const p = await page({ viewport: { width: 1100, height: 800 }, ...options });
  // The race times server is not part of these tests.
  await p.route("https://func-gameengine-highscores.azurewebsites.net/**", route => route.abort());
  await p.goto(`${site.origin}/sudoku`);
  if (name) await p.fill("#sudokuName", name);
  return p;
};
const roomOf = p => new URL(p.url()).searchParams.get("room");
const board = p => p.waitForSelector(".sdk-board[data-size='9']");

test("sudoku nav: the name hides in a profile button, and earlier rooms are easy to join again", { skip }, async () => {
  const ann = await open("Ann");
  assert.equal(await ann.locator("#sudokuProfileCard").count(), 1, "open as long as there is no name");
  await ann.click("#sudokuProfileDone");
  assert.equal(await ann.locator("#sudokuProfileCard").count(), 0);
  assert.equal((await ann.textContent("#sudokuProfile")).trim(), "Ann");
  await ann.click("#sudokuProfile");
  assert.equal(await ann.inputValue("#sudokuName"), "Ann");
  await ann.click("#sudokuProfile");
  assert.equal(await ann.locator("#sudokuProfileCard").count(), 0);
  assert.equal(await ann.locator("#sudokuRooms").count(), 0, "no rooms yet");

  await ann.click("#sudokuCreate");
  await ann.waitForSelector("#sudokuRoomHome");
  const code = roomOf(ann);
  assert.ok(code);
  // Back in the lobby (a new visit): the name is known and the room is on the list.
  await ann.goto(`${site.origin}/sudoku`);
  await ann.waitForSelector(`#sudokuRooms li[data-room="${code}"]`);
  assert.equal(await ann.locator("#sudokuProfileCard").count(), 0, "a known name stays out of the way");
  await ann.click(`#sudokuRooms li[data-room="${code}"] .sdk-room-join`);
  await ann.waitForSelector("#sudokuRoomHome");
  assert.equal(roomOf(ann), code);
  // Forgetting a room takes it off the list.
  await ann.goto(`${site.origin}/sudoku`);
  await ann.click(`#sudokuRooms li[data-room="${code}"] [aria-label^="Forget"]`);
  assert.equal(await ann.locator("#sudokuRooms").count(), 0);
  await ann.context().close();
});

test("sudoku nav: a new room starts at its start page; playing together asks for a puzzle, and the back button returns", { skip }, async () => {
  const ann = await open("Ann");
  await ann.click("#sudokuCreate");
  await ann.waitForSelector("#sudokuRoomHome");
  assert.equal(await ann.locator("#sudokuTogether").count(), 1);
  assert.equal(await ann.locator("#sudokuHomeRace").count(), 1);
  assert.equal(await ann.locator("#sudokuBack").count(), 0, "the start page is the top of the room");
  // No puzzle yet: playing together shows the form to create one.
  await ann.click("#sudokuTogether");
  await ann.waitForSelector("#sudokuEmpty");
  assert.equal((await ann.textContent("#sudokuStartHere")).trim(), "Create puzzle");
  await ann.click("#sudokuStartHere");
  await board(ann);
  // From the puzzle back to the start page, and in again: now there is a puzzle, so no form.
  await ann.click("#sudokuBack");
  await ann.waitForSelector("#sudokuRoomHome");
  assert.match(await ann.textContent("#sudokuTogetherInfo"), /in progress/);
  await ann.click("#sudokuTogether");
  await board(ann);
  assert.equal(await ann.locator("#sudokuEmpty").count(), 0);
  await ann.context().close();
});

test("sudoku nav: from the start page to the race overview, and a race puzzle goes back to the overview without losing its clock", { skip }, async () => {
  const ann = await open("Ann");
  await ann.click("#sudokuCreate");
  await ann.click("#sudokuHomeRace");
  await ann.waitForSelector("#sudokuPicker");
  assert.equal(await ann.getAttribute("#sudokuBack", "data-to"), "room");
  await ann.click('#sudokuSetSize [data-value="6"]');
  await ann.click('#sudokuSetDifficulty [data-value="easy"]');
  await ann.click('.sdk-puzzle[data-number="2"]');
  await ann.waitForSelector(".sdk-board[data-size='6']");
  assert.equal(await ann.getAttribute("#sudokuBack", "data-to"), "overview");
  await ann.waitForTimeout(1200);
  await ann.click("#sudokuBack");
  await ann.waitForSelector("#sudokuPicker");
  const ms = () => ann.evaluate(() => document.querySelector("sudoku-game").raceGame.elapsedMs());
  const waiting = await ms();
  assert.ok(waiting >= 1000, `the time so far is kept: ${waiting}`);
  assert.equal(await ann.locator("#sudokuInProgress").count(), 1);
  await ann.waitForTimeout(1200);
  assert.equal(await ms(), waiting, "the clock waits on the overview");
  // The same puzzle goes on (not restarted); the clock runs again.
  await ann.click('.sdk-puzzle[data-number="2"]');
  await ann.waitForSelector(".sdk-board[data-size='6']");
  await ann.waitForTimeout(1100);
  const after = await ms();
  assert.ok(after >= waiting + 1000 && after < waiting + 1700, `${waiting} -> ${after}`);
  // To the overview and on to the room.
  await ann.click("#sudokuBack");
  await ann.waitForSelector("#sudokuPicker");
  await ann.click("#sudokuBack");
  await ann.waitForSelector("#sudokuRoomHome");
  assert.match(await ann.textContent("#sudokuHomeContinue"), /6×6 Easy #2/);
  await ann.click("#sudokuHomeContinue");
  await ann.waitForSelector(".sdk-board[data-size='6']");
  await ann.context().close();
});

test("sudoku nav: the browser's back button goes one screen back", { skip }, async () => {
  const ann = await open("Ann");
  await ann.click("#sudokuCreate");
  await ann.waitForSelector("#sudokuRoomHome");
  await ann.click("#sudokuTogether");
  await ann.click("#sudokuStartHere");
  await board(ann);
  await ann.goBack();
  await ann.waitForSelector("#sudokuRoomHome");
  assert.equal(await ann.locator(".sdk-board").count(), 0);
  await ann.goForward();
  await board(ann);
  await ann.goBack();
  await ann.waitForSelector("#sudokuRoomHome");
  // Race: home -> overview -> puzzle, and back through them.
  await ann.click("#sudokuHomeRace");
  await ann.waitForSelector("#sudokuPicker");
  await ann.click('#sudokuSetSize [data-value="6"]');
  await ann.click('#sudokuSetDifficulty [data-value="easy"]');
  await ann.click('.sdk-puzzle[data-number="4"]');
  await ann.waitForSelector(".sdk-board[data-size='6']");
  await ann.goBack();
  await ann.waitForSelector("#sudokuPicker");
  assert.equal(await ann.locator("#sudokuInProgress").count(), 1, "the puzzle waits");
  await ann.goBack();
  await ann.waitForSelector("#sudokuRoomHome");
  assert.equal(roomOf(ann), (await ann.evaluate(() => new URL(location.href).searchParams.get("room"))));
  // One more back leaves the room, to the lobby.
  await ann.goBack();
  await ann.waitForSelector("#sudokuCreate");
  assert.equal(roomOf(ann), null);
  await ann.context().close();
});

test("sudoku nav: racing without a room: lobby, overview, puzzle, and back", { skip }, async () => {
  const ann = await open("Ann");
  await ann.click("#sudokuRaceOpen");
  await ann.waitForSelector("#sudokuPicker");
  assert.equal(await ann.getAttribute("#sudokuBack", "data-to"), "lobby");
  await ann.click('#sudokuSetSize [data-value="6"]');
  await ann.click('#sudokuSetDifficulty [data-value="easy"]');
  await ann.click('.sdk-puzzle[data-number="1"]');
  await ann.waitForSelector(".sdk-board[data-size='6']");
  await ann.goBack();
  await ann.waitForSelector("#sudokuPicker");
  await ann.goBack();
  await ann.waitForSelector("#sudokuRaceOpen");
  assert.equal(await ann.locator("#sudokuPicker").count(), 0);
  await ann.goForward();
  await ann.waitForSelector("#sudokuPicker");
  await ann.click("#sudokuBack");
  await ann.waitForSelector("#sudokuRaceOpen");
  await ann.context().close();
});

finish();
