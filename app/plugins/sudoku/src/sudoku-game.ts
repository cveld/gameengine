import { html, nothing, type TemplateResult } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { PageElement } from "@/engine/element";
import { profile } from "@/engine/profile";
import { signalr } from "@/engine/signalr";
import { readJson, writeJson } from "@/engine/storage";
import { cornerSlot, DIFFICULTIES, RULE_MODES, SIZES, type Difficulty, type Round, type RuleMode, type Size, rankTurns, TURN_PENALTY_MS, SHARED_BY } from "./sudoku.logic";
import { SERIES_LENGTHS, START_MODES, type SeriesLength, type Setup, type StartMode } from "./sudoku.series";
import { clearRace, clearSession, forgetRoom, loadRace, loadRooms, loadSession, rememberRoom, saveRace, saveSession, type KnownRoom, type MarkRecord, type SavedMarks, type SavedSession } from "./sudoku.session";
import { formatTime, nextPuzzle, parsePuzzleId, parseSetId, puzzleId, puzzleSet, setId, RACE_PENALTY_MS, raceScore, SET_SIZES, type Board, type PuzzleRef, type SetRef, type SetSummary } from "./sudoku.race";
import { loadHistory, recordPlay, withRaceBests, type PastPuzzle } from "./sudoku.history";
import { parsePuzzleLink, puzzleQuery, type PuzzleLink } from "./sudoku.link";
import type { RaceStatus, SudokuPlayer } from "./sudoku.wire";
import { RaceService } from "./sudoku.raceservice";
import { fetchBoard, fetchSummary, flushPending, loadBests, playerId } from "./sudoku.racetimes";
import { LobbyService, SudokuService, type FillFeedback, type LobbyGame } from "./sudoku.service";
import { UndoStack, type UndoAction } from "./sudoku.undo";
import "./sudoku.css";

// One color per player, assigned by join order (the same on every screen).
const PLAYER_COLORS = ["#0d6efd", "#d63384", "#198754", "#fd7e14", "#6f42c1", "#0aa2c0", "#dc3545", "#8d6e63"];
/** The coloring palette, the colors of SudokuPad: digits 1-9 pick these in color mode (red, orange, yellow / lime, teal, cyan / purple, pink, tan). */
export const PAINT = ["#e53945", "#f39a34", "#ffd167", "#a1ff73", "#06d7a0", "#46c1e2", "#8f77ff", "#fd71a0", "#d5bdb9"];
const FEEDBACK_MS = 700;
const HINTS_KEY = "sudokuHints";

/** The screens, each one a history entry: the lobby, the start page of a room, the shared board, the overview of race puzzles, a race puzzle and the past solves. */
type View = "lobby" | "home" | "board" | "overview" | "puzzle" | "history";
type InputMode = "digit" | "corner" | "centre" | "colour";
const MODES: InputMode[] = ["digit", "corner", "centre", "colour"];
const MODE_LABEL: Record<InputMode, string> = { digit: "Digit", corner: "Corner notes", centre: "Centre notes", colour: "Colour" };
const RULE_LABEL: Record<RuleMode, string> = { check: "Instant check", free: "Free entry" };
const START_LABEL: Record<StartMode, string> = { free: "Join anytime", together: "Start together" };
const seriesLabel = (total: number) => (total === 1 ? "1 puzzle" : `Series of ${total}`);
const sizeLabel = (size: number) => `${size}×${size}`;
const titleCase = (s: string) => s[0].toUpperCase() + s.slice(1);
/** The difficulty of a game, or that its puzzle came from elsewhere (then it has none). */
const levelLabel = (game: { difficulty: string; givens?: string; own?: boolean }) => (game.givens || game.own ? "Own puzzle" : titleCase(game.difficulty));
/** The Dancing Links page with the board as it is filled in now: the givens and the digits that are right. */
const solverLink = (round: Round) => {
  const digits = (keep: (cell: number) => boolean) => Array.from({ length: round.cells }, (_, c) => (keep(c) ? round.value(c) : 0)).join("");
  return `/sudoku/dancing-links?puzzle=${digits(c => round.isCorrect(c))}&given=${digits(c => round.isGiven(c))}`;
};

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
  /** The room we are in (the shared board). */
  private roomGame = new SudokuService();
  /** A race: one puzzle of the set, alone against the clock. */
  private raceGame = new RaceService();
  private lobby = new LobbyService();
  // Notes and undo belong to a board: the shared one and the race each have their own.
  private roomUndo = new UndoStack();
  private raceUndo = new UndoStack();
  private roomMarks = new Map<number, Marks>();
  private raceMarks = new Map<number, Marks>();

  /** The game on screen: the race when we are racing, else the room. */
  private get sudoku(): SudokuService {
    return this.racing ? this.raceGame : this.roomGame;
  }
  private get undo(): UndoStack {
    return this.racing ? this.raceUndo : this.roomUndo;
  }
  private get marks(): Map<number, Marks> {
    return this.racing ? this.raceMarks : this.roomMarks;
  }

  @query("dialog.sdk-menu") private menu?: HTMLDialogElement;
  @query("dialog.sdk-players") private playersDialog?: HTMLDialogElement;
  @state() private name = "";
  @state() private roomCode = Math.random().toString(36).substring(2, 6).toUpperCase();
  @state() private recent: string[] = [];
  @state() private joined = false;
  /** In a room: its start page (play together, or race) instead of the shared board. */
  @state() private roomHome = false;
  /** On the race screens: the overview of puzzles, also while a puzzle is in progress (its clock waits). */
  @state() private overview = false;
  /** The name card of the lobby is open (always while there is no name). */
  @state() private profileOpen = false;
  /** The rooms this browser joined earlier. */
  @state() private rooms: KnownRoom[] = [];
  /** The screen the browser history last knew about (see `updated`). */
  private lastView?: View;
  private lastRoom?: string;
  private replaceNext = false;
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
  /** Set up a game of turns: it starts together, is one puzzle with instant check. */
  @state() private turns = false;
  /** The digit highlighted on the board while no cell is selected (0: none). */
  @state() private lit = 0;
  @state() private opening = false;
  @state() private hints: Hints = { wrong: false, notes: false, clean: true, ...readJson<Partial<Hints>>(HINTS_KEY, {}) };
  @state() private menuOpen = false;
  /** The list of who is here and which puzzles are being raced (the "online" badge). */
  @state() private playersOpen = false;
  /** The set-up form for a new game in this room. */
  @state() private newGameOpen = false;
  /** On the race screens (the choice of puzzles, or a puzzle) instead of the lobby or the room. */
  @state() private racing = false;
  /** The set shown in the choice of puzzles. */
  @state() private setSize: Size = 9;
  @state() private setDifficulty: Difficulty = "easy";
  @state() private summary?: SetSummary & { numbers: { own?: { ms: number; mistakes: number } }[] };
  /** The best times of a puzzle, shown over the choice of puzzles. */
  /** A puzzle somebody shared a link to; it starts as soon as there is a name. */
  @state() private invited?: PuzzleRef;
  /** Or a set of puzzles: the link opens the choice of puzzles on that set. */
  @state() private invitedSet?: SetRef;
  /** The room of the shared link, if it had one. */
  @state() private invitedRoom?: string;
  /** Sharing a puzzle: put our room in the link too (only offered in a room). */
  @state() private shareRoom = true;
  /** The link to a puzzle was just copied. */
  /** Which link was just copied: a race, or the puzzle of the room without or with the digits filled in. */
  @state() private copied?: "race" | "puzzle" | "filled";
  /** The past solves are on the screen (over the lobby or the room). */
  @state() private past = false;
  /** Rounds whose solve is in the history; for a race, which game each round is. */
  private solveIds = new WeakMap<Round, string>();
  /** A link to a puzzle that waits for a name. */
  @state() private linked?: PuzzleLink;
  private raceSharedTimer?: number;
  @state() private boardOf?: { ref: PuzzleRef; board?: Board; failed?: boolean };
  /** The new-game form: the points of the puzzles so far stop counting. */
  @state() private zeroScores = false;
  /** Bumped every second while a race is timed, so that the clock on the screen runs. */
  @state() private clock = 0;
  @state() private inviteCopied = false;
  @state() private flash?: FillFeedback;
  private inviteTimer?: number;
  private flashTimer?: number;

  /** Reacts to a game's new rounds and fills: the notes of its board go, and what you see is felt. */
  private follow(game: SudokuService) {
    const mine = game === this.raceGame;
    const active = () => this.sudoku === game;
    this.track(game.roundChanged.on(() => {
      (mine ? this.raceMarks : this.roomMarks).clear();
      (mine ? this.raceUndo : this.roomUndo).clear();
      if (active()) {
        this.selection = [];
        this.lit = 0;
      }
      if (mine) return;
      this.newGameOpen = false;
      const round = game.round;
      if (round) {
        this.difficulty = round.difficulty;
        this.ruleMode = round.mode;
      }
    }));
    this.track(game.feedback.on(feedback => {
      if (!active()) return;
      // Another player's digit: your notes of that digit in its row, column and box go (not undoable).
      const placed = game.round?.value(feedback.cell) ?? 0;
      if (!feedback.mine && placed && this.hints.clean) this.cleanNotes(feedback.cell, placed);
      // Check mode: your own mistakes shake, every claimed cell pops. Free mode
      // gives no such feedback: it would tell right from wrong (the hints do that on request).
      if (game.round?.mode === "free" || (!feedback.ok && !feedback.mine)) return;
      this.flash = feedback;
      window.clearTimeout(this.flashTimer);
      this.flashTimer = window.setTimeout(() => (this.flash = undefined), FEEDBACK_MS);
    }));
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.recent = profile.recent();
    const active = profile.active();
    if (active) this.name = active;
    this.profileOpen = !this.name.trim();
    this.rooms = loadRooms();

    // The room can be ranked on the times of its players: everybody tells which id they have on the server.
    this.roomGame.racerId = playerId();
    this.raceGame.roomPlayers = () => (this.joined ? [...this.roomGame.players.values()].map(p => p.racerId).filter((id): id is string => !!id) : []);
    // Before the saving below starts (it would overwrite what is there).
    this.restoreRace();
    this.watch(this.roomGame.version);
    this.watch(this.raceGame.version);
    this.watch(this.lobby.games);
    this.lobby.start();
    this.track(() => this.lobby.stop());
    this.watch(signalr().state);
    this.track(this.roomGame.version.subscribe(() => this.save()));
    this.track(this.roomGame.version.subscribe(() => this.remember(this.roomGame)));
    this.track(this.raceGame.version.subscribe(() => this.remember(this.raceGame)));
    // Somebody of the room finished a race puzzle: the server's list follows (a moment later, it has to know it first).
    let finished = "";
    this.track(this.roomGame.version.subscribe(() => {
      const now = this.onlinePlayers().filter(p => p.racing && p.race?.ms !== undefined).map(p => `${p.clientId}:${p.race!.puzzle}:${p.race!.ms}:${p.race!.mistakes}`).join(",");
      if (now === finished) return;
      finished = now;
      if (!this.racing) return;
      for (const delay of [1500, 5000]) window.setTimeout(() => this.refreshTimes(), delay);
    }));
    // And now and then, while the times are on the screen.
    const refreshing = window.setInterval(() => this.refreshTimes(), 10000);
    this.track(() => window.clearInterval(refreshing));
    this.track(this.raceGame.version.subscribe(() => {
      this.saveRaceState();
      this.announceRace();
    }));
    for (const game of [this.roomGame, this.raceGame]) this.follow(game);
    // The clock of a race on the screen.
    // And the clock of the puzzle of the room, while it is being played.
    const ticker = window.setInterval(() => {
      if (this.racing ? this.raceGame.status === "playing" && this.raceGame.puzzle : this.joined && !this.roomHome && this.roomGame.status === "playing") this.clock += 1;
    }, 1000);
    this.track(() => window.clearInterval(ticker));
    // Presence is time based (heartbeats): refresh the online dots now and then.
    const refresh = window.setInterval(() => this.requestUpdate(), 5000);
    this.track(() => window.clearInterval(refresh));

    // The room lives in the URL (/sudoku?room=ABCD): invite links work, and the
    // browser's back button leaves the room and returns to the lobby. Without a
    // room in the URL the last room of this browser is resumed.
    document.addEventListener("visibilitychange", this.syncClock);
    window.addEventListener("pagehide", this.pauseClock);
    window.addEventListener("popstate", this.onPopState);
    window.addEventListener("keydown", this.onKeyDown);
    this.syncWithUrl();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.clearTimeout(this.inviteTimer);
    window.clearTimeout(this.flashTimer);
    window.clearTimeout(this.raceSharedTimer);
    this.leaveRoom();
    document.removeEventListener("visibilitychange", this.syncClock);
    window.removeEventListener("pagehide", this.pauseClock);
    window.removeEventListener("popstate", this.onPopState);
    window.removeEventListener("keydown", this.onKeyDown);
  }

  // --- Room and session ---------------------------------------------------------

  private syncWithUrl = () => {
    // A shared puzzle (/sudoku?race=6-easy-03): race it as soon as we know the name.
    const params = new URLSearchParams(window.location.search);
    const linked = parsePuzzleLink(params);
    if (linked) {
      this.linked = linked;
      if (this.name.trim()) this.startLinked();
      return;
    }
    const shared = parsePuzzleId(params.get("race")), sharedSet = shared ? undefined : parseSetId(params.get("race"));
    if (shared || sharedSet) {
      this.invited = shared;
      this.invitedSet = sharedSet;
      // The link may bring us into the room of whoever shared it.
      const room = params.get("room")?.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").substring(0, 8);
      this.invitedRoom = room || undefined;
      if (this.name.trim()) this.startInvited();
      return;
    }
    const room = new URLSearchParams(window.location.search).get("room")?.trim().toUpperCase().substring(0, 8);
    if (room && !this.joined) {
      this.roomCode = room;
      if (this.name.trim()) this.join();
    } else if (!room && !this.joined) {
      // Back from the home menu: continue where this browser left off (on the race screens, or in the last room).
      if (this.racing) return;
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
    // A room we come back to after a reload goes on where it was; entering it otherwise starts at its start page.
    this.roomHome = !saved;
    this.rememberRoom(room);
    this.roomGame.join(room, name, saved);
    this.announceRace();
    this.restoreMarks(saved?.marks, this.roomGame, this.roomMarks);
    this.setRoomInUrl(room, replaceUrl);
  }

  private setup(): Setup {
    if (this.turns) return { size: this.size, start: "together", seriesTotal: 1, difficulty: this.difficulty, mode: "check", turns: true, ...(this.opening ? { opening: true } : {}) };
    return { size: this.size, start: this.start, seriesTotal: this.seriesTotal, difficulty: this.difficulty, mode: this.ruleMode };
  }

  /** Starts a game in the room we joined when nobody was there. */
  private startHere() {
    this.roomGame.startHere(this.setup());
    this.roomMarks.clear();
    this.roomUndo.clear();
  }

  /** Creates a new room from the lobby and enters its start page. */
  private createRoom() {
    const name = this.name.trim();
    if (!name) return;
    profile.setActive(name);
    this.recent = profile.recent();
    this.joined = true;
    this.roomHome = true;
    this.roomCode = this.roomGame.open(name);
    this.rememberRoom(this.roomCode);
    this.announceRace();
    this.roomMarks.clear();
    this.roomUndo.clear();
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

  private rememberRoom(room: string) {
    rememberRoom(room);
    this.rooms = loadRooms();
  }

  private leaveRoom() {
    this.roomGame.leave();
    this.joined = false;
    this.roomHome = false;
    this.selection = [];
    this.roomMarks.clear();
    this.roomUndo.clear();
    // Racing without a room goes on.
    if (this.racing && !this.raceGame.puzzle) this.loadSummary();
  }

  /** The address follows the screen (see `updated`); `replace` makes the next change replace the history entry instead of adding one. */
  private setRoomInUrl(_room: string | undefined, replace = false) {
    if (replace) this.replaceNext = true;
  }

  // --- Browser history -------------------------------------------------------------

  private onWhichScreen(): View {
    if (this.past) return "history";
    if (this.racing) return this.onOverview ? "overview" : "puzzle";
    if (!this.joined) return "lobby";
    return this.roomHome ? "home" : "board";
  }

  /** On the race screens: the overview of puzzles (no puzzle yet, or put aside for the overview). */
  private get onOverview(): boolean {
    return this.racing && (!this.raceGame.round || this.overview);
  }

  /** Every screen is a history entry (and the room is in the address), so that the back button goes one screen back. */
  protected override updated(): void {
    const view = this.onWhichScreen(), room = this.joined ? this.roomCode : undefined;
    if (view === this.lastView && room === this.lastRoom) return;
    const first = this.lastView === undefined, from = this.lastView;
    const url = new URL(window.location.href);
    if (room !== this.lastRoom) {
      if (room) url.searchParams.set("room", room);
      else if (this.lastRoom) url.searchParams.delete("room");
    }
    // An invite link already has the room in it: its entry becomes the room's instead of a second one.
    const replace = first || this.replaceNext || (from === "lobby" && !!room && url.href === window.location.href);
    if (replace) history.replaceState({ sdk: view }, "", url);
    else history.pushState({ sdk: view }, "", url);
    this.lastView = view;
    this.lastRoom = room;
    this.replaceNext = false;
  }

  private onPopState = () => {
    const view = (history.state as { sdk?: View } | null)?.sdk;
    if (!view) {
      this.syncWithUrl();
      return;
    }
    this.applyView(view);
    this.lastView = this.onWhichScreen();
    this.lastRoom = this.joined ? this.roomCode : undefined;
  };

  /** Shows the screen of a history entry. */
  private applyView(view: View) {
    this.menu?.close();
    this.playersDialog?.close();
    this.selection = [];
    this.past = view === "history";
    if (this.past) return;
    if (view === "overview" || view === "puzzle") {
      if (!this.name.trim()) return;
      this.openRace(view === "overview" || !this.raceGame.puzzle);
      return;
    }
    if (this.racing) {
      this.racing = false;
      this.overview = false;
      this.boardOf = undefined;
      this.syncClock();
      this.announceRace();
      this.saveRaceState();
    }
    if (view === "lobby") {
      if (this.joined) this.leaveRoom();
      return;
    }
    if (!this.joined) {
      this.syncWithUrl();
      return;
    }
    this.roomHome = view === "home";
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
    const session = this.roomGame.session();
    if (!session) return;
    saveSession({ ...session, marks: this.serializeMarks(this.roomMarks, this.roomGame.round?.key ?? ""), savedAt: Date.now() });
  }

  /** The same for the race: its puzzle in progress, with the clock, and whether we are on the race screens. */
  private saveRaceState() {
    saveRace({ ...this.raceGame.saved(), marks: this.serializeMarks(this.raceMarks, this.raceGame.round?.key ?? ""), active: this.racing, ...(this.overview && this.raceGame.puzzle ? { overview: true } : {}), savedAt: Date.now() });
  }

  private serializeMarks(marks: Map<number, Marks>, round: string): SavedMarks {
    const cells: MarkRecord[] = [];
    for (const [cell, m] of marks) cells.push([cell, sorted(m.corner), sorted(m.centre), sorted(m.colours)]);
    return { round, cells };
  }

  private restoreMarks(saved: SavedMarks | undefined, game: SudokuService, marks: Map<number, Marks>) {
    marks.clear();
    if (!saved || saved.round !== game.round?.key) return;
    for (const [cell, corner, centre, colours] of saved.cells) {
      marks.set(cell, { corner: new Set(corner), centre: new Set(centre), colours: new Set(colours) });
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

  /** A right digit that we put there ourselves and may take out again. */
  private canTakeBack(cell: number): boolean {
    return !!this.sudoku.round?.canTakeBack(cell, this.sudoku.clientId);
  }

  /** Puts a digit in a cell (0 takes it out); returns the undo action (none in a game of turns). */
  private placeDigit(cell: number, digit: number): UndoAction | undefined {
    const round = this.sudoku.round;
    if (!round || (round.isLocked(cell) && !(digit === 0 && this.canTakeBack(cell)))) return undefined;
    const before = round.value(cell);
    if (digit === before) return undefined;
    const key = round.key;
    if (!this.sudoku.fill(cell, digit)) return undefined;
    // Refused (instant check), or a turn: nothing to take back.
    if (round.value(cell) !== digit || this.sudoku.spec?.turns) return undefined;
    return {
      undo: () => this.setDigit(key, cell, digit, before),
      redo: () => this.setDigit(key, cell, before, digit)
    };
  }

  /** Undo/redo of a shared digit: only while the cell still holds what we put there and is ours to change. */
  private setDigit(roundKey: string, cell: number, expected: number, to: number): boolean {
    const round = this.sudoku.round;
    if (!round || round.key !== roundKey || round.value(cell) !== expected) return false;
    let done: boolean;
    if (round.isLocked(cell)) {
      done = this.canTakeBack(cell) && this.sudoku.fill(cell, 0) !== undefined;
      if (done && to) this.sudoku.fill(cell, to);
    } else done = this.sudoku.fill(cell, to) !== undefined;
    this.requestUpdate();
    return done;
  }

  /** The selected cells that can take part in the current input. */
  private targets(filter: (cell: number) => boolean = () => true): number[] {
    return this.selection.filter(filter);
  }

  private press(digit: number, mode: InputMode = this.entryMode) {
    const round = this.sudoku.round;
    if (!round) return;
    // Nothing selected: show where this digit is (again to stop).
    if (!this.selection.length) {
      if (mode !== "colour") this.lit = this.lit === digit ? 0 : digit;
      return;
    }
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
    // Notes in the selection go first: a right digit is only taken out when there are none to erase.
    const notes = this.selection.some(c => !round.value(c) && this.copyMarks(c).slice(0, 2).some(l => l.length));
    this.record(this.selection.map(cell => {
      if (this.entryMode === "digit" && round.mode === "free" && round.value(cell) !== 0 && !round.isLocked(cell)) return this.placeDigit(cell, 0);
      if (this.entryMode === "digit" && !notes && this.canTakeBack(cell)) return this.placeDigit(cell, 0);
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
    this.lit = 0;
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
    if (!this.selection.length && !this.lit || (event.target as Element).closest("[data-cell], .sdk-controls, .sdk-solved, dialog")) return;
    this.clearSelection();
  };

  private clearSelection() {
    this.selection = [];
    this.lit = 0;
    this.sudoku.selectCell(-1);
  }

  private onKeyDown = (event: KeyboardEvent) => {
    if (!this.joined || this.past || this.menuOpen || this.playersOpen || event.metaKey && !event.ctrlKey) return;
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
    if (this.racing && this.raceGame.puzzle) void this.raceGame.loadBoard();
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
    this.turns = spec.turns === true;
    this.opening = spec.opening === true;
    this.menu?.close();
    this.zeroScores = false;
    this.newGameOpen = true;
  }

  private resetScores() {
    if (!confirm("Set the scores of everybody in the room to zero?")) return;
    this.roomGame.resetScores();
  }

  /** The set-up of the game in play: "Start puzzle" after a solved puzzle plays another with the same settings. */
  private specSetup(): Setup {
    const spec = this.sudoku.spec!;
    return { size: spec.size, start: spec.start, seriesTotal: spec.seriesTotal, difficulty: spec.difficulty, mode: spec.mode, ...(spec.turns ? { turns: true } : {}), ...(spec.opening ? { opening: true } : {}) };
  }

  private startAgain() {
    this.roomGame.newGame(this.specSetup());
  }

  private startNewGame() {
    const round = this.sudoku.round;
    if (round && !round.isComplete() && !confirm("Replace the current game for everyone in the room?")) return;
    this.newGameOpen = false;
    this.roomGame.newGame(this.setup(), this.zeroScores);
  }

  // --- Races --------------------------------------------------------------------

  /** Tells the room that we are racing, and which puzzle. */
  private announceRace() {
    const g = this.raceGame, ref = g.puzzle, round = g.round;
    let status: RaceStatus | undefined;
    if (ref && round) {
      // How far we are: the digits we filled in of those there were to fill in.
      const empty = round.puzzle.givens.filter(d => d === 0).length;
      const filled = round.puzzle.givens.reduce((n, d, cell) => n + (d === 0 && round.value(cell) !== 0 ? 1 : 0), 0);
      status = { puzzle: puzzleId(ref), progress: g.result ? 100 : empty ? Math.floor((100 * filled) / empty) : 0, ...(g.result ?? {}) };
    } else if (ref) status = { puzzle: puzzleId(ref) };
    this.roomGame.setRacing(this.racing, status);
  }

  /** After a page change: the race puzzle that was in progress, and the race screens if we were on them. */
  private restoreRace() {
    const saved = loadRace();
    if (!saved) return;
    const name = this.name.trim();
    if (name) this.raceGame.setName(name);
    const ref = parsePuzzleId(saved.puzzle);
    if (ref && saved.snapshot && saved.startedAt) {
      this.raceGame.start(ref, { snapshot: saved.snapshot, startedAt: saved.startedAt, pausedAt: saved.pausedAt });
      this.restoreMarks(saved.marks, this.raceGame, this.raceMarks);
      [this.setSize, this.setDifficulty] = [ref.size, ref.difficulty];
    }
    if (saved.active && name) {
      this.racing = true;
      this.overview = saved.overview === true && !!this.raceGame.puzzle;
      if (!this.raceGame.puzzle) this.loadSummary();
    }
    this.syncClock();
  }

  /** The clock of a race runs only while the race screen is on view: not on the shared board, and not in another tab or app. */
  private pauseClock = () => this.raceGame.pause();

  private syncClock = () => {
    if (this.racing && !this.onOverview && !document.hidden) this.raceGame.resume();
    else this.raceGame.pause();
  };

  /** From the lobby or the room's menu: to the race screens (the puzzle in progress, or the choice of puzzles). */
  private openRace(overview = false) {
    const name = this.name.trim();
    if (!name) return;
    profile.setActive(name);
    this.recent = profile.recent();
    this.raceGame.setName(name);
    this.menu?.close();
    this.newGameOpen = false;
    this.selection = [];
    this.racing = true;
    this.overview = overview;
    this.syncClock();
    this.announceRace();
    if (!this.raceGame.puzzle) this.loadSummary();
    void flushPending();
    this.saveRaceState();
  }

  /** Back to the shared board of the room, or to the lobby when there is no room. The race in progress waits. */
  private closeRace() {
    this.menu?.close();
    this.racing = false;
    this.overview = false;
    this.roomHome = this.joined;
    this.syncClock();
    this.selection = [];
    this.announceRace();
    this.boardOf = undefined;
    this.saveRaceState();
  }

  /** Starts the puzzle of a shared link (and takes the link out of the address, so that a reload does not restart it). */
  private startInvited() {
    const ref = this.invited, set = this.invitedSet;
    if ((!ref && !set) || !this.name.trim()) return;
    const room = this.invitedRoom;
    this.invited = undefined;
    this.invitedSet = undefined;
    this.invitedRoom = undefined;
    const url = new URL(window.location.href);
    url.searchParams.delete("race");
    history.replaceState(history.state, "", url);
    if (room && !(this.joined && this.roomCode === room)) {
      this.roomCode = room;
      this.join();
    }
    this.openRace();
    const current = this.raceGame.puzzle;
    if (set) {
      // The choice of puzzles of that set; a puzzle that is being played is not thrown away for it.
      [this.setSize, this.setDifficulty] = [set.size, set.difficulty];
      if (!current || this.raceGame.result) {
        this.raceGame.stop();
        this.raceMarks.clear();
        this.raceUndo.clear();
        this.loadSummary();
      }
      return;
    }
    // The same puzzle that was in progress goes on; anything else starts fresh.
    if (ref && (!current || puzzleId(current) !== puzzleId(ref) || this.raceGame.result)) this.startPuzzle(ref);
  }

  /** Opens the puzzle of a shared link in a new room of our own (and takes the link out of the address). */
  private startLinked() {
    const link = this.linked, name = this.name.trim();
    if (!link || !name) return;
    this.linked = undefined;
    const url = new URL(window.location.href);
    for (const key of ["puzzle", "mode", "filled", "room"]) url.searchParams.delete(key);
    history.replaceState(history.state, "", url);
    if (this.racing) this.closeRace();
    profile.setActive(name);
    this.recent = profile.recent();
    this.joined = true;
    this.roomHome = false;
    this.roomCode = this.roomGame.openShared(name, link);
    this.rememberRoom(this.roomCode);
    this.announceRace();
    this.roomMarks.clear();
    this.roomUndo.clear();
  }

  /** A link to the puzzle of the room, without or with the digits that are filled in. */
  private sharePuzzle(withDigits: boolean) {
    const round = this.roomGame.round!, spec = this.roomGame.spec!;
    const filled = withDigits ? round.values().map((v, cell) => (round.isGiven(cell) ? 0 : v)) : undefined;
    const url = new URL("/sudoku", window.location.origin);
    url.search = puzzleQuery(spec, filled);
    return this.shareLink(url.toString(), `Sudoku puzzle: ${sizeLabel(spec.size)} ${levelLabel(spec)}`, withDigits ? "filled" : "puzzle");
  }

  private sharePuzzleBlock(round: Round) {
    const status = this.roomGame.status;
    if (status === "waiting" || status === "countdown") return nothing;
    const filled = round.values().some((v, cell) => v && !round.isGiven(cell));
    const button = (id: string, what: "puzzle" | "filled", label: string, disabled: boolean) => html`
      <button type="button" class="btn btn-outline-secondary flex-grow-1" id=${id} ?disabled=${disabled} @click=${() => this.sharePuzzle(what === "filled")}>
        <i class="bi ${this.copied === what ? "bi-check2" : "bi-share"}"></i> ${this.copied === what ? "Link copied" : label}</button>`;
    return html`
      <h3 class="h6">Link to this puzzle</h3>
      <p class="small text-muted mb-1">Whoever opens it gets this puzzle in a room of their own.</p>
      <div class="d-flex gap-2 mb-3">
        ${button("sudokuSharePuzzle", "puzzle", "Empty", false)}
        ${button("sudokuShareFilled", "filled", "With digits", !filled)}
      </div>`;
  }

  private raceLink(what: string): string {
    const url = new URL(window.location.href);
    url.search = "";
    url.searchParams.set("race", what);
    if (this.joined && this.shareRoom) url.searchParams.set("room", this.roomCode);
    return url.toString();
  }

  /** The choice to take our room along in a shared link (only in a room). */
  private shareRoomBox() {
    return this.joined ? html`
      <div class="form-check mb-2">
        <input class="form-check-input" type="checkbox" id="sudokuShareRoom" .checked=${this.shareRoom}
               @change=${(e: Event) => (this.shareRoom = (e.target as HTMLInputElement).checked)}>
        <label class="form-check-label" for="sudokuShareRoom">Invite to room ${this.roomCode} too</label>
      </div>` : nothing;
  }

  /** Shares a link that opens straight into a race of this puzzle: the share sheet of the phone, or the clipboard. */
  private shareRace(ref: PuzzleRef) {
    return this.shareLink(this.raceLink(puzzleId(ref)), `Race me on this Sudoku: ${this.puzzleLabel(ref)}`, "race");
  }

  /** The race page itself: the choice of puzzles of the set on show. */
  private shareSet() {
    return this.shareLink(this.raceLink(setId({ size: this.setSize, difficulty: this.setDifficulty })), `Race the clock on Sudoku: ${sizeLabel(this.setSize)} ${titleCase(this.setDifficulty)} puzzles`, "race");
  }

  private async shareLink(url: string, text: string, what: "race" | "puzzle" | "filled") {
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: what === "race" ? "Sudoku race" : "Sudoku", text, url });
        return;
      }
      await navigator.clipboard.writeText(url);
    } catch (error) {
      if ((error as Error)?.name === "AbortError") return;
      window.prompt("Copy this link to share the puzzle:", url);
      return;
    }
    this.copied = what;
    window.clearTimeout(this.raceSharedTimer);
    this.raceSharedTimer = window.setTimeout(() => (this.copied = undefined), 2000);
  }

  private startPuzzle(ref: PuzzleRef) {
    this.boardOf = undefined;
    this.menu?.close();
    this.overview = false;
    this.raceGame.start(ref);
    this.syncClock();
    this.raceMarks.clear();
    this.raceUndo.clear();
    this.selection = [];
    this.entryMode = "digit";
  }

  private retryPuzzle() {
    const ref = this.raceGame.puzzle;
    if (ref && (this.raceGame.result || confirm("Start this puzzle again? The clock restarts."))) this.startPuzzle(ref);
  }

  private nextRacePuzzle() {
    const ref = this.raceGame.puzzle;
    if (ref) this.startPuzzle(nextPuzzle(ref));
  }

  /** To the overview of puzzles. A puzzle in progress is put aside (its clock waits), not thrown away. */
  private pickPuzzle() {
    const ref = this.raceGame.puzzle;
    this.menu?.close();
    this.boardOf = undefined;
    if (ref) [this.setSize, this.setDifficulty] = [ref.size, ref.difficulty];
    if (ref && !this.raceGame.result) {
      this.overview = true;
      this.syncClock();
      this.selection = [];
      this.loadSummary(!!this.summary);
      return;
    }
    this.raceGame.stop();
    this.overview = false;
    this.raceMarks.clear();
    this.raceUndo.clear();
    this.loadSummary();
  }

  /** From the overview: the puzzle that was put aside goes on. */
  private continuePuzzle() {
    this.overview = false;
    this.boardOf = undefined;
    this.syncClock();
  }

  /** A puzzle chosen on the overview: the one in progress goes on, anything else starts (leaving the one in progress). */
  private playPuzzle(ref: PuzzleRef) {
    const current = this.raceGame.puzzle, running = !!current && !this.raceGame.result;
    if (running && puzzleId(current!) === puzzleId(ref)) {
      this.continuePuzzle();
      return;
    }
    if (running && !confirm("Leave the puzzle you are on? Its clock is lost.")) return;
    this.startPuzzle(ref);
  }

  /** The start page of the room. */
  private showRoomHome() {
    this.menu?.close();
    this.selection = [];
    this.roomHome = true;
  }

  /** Fetches the times on the screen again: the puzzle that was just solved, or the overview. */
  private refreshTimes() {
    if (!this.racing || document.hidden) return;
    if (this.onOverview) {
      this.loadSummary(true);
      // The list of one puzzle that is open follows too.
      const open = this.boardOf;
      if (open && !open.failed) void fetchBoard(puzzleId(open.ref)).then(board => {
        if (board && this.boardOf?.ref === open.ref) this.boardOf = { ref: open.ref, board };
      });
    }
    else if (this.raceGame.result) void this.raceGame.loadBoard();
  }

  /** The best times of the set on show (and our own), from the server. */
  private loadSummary(quiet = false) {
    const [size, difficulty] = [this.setSize, this.setDifficulty];
    if (!quiet) this.summary = undefined;
    // A time that is still on its way to the server (we just solved a puzzle) is waited for, or it would be missing.
    void this.raceGame.settled().then(() => fetchSummary(size, difficulty)).then(summary => {
      if (this.setSize === size && this.setDifficulty === difficulty && (summary || !quiet)) this.summary = summary;
    });
  }

  private pickSet(size: Size, difficulty: Difficulty) {
    this.setSize = size;
    this.setDifficulty = difficulty;
    this.loadSummary();
  }

  /** The list of best times of a puzzle on top of the choice of puzzles. */
  private openBoard(ref: PuzzleRef) {
    this.boardOf = { ref };
    void fetchBoard(puzzleId(ref)).then(board => {
      if (this.boardOf?.ref === ref) this.boardOf = { ref, board, failed: !board };
    });
  }

  // --- Who is here ----------------------------------------------------------------

  private openPlayers() {
    this.playersOpen = true;
    this.updateComplete.then(() => this.playersDialog?.showModal());
  }

  /** The players of the room that are here now, ourselves first. */
  private onlinePlayers() {
    const rg = this.roomGame;
    return [...rg.players.values()].filter(p => rg.isOnline(p.clientId))
      .sort((a, b) => Number(b.clientId === rg.clientId) - Number(a.clientId === rg.clientId) || a.joinedAt - b.joinedAt);
  }

  /** The puzzles that somebody in the room is racing right now (not finished), with who and how far they are. */
  private racedNow() {
    const byPuzzle = new Map<string, { ref: PuzzleRef; players: SudokuPlayer[] }>();
    for (const p of this.onlinePlayers()) {
      const ref = p.racing ? parsePuzzleId(p.race?.puzzle) : undefined;
      if (!ref) continue;
      const entry = byPuzzle.get(puzzleId(ref)) ?? { ref, players: [] };
      entry.players.push(p);
      byPuzzle.set(puzzleId(ref), entry);
    }
    return [...byPuzzle.values()].sort((a, b) => a.ref.size - b.ref.size || DIFFICULTIES.indexOf(a.ref.difficulty) - DIFFICULTIES.indexOf(b.ref.difficulty) || a.ref.number - b.ref.number);
  }

  /** What somebody is doing, in words. */
  private playerStatus(p: SudokuPlayer) {
    if (!p.racing) return html`<i class="bi bi-people"></i> In the room`;
    const ref = parsePuzzleId(p.race?.puzzle), r = p.race;
    if (!ref) return html`<i class="bi bi-grid-3x3-gap"></i> Picking a puzzle`;
    if (r?.ms !== undefined && r.mistakes !== undefined) return html`<i class="bi bi-check2"></i> ${this.puzzleLabel(ref)} · done in <b>${formatTime(raceScore({ ms: r.ms, mistakes: r.mistakes }))}</b>`;
    return html`<i class="bi bi-stopwatch"></i> ${this.puzzleLabel(ref)}${r?.progress !== undefined ? ` · ${r.progress}%` : ""}`;
  }

  /** On a puzzle of the choice: the stopwatch and how many players of the room are racing it now. */
  private racersMark(ref: PuzzleRef, racedNow: { ref: PuzzleRef; players: SudokuPlayer[] }[]) {
    const entry = racedNow.find(r => puzzleId(r.ref) === puzzleId(ref));
    if (!entry) return nothing;
    const names = entry.players.map(p => p.clientId === this.roomGame.clientId ? "you" : p.name).join(", ");
    return html`<span class="sdk-racers" data-racers=${entry.players.length} title=${`Racing now: ${names}`}><i class="bi bi-stopwatch"></i> ${entry.players.length}</span>`;
  }

  /** Race a puzzle that somebody in the room is racing too. */
  private raceAlong(ref: PuzzleRef) {
    const current = this.raceGame.puzzle;
    if (this.racing && current && !this.raceGame.result && puzzleId(current) !== puzzleId(ref) && !confirm("Leave the puzzle you are on? The clock of this puzzle is lost.")) return;
    this.playersDialog?.close();
    if (!this.racing) this.openRace();
    if (current && puzzleId(current) === puzzleId(ref) && !this.raceGame.result) return;
    [this.setSize, this.setDifficulty] = [ref.size, ref.difficulty];
    this.startPuzzle(ref);
  }

  private playersDialogView() {
    const rg = this.roomGame, racing = this.racedNow();
    return html`
      <dialog class="sdk-players" id="sudokuPlayers" @close=${() => (this.playersOpen = false)} @click=${(e: MouseEvent) => e.target === e.currentTarget && this.playersDialog?.close()}>
        <div class="sdk-menu-body">
          <div class="d-flex align-items-center gap-2 mb-3">
            <h2 class="h5 mb-0">Room <strong>${this.roomCode}</strong></h2>
            <button class="btn btn-sm btn-outline-secondary ms-auto" aria-label="Close" @click=${() => this.playersDialog?.close()}><i class="bi bi-x-lg"></i></button>
          </div>
          <h3 class="h6">Online</h3>
          <ul class="sdk-who mb-3" id="sudokuWho">
            ${this.onlinePlayers().map(p => html`
              <li data-who=${p.name} data-state=${!p.racing ? "board" : "racing"}>
                <span class="sdk-dot" style="background: ${this.color(p.clientId)}"></span>
                <span class="sdk-name">${p.name}${p.clientId === rg.clientId ? " (you)" : ""}</span>
                <small class="text-muted">${this.playerStatus(p)}</small>
              </li>`)}
          </ul>
          <h3 class="h6">Racing now</h3>
          ${racing.length ? html`<ul class="sdk-who mb-3" id="sudokuRacedNow">
            ${racing.map(({ ref, players }) => {
              const here = this.racing && this.raceGame.puzzle && puzzleId(this.raceGame.puzzle) === puzzleId(ref) && !this.raceGame.result;
              return html`
              <li data-raced=${puzzleId(ref)}>
                <span class="sdk-name"><b>${this.puzzleLabel(ref)}</b><br><small class="text-muted">${players.map(p => p.clientId === rg.clientId ? "you" : p.name).join(", ")}</small></span>
                ${here ? nothing : html`<button type="button" class="btn btn-sm btn-outline-primary" data-race-along=${puzzleId(ref)} @click=${() => this.raceAlong(ref)}><i class="bi bi-stopwatch"></i> Race it</button>`}
              </li>`;
            })}
          </ul>` : html`<p class="small text-muted mb-3" id="sudokuRacedNone">Nobody is racing right now.</p>`}
          <button class="btn btn-outline-secondary w-100" @click=${() => this.playersDialog?.close()}>Close</button>
        </div>
      </dialog>`;
  }

  // --- Rendering ----------------------------------------------------------------

  private color(clientId: string): string {
    return PLAYER_COLORS[this.sudoku.playerIndex(clientId) % PLAYER_COLORS.length];
  }

  private cellView(round: Round, cell: number) {
    const value = round.value(cell);
    const owner = round.claimedBy(cell);
    const primary = this.selected;
    // With several cells selected only what belongs to all of them lights up, and no equal digits.
    const several = this.selection.length > 1;
    const selectedValue = primary >= 0 && !several ? round.value(primary) : 0;
    const geo = round.geo;
    const row = geo.rowOf(cell), col = geo.colOf(cell);
    const others = [...this.sudoku.cursors].filter(([id, at]) => at === cell && id !== this.sudoku.clientId);
    const m = this.marks.get(cell);
    const wrong = this.hints.wrong && round.mode === "free" && round.isWrong(cell);
    const classes = [
      "sdk-cell",
      round.isGiven(cell) ? "given" : owner ? "claimed" : "empty",
      this.selection.includes(cell) ? "selected" : primary >= 0 && this.selection.every(c => geo.sees(cell, c)) ? "peer" : "",
      // A digit looked for (pressed without a selection) also counts where it shows as a note.
      (value ? value === selectedValue || value === this.lit : !!m && (m.corner.has(this.lit) || m.centre.has(this.lit))) ? "same" : "",
      col === geo.size - 1 ? "last-col" : col % geo.boxCols === geo.boxCols - 1 ? "box-right" : "",
      row === geo.size - 1 ? "last-row" : row % geo.boxRows === geo.boxRows - 1 ? "box-bottom" : "",
      wrong ? "wrong" : "",
      this.flash?.cell === cell ? (this.flash.ok ? "pop" : "bad") : ""
    ].filter(Boolean).join(" ");
    const style = [
      // Digits that came with a shared link are nobody's: gray.
      owner ? `--pc: ${owner === SHARED_BY ? "#6c757d" : this.color(owner)}` : "",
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
            ${sizeLabel(game.size)} · ${game.turns ? "In turns" : seriesLabel(game.seriesTotal)} · ${START_LABEL[game.start as StartMode]} · ${levelLabel(game)} · ${RULE_LABEL[game.mode as RuleMode]}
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
                ${this.choice("Grid", SIZES, this.size, sizeLabel, v => (this.size = v), `${prefix}Size`)}
                ${this.choice("Play", ["all", "turns"] as const, this.turns ? "turns" : "all", v => (v === "turns" ? "In turns" : "All at once"), v => (this.turns = v === "turns"), `${prefix}Play`)}
                ${this.turns ? html`<p class="form-text mt-0">One digit each, in turn. Your time for a digit adds up and the lowest total wins; a wrong digit costs ${TURN_PENALTY_MS / 1000} seconds and you stay on turn. Everybody taps Ready before the first turn.</p>
                <div class="form-check mb-3">
                  <input class="form-check-input" type="checkbox" id=${`${prefix}Opening`} .checked=${this.opening}
                         @change=${(e: Event) => (this.opening = (e.target as HTMLInputElement).checked)}>
                  <label class="form-check-label small" for=${`${prefix}Opening`}>Find the first digit together; turns and times start after it</label>
                </div>` : html`
                ${this.choice("Start", START_MODES, this.start, v => START_LABEL[v], v => (this.start = v), `${prefix}Start`)}
                <p class="form-text mt-0">${this.start === "together"
                  ? "Everybody who joins taps Ready; when all are ready a 5 second countdown starts the game for all of them. Nobody can join once it has started."
                  : "The first puzzle starts at once and others can join at any time."}</p>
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
                  ${this.turns ? nothing : html`<div class="col-6">
                    <label class="form-label small mb-0" for=${`${prefix}Rules`}>Rules</label>
                    <select class="form-select form-select-sm" id=${`${prefix}Rules`} .value=${this.ruleMode}
                            @change=${(e: Event) => (this.ruleMode = (e.target as HTMLSelectElement).value as RuleMode)}>
                      ${RULE_MODES.map(r => html`<option value=${r} ?selected=${r === this.ruleMode}>${RULE_LABEL[r]}</option>`)}
                    </select>
                  </div>`}
                </div>
                ${this.turns ? nothing : html`<p class="form-text mt-0">${this.ruleMode === "check"
                  ? "Instant check: a correct digit is yours (+10); a wrong digit is refused (−5)."
                  : "Free entry: any digit stays until changed. +10 per correct digit, no penalty."} You can take back your own correct digit; that cell then earns no more points.</p>`}
    `;
  }

  private lobbyView() {
    const games = this.lobby.games.value;
    const name = this.name.trim(), named = !!name;
    const open = this.profileOpen || !named;
    return html`
      <div class="container py-4 sdk-lobby">
        <div class="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-2">
          <h1 class="mb-0">Multiplayer Sudoku</h1>
          <div class="d-flex gap-2">
            <a href="/" class="btn btn-outline-secondary btn-sm">Back to home</a>
            <button type="button" class="btn btn-sm ${named ? "btn-outline-primary" : "btn-primary"}" id="sudokuProfile" aria-expanded=${open} aria-controls="sudokuProfileCard" title="Your name"
                    @click=${() => (this.profileOpen = !this.profileOpen)}><i class="bi bi-person-circle"></i> ${named ? name : "Set your name"}</button>
          </div>
        </div>
        ${open ? html`
          <div class="card mb-3" id="sudokuProfileCard">
            <div class="card-body">
              <label for="sudokuName" class="form-label">Your name</label>
              <div class="input-group mb-1">
                <input id="sudokuName" class="form-control" .value=${this.name} placeholder="Name" maxlength="20" autofocus
                       @input=${(e: InputEvent) => (this.name = (e.target as HTMLInputElement).value)}
                       @keyup=${(e: KeyboardEvent) => e.key === "Enter" && (this.linked ? this.startLinked() : this.invited || this.invitedSet ? this.startInvited() : this.closeProfile())}>
                <button class="btn btn-outline-primary" id="sudokuProfileDone" ?disabled=${!named} @click=${() => this.closeProfile()}>Done</button>
              </div>
              ${this.recent.length ? html`
                <div class="d-flex flex-wrap gap-1">
                  ${this.recent.map(p => html`<button type="button" class="btn btn-sm btn-outline-secondary" @click=${() => { this.name = p; this.closeProfile(); }}>${p}</button>`)}
                </div>` : nothing}
            </div>
          </div>` : nothing}
        ${this.linked ? html`
          <div class="alert alert-primary d-flex align-items-center gap-2 flex-wrap" id="sudokuLinked">
            <span class="flex-grow-1"><i class="bi bi-grid-3x3"></i> A <strong>${sizeLabel(this.linked.spec.size)}${this.linked.spec.givens ? "" : ` ${titleCase(this.linked.spec.difficulty)}`}</strong> puzzle was shared with you${this.linked.filled ? ", with digits filled in" : ""}. ${named ? "" : "Enter your name to open it."}</span>
            <button class="btn btn-primary" id="sudokuLinkedOpen" ?disabled=${!named} @click=${() => this.startLinked()}>Open puzzle</button>
          </div>` : nothing}
        ${this.invited || this.invitedSet ? html`
          <div class="alert alert-primary d-flex align-items-center gap-2 flex-wrap" id="sudokuInvite">
            <span class="flex-grow-1"><i class="bi bi-stopwatch"></i> You are invited to race <strong>${this.invited ? this.puzzleLabel(this.invited) : this.invitedSet ? `the ${sizeLabel(this.invitedSet.size)} ${titleCase(this.invitedSet.difficulty)} puzzles` : ""}</strong>${this.invitedRoom ? html`, in room <strong>${this.invitedRoom}</strong>` : nothing}. ${named ? "" : "Enter your name to start."}</span>
            <button class="btn btn-primary" id="sudokuInviteStart" ?disabled=${!named} @click=${() => this.startInvited()}>Start race</button>
          </div>` : nothing}

        <div class="card mb-3">
          <div class="card-body">
            <h2 class="h5"><i class="bi bi-door-open"></i> Create a room</h2>
            <p class="small text-muted">A room is a place for you and your friends. In it you play a puzzle together or race the clock, and you can come back to it later.</p>
            <button class="btn btn-primary w-100" id="sudokuCreate" ?disabled=${!named} @click=${() => this.createRoom()}>Create room</button>
            ${named ? nothing : html`<div class="form-text">Set your name first.</div>`}
          </div>
        </div>

        ${this.rooms.length ? html`
          <h2 class="h5">Your rooms</h2>
          <ul class="list-group mb-3" id="sudokuRooms">
            ${this.rooms.map(r => html`
              <li class="list-group-item d-flex align-items-center gap-2" data-room=${r.room}>
                <strong class="sdk-room-code">${r.room}</strong>
                <small class="text-muted flex-grow-1">${this.ago(r.at)}</small>
                <button type="button" class="btn btn-sm btn-primary sdk-room-join" ?disabled=${!named} @click=${() => this.joinKnown(r.room)}>Join</button>
                <button type="button" class="btn btn-sm btn-outline-secondary" aria-label=${`Forget room ${r.room}`} title="Forget this room" @click=${() => this.forgetKnown(r.room)}><i class="bi bi-x-lg"></i></button>
              </li>`)}
          </ul>` : nothing}

        <h2 class="h5">Open games</h2>
        ${games.length ? html`<ul class="list-group mb-3" id="sudokuGames">${games.map(g => this.gameRow(g))}</ul>`
          : html`<p class="text-muted" id="sudokuNoGames">No open games right now. Create a room, or join a friend with their room code.</p>`}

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

        <div class="card mt-3">
          <div class="card-body">
            <h2 class="h5"><i class="bi bi-stopwatch"></i> Race the clock</h2>
            <p class="small text-muted">Pick a puzzle from a fixed set and solve it as fast as you can, on your own. Everybody gets the same puzzles, so the best times are kept and compared; play one again to beat your time.</p>
            <button class="btn btn-outline-primary w-100" id="sudokuRaceOpen" ?disabled=${!named} @click=${() => this.openRace(true)}>Pick a puzzle…</button>
          </div>
        </div>

        <button type="button" class="btn btn-outline-secondary w-100 mt-3" id="sudokuPast" @click=${() => this.openHistory()}><i class="bi bi-clock-history"></i> Past solves</button>

        <a class="btn btn-link w-100 mt-2" id="sudokuDancing" href="/sudoku/dancing-links"><i class="bi bi-diagram-3"></i> Watch a computer solve one with Dancing Links</a>
      </div>`;
  }

  private closeProfile() {
    if (this.name.trim()) this.profileOpen = false;
  }

  private joinKnown(room: string) {
    this.roomCode = room;
    this.join();
  }

  private forgetKnown(room: string) {
    forgetRoom(room);
    this.rooms = loadRooms();
  }

  /** "5 minutes ago", for the list of rooms. */
  private ago(at: number): string {
    const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `${hours} h ago`;
    return `${Math.round(hours / 24)} days ago`;
  }

  /** The stopwatch next to a player who is racing, with the puzzle when it is known. */
  private racingBadge(puzzle?: string) {
    const ref = parsePuzzleId(puzzle);
    return html`<span class="sdk-racing" title=${ref ? `Racing ${this.puzzleLabel(ref)}` : "Racing the clock"}><i class="bi bi-stopwatch"></i>${ref ? html` <small>#${ref.number}</small>` : nothing}</span>`;
  }

  private strip(round: Round) {
    if (this.racing) return this.raceStrip(round);
    void this.clock;
    const totals = this.sudoku.standings();
    const times = new Map(round.turnTotals(this.sudoku.spec?.opening).map(t => [t.clientId, t.total]));
    const rows = [...this.sudoku.players.values()]
      .filter(p => this.sudoku.isOnline(p.clientId) || totals.has(p.clientId))
      .map(p => ({ player: p, points: totals.get(p.clientId) ?? 0 }))
      .sort((a, b) => b.points - a.points || a.player.joinedAt - b.player.joinedAt);
    return html`
      <ul class="sdk-strip">
        <li class="sdk-clock ${round.isComplete() ? "stopped" : ""}" id="sudokuRoomClock" role="timer" title=${round.isComplete() ? "Time it took to solve this puzzle" : "Time on this puzzle, the same for everybody in the room"}>
          <i class="bi bi-clock"></i> <b>${formatTime(this.sudoku.playedMs())}</b>
        </li>
        ${this.turnLine()}
        ${rows.map(({ player, points }) => html`
          <li class=${this.sudoku.isOnline(player.clientId) ? "" : "offline"} data-player=${player.name}>
            <span class="sdk-dot" style="background: ${this.color(player.clientId)}"></span>
            <span class="sdk-name">${player.name}${player.clientId === this.sudoku.clientId ? " (you)" : ""}</span>
            ${player.racing ? this.racingBadge(player.race?.puzzle) : nothing}
            <b class="sdk-points">${round.mode === "check" && this.sudoku.spec?.turns ? formatTime(times.get(player.clientId) ?? 0) : points}</b>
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
    const col = (d - 1) % 3, rows = Math.ceil(round.size / 3), row = Math.floor((d - 1) / 3);
    const place = row === 0 ? 0 : row === rows - 1 ? 2 : 1;
    return html`<button type="button" class="sdk-btn sdk-key" data-digit=${d} data-style=${mode} ?disabled=${mode === "digit" && round.mode === "check" && placed >= round.size && this.selection.length > 0}
            aria-pressed=${!this.selection.length && this.lit === d}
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
        <button type="button" class="sdk-btn sdk-multi ${this.multi ? "active" : ""}" id="sudokuMulti" aria-label="Multi: select several cells" aria-pressed=${this.multi} title="Select several cells: tap to add or remove (or drag, or Ctrl/Shift-click)"
                @click=${() => (this.multi = !this.multi)}><i class="bi bi-ui-checks-grid"></i> <small>Multi</small></button>
        <button type="button" class="sdk-btn sdk-erase" id="sudokuErase" aria-label="Erase" title="Erase (Delete)" @click=${() => this.erase()}><i class="bi bi-backspace"></i></button>
        ${MODES.map(mode => html`
          <button type="button" class="sdk-btn sdk-mode ${this.entryMode === mode ? "active" : ""}" data-mode=${mode} aria-label=${MODE_LABEL[mode]} aria-pressed=${this.entryMode === mode}
                  title=${MODE_LABEL[mode]} @click=${() => (this.entryMode = mode)}>${this.modeIcon(mode)}</button>`)}
      </div>`;
  }

  /** The hints and notes switches of the menu (they are about your own board only). */
  private hintsBlock(round: Round) {
    return html`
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
    `;
  }

  private menuDialog(round: Round) {
    if (this.racing) return this.raceMenuDialog(round);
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
            ${sizeLabel(spec.size)} · ${spec.turns ? "In turns" : seriesLabel(spec.seriesTotal)}${series ? ` (puzzle ${spec.seriesIndex})` : ""} · ${START_LABEL[spec.start]} · ${levelLabel(spec)} · ${RULE_LABEL[spec.mode]}
          </p>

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
          <button type="button" class="btn btn-sm btn-outline-secondary mb-3" id="sudokuResetScores" @click=${() => this.resetScores()}><i class="bi bi-arrow-counterclockwise"></i> Reset scores</button>

          ${this.hintsBlock(round)}

          ${this.sharePuzzleBlock(round)}

          <button class="btn btn-outline-danger w-100 mb-2" id="sudokuNew" @click=${() => this.openNewGame()}>New game…</button>
          <button class="btn btn-outline-primary w-100 mb-3" id="sudokuRace" @click=${() => this.openRace()}><i class="bi bi-stopwatch"></i> Race the clock…</button>
          <a class="btn btn-outline-secondary w-100 mb-3" id="sudokuMenuDancing" href=${solverLink(round)}><i class="bi bi-diagram-3"></i> Dancing Links solver</a>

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
    if (this.racing) return this.raceBanner();
    const spec = this.sudoku.spec!;
    const status = this.sudoku.status;
    const round = this.sudoku.round!;
    // The winner of a single puzzle is decided on that puzzle; the winner of a series on the total of all its puzzles.
    const series = spec.seriesTotal > 1;
    const { names, points } = this.bestOf(series ? this.sudoku.standings() : new Map(round.scores().map(s => [s.clientId, s.points])));
    if (spec.turns) {
      const best = rankTurns(round.turnTotals(spec.opening))[0];
      return html`<div class="sdk-solved" role="status" id="sudokuBanner">Puzzle solved! ${best?.ranked ? html`Winner: <strong>${this.nameOf(best.clientId)}</strong> (${formatTime(best.total)})` : nothing}</div>`;
    }
    if (status === "between") {
      return html`<div class="sdk-solved" role="status" id="sudokuBanner">Puzzle ${spec.seriesIndex} of ${spec.seriesTotal} solved in <strong>${formatTime(this.sudoku.playedMs())}</strong>! Next puzzle in <strong>${this.secondsLeft}</strong>…</div>`;
    }
    if (series) {
      return html`<div class="sdk-solved" role="status" id="sudokuBanner">Series finished! ${names ? html`Winner: <strong>${names}</strong> (${points} in total)` : nothing}</div>`;
    }
    return html`<div class="sdk-solved" role="status" id="sudokuBanner">Puzzle solved in <strong>${formatTime(this.sudoku.playedMs())}</strong>! ${names ? html`Winner: <strong>${names}</strong> (${points})` : nothing}</div>`;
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
          <span>${sizeLabel(spec.size)}</span><span>${spec.turns ? "In turns" : seriesLabel(spec.seriesTotal)}</span><span>${levelLabel(spec)}</span><span>${RULE_LABEL[spec.mode]}</span>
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
        <button class="btn btn-lg ${me ? "btn-outline-success" : "btn-success"} w-100 mb-2" id="sudokuReady" aria-pressed=${me} @click=${() => this.roomGame.setReady(!me)}>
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
    if (this.racing) return this.raceDonePanel();
    const spec = this.sudoku.spec!;
    if (spec.turns) return this.turnsDonePanel(round);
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

  private nameOf(clientId: string): string {
    return this.sudoku.players.get(clientId)?.name ?? "Player";
  }

  /** The end of a game of turns: everybody's time, lowest first. */
  private turnsDonePanel(round: Round) {
    return html`
      <section class="sdk-done" id="sudokuDone" aria-label="Times">
        <ul class="sdk-done-scores">
          ${rankTurns(round.turnTotals(this.sudoku.spec!.opening)).map(t => html`
            <li data-done-player=${this.nameOf(t.clientId)} class=${this.sudoku.isOnline(t.clientId) ? "" : "offline"}>
              <span class="sdk-dot" style="background: ${this.color(t.clientId)}"></span>
              <span class="sdk-name">${this.nameOf(t.clientId)}${t.clientId === this.sudoku.clientId ? " (you)" : ""}</span>
              <small class="text-muted">${t.turns} ${t.turns === 1 ? "turn" : "turns"}${t.mistakes ? ` · ${t.mistakes} ✗` : ""}${t.ranked ? "" : " · too few"}</small>
              <b class="sdk-total">${formatTime(t.total)}</b>
            </li>`)}
        </ul>
        <div class="sdk-done-actions">
          <button type="button" class="sdk-btn" id="sudokuMenu" aria-label="Menu" title="Menu" @click=${() => this.openMenu()}><i class="bi bi-list"></i></button>
          <button type="button" class="sdk-btn" id="sudokuSettings" aria-label="Settings for the next round" title="Settings for the next round" @click=${() => this.openNewGame()}><i class="bi bi-gear"></i></button>
          <button type="button" class="sdk-btn sdk-start" id="sudokuStartPuzzle" @click=${() => this.startAgain()}>Start puzzle</button>
        </div>
      </section>`;
  }

  /** In the strip of a game of turns: whose turn it is and how long it has taken. */
  private turnLine() {
    void this.clock;
    if (!this.racing && this.sudoku.opening && this.sudoku.status === "playing") return html`<li class="sdk-turn mine" id="sudokuTurn" role="status">Find the first digit together</li>`;
    const player = this.sudoku.turnPlayer;
    if (this.racing || !player) return nothing;
    const mine = player === this.sudoku.clientId;
    return html`<li class="sdk-turn ${mine ? "mine" : ""}" id="sudokuTurn" role="status">${mine ? "Your turn" : html`<strong>${this.nameOf(player)}</strong>'s turn`} <b>${formatTime(this.sudoku.turnMs())}</b></li>`;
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

  /** The room has no puzzle: set one up (a fresh room, or nobody of an earlier game answered). */
  private emptyRoom() {
    return html`
      <main class="sdk-empty" id="sudokuEmpty">
        <div class="card"><div class="card-body">
          <h2 class="h5">Create a puzzle for room ${this.roomCode}</h2>
          <p class="text-muted">There is no puzzle in this room yet. Set one up; the others who are here or come later join it. (If you played here before and the others come back, this screen switches to their puzzle by itself.)</p>
          ${this.setupForm()}
          <button class="btn btn-primary w-100" id="sudokuStartHere" @click=${() => this.startHere()}>Create puzzle</button>
          <button class="btn btn-link w-100 mt-1" id="sudokuEmptyBack" @click=${() => this.showRoomHome()}>Back to the room</button>
        </div></div>
      </main>`;
  }

  // --- Race screens ---------------------------------------------------------------

  private puzzleLabel(ref: PuzzleRef): string {
    return `${sizeLabel(ref.size)} ${titleCase(ref.difficulty)} #${ref.number}`;
  }

  private rowTime(row: { ms: number; mistakes: number }): string {
    return `${formatTime(row.ms)}${row.mistakes ? ` + ${row.mistakes} ✗` : ""}`;
  }

  /** The list of best times: rank, name, time (with mistakes) and the total the ranking goes on. */
  private boardList(board: Pick<Board, "rows" | "count" | "rank"> | undefined, limit: number, loading: boolean, id?: string) {
    if (!board) return html`<p class="small text-muted mb-0">${loading ? "Loading the best times…" : "The best times could not be loaded."}</p>`;
    if (!board.rows.length) return html`<p class="small text-muted mb-0">Nobody has a time for this puzzle yet.</p>`;
    return html`
      <ol class="sdk-hiscores" id=${id ?? nothing}>
        ${board.rows.slice(0, limit).map((row, i) => html`
          <li class=${row.mine ? "mine" : ""}>
            <span class="sdk-rank">${i + 1}</span><span class="sdk-name">${row.name}${row.mine ? " (you)" : ""}</span>
            <small class="text-muted">${this.rowTime(row)}</small><b>${formatTime(row.score)}</b>
          </li>`)}
      </ol>
      ${board.count > limit ? html`<p class="small text-muted mb-0">${board.count} players in total${board.rank && board.rank > limit ? `; you are number ${board.rank}` : ""}.</p>` : nothing}`;
  }

  /** The clock and mistakes of the puzzle in progress, and our best time for it. */
  private raceStrip(round: Round) {
    void this.clock;
    const g = this.raceGame, me = g.players.get(g.clientId);
    const mistakes = round.scores().find(s => s.clientId === g.clientId)?.mistakes ?? 0;
    const best = g.puzzle ? loadBests()[puzzleId(g.puzzle)] : undefined;
    return html`
      <ul class="sdk-strip" data-race>
        <li data-player=${me?.name ?? ""}>
          <span class="sdk-dot" style="background: ${this.color(g.clientId)}"></span>
          <span class="sdk-name">${me?.name ?? "You"}</span>
          ${mistakes ? html`<small class="text-danger">✗${mistakes}</small>` : nothing}
          <b class="sdk-points" id="sudokuClock" role="timer">${formatTime(g.elapsedMs())}</b>
        </li>
        ${best ? html`<li class="sdk-best" title="Your best time"><i class="bi bi-trophy"></i> <b id="sudokuBest">${formatTime(raceScore(best))}</b></li>` : nothing}
        ${this.otherRacers(g.puzzle)}
      </ul>`;
  }

  /** The other players of our room, while we race: who races what, how far they are, and the times of those who are done. */
  private otherRacers(mine?: PuzzleRef) {
    if (!this.joined) return nothing;
    const rg = this.roomGame;
    return [...rg.players.values()].filter(p => p.clientId !== rg.clientId && rg.isOnline(p.clientId)).map(p => {
      const status = p.racing ? p.race : undefined, ref = parsePuzzleId(status?.puzzle);
      const same = !!ref && !!mine && puzzleId(ref) === puzzleId(mine);
      const done = status?.ms !== undefined && status.mistakes !== undefined;
      return html`
        <li class="sdk-other" data-player=${p.name} data-state=${!p.racing ? "board" : done ? "done" : "racing"}
            title=${!p.racing ? "On the shared board" : ref ? `${p.name} races ${this.puzzleLabel(ref)}` : `${p.name} is picking a puzzle`}>
          <span class="sdk-dot" style="background: ${this.color(p.clientId)}"></span>
          <span class="sdk-name">${p.name}</span>
          ${!p.racing ? html`<i class="bi bi-people"></i>`
            : done ? html`<i class="bi bi-check2"></i> <b>${formatTime(raceScore({ ms: status!.ms!, mistakes: status!.mistakes! }))}</b>${same ? nothing : html` <small>#${ref!.number}</small>`}`
            : html`<i class="bi bi-stopwatch"></i>${ref && !same ? html` <small>#${ref.number}</small>` : nothing}${status?.progress !== undefined ? html` <small>${status.progress}%</small>` : nothing}`}
        </li>`;
    });
  }

  private raceBanner() {
    const r = this.raceGame.result;
    return html`<div class="sdk-solved" role="status" id="sudokuBanner">Solved${r ? html` in <strong>${formatTime(r.ms)}</strong>${r.mistakes ? ` + ${r.mistakes} × ${RACE_PENALTY_MS / 1000} s` : ""}` : nothing}${this.raceGame.improved ? " · new best!" : ""}</div>`;
  }

  /**
   * The ranking of the room on the puzzle we raced: the server's, with the results the others of the room
   * announced (and our own) added at once, so that it does not wait for the server to know them.
   */
  private roomBoard(board: Board | undefined): Pick<Board, "rows" | "count" | "rank"> | undefined {
    if (!this.joined) return undefined;
    const g = this.raceGame, ref = g.puzzle, rg = this.roomGame;
    const rows = [...(board?.room?.rows ?? [])];
    if (ref) {
      const pid = puzzleId(ref);
      const add = (name: string, entry: { ms: number; mistakes: number }, mine: boolean) => {
        const score = raceScore(entry), at = rows.findIndex(row => (mine ? row.mine : row.name === name && !row.mine));
        if (at >= 0) {
          if (score < rows[at].score) rows[at] = { ...rows[at], ...entry, score };
        } else rows.push({ name, ...entry, score, ...(mine ? { mine: true } : {}) });
      };
      if (g.result) add(g.name || "You", g.result, true);
      for (const p of this.onlinePlayers()) {
        const r = p.race;
        if (p.clientId === rg.clientId || !p.racing || r?.puzzle !== pid || r.ms === undefined || r.mistakes === undefined) continue;
        add(p.name, { ms: r.ms, mistakes: r.mistakes }, false);
      }
    }
    if (!rows.length) return board?.room;
    rows.sort((a, b) => a.score - b.score || a.ms - b.ms);
    const at = rows.findIndex(row => row.mine);
    return { rows, count: rows.length, ...(at >= 0 ? { rank: at + 1 } : {}) };
  }

  /** In place of the controls once the puzzle is solved: the result, the best times and what to do next. */
  private raceDonePanel() {
    const g = this.raceGame, r = g.result;
    const board = g.board;
    // In a room the ranking is the room's; the overall place is mentioned next to it.
    const room = this.roomBoard(board);
    let rows = (room ?? board)?.rows.map((row, i) => ({ row, rank: i + 1 })) ?? [];
    // Our own result is on the list at once; the others follow when the server has answered.
    if (!board && r) rows = [{ row: { name: g.name || "You", mine: true, ms: r.ms, mistakes: r.mistakes, score: raceScore(r) }, rank: 1 }];
    // The first places, and we ourselves when we are further down.
    const mine = rows.find(x => x.row.mine);
    rows = rows.length > 3 ? (mine && mine.rank > 3 ? [...rows.slice(0, 2), mine] : rows.slice(0, 3)) : rows;
    return html`
      <section class="sdk-done" id="sudokuDone" aria-label="Result">
        <div class="sdk-done-head" id="sudokuResult">
          ${r ? html`<b>${formatTime(raceScore(r))}</b>${r.mistakes ? html` <small class="text-muted">(${formatTime(r.ms)} + ${r.mistakes} × ${RACE_PENALTY_MS / 1000} s)</small>` : nothing}` : nothing}
          ${room?.rank ? html` · <span id="sudokuRoomRank">number ${room.rank} of ${room.count} in the room</span>` : nothing}
          ${board?.rank ? html` · <span id="sudokuRank">number ${board.rank} of ${board.count}${room ? " overall" : ""}</span>` : nothing}
          ${g.unsent ? html` · <span class="text-warning" id="sudokuUnsent">not sent yet, kept for later</span>` : nothing}
        </div>
        <ol class="sdk-done-scores" id="sudokuRaceBoard">
          ${rows.length ? rows.map(({ row, rank }) => html`
            <li data-done-player=${row.name} class=${row.mine ? "mine" : ""}>
              <span class="sdk-rank">${rank}</span>
              <span class="sdk-name">${row.name}${row.mine ? " (you)" : ""}</span>
              <small class="text-muted">${this.rowTime(row)}</small><b class="sdk-total">${formatTime(row.score)}</b>
            </li>`) : html`<li class="text-muted">${board ? "No times yet." : g.unsent ? "The best times are not available." : "Loading the best times…"}</li>`}
          ${rows.length && !board ? html`<li class="text-muted" id="sudokuBoardLoading">${g.unsent ? "The other times are not available." : "Loading the other times…"}</li>` : nothing}
        </ol>
        <div class="sdk-done-actions">
          <button type="button" class="sdk-btn" id="sudokuMenu" aria-label="Menu and best times" title="Menu and best times" @click=${() => this.openMenu()}><i class="bi bi-list"></i></button>
          <button type="button" class="sdk-btn" id="sudokuRacePick" aria-label="Pick another puzzle" title="Pick another puzzle" @click=${() => this.pickPuzzle()}><i class="bi bi-grid-3x3-gap"></i></button>
          <button type="button" class="sdk-btn" id="sudokuRaceRetry" aria-label="Play this puzzle again" title="Play this puzzle again" @click=${() => this.retryPuzzle()}><i class="bi bi-arrow-repeat"></i></button>
          <button type="button" class="sdk-btn sdk-start" id="sudokuRaceNext" @click=${() => this.nextRacePuzzle()}>Next puzzle</button>
        </div>
      </section>`;
  }

  private raceMenuDialog(round: Round) {
    const g = this.raceGame, ref = g.puzzle;
    return html`
      <dialog class="sdk-menu" @close=${() => (this.menuOpen = false)} @click=${(e: MouseEvent) => e.target === e.currentTarget && this.menu?.close()}>
        <div class="sdk-menu-body">
          <div class="d-flex align-items-center gap-2 mb-3">
            <h2 class="h5 mb-0">Race${ref ? html` <strong id="sudokuRaceTitle">${this.puzzleLabel(ref)}</strong>` : nothing}</h2>
            <button class="btn btn-sm btn-outline-secondary ms-auto" aria-label="Close" @click=${() => this.menu?.close()}><i class="bi bi-x-lg"></i></button>
          </div>
          <p class="small text-muted mb-2">Your time plus ${RACE_PENALTY_MS / 1000} seconds for every mistake counts. Everybody races the same puzzle.</p>
          ${this.roomBoard(g.board) ? html`
            <h3 class="h6">In room ${this.roomCode}</h3>
            <div class="mb-3" id="sudokuRaceRoomMenu">${this.boardList(this.roomBoard(g.board), 10, false)}</div>` : nothing}
          <h3 class="h6">${this.roomBoard(g.board) ? "Everybody" : "Best times"}</h3>
          <div class="mb-3" id="sudokuRaceBoardMenu">${this.boardList(g.board, 10, g.loading)}</div>
          ${this.hintsBlock(round)}
          ${ref ? this.shareRoomBox() : nothing}
          ${ref ? html`<button class="btn btn-outline-primary w-100 mb-2" id="sudokuRaceShare" @click=${() => this.shareRace(ref)}>
            <i class="bi ${this.copied === "race" ? "bi-check2" : "bi-share"}"></i> ${this.copied === "race" ? "Link copied" : "Share this puzzle"}</button>` : nothing}
          <div class="d-flex gap-2 mb-2">
            <button class="btn btn-outline-primary flex-grow-1" id="sudokuRacePickMenu" @click=${() => this.pickPuzzle()}><i class="bi bi-grid-3x3-gap"></i> Pick another</button>
            <button class="btn btn-outline-danger flex-grow-1" id="sudokuRaceRetryMenu" @click=${() => this.retryPuzzle()}><i class="bi bi-arrow-repeat"></i> Restart</button>
          </div>
          ${this.joined ? html`<button class="btn btn-outline-secondary w-100 mb-3" id="sudokuBackToRoom" @click=${() => this.closeRace()}><i class="bi bi-people"></i> Back to the room</button>` : nothing}
          <div class="d-flex gap-2">
            ${this.joined ? nothing : html`<button class="btn btn-outline-secondary flex-grow-1" id="sudokuRaceLeave" aria-label="Back to the lobby" title="Back to the lobby" @click=${() => this.closeRace()}><i class="bi bi-box-arrow-left"></i></button>`}
            <a href="/" class="btn btn-outline-secondary flex-grow-1" aria-label="Back to home" title="Back to home"><i class="bi bi-house"></i></a>
          </div>
        </div>
      </dialog>`;
  }

  // --- Past solves --------------------------------------------------------------

  /** Writes the puzzle on a board into the history once we play it, and its time once it is solved. */
  private remember(game: SudokuService) {
    const round = game.round, race = game === this.raceGame;
    const spec = race ? undefined : this.roomGame.spec;
    if (!round || (race ? !this.raceGame.puzzle : !spec)) return;
    const me = game.clientId, snapshot = round.snapshot();
    const mine = snapshot.claims.some(c => c[1] === me) || snapshot.mistakes.some(m => m[0] === me);
    if (!mine) return;
    const query = race ? `race=${puzzleId(this.raceGame.puzzle!)}` : puzzleQuery(spec!);
    let solve;
    if (race ? this.raceGame.result : round.isComplete()) {
      let id = this.solveIds.get(round);
      if (!id) this.solveIds.set(round, (id = race ? `race:${Date.now()}` : `${this.roomCode}:${round.key}`));
      const result = race ? this.raceGame.result! : undefined;
      solve = {
        id, at: Date.now(),
        ms: result ? raceScore(result) : Math.round(this.roomGame.playedMs()),
        mistakes: result ? result.mistakes : snapshot.mistakes.find(m => m[0] === me)?.[1] ?? 0,
        players: new Set(snapshot.claims.map(c => c[1]).filter(by => by !== SHARED_BY)).size
      };
    }
    recordPlay(query, solve);
  }

  private openHistory() {
    this.selection = [];
    this.past = true;
  }

  private closeHistory() {
    history.back();
  }

  /** Plays a puzzle of the history again: a race as a race, any other in a new room of one's own. */
  private replay(query: string) {
    if (!this.name.trim()) return;
    this.past = false;
    const params = new URLSearchParams(query);
    const ref = parsePuzzleId(params.get("race"));
    if (ref) {
      this.openRace(false);
      this.playPuzzle(ref);
      return;
    }
    this.linked = parsePuzzleLink(params);
    this.startLinked();
  }

  private pastTitle(query: string): string {
    const params = new URLSearchParams(query);
    const ref = parsePuzzleId(params.get("race"));
    if (ref) return `${this.puzzleLabel(ref)} · race`;
    const spec = parsePuzzleLink(params)!.spec;
    return `${sizeLabel(spec.size)} ${levelLabel(spec)}`;
  }

  private pastRow(p: PastPuzzle) {
    const named = !!this.name.trim();
    const date = (at: number) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
    const best = p.solves.reduce<number | undefined>((b, s) => (b === undefined ? s.ms : Math.min(b, s.ms)), undefined);
    return html`
      <li class="list-group-item" data-past=${p.query}>
        <div class="d-flex align-items-center gap-2">
          <div class="flex-grow-1">
            <strong>${this.pastTitle(p.query)}</strong>
            <div class="small text-muted">${p.at ? date(p.at) : "Earlier"} · ${best === undefined ? "not solved" : html`best <b class="sdk-past-best">${formatTime(best)}</b>`}</div>
          </div>
          <button type="button" class="btn btn-sm btn-primary sdk-replay" ?disabled=${!named} @click=${() => this.replay(p.query)}><i class="bi bi-arrow-repeat"></i> Play again</button>
        </div>
        ${p.solves.length ? html`<ul class="small text-muted mb-0 mt-1 ps-3 sdk-solves">
          ${p.solves.map(s => html`<li>${formatTime(s.ms)}${s.at ? ` · ${date(s.at)}` : ""}${s.mistakes ? ` · ${s.mistakes} ${s.mistakes === 1 ? "mistake" : "mistakes"}` : ""}${s.players ? ` · ${s.players} players` : ""}</li>`)}
        </ul>` : nothing}
      </li>`;
  }

  private historyView() {
    const rows = withRaceBests(loadHistory(), loadBests());
    return html`
      <div class="container py-4 sdk-lobby" id="sudokuHistory">
        <div class="d-flex justify-content-between align-items-center mb-3 gap-2">
          <h1 class="mb-0">Past solves</h1>
          <button type="button" class="btn btn-outline-secondary btn-sm" id="sudokuHistoryBack" @click=${() => this.closeHistory()}>Back</button>
        </div>
        <p class="small text-muted">The puzzles you played in this browser. <em>Play again</em> starts one empty: a race against the clock, any other in a new room.</p>
        ${this.name.trim() ? nothing : html`<p class="form-text">Set your name first to play one.</p>`}
        ${rows.length ? html`<ul class="list-group">${rows.map(p => this.pastRow(p))}</ul>` : html`<p class="text-muted" id="sudokuHistoryEmpty">Nothing yet: a puzzle shows up here once you have filled in a digit.</p>`}
      </div>`;
  }

  /** The choice of puzzles: a set (grid and difficulty) of numbered puzzles with the best times. */
  private racePicker() {
    if (this.boardOf) return this.boardCard(this.boardOf.ref, this.boardOf.board, this.boardOf.failed);
    const bests = loadBests();
    const refs = puzzleSet(this.setSize, this.setDifficulty);
    const racedNow = this.joined ? this.racedNow() : [];
    const running = this.raceGame.puzzle && !this.raceGame.result && this.raceGame.round ? this.raceGame.puzzle : undefined;
    return html`
      <main class="sdk-pick" id="sudokuPicker">
        <div class="card"><div class="card-body">
          <h2 class="h5"><i class="bi bi-stopwatch"></i> Race the clock</h2>
          ${running ? html`
            <div class="alert alert-primary d-flex align-items-center gap-2 py-2" id="sudokuInProgress">
              <span class="flex-grow-1"><i class="bi bi-pause-circle"></i> ${this.puzzleLabel(running)} · <b>${formatTime(this.raceGame.elapsedMs())}</b>, waiting</span>
              <button class="btn btn-sm btn-primary" id="sudokuContinue" @click=${() => this.continuePuzzle()}>Continue</button>
            </div>` : nothing}
          <p class="small text-muted">Solve a puzzle as fast as you can. Every puzzle is the same for everybody, so the times can be compared. Each mistake adds ${RACE_PENALTY_MS / 1000} seconds. Play a puzzle again to improve your time.</p>
          ${this.choice("Grid", SET_SIZES, this.setSize, sizeLabel, v => this.pickSet(v, this.setDifficulty), "sudokuSetSize")}
          ${this.choice("Difficulty", DIFFICULTIES, this.setDifficulty, titleCase, v => this.pickSet(this.setSize, v), "sudokuSetDifficulty")}
          <ol class="sdk-puzzles" id="sudokuPuzzles">
            ${refs.map((ref, i) => {
              const info = this.summary?.numbers[i];
              const local = bests[puzzleId(ref)];
              // Our own best of this browser counts at once, also when the server does not know it (yet).
              const own = info?.own && local ? (raceScore(local) < raceScore(info.own) ? local : info.own) : info?.own ?? local;
              const best = own && (!info?.best || raceScore(own) < info.best.score) && this.name.trim() ? { score: raceScore(own), name: this.name.trim() } : info?.best;
              return html`
                <li class="sdk-puzzle-item">
                  <button type="button" class="sdk-puzzle" data-number=${ref.number} @click=${() => this.playPuzzle(ref)}>
                    <b>#${ref.number}</b>
                    <span class="sdk-you">${own ? formatTime(raceScore(own)) : "–"}</span>
                    <small>${best ? html`${formatTime(best.score)} ${best.name}` : this.summary ? "no times" : "…"}</small>
                  </button>
                  ${this.racersMark(ref, racedNow)}
                  <button type="button" class="sdk-board-btn" data-board=${ref.number} aria-label=${`Everybody's times of puzzle ${ref.number}`} title="Everybody's times" @click=${() => this.openBoard(ref)}><i class="bi bi-trophy"></i> ${info?.count ? `${info.count} ${info.count === 1 ? "time" : "times"}` : "Times"}</button>
                </li>`;
            })}
          </ol>
          <p class="form-text mt-0">Big time: your best. Below it: the best time of everybody and whose it is. Tap <i class="bi bi-trophy"></i> under a puzzle to see everybody's times. The times update by themselves.${this.summary ? "" : " Loading the best times…"}</p>
          ${this.shareRoomBox()}
          <button class="btn btn-outline-primary w-100" id="sudokuPickShare" @click=${() => this.shareSet()}><i class="bi ${this.copied === "race" ? "bi-check2" : "bi-share"}"></i> ${this.copied === "race" ? "Link copied" : "Share this page"}</button>
          <button class="btn btn-link w-100" id="sudokuPickBack" @click=${() => this.closeRace()}>${this.joined ? "Back to the room" : "Back to the lobby"}</button>
        </div></div>
      </main>`;
  }

  /** The best times of one puzzle, over the choice of puzzles. */
  private boardCard(ref: PuzzleRef, board?: Board, failed = false) {
    return html`
      <main class="sdk-pick" id="sudokuBoardCard">
        <div class="card"><div class="card-body">
          <h2 class="h5"><i class="bi bi-trophy"></i> ${this.puzzleLabel(ref)}</h2>
          ${this.boardList(board, 20, !failed, "sudokuBoardList")}
          <div class="mt-3">${this.shareRoomBox()}</div>
          <button class="btn btn-outline-primary w-100" id="sudokuBoardShare" @click=${() => this.shareRace(ref)}><i class="bi ${this.copied === "race" ? "bi-check2" : "bi-share"}"></i> ${this.copied === "race" ? "Link copied" : "Share this puzzle"}</button>
          <button class="btn btn-primary w-100 mt-2" id="sudokuBoardPlay" @click=${() => this.playPuzzle(ref)}>Play this puzzle</button>
          <button class="btn btn-link w-100 mt-1" id="sudokuBoardClose" @click=${() => (this.boardOf = undefined)}>Back to the puzzles</button>
        </div></div>
      </main>`;
  }

  /** The back button of the header: one screen up. */
  private backButton() {
    const view = this.onWhichScreen();
    let label: string, icon: string, go: () => void;
    if (view === "puzzle") [label, icon, go] = ["Puzzles", "bi-grid-3x3-gap", () => this.pickPuzzle()];
    else if (view === "overview") [label, icon, go] = this.joined ? ["Room", "bi-chevron-left", () => this.closeRace()] : ["Lobby", "bi-chevron-left", () => this.closeRace()];
    else if (view === "board") [label, icon, go] = ["Room", "bi-chevron-left", () => this.showRoomHome()];
    else return nothing;
    return html`<button type="button" class="sdk-back" id="sudokuBack" data-to=${view === "puzzle" ? "overview" : view === "board" || this.joined ? "room" : "lobby"} aria-label=${`Back to ${label}`} title=${`Back to ${label}`} @click=${go}><i class="bi ${icon}"></i><span class="sdk-back-label"> ${label}</span></button>`;
  }

  /** The start page of a room: play together on the shared board, or race the clock. */
  private roomHomeView() {
    const g = this.roomGame, status = g.status, spec = g.spec;
    const running = this.raceGame.puzzle && !this.raceGame.result && this.raceGame.round ? this.raceGame.puzzle : undefined;
    const racing = this.racedNow();
    const racers = racing.reduce((n, r) => n + r.players.length, 0);
    let info: string, action: string;
    if (g.empty || (!spec && !g.round)) [info, action] = g.empty ? ["Nobody has a puzzle here yet. Set one up for the room.", "Set up a game"] : ["Looking for the players of this room…", "Play together"];
    else if (status === "waiting" || status === "countdown") [info, action] = [`A game is about to start: ${sizeLabel(spec!.size)}, ${levelLabel(spec!)}.`, "Join the game"];
    else if (status === "finished") [info, action] = ["The last puzzle is solved.", "See the result"];
    else [info, action] = [`A puzzle is in progress: ${sizeLabel(spec!.size)}, ${levelLabel(spec!)}${spec!.seriesTotal > 1 ? `, puzzle ${spec!.seriesIndex} of ${spec!.seriesTotal}` : ""}.`, "Join the puzzle"];
    return html`
      <main class="sdk-home" id="sudokuRoomHome">
        <div class="card"><div class="card-body">
          <h2 class="h5"><i class="bi bi-people"></i> Play together</h2>
          <p class="text-muted" id="sudokuTogetherInfo">One shared board: everybody solves the same puzzle and scores points. ${info}</p>
          <button class="btn btn-primary w-100" id="sudokuTogether" @click=${() => (this.roomHome = false)}>${action}</button>
        </div></div>
        <div class="card"><div class="card-body">
          <h2 class="h5"><i class="bi bi-stopwatch"></i> Race the clock</h2>
          <p class="text-muted" id="sudokuRaceInfo">Solve a puzzle alone against the clock and compare times.${racers ? ` ${racers === 1 ? "One player is" : `${racers} players are`} racing now.` : ""}</p>
          ${running ? html`<button class="btn btn-primary w-100 mb-2" id="sudokuHomeContinue" @click=${() => this.openRace(false)}><i class="bi bi-play-fill"></i> Continue ${this.puzzleLabel(running)} · ${formatTime(this.raceGame.elapsedMs())}</button>` : nothing}
          <button class="btn ${running ? "btn-outline-primary" : "btn-primary"} w-100" id="sudokuHomeRace" @click=${() => this.openRace(true)}>Race overview</button>
        </div></div>
        <button class="btn btn-outline-secondary w-100 mb-2" id="sudokuHomePast" @click=${() => this.openHistory()}><i class="bi bi-clock-history"></i> Past solves</button>
        <div class="d-flex gap-2">
          <button class="btn btn-outline-secondary flex-grow-1" id="sudokuHomeInvite" @click=${() => this.copyInvite()}><i class="bi ${this.inviteCopied ? "bi-check2" : "bi-link-45deg"}"></i> ${this.inviteCopied ? "Link copied" : "Copy invite link"}</button>
          <button class="btn btn-outline-secondary flex-grow-1" id="sudokuHomeLeave" @click=${() => this.exitRoom()}><i class="bi bi-box-arrow-left"></i> Leave room</button>
        </div>
      </main>`;
  }

  render() {
    if (this.past) return this.historyView();
    if (!this.joined && !this.racing) return this.lobbyView();
    const racing = this.racing;
    const home = this.joined && !racing && this.roomHome;
    const overview = this.onOverview;
    const round = home || overview ? undefined : this.sudoku.round, spec = this.sudoku.spec;
    const status = this.sudoku.status;
    const waiting = !racing && !home && (status === "waiting" || status === "countdown");
    const online = [...this.roomGame.players.keys()].filter(id => this.roomGame.isOnline(id)).length;
    return html`
      <div class="sdk-app" @pointerdown=${this.onBackgroundDown}>
        <header class="sdk-head">
          ${this.backButton()}
          <h1>Sudoku</h1>
          ${racing
            ? html`<span class="sdk-room" id="sudokuRaceChip" title="Race the clock">Race${this.raceGame.puzzle && !overview ? html` · ${sizeLabel(this.raceGame.puzzle.size)} ${titleCase(this.raceGame.puzzle.difficulty)} #${this.raceGame.puzzle.number}` : nothing}</span>`
            : html`<span class="sdk-room" title="Room code">${this.roomCode}</span>`}
          ${!racing && !home && spec && spec.seriesTotal > 1 ? html`<span class="sdk-room" id="sudokuSeries" title="Series"><span class="sdk-wide">Puzzle </span>${spec.seriesIndex}/${spec.seriesTotal}</span>` : nothing}
          ${racing && !this.joined ? nothing : html`<button type="button" class="badge rounded-pill border-0 text-bg-${signalr().connected ? "success" : "warning"}" id="sudokuOnline" aria-haspopup="dialog" title="Who is here"
              @click=${() => this.openPlayers()}>
            ${signalr().connected ? `${online} online` : "Connecting…"}
          </button>`}
          ${round && !waiting ? this.strip(round) : nothing}
        </header>
        ${home ? this.roomHomeView() : overview ? this.racePicker() : !round || !spec ? this.sudoku.empty ? this.emptyRoom() : html`<p class="text-muted p-3" id="sudokuLooking">Looking for players in room <strong>${this.roomCode}</strong>…</p>`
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
        ${this.joined && this.playersOpen ? this.playersDialogView() : nothing}
      </div>`;
  }
}
