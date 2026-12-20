"use strict";

// Races: the same puzzle on everybody's own board, ranked on time plus a penalty per mistake;
// validation of the results that arrive from other players; the hiscores kept in this browser.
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
const series = load(src("sudoku.series.ts"));
const wire = load(src("sudoku.wire.ts"));
const hi = load(src("sudoku.hiscores.ts"), { "@/engine/storage": storage });

test("a race result ranks on time plus 30 seconds per mistake; the first result of a player stays", () => {
  assert.equal(series.raceScore({ ms: 100_000, mistakes: 2 }), 160_000);
  const race = {};
  assert.ok(series.recordRace(race, 4, "ann", { ms: 100_000, mistakes: 2 }));
  assert.ok(series.recordRace(race, 4, "bob", { ms: 130_000, mistakes: 0 }));
  assert.ok(series.recordRace(race, 4, "cy", { ms: 150_000, mistakes: 0 }));
  assert.equal(series.recordRace(race, 4, "ann", { ms: 1, mistakes: 0 }), false, "cannot be improved afterwards");
  assert.deepEqual(series.rankRace(race[4]).map(r => r.clientId), ["bob", "cy", "ann"], "mistakes cost time");
  assert.deepEqual(series.rankRace(undefined), []);
  const other = {};
  series.mergeRace(other, race);
  series.mergeRace(other, { 4: { ann: { ms: 5, mistakes: 0 } }, 5: { ann: { ms: 9, mistakes: 0 } } });
  assert.equal(other[4].ann.ms, 100_000);
  assert.equal(other[5].ann.ms, 9);
});

test("times are shown as m:ss", () => {
  assert.equal(series.formatTime(0), "0:00");
  assert.equal(series.formatTime(83_999), "1:23");
  assert.equal(series.formatTime(3_723_000), "1:02:03");
  assert.equal(series.formatTime(-5), "0:00");
});

test("a race spec is one puzzle with instant check, whatever arrives", () => {
  const spec = { n: 3, seed: 7, difficulty: "easy", mode: "free", size: 6, start: "free", seriesTotal: 5, seriesIndex: 3, seriesSeed: 9, race: true };
  const clean = wire.cleanSpec(spec);
  assert.deepEqual([clean.race, clean.mode, clean.seriesTotal, clean.seriesIndex], [true, "check", 1, 1]);
  assert.equal(wire.cleanSpec({ ...spec, race: undefined }).seriesTotal, 5, "no race, no change");
  assert.equal(wire.cleanSpec({ ...spec, race: "yes" }).race, undefined);
  const first = series.firstSpec({ size: 9, start: "free", seriesTotal: 1, difficulty: "easy", mode: "check", race: true }, 5);
  assert.equal(series.newGameSpec(first, { size: 6, start: "free", seriesTotal: 1, difficulty: "easy", mode: "check", race: true }, 8).race, true);
});

test("race results from other players are validated", () => {
  const ok = wire.cleanRace([[2, [["ann", 90_000, 1], ["bob", -1, 0], ["cy", 1.5, 0], [7, 1, 1], ["dee", 1e9, 0], ["eve", 5, 1000]]], [0, []], "x"]);
  assert.deepEqual(ok, { 2: { ann: { ms: 90_000, mistakes: 1 } } });
  assert.deepEqual(wire.cleanRace("nope"), {});
  assert.deepEqual(wire.raceToWire(ok), [[2, [["ann", 90_000, 1]]]]);
  const many = {};
  for (let n = 1; n <= 80; n++) many[n] = { a: { ms: n, mistakes: 0 } };
  const wired = wire.raceToWire(many);
  assert.equal(wired.length, 50);
  assert.equal(wired[0][0], 80, "newest first");
});

test("hiscores are kept per grid and difficulty, best first, once per result", () => {
  store.clear();
  assert.deepEqual(hi.loadHiscores(), []);
  const entry = (id, name, ms, mistakes = 0, extra = {}) => ({ id, name, ms, mistakes, size: 9, difficulty: "easy", mine: false, ...extra });
  assert.ok(hi.recordHiscore(entry("1:1:a", "Ann", 200_000)));
  assert.ok(hi.recordHiscore(entry("1:1:b", "Bob", 150_000, 1, { mine: true })));
  assert.ok(hi.recordHiscore(entry("2:2:a", "Ann", 400_000, 0, { size: 6 })));
  assert.equal(hi.recordHiscore(entry("1:1:a", "Ann", 1)), false, "announced twice, stored once");
  assert.deepEqual(hi.topHiscores(9, "easy").map(h => h.name), ["Bob", "Ann"], "150 s + 30 s beats 200 s");
  assert.equal(hi.topHiscores(9, "easy")[0].mine, true);
  assert.deepEqual(hi.topHiscores(9, "hard"), []);
  assert.deepEqual(hi.hiscoreCategories(), [{ size: 9, difficulty: "easy" }, { size: 6, difficulty: "easy" }]);
  // Only the best 20 of a category stay.
  for (let i = 0; i < 25; i++) hi.recordHiscore(entry(`9:9:${i}`, "P" + i, 300_000 + i));
  assert.equal(hi.topHiscores(9, "easy", 100).length, 20);
  assert.equal(hi.recordHiscore(entry("slow", "Slow", 900_000)), false, "not good enough for a full list");
  // Garbage in the store is dropped, not fatal.
  store.set("sudokuHiscores", JSON.stringify([{ id: 1 }, null, { ...entry("ok", "Ok", 5), at: 1 }]));
  assert.deepEqual(hi.loadHiscores().map(h => h.id), ["ok"]);
  store.set("sudokuHiscores", "{{{");
  assert.deepEqual(hi.loadHiscores(), []);
});
