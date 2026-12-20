import { UserType } from "@/engine/messages";
import { Emitter, newId, Value } from "@/engine/observable";
import { signalr } from "@/engine/signalr";
import { Round, supersedes, type Difficulty, type FillResult, type RuleMode } from "./sudoku.logic";
import type { SavedSession } from "./sudoku.session";
import {
  COUNTDOWN_MS, firstSpec, leaderMove, leaderOf, mergeResults, nextSpec, recordResult, newGameSpec, firstN, roundFromSpec, totalsFrom, recordRace, type RaceResults,
  type Member, type Phase, type Results, type RoundSpec, type Setup
} from "./sudoku.series";
import {
  cleanLobbyGame, cleanPhase, cleanPlayer, cleanResults, cleanRoundId, cleanRace, cleanRaceEntry, cleanScoresFrom, cleanSnapshot, cleanSpec, isId, isInt, MAX_NAME_LENGTH, raceToWire, resultsToWire,
  type AnnouncePayload, type FillFeedback, type FillPayload, type LobbyGame, type PhasePayload, type RacePayload, type SudokuPlayer, type SyncPayload
} from "./sudoku.wire";
import { recordHiscore } from "./sudoku.hiscores";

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
  race: "sudoku.race", // a player finished a race puzzle: time and mistakes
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
  results: Results = {};
  /**
   * The puzzle number from which points count: "Reset scores" and a new game that starts from zero raise
   * it. Everybody keeps the highest value they hear of, so players that were away catch up.
   */
  scoresFrom = 0;
  /** Race: the finished puzzles of every player (see `RaceResults`). */
  race: RaceResults = {};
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
  private lastSeen = new Map<string, number>();
  private online = new Set<string>();
  private timer?: number;
  private lastQuery = 0;
  private lastHeartbeat = 0;
  private lastLobby = 0;
  private lastLobbyKey = "";
  /** The puzzle whose result is already in `results`. */
  private recorded?: string;
  /** Race: when this player's clock for the puzzle `raceRound` started (a race is timed on every screen on its own). */
  private raceStart?: number;
  private raceRound?: string;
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
    c.on<RacePayload>(SudokuOps.race, m => {
      if (!this.accepts(m.gameid, m.connectionid)) return;
      const id = cleanRoundId(m.payload), entry = cleanRaceEntry(m.payload?.ms, m.payload?.mistakes);
      if (!id || !entry || !isId(m.payload?.clientId)) return;
      if (recordRace(this.race, id.n, m.payload.clientId, entry)) this.noteHiscore(id.n, m.payload.clientId, entry);
      this.changed();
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
      if (document.visibilityState === "visible" && this.room) this.hello();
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
      clientId: p.clientId, joinedAt: p.joinedAt, ready: p.clientId === this.clientId ? this.ready : p.ready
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

  get isRace(): boolean {
    return this.spec?.race === true;
  }

  /** Race: the time on this player's clock, in milliseconds (it stops at the last digit). */
  elapsedMs(now = Date.now()): number {
    const round = this.round;
    if (!round) return 0;
    const done = this.race[round.n]?.[this.clientId];
    if (done) return done.ms;
    return this.raceStart !== undefined && this.raceRound === round.key ? Math.max(0, now - this.raceStart) : 0;
  }

  /** Race: the other players who are here and have not finished the current puzzle yet. */
  racersBusy(): string[] {
    const n = this.round?.n;
    if (n === undefined) return [];
    return [...this.players.values()].filter(p => p.clientId !== this.clientId && this.isOnline(p.clientId) && !this.race[n]?.[p.clientId]).map(p => p.name);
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
    this.results = {};
    this.scoresFrom = restore?.scoresFrom ?? 0;
    this.race = restore ? cleanRace(restore.race) : {};
    this.raceStart = undefined;
    this.raceRound = undefined;
    this.endsAt = undefined;
    this.recorded = undefined;
    this.players.clear();
    this.lastSeen.clear();
    this.online.clear();
    this.cursors.clear();
    for (const player of restore?.players ?? []) this.players.set(player.clientId, player);
    this.players.set(this.clientId, { clientId: this.clientId, name: this.name, joinedAt: this.joinedAt, ready: this.ready });
    if (restore) {
      // Back in the game after a page change: continue where we left. Other
      // players' newer state (or a newer puzzle) replaces this when they answer.
      this.adopt(restore.round);
      (this.round as Round | undefined)?.merge(restore.snapshot);
      this.phase = restore.phase;
      this.epoch = restore.epoch;
      mergeResults(this.results, cleanResults(restore.results));
      // The timer of a race goes on while the page was away.
      const restored = this.round as Round | undefined;
      if (restored && restore.raceStart) [this.raceStart, this.raceRound] = [restore.raceStart, restored.key];
      this.syncRaceClock();
    } else if (create) {
      this.adopt(firstSpec(create, randomSeed()));
      this.phase = create.start === "together" ? "waiting" : "playing";
      this.epoch = 1;
      this.syncRaceClock();
    }
    this.hello();
    this.timer = window.setInterval(() => this.tick(), 500);
    this.changed();
    if (create) this.announceLobby();
  }

  /** Starts a new game in the room we joined, when nobody was there to tell us about one. */
  startHere(setup: Setup): void {
    if (!this.room || this.spec) return;
    this.empty = false;
    this.adopt(firstSpec(setup, randomSeed()));
    this.phase = setup.start === "together" ? "waiting" : "playing";
    this.epoch = 1;
    this.syncRaceClock();
    this.announce();
    this.changed();
    this.announceLobby();
  }

  /** Creates a game in a new room and returns its code. */
  create(name: string, setup: Setup): string {
    const code = Math.random().toString(36).substring(2, 6).toUpperCase().padEnd(4, "X");
    this.join(code, name, undefined, setup);
    return code;
  }

  leave(): void {
    window.clearInterval(this.timer);
    if (!this.room) return;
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
    this.syncRaceClock();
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
   * Tries `digit` in `cell` (0 erases a wrong digit in free mode). Returns the
   * outcome, or undefined when nothing could be done (locked cell, nothing to erase, not playing).
   */
  fill(cell: number, digit: number): FillResult | undefined {
    const round = this.round;
    if (!round || this.phase !== "playing" || round.isLocked(cell)) return undefined;
    if (digit === 0 && (round.mode !== "free" || round.value(cell) === 0)) return undefined;
    const ts = Date.now();
    const result = round.applyFill(cell, digit, this.clientId, ts);
    if (result === "ignored") return undefined;
    // On a race everybody has a board of their own: nothing of it is shared while it is played.
    if (!this.isRace) this.send(SudokuOps.fill, { n: round.n, seed: round.seed, clientId: this.clientId, cell, digit, ts } satisfies FillPayload);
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
      race: raceToWire(this.race), raceStart: this.raceRound === round.key ? this.raceStart : undefined
    };
  }

  selectCell(cell: number): void {
    if (!this.isRace) this.send(SudokuOps.cursor, { clientId: this.clientId, cell });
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
      const move = leaderMove(this.phase, this.members);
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
      clientId: this.clientId, name: this.name, joinedAt: this.joinedAt, ready: this.ready, round, epoch: this.epoch
    });
  }

  private sendSync() {
    const round = this.round, spec = this.spec;
    if (!round || !spec) return;
    this.send<SyncPayload>(SudokuOps.sync, {
      ...spec, snapshot: round.snapshot(), players: [...this.players.values()],
      phase: this.phase, epoch: this.epoch, results: resultsToWire(this.results), scoresFrom: this.scoresFrom, raceResults: raceToWire(this.race)
    });
  }

  private accepts(room?: string, from?: string): boolean {
    return !!this.room && room === this.room && from !== this.clientId;
  }

  private touch(player: SudokuPlayer) {
    const known = this.players.get(player.clientId);
    if (!known || known.name !== player.name || known.joinedAt !== player.joinedAt || known.ready !== player.ready) this.players.set(player.clientId, player);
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
    const snapshot = cleanSnapshot(payload.snapshot);
    // The digits of another player are no business of a race.
    if (snapshot && !spec.race && this.round && this.round.n === spec.n && this.round.seed === spec.seed) this.round.merge(snapshot);
    for (const [n, row] of Object.entries(cleanRace(payload.raceResults))) {
      for (const [id, entry] of Object.entries(row)) if (recordRace(this.race, Number(n), id, entry)) this.noteHiscore(Number(n), id, entry);
    }
    mergeResults(this.results, cleanResults(payload.results));
    this.raiseScoresFrom(cleanScoresFrom(payload.scoresFrom));
    const phase = cleanPhase(payload.phase, payload.epoch);
    if (phase) this.applyPhase(phase.phase, phase.epoch);
    this.changed();
  }

  private onFill(room?: string, from?: string, payload?: FillPayload) {
    if (!this.accepts(room, from) || !payload || !this.round || this.phase !== "playing" || this.isRace) return;
    const id = cleanRoundId(payload);
    if (!id || !isId(payload.clientId) || !isInt(payload.cell) || !isInt(payload.digit) || !isInt(payload.ts)) return;
    // A player who is ahead of us already works on the next puzzle of the series: catch up first.
    const next = this.spec && nextSpec(this.spec);
    if (next && this.round.isComplete() && id.n === next.n && id.seed === next.seed) this.advance();
    if (!this.round || id.n !== this.round.n || id.seed !== this.round.seed) return;
    const result = this.round.applyFill(payload.cell, payload.digit, payload.clientId, payload.ts);
    if (result === "ignored") return;
    this.feedback.emit({ cell: payload.cell, ok: result !== "wrong", mine: false });
    this.changed();
  }

  /** Switches to `spec` when it replaces the current puzzle (or there is none). */
  /** Switches to `spec` when it is newer than what we have; false when it is not. */
  private adopt(spec: RoundSpec): boolean {
    if (this.round && !supersedes(spec, this.round)) return false;
    this.spec = spec;
    this.empty = false;
    this.round = roundFromSpec(spec);
    this.cursors.clear();
    this.endsAt = undefined;
    this.syncRaceClock();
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
    this.epoch = epoch;
    this.phase = phase;
    this.endsAt = phase === "countdown" ? Date.now() + COUNTDOWN_MS : undefined;
    if (phase === "playing") {
      this.ready = false;
      const me = this.players.get(this.clientId);
      if (me) me.ready = false;
    }
    this.syncRaceClock();
    return true;
  }

  /** The clock of a race runs from the moment the puzzle is being played (not while waiting) on this screen. */
  private syncRaceClock() {
    const round = this.round;
    if (!round || !this.isRace || this.phase !== "playing") {
      this.raceStart = undefined;
      this.raceRound = undefined;
    } else if (this.raceRound !== round.key || this.raceStart === undefined) {
      this.raceStart = Date.now();
      this.raceRound = round.key;
    }
  }

  /** Keeps a race result in this browser's list of hiscores (as long as we know what the puzzle was). */
  private noteHiscore(n: number, clientId: string, entry: { ms: number; mistakes: number }) {
    const spec = this.spec;
    if (!spec || !spec.race || spec.n !== n) return;
    const name = this.players.get(clientId)?.name;
    if (!name) return;
    recordHiscore({ id: `${spec.seed}:${n}:${clientId}`, name, ...entry, size: spec.size, difficulty: spec.difficulty, mine: clientId === this.clientId });
  }

  /** Called after every change: notices a solved puzzle, records its result and starts the pause before the next one. */
  private checkSolved() {
    const round = this.round, spec = this.spec;
    if (!round || !spec || this.phase !== "playing" || !round.isComplete() || this.recorded === round.key) return;
    this.recorded = round.key;
    recordResult(this.results, round.n, round.scores());
    if (spec.race) this.finishRace(round);
    if (spec.seriesIndex < spec.seriesTotal) this.endsAt = Date.now() + COUNTDOWN_MS;
  }

  /** Our time and mistakes for the puzzle we just solved; tells the room. A reloaded page does not time it again. */
  private finishRace(round: Round) {
    if (this.race[round.n]?.[this.clientId] || this.raceStart === undefined || this.raceRound !== round.key) return;
    const entry = { ms: Math.max(0, Date.now() - this.raceStart), mistakes: round.scores().find(s => s.clientId === this.clientId)?.mistakes ?? 0 };
    recordRace(this.race, round.n, this.clientId, entry);
    this.noteHiscore(round.n, this.clientId, entry);
    this.send<RacePayload>(SudokuOps.race, { n: round.n, seed: round.seed, clientId: this.clientId, ...entry });
  }

  // --- Lobby --------------------------------------------------------------------

  private lobbyGame(): LobbyGame | undefined {
    const spec = this.spec;
    if (!this.room || !spec) return undefined;
    return {
      code: this.room, host: this.name, size: spec.size, start: spec.start, seriesTotal: spec.seriesTotal, seriesIndex: spec.seriesIndex,
      difficulty: spec.difficulty, mode: spec.mode, players: this.members.length, phase: this.phase,
      open: spec.start === "free" || this.phase === "waiting", race: spec.race === true
    };
  }

  private lobbyKey(): string {
    const g = this.lobbyGame();
    return g ? [g.players, g.phase, g.seriesIndex, g.open, g.host, g.size, g.seriesTotal, g.start, g.difficulty, g.mode, g.race].join() : "";
  }

  private announceLobby() {
    const game = this.lobbyGame();
    if (!game) return;
    this.lastLobby = Date.now();
    this.lastLobbyKey = this.lobbyKey();
    this.sendLobby(LobbyOps.game, game);
  }

  private changed() {
    this.checkSolved();
    this.version.set(this.version.value + 1);
  }

  private send<T>(type: string, payload: T) {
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
