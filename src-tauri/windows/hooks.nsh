!macro NSIS_HOOK_POSTINSTALL
  ; Never silently override an existing default .pdf ProgID if another application owned it
  ReadRegStr $R0 SHCTX "Software\Classes\.pdf" "VelaPDF.pdf_backup"
  ${If} $R0 != ""
  ${AndIf} $R0 != "VelaPDF.pdf"
    WriteRegStr SHCTX "Software\Classes\.pdf" "" "$R0"
  ${EndIf}

  ; Register Vela PDF in Windows "Open with" menu for .pdf files
  WriteRegStr SHCTX "Software\Classes\.pdf\OpenWithProgids" "VelaPDF.pdf" ""
  WriteRegStr SHCTX "Software\Classes\.pdf" "Content Type" "application/pdf"

  ; Ensure ProgID open command quotes both executable and file path
  WriteRegStr SHCTX "Software\Classes\VelaPDF.pdf" "" "PDF Document"
  WriteRegStr SHCTX "Software\Classes\VelaPDF.pdf" "FriendlyTypeName" "PDF Document"
  WriteRegStr SHCTX "Software\Classes\VelaPDF.pdf\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\VelaPDF.pdf\shell\open" "" "Open with Vela PDF"
  WriteRegStr SHCTX "Software\Classes\VelaPDF.pdf\shell\open" "FriendlyAppName" "Vela PDF"
  WriteRegStr SHCTX "Software\Classes\VelaPDF.pdf\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""

  ; Register under Software\Classes\Applications for Open With & Explorer integration
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe" "FriendlyAppName" "Vela PDF"
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" ".pdf" ""
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""

  ; Register Capabilities & RegisteredApplications for Windows Default Apps settings
  WriteRegStr SHCTX "Software\velapdf\VelaPDF\Capabilities" "ApplicationName" "Vela PDF"
  WriteRegStr SHCTX "Software\velapdf\VelaPDF\Capabilities" "ApplicationDescription" "Vela PDF: Fast, Native Windows PDF Studio"
  WriteRegStr SHCTX "Software\velapdf\VelaPDF\Capabilities\FileAssociations" ".pdf" "VelaPDF.pdf"
  WriteRegStr SHCTX "Software\RegisteredApplications" "Vela PDF" "Software\velapdf\VelaPDF\Capabilities"

  !insertmacro UPDATEFILEASSOC
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegValue SHCTX "Software\Classes\.pdf\OpenWithProgids" "VelaPDF.pdf"
  DeleteRegKey SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe"
  DeleteRegKey SHCTX "Software\velapdf\VelaPDF\Capabilities"
  DeleteRegValue SHCTX "Software\RegisteredApplications" "Vela PDF"
!macroend
