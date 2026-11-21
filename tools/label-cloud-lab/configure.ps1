[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$BaseUrl,
    [string]$Model = 'qwen3.8-flash'
)

$ErrorActionPreference = 'Stop'
$endpoint = [Uri]$BaseUrl
if ($endpoint.Scheme -ne 'https' -or $endpoint.Port -ne 443 -or
    $endpoint.UserInfo -or $endpoint.Query -or $endpoint.Fragment -or
    ($endpoint.Host -ne 'dashscope.aliyuncs.com' -and
        $endpoint.Host -notmatch '^ws-[a-z0-9-]+\.cn-beijing\.maas\.aliyuncs\.com$') -or
    $endpoint.AbsolutePath.TrimEnd('/') -ne '/compatible-mode/v1') {
    throw '请填写北京地域官方 HTTPS OpenAI 兼容 Base URL。'
}
if ($Model -cnotmatch '^qwen[a-z0-9.-]{1,80}$') { throw '模型名称格式错误。' }

# DPAPI binds the encrypted credential to the current Windows user. The key is
# entered at runtime and is never included in the repository or console output.
Add-Type -AssemblyName System.Security
$secret = Read-Host '请输入百炼 API Key（输入不回显）' -AsSecureString
$secretPointer = [IntPtr]::Zero
$plainBytes = $null
try {
    $secretPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPointer)
    if ($plain -notmatch '^sk-[A-Za-z0-9._-]{10,}$') { throw 'API Key 格式不正确。' }
    $plainBytes = [Text.Encoding]::UTF8.GetBytes($plain)
    $protected = [Security.Cryptography.ProtectedData]::Protect(
        $plainBytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    $configDirectory = Join-Path $env:LOCALAPPDATA 'ChipmunksLabelLab'
    [IO.Directory]::CreateDirectory($configDirectory) | Out-Null
    $secretPath = Join-Path $configDirectory 'bailian-key.dpapi'
    [IO.File]::WriteAllBytes($secretPath, $protected)
    $config = [ordered]@{
        base_url = $BaseUrl.TrimEnd('/')
        model = $Model
        api_key_file = $secretPath
    }
    $configPath = Join-Path $configDirectory 'cloud-config.json'
    [IO.File]::WriteAllText($configPath, ($config | ConvertTo-Json),
        [Text.UTF8Encoding]::new($false))
    Write-Host '配置已保存到本机用户目录，密钥已使用 Windows DPAPI 加密。'
} finally {
    $plain = $null
    if ($plainBytes) { [Array]::Clear($plainBytes, 0, $plainBytes.Length) }
    if ($secretPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPointer)
    }
    $secret.Dispose()
}
