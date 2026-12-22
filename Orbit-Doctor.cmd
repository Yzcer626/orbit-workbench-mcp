@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0"
if not exist "node_modules\@modelcontextprotocol\sdk\package.json" (
 echo Run npm ci --ignore-scripts first.
) else if "%~1"=="" (
 node src\cli.mjs doctor
) else (
 node src\cli.mjs doctor "%~f1"
)
pause
