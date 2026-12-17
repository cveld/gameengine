# Breathing pulse and spatial sound

> [Orbit overview](../README.md) · [All docs](../../../../docs/README.md)

Read this when changing the breathing pulse, the spatial sound, or their reduced-motion and audio-permission behavior.

**Pulse** gently scales the sculpture around its fixed anchor (at most +/-7.3%)
and modulates its lighting. It uses the shared animation time, so Tempo changes
its pace and Pause freezes it. Reduced-motion preference disables Pulse by
default and starts paused; the checkbox can explicitly enable it.
There is no strobe or camera movement. The same effect works in flat, VR and AR.

**Sound off/on** opts into quiet synthesized ambience: detuned triangle/sine
voices, a low-pass filter, slowly changing chords and a soft echo. No external
music files, CDN, network calls or new dependencies are used. The envelope
follows the same breathing clock; pauses and hidden/blurred/tracking-lost sessions
fade to silence. With Pulse disabled, ambience has steady volume. Browser/headset
volume still determines actual loudness.

On November 8, 2026 the user reported hearing very little music on the headset.
The chord voices were moved up one octave to 220/261.6/329.6 Hz with a 110 Hz
bass voice, replacing the bass-heavy 55–164.8 Hz mix. Voice gains are balanced
at 0.18 and maximum master gain was raised from 0.10 to 0.16. This targets
clearer, more audible ambience without introducing autoplay or downloaded music.
Mute, pause, visibility fading, pulse modulation and spatial attenuation remain.
Audibility on the actual Quest speakers still needs confirmation; device volume
matters, and Sound must be on with the animation playing.

After that audio-only adjustment, seven focused sound/pulse/browser/XR checks
passed against the updated built assets. Real OfflineAudioContext output has
RMS above 0.01 and peak below 0.15 in the tested excerpt, with exact silence
when muted. Opt-in, pause/visibility fading, spatial placement, controller
mute and audio initialization retries remain covered. The earlier 83-check
run preceded this final audio adjustment; a second full suite was not run.

In XR, an HRTF panner follows the sculpture's reference-space position, including
AR placement changes, while the listener follows headset position/orientation.
Click the **right thumbstick** to toggle sound without an HTML panel; holding
the click toggles only once. Enter XR unlocks an initially silent audio graph
from the entry gesture, so sound can later be enabled using the controller.
Sound is off until the user opts in. Missing/denied audio reports a retry hint
without preventing graphics or XR entry. Contexts/nodes are released on page exit.

API references: the Immersive Web Working Group's `webxr` and
`webxr-gamepads-module` specifications, and the W3C `web-audio-api` specification.

Validation for the pulse/sound and VR compatibility changes on November 8, 2026:

- 29 flat-browser checks, 29 synthetic XR checks, 6 geometry tests, 6 XR math
  tests and 4 sound lifecycle/pulse tests passed, including a targeted rerun of
  the expanded phone iframe height check (74 individual checks total).
- Real WebGL framebuffers verify stereo geometry, opaque VR/wireframe coverage,
  transparent AR, pulse freeze and renderer recovery. Real OfflineAudioContext
  rendering verifies nonempty, bounded synthesized samples and muted silence.
  Synthetic audio tests cover spatial positions, controller mute, pause/visibility,
  denied/missing audio and retry after partial initialization.
- Flat-browser tests use deterministic unsupported-XR availability rather than
  the host headset service, and wait for capability-message layout before taking
  snapshots. Touch tests target canvas bounds, not a hard-coded screen position.
  The phone iframe height guard now allows up to 1200 pixels for the added controls;
  exact content/iframe height agreement and no nested/horizontal scrolling remain
  required.
- Updated static assets were copied into the previously built Angular app.
  No new Angular build, application dependencies or lockfile changes were needed.
  These tests do not confirm that the reported physical Quest VR fault is fixed.
