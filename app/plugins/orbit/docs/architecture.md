# Orbit source location and architecture

> [Orbit overview](../README.md) · [All docs](../../../../docs/README.md)

Read this first when you need the Orbit source, how it maps onto this repository, or what was copied from where.

The user supplied this source directory:

```text
C:\data\PersonalOneDrive\OneDrive\Projects\2026-11 Omarchy Lucas\orbit
```

Read the parent project's `AGENTS.md` and `orbit/README.md` before working on
Orbit. The parent instructions identify this as source code, not an assumed
installed Windows executable.

Orbit is a native desktop playground for animated 3D sculptures: a trefoil
knot, a rippling torus, and a fluted sphere. Its README describes animated
spikes, rain, camera orbit and zoom, tempo, pause, and wireframe controls.

- The original Linux/Omarchy edition is C++17 and Qt Quick, with sources under
  `orbit/src`.
- The Windows edition is .NET 10, WinUI 3, and Win2D under `orbit/windows`.
- Before changing the Windows edition, read `orbit/windows/AGENTS.md` and
  `orbit/windows/README.md`.
- Keep the Qt edition intact when working on the Windows edition.

The documented Windows startup command is:

```powershell
& 'C:\data\PersonalOneDrive\OneDrive\Projects\2026-11 Omarchy Lucas\orbit\windows\run.ps1'
```

Use `-NoBuild` only when the current sources have already been built. Orbit was
not built or started during this inspection.
