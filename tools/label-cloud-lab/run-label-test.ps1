[CmdletBinding()]
param([string]$ImagePath)

$ErrorActionPreference = 'Stop'
try {
    if (-not $ImagePath) {
        Add-Type -AssemblyName System.Windows.Forms
        $dialog = New-Object System.Windows.Forms.OpenFileDialog
        try {
            $dialog.Title = '选择要上传到阿里云进行识别的标签照片'
            $dialog.Filter = '标签图片|*.jpg;*.jpeg;*.png;*.webp;*.bmp'
            $dialog.Multiselect = $false
            if ($dialog.ShowDialog() -ne [Windows.Forms.DialogResult]::OK) { exit 0 }
            $ImagePath = $dialog.FileName
        } finally { $dialog.Dispose() }
    }
    $python = Get-Command python -ErrorAction Stop
    & $python.Source -X utf8 (Join-Path $PSScriptRoot 'cloud_label.py') $ImagePath
    if ($LASTEXITCODE -ne 0) { throw '测试未成功，请查看上方原因。' }
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
