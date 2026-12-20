"use strict";

// Races: the fixed set of puzzles, the times, the client of the race times server (with a stubbed
// fetch) and the pure rules of the server function (api/src/racetimes-logic.ts).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const load = require("../../../tests/helpers/load-typescript.cjs");

const store = new Map();
const storage = {
  readJson: (key, fallback) => { try { return store.has(key) ? JSON.parse(store.get(key)) : fallback; } catch { return fallback; } },
  writeJson: (key, value) => (value === null ? store.delete(key) : store.set(key, JSON.stringify(value))),
  readText: key => (store.has(key) ? store.get(key) : null),
  writeText: (key, value) => (value === null ? store.delete(key) : store.set(key, value))
};
let counter = 0;
const observable = { newId: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}` };
const src = file => path.join(__dirname, "..", "src", file);
const race = load(src("sudoku.race.ts"));
const times = load(src("sudoku.racetimes.ts"), { "@/engine/storage": storage, "@/engine/observable": observable });
const { Round } = load(src("sudoku.logic.ts"));
const api = load(path.join(__dirname, "..", "..", "..", "..", "api", "src", "racetimes-logic.ts"));

test("puzzles are identified by size, difficulty and number, and their seeds never change", () => {
  const ref = { size: 9, difficulty: "easy", number: 1 };
  assert.equal(race.puzzleId(ref), "9-easy-01");
  assert.deepEqual(race.parsePuzzleId("6-hard-12"), { size: 6, difficulty: "hard", number: 12 });
  for (const bad of ["9-easy-13", "9-easy-00", "7-easy-01", "9-expert-01", "9-easy-1", "x", 5, undefined]) assert.equal(race.parsePuzzleId(bad), undefined, String(bad));
  // Recorded times belong to these puzzles: if one of these changes, every old time would be for another puzzle.
  assert.equal(race.puzzleSeed(ref), 2960892875);
  assert.equal(race.puzzleSeed({ size: 9, difficulty: "hard", number: 12 }), 60428863);
  assert.equal(race.puzzleSeed({ size: 6, difficulty: "medium", number: 5 }), 622816034);
  const seeds = new Set(["6", "9"].flatMap(s => ["easy", "medium", "hard"].flatMap(d => race.puzzleSet(Number(s), d).map(p => race.puzzleSeed(p)))));
  assert.equal(seeds.size, 2 * 3 * race.PUZZLES_PER_SET, "every puzzle has its own seed");
  // Everybody gets the same digits.
  const a = new Round(1, race.puzzleSeed(ref), "easy", "check", 9), b = new Round(7, race.puzzleSeed(ref), "easy", "check", 9);
  assert.deepEqual(a.puzzle.givens, b.puzzle.givens);
  assert.deepEqual(race.parseSetId("9-hard"), { size: 9, difficulty: "hard" });
  assert.equal(race.setId({ size: 6, difficulty: "easy" }), "6-easy");
  for (const bad of ["9-hard-01", "9", "7-easy", "9-x", undefined]) assert.equal(race.parseSetId(bad), undefined, String(bad));
  assert.deepEqual(race.nextPuzzle({ ...ref, number: 12 }), { ...ref, number: 1 }, "wraps around");
});

test("a time is the clock plus 30 seconds per mistake, shown as m:ss", () => {
  assert.equal(race.raceScore({ ms: 100_000, mistakes: 2 }), 160_000);
  assert.ok(race.better({ ms: 130_000, mistakes: 0 }, { ms: 100_000, mistakes: 2 }), "mistakes cost time");
  assert.ok(race.better({ ms: 100_000, mistakes: 1 }, { ms: 130_000, mistakes: 0 }), "the same score: the faster clock");
  assert.equal(race.better({ ms: 5, mistakes: 0 }, { ms: 5, mistakes: 0 }), false);
  assert.equal(race.formatTime(0), "0:00");
  assert.equal(race.formatTime(83_999), "1:23");
  assert.equal(race.formatTime(3_723_000), "1:02:03");
  assert.equal(race.formatTime(-5), "0:00");
});

test("this browser keeps its player id and its best times, and what could not be sent", async () => {
  store.clear();
  const id = times.playerId();
  assert.match(id, /^[A-Za-z0-9-]{8,40}$/);
  assert.equal(times.playerId(), id, "the same every time");
  store.set("sudokuPlayerId", "x");
  assert.notEqual(times.playerId(), "x", "a malformed id is replaced");

  assert.ok(times.recordBest("9-easy-01", { ms: 100_000, mistakes: 0 }));
  assert.equal(times.recordBest("9-easy-01", { ms: 120_000, mistakes: 0 }), false, "slower");
  assert.ok(times.recordBest("9-easy-01", { ms: 90_000, mistakes: 0 }));
  assert.deepEqual(times.loadBests(), { "9-easy-01": { ms: 90_000, mistakes: 0 } });
  store.set("sudokuRaceBests", JSON.stringify({ "9-easy-01": { ms: 1, mistakes: 0 }, "nope": { ms: 1, mistakes: 0 }, "9-easy-02": { ms: "x" } }));
  assert.deepEqual(Object.keys(times.loadBests()), ["9-easy-01"], "garbage is dropped");
});

test("a time is sent to the server; when that fails it is kept and sent later", async () => {
  store.clear();
  const calls = [];
  let up = false;
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (!up) throw new Error("offline");
    return { ok: true, json: async () => ({ puzzle: "9-easy-01", count: 1, rows: [], improved: true }) };
  };
  const sent = await times.submitTime("9-easy-01", "Ann", { ms: 80_000, mistakes: 1 });
  assert.equal(sent, undefined);
  assert.equal(times.loadPending().length, 1, "kept for later");
  assert.deepEqual(times.loadBests(), { "9-easy-01": { ms: 80_000, mistakes: 1 } }, "and remembered as our best");
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual([body.puzzle, body.name, body.ms, body.mistakes, body.playerId], ["9-easy-01", "Ann", 80_000, 1, times.playerId()]);
  assert.equal(calls[0].init.method, "POST");
  assert.match(calls[0].init.headers["Content-Type"], /^text\/plain/, "a simple request: no preflight");

  up = true;
  await times.flushPending();
  assert.equal(times.loadPending().length, 0);
  assert.equal(calls.length, 2);
  const board = await times.fetchBoard("9-easy-01");
  assert.equal(board.count, 1);
  assert.ok(calls[2].url.includes("puzzle=9-easy-01") && calls[2].url.includes("player="), calls[2].url);
  await times.fetchSummary(6, "hard");
  assert.ok(calls[3].url.includes("category=6-hard"));
  global.fetch = async () => ({ ok: false, json: async () => ({}) });
  assert.equal(await times.fetchBoard("9-easy-01"), undefined, "an error answer is nothing");
  delete global.fetch;
});

test("a racing player says which puzzle and who they are on the server, and it is validated", () => {
  const wire = load(src("sudoku.wire.ts"));
  const p = { clientId: "a", name: "Ann", joinedAt: 1, racing: true, race: { puzzle: "6-easy-05", progress: 40 }, racerId: "11111111-2222" };
  assert.deepEqual(wire.cleanPlayer(p), { ...p, ready: false });
  assert.deepEqual(wire.cleanPlayer({ ...p, race: { puzzle: "6-easy-99", progress: 101, ms: -1, mistakes: 0 } }).race, {}, "bad parts are dropped");
  assert.deepEqual(wire.cleanPlayer({ ...p, race: { puzzle: "9-hard-12", progress: 100, ms: 83000, mistakes: 2 } }).race, { puzzle: "9-hard-12", progress: 100, ms: 83000, mistakes: 2 });
  assert.equal(wire.cleanPlayer({ ...p, racing: false }).race, undefined, "no race status without racing");
  assert.equal(wire.cleanPlayer({ ...p, racerId: "x y" }).racerId, undefined);
  assert.deepEqual(api.parsePlayers("11111111-2222,bad id,11111111-2222,33333333-4444"), ["11111111-2222", "33333333-4444"]);
  assert.equal(api.parsePlayers("nope"), undefined);
  assert.equal(api.parsePlayers(undefined), undefined);
  assert.equal(api.parsePlayers(Array.from({ length: 40 }, (_, i) => `player-${String(i).padStart(4, "0")}`).join(",")).length, 32, "at most a room's worth");
});

test("the server only accepts plausible results and ranks them", () => {
  const ok = { puzzle: "9-easy-03", playerId: "11111111-2222", name: "  Ann <b> ", ms: 95_000, mistakes: 1 };
  assert.deepEqual(api.validate(ok), { result: { ...ok, name: "Ann b" } });
  const refused = patch => api.validate({ ...ok, ...patch }).error;
  assert.ok(refused({ puzzle: "9-easy-13" }));
  assert.ok(refused({ puzzle: "9-easy-3" }));
  assert.ok(refused({ puzzle: "5-easy-03" }));
  assert.ok(refused({ playerId: "short" }));
  assert.ok(refused({ playerId: "has spaces in it okay" }));
  assert.ok(refused({ name: "   " }));
  assert.ok(refused({ ms: 5000 }), "faster than a 9x9 can be solved");
  assert.equal(api.validate({ ...ok, puzzle: "6-easy-03", ms: 9000 }).error, undefined, "but fine for a 6x6");
  assert.ok(refused({ ms: 1e9 }));
  assert.ok(refused({ ms: 95_000.5 }));
  assert.ok(refused({ mistakes: -1 }));
  assert.ok(refused({ mistakes: 100 }));
  assert.ok(api.validate(undefined).error);
  assert.equal(api.validate({ ...ok, name: "x".repeat(60) }).result.name.length, 20);

  assert.equal(api.score(100_000, 2), 160_000);
  const rows = [
    { name: "B", ms: 150_000, score: 150_000 }, { name: "A", ms: 100_000, score: 160_000 },
    { name: "C", ms: 140_000, score: 140_000 }, { name: "D", ms: 120_000, score: 150_000 }
  ];
  assert.deepEqual(api.rank(rows).map(r => r.name), ["C", "D", "B", "A"], "score, then the faster clock");
  assert.ok(api.improves({ ms: 90_000, mistakes: 0 }, { ms: 100_000, mistakes: 0 }));
  assert.equal(api.improves({ ms: 90_000, mistakes: 1 }, { ms: 100_000, mistakes: 0 }), false);
  assert.ok(api.improves({ ms: 1, mistakes: 0 }, undefined), "a first time always counts");
  assert.equal(api.PUZZLES_PER_SET, race.PUZZLES_PER_SET, "the server and the app agree on the size of a set");
});
