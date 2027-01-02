"use strict";

// "Past solves": the puzzles this browser played and the times scored on them.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const load = require("../../../tests/helpers/load-typescript.cjs");

const store = new Map();
const storage = {
  readJson: (key, fallback) => (store.has(key) ? JSON.parse(store.get(key)) : fallback),
  writeJson: (key, value) => store.set(key, JSON.stringify(value))
};
const { loadHistory, recordPlay, withRaceBests, HISTORY_MAX_PUZZLES } = load(path.join(__dirname, "..", "src", "sudoku.history.ts"), { "@/engine/storage": storage });

const A = "puzzle=9-easy-1", B = "race=9-easy-03";

test("a puzzle is kept once, with every time scored on it, the last played first", () => {
  store.clear();
  recordPlay(A, undefined, 1);
  recordPlay(B, { id: "x", at: 2, ms: 5000, mistakes: 1 }, 2);
  recordPlay(A, { id: "y", at: 3, ms: 9000, mistakes: 0, players: 2 }, 3);
  // The same solve seen again (after a reload) changes nothing.
  recordPlay(B, { id: "x", at: 4, ms: 5000, mistakes: 1 }, 4);
  recordPlay(A, { id: "z", at: 5, ms: 7000, mistakes: 0, players: 1 }, 5);
  assert.deepEqual(loadHistory().map(p => [p.query, p.at, p.solves.map(s => s.ms)]), [[A, 5, [7000, 9000]], [B, 2, [5000]]]);
  assert.deepEqual(loadHistory()[0].solves.map(s => s.players), [undefined, 2]);
});

test("the history is bounded and ignores nonsense", () => {
  store.clear();
  for (let i = 0; i < HISTORY_MAX_PUZZLES + 5; i++) recordPlay(`puzzle=9-easy-${i.toString(36)}`, undefined, i);
  assert.equal(loadHistory().length, HISTORY_MAX_PUZZLES);
  store.set("sudokuHistory", JSON.stringify([{ query: "puzzle=x", at: 1 }, { query: "race=7-easy-01", at: 1 }, null, { query: A, at: 1, solves: [{ ms: "fast" }] }]));
  assert.deepEqual(loadHistory(), [{ query: A, at: 1, solves: [] }]);
});

test("race times from before the history are listed too, without a date", () => {
  const rows = withRaceBests([{ query: A, at: 7, solves: [] }, { query: B, at: 8, solves: [] }], { "9-easy-03": { ms: 1000, mistakes: 1 } });
  assert.deepEqual(rows.map(p => [p.query, p.at, p.solves.map(s => s.ms)]), [[A, 7, []], [B, 0, [31000]]]);
});
