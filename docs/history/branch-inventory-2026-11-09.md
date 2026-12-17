# Branch inventory snapshot, November 9, 2026

> [All docs](../README.md)

A point-in-time record, kept for history. Not needed for normal work.

After fetching, `git ls-remote --heads origin` reports only `main` on GitHub.
Local branches are `main` and `feature/flappy-muis-highscores`. The retained
`origin/feature/flappy-muis-highscores` ref is stale, not a live remote branch.
No refs or branches were deleted during this inspection.

The Flappy Muis high-score feature was merged in PR #5 on October 4, 2026
(merge commit `55870d9`; feature tip `471b6f8` is an ancestor of main).
The local feature branch additionally contains old Orbit commit `42184ba`.
Main already contains its Orbit implementation as `e14d39a`: `git range-diff`
shows only the updated documentation note about the main/co-op build, and
the original Orbit component, asset and test files match. No feature merge
is needed based on this snapshot. Refresh refs and inspect local changes
before any future cleanup; do not infer remote existence from stale refs.

Later on November 9, 2026, the user explicitly requested cleanup. After
rechecking the tip and confirming that no worktree used the branch, the local
`feature/flappy-muis-highscores` branch and its stale remote-tracking ref were
removed. Only `main` remains locally and on GitHub. No remote branch deletion
was needed, no source files changed, and pending documentation edits were kept.

`app/package.json` specifies Angular 12.2 and Node `16.x`. Build and test scripts
are `npm run build` and `npm test`, run from `app`.

On this laptop the available Node is 24 rather than the declared Node 16.
For the legacy Angular/Webpack build, the local validation command is:

```powershell
$env:NODE_OPTIONS = '--openssl-legacy-provider'
node node_modules/@angular/cli/bin/ng build --configuration production
```

Prefer the project's declared Node version in normal development. The direct CLI
command avoids npm 11/PowerShell argument parsing of extra script options.

`app/package-lock.json` initially appeared modified, but later inspection
confirmed its contents matched Git exactly. On November 8 the user requested
CRLF line endings in the working copy; that conversion left Git clean. No
dependency versions changed. Preserve any future unrelated lockfile edits.
