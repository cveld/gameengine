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

export interface Claim {
  by: string;
  ts: number;
}

export type ClaimEntry = [cell: number, by: string, ts: number];
export type MistakeEntry = [by: string, count: number];

export interface Snapshot {
  claims: ClaimEntry[];
  mistakes: MistakeEntry[];
}

export type FillResult = "correct" | "wrong" | "ignored";

export interface Score {
  clientId: string;
  correct: number;
  mistakes: number;
  points: number;
}

const earlier = (a: Claim, b: Claim) => a.ts < b.ts || (a.ts === b.ts && a.by < b.by);

/**
 * One puzzle played by a whole room. Every player may fill any empty cell: a
 * correct digit claims the cell for that player (the cell is then locked), a
 * wrong digit only counts as a mistake. Both outcomes are derived from the
 * solution, so clients agree without a server. When two players claim the same
 * cell at once, the earlier timestamp wins (ties: the lower client id), which
 * makes the state converge whatever order the messages arrive in.
 */
export class Round {
  readonly puzzle: Puzzle;
  private claims = new Map<number, Claim>();
  private mistakes = new Map<string, number>();

  constructor(readonly n: number, readonly seed: number, readonly difficulty: Difficulty) {
    this.puzzle = generatePuzzle(seed, difficulty);
  }

  get key(): string {
    return `${this.n}:${this.seed}`;
  }

  isGiven(cell: number): boolean {
    return this.puzzle.givens[cell] !== 0;
  }

  /** The digit shown in a cell: a given, a claimed cell's solution digit, or 0. */
  value(cell: number): number {
    if (this.puzzle.givens[cell]) return this.puzzle.givens[cell];
    return this.claims.has(cell) ? this.puzzle.solution[cell] : 0;
  }

  claimedBy(cell: number): string | undefined {
    return this.claims.get(cell)?.by;
  }

  filledCount(): number {
    let n = 0;
    for (let c = 0; c < CELLS; c++) if (this.value(c)) n++;
    return n;
  }

  isComplete(): boolean {
    return this.filledCount() === CELLS;
  }

  /** Applies a player's attempt. Out-of-range input and given cells are ignored. */
  applyFill(cell: number, digit: number, by: string, ts: number): FillResult {
    if (!Number.isInteger(cell) || cell < 0 || cell >= CELLS) return "ignored";
    if (!Number.isInteger(digit) || digit < 1 || digit > 9) return "ignored";
    if (this.isGiven(cell)) return "ignored";
    if (digit !== this.puzzle.solution[cell]) {
      this.mistakes.set(by, (this.mistakes.get(by) ?? 0) + 1);
      return "wrong";
    }
    this.claim(cell, { by, ts });
    return "correct";
  }

  private claim(cell: number, claim: Claim): void {
    const existing = this.claims.get(cell);
    if (!existing || earlier(claim, existing)) this.claims.set(cell, claim);
  }

  snapshot(): Snapshot {
    return {
      claims: [...this.claims].map(([cell, c]): ClaimEntry => [cell, c.by, c.ts]),
      mistakes: [...this.mistakes]
    };
  }

  /** Merges what another player knows: earliest claim per cell, highest mistake count per player. */
  merge(snapshot: Snapshot): void {
    for (const [cell, by, ts] of snapshot.claims) {
      if (Number.isInteger(cell) && cell >= 0 && cell < CELLS && !this.isGiven(cell)) this.claim(cell, { by, ts });
    }
    for (const [by, count] of snapshot.mistakes) {
      if (Number.isInteger(count) && count > (this.mistakes.get(by) ?? 0)) this.mistakes.set(by, count);
    }
  }

  scores(): Score[] {
    const byPlayer = new Map<string, Score>();
    const entry = (clientId: string) => {
      let s = byPlayer.get(clientId);
      if (!s) byPlayer.set(clientId, (s = { clientId, correct: 0, mistakes: 0, points: 0 }));
      return s;
    };
    for (const claim of this.claims.values()) entry(claim.by).correct++;
    for (const [by, count] of this.mistakes) entry(by).mistakes = count;
    for (const s of byPlayer.values()) s.points = Math.max(0, s.correct * POINTS_CORRECT - s.mistakes * POINTS_MISTAKE);
    return [...byPlayer.values()];
  }
}
