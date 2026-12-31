@echo off
setlocal
title FlightFix score
cd /d "%~dp0"
if not exist "scripts\score.mjs" goto zipped

set "NODE=node"
node -e "process.exit(parseInt(process.versions.node)>=20?0:1)" >nul 2>nul
if not errorlevel 1 goto run

rem No Node 20 or newer here: use a private copy from nodejs.org. Nothing is installed on the computer.
set "SYS=%SystemRoot%\System32"
set "DIR=%LOCALAPPDATA%\flightfix-node"
set "NAME=node-v24.24.0-win-x64"
set "NODE=%DIR%\%NAME%\node.exe"
if exist "%NODE%" goto run
echo Getting Node from nodejs.org. This happens once.
if not exist "%DIR%" mkdir "%DIR%"
"%SYS%\curl.exe" -fL --progress-bar -o "%DIR%\node.zip" "https://nodejs.org/dist/v24.24.0/%NAME%.zip"
if errorlevel 1 goto failed
"%SYS%\certutil.exe" -hashfile "%DIR%\node.zip" SHA256 | "%SYS%\findstr.exe" /i "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc" >nul
if errorlevel 1 goto failed
"%SYS%\tar.exe" -xf "%DIR%\node.zip" -C "%DIR%"
if errorlevel 1 goto failed

:run
"%NODE%" scripts\score.mjs %*
goto end

:zipped
echo Unzip the folder first: right-click the zip, choose Extract All, then open START-SCORE in the new folder.
goto end

:failed
echo Node could not be downloaded. Install it from https://nodejs.org and open START-SCORE again.

:end
echo.
pause
