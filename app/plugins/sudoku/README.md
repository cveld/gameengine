# Multiplayer Sudoku

> [Plugin system](../../../docs/plugins.md) · [All docs](../../../docs/README.md)

Read this when changing Multiplayer Sudoku (`/sudoku`): the room protocol, how
clients stay in sync without a server, scoring, or the test setup.

Added on December 17, 2026 at the user's request ("make a multiplayer sudoku
game"). UI strings are English.

## What it is

Everyone in a room fills the **same** grid at the same time. A correct digit
claims the cell for that player (+10 points) and locks it; a wrong digit costs
5 points and changes nothing on the board. When the grid is full the highest
score wins. Notes (pencil marks) are private to each player. Rooms are a short
code in the URL (`/sudoku?room=ABCD`), so an invite is a link; the browser's back
button leaves and re-joins the room like in Tandem Ruimteschip.

## Code

| File | Contents |
|---|---|
| `sudoku.logic.ts` (`src/`) | Pure logic, no DOM or network: seeded generator and solver, `Round` (claims, mistakes, scores), `supersedes`. Unit tested in Node. |
| `sudoku.service.ts` (`src/`) | Room on the shared SignalR client: presence, sync, new game, fill, cursor. |
| `sudoku-game.ts`, `sudoku.css` (`src/`) | The Lit element: lobby, board, scoreboard, number pad, notes, keyboard. |
| `plugin.json`, `pages/index.html`, `src/main.ts` | The manifest (tile, route), the page and its entry. The route rewrite is generated from the manifest. |

## No server state

The API only relays messages to every connected client (`/api/messages`), so
every client keeps the full state and all clients must converge. Three things
make that work:

1. **Deterministic puzzle.** A round is `{ n, seed, difficulty }`. The generator
   uses a seeded PRNG (mulberry32) and no `Math.random`, so every client derives
   the identical puzzle and solution from the same seed. Puzzles have exactly one
   solution (removal keeps a cell only if the solver still finds one solution).
   Difficulty is the number of givens (40/32/27 targeted), not solving technique.
2. **Claims are derived from the solution.** A fill message carries only
   `(cell, digit, ts)`; each receiver checks it against its own solution. A correct
   fill claims the cell; if two players claim one cell at the same time the lower
   `(ts, clientId)` wins on every client, whatever order the messages arrive in.
   Mistake counts are per player and merged with `max`.
3. **Rounds are ordered.** A new game uses `n + 1`. A round replaces another when
   it has a higher `n`, or the same `n` and a lower `seed`. The first round of an
   empty room is provisional (`n = 0`) and loses to any real round.

## Messages

All have `gameid` = room code; handlers ignore other rooms and the client's own
messages (`connectionid`). Payloads from other clients are validated
(`cleanPlayer`, `cleanRoundId`, ranges, lengths) before use.

| Type | Payload | Purpose |
|---|---|---|
| `sudoku.announce` | player + current round id | Join and 5 s heartbeat. A peer that sees a newer round asks for a sync, one that sees an older round sends it ours. |
| `sudoku.query` | none | A newcomer asks everyone to announce and sync. |
| `sudoku.sync` | round, claims, mistakes, players | Full state; merged into the local round. |
| `sudoku.newgame` | `{ n, seed, difficulty }` | Start a new puzzle for the room. |
| `sudoku.fill` | `{ n, seed, clientId, cell, digit, ts }` | A player's attempt. Ignored when it is for another round. |
| `sudoku.cursor` | `{ clientId, cell }` | The cell a player selected (outlined in their color). |
| `sudoku.leave` | `{ clientId }` | Explicit leave. A silent peer is dropped from "online" after 15 s. |

A joining client sends `announce` plus `query`. If no sync arrives within 1.5 s
(and the connection is up) it starts a provisional first puzzle.

## Known limits

- Timestamps come from each client's clock, so a badly skewed clock can win ties
  for simultaneous claims. Only simultaneous claims are affected.
- Anyone who reads the page's memory can see the solution; this is a casual game,
  not a cheat-proof one.
- A mistake is counted even if another player had just claimed that cell. Keeps
  the counts order independent.
- No persistence: when everyone leaves, the room and its scores are gone.

## Tests

- `tests/sudoku.test.cjs` (part of `npm test`): generator determinism and
  uniqueness, claim conflicts, snapshot merge, round ordering.
- `tests/browser/sudoku.test.cjs` (`npm run test:browser`): two and three
  browsers in one room over the local SignalR stand-in, a second room that must
  not be affected, a late joiner, new puzzle, win banner, leave and re-join.
