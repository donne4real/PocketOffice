@echo off
setlocal enableextensions
REM ==========================================================================
REM  PocketOffice launcher (v1.0, 2026-07-28)
REM  Opens PocketOffice in Edge or Chrome. No admin rights needed.
REM ==========================================================================

cd /d "%~dp0"

REM --- Find the index.html next to this script ----------------------------
if not exist "index.html" (
  echo [PocketOffice] ERROR: index.html not found next to start.bat
  echo                  Make sure you copied the WHOLE PocketOffice folder.
  echo.
  pause
  exit /b 1
)

REM --- Pick a browser: Edge, then Chrome, then whatever opens .html files --
REM  1) Microsoft Edge first (it ships with Windows 10 and 11). Edge and
REM     Chrome come before the file association on purpose: on a locked-down
REM     PC opening a .html file can be blocked or handed to an editor, and
REM     "start" reports success either way. (The association used to be tried
REM     first, so the rest of this never ran.)
set "PO_BROWSER="
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "PO_BROWSER=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not defined PO_BROWSER if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "PO_BROWSER=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"

REM  2) Google Chrome
if not defined PO_BROWSER if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "PO_BROWSER=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined PO_BROWSER if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "PO_BROWSER=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined PO_BROWSER if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "PO_BROWSER=%LocalAppData%\Google\Chrome\Application\chrome.exe"

if defined PO_BROWSER (
  start "" "%PO_BROWSER%" "file:///%~dp0index.html"
  goto :ok
)

REM  3) Neither is installed: let Windows open index.html with whatever it
REM     uses for .html files
start "" "index.html" 2>nul
if %errorlevel%==0 goto :ok

REM  4) Last resort: tell the user how to open it manually
echo [PocketOffice] Could not find Microsoft Edge or Google Chrome.
echo.
echo  To run PocketOffice manually:
echo    1. Open Microsoft Edge or Google Chrome yourself.
echo    2. Drag this file onto the browser window:
echo       %~dp0index.html
echo    3. Or paste this address into the browser's address bar:
echo       file:///%~dp0index.html
echo.
pause
exit /b 1

:ok
REM Silent success — window closes itself.
endlocal
exit /b 0
