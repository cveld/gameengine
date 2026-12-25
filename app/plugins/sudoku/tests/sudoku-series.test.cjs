"use strict";

// Game setup, series of puzzles, phases of a game that starts together, and results.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const load = require("../../../tests/helpers/load-typescript.cjs");

const series = load(path.join(__dirname, "..", "src", "sudoku.series.ts"));
const logic = load(path.join(__dirname, "..", "src", "sudoku.logic.ts"));
const { turnOf, deriveSeed, firstSpec, nextSpec, newGameSpec, firstN, roundFromSpec, leaderOf, allReady, leaderMove, recordResult, mergeResults, totals, totalsFrom, COUNTDOWN_MS } = series;

const setup = { size: 6, start: "together", seriesTotal: 5, difficulty: "easy", mode: "free" };

test("a series is five puzzles whose seeds every client derives from the same base seed", () => {
  const specs = [firstSpec(setup, 424242)];
  while (specs.at(-1)) specs.push(nextSpec(specs.at(-1)));
  specs.pop();
  assert.equal(specs.length, 5);
  assert.deepEqual(specs.map(s => s.seriesIndex), [1, 2, 3, 4, 5]);
  assert.deepEqual(specs.map(s => s.n), [1, 2, 3, 4, 5], "each puzzle supersedes the one before");
  assert.equal(new Set(specs.map(s => s.seed)).size, 5);
  assert.ok(specs.every(s => s.seed >= 0 && s.seed <= 0xffffffff && s.seriesSeed === 424242 && s.size === 6 && s.start === "together"));
  // Another client does the same and gets the same puzzles.
  const again = [firstSpec(setup, 424242)];
  for (let i = 1; i < 5; i++) again.push(nextSpec(again.at(-1)));
  assert.deepEqual(again, specs);
  assert.deepEqual(roundFromSpec(specs[2]).puzzle, roundFromSpec(again[2]).puzzle);
  assert.notDeepEqual(firstSpec(setup, 1).seed, firstSpec(setup, 2).seed);
  assert.equal(deriveSeed(7, 3), deriveSeed(7, 3));
  assert.equal(nextSpec(firstSpec({ ...setup, seriesTotal: 1 }, 5)), undefined, "a single puzzle has no next");
});

test("a puzzle of a series is a grid of the chosen size and difficulty", () => {
  const round = roundFromSpec(firstSpec(setup, 9));
  assert.equal(round.size, 6);
  assert.equal(round.cells, 36);
  assert.equal(round.mode, "free");
  assert.equal(round.puzzle.givens.filter(Boolean).length, logic.GIVENS_BY_SIZE[6].easy);
});

test("a new game in the room has its own set-up, supersedes the old game, and a series knows where it began", () => {
  const first = firstSpec({ ...setup, seriesTotal: 1, start: "free" }, 11);
  const next = newGameSpec(first, { size: 9, start: "together", seriesTotal: 5, difficulty: "hard", mode: "free" }, 777);
  assert.ok(logic.supersedes(next, first));
  assert.deepEqual([next.n, next.size, next.start, next.seriesTotal, next.seriesIndex, next.difficulty, next.mode, next.seriesSeed], [2, 9, "together", 5, 1, "hard", "free", 777]);
  const third = nextSpec(nextSpec(next));
  assert.equal(third.seriesIndex, 3);
  assert.equal(firstN(third), 2, "the series began at n = 2, after the first game");
  assert.equal(firstN(first), 1);
});

test("the oldest player leads and the leader starts or calls off the countdown", () => {
  const m = (clientId, joinedAt, ready) => ({ clientId, joinedAt, ready });
  assert.equal(leaderOf([]), undefined);
  assert.equal(leaderOf([m("b", 20), m("a", 30), m("c", 10)]), "c");
  assert.equal(leaderOf([m("b", 10), m("a", 10)]), "a", "ties go to the lower id");
  assert.equal(allReady([]), false);
  assert.equal(allReady([m("a", 1, true), m("b", 2, false)]), false);
  assert.equal(allReady([m("a", 1, true), m("b", 2, true)]), true);
  const ready = [m("a", 1, true), m("b", 2, true)], notReady = [m("a", 1, true), m("b", 2, false)];
  assert.equal(leaderMove("waiting", ready), "countdown");
  assert.equal(leaderMove("waiting", notReady), undefined);
  assert.equal(leaderMove("countdown", notReady), "waiting", "a player who steps back (or joins) cancels it");
  assert.equal(leaderMove("countdown", ready), undefined);
  assert.equal(leaderMove("playing", notReady), undefined);
  assert.equal(COUNTDOWN_MS, 5000);
  assert.equal(series.isPhase("countdown"), true);
  assert.equal(series.isPhase("between"), false);
});

test("series results add up per player, and merging is order independent", () => {
  const score = (clientId, points) => ({ clientId, correct: 0, mistakes: 0, points });
  const a = {}, b = {};
  recordResult(a, 1, [score("ann", 100), score("bob", 60)]);
  recordResult(a, 2, [score("ann", 20)]);
  recordResult(b, 2, [score("ann", 20), score("bob", 90)]);
  recordResult(b, 1, [score("ann", 100)]);
  const ab = {}, ba = {};
  mergeResults(ab, a); mergeResults(ab, b);
  mergeResults(ba, b); mergeResults(ba, a);
  assert.deepEqual(ab, ba);
  assert.deepEqual([...totals(ab)].sort(), [["ann", 120], ["bob", 150]]);
  // The puzzle in progress counts live until its result is recorded, never twice.
  const live = [score("ann", 30), score("cy", 10)];
  assert.deepEqual([...totals(ab, { index: 3, scores: live })].sort(), [["ann", 150], ["bob", 150], ["cy", 10]]);
  assert.deepEqual([...totals(ab, { index: 2, scores: live })].sort(), [["ann", 120], ["bob", 150]], "puzzle 2 is already recorded");
  // After a reset only the puzzles from `from` on count, the live one only if it is not an earlier one.
  assert.deepEqual([...totalsFrom(ab, 2)].sort(), [["ann", 20], ["bob", 90]]);
  assert.deepEqual([...totalsFrom(ab, 3, { index: 3, scores: live })].sort(), [["ann", 30], ["cy", 10]]);
  assert.deepEqual([...totalsFrom(ab, 3, { index: 2, scores: live })], [], "a live score of an earlier puzzle does not count");
  assert.deepEqual([...totalsFrom(ab, 0)].sort(), [...totals(ab)].sort());
  recordResult(ab, 1, [score("ann", 90)]);
  assert.equal(ab[1].ann, 100, "a lower later value does not lower a result");
});

test("turns go round in the order players joined, passing over who left", () => {
  const order = [{ clientId: "c", joinedAt: 3 }, { clientId: "a", joinedAt: 1 }, { clientId: "b", joinedAt: 2 }];
  const all = () => true;
  assert.equal(turnOf(order, all), "a", "the first to join starts");
  assert.equal(turnOf(order, all, "a"), "b");
  assert.equal(turnOf(order, all, "c"), "a", "and round again");
  assert.equal(turnOf(order, id => id !== "b", "a"), "c", "b left");
  assert.equal(turnOf(order, id => id === "a", "a"), "a", "alone it stays your turn");
  assert.equal(turnOf(order, () => false, "a"), undefined);
  assert.equal(turnOf(order, () => false), undefined);
  assert.deepEqual([0, 1, 2, 3].map(first => turnOf(order, all, undefined, first)), ["a", "b", "c", "a"], "who begins rotates");
});

test("a game of turns adds up each player's time, a wrong digit costs 30 seconds and the lowest total wins", () => {
  const round = new logic.Round(1, 5, "easy", "check", 6);
  const empty = round.puzzle.givens.flatMap((d, i) => (d ? [] : [i]));
  const right = i => round.puzzle.solution[i];
  round.applyFill(empty[0], right(empty[0]), "a", 10, { ms: 4000, seq: 1 });
  round.applyFill(empty[1], right(empty[1]), "b", 11, { ms: 9000, seq: 2 });
  assert.equal(round.applyFill(empty[2], right(empty[2]) % 6 + 1, "a", 12, { ms: 500, seq: 3 }), "wrong");
  round.applyFill(empty[2], right(empty[2]), "a", 13, { ms: 2000, seq: 3 });
  assert.equal(round.turnCount(), 3);
  assert.equal(round.lastMover(), "a");
  const ranked = logic.rankTurns(round.turnTotals());
  assert.deepEqual(ranked.map(t => [t.clientId, t.turns, t.total]), [["b", 1, 9000], ["a", 2, 36_000]]);
  // Somebody else's copy of the round, brought up to date, says the same.
  const copy = new logic.Round(1, 5, "easy", "check", 6);
  copy.merge(round.snapshot());
  assert.deepEqual(logic.rankTurns(copy.turnTotals()), ranked);
  // A late joiner with one quick digit does not beat players who took far more turns.
  const late = logic.rankTurns([{ clientId: "a", turns: 8, total: 50_000 }, { clientId: "z", turns: 1, total: 100 }]);
  assert.deepEqual(late.map(t => [t.clientId, t.ranked]), [["a", true], ["z", false]]);
});

test("who begins a game of turns is chance the first time and then goes round", () => {
  const turns = { ...setup, turns: true };
  const one = firstSpec(turns, 1234);
  assert.equal(one.first, 234);
  const two = series.newGameSpec(one, turns, 99);
  assert.equal(two.first, 235);
  assert.equal(series.newGameSpec(two, turns, 7).first, 236);
  assert.equal(series.newGameSpec(two, setup, 7).first, undefined, "not a game of turns");
});

test("a first digit found together is nobody's turn", () => {
  const round = new logic.Round(1, 5, "easy", "check", 6);
  const empty = round.puzzle.givens.flatMap((d, i) => (d ? [] : [i]));
  round.applyFill(empty[0], round.puzzle.solution[empty[0]], "a", 10, { ms: 0, seq: 1 });
  round.applyFill(empty[1], round.puzzle.solution[empty[1]], "b", 11, { ms: 4000, seq: 2 });
  assert.deepEqual(round.turnTotals(true).map(t => [t.clientId, t.turns, t.total]), [["b", 1, 4000]]);
  assert.equal(round.turnTotals().length, 2);
});
