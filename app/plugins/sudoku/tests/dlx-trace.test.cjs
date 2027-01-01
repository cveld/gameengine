"use strict";

// The recording of a search: the same moves as the search itself, forwards and backwards.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const load = require("../../../tests/helpers/load-typescript.cjs");

const src = file => path.join(__dirname, "..", "src", file);
const { Dlx, GRIDS, HARD_PUZZLES, readPuzzle } = load(src("dlx.ts"));
const { Trace, PSEUDOCODE } = load(src("dlx-trace.ts"));
const state = m => JSON.stringify([m.left, m.right, m.up, m.down, m.count, m.hidden, m.covered, m.chosen]);
const grid = GRIDS[9], givens = readPuzzle(HARD_PUZZLES[0]).values;
const record = (limit) => {
  const trace = new Trace(grid, givens, true, limit);
  trace.record();
  return trace;
};

test("seeking gives the state the search itself is in, from either side", () => {
  const trace = record();
  const live = new Dlx(grid);
  live.give(givens);
  const states = [state(live)], steps = [];
  const run = live.search(true);
  for (let next = run.next(); !next.done; next = run.next()) {
    steps.push(next.value.type);
    states.push(state(live));
  }
  assert.equal(trace.length, steps.length);
  assert.ok(trace.complete);
  for (const p of [0, 1, 500, trace.length, 37, 36, 4000, 0, 2000]) {
    trace.seek(p);
    assert.equal(state(trace.matrix), states[p], `position ${p}`);
  }
  trace.seek(-5);
  assert.equal(trace.position, 0);
  assert.deepEqual(steps.map((_, i) => trace.move(i + 1).type), steps);
});

test("the stack, the pseudocode line and the events follow the search", () => {
  const trace = record();
  for (let p = 1; p <= trace.length; p++) {
    trace.seek(p);
    const step = trace.move(p), stack = trace.stack();
    // The rows in the solution are the active ones of the stack.
    const active = stack.filter(c => c.active).map(c => c.rows[c.index]);
    assert.deepEqual(trace.matrix.chosen.slice(trace.matrix.chosen.length - active.length), active, `stack at ${p}`);
    assert.equal(trace.depthAt(p), active.length);
    assert.ok(trace.lineOf(p) > 0 && trace.lineOf(p) < PSEUDOCODE.length);
    if (step.type === "choose") assert.equal(stack.at(-1).column, step.column);
  }
  const { guess, dead, retreat, solved } = trace.events;
  assert.ok(guess.every(p => trace.move(p).type === "choose" && trace.move(p).count > 1) && guess.length > 10);
  assert.ok(dead.every(p => trace.typeAt(p) === "dead"));
  assert.equal(retreat.length, 1);
  assert.equal(trace.typeAt(retreat[0]), "remove");
  assert.deepEqual(solved, [trace.length]);
  assert.equal(trace.eventFrom("dead", 0, 1), dead[0]);
  assert.equal(trace.eventFrom("dead", trace.length, -1), dead.at(-1));
  assert.equal(trace.eventFrom("dead", dead[0], -1), undefined);
});

test("a search longer than the limit is recorded up to there", () => {
  const trace = record(100);
  assert.equal(trace.length, 100);
  assert.ok(!trace.complete);
  trace.seek(1e9);
  assert.equal(trace.position, 100);
});

test("recording in pieces gives the same as in one go", () => {
  const whole = record(), parts = new Trace(grid, givens, true);
  assert.equal(parts.length, 0);
  let pieces = 0;
  while (!parts.record(0)) {
    pieces++;
    assert.equal(parts.length, pieces * 500);
    assert.ok(!parts.complete);
    // What is there can be looked at, while the rest is still to come.
    parts.seek(parts.length);
    parts.seek(0);
  }
  assert.ok(pieces > 5);
  assert.equal(parts.length, whole.length);
  assert.deepEqual(parts.events, whole.events);
  parts.seek(whole.length);
  whole.seek(whole.length);
  assert.equal(state(parts.matrix), state(whole.matrix));
});
