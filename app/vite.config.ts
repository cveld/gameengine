import { defineConfig, type Plugin } from "vite";
import { readFileSync, existsSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";

// Plain CommonJS so the stamp script and the tests share the same plugin logic.
const { CORE_PAGES, loadPlugins, routeRewrites, outputFile, staticWebAppConfig, rewritePath, assetFiles } = require("./scripts/plugins.cjs");

const appRoot = __dirname;

const MIME: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".glb": "model/gltf-binary", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".txt": "text/plain",
  ".woff": "font/woff", ".woff2": "font/woff2"
};

/**
 * Wires the plugins into Vite (see docs/plugins.md). Everything a game needs
 * comes from its plugins/<id>/ folder:
 *  - its pages become build inputs and end up at <route>/index.html;
 *  - its static assets are served (dev) and copied (build) to /assets/<mount>/;
 *  - staticwebapp.config.json is generated from the plugin routes.
 * Dropping a folder into plugins/ is enough; no core file lists any game.
 */
function gameenginePlugins(): Plugin {
  const plugins = loadPlugins(appRoot);
  const rewrites = routeRewrites(plugins);
  const pages: { route: string; html: string }[] = [
    ...CORE_PAGES,
    ...plugins.flatMap((p: any) => (p.pages ?? []).map((page: any) => ({ route: page.route, html: `plugins/${p.id}/${page.html}` })))
  ];
  const builtFileToSource = new Map<string, string>(pages.map(p => ["/" + outputFile(p.route), "/" + p.html]));

  return {
    name: "gameengine-plugins",
    enforce: "post",

    config() {
      const input = Object.fromEntries(pages.map(p => [p.route === "/" ? "home" : p.route.slice(1).replace(/\//g, "-"), resolve(appRoot, p.html)]));
      return { build: { rollupOptions: { input } } };
    },

    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const [path, query] = (req.url || "/").split("?");
        const asset = path.match(/^\/assets\/([a-z0-9-]+)\/(.+)$/);
        const owner = asset && plugins.find((p: any) => p.mount === asset[1]);
        if (owner) {
          const base = join(owner.dir, owner.assets.dir);
          const file = resolve(base, decodeURIComponent(asset![2]));
          if ((file.startsWith(base + sep)) && existsSync(file) && statSync(file).isFile()) {
            res.setHeader("Content-Type", MIME[extname(file)] ?? "application/octet-stream");
            res.end(readFileSync(file));
            return;
          }
        }
        // The same URL rewrites as Azure Static Web Apps, mapped to the source pages.
        const built = path === "/" ? "/index.html" : rewritePath(rewrites, path);
        const source = builtFileToSource.get(built);
        if (source) req.url = source + (query ? "?" + query : "");
        next();
      });
    },

    generateBundle(_options, bundle) {
      // Move each built page to <route>/index.html.
      const outputBySource = new Map(pages.map(p => [p.html, outputFile(p.route)]));
      for (const key of Object.keys(bundle)) {
        const target = outputBySource.get(key);
        if (!target || key === target) continue;
        const file = bundle[key];
        delete bundle[key];
        file.fileName = target;
        bundle[target] = file;
      }
      for (const plugin of plugins) {
        for (const [from, to] of assetFiles(plugin)) this.emitFile({ type: "asset", fileName: to, source: readFileSync(from) });
      }
      this.emitFile({ type: "asset", fileName: "staticwebapp.config.json", source: JSON.stringify(staticWebAppConfig(appRoot, plugins), null, 2) + "\n" });
    }
  };
}

export default defineConfig({
  root: appRoot,
  publicDir: resolve(appRoot, "public"),
  appType: "mpa",
  plugins: [gameenginePlugins()],
  resolve: { alias: { "@": resolve(appRoot, "src") } },
  build: {
    outDir: resolve(appRoot, "dist"),
    emptyOutDir: true,
    // "assets/" holds the plugins' static games; bundled code goes elsewhere.
    assetsDir: "_app",
    target: "es2022"
  },
  server: {
    proxy: { "/api": { target: "http://localhost:7071", changeOrigin: true } }
  }
});
