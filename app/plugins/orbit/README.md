# Orbit documentation map

> [Plugin system](../../../docs/plugins.md) · [All docs](../../../docs/README.md)

Orbit is the plugin in `app/plugins/orbit/` (pages `/orbit`, `/orbit/classic`, `/orbit/diagnostics`; assets `/assets/orbit/`). It is a 3D sculpture viewer with WebXR support (Quest), plus Orbit Catch, a
WebXR catching game. The original inspection was on November 9, 2026, followed
by a user-requested WebGL browser adaptation; later work is dated in each file.
The material is long and mostly chronological, so it is split by topic. Open
only the file your task needs.

Several documents describe the Angular wrapper components
(`OrbitComponent`, `OrbitCatchComponent`, ...) that existed until November 20,
2026. Those parts are history; see [docs/plugins.md](../../../docs/plugins.md)
for the current Vite/Lit structure.

| Read | When |
|---|---|
| [docs/architecture.md](docs/architecture.md) | You need the source location, what was copied into this repository and how it maps. Read this first for any larger Orbit change. |
| [docs/browser-edition.md](docs/browser-edition.md) | Classic Orbit page, controls, fullscreen, WebGL basics. |
| [docs/mobile-first.md](docs/mobile-first.md) | Classic Orbit layout, touch targets, breakpoints. |
| [docs/chooser-and-catch.md](docs/chooser-and-catch.md) | `/orbit` chooser, Orbit Catch, the compact no-scroll layout and back links. |
| [docs/sound-and-pulse.md](docs/sound-and-pulse.md) | Breathing pulse, spatial sound. |
| [docs/xr-vr-troubleshooting.md](docs/xr-vr-troubleshooting.md) | Immersive VR black screen, WebGL `0x502` on Quest 2, pre-frame recovery. |
| [docs/passthrough-ar.md](docs/passthrough-ar.md) | The `immersive-ar` entrance, placement limits, Quest boundary, native APK reference. |
| [docs/ar-diagnostics.md](docs/ar-diagnostics.md) | Minimal AR profile, XR report, visible commit label, permission follow-ups. |
| [docs/free-roam-ar.md](docs/free-roam-ar.md) | The experimental free-roam AR entrance. |
| [docs/hand-tracking.md](docs/hand-tracking.md) | Hand tracking and direct manipulation. |
| [docs/validation.md](docs/validation.md) | Test commands and recorded results. |

Typical combinations: an XR bug usually needs `docs/xr-vr-troubleshooting.md` or
`docs/passthrough-ar.md` plus `docs/ar-diagnostics.md`; a layout bug needs
`docs/mobile-first.md` or `docs/chooser-and-catch.md`.
