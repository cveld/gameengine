# Plugin system

> [All docs](README.md)

Read this when adding, removing or changing a game/tile, a route, or anything
in how the site discovers games. Game-specific details live with each plugin
(see [Installed plugins](#installed-plugins)); read only the one your task touches.

Introduced on December 17, 2026 at the user's request: tiles must not be bound
together in one monolith. Before that, one catalog (`catalog.ts`), one route file
(`staticwebapp.config.json`), one `public/assets/` tree, one `src/games/` tree and
one test list named every game.

## The idea

**Every game is a plugin: a folder `app/plugins/<id>/` that holds everything the
game needs.** The core (`app/src/engine`, `app/pages`, the Vite config, the
scripts) knows no game by name; it discovers plugins at build time. Adding a
game is adding a folder; removing it is deleting the folder. No core file lists
any game, and a test enforces that.

```text
app/plugins/<id>/
  plugin.json        manifest: tile, route, pages or embed, assets   (required)
  pages/*.html       pages the plugin owns (HTML entry points)
  src/               TypeScript, CSS; entries are loaded by the pages
  public/            static files, served at /assets/<mount>/ (default mount: <id>)
  embed.css          styles for an embedded game on the generic play page (optional)
  tests/*.test.cjs   Node unit tests; tests/browser/*.test.cjs: Playwright tests
  README.md, docs/   documentation, read on demand (optional)
```

Two kinds of plugin:

- **Page plugin** (`pages`): a TypeScript/Lit game with its own HTML page(s), for
  example Memory, Sudoku, Orbit. A page's built file is `<route>/index.html`.
- **Embedded plugin** (`embed`): a static game (an `index.html` with its own
  scripts) shown by the core play page in an iframe, for example Maze, Marble Race.
  Its URLs under `/assets/<mount>/` stay exactly as they were (the Quest opens them directly).

## Manifest reference (`plugin.json`)

The authoritative description and validation is `app/scripts/plugins.cjs`; the
browser-side type is `app/src/engine/plugin.ts`.

| Field | Meaning |
|---|---|
| `id` | Must equal the folder name; lowercase letters, digits, `-`. |
| `title`, `description`, `icon` | Tile content. `icon` is `{ "bootstrap": "bi-..." }` or `{ "emoji": "..." }`. |
| `order` | Position on the home page (lower first). Leave gaps (10, 20, ...). |
| `route` | The tile's URL. |
| `hidden` | `true`: no tile; the game is reached from another plugin (Orbit Catch). |
| `pages` | `[{ route, html, rewrite? }]`; `rewrite` lists extra URL patterns the same page serves (the card engine adds `/engine/*`). A page must serve the tile `route`. |
| `embed` | `{ src, layout, frameClass?, allow?, back?, immersiveMessage? }`, see below. Needs `assets`. |
| `assets` | `{ dir, mount? }`: files under `dir` are served at `/assets/<mount>/`. |
| `stamp` | HTML files inside the assets that get the build commit label and cache-busting URLs (Orbit's `index.html`). |

A plugin has `pages` or `embed`, never both. Loading fails with a message naming
the plugin when a manifest is invalid, or when two plugins claim the same route
or asset mount.

### Embedded games

`embed.layout` is `"boxed"` (title bar with "Terug naar start" and a sized frame,
used by Maze, Maze Rooms, Flappy Muis) or `"fit"` (the game fills the page and its
own header holds the back link: Orbit Catch, Marble Race, Mist over Whitechapel).
For `fit`, the play page accepts a message only from that frame and the page's
origin: `embed.back.message` navigates to the fixed `embed.back.target`;
`embed.immersiveMessage` toggles the iPhone fullscreen fallback (Marble Race).
Frame sizes and other styling belong to the plugin: `embed.css`, using the
`frameClass` from the manifest. The core only provides the generic classes
`.game-frame-wrap`, `.fit-stage` and `.fit-frame`.

## What the core does with plugins

| Where | What |
|---|---|
| `app/scripts/plugins.cjs` | Reads and validates every manifest; computes the route table, output files and asset lists. Shared by Vite, `stamp-build.cjs` and the tests. |
| `app/vite.config.ts` (`gameengine-plugins`) | Build inputs from the plugins' pages; moves each built page to `<route>/index.html`; copies plugin assets to `dist/assets/<mount>/`; **generates `dist/staticwebapp.config.json`**; in dev serves plugin assets and applies the same URL rewrites. |
| `app/staticwebapp.base.json` | The non-route part of the Static Web Apps config (fallback, runtime). The routes are generated. |
| `app/src/engine/registry.ts` | Browser-side registry via `import.meta.glob("/plugins/*/plugin.json")`: `tiles` for the home page, `embeddedGameForPath` and `loadEmbedStyles` for the play page. |
| `app/pages/index.html`, `app/pages/play/index.html` | The only core pages: the home page (a card per visible plugin, in `order`) and the generic play page. Unknown URLs show the home page. |
| `app/scripts/stamp-build.cjs` | Stamps the commit into every page, and into the HTML files listed in a plugin's `stamp`. |
| `app/src/engine/` | The SDK plugins may use: `base`, `element` (Lit in the light DOM), `signalr`, `presence`, `join-form`, `profile`, `history`, `observable`, `storage`, `messages`. |

## Rules (checked by `app/tests/plugins.test.cjs`)

- A plugin imports only itself, bare packages, and the core SDK (`@/engine/...`,
  `@/styles/...`). Never another plugin, never other core internals.
- A plugin's static files do not load another plugin's `/assets/<mount>/`. Shared
  code goes into `src/engine/` (and then belongs to the SDK) or is duplicated.
- No plugin route appears as a string in core code.
- Links between plugins go through URLs only (Orbit's chooser links to `/orbit/catch`).
- Each plugin brings its own tests. Core tests derive their expectations from the
  manifests (the home-page test builds the expected tile list from them).

## Adding a game

1. Create `app/plugins/<id>/plugin.json` (copy a similar plugin's).
2. Page plugin: write `pages/index.html` (`<script type="module" src="../src/main.ts">`,
   the `#app` element and the version footer as in the other pages) and `src/`.
   Embedded plugin: put the game in `public/` (its `index.html` is the entry), set
   `assets` and `embed`, and add `embed.css` if the frame needs styling.
3. Add tests under `tests/` (and `tests/browser/` for multi-browser flows;
   use `app/tests/helpers/browser-suite.cjs`).
4. Optional: `README.md` for what the code does not show.
5. `cd app && npm run build && npm test`. The tile, route, assets and Static Web
   Apps rewrite appear without touching any other file.

## Installed plugins

| Plugin (route) | Kind | Documentation |
|---|---|---|
| `engine` Card-game engine (`/engine`, `/engine/*`; images at `/assets/cards/`) | page | none; see `app/plugins/engine/src` |
| `memory` Memory (`/memory`) | page | none |
| `simon` Simon Says (`/simon`) | page | none |
| `maze`, `maze-rooms`, `flappy-muis` | embedded, `boxed` | none; the embedded-game section above covers them |
| `coop` Tandem Ruimteschip (`/coop`) | page | none |
| `orbit` Orbit chooser, Classic Orbit, diagnostics (`/orbit`, `/orbit/classic`, `/orbit/diagnostics`) | page + static game | [orbit/README.md](../app/plugins/orbit/README.md) |
| `orbit-catch` Orbit Catch (`/orbit/catch`, hidden tile) | embedded, `fit` | [orbit/README.md](../app/plugins/orbit/README.md) |
| `marble-race` Marble Race (`/marble-race`) | embedded, `fit` | [marble-race/README.md](../app/plugins/marble-race/README.md) |
| `mist-whitechapel` Mist over Whitechapel (`/mist-whitechapel`) | embedded, `fit` | [mist-whitechapel/README.md](../app/plugins/mist-whitechapel/README.md) |
| `sudoku` Multiplayer Sudoku (`/sudoku`) | page | [sudoku/README.md](../app/plugins/sudoku/README.md) |

## History

Since November 20, 2026 the site is Vite + TypeScript + Lit (see `app/README.md`);
the Angular app, its routing module and its per-game wrapper components are
gone. Parts of the Orbit, Marble Race and Mist documents describe Angular
components (`OrbitComponent`, `OrbitCatchComponent`, `MarbleRaceComponent`,
`.orbit-fit` in `styles.scss`, ...); those parts are history, their behavior was
ported. The generic `.orbit-fit`/`.orbit-fit-frame` classes are now `.fit-stage`/`.fit-frame`.
Until December 17, 2026 the games were spread over `src/games/`, `src/pages/`,
`pages/`, `public/assets/` and `tests/`, with the list of games in `src/engine/catalog.ts`.
