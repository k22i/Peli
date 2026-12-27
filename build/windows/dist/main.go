// Command dist does the parts of Peli's Windows packaging that Task and NSIS
// can't do the same way on every host (#77, ADR-0073). It runs from the
// repository's root; build/windows/Taskfile.yml calls it.
//
//	dist version          the release's version, from build/windows/info.json
//	dist version-numeric  the same as the four numbers Windows wants
//	dist stage <exe> <libmpv> <out> <files.nsh>
//	    Gathers what the installer installs into out, and writes the NSIS
//	    macros that install and remove exactly those files.
//	dist zip <setup.exe> <out.zip>
//	    The update: the installer as the zip's one entry.
//	dist size <file>...   fails on a file over the size limit
package main

import (
	"archive/zip"
	"debug/pe"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// limit is ADR-0005's, per download.
const limit = 60_000_000

func main() {
	log.SetFlags(0)
	log.SetPrefix("dist: ")
	if err := run(os.Args[1:]); err != nil {
		log.Fatal(err)
	}
}

func run(args []string) error {
	switch {
	case len(args) == 1 && (args[0] == "version" || args[0] == "version-numeric"):
		data, err := os.ReadFile(filepath.Join("build", "windows", "info.json"))
		if err != nil {
			return err
		}
		v, err := version(data)
		if err != nil {
			return err
		}
		if args[0] == "version-numeric" {
			v, _, _ = strings.Cut(v, "-")
			v += ".0"
		}
		fmt.Println(v)
		return nil
	case len(args) == 5 && args[0] == "stage":
		return stage(args[1], args[2], args[3], args[4])
	case len(args) == 3 && args[0] == "zip":
		return zipOne(args[1], args[2])
	case len(args) >= 2 && args[0] == "size":
		for _, file := range args[1:] {
			info, err := os.Stat(file)
			if err != nil {
				return err
			}
			fmt.Printf("%s: %d bytes (limit %d)\n", file, info.Size(), limit)
			if info.Size() > limit {
				return fmt.Errorf("%s is over the limit (ADR-0005)", file)
			}
		}
		return nil
	}
	return errors.New("usage: dist version|version-numeric|stage|zip|size …")
}

func version(infoJSON []byte) (string, error) {
	var file struct {
		Info map[string]struct{ ProductVersion string } `json:"info"`
	}
	if err := json.Unmarshal(infoJSON, &file); err != nil {
		return "", fmt.Errorf("info.json: %w", err)
	}
	v := file.Info["0000"].ProductVersion
	if v == "" {
		return "", errors.New("info.json has no ProductVersion")
	}
	return v, nil
}

// stage fills out with the installed tree: Peli, our libmpv and the licences.
func stage(exe, libmpv, out, nsh string) error {
	if err := checkImports(exe); err != nil {
		return err
	}
	if err := os.RemoveAll(out); err != nil {
		return err
	}
	files := map[string]string{ // installed name: source
		"peli.exe":                       exe,
		"libmpv-2.dll":                   filepath.Join(libmpv, "bin", "libmpv-2.dll"),
		"LICENSE.txt":                    "LICENSE",
		"THIRD_PARTY_NOTICES.md":         "THIRD_PARTY_NOTICES.md",
		"licences/libmpv-BUILD-INFO.txt": filepath.Join(libmpv, "BUILD-INFO.txt"),
	}
	licences := filepath.Join(libmpv, "licences")
	err := filepath.WalkDir(licences, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, err := filepath.Rel(licences, path)
		files["licences/"+filepath.ToSlash(rel)] = path
		return err
	})
	if err != nil {
		return fmt.Errorf("libmpv's licences: %w", err)
	}
	names := make([]string, 0, len(files))
	for name, source := range files {
		if err := copyFile(source, filepath.Join(out, filepath.FromSlash(name))); err != nil {
			return err
		}
		names = append(names, name)
	}
	slices.Sort(names)
	abs, err := filepath.Abs(out)
	if err != nil {
		return err
	}
	return os.WriteFile(nsh, []byte(macros(abs, names)), 0o644)
}

// checkImports fails when exe needs a toolchain's DLL, which the installer
// doesn't ship and no PC has: it would not start.
func checkImports(exe string) error {
	f, err := pe.Open(exe)
	if err != nil {
		return fmt.Errorf("reading %s: %w", exe, err)
	}
	defer f.Close()
	// "symbol:library"; debug/pe's ImportedLibraries returns nothing.
	symbols, err := f.ImportedSymbols()
	if err != nil {
		return fmt.Errorf("reading %s's imports: %w", exe, err)
	}
	for _, symbol := range symbols {
		_, dll, _ := strings.Cut(symbol, ":")
		if name := strings.ToLower(dll); strings.HasPrefix(name, "lib") && name != "libmpv-2.dll" {
			return fmt.Errorf("%s imports %s: link it statically", exe, dll)
		}
	}
	return nil
}

// macros writes the installer's file list. The uninstaller removes these
// files and then only empty folders, so nothing else in $INSTDIR goes.
// names are slash-separated and sorted.
func macros(staged string, names []string) string {
	escape := func(s string) string { return strings.ReplaceAll(s, "$", "$$") }
	windows := func(s string) string { return escape(strings.ReplaceAll(s, "/", `\`)) }
	var install, remove strings.Builder
	var dirs []string
	at := ""
	for _, name := range names {
		dir := ""
		if i := strings.LastIndexByte(name, '/'); i >= 0 {
			dir = name[:i]
		}
		if dir != at || install.Len() == 0 {
			at = dir
			fmt.Fprintf(&install, "  SetOutPath \"$INSTDIR%s\"\n", sub(windows(dir)))
		}
		fmt.Fprintf(&install, "  File \"%s\"\n", escape(filepath.Join(staged, filepath.FromSlash(name))))
		fmt.Fprintf(&remove, "  Delete \"$INSTDIR\\%s\"\n", windows(name))
		for d := dir; d != "" && !slices.Contains(dirs, d); {
			dirs = append(dirs, d)
			i := max(strings.LastIndexByte(d, '/'), 0)
			d = d[:i]
		}
	}
	// A folder sorts before what's in it: reversed, children go first.
	slices.Sort(dirs)
	slices.Reverse(dirs)
	for _, d := range dirs {
		fmt.Fprintf(&remove, "  RMDir \"$INSTDIR\\%s\"\n", windows(d))
	}
	return "!macro peli.installFiles\n" + install.String() + "  SetOutPath \"$INSTDIR\"\n!macroend\n\n" +
		"!macro peli.removeFiles\n" + remove.String() + "!macroend\n"
}

func sub(dir string) string {
	if dir == "" {
		return ""
	}
	return `\` + dir
}

func copyFile(from, to string) error {
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		return err
	}
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(to)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	return errors.Join(err, out.Close())
}

// zipOne zips file alone, which is the shape Wails' updater unpacks. It's
// stored: the installer is compressed already.
func zipOne(file, to string) error {
	in, err := os.Open(file)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(to)
	if err != nil {
		return err
	}
	z := zip.NewWriter(out)
	entry, err := z.CreateHeader(&zip.FileHeader{Name: filepath.Base(file), Method: zip.Store})
	if err == nil {
		_, err = io.Copy(entry, in)
	}
	return errors.Join(err, z.Close(), out.Close())
}
