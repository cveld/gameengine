# Orbit WebXR on Quest: VR black screen and WebGL 0x502

> [Orbit overview](../README.md) · [All docs](../../../../docs/README.md)

Read this when debugging immersive VR on a Quest: the black-screen report, the Quest 2 `0x502 INVALID_OPERATION` follow-ups and the pre-frame recovery.

## Quest feedback and VR compatibility mitigation

On November 8, 2026 the user reported that AR works on a physical Quest and
looks good, but entering VR produces a black screen. This supersedes the
earlier statement that no on-device feedback was available. The agent does
not have that headset; the exact VR failure has not been reproduced locally.

The initial mitigation preserved shared WebGL context creation and AR layer
settings. The Quest 2 follow-up below changes context selection, not AR's layer.
VR uses an alpha-capable RGBA layer like the working AR path, but explicitly
clears it with opaque alpha. VR disables optional layer MSAA and compositor
depth consumption; depth testing of the actual sculpture remains enabled.
AR keeps its transparent background and antialiased layer. The flat renderer's
blend/depth state is restored on XR exit.

These are compatibility mitigations, **not a confirmed diagnosis or confirmed
Quest VR fix**. Synthetic tests cannot reproduce every headset compositor/GPU
behavior. Initial framebuffer completeness and WebGL error checks now report
failures and return to the browser. After layer/reference-space setup, if a
visible session never receives a renderable frame, an eight-second watchdog exits
with a tracking/retry message. Hidden/blurred permission or system UI does not
trigger that timeout.
Setup/render diagnostics are shown below the relevant entry button and also
logged to the browser console. Retest Enter VR on the Quest; if it still fails,
the returned message can guide the next investigation.

## Quest 2 WebGL 0x502 follow-up

On November 8, 2026 the user identified the headset as a **Quest 2** and
reported "webgl error 502". The existing Orbit diagnostic prints hexadecimal
WebGL codes; `0x502` is `INVALID_OPERATION`, not an HTTP 502 response.
The report alone does not identify the failing GPU call, and the exact
Quest 2 failure has not been reproduced locally.

The user then confirmed that both VR and AR examples at the Immersive Web
samples site work on the same Quest 2. That is evidence against a general lack
of immersive browser support, but not proof of a specific Orbit GPU failure.
Comparison with the current `immersive-vr-session.html`,
`immersive-ar-session.html` and `js/render/core/renderer.js` found that those
samples use a WebGL 2 context with `xrCompatible: true`. Orbit previously
created WebGL 1 without the initial XR-compatible flag.

Orbit now prefers WebGL 2 with that initial flag and retains WebGL 1 when
WebGL 2 context creation is unavailable. Both use the same shaders and retain
RGBA, flat transparency and the existing VR/AR layer settings. Khronos'
WebGL 2 specification explicitly supports GLSL ES 1.00 shaders, so no duplicate
shader implementation or third-party rendering dependency is needed.
This aligns context selection with the working examples; it remains a
compatibility change requiring physical-headset retesting, not a confirmed fix
for the Quest 2 report.

The former first-frame check read the accumulated WebGL error flag only after
both eyes were drawn. It could not distinguish setup errors from geometry,
framebuffer, shader or draw errors. Checks now identify compatibility setup,
layer setup, frame entry, geometry upload, framebuffer clear, each eye's
viewport, shader program, vertex attributes, uniforms and `drawArrays`.
They include the symbolic error name; errors produced by rendering stop the
session. A pre-frame error can use the bounded recovery described below.
Detailed render checks only run on the first frame, not continuously in the
headset's render loop.

A separate, reproducible startup bug was fixed: `makeXRCompatible()` may
legitimately trigger context loss/restoration, but Orbit previously ended
the XR session on every context loss. During that compatibility operation
the session is now retained; the existing restoration handler recreates
programs, uniform locations and buffers before rendering resumes. Context
loss after compatibility still ends XR because its framebuffer is invalidated.
This behavior follows the Immersive Web Working Group's WebXR specification,
section `make-xr-compatible`. **It is not evidence that adapter switching
caused the reported Quest 2 0x502.**

Retesting on the physical Quest 2 is still required after deployment.
If it fails again, capture the entire returned diagnostic, especially the
text after `at`, and confirm whether Enter VR or Enter AR was selected.

Validation on November 8, 2026: all **83 checks passed** (30 flat-browser,
37 synthetic XR and 16 geometry/math/sound checks). The suite covers preferred
WebGL 2, forced WebGL 1 flat/VR/AR fallback, both-eye output, real context
loss/restoration during compatibility, and real WebGL `INVALID_OPERATION`
errors injected during setup, upload, uniforms and drawing. The compatibility
restoration regression fails against the prior committed assets and passes
with the fix. Browser tests used the existing built Angular app with updated
static assets copied in; no new Angular build or dependency/lockfile changes.
These are Chromium GPU/software-renderer tests, not physical Quest 2 tests.

## AR pre-frame INVALID_OPERATION follow-up

Following commit `4c74453`, the user reported that **AR now also fails** on
the Quest 2 with `WebGL 0x502 INVALID_OPERATION at before first XR frame`.
This supersedes any assumption that the latest AR path is confirmed working.
It does not demonstrate that WebGL 2 itself is the cause: the checkpoint reads
an error already pending before the frame's geometry upload, framebuffer clear
and eye draws. The source of that original error on the headset remains unknown.

The former checkpoint aborted immediately without testing whether the actual
XR frame could render. A local regression with a real, latched WebGL error
reproduces that premature abort while leaving valid GPU resources available.
The renderer now allows **one** startup `INVALID_OPERATION` warning before the
first draw, records it in the console and entry status, and then runs the
normal strict framebuffer/upload/program/attribute/uniform/per-eye draw checks.
Successful first-frame checks are reported alongside the original warning.
Two subsequent frames are checked once each to reject recurring errors.
Other error types, repeated warnings before a valid pose, and new rendering
errors are still fatal. The startup watchdog and context-loss handling remain.

This is a bounded recovery path, not blanket error suppression or a confirmed
Quest fix. WebGL 2 selection and the VR/AR compositor settings are unchanged;
no new renderer toggle, dependencies or lockfile changes were introduced.
Physical AR and VR still need retesting after deployment.

Validation on November 8, 2026: all **91 checks passed** (30 flat-browser,
45 synthetic XR and 16 geometry/math/sound checks), including the final
audio adjustment. Eight new XR checks cover bounded recovery on WebGL 1/2
in VR/AR, a flag appearing during pose retrieval, and rejection of new
uniform errors, other error types and recurring startup errors. Stereo pixels
remain nonempty with transparent AR surroundings and opaque VR coverage.
The pre-frame AR regression fails before this change and passes afterward.
Tests used updated static assets in the existing Angular build; no new build
was required. No physical-headset validation was performed by the agent.

Use the asset directly in the Quest browser:

```text
https://gentle-field-09d23da03.azurestaticapps.net/assets/orbit/index.html
```

Choose **Enter VR**, not Fullscreen, and grant VR permission. The button requests
an `immersive-vr` session; the regular Fullscreen button remains the flat
browser-panel mode. The Angular wrapper additionally delegates
`xr-spatial-tracking` to its iframe so VR can also be entered from `/orbit`.
VR requires a secure context (HTTPS, or localhost for development) and browser
support for immersive WebXR.

The same three sculptures are rendered in a dark VR environment, with distinct
projection/view matrices for each eye and tracked head movement. The sculpture
is placed 1.8 meters in front of the initial horizontal gaze, at the initial
eye height, at a fixed physical scale of 0.30 meters per geometry unit. It stays
world-locked instead of following the head. Reference-space resets re-center it.
`local-floor` is optional; `local` is the fallback.

VR has no HTML control panels or forced camera locomotion. On standard tracked
controllers:

- Trigger (`select`): play/pause.
- Grip (`squeeze`): next sculpture.
- Left thumbstick up/down: move the sculpture closer/further away, within
  0.85–4.5 meters of its initial anchor.
- Right thumbstick: rotate the sculpture.
- Headset system menu: leave VR; the browser's Exit VR button is also available
  when the browser UI is accessible.

Head tracking keeps rendering even when sculpture animation is paused.
Geometry is updated/uploaded once per XR frame and reused for both eyes.
The XR session owns its animation loop; ordinary window frames are stopped until
VR ends. Ending/re-entering VR restores browser rendering and existing controls.
Missing tracking poses and hidden/blurred XR sessions do not advance animation.
Context loss and page exit end the XR session and restore/release resources.

The **Enter VR** mode is VR, not passthrough AR. The browser's flat rain, stars, halo and floor
effects are intentionally not rendered in VR: only the actual lit 3D sculpture
is shown, avoiding head-locked background graphics. Browser zoom controls remain
0.55–4× in flat mode; VR uses physical approach/head movement and the controller's
distance adjustment instead.

Sources used for API implementation: the Immersive Web Working Group's
`webxr-samples` immersive-vr-session and input-tracking examples.
Validation uses synthetic XR sessions with actual WebGL shader/framebuffer
rendering. The user has now reported successful physical Quest AR, but
**the updated VR path has not been verified on a physical headset**.
Controller mappings, comfort, performance and the new sound still need an
on-device check.
