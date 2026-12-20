// Races: a fixed set of puzzles that everybody plays on their own against the clock. A puzzle
// is identified by its grid size, difficulty and number, and has the same digits for everybody
// and forever (the seed follows from the identifier), so that the times of different
// players and different days can be compared. Pure logic (no DOM, no network).
import { DIFFICULTIES, isDifficulty, isSize, SIZES, type Difficulty, type Size } from "./sudoku.logic";
import { deriveSeed } from "./sudoku.series";

/** Puzzles per grid size and difficulty. */
export const PUZZLES_PER_SET = 12;

/** Every mistake adds this much to a time. */
export const RACE_PENALTY_MS = 30_000;

export interface PuzzleRef {
  size: Size;
  difficulty: Difficulty;
  /** 1 to `PUZZLES_PER_SET`. */
  number: number;
}

export const puzzleId = (p: PuzzleRef): string => `${p.size}-${p.difficulty}-${String(p.number).padStart(2, "0")}`;

export function parsePuzzleId(id: unknown): PuzzleRef | undefined {
  const m = typeof id === "string" ? /^(6|9)-(easy|medium|hard)-(\d{2})$/.exec(id) : null;
  if (!m) return undefined;
  const size = Number(m[1]), number = Number(m[3]);
  return isSize(size) && isDifficulty(m[2]) && number >= 1 && number <= PUZZLES_PER_SET ? { size, difficulty: m[2], number } : undefined;
}

/**
 * The seed of a puzzle. NEVER change this: recorded times belong to the puzzle that
 * these seeds generate (a test pins some of them).
 */
export function puzzleSeed(p: PuzzleRef): number {
  return deriveSeed(0x5d0c000 + p.size * 16 + DIFFICULTIES.indexOf(p.difficulty), p.number);
}

/** A set of puzzles: a grid size and a difficulty ("9-easy"). */
export interface SetRef {
  size: Size;
  difficulty: Difficulty;
}

export const setId = (s: SetRef): string => `${s.size}-${s.difficulty}`;

export function parseSetId(id: unknown): SetRef | undefined {
  const m = typeof id === "string" ? /^(6|9)-(easy|medium|hard)$/.exec(id) : null;
  return m && isSize(Number(m[1])) && isDifficulty(m[2]) ? { size: Number(m[1]) as Size, difficulty: m[2] } : undefined;
}

/** The puzzles of one set, in order. */
export const puzzleSet = (size: Size, difficulty: Difficulty): PuzzleRef[] =>
  Array.from({ length: PUZZLES_PER_SET }, (_, i) => ({ size, difficulty, number: i + 1 }));

export const SET_SIZES: readonly Size[] = SIZES;

/** The puzzle after `p`, wrapping around at the end of its set. */
export const nextPuzzle = (p: PuzzleRef): PuzzleRef => ({ ...p, number: (p.number % PUZZLES_PER_SET) + 1 });

/** A finished attempt. */
export interface RaceEntry {
  /** Milliseconds from the start of the puzzle to the last digit. */
  ms: number;
  mistakes: number;
}

/** What counts in the ranking: the time plus a penalty for every mistake. */
export const raceScore = (e: RaceEntry): number => e.ms + e.mistakes * RACE_PENALTY_MS;

/** One line of a puzzle's board, as the server sends it. */
export interface BoardRow extends RaceEntry {
  name: string;
  score: number;
  /** This player's own best (the server knows it from the player id we send along). */
  mine?: boolean;
}

/** The best results of one puzzle. */
export interface Board {
  puzzle: string;
  /** Best first. */
  rows: BoardRow[];
  /** How many players have a time for this puzzle. */
  count: number;
  /** Our own place on the board, when we have a time. */
  rank?: number;
  /** The same for the players of our room only (when asked for, and the server knows how). */
  room?: { rows: BoardRow[]; count: number; rank?: number };
}

/** The best result and the number of players of every puzzle of a set. */
export interface SetSummary {
  numbers: { number: number; count: number; best?: BoardRow }[];
}

/** 83000 -> "1:23", 3 723 000 -> "1:02:03". */
export function formatTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const s = String(total % 60).padStart(2, "0");
  const m = Math.floor(total / 60) % 60, h = Math.floor(total / 3600);
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** Orders rows best first (the order of the board), and decides whether `a` is a better result than `b`. */
export const better = (a: RaceEntry, b: RaceEntry): boolean => raceScore(a) < raceScore(b) || (raceScore(a) === raceScore(b) && a.ms < b.ms);
