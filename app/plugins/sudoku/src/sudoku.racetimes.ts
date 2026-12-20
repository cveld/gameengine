// The race times on the server (the Highscores Function App, see api/src/functions/racetimes.ts) and what
// this browser remembers of them: its player id, its own best times (also shown when the server cannot
// be reached) and results that could not be sent yet.
import { newId } from "@/engine/observable";
import { readJson, readText, writeJson, writeText } from "@/engine/storage";
import { better, parsePuzzleId, raceScore, type Board, type BoardRow, type RaceEntry, type SetSummary } from "./sudoku.race";

export const RACE_API = "https://func-gameengine-highscores.azurewebsites.net/api/racetimes";
const ID_KEY = "sudokuPlayerId";
const BESTS_KEY = "sudokuRaceBests";
const PENDING_KEY = "sudokuRacePending";
const TIMEOUT_MS = 8000;
const MAX_PENDING = 30;

/** Who we are on the server: random, kept in this browser (there are no accounts). */
export function playerId(): string {
  const saved = readText(ID_KEY);
  if (saved && /^[A-Za-z0-9-]{8,40}$/.test(saved)) return saved;
  const id = newId();
  writeText(ID_KEY, id);
  return id;
}

// --- Own best times -------------------------------------------------------------------

type Bests = Record<string, RaceEntry>;

function cleanEntry(value: unknown): RaceEntry | undefined {
  const e = value as Partial<RaceEntry> | undefined;
  return e && Number.isInteger(e.ms) && Number.isInteger(e.mistakes) && e.ms! >= 0 && e.mistakes! >= 0 ? { ms: e.ms!, mistakes: e.mistakes! } : undefined;
}

export function loadBests(): Bests {
  const raw = readJson<Record<string, unknown>>(BESTS_KEY, {});
  const out: Bests = {};
  if (raw && typeof raw === "object") for (const [id, value] of Object.entries(raw)) if (parsePuzzleId(id) && cleanEntry(value)) out[id] = cleanEntry(value)!;
  return out;
}

/** Remembers `entry` when it beats this browser's best time for the puzzle; returns whether it did. */
export function recordBest(puzzle: string, entry: RaceEntry): boolean {
  const bests = loadBests();
  if (bests[puzzle] && !better(entry, bests[puzzle])) return false;
  bests[puzzle] = entry;
  writeJson(BESTS_KEY, bests);
  return true;
}

// --- Results that still have to be sent ----------------------------------------------------

export interface Pending extends RaceEntry {
  puzzle: string;
  name: string;
}

export function loadPending(): Pending[] {
  const raw = readJson<unknown>(PENDING_KEY, []);
  return (Array.isArray(raw) ? raw : []).slice(0, MAX_PENDING).filter((p): p is Pending =>
    !!p && !!parsePuzzleId(p.puzzle) && typeof p.name === "string" && !!cleanEntry(p));
}

const savePending = (list: Pending[]) => writeJson(PENDING_KEY, list.slice(-MAX_PENDING));

// --- Server calls ---------------------------------------------------------------------------

async function call<T>(url: string, init?: RequestInit): Promise<T | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    return response.ok ? ((await response.json()) as T) : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

const query = (params: Record<string, string>) => `${RACE_API}?${new URLSearchParams({ ...params, player: playerId() })}`;

/** The best times of one puzzle (undefined when the server cannot be reached); with `players` also the ranking among them. */
export const fetchBoard = (puzzle: string, players: string[] = []) => call<Board>(query(players.length ? { puzzle, players: players.join(",") } : { puzzle }));

/** The best time and number of players of every puzzle in a set, and our own times (`own`). */
export const fetchSummary = (size: number, difficulty: string) =>
  call<SetSummary & { numbers: { own?: BoardRow }[] }>(query({ category: `${size}-${difficulty}` }));

export type Sent = Board & { improved: boolean };

/** Sends a finished attempt; keeps it to retry later when that fails. */
export async function submitTime(puzzle: string, name: string, entry: RaceEntry): Promise<Sent | undefined> {
  recordBest(puzzle, entry);
  const sent = await post(puzzle, name, entry);
  if (!sent) savePending([...loadPending(), { puzzle, name, ...entry }]);
  else void flushPending();
  return sent;
}

const post = (puzzle: string, name: string, entry: RaceEntry) =>
  call<Sent>(RACE_API, {
    method: "POST",
    // text/plain: a "simple" request, so no preflight is needed (the function reads the body as JSON anyway).
    headers: { "Content-Type": "text/plain;charset=UTF-8" },
    body: JSON.stringify({ puzzle, playerId: playerId(), name, ms: entry.ms, mistakes: entry.mistakes })
  });

/** Tries again to send what failed earlier. */
export async function flushPending(): Promise<void> {
  const list = loadPending();
  if (!list.length) return;
  const left: Pending[] = [];
  for (const p of list) if (!(await post(p.puzzle, p.name, p))) left.push(p);
  savePending(left);
}

export { raceScore };
