const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const validCommit = value => typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value);

function resolveVersion(appRoot, env = process.env, run = execFileSync) {
  if (validCommit(env.GITHUB_SHA)) return { commit: env.GITHUB_SHA.toLowerCase(), dirty: false };
  try {
    const commit = run("git", ["rev-parse", "HEAD"], { cwd: appRoot, encoding: "utf8" }).trim();
    if (!validCommit(commit)) throw new Error("Invalid Git commit");
    const dirty = Boolean(run("git", ["status", "--porcelain"], { cwd: appRoot, encoding: "utf8" }).trim());
    return { commit: commit.toLowerCase(), dirty };
  } catch (error) {
    // The hosted builder may receive source files without the checkout's .git.
    const prepared = JSON.parse(fs.readFileSync(path.join(appRoot, ".build-commit.json"), "utf8"));
    if (!validCommit(prepared.commit) || typeof prepared.dirty !== "boolean") throw new Error("Invalid prepared build version");
    return prepared;
  }
}

function stampHTML(html, version) {
  if (!validCommit(version.commit)) throw new Error("Invalid build commit");
  const marker = /<span data-build-version(?:="")?(?: title="[^"]*")?>[^<]*<\/span>/g;
  const matches = html.match(marker);
  if (!matches || matches.length !== 1) throw new Error("Expected exactly one build version marker");
  const short = version.commit.slice(0, 7);
  const suffix = version.dirty ? " (local changes)" : "";
  return html.replace(marker, `<span data-build-version title="${version.commit}${suffix}">Commit: ${short}${suffix}</span>`);
}

// Site pages: every .html in the output outside assets/ (the plugins' static
// games live there), plus the HTML files plugins list in `stamp` (they get the
// version label and cache-busting URLs). index.html and every stamped file must exist.
function pageFiles(outputRoot, stamped = []) {
  const found = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (path.relative(outputRoot, full) !== "assets") walk(full);
      } else if (entry.name.endsWith(".html")) {
        found.push(full);
      }
    }
  };
  walk(outputRoot);
  const index = path.join(outputRoot, "index.html");
  const assets = stamped.map(file => path.join(outputRoot, file));
  return { pages: [index, ...found.filter(file => file !== index).sort()], assets };
}

// `stamped`: output-relative paths such as "assets/orbit/index.html".
function stampBuild(outputRoot, version, stamped = stampedAssets(path.resolve(__dirname, ".."))) {
  const { pages, assets } = pageFiles(outputRoot, stamped);
  const files = [...pages, ...assets];
  // Validate every file before writing any; missing labels must fail the build.
  const html = files.map(file => stampHTML(fs.readFileSync(file, "utf8"), version));
  // Bundled page code already has content hashes. A plugin's static
  // scripts/styles need the build commit in their URLs to avoid stale code.
  for (let i = pages.length; i < html.length; i++) {
    html[i] = html[i].replace(/(\s(?:src|href))="([\w./-]+\.(?:js|css))(?:\?v=[a-f0-9]+)?"/g, `$1="$2?v=${version.commit}"`);
  }
  files.forEach((file, index) => fs.writeFileSync(file, html[index]));
  return files;
}

/** The plugins' `stamp` entries as output-relative paths. */
function stampedAssets(appRoot) {
  const { loadPlugins } = require("./plugins.cjs");
  return loadPlugins(appRoot).flatMap(p => (p.stamp || []).map(file => `assets/${p.mount}/${file}`));
}

if (require.main === module) {
  const appRoot = path.resolve(__dirname, "..");
  const version = resolveVersion(appRoot);
  if (process.argv.includes("--prepare")) {
    fs.writeFileSync(path.join(appRoot, ".build-commit.json"), JSON.stringify(version) + "\n");
  } else {
    const files = stampBuild(path.join(appRoot, "dist"), version);
    console.log(`Stamped ${files.length} pages: ${version.commit}${version.dirty ? " (local changes)" : ""}`);
  }
}

module.exports = { validCommit, resolveVersion, stampHTML, stampBuild, pageFiles, stampedAssets };
