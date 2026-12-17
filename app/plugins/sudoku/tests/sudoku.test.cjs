"use strict";

// Unit tests of the multiplayer Sudoku logic (generator and shared round state).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const load = require("../../../tests/helpers/load-typescript.cjs");

const logic = load(path.join(__dirname, "..", "src", "sudoku.logic.ts"));
const { generatePuzzle, countSolutions, Round, supersedes, GIVENS, POINTS_CORRECT, POINTS_MISTAKE } = logic;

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
