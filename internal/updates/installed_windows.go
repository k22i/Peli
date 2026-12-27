//go:build windows

package updates

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"syscall"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/updater"
	"golang.org/x/sys/windows"
)

// installed is the running copy the NSIS installer put down (ADR-0073). An
// update is that release's installer, run silently: it replaces libmpv-2.dll
// along with peli.exe, which Wails' swap of one file can't.
type installed struct{}

func (installed) Where() (string, Reason) {
	exe, err := os.Executable()
	if err == nil {
		exe, err = filepath.EvalSymlinks(exe)
	}
	if err != nil {
		return "", NotInstalled
	}
	target, reason := windowsWhere(exe)
	if reason == "" {
		sweepStaging(filepath.Dir(exe))
	}
	return target, reason
}

func (installed) Check(staged, target, version string) error {
	return checkInstaller(staged, target, version, inspect)
}

// installerEngine is Wails' updater, except for Restart: its helper would
// rename the downloaded installer over peli.exe.
type installerEngine struct {
	*updater.Updater
	started atomic.Bool
}

func engineFor(u *updater.Updater) Engine { return &installerEngine{Updater: u} }

// Restart starts the installer and quits. The installer waits for Peli to
// close, installs over it and opens it again.
func (e *installerEngine) Restart(context.Context) error {
	setup := e.DownloadedPath()
	if setup == "" {
		return updater.ErrNotReady
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	app := application.Get()
	if app == nil {
		return errors.New("updates: no app")
	}
	if !e.started.CompareAndSwap(false, true) {
		return updater.ErrRestartPending
	}
	if err := startInstaller(setup, installerCommandLine(setup, filepath.Dir(exe))); err != nil {
		e.started.Store(false)
		return fmt.Errorf("updates: starting the installer: %w", err)
	}
	app.Quit()
	return nil
}

// startInstaller runs the installer outside Peli's job object where it can,
// so a launcher that kills the job with Peli doesn't take the installer too.
func startInstaller(setup, commandLine string) error {
	start := func(flags uint32) error {
		cmd := exec.Command(setup)
		cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: commandLine, CreationFlags: flags}
		if err := cmd.Start(); err != nil {
			return err
		}
		return cmd.Process.Release()
	}
	err := start(windows.CREATE_NEW_PROCESS_GROUP | windows.CREATE_BREAKAWAY_FROM_JOB)
	if errors.Is(err, windows.ERROR_ACCESS_DENIED) {
		// The job doesn't let processes leave it.
		err = start(windows.CREATE_NEW_PROCESS_GROUP)
	}
	return err
}

// inspect reads path's version resource and Authenticode signature.
func inspect(path string) (peInfo, error) {
	var info peInfo
	size, err := windows.GetFileVersionInfoSize(path, nil)
	if err != nil {
		return info, fmt.Errorf("version resource: %w", err)
	}
	buf := make([]byte, size)
	block := unsafe.Pointer(&buf[0])
	if err := windows.GetFileVersionInfo(path, 0, size, block); err != nil {
		return info, fmt.Errorf("version resource: %w", err)
	}
	var language *struct{ id, codepage uint16 }
	var n uint32
	if err := windows.VerQueryValue(block, `\VarFileInfo\Translation`, unsafe.Pointer(&language), &n); err != nil || n < 4 {
		return info, errors.New("version resource has no language")
	}
	value := func(name string) string {
		var s *uint16
		var length uint32
		key := fmt.Sprintf(`\StringFileInfo\%04x%04x\%s`, language.id, language.codepage, name)
		if windows.VerQueryValue(block, key, unsafe.Pointer(&s), &length) != nil || length == 0 {
			return ""
		}
		return windows.UTF16PtrToString(s)
	}
	info.Product, info.Version = value("ProductName"), value("ProductVersion")
	info.Signed, info.Valid, info.Publisher, err = authenticode(path)
	return info, err
}

var (
	wintrust        = windows.NewLazySystemDLL("wintrust.dll")
	provDataOf      = wintrust.NewProc("WTHelperProvDataFromStateData")
	provSignerOf    = wintrust.NewProc("WTHelperGetProvSignerFromChain")
	provCertOf      = wintrust.NewProc("WTHelperGetProvCertFromChain")
	oidCommonName   = []byte("2.5.4.3\x00")
	oidOrganisation = []byte("2.5.4.10\x00")
)

// providerCert is the start of CRYPT_PROVIDER_CERT.
type providerCert struct {
	size uint32
	cert *windows.CertContext
}

// authenticode asks Windows about path's signature. Revocation isn't looked
// up online: the feed's signature is what says the download is Peli's.
func authenticode(path string) (signed, valid bool, publisher string, err error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return false, false, "", err
	}
	file := &windows.WinTrustFileInfo{Size: uint32(unsafe.Sizeof(windows.WinTrustFileInfo{})), FilePath: name}
	data := &windows.WinTrustData{
		Size:                            uint32(unsafe.Sizeof(windows.WinTrustData{})),
		UIChoice:                        windows.WTD_UI_NONE,
		RevocationChecks:                windows.WTD_REVOKE_NONE,
		UnionChoice:                     windows.WTD_CHOICE_FILE,
		FileOrCatalogOrBlobOrSgnrOrCert: unsafe.Pointer(file),
		StateAction:                     windows.WTD_STATEACTION_VERIFY,
		ProvFlags:                       windows.WTD_CACHE_ONLY_URL_RETRIEVAL,
	}
	verdict := windows.WinVerifyTrustEx(windows.InvalidHWND, &windows.WINTRUST_ACTION_GENERIC_VERIFY_V2, data)
	defer func() {
		data.StateAction = windows.WTD_STATEACTION_CLOSE
		_ = windows.WinVerifyTrustEx(windows.InvalidHWND, &windows.WINTRUST_ACTION_GENERIC_VERIFY_V2, data)
	}()
	if errors.Is(verdict, syscall.Errno(windows.TRUST_E_NOSIGNATURE)) {
		return false, false, "", nil
	}
	return true, verdict == nil, signer(data.StateData), nil
}

// signer is the subject's common name and organisation on the certificate
// that signed the file state describes, or "" when there's none to read.
func signer(state windows.Handle) string {
	data, _, _ := provDataOf.Call(uintptr(state))
	if data == 0 {
		return ""
	}
	sgnr, _, _ := provSignerOf.Call(data, 0, 0, 0)
	if sgnr == 0 {
		return ""
	}
	r, _, _ := provCertOf.Call(sgnr, 0)
	// Read through the variable, which vet accepts for memory Go doesn't own.
	leaf := *(**providerCert)(unsafe.Pointer(&r))
	if leaf == nil || leaf.cert == nil {
		return ""
	}
	attr := func(oid []byte) string {
		var out [256]uint16
		windows.CertGetNameString(leaf.cert, windows.CERT_NAME_ATTR_TYPE, 0, unsafe.Pointer(&oid[0]), &out[0], uint32(len(out)))
		return windows.UTF16ToString(out[:])
	}
	common, organisation := attr(oidCommonName), attr(oidOrganisation)
	if common == "" && organisation == "" {
		return ""
	}
	return common + "\n" + organisation
}
