# First run creates a repository-local virtual environment; no global packages are installed.
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$venv = Join-Path $repoRoot '.venv'
$python = Join-Path $repoRoot '.venv\Scripts\python.exe'
$pythonWindow = Join-Path $repoRoot '.venv\Scripts\pythonw.exe'

if (-not (Test-Path -LiteralPath $python) -or -not (Test-Path -LiteralPath $pythonWindow)) {
    if (Test-Path -LiteralPath $venv) {
        throw '仓库 .venv 不完整；请先修复或移除该目录，再重试启动器。'
    }
    $bootstrap = Get-Command py -ErrorAction SilentlyContinue
    if ($bootstrap) {
        $bootstrapArgs = @('-3')
    } else {
        $bootstrap = Get-Command python -ErrorAction SilentlyContinue
        $bootstrapArgs = @()
    }
    if (-not $bootstrap) {
        throw '未找到 Python 3.11+。请安装 Python 3.11 或更新版本后重试。'
    }
    $versionCheck = & $bootstrap.Source @bootstrapArgs -c 'import sys; print("Python %d.%d.%d" % sys.version_info[:3]); raise SystemExit(0 if sys.version_info >= (3, 11) else 1)' 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "需要 Python 3.11+ 才能启动本地内核。$versionCheck"
    }
    & $bootstrap.Source @bootstrapArgs -m venv $venv
    if ($LASTEXITCODE -ne 0) {
        throw '无法在仓库创建 .venv；请确认 Python venv 组件可用并重试。'
    }
    & $python -m pip install -e $repoRoot
    if ($LASTEXITCODE -ne 0) {
        throw '本地依赖安装失败；请检查网络后运行 .venv\Scripts\python.exe -m pip install -e .'
    }
}

Push-Location $repoRoot
try {
    & $python -c 'import sys; print("Python %d.%d.%d" % sys.version_info[:3]); raise SystemExit(0 if sys.version_info >= (3, 11) else 1)' | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw '仓库 .venv 使用的 Python 版本低于 3.11；请更新虚拟环境后重试。'
    }
    & $python -c 'import importlib.metadata, pcb_agent.ipc.launcher, tkinter, websockets; importlib.metadata.version("pcb-agent")'
    if ($LASTEXITCODE -ne 0) {
        throw '仓库 .venv 的 PCB-Agent、websockets 或 Tk 依赖不可用；请在仓库根目录运行 .venv\Scripts\python.exe -m pip install -e . 后重试。'
    }
}
finally {
    Pop-Location
}

Start-Process -FilePath $pythonWindow -ArgumentList @('-m', 'pcb_agent.ipc.launcher') -WorkingDirectory $repoRoot
