# Orbit browser edition

> [Orbit overview](../README.md) · [All docs](../../../../docs/README.md)

Read this when changing the Classic Orbit browser page, its controls, fullscreen or the WebGL rendering basics.

The user explicitly chose Orbit in the browser, suggesting WebGL. The home tile
now routes to `/orbit`, using `app/src/app/orbit/orbit.component.*` as the iframe
wrapper. The fixed asset URL is `assets/orbit/index.html`.

The browser edition is a JavaScript/WebGL adaptation, not a compiled Qt/WinUI
binary and not a launcher for the local desktop installation. No files in the
original Orbit directory are modified.

Assets are self-contained under `app/plugins/orbit/public`:

- `index.html` and `style.css`: responsive viewer and native HTML controls.
- `geometry.js`: the three parametrically defined surfaces, spike placement,
  spike extension and living deformation adapted from `orbit/src/scene.cpp`.
  It also exports its geometry functions through CommonJS for Node tests.
- `orbit.js`: GLSL ES 1.00 shaders on WebGL 2 (WebGL 1 fallback),
  flat-lit triangles, wireframe lines, stars, light
  motes and rain; pointer/keyboard input and renderer lifecycle.
- `xr.js`: independent immersive VR/AR capability detection, session lifecycle, per-eye
  WebXR rendering and controller input.
- `xr-math.js`: tested column-major matrix composition and world-locked
  sculpture placement.
- `xr-hands.js`: optional tracked-joint sampling and tested direct-grab,
  release, tracking-loss and shape-gesture state machines.
- `xr-diagnostics.js`: pure session-profile selection and bounded, locally
  copyable diagnostics; requested features remain distinct from browser grants.
- `sound.js`: gentle breathing-pulse envelope and locally synthesized spatial
  ambience, with opt-in playback, lifecycle cleanup and no audio downloads.
- `LICENSE`: the original Orbit MIT license and copyright attribution.

There are no CDN imports, new application dependencies, telemetry, persistence,
or backend requirements for Orbit. Geometry buffers are reused; the GPU handles
rotation, projection, depth testing and lighting. This is intentionally a browser
adaptation rather than exact visual parity with the native renderer.

Controls include shape selection, play/pause, tempo, zoom, wireframe, rain and
reset. Drag or touch to orbit, use a two-finger pinch, wheel or Zoom slider to zoom, and
double-click to reset only the camera. Keyboard shortcuts are Space, 1/2/3,
W, G, R and ?. Form-control keyboard behavior takes precedence.

Reduced-motion preference starts the viewer paused. Animation stops while the
document is hidden or the renderer is paused; control/camera changes still draw
a frame. WebGL context loss disables controls and displays a status; restoration
recreates GPU resources with the current shape and controls. Unsupported WebGL
displays guidance instead of a blank, apparently working viewer.

Omarchy theme/language synchronization and desktop Quit behavior are not
ported. Browser UI strings are English.

## Fullscreen

The Orbit header has a Fullscreen / Exit fullscreen toggle. It requests native
fullscreen for the asset document. Fullscreen is immersive: the canvas fills the
viewport and hides the header, controls, caption, hints and footer. Tap/click the
sculpture or press Enter to toggle the controls overlay; Tab also reveals it for
keyboard navigation. The overlay includes Exit fullscreen and Hide controls.
Dragging and pinching do not reveal controls. Browser-driven exit updates the button via
`fullscreenchange`. Unsupported fullscreen disables the toggle with explanatory
text; a rejected request leaves Orbit usable and displays a status message.
The iframe already grants `allow="fullscreen"`.
