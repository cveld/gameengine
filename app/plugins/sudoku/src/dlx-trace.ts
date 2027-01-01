// A recording of one whole search, so that it can be scrubbed: every move can be played forwards and
// backwards (covering and uncovering are each other's inverse), with the stack of choices at every point.
// Pure logic (no DOM), so it runs in Node tests.
import { Dlx, type Grid, type Step } from "./dlx";

/** Algorithm X as it runs here; `lineOf` says which line a move belongs to. */
export const PSEUDOCODE: readonly string[] = [
  "search():",
  "  if no column is left: solved",
  "  c = the column with the fewest rows",
  "  if c has no rows: dead end, go back",
  "  cover(c)",
  "  for each row r in c:",
  "    add r to the solution",
  "    cover the other columns of r",
  "    search()",
  "    uncover those columns",
  "    remove r from the solution",
  "  uncover(c)"
];

/** One level of the search: the column branched on, its rows and how far the loop over them is. */
export interface Choice {
  column: number;
  rows: readonly number[];
  /** The row being tried (-1 before the first), and whether it is in the solution now. */
  index: number;
  active: boolean;
  /** The position right after this column was chosen. */
  at: number;
  parent?: Choice;
}

export type EventKind = "guess" | "dead" | "retreat" | "solved";

const TYPES = ["choose", "cover", "uncover", "place", "remove", "dead", "solved"] as const;
export const MAX_MOVES = 1_000_000;

export class Trace {
  /** The matrix as it is after `position` moves. */
  readonly matrix: Dlx;
  position = 0;
  readonly length: number;
  /** False when the recording stopped at the limit, before the search was over. */
  readonly complete: boolean;
  /** Positions worth jumping to, in order. "retreat" is where the longest way back starts. */
  readonly events: Record<EventKind, number[]> = { guess: [], dead: [], retreat: [], solved: [] };
  maxDepth = 0;

  private readonly types: Uint8Array;
  private readonly args: Uint16Array;
  private readonly choices: (Choice | undefined)[] = [undefined];
  private readonly choiceIds: Int32Array;
  /** Per position: how many rows the search has in the solution, and how often it took one out. */
  private readonly depths: Uint8Array;
  private readonly removed: Int32Array;

  constructor(grid: Grid, givens: readonly number[], smallest: boolean, limit = MAX_MOVES) {
    this.matrix = new Dlx(grid);
    this.matrix.give(givens);
    const work = new Dlx(grid);
    work.give(givens);
    const types = new Uint8Array(limit), args = new Uint16Array(limit), choiceIds = new Int32Array(limit);
    const depths = new Uint8Array(limit + 1), removed = new Int32Array(limit + 1);
    let top: Choice | undefined, topId = 0, depth = 0, n = 0;
    const ids = new Map<Choice, number>();
    const enter = (choice: Choice) => {
      top = choice;
      topId = this.choices.push(choice) - 1;
      ids.set(choice, topId);
    };
    // The way back that is going on: where it started and how many rows it took out.
    let retreat = { at: 0, rows: 0 }, longest = { at: 0, rows: 1 };
    const run = work.search(smallest);
    let next = run.next();
    for (; !next.done && n < limit; next = run.next()) {
      const step = next.value, at = n + 1;
      let pop = false;
      if (step.type === "choose") {
        const rows: number[] = [];
        for (let i = work.down[step.column]; i !== step.column; i = work.down[i]) rows.push(work.row[i]);
        enter({ column: step.column, rows, index: -1, active: false, at, parent: top });
        if (rows.length > 1) this.events.guess.push(at);
      } else if (step.type === "place") {
        enter({ ...top!, index: top!.index + 1, active: true });
        depth++;
        retreat = { at: 0, rows: 0 };
      } else if (step.type === "remove") {
        enter({ ...top!, active: false });
        depth--;
        if (!retreat.rows) retreat.at = at;
        if (++retreat.rows > longest.rows) longest = { at: retreat.at, rows: retreat.rows };
      } else if (step.type === "dead") this.events.dead.push(at);
      else if (step.type === "solved") this.events.solved.push(at);
      else if (step.type === "uncover") pop = step.column === top!.column;
      types[n] = TYPES.indexOf(step.type);
      args[n] = step.type === "place" || step.type === "remove" ? step.row : step.type === "solved" ? 0 : step.column;
      choiceIds[n] = topId;
      // The last uncover of a level: what follows belongs to the level above.
      if (pop) {
        top = top!.parent;
        topId = top ? ids.get(top)! : 0;
      }
      n++;
      depths[n] = depth;
      removed[n] = removed[n - 1] + (step.type === "remove" ? 1 : 0);
      if (depth > this.maxDepth) this.maxDepth = depth;
    }
    if (longest.at) this.events.retreat.push(longest.at);
    this.length = n;
    this.complete = !!next.done;
    this.types = types.slice(0, n);
    this.args = args.slice(0, n);
    this.choiceIds = choiceIds.slice(0, n);
    this.depths = depths.slice(0, n + 1);
    this.removed = removed.slice(0, n + 1);
  }

  /** The move that leads to `position` (1 is the first). */
  move(position: number): Step | undefined {
    if (position < 1 || position > this.length) return undefined;
    const type = TYPES[this.types[position - 1]], arg = this.args[position - 1];
    const choice = this.choices[this.choiceIds[position - 1]];
    const depth = this.depths[position];
    switch (type) {
      case "choose": return { type, column: arg, count: choice!.rows.length, depth };
      case "cover": case "uncover": return { type, column: arg };
      case "place": case "remove": return { type, row: arg, depth };
      case "dead": return { type, column: arg, depth };
      case "solved": return { type };
    }
  }

  /** The line of `PSEUDOCODE` the move to `position` carries out; 0 before the first. */
  lineOf(position: number): number {
    const step = this.move(position);
    if (!step) return 0;
    const own = () => this.choices[this.choiceIds[position - 1]]?.column === (step as { column: number }).column;
    switch (step.type) {
      case "solved": return 1;
      case "choose": return 2;
      case "dead": return 3;
      case "cover": return own() ? 4 : 7;
      case "place": return 6;
      case "uncover": return own() ? 11 : 9;
      case "remove": return 10;
    }
  }

  /** The levels of the search at `position`, the first choice first. */
  stack(position = this.position): Choice[] {
    const out: Choice[] = [];
    for (let c = position ? this.choices[this.choiceIds[position - 1]] : undefined; c; c = c.parent) out.unshift(c);
    return out;
  }

  depthAt(position: number): number {
    return this.depths[position];
  }

  backtracksAt(position: number): number {
    return this.removed[position];
  }

  typeAt(position: number): Step["type"] | undefined {
    return position < 1 ? undefined : TYPES[this.types[position - 1]];
  }

  /** The nearest event of a kind before (-1) or after (1) `from`. */
  eventFrom(kind: EventKind, from: number, direction: 1 | -1): number | undefined {
    const list = this.events[kind];
    return direction > 0 ? list.find(p => p > from) : [...list].reverse().find(p => p < from);
  }

  /** Plays forwards or backwards to `position`. */
  seek(position: number): void {
    const target = Math.max(0, Math.min(this.length, Math.round(position) || 0)), m = this.matrix;
    while (this.position < target) {
      const i = this.position++, type = TYPES[this.types[i]], arg = this.args[i];
      if (type === "cover") m.cover(arg);
      else if (type === "uncover") m.uncover(arg);
      else if (type === "place") m.chosen.push(arg);
      else if (type === "remove") m.chosen.pop();
    }
    while (this.position > target) {
      const i = --this.position, type = TYPES[this.types[i]], arg = this.args[i];
      if (type === "cover") m.uncover(arg);
      else if (type === "uncover") m.cover(arg);
      else if (type === "place") m.chosen.pop();
      else if (type === "remove") m.chosen.push(arg);
    }
  }
}
