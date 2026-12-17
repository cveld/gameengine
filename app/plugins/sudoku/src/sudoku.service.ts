import { UserType } from "@/engine/messages";
import { Emitter, newId, Value } from "@/engine/observable";
import { signalr } from "@/engine/signalr";
import { isDifficulty, Round, supersedes, type Difficulty, type RoundId, type Snapshot } from "./sudoku.logic";

// Namespaced SignalR message types for Multiplayer Sudoku. Every message carries
// the room code in `gameid`; handlers ignore other rooms and our own messages.
export const SudokuOps = {
  announce: "sudoku.announce", // heartbeat / join: who I am and which round I play
  query: "sudoku.query", // a newcomer asks everyone to announce and sync
  leave: "sudoku.leave",
  sync: "sudoku.sync", // full state: round, claims, mistakes, players
  newGame: "sudoku.newgame", // someone started a new puzzle
  fill: "sudoku.fill", // a player tries a digit in a cell
  cursor: "sudoku.cursor" // a player selected a cell
} as const;

const HEARTBEAT_MS = 5000;
const PEER_TIMEOUT_MS = 15000;
const FIRST_ROUND_DELAY_MS = 1500;
const MAX_NAME_LENGTH = 20;

export interface SudokuPlayer {
  clientId: string;
  name: string;
  joinedAt: number;
}

interface AnnouncePayload extends SudokuPlayer {
  round?: RoundId;
}

interface NewGamePayload extends RoundId {
  difficulty: Difficulty;
}

interface SyncPayload extends NewGamePayload {
  snapshot: Snapshot;
  players: SudokuPlayer[];
}

interface FillPayload extends RoundId {
  clientId: string;
  cell: number;
  digit: number;
  ts: number;
}

export interface FillFeedback {
  cell: number;
  ok: boolean;
  /** Fill made by this client (as opposed to a remote player). */
  mine: boolean;
}

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;

function cleanPlayer(value: unknown): SudokuPlayer | undefined {
  const p = value as Partial<SudokuPlayer> | undefined;
  if (!p || !isId(p.clientId) || typeof p.name !== "string" || !isInt(p.joinedAt)) return undefined;
  return { clientId: p.clientId, name: p.name.trim().substring(0, MAX_NAME_LENGTH) || "Player", joinedAt: p.joinedAt };
}

function cleanRoundId(value: unknown): RoundId | undefined {
  const r = value as Partial<RoundId> | undefined;
  if (!r || !isInt(r.n) || r.n < 0 || r.n > 1e9 || !isInt(r.seed) || r.seed < 0 || r.seed > 0xffffffff) return undefined;
  return { n: r.n, seed: r.seed };
}

function cleanNewGame(value: unknown): NewGamePayload | undefined {
  const id = cleanRoundId(value);
  const difficulty = (value as Partial<NewGamePayload>).difficulty;
  return id && isDifficulty(difficulty) ? { ...id, difficulty } : undefined;
}

/**
 * A Sudoku room on top of the shared SignalR client. There is no server state:
 * every player keeps the full state and broadcasts changes (see sudoku.logic.ts
 * for why that converges). A newcomer asks the room for a sync; if nobody
 * answers within a moment it starts a provisional first puzzle itself.
 */
export class SudokuService {
  readonly clientId = newId();
  room?: string;
  name = "";
  round?: Round;
  readonly players = new Map<string, SudokuPlayer>();
  readonly cursors = new Map<string, number>();
  /** Bumped on every change of room state; views re-render on it. */
  readonly version = new Value(0);
  readonly feedback = new Emitter<FillFeedback>();
  /** A different puzzle replaced the previous one (new game or sync). */
  readonly roundChanged = new Emitter<void>();

  private joinedAt = 0;
  private lastSeen = new Map<string, number>();
  private online = new Set<string>();
  private timer?: number;
  private lastQuery = 0;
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
    c.on<NewGamePayload>(SudokuOps.newGame, m => {
      const game = this.accepts(m.gameid, m.connectionid) ? cleanNewGame(m.payload) : undefined;
      if (game) this.adopt(game);
    });
    c.on<FillPayload>(SudokuOps.fill, m => this.onFill(m.gameid, m.connectionid, m.payload));
    c.on<{ clientId: string; cell: number }>(SudokuOps.cursor, m => {
      if (!this.accepts(m.gameid, m.connectionid) || !isId(m.payload?.clientId) || !isInt(m.payload?.cell)) return;
      if (m.payload.cell >= 0 && m.payload.cell < 81) this.cursors.set(m.payload.clientId, m.payload.cell);
      else this.cursors.delete(m.payload.clientId);
      this.changed();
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

  join(room: string, name: string): void {
    this.leave();
    this.room = room;
    this.name = name.trim().substring(0, MAX_NAME_LENGTH);
    this.joinedAt = Date.now();
    this.round = undefined;
    this.players.clear();
    this.lastSeen.clear();
    this.online.clear();
    this.cursors.clear();
    this.players.set(this.clientId, { clientId: this.clientId, name: this.name, joinedAt: this.joinedAt });
    this.hello();
    this.timer = window.setInterval(() => this.tick(), 1000);
    this.changed();
  }

  leave(): void {
    window.clearInterval(this.timer);
    if (!this.room) return;
    this.send(SudokuOps.leave, { clientId: this.clientId });
    this.room = undefined;
    this.round = undefined;
    this.players.clear();
    this.changed();
  }

  newGame(difficulty: Difficulty): void {
    if (!this.room) return;
    const game: NewGamePayload = { n: (this.round?.n ?? 0) + 1, seed: Math.floor(Math.random() * 0x100000000), difficulty };
    this.adopt(game);
    this.send(SudokuOps.newGame, game);
  }

  /** Tries `digit` in `cell`; returns false when the cell cannot be filled. */
  fill(cell: number, digit: number): boolean {
    const round = this.round;
    if (!round || round.value(cell) !== 0) return false;
    const ts = Date.now();
    const result = round.applyFill(cell, digit, this.clientId, ts);
    if (result === "ignored") return false;
    this.send(SudokuOps.fill, { n: round.n, seed: round.seed, clientId: this.clientId, cell, digit, ts } satisfies FillPayload);
    this.feedback.emit({ cell, ok: result === "correct", mine: true });
    this.changed();
    return true;
  }

  selectCell(cell: number): void {
    this.send(SudokuOps.cursor, { clientId: this.clientId, cell });
  }

  // --- Room housekeeping ------------------------------------------------------

  private tick() {
    if (!this.room) return;
    const now = Date.now();
    if (!this.round && this.client.connected && now - this.joinedAt > FIRST_ROUND_DELAY_MS) {
      // Nobody answered our sync request: start the first (provisional) puzzle.
      const game: NewGamePayload = { n: 0, seed: Math.floor(Math.random() * 0x100000000), difficulty: "medium" };
      this.adopt(game);
      this.send(SudokuOps.newGame, game);
    }
    let changed = false;
    for (const id of [...this.online]) {
      if (now - (this.lastSeen.get(id) ?? 0) > PEER_TIMEOUT_MS) {
        this.markOffline(id, false);
        changed = true;
      }
    }
    if (now - this.lastHeartbeat >= HEARTBEAT_MS && this.client.connected) this.announce();
    if (changed) this.changed();
  }

  private lastHeartbeat = 0;

  private hello() {
    if (!this.client.connected) return;
    this.announce();
    this.send(SudokuOps.query, undefined);
  }

  private announce() {
    this.lastHeartbeat = Date.now();
    const round = this.round ? { n: this.round.n, seed: this.round.seed } : undefined;
    this.send<AnnouncePayload>(SudokuOps.announce, { clientId: this.clientId, name: this.name, joinedAt: this.joinedAt, round });
  }

  private sendSync() {
    const round = this.round;
    if (!round) return;
    this.send<SyncPayload>(SudokuOps.sync, {
      n: round.n,
      seed: round.seed,
      difficulty: round.difficulty,
      snapshot: round.snapshot(),
      players: [...this.players.values()]
    });
  }

  private accepts(room?: string, from?: string): boolean {
    return !!this.room && room === this.room && from !== this.clientId;
  }

  private touch(player: SudokuPlayer) {
    const known = this.players.get(player.clientId);
    if (!known || known.name !== player.name || known.joinedAt !== player.joinedAt) this.players.set(player.clientId, player);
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
    // Their heartbeat shows which round they play: pull a newer one, push ours if theirs is stale.
    const theirs = cleanRoundId(payload?.round);
    if (theirs && this.round) {
      if (supersedes(theirs, this.round)) this.requestSync();
      else if (supersedes(this.round, theirs)) this.sendSync();
    } else if (!theirs && this.round) {
      this.sendSync();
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
    const game = cleanNewGame(payload);
    if (!game) return;
    for (const entry of Array.isArray(payload.players) ? payload.players.slice(0, 32) : []) {
      const player = cleanPlayer(entry);
      if (player && player.clientId !== this.clientId && !this.players.has(player.clientId)) this.players.set(player.clientId, player);
    }
    this.adopt(game);
    if (this.round && this.round.n === game.n && this.round.seed === game.seed) {
      const snapshot = payload.snapshot;
      if (snapshot && Array.isArray(snapshot.claims) && Array.isArray(snapshot.mistakes)) {
        this.round.merge({ claims: snapshot.claims.slice(0, 81), mistakes: snapshot.mistakes.slice(0, 32) });
      }
    }
    this.changed();
  }

  private onFill(room?: string, from?: string, payload?: FillPayload) {
    if (!this.accepts(room, from) || !payload || !this.round) return;
    const id = cleanRoundId(payload);
    if (!id || id.n !== this.round.n || id.seed !== this.round.seed) return;
    if (!isId(payload.clientId) || !isInt(payload.cell) || !isInt(payload.digit) || !isInt(payload.ts)) return;
    const result = this.round.applyFill(payload.cell, payload.digit, payload.clientId, payload.ts);
    if (result === "ignored") return;
    this.feedback.emit({ cell: payload.cell, ok: result === "correct", mine: false });
    this.changed();
  }

  /** Switches to `game` when it replaces the current round (or there is none). */
  private adopt(game: NewGamePayload) {
    if (this.round && !supersedes(game, this.round)) return;
    this.round = new Round(game.n, game.seed, game.difficulty);
    this.cursors.clear();
    this.roundChanged.emit();
    this.changed();
  }

  private changed() {
    this.version.set(this.version.value + 1);
  }

  private send<T>(type: string, payload: T) {
    this.client.send({ type, usertype: UserType.undefined, connectionid: this.clientId, gameid: this.room, payload }).catch(() => {});
  }
}
