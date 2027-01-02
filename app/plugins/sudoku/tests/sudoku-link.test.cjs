"use strict";

// Links to one puzzle of the shared board, with or without what was filled in.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const load = require("../../../tests/helpers/load-typescript.cjs");

const { puzzleQuery, parsePuzzleLink } = load(path.join(__dirname, "..", "src", "sudoku.link.ts"));
const { roundFromSpec, firstSpec } = load(path.join(__dirname, "..", "src", "sudoku.series.ts"));
const { cleanSpec } = load(path.join(__dirname, "..", "src", "sudoku.wire.ts"));
const parse = query => parsePuzzleLink(new URLSearchParams(query));

test("a link gives the same puzzle, on its own, with the digits that were filled in", () => {
  const spec = firstSpec({ size: 6, start: "together", seriesTotal: 5, difficulty: "medium", mode: "check", turns: true }, 77);
  const empty = parse(puzzleQuery(spec));
  assert.equal(empty.filled, undefined);
  assert.deepEqual(roundFromSpec(empty.spec).puzzle, roundFromSpec(spec).puzzle);
  assert.deepEqual([empty.spec.seriesTotal, empty.spec.start, empty.spec.mode, empty.spec.turns], [1, "free", "check", undefined]);

  const { solution, givens } = roundFromSpec(spec).puzzle;
  const filled = givens.map(() => 0);
  const cell = givens.indexOf(0);
  filled[cell] = solution[cell];
  assert.deepEqual(parse(puzzleQuery(spec, filled)).filled, filled);
  assert.ok(!puzzleQuery(spec, givens.map(() => 0)).includes("filled"), "nothing filled in: a plain link");
  assert.equal(parse(puzzleQuery({ ...spec, mode: "free" })).spec.mode, "free");
});

test("nonsense in a link is ignored", () => {
  for (const query of ["", "puzzle=7-easy-1", "puzzle=9-silly-1", "puzzle=9-easy-zzzzzzz", "puzzle=9-easy-", "race=9-easy-01"]) {
    assert.equal(parse(query), undefined, query);
  }
  for (const filled of ["123", "7".repeat(36), "x".repeat(36)]) assert.equal(parse(`puzzle=6-easy-1&filled=${filled}`).filled, undefined, filled);
});

test("a puzzle from elsewhere is linked with its givens, and the room can pass it on", () => {
  const givens = "000080000080200300004005207015030800040000090006070520108500600009006070000040000";
  const { spec } = parse(`puzzle=${givens}`);
  assert.deepEqual([spec.size, spec.givens], [9, givens]);
  const round = roundFromSpec(spec);
  assert.equal(round.puzzle.givens.join(""), givens);
  assert.equal(round.puzzle.solution.join(""), "321789456587264319964315287715932864243658791896471523178593642439826175652147938");
  assert.equal(puzzleQuery(spec), `puzzle=${givens}`);
  assert.deepEqual(cleanSpec(JSON.parse(JSON.stringify(spec))), spec);

  for (const bad of ["0".repeat(81), "1".repeat(81), `0${givens.slice(1, 80)}`, givens.replace("8", "0").replace("4", "0").replace(/[1-9]/g, (d, i) => (i < 40 ? "0" : d))]) {
    assert.equal(parse(`puzzle=${bad}`), undefined, bad);
    if (bad.length === 81) assert.equal(cleanSpec({ ...spec, givens: bad }), undefined, bad);
  }
});
