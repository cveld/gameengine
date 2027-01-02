// Wire types and input validation for Multiplayer Sudoku. Everything that
// arrives from another client (or from localStorage) goes through these
// cleaners before it is used.
import { parsePuzzleId } from "./sudoku.race";
import { CELLS, customPuzzle, isDifficulty, isRuleMode, isSize, type RoundId, type Snapshot } from "./sudoku.logic";
import {
  isPhase, isSeriesLength, isStartMode, type Phase, type Results, type RoundSpec
} from "./sudoku.series";

export const MAX_NAME_LENGTH = 20;

/** What the room sees of somebody's race: the puzzle, how far they are (percent), and the result once they are done. */
export interface RaceStatus {
  puzzle?: string;
  progress?: number;
  ms?: number;
  mistakes?: number;
}

export function cleanRaceStatus(value: unknown): RaceStatus | undefined {
  const r = value as Partial<RaceStatus> | undefined;
  if (!r || typeof r !== "object") return undefined;
  const out: RaceStatus = {};
  if (typeof r.puzzle === "string" && parsePuzzleId(r.puzzle)) out.puzzle = r.puzzle;
  if (isInt(r.progress) && r.progress >= 0 && r.progress <= 100) out.progress = r.progress;
  const done = cleanRaceEntry(r.ms, r.mistakes);
  if (done) Object.assign(out, done);
  return out;
}

export interface SudokuPlayer {
  clientId: string;
  name: string;
  joinedAt: number;
  /** Ready to start (games that start together). Only the player itself changes it. */
  ready?: boolean;
  /** Busy with a race (see sudoku.race.ts): present in the room, but away from the shared board. Only the player itself changes it. */
  racing?: boolean;
  /** How the race of this player is going (only while racing). */
  race?: RaceStatus;
  /** Who this player is on the race times server, so that the room can be ranked on the times of its players. */
  racerId?: string;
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
  /** How long the puzzle has been going (or took, once solved), so that a newcomer's clock agrees with ours. */
  playedMs?: number;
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
  /** A game of turns: how long the turn took and its number. */
  ms?: number;
  seq?: number;
  /** How often a right digit was taken out of the cell (`Entry.gen`). */
  gen?: number;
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
  turns?: boolean;
  /** A puzzle with givens of its own: the difficulty means nothing. */
  own?: boolean;
  /** Can a newcomer still join? */
  open: boolean;
}

export const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
export const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;

export function cleanPlayer(value: unknown): SudokuPlayer | undefined {
  const p = value as Partial<SudokuPlayer> | undefined;
  if (!p || !isId(p.clientId) || typeof p.name !== "string" || !isInt(p.joinedAt)) return undefined;
  const racing = p.racing === true;
  return {
    clientId: p.clientId, name: p.name.trim().substring(0, MAX_NAME_LENGTH) || "Player", joinedAt: p.joinedAt, ready: p.ready === true, racing,
    ...(racing && cleanRaceStatus(p.race) ? { race: cleanRaceStatus(p.race) } : {}),
    ...(typeof p.racerId === "string" && /^[A-Za-z0-9-]{8,40}$/.test(p.racerId) ? { racerId: p.racerId } : {})
  };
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
  if (v.givens !== undefined && (typeof v.givens !== "string" || !customPuzzle(v.givens, size))) return undefined;
  return { ...id, difficulty, mode, size, start, seriesTotal, seriesIndex, seriesSeed, ...(v.givens ? { givens: v.givens } : {}), ...(v.turns === true ? { turns: true, ...(v.opening === true ? { opening: true } : {}), ...(isInt(v.first) && v.first >= 0 && v.first <= 1e6 ? { first: v.first } : {}) } : {}) };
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
    seriesIndex: g.seriesIndex, difficulty: g.difficulty, mode: g.mode, players: g.players, phase: g.phase, open: g.open === true, ...(g.turns === true ? { turns: true } : {}), ...(g.own === true ? { own: true } : {})
  };
}

/** A finished race puzzle: the time in milliseconds and the mistakes, checked. */
export function cleanRaceEntry(ms: unknown, mistakes: unknown): { ms: number; mistakes: number } | undefined {
  return isInt(ms) && ms >= 0 && ms <= 24 * 60 * 60 * 1000 && isInt(mistakes) && mistakes >= 0 && mistakes <= 999 ? { ms, mistakes } : undefined;
}
