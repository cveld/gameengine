// Knuth's Algorithm X with dancing links, for Sudoku as an exact cover problem.
// The search is a generator that reports every move, so that a page can show it.
// Pure logic (no DOM), so it runs in Node tests.

export interface Grid {
  size: number;
  boxRows: number;
  boxCols: number;
}

export const GRIDS: Record<4 | 6 | 9, Grid> = {
  4: { size: 4, boxRows: 2, boxCols: 2 },
  6: { size: 6, boxRows: 2, boxCols: 3 },
  9: { size: 9, boxRows: 3, boxCols: 3 }
};

/** One option: a digit in a cell. */
export interface Option {
  cell: number;
  digit: number;
}

export type Step =
  | { type: "choose"; column: number; count: number; depth: number }
  | { type: "cover"; column: number }
  | { type: "uncover"; column: number }
  | { type: "place"; row: number; depth: number }
  | { type: "remove"; row: number; depth: number }
  | { type: "dead"; column: number; depth: number }
  | { type: "solved" };

/**
 * The matrix of a grid. Columns are the four kinds of constraint (every cell filled; every digit once
 * in every row, column and box); rows are the options. Each option has exactly four ones.
 *
 * Nodes live in arrays: 0 is the root, 1..columns are the column headers, then four nodes per option.
 */
export class Dlx {
  readonly columns: number;
  readonly options: Option[] = [];
  readonly left: number[] = [];
  readonly right: number[] = [];
  readonly up: number[] = [];
  readonly down: number[] = [];
  /** The column header of a node, and the option it belongs to. */
  readonly column: number[] = [];
  readonly row: number[] = [];
  /** Nodes left in a column. */
  readonly count: number[] = [];
  /** For the page: which columns are covered, and how often each option has been taken out. */
  readonly covered: boolean[] = [];
  readonly hidden: number[] = [];
  /** The options chosen so far, givens first. */
  readonly chosen: number[] = [];

  constructor(readonly grid: Grid) {
    const { size, boxRows, boxCols } = grid, cells = size * size;
    this.columns = 4 * cells;
    for (let c = 0; c <= this.columns; c++) {
      this.left[c] = c === 0 ? this.columns : c - 1;
      this.right[c] = c === this.columns ? 0 : c + 1;
      this.up[c] = this.down[c] = this.column[c] = c;
      this.count[c] = 0;
      this.covered[c] = false;
    }
    for (let cell = 0; cell < cells; cell++) {
      const r = Math.floor(cell / size), col = cell % size;
      const box = Math.floor(r / boxRows) * (size / boxCols) + Math.floor(col / boxCols);
      for (let d = 0; d < size; d++) this.addRow({ cell, digit: d + 1 }, [cell, cells + r * size + d, 2 * cells + col * size + d, 3 * cells + box * size + d]);
    }
  }

  private addRow(option: Option, columns: number[]): void {
    const row = this.options.push(option) - 1;
    const first = this.nodeOf(row);
    columns.forEach((c, i) => {
      const node = first + i, head = c + 1;
      this.column[node] = head;
      this.row[node] = row;
      this.up[node] = this.up[head];
      this.down[node] = head;
      this.down[this.up[head]] = node;
      this.up[head] = node;
      this.left[node] = first + ((i + 3) % 4);
      this.right[node] = first + ((i + 1) % 4);
      this.count[head]++;
    });
    this.hidden[row] = 0;
  }

  /** The first of the four nodes of an option. */
  nodeOf(row: number): number {
    return this.columns + 1 + row * 4;
  }

  /** "Row 1, column 2 is filled", "digit 3 in box 4", and so on. */
  columnName(head: number): string {
    const { size } = this.grid, cells = size * size, c = head - 1;
    const kind = Math.floor(c / cells), i = c % cells;
    const a = Math.floor(i / size) + 1, b = (i % size) + 1;
    return kind === 0 ? `cell r${a}c${b} is filled` : `${b} in ${["row", "column", "box"][kind - 1]} ${a}`;
  }

  /**
   * What a column is about on the grid: its kind (0 cell, 1 row, 2 column, 3 box), the cells it looks at,
   * and the options of the column as it was when last covered or now.
   */
  constraint(head: number): { kind: number; cells: number[]; options: Option[] } {
    const { size, boxRows, boxCols } = this.grid, count = size * size, c = head - 1;
    const kind = Math.floor(c / count), unit = Math.floor((c % count) / size);
    const cells = Array.from({ length: count }, (_, cell) => cell).filter(cell => {
      const r = Math.floor(cell / size), col = cell % size;
      return kind === 0 ? cell === c : unit === (kind === 1 ? r : kind === 2 ? col : Math.floor(r / boxRows) * (size / boxCols) + Math.floor(col / boxCols));
    });
    const options: Option[] = [];
    for (let i = this.down[head]; i !== head; i = this.down[i]) options.push(this.options[this.row[i]]);
    return { kind, cells, options };
  }

  optionName(row: number): string {
    const { cell, digit } = this.options[row], { size } = this.grid;
    return `r${Math.floor(cell / size) + 1}c${(cell % size) + 1} = ${digit}`;
  }

  /** Takes a column out of the header list, and every option in it out of the other columns. */
  cover(head: number): void {
    const { left, right, up, down, column } = this;
    this.covered[head] = true;
    right[left[head]] = right[head];
    left[right[head]] = left[head];
    for (let i = down[head]; i !== head; i = down[i]) {
      this.hidden[this.row[i]]++;
      for (let j = right[i]; j !== i; j = right[j]) {
        down[up[j]] = down[j];
        up[down[j]] = up[j];
        this.count[column[j]]--;
      }
    }
  }

  /** The exact reverse of `cover`: the links a removed node kept put it back where it was. */
  uncover(head: number): void {
    const { left, right, up, down, column } = this;
    for (let i = up[head]; i !== head; i = up[i]) {
      this.hidden[this.row[i]]--;
      for (let j = left[i]; j !== i; j = left[j]) {
        this.count[column[j]]++;
        down[up[j]] = j;
        up[down[j]] = j;
      }
    }
    right[left[head]] = head;
    left[right[head]] = head;
    this.covered[head] = false;
  }

  /** Puts the given digits into the solution before the search; false when they contradict each other. */
  give(values: readonly number[]): boolean {
    for (let cell = 0; cell < values.length; cell++) {
      if (!values[cell]) continue;
      const row = cell * this.grid.size + values[cell] - 1, first = this.nodeOf(row);
      if (this.hidden[row] || [0, 1, 2, 3].some(i => this.covered[this.column[first + i]])) return false;
      for (let i = 0; i < 4; i++) this.cover(this.column[first + i]);
      this.chosen.push(row);
    }
    return true;
  }

  /** The grid the chosen options fill. */
  values(): number[] {
    const out = Array<number>(this.grid.size ** 2).fill(0);
    for (const row of this.chosen) out[this.options[row].cell] = this.options[row].digit;
    return out;
  }

  /**
   * Algorithm X. `smallest`: branch on the column with the fewest options (Knuth's S heuristic),
   * otherwise on the first one. `order` shuffles the options of a column (for making puzzles).
   * Returns true at the first solution, leaving it in `chosen`.
   */
  *search(smallest = true, order?: (rows: number[]) => number[], depth = 0): Generator<Step, boolean> {
    let best = this.right[0];
    if (best === 0) {
      yield { type: "solved" };
      return true;
    }
    if (smallest) for (let c = this.right[best]; c !== 0; c = this.right[c]) if (this.count[c] < this.count[best]) best = c;
    if (this.count[best] === 0) {
      yield { type: "dead", column: best, depth };
      return false;
    }
    yield { type: "choose", column: best, count: this.count[best], depth };
    this.cover(best);
    yield { type: "cover", column: best };
    let nodes: number[] = [];
    for (let i = this.down[best]; i !== best; i = this.down[i]) nodes.push(i);
    if (order) nodes = order(nodes);
    for (const node of nodes) {
      this.chosen.push(this.row[node]);
      yield { type: "place", row: this.row[node], depth };
      for (let j = this.right[node]; j !== node; j = this.right[j]) {
        this.cover(this.column[j]);
        yield { type: "cover", column: this.column[j] };
      }
      if (yield* this.search(smallest, order, depth + 1)) return true;
      for (let j = this.left[node]; j !== node; j = this.left[j]) {
        this.uncover(this.column[j]);
        yield { type: "uncover", column: this.column[j] };
      }
      this.chosen.pop();
      yield { type: "remove", row: this.row[node], depth };
    }
    this.uncover(best);
    yield { type: "uncover", column: best };
    return false;
  }

  /** Runs the search to the end; true when there is a solution. */
  solve(order?: (rows: number[]) => number[]): boolean {
    const run = this.search(true, order);
    let next = run.next();
    while (!next.done) next = run.next();
    return next.value;
  }

  /** The number of solutions, counted up to `limit`. Leaves the matrix as it was. */
  countSolutions(limit = 2): number {
    let best = this.right[0];
    if (best === 0) return 1;
    for (let c = this.right[best]; c !== 0; c = this.right[c]) if (this.count[c] < this.count[best]) best = c;
    let found = 0;
    this.cover(best);
    for (let node = this.down[best]; node !== best && found < limit; node = this.down[node]) {
      for (let j = this.right[node]; j !== node; j = this.right[j]) this.cover(this.column[j]);
      found += this.countSolutions(limit - found);
      for (let j = this.left[node]; j !== node; j = this.left[j]) this.uncover(this.column[j]);
    }
    this.uncover(best);
    return found;
  }
}

/**
 * 9x9 puzzles with one solution that make the search go back hundreds of times, also with "fewest options
 * first" (which solves most puzzles without going back once). Found by trying many seeds of the game's generator.
 */
export const HARD_PUZZLES: readonly string[] = [
  "300100000001500260000007000100000004000010392090420800000000080014080009700604120",
  "208100060000000075005034100050400300300026000000000054070000230000302097900000500",
  "001040007009060000600000204508000010300520000024800005000470008002900001000082700",
  "670008005005000008000001090094000500002010083030006020000029034000100002003700900",
  "070036009004750036300400000010900000506020900020000003009500001600000050000070804"
];

/** A grid from the address: one character per cell, 0 empty. Undefined when malformed or when digits clash. */
export function readPuzzle(text: string | null): { size: 4 | 6 | 9; values: number[] } | undefined {
  const size = ([4, 6, 9] as const).find(s => s * s === text?.length);
  if (!text || !size || [...text].some(c => !(c >= "0" && c <= String(size)))) return undefined;
  const values = [...text].map(Number);
  return new Dlx(GRIDS[size]).give(values) ? { size, values } : undefined;
}

/** A random puzzle with one solution, for the sizes the game itself does not make (4x4). */
export function smallPuzzle(grid: Grid, givens: number, random: () => number = Math.random): number[] {
  const shuffle = <T>(items: T[]): T[] => {
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
  };
  const full = new Dlx(grid);
  full.solve(shuffle);
  const values = full.values();
  let left = values.length;
  for (const cell of shuffle(values.map((_, i) => i))) {
    if (left <= givens) break;
    const digit = values[cell];
    values[cell] = 0;
    const matrix = new Dlx(grid);
    matrix.give(values);
    if (matrix.countSolutions(2) === 1) left--;
    else values[cell] = digit;
  }
  return values;
}
