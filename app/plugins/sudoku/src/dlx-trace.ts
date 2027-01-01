// A recording of one whole search, so that it can be scrubbed: every move can be played forwards and
// backwards (covering and uncovering are each other's inverse), with the stack of choices at every point.
// Pure logic (no DOM), so it runs in Node tests.
import { Dlx, type Grid, type Step } from "./dlx";

/** Algorithm X as it runs here; `lineOf` says which line a move belongs to. */
export const PSEUDOCODE: readonly string[] = [
  "search():",
  "  if no constraint is left: solved",
  "  c = constraint with the fewest options",
  "  if c has no options: dead end, go back",
  "  cover(c)",
  "  for each option r of c:",
  "    add r to the solution",
  "    cover the other constraints of r",
  "    search()",
  "    uncover those constraints",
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
  /** The moves recorded so far. */
  length = 0;
  /** The search is over (solved or not), and all of it is recorded. */
  complete = false;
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

  /** The search that is being recorded, on a matrix of its own. */
  private readonly work: Dlx;
  private readonly run: Generator<Step, boolean>;
  private readonly ids = new Map<Choice, number>();
  private top?: Choice;
  private topId = 0;
  private depth = 0;
  /** The way back that is going on, and the longest one: where it started and how many rows it took out. */
  private retreat = { at: 0, rows: 0 };
  private longest = 1;

  constructor(grid: Grid, givens: readonly number[], smallest: boolean, private readonly limit = MAX_MOVES) {
    this.matrix = new Dlx(grid);
    this.matrix.give(givens);
    this.work = new Dlx(grid);
    this.work.give(givens);
    this.run = this.work.search(smallest);
    this.types = new Uint8Array(limit);
    this.args = new Uint16Array(limit);
    this.choiceIds = new Int32Array(limit);
    this.depths = new Uint8Array(limit + 1);
    this.removed = new Int32Array(limit + 1);
  }

  /** There is nothing more to record: the search is over, or the recording is full. */
  get finished(): boolean {
    return this.complete || this.length >= this.limit;
  }

  /**
   * Records more of the search, for about `budget` milliseconds (all of it without one), so that a page
   * stays responsive during a long search. Returns `finished`.
   */
  record(budget = Infinity): boolean {
    const until = performance.now() + budget;
    while (!this.finished) {
      // Reading the clock after every move would take longer than the move.
      for (let i = 0; i < 500 && !this.finished; i++) {
        const next = this.run.next();
        if (next.done) this.complete = true;
        else this.add(next.value);
      }
      if (performance.now() >= until) break;
    }
    return this.finished;
  }

  private enter(choice: Choice): void {
    this.top = choice;
    this.topId = this.choices.push(choice) - 1;
    this.ids.set(choice, this.topId);
  }

  private add(step: Step): void {
    const n = this.length, at = n + 1, work = this.work;
    let pop = false;
    if (step.type === "choose") {
      const rows: number[] = [];
      for (let i = work.down[step.column]; i !== step.column; i = work.down[i]) rows.push(work.row[i]);
      this.enter({ column: step.column, rows, index: -1, active: false, at, parent: this.top });
      if (rows.length > 1) this.events.guess.push(at);
    } else if (step.type === "place") {
      this.enter({ ...this.top!, index: this.top!.index + 1, active: true });
      this.depth++;
      this.retreat = { at: 0, rows: 0 };
    } else if (step.type === "remove") {
      this.enter({ ...this.top!, active: false });
      this.depth--;
      if (!this.retreat.rows) this.retreat.at = at;
      if (++this.retreat.rows > this.longest) {
        this.longest = this.retreat.rows;
        this.events.retreat[0] = this.retreat.at;
      }
    } else if (step.type === "dead") this.events.dead.push(at);
    else if (step.type === "solved") this.events.solved.push(at);
    else if (step.type === "uncover") pop = step.column === this.top!.column;
    this.types[n] = TYPES.indexOf(step.type);
    this.args[n] = step.type === "place" || step.type === "remove" ? step.row : step.type === "solved" ? 0 : step.column;
    this.choiceIds[n] = this.topId;
    // The last uncover of a level: what follows belongs to the level above.
    if (pop) {
      this.top = this.top!.parent;
      this.topId = this.top ? this.ids.get(this.top)! : 0;
    }
    this.length = at;
    this.depths[at] = this.depth;
    this.removed[at] = this.removed[n] + (step.type === "remove" ? 1 : 0);
    if (this.depth > this.maxDepth) this.maxDepth = this.depth;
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
