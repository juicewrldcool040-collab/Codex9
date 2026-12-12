@echo off
title Building BetterDesktop.exe
cd /d "%~dp0"
where npm >nul 2>nul || (echo Node.js is not installed. Get it from https://nodejs.org then run this again. & start https://nodejs.org & pause & exit /b 1)
echo Installing dependencies...
call npm install || (echo npm install failed. & pause & exit /b 1)
if exist "node_modules\vigemclient" (echo Controller module: OK) else (echo Controller module could not be compiled - building WITHOUT controller support.& echo To enable it, install "Visual Studio Build Tools" with "Desktop development with C++" and run this again.)
echo Building the .exe...
call npx electron-builder --win nsis portable --publish never
if errorlevel 1 (
  echo First build failed, retrying without native module rebuild...
  call npx electron-builder --win nsis portable --publish never -c.npmRebuild=false || (echo Build failed. & pause & exit /b 1)
)
echo Copying the .exe files next to this .bat...
copy /Y "dist\*.exe" "%~dp0" >nul || (echo Could not copy the .exe files. They are in the "dist" folder. & pause & exit /b 1)
echo.
echo Done! Your .exe files are in this folder:
dir /b "%~dp0*.exe"
echo.
echo For controller support on the SHARED computer, install ViGEmBus: https://github.com/nefarius/ViGEmBus/releases
start "" "%~dp0"
pause
