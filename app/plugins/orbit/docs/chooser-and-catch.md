# Orbit chooser and Orbit Catch

> [Orbit overview](../README.md) · [All docs](../../../../docs/README.md)

Read this when changing the `/orbit` chooser, Orbit Catch, or the compact no-scroll layout used on the Quest browser.

## Orbit chooser and Orbit Catch

Added on November 11, 2026 at the user's request. The home tile still routes to
`/orbit`, which is now `OrbitChooserComponent` (`app/src/app/orbit-chooser`):
the user first picks **Classic Orbit** (`/orbit/classic`, the existing
`OrbitComponent` and `assets/orbit/index.html`, unchanged) or **Orbit Catch**
(`/orbit/catch`, `app/src/app/orbit-catch`, iframe of
`assets/orbit-catch/index.html` with `allow="fullscreen; xr-spatial-tracking"`).
`/orbit/diagnostics` is unchanged. Browser tests that expected the classic
iframe at `/orbit` now use `/orbit/classic`.

Orbit Catch is a self-contained asset (no CDN or new dependencies):

- `game.js`: pure, Node-tested rules. 90-second round after a 3-second
  countdown. Orb 1, cube 2, gold gem 5 points; constant fall speeds of
  0.9/1.15/1.5 m/s. Objects spawn 0.35–1.6 m around the player's *current*
  horizontal position, 2.2–2.6 m above the floor, every 1.1 s shrinking to
  0.45 s; at most 12 at once. Every three consecutive catches raise the
  multiplier (max ×4); a floor hit is a miss and resets it.
- `catch.js`: WebGL 2/1 renderer (GLSL ES 1.00), immersive session, hands and
  flat fallback. AR requests optional `unbounded`, `local-floor`,
  `hand-tracking` and tries `unbounded` → `local-floor` → `local`; VR requests
  `local-floor`, `hand-tracking`. Opaque AR is rejected. Tracked hand joints
  are drawn as spheres and act as catchers (joint radius + 15 mm; the
  middle-finger metacarpal as a 6 cm palm). Without hands, controller grip
  poses are drawn and catch with an 8 cm radius, with haptic pulses. Floor
  height is 0 for `local-floor` (or when the head is above 0.9 m), otherwise
  head height − 1.55 m. VR draws a floor grid; AR keeps passthrough
  transparent. Landing markers show where objects will fall. After a round,
  `select` (pinch or trigger) restarts. Short synthesized sounds play after
  the entry gesture.
- `body.js` (added November 11, 2026 on request): virtual arms, hands and
  fingers. All 25 hand joints are spheres, joined by cylinder bones (thumb,
  four fingers, knuckle line), with a triangle-fan palm uploaded per frame.
  WebXR does not track elbows or shoulders, so shoulders are estimated from
  the head pose (yaw only: 0.18 m sideways, 0.24 m down, 0.06 m back) and
  elbows by two-bone IK (upper arm 0.30 m, forearm 0.27 m), bent towards the
  palm-to-wrist direction and downwards. Controllers attach the arm to the
  grip pose (grip +Z as forearm direction). These are plausible estimates,
  not tracked arms; catching still uses only hand joints/grips.
- `board.js`: the canvas-texture scoreboard is world-locked. It is placed
  once, 1.2 m ahead of the initial horizontal gaze and 0.15 m below eye
  height, and only turns (yaw) to face the player. Pinch on it (thumb/index,
  30 mm start, 55 mm release) or press a controller's grip (`squeezestart`)
  within its generous grab volume (+15 cm margin, ±20 cm depth; a flat quad
  is hard to judge in passthrough) to pick it up; it keeps the grab offset
  and stays where it is released. A pinch that starts away from the board
  never jumps onto it. While held, the hand point is smoothed with an
  adaptive filter (time constant 150 ms when nearly still, 20 ms when moving
  fast), and a tracking dropout of up to 300 ms keeps the grip. Hands and
  controllers that disconnect are dropped via `retain`, so the board can
  never stay held. One holder at a time. A free hand within reach turns the
  border white; a held board gets a gold border. A reference-space reset or
  new session places it again.
- `music.js`: synthesized techno at 128 BPM (Web Audio, no files): four-on-
  the-floor kick, clap on 2 and 4, closed/open hats, a resonant sawtooth
  bass on the off-16ths with a slow acid filter sweep over 8 bars, and
  minor-chord stabs with delay. Bar 0 is a hats-only intro; bars 14-15 of
  every 16 are a breakdown without kick and bass. It plays while a game
  runs and the page is visible, and stops when XR ends. The **Music** button
  toggles it; in XR, clicking the right thumbstick does too.
- Flat browser mode: pointer or arrow keys move a catcher in a single lane.

As with classic free-roam AR, `unbounded` does not disable the Quest boundary.
Validation on November 11, 2026: 8 rule tests passed; a headless Chromium smoke
test passed for flat play and synthetic AR/VR sessions (unbounded → local-floor
fallback, hand-joint catches, exit) with no page errors; production build
passed (735 kB initial, existing 500 kB warning budget); a built-app check
navigated home → chooser → Orbit Catch → back → Classic Orbit. Not yet tested
on a physical Quest: hand-catch feel, spawn distances, unbounded support and
floor estimation need on-device checks.

### Compact layout without scrolling (Quest browser)

Added on November 11, 2026, revised on November 16. The Orbit chooser keeps a
slim `.orbit-bar` with a back link. `/orbit/classic` and `/orbit/catch` have no
title, padding or bar: the embedded game fills the page, and the **back link
lives in the game's own header** (`#back-link` in each asset's `index.html`).
It is visible from the first paint: the link is plain HTML and a small inline
script right after it (not the deferred game script) marks the page `embedded`
and wires the click, so nothing waits for the game to load. When embedded, the
click posts `orbit:back` to the parent, which validates origin and frame and
navigates to the fixed target `/orbit` (the asset never chooses the route).
Opened standalone, the link is a normal link to `/orbit`. The embedding
document is dark (`.orbit-fit`) so no white strip appears around the game.

At viewport widths of 900 px and up, `.orbit-fit` makes the embedded game fill
the viewport height minus the shell's version footer (`--build-version-height`,
42 px), so the page does not scroll. The Angular wrapper then ignores the
asset's `orbit:resize` height (CSS `height: auto !important` on the iframe). The
assets use the same `(min-width: 900px)` breakpoint to fit their own viewport:
`.playground` / `.catch` get `height: 100vh`, a compact header and controls, and
a flexible stage. Below 900 px the previous behavior is unchanged (content-sized
classic iframe, 85vh Orbit Catch frame). Keep both breakpoints in sync.

The classic wireless diagnostics `<details>` sits below the iframe on narrow
screens and floats at the bottom left of the game (opening upwards) in fit mode;
the asset hides its footer tagline there (`html.embedded`) so nothing is
covered. Orbit Catch's "How to play" is a collapsed floating `<details>` in fit
mode.

Checked in the built app at 1280x640, 1024x600 and 1280x720 with Chromium: no
page or iframe scrolling, no `h1`, back link inside the game header. The actual
Quest 2 browser viewport size has not been measured; if it is narrower than 900
CSS pixels the old, scrolling layout applies.
