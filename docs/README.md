# Documentation index

Start here. Read only the document your task touches; each one opens with a
"Read this when ..." line so you can tell quickly whether it applies.

The always-needed basics are not here: `README.md` (root) and `app/README.md`
(layout, commands). Documentation of a game lives **with its plugin** in
`app/plugins/<id>/`; this index only points there.

| Task | Read |
|---|---|
| Add, remove or change a game/tile, a route, an embedded game, or how games are discovered | [plugins.md](plugins.md) (the plugin system, about 110 lines) |
| Work on Multiplayer Sudoku | [../app/plugins/sudoku/README.md](../app/plugins/sudoku/README.md) |
| Work on Mist over Whitechapel (including its Quest 2 VR mode) | [../app/plugins/mist-whitechapel/README.md](../app/plugins/mist-whitechapel/README.md) |
| Work on Marble Race | [../app/plugins/marble-race/README.md](../app/plugins/marble-race/README.md) |
| Work on anything Orbit (Classic, Catch, chooser, WebXR, diagnostics) | [../app/plugins/orbit/README.md](../app/plugins/orbit/README.md), which says which of its `docs/` files to open |
| Change the GitHub Actions workflow, build caching or deployment | [deployment.md](deployment.md) |
| Look up what happened to branches on November 9, 2026 | [history/branch-inventory-2026-11-09.md](history/branch-inventory-2026-11-09.md) (history only) |

Plugins without a README (Memory, Simon, Co-op, card-game engine, Maze, Maze
Rooms, Flappy Muis) have nothing the code does not show; see their
`plugin.json` and `src/`.

## Conventions for these documents

- One topic per file, with a `# Title`, a breadcrumb and a "Read this when ..."
  line at the top. Keep a file focused enough that reading all of it is cheap;
  split it when it grows past a few hundred lines or starts covering a second topic.
- Game documentation goes in the plugin (`app/plugins/<id>/README.md`, longer
  material in `app/plugins/<id>/docs/`), so deleting a plugin deletes its docs.
  Add a row to the tables here and in [plugins.md](plugins.md). Only write a
  README when there is something a reader cannot see in the code (protocols,
  decisions, platform quirks).
- Link to a sibling document instead of saying "above" or "below".
- Write documentation in English. Dates matter: say when a decision was made.
