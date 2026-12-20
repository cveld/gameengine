// Pure rules of the Sudoku race times: what is a valid result and how results are ranked.
// Kept free of Azure imports so that the app's test suite can load and test it.

/** Must match `sudoku.race.ts` in the app: puzzle identifiers like "9-easy-03". */
export const PUZZLES_PER_SET = 12;
export const PENALTY_MS = 30_000;
const PUZZLE = /^(6|9)-(easy|medium|hard)-(\d{2})$/;
const PLAYER = /^[A-Za-z0-9-]{8,40}$/;

/** The fastest a puzzle can plausibly be solved by hand (typing included), by grid size. */
const MIN_MS: Record<number, number> = { 6: 8_000, 9: 20_000 };
const MAX_MS = 3 * 60 * 60 * 1000;
const MAX_MISTAKES = 99;
export const MAX_NAME = 20;

export interface Result {
    puzzle: string;
    playerId: string;
    name: string;
    ms: number;
    mistakes: number;
}

export const isPuzzleId = (id: unknown): id is string => {
    if (typeof id !== 'string') return false;
    const m = PUZZLE.exec(id);
    return !!m && Number(m[3]) >= 1 && Number(m[3]) <= PUZZLES_PER_SET;
};

export const isCategory = (value: unknown): value is string => typeof value === 'string' && /^(6|9)-(easy|medium|hard)$/.test(value);

export const isPlayerId = (id: unknown): id is string => typeof id === 'string' && PLAYER.test(id);

/** The player ids of a room ("a,b,c"): valid ones only, without doubles, at most 32. */
export function parsePlayers(value: string | null | undefined): string[] | undefined {
    if (!value) return undefined;
    const ids = [...new Set(value.split(',').filter(isPlayerId))].slice(0, 32);
    return ids.length ? ids : undefined;
}

export const score = (ms: number, mistakes: number): number => ms + mistakes * PENALTY_MS;

/** A cleaned result, or the reason it is refused. */
export function validate(body: unknown): { result: Result } | { error: string } {
    const b = (body ?? {}) as Partial<Record<keyof Result, unknown>>;
    if (!isPuzzleId(b.puzzle)) return { error: 'Unknown puzzle.' };
    if (!isPlayerId(b.playerId)) return { error: 'Invalid player.' };
    const name = typeof b.name === 'string' ? b.name.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, MAX_NAME) : '';
    if (!name) return { error: 'A name is required.' };
    const { ms, mistakes } = b;
    if (typeof ms !== 'number' || !Number.isInteger(ms) || typeof mistakes !== 'number' || !Number.isInteger(mistakes)) return { error: 'Invalid time.' };
    if (mistakes < 0 || mistakes > MAX_MISTAKES) return { error: 'Invalid mistakes.' };
    const size = Number(b.puzzle.charAt(0));
    if (ms < MIN_MS[size] || ms > MAX_MS) return { error: 'Implausible time.' };
    return { result: { puzzle: b.puzzle, playerId: b.playerId, name, ms, mistakes } };
}

export interface Stored {
    name: string;
    ms: number;
    mistakes: number;
    score: number;
    playerId: string;
}

/** Best first; equal scores: the faster time, then the name (so the order never jumps). */
export const rank = <T extends { score: number; ms: number; name: string }>(rows: T[]): T[] =>
    [...rows].sort((a, b) => a.score - b.score || a.ms - b.ms || a.name.localeCompare(b.name));

/** Is `candidate` a better result than what a player has stored? */
export const improves = (candidate: { ms: number; mistakes: number }, stored?: { ms: number; mistakes: number }): boolean =>
    !stored || score(candidate.ms, candidate.mistakes) < score(stored.ms, stored.mistakes);
