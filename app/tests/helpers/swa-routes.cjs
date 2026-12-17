// Applies the URL rewrites generated from the plugin manifests, like Azure
// Static Web Apps (and the Vite dev server) do, for the local test servers.
const path = require("node:path");
const { loadPlugins, routeRewrites, rewritePath } = require("../../scripts/plugins.cjs");
const rewrites = routeRewrites(loadPlugins(path.join(__dirname, "../..")));

module.exports = pathname => rewritePath(rewrites, pathname);
