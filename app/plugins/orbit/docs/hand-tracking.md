# Hand tracking and direct manipulation

> [Orbit overview](../README.md) · [All docs](../../../../docs/README.md)

Read this when changing hand tracking and direct manipulation of the sculpture.

Added on November 9, 2026. The standard profiles for all three XR entrances
request optional `hand-tracking` alongside their existing reference-space features. A runtime
without hand tracking can still start XR and use controllers. Enable hand
tracking on the headset and allow browser access; optional-feature requests
alone do not prove hardware/runtime support.

- Either hand: first open the hand, then pinch thumb/index near the sculpture
  to grab. Move the pinched hand and open the fingers to place the object.
  The initial center-to-pinch offset is retained so grabbing does not snap the
  sculpture's center to the fingers.
- Left hand: with the index finger open and neither hand grabbing, pinch
  thumb/middle finger for 0.3 seconds to advance through the three shapes.
  Release before repeating. This is deliberately distinct from the grab pinch.
- A 22 mm pinch threshold and 35 mm release threshold reduce flicker. Grab
  proximity uses an approximate 0.95 m bounding sphere including the sculptures'
  spikes; this is not exact mesh collision or distant ray selection.
- Only one hand owns a grab. Direct placement relocates the sculpture's anchor
  and is not restricted to the controller's +/-3 m adjustment offset. Controller
  translation waits while a hand owns the object. Rotation, controller shape
  selection and controller pause retain their existing actions.
- Missing, denied, emulated or non-finite joint poses release a grab at its last
  position. Visibility/pose loss, reference-space reset, a frame gap over 250 ms
  or a hand jump over 0.5 m between samples also release safely. A closed pinch
  cannot reacquire until an open hand is observed, preventing recovery jumps.
- Native hand `select`/`squeeze` events are ignored: the hand-input standard
  allows overlapping pinch actions, which must not also pause or change shape
  during direct manipulation.

Joints are read with `XRFrame.getJointPose` in the same active reference space as
the sculpture and stereo eyes. There is no room collision, persistent anchor,
two-hand scaling, hand-driven rotation or rendered virtual hand mesh. In AR the
user sees real hands through passthrough; logical hand interaction also works
in VR but hand meshes are not drawn. No immersive HTML controls are added.
Physical Quest 2 gesture recognition, permissions and comfort still need testing.

Focused validation: 35 checks passed (29 unit tests, including 13 hand-state/
sampling checks; one hand-interaction browser check per XR entrance; a
controller fallback check with unavailable hand joints; the existing VR RGBA
stereo check; and the 390x844 mobile touch-target/layout check). Browser checks
used separate fresh-browser invocations and the updated assets copied into the
existing Angular build. No full browser-suite or new Angular build was run for
this asset-only change. A Float32 intermediate grab-offset rounding issue was
fixed and covered explicitly. JavaScript syntax and whitespace checks passed.
No dependencies or lockfile contents changed.

Primary references read online:

```text
https://raw.githubusercontent.com/immersive-web/webxr-hand-input/main/index.bs
https://raw.githubusercontent.com/immersive-web/webxr-samples/main/immersive-hands.html
```

AR movement validation on November 8, 2026:

- All 24 XR browser checks and 27 normal browser regressions passed with the
  updated static assets copied into the previously built Angular app.
- All 6 geometry and 6 XR math tests passed. Added coverage includes horizontal
  gaze-relative translation, trigger-modified height, fixed placement on release,
  dead zones, invalid controller input, normalized diagonals, travel bounds,
  tracking gaps, reset/re-entry and unchanged right-trigger/grip actions.
- No Angular source or dependency changes were needed, so no new Angular build
  was run for this asset-only change. Physical Quest validation is still pending.

Initial AR validation on November 8, 2026 (before movement controls):

- 21 synthetic XR browser tests passed against the production build, including
  transparent/opaque pixel coverage, stereo output, front/side/back walk-around
  poses, fixed placement during controller input, shape changes and pause,
  additive composition, independent VR/AR support, exit recovery and unsupported,
  denied or opaque AR sessions and both entry modes from the Angular iframe.
- All 27 existing browser regressions and 6 geometry / 4 XR math tests passed.
  Mobile touch targets, iframe auto-height, fullscreen and tile navigation remain
  covered. The source-asset run also passed (19 XR / 24 browser tests, with
  built-app-only checks skipped).
- The production build passed. Initial bundle: 717.92 kB, with the existing
  500 kB warning budget exceeded; the 1 MB error budget is not exceeded.
  No application dependencies or build budgets were changed.
- These checks simulate headset poses and session events using real WebGL
  framebuffer rendering. They do not validate physical Quest passthrough,
  controller mappings, comfort, tracking accuracy or performance.

Initial VR validation on November 8, 2026 (before the AR addition):

- 14 synthetic XR browser tests passed against the production build: per-eye
  viewports and projections, actual nonempty/different WebGL eye images,
  world-locked head movement, three sculptures, controller input/range limits,
  pose loss, visibility changes, recenter/floor fallback, session cancellation,
  page lifecycle, context loss/recovery, capability changes, permission/setup
  errors and entry from the Angular iframe.
- 27 existing browser regression checks passed against the production build.
- 6 geometry tests, 4 XR math tests and 4 Angular wrapper tests passed.
- Application/spec TypeScript checks and the production build passed.
- Initial bundle: 717.92 kB; the existing 500 kB warning budget is exceeded,
  while the 1 MB error budget is not. Budget settings were not changed.

Fullscreen has no page scrolling; revealed header and control overlays can
scroll individually on short screens. Resize reports to the Angular parent are suppressed while
fullscreen is active and resume on exit, preserving embedded auto-height.
