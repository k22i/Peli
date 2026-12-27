package main

import (
	"strings"
	"testing"
)

// The uninstaller may be pointed at a folder that holds other things.
func TestUninstallRemovesOnlyInstalledFiles(t *testing.T) {
	got := macros("/stage", []string{"a$b.txt", "licences/x/y/COPYING", "peli.exe"})
	_, remove, _ := strings.Cut(got, "!macro peli.removeFiles\n")
	want := `  Delete "$INSTDIR\a$$b.txt"
  Delete "$INSTDIR\licences\x\y\COPYING"
  Delete "$INSTDIR\peli.exe"
  RMDir "$INSTDIR\licences\x\y"
  RMDir "$INSTDIR\licences\x"
  RMDir "$INSTDIR\licences"
!macroend
`
	if remove != want {
		t.Fatalf("removes:\n%s\nwant:\n%s", remove, want)
	}
}
