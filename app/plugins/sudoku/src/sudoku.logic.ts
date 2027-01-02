// Pure Sudoku logic for the multiplayer game: a seeded puzzle generator (every
// client derives the same puzzle and solution from the same seed) and the
// shared round state (who claimed which cell, who made mistakes). No DOM, no
// network, so it runs in Node tests as well.

export type Difficulty = "easy" | "medium" | "hard";
export const DIFFICULTIES: readonly Difficulty[] = ["easy", "medium", "hard"];

/** Grid sizes: 9x9 (boxes of 3x3) and 6x6 (boxes of 2 rows by 3 columns). */
export type Size = 6 | 9;
export const SIZES: readonly Size[] = [6, 9];
export function isSize(value: unknown): value is Size {
  return value === 6 || value === 9;
}

/** Number of given cells the generator aims for; harder puzzles keep fewer. */
export const GIVENS_BY_SIZE: Record<Size, Record<Difficulty, number>> = {
  9: { easy: 40, medium: 32, hard: 27 },
  6: { easy: 22, medium: 18, hard: 14 }
};
/** The 9x9 targets. */
export const GIVENS: Record<Difficulty, number> = GIVENS_BY_SIZE[9];

/** Cells of the largest grid; the cap for anything that is sized per grid. */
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

/** Rows, columns, boxes and peers of one grid size. */
export interface Geometry {
  size: Size;
  cells: number;
  boxRows: number;
  boxCols: number;
  rowOf(cell: number): number;
  colOf(cell: number): number;
  boxOf(cell: number): number;
  sees(a: number, b: number): boolean;
  /** For every cell, the other cells in its row, column or box (20 in 9x9, 15 in 6x6). */
  peers: readonly (readonly number[])[];
}

const geometries = new Map<Size, Geometry>();

export function geometry(size: Size = 9): Geometry {
  let geo = geometries.get(size);
  if (!geo) {
    const boxRows = size === 9 ? 3 : 2, boxCols = 3;
    const rowOf = (cell: number) => Math.floor(cell / size);
    const colOf = (cell: number) => cell % size;
    const boxOf = (cell: number) => Math.floor(rowOf(cell) / boxRows) * (size / boxCols) + Math.floor(colOf(cell) / boxCols);
    const sees = (a: number, b: number) => a !== b && (rowOf(a) === rowOf(b) || colOf(a) === colOf(b) || boxOf(a) === boxOf(b));
    const cells = size * size;
    const peers = Array.from({ length: cells }, (_, a) => Array.from({ length: cells }, (_, b) => b).filter(b => sees(a, b)));
    geometries.set(size, (geo = { size, cells, boxRows, boxCols, rowOf, colOf, boxOf, sees, peers }));
  }
  return geo;
}

// The 9x9 helpers, kept for the common case.
const GEO9 = geometry(9);
export const rowOf = GEO9.rowOf;
export const colOf = GEO9.colOf;
export const boxOf = GEO9.boxOf;

export function isDifficulty(value: unknown): value is Difficulty {
  return typeof value === "string" && (DIFFICULTIES as readonly string[]).includes(value);
}

/** True when two different cells of a 9x9 grid share a row, column or box. */
export const sees = GEO9.sees;

/** For every cell of a 9x9 grid, the 20 other cells in its row, column or box. */
export const PEERS = GEO9.peers;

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
  geo: Geometry;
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
  const { geo } = s;
  let bestCount = geo.size + 1;
  const full = (1 << geo.size) - 1;
  for (let c = 0; c < geo.cells; c++) {
    if (s.grid[c]) continue;
    const mask = ~(s.rows[geo.rowOf(c)] | s.cols[geo.colOf(c)] | s.boxes[geo.boxOf(c)]) & full;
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
  for (let d = 1; d <= geo.size; d++) if (bestMask & (1 << (d - 1))) digits.push(d);
  if (s.rng) shuffle(digits, s.rng);
  const r = geo.rowOf(best), c = geo.colOf(best), b = geo.boxOf(best);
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

function runSearch(input: readonly number[], limit: number, rng: (() => number) | undefined, geo: Geometry): SearchState {
  const n = geo.size;
  const s: SearchState = { geo, grid: input.slice(), rows: Array(n).fill(0), cols: Array(n).fill(0), boxes: Array(n).fill(0), limit, rng, count: 0 };
  for (let c = 0; c < geo.cells; c++) {
    const d = s.grid[c];
    if (!d) continue;
    const bit = 1 << (d - 1);
    // A given that clashes with another given has no solution.
    if ((s.rows[geo.rowOf(c)] | s.cols[geo.colOf(c)] | s.boxes[geo.boxOf(c)]) & bit) {
      s.limit = 0;
      return s;
    }
    s.rows[geo.rowOf(c)] |= bit; s.cols[geo.colOf(c)] |= bit; s.boxes[geo.boxOf(c)] |= bit;
  }
  search(s);
  return s;
}

/** Number of solutions of a grid (0 = empty cell; 36 or 81 cells), counted up to `limit`. */
export function countSolutions(grid: readonly number[], limit = 2): number {
  return runSearch(grid, limit, undefined, geometry(grid.length === 36 ? 6 : 9)).count;
}

export interface Puzzle {
  /** size x size cells, 0 = empty. */
  givens: number[];
  /** The one valid completion of `givens`. */
  solution: number[];
}

/**
 * The same seed and difficulty always give the same puzzle. The puzzle has
 * exactly one solution; the number of givens is at least GIVENS[difficulty]
 * (removal stops early when no further cell can go without losing uniqueness).
 */
export function generatePuzzle(seed: number, difficulty: Difficulty, size: Size = 9): Puzzle {
  const geo = geometry(size);
  const rng = mulberry32(seed);
  const solution = runSearch(Array(geo.cells).fill(0), 1, rng, geo).solution!;
  const givens = solution.slice();
  let remaining = geo.cells;
  for (const cell of shuffle(Array.from({ length: geo.cells }, (_, i) => i), rng)) {
    if (remaining <= GIVENS_BY_SIZE[size][difficulty]) break;
    const digit = givens[cell];
    givens[cell] = 0;
    if (countSolutions(givens, 2) === 1) remaining--;
    else givens[cell] = digit;
  }
  return { givens, solution };
}

/**
 * A puzzle that was not generated here, as one digit per cell (0: empty). Undefined unless it has exactly
 * one solution.
 */
export function customPuzzle(text: string, size: Size): Puzzle | undefined {
  const geo = geometry(size);
  if (text.length !== geo.cells || ![...text].every(c => c >= "0" && c <= String(size))) return undefined;
  const givens = [...text].map(Number);
  // No grid with fewer givens has only one solution, and searching a nearly empty one takes long.
  if (givens.filter(d => d).length < (size === 9 ? 17 : 8)) return undefined;
  const found = runSearch(givens, 2, undefined, geo);
  return found.count === 1 ? { givens, solution: found.solution! } : undefined;
}

// --- Shared round state -------------------------------------------------------

export interface RoundId {
  /** Counts "new game" requests. */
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
  /** In a game of turns: how long this turn took, and its number (1 for the first turn of the puzzle). */
  turn?: Turn;
  /** How often a right digit was taken out of this cell before this entry. Such a cell earns no points any more. */
  gen?: number;
}

export interface Turn {
  ms: number;
  seq: number;
}

const cleanGen = (gen: unknown): number => (Number.isInteger(gen) && (gen as number) > 0 && (gen as number) <= 1000 ? (gen as number) : 0);

/** A player's turns on one puzzle: the time they took, and that time with the penalty for wrong digits added. */
export interface TurnTotal {
  clientId: string;
  turns: number;
  ms: number;
  mistakes: number;
  total: number;
}

/** A wrong digit does not end the turn; it adds this much to the player's time. */
export const TURN_PENALTY_MS = 30_000;

export function cleanTurn(ms: unknown, seq: unknown): Turn | undefined {
  return Number.isInteger(ms) && (ms as number) >= 0 && (ms as number) <= 24 * 60 * 60 * 1000 && Number.isInteger(seq) && (seq as number) >= 1 && (seq as number) <= CELLS
    ? { ms: ms as number, seq: seq as number } : undefined;
}

/**
 * Who wins a game of turns, best first: the lowest time. Somebody who joined late took few turns and so
 * has little time: only players with at least half as many turns as the busiest one compete (`ranked`).
 */
export function rankTurns(totals: readonly TurnTotal[]): (TurnTotal & { ranked: boolean })[] {
  const most = Math.max(0, ...totals.map(t => t.turns));
  return totals.map(t => ({ ...t, ranked: t.turns > 0 && t.turns * 2 >= most }))
    .sort((a, b) => Number(b.ranked) - Number(a.ranked) || a.total - b.total);
}

/** [cell, by, ts, digit, turn ms, turn number, gen]; `digit` is missing in older messages and then means the solution digit. */
export type EntryRecord = [cell: number, by: string, ts: number, digit?: number, ms?: number, seq?: number, gen?: number];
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
 *  0. an entry made after more take-backs (`gen`) beats one made after fewer;
 *  1. a correct digit beats everything else and locks the cell;
 *  2. among correct digits the earliest wins (ties: the lower client id);
 *  3. among other entries (wrong digits, erasures) the latest wins (same tie-break).
 * In "check" mode only correct digits are ever accepted; wrong ones count as
 * mistakes instead. In "free" mode wrong digits are placed like any other.
 * Whoever put a correct digit in a cell may take it back (not in a game of turns,
 * nor once the puzzle is solved); the cell then earns nobody points any more.
 */
/** Who "filled in" the digits that came along with a shared link: nobody who is playing, so they score no points. */
export const SHARED_BY = "shared";

export class Round {
  readonly puzzle: Puzzle;
  private entries = new Map<number, Entry>();
  private mistakes = new Map<string, number>();

  readonly geo: Geometry;

  /** `givens`: the digits of a puzzle of one's own (see `customPuzzle`), instead of one generated from the seed. */
  constructor(readonly n: number, readonly seed: number, readonly difficulty: Difficulty, readonly mode: RuleMode = "check", readonly size: Size = 9, givens?: string) {
    this.geo = geometry(size);
    this.puzzle = (givens && customPuzzle(givens, size)) || generatePuzzle(seed, difficulty, size);
  }

  /** Number of cells (36 or 81). */
  get cells(): number {
    return this.geo.cells;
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

  /** May `by` take the right digit out of `cell` again? Only their own, while the puzzle is unsolved, and not a turn. */
  canTakeBack(cell: number, by: string): boolean {
    const entry = this.entries.get(cell);
    return !!entry && !entry.turn && entry.by === by && entry.digit === this.puzzle.solution[cell] && !this.isComplete();
  }

  /** How often a right digit was taken out of `cell`. */
  takenBack(cell: number): number {
    return this.entries.get(cell)?.gen ?? 0;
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

  /** The visible digits (0 = empty). */
  values(): number[] {
    return Array.from({ length: this.cells }, (_, c) => this.value(c));
  }

  /** Does a placed digit in a row, column or box of `cell` already use `digit`? */
  conflictsWith(cell: number, digit: number): boolean {
    return this.geo.peers[cell].some(p => this.value(p) === digit);
  }

  /** Cells with a digit. */
  filledCount(): number {
    let n = 0;
    for (let c = 0; c < this.cells; c++) if (this.value(c)) n++;
    return n;
  }

  /** Cells with the right digit. */
  correctCount(): number {
    let n = 0;
    for (let c = 0; c < this.cells; c++) if (this.isCorrect(c)) n++;
    return n;
  }

  isComplete(): boolean {
    return this.correctCount() === this.cells;
  }

  /**
   * Applies a player's attempt; digit 0 erases a wrong digit (free mode) or takes back a right one of one's
   * own. Out-of-range input and locked cells are ignored. `sent`: the `gen` of another player's fill.
   */
  applyFill(cell: number, digit: number, by: string, ts: number, turn?: Turn, sent?: number): FillResult {
    if (!Number.isInteger(cell) || cell < 0 || cell >= this.cells) return "ignored";
    if (!Number.isInteger(digit) || digit < 0 || digit > this.size || typeof by !== "string" || !Number.isInteger(ts)) return "ignored";
    if (this.isGiven(cell)) return "ignored";
    const had = this.entries.get(cell), before = had?.gen ?? 0;
    const right = !!had && had.digit === this.puzzle.solution[cell];
    let gen = sent === undefined ? before : cleanGen(sent);
    if (digit === 0) {
      const takesBack = sent === undefined ? right : gen > before;
      if (takesBack) {
        if (sent === undefined && !this.canTakeBack(cell, by)) return "ignored";
        // Of another player only their own digit, and never a turn.
        if (right && (had!.by !== by || had!.turn)) return "ignored";
        if (sent === undefined) gen = before + 1;
      } else if (this.mode !== "free") return "ignored";
    }
    const correct = digit === this.puzzle.solution[cell];
    if (this.mode === "check" && !correct && digit !== 0) {
      this.mistakes.set(by, (this.mistakes.get(by) ?? 0) + 1);
      return "wrong";
    }
    this.place(cell, { by, ts, digit, ...(turn ? { turn } : {}), ...(gen ? { gen } : {}) });
    return digit === 0 ? "erased" : correct ? "correct" : "wrong";
  }

  /** Does entry `a` take the cell instead of `b`? A strict total order, see the class comment. */
  private precedes(cell: number, a: Entry, b: Entry): boolean {
    if ((a.gen ?? 0) !== (b.gen ?? 0)) return (a.gen ?? 0) > (b.gen ?? 0);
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
      claims: [...this.entries].map(([cell, e]): EntryRecord => (e.gen ? [cell, e.by, e.ts, e.digit, e.turn?.ms, e.turn?.seq, e.gen] : e.turn ? [cell, e.by, e.ts, e.digit, e.turn.ms, e.turn.seq] : [cell, e.by, e.ts, e.digit])),
      mistakes: [...this.mistakes]
    };
  }

  /** Merges what another player knows. Garbage is skipped. */
  merge(snapshot: Snapshot): void {
    for (const [cell, by, ts, digit = this.puzzle.solution[cell], ms, seq, sent] of snapshot.claims) {
      if (!Number.isInteger(cell) || cell < 0 || cell >= this.cells || this.isGiven(cell)) continue;
      if (typeof by !== "string" || by.length > 64 || !Number.isInteger(ts) || !Number.isInteger(digit) || digit < 0 || digit > this.size) continue;
      const gen = cleanGen(sent);
      // Wrong digits only exist in free mode; so do erasures, apart from right digits taken back.
      if (this.mode === "check" && digit !== this.puzzle.solution[cell] && !(digit === 0 && gen)) continue;
      const turn = cleanTurn(ms, seq);
      this.place(cell, { by, ts, digit, ...(turn ? { turn } : {}), ...(gen ? { gen } : {}) });
    }
    for (const [by, count] of snapshot.mistakes) {
      if (typeof by === "string" && Number.isInteger(count) && count > (this.mistakes.get(by) ?? 0)) this.mistakes.set(by, count);
    }
  }

  /** Turns taken on this puzzle. */
  turnCount(): number {
    let n = 0;
    for (const e of this.entries.values()) n = Math.max(n, e.turn?.seq ?? 0);
    return n;
  }

  /** Who took the latest turn (undefined before the first). */
  lastMover(): string | undefined {
    let last: Entry | undefined;
    for (const e of this.entries.values()) if (e.turn && (!last?.turn || e.turn.seq > last.turn.seq || (e.turn.seq === last.turn.seq && e.by > last.by))) last = e;
    return last?.by;
  }

  /** `opening`: the first digit was found together and is nobody's turn. */
  turnTotals(opening = false): TurnTotal[] {
    const byPlayer = new Map<string, TurnTotal>();
    const of = (clientId: string) => {
      let t = byPlayer.get(clientId);
      if (!t) byPlayer.set(clientId, (t = { clientId, turns: 0, ms: 0, mistakes: 0, total: 0 }));
      return t;
    };
    for (const e of this.entries.values()) {
      if (!e.turn || (opening && e.turn.seq === 1)) continue;
      const t = of(e.by);
      t.turns++;
      t.ms += e.turn.ms;
    }
    for (const [by, count] of this.mistakes) of(by).mistakes = count;
    for (const t of byPlayer.values()) t.total = t.ms + t.mistakes * TURN_PENALTY_MS;
    return [...byPlayer.values()];
  }

  /** Points: +10 per cell that shows the right digit (for the player who put it there; none once it was taken back), -5 per mistake in check mode. */
  scores(): Score[] {
    const byPlayer = new Map<string, Score>();
    const entry = (clientId: string) => {
      let s = byPlayer.get(clientId);
      if (!s) byPlayer.set(clientId, (s = { clientId, correct: 0, mistakes: 0, points: 0 }));
      return s;
    };
    for (const [cell, e] of this.entries) if (e.by !== SHARED_BY && !e.gen && e.digit && e.digit === this.puzzle.solution[cell]) entry(e.by).correct++;
    for (const [by, count] of this.mistakes) entry(by).mistakes = count;
    for (const s of byPlayer.values()) s.points = Math.max(0, s.correct * POINTS_CORRECT - s.mistakes * POINTS_MISTAKE);
    return [...byPlayer.values()];
  }
}
