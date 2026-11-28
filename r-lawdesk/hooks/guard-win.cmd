@echo off
rem Draft guard launcher: only sessions started by the workbench draft (LAWDESK_DRAFT set) run node; others pass at once.
if not defined LAWDESK_DRAFT exit /b 0
call "%~dp0runtime-win.cmd" %*
exit /b %ERRORLEVEL%
