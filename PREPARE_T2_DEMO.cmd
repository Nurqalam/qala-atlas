@echo off
setlocal
cd /d "%~dp0"
set "QALA_NODE=%~dp0.sites-runtime\node\node.exe"
if not exist "%QALA_NODE%" set "QALA_NODE=%~dp0..\archive-v025\.sites-runtime\node\node.exe"
if not exist "%QALA_NODE%" (
  echo Node 24.22.3 is required. See docs/CASPIAN_DISTRICT.md
  exit /b 1
)
"%QALA_NODE%" scripts\prepare-t2-water-demo.mjs %*
exit /b %errorlevel%
