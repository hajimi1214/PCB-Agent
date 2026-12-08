# Run from a source checkout after installing it into .venv.
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$pythonWindow = Join-Path $repoRoot '.venv\Scripts\pythonw.exe'
if (-not (Test-Path -LiteralPath $pythonWindow)) {
    throw '请先使用 Python 3.11+ 创建 .venv 并执行 .venv\Scripts\python -m pip install -e .'
}
Start-Process -FilePath $pythonWindow -ArgumentList @('-m', 'pcb_agent.ipc.launcher') -WorkingDirectory $repoRoot -WindowStyle Hidden
