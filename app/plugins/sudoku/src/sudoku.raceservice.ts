// A race on this screen: one puzzle of the set, played alone against the clock. It is a
// SudokuService that never joins a room, so that the board, the controls and the notes work as in
// a room; its only network traffic is the race times on the server (sudoku.racetimes.ts).
import type { Round, Snapshot } from "./sudoku.logic";
import { puzzleId, puzzleSeed, type Board, type PuzzleRef, type RaceEntry } from "./sudoku.race";
import { fetchBoard, submitTime } from "./sudoku.racetimes";
import type { RoundSpec } from "./sudoku.series";
import type { SavedRace } from "./sudoku.session";
import { SudokuService } from "./sudoku.service";
import { MAX_NAME_LENGTH } from "./sudoku.wire";

export class RaceService extends SudokuService {
  /** The puzzle being played (or just finished). */
  puzzle?: PuzzleRef;
  /** Our time and mistakes, once the puzzle is solved. */
  result?: RaceEntry;
  /** The best times of this puzzle (after finishing, or when asked for). */
  board?: Board;
  /** The server says this was a new best for us (undefined: not known yet or not sent). */
  improved?: boolean;
  /** Our time could not be sent to the server (it is kept and sent later). */
  unsent = false;
  loading = false;
  /** The ids (on the race times server) of the players of the room we are in; the board then also ranks the room. */
  roomPlayers: () => string[] = () => [];
  /** When the clock started; moved on by the time the clock was paused, so that now - startedAt is the time on it. */
  private startedAt?: number;
  /** Set while the clock is paused (the player is away from the puzzle). */
  private pausedAt?: number;
  /** Every attempt is a new round, so that the previous one is replaced. */
  private attempt = 0;

  constructor() {
    super();
    this.phase = "playing";
  }

  /** The name the times are shown under. */
  setName(name: string): void {
    this.name = name.trim().substring(0, MAX_NAME_LENGTH);
    this.players.set(this.clientId, { clientId: this.clientId, name: this.name, joinedAt: 0, ready: false });
  }

  /** Starts (or restarts) a puzzle with a fresh board and the clock running; `restore` continues one in progress. */
  start(ref: PuzzleRef, restore?: { snapshot: Snapshot; startedAt: number; pausedAt?: number }): void {
    this.puzzle = ref;
    this.result = undefined;
    this.board = undefined;
    this.unsent = false;
    this.improved = undefined;
    const seed = puzzleSeed(ref);
    const spec: RoundSpec = {
      size: ref.size, start: "free", seriesTotal: 1, difficulty: ref.difficulty, mode: "check", race: true,
      n: ++this.attempt, seed, seriesIndex: 1, seriesSeed: seed
    };
    this.round = undefined;
    this.startedAt = undefined;
    this.pausedAt = undefined;
    this.adopt(spec);
    const round = this.round as Round | undefined;
    if (restore && round) {
      // The player of a race is whoever is at this screen: after a reload our id is new.
      round.merge({
        claims: restore.snapshot.claims.map(([cell, , ...rest]) => [cell, this.clientId, ...rest]),
        mistakes: restore.snapshot.mistakes.map(([, count]) => [this.clientId, count])
      });
      this.startedAt = restore.startedAt;
      this.pausedAt = restore.pausedAt !== undefined && restore.pausedAt >= restore.startedAt ? restore.pausedAt : undefined;
    } else {
      this.startedAt = Date.now();
    }
    this.changed();
  }

  /** Back to the choice of puzzles. */
  stop(): void {
    this.puzzle = undefined;
    this.result = undefined;
    this.board = undefined;
    this.startedAt = undefined;
    this.pausedAt = undefined;
    this.round = undefined;
    this.spec = undefined;
    this.changed();
  }

  /** The time on the clock, in milliseconds (it stops at the last digit, and while it is paused). */
  elapsedMs(now = Date.now()): number {
    if (this.result) return this.result.ms;
    return this.startedAt === undefined ? 0 : Math.max(0, (this.pausedAt ?? now) - this.startedAt);
  }

  get paused(): boolean {
    return this.pausedAt !== undefined;
  }

  /** Stops the clock while the player is away from the puzzle (another tab or app, or the shared board of a room). */
  pause(now = Date.now()): void {
    if (this.startedAt === undefined || this.result || this.pausedAt !== undefined) return;
    this.pausedAt = now;
    this.changed();
  }

  /** Lets the clock go on from where it was. */
  resume(now = Date.now()): void {
    if (this.pausedAt === undefined) return;
    if (this.startedAt !== undefined) this.startedAt += Math.max(0, now - this.pausedAt);
    this.pausedAt = undefined;
    this.changed();
  }

  /** What to keep so that a page change continues this puzzle; undefined once it is solved. */
  saved(): Pick<SavedRace, "puzzle" | "snapshot" | "startedAt" | "pausedAt"> | undefined {
    if (!this.puzzle || !this.round || this.result || this.startedAt === undefined) return {};
    return { puzzle: puzzleId(this.puzzle), snapshot: this.round.snapshot(), startedAt: this.startedAt, ...(this.pausedAt !== undefined ? { pausedAt: this.pausedAt } : {}) };
  }

  private sending: Promise<void> = Promise.resolve();

  /** (Re)loads the best times of the current puzzle from the server. */
  async loadBoard(): Promise<void> {
    const ref = this.puzzle;
    if (!ref) return;
    this.loading = true;
    this.changed();
    const board = await fetchBoard(puzzleId(ref), this.roomPlayers());
    this.loading = false;
    if (this.puzzle === ref && board) this.board = board;
    this.changed();
  }

  protected changed(): void {
    this.finish();
    super.changed();
  }

  // Nothing of a race is sent to other players.
  protected send<T>(_type: string, _payload: T): void {}

  private finish(): void {
    const round = this.round, ref = this.puzzle;
    if (!round || !ref || this.result || this.startedAt === undefined || !round.isComplete()) return;
    const mistakes = round.scores().find(s => s.clientId === this.clientId)?.mistakes ?? 0;
    this.result = { ms: this.elapsedMs(), mistakes };
    this.sending = this.report(ref, this.result).catch(() => undefined);
  }

  /** Resolves when the result of the puzzle that was just solved has been sent (and the board is in). */
  settled(): Promise<void> {
    return this.sending;
  }

  private async report(ref: PuzzleRef, entry: RaceEntry): Promise<void> {
    const sent = await submitTime(puzzleId(ref), this.name || "Player", entry);
    if (this.puzzle !== ref) return;
    this.unsent = !sent;
    this.improved = sent?.improved;
    // The answer to the post is the overall board; the room's ranking needs a second call.
    const players = this.roomPlayers();
    this.board = (players.length ? await fetchBoard(puzzleId(ref), players) : undefined) ?? sent ?? (await fetchBoard(puzzleId(ref))) ?? this.board;
    this.changed();
  }
}
