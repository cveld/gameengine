import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { PageElement } from "@/engine/element";
import { profile } from "@/engine/profile";
import { signalr } from "@/engine/signalr";
import { CELLS, colOf, DIFFICULTIES, rowOf, sees, type Difficulty, type Round } from "./sudoku.logic";
import { SudokuService, type FillFeedback } from "./sudoku.service";
import "./sudoku.css";

// One color per player, assigned by join order (the same on every screen).
const PLAYER_COLORS = ["#0d6efd", "#d63384", "#198754", "#fd7e14", "#6f42c1", "#0aa2c0", "#dc3545", "#8d6e63"];
const FEEDBACK_MS = 700;

// Multiplayer Sudoku: everyone in a room fills the same grid. A correct digit
// claims the cell for you (+10), a wrong one costs 5 points. Notes are private.
@customElement("sudoku-game")
export class SudokuGame extends PageElement {
  private sudoku = new SudokuService();

  @state() private name = "";
  @state() private roomCode = Math.random().toString(36).substring(2, 6).toUpperCase();
  @state() private recent: string[] = [];
  @state() private joined = false;
  @state() private selected = -1;
  @state() private notesMode = false;
  @state() private difficulty: Difficulty = "medium";
  @state() private inviteCopied = false;
  @state() private flash?: FillFeedback;
  private notes = new Map<number, Set<number>>();
  private inviteTimer?: number;
  private flashTimer?: number;

  connectedCallback(): void {
    super.connectedCallback();
    this.recent = profile.recent();
    const active = profile.active();
    if (active) this.name = active;

    this.watch(this.sudoku.version);
    this.watch(signalr().state);
    this.track(this.sudoku.roundChanged.on(() => {
      this.notes.clear();
      this.selected = -1;
      const round = this.sudoku.round;
      if (round) this.difficulty = round.difficulty;
    }));
    this.track(this.sudoku.feedback.on(feedback => {
      // Only show your own mistakes; every claimed cell pops in its owner's color.
      if (!feedback.ok && !feedback.mine) return;
      this.flash = feedback;
      window.clearTimeout(this.flashTimer);
      this.flashTimer = window.setTimeout(() => (this.flash = undefined), FEEDBACK_MS);
    }));
    // Presence is time based (heartbeats): refresh the online dots now and then.
    const refresh = window.setInterval(() => this.requestUpdate(), 5000);
    this.track(() => window.clearInterval(refresh));

    // The room lives in the URL (/sudoku?room=ABCD): invite links work, and the
    // browser's back button leaves the room and returns to the lobby.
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

  private syncWithUrl = () => {
    const room = new URLSearchParams(window.location.search).get("room")?.trim().toUpperCase().substring(0, 8);
    if (room && !this.joined) {
      this.roomCode = room;
      if (this.name.trim()) this.join();
    } else if (!room && this.joined) {
      this.leaveRoom();
    }
  };

  private join() {
    const name = this.name.trim();
    const room = this.roomCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").substring(0, 8);
    if (!name || !room) return;
    this.roomCode = room;
    profile.setActive(name);
    this.recent = profile.recent();
    this.joined = true;
    this.sudoku.join(room, name);
    this.setRoomInUrl(room);
  }

  private exitRoom() {
    this.leaveRoom();
    this.setRoomInUrl(undefined);
  }

  private leaveRoom() {
    this.sudoku.leave();
    this.joined = false;
    this.selected = -1;
    this.notes.clear();
  }

  private setRoomInUrl(room: string | undefined) {
    const url = new URL(window.location.href);
    if (url.searchParams.get("room")?.toUpperCase() === room) return;
    if (room) url.searchParams.set("room", room);
    else url.searchParams.delete("room");
    history.pushState(null, "", url);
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

  // --- Input ------------------------------------------------------------------

  private select(cell: number) {
    this.selected = cell;
    this.sudoku.selectCell(cell);
  }

  private enter(digit: number) {
    const round = this.sudoku.round;
    const cell = this.selected;
    if (!round || cell < 0 || round.value(cell) !== 0) return;
    if (this.notesMode) {
      const marks = this.notes.get(cell) ?? new Set<number>();
      if (!marks.delete(digit)) marks.add(digit);
      this.notes.set(cell, marks);
      this.requestUpdate();
      return;
    }
    if (this.sudoku.fill(cell, digit)) this.notes.delete(cell);
  }

  // Starting over replaces the grid for everyone: ask first unless it is solved.
  private newPuzzle(round: Round) {
    if (!round.isComplete() && !confirm("Start a new puzzle for everyone in the room?")) return;
    this.sudoku.newGame(this.difficulty);
  }

  private erase() {
    if (this.selected >= 0 && this.notes.delete(this.selected)) this.requestUpdate();
  }

  private onKeyDown = (event: KeyboardEvent) => {
    if (!this.joined || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return;
    const key = event.key;
    if (/^[1-9]$/.test(key)) {
      this.enter(Number(key));
    } else if (key === "Backspace" || key === "Delete" || key === "0") {
      this.erase();
    } else if (key === "n" || key === "N") {
      this.notesMode = !this.notesMode;
    } else if (key.startsWith("Arrow")) {
      const from = this.selected < 0 ? 40 : this.selected;
      const row = rowOf(from), col = colOf(from);
      const next = key === "ArrowUp" ? Math.max(0, row - 1) * 9 + col
        : key === "ArrowDown" ? Math.min(8, row + 1) * 9 + col
        : key === "ArrowLeft" ? row * 9 + Math.max(0, col - 1)
        : row * 9 + Math.min(8, col + 1);
      this.select(this.selected < 0 ? 40 : next);
    } else {
      return;
    }
    event.preventDefault();
  };

  // --- Rendering --------------------------------------------------------------

  private color(clientId: string): string {
    return PLAYER_COLORS[this.sudoku.playerIndex(clientId) % PLAYER_COLORS.length];
  }

  private cellView(round: Round, cell: number) {
    const value = round.value(cell);
    const owner = round.claimedBy(cell);
    const selectedValue = this.selected >= 0 ? round.value(this.selected) : 0;
    const row = rowOf(cell), col = colOf(cell);
    const others = [...this.sudoku.cursors].filter(([id, at]) => at === cell && id !== this.sudoku.clientId);
    const classes = [
      "sdk-cell",
      round.isGiven(cell) ? "given" : owner ? "claimed" : "empty",
      cell === this.selected ? "selected" : this.selected >= 0 && sees(cell, this.selected) ? "peer" : "",
      value && value === selectedValue ? "same" : "",
      col % 3 === 2 && col < 8 ? "box-right" : "",
      row % 3 === 2 && row < 8 ? "box-bottom" : "",
      this.flash?.cell === cell ? (this.flash.ok ? "pop" : "bad") : ""
    ].filter(Boolean).join(" ");
    const style = [
      owner ? `--pc: ${this.color(owner)}` : "",
      others.length ? `--cursor: ${this.color(others[0][0])}` : ""
    ].filter(Boolean).join(";");
    const marks = !value ? this.notes.get(cell) : undefined;
    const ownerName = owner ? this.sudoku.players.get(owner)?.name : undefined;
    const label = `Row ${row + 1}, column ${col + 1}, ${value ? `${value}${ownerName ? `, filled by ${ownerName}` : ""}` : "empty"}`;
    return html`
      <button type="button" class=${classes} style=${style || nothing} data-cell=${cell} aria-label=${label}
              ?data-other-cursor=${others.length > 0} @click=${() => this.select(cell)}>
        ${value ? html`<span class="sdk-digit">${value}</span>`
          : marks?.size ? html`<span class="sdk-notes">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => html`<i>${marks.has(d) ? d : ""}</i>`)}</span>` : nothing}
      </button>`;
  }

  private lobby() {
    return html`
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
      </div>`;
  }

  private scoreboard(round: Round) {
    const scores = new Map(round.scores().map(s => [s.clientId, s]));
    const rows = [...this.sudoku.players.values()]
      .filter(p => this.sudoku.isOnline(p.clientId) || scores.has(p.clientId))
      .map(p => ({ player: p, score: scores.get(p.clientId) }))
      .sort((a, b) => (b.score?.points ?? 0) - (a.score?.points ?? 0) || a.player.joinedAt - b.player.joinedAt);
    return html`
      <ul class="list-group mb-3 sdk-scores">
        ${rows.map(({ player, score }) => html`
          <li class="list-group-item d-flex align-items-center gap-2 ${this.sudoku.isOnline(player.clientId) ? "" : "text-muted"}" data-player=${player.name}>
            <span class="sdk-dot" style="background: ${this.color(player.clientId)}"></span>
            <span class="flex-grow-1 text-truncate">${player.name}${player.clientId === this.sudoku.clientId ? " (you)" : ""}</span>
            <small class="text-muted">${score?.correct ?? 0} ✓ · ${score?.mistakes ?? 0} ✗</small>
            <strong class="sdk-points">${score?.points ?? 0}</strong>
          </li>`)}
      </ul>`;
  }

  private numpad(round: Round) {
    const counts = Array(10).fill(0);
    for (let c = 0; c < CELLS; c++) counts[round.value(c)]++;
    return html`
      <div class="sdk-pad">
        ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => html`
          <button type="button" class="btn btn-outline-primary" data-digit=${d} ?disabled=${counts[d] >= 9}
                  @click=${() => this.enter(d)}>${d}<small>${9 - counts[d]}</small></button>`)}
      </div>
      <div class="d-flex gap-2 mt-2">
        <button type="button" class="btn ${this.notesMode ? "btn-primary" : "btn-outline-secondary"} flex-grow-1" id="sudokuNotes" aria-pressed=${this.notesMode}
                @click=${() => (this.notesMode = !this.notesMode)}><i class="bi bi-pencil"></i> Notes ${this.notesMode ? "on" : "off"}</button>
        <button type="button" class="btn btn-outline-secondary" @click=${() => this.erase()}><i class="bi bi-eraser"></i> Clear notes</button>
      </div>`;
  }

  private winner(round: Round) {
    const scores = round.scores().sort((a, b) => b.points - a.points);
    const top = scores.filter(s => s.points === scores[0]?.points);
    const names = top.map(s => this.sudoku.players.get(s.clientId)?.name ?? "Player").join(" & ");
    return html`<div class="alert alert-success sdk-solved">Puzzle solved! ${names ? html`Winner: <strong>${names}</strong> with ${top[0].points} points.` : nothing}
      Start a new puzzle to play again.</div>`;
  }

  render() {
    const round = this.sudoku.round;
    const online = [...this.sudoku.players.keys()].filter(id => this.sudoku.isOnline(id)).length;
    return html`
      <div class="container py-4">
        <div class="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-2">
          <h1 class="mb-0">Multiplayer Sudoku</h1>
          <div class="d-flex gap-2 align-items-center">
            ${this.joined ? html`
              <span class="badge rounded-pill text-bg-success">${online} ${online === 1 ? "player" : "players"} online</span>
              <button class="btn btn-outline-secondary btn-sm" @click=${() => this.exitRoom()}>Leave room</button>` : nothing}
            <a href="/" class="btn btn-outline-secondary btn-sm">Back to home</a>
          </div>
        </div>
        ${!this.joined ? this.lobby() : html`
          ${!signalr().connected ? html`<div class="alert alert-warning py-2">Connecting to the game server…</div>` : nothing}
          ${!round ? html`<p class="text-muted">Looking for players in room <strong>${this.roomCode}</strong>…</p>` : html`
            <div class="row g-4">
              <div class="col-lg-7">
                ${round.isComplete() ? this.winner(round) : nothing}
                <div class="progress mb-2" role="progressbar" aria-label="Puzzle progress" style="height: 6px;">
                  <div class="progress-bar" style="width: ${(round.filledCount() / CELLS) * 100}%"></div>
                </div>
                <div class="sdk-board" role="grid" aria-label="Sudoku board" data-round=${round.key}>
                  ${Array.from({ length: CELLS }, (_, cell) => this.cellView(round, cell))}
                </div>
              </div>
              <div class="col-lg-5">
                <div class="d-flex align-items-center gap-2 mb-3">
                  <span class="text-muted">Room</span> <strong class="fs-5" id="sudokuRoomCode">${this.roomCode}</strong>
                  <button class="btn btn-sm btn-outline-primary ms-auto" @click=${() => this.copyInvite()}>
                    <i class="bi ${this.inviteCopied ? "bi-check2" : "bi-link-45deg"}"></i> ${this.inviteCopied ? "Link copied" : "Copy invite link"}
                  </button>
                </div>
                <h2 class="h5">Scores</h2>
                ${this.scoreboard(round)}
                ${this.numpad(round)}
                <div class="input-group mt-4">
                  <select class="form-select" id="sudokuDifficulty" .value=${this.difficulty}
                          @change=${(e: Event) => (this.difficulty = (e.target as HTMLSelectElement).value as Difficulty)}>
                    ${DIFFICULTIES.map(d => html`<option value=${d} ?selected=${d === this.difficulty}>${d[0].toUpperCase() + d.slice(1)}</option>`)}
                  </select>
                  <button class="btn btn-outline-danger" id="sudokuNew"
                          @click=${() => this.newPuzzle(round)}>New puzzle for all</button>
                </div>
                <p class="form-text">Correct digit: +10 points and the cell is yours. Wrong digit: −5. Keys: 1–9, arrows, N for notes.</p>
              </div>
            </div>`}`}
      </div>`;
  }
}
