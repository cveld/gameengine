// The manifest of a game plugin (plugins/<id>/plugin.json), as the browser sees it.
// scripts/plugins.cjs validates the manifests and documents every field.

export interface Embed {
  /** Fixed asset URL of the static game; never derived from user input. */
  src: string;
  /** "boxed": title bar with back button and a sized frame; "fit": the game fills the page. */
  layout: "boxed" | "fit";
  frameClass?: string;
  allow?: string;
  /** postMessage type from the game that navigates back, and where to. */
  back?: { message: string; target: string };
  /** postMessage type that asks the page to fill the screen (iPhone fullscreen fallback). */
  immersiveMessage?: string;
}

export interface PluginManifest {
  id: string;
  title: string;
  description: string;
  icon: { bootstrap?: string; emoji?: string };
  order: number;
  route: string;
  /** Not shown as a tile on the home page (reached via another plugin). */
  hidden?: boolean;
  pages?: { route: string; html: string; rewrite?: string[] }[];
  embed?: Embed;
}
