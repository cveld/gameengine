// The player's room session in localStorage, so that leaving the page (home
// menu, reload, a phone killing the tab) and coming back continues the same
// puzzle in the same room: same player identity, same progress, same notes.
import { readJson, writeJson } from "@/engine/storage";
import type { Snapshot } from "./sudoku.logic";
import { cleanNewGame, cleanPlayer, cleanSnapshot, isId, isInt, MAX_NAME_LENGTH, type NewGamePayload, type SudokuPlayer } from "./sudoku.wire";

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
  round: NewGamePayload;
  snapshot: Snapshot;
  players: SudokuPlayer[];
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
  const round = cleanNewGame(s.round);
  const snapshot = cleanSnapshot(s.snapshot);
  if (!round || !snapshot || !isId(s.clientId) || !isInt(s.joinedAt) || !isInt(s.savedAt)) return undefined;
  if (typeof s.room !== "string" || !/^[A-Z0-9]{1,8}$/.test(s.room) || typeof s.name !== "string" || !s.name.trim()) return undefined;
  if (now - s.savedAt > SESSION_MAX_AGE_MS || s.savedAt > now + 60_000) return undefined;
  const players = (Array.isArray(s.players) ? s.players.slice(0, 32) : []).map(cleanPlayer).filter((p): p is SudokuPlayer => !!p);
  return {
    room: s.room, name: s.name.trim().substring(0, MAX_NAME_LENGTH), clientId: s.clientId, joinedAt: s.joinedAt,
    round, snapshot, players, marks: cleanMarks(s.marks), savedAt: s.savedAt
  };
}

export function saveSession(session: SavedSession): void {
  writeJson(KEY, session);
}

export function clearSession(): void {
  writeJson(KEY, null);
}
