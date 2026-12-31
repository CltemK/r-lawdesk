@echo off
rem Draft & Cross-Review guard launcher: only sessions with LAWDESK_DRAFT or LAWDESK_CROSS_REVIEW run node; others pass at once.
if not defined LAWDESK_DRAFT if not defined LAWDESK_CROSS_REVIEW exit /b 0
call "%~dp0runtime-win.cmd" %*
exit /b %ERRORLEVEL%
