Unicode true
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor /SOLID lzma
Name "Heya"
OutFile "HeyaSetup.exe"
InstallDir "$LOCALAPPDATA\Heya"

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "nsDialogs.nsh"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Heya"
!define MUI_ICON "Heya.ico"
!define MUI_UNICON "Heya.ico"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
UninstPage custom un.DataPage un.DataPageLeave
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

LangString InstallFailed ${LANG_ENGLISH} "Heya could not be installed. Close Heya and retry. Log: $LogPath"
LangString InstallFailed ${LANG_SIMPCHINESE} "安装 Heya 失败。请退出 Heya 后重试，日志：$LogPath"
LangString CloseDesktop ${LANG_ENGLISH} "Exit Heya from its tray icon, then click Retry to continue the installation."
LangString CloseDesktop ${LANG_SIMPCHINESE} "请从系统托盘退出 Heya，再点「重试」继续安装。"
LangString AutostartFailed ${LANG_ENGLISH} "Heya is installed. Open Heya and start the background service in its setup guide."
LangString AutostartFailed ${LANG_SIMPCHINESE} "Heya 已安装。请打开 Heya，在首次引导中启动后台。"
LangString DataTitle ${LANG_ENGLISH} "Heya data"
LangString DataTitle ${LANG_SIMPCHINESE} "Heya 数据"
LangString DataSubtitle ${LANG_ENGLISH} "Choose whether to keep your data and accounts."
LangString DataSubtitle ${LANG_SIMPCHINESE} "选择是否保留数据和账号。"
LangString DeleteData ${LANG_ENGLISH} "Also delete my data"
LangString DeleteData ${LANG_SIMPCHINESE} "同时删除我的数据"
LangString RemoveFailed ${LANG_ENGLISH} "Could not finish uninstalling Heya. Close Heya and retry. Log: $LogPath"
LangString RemoveFailed ${LANG_SIMPCHINESE} "未能完成卸载。请退出 Heya 后重试，日志：$LogPath"

LangString SetupAlreadyRunning ${LANG_ENGLISH} "Heya Setup is already running."
LangString SetupAlreadyRunning ${LANG_SIMPCHINESE} "Heya 安装程序已在运行。"

Var Stage
Var LogPath
Var Step
Var LogLine
Var HostOutput
Var HostStatus

; nsExec's stack output is bounded. The Host appends its full streams directly
; to the log, and nsExec still reports launch errors and the exit status.
!macro RunHost COMMAND
  nsExec::ExecToStack '${COMMAND}'
  Pop $HostStatus
  Pop $HostOutput
!macroend

; Write UTF-8 from a Unicode installer without a BOM on each append.
; Refuse a reparse point at either the log directory or the log file.
!macro LogFunction PREFIX
Function ${PREFIX}WriteLog
  DetailPrint "$LogLine"
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i .r0'
  IntOp $0 $0 & 0x410
  StrCmp $0 0x10 0 done
  System::Call 'kernel32::GetFileAttributesW(w "$LogPath") i .r0'
  ${If} $0 != -1
    IntOp $0 $0 & 0x410
    StrCmp $0 0 0 done
  ${EndIf}
  StrCpy $0 "$LogLine$\r$\n"
  System::Call 'kernel32::WideCharToMultiByte(i 65001, i 0, w r0, i -1, p 0, i 0, p 0, p 0) i .r1'
  ${If} $1 > 1
    System::Alloc $1
    Pop $2
    ${If} $2 != 0
      System::Call 'kernel32::WideCharToMultiByte(i 65001, i 0, w r0, i -1, p r2, i r1, p 0, p 0) i .r3'
      ${If} $3 == $1
        FileOpen $4 "$LogPath" a
        ${If} $4 != ""
          IntOp $1 $1 - 1
          System::Call 'kernel32::WriteFile(p r4, p r2, i r1, *i .r3, p 0) i .r0'
          FileClose $4
        ${EndIf}
      ${EndIf}
      System::Free $2
    ${EndIf}
  ${EndIf}
done:
FunctionEnd
!macroend
!insertmacro LogFunction ""
!insertmacro LogFunction "un."

!macro Begin PREFIX LABEL
  StrCpy $Step "${LABEL}"
  StrCpy $LogLine "BEGIN $Step"
  Call ${PREFIX}WriteLog
  ClearErrors
!macroend

!macro End PREFIX
  IfErrors failed
  StrCpy $LogLine "OK $Step"
  Call ${PREFIX}WriteLog
!macroend

!macro HostResult PREFIX
  StrCpy $LogLine "$Step exit=$HostStatus"
  Call ${PREFIX}WriteLog
  ${If} $HostOutput != ""
    StrCpy $LogLine "$HostOutput"
    Call ${PREFIX}WriteLog
  ${EndIf}
!macroend
Var DeleteDataCheck
Var DeleteDataFlag

; Keep install and uninstall from racing in the same desktop session.
!macro Init PREFIX
Function ${PREFIX}.onInit
  SetShellVarContext current
  SetRegView 64
  StrCpy $INSTDIR "$LOCALAPPDATA\Heya"
  ; The process keeps the mutex handle until exit.
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\HeyaSetup") p .r0 ?e'
  Pop $1
  ${If} $1 == 183
    MessageBox MB_OK|MB_ICONINFORMATION "$(SetupAlreadyRunning)" /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  ${If} $0 == 0
    SetErrorLevel 1
    Abort
  ${EndIf}
FunctionEnd
!macroend

!insertmacro Init ""
; NSIS names the uninstaller callback un.onInit, without a leading dot.
!insertmacro Init "un"

Section
  StrCpy $LogPath "$INSTDIR\install.log"
  StrCpy $Step "extract HeyaHost.exe"
  InitPluginsDir
  ClearErrors
  SetOutPath "$PLUGINSDIR"
  IfErrors failed
  File "HeyaHost.exe"
  IfErrors failed

  StrCpy $Step "setup-root"
  !insertmacro RunHost '"$PLUGINSDIR\HeyaHost.exe" setup-root --installer-log=install'
  ; setup-root creates and validates the parent directory of install.log.
  StrCpy $LogLine "--- Install: $INSTDIR ---"
  Call WriteLog
  StrCpy $LogLine "OK extract HeyaHost.exe"
  Call WriteLog
  !insertmacro HostResult ""
  StrCmp $HostStatus 0 0 failed

  !insertmacro Begin "" "GetTempFileName in $INSTDIR\versions"
  GetTempFileName $Stage "$INSTDIR\versions"
  !insertmacro End ""
  !insertmacro Begin "" "delete temporary file $Stage"
  Delete "$Stage"
  !insertmacro End ""
  !insertmacro Begin "" "create staging directory $Stage"
  SetOutPath "$Stage"
  !insertmacro End ""
  !insertmacro Begin "" "File /r payload into $Stage"
  File /r "payload/*"
  !insertmacro End ""

  ; Windows can refuse to rename a directory held as another process's CWD.
  !insertmacro Begin "" "leave staging directory $Stage"
  SetOutPath "$PLUGINSDIR"
  !insertmacro End ""
activate:
  !insertmacro Begin "" "setup-activate $Stage ${RELEASE_ID}"
  !insertmacro RunHost '"$PLUGINSDIR\HeyaHost.exe" setup-activate "$Stage" "${RELEASE_ID}" --installer-log=install'
  !insertmacro HostResult ""
  ${If} $HostStatus == 23
    MessageBox MB_RETRYCANCEL|MB_ICONINFORMATION "$(CloseDesktop)" /SD IDCANCEL IDRETRY activate
    Goto failed
  ${EndIf}
  StrCmp $HostStatus 0 0 failed

  !insertmacro Begin "" "set output directory $INSTDIR"
  SetOutPath "$INSTDIR"
  !insertmacro End ""
  IfFileExists "$Stage\*.*" 0 stageRemoved
  !insertmacro Begin "" "remove staging directory $Stage"
  RMDir /r "$Stage"
  !insertmacro End ""
stageRemoved:
  !insertmacro Begin "" "write $INSTDIR\Uninstall.exe"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  !insertmacro End ""
  !insertmacro Begin "" "create Start menu shortcut"
  CreateShortCut "$SMPROGRAMS\Heya.lnk" "$INSTDIR\HeyaHost.exe" "desktop" "$INSTDIR\HeyaHost.exe" 0
  !insertmacro End ""
  !insertmacro Begin "" "create desktop shortcut"
  CreateShortCut "$DESKTOP\Heya.lnk" "$INSTDIR\HeyaHost.exe" "desktop" "$INSTDIR\HeyaHost.exe" 0
  !insertmacro End ""
  !insertmacro Begin "" "write HKCU uninstall entry"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "Heya"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\HeyaHost.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  !insertmacro End ""

  !insertmacro Begin "" "install-service"
  !insertmacro RunHost '"$INSTDIR\HeyaHost.exe" install-service --installer-log=install'
  !insertmacro HostResult ""
  ${If} $HostStatus != 0
    DetailPrint "$(AutostartFailed)"
    IfSilent done
    Exec '"$INSTDIR\HeyaHost.exe" desktop autostart-deferred'
  ${Else}
    IfSilent done
    Exec '"$INSTDIR\HeyaHost.exe" desktop'
  ${EndIf}
  Goto done
failed:
  StrCpy $LogLine "FAILED $Step"
  Call WriteLog
  SetOutPath "$TEMP"
  ${If} $Stage != ""
    RMDir /r "$Stage"
  ${EndIf}
  MessageBox MB_OK|MB_ICONSTOP "$(InstallFailed)" /SD IDOK
  SetErrorLevel 1
  Abort
done:
SectionEnd

Function un.DataPage
  !insertmacro MUI_HEADER_TEXT "$(DataTitle)" "$(DataSubtitle)"
  nsDialogs::Create 1018
  Pop $0
  StrCmp $0 error 0 +2
  Abort
  ${NSD_CreateCheckbox} 0 0 100% 16u "$(DeleteData)"
  Pop $DeleteDataCheck
  ${If} $DeleteDataFlag == "delete-data"
    ${NSD_Check} $DeleteDataCheck
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function un.DataPageLeave
  ${NSD_GetState} $DeleteDataCheck $0
  StrCpy $DeleteDataFlag ""
  ${If} $0 == ${BST_CHECKED}
    StrCpy $DeleteDataFlag "delete-data"
  ${EndIf}
FunctionEnd

Section "Uninstall"
  StrCpy $LogPath "$INSTDIR\uninstall.log"
  StrCpy $LogLine "--- Uninstall: $INSTDIR ---"
  Call un.WriteLog
  !insertmacro Begin "un." "set output directory $TEMP"
  SetOutPath "$TEMP"
  !insertmacro End "un."
  !insertmacro Begin "un." "setup-remove"
  !insertmacro RunHost '"$INSTDIR\HeyaHost.exe" setup-remove $DeleteDataFlag --installer-log=uninstall'
  !insertmacro HostResult "un."
  StrCmp $HostStatus 0 0 failed
  !insertmacro Begin "un." "delete shortcuts and HeyaHost.exe"
  Delete "$SMPROGRAMS\Heya.lnk"
  Delete "$DESKTOP\Heya.lnk"
  Delete "$INSTDIR\HeyaHost.exe"
  !insertmacro End "un."
  !insertmacro Begin "un." "delete HKCU uninstall entry"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  !insertmacro End "un."
  !insertmacro Begin "un." "delete Uninstall.exe"
  Delete "$INSTDIR\Uninstall.exe"
  !insertmacro End "un."
  Goto done
failed:
  StrCpy $LogLine "FAILED $Step"
  Call un.WriteLog
  MessageBox MB_OK|MB_ICONSTOP "$(RemoveFailed)" /SD IDOK
  SetErrorLevel 1
  Abort
done:
SectionEnd
