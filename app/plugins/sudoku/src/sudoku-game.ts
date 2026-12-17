import { html, nothing, type TemplateResult } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { PageElement } from "@/engine/element";
import { profile } from "@/engine/profile";
import { signalr } from "@/engine/signalr";
import { readJson, writeJson } from "@/engine/storage";
import {
  cornerSlot, CELLS, colOf, DIFFICULTIES, RULE_MODES, rowOf, sees, type Difficulty, type Round, type RuleMode
} from "./sudoku.logic";
import { clearSession, loadSession, saveSession, type MarkRecord, type SavedMarks, type SavedSession } from "./sudoku.session";
import { SudokuService, type FillFeedback } from "./sudoku.service";
import { UndoStack, type UndoAction } from "./sudoku.undo";
import "./sudoku.css";

// One color per player, assigned by join order (the same on every screen).
const PLAYER_COLORS = ["#0d6efd", "#d63384", "#198754", "#fd7e14", "#6f42c1", "#0aa2c0", "#dc3545", "#8d6e63"];
/** The coloring palette (like SudokuPad): digits 1-9 pick these in color mode. */
export const PAINT = ["#d3d7dd", "#9fd8a1", "#f4a6a6", "#f8cf8a", "#f6ec8b", "#8fcff5", "#c7a8ee", "#f3aed6", "#9b9b9b"];
const FEEDBACK_MS = 700;
const HINTS_KEY = "sudokuHints";

type InputMode = "digit" | "corner" | "centre" | "colour";
const MODES: InputMode[] = ["digit", "corner", "centre", "colour"];
const MODE_LABEL: Record<InputMode, string> = { digit: "Digit", corner: "Corner notes", centre: "Centre notes", colour: "Colour" };
const RULE_LABEL: Record<RuleMode, string> = { check: "Instant check", free: "Free entry" };

/** A player's private marks on one cell. */
interface Marks {
  corner: Set<number>;
  centre: Set<number>;
  colours: Set<number>;
}
type MarksCopy = [number[], number[], number[]];

interface Hints {
  /** Mark digits that are wrong (free entry only). */
  wrong: boolean;
  /** Mark notes that clash with a digit in the same row, column or box. */
  notes: boolean;
}

const sorted = (set: Set<number>) => [...set].sort((a, b) => a - b);
const digitFromKey = (event: KeyboardEvent): number => {
  const m = /^(?:Digit|Numpad)([1-9])$/.exec(event.code);
  return m ? Number(m[1]) : 0;
};

/** A cell background for several colors: equal slices of a pie. */
function paint(colours: Set<number>): string {
  const list = sorted(colours).map(i => PAINT[i]);
  if (list.length === 1) return list[0];
  const slice = 360 / list.length;
  return `conic-gradient(${list.map((c, i) => `${c} ${i * slice}deg ${(i + 1) * slice}deg`).join(", ")})`;
}

// Multiplayer Sudoku: everyone in a room fills the same grid. Controls follow
// SudokuPad: digits, corner notes, centre notes and colors, plus undo/redo and
// optional hints. Notes and colors are private; digits are shared (see
// sudoku.logic.ts for the two rule modes).
@customElement("sudoku-game")
export class SudokuGame extends PageElement {
  private sudoku = new SudokuService();
  private undo = new UndoStack();
  private marks = new Map<number, Marks>();

  @query("dialog.sdk-menu") private menu?: HTMLDialogElement;
  @state() private name = "";
  @state() private roomCode = Math.random().toString(36).substring(2, 6).toUpperCase();
  @state() private recent: string[] = [];
  @state() private joined = false;
  /** Selected cells; the last one is the primary cell (peers and equal digits are highlighted for it). */
  @state() private selection: number[] = [];
  /** Multi-select switch for touch screens: taps add or remove cells instead of replacing the selection. */
  @state() private multi = false;
  private dragging = false;
  private dragLast = -1;
  @state() private entryMode: InputMode = "digit";
  @state() private difficulty: Difficulty = "medium";
  @state() private ruleMode: RuleMode = "check";
  @state() private hints: Hints = { wrong: false, notes: false, ...readJson<Partial<Hints>>(HINTS_KEY, {}) };
  @state() private menuOpen = false;
  @state() private inviteCopied = false;
  @state() private flash?: FillFeedback;
  private inviteTimer?: number;
  private flashTimer?: number;

  connectedCallback(): void {
    super.connectedCallback();
    this.recent = profile.recent();
    const active = profile.active();
    if (active) this.name = active;

    this.watch(this.sudoku.version);
    this.watch(signalr().state);
    this.track(this.sudoku.version.subscribe(() => this.save()));
    this.track(this.sudoku.roundChanged.on(() => {
      this.marks.clear();
      this.undo.clear();
      this.selection = [];
      const round = this.sudoku.round;
      if (round) {
        this.difficulty = round.difficulty;
        this.ruleMode = round.mode;
      }
    }));
    this.track(this.sudoku.feedback.on(feedback => {
      // Check mode: your own mistakes shake, every claimed cell pops. Free mode
      // gives no such feedback: it would tell right from wrong (the hints do that on request).
      if (this.sudoku.round?.mode === "free" || (!feedback.ok && !feedback.mine)) return;
      this.flash = feedback;
      window.clearTimeout(this.flashTimer);
      this.flashTimer = window.setTimeout(() => (this.flash = undefined), FEEDBACK_MS);
    }));
    // Presence is time based (heartbeats): refresh the online dots now and then.
    const refresh = window.setInterval(() => this.requestUpdate(), 5000);
    this.track(() => window.clearInterval(refresh));

    // The room lives in the URL (/sudoku?room=ABCD): invite links work, and the
    // browser's back button leaves the room and returns to the lobby. Without a
    // room in the URL the last room of this browser is resumed.
    window.addEventListener("popstate", this.syncWithUrl);
    window.addEventListener("keydown", this.onKeyDown);
    this.syncWithUrl();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.clearTimeout(this.inviteTimer);
    window.clearTimeout(this.flashTimer);
    this.leaveRoom();
    window.removeEventListener("popstate", this.syncWithUrl);
    window.removeEventListener("keydown", this.onKeyDown);
  }

  // --- Room and session ---------------------------------------------------------

  private syncWithUrl = () => {
    const room = new URLSearchParams(window.location.search).get("room")?.trim().toUpperCase().substring(0, 8);
    if (room && !this.joined) {
      this.roomCode = room;
      if (this.name.trim()) this.join();
    } else if (!room && !this.joined) {
      // Back from the home menu: continue where this browser left off.
      const saved = loadSession();
      if (saved) {
        this.name = saved.name;
        this.roomCode = saved.room;
        this.join(saved, true);
      }
    } else if (!room && this.joined) {
      this.leaveRoom();
    }
  };

  private join(resume?: SavedSession, replaceUrl = false) {
    const name = this.name.trim();
    const room = this.roomCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").substring(0, 8);
    if (!name || !room) return;
    const saved = resume ?? (loadSession()?.room === room ? loadSession() : undefined);
    this.roomCode = room;
    profile.setActive(name);
    this.recent = profile.recent();
    this.joined = true;
    this.sudoku.join(room, name, saved);
    this.restoreMarks(saved?.marks);
    this.setRoomInUrl(room, replaceUrl);
  }

  /** The "Leave room" button: really leave, so the room is not resumed. */
  private exitRoom() {
    this.menu?.close();
    this.leaveRoom();
    clearSession();
    this.setRoomInUrl(undefined);
  }

  private leaveRoom() {
    this.sudoku.leave();
    this.joined = false;
    this.selection = [];
    this.marks.clear();
    this.undo.clear();
  }

  private setRoomInUrl(room: string | undefined, replace = false) {
    const url = new URL(window.location.href);
    if (url.searchParams.get("room")?.toUpperCase() === room) return;
    if (room) url.searchParams.set("room", room);
    else url.searchParams.delete("room");
    if (replace) history.replaceState(null, "", url);
    else history.pushState(null, "", url);
  }

  private get inviteLink(): string {
    const url = new URL(window.location.href);
    url.search = "";
    url.searchParams.set("room", this.roomCode);
    return url.toString();
  }

  private async copyInvite() {
    try {
      await navigator.clipboard.writeText(this.inviteLink);
    } catch {
      window.prompt("Copy this link to invite players:", this.inviteLink);
      return;
    }
    this.inviteCopied = true;
    window.clearTimeout(this.inviteTimer);
    this.inviteTimer = window.setTimeout(() => (this.inviteCopied = false), 2000);
  }

  /** Writes the session on every change (cheap; the page may disappear at any moment). */
  private save() {
    const session = this.sudoku.session();
    if (!session) return;
    saveSession({ ...session, marks: this.serializeMarks(session.round.n + ":" + session.round.seed), savedAt: Date.now() });
  }

  private serializeMarks(round: string): SavedMarks {
    const cells: MarkRecord[] = [];
    for (const [cell, m] of this.marks) cells.push([cell, sorted(m.corner), sorted(m.centre), sorted(m.colours)]);
    return { round, cells };
  }

  private restoreMarks(saved?: SavedMarks) {
    this.marks.clear();
    if (!saved || saved.round !== this.sudoku.round?.key) return;
    for (const [cell, corner, centre, colours] of saved.cells) {
      this.marks.set(cell, { corner: new Set(corner), centre: new Set(centre), colours: new Set(colours) });
    }
  }

  /** The primary selected cell, or -1. */
  private get selected(): number {
    return this.selection.length ? this.selection[this.selection.length - 1] : -1;
  }

  // --- Marks and undo -----------------------------------------------------------

  private marksOf(cell: number): Marks {
    let m = this.marks.get(cell);
    if (!m) this.marks.set(cell, (m = { corner: new Set(), centre: new Set(), colours: new Set() }));
    return m;
  }

  private copyMarks(cell: number): MarksCopy {
    const m = this.marks.get(cell);
    return m ? [sorted(m.corner), sorted(m.centre), sorted(m.colours)] : [[], [], []];
  }

  private setMarks(cell: number, copy: MarksCopy): boolean {
    const [corner, centre, colours] = copy;
    if (!corner.length && !centre.length && !colours.length) this.marks.delete(cell);
    else this.marks.set(cell, { corner: new Set(corner), centre: new Set(centre), colours: new Set(colours) });
    this.requestUpdate();
    this.save();
    return true;
  }

  /** Changes a cell's marks; returns the action to undo/redo it (undefined when nothing changed). */
  private editMarks(cell: number, change: (marks: Marks) => void): UndoAction | undefined {
    const before = this.copyMarks(cell);
    change(this.marksOf(cell));
    const after = this.copyMarks(cell);
    if (JSON.stringify(before) === JSON.stringify(after)) {
      if (!after.some(l => l.length)) this.marks.delete(cell);
      return undefined;
    }
    this.setMarks(cell, after);
    return { undo: () => this.setMarks(cell, before), redo: () => this.setMarks(cell, after) };
  }

  /** One undo step for everything a single press changed (several cells may be selected). */
  private record(actions: (UndoAction | undefined)[]) {
    const done = actions.filter((a): a is UndoAction => !!a);
    if (!done.length) return;
    this.undo.push(done.length === 1 ? done[0] : {
      undo: () => done.slice().reverse().map(a => a.undo()).some(Boolean),
      redo: () => done.map(a => a.redo()).some(Boolean)
    });
    this.requestUpdate();
  }

  private toggleIn(set: Set<number>, value: number) {
    if (!set.delete(value)) set.add(value);
  }

  /** Puts a digit in a cell; returns the undo action (free entry only: correct digits lock the cell). */
  private placeDigit(cell: number, digit: number): UndoAction | undefined {
    const round = this.sudoku.round;
    if (!round || round.isLocked(cell)) return undefined;
    const before = round.value(cell);
    if (digit === before) return undefined;
    const key = round.key;
    if (!this.sudoku.fill(cell, digit)) return undefined;
    if (round.mode !== "free") return undefined;
    return {
      undo: () => this.setDigit(key, cell, digit, before),
      redo: () => this.setDigit(key, cell, before, digit)
    };
  }

  /** Undo/redo of a shared digit: only while the cell still holds what we put there and is not locked. */
  private setDigit(roundKey: string, cell: number, expected: number, to: number): boolean {
    const round = this.sudoku.round;
    if (!round || round.key !== roundKey || round.isLocked(cell) || round.value(cell) !== expected) return false;
    const done = this.sudoku.fill(cell, to) !== undefined;
    this.requestUpdate();
    return done;
  }

  /** The selected cells that can take part in the current input. */
  private targets(filter: (cell: number) => boolean = () => true): number[] {
    return this.selection.filter(filter);
  }

  private press(digit: number, mode: InputMode = this.entryMode) {
    const round = this.sudoku.round;
    if (!round || !this.selection.length) return;
    if (mode === "digit") {
      this.record(this.targets(c => !round.isLocked(c)).map(c => this.placeDigit(c, digit)));
      return;
    }
    // Notes and colors: if every selected cell has the mark, remove it everywhere, else add it everywhere.
    const cells = this.targets(c => mode === "colour" || round.value(c) === 0);
    const layer = (m: Marks) => (mode === "colour" ? m.colours : mode === "corner" ? m.corner : m.centre);
    const mark = mode === "colour" ? digit - 1 : digit;
    const add = !cells.every(c => layer(this.marksOf(c)).has(mark));
    this.record(cells.map(c => this.editMarks(c, m => (add ? layer(m).add(mark) : layer(m).delete(mark)))));
    for (const c of cells) if (!this.copyMarks(c).some(l => l.length)) this.marks.delete(c);
  }

  private erase() {
    const round = this.sudoku.round;
    if (!round || !this.selection.length) return;
    const layers = { digit: ["corner", "centre"], corner: ["corner"], centre: ["centre"], colour: ["colours"] }[this.entryMode] as (keyof Marks)[];
    this.record(this.selection.map(cell => {
      if (this.entryMode === "digit" && round.mode === "free" && round.value(cell) !== 0 && !round.isLocked(cell)) return this.placeDigit(cell, 0);
      return this.marks.has(cell) ? this.editMarks(cell, m => layers.forEach(l => m[l].clear())) : undefined;
    }));
  }

  private doUndo() {
    this.undo.undo();
    this.requestUpdate();
  }

  private doRedo() {
    this.undo.redo();
    this.requestUpdate();
  }

  private setHints(next: Hints) {
    this.hints = next;
    writeJson(HINTS_KEY, next);
  }

  // --- Input --------------------------------------------------------------------

  /** Selects a cell: replaces the selection, adds to it, or toggles the cell in it. */
  private select(cell: number, how: "replace" | "add" | "toggle" = "replace") {
    if (how === "replace") this.selection = [cell];
    else if (how === "toggle" && this.selection.includes(cell)) this.selection = this.selection.filter(c => c !== cell);
    else this.selection = [...this.selection.filter(c => c !== cell), cell];
    this.sudoku.selectCell(this.selected);
  }

  // Mouse and touch: press selects (Ctrl/Shift or the multi switch: toggles), dragging over cells adds them.
  private cellAt(event: PointerEvent): number {
    const el = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-cell]");
    return el ? Number(el.dataset.cell) : -1;
  }

  private onPointerDown = (event: PointerEvent) => {
    const cell = this.cellAt(event);
    if (cell < 0 || (event.pointerType === "mouse" && event.button !== 0)) return;
    this.dragging = true;
    this.dragLast = cell;
    (event.target as Element).releasePointerCapture?.(event.pointerId);
    this.select(cell, event.ctrlKey || event.metaKey || event.shiftKey || this.multi ? "toggle" : "replace");
  };

  private onPointerMove = (event: PointerEvent) => {
    if (!this.dragging) return;
    const cell = this.cellAt(event);
    if (cell >= 0 && cell !== this.dragLast) {
      this.dragLast = cell;
      this.select(cell, "add");
    }
  };

  private onPointerUp = () => {
    this.dragging = false;
  };

  /** A press beside the board and the controls (header, empty space) deselects. */
  private onBackgroundDown = (event: PointerEvent) => {
    if (!this.selection.length || (event.target as Element).closest("[data-cell], .sdk-controls, .sdk-multi, .sdk-solved, dialog")) return;
    this.clearSelection();
  };

  private clearSelection() {
    this.selection = [];
    this.sudoku.selectCell(-1);
  }

  private onKeyDown = (event: KeyboardEvent) => {
    if (!this.joined || this.menuOpen || event.metaKey && !event.ctrlKey) return;
    const target = event.target as HTMLElement | null;
    if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return;
    const digit = digitFromKey(event);
    const key = event.key;
    if (event.ctrlKey && !event.altKey && (key === "z" || key === "Z")) {
      event.shiftKey ? this.doRedo() : this.doUndo();
    } else if (event.ctrlKey && (key === "y" || key === "Y")) {
      this.doRedo();
    } else if (event.ctrlKey) {
      return;
    } else if (digit) {
      // Shift: corner note, Alt: centre note, otherwise the current mode.
      this.press(digit, this.entryMode === "colour" ? "colour" : event.shiftKey ? "corner" : event.altKey ? "centre" : this.entryMode);
    } else if (key === "Backspace" || key === "Delete" || key === "0") {
      this.erase();
    } else if (key === "Escape" && this.selection.length) {
      this.clearSelection();
    } else if (key === " ") {
      this.entryMode = MODES[(MODES.indexOf(this.entryMode) + 1) % MODES.length];
    } else if (key.startsWith("Arrow")) {
      const from = this.selected < 0 ? 40 : this.selected;
      const row = rowOf(from), col = colOf(from);
      const next = key === "ArrowUp" ? Math.max(0, row - 1) * 9 + col
        : key === "ArrowDown" ? Math.min(8, row + 1) * 9 + col
        : key === "ArrowLeft" ? row * 9 + Math.max(0, col - 1)
        : row * 9 + Math.min(8, col + 1);
      this.select(this.selected < 0 ? 40 : next, event.shiftKey && this.selected >= 0 ? "add" : "replace");
    } else {
      return;
    }
    event.preventDefault();
  };

  private openMenu() {
    this.menuOpen = true;
    this.menu?.showModal();
  }

  // Starting over replaces the grid for everyone: ask first unless it is solved.
  private newPuzzle(round: Round) {
    if (!round.isComplete() && !confirm("Start a new puzzle for everyone in the room?")) return;
    this.menu?.close();
    this.sudoku.newGame(this.difficulty, this.ruleMode);
  }

  // --- Rendering ----------------------------------------------------------------

  private color(clientId: string): string {
    return PLAYER_COLORS[this.sudoku.playerIndex(clientId) % PLAYER_COLORS.length];
  }

  private cellView(round: Round, cell: number) {
    const value = round.value(cell);
    const owner = round.claimedBy(cell);
    const primary = this.selected;
    const selectedValue = primary >= 0 ? round.value(primary) : 0;
    const row = rowOf(cell), col = colOf(cell);
    const others = [...this.sudoku.cursors].filter(([id, at]) => at === cell && id !== this.sudoku.clientId);
    const m = this.marks.get(cell);
    const wrong = this.hints.wrong && round.mode === "free" && round.isWrong(cell);
    const classes = [
      "sdk-cell",
      round.isGiven(cell) ? "given" : owner ? "claimed" : "empty",
      this.selection.includes(cell) ? "selected" : primary >= 0 && sees(cell, primary) ? "peer" : "",
      value && value === selectedValue ? "same" : "",
      col % 3 === 2 && col < 8 ? "box-right" : "",
      row % 3 === 2 && row < 8 ? "box-bottom" : "",
      wrong ? "wrong" : "",
      this.flash?.cell === cell ? (this.flash.ok ? "pop" : "bad") : ""
    ].filter(Boolean).join(" ");
    const style = [
      owner ? `--pc: ${this.color(owner)}` : "",
      others.length ? `--cursor: ${this.color(others[0][0])}` : ""
    ].filter(Boolean).join(";");
    const ownerName = owner ? this.sudoku.players.get(owner)?.name : undefined;
    const label = `Row ${row + 1}, column ${col + 1}, ${value ? `${value}${ownerName ? `, filled by ${ownerName}` : ""}` : "empty"}`;
    return html`
      <button type="button" class=${classes} style=${style || nothing} data-cell=${cell} aria-label=${label}
              ?data-other-cursor=${others.length > 0} @click=${(e: MouseEvent) => e.detail === 0 && this.select(cell)}>
        ${m?.colours.size ? html`<span class="sdk-colour" style="background: ${paint(m.colours)}"></span>` : nothing}
        ${value ? html`<span class="sdk-digit">${value}</span>` : m ? this.noteView(round, cell, m) : nothing}
      </button>`;
  }

  private noteView(round: Round, cell: number, m: Marks) {
    const bad = (digit: number) => this.hints.notes && round.conflictsWith(cell, digit);
    const corner = sorted(m.corner);
    const centre = sorted(m.centre).map(d => ({ d, bad: bad(d) }));
    return html`
      ${corner.map((d, i) => {
        const { side, top } = cornerSlot(i, corner.length);
        return html`<span class="sdk-corner ${side} ${bad(d) ? "bad" : ""}" style="top: ${top}%">${d}</span>`;
      })}
      ${centre.length ? html`<span class="sdk-centre">${[centre.slice(0, 5), centre.slice(5)].filter(l => l.length).map(line =>
        html`<span>${line.map(x => html`<i class=${x.bad ? "bad" : ""}>${x.d}</i>`)}</span>`)}</span>` : nothing}`;
  }

  private lobby() {
    return html`
      <div class="container py-4">
        <div class="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-2">
          <h1 class="mb-0">Multiplayer Sudoku</h1>
          <a href="/" class="btn btn-outline-secondary btn-sm">Back to home</a>
        </div>
        <div class="card mb-4" style="max-width: 420px;">
          <div class="card-body">
            <label for="sudokuName" class="form-label">Your name</label>
            <input id="sudokuName" class="form-control mb-1" .value=${this.name} placeholder="Name" maxlength="20" autofocus
                   @input=${(e: InputEvent) => (this.name = (e.target as HTMLInputElement).value)}
                   @keyup=${(e: KeyboardEvent) => e.key === "Enter" && this.join()}>
            ${this.recent.length ? html`
              <div class="d-flex flex-wrap gap-1 mb-2">
                ${this.recent.map(p => html`<button type="button" class="btn btn-sm btn-outline-secondary" @click=${() => (this.name = p)}>${p}</button>`)}
              </div>` : nothing}
            <label for="sudokuRoom" class="form-label mt-2">Room code</label>
            <div class="input-group">
              <input id="sudokuRoom" class="form-control text-uppercase" .value=${this.roomCode} maxlength="8"
                     @input=${(e: InputEvent) => (this.roomCode = (e.target as HTMLInputElement).value.toUpperCase())}
                     @keyup=${(e: KeyboardEvent) => e.key === "Enter" && this.join()}>
              <button class="btn btn-primary" @click=${() => this.join()}>Join</button>
            </div>
            <div class="form-text">Share the room code (or the invite link after joining) with the people you want to play with.</div>
          </div>
        </div>
      </div>`;
  }

  private strip(round: Round) {
    const scores = new Map(round.scores().map(s => [s.clientId, s]));
    const rows = [...this.sudoku.players.values()]
      .filter(p => this.sudoku.isOnline(p.clientId) || scores.has(p.clientId))
      .map(p => ({ player: p, score: scores.get(p.clientId) }))
      .sort((a, b) => (b.score?.points ?? 0) - (a.score?.points ?? 0) || a.player.joinedAt - b.player.joinedAt);
    return html`
      <ul class="sdk-strip">
        ${rows.map(({ player, score }) => html`
          <li class=${this.sudoku.isOnline(player.clientId) ? "" : "offline"} data-player=${player.name}>
            <span class="sdk-dot" style="background: ${this.color(player.clientId)}"></span>
            <span class="sdk-name">${player.name}${player.clientId === this.sudoku.clientId ? " (you)" : ""}</span>
            <b class="sdk-points">${score?.points ?? 0}</b>
          </li>`)}
      </ul>`;
  }

  private modeIcon(mode: InputMode): TemplateResult {
    switch (mode) {
      case "digit": return html`<span class="mi-digit">5</span>`;
      case "corner": return html`<span class="mi-corner"><i>1</i><i>5</i><i>8</i></span>`;
      case "centre": return html`<span class="mi-centre">158</span>`;
      default: return html`<span class="mi-colour"></span>`;
    }
  }

  /**
   * A pad key follows the input mode, like in SudokuPad: a big digit for digits,
   * a small digit in the middle for centre notes, and a small digit in the corner
   * of the key that matches its place in the pad (1 top-left ... 9 bottom-right) for corner notes.
   */
  private keyView(d: number, placed: number, round: Round) {
    const mode = this.entryMode;
    const col = (d - 1) % 3, row = Math.floor((d - 1) / 3);
    return html`<button type="button" class="sdk-btn sdk-key" data-digit=${d} data-style=${mode} ?disabled=${mode === "digit" && round.mode === "check" && placed >= 9}
            @click=${() => this.press(d)}>${mode === "corner"
              ? html`<span class="kl c${col} r${row}">${d}</span>`
              : mode === "centre" ? html`<span class="kl">${d}</span>` : html`${d}<small>${Math.max(0, 9 - placed)}</small>`}</button>`;
  }

  private controls(round: Round) {
    const counts = Array(10).fill(0);
    for (let c = 0; c < CELLS; c++) counts[round.value(c)]++;
    const colour = this.entryMode === "colour";
    const anyHint = this.hints.wrong || this.hints.notes;
    return html`
      <div class="sdk-controls">
        <button type="button" class="sdk-btn sdk-undo" aria-label="Undo" title="Undo (Ctrl+Z)" ?disabled=${!this.undo.canUndo} @click=${() => this.doUndo()}><i class="bi bi-arrow-counterclockwise"></i></button>
        <button type="button" class="sdk-btn sdk-redo" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" ?disabled=${!this.undo.canRedo} @click=${() => this.doRedo()}><i class="bi bi-arrow-clockwise"></i></button>
        <button type="button" class="sdk-btn sdk-hints ${anyHint ? "active" : ""}" id="sudokuHints" aria-label="Hints" aria-pressed=${anyHint} title="Hints on/off"
                @click=${() => this.setHints(anyHint ? { wrong: false, notes: false } : { wrong: round.mode === "free", notes: true })}><i class="bi bi-lightbulb${anyHint ? "-fill" : ""}"></i></button>
        <button type="button" class="sdk-btn sdk-menu-btn" id="sudokuMenu" aria-label="Menu" title="Menu" @click=${() => this.openMenu()}><i class="bi bi-list"></i></button>
        <div class="sdk-pad">
          ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => colour
            ? html`<button type="button" class="sdk-btn sdk-swatch" data-colour=${d - 1} aria-label=${`Colour ${d}`} style="--swatch: ${PAINT[d - 1]}"
                           @click=${() => this.press(d)}><span class=${this.selection.length && this.selection.every(c => this.marks.get(c)?.colours.has(d - 1)) ? "on" : ""}></span></button>`
            : this.keyView(d, counts[d], round))}
        </div>
        <button type="button" class="sdk-btn sdk-erase" id="sudokuErase" aria-label="Erase" title="Erase (Delete)" @click=${() => this.erase()}><i class="bi bi-backspace"></i></button>
        ${MODES.map(mode => html`
          <button type="button" class="sdk-btn sdk-mode ${this.entryMode === mode ? "active" : ""}" data-mode=${mode} aria-label=${MODE_LABEL[mode]} aria-pressed=${this.entryMode === mode}
                  title=${MODE_LABEL[mode]} @click=${() => (this.entryMode = mode)}>${this.modeIcon(mode)}</button>`)}
      </div>`;
  }

  private menuDialog(round: Round) {
    const scores = new Map(round.scores().map(s => [s.clientId, s]));
    const rows = [...this.sudoku.players.values()]
      .filter(p => this.sudoku.isOnline(p.clientId) || scores.has(p.clientId))
      .map(p => ({ p, s: scores.get(p.clientId) }))
      .sort((a, b) => (b.s?.points ?? 0) - (a.s?.points ?? 0));
    return html`
      <dialog class="sdk-menu" @close=${() => (this.menuOpen = false)} @click=${(e: MouseEvent) => e.target === e.currentTarget && this.menu?.close()}>
        <div class="sdk-menu-body">
          <div class="d-flex align-items-center gap-2 mb-3">
            <h2 class="h5 mb-0">Room <strong id="sudokuRoomCode">${this.roomCode}</strong></h2>
            <button class="btn btn-sm btn-outline-primary ms-auto" @click=${() => this.copyInvite()}>
              <i class="bi ${this.inviteCopied ? "bi-check2" : "bi-link-45deg"}"></i> ${this.inviteCopied ? "Link copied" : "Copy invite link"}
            </button>
            <button class="btn btn-sm btn-outline-secondary" aria-label="Close" @click=${() => this.menu?.close()}><i class="bi bi-x-lg"></i></button>
          </div>

          <h3 class="h6">Scores <small class="text-muted">(${RULE_LABEL[round.mode]}, ${round.difficulty})</small></h3>
          <ul class="list-group mb-3">
            ${rows.map(({ p, s }) => html`
              <li class="list-group-item d-flex align-items-center gap-2 py-1 ${this.sudoku.isOnline(p.clientId) ? "" : "text-muted"}">
                <span class="sdk-dot" style="background: ${this.color(p.clientId)}"></span>
                <span class="flex-grow-1 text-truncate">${p.name}${p.clientId === this.sudoku.clientId ? " (you)" : ""}</span>
                <small class="text-muted">${s?.correct ?? 0} ✓${round.mode === "check" ? html` · ${s?.mistakes ?? 0} ✗` : nothing}</small>
                <strong>${s?.points ?? 0}</strong>
              </li>`)}
          </ul>

          <h3 class="h6">Hints <small class="text-muted">(only for you)</small></h3>
          <div class="form-check">
            <input class="form-check-input" type="checkbox" id="hintWrong" .checked=${this.hints.wrong} ?disabled=${round.mode !== "free"}
                   @change=${(e: Event) => this.setHints({ ...this.hints, wrong: (e.target as HTMLInputElement).checked })}>
            <label class="form-check-label" for="hintWrong">Mark digits in the wrong place ${round.mode !== "free" ? html`<small class="text-muted">(Free entry only; Instant check refuses them)</small>` : nothing}</label>
          </div>
          <div class="form-check mb-3">
            <input class="form-check-input" type="checkbox" id="hintNotes" .checked=${this.hints.notes}
                   @change=${(e: Event) => this.setHints({ ...this.hints, notes: (e.target as HTMLInputElement).checked })}>
            <label class="form-check-label" for="hintNotes">Mark notes that clash with placed digits</label>
          </div>

          <h3 class="h6">New puzzle for everyone</h3>
          <div class="row g-2 mb-1">
            <div class="col-6">
              <label class="form-label small mb-0" for="sudokuDifficulty">Difficulty</label>
              <select class="form-select form-select-sm" id="sudokuDifficulty" .value=${this.difficulty}
                      @change=${(e: Event) => (this.difficulty = (e.target as HTMLSelectElement).value as Difficulty)}>
                ${DIFFICULTIES.map(d => html`<option value=${d} ?selected=${d === this.difficulty}>${d[0].toUpperCase() + d.slice(1)}</option>`)}
              </select>
            </div>
            <div class="col-6">
              <label class="form-label small mb-0" for="sudokuRules">Rules</label>
              <select class="form-select form-select-sm" id="sudokuRules" .value=${this.ruleMode}
                      @change=${(e: Event) => (this.ruleMode = (e.target as HTMLSelectElement).value as RuleMode)}>
                ${RULE_MODES.map(r => html`<option value=${r} ?selected=${r === this.ruleMode}>${RULE_LABEL[r]}</option>`)}
              </select>
            </div>
          </div>
          <p class="form-text mt-0">
            ${this.ruleMode === "check"
              ? "Instant check: a correct digit is yours (+10) and locked; a wrong digit is refused (−5)."
              : "Free entry: any digit stays until changed; correct digits lock. +10 per correct digit, no penalty. Use the hints to find mistakes."}
          </p>
          <button class="btn btn-outline-danger w-100 mb-3" id="sudokuNew" @click=${() => this.newPuzzle(round)}>New puzzle for all</button>

          <div class="d-flex gap-2">
            <button class="btn btn-outline-secondary flex-grow-1" @click=${() => this.exitRoom()}>Leave room</button>
            <a href="/" class="btn btn-outline-secondary flex-grow-1">Back to home</a>
          </div>
          <p class="form-text mb-0">Keys: 1–9 (Shift: corner note, Alt: centre note), arrows, Space: next mode, Delete, Ctrl+Z / Ctrl+Shift+Z.</p>
        </div>
      </dialog>`;
  }

  private winner(round: Round) {
    const scores = round.scores().sort((a, b) => b.points - a.points);
    const top = scores.filter(s => s.points === scores[0]?.points);
    const names = top.map(s => this.sudoku.players.get(s.clientId)?.name ?? "Player").join(" & ");
    return html`<div class="sdk-solved" role="status">Puzzle solved! ${names ? html`Winner: <strong>${names}</strong> (${top[0].points})` : nothing}
      <button class="btn btn-sm btn-light ms-2" @click=${() => this.openMenu()}>New puzzle</button></div>`;
  }

  render() {
    if (!this.joined) return this.lobby();
    const round = this.sudoku.round;
    const online = [...this.sudoku.players.keys()].filter(id => this.sudoku.isOnline(id)).length;
    return html`
      <div class="sdk-app" @pointerdown=${this.onBackgroundDown}>
        <header class="sdk-head">
          <h1>Sudoku</h1>
          <span class="sdk-room" title="Room code">${this.roomCode}</span>
          <button type="button" class="sdk-multi ${this.multi ? "active" : ""}" id="sudokuMulti" aria-pressed=${this.multi} title="Select several cells: tap to add or remove (or drag, or Ctrl/Shift-click)"
                  @click=${() => (this.multi = !this.multi)}><i class="bi bi-ui-checks-grid"></i> Multi</button>
          <span class="badge rounded-pill text-bg-${signalr().connected ? "success" : "warning"}">
            ${signalr().connected ? `${online} ${online === 1 ? "player" : "players"} online` : "Connecting…"}
          </span>
          ${round ? this.strip(round) : nothing}
        </header>
        ${!round ? html`<p class="text-muted p-3">Looking for players in room <strong>${this.roomCode}</strong>…</p>` : html`
          <main class="sdk-stage">
            ${round.isComplete() ? this.winner(round) : nothing}
            <div class="sdk-board" role="grid" aria-label="Sudoku board" data-round=${round.key} data-rules=${round.mode}
                 @pointerdown=${this.onPointerDown} @pointermove=${this.onPointerMove} @pointerup=${this.onPointerUp} @pointercancel=${this.onPointerUp}>
              ${Array.from({ length: CELLS }, (_, cell) => this.cellView(round, cell))}
            </div>
          </main>
          ${this.controls(round)}
          ${this.menuDialog(round)}`}
      </div>`;
  }
}
