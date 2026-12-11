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
    echo Node.js не найден. Инструкция: docs\LOCAL_SETUP_WINDOWS.md.
    exit /b 1
  )
)
"%QALA_NODE%" "%~dp0scripts\local-archive.mjs" validate %*
set "QALA_EXIT_CODE=%ERRORLEVEL%"
if "%~1"=="" pause
exit /b %QALA_EXIT_CODE%
