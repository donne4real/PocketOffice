@echo off
setlocal enableextensions
REM ==========================================================================
REM  PocketOffice launcher (v2.0, 2026-12-22)
REM  Opens PocketOffice in Edge or Chrome. No admin rights needed.
REM
REM  Usage:   start.bat                 open PocketOffice
REM           start.bat "C:\path\f.docx" open that file in PocketOffice
REM
REM  With a file, the browser is started with --allow-file-access-from-files so
REM  the page may read the path it is given. A browser that is already running
REM  would take the request and drop that switch, so PocketOffice is given a
REM  browser profile of its own: that always starts a copy which has the
REM  switch, even while the everyday browser is open.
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

REM --- A browser profile of PocketOffice's own ------------------------------
REM  A browser that is already running takes the request and drops the switch
REM  that lets the page read the file. A profile of its own makes the browser
REM  start a separate copy, which has the switch, so the file opens even while
REM  the everyday browser is open. Documents PocketOffice keeps are stored in
REM  this profile.
set "PO_PROFILE=%LOCALAPPDATA%\PocketOffice\browser-profile"

REM --- The file to open, if one was passed --------------------------------
set "PO_FILE=%~1"
if not defined PO_FILE goto :nofile
if "%PO_FILE%"=="" goto :nofile

REM  Backslashes become forward slashes: the path goes into a web address.
set "PO_PATH=%PO_FILE:\=/%"

REM  A "#" would end the address there and the rest of the path would be lost,
REM  so such a file is refused, with the way that always works.
echo "%PO_PATH%" | findstr /c:"#" >nul
if not errorlevel 1 goto :hash

if not defined PO_BROWSER goto :nofile-open
set "PO_URL=file:///%~dp0index.html"
set "PO_URL=%PO_URL:\=/%"
start "" "%PO_BROWSER%" --user-data-dir="%PO_PROFILE%" --app="%PO_URL%?open=%PO_PATH%" --allow-file-access-from-files
goto :ok

:nofile
if not defined PO_BROWSER goto :assoc
start "" "%PO_BROWSER%" --user-data-dir="%PO_PROFILE%" "file:///%~dp0index.html"
goto :ok

:assoc
REM  3) Neither is installed: let Windows open index.html with whatever it
REM     uses for .html files
start "" "index.html" 2>nul
if %errorlevel%==0 goto :ok
goto :manual

:hash
echo [PocketOffice] This file's path contains a "#", which a web address cannot carry.
echo.
echo  Open PocketOffice and drag the file onto its window instead:
echo    %PO_FILE%
echo.
pause
exit /b 2

:nofile-open
REM  The default program for .html files cannot be given a file to open, so
REM  PocketOffice opens and the file is dragged onto it.
start "" "index.html" 2>nul
echo [PocketOffice] PocketOffice is open, but it could not be given the file.
echo  Drag the file onto the PocketOffice window:
echo    %PO_FILE%
exit /b 0

:manual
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
