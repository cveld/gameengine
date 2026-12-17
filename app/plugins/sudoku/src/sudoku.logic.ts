// Pure Sudoku logic for the multiplayer game: a seeded puzzle generator (every
// client derives the same puzzle and solution from the same seed) and the
// shared round state (who claimed which cell, who made mistakes). No DOM, no
// network, so it runs in Node tests as well.

export type Difficulty = "easy" | "medium" | "hard";
export const DIFFICULTIES: readonly Difficulty[] = ["easy", "medium", "hard"];
/** Number of given cells the generator aims for; harder puzzles keep fewer. */
export const GIVENS: Record<Difficulty, number> = { easy: 40, medium: 32, hard: 27 };

export const CELLS = 81;
export const POINTS_CORRECT = 10;
export const POINTS_MISTAKE = 5;

/**
 * How digits are judged. "check": a wrong digit is refused at once (-5 points)
 * and never stays on the board. "free": any digit is placed, like on paper (or
 * in SudokuPad); wrong digits stay until someone changes them and only the
 * optional hints show them. Chosen per puzzle by whoever starts it.
 */
export type RuleMode = "check" | "free";
export const RULE_MODES: readonly RuleMode[] = ["check", "free"];
export function isRuleMode(value: unknown): value is RuleMode {
  return value === "check" || value === "free";
}

export const rowOf = (cell: number) => Math.floor(cell / 9);
export const colOf = (cell: number) => cell % 9;
export const boxOf = (cell: number) => Math.floor(rowOf(cell) / 3) * 3 + Math.floor(colOf(cell) / 3);

export function isDifficulty(value: unknown): value is Difficulty {
  return typeof value === "string" && (DIFFICULTIES as readonly string[]).includes(value);
}

/** True when two different cells share a row, column or box. */
export function sees(a: number, b: number): boolean {
  return a !== b && (rowOf(a) === rowOf(b) || colOf(a) === colOf(b) || boxOf(a) === boxOf(b));
}

/** For every cell, the 20 other cells in its row, column or box. */
export const PEERS: readonly (readonly number[])[] = Array.from({ length: CELLS }, (_, a) =>
  Array.from({ length: CELLS }, (_, b) => b).filter(b => sees(a, b)));

/** Where the n-th of `count` corner marks goes: alternating left/right, row by row from top to bottom, never in the middle column. */
export function cornerSlot(index: number, count: number): { side: "left" | "right"; top: number } {
  const rows = Math.ceil(count / 2);
  const row = Math.floor(index / 2);
  return { side: index % 2 === 0 ? "left" : "right", top: rows === 1 ? 16 : 16 + (row * 68) / (rows - 1) };
}

// --- Seeded generator ---------------------------------------------------------

/** mulberry32: a small deterministic PRNG, identical in every JavaScript engine. */
export function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: T[], rng: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function popcount(mask: number): number {
  let n = 0;
  for (; mask; mask &= mask - 1) n++;
  return n;
}

interface SearchState {
  grid: number[];
  rows: number[];
  cols: number[];
  boxes: number[];
  limit: number;
  rng?: () => number;
  count: number;
  solution?: number[];
}

function search(s: SearchState): void {
  // Pick the empty cell with the fewest candidates (minimum remaining values).
  let best = -1;
  let bestMask = 0;
  let bestCount = 10;
  for (let c = 0; c < CELLS; c++) {
    if (s.grid[c]) continue;
    const mask = ~(s.rows[rowOf(c)] | s.cols[colOf(c)] | s.boxes[boxOf(c)]) & 0x1ff;
    const n = popcount(mask);
    if (n < bestCount) {
      best = c;
      bestMask = mask;
      bestCount = n;
      if (n <= 1) break;
    }
  }
  if (best < 0) {
    s.count++;
    s.solution ??= s.grid.slice();
    return;
  }
  if (bestCount === 0) return;
  const digits: number[] = [];
  for (let d = 1; d <= 9; d++) if (bestMask & (1 << (d - 1))) digits.push(d);
  if (s.rng) shuffle(digits, s.rng);
  const r = rowOf(best), c = colOf(best), b = boxOf(best);
  for (const d of digits) {
    const bit = 1 << (d - 1);
    s.grid[best] = d;
    s.rows[r] |= bit; s.cols[c] |= bit; s.boxes[b] |= bit;
    search(s);
    s.grid[best] = 0;
    s.rows[r] &= ~bit; s.cols[c] &= ~bit; s.boxes[b] &= ~bit;
    if (s.count >= s.limit) return;
  }
}

function runSearch(input: readonly number[], limit: number, rng?: () => number): SearchState {
  const s: SearchState = { grid: input.slice(), rows: Array(9).fill(0), cols: Array(9).fill(0), boxes: Array(9).fill(0), limit, rng, count: 0 };
  for (let c = 0; c < CELLS; c++) {
    const d = s.grid[c];
    if (!d) continue;
    const bit = 1 << (d - 1);
    // A given that clashes with another given has no solution.
    if ((s.rows[rowOf(c)] | s.cols[colOf(c)] | s.boxes[boxOf(c)]) & bit) {
      s.limit = 0;
      return s;
    }
    s.rows[rowOf(c)] |= bit; s.cols[colOf(c)] |= bit; s.boxes[boxOf(c)] |= bit;
  }
  search(s);
  return s;
}

/** Number of solutions of a grid (0 = empty cell), counted up to `limit`. */
export function countSolutions(grid: readonly number[], limit = 2): number {
  return runSearch(grid, limit).count;
}

export interface Puzzle {
  /** 81 cells, 0 = empty. */
  givens: number[];
  /** The one valid completion of `givens`. */
  solution: number[];
}

/**
 * The same seed and difficulty always give the same puzzle. The puzzle has
 * exactly one solution; the number of givens is at least GIVENS[difficulty]
 * (removal stops early when no further cell can go without losing uniqueness).
 */
export function generatePuzzle(seed: number, difficulty: Difficulty): Puzzle {
  const rng = mulberry32(seed);
  const solution = runSearch(Array(CELLS).fill(0), 1, rng).solution!;
  const givens = solution.slice();
  let remaining = CELLS;
  for (const cell of shuffle(Array.from({ length: CELLS }, (_, i) => i), rng)) {
    if (remaining <= GIVENS[difficulty]) break;
    const digit = givens[cell];
    givens[cell] = 0;
    if (countSolutions(givens, 2) === 1) remaining--;
    else givens[cell] = digit;
  }
  return { givens, solution };
}

// --- Shared round state -------------------------------------------------------

export interface RoundId {
  /** Counts "new game" requests; 0 is the provisional first round of an empty room. */
  n: number;
  seed: number;
}

/** Does round `a` replace round `b`? Higher counter wins; equal counters tie-break on the seed. */
export function supersedes(a: RoundId, b: RoundId): boolean {
  return a.n > b.n || (a.n === b.n && a.seed < b.seed);
}

/** What a player put in a cell. `digit` 0 means "erased" (free mode only). */
export interface Entry {
  by: string;
  ts: number;
  digit: number;
}

/** [cell, by, ts, digit]; `digit` is missing in older messages and then means the solution digit. */
export type EntryRecord = [cell: number, by: string, ts: number, digit?: number];
export type MistakeEntry = [by: string, count: number];

export interface Snapshot {
  claims: EntryRecord[];
  mistakes: MistakeEntry[];
}

export type FillResult = "correct" | "wrong" | "erased" | "ignored";

export interface Score {
  clientId: string;
  correct: number;
  mistakes: number;
  points: number;
}

/**
 * One puzzle played by a whole room. Every player may fill any cell that is not
 * locked; the outcome is derived from the solution, so clients agree without a
 * server. Each cell holds at most one entry and all clients keep the same one,
 * whatever order the messages arrive in, by one total order per cell:
 *  1. a correct digit beats everything else and locks the cell;
 *  2. among correct digits the earliest wins (ties: the lower client id);
 *  3. among other entries (wrong digits, erasures) the latest wins (same tie-break).
 * In "check" mode only correct digits are ever accepted; wrong ones count as
 * mistakes instead. In "free" mode wrong digits are placed like any other.
 */
export class Round {
  readonly puzzle: Puzzle;
  private entries = new Map<number, Entry>();
  private mistakes = new Map<string, number>();

  constructor(readonly n: number, readonly seed: number, readonly difficulty: Difficulty, readonly mode: RuleMode = "check") {
    this.puzzle = generatePuzzle(seed, difficulty);
  }

  get key(): string {
    return `${this.n}:${this.seed}`;
  }

  isGiven(cell: number): boolean {
    return this.puzzle.givens[cell] !== 0;
  }

  /** The digit shown in a cell: a given, the entry, or 0. */
  value(cell: number): number {
    return this.puzzle.givens[cell] || this.entries.get(cell)?.digit || 0;
  }

  /** The player whose digit is in the cell (undefined for givens and empty cells). */
  claimedBy(cell: number): string | undefined {
    const entry = this.entries.get(cell);
    return entry && entry.digit ? entry.by : undefined;
  }

  /** A given or a correct digit: nobody can change it any more. */
  isLocked(cell: number): boolean {
    return this.isGiven(cell) || this.isCorrect(cell);
  }

  /** The cell shows the right digit (givens included). */
  isCorrect(cell: number): boolean {
    return this.value(cell) === this.puzzle.solution[cell];
  }

  /** The cell shows a digit that is not the solution (only possible in free mode). */
  isWrong(cell: number): boolean {
    const v = this.value(cell);
    return v !== 0 && v !== this.puzzle.solution[cell];
  }

  /** The 81 visible digits (0 = empty). */
  values(): number[] {
    return Array.from({ length: CELLS }, (_, c) => this.value(c));
  }

  /** Does a placed digit in a row, column or box of `cell` already use `digit`? */
  conflictsWith(cell: number, digit: number): boolean {
    return PEERS[cell].some(p => this.value(p) === digit);
  }

  /** Cells with a digit. */
  filledCount(): number {
    let n = 0;
    for (let c = 0; c < CELLS; c++) if (this.value(c)) n++;
    return n;
  }

  /** Cells with the right digit. */
  correctCount(): number {
    let n = 0;
    for (let c = 0; c < CELLS; c++) if (this.isCorrect(c)) n++;
    return n;
  }

  isComplete(): boolean {
    return this.correctCount() === CELLS;
  }

  /** Applies a player's attempt; digit 0 erases (free mode). Out-of-range input and locked cells are ignored. */
  applyFill(cell: number, digit: number, by: string, ts: number): FillResult {
    if (!Number.isInteger(cell) || cell < 0 || cell >= CELLS) return "ignored";
    if (!Number.isInteger(digit) || digit < 0 || digit > 9 || typeof by !== "string" || !Number.isInteger(ts)) return "ignored";
    if (this.isGiven(cell) || (digit === 0 && this.mode !== "free")) return "ignored";
    const correct = digit === this.puzzle.solution[cell];
    if (this.mode === "check" && !correct) {
      this.mistakes.set(by, (this.mistakes.get(by) ?? 0) + 1);
      return "wrong";
    }
    this.place(cell, { by, ts, digit });
    return digit === 0 ? "erased" : correct ? "correct" : "wrong";
  }

  /** Does entry `a` take the cell instead of `b`? A strict total order, see the class comment. */
  private precedes(cell: number, a: Entry, b: Entry): boolean {
    const solution = this.puzzle.solution[cell];
    const aCorrect = a.digit === solution, bCorrect = b.digit === solution;
    if (aCorrect !== bCorrect) return aCorrect;
    if (a.ts !== b.ts) return aCorrect ? a.ts < b.ts : a.ts > b.ts;
    return a.by !== b.by ? a.by < b.by : a.digit < b.digit;
  }

  private place(cell: number, entry: Entry): void {
    const existing = this.entries.get(cell);
    if (!existing || this.precedes(cell, entry, existing)) this.entries.set(cell, entry);
  }

  snapshot(): Snapshot {
    return {
      claims: [...this.entries].map(([cell, e]): EntryRecord => [cell, e.by, e.ts, e.digit]),
      mistakes: [...this.mistakes]
    };
  }

  /** Merges what another player knows. Garbage is skipped. */
  merge(snapshot: Snapshot): void {
    for (const [cell, by, ts, digit = this.puzzle.solution[cell]] of snapshot.claims) {
      if (!Number.isInteger(cell) || cell < 0 || cell >= CELLS || this.isGiven(cell)) continue;
      if (typeof by !== "string" || by.length > 64 || !Number.isInteger(ts) || !Number.isInteger(digit) || digit < 0 || digit > 9) continue;
      // Wrong digits and erasures only exist in free mode.
      if (this.mode === "check" && digit !== this.puzzle.solution[cell]) continue;
      this.place(cell, { by, ts, digit });
    }
    for (const [by, count] of snapshot.mistakes) {
      if (typeof by === "string" && Number.isInteger(count) && count > (this.mistakes.get(by) ?? 0)) this.mistakes.set(by, count);
    }
  }

  /** Points: +10 per cell that shows the right digit (for the player who put it there), -5 per mistake in check mode. */
  scores(): Score[] {
    const byPlayer = new Map<string, Score>();
    const entry = (clientId: string) => {
      let s = byPlayer.get(clientId);
      if (!s) byPlayer.set(clientId, (s = { clientId, correct: 0, mistakes: 0, points: 0 }));
      return s;
    };
    for (const [cell, e] of this.entries) if (e.digit && e.digit === this.puzzle.solution[cell]) entry(e.by).correct++;
    for (const [by, count] of this.mistakes) entry(by).mistakes = count;
    for (const s of byPlayer.values()) s.points = Math.max(0, s.correct * POINTS_CORRECT - s.mistakes * POINTS_MISTAKE);
    return [...byPlayer.values()];
  }
}
