@echo off
rem Lawdesk Pro launcher (Windows). Prefers the ZCode bundled runtime (Electron node, has WebSocket);
rem falls back to node on PATH (needs Node 22+). Log: %USERPROFILE%\.zcode\r-lawdesk\lawdesk-pro.log
setlocal EnableExtensions
set "HERE=%~dp0"
set "ZBIN="
if defined LAWDESK_ZCODE_PATH if exist "%LAWDESK_ZCODE_PATH%" set "ZBIN=%LAWDESK_ZCODE_PATH%"
if not defined ZBIN if exist "%LOCALAPPDATA%\Programs\ZCode\ZCode.exe" set "ZBIN=%LOCALAPPDATA%\Programs\ZCode\ZCode.exe"
if not defined ZBIN if exist "%ProgramFiles%\ZCode\ZCode.exe" set "ZBIN=%ProgramFiles%\ZCode\ZCode.exe"
if not defined ZBIN if exist "D:\Program Files\ZCode\ZCode.exe" set "ZBIN=D:\Program Files\ZCode\ZCode.exe"
if defined ZBIN goto :zrun
where node >nul 2>nul || (echo [lawdesk-pro] ZCode.exe and node not found. Set LAWDESK_ZCODE_PATH. & exit /b 1)
node "%HERE%cli.mjs" %*
exit /b %ERRORLEVEL%
:zrun
set "ELECTRON_RUN_AS_NODE=1"
"%ZBIN%" "%HERE%cli.mjs" --zcode-path "%ZBIN%" %*
exit /b %ERRORLEVEL%
