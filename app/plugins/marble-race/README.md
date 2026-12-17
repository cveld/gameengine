# Marble Race

> [Plugin system](../../../docs/plugins.md) · [All docs](../../../docs/README.md)

Read this when changing Marble Race (`app/plugins/marble-race/public/`): course generation, physics, camera, music and the immersive mode.

Added on November 20, 2026 at the user's request ("a fun marble race: marbles
roll through a 3D world full of obstacles, a real race with a winner"). The home
tile routes to `/marble-race`, which (since the Vite migration) is the generic
`play` page with the `embed` of this plugin's `plugin.json`: an iframe of the fixed asset
URL `/assets/marble-race/index.html`. The page fills the viewport above the version
footer (no page scroll). The asset's header has its own back link; embedded, it
posts `marble:back`, and the wrapper validates origin and frame before navigating
to the fixed target `/`. Standalone, the link is a plain link to `/`.

The asset is self-contained (no CDN, dependencies, network calls or telemetry):

- `race.js`: pure, Node-tested course generation and physics (CommonJS export).
  A seeded course is a starting gate, six of nine obstacle sections in random
  order, and a home straight with a finish line. Sections are joined by tilted
  corner pads with a 45-degree deflector, alternating left/right so the course
  descends as a staircase without overlapping. Obstacles: peg forest, windmills
  (rotating bars), hammer alley (swinging pendulums), pushers, bumper garden,
  washboard (rounded rails), big drop (kicker ramp onto a lower deck that
  always catches the marbles), bottleneck (funnel) and split path.
  Physics: 12 marbles (radius 0.3 m), fixed 240 Hz steps, sphere vs oriented
  box/capsule contacts with restitution, kinematic obstacles whose surface
  velocity is derived from their previous transform, marble-marble impulses and
  rolling orientation. Marbles that fall off are reset to the last checkpoint;
  a marble without progress for 4 s gets one nudge, after 10 s it is reset.
  Progress is measured along the course centre line; the race closes when all
  marbles finish, 30 s after the winner, or after 240 s (others are DNF).
  Gaps between posts/bumpers and walls are at least about 0.7 m so marbles
  cannot wedge; keep that when adding obstacles.
- `render.js`: WebGL 2 (WebGL 1 fallback) renderer with GLSL ES 1.00: sky
  gradient, ground with trees, support pillars, lit track, glossy swirled
  marbles and blob shadows (ray cast down onto floor boxes).
- `sound.js`: synthesized clacks, bumper boings, countdown beeps, finish
  fanfare and a rolling rumble (Web Audio, started by the Start click).
- `marble.js`: lobby (pick your marble, stored in `localStorage` when
  available), countdown, follow cameras (Leader, My marble, Overview; click a
  standings row to follow that marble; drag, wheel/pinch, double-click reset;
  keys 1/2/3 and M), live standings with gaps, name labels, commentary ticker,
  photo-finish slow motion (off with reduced motion), confetti, "Skip to
  results" after the winner, and a podium/results panel with Race again (same
  track) and New track. The track seed is kept in `?track=` inside the frame.
- Fullscreen (added the same day on request, for phones): the header's
  Fullscreen button (or F) requests native fullscreen of the asset document and
  tries a landscape orientation lock. Where element fullscreen is unavailable
  (iPhone Safari) the game posts `marble:immersive` and the play page turns its
  container into a fixed, viewport-filling layer (`.immersive`, `100dvh`); the
  browser's own UI stays visible there. In both modes the header is hidden and
  floating "Camera" and "Exit fullscreen" buttons appear (safe-area aware).
  The back link stays in the normal header. Checked with Chromium Pixel 7
  landscape emulation for both paths; not checked on a physical phone.
- Worlds (added November 20, 2026 on request). The lobby picks **Meadow**
  (the original) or **Lava cave**; the choice is kept in `localStorage` and in
  `?world=` and is part of the course (`buildCourse(seed, { world })`), so
  Chromecast phones switch the TV's world with a `world` command.
  - Lava: every slope except the start is 2.5x steeper and the speed cap is
    24 m/s instead of 13 (simulated winners about 35 s instead of 45 s). One
    module is replaced by **Boulder field** (staggered boulders), and a boulder
    sits at the start of every other lane, on a random side, plus three on the
    home straight; gaps stay at least about 0.75 m. Boulders are zero-length
    capsules (spheres), which `collide` handles without dividing by zero.
    The lava extras use their own random stream, so meadow tracks are
    unchanged for the same seed.
  - Cave (revised the same day on request: "more indoor, lava flowing left and
    right, bridges, falling rocks"). `race.js` gives a lava course
    `caveField(x, z)` (track height smoothed over the nearest centre-line
    segments, distance to the track, downhill direction), `lavaHeight` (2.6 m
    below the track) and `ceilingHeight` (9 m above it, coming down below the
    lava 13–30 m away from the track, which closes the cave). The renderer
    builds two heightfield meshes from them: the lava river, which flows
    downhill (direction stored in the mesh's normals), and the rock ceiling
    with stalactites; rock spires rise from the lava. Lanes look like stone
    bridges (parapet posts, piers down to the lava). The camera stays between
    lava and ceiling; "Overview" becomes a high chase camera in the cave.
  - A marble below the lava surface is reset at once (reason `lava`).
  - Falling rocks: every 1.8–4 s (at most 6 at once) a rock drops from just
    under the ceiling 7–19 m ahead of a random running marble. Its shadow on
    the track grows as a warning. Rocks are heavy spheres (about 6x a marble)
    that bounce, roll down, push marbles (`rockhit` when hit while falling)
    and disappear in the lava (`rocksink`) or crumble after resting for 2 s or
    living 14 s (`rockcrumble`). Sounds: rumble, thump, sizzle, crumble.
  - Simulated lava races: winners after about 27–41 s, usually all marbles
    finish, around 20 rocks per race.
- Music and sound (November 22, 2026, on request: the marble sounds were
  annoying, add a pounding techno track). `music.js` synthesizes techno at
  132 BPM (Web Audio, no files): kick with the bass ducking on it, rolling bass
  on the 16ths between kicks, claps on 2 and 4, 16th hats, rides and an acid
  line through soft clipping and a delay. Sections follow the race: a quiet,
  filtered lobby groove, a build-up with doubling kicks and a noise riser in
  the countdown, the full track from "GO" (two-bar breakdown every 16 bars),
  a calmer outro after the results. Lava cave plays it in F# minor, meadow in
  A minor. The **Music** button (key M) is separate from **Sound** (key S)
  and is remembered in `localStorage`; audio starts on the first click. While
  casting, the TV plays the music and the phone stays silent. Marble
  collisions are now a soft low "tock", only for hard hits and at most about
  five per second; the rolling rumble is quieter. `pattern()` is tested in
  `tests/marble-race-music.test.cjs`.
- Chromecast (added November 20, 2026 on request). Google Cast with a custom
  Web Receiver; the TV runs the race, phones are remote controls.
  - Receiver: `index.html?tv=1` (class `tv`: no controls, larger type, overscan
    margins, `lowPower` renderer with 1x pixels, no MSAA, fewer trees).
    `cast-receiver.js` loads the CAF receiver framework from gstatic.com and
    listens on `urn:x-cast:nl.gameengine.marblerace` (JSON). Phones send
    `hello`/`pick` (their marble) and `command` (`start`, `again`, `newTrack`,
    `skip`, `camera` with `leader`/`pick`/`overview`); anything else is ignored.
    The TV broadcasts a `state` snapshot (phase, track, clock, overlay, ticker,
    standings, picks) every 500 ms and shortly after changes. Several phones can
    join; each phone's marble is highlighted and named in the TV results. The
    receiver app stops when the last phone ends the session.
    Outside a Cast device, `index.html?tv=1&demo=1` loops races for checking
    the TV layout.
  - Sender: `cast.js` loads the Cast sender framework only when an Application
    ID is configured in `cast-config.js` (`MARBLE_CAST_APP_ID`, or
    `?castAppId=` for testing). The **Cast to TV** button appears when Chrome
    reports a Cast device. While casting, the phone pauses its own simulation
    and rendering (class `remote`) and its lobby, camera, skip and results
    panels drive and mirror the TV.
  - Setup (done by the site owner): register a Custom Receiver in the Google
    Cast SDK Developer Console with receiver URL
    `https://gentle-field-09d23da03.azurestaticapps.net/assets/marble-race/index.html?tv=1`,
    put the Application ID in `cast-config.js`, and register the Chromecast's
    serial number as a test device until the app is published.
  - Validation: a two-page Chromium test with mocked sender and receiver
    frameworks (two phones, one TV) covered joining, marble picks, start,
    camera, skip to results, per-phone results, new track and stopping. Not
    tested on a real Chromecast; Cast from inside the `/marble-race` iframe and
    Chromecast GPU performance are unverified. iPhone browsers do not support
    Google Cast in web pages.

Validation on November 20, 2026: `node --test app/plugins/marble-race/tests/marble-race.test.cjs`
(9 tests: determinism, course structure, collision, gate/countdown, three full
races with a winner and complete ranking, fall-off reset). A headless Chromium
check (software WebGL) of the built app navigated home -> tile -> lobby ->
race -> winner -> Skip to results -> back link -> home without page errors.
Simulated races over 16 seeds: winner after roughly 37-50 s, usually all 12
marbles finish. Performance on real phones and the feel of the physics have not
been checked on a physical device.
