import { UserType } from "@/engine/messages";
import { Emitter, newId, Value } from "@/engine/observable";
import { signalr } from "@/engine/signalr";
import { Round, supersedes, SHARED_BY, type Difficulty, type EntryRecord, type FillResult, type RuleMode, cleanTurn, type Turn } from "./sudoku.logic";
import type { PuzzleLink } from "./sudoku.link";
import type { SavedSession } from "./sudoku.session";
import {
  COUNTDOWN_MS, firstSpec, leaderMove, leaderOf, turnOf, mergeResults, nextSpec, recordResult, newGameSpec, firstN, roundFromSpec, totalsFrom,
  type Member, type Phase, type Results, type RoundSpec, type Setup
} from "./sudoku.series";
import {
  cleanLobbyGame, cleanPhase, cleanPlayer, cleanResults, cleanRoundId, cleanScoresFrom, cleanSnapshot, cleanSpec, isId, isInt, MAX_NAME_LENGTH, resultsToWire,
  type AnnouncePayload, type FillFeedback, type FillPayload, type LobbyGame, type PhasePayload, type RaceStatus, type SudokuPlayer, type SyncPayload
} from "./sudoku.wire";

export type { FillFeedback, LobbyGame, SudokuPlayer };

// Namespaced SignalR message types for Multiplayer Sudoku. Room messages carry
// the room code in `gameid`; handlers ignore other rooms and our own messages.
export const SudokuOps = {
  announce: "sudoku.announce", // heartbeat / join: who I am, which puzzle I play, am I ready
  query: "sudoku.query", // a newcomer asks everyone to announce and sync
  leave: "sudoku.leave",
  sync: "sudoku.sync", // full state: puzzle, entries, mistakes, players, phase, series results
  newGame: "sudoku.newgame", // someone started a new puzzle (single-puzzle games)
  resetScores: "sudoku.resetscores", // scores count from a puzzle number on
  phase: "sudoku.phase", // the leader starts or calls off the countdown, or starts the game
  fill: "sudoku.fill", // a player tries a digit in a cell
  cursor: "sudoku.cursor" // a player selected a cell
} as const;

// Lobby messages have no room: every client on the Sudoku page hears them.
export const LobbyOps = {
  game: "sudoku.lobby.game", // the leader of a game announces it (every few seconds and when it changes)
  closed: "sudoku.lobby.closed", // the last player left
  query: "sudoku.lobby.query" // a lobby viewer asks games to announce themselves
} as const;

const HEARTBEAT_MS = 5000;
const PEER_TIMEOUT_MS = 15000;
const FIRST_ROUND_DELAY_MS = 1500;
const randomSeed = () => Math.floor(Math.random() * 0x100000000);

/** What the player sees of the game as a whole. */
export type Status = "waiting" | "countdown" | "playing" | "between" | "finished";

function newRoomCode(): string {
  return Math.random().toString(36).substring(2, 6).toUpperCase().padEnd(4, "X");
}

/**
 * A Sudoku game (room) on top of the shared SignalR client. There is no server
 * state: every player keeps the full state and broadcasts changes (see
 * sudoku.logic.ts for why the digits converge). Around the puzzles:
 *  - a game has a setup (grid size, start together or free, one puzzle or five);
 *  - a game that starts together waits in "waiting" until everybody is ready, then
 *    the leader (the oldest player) starts a 5 second "countdown", then "playing";
 *  - the puzzles of a series have seeds derived from one base seed, so everybody
 *    moves on to the next puzzle by itself, 5 seconds after one is solved;
 *  - a newcomer asks the room for a sync; if nobody answers within a moment the
 *    room counts as empty (`empty`): the newcomer waits for a player of the earlier
 *    game to come back, or starts a new game in the room (`startHere`). The setup
 *    of an earlier game is only known to its players, so no puzzle is guessed.
 */
export class SudokuService {
  /** Fixed for a browser's room session (restored from storage after a page change). */
  clientId = newId();
  room?: string;
  name = "";
  spec?: RoundSpec;
  round?: Round;
  phase: Phase = "playing";
  /** Counts phase changes made by the leader; the higher one wins. */
  epoch = 0;
  ready = false;
  /** This player is busy with a race instead of the shared board (the room is told). */
  racing = false;
  /** The puzzle of that race (`puzzleId`), and our id on the race times server (set by the page). */
  raceStatus?: RaceStatus;
  racerId?: string;
  results: Results = {};
  /**
   * The puzzle number from which points count: "Reset scores" and a new game that starts from zero raise
   * it. Everybody keeps the highest value they hear of, so players that were away catch up.
   */
  scoresFrom = 0;
  /** When the countdown (or the pause between two puzzles) ends. */
  endsAt?: number;
  readonly players = new Map<string, SudokuPlayer>();
  readonly cursors = new Map<string, number>();
  /** Bumped on every change of room state; views re-render on it. */
  readonly version = new Value(0);
  readonly feedback = new Emitter<FillFeedback>();
  /** A different puzzle replaced the previous one (new game, next in a series, or sync). */
  readonly roundChanged = new Emitter<void>();

  /** Nobody answered the newcomer's sync request: the room has no game to show (yet). */
  empty = false;

  private joinedAt = 0;
  /** When the puzzle on the board began to be played (on our own clock), and when it was solved. */
  private playStart?: number;
  private playEnd?: number;
  /** Since when the app has been out of sight: the clocks stand still at that moment. */
  private idleSince?: number;
  /** The turn going on (a key of puzzle, turn number and player) and when we saw it begin, on our own clock. */
  private turn?: { key: string; since: number };
  /** The turn of the saved session: taken up again when the game still is at it. */
  private savedTurn?: { key: string; since: number };
  private lastSeen = new Map<string, number>();
  private online = new Set<string>();
  private timer?: number;
  private lastQuery = 0;
  private lastHeartbeat = 0;
  private lastLobby = 0;
  private lastLobbyKey = "";
  /** The puzzle whose result is already in `results`. */
  private recorded?: string;
  private client = signalr();

  constructor() {
    const c = this.client;
    c.on<AnnouncePayload>(SudokuOps.announce, m => this.onAnnounce(m.gameid, m.connectionid, m.payload));
    c.on(SudokuOps.query, m => {
      if (this.accepts(m.gameid, m.connectionid)) {
        this.announce();
        this.sendSync();
      }
    });
    c.on<{ clientId: string }>(SudokuOps.leave, m => {
      if (this.accepts(m.gameid, m.connectionid) && isId(m.payload?.clientId)) this.markOffline(m.payload!.clientId);
    });
    c.on<SyncPayload>(SudokuOps.sync, m => this.onSync(m.gameid, m.connectionid, m.payload));
    c.on<RoundSpec & { scoresFrom?: number }>(SudokuOps.newGame, m => {
      const spec = this.accepts(m.gameid, m.connectionid) ? cleanSpec(m.payload) : undefined;
      if (spec) this.raiseScoresFrom(cleanScoresFrom(m.payload?.scoresFrom));
      // A new game of the room: nobody is ready yet for it.
      if (spec && this.adopt(spec)) this.resetReady();
    });
    c.on<{ from: number }>(SudokuOps.resetScores, m => {
      if (this.accepts(m.gameid, m.connectionid) && this.raiseScoresFrom(cleanScoresFrom(m.payload?.from))) this.changed();
    });
    c.on<PhasePayload>(SudokuOps.phase, m => {
      const phase = this.accepts(m.gameid, m.connectionid) ? cleanPhase(m.payload?.phase, m.payload?.epoch) : undefined;
      if (phase && this.applyPhase(phase.phase, phase.epoch)) this.changed();
    });
    c.on<FillPayload>(SudokuOps.fill, m => this.onFill(m.gameid, m.connectionid, m.payload));
    c.on<{ clientId: string; cell: number }>(SudokuOps.cursor, m => {
      if (!this.accepts(m.gameid, m.connectionid) || !isId(m.payload?.clientId) || !isInt(m.payload?.cell)) return;
      if (m.payload.cell >= 0 && m.payload.cell < 81) this.cursors.set(m.payload.clientId, m.payload.cell);
      else this.cursors.delete(m.payload.clientId);
      this.changed();
    });
    c.on(LobbyOps.query, () => {
      if (this.room && this.isLeader) this.announceLobby();
    });

    // Messages only reach clients that are connected at that moment: say hello
    // again whenever our connection (re)connects or the tab comes back.
    c.state.subscribe(() => {
      if (c.connected && this.room) this.hello();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") this.stopClocks();
      else {
        this.startClocks();
        if (this.room) this.hello();
      }
    });
    window.addEventListener("pagehide", () => this.leave());
  }

  get connected(): boolean {
    return this.client.connected;
  }

  /** The player's position in join order; stable for everyone, used for colors. */
  playerIndex(clientId: string): number {
    const ordered = [...this.players.values()].sort((a, b) => a.joinedAt - b.joinedAt || (a.clientId < b.clientId ? -1 : 1));
    return Math.max(0, ordered.findIndex(p => p.clientId === clientId));
  }

  isOnline(clientId: string): boolean {
    return clientId === this.clientId || this.online.has(clientId);
  }

  /** Players that are here now, ourselves included. */
  get members(): Member[] {
    return [...this.players.values()].filter(p => this.isOnline(p.clientId)).map(p => ({
      clientId: p.clientId, joinedAt: p.joinedAt, ready: p.clientId === this.clientId ? this.ready : p.ready,
      racing: p.clientId === this.clientId ? this.racing : p.racing
    }));
  }

  get isLeader(): boolean {
    return leaderOf(this.members) === this.clientId;
  }

  /** Where the game is: waiting/countdown before the first puzzle, playing, between two puzzles of a series, or over. */
  get status(): Status {
    if (this.phase !== "playing") return this.phase;
    if (!this.round?.isComplete()) return "playing";
    return this.spec && this.spec.seriesIndex < this.spec.seriesTotal ? "between" : "finished";
  }

  /**
   * The time spent on the puzzle of the board: it runs from the moment the puzzle is playable (for a game that
   * starts together: when the countdown ends) and stops when the puzzle is solved. Players share it by telling
   * each other how long the puzzle has been going (see `SyncPayload.playedMs`), so clocks that differ do not matter.
   * It stands still while the app is out of sight; back again, we take over the time of those who played on.
   */
  playedMs(): number {
    if (this.playStart === undefined || this.phase !== "playing" || !this.round || this.opening) return 0;
    return Math.max(0, (this.playEnd ?? this.clockNow()) - this.playStart);
  }

  /** The time our clocks are at: now, or the moment the app went out of sight. */
  private clockNow(): number {
    return this.idleSince ?? Date.now();
  }

  /** Stops the clocks: the app went out of sight, or we leave the room. */
  private stopClocks(): void {
    if (!this.room || this.idleSince !== undefined) return;
    this.idleSince = Date.now();
    this.changed(); // the session is saved with the moment the clocks stopped
  }

  /** Lets the clocks go on from where they were. */
  private startClocks(): void {
    if (this.idleSince === undefined) return;
    const idle = Math.max(0, Date.now() - this.idleSince);
    this.idleSince = undefined;
    if (this.playStart !== undefined) this.playStart += idle;
    if (this.playEnd !== undefined) this.playEnd += idle;
    if (this.turn) this.turn = { ...this.turn, since: this.turn.since + idle };
    if (this.savedTurn) this.savedTurn = { ...this.savedTurn, since: this.savedTurn.since + idle };
    this.changed();
  }

  /** The first digit of this puzzle is still to be found, by everybody together: no turns and no clock yet. */
  get opening(): boolean {
    return !!this.spec?.turns && !!this.spec.opening && !!this.round && this.round.turnCount() === 0;
  }

  /** In a game of turns: whose turn it is now. */
  get turnPlayer(): string | undefined {
    const round = this.round;
    if (!this.spec?.turns || !round || this.status !== "playing" || this.opening) return undefined;
    return turnOf([...this.players.values()], id => this.isOnline(id) && !this.players.get(id)?.racing, round.lastMover(), this.spec.first);
  }

  /** How long the turn going on has taken. */
  turnMs(): number {
    return this.turn ? Math.max(0, this.clockNow() - this.turn.since) : 0;
  }

  /** A new turn starts to count the moment we see it. */
  private followTurn(): void {
    const round = this.round, player = this.turnPlayer;
    if (!round || !player) {
      this.turn = undefined;
      return;
    }
    const key = `${round.key}:${round.turnCount()}:${player}`;
    if (this.turn?.key === key) return;
    this.turn = { key, since: this.savedTurn?.key === key ? this.savedTurn.since : this.clockNow() };
  }

  /** Total points per player over the series so far (the current puzzle included). */
  standings(): Map<string, number> {
    // A series counts its own puzzles; otherwise the room's total over every puzzle since the last reset.
    const from = Math.max(this.scoresFrom, this.spec && this.spec.seriesTotal > 1 ? firstN(this.spec) : 0);
    return totalsFrom(this.results, from, this.spec && this.round ? { index: this.round.n, scores: this.round.scores() } : undefined);
  }

  /**
   * Sets the scores of the room to zero for everybody. Puzzles that were finished no longer count; a
   * puzzle that is still being played keeps the points made so far.
   */
  resetScores(): void {
    const round = this.round;
    if (!this.room || !round) return;
    const from = round.isComplete() ? round.n + 1 : round.n;
    if (!this.raiseScoresFrom(from)) return;
    this.send(SudokuOps.resetScores, { from });
    this.changed();
  }

  private raiseScoresFrom(from: number): boolean {
    if (from <= this.scoresFrom) return false;
    this.scoresFrom = from;
    return true;
  }

  // --- Joining and creating ---------------------------------------------------

  /** Joins a room, resuming a saved session, or creates it with `create` (this client becomes its first player). */
  join(room: string, name: string, restore?: SavedSession, create?: Setup): void {
    this.leave();
    this.room = room;
    this.name = name.trim().substring(0, MAX_NAME_LENGTH);
    this.joinedAt = restore?.joinedAt ?? Date.now();
    if (restore) this.clientId = restore.clientId;
    this.spec = undefined;
    this.round = undefined;
    this.empty = false;
    this.phase = "playing";
    this.epoch = 0;
    this.ready = restore?.ready ?? false;
    this.racing = false;
    this.raceStatus = undefined;
    this.results = {};
    this.scoresFrom = restore?.scoresFrom ?? 0;
    this.endsAt = undefined;
    this.recorded = undefined;
    this.playStart = undefined;
    this.playEnd = undefined;
    this.turn = undefined;
    this.savedTurn = undefined;
    this.idleSince = undefined;
    this.players.clear();
    this.lastSeen.clear();
    this.online.clear();
    this.cursors.clear();
    for (const player of restore?.players ?? []) this.players.set(player.clientId, player);
    this.players.set(this.clientId, { clientId: this.clientId, name: this.name, joinedAt: this.joinedAt, ready: this.ready, racing: this.racing, race: this.raceStatus, racerId: this.racerId });
    if (restore) {
      // Back in the game after a page change: continue where we left. Other
      // players' newer state (or a newer puzzle) replaces this when they answer.
      this.adopt(restore.round);
      (this.round as Round | undefined)?.merge(restore.snapshot);
      this.phase = restore.phase;
      this.epoch = restore.epoch;
      if (restore.startedAt !== undefined) this.playStart = restore.startedAt;
      if (restore.finishedAt !== undefined) this.playEnd = restore.finishedAt;
      this.savedTurn = restore.turn;
      this.idleSince = restore.idleAt;
      mergeResults(this.results, cleanResults(restore.results));
    } else if (create) {
      this.adopt(firstSpec(create, randomSeed()));
      this.phase = create.start === "together" ? "waiting" : "playing";
      this.epoch = 1;
    }
    // The time we were away does not count; a page that opens out of sight waits until it is looked at.
    if (document.visibilityState === "visible") this.startClocks();
    else this.idleSince ??= Date.now();
    this.hello();
    this.timer = window.setInterval(() => this.tick(), 500);
    this.changed();
    if (create) this.announceLobby();
  }

  /** Starts a new game in the room we joined, when nobody was there to tell us about one. */
  startHere(setup: Setup): void {
    if (!this.room || this.spec) return;
    this.begin(firstSpec(setup, randomSeed()));
  }

  /** Opens a new room with the puzzle of a shared link, with the digits that came along, and returns its code. */
  openShared(name: string, { spec, filled }: PuzzleLink): string {
    const code = this.open(name);
    this.begin(spec, filled);
    return code;
  }

  private begin(spec: RoundSpec, filled?: readonly number[]): void {
    this.empty = false;
    this.adopt(spec);
    // Merged like another player's digits: givens, and wrong digits where they cannot exist, are left out.
    if (filled) this.round!.merge({ claims: filled.flatMap((digit, cell) => (digit ? [[cell, SHARED_BY, 0, digit] as EntryRecord] : [])), mistakes: [] });
    this.phase = spec.start === "together" ? "waiting" : "playing";
    this.epoch = 1;
    this.announce();
    this.changed();
    this.announceLobby();
  }

  /** Creates a game in a new room and returns its code. */
  create(name: string, setup: Setup): string {
    const code = newRoomCode();
    this.join(code, name, undefined, setup);
    return code;
  }

  /** Opens a new room without a game (nobody can be there yet) and returns its code; the first game is set up in it with `startHere`. */
  open(name: string): string {
    const code = newRoomCode();
    this.join(code, name);
    this.empty = true;
    this.changed();
    return code;
  }

  leave(): void {
    window.clearInterval(this.timer);
    if (!this.room) return;
    this.stopClocks();
    this.send(SudokuOps.leave, { clientId: this.clientId });
    // Nobody else here: the game disappears from the lobby right away.
    if (this.members.length <= 1) this.sendLobby(LobbyOps.closed, { code: this.room });
    this.room = undefined;
    this.spec = undefined;
    this.round = undefined;
    this.endsAt = undefined;
    this.players.clear();
    this.changed();
  }

  // --- Playing ------------------------------------------------------------------

  /** Tells the room that this player went to a race (or came back to the shared board). */
  setRacing(racing: boolean, status?: RaceStatus): void {
    const race = racing ? status : undefined;
    if (this.racing === racing && JSON.stringify(this.raceStatus) === JSON.stringify(race)) return;
    this.racing = racing;
    this.raceStatus = race;
    const me = this.players.get(this.clientId);
    if (me) Object.assign(me, { racing, race });
    if (this.room) this.announce();
    this.changed();
  }

  /** Marks this player ready (or not) to start a game that starts together. */
  setReady(ready: boolean): void {
    if (!this.room || this.phase === "playing") return;
    this.ready = ready;
    const me = this.players.get(this.clientId);
    if (me) me.ready = ready;
    this.announce();
    this.changed();
  }

  /**
   * A new game for everybody in the room, with its own set-up (grid, start, series, difficulty,
   * rules): the room is set up again, like a game created in the lobby. With `zeroScores` the points
   * of the puzzles played so far no longer count.
   */
  newGame(setup: Setup, zeroScores = false): void {
    if (!this.room || !this.spec) return;
    const spec = newGameSpec(this.spec, setup, randomSeed());
    if (!this.adopt(spec)) return;
    if (zeroScores) this.raiseScoresFrom(spec.n);
    this.resetReady();
    const phase: Phase = setup.start === "together" ? "waiting" : "playing";
    this.epoch += 1;
    this.phase = phase;
    this.endsAt = undefined;
    this.send(SudokuOps.newGame, { ...spec, scoresFrom: this.scoresFrom });
    this.send<PhasePayload>(SudokuOps.phase, { phase, epoch: this.epoch });
    this.announce();
    this.changed();
    this.announceLobby();
  }

  private resetReady() {
    this.ready = false;
    for (const player of this.players.values()) player.ready = false;
  }

  /**
   * Tries `digit` in `cell` (0 erases a wrong digit in free mode, or takes back one's own right digit). Returns the
   * outcome, or undefined when nothing could be done (locked cell, nothing to erase, not playing).
   */
  fill(cell: number, digit: number): FillResult | undefined {
    const round = this.round;
    if (!round || this.phase !== "playing") return undefined;
    const takesBack = digit === 0 && round.canTakeBack(cell, this.clientId);
    if (round.isLocked(cell) && !takesBack) return undefined;
    if (digit === 0 && !takesBack && (round.mode !== "free" || round.value(cell) === 0)) return undefined;
    let turn: Turn | undefined;
    const opening = this.opening;
    if (opening) {
      // Looking for the first digit together: a wrong try costs nothing and is nobody's business.
      if (digit !== round.puzzle.solution[cell]) {
        this.feedback.emit({ cell, ok: false, mine: true });
        return "wrong";
      }
      turn = { ms: 0, seq: 1 };
    } else if (this.spec?.turns) {
      if (this.turnPlayer !== this.clientId) return undefined;
      turn = { ms: Math.round(this.turnMs()), seq: round.turnCount() + 1 };
    }
    const ts = Date.now();
    const result = round.applyFill(cell, digit, this.clientId, ts, turn);
    if (result === "ignored") return undefined;
    this.send(SudokuOps.fill, { n: round.n, seed: round.seed, clientId: this.clientId, cell, digit, ts, ...turn, gen: round.takenBack(cell) } satisfies FillPayload);
    if (opening) this.playStart = this.clockNow();
    this.feedback.emit({ cell, ok: result !== "wrong", mine: true });
    this.changed();
    return result;
  }

  /** What to keep so the same game can be resumed after leaving the page. */
  session(): Omit<SavedSession, "marks" | "savedAt"> | undefined {
    const round = this.round;
    if (!this.room || !round || !this.spec) return undefined;
    return {
      room: this.room, name: this.name, clientId: this.clientId, joinedAt: this.joinedAt,
      round: this.spec, snapshot: round.snapshot(), players: [...this.players.values()],
      phase: this.phase, epoch: this.epoch, ready: this.ready, results: resultsToWire(this.results), scoresFrom: this.scoresFrom,
      ...(this.turn ? { turn: this.turn } : {}), ...(this.playStart !== undefined ? { startedAt: this.playStart } : {}), ...(this.playEnd !== undefined ? { finishedAt: this.playEnd } : {}),
      ...(this.idleSince !== undefined ? { idleAt: this.idleSince } : {})
    };
  }

  selectCell(cell: number): void {
    this.send(SudokuOps.cursor, { clientId: this.clientId, cell });
  }

  // --- Room housekeeping ------------------------------------------------------

  private tick() {
    if (!this.room) return;
    const now = Date.now();
    let changed = false;
    if (!this.spec && !this.empty && this.client.connected && now - this.joinedAt > FIRST_ROUND_DELAY_MS) {
      // Nobody answered our sync request: there is nothing to show, and we do not guess a puzzle.
      this.empty = true;
      changed = true;
    }
    for (const id of [...this.online]) {
      if (now - (this.lastSeen.get(id) ?? 0) > PEER_TIMEOUT_MS) {
        this.markOffline(id, false);
        changed = true;
      }
    }
    if (now - this.lastHeartbeat >= HEARTBEAT_MS && this.client.connected) this.announce();

    // The leader of a game that starts together: start or call off the countdown, and start the game when it ends.
    if (this.isLeader && this.spec?.start === "together" && this.client.connected) {
      const move = leaderMove(this.phase, this.members.filter(m => !m.racing));
      if (move) this.setPhase(move);
      else if (this.phase === "countdown" && this.endsAt !== undefined && now >= this.endsAt) this.setPhase("playing");
    }
    // After a solved puzzle of a series everybody moves on by itself (the next seed is derived).
    if (this.status === "between" && this.endsAt !== undefined && now >= this.endsAt) this.advance();
    // The pause is shown as a countdown: refresh while one is running.
    if (this.endsAt !== undefined) changed = true;

    if (this.isLeader && this.client.connected && (now - this.lastLobby >= HEARTBEAT_MS || this.lobbyKey() !== this.lastLobbyKey)) this.announceLobby();
    if (changed) this.changed();
  }

  private hello() {
    if (!this.client.connected) return;
    this.announce();
    this.send(SudokuOps.query, undefined);
  }

  private announce() {
    this.lastHeartbeat = Date.now();
    const round = this.round ? { n: this.round.n, seed: this.round.seed } : undefined;
    this.send<AnnouncePayload>(SudokuOps.announce, {
      clientId: this.clientId, name: this.name, joinedAt: this.joinedAt, ready: this.ready, racing: this.racing, race: this.raceStatus, racerId: this.racerId, round, epoch: this.epoch
    });
  }

  private sendSync() {
    const round = this.round, spec = this.spec;
    if (!round || !spec) return;
    this.send<SyncPayload>(SudokuOps.sync, {
      ...spec, snapshot: round.snapshot(), players: [...this.players.values()],
      phase: this.phase, epoch: this.epoch, results: resultsToWire(this.results), scoresFrom: this.scoresFrom, playedMs: this.playedMs()
    });
  }

  private accepts(room?: string, from?: string): boolean {
    return !!this.room && room === this.room && from !== this.clientId;
  }

  private touch(player: SudokuPlayer) {
    const known = this.players.get(player.clientId);
    if (!known || known.name !== player.name || known.joinedAt !== player.joinedAt || known.ready !== player.ready || known.racing !== player.racing || JSON.stringify(known.race) !== JSON.stringify(player.race) || known.racerId !== player.racerId) this.players.set(player.clientId, player);
    this.lastSeen.set(player.clientId, Date.now());
    this.online.add(player.clientId);
  }

  private markOffline(clientId: string, notify = true) {
    this.online.delete(clientId);
    this.cursors.delete(clientId);
    if (notify) this.changed();
  }

  private onAnnounce(room?: string, from?: string, payload?: AnnouncePayload) {
    if (!this.accepts(room, from)) return;
    const player = cleanPlayer(payload);
    if (!player) return;
    const isNew = !this.online.has(player.clientId);
    this.touch(player);
    // Make sure a newcomer learns about us right away.
    if (isNew) this.announce();
    // Their heartbeat shows which puzzle and phase they have: pull newer state, push ours if theirs is stale.
    const theirs = cleanRoundId(payload?.round);
    const theirEpoch = isInt(payload?.epoch) ? payload!.epoch! : 0;
    if (theirs && this.round) {
      if (supersedes(theirs, this.round) || theirEpoch > this.epoch) this.requestSync();
      else if (supersedes(this.round, theirs) || this.epoch > theirEpoch) this.sendSync();
    } else if (!theirs && this.round) {
      this.sendSync();
    } else if (theirs && !this.round) {
      this.requestSync(); // somebody with a game turned up in a room we found empty
    }
    this.changed();
  }

  private requestSync() {
    const now = Date.now();
    if (now - this.lastQuery < 2000) return;
    this.lastQuery = now;
    this.send(SudokuOps.query, undefined);
  }

  private onSync(room?: string, from?: string, payload?: SyncPayload) {
    if (!this.accepts(room, from) || !payload) return;
    const spec = cleanSpec(payload);
    if (!spec) return;
    for (const entry of Array.isArray(payload.players) ? payload.players.slice(0, 32) : []) {
      const player = cleanPlayer(entry);
      if (player && player.clientId !== this.clientId && !this.players.has(player.clientId)) this.players.set(player.clientId, player);
    }
    this.adopt(spec);
    const opening = this.opening;
    const snapshot = cleanSnapshot(payload.snapshot);
    if (snapshot && this.round && this.round.n === spec.n && this.round.seed === spec.seed) this.round.merge(snapshot);
    mergeResults(this.results, cleanResults(payload.results));
    this.raiseScoresFrom(cleanScoresFrom(payload.scoresFrom));
    const phase = cleanPhase(payload.phase, payload.epoch);
    if (phase) this.applyPhase(phase.phase, phase.epoch);
    if (opening && !this.opening) this.playStart = this.clockNow();
    this.shareClock(spec, payload.playedMs);
    this.changed();
  }

  /** Takes over how long the others have been on the puzzle when that is more than we think: the earliest start counts. */
  private shareClock(spec: RoundSpec, playedMs: unknown) {
    const round = this.round;
    if (!round || round.n !== spec.n || round.seed !== spec.seed || this.phase !== "playing") return;
    if (!isInt(playedMs) || playedMs <= 0 || playedMs > 24 * 60 * 60 * 1000) return;
    // Also after the last digit: we may have been away while the others finished.
    const start = (this.playEnd ?? this.clockNow()) - playedMs;
    if (this.playStart === undefined || start < this.playStart) this.playStart = start;
  }

  private onFill(room?: string, from?: string, payload?: FillPayload) {
    if (!this.accepts(room, from) || !payload || !this.round || this.phase !== "playing") return;
    const id = cleanRoundId(payload);
    if (!id || !isId(payload.clientId) || !isInt(payload.cell) || !isInt(payload.digit) || !isInt(payload.ts)) return;
    // A player who is ahead of us already works on the next puzzle of the series: catch up first.
    const next = this.spec && nextSpec(this.spec);
    if (next && this.round.isComplete() && id.n === next.n && id.seed === next.seed) this.advance();
    if (!this.round || id.n !== this.round.n || id.seed !== this.round.seed) return;
    const opening = this.opening;
    const result = this.round.applyFill(payload.cell, payload.digit, payload.clientId, payload.ts, cleanTurn(payload.ms, payload.seq), payload.gen ?? 0);
    if (result === "ignored") return;
    if (opening && !this.opening) this.playStart = this.clockNow();
    this.feedback.emit({ cell: payload.cell, ok: result !== "wrong", mine: false });
    this.changed();
  }

  /** Switches to `spec` when it replaces the current puzzle (or there is none). */
  /** Switches to `spec` when it is newer than what we have; false when it is not. */
  protected adopt(spec: RoundSpec): boolean {
    if (this.round && !supersedes(spec, this.round)) return false;
    this.spec = spec;
    this.empty = false;
    this.playStart = this.clockNow();
    this.playEnd = undefined;
    this.round = roundFromSpec(spec);
    this.cursors.clear();
    this.endsAt = undefined;
    this.roundChanged.emit();
    this.changed();
    return true;
  }

  /** The next puzzle of the series. */
  private advance() {
    const next = this.spec && nextSpec(this.spec);
    if (next) this.adopt(next);
  }

  // --- Phases -------------------------------------------------------------------

  /** The leader changes the phase and tells everybody. */
  private setPhase(phase: Phase) {
    const epoch = this.epoch + 1;
    if (this.applyPhase(phase, epoch)) {
      this.send<PhasePayload>(SudokuOps.phase, { phase, epoch });
      this.changed();
    }
  }

  /** Takes over a phase if its counter is newer. */
  private applyPhase(phase: Phase, epoch: number): boolean {
    if (epoch <= this.epoch) return false;
    const was = this.phase;
    this.epoch = epoch;
    this.phase = phase;
    // The puzzle starts to count when the game is on (after the countdown of a game that starts together).
    if (phase === "playing" && was !== "playing") {
      this.playStart = this.clockNow();
      this.playEnd = undefined;
    }
    this.endsAt = phase === "countdown" ? Date.now() + COUNTDOWN_MS : undefined;
    if (phase === "playing") {
      this.ready = false;
      const me = this.players.get(this.clientId);
      if (me) me.ready = false;
    }
    return true;
  }

  /** Called after every change: notices a solved puzzle, records its result and starts the pause before the next one. */
  protected checkSolved() {
    const round = this.round, spec = this.spec;
    if (!round || !spec || this.phase !== "playing" || !round.isComplete() || this.recorded === round.key) return;
    this.recorded = round.key;
    this.playEnd ??= this.clockNow();
    // A game of turns is won on time, not on points: it does not count towards the room's scores.
    if (!spec.turns) recordResult(this.results, round.n, round.scores());
    if (spec.seriesIndex < spec.seriesTotal) this.endsAt = Date.now() + COUNTDOWN_MS;
  }

  // --- Lobby --------------------------------------------------------------------

  private lobbyGame(): LobbyGame | undefined {
    const spec = this.spec;
    if (!this.room || !spec) return undefined;
    return {
      code: this.room, host: this.name, size: spec.size, start: spec.start, seriesTotal: spec.seriesTotal, seriesIndex: spec.seriesIndex,
      difficulty: spec.difficulty, mode: spec.mode, players: this.members.length, phase: this.phase, ...(spec.turns ? { turns: true } : {}), ...(spec.givens ? { own: true } : {}),
      open: spec.start === "free" || this.phase === "waiting"
    };
  }

  private lobbyKey(): string {
    const g = this.lobbyGame();
    return g ? [g.players, g.phase, g.seriesIndex, g.open, g.host, g.size, g.seriesTotal, g.start, g.difficulty, g.mode, g.turns, g.own].join() : "";
  }

  private announceLobby() {
    const game = this.lobbyGame();
    if (!game) return;
    this.lastLobby = Date.now();
    this.lastLobbyKey = this.lobbyKey();
    this.sendLobby(LobbyOps.game, game);
  }

  protected changed() {
    this.checkSolved();
    this.followTurn();
    this.version.set(this.version.value + 1);
  }

  protected send<T>(type: string, payload: T) {
    this.client.send({ type, usertype: UserType.undefined, connectionid: this.clientId, gameid: this.room, payload }).catch(() => {});
  }

  private sendLobby<T>(type: string, payload: T) {
    this.client.send({ type, usertype: UserType.undefined, connectionid: this.clientId, payload }).catch(() => {});
  }
}

/**
 * The list of open games shown to players who are not in a game. Games announce
 * themselves (see SudokuService.announceLobby); an entry disappears when it is
 * announced closed or not heard of for a while.
 */
export class LobbyService {
  readonly games = new Value<LobbyGame[]>([]);
  private seen = new Map<string, { game: LobbyGame; at: number }>();
  private timer?: number;
  private client = signalr();
  private off: (() => void)[] = [];

  /** Starts listening and asks running games to announce themselves. */
  start(): void {
    this.stop();
    const c = this.client;
    this.off.push(
      c.on<LobbyGame>(LobbyOps.game, m => {
        const game = cleanLobbyGame(m.payload);
        if (game) {
          this.seen.set(game.code, { game, at: Date.now() });
          this.publish();
        }
      }),
      c.on<{ code: string }>(LobbyOps.closed, m => {
        if (typeof m.payload?.code === "string" && this.seen.delete(m.payload.code)) this.publish();
      })
    );
    const unsubscribe = c.state.subscribe(() => c.connected && this.query());
    this.off.push(unsubscribe);
    this.timer = window.setInterval(() => this.prune(), 2000);
  }

  stop(): void {
    window.clearInterval(this.timer);
    for (const off of this.off.splice(0)) off();
  }

  query(): void {
    this.client.send({ type: LobbyOps.query, usertype: UserType.undefined, connectionid: "lobby" }).catch(() => {});
  }

  private prune() {
    const now = Date.now();
    let removed = false;
    for (const [code, { at }] of this.seen) {
      if (now - at > PEER_TIMEOUT_MS) {
        this.seen.delete(code);
        removed = true;
      }
    }
    if (removed) this.publish();
  }

  private publish() {
    this.games.set([...this.seen.values()].map(s => s.game).sort((a, b) => Number(b.open) - Number(a.open) || a.code.localeCompare(b.code)));
  }
}
