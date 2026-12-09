# Run from a source checkout after installing it into .venv.
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$python = Join-Path $repoRoot '.venv\Scripts\python.exe'
$pythonWindow = Join-Path $repoRoot '.venv\Scripts\pythonw.exe'
if (-not (Test-Path -LiteralPath $python) -or -not (Test-Path -LiteralPath $pythonWindow)) {
    throw '请先使用 Python 3.11+ 创建 .venv 并执行 .venv\Scripts\python -m pip install -e .'
}

Push-Location $repoRoot
try {
    & $python -c 'import pcb_agent.ipc.launcher, websockets'
    if ($LASTEXITCODE -ne 0) {
        throw '本地内核依赖未安装完整，请在仓库根目录运行 .venv\Scripts\python -m pip install -e . 后重试。'
    }
}
finally {
    Pop-Location
}

Start-Process -FilePath $pythonWindow -ArgumentList @('-m', 'pcb_agent.ipc.launcher') -WorkingDirectory $repoRoot
