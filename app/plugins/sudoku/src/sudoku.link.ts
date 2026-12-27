// Links to one particular puzzle of the shared board, with or without the digits filled in so far:
// /sudoku?puzzle=9-medium-1x2y3z[&mode=free][&filled=0050…]. The seed is enough to derive the puzzle,
// like for everybody in a room. Pure logic (no DOM, no network) so that it runs in Node tests.
import { isDifficulty, isSize } from "./sudoku.logic";
import type { RoundSpec } from "./sudoku.series";

export interface PuzzleLink {
  spec: RoundSpec;
  /** The digit of every cell (0: empty, or a given), when the link carries what was filled in. */
  filled?: number[];
}

/** The query of a link to the puzzle of `spec`; `filled` holds the digits to take along (0 for none). */
export function puzzleQuery(spec: RoundSpec, filled?: readonly number[]): string {
  const query = new URLSearchParams({ puzzle: `${spec.size}-${spec.difficulty}-${spec.seed.toString(36)}` });
  // Digits of a free entry puzzle can be wrong: it stays free entry, so that they can be changed.
  if (spec.mode === "free") query.set("mode", "free");
  if (filled?.some(d => d)) query.set("filled", filled.join(""));
  return query.toString();
}

/** The puzzle a query asks for, as a single puzzle of its own; undefined when there is none or it is nonsense. */
export function parsePuzzleLink(query: URLSearchParams): PuzzleLink | undefined {
  const match = /^(\d)-([a-z]+)-([0-9a-z]{1,7})$/.exec(query.get("puzzle") ?? "");
  if (!match) return undefined;
  const size = Number(match[1]), difficulty = match[2], seed = parseInt(match[3], 36);
  if (!isSize(size) || !isDifficulty(difficulty) || seed > 0xffffffff) return undefined;
  const spec: RoundSpec = {
    n: 1, seed, seriesIndex: 1, seriesSeed: seed, seriesTotal: 1, size, difficulty, start: "free",
    mode: query.get("mode") === "free" ? "free" : "check"
  };
  const text = query.get("filled") ?? "";
  const valid = text.length === size * size && [...text].every(c => c >= "0" && c <= String(size));
  return { spec, ...(valid ? { filled: [...text].map(Number) } : {}) };
}
