# Contract shared with SigningStore.cs. Never write passwords to disk or output.
function Get-ManagedSigningPath {
    param([Parameter(Mandatory=$true)][string]$RepositoryPath)
    $normalized = [IO.Path]::GetFullPath($RepositoryPath).TrimEnd('\').ToUpperInvariant()
    $hash = [Security.Cryptography.SHA256]::Create()
    try { $name = [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($normalized))).Replace('-', '') }
    finally { $hash.Dispose() }
    return Join-Path $env:LOCALAPPDATA ("ChipmunksBuildTools/signing/$name.dat")
}

function Get-ManagedOtaPublishTokenPath {
    return Join-Path $env:LOCALAPPDATA 'ChipmunksBuildTools/ota/publish-token.bin'
}

function Invoke-BuildConfigurationRead {
    param([Parameter(Mandatory=$true)][scriptblock]$Read)
    $tokenPath = [IO.Path]::GetFullPath((Get-ManagedOtaPublishTokenPath))
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $hash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($tokenPath.ToUpperInvariant()))).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
    $mutex = [Threading.Mutex]::new($false, "Global\Chipmunks.Build.Configuration.$hash")
    $held = $false
    try {
        try { $held = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $held = $true }
        if (-not $held) { throw '构建配置正在由另一个窗口处理，请稍后重试。' }
        if ([IO.File]::Exists($tokenPath + '.restore.json')) { throw '构建配置上次恢复尚未完成。请先打开构建工具设置，由设置恢复原配置或完成清理后重试。' }
        & $Read
    } finally {
        if ($held) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

function Get-ManagedOtaPublishToken {
    return Invoke-BuildConfigurationRead {
        Add-Type -AssemblyName System.Security
        $path = Get-ManagedOtaPublishTokenPath
        $file = [IO.FileInfo]::new($path)
        if (-not $file.Exists -or $file.Length -le 0 -or $file.Length -gt 65536) { throw '本机发布凭据缺失或损坏，请在设置中重新配置。' }
        $cipher = [IO.File]::ReadAllBytes($path)
        $plain = $null
        try {
            $plain = [Security.Cryptography.ProtectedData]::Unprotect($cipher, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
            $token = [Text.Encoding]::UTF8.GetString($plain)
            if ($token -cnotmatch '\A[A-Za-z0-9_-]{32,512}\z') { throw '本机发布凭据格式无效，请重新配置。' }
            return $token
        } finally {
            [Array]::Clear($cipher, 0, $cipher.Length)
            if ($plain) { [Array]::Clear($plain, 0, $plain.Length) }
        }
    }
}

function Get-VerifiedReleaseCertificate {
    param([string]$JavaPath, [byte[]]$KeyBytes, [string]$Alias, [string]$StorePassword, [string]$KeyPassword, [switch]$AllowJks)
    $source = Join-Path $PSScriptRoot 'apk-builder/VerifyReleaseKey.java'
    if (-not ([IO.File]::Exists($JavaPath) -and [IO.File]::Exists($source))) { throw '缺少 JDK 17 或发布签名校验组件，请准备 APK 构建环境并核对项目目录。' }
    if (-not $KeyBytes -or $KeyBytes.Length -gt 4MB -or $Alias.Length -gt 200 -or $StorePassword.Length -gt 1024 -or $KeyPassword.Length -gt 1024) { throw '缺少签名文件或签名参数超出范围。' }
    $packet = [IO.MemoryStream]::new($KeyBytes.Length + 9016)
    $writer = [IO.BinaryWriter]::new($packet, [Text.Encoding]::UTF8, $true)
    $process = $null
    try {
        foreach ($value in @($Alias, $StorePassword, $KeyPassword)) {
            $bytes = [Text.Encoding]::UTF8.GetBytes($value)
            try { $writer.Write([int]$bytes.Length); $writer.Write($bytes) }
            finally { [Array]::Clear($bytes, 0, $bytes.Length) }
        }
        $writer.Write([int]$KeyBytes.Length)
        $writer.Write($KeyBytes)
        $writer.Flush()
        $arguments = '-Xmx128m "' + $source + '"'
        if ($AllowJks) { $arguments += ' --allow-jks' }
        $start = [Diagnostics.ProcessStartInfo]::new($JavaPath, $arguments)
        $start.UseShellExecute = $false; $start.CreateNoWindow = $true
        $start.RedirectStandardInput = $true; $start.RedirectStandardOutput = $true; $start.RedirectStandardError = $true
        foreach ($name in @('JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS','CLASSPATH')) { $start.EnvironmentVariables.Remove($name) }
        $process = [Diagnostics.Process]::Start($start)
        $output = $process.StandardOutput.ReadToEndAsync()
        $errors = $process.StandardError.ReadToEndAsync()
        $inputStream = $process.StandardInput.BaseStream
        $send = $inputStream.WriteAsync($packet.GetBuffer(), 0, [int]$packet.Length)
        if (-not $send.Wait(30000)) { $process.Kill(); throw '发布签名校验超时，请检查 JDK 17 后重试。' }
        $inputStream.Dispose()
        if (-not $process.WaitForExit(30000)) { $process.Kill(); throw '发布签名校验超时，请检查 JDK 17 后重试。' }
        $fingerprint = $output.GetAwaiter().GetResult().Trim()
        $null = $errors.GetAwaiter().GetResult()
        if ($process.ExitCode -ne 0 -or $fingerprint -cnotmatch '\A[0-9a-f]{64}\z') { throw 'JDK 17 无法使用此发布密钥，请核对签名文件、实际密钥别名及密码。' }
        return $fingerprint
    } finally {
        if ($process) { $process.Dispose() }
        $buffer = $packet.GetBuffer()
        [Array]::Clear($buffer, 0, $buffer.Length)
        $writer.Dispose(); $packet.Dispose()
    }
}

function Get-ManagedSigning {
    param([Parameter(Mandatory=$true)][string]$RepositoryPath, [string]$JavaPath, [switch]$MetadataOnly)
    return Invoke-BuildConfigurationRead { Read-ManagedSigning -RepositoryPath $RepositoryPath -JavaPath $JavaPath -MetadataOnly:$MetadataOnly }
}

function Read-ManagedSigning {
    param([string]$RepositoryPath, [string]$JavaPath, [switch]$MetadataOnly)
    $managedPath = Get-ManagedSigningPath $RepositoryPath
    if (-not [IO.File]::Exists($managedPath)) { return $null }
    $plain = $null; $keyBytes = $null; $certificates = $null; $certificate = $null; $work = $null
    try {
        if ((Get-Item -LiteralPath $managedPath).Length -gt 8MB) { throw 'Invalid managed signing size.' }
        Add-Type -AssemblyName System.Security
        $plain = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($managedPath), [Text.Encoding]::UTF8.GetBytes('Chipmunks.Build.Signing.v1'), [Security.Cryptography.DataProtectionScope]::CurrentUser)
        $profile = [Text.Encoding]::UTF8.GetString($plain) | ConvertFrom-Json
        if ($profile.schemaVersion -ne 1 -or $profile.storeExtension -notin @('.p12', '.pfx')) { throw 'Invalid managed signing schema.' }
        foreach ($field in @('storeBase64', 'storePassword', 'keyAlias', 'keyPassword', 'certificateSha256')) {
            if ([string]::IsNullOrWhiteSpace([string]$profile.$field)) { throw 'Incomplete managed signing.' }
        }
        $keyBytes = [Convert]::FromBase64String($profile.storeBase64)
        if ($keyBytes.Length -eq 0 -or $keyBytes.Length -gt 4MB) { throw 'Invalid managed keystore.' }
        $certificates = [Security.Cryptography.X509Certificates.X509Certificate2Collection]::new()
        $certificates.Import($keyBytes, [string]$profile.storePassword, [Security.Cryptography.X509Certificates.X509KeyStorageFlags]::EphemeralKeySet)
        foreach ($entry in $certificates) {
            if ($entry.HasPrivateKey) { if ($certificate) { throw 'Managed certificate has multiple private keys.' }; $certificate = $entry }
        }
        if (-not $certificate) { throw 'Managed certificate has no private key.' }
        $hash = [Security.Cryptography.SHA256]::Create()
        try { $fingerprint = [BitConverter]::ToString($hash.ComputeHash($certificate.RawData)).Replace('-', '') }
        finally { $hash.Dispose() }
        if ($fingerprint -ne ([string]$profile.certificateSha256).Replace(':','').Replace('-','')) { throw 'Managed certificate identity mismatch.' }
        $javaFingerprint = Get-VerifiedReleaseCertificate -JavaPath $JavaPath -KeyBytes $keyBytes -Alias $profile.keyAlias -StorePassword $profile.storePassword -KeyPassword $profile.keyPassword
        if ($javaFingerprint -ne $fingerprint) { throw 'Managed key alias points to a different certificate.' }
        $storeFile = $managedPath
        if (-not $MetadataOnly) {
            $taskId = $env:CHIPMUNKS_SIGNING_TASK_ID
            if (-not $taskId) { $taskId = [Guid]::NewGuid().ToString('N') }
            if ($taskId -notmatch '^[0-9a-f]{32}$') { throw 'Invalid signing task identity.' }
            $parent = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'ChipmunksBuildTools/signing'))
            if ((Get-Item -Force -LiteralPath $parent).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Redirected signing directory.' }
            $work = Join-Path $parent ("work-$taskId")
            if (Test-Path -LiteralPath $work) { throw 'Signing workspace already exists.' }
            [IO.Directory]::CreateDirectory($work) | Out-Null
            $access = New-Object Security.AccessControl.DirectorySecurity
            $access.SetAccessRuleProtection($true, $false)
            $identity = [Security.Principal.WindowsIdentity]::GetCurrent().User
            $rule = New-Object Security.AccessControl.FileSystemAccessRule($identity, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
            $access.AddAccessRule($rule)
            Set-Acl -LiteralPath $work -AclObject $access
            [IO.File]::WriteAllText((Join-Path $work 'owned.marker'), 'chipmunks-signing-work-v1')
            $storeFile = Join-Path $work 'release.p12'
            [IO.File]::WriteAllBytes($storeFile, $keyBytes)
        }
        return [pscustomobject]@{
            Signing = [pscustomobject]@{ storeFile = $storeFile; storePassword = [string]$profile.storePassword; keyAlias = [string]$profile.keyAlias; keyPassword = [string]$profile.keyPassword }
            TemporaryDirectory = $work
            CertificateSha256 = $fingerprint
        }
    } catch {
        if ($work) { Remove-ManagedSigningWork $work }
        throw 'Managed signing could not be read or verified. Open signing management to restore your encrypted backup with this Windows account. The build has stopped without changing signing identity.'
    } finally {
        if ($certificates) { foreach ($entry in $certificates) { $entry.Reset() } }
        if ($plain) { [Array]::Clear($plain, 0, $plain.Length) }
        if ($keyBytes) { [Array]::Clear($keyBytes, 0, $keyBytes.Length) }
    }
}

function Remove-ManagedSigningWork {
    param([string]$Path)
    if (-not $Path) { return }
    $parent = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'ChipmunksBuildTools/signing')).TrimEnd('\')
    $resolved = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    if (-not $resolved.StartsWith($parent + '\', [StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetDirectoryName($resolved) -ne $parent -or [IO.Path]::GetFileName($resolved) -notmatch '^work-[0-9a-f]{32}$') { return }
    if (-not (Test-Path -LiteralPath $resolved)) { return }
    if ((Get-Item -Force -LiteralPath $resolved).Attributes -band [IO.FileAttributes]::ReparsePoint) { return }
    $marker = Join-Path $resolved 'owned.marker'
    if (-not [IO.File]::Exists($marker) -or [IO.File]::ReadAllText($marker) -ne 'chipmunks-signing-work-v1') { return }
    try {
        foreach ($file in @('release.p12', 'owned.marker')) { $target = Join-Path $resolved $file; if ([IO.File]::Exists($target)) { [IO.File]::Delete($target) } }
        [IO.Directory]::Delete($resolved, $false)
    } catch { Write-Host '[WARNING] This task signing workspace could not be fully removed; it is restricted to the current Windows user.' }
}
