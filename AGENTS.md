# Project instructions

Read `README.md` before working in this repository. For work on the site
(Vite, TypeScript, Lit), also read `app/README.md` and the relevant source files.

## Architecture rule

Every game/tile is a **plugin**: a self-contained folder `app/plugins/<id>/` with a
`plugin.json` manifest, its pages, code, assets and tests. The core
(`app/src/engine`, `app/pages`, `app/vite.config.ts`, `app/scripts`) must not
name or import any game; plugins must not import each other. Do not add a game
to a central list; `app/tests/plugins.test.cjs` enforces this.

## Lazy-loaded documentation

Start from [docs/README.md](docs/README.md), the index of all documents, and
open only the one your task touches. Each document starts with a "Read this
when ..." line. Do not read whole directories of docs.

- Adding/removing/changing a game or tile, routes, embedded games, or how plugins
  are discovered: [docs/plugins.md](docs/plugins.md).
- A specific game: the `README.md` in its plugin folder (`app/plugins/<id>/`;
  Orbit's names the one or two files in its `docs/` you need).
- GitHub Actions workflow, build caching or deployment:
  [docs/deployment.md](docs/deployment.md).

## Working conventions

- Check git status before making changes and preserve unrelated work.
- Do not stage or commit unless the user requests it.
- Keep new documentation, comments, and UI strings in English.
- Documentation: one topic per file, with a "Read this when ..." line at the
  top; link to siblings instead of "above"/"below"; game docs live in the
  plugin, and new documents are added to `docs/README.md`. Split a document
  that grows past a few hundred lines.
- Exclude `node_modules` when searching for project instructions or source files;
  avoid unrestricted recursive directory scans.
