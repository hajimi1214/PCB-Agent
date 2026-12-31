param(
    [switch]$OfflineDemo
)

# First run creates a repository-local virtual environment; no global packages are installed.
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$venv = Join-Path $repoRoot '.venv'
$python = Join-Path $repoRoot '.venv\Scripts\python.exe'
$pythonWindow = Join-Path $repoRoot '.venv\Scripts\pythonw.exe'

if (-not (Test-Path -LiteralPath $python)) {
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
    $versionCheck = & $bootstrap.Source @bootstrapArgs -c 'import sys; print(sys.version_info[:3]); raise SystemExit(sys.version_info < (3, 11))' 2>&1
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
if (-not $OfflineDemo -and -not (Test-Path -LiteralPath $pythonWindow)) {
    throw '当前 Python 安装没有 pythonw.exe，无法启动内核窗口。请安装包含 Tk 的 Python 3.11+ 后重建 .venv。'
}

Push-Location $repoRoot
try {
    & $python -c 'import sys; print(sys.version_info[:3]); raise SystemExit(sys.version_info < (3, 11))' | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw '仓库 .venv 使用的 Python 版本低于 3.11；请更新虚拟环境后重试。'
    }
    if ($OfflineDemo) {
        & $python -c 'import pcb_agent.__main__, websockets'
    } else {
        & $python -c 'import pcb_agent.ipc.launcher, tkinter, websockets'
    }
    if ($LASTEXITCODE -ne 0) {
        throw '仓库 .venv 的 PCB-Agent、websockets 或所需 GUI 依赖不可用；请在仓库根目录运行 .venv\Scripts\python.exe -m pip install -e . 后重试。'
    }
}
finally {
    Pop-Location
}

if ($OfflineDemo) {
    $cli = Join-Path $repoRoot '.venv\Scripts\pcb-agent.exe'
    if (-not (Test-Path -LiteralPath $cli)) {
        throw '找不到 pcb-agent.exe；请在仓库根目录重新运行 .venv\Scripts\python.exe -m pip install -e .。'
    }
    $runId = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
    $receiptDir = Join-Path $repoRoot "local\demo-runs\$runId"
    New-Item -ItemType Directory -Path $receiptDir -Force | Out-Null
    $receiptPrefix = "local/demo-runs/$runId"
    $steps = @(
        @{ Label = 'PCB declaration comparison'; Args = @('compare', '--input', 'examples/valid-duplicate-pads.json', '--receipt', "$receiptPrefix/declaration.json") },
        @{ Label = 'PCB-IR validation'; Args = @('validate-ir', '--input', 'examples/pcb-ir-valid.json', '--receipt', "$receiptPrefix/pcb-ir.json") },
        @{ Label = 'Deterministic geometry'; Args = @('geometry', '--input', 'examples/geometry-touching.json', '--receipt', "$receiptPrefix/geometry.json") },
        @{ Label = 'Polygon area with hole'; Args = @('geometry', '--input', 'examples/geometry-area.json', '--receipt', "$receiptPrefix/geometry-area.json") },
        @{ Label = 'Point-to-point distance'; Args = @('geometry', '--input', 'examples/geometry-point-distance.json', '--receipt', "$receiptPrefix/geometry-point-distance.json") }
    )
    Write-Host 'PCB-Agent offline examples (EDA access: none; design writes: none)'
    foreach ($step in $steps) {
        Write-Host "`n=== $($step.Label) ==="
        $arguments = $step.Args
        & $cli @arguments
        if ($LASTEXITCODE -ne 0) {
            throw "$($step.Label) failed with exit code $LASTEXITCODE; receipts are in $receiptDir."
        }
    }
    Write-Host "`nAll examples passed. Receipts: $receiptDir"
    return
}

$launcher = Start-Process -FilePath $pythonWindow -ArgumentList @('-m', 'pcb_agent.ipc.launcher') `
    -WorkingDirectory $repoRoot -WindowStyle Normal -PassThru
$windowDeadline = [DateTime]::UtcNow.AddSeconds(10)
$windowReady = $false
while ([DateTime]::UtcNow -lt $windowDeadline) {
    $launcher.Refresh()
    if ($launcher.HasExited) {
        throw '本地内核启动器进程在显示窗口前退出；IPC 服务未启动。请在交互式 Windows 桌面重试。'
    }
    if ($launcher.MainWindowHandle -ne [IntPtr]::Zero) {
        $windowReady = $true
        break
    }
    Start-Sleep -Milliseconds 100
}
if (-not $windowReady) {
    $launcher.Refresh()
    if (-not $launcher.HasExited -and $launcher.MainWindowHandle -eq [IntPtr]::Zero) {
        Stop-Process -Id $launcher.Id -ErrorAction SilentlyContinue
    }
    throw '本地内核启动器未在当前桌面显示窗口；IPC 服务未启动。请在交互式 Windows 桌面运行 Start-PCB-Agent.cmd kernel。'
}
Write-Host '内核启动器窗口已打开；请在窗口中填写精确 EDA Origin，再点击“启动只读内核”。'
