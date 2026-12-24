@echo off
setlocal enableextensions
REM ==========================================================================
REM  Add "Open with PocketOffice" to the right-click menu of the document
REM  types PocketOffice can open, and to the Windows "Open with" list.
REM
REM  Per-user: everything is written under HKEY_CURRENT_USER, so no
REM  administrator rights are needed (the old version wrote to HKEY_CLASSES_ROOT
REM  and only covered .html files).
REM
REM  To remove it again, run uninstall-context-menu.bat.
REM  If you move the PocketOffice folder, run this again from the new place.
REM ==========================================================================

set "FOLDER=%~dp0"
if not exist "%FOLDER%start.bat" (
  echo [PocketOffice] start.bat was not found next to this script.
  echo                  Keep install-context-menu.bat in the PocketOffice folder.
  echo.
  pause
  exit /b 1
)

echo.
echo  Adding "Open with PocketOffice" for this user (no admin rights needed)...
echo.

REM  The "Open with" list takes an entry's name from the program in its command
REM  and cannot start a .bat by itself. Registering the launcher as an
REM  application is what fixes both: the list shows "Open with PocketOffice"
REM  and runs it through cmd.exe, which can start a .bat.
reg add "HKCU\Software\Classes\Applications\start.bat" /v FriendlyAppName /d "Open with PocketOffice" /f >nul
reg add "HKCU\Software\Classes\Applications\start.bat\shell\open\command" /ve /d "cmd.exe /c \"\"%FOLDER%start.bat\" \"%%1\"\"" /f >nul

for %%E in (docx xlsx xls csv pptx pdf md txt html htm) do (
  REM  1) A program id, so the type appears in the "Open with" list.
  reg add "HKCU\Software\Classes\PocketOffice.%%E" /ve /d "PocketOffice document (.%%E)" /f >nul
  reg add "HKCU\Software\Classes\PocketOffice.%%E\shell\open\command" /ve /d "\"%FOLDER%start.bat\" \"%%1\"" /f >nul
  REM  2) Offer it in "Open with" for this file type.
  reg add "HKCU\Software\Classes\.%%E\OpenWithProgids" /v "PocketOffice.%%E" /t REG_SZ /d "" /f >nul
  REM  3) A right-click entry of its own.
  reg add "HKCU\Software\Classes\SystemFileAssociations\.%%E\shell\PocketOffice" /ve /d "Open with PocketOffice" /f >nul
  reg add "HKCU\Software\Classes\SystemFileAssociations\.%%E\shell\PocketOffice\command" /ve /d "\"%FOLDER%start.bat\" \"%%1\"" /f >nul
  echo    .%%E
)

echo.
echo  Done. Right-click one of those files and choose "Open with PocketOffice".
echo.
echo  Note: the file opens in the browser PocketOffice starts for it. If that
echo  browser was already running, PocketOffice says it could not read the
echo  file - drag the file onto the PocketOffice window instead.
echo.
pause
