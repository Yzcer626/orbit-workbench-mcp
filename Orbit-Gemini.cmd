@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0"
if not exist "node_modules\@modelcontextprotocol\sdk\package.json" (
  echo First run: install Node.js 22.18+ and run npm ci --ignore-scripts in this folder.
  pause
  exit /b 1
)
if "%~1"=="" (
  node src\cli.mjs launch
) else (
  node src\cli.mjs launch "%~f1"
)
if errorlevel 1 pause
