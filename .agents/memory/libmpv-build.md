---
name: libmpv-build
description: "#92 our LGPL libmpv: build/libmpv (sources.txt pins, build.sh, smoke.sh), one static-deps dylib in Contents/Frameworks, libmpv.yml cached in CI; Go cache + pkg-config gotcha, local toolchain, no Rosetta"
metadata:
  type: project
---

#92 (ADR-0041): `build/libmpv/build.sh macos-arm64|macos-x86_64 [work]` builds one `libmpv.2.dylib` into `.work/libmpv-<target>/` (git-ignored). It's mpv 0.41 with `-Dgpl=false`, Swift parts on and OpenGL only, with FFmpeg 9.0.2, libplacebo, libass, FreeType, HarfBuzz, FriBidi and dav1d all linked statically. `smoke.sh <dir>` renders the player's fixtures through the render API. `wails3 package` copies the dylib to `Peli.app/Contents/Frameworks` and sets the rpath (the `bundle:libmpv` task). It only warns if the binary links Homebrew's libmpv. In CI, `ci.yml` calls `libmpv.yml`, which is cached by the hash of `build/libmpv/`, and the macOS go and build jobs get `PKG_CONFIG_PATH` from its artifact. The notices take versions from `sources.txt` and licence texts from `third_party/licences/`.

**Why:** ADR-0003 makes this the only libmpv any package may ship. Linux is deferred ([[platform-priority]]).

**Windows (2026-12, ADR-0041):** `build.sh windows-x86_64` sources `build-windows.sh`; cross-built on macOS/Linux with llvm-mingw (pinned in sources.txt, 5th column `windows` = left out of other targets' BUILD-INFO). Output `.work/libmpv-windows-x86_64/{bin/libmpv-2.dll,lib/libmpv.dll.a,lib/pkgconfig/mpv.pc,include,licences}`; 35.8 MB, D3D11 only, SMTC in.
- meson (`auto_features=disabled`) needs `-Dwin32-threads=enabled` (else timer-win32.c redefines `mp_thread_cpu_time_ns`), `-Dgl=disabled`, `dlltool` in the cross file, and `-liconv` in link args (meson finds iconv no other way).
- A new toolchain version deletes the `*.done` stamps; a changed cross file does not (rm the work dir).
- peli.exe needs `-extldflags=-Wl,-Bstatic,-lc++,-lunwind,-Bdynamic` (go-libutp is C++). Plain `-static` can't find `-lmpv`.
- shaderc (Apache 2.0) makes the DLL effectively LGPL 3.
- NOT verified: never loaded on Windows; the Linux build host never run. libmpv.yml's `windows` job is opt-in (input `windows`), never run.
- `tools/notices` lists the Windows-only libraries from `windowsParts` (render.go), texts in third_party/licences; bump those with the pins.

**How to apply:**
- Local toolchain: meson and ninja in a scratchpad venv (`pip install meson ninja`), `brew install nasm`. Pass a work dir in the scratchpad. A rerun rebuilds only the components whose version or flags changed (`*.done` stamps).
- **Go's build cache ignores `PKG_CONFIG_PATH`.** After switching between Homebrew's mpv and ours, a `-trimpath` build kept linking Homebrew's. Since #78 the darwin build puts `pkg-config --cflags mpv` in `CGO_CFLAGS` (part of the cache key), and `build/darwin/dist.sh check` fails a bundle that links anything else. A plain `go build` outside the Taskfile still needs a scratch `GOCACHE` (or `go clean -cache`).
- This Mac has no Rosetta, so the x86_64 build can only be smoke-tested on CI's macos-15-intel.
- `BUILD-INFO.txt` and anything that ends up in the app must never contain FFmpeg's GPL flag strings or "GPL version N or later", because `tools/notices -audit -bundle` flags them. That's why FFmpeg's LICENSE.md isn't copied.
- Our build has no `osc`, `ytdl` or `load-scripts` options (no Lua). The player just logs that it skipped them.
- **A package with Homebrew's libmpv crashes on play** (2026-11-19): its LuaJIT writes JIT pages, and the hardened runtime SIGKILLs the app ("Code Signature Invalid", crash report in `~/Library/Logs/DiagnosticReports/peli-*.ips`, frames in `load_scripts`/luajit). The user's /Applications copy was one. Since then `darwin:package` builds against `build/libmpv/.work/libmpv-macos-<arch>` by default (`dist.sh libmpv <arch>` prints the PKG_CONFIG_PATH; an explicit one wins; dev builds keep Homebrew's), and `bundle:libmpv` fails instead of warning when the binary links anything else. If playback "does nothing" in an installed app, check `otool -L …/MacOS/peli | grep mpv` first.
- **Homebrew's libarchive is keg-only (`:provided_by_macos` since 3.8), so `pkg-config --cflags mpv` fails without it named** (2026-11): `mpv.pc` lists libarchive in `Requires.private`, and keg-only means `/opt/homebrew/lib/pkgconfig/libarchive.pc` doesn't exist → "Package libarchive was not found". Fix wherever Homebrew's mpv is the build's mpv: `PKG_CONFIG_PATH="$(brew --prefix libarchive)/lib/pkgconfig"`. That's `ios.yml`'s boundary test (it was failing on CI for this) and any local dev build or `go test ./internal/player`, which break the same way. Package builds are unaffected: our libmpv's own `mpv.pc` has no such requirement.
- Related: [[player-service]], [[hardware-decoding-hdr]].
