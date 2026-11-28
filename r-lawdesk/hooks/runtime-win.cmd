@echo off
rem Windows launcher: runtime-win.cmd <script> [args...]
rem Find node (PATH, common dirs) else ZCode bundled runtime (ELECTRON_RUN_AS_NODE=1). Exit 0 if none.
setlocal EnableExtensions
if "%~1"=="" exit /b 0
set "NODE_BIN="
where node >nul 2>nul && set "NODE_BIN=node"
if not defined NODE_BIN if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_BIN=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_BIN if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_BIN=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if defined NODE_BIN goto :run
set "ZBIN="
rem install.ps1 装到自定义目录时会把 ZCode.exe 全路径写进用户级 LAWDESK_ZCODE_PATH；
rem 固定安装位找不到时会静默退出、钩子失效（2026-11-10 审计 R3），先读它
if defined LAWDESK_ZCODE_PATH if exist "%LAWDESK_ZCODE_PATH%" set "ZBIN=%LAWDESK_ZCODE_PATH%"
if not defined ZBIN if exist "%LOCALAPPDATA%\Programs\ZCode\ZCode.exe" set "ZBIN=%LOCALAPPDATA%\Programs\ZCode\ZCode.exe"
if not defined ZBIN if exist "%ProgramFiles%\ZCode\ZCode.exe" set "ZBIN=%ProgramFiles%\ZCode\ZCode.exe"
if not defined ZBIN if exist "D:\Program Files\ZCode\ZCode.exe" set "ZBIN=D:\Program Files\ZCode\ZCode.exe"
if not defined ZBIN exit /b 0
set "ELECTRON_RUN_AS_NODE=1"
"%ZBIN%" %*
exit /b %ERRORLEVEL%
:run
"%NODE_BIN%" %*
rem pass the exit code through: the draft guard uses 2 to block (running.mjs always exits 0)
exit /b %ERRORLEVEL%
