// Plugin discovery for the build, the dev server and the tests.
//
// Every game/tile is a plugin: a folder `plugins/<id>/` with a `plugin.json`
// manifest. The core (this repository's `src/engine`, `pages/`, the Vite config)
// knows no game by name; it discovers plugins here. See docs/plugins.md.
//
// Manifest fields (all paths relative to the plugin folder):
//   id           folder name; also the default asset mount (/assets/<id>/)
//   title, description, icon ({ bootstrap } or { emoji })
//   order        position of the tile on the home page (lower first)
//   route        the tile's URL
//   hidden       true: no tile (the game is reached from another plugin)
//   pages        [{ route, html, rewrite? }] pages the plugin owns; `rewrite`
//                lists extra URL patterns served by the same page (default: [route])
//   embed        static game shown by the core "play" page in an iframe:
//                { src, layout: "boxed" | "fit", frameClass?, allow?, back?, immersiveMessage? }
//   assets       { dir, mount? } static files served at /assets/<mount>/ (mount defaults to id)
//   stamp        HTML files inside the assets mount that get the build commit
//                and cache-busting query strings (see scripts/stamp-build.cjs)
//
// A plugin has pages or embed, not both. Plugins never import each other.

const fs = require("node:fs");
const path = require("node:path");

const ID = /^[a-z][a-z0-9-]*$/;
const ROUTE = /^\/[a-z0-9\-/]+$/;

/** Core pages that are not plugins. The play page hosts every `embed` plugin. */
const CORE_PAGES = [
  { route: "/", html: "pages/index.html" },
  { route: "/play", html: "pages/play/index.html" }
];

function fail(id, message) {
  throw new Error(`plugins/${id}/plugin.json: ${message}`);
}

function validate(manifest, id, dir) {
  const need = (cond, message) => cond || fail(id, message);
  need(manifest.id === id, `"id" must equal the folder name "${id}"`);
  need(ID.test(id), `id must match ${ID}`);
  for (const key of ["title", "description"]) need(typeof manifest[key] === "string", `"${key}" is required`);
  need(manifest.icon && (manifest.icon.bootstrap || manifest.icon.emoji), `"icon" needs bootstrap or emoji`);
  need(Number.isFinite(manifest.order), `"order" must be a number`);
  need(typeof manifest.route === "string" && ROUTE.test(manifest.route), `"route" must look like /my-game`);
  need(Boolean(manifest.pages) !== Boolean(manifest.embed), `a plugin has either "pages" or "embed"`);
  const mount = manifest.assets ? manifest.assets.mount || id : undefined;
  if (manifest.assets) {
    need(typeof manifest.assets.dir === "string", `"assets.dir" is required`);
    need(ID.test(mount), `assets.mount must match ${ID}`);
    need(fs.existsSync(path.join(dir, manifest.assets.dir)), `assets.dir "${manifest.assets.dir}" does not exist`);
  }
  for (const page of manifest.pages || []) {
    need(typeof page.route === "string" && ROUTE.test(page.route), `page route "${page.route}" is invalid`);
    need(typeof page.html === "string" && fs.existsSync(path.join(dir, page.html)), `page html "${page.html}" does not exist`);
    for (const pattern of page.rewrite || []) need(/^\/[a-z0-9\-/]+(\/\*)?$/.test(pattern), `rewrite "${pattern}" is invalid`);
  }
  if (manifest.pages) need(manifest.pages.some(p => p.route === manifest.route), `no page serves the tile route ${manifest.route}`);
  if (manifest.embed) {
    need(manifest.assets, `"embed" needs "assets"`);
    need(typeof manifest.embed.src === "string" && manifest.embed.src.startsWith(`/assets/${mount}/`), `embed.src must be under /assets/${mount}/`);
    need(["boxed", "fit"].includes(manifest.embed.layout), `embed.layout must be "boxed" or "fit"`);
  }
  for (const file of manifest.stamp || []) {
    need(manifest.assets && fs.existsSync(path.join(dir, manifest.assets.dir, file)), `stamp file "${file}" is not in the assets`);
  }
}

/** Reads and validates every plugin, ordered for the home page. */
function loadPlugins(appRoot) {
  const root = path.join(appRoot, "plugins");
  const plugins = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    const file = path.join(dir, "plugin.json");
    if (!fs.existsSync(file)) throw new Error(`plugins/${entry.name} has no plugin.json`);
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    validate(manifest, entry.name, dir);
    plugins.push({ ...manifest, dir, mount: manifest.assets ? manifest.assets.mount || manifest.id : undefined });
  }
  plugins.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

  const seen = new Map();
  const claim = (route, owner) => {
    if (seen.has(route)) throw new Error(`route ${route} is claimed by both ${seen.get(route)} and ${owner}`);
    seen.set(route, owner);
  };
  const mounts = new Map();
  for (const p of plugins) {
    if (p.mount) {
      if (mounts.has(p.mount)) throw new Error(`asset mount "${p.mount}" is used by both ${mounts.get(p.mount)} and ${p.id}`);
      mounts.set(p.mount, p.id);
    }
    if (p.embed) claim(p.route, p.id);
    for (const page of p.pages || []) for (const route of new Set([page.route, ...(page.rewrite || [])])) claim(route, p.id);
  }
  for (const page of CORE_PAGES) claim(page.route, "core");
  return plugins;
}

/**
 * URL rewrites for Azure Static Web Apps (and the dev server and tests):
 * `{ route, rewrite }` where `rewrite` is the built file. A page's file is
 * `<route>/index.html`; embedded games share the core play page.
 */
function routeRewrites(plugins) {
  const out = [];
  for (const p of plugins) {
    if (p.embed) out.push({ route: p.route, rewrite: "/play/index.html" });
    for (const page of p.pages || []) {
      for (const route of page.rewrite || [page.route]) out.push({ route, rewrite: `${page.route}/index.html` });
    }
  }
  return out;
}

/** Where the built HTML of a page ends up in dist/ (route "/" is index.html). */
const outputFile = route => (route === "/" ? "index.html" : `${route.slice(1)}/index.html`);

/** The complete staticwebapp.config.json: the committed base plus generated routes. */
function staticWebAppConfig(appRoot, plugins) {
  const base = JSON.parse(fs.readFileSync(path.join(appRoot, "staticwebapp.base.json"), "utf8"));
  return { routes: routeRewrites(plugins), ...base };
}

/** Applies the rewrites like Azure Static Web Apps does; unmatched paths are returned unchanged. */
function rewritePath(rewrites, pathname) {
  const hit = rewrites.find(({ route }) => route.endsWith("/*")
    ? pathname === route.slice(0, -2) || pathname.startsWith(route.slice(0, -1))
    : pathname === route || pathname === route + "/");
  return hit ? hit.rewrite : pathname;
}

/** Every file under a plugin's asset directory, as [absolute path, path inside dist/]. */
function assetFiles(plugin) {
  if (!plugin.assets) return [];
  const base = path.join(plugin.dir, plugin.assets.dir);
  const out = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push([full, `assets/${plugin.mount}/${path.relative(base, full).split(path.sep).join("/")}`]);
    }
  };
  walk(base);
  return out;
}

module.exports = { CORE_PAGES, loadPlugins, routeRewrites, outputFile, staticWebAppConfig, rewritePath, assetFiles };
