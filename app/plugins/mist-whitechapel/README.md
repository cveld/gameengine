# Mist over Whitechapel

> [Plugin system](../../../docs/plugins.md) · [All docs](../../../docs/README.md)

Read this when changing Mist over Whitechapel (`app/plugins/mist-whitechapel/public/`): the 3D people, the pub, the VR mode for Quest 2.

Added on November 29, 2026 at the user's request: a dark first-person murder
mystery for phones (Victorian London, fog, gas lamps, a church with a
graveyard, a busy pub, NPCs with tasks that yield clues). It started in the
Experiments repo, but `app/plugins/mist-whitechapel/public/index.html` here is
now the leading version: change the game in this repo.

- One HTML file, three.js r160 as an ES module from jsDelivr (needs network),
  procedural geometry and canvas textures, no other assets. Progress is kept in
  `localStorage` (`mist-whitechapel-v1`). UI strings are Dutch, like the game.
- People (reworked November 29, 2026 on request "realistischer"): `personGeo`
  builds lathe-turned coats, skirts and bodices, jointed limbs (`limb()`),
  hands, shoes, shirt front, lapels and buttons as one merged vertex-colour
  body; `headGeo` builds the head (nose, ears, eyes with iris, brows, mouth,
  hair, optional beard or moustache, hat) as a separate child mesh. Heads turn
  toward the player within 6 m (clamped to about 60 degrees) while bodies
  turn slowly; looks are in `NPC_DEFS[...].look` (`beard`, `short`, `shawl`,
  `armsPose: 'crossed'`, `skirtCol`, `eyes`, `lips`, ...).
- Realistic people (November 29, 2026): `people3d.js` loads the Quaternius
  Universal Base Characters and Universal Animation Library (both CC0, see
  `models/LICENSE.txt`) from `models/` and replaces the procedural figures once
  loaded (`document.documentElement.dataset.people` becomes `3d`; on failure or
  with `?people=simple` it stays `procedural`). Only head, neckline and hands of the
  base body are kept (hidden triangles are dropped, a shader trims the edges).
  Hats are
  rigid on the Head bone, hair pieces come from the pack. NPCs play the talking
  clip while their dialogue is open; head look is an additive neck/head turn.
  The game now uses an import map for `three` and `three/addons/`.
  Asset build: textures 1024/512 px JPEG, normals and UVs quantized (positions
  must not be quantized: gltf-transform folds that into skin bind matrices),
  animation clips trimmed to rotation tracks plus pelvis translation.
  Software rendering (SwiftShader) runs at about 3 fps with all 19 people, so
  timing-based headless VR checks need longer waits; real-device frame rate is
  not yet measured.
- Clothes (reworked December 30, 2026: the torso was a separate tube, with tube
  sleeves and ball shoulders that came loose when the arms moved). `garments.js`
  smooths the body mesh once per base (so muscles do not show), and `dress()` in
  `people3d.js` cuts each garment out of that surface with `cut()` and pushes it
  out a little. Coat or bodice with both sleeves is one surface and keeps the
  authored skin weights; collar, lapels, cuffs, belt, bib and shawl are cut the
  same way. Do not go back to separate tubes for body parts that must connect.
  Coat tails, skirts and aprons hang from the waist (`drape()`/`hang()`): their
  radius follows the hips and only widens downwards, sitting people get their own
  narrower drape. `neckline()` is the one place that decides where skin ends and
  cloth begins; skin mask and clothes both use it. About 17,000 triangles per
  person (was 13,000), but with shared vertices, so fewer vertices to skin. `garments.js` has no three.js import, so
  `tests/mist-people-clothes.test.cjs` runs it on the real models.
- Pub sound (November 29, 2026, after the user found the synthesized chatter
  mechanical): two CC0 Freesound recordings in `sounds/` (see
  `sounds/LICENSE.txt`) are decoded with Web Audio and looped with 3 s
  crossfades (`loadBed`/`scheduleBeds`). They run through a lowpass that is
  open inside the pub and muffled outside, and a distance gain. The fireplace
  crackle and roar are still synthesized.
- "Terug naar start" links on the title screen and in the notebook post
  `mist:back` when embedded (fixed target `/`); standalone they are plain links.
- The manifest embed uses `layout: "fit"`; `.mist-whitechapel-frame-fit` in
  `embed.css` (in this plugin) covers the whole viewport (including the version footer) and the
  frame is granted `fullscreen; xr-spatial-tracking; screen-wake-lock; autoplay`.
  On touch devices the game requests fullscreen when the player taps "Begin" and
  has its own fullscreen toggle; iPhone Safari has no element fullscreen, so the
  game shows a hint to add it to the home screen instead.

## VR (Quest 2), added November 29, 2026

When `navigator.xr.isSessionSupported('immersive-vr')` is true, the title
screen shows "Speel in VR" and the HUD a "VR" chip. The session requests
`local-floor` (falls back to `local` with a 1.6 m rig height); the frame loop
runs through `renderer.setAnimationLoop`, with foveation 1 and framebuffer
scale 0.85 for the Quest 2.

- The camera sits in a `rig` group. The head pose is read from the current
  `XRFrame` (no one-frame lag); on session start or a new game the rig is
  rotated and moved so the head lands on the saved player position and yaw.
  `player.x/z/yaw` follow the head, so interaction, the minimap and saving work
  unchanged. A head that walks physically into a wall pushes the rig back.
- Controls: left stick walks (2.6 m/s, head-relative), right stick snap-turns
  30 degrees around the head, trigger or A/X interacts and chooses, B/Y opens
  the notebook or goes back. The controls are shown on the hint panel for the
  first 12 seconds of a session. The lantern (model and point light) and the
  objective card follow the left hand's position only: the Quest grip space is
  tilted, so they are children of the rig, the lantern stays upright and the
  card floats 15 cm above the hand facing the head. `window.__mistVR()` returns
  the controller state for remote debugging (adb + Chrome DevTools).
- Hand tracking (no controllers; added the same day after the user reported
  playing without controllers): the session requests `hand-tracking`. Pinch
  events arrive as `selectstart`/`selectend` on the three.js controller and are
  only used when the input source has a `hand` (controllers keep the gamepad
  path, so the trigger is not counted twice). Holding a left pinch walks along
  the left hand's pointing ray (2.2 m/s); a right pinch interacts, or presses
  the wrist-card button the right ray points at (turn left, notebook, turn
  right). In a panel a pinch only chooses the button a hand points at. Joints
  are drawn as instanced spheres. three.js does not update the grip pose for
  hands, so the lantern and card follow the wrist joint (or the pointer ray).
- UI: the DOM stays the source of truth. The visible `#dialog`, `#book` or
  `#end` section is mirrored onto a world-fixed canvas panel placed 1.25 m in
  front of the player when it opens; its buttons are the DOM buttons (clicked
  through controller rays or right stick plus trigger), the left stick scrolls
  long text. Toasts and the interaction prompt appear on a head-locked hint
  panel. `document.documentElement.dataset.xr` is `on` during a session.
- Tested in headless Chromium with a fake WebXR device (enter VR, walking, snap
  turn, notebook open/close, stereo render without errors) and loaded in the
  physical Quest 2 browser via `adb reverse` (VR supported, no console errors).
  Entering VR on the headset needs the wearer to accept the browser's VR
  permission prompt, so in-headset play was not verified by the agent.
