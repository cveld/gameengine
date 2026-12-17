# Multiplayer Sudoku

> [Plugin system](../../../docs/plugins.md) · [All docs](../../../docs/README.md)

Read this when changing Multiplayer Sudoku (`/sudoku`): the room protocol, how
clients stay in sync without a server, scoring, or the test setup.

Added on December 17, 2026 at the user's request ("make a multiplayer sudoku
game"). UI strings are English.

## What it is

Everyone in a room fills the **same** grid at the same time. Rooms are a short
code in the URL (`/sudoku?room=ABCD`), so an invite is a link; the browser's back
button leaves and re-joins the room like in Tandem Ruimteschip. When the grid is
full the highest score wins.

Whoever starts a puzzle picks the **rules** (the mode travels with the puzzle):

| Rules | A digit you enter | Points |
|---|---|---|
| **Instant check** (default) | A correct digit is yours and locks the cell; a wrong digit is refused at once and never stays on the board. | +10 per correct digit, -5 per mistake |
| **Free entry** (SudokuPad style) | Any digit is placed and stays until someone changes or erases it; wrong digits are only shown by the hints. A correct digit locks the cell. | +10 per cell that shows the right digit (for the player who put it there), no penalty |

### Controls (modeled on SudokuPad)

One fixed screen, no page scroll, on phones and desktops (`100dvh`, the board
takes what is left, container units for the digit sizes). Layout: undo, redo,
hints, menu | 3x3 pad | the four input modes; erase under the pad.

- **Digit**, **Corner notes**, **Centre notes**, **Colour** (the pad turns into a
  palette of nine colors; several colors split a cell like a pie). Notes and
  colors are private to the player.
- **The pad keys follow the mode**, as in SudokuPad: a big digit (with how many are left) in digit mode, a small centred digit for centre notes, and a small digit in the key's own corner for corner notes (1 top-left ... 9 bottom-right).
- **Several cells at once:** drag over cells (mouse or touch; the board uses `touch-action: none`), Ctrl/Shift-click to
  toggle a cell, the **Multi** switch in the header to make plain taps add and
  remove cells (for phones), Shift+arrows to extend. Digits, notes, colors and
  erase then apply to every selected cell; a note or color is removed from all of
  them when every selected cell already has it. One undo step reverts a whole press.
  Peers and equal digits are highlighted for the last selected cell. A press beside
  the board and the controls (header, empty space) or Escape deselects.
- **Corner notes** are kept in digit order and placed alternately left/right,
  row by row from the top down, so they never use the middle column
  (`cornerSlot` in `sudoku.logic.ts`). **Centre notes** are one line, two above five digits.
- **Undo/redo** of your own actions (notes, colors, and digits in free entry).
  A digit can only be undone while the cell still shows it and is not locked;
  actions that no longer apply are skipped. Correct digits are final.
- **Hints** (optional, only for you, remembered in the browser): mark digits in the
  wrong place (free entry only) and mark notes that clash with a placed digit in
  the row, column or box.
- Keys: 1-9 (Shift: corner note, Alt: centre note), arrows, Space: next mode,
  Delete: erase, Ctrl+Z / Ctrl+Shift+Z.

### Resuming

The session (room, player identity, the puzzle, all digits, your notes and
colors) is saved in `localStorage` on every change. Going to the home menu and
back to `/sudoku` rejoins the same room on the same puzzle. "Leave room" in the
menu forgets it; so does 24 hours without play. Other players' newer state
replaces a stale local one when they answer the join.

## Code

| File | Contents |
|---|---|
| `sudoku.logic.ts` (`src/`) | Pure logic, no DOM or network: seeded generator and solver, `Round` (entries, mistakes, scores, rule modes), `supersedes`, `cornerSlot`. Unit tested in Node. |
| `sudoku.undo.ts`, `sudoku.session.ts`, `sudoku.wire.ts` (`src/`) | Undo stack; saved session (localStorage, validated on load); wire types and input cleaners. |
| `sudoku.service.ts` (`src/`) | Room on the shared SignalR client: presence, sync, new game, fill, cursor. |
| `sudoku-game.ts`, `sudoku.css` (`src/`) | The Lit element: lobby, board, controls, notes, hints, menu dialog, keyboard. |
| `plugin.json`, `pages/index.html`, `src/main.ts` | The manifest (tile, route), the page and its entry. The route rewrite is generated from the manifest. |

## No server state

The API only relays messages to every connected client (`/api/messages`), so
every client keeps the full state and all clients must converge. Three things
make that work:

1. **Deterministic puzzle.** A round is `{ n, seed, difficulty, mode }` (`mode` is the rule mode; it does not take part in the ordering). The generator
   uses a seeded PRNG (mulberry32) and no `Math.random`, so every client derives
   the identical puzzle and solution from the same seed. Puzzles have exactly one
   solution (removal keeps a cell only if the solver still finds one solution).
   Difficulty is the number of givens (40/32/27 targeted), not solving technique.
2. **Entries are derived from the solution.** A fill message carries only
   `(cell, digit, ts)` (digit 0 = erase, free entry only); each receiver judges it
   against its own solution. Every cell holds one entry, chosen by one total order
   so all clients agree whatever order the messages arrive in: a correct digit beats
   everything else and locks the cell; among correct digits the earliest wins (ties:
   lower client id); among other entries (wrong digits, erasures) the latest wins.
   In Instant check wrong digits never become entries; they only raise the player's
   mistake count, merged with `max`.
3. **Rounds are ordered.** A new game uses `n + 1`. A round replaces another when
   it has a higher `n`, or the same `n` and a lower `seed`. The first round of an
   empty room is provisional (`n = 0`) and loses to any real round.

## Messages

All have `gameid` = room code; handlers ignore other rooms and the client's own
messages (`connectionid`). Payloads from other clients are validated
(`sudoku.wire.ts`: `cleanPlayer`, `cleanNewGame`, `cleanSnapshot`, ranges, lengths) before use.

| Type | Payload | Purpose |
|---|---|---|
| `sudoku.announce` | player + current round id | Join and 5 s heartbeat. A peer that sees a newer round asks for a sync, one that sees an older round sends it ours. |
| `sudoku.query` | none | A newcomer asks everyone to announce and sync. |
| `sudoku.sync` | round (with mode), entries, mistakes, players | Full state; merged into the local round. Entries are `[cell, by, ts, digit]`; the digit is missing in older messages and then means the solution. |
| `sudoku.newgame` | `{ n, seed, difficulty, mode }` | Start a new puzzle for the room; a missing `mode` means `check`. |
| `sudoku.fill` | `{ n, seed, clientId, cell, digit, ts }` | A player's attempt (digit 0 erases). Ignored when it is for another round. |
| `sudoku.cursor` | `{ clientId, cell }` | The cell a player selected (outlined in their color). |
| `sudoku.leave` | `{ clientId }` | Explicit leave. A silent peer is dropped from "online" after 15 s. |

A joining client sends `announce` plus `query`. If no sync arrives within 1.5 s
(and the connection is up) it starts a provisional first puzzle.

## Known limits

- Timestamps come from each client's clock, so a badly skewed clock can win ties
  for simultaneous claims. Only simultaneous claims are affected.
- Anyone who reads the page's memory can see the solution; this is a casual game,
  not a cheat-proof one.
- A mistake (Instant check) is counted even if another player had just claimed
  that cell. Keeps the counts order independent.
- In Free entry a failing undo or erase, and the locked look of a cell, reveal that
  the digit was right even when the hints are off. Accepted.
- Only your own browser remembers a room (localStorage). When everyone has left
  and nobody saved the room, it and its scores are gone.
- Notes and colors are not shared and not undoable across rounds.

## Tests

- `tests/sudoku.test.cjs`, `tests/sudoku-session.test.cjs` (part of `npm test`):
  generator determinism and uniqueness, both rule modes, convergence in all
  message orders, snapshot merge, corner-note placement, the undo stack, and the
  validation of saved sessions and wire payloads.
- `tests/browser/sudoku.test.cjs` (`npm run test:browser`): two and three
  browsers in one room over the local SignalR stand-in, a second room that must
  not be affected, a late joiner, new puzzle, win banner, leave and re-join; a
  single player on phone and desktop viewports: no page scroll, every control on
  screen, corner/centre notes, colors, undo/redo, hints in Free entry, and
  resuming the same puzzle after the home menu.
