# Multiplayer Sudoku

> [Plugin system](../../../docs/plugins.md) · [All docs](../../../docs/README.md)

Read this when changing Multiplayer Sudoku (`/sudoku`): the lobby and game setup,
the room protocol, how clients stay in sync without a server, scoring, or the
test setup.

Added on December 17, 2026 at the user's request ("make a multiplayer sudoku
game"). UI strings are English.

## What it is

Everyone in a game fills the **same** grid at the same time. A game lives in a
room, a short code in the URL (`/sudoku?room=ABCD`), so an invite is a link. When the
grid is full the highest score wins. Next to that a room offers **races** (below).

### Screens and navigation

There are five screens, and each one is a browser history entry (`updated()` in
`sudoku-game.ts` pushes `{ sdk: <screen> }`, `onPopState` shows the screen of an entry), so the
back button goes one screen back and forward goes on again:

| Screen | What | Back button of the header |
|---|---|---|
| `lobby` | name (a profile button), your earlier rooms, open games, join by code, create a room, race | - |
| `home` | the start page of a room: **Play together** or **Race the clock** (and invite / leave) | - (the browser's back leaves the room) |
| `board` | the shared board (or the form to create the room's first puzzle, the waiting room, ...) | `Room` (to `home`) |
| `overview` | the race overview of puzzles | `Room` (to `home`), or `Lobby` without a room |
| `puzzle` | a race puzzle | `Puzzles` (to `overview`); the puzzle waits there with its clock paused, and the overview has a *Continue* bar |

The room is in the address as long as you are in it. Entering a room (create, join by code, from the
list or a link) shows its `home`, except that reloading a room goes back to where it was (`SavedSession`).
*Play together* in a room without a puzzle shows the form to create one ("Create puzzle");
with a puzzle it goes to the board. The name is hidden behind the profile button (open as long as
there is no name). The rooms this browser joined (`sudokuRooms`, the latest six within 30 days) are
listed in the lobby with Join and Forget buttons.

### Lobby and set-up

The **lobby** (`/sudoku` without a room) has a button to **create a room** (a room starts
without a puzzle: `SudokuService.open`), the list of **open games**
(host, setup, players, state, a Join button) and the form to join with a code. A puzzle is
created in the room (the "Create puzzle" form of an empty room, or New game in its menu), with:

| Choice | Options |
|---|---|
| Grid | **9x9** (3x3 boxes) or **6x6** (boxes of 2 rows by 3 columns, digits 1-6) |
| Start | **Join anytime**: the first puzzle starts at once and anyone can join at any moment. **Start together**: players join a waiting room and tap *Ready*; when everybody present is ready the oldest player (the leader) starts a **5 second countdown** and the game starts for all at once. A player who steps back or joins during the countdown calls it off. Once started, a together-game no longer shows as joinable (a direct link still works). |
| Puzzles | **1 puzzle**, or a **series of 5**: puzzle k+1 starts by itself 5 seconds after puzzle k is solved, and points add up over the series. |
| Difficulty, Rules | Easy/medium/hard; Instant check or Free entry (below). |

The open games list is built from announcements: the leader of every running game
broadcasts it (see Messages), so a game disappears when its last player leaves
(or after 15 seconds of silence). The menu has a "New game…" button: it opens the
same set-up form (grid, start together or free, one puzzle or five,
difficulty, rules), prefilled with the current set-up, and replaces the game for
everybody in the room (`SudokuService.newGame`: a `sudoku.newgame` with `n + 1` and
a new seed, then a `sudoku.phase` with a higher `epoch`; a game that starts together
goes to the waiting room with everybody "not ready"). It asks first when the current
puzzle is not solved. A series still ends by itself.

When a puzzle (or a series) is solved the controls give way to a small panel
(`donePanel`): the room's scores (total and the points of this puzzle), the menu, a
settings icon (the same form, to change the next round) and a **Start puzzle** button
(**Start series** after a series) that plays another game with the same settings at
once. In the menu, Leave room and Back to home are icon buttons.

**Resetting the scores.** The room's total adds up every puzzle played in it. Two ways to
start over, for everybody: **Reset scores** (in the menu and on the solved panel; asks
first) and the box **Start the scores from zero** in the New game form. Both raise
`scoresFrom`, the lowest puzzle number `n` whose points still count (`totalsFrom`).
After a reset on a solved puzzle that puzzle no longer counts; during a puzzle it keeps
the points made so far and only the finished ones drop out. `scoresFrom` only goes up:
every client keeps the highest value it hears of (`sudoku.resetscores`, the `sudoku.newgame`
and `sudoku.sync` payloads, the saved session), so players that were away catch up. A
series counts from its own first puzzle anyway.

### Races (race the clock)

Next to the shared board there is a second way to play: **race the clock**. It is not part
of a room's game; every player does it alone, in the lobby ("Race the clock") or from the menu of a
room ("Race the clock…", which switches this player to the race screens; the others stay on
the shared board and see a stopwatch next to the name of everybody who is racing, `racing` in
`sudoku.announce`; a racer is not counted for the ready check).

- **A fixed set of puzzles** (`sudoku.race.ts`): per grid size (6x6, 9x9) and difficulty twelve
  puzzles, `9-easy-03` and so on. The seed follows from the identifier (`puzzleSeed`), so everybody
  has the same digits, always. **Never change `puzzleSeed`**: recorded times belong to the puzzle
  it generates (a test pins some seeds). Instant check is used, so mistakes can be counted.
- **The clock** (`RaceService`, a `SudokuService` that never joins a room) starts when the puzzle
  is on the screen and stops at the last digit; it survives a page reload (`sudokuRace` in
  localStorage holds the puzzle, digits, notes and start time). Notes and undo of the race are
  separate from those of the shared board.
- **The clock pauses** while the race screen is out of sight: in another tab or app
  (`visibilitychange`, `pagehide`), or while the player is on the shared board of a room. It goes
  on from where it was (`RaceService.pause`/`resume`; `pausedAt` in `sudokuRace`, so a reload does not
  count the time away either).
- **The time** is the clock plus 30 seconds per mistake (`raceScore`). Players can play a
  puzzle again; the server keeps one time per player and puzzle, the best.
- **The server** (`sudoku.racetimes.ts`, `api/src/functions/racetimes.ts`): the times are kept in
  Azure Table Storage by the Highscores Function App that Flappy Muis uses
  (`https://func-gameengine-highscores.azurewebsites.net/api/racetimes`), in the table
  `SudokuRaceTimes` (`SUDOKU_TIMES_TABLE_NAME`; created on first use; partition = puzzle,
  row = player id). A player is a random id in localStorage (`sudokuPlayerId`), shown under the
  name given when the time was sent. `GET ?puzzle=` gives the best 20 and our own place,
  `GET ?category=9-easy` the best time and number of players of every puzzle in a set, `POST`
  stores a result when it beats the player's earlier one. A time that cannot be sent is kept
  (`sudokuRacePending`) and sent the next time; the best times of this browser (`sudokuRaceBests`)
  are shown when the server is out of reach.
- **Screens**: the choice of puzzles (a set with your time and the best time of everybody and
  whose it is for each puzzle, a trophy button for the full list), the puzzle with the clock
  and your best time, and after solving a panel with your result, your place, the first places and
  buttons for the menu, the choice of puzzles, playing it again and the next puzzle.

- **Sharing a puzzle**: "Share this puzzle" (in the race menu and on the list of best times of a
  puzzle) shares `/sudoku?race=6-easy-03` (in a room with the box "Invite to room ABCD too", on by default,
  `&room=ABCD` is added: the invited player then joins that room as well, racing, and can go back to its
  shared board; the race page itself has "Share this page", with `race=9-hard`, which opens the choice
  of puzzles of that set) through the share sheet of the phone
  (`navigator.share`), or copies it. The link goes straight into a race of that puzzle: with a known
  name at once (the same puzzle that was in progress just goes on), otherwise the lobby asks for a
  name first ("You are invited to race ..."). The `race` parameter is removed from the address when
  the race starts, so that a reload does not restart it.

- **In a room**: racing is not tied to a room, but a room can be ranked. Everybody in a room
  tells the others who they are on the race times server (`racerId` in `sudoku.announce`; the
  random player id), and whether and which puzzle they race (`racing`, `racePuzzle`: the strip of the
  shared board shows a stopwatch with the puzzle number). **Racers see each other**: next to their own
  clock, the strip of the race screens lists the other players of the room: a stopwatch with how far they
  are (`progress`, percent of the empty cells filled; the puzzle number when it is another puzzle), a
  check mark with the time once they are done (`ms`, `mistakes`), or a people icon when they are on the
  shared board. All of it travels in `race` of `sudoku.announce` and changes only when the percentage
  does. A racer asks for the times of a puzzle with
  `GET ?puzzle=...&players=<ids of the room>`; the answer then also has `room`, the same ranking among
  those players. The result panel and the menu show that ranking first ("number 1 of 3 in the room",
  the overall place next to it). Without a room, or on a server that does not know `players` yet,
  only the overall ranking is shown.

- **Who is here**: the "N online" badge of a room is a button. It opens a list of the players that
  are online with what each one does (on the shared board, picking a puzzle, racing a puzzle and how far, or
  done with a time), and "Racing now": the puzzles somebody is racing, with who, and a "Race it" button
  to race along. On the choice of puzzles a stopwatch with a number marks a puzzle that is being raced by
  that many players of the room. It is all computed from the `racing`/`race` of `sudoku.announce`.
- **The overview of puzzles** shows, per puzzle, your best time, the best time of everybody with the name,
  and under it a **Times** button (with the number of players that have a time) that opens the list of
  everybody's times of that puzzle. The overview and an open list refresh themselves every 10 seconds
  (and a moment after somebody of the room finishes).
- **Real time**: the list of players and the result list of a solved puzzle follow the room as it
  happens. The room ranking is the server's list plus what the others announced in `race` (`roomBoard`), so a
  result shows up the moment it is announced, before the server has it; when somebody finishes the times are
  fetched again after 1.5 and 5 seconds, and every 10 seconds while they are on the screen.
- **Fresh times**: a solved puzzle shows the player's own time on the result list at once, while the
  server is still answering. The choice of puzzles waits for a result that is on its way (`RaceService.settled`)
  before it asks for the best times, counts the own best of this browser at once, and refreshes itself every 15
  seconds while it is on the screen.

What the server checks (`api/src/racetimes-logic.ts`, unit tested here): a known puzzle, a player id
and name of sensible length, an integer time between a plausible minimum (8 s for 6x6, 20 s for 9x9)
and three hours, at most 99 mistakes, and per client address at most 60 requests a minute. It cannot
check that the time is real: the puzzle is solved on the player's own screen, so someone who
wants to can send any time. Accepted for a casual game.

### Rules

Whoever starts a puzzle picks the **rules** (the mode travels with the puzzle):

| Rules | A digit you enter | Points |
|---|---|---|
| **Instant check** (default) | A correct digit is yours and nobody else can change it; a wrong digit is refused at once and never stays on the board. | +10 per correct digit, -5 per mistake |
| **Free entry** (SudokuPad style) | Any digit is placed and stays until someone changes or erases it; wrong digits are only shown by the hints. Nobody else can change a correct digit. | +10 per cell that shows the right digit (for the player who put it there), no penalty |

**Taking a correct digit back.** Whoever put it there can remove it with undo or erase, until the puzzle is
solved. That cell then earns nobody points any more, also when it is filled in again (`Entry.gen`, which every
client keeps: an entry made after more take-backs wins). Erase clears notes in the selection first and only
takes digits out when there are none. Not in a game of turns: a turn taken stays taken.

### Past solves

**Past solves** (lobby and room start page, `#sudokuPast` / `#sudokuHomePast`) lists the puzzles this browser
played, the last one first, with every time scored on them (`sudoku.history.ts`, `localStorage`, at most 200
puzzles). A puzzle gets in once you filled a digit (or made a mistake), its time once it is solved: the room
clock on the shared board, the race time with penalties in a race. *Play again* starts it empty: a race as a
race, any other in a new room. Best race times from before the list existed show up without a date.

### Controls (modeled on SudokuPad)

One fixed screen, no page scroll, on phones and desktops (`100dvh`, the board
takes what is left, container units for the digit sizes). Layout: undo, redo,
hints, menu | 3x3 pad | the four input modes; Multi and erase under the pad.

- **Digit**, **Corner notes**, **Centre notes**, **Colour**. Notes and colors are
  private to the player.
- **Colours** are SudokuPad's nine, sampled from its screenshots: red `#e53945`,
  orange `#f39a34`, yellow `#ffd167` / lime `#a1ff73`, teal `#06d7a0`, cyan
  `#46c1e2` / purple `#8f77ff`, pink `#fd71a0`, tan `#d5bdb9`. The pad shows them as
  coloured squares on white keys, always nine (also in 6x6; digits 1-9 pick them).
  One color fills the cell; several are equal pie wedges in palette order,
  counter-clockwise, the first wedge (lowest in the palette) always starting at
  240 degrees, counted counter-clockwise from the right: 2 colours split the cell
  at 60/240 degrees, 3 at 0/120/240, 9 at 240 + 40k (measured on SudokuPad;
  `paint()` in `sudoku-game.ts`).
- **The pad keys follow the mode**, as in SudokuPad: a big digit (with how many are left) in digit mode, a small centred digit for centre notes, and a small digit in the key's own corner for corner notes (1 top-left ... 9 bottom-right).
- **Find a digit:** with no cell selected a digit key highlights every cell that shows that digit; press it again
  (or beside the board) to stop. Cells that show the digit as a corner or centre note light up too.
- **Several cells at once:** drag over cells (mouse or touch; the board uses `touch-action: none`), Ctrl/Shift-click to
  toggle a cell, the **Multi** button left of erase to make plain taps add and
  remove cells (for phones), Shift+arrows to extend. Digits, notes, colors and
  erase then apply to every selected cell; a note or color is removed from all of
  them when every selected cell already has it. One undo step reverts a whole press.
  With one cell selected its row, column and box and the equal digits are highlighted; with several only
  the cells that share a row, column or box with every one of them. A press beside
  the board and the controls (header, empty space) or Escape deselects.
- **Corner notes** are kept in digit order and placed alternately left/right,
  row by row from the top down, so they never use the middle column
  (`cornerSlot` in `sudoku.logic.ts`). **Centre notes** are one line, two above five digits.
- **Undo/redo** of your own actions (notes, colors and digits; no digits in a game of turns).
  A digit can only be undone while the cell still shows it and is yours to change;
  actions that no longer apply are skipped.
- **Hints** (optional, only for you, remembered in the browser): mark digits in the
  wrong place (free entry only) and mark notes that clash with a placed digit in
  the row, column or box.
- **Notes clean up** (optional, on by default, in the menu): placing a digit, yours
  or another player's, removes the notes of that digit (corner and centre) from its
  row, column and box. For your own digit it is part of the same undo step.
- Keys: 1-9 or 1-6 (Shift: corner note, Alt: centre note), arrows, Space: next mode,
  Delete: erase, Ctrl+Z / Ctrl+Shift+Z.

### Links to a puzzle

The room's menu has **Link to this puzzle**: *Empty* or *With digits* (what everybody filled in; pencil
notes stay private). The link is `/sudoku?puzzle=9-medium-<seed>[&mode=free][&filled=<a digit per cell>]`
(`sudoku.link.ts`): the seed derives the puzzle, so a change of the generator changes what old links show.
Opening it creates a new room with that puzzle as a single, join-anytime game. The digits that came along
belong to nobody (`SHARED_BY`): gray, and no points.

A puzzle from elsewhere (a newspaper, a video) is linked with its givens: `/sudoku?puzzle=<81 digits, 0 for
empty>` (36 digits for 6×6). It must have exactly one solution, otherwise the link is ignored. The game calls it
*Own puzzle*; the spec carries the digits (`givens`) to everybody in the room and into the saved session.

### The room clock

The puzzle on the shared board has a clock (the chip with the clock icon in the strip, `#sudokuRoomClock`, and
"solved in m:ss" in the banner). It starts when the puzzle can be played (for a game that starts together:
when the countdown ends; for the next puzzle of a series: when it appears) and stops once it is solved.

**It stands still while the app is out of sight** (another tab or app, the page closed, or the room left).
Every browser stops its own clock, and the turn timer of its player in a game of turns (`stopClocks`/`startClocks`;
`idleAt` in the saved session). Back again, it takes over the longer time of those who played on, so the time
only stands still for the room when nobody is looking. The turn timer the others see keeps running while its
player is away; the time that counts is the one measured by that player's browser.

Nothing about it is stored on a server and no clock time travels:
a `sudoku.sync` carries `playedMs` (how long the puzzle has been going, or took), and a client that hears a
longer time moves its start back, so everybody ends up within a second or two of each other whatever their
own clocks say (`playedMs`, `shareClock` in `sudoku.service.ts`). The start and the end are part of the saved
session (`startedAt`, `finishedAt`), so a reload does not restart the clock. The race has its own clock (see
Races) which pauses when you look away.

### Taking turns

The set-up has a **Play** choice: "All at once" (the rules above) or "In turns" (`turns` in the spec). In turns:

- With **Find the first digit together** (`opening` in the spec) anybody may place the first digit; a wrong try
  costs nothing. The clock and the turns start once it is placed, with the player after the one who found it.
- A game of turns is always one puzzle, starts together (the countdown) and uses instant check.
- Who begins is chance in the first game; each next game of turns in the room is begun by the next player
  (`first` in the spec).
- One correct digit per turn, in the order the players joined (`turnOf` in `sudoku.series.ts`). A player who
  left or is racing is passed over. Notes and colours can be made at any time.
- The time of a turn is measured on the mover's own screen and travels with the digit (`ms`, `seq` in
  `sudoku.fill` and in the entries of `sudoku.sync`). A wrong digit does not end the turn and costs 30 seconds.
- The lowest total wins (`rankTurns` in `sudoku.logic.ts`). Only players with at least half as many turns as
  the busiest one compete, so joining late with one quick digit does not win.
- Times are not points: a game of turns does not count towards the room's scores.

### Resuming

The session (room, player identity, the puzzle with its setup, all digits, the
phase, ready flag, series results, your notes and colors) is saved in
`localStorage` on every change. Going to the home menu and back to `/sudoku`
rejoins the same room on the same puzzle (or the waiting room). "Leave room" in
the menu forgets it; so does 24 hours without play. Other players' newer state
replaces a stale local one when they answer the join.

## Dancing Links

`/sudoku/dancing-links` (linked at the bottom of the lobby and in the room's menu) shows Knuth's Algorithm X with dancing links
solving a puzzle: the grid, the exact cover matrix on a canvas (on 4x4 with the links drawn), play, step,
speed, and "fewest options first" to compare with taking the first column. With that option on, most puzzles are solved
without going back once; **Hard puzzle** takes one of a few (`HARD_PUZZLES` in `dlx.ts`) that need hundreds of backtracks. From the room's menu the page takes over the board as filled in (`?puzzle=` and `given=`; wrong digits are
left out). `dlx.ts` is the pure solver, a
generator that reports every move; `dlx-view.ts` is the page. The game itself does not use it.

**Timeline.** The whole search is recorded when a puzzle is loaded (`dlx-trace.ts`, at most a million moves,
in small pieces so that the page stays usable, with a progress bar while it lasts)
and every move plays forwards and backwards, since covering and uncovering are each other's inverse. The
page has an overview of the run (depth, guesses, dead ends; press or drag), a slider, a close-up with one bar
per move (drag, press, or scroll the wheel), a move number, arrow keys (Shift: 10 moves) and buttons to jump
to guesses, dead ends, the longest way back and the solution (`dlx-timeline.ts` draws the two strips).

A move about a constraint ("3 in column 5") lights up that row, column, box or cell on the grid, with the
digits that can still go there drawn faintly, and its column in the matrix.

Under the grid is the puzzle as a code (a digit per cell) and **Copy link to this move**
(`?puzzle=…&move=N`, with `follow=1` and `first=1` for the two options).

The column being worked on (c) and the option of it in the solution (r) stay outlined in the matrix, r also
on the grid. Pointing at (or pressing) the matrix names the column and row and shows them on the grid.

**Follow the algorithm** shows the pseudocode with the line that is running, and the stack of choices: per
level the column, its rows, the one being tried and the ones taken out again. Press a column to go back to
the move where it was chosen.

## Code

| File | Contents |
|---|---|
| `sudoku.logic.ts` (`src/`) | Pure logic, no DOM or network: grid geometry (9x9, 6x6), seeded generator and solver, `Round` (entries, mistakes, scores, rule modes), `supersedes`, `cornerSlot`. Unit tested in Node. |
| `sudoku.series.ts` (`src/`) | Pure game flow: `Setup`/`RoundSpec`, the derived seeds of a series, `nextSpec`, the leader and ready check (`leaderOf`, `leaderMove`), results over a series (`recordResult`, `mergeResults`, `totals`). Unit tested in Node. |
| `sudoku.race.ts`, `sudoku.raceservice.ts`, `sudoku.racetimes.ts` (`src/`) | Races: the set of puzzles, seeds and times (pure, unit tested); the race on this screen; the server calls with the player id, best times and the queue of unsent times. |
| `sudoku.undo.ts`, `sudoku.session.ts`, `sudoku.wire.ts` (`src/`) | Undo stack; saved session (localStorage, validated on load); wire types and input cleaners. |
| `sudoku.service.ts` (`src/`) | `SudokuService`: a game on the shared SignalR client (presence, sync, phases, ready, series, fill, cursor, lobby announcements). `LobbyService`: the list of open games. |
| `sudoku-game.ts`, `sudoku.css` (`src/`) | The Lit element: lobby, waiting room, board, controls, notes, hints, menu dialog, keyboard. |
| `plugin.json`, `pages/index.html`, `src/main.ts` | The manifest (tile, route), the page and its entry. The route rewrite is generated from the manifest. |

## No server state

The API only relays messages to every connected client (`/api/messages`), so
every client keeps the full state and all clients must converge. Five things
make that work:

1. **Deterministic puzzle.** A round (`RoundSpec`) is `{ n, seed, difficulty, mode, size, start, seriesTotal, seriesIndex, seriesSeed }`; only `n` and `seed` take part in the ordering. The generator
   uses a seeded PRNG (mulberry32) and no `Math.random`, so every client derives
   the identical puzzle and solution from the same seed. Puzzles have exactly one
   solution (removal keeps a cell only if the solver still finds one solution).
   Difficulty is the number of givens (9x9: 40/32/27, 6x6: 22/18/14, targeted), not solving technique.
2. **Entries are derived from the solution.** A fill message carries only
   `(cell, digit, ts)` (digit 0 = erase, free entry only); each receiver judges it
   against its own solution. Every cell holds one entry, chosen by one total order
   so all clients agree whatever order the messages arrive in: a correct digit beats
   everything else and locks the cell; among correct digits the earliest wins (ties:
   lower client id); among other entries (wrong digits, erasures) the latest wins.
   In Instant check wrong digits never become entries; they only raise the player's
   mistake count, merged with `max`.
3. **Rounds are ordered.** A new puzzle uses `n + 1`. A round replaces another when
   it has a higher `n`, or the same `n` and a lower `seed`. A room nobody is in has
   no round: a newcomer does not guess one (see below).
4. **A series needs no messages.** The seed of puzzle k is `deriveSeed(seriesSeed, k)`
   and its `n` is one higher than the puzzle before, so every client works out the
   next puzzle by itself 5 seconds after noticing that one is solved. A fill that
   arrives for the *next* puzzle makes a client that is still waiting move on first.
   The points of each finished puzzle are kept per round number `n` (`Results`, merged
   per player with `max`) so nothing is counted twice and a late joiner receives them
   in the sync (the newest 200 puzzles). Not per series index: every "New puzzle" is
   index 1 of a series of one, so those results used to overwrite each other.

   **What the screen shows:** the strip and the bold number in the menu are the
   *total* of all finished puzzles in the room plus the live score of the puzzle in
   play (an unfinished puzzle that is replaced counts for nothing). The small figures
   in the menu are the current puzzle. The banner of a single puzzle names the winner
   of that puzzle with its points; the banner of a series the winner of the total of
   that series (only its own puzzles, from `firstN(spec)` on).
5. **One leader moves the phase.** A game that starts together is in phase `waiting`,
   `countdown` or `playing`, counted by an `epoch` that only grows. Ready flags
   travel in the announcements. The oldest online player (the leader, by
   `joinedAt`, then id; it changes by itself when that player leaves) starts the
   countdown when everybody present is ready, calls it off when someone is not,
   and ends it after 5 seconds; the others follow its `sudoku.phase` messages and
   only count down locally for display. Fills are ignored outside `playing`.

## Messages

All have `gameid` = room code; handlers ignore other rooms and the client's own
messages (`connectionid`). Payloads from other clients are validated
(`sudoku.wire.ts`: `cleanPlayer`, `cleanSpec`, `cleanSnapshot`, ranges, lengths) before use.

| Type | Payload | Purpose |
|---|---|---|
| `sudoku.announce` | player (with `ready`) + current round id + phase epoch | Join and 5 s heartbeat. A peer that sees a newer round or epoch asks for a sync, one that sees an older one sends it ours. |
| `sudoku.query` | none | A newcomer asks everyone to announce and sync. |
| `sudoku.sync` | round spec, entries, mistakes, players, phase, epoch, series results, `playedMs` (the room clock) | Full state; merged into the local round. Entries are `[cell, by, ts, digit]`; the digit is missing in older messages and then means the solution. Missing setup fields mean a free-to-join single 9x9 puzzle. |
| `sudoku.newgame` | a round spec | A new game for the room with its own set-up ("New game…"); receivers reset their ready flags. |
| `sudoku.resetscores` | `{ from }` | "Reset scores": points count from puzzle number `from` on. The highest value wins. |
| `sudoku.announce` | adds `racing`, `race`, `racerId` | The player is on the race screens, not on the shared board; `race` is `{ puzzle, progress, ms, mistakes }` (puzzle, percent done, result once done); the id on the race times server. Only the player itself sets them. |
| `sudoku.phase` | `{ phase, epoch }` | The leader starts or calls off the countdown, or starts the game. The higher `epoch` wins. |
| `sudoku.fill` | `{ n, seed, clientId, cell, digit, ts }` | A player's attempt (digit 0 erases). Ignored when it is for another round. |
| `sudoku.cursor` | `{ clientId, cell }` | The cell a player selected (outlined in their color). |
| `sudoku.leave` | `{ clientId }` | Explicit leave. A silent peer is dropped from "online" after 15 s. |

A joining client sends `announce` plus `query`. If no sync arrives within 1.5 s
(and the connection is up) the room counts as empty: the screen says nobody is
there and offers to start a new game in the room (`startHere`, with the same set-up
form as the lobby) or to go back. The set-up of an earlier game is only known to its
players, so no puzzle is guessed (a made-up 9x9 used to jump to the real 6x6 game when
an earlier player came back). When a player with a game turns up, an empty-room
screen switches to that game by itself (their announce makes us ask for a sync).

The lobby uses messages without a room, heard by every client on the page:

| Type | Payload | Purpose |
|---|---|---|
| `sudoku.lobby.game` | `LobbyGame`: room code, host (the leader's name), setup, series index, player count, phase, `open` | The leader announces its game every 5 s and when the player count, phase or puzzle changes, and when asked. Entries expire after 15 s. |
| `sudoku.lobby.closed` | `{ code }` | The last player left. |
| `sudoku.lobby.query` | none | A lobby viewer asks running games to announce themselves (sent on connect). |

## Known limits

- The 5 second countdown is counted down locally from when each client receives
  the leader's message, so screens may differ by the network delay (a few hundred
  ms at most). If the leader leaves during a countdown the next oldest player takes over.
- A together-game closes to the lobby once it starts, but a direct link still lets
  someone in (they sync and play).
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
- Race times are measured on the player's own screen and sent by the browser, so a modified
  client can send any plausible time (see Races). The server's CORS only lets the site's own origin
  call it from a browser, which does not stop other clients.

## Tests

- `tests/sudoku.test.cjs`, `tests/sudoku-session.test.cjs`, `tests/sudoku-series.test.cjs`
  (part of `npm test`): generator determinism and uniqueness (9x9 and 6x6), derived series seeds,
  the leader and ready check, series results, both rule modes, convergence in all
  message orders, snapshot merge, corner-note placement, the undo stack, and the
  validation of saved sessions and wire payloads.
- `tests/browser/sudoku.test.cjs` (`npm run test:browser`): two and three
  browsers in one room over the local SignalR stand-in, a second room that must
  not be affected, a late joiner, new puzzle, win banner, leave and re-join; a
  single player on phone and desktop viewports: no page scroll, every control on
  screen, corner/centre notes, colors, undo/redo, hints in Free entry, and
  resuming the same puzzle after the home menu.
- `tests/browser/sudoku-lobby.test.cjs`: the lobby lists games with their setup, a
  6x6 series game, joining from the list, the ready check with a real 5 second
  countdown that can be called off, a together-game closing to newcomers, a series
  moving from puzzle to puzzle with totals (and a late joiner receiving them), and every
  screen fitting a 360x560 phone.
- `tests/sudoku-race.test.cjs`: puzzle identifiers and pinned seeds, times and their ranking, the
  client of the race times server with a stubbed `fetch` (player id, best times, queue of unsent
  times), and the rules of the server function.
- `tests/browser/sudoku-race.test.cjs`: pick a puzzle, the clock, a reload in the middle, a
  mistake costing 30 s, the time sent to a stand-in for the server, a second player on the same puzzle,
  playing again, the best times of a puzzle; and a room where one player races while the
  others play on, switching back and forth.
- `tests/browser/sudoku-notes.test.cjs`: notes cleaned around a placed digit (own and
  another player's, one undo step, switchable) and the SudokuPad colours and wedges.
