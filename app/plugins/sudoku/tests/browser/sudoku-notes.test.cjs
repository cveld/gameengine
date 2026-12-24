// Multiplayer Sudoku: notes disappear around a placed digit, and colouring looks like SudokuPad's.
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

const join = async (room, name, options = {}) => {
  const p = await page({ viewport: { width: 1100, height: 800 }, ...options });
  await p.goto(`${site.origin}/sudoku?room=${room}`);
  await p.fill("#sudokuName", name);
  await p.click("#sudokuJoin");
  await enterRoom(p);
  return p;
};
const click = (p, cell) => p.click(`[data-cell="${cell}"]`);
const note = async (p, cell, layer, digit) => {
  await click(p, cell);
  await p.click(`.sdk-mode[data-mode="${layer}"]`);
  await p.click(`.sdk-key[data-digit="${digit}"]`);
};
const marks = (p, cell) => p.evaluate(c => ({
  corner: [...document.querySelectorAll(`[data-cell="${c}"] .sdk-corner`)].map(e => e.textContent),
  centre: document.querySelector(`[data-cell="${c}"] .sdk-centre`)?.textContent.trim() ?? ""
}), cell);

/** An empty cell X (with its solution digit), an empty peer P of X, and an empty cell Q that does not see X. */
const trio = p => p.evaluate(() => {
  const r = document.querySelector("sudoku-game").sudoku.round, empty = [];
  for (let c = 0; c < r.cells; c++) if (!r.value(c)) empty.push(c);
  for (const x of empty) {
    const peer = empty.find(c => r.geo.sees(x, c)), far = empty.find(c => c !== x && !r.geo.sees(x, c));
    if (peer !== undefined && far !== undefined) return { x, peer, far, digit: r.puzzle.solution[x] };
  }
});

test("sudoku notes: placing a digit removes its notes around it, optionally, in one undo step", { skip }, async () => {
  const p = await join("SDKC1", "Solo");
  const { x, peer, far, digit } = await trio(p);
  await note(p, peer, "corner", digit);
  await note(p, peer, "centre", digit);
  await note(p, far, "corner", digit);
  await note(p, peer, "corner", digit === 9 ? 8 : digit + 1);   // another digit stays
  assert.deepEqual(await marks(p, peer), { corner: [String(Math.min(digit, digit === 9 ? 8 : digit + 1)), String(Math.max(digit, digit === 9 ? 8 : digit + 1))].filter(Boolean), centre: String(digit) });

  await click(p, x);
  await p.click(".sdk-mode[data-mode='digit']");
  await p.click(`.sdk-key[data-digit="${digit}"]`);
  await p.waitForSelector(`[data-cell="${x}"].claimed`);
  const after = await marks(p, peer);
  assert.deepEqual(after.corner, [String(digit === 9 ? 8 : digit + 1)], "only the placed digit's note goes");
  assert.equal(after.centre, "");
  assert.deepEqual((await marks(p, far)).corner, [String(digit)], "a cell that does not see it keeps its note");

  // One undo brings the notes back.
  await p.click(".sdk-undo");
  assert.equal((await marks(p, peer)).centre, String(digit));
  assert.equal((await marks(p, peer)).corner.length, 2);

  // The setting can be switched off in the menu: then notes stay.
  const second = await p.evaluate(({ x, digit }) => {
    const r = document.querySelector("sudoku-game").sudoku.round;
    for (let c = 0; c < r.cells; c++) if (!r.value(c) && c !== x) for (const peer of r.geo.peers[c]) if (!r.value(peer) && peer !== x) return { cell: c, peer, digit: r.puzzle.solution[c] };
  }, { x, digit });
  await p.click("#sudokuMenu");
  await p.uncheck("#cleanNotes");
  await p.keyboard.press("Escape");
  await note(p, second.peer, "centre", second.digit);
  await click(p, second.cell);
  await p.click(".sdk-mode[data-mode='digit']");
  await p.click(`.sdk-key[data-digit="${second.digit}"]`);
  await p.waitForSelector(`[data-cell="${second.cell}"].claimed`);
  assert.equal((await marks(p, second.peer)).centre, String(second.digit), "switched off: notes stay");
  await p.context().close();
});

test("sudoku notes: a digit another player places also clears your notes around it", { skip }, async () => {
  const a = await join("SDKC2", "Ann"), b = await join("SDKC2", "Bob");
  await a.waitForFunction(() => document.querySelectorAll(".sdk-strip li[data-player]").length === 2);
  const { x, peer, digit } = await trio(a);
  await note(a, peer, "corner", digit);
  await note(a, peer, "centre", digit);
  await click(b, x);
  await b.click(`.sdk-key[data-digit="${digit}"]`);
  await a.waitForSelector(`[data-cell="${x}"].claimed`);
  await a.waitForFunction(p => !document.querySelector(`[data-cell="${p}"] .sdk-corner, [data-cell="${p}"] .sdk-centre`), peer);
  await a.context().close(); await b.context().close();
});

test("sudoku colours: the palette is SudokuPad's, one colour fills a cell and several are pie wedges", { skip }, async () => {
  const p = await join("SDKC3", "Solo");
  await click(p, 40);
  await p.click(".sdk-mode[data-mode='colour']");
  const palette = ["#e53945", "#f39a34", "#ffd167", "#a1ff73", "#06d7a0", "#46c1e2", "#8f77ff", "#fd71a0", "#d5bdb9"];
  const rgb = hex => `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
  const swatches = await p.$$eval(".sdk-swatch .sw", els => els.map(e => getComputedStyle(e).backgroundColor));
  assert.deepEqual(swatches, palette.map(rgb), "red, orange, yellow / lime, teal, cyan / purple, pink, tan");
  assert.equal(await p.$$eval(".sdk-swatch", els => els.every(e => getComputedStyle(e).backgroundColor === "rgb(255, 255, 255)")), true, "white keys with the color inside");

  const style = async cell => p.getAttribute(`[data-cell="${cell}"] .sdk-colour`, "style");
  await p.click(".sdk-swatch[data-colour='3']");
  assert.match(await style(40), /background: #a1ff73/, "a single color fills the cell");
  // Several colours: equal wedges in palette order, counter-clockwise, the first starting at 240 degrees
  // (counted counter-clockwise from the right), as measured on SudokuPad.
  const wedgesOf = async cell => {
    const css = await style(cell);
    assert.match(css, /conic-gradient/);
    return [...css.matchAll(/(#[0-9a-f]{6}) (\d+(?:\.\d+)?)deg (\d+(?:\.\d+)?)deg/g)].map(m => ({ hex: m[1], from: Number(m[2]), to: Number(m[3]) }));
  };
  // The colour in the direction `deg` (counter-clockwise from the right); conic-gradient counts clockwise from the top.
  const colourAt = (stops, deg) => {
    const css = (((90 - deg) % 360) + 360) % 360;
    return stops.find(s => css >= s.from && css < s.to)?.hex;
  };
  const paintCell = async (cell, colours) => {
    await click(p, cell);
    for (const c of colours) await p.click(`.sdk-swatch[data-colour='${c}']`);
    return wedgesOf(cell);
  };
  // Three colours (red, orange, teal): boundaries at 0, 120 and 240; red lower right, orange upper right, teal left.
  const three = await paintCell(41, [0, 1, 4]);
  assert.equal(three.reduce((sum, s) => sum + s.to - s.from, 0), 360);
  for (const [deg, c] of [[300, 0], [60, 1], [180, 4]]) assert.equal(colourAt(three, deg), palette[c], `${deg} degrees`);
  assert.equal(colourAt(three, 359), palette[0]);
  assert.equal(colourAt(three, 1), palette[1]);
  // Two colours (orange, teal): the split is at 60 and 240; orange lower right, teal upper left.
  const two = await paintCell(43, [1, 4]);
  for (const [deg, c] of [[300, 1], [0, 1], [30, 1], [90, 4], [180, 4], [230, 4]]) assert.equal(colourAt(two, deg), palette[c], `${deg} degrees`);
  // Four colours (teal, cyan, pink, tan), 90 degrees each from 240: teal 240-330, cyan 330-60, pink 60-150, tan 150-240.
  const four = await paintCell(44, [4, 5, 7, 8]);
  for (const [deg, c] of [[285, 4], [15, 5], [105, 7], [195, 8]]) assert.equal(colourAt(four, deg), palette[c], `${deg} degrees`);
  // Nine colours make a wheel; the selected cell's colours are marked on the pad.
  await click(p, 42);
  for (let c = 0; c < 9; c++) await p.click(`.sdk-swatch[data-colour='${c}']`);
  assert.equal(await p.locator(".sdk-swatch .sw.on").count(), 9);
  const nine = await wedgesOf(42);
  assert.equal(new Set(nine.map(s => s.hex)).size, 9, "nine wedges");
  assert.equal(nine.reduce((sum, s) => sum + s.to - s.from, 0), 360);
  // Red starts at 240 degrees and spans 40 (as measured: red 238-278, orange 278-322, ... beige 198-236).
  for (const [deg, c] of [[260, 0], [300, 1], [340, 2], [20, 3], [60, 4], [100, 5], [140, 6], [180, 7], [220, 8]]) assert.equal(colourAt(nine, deg), palette[c], `${deg} degrees`);
  await p.click(".sdk-swatch[data-colour='0']");
  assert.equal(await p.locator(".sdk-swatch .sw.on").count(), 8);
  await p.context().close();
});

finish();
