; electron-builder's installer and uninstaller use PowerShell to see whether the app is open. That
; first looks through every PowerShell module on the computer, which took minutes on one with many.
; Only Windows' own are needed. The rest of this is what electron-builder does without this file,
; which it includes by itself.
!include "getProcessInfo.nsh"
Var pid
!macro customCheckAppRunning
  System::Call 'kernel32::SetEnvironmentVariable(t "PSModulePath", t "$SYSDIR\WindowsPowerShell\v1.0\Modules")'
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
!macroend
