param([string]$NotesFile, [string]$PackagePath)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
try {
    if ([string]::IsNullOrWhiteSpace($NotesFile) -eq [string]::IsNullOrWhiteSpace($PackagePath)) {
        throw 'Specify either NotesFile or PackagePath.'
    }
    $pendingApkPublication = Join-Path (Split-Path $PSScriptRoot -Parent) 'dist/apk/.chipmunks-publication-apk/journal.json'
    if ([IO.File]::Exists($pendingApkPublication)) {
        Write-Host 'Publication failed: 上次 APK 交付尚未完成。请先运行 APK 构建以恢复交付状态。'
        exit 1
    }
    . (Join-Path $PSScriptRoot 'managed-signing.ps1')
    if ([IO.File]::Exists((Get-ManagedOtaPublishTokenPath) + '.restore.json')) {
        Write-Host 'Publication failed: 构建配置恢复尚未完成。请打开构建工具设置完成恢复后再发布。'
        exit 1
    }
    $env:WAREHOUSE_OTA_TOKEN = Get-ManagedOtaPublishToken
    $env:PYTHONIOENCODING = 'utf-8'
    if (-not [string]::IsNullOrWhiteSpace($PackagePath)) {
        python -u (Join-Path $PSScriptRoot 'publish-ota.py') --package-file $PackagePath
    } else {
        python -u (Join-Path $PSScriptRoot 'publish-ota.py') --notes-file $NotesFile
    }
    exit $LASTEXITCODE
} catch { Write-Host 'Publication failed: 发布环境或凭证不可用，请在设置中核对发布连接，并检查本机 Python 环境。'; exit 1 }
finally { Remove-Item Env:WAREHOUSE_OTA_TOKEN -ErrorAction SilentlyContinue }
