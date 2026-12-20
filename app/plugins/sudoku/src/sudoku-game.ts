import { html, nothing, type TemplateResult } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { PageElement } from "@/engine/element";
import { profile } from "@/engine/profile";
import { signalr } from "@/engine/signalr";
import { readJson, writeJson } from "@/engine/storage";
import { cornerSlot, DIFFICULTIES, RULE_MODES, SIZES, type Difficulty, type Round, type RuleMode, type Size } from "./sudoku.logic";
import { formatTime, rankRace, raceScore, RACE_PENALTY_MS, SERIES_LENGTHS, START_MODES, type SeriesLength, type Setup, type StartMode } from "./sudoku.series";
import { clearSession, loadSession, saveSession, type MarkRecord, type SavedMarks, type SavedSession } from "./sudoku.session";
import { LobbyService, SudokuService, type FillFeedback, type LobbyGame } from "./sudoku.service";
import { hiscoreCategories, loadHiscores, topHiscores, type Hiscore } from "./sudoku.hiscores";
import { UndoStack, type UndoAction } from "./sudoku.undo";
import "./sudoku.css";

// One color per player, assigned by join order (the same on every screen).
const PLAYER_COLORS = ["#0d6efd", "#d63384", "#198754", "#fd7e14", "#6f42c1", "#0aa2c0", "#dc3545", "#8d6e63"];
/** The coloring palette, the colors of SudokuPad: digits 1-9 pick these in color mode (red, orange, yellow / lime, teal, cyan / purple, pink, tan). */
export const PAINT = ["#e53945", "#f39a34", "#ffd167", "#a1ff73", "#06d7a0", "#46c1e2", "#8f77ff", "#fd71a0", "#d5bdb9"];
const FEEDBACK_MS = 700;
const HINTS_KEY = "sudokuHints";

type InputMode = "digit" | "corner" | "centre" | "colour";
const MODES: InputMode[] = ["digit", "corner", "centre", "colour"];
const MODE_LABEL: Record<InputMode, string> = { digit: "Digit", corner: "Corner notes", centre: "Centre notes", colour: "Colour" };
const RULE_LABEL: Record<RuleMode, string> = { check: "Instant check", free: "Free entry" };
const START_LABEL: Record<StartMode, string> = { free: "Join anytime", together: "Start together" };
const seriesLabel = (total: number) => (total === 1 ? "1 puzzle" : `Series of ${total}`);
const PLAY_LABEL = { shared: "Shared board", race: "Race" } as const;
const sizeLabel = (size: number) => `${size}×${size}`;
const titleCase = (s: string) => s[0].toUpperCase() + s.slice(1);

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
  /** Take the notes of a digit away from its row, column and box as soon as the digit is placed. */
  clean: boolean;
}

const sorted = (set: Set<number>) => [...set].sort((a, b) => a - b);
const digitFromKey = (event: KeyboardEvent): number => {
  const m = /^(?:Digit|Numpad)([1-9])$/.exec(event.code);
  return m ? Number(m[1]) : 0;
};

/** Where the first wedge starts, in degrees counter-clockwise from "right" (as measured on SudokuPad). */
const WEDGES_START = 240;

/**
 * A cell background for one or more colors, as in SudokuPad: one color fills the
 * cell, several are equal pie wedges. The colors are taken in palette order,
 * counter-clockwise, and the first wedge always starts at 240 degrees (lower right,
 * counting counter-clockwise from the right): two colors split the cell at 60 and
 * 240, three at 0, 120 and 240, nine at 240 + 40k.
 */
export function paint(colours: Set<number>): string {
  const list = sorted(colours);
  if (list.length === 1) return PAINT[list[0]];
  const width = 360 / list.length;
  const wedges: { from: number; to: number; color: string }[] = [];
  list.forEach((index, i) => {
    // conic-gradient counts clockwise from the top: css = 90 - math angle.
    const from = (((90 - WEDGES_START - (i + 1) * width) % 360) + 360) % 360;
    const to = from + width;
    const color = PAINT[index];
    if (to <= 360.0001) wedges.push({ from, to: Math.min(to, 360), color });
    else wedges.push({ from, to: 360, color }, { from: 0, to: to - 360, color });
  });
  wedges.sort((a, b) => a.from - b.from);
  return `conic-gradient(${wedges.map(w => `${w.color} ${w.from}deg ${w.to}deg`).join(", ")})`;
}

// Multiplayer Sudoku: everyone in a room fills the same grid. Controls follow
// SudokuPad: digits, corner notes, centre notes and colors, plus undo/redo and
// optional hints. Notes and colors are private; digits are shared (see
// sudoku.logic.ts for the two rule modes).
@customElement("sudoku-game")
export class SudokuGame extends PageElement {
  private sudoku = new SudokuService();
  private lobby = new LobbyService();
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
  // The "create game" form in the lobby.
  @state() private size: Size = 9;
  @state() private start: StartMode = "free";
  @state() private seriesTotal: SeriesLength = 1;
  /** Race: everybody solves the same puzzle on their own board. */
  @state() private race = false;
  /** Bumped every second while a race is timed, so that the clock on the screen runs. */
  @state() private clock = 0;
  @state() private hints: Hints = { wrong: false, notes: false, clean: true, ...readJson<Partial<Hints>>(HINTS_KEY, {}) };
  @state() private menuOpen = false;
  /** The set-up form for a new game in this room. */
  @state() private newGameOpen = false;
  /** The new-game form: the points of the puzzles so far stop counting. */
  @state() private zeroScores = false;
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
    this.watch(this.lobby.games);
    this.lobby.start();
    this.track(() => this.lobby.stop());
    this.watch(signalr().state);
    this.track(this.sudoku.version.subscribe(() => this.save()));
    this.track(this.sudoku.roundChanged.on(() => {
      this.marks.clear();
      this.undo.clear();
      this.selection = [];
      this.newGameOpen = false;
      const round = this.sudoku.round;
      if (round) {
        this.difficulty = round.difficulty;
        this.ruleMode = round.mode;
      }
    }));
    this.track(this.sudoku.feedback.on(feedback => {
      // Another player's digit: your notes of that digit in its row, column and box go (not undoable).
      const placed = this.sudoku.round?.value(feedback.cell) ?? 0;
      if (!feedback.mine && placed && this.hints.clean) this.cleanNotes(feedback.cell, placed);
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
    const ticker = window.setInterval(() => this.sudoku.isRace && this.sudoku.status === "playing" && (this.clock += 1), 1000);
    this.track(() => window.clearInterval(ticker));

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

  private setup(): Setup {
    // A race is one puzzle with instant check: that is what the mistakes are counted on.
    return this.race
      ? { size: this.size, start: this.start, seriesTotal: 1, difficulty: this.difficulty, mode: "check", race: true }
      : { size: this.size, start: this.start, seriesTotal: this.seriesTotal, difficulty: this.difficulty, mode: this.ruleMode };
  }

  /** Starts a game in the room we joined when nobody was there. */
  private startHere() {
    this.sudoku.startHere(this.setup());
    this.marks.clear();
    this.undo.clear();
  }

  /** Creates a game from the lobby form and enters it. */
  private createGame() {
    const name = this.name.trim();
    if (!name) return;
    const setup = this.setup();
    profile.setActive(name);
    this.recent = profile.recent();
    this.joined = true;
    this.roomCode = this.sudoku.create(name, setup);
    this.marks.clear();
    this.setRoomInUrl(this.roomCode);
  }

  private joinListed(game: LobbyGame) {
    this.roomCode = game.code;
    this.join();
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
    saveSession({ ...session, marks: this.serializeMarks(this.sudoku.round?.key ?? ""), savedAt: Date.now() });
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

  /** Removes the notes of `digit` from the row, column and box of `cell`; returns the undo actions. */
  private cleanNotes(cell: number, digit: number): (UndoAction | undefined)[] {
    const geo = this.sudoku.round?.geo;
    if (!geo) return [];
    return geo.peers[cell]
      .filter(p => this.marks.get(p)?.corner.has(digit) || this.marks.get(p)?.centre.has(digit))
      .map(p => this.editMarks(p, m => { m.corner.delete(digit); m.centre.delete(digit); }));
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
      this.record(this.targets(c => !round.isLocked(c)).flatMap(c => {
        const action = this.placeDigit(c, digit);
        // Placed (even a wrong digit in free entry): its notes disappear around it, in the same undo step.
        return round.value(c) === digit && this.hints.clean ? [action, ...this.cleanNotes(c, digit)] : [action];
      }));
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
    const size = this.sudoku.round?.size ?? 9;
    const pressed = digitFromKey(event);
    const digit = pressed <= (this.entryMode === "colour" ? PAINT.length : size) ? pressed : 0;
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
      const geo = this.sudoku.round?.geo;
      if (!geo) return;
      const middle = Math.floor(geo.cells / 2);
      const from = this.selected < 0 ? middle : this.selected;
      const row = geo.rowOf(from), col = geo.colOf(from), last = geo.size - 1;
      const next = key === "ArrowUp" ? Math.max(0, row - 1) * geo.size + col
        : key === "ArrowDown" ? Math.min(last, row + 1) * geo.size + col
        : key === "ArrowLeft" ? row * geo.size + Math.max(0, col - 1)
        : row * geo.size + Math.min(last, col + 1);
      this.select(this.selected < 0 ? middle : next, event.shiftKey && this.selected >= 0 ? "add" : "replace");
    } else {
      return;
    }
    event.preventDefault();
  };

  private openMenu() {
    this.menuOpen = true;
    this.menu?.showModal();
  }

  // A new game replaces the current one for everyone in the room: the set-up form first, like in the lobby.
  private openNewGame() {
    const spec = this.sudoku.spec;
    if (!spec) return;
    this.size = spec.size;
    this.start = spec.start;
    this.seriesTotal = spec.seriesTotal;
    this.difficulty = spec.difficulty;
    this.ruleMode = spec.mode;
    this.race = spec.race === true;
    this.menu?.close();
    this.zeroScores = false;
    this.newGameOpen = true;
  }

  private resetScores() {
    if (!confirm("Set the scores of everybody in the room to zero?")) return;
    this.sudoku.resetScores();
  }

  /** The set-up of the game in play: "Start puzzle" after a solved puzzle plays another with the same settings. */
  private specSetup(): Setup {
    const spec = this.sudoku.spec!;
    return { size: spec.size, start: spec.start, seriesTotal: spec.seriesTotal, difficulty: spec.difficulty, mode: spec.mode, race: spec.race };
  }

  private startAgain() {
    // A new race puzzle replaces the one the others are still busy with.
    const round = this.sudoku.round;
    if (round && this.sudoku.isRace) {
      const racing = this.sudoku.racersBusy();
      if (racing.length && !confirm(`${racing.join(" and ")} ${racing.length === 1 ? "is" : "are"} still solving this puzzle. Start a new one for everybody?`)) return;
    }
    this.sudoku.newGame(this.specSetup());
  }

  private startNewGame() {
    const round = this.sudoku.round;
    if (round && !round.isComplete() && !confirm("Replace the current game for everyone in the room?")) return;
    this.newGameOpen = false;
    this.sudoku.newGame(this.setup(), this.zeroScores);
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
    const geo = round.geo;
    const row = geo.rowOf(cell), col = geo.colOf(cell);
    const others = [...this.sudoku.cursors].filter(([id, at]) => at === cell && id !== this.sudoku.clientId);
    const m = this.marks.get(cell);
    const wrong = this.hints.wrong && round.mode === "free" && round.isWrong(cell);
    const classes = [
      "sdk-cell",
      round.isGiven(cell) ? "given" : owner ? "claimed" : "empty",
      this.selection.includes(cell) ? "selected" : primary >= 0 && geo.sees(cell, primary) ? "peer" : "",
      value && value === selectedValue ? "same" : "",
      col === geo.size - 1 ? "last-col" : col % geo.boxCols === geo.boxCols - 1 ? "box-right" : "",
      row === geo.size - 1 ? "last-row" : row % geo.boxRows === geo.boxRows - 1 ? "box-bottom" : "",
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

  /** One button group of the create-game form. */
  private choice<T extends string | number>(label: string, options: readonly T[], value: T, text: (v: T) => string, set: (v: T) => void, id: string) {
    return html`
      <div class="mb-2">
        <div class="form-label small mb-1">${label}</div>
        <div class="btn-group w-100" role="group" aria-label=${label} id=${id}>
          ${options.map(o => html`<button type="button" class="btn btn-sm ${o === value ? "btn-primary" : "btn-outline-primary"}" data-value=${o} aria-pressed=${o === value}
                                          @click=${() => set(o)}>${text(o)}</button>`)}
        </div>
      </div>`;
  }

  private gameRow(game: LobbyGame) {
    const state = game.phase === "countdown" ? "starting…" : game.phase === "waiting" ? "waiting for players" : game.seriesTotal > 1 ? `puzzle ${game.seriesIndex} of ${game.seriesTotal}` : "playing";
    return html`
      <li class="list-group-item d-flex align-items-center gap-2 sdk-game" data-code=${game.code}>
        <div class="flex-grow-1 min-w-0">
          <div class="fw-semibold text-truncate">${game.host}'s game <small class="text-muted">${game.code}</small></div>
          <div class="small text-muted">
            ${game.race ? "Race · " : ""}${sizeLabel(game.size)} · ${game.race ? "" : `${seriesLabel(game.seriesTotal)} · `}${START_LABEL[game.start as StartMode]} · ${titleCase(game.difficulty)}${game.race ? "" : ` · ${RULE_LABEL[game.mode as RuleMode]}`}
            · ${game.players} ${game.players === 1 ? "player" : "players"} · ${state}
          </div>
        </div>
        <button type="button" class="btn btn-sm btn-primary sdk-join" ?disabled=${!game.open || !this.name.trim()} title=${game.open ? "" : "Already started"}
                @click=${() => this.joinListed(game)}>${game.open ? "Join" : "Started"}</button>
      </li>`;
  }

  /** The game set-up form (grid, start, puzzles, difficulty, rules), shared by the lobby and an empty room. */
  private setupForm(prefix = "sudoku") {
    return html`
                ${this.choice("Game", ["shared", "race"] as const, this.race ? "race" : "shared", v => PLAY_LABEL[v], v => (this.race = v === "race"), `${prefix}Play`)}
                <p class="form-text mt-0">${this.race
                  ? `Everybody solves the same puzzle on their own board. Your time counts, plus ${RACE_PENALTY_MS / 1000} seconds for every mistake. Compare your times with the others afterwards.`
                  : "Everybody fills in the same board; points for every digit."}</p>
                ${this.choice("Grid", SIZES, this.size, sizeLabel, v => (this.size = v), `${prefix}Size`)}
                ${this.choice("Start", START_MODES, this.start, v => START_LABEL[v], v => (this.start = v), `${prefix}Start`)}
                <p class="form-text mt-0">${this.start === "together"
                  ? "Everybody who joins taps Ready; when all are ready a 5 second countdown starts the game for all of them. Nobody can join once it has started."
                  : "The first puzzle starts at once and others can join at any time."}</p>
                ${this.race ? nothing : html`
                ${this.choice("Puzzles", SERIES_LENGTHS, this.seriesTotal, seriesLabel, v => (this.seriesTotal = v), `${prefix}Series`)}
                <p class="form-text mt-0">${this.seriesTotal === 1 ? "One puzzle; the best score wins." : "Five puzzles one after another (5 seconds in between); points add up and the best total wins."}</p>`}
                <div class="row g-2 mb-2">
                  <div class="col-6">
                    <label class="form-label small mb-0" for=${`${prefix}Difficulty`}>Difficulty</label>
                    <select class="form-select form-select-sm" id=${`${prefix}Difficulty`} .value=${this.difficulty}
                            @change=${(e: Event) => (this.difficulty = (e.target as HTMLSelectElement).value as Difficulty)}>
                      ${DIFFICULTIES.map(d => html`<option value=${d} ?selected=${d === this.difficulty}>${titleCase(d)}</option>`)}
                    </select>
                  </div>
                  <div class="col-6" ?hidden=${this.race}>
                    <label class="form-label small mb-0" for=${`${prefix}Rules`}>Rules</label>
                    <select class="form-select form-select-sm" id=${`${prefix}Rules`} .value=${this.ruleMode}
                            @change=${(e: Event) => (this.ruleMode = (e.target as HTMLSelectElement).value as RuleMode)}>
                      ${RULE_MODES.map(r => html`<option value=${r} ?selected=${r === this.ruleMode}>${RULE_LABEL[r]}</option>`)}
                    </select>
                  </div>
                </div>
                <p class="form-text mt-0" ?hidden=${this.race}>${this.ruleMode === "check"
                  ? "Instant check: a correct digit is yours (+10) and locked; a wrong digit is refused (−5)."
                  : "Free entry: any digit stays until changed; correct digits lock. +10 per correct digit, no penalty."}</p>
    `;
  }

  private lobbyView() {
    const games = this.lobby.games.value;
    const named = !!this.name.trim();
    return html`
      <div class="container py-4 sdk-lobby">
        <div class="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-2">
          <h1 class="mb-0">Multiplayer Sudoku</h1>
          <a href="/" class="btn btn-outline-secondary btn-sm">Back to home</a>
        </div>
        <div class="row g-4">
          <div class="col-lg-6">
            <div class="card mb-3">
              <div class="card-body">
                <label for="sudokuName" class="form-label">Your name</label>
                <input id="sudokuName" class="form-control mb-1" .value=${this.name} placeholder="Name" maxlength="20" autofocus
                       @input=${(e: InputEvent) => (this.name = (e.target as HTMLInputElement).value)}
                       @keyup=${(e: KeyboardEvent) => e.key === "Enter" && this.roomCode && this.join()}>
                ${this.recent.length ? html`
                  <div class="d-flex flex-wrap gap-1">
                    ${this.recent.map(p => html`<button type="button" class="btn btn-sm btn-outline-secondary" @click=${() => (this.name = p)}>${p}</button>`)}
                  </div>` : nothing}
              </div>
            </div>

            <h2 class="h5">Open games</h2>
            ${games.length ? html`<ul class="list-group mb-3" id="sudokuGames">${games.map(g => this.gameRow(g))}</ul>`
              : html`<p class="text-muted" id="sudokuNoGames">No open games right now. Create one, or join a friend with their room code.</p>`}

            <div class="card">
              <div class="card-body">
                <label for="sudokuRoom" class="form-label">Join with a room code</label>
                <div class="input-group">
                  <input id="sudokuRoom" class="form-control text-uppercase" .value=${this.roomCode} maxlength="8"
                         @input=${(e: InputEvent) => (this.roomCode = (e.target as HTMLInputElement).value.toUpperCase())}
                         @keyup=${(e: KeyboardEvent) => e.key === "Enter" && this.join()}>
                  <button class="btn btn-outline-primary" id="sudokuJoin" ?disabled=${!named} @click=${() => this.join()}>Join with code</button>
                </div>
              </div>
            </div>
            ${this.hiscoresCard()}
          </div>

          <div class="col-lg-6">
            <div class="card">
              <div class="card-body">
                ${this.setupForm()}
                <button class="btn btn-primary w-100" id="sudokuCreate" ?disabled=${!named} @click=${() => this.createGame()}>Create game</button>
                ${named ? nothing : html`<div class="form-text">Enter your name first.</div>`}
              </div>
            </div>
          </div>
        </div>
      </div>`;
  }

  private strip(round: Round) {
    if (this.sudoku.isRace) return this.raceStrip(round);
    const totals = this.sudoku.standings();
    const rows = [...this.sudoku.players.values()]
      .filter(p => this.sudoku.isOnline(p.clientId) || totals.has(p.clientId))
      .map(p => ({ player: p, points: totals.get(p.clientId) ?? 0 }))
      .sort((a, b) => b.points - a.points || a.player.joinedAt - b.player.joinedAt);
    return html`
      <ul class="sdk-strip">
        ${rows.map(({ player, points }) => html`
          <li class=${this.sudoku.isOnline(player.clientId) ? "" : "offline"} data-player=${player.name}>
            <span class="sdk-dot" style="background: ${this.color(player.clientId)}"></span>
            <span class="sdk-name">${player.name}${player.clientId === this.sudoku.clientId ? " (you)" : ""}</span>
            <b class="sdk-points">${points}</b>
          </li>`)}
      </ul>`;
  }

  /** Race: every player with their time once finished, and ours running. */
  private raceStrip(round: Round) {
    const done = this.sudoku.race[round.n] ?? {};
    const ranked = rankRace(done);
    const rows = [...this.sudoku.players.values()]
      .filter(p => this.sudoku.isOnline(p.clientId) || done[p.clientId])
      .map(p => ({ player: p, rank: ranked.findIndex(r => r.clientId === p.clientId), entry: done[p.clientId] }))
      .sort((a, b) => (a.rank < 0 ? 1e9 : a.rank) - (b.rank < 0 ? 1e9 : b.rank) || a.player.joinedAt - b.player.joinedAt);
    const mine = round.scores().find(s => s.clientId === this.sudoku.clientId)?.mistakes ?? 0;
    return html`
      <ul class="sdk-strip" data-race>
        ${rows.map(({ player, entry }) => {
          const me = player.clientId === this.sudoku.clientId;
          return html`
          <li class=${this.sudoku.isOnline(player.clientId) ? "" : "offline"} data-player=${player.name}>
            <span class="sdk-dot" style="background: ${this.color(player.clientId)}"></span>
            <span class="sdk-name">${player.name}${me ? " (you)" : ""}</span>
            <b class="sdk-points" title=${entry ? `${entry.mistakes} mistakes` : ""}>${entry ? formatTime(raceScore(entry)) : me ? html`${formatTime(this.sudoku.elapsedMs())}${mine ? html` <small class="text-danger">✗${mine}</small>` : nothing}` : html`<i class="bi bi-hourglass-split"></i>`}</b>
          </li>`;
        })}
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
    const col = (d - 1) % 3, rows = Math.ceil(round.size / 3), row = Math.floor((d - 1) / 3);
    const place = row === 0 ? 0 : row === rows - 1 ? 2 : 1;
    return html`<button type="button" class="sdk-btn sdk-key" data-digit=${d} data-style=${mode} ?disabled=${mode === "digit" && round.mode === "check" && placed >= round.size}
            @click=${() => this.press(d)}>${mode === "corner"
              ? html`<span class="kl c${col} r${place}">${d}</span>`
              : mode === "centre" ? html`<span class="kl">${d}</span>` : html`${d}<small>${Math.max(0, round.size - placed)}</small>`}</button>`;
  }

  private controls(round: Round) {
    const counts = Array(10).fill(0);
    for (let c = 0; c < round.cells; c++) counts[round.value(c)]++;
    const colour = this.entryMode === "colour";
    // Color mode always offers the nine colors, whatever the size of the grid.
    const digits = Array.from({ length: colour ? PAINT.length : round.size }, (_, i) => i + 1);
    const anyHint = this.hints.wrong || this.hints.notes;
    return html`
      <div class="sdk-controls">
        <button type="button" class="sdk-btn sdk-undo" aria-label="Undo" title="Undo (Ctrl+Z)" ?disabled=${!this.undo.canUndo} @click=${() => this.doUndo()}><i class="bi bi-arrow-counterclockwise"></i></button>
        <button type="button" class="sdk-btn sdk-redo" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" ?disabled=${!this.undo.canRedo} @click=${() => this.doRedo()}><i class="bi bi-arrow-clockwise"></i></button>
        <button type="button" class="sdk-btn sdk-hints ${anyHint ? "active" : ""}" id="sudokuHints" aria-label="Hints" aria-pressed=${anyHint} title="Hints on/off"
                @click=${() => this.setHints(anyHint ? { ...this.hints, wrong: false, notes: false } : { ...this.hints, wrong: round.mode === "free", notes: true })}><i class="bi bi-lightbulb${anyHint ? "-fill" : ""}"></i></button>
        <button type="button" class="sdk-btn sdk-menu-btn" id="sudokuMenu" aria-label="Menu" title="Menu" @click=${() => this.openMenu()}><i class="bi bi-list"></i></button>
        <div class="sdk-pad" style="--pad-rows: ${Math.ceil(digits.length / 3)}">
          ${digits.map(d => colour
            ? html`<button type="button" class="sdk-btn sdk-swatch" data-colour=${d - 1} aria-label=${`Colour ${d}`} style="--swatch: ${PAINT[d - 1]}"
                           @click=${() => this.press(d)}><span class="sw ${this.selection.length && this.selection.every(c => this.marks.get(c)?.colours.has(d - 1)) ? "on" : ""}"></span></button>`
            : this.keyView(d, counts[d], round))}
        </div>
        <button type="button" class="sdk-btn sdk-erase" id="sudokuErase" aria-label="Erase" title="Erase (Delete)" @click=${() => this.erase()}><i class="bi bi-backspace"></i></button>
        ${MODES.map(mode => html`
          <button type="button" class="sdk-btn sdk-mode ${this.entryMode === mode ? "active" : ""}" data-mode=${mode} aria-label=${MODE_LABEL[mode]} aria-pressed=${this.entryMode === mode}
                  title=${MODE_LABEL[mode]} @click=${() => (this.entryMode = mode)}>${this.modeIcon(mode)}</button>`)}
      </div>`;
  }

  private menuDialog(round: Round) {
    const spec = this.sudoku.spec!;
    const totals = this.sudoku.standings();
    const scores = new Map(round.scores().map(s => [s.clientId, s]));
    const rows = [...this.sudoku.players.values()]
      .filter(p => this.sudoku.isOnline(p.clientId) || totals.has(p.clientId))
      .map(p => ({ p, s: scores.get(p.clientId), total: totals.get(p.clientId) ?? 0 }))
      .sort((a, b) => b.total - a.total);
    const series = spec.seriesTotal > 1;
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
          <p class="small text-muted mb-2" id="sudokuSummary">
            ${spec.race ? "Race · " : ""}${sizeLabel(spec.size)}${spec.race ? "" : ` · ${seriesLabel(spec.seriesTotal)}${series ? ` (puzzle ${spec.seriesIndex})` : ""}`} · ${START_LABEL[spec.start]} · ${titleCase(spec.difficulty)}${spec.race ? "" : ` · ${RULE_LABEL[spec.mode]}`}
          </p>

          ${spec.race ? html`
          <h3 class="h6">This puzzle</h3>
          <ol class="sdk-hiscores mb-3" id="sudokuRaceScores">
            ${this.raceRows(round).map(({ p, rank, entry, score }) => html`
              <li class=${p.clientId === this.sudoku.clientId ? "mine" : ""}>
                <span class="sdk-rank">${rank || "…"}</span><span class="sdk-name">${p.name}</span>
                ${entry ? html`<small class="text-muted">${formatTime(entry.ms)}${entry.mistakes ? ` + ${entry.mistakes} ✗` : ""}</small><b>${formatTime(score)}</b>` : html`<small class="text-muted">still playing</small>`}
              </li>`)}
          </ol>
          <h3 class="h6">Hiscores <small class="text-muted">${sizeLabel(spec.size)} · ${titleCase(spec.difficulty)}</small></h3>
          <div class="mb-3" id="sudokuHiscores">${this.hiscoreList(spec.size, spec.difficulty)}</div>` : html`
          <h3 class="h6">${series ? "Series scores" : "Scores"}</h3>
          <p class="small text-muted mb-1">The bold number is the total over all puzzles in this room; the small figures belong to this puzzle.</p>
          <ul class="list-group mb-3">
            ${rows.map(({ p, s, total }) => html`
              <li class="list-group-item d-flex align-items-center gap-2 py-1 ${this.sudoku.isOnline(p.clientId) ? "" : "text-muted"}">
                <span class="sdk-dot" style="background: ${this.color(p.clientId)}"></span>
                <span class="flex-grow-1 text-truncate">${p.name}${p.clientId === this.sudoku.clientId ? " (you)" : ""}</span>
                <small class="text-muted">${s?.correct ?? 0} ✓${round.mode === "check" ? html` · ${s?.mistakes ?? 0} ✗` : nothing} · ${s?.points ?? 0} pts</small>
                <strong>${total}</strong>
              </li>`)}
          </ul>
          <button type="button" class="btn btn-sm btn-outline-secondary mb-3" id="sudokuResetScores" @click=${() => this.resetScores()}><i class="bi bi-arrow-counterclockwise"></i> Reset scores</button>`}

          <h3 class="h6">Hints and notes <small class="text-muted">(only for you)</small></h3>
          <div class="form-check">
            <input class="form-check-input" type="checkbox" id="hintWrong" .checked=${this.hints.wrong} ?disabled=${round.mode !== "free"}
                   @change=${(e: Event) => this.setHints({ ...this.hints, wrong: (e.target as HTMLInputElement).checked })}>
            <label class="form-check-label" for="hintWrong">Mark digits in the wrong place ${round.mode !== "free" ? html`<small class="text-muted">(Free entry only; Instant check refuses them)</small>` : nothing}</label>
          </div>
          <div class="form-check">
            <input class="form-check-input" type="checkbox" id="hintNotes" .checked=${this.hints.notes}
                   @change=${(e: Event) => this.setHints({ ...this.hints, notes: (e.target as HTMLInputElement).checked })}>
            <label class="form-check-label" for="hintNotes">Mark notes that clash with placed digits</label>
          </div>
          <div class="form-check mb-3">
            <input class="form-check-input" type="checkbox" id="cleanNotes" .checked=${this.hints.clean}
                   @change=${(e: Event) => this.setHints({ ...this.hints, clean: (e.target as HTMLInputElement).checked })}>
            <label class="form-check-label" for="cleanNotes">Remove notes of a digit around it when it is placed</label>
          </div>

          <button class="btn btn-outline-danger w-100 mb-3" id="sudokuNew" @click=${() => this.openNewGame()}>New game…</button>

          <div class="d-flex gap-2">
            <button class="btn btn-outline-secondary flex-grow-1" id="sudokuLeave" aria-label="Leave room" title="Leave room" @click=${() => this.exitRoom()}><i class="bi bi-box-arrow-left"></i></button>
            <a href="/" class="btn btn-outline-secondary flex-grow-1" aria-label="Back to home" title="Back to home"><i class="bi bi-house"></i></a>
          </div>
          <p class="form-text mb-0">Keys: 1–${round.size} (Shift: corner note, Alt: centre note), arrows, Space: next mode, Delete, Ctrl+Z / Ctrl+Shift+Z.</p>
        </div>
      </dialog>`;
  }

  /** Seconds left of the countdown (or of the pause between two puzzles). */
  private get secondsLeft(): number {
    return this.sudoku.endsAt === undefined ? 0 : Math.max(0, Math.ceil((this.sudoku.endsAt - Date.now()) / 1000));
  }

  private bestOf(totals: Map<string, number>): { names: string; points: number } {
    const best = Math.max(0, ...totals.values());
    const names = [...totals].filter(([, p]) => p === best).map(([id]) => this.sudoku.players.get(id)?.name ?? "Player").join(" & ");
    return { names, points: best };
  }

  /** Over the board: a puzzle of a series is solved and the next one follows, or the game is over. */
  private banner() {
    const spec = this.sudoku.spec!;
    const status = this.sudoku.status;
    const round = this.sudoku.round!;
    if (spec.race) {
      const mine = this.sudoku.race[round.n]?.[this.sudoku.clientId];
      return html`<div class="sdk-solved" role="status" id="sudokuBanner">Puzzle solved!${mine ? html` Time <strong>${formatTime(mine.ms)}</strong>${mine.mistakes ? ` + ${mine.mistakes} × ${RACE_PENALTY_MS / 1000} s` : ""}` : nothing}</div>`;
    }
    // The winner of a single puzzle is decided on that puzzle; the winner of a series on the total of all its puzzles.
    const series = spec.seriesTotal > 1;
    const { names, points } = this.bestOf(series ? this.sudoku.standings() : new Map(round.scores().map(s => [s.clientId, s.points])));
    if (status === "between") {
      return html`<div class="sdk-solved" role="status" id="sudokuBanner">Puzzle ${spec.seriesIndex} of ${spec.seriesTotal} solved! Next puzzle in <strong>${this.secondsLeft}</strong>…</div>`;
    }
    if (series) {
      return html`<div class="sdk-solved" role="status" id="sudokuBanner">Series finished! ${names ? html`Winner: <strong>${names}</strong> (${points} in total)` : nothing}</div>`;
    }
    return html`<div class="sdk-solved" role="status" id="sudokuBanner">Puzzle solved! ${names ? html`Winner: <strong>${names}</strong> (${points})` : nothing}</div>`;
  }

  /** Before the first puzzle of a game that starts together: who is here, who is ready, and the countdown. */
  private waitingRoom(round: Round) {
    const spec = this.sudoku.spec!;
    const counting = this.sudoku.status === "countdown";
    const members = [...this.sudoku.players.values()].filter(p => this.sudoku.isOnline(p.clientId)).sort((a, b) => a.joinedAt - b.joinedAt);
    const me = this.sudoku.ready;
    return html`
      <main class="sdk-wait" id="sudokuWait">
        <h2 class="h4 mb-2">${counting ? "Get set!" : "Waiting for players"}</h2>
        <div class="sdk-chips">
          ${spec.race ? html`<span>Race</span>` : nothing}<span>${sizeLabel(spec.size)}</span>${spec.race ? nothing : html`<span>${seriesLabel(spec.seriesTotal)}</span>`}<span>${titleCase(spec.difficulty)}</span>${spec.race ? nothing : html`<span>${RULE_LABEL[spec.mode]}</span>`}
        </div>
        ${counting
          ? html`<div class="sdk-count" id="sudokuCountdown" role="timer" aria-live="polite">${this.secondsLeft}</div><p class="text-muted mb-2">The game starts for everybody now.</p>`
          : html`<p class="text-muted mb-2">The game starts 5 seconds after everyone has tapped Ready. Share the invite link to bring friends.</p>`}
        <ul class="list-group sdk-wait-players mb-3">
          ${members.map(p => {
            const ready = p.clientId === this.sudoku.clientId ? me : p.ready;
            return html`<li class="list-group-item d-flex align-items-center gap-2 py-2" data-player=${p.name} data-ready=${ready ? "yes" : "no"}>
              <span class="sdk-dot" style="background: ${this.color(p.clientId)}"></span>
              <span class="flex-grow-1 text-truncate">${p.name}${p.clientId === this.sudoku.clientId ? " (you)" : ""}</span>
              ${ready ? html`<span class="badge text-bg-success"><i class="bi bi-check2"></i> Ready</span>` : html`<span class="badge text-bg-secondary">Not ready</span>`}
            </li>`;
          })}
        </ul>
        <button class="btn btn-lg ${me ? "btn-outline-success" : "btn-success"} w-100 mb-2" id="sudokuReady" aria-pressed=${me} @click=${() => this.sudoku.setReady(!me)}>
          ${me ? "Not ready" : "I'm ready"}
        </button>
        <div class="d-flex gap-2">
          <button class="btn btn-outline-primary flex-grow-1" @click=${() => this.copyInvite()}><i class="bi ${this.inviteCopied ? "bi-check2" : "bi-link-45deg"}"></i> ${this.inviteCopied ? "Link copied" : "Invite link"}</button>
          <button class="btn btn-outline-secondary flex-grow-1" id="sudokuMenu" @click=${() => this.openMenu()}><i class="bi bi-list"></i> Menu</button>
        </div>
      </main>
      ${this.menuDialog(round)}`;
  }

  /** In place of the controls once the game is over: the room's scores, the settings for the next round, and Start. */
  private donePanel(round: Round) {
    const spec = this.sudoku.spec!;
    if (spec.race) return this.raceDonePanel(round);
    const totals = this.sudoku.standings();
    const mine = new Map(round.scores().map(s => [s.clientId, s.points]));
    const rows = [...this.sudoku.players.values()]
      .filter(p => this.sudoku.isOnline(p.clientId) || totals.has(p.clientId))
      .map(p => ({ p, total: totals.get(p.clientId) ?? 0, last: mine.get(p.clientId) ?? 0 }))
      .sort((a, b) => b.total - a.total || a.p.joinedAt - b.p.joinedAt);
    return html`
      <section class="sdk-done" id="sudokuDone" aria-label="Scores">
        <ul class="sdk-done-scores">
          ${rows.map(({ p, total, last }) => html`
            <li data-done-player=${p.name} class=${this.sudoku.isOnline(p.clientId) ? "" : "offline"}>
              <span class="sdk-dot" style="background: ${this.color(p.clientId)}"></span>
              <span class="sdk-name">${p.name}${p.clientId === this.sudoku.clientId ? " (you)" : ""}</span>
              <small class="text-muted">+${last}</small>
              <b class="sdk-total">${total}</b>
            </li>`)}
        </ul>
        <button type="button" class="sdk-reset" id="sudokuDoneReset" @click=${() => this.resetScores()}><i class="bi bi-arrow-counterclockwise"></i> Reset scores</button>
        <div class="sdk-done-actions">
          <button type="button" class="sdk-btn" id="sudokuMenu" aria-label="Menu" title="Menu" @click=${() => this.openMenu()}><i class="bi bi-list"></i></button>
          <button type="button" class="sdk-btn" id="sudokuSettings" aria-label="Settings for the next round" title="Settings for the next round" @click=${() => this.openNewGame()}><i class="bi bi-gear"></i></button>
          <button type="button" class="sdk-btn sdk-start" id="sudokuStartPuzzle" @click=${() => this.startAgain()}>${spec.seriesTotal > 1 ? "Start series" : "Start puzzle"}</button>
        </div>
      </section>`;
  }

  /** Race: this puzzle's finished players best first, then the players still busy. */
  private raceRows(round: Round) {
    const players = this.sudoku.players;
    const done = rankRace(this.sudoku.race[round.n]).filter(r => players.has(r.clientId))
      .map((r, i) => ({ p: players.get(r.clientId)!, rank: i + 1, entry: r.entry, score: r.score }));
    const busy = [...players.values()].filter(p => this.sudoku.isOnline(p.clientId) && !this.sudoku.race[round.n]?.[p.clientId])
      .map(p => ({ p, rank: 0, entry: undefined, score: 0 }));
    return [...done, ...busy];
  }

  private raceDonePanel(round: Round) {
    return html`
      <section class="sdk-done" id="sudokuDone" aria-label="Race results">
        <ol class="sdk-done-scores" id="sudokuRaceResults">
          ${this.raceRows(round).map(({ p, rank, entry, score }) => html`
            <li data-done-player=${p.name} class=${this.sudoku.isOnline(p.clientId) ? "" : "offline"}>
              <span class="sdk-rank">${rank || "…"}</span>
              <span class="sdk-dot" style="background: ${this.color(p.clientId)}"></span>
              <span class="sdk-name">${p.name}${p.clientId === this.sudoku.clientId ? " (you)" : ""}</span>
              ${entry
                ? html`<small class="text-muted">${formatTime(entry.ms)}${entry.mistakes ? ` + ${entry.mistakes} ✗` : ""}</small><b class="sdk-total">${formatTime(score)}</b>`
                : html`<small class="text-muted">still playing</small>`}
            </li>`)}
        </ol>
        <div class="sdk-done-actions">
          <button type="button" class="sdk-btn" id="sudokuMenu" aria-label="Menu and hiscores" title="Menu and hiscores" @click=${() => this.openMenu()}><i class="bi bi-list"></i></button>
          <button type="button" class="sdk-btn" id="sudokuSettings" aria-label="Settings for the next round" title="Settings for the next round" @click=${() => this.openNewGame()}><i class="bi bi-gear"></i></button>
          <button type="button" class="sdk-btn sdk-start" id="sudokuStartPuzzle" @click=${() => this.startAgain()}>Start puzzle</button>
        </div>
      </section>`;
  }

  /** The best race results of one grid size and difficulty that this browser knows of. */
  private hiscoreList(size: Size, difficulty: Difficulty, limit = 10, list?: Hiscore[]) {
    const top = topHiscores(size, difficulty, limit, list);
    if (!top.length) return html`<p class="small text-muted mb-0">No race times yet.</p>`;
    return html`
      <ol class="sdk-hiscores">
        ${top.map(h => html`
          <li class=${h.mine ? "mine" : ""}>
            <span class="sdk-name">${h.name}</span>
            <small class="text-muted">${formatTime(h.ms)}${h.mistakes ? ` + ${h.mistakes} ✗` : ""}</small>
            <b>${formatTime(raceScore(h))}</b>
          </li>`)}
      </ol>`;
  }

  /** The hiscores of every grid size and difficulty with results (lobby). */
  private hiscoresCard() {
    const list = loadHiscores();
    const categories = hiscoreCategories(list);
    if (!categories.length) return nothing;
    return html`
      <h2 class="h5 mt-4">Race hiscores</h2>
      <p class="form-text mt-0">Times this browser has seen: yours and those of the players in your races. Time plus ${RACE_PENALTY_MS / 1000} seconds per mistake.</p>
      ${categories.map(c => html`
        <details class="mb-2 sdk-hiscore-cat" ?open=${categories.length === 1} data-category=${`${c.size}/${c.difficulty}`}>
          <summary>${sizeLabel(c.size)} · ${titleCase(c.difficulty)}</summary>
          ${this.hiscoreList(c.size, c.difficulty, 10, list)}
        </details>`)}`;
  }

  /** "New game" from the menu: the same set-up as in the lobby, for everyone in the room. */
  private newGamePanel(round: Round) {
    const unfinished = !round.isComplete();
    return html`
      <main class="sdk-empty" id="sudokuNewGame">
        <div class="card"><div class="card-body">
          <h2 class="h5">New game in room ${this.roomCode}</h2>
          <p class="text-muted">${unfinished ? "This replaces the current game for everybody in the room. " : ""}Points of finished puzzles stay in the room's total, unless you start from zero.</p>
          ${this.setupForm("sudokuNew")}
          <div class="form-check mb-3">
            <input class="form-check-input" type="checkbox" id="sudokuNewZero" .checked=${this.zeroScores}
                   @change=${(e: Event) => (this.zeroScores = (e.target as HTMLInputElement).checked)}>
            <label class="form-check-label" for="sudokuNewZero">Start the scores from zero</label>
          </div>
          <button class="btn btn-primary w-100" id="sudokuStartNew" @click=${() => this.startNewGame()}>${this.sudoku.status === "finished" ? "Start" : "Start new game"}</button>
          <button class="btn btn-link w-100 mt-1" id="sudokuCancelNew" @click=${() => (this.newGameOpen = false)}>Cancel</button>
        </div></div>
      </main>`;
  }

  /** Nobody answered in this room: wait for the earlier players, or start a new game here. */
  private emptyRoom() {
    return html`
      <main class="sdk-empty" id="sudokuEmpty">
        <div class="card"><div class="card-body">
          <h2 class="h5">Nobody is in room ${this.roomCode} right now</h2>
          <p class="text-muted">If you played here before, the others can come back and you join their puzzle (this screen then switches to it by itself). Or set up a new game in this room:</p>
          ${this.setupForm()}
          <button class="btn btn-primary w-100" id="sudokuStartHere" @click=${() => this.startHere()}>Start a game here</button>
          <button class="btn btn-link w-100 mt-1" @click=${() => this.exitRoom()}>Back to the lobby</button>
        </div></div>
      </main>`;
  }

  render() {
    if (!this.joined) return this.lobbyView();
    const round = this.sudoku.round, spec = this.sudoku.spec;
    const status = this.sudoku.status;
    const waiting = status === "waiting" || status === "countdown";
    const online = [...this.sudoku.players.keys()].filter(id => this.sudoku.isOnline(id)).length;
    return html`
      <div class="sdk-app" @pointerdown=${this.onBackgroundDown}>
        <header class="sdk-head">
          <h1>Sudoku</h1>
          <span class="sdk-room" title="Room code">${this.roomCode}</span>
          ${spec && spec.seriesTotal > 1 ? html`<span class="sdk-room" id="sudokuSeries" title="Series">Puzzle ${spec.seriesIndex}/${spec.seriesTotal}</span>` : nothing}
          ${!waiting ? html`<button type="button" class="sdk-multi ${this.multi ? "active" : ""}" id="sudokuMulti" aria-pressed=${this.multi} title="Select several cells: tap to add or remove (or drag, or Ctrl/Shift-click)"
                  @click=${() => (this.multi = !this.multi)}><i class="bi bi-ui-checks-grid"></i> Multi</button>` : nothing}
          <span class="badge rounded-pill text-bg-${signalr().connected ? "success" : "warning"}">
            ${signalr().connected ? `${online} online` : "Connecting…"}
          </span>
          ${round && !waiting ? this.strip(round) : nothing}
        </header>
        ${!round || !spec ? this.sudoku.empty ? this.emptyRoom() : html`<p class="text-muted p-3" id="sudokuLooking">Looking for players in room <strong>${this.roomCode}</strong>…</p>`
          : this.newGameOpen ? this.newGamePanel(round)
          : waiting ? this.waitingRoom(round) : html`
          <main class="sdk-stage">
            ${status === "between" || status === "finished" ? this.banner() : nothing}
            <div class="sdk-board" role="grid" aria-label="Sudoku board" data-round=${round.key} data-rules=${round.mode} data-size=${round.size}
                 style="--n: ${round.size}; --k: ${9 / round.size}"
                 @pointerdown=${this.onPointerDown} @pointermove=${this.onPointerMove} @pointerup=${this.onPointerUp} @pointercancel=${this.onPointerUp}>
              ${Array.from({ length: round.cells }, (_, cell) => this.cellView(round, cell))}
            </div>
          </main>
          ${status === "finished" ? this.donePanel(round) : this.controls(round)}
          ${this.menuDialog(round)}`}
      </div>`;
  }
}
