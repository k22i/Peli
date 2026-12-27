package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// notices is everything shown in Settings › About › Licences and written to
// THIRD_PARTY_NOTICES.md.
type notices struct {
	App        dep   `json:"app"`
	Components []dep `json:"components"`
}

// build reads Peli's own LICENSE and adds the components that are not
// package-manager dependencies: our libmpv and what is built into it (#92).
func build(root string, deps []dep) (notices, error) {
	own, err := licenceFile(root)
	if err != nil {
		return notices{}, err
	}
	lgpl, err := os.ReadFile(filepath.Join(root, "third_party", "licences", "LGPL-2.1.txt"))
	if err != nil {
		return notices{}, err
	}
	versions, err := libmpvSources(root)
	if err != nil {
		return notices{}, err
	}

	native := []dep{{
		Kind:    "native",
		Name:    "libmpv and FFmpeg",
		Version: fmt.Sprintf("mpv %s, FFmpeg %s", versions["mpv"], versions["ffmpeg"]),
		Licence: "LGPL-2.1-or-later",
		Text:    libmpvNote + "\n\n" + strings.TrimSpace(string(lgpl)),
	}}
	for _, p := range libmpvParts {
		text := lgplPart
		if p.file != "" {
			b, err := os.ReadFile(filepath.Join(root, "third_party", "licences", p.file))
			if err != nil {
				return notices{}, err
			}
			text = strings.TrimSpace(string(b))
		}
		native = append(native, dep{Kind: "native", Name: p.name, Version: strings.TrimPrefix(versions[p.source], "v"), Licence: p.licence, Text: text})
	}
	windows, err := windowsNotices(root, versions)
	if err != nil {
		return notices{}, err
	}
	native = append(native, windows...)
	for _, p := range shaderParts {
		b, err := os.ReadFile(filepath.Join(root, "third_party", "licences", p.file))
		if err != nil {
			return notices{}, err
		}
		native = append(native, dep{Kind: "native", Name: p.name, Version: p.version, Licence: "MIT", Text: strings.TrimSpace(string(b))})
	}
	return notices{
		App:        dep{Kind: "app", Name: "Peli", Licence: "MIT", Text: own},
		Components: append(native, deps...),
	}, nil
}

// libmpvSources reads the pinned versions from build/libmpv/sources.txt.
func libmpvSources(root string) (map[string]string, error) {
	b, err := os.ReadFile(filepath.Join(root, "build", "libmpv", "sources.txt"))
	if err != nil {
		return nil, err
	}
	versions := map[string]string{}
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Fields(line)
		if len(f) >= 2 && !strings.HasPrefix(f[0], "#") {
			versions[f[0]] = f[1]
		}
	}
	for _, name := range []string{"mpv", "ffmpeg"} {
		if versions[name] == "" {
			return nil, fmt.Errorf("build/libmpv/sources.txt: no %s", name)
		}
	}
	for _, p := range slices.Concat(libmpvParts, windowsParts) {
		if versions[p.source] == "" {
			return nil, fmt.Errorf("build/libmpv/sources.txt: no %s", p.source)
		}
	}
	return versions, nil
}

type libmpvPart struct{ source, name, licence, file string }

// libmpvParts are the libraries built into our libmpv besides mpv and FFmpeg
// (build/libmpv/build.sh). file is their licence text in third_party/licences;
// the LGPL ones point to the text under libmpv and FFmpeg instead.
var libmpvParts = []libmpvPart{
	{"libplacebo", "libplacebo", "LGPL-2.1-or-later", ""},
	{"libass", "libass", "ISC", "libass-COPYING.txt"},
	{"freetype", "FreeType", "FTL", "freetype-FTL.txt"},
	{"harfbuzz", "HarfBuzz", "MIT-Modern-Variant", "harfbuzz-COPYING.txt"},
	{"fribidi", "GNU FriBidi", "LGPL-2.1-or-later", ""},
	{"dav1d", "dav1d", "BSD-2-Clause", "dav1d-COPYING.txt"},
}

// windowsParts are what only the Windows libmpv-2.dll has built in
// (build/libmpv/build-windows.sh), besides libmpvParts.
var windowsParts = []libmpvPart{
	{"zlib", "zlib", "Zlib", "zlib-LICENSE.txt"},
	{"win-iconv", "win-iconv", "Public-Domain", "win-iconv-readme.txt"},
	{"shaderc", "shaderc", "Apache-2.0", "shaderc-LICENSE.txt"},
	{"glslang", "glslang", "BSD-3-Clause AND BSD-2-Clause AND MIT AND Apache-2.0", "glslang-LICENSE.txt"},
	{"spirv-tools", "SPIRV-Tools", "Apache-2.0", "spirv-tools-LICENSE.txt"},
	{"spirv-headers", "SPIRV-Headers", "MIT", "spirv-headers-LICENSE.txt"},
	{"spirv-cross", "SPIRV-Cross", "Apache-2.0 OR MIT", "spirv-cross-LICENSE.txt"},
	{"cppwinrt", "C++/WinRT", "MIT", "cppwinrt-LICENSE.txt"},
	{"llvm-mingw-macos", "llvm-mingw runtime", "Apache-2.0 WITH LLVM-exception AND ZPL-2.1 AND MIT", "llvm-mingw-runtime.txt"},
}

const windowsOnly = " (Windows only)"

// windowsNotices are the notices for the Windows build: the LGPL 3 its DLL is
// under as a whole (ADR-0041), with the GPL 3 that licence builds on, then
// windowsParts.
func windowsNotices(root string, versions map[string]string) ([]dep, error) {
	read := func(file string) (string, error) {
		b, err := os.ReadFile(filepath.Join(root, "third_party", "licences", file))
		return strings.TrimSpace(string(b)), err
	}
	lgpl, err := read("LGPL-3.0.txt")
	if err != nil {
		return nil, err
	}
	gpl, err := read("GPL-3.0.txt")
	if err != nil {
		return nil, err
	}
	deps := []dep{{
		Kind:    "native",
		Name:    "libmpv-2.dll" + windowsOnly,
		Version: "mpv " + versions["mpv"],
		Licence: "LGPL-3.0-or-later",
		Text:    windowsNote + "\n\n" + lgpl + "\n\n" + gpl,
	}}
	for _, p := range windowsParts {
		text, err := read(p.file)
		if err != nil {
			return nil, err
		}
		deps = append(deps, dep{Kind: "native", Name: p.name + windowsOnly, Version: versions[p.source], Licence: p.licence, Text: text})
	}
	return deps, nil
}

const windowsNote = `On Windows, Peli's libmpv-2.dll also has shaderc and the other Windows-only libraries listed after this built in. Some are under the Apache License 2.0, which goes with version 3 of the GNU Lesser General Public License and not with 2.1, so the DLL as a whole is under version 3. It is linked dynamically: you can replace it, beside Peli.exe, with your own build.

The GNU Lesser General Public License, version 3, follows, then the GNU General Public License, version 3, which it adds permissions to.`

// shaderParts are the GLSL shaders the player can load for upscaling and
// sharpening (internal/player/shaders, SOURCES.txt there).
var shaderParts = []struct{ name, version, file string }{
	{"Anime4K", "4.0.1", "anime4k-LICENSE.txt"},
	{"AMD FidelityFX FSR and CAS, ported to mpv", "FSR 1.0.2", "fidelityfx-MIT.txt"},
}

const lgplPart = `Built into Peli's libmpv. Licensed under the GNU Lesser General Public License, version 2.1 or later: the complete text is under "libmpv and FFmpeg".`

// libmpvNote is the notice that goes with the LGPL text. It must not spell out
// FFmpeg's GPL configure flags: the audit would find them in Peli's own binary.
const libmpvNote = `Peli plays video with libmpv, which uses FFmpeg and the other libraries listed after it. libmpv and FFmpeg are licensed under the GNU Lesser General Public License, version 2.1 or later.

Peli ships its own build of libmpv, configured for the LGPL: mpv is built as the libmpv library only, without its GPL parts, Lua, JavaScript or VapourSynth, and FFmpeg without its GPL, version 3 and non-free parts, keeping only what playback needs (no encoders, muxers or devices). libplacebo, libass, FreeType, HarfBuzz, FriBidi and dav1d are built into the same library. It is linked dynamically, so you can replace it with your own build of libmpv (on macOS, Peli.app/Contents/Frameworks/libmpv.2.dylib; on iOS, Peli.app/Frameworks/libmpv.framework, a dynamic framework you can rebuild from the sources, build/libmpv/build-ios.sh, and sign again). The Linux .deb package uses your distribution's libmpv2 instead.

The build script, the pinned versions and the checksums of every source are in Peli's source code under build/libmpv, and each published build of the library comes with the exact sources it was built from.

FreeType: portions of this software are copyright © The FreeType Project (www.freetype.org). All rights reserved.

The complete licence text follows.`

func (n notices) json() ([]byte, error) {
	b, err := json.MarshalIndent(n, "", "  ")
	return append(b, '\n'), err
}

func (n notices) markdown() string {
	var b strings.Builder
	b.WriteString("# Third-party notices\n\n")
	b.WriteString("Peli is released under the MIT licence (see `LICENSE`). It includes the software below.\n")
	b.WriteString("This file is generated by `go run ./tools/notices`: do not edit it by hand.\n")

	for _, c := range n.Components {
		fmt.Fprintf(&b, "\n---\n\n## %s", c.Name)
		if c.Version != "" {
			fmt.Fprintf(&b, " %s", c.Version)
		}
		fmt.Fprintf(&b, "\n\nLicence: %s\n\n```text\n%s\n```\n", c.Licence, c.Text)
	}
	return b.String()
}
