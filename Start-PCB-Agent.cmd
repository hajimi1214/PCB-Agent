@echo off
setlocal

if "%~1"=="" if exist "%~dp0PCB-Agent.exe" (
    start "" "%~dp0PCB-Agent.exe"
    exit /b 0
)

if /i "%~1"=="offline" goto offline
if /i "%~1"=="kernel" goto kernel
if /i "%~1"=="dev" goto extension_dev
if /i "%~1"=="analyze" goto portable_cli
if /i "%~1"=="inventory-csv" goto portable_cli
if /i "%~1"=="geometry-csv" goto portable_cli
if /i "%~1"=="pad-details-csv" goto portable_cli
if /i "%~1"=="net-inventory-csv" goto portable_cli
if /i "%~1"=="bom-cost" goto portable_cli
if /i "%~1"=="manufacturing-cost" goto portable_cli
if /i "%~1"=="placement-plan" goto portable_cli
if /i "%~1"=="placement-candidates" goto portable_cli
if /i "%~1"=="routing-plan" goto portable_cli
if /i "%~1"=="routing-candidates" goto portable_cli
if /i "%~1"=="routing-ir-plan" goto portable_cli
if /i "%~1"=="routing-ir-retry" goto portable_cli
if /i "%~1"=="autodesign" goto portable_cli
if /i "%~1"=="autodesign-ir" goto portable_cli
if /i "%~1"=="validate-ir" goto portable_cli
if /i "%~1"=="geometry" goto portable_cli
if /i "%~1"=="export-kicad-bundle" goto portable_cli
if /i "%~1"=="demo-kicad-bundle" goto portable_cli
if /i "%~1"=="export-kicad-ir" goto portable_cli
if /i "%~1"=="capture-project" goto portable_cli
if /i "%~1"=="observe" goto portable_cli
if /i "%~1"=="extension-status" goto portable_cli
if /i "%~1"=="open-panel" goto portable_cli
if /i "%~1"=="panel-check" goto portable_cli
if /i "%~1"=="host-check" goto portable_cli
if not "%~1"=="" (
    echo Unsupported command. Use offline, kernel, or a supported PCB-Agent analysis command.
    exit /b 2
)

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
if exist "%~dp0PCB-Agent.exe" goto portable_gui
powershell.exe -NoProfile -File "%~dp0tools\start-kernel.ps1" -OfflineDemo
set "result=%ERRORLEVEL%"
echo.
echo Press any key to close this window.
pause >nul
exit /b %result%

:kernel
if exist "%~dp0PCB-Agent.exe" goto portable_gui
powershell.exe -NoProfile -File "%~dp0tools\start-kernel.ps1"
if errorlevel 1 pause
exit /b %ERRORLEVEL%

:extension_dev
if not exist "%~dp0extension\package.json" (
    echo Development hot reload requires the PCB-Agent source checkout.
    echo The extracted preview package does not include the extension toolchain.
    exit /b 2
)
where npm >nul 2>&1
if errorlevel 1 (
    echo npm was not found. Install Node.js, then run this command again.
    exit /b 2
)
pushd "%~dp0extension"
npm run dev
set "result=%ERRORLEVEL%"
popd
exit /b %result%

:portable_gui
start "" "%~dp0PCB-Agent.exe"
exit /b %ERRORLEVEL%

:portable_cli
if exist "%~dp0PCB-Agent-CLI\PCB-Agent-CLI.exe" goto run_portable_cli
if not exist "%~dp0.venv\Scripts\python.exe" (
    echo Set up Python in the extracted source package directory first:
    echo   py -3 -m venv .venv
    echo   .venv\Scripts\python.exe -m pip install -e .
    exit /b 2
)
"%~dp0.venv\Scripts\python.exe" -m pcb_agent %*
exit /b %ERRORLEVEL%

:run_portable_cli
"%~dp0PCB-Agent-CLI\PCB-Agent-CLI.exe" %*
exit /b %ERRORLEVEL%
