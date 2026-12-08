; RRE Tally installer rules (electron-builder picks this file up as build/installer.nsh).
; 1. The program is only ever installed into a folder of its own: if the chosen folder already holds other things,
;    it goes into a sub-folder "RRE Tally" there.
; 2. Removing (or updating) deletes the program's own files by name, never the whole folder.
;    The standard electron-builder uninstaller does "RMDir /r $INSTDIR", which also destroys anything else kept there.
!include LogicLib.nsh

; silent installs (/S /D=folder) show no pages, so the rule is applied here for them
!macro customInit
  ${If} ${Silent}
    Call rreUseOwnFolder
  ${EndIf}
!macroend

; wizard installs: a page that shows nothing, run right after "Choose Install Location"
!macro customPageAfterChangeDir
  ; $INSTDIR is "foreign" when it has something in it and is not an installed RRE Tally
  Function rreUseOwnFolder
    Push $0
    Push $1
    check:
    IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" done
    FindFirst $0 $1 "$INSTDIR\*.*"
    next:
      StrCmp $1 "" empty
      StrCmp $1 "." skip
      StrCmp $1 ".." skip
      FindClose $0
      StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
      Goto check
    skip:
      FindNext $0 $1
      Goto next
    empty:
      FindClose $0
    done:
    Pop $1
    Pop $0
  FunctionEnd
  Function rreOwnFolderPage
    Call rreUseOwnFolder
    Abort
  FunctionEnd
  Page custom rreOwnFolderPage
!macroend

!macro customRemoveFiles
  SetOutPath $TEMP
  RMDir /r "$INSTDIR\locales"
  RMDir /r "$INSTDIR\resources"
  Delete "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  Delete "$INSTDIR\LICENSE.electron.txt"
  Delete "$INSTDIR\LICENSES.chromium.html"
  Delete "$INSTDIR\chrome_100_percent.pak"
  Delete "$INSTDIR\chrome_200_percent.pak"
  Delete "$INSTDIR\resources.pak"
  Delete "$INSTDIR\d3dcompiler_47.dll"
  Delete "$INSTDIR\dxcompiler.dll"
  Delete "$INSTDIR\electron_wer.dll"
  Delete "$INSTDIR\ffmpeg.dll"
  Delete "$INSTDIR\libEGL.dll"
  Delete "$INSTDIR\libGLESv2.dll"
  Delete "$INSTDIR\msvcp140.dll"
  Delete "$INSTDIR\msvcp140_1.dll"
  Delete "$INSTDIR\vcruntime140.dll"
  Delete "$INSTDIR\vcruntime140_1.dll"
  Delete "$INSTDIR\vk_swiftshader.dll"
  Delete "$INSTDIR\vulkan-1.dll"
  Delete "$INSTDIR\vk_swiftshader_icd.json"
  Delete "$INSTDIR\icudtl.dat"
  Delete "$INSTDIR\snapshot_blob.bin"
  Delete "$INSTDIR\v8_context_snapshot.bin"
  Delete "$INSTDIR\uninstallerIcon.ico"
  Delete "$INSTDIR\${UNINSTALL_FILENAME}"
  RMDir "$INSTDIR" ; only if nothing else is left in it
!macroend
