Target amd64-unicode
RequestExecutionLevel user
SetCompressor /SOLID lzma

!include "MUI2.nsh"

!define APP_NAME "DSP408 Console"
!define INSTALL_ID "DSP408 Controller"
!define APP_EXE "DSP408-Controller.exe"
!define INSTALL_DIR "$LOCALAPPDATA\Programs\${INSTALL_ID}"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\DSP408 Controller"

Name "${APP_NAME}"
OutFile "${SETUP_PATH}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "German"

LangString CloseApp ${LANG_ENGLISH} "Close ${APP_NAME} before uninstalling it."
LangString CloseApp ${LANG_GERMAN} "Schließen Sie ${APP_NAME}, bevor Sie das Programm deinstallieren."

Function .onInit
  SetShellVarContext current
  StrCpy $INSTDIR "${INSTALL_DIR}"
FunctionEnd

Function un.onInit
  SetShellVarContext current
  StrCpy $INSTDIR "${INSTALL_DIR}"
FunctionEnd

Section "Install"
  SetOutPath "$INSTDIR"
  File /r "${APP_DIR}/*"

  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortCut "$SMPROGRAMS\${INSTALL_ID}.lnk" "$INSTDIR\${APP_EXE}"

  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetOutPath "$TEMP"
  IfFileExists "$INSTDIR\${APP_EXE}" 0 remove_files
  ClearErrors
  Delete "$INSTDIR\${APP_EXE}"
  IfErrors 0 remove_files
  MessageBox MB_OK|MB_ICONSTOP "$(CloseApp)" /SD IDOK
  SetErrorLevel 1
  Abort

  remove_files:
  !include "${UNINSTALL_FILES}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\${INSTALL_ID}.lnk"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
SectionEnd
