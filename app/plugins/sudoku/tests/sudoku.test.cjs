"use strict";

// Unit tests of the multiplayer Sudoku logic (generator and shared round state).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const load = require("../../../tests/helpers/load-typescript.cjs");

const logic = load(path.join(__dirname, "..", "src", "sudoku.logic.ts"));
const { generatePuzzle, countSolutions, Round, supersedes, GIVENS, GIVENS_BY_SIZE, geometry, POINTS_CORRECT, POINTS_MISTAKE, PEERS, cornerSlot } = logic;
const { UndoStack } = load(path.join(__dirname, "..", "src", "sudoku.undo.ts"));

const isValidSolution = grid =>
  grid.length === 81 && Array.from({ length: 9 }, (_, i) => i).every(i => {
    const row = new Set(), col = new Set(), box = new Set();
    for (let j = 0; j < 9; j++) {
      row.add(grid[i * 9 + j]);
      col.add(grid[j * 9 + i]);
      box.add(grid[(Math.floor(i / 3) * 3 + Math.floor(j / 3)) * 9 + (i % 3) * 3 + (j % 3)]);
    }
    return [row, col, box].every(s => s.size === 9 && !s.has(0));
  });

test("the same seed gives the same puzzle, other seeds differ", () => {
  const a = generatePuzzle(12345, "medium");
  assert.deepEqual(generatePuzzle(12345, "medium"), a);
  assert.notDeepEqual(generatePuzzle(12346, "medium").solution, a.solution);
});

test("puzzles have exactly one solution, which matches the givens", () => {
  for (const difficulty of ["easy", "medium", "hard"]) {
    for (const seed of [1, 99, 4000000000]) {
      const { givens, solution } = generatePuzzle(seed, difficulty);
      assert.ok(isValidSolution(solution), `${difficulty}/${seed}: valid grid`);
      assert.equal(countSolutions(givens, 2), 1, `${difficulty}/${seed}: unique`);
      givens.forEach((d, i) => d && assert.equal(d, solution[i]));
      assert.ok(givens.filter(Boolean).length >= GIVENS[difficulty]);
    }
  }
});

test("harder puzzles keep fewer givens", () => {
  const count = d => generatePuzzle(7, d).givens.filter(Boolean).length;
  assert.ok(count("easy") > count("medium"));
  assert.ok(count("medium") > count("hard"));
});

test("countSolutions detects clashing givens and counts several solutions", () => {
  const clash = Array(81).fill(0);
  clash[0] = 5; clash[1] = 5;
  assert.equal(countSolutions(clash), 0);
  assert.equal(countSolutions(Array(81).fill(0), 3), 3);
});

test("a correct digit claims the cell, a wrong one is a mistake", () => {
  const round = new Round(1, 5, "easy");
  const cell = round.puzzle.givens.findIndex(d => d === 0);
  const right = round.puzzle.solution[cell];
  const wrong = right === 9 ? 1 : right + 1;
  assert.equal(round.applyFill(cell, wrong, "ann", 10), "wrong");
  assert.equal(round.value(cell), 0);
  assert.equal(round.applyFill(cell, right, "ann", 11), "correct");
  assert.equal(round.value(cell), right);
  assert.equal(round.claimedBy(cell), "ann");
  const given = round.puzzle.givens.findIndex(d => d !== 0);
  assert.equal(round.applyFill(given, 1, "ann", 12), "ignored");
  assert.equal(round.applyFill(-1, 1, "ann", 12), "ignored");
  assert.equal(round.applyFill(cell, 10, "ann", 12), "ignored");
  assert.equal(round.applyFill(cell, 1.5, "ann", 12), "ignored");
  const [score] = round.scores();
  assert.deepEqual(score, { clientId: "ann", correct: 1, mistakes: 1, points: POINTS_CORRECT - POINTS_MISTAKE });
});

test("simultaneous claims converge whatever the arrival order", () => {
  const a = new Round(1, 5, "easy"), b = new Round(1, 5, "easy");
  const cell = a.puzzle.givens.findIndex(d => d === 0);
  const digit = a.puzzle.solution[cell];
  a.applyFill(cell, digit, "bob", 20);
  a.applyFill(cell, digit, "ann", 10);
  b.applyFill(cell, digit, "ann", 10);
  b.applyFill(cell, digit, "bob", 20);
  assert.equal(a.claimedBy(cell), "ann");
  assert.equal(b.claimedBy(cell), "ann");
  // Equal timestamps: the lower client id wins on both sides.
  const c = new Round(1, 5, "easy"), d = new Round(1, 5, "easy");
  c.applyFill(cell, digit, "bob", 5); c.applyFill(cell, digit, "ann", 5);
  d.applyFill(cell, digit, "ann", 5); d.applyFill(cell, digit, "bob", 5);
  assert.equal(c.claimedBy(cell), "ann");
  assert.equal(d.claimedBy(cell), "ann");
});

test("merging a snapshot brings a late joiner up to date", () => {
  const veteran = new Round(2, 9, "medium");
  const empty = veteran.puzzle.givens.map((d, i) => (d ? -1 : i)).filter(i => i >= 0);
  for (const cell of empty.slice(0, 5)) veteran.applyFill(cell, veteran.puzzle.solution[cell], "ann", 1);
  veteran.applyFill(empty[6], (veteran.puzzle.solution[empty[6]] % 9) + 1, "bob", 2);
  const joiner = new Round(2, 9, "medium");
  joiner.merge(JSON.parse(JSON.stringify(veteran.snapshot())));
  joiner.merge(veteran.snapshot());
  assert.deepEqual(joiner.scores().sort((x, y) => x.clientId.localeCompare(y.clientId)), veteran.scores().sort((x, y) => x.clientId.localeCompare(y.clientId)));
  assert.equal(joiner.filledCount(), veteran.filledCount());
  // Garbage in a snapshot is ignored.
  joiner.merge({ claims: [[999, "x", 1], [0.5, "x", 1], [-1, "x", 1]], mistakes: [["x", -3], ["x", 1.5]] });
  assert.equal(joiner.claimedBy(empty[0]), "ann");
  assert.equal(joiner.scores().some(s => s.clientId === "x"), false);
});

test("a round is complete once every cell is filled", () => {
  const round = new Round(1, 3, "easy");
  assert.equal(round.isComplete(), false);
  for (let cell = 0; cell < 81; cell++) round.applyFill(cell, round.puzzle.solution[cell], "ann", cell);
  assert.equal(round.isComplete(), true);
});

test("newer rounds supersede older ones; equal counters tie-break on the seed", () => {
  assert.equal(supersedes({ n: 1, seed: 9 }, { n: 0, seed: 1 }), true);
  assert.equal(supersedes({ n: 0, seed: 1 }, { n: 1, seed: 9 }), false);
  assert.equal(supersedes({ n: 2, seed: 1 }, { n: 2, seed: 5 }), true);
  assert.equal(supersedes({ n: 2, seed: 5 }, { n: 2, seed: 1 }), false);
  assert.equal(supersedes({ n: 2, seed: 5 }, { n: 2, seed: 5 }), false);
});

// --- Free entry -------------------------------------------------------------------

const firstEmpty = round => round.puzzle.givens.findIndex(d => d === 0);
const wrongDigit = (round, cell) => (round.puzzle.solution[cell] % 9) + 1;

test("free entry: wrong digits stay on the board, correct ones lock the cell for others", () => {
  const round = new Round(1, 5, "easy", "free");
  const cell = firstEmpty(round), right = round.puzzle.solution[cell], wrong = wrongDigit(round, cell);
  assert.equal(round.applyFill(cell, wrong, "ann", 10), "wrong");
  assert.equal(round.value(cell), wrong);
  assert.equal(round.isWrong(cell), true);
  assert.equal(round.isLocked(cell), false);
  assert.equal(round.claimedBy(cell), "ann");
  // A later digit replaces a wrong one, whoever placed it; an erasure empties the cell.
  const other = [1, 2, 3, 4, 5, 6, 7, 8, 9].find(d => d !== right && d !== wrong);
  assert.equal(round.applyFill(cell, other, "bob", 20), "wrong");
  assert.equal(round.claimedBy(cell), "bob");
  assert.equal(round.applyFill(cell, 0, "ann", 30), "erased");
  assert.equal(round.value(cell), 0);
  // The right digit wins and locks, even when it arrives with an older timestamp than a wrong one.
  assert.equal(round.applyFill(cell, wrong, "bob", 100), "wrong");
  assert.equal(round.applyFill(cell, right, "ann", 50), "correct");
  assert.equal(round.value(cell), right);
  assert.equal(round.isLocked(cell), true);
  assert.equal(round.applyFill(cell, wrong, "bob", 200), "wrong");
  assert.equal(round.applyFill(cell, 0, "bob", 300), "ignored");
  assert.equal(round.value(cell), right, "nobody else can overwrite or erase a right digit");
  assert.deepEqual(round.scores(), [{ clientId: "ann", correct: 1, mistakes: 0, points: POINTS_CORRECT }], "no penalty in free entry");
});

test("erasing needs free entry, and givens never change", () => {
  const check = new Round(1, 5, "easy", "check");
  assert.equal(check.applyFill(firstEmpty(check), 0, "ann", 1), "ignored");
  const free = new Round(1, 5, "easy", "free");
  const given = free.puzzle.givens.findIndex(d => d !== 0);
  assert.equal(free.applyFill(given, 0, "ann", 1), "ignored");
  assert.equal(free.applyFill(given, 5, "ann", 1), "ignored");
});

test("free entry converges whatever order the messages arrive in", () => {
  const base = new Round(1, 5, "easy", "free");
  const cell = firstEmpty(base), right = base.puzzle.solution[cell], wrong = wrongDigit(base, cell);
  const ops = [[wrong, "ann", 10], [0, "bob", 20], [right, "cy", 30], [wrong, "bob", 40], [right, "ann", 25], [0, "cy", 50]];
  const permutations = items => items.length <= 1 ? [items] : items.flatMap((x, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map(rest => [x, ...rest]));
  const outcomes = new Set();
  for (const order of permutations(ops)) {
    const round = new Round(1, 5, "easy", "free");
    for (const [digit, by, ts] of order) round.applyFill(cell, digit, by, ts);
    outcomes.add(JSON.stringify([round.value(cell), round.claimedBy(cell)]));
  }
  assert.deepEqual([...outcomes], [JSON.stringify([right, "ann"])], "the earliest correct digit, in all 720 orders");
  // Without a correct digit the latest entry wins.
  const noRight = new Set();
  for (const order of permutations(ops.filter(([d]) => d !== right))) {
    const round = new Round(1, 5, "easy", "free");
    for (const [digit, by, ts] of order) round.applyFill(cell, digit, by, ts);
    noRight.add(JSON.stringify([round.value(cell), round.claimedBy(cell)]));
  }
  assert.deepEqual([...noRight], [JSON.stringify([0, undefined])], "the latest entry, here the erasure by cy");
});

test("snapshots: free entry carries wrong digits, check mode refuses them, old three-element claims still work", () => {
  const free = new Round(1, 5, "easy", "free");
  const cell = firstEmpty(free), right = free.puzzle.solution[cell], wrong = wrongDigit(free, cell);
  free.applyFill(cell, wrong, "ann", 1);
  const copy = new Round(1, 5, "easy", "free");
  copy.merge(JSON.parse(JSON.stringify(free.snapshot())));
  assert.equal(copy.value(cell), wrong);
  const check = new Round(1, 5, "easy", "check");
  check.merge(free.snapshot());
  assert.equal(check.value(cell), 0, "check mode takes no wrong digits");
  check.merge({ claims: [[cell, "bob", 7]], mistakes: [] });
  assert.equal(check.value(cell), right, "[cell, by, ts] means the solution digit");
  check.merge({ claims: [[cell, "x", 1, 12], [cell, "x", 1, -1], [cell, 5, 1, 3], ["no", "x", 1, 3]], mistakes: [[7, 3]] });
  assert.equal(check.scores().length, 1);
});

test("conflictsWith sees placed digits in the row, column and box", () => {
  assert.ok(PEERS.every(p => p.length === 20));
  const round = new Round(1, 5, "easy", "free");
  const given = round.puzzle.givens.findIndex(d => d !== 0);
  const digit = round.puzzle.givens[given];
  const peer = PEERS[given].find(c => !round.puzzle.givens[c]);
  assert.equal(round.conflictsWith(peer, digit), true);
  assert.equal(round.conflictsWith(given, digit), false, "a cell is not its own peer");
  assert.equal(round.conflictsWith(peer, round.puzzle.solution[peer]), false, "the solution digit never clashes with a given");
});

test("corner notes alternate left and right from the top down and never use the middle", () => {
  for (let count = 1; count <= 9; count++) {
    const slots = Array.from({ length: count }, (_, i) => cornerSlot(i, count));
    slots.forEach((slot, i) => assert.equal(slot.side, i % 2 === 0 ? "left" : "right"));
    for (let i = 1; i < count; i++) assert.ok(slots[i].top >= slots[i - 1].top, "top to bottom");
    assert.ok(slots.every(slot => slot.top >= 10 && slot.top <= 90));
  }
  assert.deepEqual([0, 1, 2, 3].map(i => cornerSlot(i, 4)), [
    { side: "left", top: 16 }, { side: "right", top: 16 }, { side: "left", top: 84 }, { side: "right", top: 84 }]);
  assert.deepEqual(cornerSlot(0, 1), { side: "left", top: 16 });
  assert.equal(cornerSlot(2, 3).top, 84);
});

test("undo and redo replay a player's actions and skip the ones that no longer apply", () => {
  const log = [];
  const action = (name, ok = true) => ({ undo: () => (log.push("undo " + name), ok), redo: () => (log.push("redo " + name), ok) });
  const stack = new UndoStack();
  assert.equal(stack.undo(), false);
  stack.push(action("a")); stack.push(action("b", false)); stack.push(action("c"));
  assert.equal(stack.canUndo, true);
  assert.equal(stack.undo(), true);                       // c
  assert.equal(stack.undo(), true);                       // b fails, a works
  assert.deepEqual(log, ["undo c", "undo b", "undo a"]);
  assert.equal(stack.undo(), false);
  assert.equal(stack.redo(), true);                       // a
  assert.equal(stack.redo(), true);                       // c (b was dropped)
  assert.equal(stack.redo(), false);
  stack.undo();
  stack.push(action("d"));
  assert.equal(stack.canRedo, false, "a new action forgets what could be redone");
  stack.clear();
  assert.equal(stack.canUndo || stack.canRedo, false);
  for (let i = 0; i < 600; i++) stack.push(action("x" + i));
  let undone = 0;
  while (stack.undo()) undone++;
  assert.equal(undone, 500, "history is capped");
});

// --- 6x6 ----------------------------------------------------------------------------

test("a 6x6 grid has boxes of 2 rows by 3 columns and 12 peers per cell", () => {
  const geo = geometry(6);
  assert.deepEqual([geo.size, geo.cells, geo.boxRows, geo.boxCols], [6, 36, 2, 3]);
  assert.ok(geo.peers.every(p => p.length === 12));
  const boxes = Array.from({ length: 6 }, () => new Set());
  for (let c = 0; c < 36; c++) boxes[geo.boxOf(c)].add(c);
  assert.ok(boxes.every(b => b.size === 6), "six boxes of six cells");
  assert.equal(geo.boxOf(0), geo.boxOf(8), "rows 0-1, columns 0-2 share a box");
  assert.notEqual(geo.boxOf(0), geo.boxOf(3));
  assert.notEqual(geo.boxOf(0), geo.boxOf(12));
  assert.equal(geometry(9).peers[0].length, 20);
});

test("6x6 puzzles are valid, unique, deterministic and keep fewer givens when harder", () => {
  const rowsOk = (g, n) => Array.from({ length: n }, (_, i) => i).every(i => new Set(g.slice(i * n, i * n + n)).size === n);
  const colsOk = (g, n) => Array.from({ length: n }, (_, i) => i).every(i => new Set(Array.from({ length: n }, (_, r) => g[r * n + i])).size === n);
  const boxesOk = g => { const geo = geometry(6); return [0, 1, 2, 3, 4, 5].every(b => new Set(g.filter((_, c) => geo.boxOf(c) === b)).size === 6); };
  for (const difficulty of ["easy", "medium", "hard"]) {
    for (const seed of [1, 77, 123456789]) {
      const { givens, solution } = generatePuzzle(seed, difficulty, 6);
      assert.equal(solution.length, 36);
      assert.ok(rowsOk(solution, 6) && colsOk(solution, 6) && boxesOk(solution), `${difficulty}/${seed}: valid grid`);
      assert.ok(solution.every(d => d >= 1 && d <= 6));
      assert.equal(countSolutions(givens, 2), 1, `${difficulty}/${seed}: unique`);
      givens.forEach((d, i) => d && assert.equal(d, solution[i]));
      assert.equal(givens.filter(Boolean).length, GIVENS_BY_SIZE[6][difficulty]);
    }
  }
  assert.deepEqual(generatePuzzle(5, "medium", 6), generatePuzzle(5, "medium", 6));
  assert.notDeepEqual(generatePuzzle(5, "medium", 6).solution, generatePuzzle(6, "medium", 6).solution);
});

test("a 6x6 round accepts digits 1-6 in 36 cells and completes when all are right", () => {
  const round = new Round(1, 3, "easy", "check", 6);
  assert.equal(round.cells, 36);
  const cell = round.puzzle.givens.findIndex(d => d === 0);
  assert.equal(round.applyFill(cell, 7, "ann", 1), "ignored");
  assert.equal(round.applyFill(36, 1, "ann", 1), "ignored");
  for (let c = 0; c < 36; c++) round.applyFill(c, round.puzzle.solution[c], "ann", c);
  assert.equal(round.isComplete(), true);
  assert.equal(round.values().length, 36);
  // A snapshot of a 9x9 round with cell numbers beyond 35 is cut down to what fits.
  const small = new Round(1, 3, "easy", "check", 6);
  small.merge({ claims: [[40, "x", 1, 3], [cell, "x", 1, 9]], mistakes: [] });
  assert.equal(small.filledCount(), small.puzzle.givens.filter(Boolean).length);
  assert.equal(cornerSlot(5, 6).side, "right");
});

test("a right digit can be taken back by whoever put it there, and the cell earns no more points", () => {
  for (const mode of ["check", "free"]) {
    const a = new Round(1, 5, "easy", mode), b = new Round(1, 5, "easy", mode);
    const cell = a.puzzle.givens.indexOf(0), digit = a.puzzle.solution[cell];
    a.applyFill(cell, digit, "ann", 10);
    b.applyFill(cell, digit, "ann", 10, undefined, 0);
    assert.equal(a.applyFill(cell, 0, "bob", 11), "ignored", "not somebody else's");
    assert.equal(b.applyFill(cell, 0, "bob", 11, undefined, 1), "ignored");
    assert.equal(a.applyFill(cell, 0, "ann", 12), "erased");
    assert.deepEqual([a.value(cell), a.takenBack(cell)], [0, 1]);
    assert.equal(b.applyFill(cell, 0, "ann", 12, undefined, 1), "erased");
    assert.equal(b.value(cell), 0);
    // What somebody who was away still knows does not bring it back.
    const stale = new Round(1, 5, "easy", mode);
    stale.applyFill(cell, digit, "ann", 10);
    a.merge(stale.snapshot());
    assert.equal(a.value(cell), 0);
    stale.merge(JSON.parse(JSON.stringify(a.snapshot())));
    assert.equal(stale.value(cell), 0);
    // Filled in again, by anybody: the digit is there, without points.
    assert.equal(a.applyFill(cell, digit, "bob", 13), "correct");
    b.merge(JSON.parse(JSON.stringify(a.snapshot())));
    assert.equal(b.value(cell), digit);
    assert.equal(b.scores().reduce((n, s) => n + s.correct, 0), 0);
  }
});

test("a turn and the last digit of a solved puzzle cannot be taken back", () => {
  const round = new Round(1, 5, "easy");
  const empty = round.puzzle.givens.map((d, c) => (d ? -1 : c)).filter(c => c >= 0);
  round.applyFill(empty[0], round.puzzle.solution[empty[0]], "ann", 1, { ms: 5, seq: 1 });
  assert.equal(round.applyFill(empty[0], 0, "ann", 2), "ignored");
  for (const c of empty.slice(1)) round.applyFill(c, round.puzzle.solution[c], "ann", 3);
  assert.ok(round.isComplete());
  assert.equal(round.applyFill(empty[1], 0, "ann", 4), "ignored");
});
