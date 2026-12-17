# Orbit passthrough AR

> [Orbit overview](../README.md) · [All docs](../../../../docs/README.md)

Read this when changing the `immersive-ar` entrance, sculpture placement limits, the Quest boundary behavior, or when comparing with the native APK reference.

## Passthrough AR / walk-around sculpture

Choose the separate **Enter AR** button in the Quest browser and allow the
headset's AR permissions. This requests `immersive-ar`, independently of
`immersive-vr` support. Only one session can run at a time; exit one mode before
entering the other. Unsupported or rejected AR displays a message and never
silently falls back to VR.

AR renders a transparent background in an alpha-enabled XR layer, allowing
the headset compositor to show passthrough (or a supported additive transparent
display). The actual sculpture is rendered as opaque stereo geometry. Opaque
AR composition is rejected rather than covering the room with a dark background.
The application does not access camera image data.

The sculpture floats 1.8 meters ahead at the initial eye height and keeps a
fixed reference-space position and physical scale. Physically move sideways,
closer or around its back to see other sides; headset pose/projection changes
the view, not the sculpture position. To move the object deliberately in AR:

- Left thumbstick: move left/right and forward/back relative to the headset's
  current horizontal gaze, at up to 0.6 meters per second.
- Hold the left trigger and push that thumbstick up/down: raise/lower the object.
  In this height mode, left/right input is ignored. The left trigger does not
  also toggle pause when released.
- Release the stick: keep the new reference-space position, even when walking,
  turning, pausing or changing shape.
- Right trigger: play/pause. Grip: next sculpture. Right thumbstick: rotation.

Diagonal movement is normalized, small stick drift is ignored, and offsets
are limited to +/-3 meters on each horizontal reference-space axis and +/-2
meters vertically relative to initial placement. These are travel limits, not
room boundaries or obstacle detection. Tracking/visibility gaps do not cause
catch-up movement. Reference-space reset or a new session clears the offsets.
Controller input uses `xr-standard` mappings. Optional direct hand manipulation
is described in [hand-tracking.md](hand-tracking.md). The session has no HTML panels or virtual camera locomotion.

This is initial in-air placement, not plane detection or a saved room anchor.
There is no hit-test placement, room mesh, real-furniture occlusion, collision
detection or persistent placement between sessions. A headset reference-space
reset re-centers placement; merely walking/turning does not. Starting AR again
places the object ahead of the current initial gaze.

Clear a safe area before entering AR. The app cannot detect obstacles; use the
headset's boundary and avoid walking into furniture. The user has reported
successful Quest AR. New controls, sound, tracking accuracy
and the updated VR path still require additional on-device checks.

AR implementation follows the Immersive Web Working Group's
`webxr-samples/immersive-ar-session.html` example. Synthetic tests verify
framebuffer transparency, not the headset's passthrough compositor.
The AR movement modifier uses the group's `webxr-gamepads-module` mapping:
primary trigger `buttons[0]`, thumbstick `axes[2]` / `axes[3]`.

### Quest boundary and walking around the room

On November 8, 2026 the user asked about disabling the Quest boundary in AR
to walk around the whole room. Orbit does not clamp physical headset movement:
the +/-3 meter limits above apply only to controller-driven sculpture placement.
Do not remove those object limits as a supposed fix for the headset's boundary.
The current WebXR app does not control the Quest system's Boundary/Guardian.

Prefer a room-scale boundary covering the actual clear floor area rather than
a stationary play circle. Do not include furniture, stairs or other hazards
just to enlarge the boundary.

ArborXR's first-party device-management guide, "How to disable the Boundary on
Meta Quest Devices" (updated June 23, 2026), documents a developer-mode path:
Settings > System > Developer > Custom Settings > Physical Space Features off.
That option is a system-level development override, not an Orbit AR-only toggle.
Availability depends on the device/software configuration; the guide excludes
Horizon Managed Services Shared Mode. Do not promise that disabling physical
space features preserves passthrough and tracking on the user's Quest 2.
On November 9, 2026 the user confirmed that turning this setting off also
removed passthrough on their Quest 2. This override is therefore not a working
solution for their walk-around AR goal. Re-enable Physical Space Features;
retain a room-scale boundary over the actual clear floor area. The agent
has not independently tested the headset.

Reference:

```text
https://help.arborxr.com/en/articles/8638529-how-to-disable-the-boundary-on-meta-quest-devices
```

On November 9, 2026 a standards review identified an experimental browser path:
request the optional `unbounded` feature and try an `unbounded` reference space,
falling back to the current local-floor/local path if unavailable. WebXR defines
this space for free movement over larger distances; it does not specify a
Guardian-disable switch. Quest 2 support and the browser's boundary behavior
while retaining passthrough have not been confirmed. That initial review did not
change the application; the separate experiment in [ar-diagnostics.md](ar-diagnostics.md) was subsequently added.

Later on November 9 the user reported that the "create a new boundary here"
system dialog still appears after the experiment. The selected reference-space
label was not reported, so this does not establish whether the browser granted
`unbounded` or Orbit used its fallback. It does establish that the experiment
has not solved the user's boundary-free AR goal. Do not present it as a fix.

A follow-up online review read the WebXR specification and Meta's OpenXR
`meta_boundary_visibility.h`. The former defines unbounded tracking, not a
Quest Boundary/Guardian-disable function. The latter defines the **native**
`xrRequestBoundaryVisibilityMETA` API and a runtime capability check,
`supportsBoundaryVisibility`, and permits a suppression-not-allowed result.
It is not a JavaScript WebXR API; Quest 2 support was not verified. No confirmed
Quest 2 browser workaround retaining passthrough was found. Do not recommend
turning off Physical Space Features again given the user's earlier passthrough
loss. A native application would be a separate investigation, not an extra
WebXR session option.

### Working native APK reference

Later on November 9 the user reported a working native APK with full AR and
no Guardian from another session. That session's latest user feedback confirms
success after installation of Makepad's MR-only example. Its source was read
without modifying the other session's active project:

```text
C:\work\git\github\makepad\makepad\examples\xr\resources\android\README.md
C:\work\git\github\makepad\makepad\examples\xr\resources\android\AndroidManifest.xml.template
C:\work\git\github\makepad\makepad\platform\src\os\linux\openxr.rs
```

The manifest requires `com.oculus.feature.BOUNDARYLESS_APP` and
`com.oculus.feature.PASSTHROUGH`, and declares
`com.oculus.permission.BOUNDARY_VISIBILITY`. The native renderer submits system
passthrough behind transparent virtual content. The other session previously
reported runtime rejection of its contextual suppression request; the working
variant subsequently added the MR-only app classification. Do not conflate
native API support, request acceptance and a boundaryless application manifest,
or attribute success to `unbounded` tracking.

This is useful positive evidence that native boundaryless AR is possible on
the user's setup, correcting the earlier lack of a working native reference.
It is not evidence that Quest Browser exposes equivalent controls to WebXR.
An Android package manifest is not a web-app manifest or a WebXR session feature.
The remaining investigation is browser/vendor support for a contextual AR-only
policy, not whether the headset can do it at all. No confirmed WebXR switch was
found in this review. A native wrapper would require actual XR integration;
packaging a web page alone does not establish WebXR support or boundary behavior.
Keep this MR-only manifest away from opaque VR modes, as its source README warns.
