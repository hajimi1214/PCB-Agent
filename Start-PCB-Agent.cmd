@echo off
setlocal

if "%~1"=="" if exist "%~dp0PCB-Agent.exe" (
    start "" "%~dp0PCB-Agent.exe"
    exit /b 0
)

if /i "%~1"=="offline" goto offline
if /i "%~1"=="kernel" goto kernel
if /i "%~1"=="analyze" goto portable_cli
if /i "%~1"=="inventory-csv" goto portable_cli
if /i "%~1"=="geometry-csv" goto portable_cli
if /i "%~1"=="pad-details-csv" goto portable_cli
if /i "%~1"=="net-inventory-csv" goto portable_cli
if /i "%~1"=="bom-cost" goto portable_cli
if /i "%~1"=="validate-ir" goto portable_cli
if /i "%~1"=="geometry" goto portable_cli
if /i "%~1"=="export-kicad-bundle" goto portable_cli
if /i "%~1"=="export-kicad-ir" goto portable_cli
if /i "%~1"=="capture-project" goto portable_cli
if /i "%~1"=="observe" goto portable_cli
if /i "%~1"=="extension-status" goto portable_cli

echo PCB-Agent preview
echo.
echo 1. Run offline examples (no EDA access)
echo 2. Start the local kernel window
echo 3. Exit
choice /c 123 /n /m "Select an option: "
if errorlevel 3 exit /b 0
if errorlevel 2 goto kernel
if errorlevel 1 goto offline
exit /b 0

:offline
powershell.exe -NoProfile -File "%~dp0tools\start-kernel.ps1" -OfflineDemo
set "result=%ERRORLEVEL%"
echo.
echo Press any key to close this window.
pause >nul
exit /b %result%

:kernel
powershell.exe -NoProfile -File "%~dp0tools\start-kernel.ps1"
if errorlevel 1 pause
exit /b %ERRORLEVEL%

:portable_cli
if not exist "%~dp0PCB-Agent-CLI\PCB-Agent-CLI.exe" (
    echo This command requires the Windows portable package with PCB-Agent-CLI.
    exit /b 2
)
"%~dp0PCB-Agent-CLI\PCB-Agent-CLI.exe" %*
exit /b %ERRORLEVEL%
