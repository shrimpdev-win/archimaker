; ArchiMaker custom NSIS MUI2 visual & copy configuration
; Included by Tauri's NSIS template right before page definitions.

!define MUI_BGCOLOR "FFFFFF"
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP_STRETCH "FitControl"
!define MUI_HEADERIMAGE_UNBITMAP_STRETCH "FitControl"
!define MUI_WELCOMEFINISHPAGE_BITMAP_STRETCH "FitControl"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP_STRETCH "FitControl"
!define MUI_ABORTWARNING

; Welcome page copy (3-line title keeps clean visual hierarchy at HiDPI)
!define MUI_WELCOMEPAGE_TITLE_3LINES
!define MUI_WELCOMEPAGE_TITLE "$(archimakerWelcomeTitle)"
!define MUI_WELCOMEPAGE_TEXT "$(archimakerWelcomeText)"

; License page copy
!define MUI_LICENSEPAGE_TEXT_TOP "$(archimakerLicenseTop)"
!define MUI_LICENSEPAGE_TEXT_BOTTOM "$(archimakerLicenseBottom)"
!define MUI_LICENSEPAGE_BUTTON "$(archimakerLicenseAgree)"

; Install directory page copy
!define MUI_DIRECTORYPAGE_TEXT_TOP "$(archimakerDirectoryTop)"

; Finish page copy
!define MUI_FINISHPAGE_TITLE_3LINES
!define MUI_FINISHPAGE_TITLE "$(archimakerFinishTitle)"
!define MUI_FINISHPAGE_TEXT "$(archimakerFinishText)"
!define MUI_FINISHPAGE_RUN_TEXT "$(archimakerFinishRun)"
