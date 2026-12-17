# Orbit AR diagnostics and boundary experiments

> [Orbit overview](../README.md) · [All docs](../../../../docs/README.md)

Read this when working on the minimal AR profile, the XR report, the visible commit label, or the Quest permission follow-ups.

## Minimal AR comparison and browser diagnostics

On November 9, 2026, after the user reported a working native boundaryless APK,
reviewed primary sources again. The web search tool returned empty output, so
the official sample/specification and Meta's published native reference were
retrieved directly over HTTPS instead of relying on search snippets.

The current official `immersive-ar-session.html` requests `immersive-ar` without
optional features and selects `local` tracking. Orbit's standard AR instead
requests optional `local-floor` and `hand-tracking`, trying `local-floor` before
`local`. Added an opt-in **Minimal AR test** under **Shortcuts** to isolate that
request/reference-space difference. It affects **Enter AR** only, requesting
no optional features and only `local`. It does not reproduce the entire sample
renderer or change the existing transparent compositor path. The standard AR,
VR and free-roam profiles remain unchanged. The checkbox is locked during
startup and active sessions and is not persisted across reloads.

Minimal AR does not request hand tracking, so use controllers for this A/B
test. Uncheck it to restore the existing hand-enabled AR experience. It reuses
standard AR placement/reset behavior, not persistent spatial anchors. Do not
describe this experiment as guaranteed boundaryless AR.

Meta's native reference describes boundaryless apps as standalone APKs with no
fully immersive/non-passthrough moments; it separately describes contextual
suppression with an active passthrough layer. Neither Android manifest flags
nor `OVRManager` properties are WebXR session features. The WebXR specification
allows browser/runtime safety overlays and defines `enabledFeatures` as actual
granted features. No equivalent browser Guardian-disable API was confirmed by
this review. The native APK remains evidence of native support, not a browser
capability. Do not add invented `boundaryless` features.

Chromium's current OpenXR implementation distinguishes `local`, `local-floor`
and `bounded-floor`, with `bounded-floor` mapped to native STAGE and a separate
local-floor space. Do not assert that requesting `local-floor` necessarily uses
STAGE or causes Guardian setup. The minimal profile is a controlled comparison,
not an established diagnosis of the Quest Browser implementation.

The read-only **Last XR attempt** report records browser user agent, secure
context, WebGL version, mode support, profile, requested versus enabled
features, selected reference space, blend mode, first rendered frame and input
capabilities. Unsupported/missing `enabledFeatures` stays `null`, never inferred
from requested features. Startup warnings, errors, visibility, input changes,
resets and termination are bounded to 24 events with 200-character details.
No per-frame DOM logging, room/head/hand poses, device IDs, URLs or telemetry
fields are collected. Error messages are included; review before sharing.
The report remains available after failure/exit and starts fresh on retry.
Copying is opt-in with a selected-text fallback if clipboard access is denied.
The diagnostics live in the scrollable mobile dialog, not the immersive view.

Quest comparison steps:

1. Leave Physical Space Features and passthrough enabled.
2. Open **Shortcuts**, enable **Minimal AR test**, close the dialog, then use
   **Enter AR**. Clear your walking space; do not disregard system warnings.
3. After exit or a cancelled boundary prompt, open **Shortcuts** and
   **Copy XR report**. If the prompt blocks session creation, reference space
   and enabled features may correctly still be unknown.
4. Repeat with Minimal AR off, and optionally with **Enter free-roam AR**.
   Compare the reports and whether the system boundary prompt appeared.
5. A prompt that occurs before the browser returns an XR session cannot be
   suppressed by later JavaScript reference-space selection.

Primary references retrieved during this review:

```text
https://raw.githubusercontent.com/immersive-web/webxr-samples/main/immersive-ar-session.html
https://raw.githubusercontent.com/immersive-web/webxr/main/index.bs
https://raw.githubusercontent.com/meta-quest/agentic-tools/main/skills/hz-unity-meta-core-sdk/references/boundaryless.md
https://raw.githubusercontent.com/chromium/chromium/main/device/vr/openxr/openxr_api_wrapper.cc
```

Validation: 33 pure Node checks passed (geometry, XR math, hands, sound and
diagnostics), plus 7 focused Chromium cases. The browser cases cover minimal
local-only AR with transparent stereo, unknown versus granted features and
input capabilities, denied startup plus both clipboard paths, the 390×844
mobile dialog, existing AR/free-roam hand gestures, and opaque VR rendering.
The minimal profile and rendering/gesture regressions used the existing built
Angular app with updated static assets copied in; no dependency/lockfile or
Angular wrapper changes and no full rebuild were needed. These are synthetic XR
checks with real WebGL, not a physical Quest boundaryless-AR confirmation.

### Local-only AR with optional hands

Subsequently the user reported that Guardian apparently no longer activates,
but hand gestures no longer work. No XR report was supplied, so do not claim
that boundaryless operation is independently confirmed or infer which features
were granted. With the no-feature minimal profile, missing articulated hand
input is expected: the hand-input specification requires requesting
`hand-tracking` to access articulated hand poses.

Added **Hand tracking in minimal AR** as a separate opt-in checkbox under
**Shortcuts**. Enable **Minimal AR test** first, then enable the hand option,
close the dialog and start a new **Enter AR** session. This selects profile
`minimal-local-hands`: optional features `["hand-tracking"]`, reference space
`local` only. No floor/unbounded feature is reintroduced. Both experiment
settings are locked during pending/active XR; the hand setting is also disabled
when minimal AR is off. Leaving the hand option off retains the known
no-feature comparison. VR/free-roam and standard AR ignore the extra checkbox.

The existing thumb/index grab-and-place and left thumb/middle shape gesture
logic is reused without changing its thresholds or controller fallback.
Hand tracking remains optional: denied support does not intentionally reject
AR. Check `enabledFeatures` and input capabilities in the XR report; a visible
passthrough image of the user's hands does not establish articulated tracking.
On the Quest, compare hand response and the boundary prompt with and without
this one extra feature; neither outcome is guaranteed by the browser API.

The hand-input specification was retrieved directly after the web tool again
returned empty output:

```text
https://raw.githubusercontent.com/immersive-web/webxr-hand-input/main/index.bs
```

### Visible deployed commit

The user requested a visible commit hash to distinguish published versions.
The website shell and standalone/embedded Orbit now have a footer version
label, also included in the XR report. Source/dev-server pages say
`Commit: development`. `npm run build` runs `scripts/stamp-build.cjs` through
`postbuild`, stamping the same seven-character commit and full-hash tooltip
into both built HTML files. Local pending changes add `(local changes)`.
There is no runtime fetch of a newer version label that could mislabel cached
older Orbit assets, and no hardcoded self-referential commit in source.

The workflow prepares ignored `.build-commit.json` from `GITHUB_SHA` before
the hosted build and explicitly uses `npm run build`; prepared metadata is
the fallback if Git is unavailable in the build container.
Since November 20, 2026 the workflow builds incrementally and runs
`scripts/stamp-build.cjs` itself; see [Deployment pipeline](../../../../docs/deployment.md). Missing/duplicate
HTML markers and invalid hashes fail stamping rather than inventing a version.
When using the direct Angular CLI, run `node scripts/stamp-build.cjs` afterward.
This hook uses the project's default `dist/gameengine` output path.
Orbit's script/style URLs receive the same commit as a cache-busting query;
Angular production bundles already have content hashes. Reload the page after
deployment; an older cached HTML document still displays its older label.
No controls are added to the immersive compositor view.

Validation for these additions: 22 Node tests and 5 focused browser cases
passed. Coverage includes local-only hand grab/place/shape changes, optional
hand-feature denial with controller fallback, the original no-feature minimal
profile, mobile dialog layout, and matching website/iframe commit labels with
cache-busted asset URLs and the version in the XR report. Workflow YAML was
parsed successfully. `npm run build` completed with the postbuild stamp:
718.03 kB initial bundle, above the existing 500 kB warning budget but below the
1 MB error budget. No dependency or lockfile contents changed. These checks
do not establish Guardian behavior on the physical Quest.

### Quest follow-up, November 10, 2026

The user selected both minimal-AR checkboxes and entered AR, but reported
Guardian active and no hand gestures. This combination has therefore not
achieved the user's boundary-free, hand-interactive AR goal. The earlier report
of apparently absent Guardian with the no-feature profile is not a verified fix.
Do not attribute the new boundary prompt specifically to the hand feature
without a repeatable comparison and the actual headset report.

Deployment was checked rather than assumed: GitHub run `42715185469` for
`f92b4000064a939a1f585add20a73609c00bbcf4` completed successfully. Its log
records both version stamping and deployment completion on November 9 at
22:51 UTC. Direct HTTPS checks on November 10 returned HTTP 200 and
`Commit: f92b400` in both the website shell and Orbit HTML. Orbit's XR script
URL includes that commit, and the live profile module contains
`minimal-local-hands`. This confirms the server deployment, not the version
actually loaded in the user's Quest tab.

For both checkboxes, the code requests only optional `hand-tracking` and
selects `local`; the 5 profile/diagnostic unit tests were re-run successfully.
Requesting an optional feature does not prove it was granted or that valid
joint poses are being supplied. The next required evidence is the user's
**Copy XR report** after the failed attempt: build version, profile, requested
and enabled features, reference space, input sources and joint-pose API
availability. `enabledFeatures: null` means unknown, not a denial.
Existing diagnostics identify hand sources but do not count valid joint poses,
so even a hand-enabled report would not by itself establish functioning
gesture recognition. No speculative rendering, permission or safety-boundary
changes were made during this follow-up.

### Quest permissions and retrieving the report from a PC

On November 10 the user explained that copying from the headset is difficult
and that no new hand-permission prompt appears, despite earlier approval in
free-roam AR. Do not equate the lack of a new dialog with permission denial.
WebXR permissions consider session mode and features; articulated hand input
requires the `hand-tracking` feature in each requested session. A previous
generic XR/spatial-tracking approval is not proof of a hand feature grant.
Browser consent UI and reuse of previous decisions are not controlled by Orbit.
Normal AR and free-roam AR here both use `immersive-ar` on the same origin;
they are different feature profiles, not different websites or XR session modes.
VR uses `immersive-vr`. The actual granted features still require evidence.

The local PC already has Android Platform Tools. At this check, ADB reported
an authorized device and `ro.product.model` returned `Quest 2`. No browser
contents were read, no headset settings were changed, and USB versus wireless
transport was not inferred from that check.

For interactive remote debugging, enable developer/USB debugging if needed,
use a data-capable USB connection and approve the headset's USB debugging
authorization. On PC Chrome open `chrome://inspect/#devices`, enable
**Discover USB devices**, then **inspect** the relevant Orbit tab when exposed
by Quest Browser. This is the Android/Chromium remote-debugging route; the
authorized ADB connection alone does not prove a browser target is listed.
The user's existing native APK setup may already satisfy these prerequisites.

In the remote DevTools console, this read-only command copies the existing
report to the PC clipboard, handling either the Angular parent or direct asset:

```javascript
copy((document.querySelector("app-orbit iframe")?.contentDocument ?? document)
  .querySelector("#xr-report").value);
```

Do this after the failed session attempt, preferably after exiting XR. Use
only the known Orbit page, not unrelated browser tabs. The report remains in
the page after exit; refreshing first would discard that attempt. Review the
copied report before sharing. A photo of the relevant report fields is a
low-setup fallback if remote inspection is unavailable.

Primary documentation retrieved directly over HTTPS:

```text
https://developer.chrome.com/docs/devtools/remote-debugging/
https://www.w3.org/TR/webxr/
https://www.w3.org/TR/webxr-hand-input-1/
```
