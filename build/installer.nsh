; electron-builder's installer uses PowerShell to see whether the app is open. That first looks through
; every PowerShell module on the computer, which took minutes on one with many. Only Windows' own are
; needed. (electron-builder includes this file by itself.)
!macro onlyOwnModules
  System::Call 'kernel32::SetEnvironmentVariable(t "PSModulePath", t "$SYSDIR\WindowsPowerShell\v1.0\Modules")'
!macroend
!macro customInit
  !insertmacro onlyOwnModules
!macroend
!macro customUnInit
  !insertmacro onlyOwnModules
!macroend
