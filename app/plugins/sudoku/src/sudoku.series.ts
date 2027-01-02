// How a game is set up and how it proceeds: the setup chosen in the lobby, a
// series of puzzles whose seeds follow from one base seed, the phases of a game
// that starts together, and the scores added up over a series. Pure logic (no
// DOM, no network) so that it runs in Node tests.
import { mulberry32, Round, type Difficulty, type RuleMode, type Score, type Size } from "./sudoku.logic";

/** "free": everyone can join at any time. "together": players get ready first, then a countdown starts everybody. */
export type StartMode = "free" | "together";
export const START_MODES: readonly StartMode[] = ["free", "together"];
export const isStartMode = (v: unknown): v is StartMode => v === "free" || v === "together";

/** A single puzzle or a series of five. */
export type SeriesLength = 1 | 5;
export const SERIES_LENGTHS: readonly SeriesLength[] = [1, 5];
export const isSeriesLength = (v: unknown): v is SeriesLength => v === 1 || v === 5;

/** Seconds before a game starts together, and between the puzzles of a series. */
export const COUNTDOWN_MS = 5000;

/** What the host picks in the lobby. */
export interface Setup {
  size: Size;
  start: StartMode;
  seriesTotal: SeriesLength;
  difficulty: Difficulty;
  mode: RuleMode;
  /** A race puzzle: played alone against the clock (never sent to a room, see sudoku.race.ts). */
  race?: boolean;
  /** Players take turns placing a digit; the time each takes adds up and the lowest wins (see `turnOf`). */
  turns?: boolean;
  /** A game of turns: the first digit is found by everybody together; turns and times start after it. */
  opening?: boolean;
}

/**
 * One puzzle of a game. `n` orders puzzles (higher replaces lower, see
 * `supersedes`); the series fields say which puzzle of how many this is and
 * carry the base seed the next puzzles derive from.
 */
export interface RoundSpec extends Setup {
  n: number;
  seed: number;
  seriesIndex: number;
  seriesSeed: number;
  /** A game of turns: who takes the first turn, as a place in the join order (taken modulo the players present). */
  first?: number;
  /**
   * A puzzle that somebody typed in or took from elsewhere: its givens, one digit per cell. The seed then
   * only tells it apart from other puzzles, and `difficulty` means nothing.
   */
  givens?: string;
}

/** The seed of the k-th puzzle (1-based) of a series: every client derives the same one. */
export function deriveSeed(seriesSeed: number, index: number): number {
  return Math.floor(mulberry32((seriesSeed ^ Math.imul(index, 0x9e3779b1)) >>> 0)() * 0x100000000);
}

/** The first puzzle of a game. `n` is the counter value to give it. */
export function firstSpec(setup: Setup, seriesSeed: number, n = 1): RoundSpec {
  // The first game of turns picks its starter by chance.
  return { ...setup, n, seed: deriveSeed(seriesSeed, 1), seriesIndex: 1, seriesSeed, ...(setup.turns ? { first: seriesSeed % 1000 } : {}) };
}

/** The puzzle after `spec` in its series, or undefined after the last one. */
export function nextSpec(spec: RoundSpec): RoundSpec | undefined {
  if (spec.seriesIndex >= spec.seriesTotal) return undefined;
  const seriesIndex = spec.seriesIndex + 1;
  return { ...spec, n: spec.n + 1, seed: deriveSeed(spec.seriesSeed, seriesIndex), seriesIndex };
}

/** A new game that replaces the current one in the same room ("New game"): a fresh set-up, seed and counter value. */
export function newGameSpec(spec: RoundSpec, setup: Setup, seed: number): RoundSpec {
  const next = firstSpec(setup, seed, spec.n + 1);
  // After a game of turns the next player in line begins.
  return setup.turns && spec.first !== undefined ? { ...next, first: spec.first + 1 } : next;
}

/** The `n` of the first puzzle of the game `spec` belongs to. */
export const firstN = (spec: RoundSpec): number => spec.n - (spec.seriesIndex - 1);

export function roundFromSpec(spec: RoundSpec): Round {
  return new Round(spec.n, spec.seed, spec.difficulty, spec.mode, spec.size, spec.givens);
}

// --- Phases of a game that starts together ----------------------------------------

/** waiting: players get ready. countdown: everybody starts in a moment. playing: from the first puzzle on. */
export type Phase = "waiting" | "countdown" | "playing";
export const isPhase = (v: unknown): v is Phase => v === "waiting" || v === "countdown" || v === "playing";

export interface Member {
  clientId: string;
  joinedAt: number;
  ready?: boolean;
  /** Racing instead of playing the shared board: not counted for the ready check. */
  racing?: boolean;
}

/** The oldest member decides when the countdown starts or stops (and takes over when it leaves). */
export function leaderOf(members: readonly Member[]): string | undefined {
  return [...members].sort((a, b) => a.joinedAt - b.joinedAt || (a.clientId < b.clientId ? -1 : 1))[0]?.clientId;
}

export function allReady(members: readonly Member[]): boolean {
  return members.length > 0 && members.every(m => m.ready);
}

/** What the leader should do now: start the countdown, call it off, or nothing. */
export function leaderMove(phase: Phase, members: readonly Member[]): Phase | undefined {
  if (phase === "waiting" && allReady(members)) return "countdown";
  if (phase === "countdown" && !allReady(members)) return "waiting";
  return undefined;
}

// --- Turns ------------------------------------------------------------------------

/**
 * Whose turn it is: the first of the players present, in the order they joined, after whoever took the
 * last turn (`last`); somebody who left is passed over. `order` holds everybody, also those who left.
 * Before the first turn `first` picks among those present.
 */
export function turnOf(order: readonly Member[], present: (id: string) => boolean, last?: string, first = 0): string | undefined {
  const sorted = [...order].sort((a, b) => a.joinedAt - b.joinedAt || (a.clientId < b.clientId ? -1 : 1));
  if (last === undefined) {
    const here = sorted.filter(m => present(m.clientId));
    return here[first % here.length]?.clientId;
  }
  const from = sorted.findIndex(m => m.clientId === last) + 1;
  return [...sorted.slice(from), ...sorted.slice(0, from)].find(m => present(m.clientId))?.clientId;
}

// --- Results over a series --------------------------------------------------------

/**
 * Points per player of each finished puzzle: round number `n` -> player -> points. Keyed by `n`, not by
 * the index in a series: every puzzle of a room has its own `n`, also the ones started with "New puzzle"
 * (those are all index 1 of a series of one, and would overwrite each other).
 */
export type Results = Record<number, Record<string, number>>;

export function recordResult(results: Results, index: number, scores: readonly Score[]): void {
  const row = (results[index] ??= {});
  for (const s of scores) row[s.clientId] = Math.max(row[s.clientId] ?? 0, s.points);
}

/** Merges what another player knows (per puzzle and player the higher value). */
export function mergeResults(into: Results, from: Results): void {
  for (const [index, row] of Object.entries(from)) {
    const target = (into[Number(index)] ??= {});
    for (const [id, points] of Object.entries(row)) target[id] = Math.max(target[id] ?? 0, points);
  }
}

/** Total points per player: the finished puzzles plus the live scores of the current one if it is not recorded yet. */
export function totals(results: Results, current?: { index: number; scores: readonly Score[] }): Map<string, number> {
  const sum = new Map<string, number>();
  const add = (id: string, points: number) => sum.set(id, (sum.get(id) ?? 0) + points);
  for (const row of Object.values(results)) for (const [id, points] of Object.entries(row)) add(id, points);
  if (current && !(current.index in results)) for (const s of current.scores) add(s.clientId, s.points);
  return sum;
}

/**
 * Like `totals`, but only from puzzle `from` on (the room's scores were reset before it): earlier puzzles,
 * and a live score of an earlier puzzle, do not count.
 */
export function totalsFrom(results: Results, from: number, current?: { index: number; scores: readonly Score[] }): Map<string, number> {
  const kept = Object.fromEntries(Object.entries(results).filter(([n]) => Number(n) >= from));
  return totals(kept, current && current.index >= from ? current : undefined);
}
