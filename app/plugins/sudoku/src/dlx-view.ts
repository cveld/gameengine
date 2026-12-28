// The page that shows dancing links at work: the sudoku grid on one side, the exact cover matrix
// on the other. On the 4x4 grid the matrix is small enough to draw the links themselves.
import { html, type PropertyValues } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { PageElement } from "@/engine/element";
import { Dlx, GRIDS, HARD_PUZZLES, readPuzzle, smallPuzzle, type Step } from "./dlx";
import { generatePuzzle } from "./sudoku.logic";
import "./dlx.css";

type SizeChoice = 4 | 6 | 9;
const KIND_COLORS = ["#0d6efd", "#198754", "#fd7e14", "#6f42c1"];
const KIND_NAMES = ["Cell filled", "Digit in row", "Digit in column", "Digit in box"];
/** Moves per second at the two ends of the speed slider. */
const SLOWEST = 1, FASTEST = 3000;

@customElement("dancing-links")
export class DancingLinks extends PageElement {
  @state() private size: SizeChoice = 4;
  @state() private smallest = true;
  @state() private playing = false;
  @state() private speed = 30;
  @state() private message = "";
  /** Bumped after every batch of moves. */
  @state() private frame = 0;
  @query("canvas") private canvas?: HTMLCanvasElement;

  private givens: number[] = [];
  /** Of a puzzle taken over from the game: the digits the players filled in (shown apart from the givens). */
  private entered = new Set<number>();
  matrix!: Dlx;
  private run!: Generator<Step, boolean>;
  private last?: Step;
  private moves = 0;
  private backtracks = 0;
  /** Which of the hard puzzles comes next. */
  private hard = 0;
  private done = false;
  private raf = 0;
  private owed = 0;
  private previous = 0;
  private resize = () => this.draw();

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("resize", this.resize);
    this.track(() => window.removeEventListener("resize", this.resize));
    this.track(() => cancelAnimationFrame(this.raf));
    this.takeOver();
  }

  /** The puzzle of the game, when the address carries one; otherwise a new one. */
  private takeOver(): void {
    const query = new URLSearchParams(location.search);
    const puzzle = readPuzzle(query.get("puzzle"));
    if (!puzzle) return this.newPuzzle();
    const given = readPuzzle(query.get("given"));
    this.size = puzzle.size;
    this.givens = puzzle.values;
    this.entered = new Set(puzzle.values.flatMap((v, cell) => (v && given && !given.values[cell] ? [cell] : [])));
    this.restart();
  }

  protected override updated(_changed: PropertyValues): void {
    this.draw();
  }

  private newPuzzle(): void {
    this.entered.clear();
    this.givens = this.size === 4
      ? smallPuzzle(GRIDS[4], 5)
      : generatePuzzle(Math.floor(Math.random() * 0x100000000), "hard", this.size).givens;
    this.restart();
  }

  private hardPuzzle(): void {
    this.size = 9;
    this.entered.clear();
    this.givens = [...HARD_PUZZLES[this.hard++ % HARD_PUZZLES.length]].map(Number);
    this.restart();
    this.message = "A hard one: the search has to go back hundreds of times. Press Play and turn the speed up.";
  }

  private restart(): void {
    this.pause();
    this.matrix = new Dlx(GRIDS[this.size]);
    this.matrix.give(this.givens);
    this.run = this.matrix.search(this.smallest);
    this.last = undefined;
    this.moves = this.backtracks = 0;
    this.done = false;
    this.message = `The givens are already covered. ${this.columnsLeft()} constraints are left to satisfy.`;
    this.frame++;
  }

  private columnsLeft(): number {
    let n = 0;
    for (let c = this.matrix.right[0]; c !== 0; c = this.matrix.right[c]) n++;
    return n;
  }

  private rowsLeft(): number {
    return this.matrix.hidden.filter(h => !h).length;
  }

  /** Does `moves` moves of the search and shows where it ends up. */
  private advance(moves: number): void {
    for (let i = 0; i < moves && !this.done; i++) {
      const next = this.run.next();
      if (next.done) {
        this.done = true;
        break;
      }
      this.last = next.value;
      this.moves++;
      if (this.last.type === "remove") this.backtracks++;
      if (this.last.type === "solved") this.done = true;
    }
    if (this.last) this.message = this.describe(this.last);
    if (this.done) this.pause();
    this.frame++;
  }

  private describe(step: Step): string {
    const m = this.matrix;
    switch (step.type) {
      case "choose": return `Choose the constraint "${m.columnName(step.column)}": ${step.count} ${step.count === 1 ? "option" : "options"} left.`;
      case "cover": return `Cover "${m.columnName(step.column)}": unlink the column and every option in it.`;
      case "uncover": return `Uncover "${m.columnName(step.column)}": the removed nodes link themselves back in.`;
      case "place": return `Try ${m.optionName(step.row)}.`;
      case "remove": return `Backtrack: take ${m.optionName(step.row)} out again.`;
      case "dead": return `Dead end: nothing can satisfy "${m.columnName(step.column)}".`;
      case "solved": return "Solved: every constraint is covered exactly once.";
    }
  }

  private play(): void {
    if (this.playing) return this.pause();
    if (this.done) this.restart();
    this.playing = true;
    this.owed = 1;
    this.previous = performance.now();
    const tick = (now: number) => {
      if (!this.playing) return;
      this.owed += (Math.min(now - this.previous, 100) / 1000) * this.speed;
      this.previous = now;
      const moves = Math.floor(this.owed);
      this.owed -= moves;
      if (moves) this.advance(moves);
      if (this.playing) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private pause(): void {
    this.playing = false;
    cancelAnimationFrame(this.raf);
  }

  /** The column and option the last move is about, to light them up. */
  private highlight(): { column?: number; row?: number; bad: boolean } {
    const s = this.last;
    if (!s || s.type === "solved") return { bad: false };
    if (s.type === "place" || s.type === "remove") return { row: s.row, bad: s.type === "remove" };
    return { column: s.column, bad: s.type === "dead" || s.type === "uncover" };
  }

  private draw(): void {
    const canvas = this.canvas, m = this.matrix;
    if (!canvas || !m) return;
    const width = canvas.clientWidth, height = canvas.clientHeight, ratio = window.devicePixelRatio || 1;
    if (!width || !height) return;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const header = 14, cols = m.columns, rows = m.options.length, perKind = cols / 4;
    const dx = width / cols, dy = (height - header) / rows;
    const x = (head: number) => (head - 0.5) * dx, y = (row: number) => header + (row + 0.5) * dy;
    const kind = (head: number) => Math.floor((head - 1) / perKind);
    const active = (head: number) => !m.covered[head];
    const chosen = new Set(m.chosen);
    const light = this.highlight();

    // The column headers; a covered one is gone from the list.
    for (let head = 1; head <= cols; head++) {
      ctx.fillStyle = active(head) ? KIND_COLORS[kind(head)] : "#dee2e6";
      ctx.fillRect((head - 1) * dx, 0, Math.max(1, dx - (dx > 3 ? 1 : 0)), header - 4);
    }
    // The options in the solution, and what the last move is about.
    ctx.fillStyle = "rgba(255, 193, 7, 0.45)";
    for (const row of chosen) ctx.fillRect(0, header + row * dy, width, Math.max(1, dy));
    ctx.fillStyle = light.bad ? "rgba(220, 53, 69, 0.45)" : "rgba(13, 202, 240, 0.5)";
    if (light.row !== undefined) ctx.fillRect(0, header + light.row * dy, width, Math.max(2, dy));
    if (light.column !== undefined) ctx.fillRect((light.column - 1) * dx, 0, Math.max(2, dx), height);

    // The links, while there is room to tell them apart.
    if (cols <= 64) {
      ctx.strokeStyle = "rgba(73, 80, 87, 0.35)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let head = 1; head <= cols; head++) {
        if (!active(head)) continue;
        ctx.moveTo(x(head), header - 4);
        for (let node = m.down[head]; node !== head; node = m.down[node]) ctx.lineTo(x(head), y(m.row[node]));
      }
      for (let row = 0; row < rows; row++) {
        if (m.hidden[row]) continue;
        const nodes = [0, 1, 2, 3].map(i => m.column[m.nodeOf(row) + i]).filter(active);
        if (nodes.length < 2) continue;
        ctx.moveTo(x(nodes[0]), y(row));
        ctx.lineTo(x(nodes[nodes.length - 1]), y(row));
      }
      ctx.stroke();
    }

    // The nodes: in colour while linked in, faint once taken out.
    const w = Math.max(1, Math.min(dx - 1, 10)), h = Math.max(1, Math.min(dy - 1, 10));
    for (let row = 0; row < rows; row++) {
      for (let i = 0; i < 4; i++) {
        const head = m.column[m.nodeOf(row) + i];
        const linked = !m.hidden[row] && active(head);
        ctx.fillStyle = chosen.has(row) ? "#b8860b" : linked ? KIND_COLORS[kind(head)] : "#d3d7db";
        ctx.fillRect(x(head) - w / 2, y(row) - h / 2, w, h);
      }
    }
  }

  private gridView() {
    const { size, boxRows, boxCols } = this.matrix.grid;
    const values = this.matrix.values();
    const light = this.highlight();
    const lit = light.row === undefined ? undefined : this.matrix.options[light.row].cell;
    return html`<div class="dlx-grid" id="dlxGrid" style="--n: ${size}">
      ${values.map((v, cell) => {
        const r = Math.floor(cell / size), c = cell % size;
        return html`<div data-cell=${cell} class="${this.entered.has(cell) ? "entered" : this.givens[cell] ? "given" : v ? "placed" : ""} ${cell === lit ? (light.bad ? "bad" : "lit") : ""} ${c % boxCols === 0 && c ? "box-left" : ""} ${r % boxRows === 0 && r ? "box-top" : ""}">${v || ""}</div>`;
      })}
    </div>`;
  }

  render() {
    void this.frame;
    const position = Math.round((100 * Math.log(this.speed / SLOWEST)) / Math.log(FASTEST / SLOWEST));
    return html`
      <div class="container-fluid dlx">
        <header class="d-flex align-items-center gap-2 py-2">
          <a class="btn btn-sm btn-outline-secondary" href="/sudoku"><i class="bi bi-arrow-left"></i> Sudoku</a>
          <h1 class="h4 m-0">Dancing Links</h1>
        </header>
        <div class="dlx-controls">
          <div class="btn-group btn-group-sm" role="group" aria-label="Grid">
            ${([4, 6, 9] as const).map(s => html`<button type="button" class="btn ${s === this.size ? "btn-primary" : "btn-outline-primary"}" id="dlxSize${s}" @click=${() => { this.size = s; this.newPuzzle(); }}>${s}×${s}</button>`)}
          </div>
          <button type="button" class="btn btn-sm btn-primary" id="dlxPlay" @click=${() => this.play()}><i class="bi ${this.playing ? "bi-pause-fill" : "bi-play-fill"}"></i> ${this.playing ? "Pause" : "Play"}</button>
          <button type="button" class="btn btn-sm btn-outline-primary" id="dlxStep" ?disabled=${this.playing || this.done} @click=${() => this.advance(1)}><i class="bi bi-skip-forward-fill"></i> Step</button>
          <button type="button" class="btn btn-sm btn-outline-secondary" id="dlxRestart" @click=${() => this.restart()}><i class="bi bi-arrow-counterclockwise"></i> Restart</button>
          <button type="button" class="btn btn-sm btn-outline-secondary" id="dlxNew" @click=${() => this.newPuzzle()}>New puzzle</button>
          <button type="button" class="btn btn-sm btn-outline-secondary" id="dlxHard" @click=${() => this.hardPuzzle()}>Hard puzzle</button>
          <label class="dlx-speed">Speed <input type="range" class="form-range" id="dlxSpeed" min="0" max="100" .value=${String(position)}
            @input=${(e: Event) => (this.speed = SLOWEST * (FASTEST / SLOWEST) ** (Number((e.target as HTMLInputElement).value) / 100))}></label>
          <label class="form-check m-0"><input type="checkbox" class="form-check-input" id="dlxSmallest" .checked=${this.smallest}
            @change=${(e: Event) => { this.smallest = (e.target as HTMLInputElement).checked; this.restart(); }}> Fewest options first</label>
        </div>
        <p class="dlx-message" id="dlxMessage" role="status">${this.message}</p>
        <div class="dlx-stage">
          <div class="dlx-left">
            ${this.gridView()}
            <dl class="dlx-stats">
              <dt>Moves</dt><dd id="dlxMoves">${this.moves}</dd>
              <dt>Backtracks</dt><dd id="dlxBacktracks">${this.backtracks}</dd>
              <dt>Constraints left</dt><dd id="dlxColumns">${this.columnsLeft()}</dd>
              <dt>Options left</dt><dd id="dlxRows">${this.rowsLeft()}</dd>
            </dl>
          </div>
          <figure class="dlx-matrix">
            <figcaption>
              ${KIND_NAMES.map((name, i) => html`<span><i style="background: ${KIND_COLORS[i]}"></i>${name}</span>`)}
              <span><i style="background: #ffc107"></i>Chosen</span>
            </figcaption>
            <canvas role="img" aria-label="The exact cover matrix: a column per constraint, a row per option"></canvas>
          </figure>
        </div>
        <details class="small mt-2">
          <summary>How does this work?</summary>
          <p>A sudoku is an <em>exact cover</em> problem. Every row of the matrix is an option ("row 1, column 2 gets a 3"),
          every column a constraint (each cell filled, each digit once per row, column and box). Solving means picking rows so
          that every column has exactly one of them.</p>
          <p>Knuth's Algorithm X picks a column, tries its rows one by one and backtracks when a column runs empty. Dancing links
          is how it does that fast: all ones are nodes in doubly linked lists. Covering a column unlinks its nodes; because a
          removed node still remembers its neighbours, undoing it is just linking it back in.</p>
        </details>
      </div>`;
  }
}
