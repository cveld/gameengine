# Gameengine site

A multi-page site built with [Vite](https://vitejs.dev/), TypeScript and
[Lit](https://lit.dev/). It replaced the Angular 12 app in November 2026.

## Layout

Every game is a plugin in `plugins/<id>/` (see [../docs/plugins.md](../docs/plugins.md));
the rest is the core that discovers and hosts them.

| Path | Contents |
|---|---|
| `plugins/<id>/` | One game: `plugin.json` (tile, route, pages or embed, assets), `pages/`, `src/`, `public/` (served at `/assets/<mount>/`), `tests/`, optional `README.md`/`docs/`. |
| `pages/index.html`, `pages/play/index.html` | The only core pages: the home page and the generic play page that hosts embedded static games. |
| `src/pages/home.ts`, `src/pages/play.ts` | Entry points of those two pages. |
| `src/engine/` | The SDK for plugins: `registry.ts` (discovers `plugin.json` files), `plugin.ts` (manifest type), `signalr.ts` (one SignalR connection per page, messages via `/api/messages`), `presence.ts` (who is online plus a results feed), `history.ts` and `profile.ts` (localStorage), `observable.ts` (`Value`/`Emitter`), `element.ts` (`PageElement`: Lit in the light DOM so Bootstrap applies), `join-form.ts`, `base.ts`. |
| `src/styles/` | Shared styles (Bootstrap, tiles, version footer, generic embedded-game frames). Game-specific styles live in the plugin. |
| `scripts/plugins.cjs` | Plugin discovery and validation, shared by Vite, the stamp script and the tests. |
| `scripts/stamp-build.cjs` | Stamps the commit into every page's footer and into the HTML files plugins list in `stamp` (Orbit, with cache-busting query strings). |
| `staticwebapp.base.json` | The fixed part of the Static Web Apps config; the routes in `dist/staticwebapp.config.json` are generated from the manifests. |
| `public/` | Only `favicon.ico`. |
| `tests/` | Core tests: Node tests (`npm test`) and browser tests (`tests/browser`, `npm run test:browser`); `tests/helpers/` is shared. Plugin tests are in their plugin. |

Pages (the list is whatever the plugins declare; see each `plugin.json`):

- `/` home: one tile per visible plugin, ordered by `order`.
- `/engine` (with `/engine/create`, `/engine/debug`, `/engine/tabs/<n>` handled in the page), `/memory`, `/simon`, `/coop`, `/sudoku` (rooms via `?room=`), `/orbit` chooser, `/orbit/classic`, `/orbit/diagnostics`.
- Embedded static games (`/maze`, `/maze-rooms`, `/flappy-muis`, `/marble-race`, `/mist-whitechapel`, `/orbit/catch`): `pages/play/` shows the game from the plugin's `embed` in a frame. The frame may send a back message (fixed target from the manifest) and, for Marble Race, `marble:immersive`.

The card-game engine keeps its tabs in `sessionStorage`, so they survive a reload.

## Adding a game

Create `plugins/<id>/plugin.json` plus the game's pages or static files; nothing
else in the repository changes. Steps and the manifest reference:
[../docs/plugins.md](../docs/plugins.md). The index of all documentation is
[../docs/README.md](../docs/README.md).

## Commands

Run from `app/` with Node 22 (`.nvmrc`):

```sh
npm ci
npm run dev           # http://localhost:5173, /api proxied to the Functions host on :7071
npm run build         # dist/, with the commit stamped into the footers
npm run typecheck
npm test              # unit tests of the core and every plugin (Node only)
npm run build && npm run test:browser   # Playwright tests against dist/
```

`npm run test:browser` uses an installed Playwright (`require("playwright")`, or
`ORBIT_PLAYWRIGHT_MODULE`) and runs against `dist/`. Every browser test file
(`tests/browser/*.test.cjs` and `plugins/*/tests/browser/*.test.cjs`) starts its
own browser and a local SignalR stand-in (`tests/helpers/browser-suite.cjs`).
`tests/browser/site.test.cjs` checks the home page and navigation, with its
expectations derived from the plugin manifests; each plugin tests its own game.
Orbit's suites additionally need `ORBIT_TEST_ROOT` (see its `docs/validation.md`).
Two tests in `plugins/orbit/tests/browser/orbit-xr.test.cjs` (VR/AR independence,
Exit VR during capability changes) already failed on the Angular version and still do.

Source/dev-server pages show `Commit: development`; only `npm run build`
stamps a commit (`(local changes)` when the checkout is dirty).
