# Orbit validation

> [Orbit overview](../README.md) · [All docs](../../../../docs/README.md)

Read this when you need the Orbit test commands and the recorded results.

## Orbit validation commands

Run from the repository root with a recent Node runtime (tested with Node 24):

```powershell
# From the repository root. Unit tests of the Orbit and Orbit Catch plugins:
node --test "app/plugins/orbit/tests/*.test.cjs" "app/plugins/orbit-catch/tests/*.test.cjs"
node --test app/tests/build-version.test.cjs
# or everything: cd app; npm test
```

The optional browser suites use an existing Playwright installation, without
adding it to this app's dependencies. They run against the built site, so run
`npm run build` in `app/` first:

```powershell
$env:ORBIT_PLAYWRIGHT_MODULE = 'C:\path\to\node_modules\playwright'
$env:ORBIT_TEST_ROOT = 'C:\path\to\gameengine\app\dist'
node --test "app/plugins/orbit/tests/browser/*.test.cjs"
```

Each file starts and stops its own loopback test server and headless browser.
Without `ORBIT_TEST_ROOT` only the tests that do not need it run. Set
`ORBIT_SCREENSHOT` to an absolute PNG path to optionally capture the desktop
viewer. (Before December 17, 2026 these files lived in `app/tests/` and the
suites served `app/public`; the assets now live in `app/plugins/orbit/public`.)

The focused Angular wrapper tests are `orbit.component.spec.ts`. Use the Angular
CLI's `--include` option to run them without unrelated legacy tests.

### Results on November 7, 2026

- Geometry suite: 6 tests passed.
- Expanded headless Chromium suite against the mobile-first production build:
  26 checks passed, including immersive viewport filling on desktop and mobile,
  on-demand controls, pinch without revealing UI, exit after WebGL context loss,
  fullscreen toggling, API-driven exit, rejected and
  unsupported fullscreen, mobile embedded fullscreen restoration,
  the seven-size touch target matrix, two-finger
  pinch bounds and handoff, embedded auto-height after rotation, pause,
  visibility changes, context recovery, unsupported-WebGL fallback,
  tile navigation and direct `/orbit` loading.
- Application and spec TypeScript checks: passed.
- Focused Angular wrapper suite: 4 tests passed, including accepted/rejected
  resize messages. Use the installed Playwright Chromium **headless shell**
  executable as `CHROME_BIN`; it works directly with Karma's ChromeHeadless
  launcher. The full Chromium executable previously left an empty page target
  and needed a CDP workaround. No repository Karma configuration was changed.
- Production Angular build after preserving the newer main branch's co-op
  features: passed. The initial bundle is 717.90 kB, producing
  a warning against the configured 500 kB warning budget; the 1 MB error budget
  is not exceeded. No budget settings were changed.
- The pre-existing `app/package-lock.json` content was preserved unchanged.
