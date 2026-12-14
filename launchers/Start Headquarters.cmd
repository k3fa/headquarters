@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "ERRORLEVEL="
cd /d "%~dp0" || goto missing
for %%I in ("%CD%") do if /i "%%~nxI"=="launchers" if exist "..\companion\check-install.cjs" cd ..
if not exist ".\companion\check-install.cjs" goto missing
if not exist ".\runtime\node.exe" goto portable
set "HQ_NODE=.\runtime\node.exe"
"%HQ_NODE%" ".\companion\check-install.cjs" 2>nul
if "%ERRORLEVEL%"=="0" goto start
if "%ERRORLEVEL%"=="66" goto finish

:portable
for %%I in (node.exe) do set "HQ_NODE=%%~$PATH:I"
if defined HQ_NODE goto check
if exist ".\runtime\" goto runtime
echo Headquarters needs Node.js 22.18.0 or later. Install it from https://nodejs.org/ and run this launcher again.
goto failure

:runtime
echo The bundled Node.js runtime couldn't start. Download the Headquarters package for your operating system and processor, extract it fully, and try again.
goto failure

:missing
echo Headquarters files are missing. Extract the entire archive, then run the launcher from the extracted folder.
:failure
pause
exit /b 1

:check
"%HQ_NODE%" ".\companion\check-install.cjs"
if not "%ERRORLEVEL%"=="0" goto finish
:start
"%HQ_NODE%" ".\companion\server.mjs" --open
:finish
set "HQ_STATUS=%ERRORLEVEL%"
if not "%HQ_STATUS%"=="0" pause
exit /b %HQ_STATUS%
