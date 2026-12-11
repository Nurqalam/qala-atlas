@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set "QALA_NODE=node"
if exist "%~dp0.sites-runtime\node\node.exe" (
  set "QALA_NODE=%~dp0.sites-runtime\node\node.exe"
) else (
  where node >nul 2>nul
  if errorlevel 1 (
    echo Node.js was not found. See docs\LOCAL_SETUP_WINDOWS.md.
    pause
    exit /b 1
  )
)
"%QALA_NODE%" "%~dp0scripts\local-project.mjs" start --open %*
set "QALA_EXIT_CODE=%ERRORLEVEL%"
if not "%QALA_EXIT_CODE%"=="0" pause
exit /b %QALA_EXIT_CODE%
