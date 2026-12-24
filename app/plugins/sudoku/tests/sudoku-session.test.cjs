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
  const round = new Round(3, 99, "hard", "free", 6);
  const cell = round.puzzle.givens.findIndex(d => d === 0);
  round.applyFill(cell, round.puzzle.solution[cell], "me", NOW - 5);
  return {
    room: "ABCD", name: "Carl", clientId: "me", joinedAt: NOW - 1000,
    round: { n: 3, seed: 99, difficulty: "hard", mode: "free", size: 6, start: "together", seriesTotal: 5, seriesIndex: 2, seriesSeed: 1234 },
    snapshot: round.snapshot(), phase: "playing", epoch: 3, ready: false, results: [[1, [["me", 120], ["you", 80]]]], scoresFrom: 2,
    players: [{ clientId: "me", name: "Carl", joinedAt: NOW - 1000, ready: false, racing: false }, { clientId: "you", name: "Dee", joinedAt: NOW - 900, ready: true, racing: false }],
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

test("the clock of the room's puzzle is saved with the session and must make sense", () => {
  store.clear();
  assert.deepEqual(
    (({ startedAt, finishedAt }) => ({ startedAt, finishedAt }))(save({ ...good(), startedAt: NOW - 90_000, finishedAt: NOW - 30_000 })),
    { startedAt: NOW - 90_000, finishedAt: NOW - 30_000 }
  );
  const without = save(good());
  assert.equal(without.startedAt, undefined, "older sessions have no clock");
  assert.equal(save({ ...good(), startedAt: NOW + 5000 }).startedAt, undefined, "a start in the future is nonsense");
  assert.equal(save({ ...good(), startedAt: "yesterday", finishedAt: -3 }).finishedAt, undefined);
});

test("the rooms joined earlier are remembered, latest first, and forgotten", () => {
  store.clear();
  assert.deepEqual(session.loadRooms(NOW), []);
  session.rememberRoom("AAAA", NOW - 3000);
  session.rememberRoom("BBBB", NOW - 2000);
  session.rememberRoom("AAAA", NOW - 1000);
  assert.deepEqual(session.loadRooms(NOW).map(r => r.room), ["AAAA", "BBBB"]);
  session.forgetRoom("AAAA", NOW);
  assert.deepEqual(session.loadRooms(NOW).map(r => r.room), ["BBBB"]);
  assert.deepEqual(session.loadRooms(NOW + 40 * 24 * 3600_000), [], "a room not visited for a month is dropped");
  for (let i = 0; i < 9; i++) session.rememberRoom(`R${i}`, NOW - 100 + i);
  assert.equal(session.loadRooms(NOW).length, 6, "the list is short");
  store.set("sudokuRooms", JSON.stringify([{ room: "<b>", at: NOW }, { room: "OK", at: NOW }, 5]));
  assert.deepEqual(session.loadRooms(NOW).map(r => r.room), ["OK"]);
});

test("the race in progress is saved and validated", () => {
  store.clear();
  assert.equal(session.loadRace(NOW), undefined);
  const snapshot = good().snapshot;
  const saved = { puzzle: "9-easy-03", snapshot, startedAt: NOW - 60_000, marks: { round: "1:5", cells: [[4, [1], [], []]] }, active: true, savedAt: NOW - 10 };
  session.saveRace(saved);
  assert.deepEqual(session.loadRace(NOW), saved);
  // A paused clock keeps where it stopped.
  session.saveRace({ ...saved, overview: true });
  assert.equal(session.loadRace(NOW).overview, true);
  session.saveRace({ ...saved, pausedAt: NOW - 30_000 });
  assert.equal(session.loadRace(NOW).pausedAt, NOW - 30_000);
  session.saveRace({ ...saved, pausedAt: NOW - 120_000 });
  assert.equal(session.loadRace(NOW).pausedAt, undefined, "a pause before the start is nonsense");
  // Without a puzzle in progress only the screen we were on is kept.
  session.saveRace({ active: true, savedAt: NOW - 10 });
  assert.deepEqual(session.loadRace(NOW), { active: true, savedAt: NOW - 10 });
  session.saveRace({ ...saved, puzzle: "9-easy-99" });
  assert.deepEqual(session.loadRace(NOW), { active: true, savedAt: NOW - 10 }, "an unknown puzzle is no puzzle");
  session.saveRace({ ...saved, startedAt: NOW + 1e9 });
  assert.equal(session.loadRace(NOW).puzzle, undefined, "a clock that starts in the future is dropped");
  session.saveRace({ ...saved, savedAt: NOW - 25 * 3600_000 });
  assert.equal(session.loadRace(NOW), undefined, "a day old");
  store.set("sudokuRace", "{{{");
  assert.equal(session.loadRace(NOW), undefined);
  session.clearRace();
  assert.equal(session.loadRace(NOW), undefined);
});

test("a player that is racing says so, and it defaults to not racing", () => {
  const p = { clientId: "a", name: "Ann", joinedAt: 1 };
  assert.equal(wire.cleanPlayer(p).racing, false);
  assert.equal(wire.cleanPlayer({ ...p, racing: true }).racing, true);
  assert.equal(wire.cleanPlayer({ ...p, racing: "yes" }).racing, false);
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

test("rounds and payloads from other clients are validated; missing fields mean a free-to-join single 9x9 puzzle", () => {
  assert.deepEqual(wire.cleanSpec({ n: 1, seed: 7, difficulty: "easy" }),
    { n: 1, seed: 7, difficulty: "easy", mode: "check", size: 9, start: "free", seriesTotal: 1, seriesIndex: 1, seriesSeed: 7 });
  const full = { n: 4, seed: 7, difficulty: "hard", mode: "free", size: 6, start: "together", seriesTotal: 5, seriesIndex: 4, seriesSeed: 99 };
  assert.deepEqual(wire.cleanSpec(full), full);
  for (const bad of [{ n: 1.5 }, { seed: 2 ** 32 }, { size: 7 }, { start: "now" }, { seriesTotal: 3 }, { seriesIndex: 6 }, { seriesIndex: 0 }, { seriesSeed: -1 }, { mode: "cheat" }, { difficulty: "x" }]) {
    assert.equal(wire.cleanSpec({ ...full, ...bad }), undefined, JSON.stringify(bad));
  }
  assert.equal(wire.cleanSpec(null), undefined);
  assert.equal(wire.cleanSnapshot({ claims: [], mistakes: "x" }), undefined);
  assert.equal(wire.cleanSnapshot({ claims: Array(200).fill([0, "a", 1]), mistakes: [] }).claims.length, 81);
  assert.equal(wire.cleanPlayer({ clientId: "a", name: "  ", joinedAt: 1 }).name, "Player");
  assert.equal(wire.cleanPlayer({ clientId: "a", name: "x", joinedAt: "1" }), undefined);
  assert.equal(wire.cleanPlayer({ clientId: "a", name: "x", joinedAt: 1, ready: "yes" }).ready, false, "only true means ready");
  assert.deepEqual(wire.cleanPhase("countdown", 4), { phase: "countdown", epoch: 4 });
  assert.equal(wire.cleanPhase("later", 4), undefined);
  assert.equal(wire.cleanPhase("playing", -1), undefined);
});

test("series results and lobby announcements are validated", () => {
  assert.deepEqual(wire.cleanResults([[1, [["a", 120], ["b", 3]]], [2, [["a", -5], [7, 1]]], [0, []], [1e6 + 1, []], "x"]), { 1: { a: 120, b: 3 }, 2: {} });
  assert.deepEqual(wire.cleanResults("nope"), {});
  const game = { code: "AB12", host: "Carl", size: 6, start: "together", seriesTotal: 5, seriesIndex: 2, difficulty: "easy", mode: "free", players: 3, phase: "waiting", open: true };
  assert.deepEqual(wire.cleanLobbyGame(game), game);
  for (const bad of [{ code: "ab 12" }, { size: 7 }, { start: "x" }, { seriesTotal: 2 }, { seriesIndex: 9 }, { players: -1 }, { phase: "done" }, { mode: "x" }]) {
    assert.equal(wire.cleanLobbyGame({ ...game, ...bad }), undefined, JSON.stringify(bad));
  }
  assert.equal(wire.cleanLobbyGame({ ...game, open: "yes" }).open, false);
});

test("the puzzle number scores count from is validated", () => {
  assert.equal(wire.cleanScoresFrom(7), 7);
  for (const bad of [undefined, null, -1, 0.5, "3", 1e9, NaN]) assert.equal(wire.cleanScoresFrom(bad), 0, String(bad));
  assert.equal(save({ ...good(), scoresFrom: "x" }).scoresFrom, 0);
  assert.equal(save({ ...good(), scoresFrom: 5 }).scoresFrom, 5);
});

test("results of many puzzles (New puzzle) are kept per round, newest first, and validated", () => {
  const results = {};
  for (let n = 1; n <= 250; n++) results[n] = { me: n };
  const sent = wire.resultsToWire(results);
  assert.equal(sent.length, 200);
  assert.equal(sent[0][0], 250, "the newest puzzle goes first");
  assert.deepEqual(Object.keys(wire.cleanResults([[40, [["me", 5]]], [0, [["me", 5]]], [2000000, [["me", 5]]]])), ["40"], "round numbers are 1..1e6");
});
