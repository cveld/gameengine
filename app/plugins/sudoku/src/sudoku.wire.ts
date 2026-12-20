// Wire types and input validation for Multiplayer Sudoku. Everything that
// arrives from another client (or from localStorage) goes through these
// cleaners before it is used.
import { CELLS, isDifficulty, isRuleMode, isSize, type RoundId, type Snapshot } from "./sudoku.logic";
import {
  isPhase, isSeriesLength, isStartMode, type Phase, type RaceEntry, type RaceResults, type Results, type RoundSpec
} from "./sudoku.series";

export const MAX_NAME_LENGTH = 20;

export interface SudokuPlayer {
  clientId: string;
  name: string;
  joinedAt: number;
  /** Ready to start (games that start together). Only the player itself changes it. */
  ready?: boolean;
}

export interface AnnouncePayload extends SudokuPlayer {
  round?: RoundId;
  /** Phase counter of the game, to notice a stale peer. */
  epoch?: number;
}

export interface SyncPayload extends RoundSpec {
  snapshot: Snapshot;
  players: SudokuPlayer[];
  phase: Phase;
  epoch: number;
  results: [index: number, points: [string, number][]][];
  /** Scores count from this puzzle number on (see `SudokuService.scoresFrom`). */
  scoresFrom?: number;
  /** Race results per puzzle (see `RaceResults`). */
  raceResults?: [n: number, entries: [clientId: string, ms: number, mistakes: number][]][];
}

/** A player tells the room that they finished the race puzzle `n`. */
export interface RacePayload extends RoundId {
  clientId: string;
  ms: number;
  mistakes: number;
}

export interface PhasePayload {
  phase: Phase;
  epoch: number;
}

export interface FillPayload extends RoundId {
  clientId: string;
  cell: number;
  digit: number;
  ts: number;
}

export interface FillFeedback {
  cell: number;
  ok: boolean;
  /** Fill made by this client (as opposed to a remote player). */
  mine: boolean;
}

/** An open game as listed in the lobby, announced by the game's leader. */
export interface LobbyGame {
  code: string;
  host: string;
  size: number;
  start: string;
  seriesTotal: number;
  seriesIndex: number;
  difficulty: string;
  mode: string;
  players: number;
  phase: string;
  /** Can a newcomer still join? */
  open: boolean;
  race?: boolean;
}

export const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
export const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;

export function cleanPlayer(value: unknown): SudokuPlayer | undefined {
  const p = value as Partial<SudokuPlayer> | undefined;
  if (!p || !isId(p.clientId) || typeof p.name !== "string" || !isInt(p.joinedAt)) return undefined;
  return { clientId: p.clientId, name: p.name.trim().substring(0, MAX_NAME_LENGTH) || "Player", joinedAt: p.joinedAt, ready: p.ready === true };
}

export function cleanRoundId(value: unknown): RoundId | undefined {
  const r = value as Partial<RoundId> | undefined;
  if (!r || !isInt(r.n) || r.n < 0 || r.n > 1e9 || !isInt(r.seed) || r.seed < 0 || r.seed > 0xffffffff) return undefined;
  return { n: r.n, seed: r.seed };
}

/** A round description. Older messages lack the later fields: they mean a free-to-join single 9x9 puzzle. */
export function cleanSpec(value: unknown): RoundSpec | undefined {
  const id = cleanRoundId(value);
  const v = (value ?? {}) as Partial<RoundSpec>;
  const { difficulty, mode = "check", size = 9, start = "free", seriesTotal = 1 } = v;
  if (!id || !isDifficulty(difficulty) || !isRuleMode(mode) || !isSize(size) || !isStartMode(start) || !isSeriesLength(seriesTotal)) return undefined;
  const seriesIndex = v.seriesIndex ?? 1;
  const seriesSeed = v.seriesSeed ?? id.seed;
  if (!isInt(seriesIndex) || seriesIndex < 1 || seriesIndex > seriesTotal || !isInt(seriesSeed) || seriesSeed < 0 || seriesSeed > 0xffffffff) return undefined;
  // A race is one puzzle with instant check (that is what the mistakes are counted on).
  if (v.race === true) return { ...id, difficulty, mode: "check", size, start, seriesTotal: 1, seriesIndex: 1, seriesSeed, race: true };
  return { ...id, difficulty, mode, size, start, seriesTotal, seriesIndex, seriesSeed };
}

/** A snapshot with its arrays capped; undefined when it is not shaped like one. */
export function cleanSnapshot(value: unknown): Snapshot | undefined {
  const s = value as Partial<Snapshot> | undefined;
  if (!s || !Array.isArray(s.claims) || !Array.isArray(s.mistakes)) return undefined;
  return { claims: s.claims.slice(0, CELLS), mistakes: s.mistakes.slice(0, 32) };
}

export function cleanPhase(phase: unknown, epoch: unknown): PhasePayload | undefined {
  return isPhase(phase) && isInt(epoch) && epoch >= 0 && epoch < 1e9 ? { phase, epoch } : undefined;
}

/** The puzzle number scores count from; anything that is not a sensible number counts as 0 (everything). */
export function cleanScoresFrom(value: unknown): number {
  return isInt(value) && value > 0 && value <= 1e6 ? value : 0;
}

/** Per-puzzle results in their wire form (index, [player, points][]) back to the in-memory record. */
const MAX_RESULTS = 200;

export function cleanResults(value: unknown): Results {
  const out: Results = {};
  if (!Array.isArray(value)) return out;
  for (const entry of value.slice(0, MAX_RESULTS)) {
    if (!Array.isArray(entry) || !isInt(entry[0]) || entry[0] < 1 || entry[0] > 1e6 || !Array.isArray(entry[1])) continue;
    const row: Record<string, number> = {};
    for (const pair of entry[1].slice(0, 32)) {
      if (Array.isArray(pair) && isId(pair[0]) && isInt(pair[1]) && pair[1] >= 0 && pair[1] <= 1e6) row[pair[0]] = pair[1];
    }
    out[entry[0]] = row;
  }
  return out;
}

/** The newest `MAX_RESULTS` puzzles go on the wire (a room can play many puzzles with "New puzzle"). */
export const resultsToWire = (results: Results): SyncPayload["results"] =>
  Object.entries(results).map(([n, row]): [number, [string, number][]] => [Number(n), Object.entries(row)])
    .sort((a, b) => b[0] - a[0]).slice(0, MAX_RESULTS);

/** A lobby announcement, checked; undefined when malformed. */
export function cleanLobbyGame(value: unknown): LobbyGame | undefined {
  const g = value as Partial<LobbyGame> | undefined;
  if (!g || typeof g.code !== "string" || !/^[A-Z0-9]{1,8}$/.test(g.code) || typeof g.host !== "string") return undefined;
  if (!isSize(g.size) || !isStartMode(g.start) || !isSeriesLength(g.seriesTotal) || !isInt(g.seriesIndex) || g.seriesIndex < 1 || g.seriesIndex > g.seriesTotal) return undefined;
  if (!isDifficulty(g.difficulty) || !isRuleMode(g.mode) || !isInt(g.players) || g.players < 0 || g.players > 99 || !isPhase(g.phase)) return undefined;
  return {
    code: g.code, host: g.host.trim().substring(0, MAX_NAME_LENGTH) || "Player", size: g.size, start: g.start, seriesTotal: g.seriesTotal,
    seriesIndex: g.seriesIndex, difficulty: g.difficulty, mode: g.mode, players: g.players, phase: g.phase, open: g.open === true, race: g.race === true
  };
}

// --- Race results -------------------------------------------------------------------

const MAX_RACE_PUZZLES = 50;
const MAX_RACE_MS = 24 * 60 * 60 * 1000;

/** One player's finished race puzzle, checked; undefined when it is not shaped like one. */
export function cleanRaceEntry(ms: unknown, mistakes: unknown): RaceEntry | undefined {
  return isInt(ms) && ms >= 0 && ms <= MAX_RACE_MS && isInt(mistakes) && mistakes >= 0 && mistakes <= 999 ? { ms, mistakes } : undefined;
}

export function cleanRace(value: unknown): RaceResults {
  const out: RaceResults = {};
  if (!Array.isArray(value)) return out;
  for (const entry of value.slice(0, MAX_RACE_PUZZLES)) {
    if (!Array.isArray(entry) || !isInt(entry[0]) || entry[0] < 1 || entry[0] > 1e6 || !Array.isArray(entry[1])) continue;
    const row: Record<string, RaceEntry> = {};
    for (const item of entry[1].slice(0, 32)) {
      const e = Array.isArray(item) && isId(item[0]) ? cleanRaceEntry(item[1], item[2]) : undefined;
      if (e) row[item[0]] = e;
    }
    out[entry[0]] = row;
  }
  return out;
}

/** The newest `MAX_RACE_PUZZLES` puzzles go on the wire. */
export const raceToWire = (race: RaceResults): NonNullable<SyncPayload["raceResults"]> =>
  Object.entries(race).map(([n, row]): [number, [string, number, number][]] => [Number(n), Object.entries(row).map(([id, e]) => [id, e.ms, e.mistakes])])
    .sort((a, b) => b[0] - a[0]).slice(0, MAX_RACE_PUZZLES);
