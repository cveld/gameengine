// The page that shows dancing links at work: the sudoku grid on one side, the exact cover matrix
// on the other. On the 4x4 grid the matrix is small enough to draw the links themselves.
import { html, nothing, type PropertyValues } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { PageElement } from "@/engine/element";
import { GRIDS, HARD_PUZZLES, readPuzzle, smallPuzzle, type Dlx, type Step } from "./dlx";
import { BAR, drawCloseUp, drawOverview, MOVE_COLORS, MOVE_NAMES } from "./dlx-timeline";
import { MAX_MOVES, PSEUDOCODE, Trace, type EventKind } from "./dlx-trace";
import { generatePuzzle } from "./sudoku.logic";
import "./dlx.css";

type SizeChoice = 4 | 6 | 9;
const KIND_COLORS = ["#0d6efd", "#198754", "#fd7e14", "#6f42c1"];
const KIND_NAMES = ["Cell filled", "Digit in row", "Digit in column", "Digit in box"];
/** Moves per second at the two ends of the speed slider. */
const SLOWEST = 1, FASTEST = 3000;
/** Height of the row of column headers above the matrix. */
const HEADER = 14;
/** The places the buttons of the timeline jump to. */
const EVENTS: { kind: EventKind; label: string; title: string }[] = [
  { kind: "guess", label: "Guess", title: "a column with more than one row: the search has to guess" },
  { kind: "dead", label: "Dead end", title: "a column without rows: a guess was wrong" },
  { kind: "retreat", label: "Longest way back", title: "where the most guesses are taken back in one go" },
  { kind: "solved", label: "Solved", title: "the solution" }
];

@customElement("dancing-links")
export class DancingLinks extends PageElement {
  @state() private size: SizeChoice = 4;
  @state() private smallest = true;
  @state() private playing = false;
  @state() private speed = 30;
  /** Show the pseudocode and the stack of choices. */
  @state() private follow = false;
  @state() private copied = false;
  /** The column and option of the matrix under the pointer. */
  @state() private hover?: { column: number; row?: number };
  private copiedTimer?: number;
  /** Bumped after every batch of moves. */
  @state() private frame = 0;
  @query(".dlx-matrix canvas") private canvas?: HTMLCanvasElement;
  @query("#dlxOverview") private overview?: HTMLCanvasElement;
  @query("#dlxCloseUp") private closeUp?: HTMLCanvasElement;

  private givens: number[] = [];
  /** Of a puzzle taken over from the game: the digits the players filled in (shown apart from the givens). */
  private entered = new Set<number>();
  private trace!: Trace;
  /** A word about the puzzle, shown before the first move. */
  private note = "";
  /** Which of the hard puzzles comes next. */
  private hard = 0;
  private raf = 0;
  /** The next piece of the recording that is still to be made. */
  private recorder?: number;
  /** When the page last showed how far the recording is. */
  private shown = 0;
  private owed = 0;
  private previous = 0;
  /** Wheel and drag distances that have not amounted to a move yet. */
  private wheeled = 0;
  private drag?: { x: number; position: number; moved: boolean };
  private resize = () => {
    this.draw();
    this.drawTimeline();
  };

  private get matrix(): Dlx {
    return this.trace.matrix;
  }

  private get done(): boolean {
    return this.trace.finished && this.trace.position >= this.trace.length;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("resize", this.resize);
    this.track(() => window.removeEventListener("resize", this.resize));
    window.addEventListener("keydown", this.onKey);
    this.track(() => window.removeEventListener("keydown", this.onKey));
    this.track(() => cancelAnimationFrame(this.raf));
    this.track(() => window.clearTimeout(this.recorder));
    this.takeOver();
  }

  /** The puzzle of the game, when the address carries one; otherwise a new one. */
  private takeOver(): void {
    const query = new URLSearchParams(location.search);
    this.smallest = query.get("first") !== "1";
    this.follow = query.get("follow") === "1";
    const puzzle = readPuzzle(query.get("puzzle"));
    if (!puzzle) return this.newPuzzle();
    const given = readPuzzle(query.get("given"));
    this.size = puzzle.size;
    this.givens = puzzle.values;
    this.entered = new Set(puzzle.values.flatMap((v, cell) => (v && given && !given.values[cell] ? [cell] : [])));
    this.restart();
    const move = Math.min(Number(query.get("move")) || 0, MAX_MOVES);
    // A link to a move far into a long search waits for the recording to get there.
    while (!this.trace.finished && this.trace.length < move) this.trace.record(50);
    this.seek(move);
  }

  protected override updated(_changed: PropertyValues): void {
    this.draw();
    this.drawTimeline();
    // The current choice is the last of the list.
    const choices = this.renderRoot.querySelector(".dlx-stack ol");
    if (choices) choices.scrollTop = choices.scrollHeight;
  }

  private drawTimeline(): void {
    if (this.overview) drawOverview(this.overview, this.trace);
    if (this.closeUp) drawCloseUp(this.closeUp, this.trace);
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
    this.note = "A hard one: the search has to go back hundreds of times. Press Play and turn the speed up.";
  }

  /** Records the search of the puzzle from scratch and goes to its start. */
  /** The digits of the puzzle on show, one per cell (0: empty). */
  private get code(): string {
    return this.givens.join("");
  }

  /** A link to this puzzle at the move we are looking at. */
  private viewLink(): string {
    const url = new URL("/sudoku/dancing-links", location.origin);
    url.searchParams.set("puzzle", this.code);
    if (this.entered.size) url.searchParams.set("given", this.givens.map((v, cell) => (this.entered.has(cell) ? 0 : v)).join(""));
    if (!this.smallest) url.searchParams.set("first", "1");
    if (this.follow) url.searchParams.set("follow", "1");
    if (this.trace.position) url.searchParams.set("move", String(this.trace.position));
    return url.toString();
  }

  private async copyLink(): Promise<void> {
    const link = this.viewLink();
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      window.prompt("Copy this link:", link);
      return;
    }
    this.copied = true;
    window.clearTimeout(this.copiedTimer);
    this.copiedTimer = window.setTimeout(() => (this.copied = false), 2000);
  }

  /** The c and r of the algorithm: the column the search is working on, and the option of it that is in the solution. */
  private current(): { column?: number; row?: number } {
    const top = this.trace.stack().at(-1), move = this.trace.move(this.trace.position);
    const row = top?.active || move?.type === "remove" ? top?.rows[top.index] : undefined;
    return { column: top?.column, row };
  }

  /** Which column (and option) of the matrix the pointer is over. */
  private point(e: PointerEvent): void {
    const canvas = e.currentTarget as HTMLCanvasElement, box = canvas.getBoundingClientRect();
    const m = this.matrix;
    const column = Math.min(m.columns, Math.max(1, Math.floor(((e.clientX - box.left) / canvas.clientWidth) * m.columns) + 1));
    const row = Math.floor(((e.clientY - box.top - HEADER) / (canvas.clientHeight - HEADER)) * m.options.length);
    // An option is only meant where it has a one in this column.
    const has = (o: number) => [0, 1, 2, 3].some(i => m.column[m.nodeOf(o) + i] === column);
    const near = [row, row - 1, row + 1].find(o => o >= 0 && o < m.options.length && has(o));
    if (this.hover?.column !== column || this.hover.row !== near) this.hover = { column, row: near };
  }

  /** What the pointer is over, in words. */
  private hoverText(): string {
    if (!this.hover) return "Point at the matrix to see what a column stands for.";
    const m = this.matrix, { column, row } = this.hover;
    const state = m.covered[column] ? "covered" : `${m.count[column]} ${m.count[column] === 1 ? "option" : "options"} left`;
    return `${m.columnName(column)}: ${state}${row === undefined ? "" : ` · row ${m.optionName(row)}`}`;
  }

  private restart(): void {
    this.pause();
    window.clearTimeout(this.recorder);
    this.hover = undefined;
    this.trace = new Trace(GRIDS[this.size], this.givens, this.smallest);
    this.note = "";
    this.record();
  }

  /** Works out the search in small pieces: the page stays usable and shows how far it is. */
  private record = () => {
    const finished = this.trace.record(25);
    if (!finished) this.recorder = window.setTimeout(this.record);
    // Drawing costs more than recording: a few times a second is enough to see it grow.
    if (finished || performance.now() - this.shown >= 200) {
      this.shown = performance.now();
      this.frame++;
    }
  };

  private columnsLeft(): number {
    let n = 0;
    for (let c = this.matrix.right[0]; c !== 0; c = this.matrix.right[c]) n++;
    return n;
  }

  private rowsLeft(): number {
    return this.matrix.hidden.filter(h => !h).length;
  }

  /** Goes to the state after `position` moves, forwards or backwards. */
  private seek(position: number): void {
    this.trace.seek(position);
    if (this.done) this.pause();
    this.frame++;
  }

  /** A move the player asked for: it ends the playing. */
  private jump(position: number): void {
    this.pause();
    this.seek(position);
  }

  private message(): string {
    const step = this.trace.move(this.trace.position);
    if (!step) return this.note || `The givens are already covered. ${this.columnsLeft()} constraints are left to satisfy.`;
    return this.describe(step);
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
    if (this.done) this.seek(0);
    this.playing = true;
    this.owed = 1;
    this.previous = performance.now();
    const tick = (now: number) => {
      if (!this.playing) return;
      this.owed += (Math.min(now - this.previous, 100) / 1000) * this.speed;
      this.previous = now;
      const moves = Math.floor(this.owed);
      this.owed -= moves;
      if (moves) this.seek(this.trace.position + moves);
      if (this.playing) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private pause(): void {
    this.playing = false;
    cancelAnimationFrame(this.raf);
  }

  private onKey = (e: KeyboardEvent) => {
    if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || (e.target as Element).closest?.("input")) return;
    e.preventDefault();
    this.jump(this.trace.position + (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 10 : 1));
  };

  /** Scrolling over the timeline walks through the moves, one per notch of the wheel. */
  private onWheel = {
    handleEvent: (e: WheelEvent) => {
      e.preventDefault();
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      this.wheeled += delta * (e.deltaMode ? 40 : 1);
      // A notch of a mouse wheel is about 100 pixels; a touch pad sends many small steps.
      const notch = Math.abs(delta) >= 50 ? Math.abs(delta) : 40;
      const moves = Math.trunc(this.wheeled / notch);
      if (!moves) return;
      this.wheeled -= moves * notch;
      this.jump(this.trace.position + moves);
    },
    passive: false
  };

  /** The whole search: a press or drag goes to that place. */
  private scrubOverview(e: PointerEvent): void {
    const canvas = e.currentTarget as HTMLCanvasElement;
    if (e.type === "pointerdown") canvas.setPointerCapture(e.pointerId);
    else if (!canvas.hasPointerCapture(e.pointerId)) return;
    const box = canvas.getBoundingClientRect();
    this.jump(((e.clientX - box.left) / box.width) * this.trace.length);
  }

  /** The close-up: drag the moves past, or press one to go there. */
  private dragCloseUp(e: PointerEvent): void {
    const canvas = e.currentTarget as HTMLCanvasElement;
    if (e.type === "pointerdown") {
      canvas.setPointerCapture(e.pointerId);
      this.pause();
      this.drag = { x: e.clientX, position: this.trace.position, moved: false };
      return;
    }
    const drag = this.drag;
    if (!drag) return;
    const moves = Math.round((drag.x - e.clientX) / BAR);
    if (moves) drag.moved = true;
    if (e.type === "pointermove") {
      if (drag.moved) this.jump(drag.position + moves);
      return;
    }
    this.drag = undefined;
    if (e.type === "pointerup" && !drag.moved) {
      const box = canvas.getBoundingClientRect();
      this.jump(drag.position + Math.round((e.clientX - box.left - box.width / 2) / BAR));
    }
  }

  private timeline() {
    const { position, length, complete, finished } = this.trace;
    return html`
      <section class="dlx-timeline" aria-label="Timeline">
        ${finished ? nothing : html`
          <div class="dlx-recording" id="dlxRecording" role="status">
            <span class="spinner-border spinner-border-sm" aria-hidden="true"></span>
            <span>Working out the search: <strong>${length.toLocaleString("en")}</strong> moves so far. You can already drag.</span>
            <div class="progress" aria-hidden="true"><div class="progress-bar progress-bar-striped progress-bar-animated" style="width: ${Math.round((100 * length) / MAX_MOVES)}%"></div></div>
          </div>`}
        <canvas id="dlxOverview" aria-hidden="true" @pointerdown=${this.scrubOverview} @pointermove=${this.scrubOverview} @wheel=${this.onWheel}></canvas>
        <input type="range" class="form-range" id="dlxScrub" aria-label="Move" min="0" max=${length} .value=${String(position)}
          @input=${(e: Event) => this.jump(Number((e.target as HTMLInputElement).value))}>
        <canvas id="dlxCloseUp" aria-hidden="true" @wheel=${this.onWheel} @pointerdown=${this.dragCloseUp} @pointermove=${this.dragCloseUp}
          @pointerup=${this.dragCloseUp} @pointercancel=${this.dragCloseUp}></canvas>
        <div class="dlx-position">
          <button type="button" class="btn btn-sm btn-outline-primary" id="dlxBack" aria-label="One move back" ?disabled=${!position} @click=${() => this.jump(position - 1)}><i class="bi bi-chevron-left"></i></button>
          <label>Move <input type="number" class="form-control form-control-sm" id="dlxGoto" min="0" max=${length} .value=${String(position)}
            @change=${(e: Event) => this.jump(Number((e.target as HTMLInputElement).value))}></label>
          <span>of <span id="dlxLength">${length}</span>${complete ? "" : finished ? " (the recording stops here)" : "…"}</span>
          <button type="button" class="btn btn-sm btn-outline-primary" id="dlxForward" aria-label="One move forward" ?disabled=${this.done} @click=${() => this.jump(position + 1)}><i class="bi bi-chevron-right"></i></button>
        </div>
        <div class="dlx-events">
          ${EVENTS.map(({ kind, label, title }) => {
            const list = this.trace.events[kind];
            const back = this.trace.eventFrom(kind, position, -1), next = this.trace.eventFrom(kind, position, 1);
            const single = kind === "retreat" || kind === "solved";
            return html`<div class="btn-group btn-group-sm" role="group" title=${title} data-event=${kind}>
              ${single ? nothing : html`<button type="button" class="btn btn-outline-secondary dlx-previous" aria-label=${`Previous: ${label}`} ?disabled=${back === undefined} @click=${() => this.jump(back!)}><i class="bi bi-chevron-left"></i></button>`}
              <button type="button" class="btn btn-outline-secondary dlx-next" ?disabled=${single ? !list.length : next === undefined} @click=${() => this.jump(single ? list[0] : next!)}>${label}${single ? nothing : html` <small>${list.length}</small>`}</button>
            </div>`;
          })}
        </div>
        <div class="dlx-legend">
          ${(Object.keys(MOVE_NAMES) as Step["type"][]).map(type => html`<span><i style="background: ${MOVE_COLORS[type]}"></i>${MOVE_NAMES[type]}</span>`)}
          <span>Scroll or drag the bars to walk through the moves; arrow keys work too.</span>
        </div>
      </section>`;
  }

  /** The algorithm itself: the line that is running, and the choices it is inside of. */
  private algorithm() {
    const m = this.matrix, position = this.trace.position, line = this.trace.lineOf(position);
    const stack = this.trace.stack(), now = this.current();
    return html`
      <section class="dlx-algorithm" id="dlxAlgorithm" aria-label="The algorithm, step by step">
        <div class="dlx-program">
          <ol class="dlx-code">${PSEUDOCODE.map((text, i) => html`<li class=${position && i === line ? "now" : ""}>${text}</li>`)}</ol>
          <dl class="dlx-now" id="dlxNow">
            <dt>c</dt><dd>${now.column === undefined ? "–" : m.columnName(now.column)}</dd>
            <dt>r</dt><dd>${now.row === undefined ? "–" : m.optionName(now.row)}</dd>
          </dl>
          <details class="small">
            <summary>What do these mean?</summary>
            <p class="mb-1"><b>c</b> is one column of the matrix: a constraint, such as "1 in row 7". <b>r</b> is one row: an option, such as
              "r7c6 = 1". <b>Add r to the solution</b>: the digit goes on the grid and the row turns yellow. <b>Cover</b>: the block
              above a column turns grey, and the rows that clash fade: they cannot be picked any more.</p>
            <p class="mb-0"><b>Why the fewest options?</b> Every option of c may have to be tried. With one option there is nothing to
              guess, with none the dead end shows at once, and with two a wrong guess costs far less than with nine. Untick
              "Fewest options first" to see the difference.</p>
          </details>
        </div>
        <div class="dlx-stack">
          <h2 class="h6">Choices so far <small class="text-muted">depth ${this.trace.depthAt(position)}</small></h2>
          ${stack.length ? nothing : html`<p class="small text-muted mb-0">None yet.</p>`}
          <ol>${stack.map((choice, i) => html`
            <li class="${i === stack.length - 1 ? "now" : ""} ${choice.rows.length > 1 ? "guess" : ""}">
              <button type="button" class="dlx-column" title="Go to where this column was chosen" @click=${() => this.jump(choice.at)}>${m.columnName(choice.column)}</button>
              <span class="dlx-rows">${choice.rows.map((row, k) => html`<span class=${k < choice.index || (k === choice.index && !choice.active) ? "tried" : k === choice.index ? "trying" : ""}>${m.optionName(row)}</span>`)}${choice.rows.length === 1 ? html`<em>only option</em>` : nothing}</span>
            </li>`)}</ol>
          <p class="small text-muted mb-0">Each line is a constraint the search picked, and its options. One option: it is forced.
          Yellow: more than one, so a guess. Struck through: tried and taken out again.</p>
        </div>
      </section>`;
  }

  /** The column and option the last move is about, to light them up. */
  private highlight(): { column?: number; row?: number; bad: boolean } {
    const s = this.trace.move(this.trace.position);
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

    const header = HEADER, cols = m.columns, rows = m.options.length, perKind = cols / 4;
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
    if (light.column !== undefined) {
      const band = Math.max(5, dx), left = x(light.column) - band / 2;
      ctx.fillRect(left, 0, band, height);
      ctx.strokeStyle = KIND_COLORS[kind(light.column)];
      ctx.lineWidth = 1.5;
      ctx.strokeRect(left, 0.75, band, height - 1.5);
    }

    // The c and r of the algorithm stay outlined; what the pointer is over is dashed.
    const outline = (column: number | undefined, row: number | undefined, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      if (column !== undefined) ctx.strokeRect(x(column) - Math.max(5, dx) / 2, 0.75, Math.max(5, dx), height - 1.5);
      if (row !== undefined) ctx.strokeRect(0.75, y(row) - Math.max(6, dy) / 2, width - 1.5, Math.max(6, dy));
    };
    const now = this.current();
    outline(now.column, undefined, "#212529");
    outline(undefined, now.row, "#0d6efd");
    if (this.hover) {
      ctx.setLineDash([4, 3]);
      outline(this.hover.column, this.hover.row, "#d63384");
      ctx.setLineDash([]);
    }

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
    const cellOf = (row: number | undefined) => (row === undefined ? undefined : this.matrix.options[row].cell);
    const lit = cellOf(light.row), current = cellOf(this.current().row), pointed = cellOf(this.hover?.row);
    // A move about a constraint: its row, column, box or cell, with faintly where the digit can go.
    const column = this.hover?.column ?? light.column;
    const about = column === undefined ? undefined : this.matrix.constraint(column);
    const dead = !this.hover && this.trace.typeAt(this.trace.position) === "dead";
    const color = about && (dead ? "#dc3545" : KIND_COLORS[about.kind]);
    return html`<div class="dlx-grid" id="dlxGrid" style="--n: ${size}">
      ${values.map((v, cell) => {
        const r = Math.floor(cell / size), c = cell % size;
        const unit = !!about && about.cells.includes(cell);
        const ghosts = unit && !v ? about.options.filter(o => o.cell === cell).map(o => o.digit) : [];
        return html`<div data-cell=${cell} style=${unit ? `--unit: ${color}` : nothing} class="${this.entered.has(cell) ? "entered" : this.givens[cell] ? "given" : v ? "placed" : ""} ${cell === lit ? (light.bad ? "bad" : "lit") : ""} ${unit ? "unit" : ""} ${cell === current ? "current" : ""} ${cell === pointed ? "pointed" : ""} ${c % boxCols === 0 && c ? "box-left" : ""} ${r % boxRows === 0 && r ? "box-top" : ""}">${v || (ghosts.length ? html`<span class="ghost ${ghosts.length > 1 ? "many" : ""}">${ghosts.join(ghosts.length > 4 ? "" : " ")}</span>` : "")}</div>`;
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
          <button type="button" class="btn btn-sm btn-outline-primary" id="dlxStep" ?disabled=${this.playing || this.done} @click=${() => this.jump(this.trace.position + 1)}><i class="bi bi-skip-forward-fill"></i> Step</button>
          <button type="button" class="btn btn-sm btn-outline-secondary" id="dlxRestart" @click=${() => this.jump(0)}><i class="bi bi-arrow-counterclockwise"></i> Restart</button>
          <button type="button" class="btn btn-sm btn-outline-secondary" id="dlxNew" @click=${() => this.newPuzzle()}>New puzzle</button>
          <button type="button" class="btn btn-sm btn-outline-secondary" id="dlxHard" @click=${() => this.hardPuzzle()}>Hard puzzle</button>
          <label class="dlx-speed">Speed <input type="range" class="form-range" id="dlxSpeed" min="0" max="100" .value=${String(position)}
            @input=${(e: Event) => (this.speed = SLOWEST * (FASTEST / SLOWEST) ** (Number((e.target as HTMLInputElement).value) / 100))}></label>
          <label class="form-check m-0"><input type="checkbox" class="form-check-input" id="dlxSmallest" .checked=${this.smallest}
            @change=${(e: Event) => { this.smallest = (e.target as HTMLInputElement).checked; this.restart(); }}> Fewest options first</label>
          <label class="form-check m-0"><input type="checkbox" class="form-check-input" id="dlxFollow" .checked=${this.follow}
            @change=${(e: Event) => (this.follow = (e.target as HTMLInputElement).checked)}> Follow the algorithm</label>
        </div>
        ${this.timeline()}
        <p class="dlx-message" id="dlxMessage" role="status">${this.message()}</p>
        <div class="dlx-stage">
          <div class="dlx-left">
            ${this.gridView()}
            <dl class="dlx-stats">
              <dt>Moves</dt><dd id="dlxMoves">${this.trace.position}</dd>
              <dt>Backtracks</dt><dd id="dlxBacktracks">${this.trace.backtracksAt(this.trace.position)}</dd>
              <dt>Constraints left</dt><dd id="dlxColumns">${this.columnsLeft()}</dd>
              <dt>Options left</dt><dd id="dlxRows">${this.rowsLeft()}</dd>
            </dl>
            <div class="dlx-puzzle">
              <span>Puzzle <code id="dlxCode">${this.code}</code></span>
              <button type="button" class="btn btn-sm btn-outline-secondary" id="dlxCopy" @click=${() => this.copyLink()}>
                <i class="bi ${this.copied ? "bi-check2" : "bi-link-45deg"}"></i> ${this.copied ? "Link copied" : "Copy link to this move"}</button>
            </div>
          </div>
          ${this.follow ? this.algorithm() : nothing}
          <figure class="dlx-matrix">
            <figcaption>
              ${KIND_NAMES.map((name, i) => html`<span><i style="background: ${KIND_COLORS[i]}"></i>${name}</span>`)}
              <span><i style="background: #ffc107"></i>In the solution</span>
              <span><i style="border: 2px solid #212529"></i>c</span>
              <span><i style="border: 2px solid #0d6efd"></i>r</span>
              <span>A grey block at the top: that column is covered.</span>
            </figcaption>
            <p class="dlx-hover" id="dlxHover">${this.hoverText()}</p>
            <canvas role="img" aria-label="The exact cover matrix: a column per constraint, a row per option"
              @pointermove=${this.point} @pointerdown=${this.point}
              @pointerleave=${(e: PointerEvent) => e.pointerType === "mouse" && (this.hover = undefined)}></canvas>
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
