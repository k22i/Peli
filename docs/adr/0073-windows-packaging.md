---
status: accepted
date: 2026-12-27
---

# Windows packaging: a per-user NSIS installer, and updates that run it silently

#77 packages Peli for Windows 10 and later on x86_64. `wails3 task windows:package` makes `bin/Peli-<version>-windows-x86_64-setup.exe` and `bin/Peli-<version>-windows-x86_64.zip`, the update. `.github/workflows/windows.yml` does the same on `windows-2025`, run by hand only.

## Decisions

1. **Per user, no UAC.** The installer goes to `%LOCALAPPDATA%\Programs\Peli`, writes only `HKCU` and the user's Start menu, and never asks for administrator rights. That is also what lets Peli update itself. It installs `peli.exe`, `libmpv-2.dll`, `LICENSE.txt`, `THIRD_PARTY_NOTICES.md` and libmpv's `licences/`, fetches WebView2 with Microsoft's bootstrapper when it is missing, registers `peli://` (ADR-0070) and supports `/S`. Compression is solid LZMA. The size limit is 60,000,000 bytes (ADR-0005), checked on both outputs.
2. **The uninstaller removes a file list, never a folder tree.** `build/windows/dist stage` writes the install and remove macros from the same list, and the remove side is `Delete` per file plus `RMDir` without `/r`. A folder chosen by hand that already holds other files gets a `Peli` folder inside it. The `peli://` key goes only while it still points at the copy being removed.
3. **User data stays unless asked for.** The uninstaller asks whether to delete `%LOCALAPPDATA%\Peli` (database, downloads, logs, caches) and `%APPDATA%\peli.exe` (WebView2's data). The default is No, and a silent uninstall keeps both.
4. **Updates run the new installer silently, not a file swap.** Wails 3.1.0's helper (`pkg/updater`) replaces exactly one thing, the running executable: an archive must hold one top-level entry, which is renamed over `peli.exe`. It can't carry `libmpv-2.dll`, so a libmpv bump would leave the new `peli.exe` beside the old DLL, and a folder in the zip would be renamed over the executable. The installer already replaces every file, the registry version and the URL scheme. So the update zip holds the installer, Wails downloads, verifies and unpacks it, and on Windows `Restart` runs `setup.exe /S /UPDATE /D=<folder>` and quits. The installer waits for `peli.exe` to close (30 s), installs, and opens Peli, also after a failed install. The staged download is removed at a later launch.
5. **What is checked before running it** (on top of the signed feed, ADR-0054): the installer's `ProductVersion` equals the feed's version, its `ProductName` equals the running copy's, and any Authenticode signature it has is valid. A signed copy also requires the same publisher (common name and organisation). An unsigned copy accepts an unsigned update, as an ad-hoc copy does on macOS. The decisions are in `winrules.go`, free of Windows APIs, and tested on every OS.
6. **Updates only for an installed copy.** `uninstall.exe` must sit beside `peli.exe` (otherwise `not-installed`) and the folder must be writable (otherwise `read-only`, as for a copy in Program Files).
7. **Signing is configured, not faked.** `SIGN_CERTIFICATE` or `SIGN_THUMBPRINT`, and `TIMESTAMP_SERVER`, on the Taskfile sign `peli.exe`, `libmpv-2.dll`, the uninstaller and the installer with `wails3 tool sign`. Without them nothing is signed.
8. **No toolchain DLLs.** go-libutp is C++, so `peli.exe` links its C++ runtime statically (`-extldflags`), and `dist stage` fails if it imports any `lib*.dll` but `libmpv-2.dll`.
9. **The version is `build/windows/info.json`'s**, stamped into `appinfo.Version` with `-X`.

## What release.yml needs for a Windows feed artifact

Not applied: `release.yml` stays macOS-only until the user wants Windows minutes spent on tags.

- Jobs for libmpv and packaging, as in `windows.yml`, the packaging one uploading `peli-windows-x86_64`.
- `publish.needs: [macos, windows]`. The artifact download already merges into `bin/`.
- The version step also requires `build/windows/info.json`'s `ProductVersion` to equal the plist's.
- `tools/updates feed` and `verify` each get `windows/amd64="bin/Peli-$version-windows-x86_64.zip"`.
- `gh release create` gets `bin/Peli-$version-windows-x86_64-setup.exe` and the `.zip`.

## Not done

- ARM64 Windows: there is no libmpv build for it, and the installer refuses the machine.
- The MSIX task is gone: it packaged no libmpv.
- The uninstaller leaves Peli's entries in Windows Credential Manager.
- No delta updates, and no rollback if the installer fails partway.
- No code signing certificate, so SmartScreen warns about the download.

## Not checked

Nothing here has run on Windows. The installer script compiled with makensis 3.13 on macOS against placeholder files, `GOOS=windows go vet ./internal/updates` passed, and the decisions are tested on macOS. To try on a real PC:

- `wails3 task windows:package` against a real libmpv build, and the size of the result.
- Install (interactive and `/S`) on a clean Windows 10 and 11, with and without WebView2: no UAC prompt, Start menu entry, Settings › Apps entry, playback.
- `peli://party/<code>` with Peli closed and open.
- Uninstall: data kept by default and removed on Yes, other files in a chosen folder untouched, silent uninstall, uninstall while Peli runs.
- An update from one installed version to a newer one through a local feed: `Restart` closes Peli, installs and reopens it, including from a user folder with spaces, and the download is gone after the next launch.
- With a certificate: signing through the Taskfile (the uninstaller too), and a signed copy refusing an unsigned or differently signed update.
