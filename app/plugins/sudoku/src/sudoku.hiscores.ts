// The race times this browser has seen: its own and those of other players in the rooms it was in.
// There is no server: the list lives in localStorage, so every browser has its own view of the
// "hiscores", filled by the races it took part in. Pure functions over `readJson` / `writeJson`.
import { readJson, writeJson } from "@/engine/storage";
import { DIFFICULTIES, isDifficulty, isSize, type Difficulty, type Size } from "./sudoku.logic";
import { raceScore } from "./sudoku.series";
import { cleanRaceEntry, isId, isInt, MAX_NAME_LENGTH } from "./sudoku.wire";

export interface Hiscore {
  /** Which race result this is, so that it is stored once however often it is announced. */
  id: string;
  name: string;
  ms: number;
  mistakes: number;
  size: Size;
  difficulty: Difficulty;
  /** Made on this browser. */
  mine: boolean;
  at: number;
}

const KEY = "sudokuHiscores";
/** Kept per grid size and difficulty. */
export const MAX_PER_CATEGORY = 20;

export const hiscoreScore = (h: Pick<Hiscore, "ms" | "mistakes">): number => raceScore(h);

const clean = (value: unknown): Hiscore | undefined => {
  const h = value as Partial<Hiscore> | undefined;
  if (!h || typeof h.id !== "string" || h.id.length > 80 || typeof h.name !== "string" || !isSize(h.size) || !isDifficulty(h.difficulty) || !isInt(h.at)) return undefined;
  const e = cleanRaceEntry(h.ms, h.mistakes);
  return e ? { id: h.id, name: h.name.substring(0, MAX_NAME_LENGTH), ...e, size: h.size, difficulty: h.difficulty, mine: h.mine === true, at: h.at } : undefined;
};

const sorted = (list: Hiscore[]) => list.sort((a, b) => hiscoreScore(a) - hiscoreScore(b) || a.ms - b.ms || a.at - b.at);

export function loadHiscores(): Hiscore[] {
  const raw = readJson<unknown>(KEY, []);
  return sorted((Array.isArray(raw) ? raw.slice(0, 400) : []).map(clean).filter((h): h is Hiscore => !!h));
}

/** Adds a result unless it is known already; returns whether the list changed. */
export function recordHiscore(entry: Omit<Hiscore, "at"> & { at?: number }): boolean {
  if (!isId(entry.id)) return false;
  const list = loadHiscores();
  if (list.some(h => h.id === entry.id)) return false;
  const added = clean({ ...entry, at: entry.at ?? Date.now() });
  if (!added) return false;
  list.push(added);
  // Keep the best of every category.
  const kept: Hiscore[] = [], counts = new Map<string, number>();
  for (const h of sorted(list)) {
    const key = `${h.size}/${h.difficulty}`, n = counts.get(key) ?? 0;
    if (n < MAX_PER_CATEGORY) { kept.push(h); counts.set(key, n + 1); }
  }
  if (!kept.includes(added)) return false;
  writeJson(KEY, kept);
  return true;
}

/** The best results of one grid size and difficulty. */
export const topHiscores = (size: Size, difficulty: Difficulty, limit = 10, list = loadHiscores()): Hiscore[] =>
  list.filter(h => h.size === size && h.difficulty === difficulty).slice(0, limit);

/** The grid size / difficulty combinations that have results. */
export function hiscoreCategories(list = loadHiscores()): { size: Size; difficulty: Difficulty }[] {
  const seen = new Map<string, { size: Size; difficulty: Difficulty }>();
  for (const h of list) seen.set(`${h.size}/${h.difficulty}`, { size: h.size, difficulty: h.difficulty });
  return [...seen.values()].sort((a, b) => b.size - a.size || DIFFICULTIES.indexOf(a.difficulty) - DIFFICULTIES.indexOf(b.difficulty));
}
