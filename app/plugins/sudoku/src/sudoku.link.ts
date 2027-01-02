// Links to one particular puzzle of the shared board, with or without the digits filled in so far:
// /sudoku?puzzle=9-medium-1x2y3z[&mode=free][&filled=0050…]. The seed is enough to derive the puzzle,
// like for everybody in a room. A puzzle from elsewhere is linked with its givens instead, one digit per
// cell (36 or 81, 0 for empty): /sudoku?puzzle=000080000… Pure logic (no DOM, no network) so that it runs in Node tests.
import { customPuzzle, isDifficulty, isSize, type Size } from "./sudoku.logic";
import type { RoundSpec } from "./sudoku.series";

export interface PuzzleLink {
  spec: RoundSpec;
  /** The digit of every cell (0: empty, or a given), when the link carries what was filled in. */
  filled?: number[];
}

/** The query of a link to the puzzle of `spec`; `filled` holds the digits to take along (0 for none). */
export function puzzleQuery(spec: RoundSpec, filled?: readonly number[]): string {
  const query = new URLSearchParams({ puzzle: spec.givens ?? `${spec.size}-${spec.difficulty}-${spec.seed.toString(36)}` });
  // Digits of a free entry puzzle can be wrong: it stays free entry, so that they can be changed.
  if (spec.mode === "free") query.set("mode", "free");
  if (filled?.some(d => d)) query.set("filled", filled.join(""));
  return query.toString();
}

/** What tells one puzzle from elsewhere apart from another: a number that follows from its givens (FNV-1a). */
function seedOf(givens: string): number {
  let hash = 0x811c9dc5;
  for (const c of givens) hash = Math.imul(hash ^ c.charCodeAt(0), 0x01000193);
  return hash >>> 0;
}

function parsePuzzle(text: string): Pick<RoundSpec, "size" | "difficulty" | "seed" | "givens"> | undefined {
  if (/^(\d{36}|\d{81})$/.test(text)) {
    const size: Size = text.length === 36 ? 6 : 9;
    return customPuzzle(text, size) ? { size, difficulty: "medium", seed: seedOf(text), givens: text } : undefined;
  }
  const match = /^(\d)-([a-z]+)-([0-9a-z]{1,7})$/.exec(text);
  if (!match) return undefined;
  const size = Number(match[1]), difficulty = match[2], seed = parseInt(match[3], 36);
  return isSize(size) && isDifficulty(difficulty) && seed <= 0xffffffff ? { size, difficulty, seed } : undefined;
}

/** The puzzle a query asks for, as a single puzzle of its own; undefined when there is none or it is nonsense. */
export function parsePuzzleLink(query: URLSearchParams): PuzzleLink | undefined {
  const puzzle = parsePuzzle(query.get("puzzle") ?? "");
  if (!puzzle) return undefined;
  const { size, seed } = puzzle;
  const spec: RoundSpec = {
    n: 1, ...puzzle, seriesIndex: 1, seriesSeed: seed, seriesTotal: 1, start: "free",
    mode: query.get("mode") === "free" ? "free" : "check"
  };
  const text = query.get("filled") ?? "";
  const valid = text.length === size * size && [...text].every(c => c >= "0" && c <= String(size));
  return { spec, ...(valid ? { filled: [...text].map(Number) } : {}) };
}
