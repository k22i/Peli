Unicode true

; Peli's Windows installer (#77, ADR-0073): per user, no UAC. Run
; `wails3 task windows:package`, which stages the files and passes:
;   INFO_PRODUCTVERSION, VERSION_NUMERIC, OUTFILE, FILES_NSH,
;   ARG_WAILS_AMD64_BINARY (for wails_tools.nsh), and PELI_SIGN when signing.
;
; `setup.exe /S` installs silently. Updates run it with /S /UPDATE /D=<folder>.

SetCompressor /SOLID lzma

!define WAILS_INSTALL_SCOPE "user"
!define REQUEST_EXECUTION_LEVEL "user"
!include "wails_tools.nsh"
!include "${FILES_NSH}"
!include "MUI.nsh"
!include "FileFunc.nsh"

VIProductVersion "${VERSION_NUMERIC}"
VIFileVersion    "${VERSION_NUMERIC}"
; ProductName and ProductVersion are what an installed copy checks before it
; runs a downloaded installer (internal/updates).
VIAddVersionKey "CompanyName"     "${INFO_COMPANYNAME}"
VIAddVersionKey "FileDescription" "${INFO_PRODUCTNAME} Installer"
VIAddVersionKey "ProductVersion"  "${INFO_PRODUCTVERSION}"
VIAddVersionKey "FileVersion"     "${INFO_PRODUCTVERSION}"
VIAddVersionKey "LegalCopyright"  "${INFO_COPYRIGHT}"
VIAddVersionKey "ProductName"     "${INFO_PRODUCTNAME}"

!ifdef PELI_SIGN
  !uninstfinalize 'wails3 tool sign --input "%1" $%PELI_SIGN_ARGS%' = 0
!endif

ManifestDPIAware true

!define MUI_ICON "..\icon.ico"
!define MUI_UNICON "..\icon.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${PRODUCT_EXECUTABLE}"

!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE OwnFolder
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Name "${INFO_PRODUCTNAME}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\${INFO_PRODUCTNAME}"
InstallDirRegKey HKCU "${UNINST_KEY}" "InstallLocation"

Var Update

; A running peli.exe can't be opened for writing. Waits half a minute for it
; to close, then asks; silently, it gives up with exit code 2.
!macro WaitForPeli un
Function ${un}WaitForPeli
  again:
  StrCpy $1 0
  loop:
    IfFileExists "$INSTDIR\${PRODUCT_EXECUTABLE}" 0 done
    ClearErrors
    FileOpen $0 "$INSTDIR\${PRODUCT_EXECUTABLE}" a
    IfErrors 0 closed
    IfSilent 0 ask
    IntOp $1 $1 + 1
    IntCmp $1 60 give_up 0 give_up
    Sleep 500
    Goto loop
  ask:
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Close ${INFO_PRODUCTNAME} to continue." IDRETRY again
  give_up:
    SetErrorLevel 2
    Abort
  closed:
    FileClose $0
  done:
FunctionEnd
!macroend
!insertmacro WaitForPeli ""
!insertmacro WaitForPeli "un."

Function .onInit
  !insertmacro wails.checkArchitecture
  StrCpy $Update 0
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/UPDATE" $1
  IfErrors +3
    StrCpy $Update 1
    ; Here rather than in the section: giving up mustn't start a second Peli.
    Call WaitForPeli
FunctionEnd

; A folder picked by hand may hold other things: Peli gets one of its own in
; it, unless it's Peli's already.
Function OwnFolder
  IfFileExists "$INSTDIR\${PRODUCT_EXECUTABLE}" done
  ${GetFileName} "$INSTDIR" $0
  StrCmp $0 "${INFO_PRODUCTNAME}" done
  FindFirst $0 $1 "$INSTDIR\*.*"
  next:
    StrCmp $1 "" empty
    StrCmp $1 "." skip
    StrCmp $1 ".." skip
    FindClose $0
    StrCpy $INSTDIR "$INSTDIR\${INFO_PRODUCTNAME}"
    Goto done
  skip:
    FindNext $0 $1
    Goto next
  empty:
    FindClose $0
  done:
FunctionEnd

; A failed update leaves what it could: open Peli again rather than nothing.
Function .onInstFailed
  StrCmp $Update 1 0 +2
    Exec '"$INSTDIR\${PRODUCT_EXECUTABLE}"'
FunctionEnd

Section
  !insertmacro wails.setShellContext
  Call WaitForPeli
  !insertmacro wails.webview2runtime

  ; The last version's licences, some of which this one may not have.
  IfFileExists "$INSTDIR\${PRODUCT_EXECUTABLE}" 0 +2
    RMDir /r "$INSTDIR\licences"

  !insertmacro peli.installFiles
  !insertmacro wails.writeUninstaller
  SetRegView 64
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"

  ; peli:// links (ADR-0070). Peli gets the link as its only argument.
  WriteRegStr HKCU "Software\Classes\peli" "" "URL:${INFO_PRODUCTNAME}"
  WriteRegStr HKCU "Software\Classes\peli" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\peli\DefaultIcon" "" "$INSTDIR\${PRODUCT_EXECUTABLE},0"
  WriteRegStr HKCU "Software\Classes\peli\shell\open\command" "" '"$INSTDIR\${PRODUCT_EXECUTABLE}" "%1"'

  ; An update leaves a shortcut the user removed removed.
  StrCmp $Update 1 +2
    CreateShortcut "$SMPROGRAMS\${INFO_PRODUCTNAME}.lnk" "$INSTDIR\${PRODUCT_EXECUTABLE}"

  StrCmp $Update 1 0 +2
    Exec '"$INSTDIR\${PRODUCT_EXECUTABLE}"'
SectionEnd

Function un.onInit
  !insertmacro wails.setShellContext
  Call un.WaitForPeli
FunctionEnd

; Removes the files this installer put there and nothing else: never
; `RMDir /r $INSTDIR`, which the user may have pointed at a folder of theirs.
Section "uninstall"
  !insertmacro peli.removeFiles

  ; Downloaded updates (internal/updates).
  FindFirst $0 $1 "$INSTDIR\wails-update-*"
  next:
    StrCmp $1 "" swept
    RMDir /r "$INSTDIR\$1"
    FindNext $0 $1
    Goto next
  swept:
  FindClose $0

  Delete "$SMPROGRAMS\${INFO_PRODUCTNAME}.lnk"

  ; Only while the link still opens this copy.
  ReadRegStr $0 HKCU "Software\Classes\peli\shell\open\command" ""
  StrCmp $0 '"$INSTDIR\${PRODUCT_EXECUTABLE}" "%1"' 0 +2
    DeleteRegKey HKCU "Software\Classes\peli"

  ; Kept unless the user says otherwise; a silent uninstall keeps it.
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete your Peli data (library, history, downloads and settings)?" /SD IDNO IDNO keep
    RMDir /r "$LOCALAPPDATA\${INFO_PRODUCTNAME}" ; the database, downloads, logs and caches
    RMDir /r "$APPDATA\${PRODUCT_EXECUTABLE}"    ; WebView2's data
  keep:

  !insertmacro wails.deleteUninstaller
  RMDir $INSTDIR
SectionEnd
