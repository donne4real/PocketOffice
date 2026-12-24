@echo off
setlocal enableextensions
REM ==========================================================================
REM  Remove everything install-context-menu.bat added, for this user.
REM  Nothing else is touched: other programs' "Open with" entries stay.
REM ==========================================================================

echo.
echo  Removing "Open with PocketOffice"...
echo.

for %%E in (docx xlsx xls csv pptx pdf md txt html htm) do (
  reg delete "HKCU\Software\Classes\SystemFileAssociations\.%%E\shell\PocketOffice" /f >nul 2>&1
  reg delete "HKCU\Software\Classes\.%%E\OpenWithProgids" /v "PocketOffice.%%E" /f >nul 2>&1
  reg delete "HKCU\Software\Classes\PocketOffice.%%E" /f >nul 2>&1
  echo    .%%E
)

reg delete "HKCU\Software\Classes\Applications\start.bat" /f >nul 2>&1

echo.
echo  Done.
echo.
pause
