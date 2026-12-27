// The player's room session in localStorage, so that leaving the page (home
// menu, reload, a phone killing the tab) and coming back continues the same
// puzzle in the same room: same player identity, same progress, same notes.
import { readJson, writeJson } from "@/engine/storage";
import type { Snapshot } from "./sudoku.logic";
import { parsePuzzleId } from "./sudoku.race";
import { isPhase, type Phase, type RoundSpec } from "./sudoku.series";
import { cleanPlayer, cleanResults, cleanScoresFrom, cleanSnapshot, cleanSpec, isId, isInt, MAX_NAME_LENGTH, resultsToWire, type SudokuPlayer, type SyncPayload } from "./sudoku.wire";

/** Private marks per cell: [cell, corner digits, centre digits, colour indexes]. */
export type MarkRecord = [cell: number, corner: number[], centre: number[], colours: number[]];

export interface SavedMarks {
  /** The round the marks belong to (Round.key); marks of another round are dropped. */
  round: string;
  cells: MarkRecord[];
}

export interface SavedSession {
  room: string;
  name: string;
  clientId: string;
  joinedAt: number;
  /** The current puzzle of the game. */
  round: RoundSpec;
  snapshot: Snapshot;
  players: SudokuPlayer[];
  phase: Phase;
  epoch: number;
  ready: boolean;
  /** Points of the finished puzzles of a series, in wire form. */
  results: SyncPayload["results"];
  /** Scores count from this puzzle number on. */
  scoresFrom: number;
  /** When the puzzle began to be played, and when it was solved (this browser's clock): the room clock goes on after a reload. */
  startedAt?: number;
  finishedAt?: number;
  /** A game of turns: the turn going on and when it began, so that a reload does not restart it. */
  turn?: { key: string; since: number };
  /** Since when the app was out of sight (or the room left): the clocks stood still from then on. */
  idleAt?: number;
  marks?: SavedMarks;
  savedAt: number;
}

const KEY = "sudokuSession";
/** A room is forgotten after this long without play. */
export const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const digits = (value: unknown, max: number): number[] | undefined =>
  Array.isArray(value) && value.length <= max && value.every(v => isInt(v) && v >= 0 && v <= 9) ? (value as number[]) : undefined;

function cleanMarks(value: unknown): SavedMarks | undefined {
  const m = value as Partial<SavedMarks> | undefined;
  if (!m || typeof m.round !== "string" || m.round.length > 32 || !Array.isArray(m.cells)) return undefined;
  const cells: MarkRecord[] = [];
  for (const record of m.cells.slice(0, 81)) {
    if (!Array.isArray(record)) continue;
    const [cell, corner, centre, colours] = record;
    const c = digits(corner, 9), n = digits(centre, 9), k = digits(colours, 9);
    if (isInt(cell) && cell >= 0 && cell < 81 && c && n && k) cells.push([cell, c, n, k]);
  }
  return { round: m.round, cells };
}

/** The stored session, if it is well-formed and recent; anything else is ignored. */
export function loadSession(now = Date.now()): SavedSession | undefined {
  const s = readJson<Partial<SavedSession> | null>(KEY, null);
  if (!s || typeof s !== "object") return undefined;
  const round = cleanSpec(s.round);
  const snapshot = cleanSnapshot(s.snapshot);
  if (!round || !snapshot || !isId(s.clientId) || !isInt(s.joinedAt) || !isInt(s.savedAt)) return undefined;
  if (typeof s.room !== "string" || !/^[A-Z0-9]{1,8}$/.test(s.room) || typeof s.name !== "string" || !s.name.trim()) return undefined;
  if (now - s.savedAt > SESSION_MAX_AGE_MS || s.savedAt > now + 60_000) return undefined;
  const players = (Array.isArray(s.players) ? s.players.slice(0, 32) : []).map(cleanPlayer).filter((p): p is SudokuPlayer => !!p);
  const epoch = isInt(s.epoch) && s.epoch >= 0 && s.epoch < 1e9 ? s.epoch : 0;
  return {
    room: s.room, name: s.name.trim().substring(0, MAX_NAME_LENGTH), clientId: s.clientId, joinedAt: s.joinedAt,
    round, snapshot, players, phase: isPhase(s.phase) ? s.phase : "playing", epoch, ready: s.ready === true,
    results: resultsToWire(cleanResults(s.results)), scoresFrom: cleanScoresFrom(s.scoresFrom), marks: cleanMarks(s.marks), savedAt: s.savedAt,
    ...(isInt(s.startedAt) && s.startedAt > 0 && s.startedAt <= now ? { startedAt: s.startedAt } : {}),
    ...(isInt(s.finishedAt) && s.finishedAt > 0 && s.finishedAt <= now ? { finishedAt: s.finishedAt } : {}),
    ...(isInt(s.idleAt) && s.idleAt > 0 && s.idleAt <= now ? { idleAt: s.idleAt } : {}),
    ...(s.turn && typeof s.turn.key === "string" && s.turn.key.length <= 128 && isInt(s.turn.since) && s.turn.since > 0 && s.turn.since <= now ? { turn: { key: s.turn.key, since: s.turn.since } } : {})
  };
}

export function saveSession(session: SavedSession): void {
  writeJson(KEY, session);
}

export function clearSession(): void {
  writeJson(KEY, null);
}

// --- A race in progress -----------------------------------------------------------------------

/** The race screen this browser was on: the puzzle being played (with its digits and clock), or none yet (the choice of puzzles). */
export interface SavedRace {
  puzzle?: string;
  snapshot?: Snapshot;
  /** When the clock of the puzzle started (moved on while the clock is paused). */
  startedAt?: number;
  /** Was on the overview of puzzles while this puzzle was in progress (its clock waits). */
  overview?: boolean;
  /** Set when the clock was paused (the player was away): the clock stays where it was until they are back. */
  pausedAt?: number;
  marks?: SavedMarks;
  /** Was on the race screens (reload goes back to them). */
  active: boolean;
  savedAt: number;
}

const RACE_KEY = "sudokuRace";

export function loadRace(now = Date.now()): SavedRace | undefined {
  const r = readJson<Partial<SavedRace> | null>(RACE_KEY, null);
  if (!r || typeof r !== "object" || !isInt(r.savedAt) || now - r.savedAt > SESSION_MAX_AGE_MS || r.savedAt > now + 60_000) return undefined;
  const puzzle = parsePuzzleId(r.puzzle) ? (r.puzzle as string) : undefined;
  const snapshot = cleanSnapshot(r.snapshot);
  const started = isInt(r.startedAt) && r.startedAt > 0 && r.startedAt <= now + 60_000 ? r.startedAt : undefined;
  const active = r.active === true;
  if (!puzzle || !snapshot || !started) return { active, savedAt: r.savedAt };
  const paused = isInt(r.pausedAt) && r.pausedAt >= started && r.pausedAt <= now + 60_000 ? r.pausedAt : undefined;
  return { puzzle, snapshot, startedAt: started, ...(paused !== undefined ? { pausedAt: paused } : {}), ...(r.overview === true ? { overview: true } : {}), marks: cleanMarks(r.marks), active, savedAt: r.savedAt };
}

export function saveRace(race: SavedRace): void {
  writeJson(RACE_KEY, race);
}

export function clearRace(): void {
  writeJson(RACE_KEY, null);
}

// --- The rooms this browser was in ------------------------------------------------------------

export interface KnownRoom {
  room: string;
  /** When we were last there. */
  at: number;
}

const ROOMS_KEY = "sudokuRooms";
const ROOMS_MAX = 6;
const ROOMS_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** The rooms joined earlier, the latest first, so that the lobby can offer them. */
export function loadRooms(now = Date.now()): KnownRoom[] {
  const list = readJson<unknown>(ROOMS_KEY, []);
  if (!Array.isArray(list)) return [];
  const rooms: KnownRoom[] = [];
  for (const item of list) {
    const r = item as Partial<KnownRoom> | null;
    if (r && typeof r.room === "string" && /^[A-Z0-9]{1,8}$/.test(r.room) && isInt(r.at) && r.at <= now + 60_000 && now - r.at <= ROOMS_MAX_AGE_MS && !rooms.some(x => x.room === r.room)) rooms.push({ room: r.room, at: r.at });
  }
  return rooms.sort((a, b) => b.at - a.at).slice(0, ROOMS_MAX);
}

export function rememberRoom(room: string, now = Date.now()): void {
  writeJson(ROOMS_KEY, [{ room, at: now }, ...loadRooms(now).filter(r => r.room !== room)].slice(0, ROOMS_MAX));
}

export function forgetRoom(room: string, now = Date.now()): void {
  writeJson(ROOMS_KEY, loadRooms(now).filter(r => r.room !== room));
}
