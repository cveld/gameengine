"use strict";

// Dancing links: the exact cover matrix, the search and its undoing.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const load = require("../../../tests/helpers/load-typescript.cjs");

const src = file => path.join(__dirname, "..", "src", file);
const { Dlx, GRIDS, HARD_PUZZLES, readPuzzle, smallPuzzle } = load(src("dlx.ts"));
const logic = load(src("sudoku.logic.ts"));
const links = m => JSON.stringify([m.left, m.right, m.up, m.down, m.count, m.hidden]);

test("the matrix has a column per constraint and four ones per option", () => {
  const m = new Dlx(GRIDS[9]);
  assert.equal(m.columns, 324);
  assert.equal(m.options.length, 729);
  assert.ok(m.count.slice(1, 325).every(n => n === 9));
});

test("a column knows what it is about on the grid", () => {
  const m = new Dlx(GRIDS[9]);
  const head = name => Array.from({ length: m.columns }, (_, i) => i + 1).find(c => m.columnName(c) === name);
  const column = head("3 in column 5"), about = m.constraint(column);
  assert.equal(about.kind, 2);
  assert.deepEqual(about.cells, [4, 13, 22, 31, 40, 49, 58, 67, 76]);
  assert.ok(about.options.length === 9 && about.options.every(o => o.digit === 3 && about.cells.includes(o.cell)));
  // A covered column still knows where its digit could go.
  m.cover(column);
  assert.equal(m.constraint(column).options.length, 9);
  assert.deepEqual(m.constraint(head("3 in box 5")).cells, [30, 31, 32, 39, 40, 41, 48, 49, 50]);
  assert.deepEqual(m.constraint(head("cell r2c3 is filled")).cells, [11]);
});

test("uncovering restores every link", () => {
  const m = new Dlx(GRIDS[4]), before = links(m);
  for (const c of [1, 20, 40]) m.cover(c);
  assert.notEqual(links(m), before);
  for (const c of [40, 20, 1]) m.uncover(c);
  assert.equal(links(m), before);
});

test("it solves the game's puzzles, with and without the fewest-options rule", () => {
  for (const [size, seed] of [[6, 3], [9, 42]]) {
    const puzzle = logic.generatePuzzle(seed, "hard", size);
    for (const smallest of [true, false]) {
      const m = new Dlx(GRIDS[size]);
      assert.ok(m.give(puzzle.givens));
      let step, last;
      for (const run = m.search(smallest); !(step = run.next()).done;) last = step.value;
      assert.equal(step.value, true);
      assert.equal(last.type, "solved");
      assert.deepEqual(m.values(), puzzle.solution);
    }
  }
});

test("a small puzzle has one solution, and clashing givens are refused", () => {
  const puzzle = smallPuzzle(GRIDS[4], 5, logic.mulberry32(7));
  const m = new Dlx(GRIDS[4]);
  assert.ok(m.give(puzzle));
  assert.equal(m.countSolutions(2), 1);
  assert.equal(new Dlx(GRIDS[4]).give([1, 1]), false);
});

test("a puzzle from the address is read only when it makes sense", () => {
  assert.deepEqual(readPuzzle("1000000000000002"), { size: 4, values: [1, ...Array(14).fill(0), 2] });
  for (const bad of [null, "", "12", "5000000000000000", "1100000000000000", "x".repeat(16)]) assert.equal(readPuzzle(bad), undefined, String(bad));
});

test("the hard puzzles have one solution and make the search go back hundreds of times", () => {
  for (const text of HARD_PUZZLES) {
    const { size, values } = readPuzzle(text);
    const m = new Dlx(GRIDS[size]);
    m.give(values);
    assert.equal(m.countSolutions(2), 1, text);
    let backtracks = 0;
    for (const step of m.search(true)) if (step.type === "remove") backtracks++;
    assert.ok(backtracks > 200, `${text}: ${backtracks}`);
  }
});
