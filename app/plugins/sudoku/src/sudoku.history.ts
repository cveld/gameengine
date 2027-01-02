// The puzzles this browser has played and the times scored on them ("Past solves"). A puzzle is kept as the
// query of the address that opens it again: `puzzle=…` (the shared board, see sudoku.link.ts) or `race=…`
// (a puzzle of the race sets). Kept in localStorage only: there are no accounts.
import { readJson, writeJson } from "@/engine/storage";
import { parsePuzzleLink } from "./sudoku.link";
import { parsePuzzleId, raceScore, type RaceEntry } from "./sudoku.race";

const KEY = "sudokuHistory";
export const HISTORY_MAX_PUZZLES = 200;
export const HISTORY_MAX_SOLVES = 20;

export interface Solve {
  /** Tells one game from another, so that the same solve is not written down twice. */
  id: string;
  at: number;
  /** The time in milliseconds; for a race with the penalty for mistakes. */
  ms: number;
  mistakes: number;
  /** How many players filled in digits (missing: on one's own). */
  players?: number;
}

export interface PastPuzzle {
  query: string;
  /** When it was last played; 0 when unknown (a race time from before the history was kept). */
  at: number;
  /** Newest first; empty while the puzzle has not been solved. */
  solves: Solve[];
}

const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

function cleanQuery(query: unknown): string | undefined {
  if (typeof query !== "string" || query.length > 200) return undefined;
  const params = new URLSearchParams(query);
  return (params.has("race") ? parsePuzzleId(params.get("race")) : parsePuzzleLink(params)) ? query : undefined;
}

function cleanSolve(value: unknown): Solve | undefined {
  const s = value as Partial<Solve> | undefined;
  if (!s || typeof s.id !== "string" || !isCount(s.at) || !isCount(s.ms) || !isCount(s.mistakes)) return undefined;
  return { id: s.id, at: s.at, ms: s.ms, mistakes: s.mistakes, ...(isCount(s.players) && s.players > 1 ? { players: s.players } : {}) };
}

/** The history, the puzzle played last first. Anything malformed is left out. */
export function loadHistory(): PastPuzzle[] {
  const raw = readJson<unknown>(KEY, []);
  const out: PastPuzzle[] = [];
  for (const item of Array.isArray(raw) ? raw.slice(0, HISTORY_MAX_PUZZLES) : []) {
    const p = item as Partial<PastPuzzle> | undefined;
    const query = cleanQuery(p?.query);
    if (!query || !isCount(p!.at)) continue;
    const solves = (Array.isArray(p!.solves) ? p!.solves : []).map(cleanSolve).filter((s): s is Solve => !!s).slice(0, HISTORY_MAX_SOLVES);
    out.push({ query, at: p!.at, solves });
  }
  return out;
}

/** Notes that the puzzle of `query` was played, with its time once it is solved. */
export function recordPlay(query: string, solve?: Solve, now = Date.now()): void {
  const history = loadHistory();
  const old = history.find(p => p.query === query);
  const known = !!solve && !!old?.solves.some(s => s.id === solve.id);
  // Nothing new: do not move it to the front (a solved puzzle is still on the screen after a reload).
  if (known) return;
  const solves = solve ? [solve, ...(old?.solves ?? [])].slice(0, HISTORY_MAX_SOLVES) : old?.solves ?? [];
  writeJson(KEY, [{ query, at: now, solves }, ...history.filter(p => p !== old)].slice(0, HISTORY_MAX_PUZZLES));
}

/** The history with the best race times of this browser from before it was kept (they have no date). */
export function withRaceBests(history: PastPuzzle[], bests: Record<string, RaceEntry>): PastPuzzle[] {
  const older = Object.entries(bests)
    .map(([id, e]): PastPuzzle => ({ query: `race=${id}`, at: 0, solves: [{ id: "best", at: 0, ms: raceScore(e), mistakes: e.mistakes }] }))
    .filter(b => !history.some(p => p.query === b.query && p.solves.length));
  return [...history.filter(p => !older.some(b => b.query === p.query)), ...older];
}
