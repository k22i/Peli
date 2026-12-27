---
name: windows-packaging
description: "#77/ADR-0073 per-user NSIS installer + silent-installer updates (not Wails' file swap), build/windows/dist helper, windows.yml manual only; nothing tried on a Windows PC"
metadata:
  type: project
---

#77 (2026-12-27): `wails3 task windows:package [LIBMPV=<abs dir>]` → `bin/Peli-<v>-windows-x86_64-{setup.exe,.zip}`. `build/windows/dist` (Go) gives version (from info.json), stages files + writes NSIS install/remove macros, zips, checks size. `internal/updates`: `winrules.go` (pure decisions), `installed_windows.go` (Where, Check, version resource, Authenticode, `installerEngine.Restart`). `.github/workflows/windows.yml` is `workflow_dispatch` only.

**Why:** Wails' helper swaps only the running .exe, so it can't update libmpv-2.dll; the update zip holds the installer, run with `/S /UPDATE /D=…`.

**Gotchas:**
- Never call the Wails `Restart` on Windows: it renames the downloaded installer over peli.exe.
- `/D=` must be last and unquoted (`SysProcAttr.CmdLine`).
- go-libutp is C++: `EXTLDFLAGS` links its runtime statically (libc++ with llvm-mingw, libstdc++ with gcc — the gcc set is untested); `dist stage` fails on any lib*.dll import but libmpv-2.dll.
- Never `RMDir /r $INSTDIR`; add installed files to `dist.go`'s list so the uninstaller knows them.
- Included-Taskfile global vars don't see CLI vars inside their templates: `SIGN`/`SIGN_ARGS` are task-level.
- `setup.exe` as an installer name makes makensis warn (compat shims); ours is hyphenated.
- Compile the .nsi on a Mac without installing NSIS: `brew fetch makensis`, untar the bottle, set `NSISDIR`.

**NOT verified:** anything on Windows (install, uninstall, update, signing, windows.yml, libmpv build). List in ADR-0073.

Related: [[auto-update]], [[libmpv-build]], [[ci-minutes]].
