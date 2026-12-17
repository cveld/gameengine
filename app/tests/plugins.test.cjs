// The plugin system: manifest validation, generated routes, and the boundary
// rule that plugins never reach into each other or the core beyond src/engine.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadPlugins, routeRewrites, rewritePath, outputFile, staticWebAppConfig, assetFiles } = require("../scripts/plugins.cjs");

const appRoot = path.resolve(__dirname, "..");
const plugins = loadPlugins(appRoot);

// A throwaway app root with the given plugins, for the validation tests.
function fixture(manifests, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gameengine-plugins-"));
  for (const [id, manifest] of Object.entries(manifests)) {
    const dir = path.join(root, "plugins", id);
    fs.mkdirSync(path.join(dir, "pages"), { recursive: true });
    fs.mkdirSync(path.join(dir, "public"), { recursive: true });
    fs.writeFileSync(path.join(dir, "pages", "index.html"), "<html></html>");
    fs.writeFileSync(path.join(dir, "public", "index.html"), "<html></html>");
    fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(manifest));
  }
  for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(root, file), content);
  return root;
}
const page = (id, extra = {}) => ({
  id, title: id, description: "", icon: { emoji: "x" }, order: 1, route: `/${id}`, pages: [{ route: `/${id}`, html: "pages/index.html" }], ...extra
});
const embed = (id, extra = {}) => ({
  id, title: id, description: "", icon: { emoji: "x" }, order: 1, route: `/${id}`, assets: { dir: "public" },
  embed: { src: `/assets/${id}/index.html`, layout: "fit" }, ...extra
});

test("every plugin in the repository has a valid manifest", () => {
  assert.ok(plugins.length >= 10);
  assert.deepEqual(plugins.map(p => p.id), [...plugins].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)).map(p => p.id));
});

test("invalid manifests are rejected with a message that names the plugin", () => {
  const bad = (manifests, message) => assert.throws(() => loadPlugins(fixture(manifests)), message);
  bad({ a: { ...page("b") } }, /plugins\/a\/plugin\.json.*id/);
  bad({ a: { ...page("a"), route: "no-slash" } }, /route/);
  bad({ a: { ...page("a"), embed: embed("a").embed } }, /either "pages" or "embed"/);
  bad({ a: { ...page("a"), pages: [{ route: "/a", html: "pages/missing.html" }] } }, /does not exist/);
  bad({ a: embed("a", { embed: { src: "/assets/other/x.html", layout: "fit" } }) }, /embed\.src must be under \/assets\/a\//);
  bad({ a: embed("a", { embed: { src: "/assets/a/x.html", layout: "wide" } }) }, /layout/);
  bad({ a: { ...page("a"), icon: {} } }, /icon/);
  bad({ a: { ...page("a"), stamp: ["x.html"], assets: { dir: "public" } } }, /stamp file/);
});

test("two plugins cannot claim the same route or asset mount", () => {
  assert.throws(() => loadPlugins(fixture({ a: page("a"), b: page("b", { route: "/a", pages: [{ route: "/a", html: "pages/index.html" }] }) })), /route \/a is claimed by both a and b/);
  assert.throws(() => loadPlugins(fixture({ a: embed("a"), b: embed("b", { assets: { dir: "public", mount: "a" }, embed: { src: "/assets/a/i.html", layout: "fit" } }) })), /mount "a"/);
  assert.throws(() => loadPlugins(fixture({ a: page("a", { route: "/play", pages: [{ route: "/play", html: "pages/index.html" }] }) })), /claimed by both core and a|claimed by both a and core/);
});

test("a plugin folder is all it takes: its routes, pages and assets show up in the build inputs", () => {
  const root = fixture({ fun: page("fun", { assets: { dir: "public" }, pages: [{ route: "/fun", html: "pages/index.html", rewrite: ["/fun", "/fun/*"] }] }), vid: embed("vid") });
  fs.writeFileSync(path.join(root, "staticwebapp.base.json"), JSON.stringify({ platform: { apiRuntime: "node:22" } }));
  const found = loadPlugins(root);
  const config = staticWebAppConfig(root, found);
  assert.deepEqual(config.routes, [
    { route: "/fun", rewrite: "/fun/index.html" }, { route: "/fun/*", rewrite: "/fun/index.html" },
    { route: "/vid", rewrite: "/play/index.html" }
  ]);
  assert.equal(config.platform.apiRuntime, "node:22");
  assert.deepEqual(assetFiles(found[0]).map(f => f[1]), ["assets/fun/index.html"]);
});

test("routes: pages serve <route>/index.html, embedded games share the play page, wildcards match", () => {
  const rewrites = routeRewrites(plugins);
  assert.equal(rewritePath(rewrites, "/engine/tabs/3"), "/engine/index.html");
  assert.equal(rewritePath(rewrites, "/engine/"), "/engine/index.html");
  assert.equal(rewritePath(rewrites, "/orbit/classic"), "/orbit/classic/index.html");
  assert.equal(rewritePath(rewrites, "/orbit"), "/orbit/index.html");
  assert.equal(rewritePath(rewrites, "/orbit/catch"), "/play/index.html");
  assert.equal(rewritePath(rewrites, "/memory"), "/memory/index.html");
  assert.equal(rewritePath(rewrites, "/assets/orbit/index.html"), "/assets/orbit/index.html");
  assert.equal(outputFile("/"), "index.html");
  assert.equal(outputFile("/orbit/classic"), "orbit/classic/index.html");
});

// --- Boundaries -----------------------------------------------------------------

function* files(dir, extensions) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== "node_modules") yield* files(full, extensions); }
    else if (extensions.includes(path.extname(entry.name))) yield full;
  }
}
const specifiers = source => [...source.matchAll(/(?:import|export)\s[^"'`]*?from\s*["']([^"']+)["']|import\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)/g)]
  .map(m => m[1] || m[2] || m[3] || m[4]);

test("plugins import only themselves, bare packages and the core SDK (@/engine, @/styles)", () => {
  const problems = [];
  for (const plugin of plugins) {
    for (const file of files(plugin.dir, [".ts", ".cjs"])) {
      if (file.includes(`${path.sep}public${path.sep}`) && !file.endsWith(".ts")) continue;
      for (const spec of specifiers(fs.readFileSync(file, "utf8"))) {
        const rel = path.relative(appRoot, file);
        if (spec.startsWith("@/")) {
          if (!/^@\/(engine|styles)\//.test(spec)) problems.push(`${rel}: ${spec} (core internals are off limits)`);
        } else if (spec.startsWith(".")) {
          const target = path.resolve(path.dirname(file), spec);
          const inside = target === plugin.dir || target.startsWith(plugin.dir + path.sep);
          const shared = /^(tests[\\/]helpers[\\/]|node_modules[\\/])/.test(path.relative(appRoot, target)) || /scripts[\\/]plugins\.cjs$/.test(target);
          if (!inside && !shared) problems.push(`${rel}: ${spec} (reaches outside the plugin)`);
        }
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("a plugin's static files never load another plugin's assets", () => {
  const problems = [];
  const mounts = plugins.filter(p => p.mount).map(p => p.mount);
  for (const plugin of plugins.filter(p => p.assets)) {
    const base = path.join(plugin.dir, plugin.assets.dir);
    for (const file of files(base, [".html", ".js", ".css"])) {
      const text = fs.readFileSync(file, "utf8");
      for (const mount of mounts.filter(m => m !== plugin.mount)) {
        if (new RegExp(`/assets/${mount}/`).test(text)) problems.push(`${path.relative(appRoot, file)} uses /assets/${mount}/`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("the core names no plugin: no plugin route appears as a string in core code", () => {
  const routes = plugins.flatMap(p => [p.route, ...(p.pages || []).map(page => page.route)]);
  const problems = [];
  for (const file of [...files(path.join(appRoot, "src"), [".ts"]), ...files(path.join(appRoot, "scripts"), [".cjs"]), path.join(appRoot, "vite.config.ts")]) {
    const text = fs.readFileSync(file, "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const route of new Set(routes)) {
      if (new RegExp(`["'\`]${route}["'\`/]`).test(text)) problems.push(`${path.relative(appRoot, file)} mentions ${route}`);
    }
  }
  assert.deepEqual(problems, []);
});
