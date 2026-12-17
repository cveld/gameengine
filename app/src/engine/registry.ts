// The installed plugins. The core knows no game by name: every
// plugins/<id>/plugin.json is discovered at build time (see docs/plugins.md).
import type { PluginManifest } from "./plugin";

const manifests = import.meta.glob<PluginManifest>("/plugins/*/plugin.json", { eager: true, import: "default" });

/** Every plugin, in tile order. */
export const plugins: PluginManifest[] = Object.values(manifests).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

/** The plugins that get a tile on the home page. */
export const tiles: PluginManifest[] = plugins.filter(p => !p.hidden);

/** The embedded static game served at a URL path, if any. */
export function embeddedGameForPath(pathname: string): PluginManifest | undefined {
  const path = pathname.replace(/\/+$/, "") || "/";
  return plugins.find(p => p.embed && p.route === path);
}

/** Plugin-owned CSS for the generic play page (plugins/<id>/embed.css), loaded only when needed. */
const embedStyles = import.meta.glob("/plugins/*/embed.css");
export async function loadEmbedStyles(id: string): Promise<void> {
  await embedStyles[`/plugins/${id}/embed.css`]?.();
}
