@echo off
setlocal DisableDelayedExpansion
where.exe node.exe >nul 2>&1 || (
  echo Please install Node.js 22.18+ with npm, then reopen this file.
  pause
  exit /b 1
)
node.exe "%~dp0scripts\bootstrap.mjs" antigravity %*
if errorlevel 1 (
  pause
  exit /b 1
)
