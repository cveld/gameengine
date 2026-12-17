// Wire types and input validation for Multiplayer Sudoku. Everything that
// arrives from another client (or from localStorage) goes through these
// cleaners before it is used.
import { isDifficulty, isRuleMode, type Difficulty, type RoundId, type RuleMode, type Snapshot } from "./sudoku.logic";

export const MAX_NAME_LENGTH = 20;

export interface SudokuPlayer {
  clientId: string;
  name: string;
  joinedAt: number;
}

export interface AnnouncePayload extends SudokuPlayer {
  round?: RoundId;
}

export interface NewGamePayload extends RoundId {
  difficulty: Difficulty;
  mode: RuleMode;
}

export interface SyncPayload extends NewGamePayload {
  snapshot: Snapshot;
  players: SudokuPlayer[];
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

export const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
export const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;

export function cleanPlayer(value: unknown): SudokuPlayer | undefined {
  const p = value as Partial<SudokuPlayer> | undefined;
  if (!p || !isId(p.clientId) || typeof p.name !== "string" || !isInt(p.joinedAt)) return undefined;
  return { clientId: p.clientId, name: p.name.trim().substring(0, MAX_NAME_LENGTH) || "Player", joinedAt: p.joinedAt };
}

export function cleanRoundId(value: unknown): RoundId | undefined {
  const r = value as Partial<RoundId> | undefined;
  if (!r || !isInt(r.n) || r.n < 0 || r.n > 1e9 || !isInt(r.seed) || r.seed < 0 || r.seed > 0xffffffff) return undefined;
  return { n: r.n, seed: r.seed };
}

export function cleanNewGame(value: unknown): NewGamePayload | undefined {
  const id = cleanRoundId(value);
  const { difficulty, mode = "check" } = (value ?? {}) as Partial<NewGamePayload>;
  return id && isDifficulty(difficulty) && isRuleMode(mode) ? { ...id, difficulty, mode } : undefined;
}

/** A snapshot with its arrays capped; undefined when it is not shaped like one. */
export function cleanSnapshot(value: unknown): Snapshot | undefined {
  const s = value as Partial<Snapshot> | undefined;
  if (!s || !Array.isArray(s.claims) || !Array.isArray(s.mistakes)) return undefined;
  return { claims: s.claims.slice(0, 81), mistakes: s.mistakes.slice(0, 32) };
}

