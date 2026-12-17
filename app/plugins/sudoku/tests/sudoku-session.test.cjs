"use strict";

// The saved room session and the wire validation: what comes from localStorage or
// from other clients is checked before use.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const load = require("../../../tests/helpers/load-typescript.cjs");

const store = new Map();
const storage = {
  readJson: (key, fallback) => { try { return store.has(key) ? JSON.parse(store.get(key)) : fallback; } catch { return fallback; } },
  writeJson: (key, value) => store.set(key, JSON.stringify(value))
};
const src = file => path.join(__dirname, "..", "src", file);
const wire = load(src("sudoku.wire.ts"));
const session = load(src("sudoku.session.ts"), { "@/engine/storage": storage });
const { Round } = load(src("sudoku.logic.ts"));

const NOW = 1_800_000_000_000;
const good = () => {
  const round = new Round(3, 99, "hard", "free");
  const cell = round.puzzle.givens.findIndex(d => d === 0);
  round.applyFill(cell, round.puzzle.solution[cell], "me", NOW - 5);
  return {
    room: "ABCD", name: "Carl", clientId: "me", joinedAt: NOW - 1000,
    round: { n: 3, seed: 99, difficulty: "hard", mode: "free" }, snapshot: round.snapshot(),
    players: [{ clientId: "me", name: "Carl", joinedAt: NOW - 1000 }, { clientId: "you", name: "Dee", joinedAt: NOW - 900 }],
    marks: { round: "3:99", cells: [[4, [1, 3], [2], [0, 5]]] }, savedAt: NOW - 10
  };
};
const save = value => (store.set("sudokuSession", JSON.stringify(value)), session.loadSession(NOW));

test("a saved session is restored as it was saved", () => {
  store.clear();
  assert.equal(session.loadSession(NOW), undefined);
  const saved = good();
  session.saveSession(saved);
  assert.deepEqual(session.loadSession(NOW), saved);
  session.clearSession();
  assert.equal(session.loadSession(NOW), undefined);
});

test("stale, malformed or tampered sessions are ignored", () => {
  assert.equal(save({ ...good(), savedAt: NOW - session.SESSION_MAX_AGE_MS - 1 }), undefined, "a day old");
  assert.equal(save({ ...good(), savedAt: NOW + 3_600_000 }), undefined, "from the future");
  assert.equal(save({ ...good(), room: "abc d" }), undefined);
  assert.equal(save({ ...good(), name: "  " }), undefined);
  assert.equal(save({ ...good(), clientId: "" }), undefined);
  assert.equal(save({ ...good(), round: { n: -1, seed: 1, difficulty: "easy", mode: "check" } }), undefined);
  assert.equal(save({ ...good(), round: { n: 1, seed: 1, difficulty: "impossible", mode: "check" } }), undefined);
  assert.equal(save({ ...good(), round: { n: 1, seed: 1, difficulty: "easy", mode: "cheat" } }), undefined);
  assert.equal(save({ ...good(), snapshot: { claims: "x", mistakes: [] } }), undefined);
  store.set("sudokuSession", "{not json");
  assert.equal(session.loadSession(NOW), undefined);
  store.set("sudokuSession", "42");
  assert.equal(session.loadSession(NOW), undefined);
});

test("bad parts are cleaned instead of rejecting the whole session", () => {
  const loaded = save({
    ...good(), name: "A".repeat(50),
    players: [{ clientId: "me", name: "Carl", joinedAt: 1 }, { clientId: "", name: "x", joinedAt: 1 }, "junk"],
    marks: { round: "3:99", cells: [[4, [1], [2], [0]], [99, [1], [], []], [5, [10], [], []], [6, "x", [], []], [7, [], [], []]] }
  });
  assert.equal(loaded.name.length, 20);
  assert.deepEqual(loaded.players.map(p => p.clientId), ["me"]);
  assert.deepEqual(loaded.marks.cells.map(c => c[0]), [4, 7]);
  assert.equal(save({ ...good(), marks: { round: 5, cells: [] } }).marks, undefined);
});

test("rounds and payloads from other clients are validated; the mode defaults to check", () => {
  assert.deepEqual(wire.cleanNewGame({ n: 1, seed: 7, difficulty: "easy" }), { n: 1, seed: 7, difficulty: "easy", mode: "check" });
  assert.equal(wire.cleanNewGame({ n: 1, seed: 7, difficulty: "easy", mode: "free" }).mode, "free");
  assert.equal(wire.cleanNewGame({ n: 1.5, seed: 7, difficulty: "easy" }), undefined);
  assert.equal(wire.cleanNewGame({ n: 1, seed: 2 ** 32, difficulty: "easy" }), undefined);
  assert.equal(wire.cleanNewGame(null), undefined);
  assert.equal(wire.cleanSnapshot({ claims: [], mistakes: "x" }), undefined);
  assert.equal(wire.cleanSnapshot({ claims: Array(200).fill([0, "a", 1]), mistakes: [] }).claims.length, 81);
  assert.equal(wire.cleanPlayer({ clientId: "a", name: "  ", joinedAt: 1 }).name, "Player");
  assert.equal(wire.cleanPlayer({ clientId: "a", name: "x", joinedAt: "1" }), undefined);
});
