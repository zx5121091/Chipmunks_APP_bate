param([switch]$CheckOnly, [switch]$SyncOnly, [switch]$PrepareOnly, [switch]$NonInteractive)

$ErrorActionPreference = 'Stop'
# A hidden GUI child has redirected streams and may have no console handle.
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$OutputEncoding = [System.Text.Encoding]::UTF8
$repo = Split-Path $PSScriptRoot -Parent
$lock = $null
$cacheLock = $null
$transcript = $false
$hadUpdateServerEnv = Test-Path Env:UPDATE_SERVER_URL
$previousUpdateServerEnv = $env:UPDATE_SERVER_URL
$hadCiEnv = Test-Path Env:CI
$previousCiEnv = $env:CI
$NonInteractive = $NonInteractive -or $env:CHIPMUNKS_APK_GUI -eq '1'
$hadCorepackPromptEnv = Test-Path Env:COREPACK_ENABLE_DOWNLOAD_PROMPT
$previousCorepackPromptEnv = $env:COREPACK_ENABLE_DOWNLOAD_PROMPT
$previousProgressPreference = $ProgressPreference
$managedSigning = $null
$releaseEnvironment = @{}
foreach ($name in @('CHIPMUNKS_RELEASE_STORE_FILE','CHIPMUNKS_RELEASE_STORE_PASSWORD','CHIPMUNKS_RELEASE_KEY_ALIAS','CHIPMUNKS_RELEASE_KEY_PASSWORD')) {
    $releaseEnvironment[$name] = [pscustomobject]@{ Exists = (Test-Path "Env:$name"); Value = [Environment]::GetEnvironmentVariable($name, 'Process') }
}

function Protect-BuildOutput {
    param([object]$Message)
    return [regex]::Replace([string]$Message, '(?i)(https?://)[^/\s@]+@', '$1***@')
}

function Invoke-Checked {
    param([string]$Program, [string[]]$Arguments)
    Get-Command $Program -ErrorAction Stop | Out-Null
    $global:LASTEXITCODE = 0
    $previous = $ErrorActionPreference
    $isGradle = [IO.Path]::GetFileName($Program) -eq 'gradlew.bat'
    $failedTasks = @()
    $updatesCrash = $false
    $multipleFailures = $false
    $hint = $null
    $ErrorActionPreference = 'Continue'
    try {
        & $Program @Arguments 2>&1 | ForEach-Object {
            $line = Protect-BuildOutput $_
            Write-Host $line
            # Only expose recognized task names and version numbers in the GUI summary.
            if ($isGradle -and -not $hint) {
                if ($line -match "^Execution failed for task '(:[A-Za-z0-9_:.-]+)'\.") {
                    $failedTasks += $Matches[1]
                } elseif ($line -match '^FAILURE: Build completed with \d+ failures') {
                    $multipleFailures = $true
                } elseif ($failedTasks -contains ':app:createReleaseUpdatesResources' -and
                    $line -match "^\s*> Process 'command 'cmd(?:\.exe)?'' finished with non-zero exit value -1073741819(?: \(NTSTATUS 0xC0000005\))?\s*$") {
                    $updatesCrash = $true
                } elseif ($line -match '\[CXX1101\] NDK at .+[\\/](\d+\.\d+\.\d+) did not have a source\.properties file') {
                    $hint = "Android NDK $($Matches[1]) 安装不完整，缺少 source.properties。请用 SDK Manager 重新安装该版本。"
                } elseif ($line -match '^"Install NDK \(Side by side\) (\d+\.\d+\.\d+) v\.[\d.]+" failed\.') {
                    $hint = "Android NDK $($Matches[1]) 安装失败。请检查下载日志并用 SDK Manager 重新安装该版本。"
                } elseif ($line -match '(?:^\s*>\s*|OutOfMemoryError:\s*)Metaspace\s*$') {
                    $hint = 'Gradle 的 JVM 元空间（Metaspace）不足，请检查 MaxMetaspaceSize 设置。'
                }
            }
        }
        $code = $LASTEXITCODE
    } finally { $ErrorActionPreference = $previous }
    if ($code -ne 0) {
        if ($updatesCrash -and -not $multipleFailures -and $failedTasks.Count -eq 1 -and -not $hint) {
            $hint = ':app:createReleaseUpdatesResources 生成 Expo 更新资源时进程异常退出（0xC0000005）。'
            if ($code -eq 1) {
                $errorRecord = [InvalidOperationException]::new("$Program failed (exit $code). $hint")
                $errorRecord.Data['ExpoUpdatesAccessViolation'] = $true
                throw $errorRecord
            }
        }
        if (-not $hint -and $failedTasks.Count) { $hint = "Gradle 任务 $($failedTasks[0]) 失败，请查看构建日志。" }
        if (-not $hint) { $hint = 'See the build log.' }
        throw "$Program failed (exit $code). $hint"
    }
}

function Invoke-ReleaseGradle {
    param([string[]]$Arguments)
    $startedAtMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    try {
        Invoke-Checked '.\gradlew.bat' $Arguments
    } catch {
        if (-not $_.Exception.Data['ExpoUpdatesAccessViolation']) { throw }
        Write-Host "[GRADLE] $($_.Exception.Message) 将串行重试一次并重新生成清单。"
        # Keep --rerun and verify the manifest against the successful attempt only.
        $retryArgs = @($Arguments | Where-Object { $_ -notlike '--max-workers=*' }) + @('--max-workers=1', '--no-parallel')
        $startedAtMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        Invoke-Checked '.\gradlew.bat' $retryArgs
    }
    return $startedAtMs
}

function Assert-FreshEmbeddedUpdateManifest {
    param([IO.Compression.ZipArchive]$Archive, [long]$BuildStartedAtMs)
    $entry = $Archive.GetEntry('assets/app.manifest')
    if (-not $entry) { throw 'APK is missing its embedded Expo update manifest.' }
    $reader = New-Object IO.StreamReader($entry.Open(), [Text.Encoding]::UTF8)
    try {
        try { $manifest = $reader.ReadToEnd() | ConvertFrom-Json }
        catch { throw 'APK embedded Expo update manifest could not be parsed.' }
    } finally { $reader.Dispose() }
    $id = [Guid]::Empty
    if (-not [Guid]::TryParseExact([string]$manifest.id, 'D', [ref]$id) -or $id -eq [Guid]::Empty -or
        $manifest.commitTime -isnot [long]) {
        throw 'APK embedded Expo update manifest has an invalid ID or timestamp.'
    }
    if ($manifest.commitTime -lt $BuildStartedAtMs -or $manifest.commitTime -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) {
        throw 'APK embedded Expo update manifest timestamp is outside this build. Check Gradle update-resource generation.'
    }
}

function Get-ApkLaunchFiles {
    param([string]$Resources, [scriptblock]$ReadXml)

    # AAPT shortens filenames and assigns IDs per build. Resolve both in this APK.
    $blocks = @{}
    $pattern = '(?ms)^[ \t]*resource (0x[0-9a-f]+) (style/Theme\.App\.SplashScreen|color/splashscreen_background|drawable/(?:splashscreen_logo|warehouse_splash_window|warehouse_splash_version))\r?\n(.*?)(?=^[ \t]*(?:resource |type )|\z)'
    foreach ($block in [regex]::Matches($Resources, $pattern)) {
        $blocks[$block.Groups[2].Value] = @{ Id = $block.Groups[1].Value; Text = $block.Groups[3].Value }
    }
    $theme = $blocks['style/Theme.App.SplashScreen'].Text
    if ($theme -notmatch '(?m)^[ \t]*(?:android:windowBackground\(0x01010054\)|0x01010054)=@drawable/warehouse_splash_window\s*$') {
        throw 'Android 11 launch theme must use the branded warehouse_splash_window drawable, not a plain background.'
    }
    if ($theme -notmatch '(?m)^[ \t]*windowSplashScreenBackground\(0x[0-9a-f]+\)=@color/splashscreen_background\s*$' -or
        $theme -notmatch '(?m)^[ \t]*windowSplashScreenAnimatedIcon\(0x[0-9a-f]+\)=@drawable/splashscreen_logo\s*$' -or
        $theme -notmatch '(?m)^[ \t]*(?:android:windowSplashScreenBrandingImage\(0x0101062f\)|0x0101062f)=@drawable/warehouse_splash_version\s*$') {
        throw 'Android 12+ launch theme is missing its background, logo or version image.'
    }
    $background = $blocks['color/splashscreen_background'].Text
    if ($background -notmatch '\(\) #ffffffff' -or $background -notmatch '\(night\) #ff121212') {
        throw 'APK is missing the light/dark launch background colors.'
    }
    $files = @()
    foreach ($name in @('splashscreen_logo', 'warehouse_splash_version')) {
        $images = $blocks["drawable/$name"].Text
        $densities = if ($name -eq 'splashscreen_logo') { 'mdpi','hdpi','xhdpi','xxhdpi','xxxhdpi' } else { 'xxxhdpi' }
        foreach ($density in $densities) {
            foreach ($mode in @('', 'night-')) {
                if ($images -notmatch "(?m)^[ \t]*\($mode$density\) \(file\) (\S+) type=PNG\s*$") {
                    throw "Missing launch PNG: $name ($mode$density)."
                }
                $files += $Matches[1]
            }
        }
    }
    if ($blocks['drawable/warehouse_splash_window'].Text -notmatch '(?m)^[ \t]*\(\) \(file\) (\S+) type=XML\s*$') {
        throw 'Android 11 launch window XML is missing.'
    }
    $windowFile = $Matches[1]
    $tree = & $ReadXml $windowFile
    $layers = [regex]::Matches($tree, '(?m):drawable\(0x01010199\)=@(0x[0-9a-f]+)\s*$')
    $expected = @('color/splashscreen_background', 'drawable/splashscreen_logo', 'drawable/warehouse_splash_version')
    if ($tree -notmatch '(?m)^[ \t]*E: layer-list\b' -or $layers.Count -ne $expected.Count) {
        throw 'Android 11 launch window must contain background, logo and version layers.'
    }
    for ($i = 0; $i -lt $expected.Count; $i++) {
        if ($layers[$i].Groups[1].Value -ne $blocks[$expected[$i]].Id) {
            throw "Incorrect Android 11 launch layer: expected $($expected[$i])."
        }
    }
    return $files + $windowFile
}

function Assert-BuildSources {
    param([string]$SourceRoot)
    foreach ($file in @('package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', 'client/package.json', 'server/package.json')) {
        if (-not (Test-Path -LiteralPath (Join-Path $SourceRoot $file) -PathType Leaf)) {
            throw "Missing required build input: $file"
        }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $SourceRoot 'client/android') -PathType Container)) {
        throw 'Missing required build input: client/android'
    }
    $patches = Join-Path $SourceRoot 'patches'
    if (Test-Path -LiteralPath $patches) {
        if (-not (Test-Path -LiteralPath $patches -PathType Container)) {
            throw 'Build input patches must be a directory.'
        }
    } else {
        # No patches folder is needed unless a dependency manifest or lockfile references it.
        foreach ($manifest in @('package.json', 'client/package.json', 'server/package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml')) {
            $content = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $SourceRoot $manifest)
            if ($content -match 'patches[/\\]') {
                throw "Missing patches directory referenced by $manifest. Restore the required dependency patches."
            }
        }
    }
}

function Get-PrivateNasUpdateServer {
    param([string]$ConfigPath)
    if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
        throw 'Missing updateServerFile in android-build.local. Restore the private NAS configuration.'
    }
    try {
        $privateUpdateConfig = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
        $releaseUpdateServer = ([string]$privateUpdateConfig.defaultServer).Trim().TrimEnd('/')
    } catch {
        throw 'Cannot read the private NAS update configuration. Restore update-server.local.json.'
    }
    $releaseServerUri = $null
    if (-not [Uri]::TryCreate($releaseUpdateServer, [UriKind]::Absolute, [ref]$releaseServerUri) -or
        $releaseServerUri.Scheme -notin @('https', 'http') -or -not $releaseServerUri.Host -or
        $releaseUpdateServer -match '%(?![0-9a-fA-F]{2})') {
        throw 'The private NAS configuration must contain a valid HTTP(S) defaultServer URL.'
    }
    $releaseAuthParts = $releaseServerUri.UserInfo -split ':', 2
    if ($releaseAuthParts.Count -ne 2 -or -not $releaseAuthParts[0] -or -not $releaseAuthParts[1]) {
        throw 'The private NAS URL is missing valid username/password authentication.'
    }
    # Encode each credential separately so native URLDecoder preserves literal + and reserved characters.
    $releaseUser = [Uri]::EscapeDataString([Uri]::UnescapeDataString($releaseAuthParts[0]))
    $releasePassword = [Uri]::EscapeDataString([Uri]::UnescapeDataString($releaseAuthParts[1]))
    return ('{0}://{1}:{2}@{3}{4}{5}' -f $releaseServerUri.Scheme, $releaseUser, $releasePassword,
        $releaseServerUri.Authority, $releaseServerUri.PathAndQuery, $releaseServerUri.Fragment)
}

function Sync-BuildSourceFolder {
    param([string]$SourceRoot, [string]$CacheRoot, [ValidateSet('client', 'patches')][string]$Folder)
    $cache = [IO.Path]::GetFullPath($CacheRoot).TrimEnd('\')
    $target = [IO.Path]::GetFullPath((Join-Path $cache $Folder))
    if (-not $target.StartsWith($cache + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Unsafe mirror target.'
    }
    if ((Test-Path -LiteralPath $target) -and
        ((Get-Item -Force -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Refusing a redirected build directory: $target"
    }
    $source = Join-Path $SourceRoot $Folder
    if (-not (Test-Path -LiteralPath $source -PathType Container)) {
        if ($Folder -ne 'patches') { throw "Missing required source directory: $Folder" }
        # Match the source tree instead of keeping obsolete patches in the dedicated cache.
        if (Test-Path -LiteralPath $target) {
            $pending = [Collections.Generic.Stack[string]]::new()
            $pending.Push($target)
            while ($pending.Count) {
                foreach ($entry in Get-ChildItem -LiteralPath ($pending.Pop()) -Force) {
                    if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                        throw "Refusing to remove cached patches containing a link: $($entry.FullName)"
                    }
                    if ($entry.PSIsContainer) { $pending.Push($entry.FullName) }
                }
            }
            Remove-Item -LiteralPath $target -Recurse -Force
        }
        Write-Host 'Optional patches directory is absent; no dependency patches to synchronize.'
        $global:LASTEXITCODE = 0
        return
    }
    & robocopy.exe $source $target /MIR /XJ /XD node_modules build .cxx .gradle .expo .git /XF .env .env.* *.log *.tsbuildinfo local.properties /NFL /NDL /NJH /NJS /NP
    if ($LASTEXITCODE -ge 8) { throw "Source synchronization failed: $Folder" }
}

function Test-AndroidBuildCacheEntry {
    param([string]$Path, [switch]$Directory)
    try { $attributes = [IO.File]::GetAttributes($Path) }
    catch [IO.FileNotFoundException] { return $false }
    catch [IO.DirectoryNotFoundException] { return $false }
    if ($attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Refusing a redirected build cache entry: $Path"
    }
    if ([bool]($attributes -band [IO.FileAttributes]::Directory) -ne [bool]$Directory) {
        throw "Unexpected build cache entry type: $Path"
    }
    return $true
}

function Assert-AndroidBuildCacheOwnership {
    param([string]$CacheRoot, [string]$RepositoryPath)
    if (-not (Test-AndroidBuildCacheEntry $CacheRoot -Directory)) { return }
    $marker = Join-Path $CacheRoot '.chipmunks-build-cache'
    if (-not (Test-AndroidBuildCacheEntry $marker) -or
        [IO.File]::ReadAllText($marker).Trim() -ne 'chipmunks-android-build-v1') {
        throw 'Build directory is not an owned APK cache. Choose a new empty path in android-build.local.'
    }
    $owner = Join-Path $CacheRoot '.chipmunks-build-cache-owner'
    $repository = [IO.Path]::GetFullPath($RepositoryPath).TrimEnd('\')
    if ((Test-AndroidBuildCacheEntry $owner) -and
        -not [string]::Equals([IO.File]::ReadAllText($owner), $repository, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'APK cache belongs to another project checkout. Choose a separate buildRoot in android-build.local.'
    }
}

function Open-AndroidBuildCache {
    param([string]$CacheRoot, [string]$RepositoryPath)
    $cache = [IO.Path]::GetFullPath($CacheRoot).TrimEnd('\')
    $repository = [IO.Path]::GetFullPath($RepositoryPath).TrimEnd('\')
    $markerName = '.chipmunks-build-cache'
    $ownerName = '.chipmunks-build-cache-owner'
    if (-not (Test-AndroidBuildCacheEntry $cache -Directory)) {
        # A new cache becomes visible only after its marker and owner are in place.
        $initial = $cache + '.init-' + [guid]::NewGuid().ToString('N')
        [IO.Directory]::CreateDirectory($initial) | Out-Null
        try {
            [IO.File]::WriteAllText((Join-Path $initial $markerName), 'chipmunks-android-build-v1')
            [IO.File]::WriteAllText((Join-Path $initial $ownerName), $repository)
            try { [IO.Directory]::Move($initial, $cache) }
            catch [IO.IOException] {
                if (-not (Test-AndroidBuildCacheEntry $cache -Directory)) { throw }
            }
        } finally {
            if (Test-AndroidBuildCacheEntry $initial -Directory) {
                [IO.File]::Delete((Join-Path $initial $markerName))
                [IO.File]::Delete((Join-Path $initial $ownerName))
                [IO.Directory]::Delete($initial)
            }
        }
    }

    Assert-AndroidBuildCacheOwnership $cache $repository
    $lockPath = Join-Path $cache '.chipmunks-build-cache.lock'
    Test-AndroidBuildCacheEntry $lockPath | Out-Null
    # The lock is in the actual cache directory, so aliases still contend on one file.
    try { $handle = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] { throw 'Another APK build is using this buildRoot. Wait for it to finish.' }
    try {
        Assert-AndroidBuildCacheOwnership $cache $repository
        $owner = Join-Path $cache $ownerName
        if (-not (Test-AndroidBuildCacheEntry $owner)) {
            # Claim a legacy v1 cache once, while holding the same exclusive lock as the mirror.
            $pendingOwner = $owner + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
            try {
                [IO.File]::WriteAllText($pendingOwner, $repository)
                [IO.File]::Move($pendingOwner, $owner)
            } finally { [IO.File]::Delete($pendingOwner) }
        }
        return $handle
    } catch {
        $handle.Dispose()
        throw
    }
}

function Invoke-ApkPublicationGuard {
    param([string]$BuildId, [scriptblock]$Action)
    $mutex = [Threading.Mutex]::new($false, ('Local\ChipmunksApkPublish_' + $BuildId))
    $ownsMutex = $false
    try {
        try { $ownsMutex = $mutex.WaitOne(30000) }
        catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
        if (-not $ownsMutex) { throw 'Could not enter the APK publication section.' }
        & $Action
    } finally {
        if ($ownsMutex) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

try {
    if (@(@($CheckOnly, $SyncOnly, $PrepareOnly) | Where-Object { $_ }).Count -gt 1) { throw 'Choose only one of -CheckOnly, -SyncOnly or -PrepareOnly.' }
    if ($NonInteractive) {
        $env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'
        $ProgressPreference = 'SilentlyContinue'
    }
    if (-not $PrepareOnly) { Assert-BuildSources $repo }
    # Both the CMD fallback and GUI own the same lock for preparation and build.
    # Keep CheckOnly read-only: it neither creates logs nor acquires a write lock.
    if (-not $CheckOnly) {
        $stamp = Get-Date -Format 'yyyyMMdd_HHmmss_fff'
        $logDir = Join-Path $repo 'logs/android-build'
        New-Item -ItemType Directory -Force -Path $logDir | Out-Null
        try { $lock = [IO.File]::Open((Join-Path $logDir 'build.lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
        catch { throw 'Another APK build is running. Do not start a second build.' }
        Start-Transcript -Path (Join-Path $logDir "$stamp.log") | Out-Null
        $transcript = $true
    }
    if (-not $SyncOnly) {
        . (Join-Path $PSScriptRoot 'build-environment.ps1')
        Ensure-BuildEnvironment -Target Apk -CheckOnly:$CheckOnly -NonInteractive:$NonInteractive | Out-Null
        if ($PrepareOnly) { Write-Host 'APK ENVIRONMENT READY. No APK build started.'; exit 0 }
    }
    $configFile = Join-Path $repo 'android-build.local'
    if (-not (Test-Path -LiteralPath $configFile)) {
        throw 'Missing android-build.local. See docs/local-android-build.md.'
    }
    $config = Get-Content -Raw -Encoding UTF8 -LiteralPath $configFile | ConvertFrom-Json
    $buildRoot = [IO.Path]::GetFullPath($config.buildRoot).TrimEnd('\')
    # Only a dedicated, short, top-level cw-* directory may be mirrored.
    if ($buildRoot -notmatch '^[A-Za-z]:\\cw-[A-Za-z0-9_-]+$' -or
        $repo.StartsWith($buildRoot + '\', [StringComparison]::OrdinalIgnoreCase) -or $repo -eq $buildRoot) {
        throw 'Unsafe buildRoot. Use a dedicated directory such as D:\cw-android, outside the project.'
    }
    Assert-AndroidBuildCacheOwnership $buildRoot $repo
    if (-not $CheckOnly) { $cacheLock = Open-AndroidBuildCache $buildRoot $repo }
    foreach ($directory in @('client', 'server', 'patches')) {
        Test-AndroidBuildCacheEntry (Join-Path $buildRoot $directory) -Directory | Out-Null
    }
    $sdk = $env:ANDROID_HOME
    if (-not $sdk) { $sdk = $env:ANDROID_SDK_ROOT }
    if (-not $sdk) { $sdk = Join-Path $env:LOCALAPPDATA 'Android/Sdk' }
    $buildTools = Join-Path $sdk 'build-tools/36.0.0'
    if (-not $SyncOnly) {
        $pnpm = (Get-Command pnpm.cmd -ErrorAction Stop).Source
        $node = (Get-Command node.exe -ErrorAction Stop).Source
        if (-not $env:JAVA_HOME -or -not (Test-Path -LiteralPath (Join-Path $env:JAVA_HOME 'bin/java.exe'))) {
            throw 'JAVA_HOME is missing or invalid. Install/configure JDK 17 first.'
        }
        foreach ($tool in @('aapt.exe', 'aapt2.exe', 'apksigner.bat', 'zipalign.exe')) {
            if (-not (Test-Path -LiteralPath (Join-Path $buildTools $tool))) { throw "Missing Android SDK tool: $tool" }
        }
        $managedLibrary = Join-Path $PSScriptRoot 'managed-signing.ps1'
        if (-not (Test-Path -LiteralPath $managedLibrary -PathType Leaf)) { throw 'Missing managed-signing.ps1. Restore the complete build tool project.' }
        . $managedLibrary
        $javaPath = Join-Path $env:JAVA_HOME 'bin/java.exe'
        $managedSigning = Get-ManagedSigning -RepositoryPath $repo -JavaPath $javaPath -MetadataOnly:$CheckOnly
        if ($managedSigning) {
            $signing = $managedSigning.Signing
            $expectedSigningCertificate = $managedSigning.CertificateSha256
            Write-Host '[SIGNING] Using the verified signing profile managed by the build tool.'
        } else {
            try {
                $signingConfigPath = [IO.Path]::GetFullPath($(if ([IO.Path]::IsPathRooted($config.signingFile)) { $config.signingFile } else { Join-Path $repo $config.signingFile }))
                $signing = Get-Content -Raw -Encoding UTF8 -LiteralPath $signingConfigPath | ConvertFrom-Json
            }
            catch { throw 'Cannot read release signing. Import the existing signing configuration in the build tool.' }
            foreach ($field in @('storeFile', 'storePassword', 'keyAlias', 'keyPassword')) {
                if ([string]::IsNullOrWhiteSpace($signing.$field)) { throw "Missing signing field: $field" }
            }
            if (-not [IO.Path]::IsPathRooted($signing.storeFile)) { $signing.storeFile = Join-Path ([IO.Path]::GetDirectoryName($signingConfigPath)) $signing.storeFile }
            $storeInfo = [IO.FileInfo]::new($signing.storeFile)
            if (-not $storeInfo.Exists -or $storeInfo.Length -le 0 -or $storeInfo.Length -gt 4MB) { throw 'Release keystore is missing, empty or too large.' }
            $storeBytes = [IO.File]::ReadAllBytes($storeInfo.FullName)
            try {
                $expectedSigningCertificate = Get-VerifiedReleaseCertificate -JavaPath $javaPath -KeyBytes $storeBytes -Alias $signing.keyAlias -StorePassword $signing.storePassword -KeyPassword $signing.keyPassword -AllowJks
            } finally { [Array]::Clear($storeBytes, 0, $storeBytes.Length) }
        }
        $releaseUpdateServer = Get-PrivateNasUpdateServer -ConfigPath $config.updateServerFile
        if ($CheckOnly) {
            Write-Host "CHECK PASSED: ARM64 release; cache=$buildRoot; source inputs, local signing and private NAS authentication available. No build started."
            exit 0
        }
    }

    if (-not $SyncOnly) {
        $buildId = $env:CHIPMUNKS_BUILD_TASK_ID
        if ([string]::IsNullOrWhiteSpace($buildId)) { $buildId = [guid]::NewGuid().ToString('N') }
        if ($buildId -notmatch '^[0-9a-f]{32}$') { throw 'Invalid APK build task identifier.' }
        $output = Join-Path $repo 'dist/apk'
        Test-AndroidBuildCacheEntry (Split-Path $output -Parent) -Directory | Out-Null
        Test-AndroidBuildCacheEntry $output -Directory | Out-Null
        . (Join-Path $PSScriptRoot 'build-artifact-publication.ps1')
        Repair-BuildArtifactPublication -OutputDirectory $output -Kind 'apk'
    }
    Write-Host '[1/5] Synchronizing latest source into the dedicated build cache...'
    foreach ($file in @('package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc')) {
        $target = Join-Path $buildRoot $file
        Test-AndroidBuildCacheEntry $target | Out-Null
        Copy-Item -LiteralPath (Join-Path $repo $file) -Destination $target
    }
    New-Item -ItemType Directory -Force -Path (Join-Path $buildRoot 'server') | Out-Null
    Test-AndroidBuildCacheEntry (Join-Path $buildRoot 'server/package.json') | Out-Null
    Copy-Item -LiteralPath (Join-Path $repo 'server/package.json') -Destination (Join-Path $buildRoot 'server/package.json')
    foreach ($folder in @('client', 'patches')) {
        Sync-BuildSourceFolder -SourceRoot $repo -CacheRoot $buildRoot -Folder $folder
    }
    foreach ($directory in @('client/android', 'client/android/app', 'client/android/app/src',
        'client/android/app/src/main', 'client/android/app/src/main/res', 'client/android/app/src/main/res/values')) {
        Test-AndroidBuildCacheEntry (Join-Path $buildRoot $directory) -Directory | Out-Null
    }
    foreach ($file in @('client/ota-runtime.json', 'client/android/app/src/main/res/values/warehouse_ota.xml', 'client/android/local.properties')) {
        Test-AndroidBuildCacheEntry (Join-Path $buildRoot $file) | Out-Null
    }
    Invoke-Checked 'node' @((Join-Path $repo 'scripts/ota-runtime.cjs'), '--prepare', '--root', $buildRoot)
    [IO.File]::WriteAllText((Join-Path $buildRoot 'client/android/local.properties'), "sdk.dir=$($sdk.Replace('\', '/'))`n")
    if ($SyncOnly) {
        Write-Host "SYNC PASSED: latest source synchronized to $buildRoot. No dependency installation or APK build started."
        exit 0
    }
    Set-Location -LiteralPath $buildRoot
    # Both Expo app.config and native BuildConfig read this process-local value.
    # Keep credentials outside source files and command-line arguments.
    $env:UPDATE_SERVER_URL = $releaseUpdateServer
    Write-Host '[2/5] Installing locked dependencies (cached packages are reused)...'
    # pnpm must also run without an interactive confirmation prompt.
    $env:CI = '1'
    Invoke-Checked $pnpm @('install', '--frozen-lockfile', '--ignore-scripts', '--node-linker=hoisted', '--prefer-offline')
    $env:NODE_ENV = 'production'
    $env:EXPO_NO_DOTENV = '1'
    $env:EXPO_NO_METRO_WORKSPACE_ROOT = '1'
    $env:CMAKE_BUILD_PARALLEL_LEVEL = '2'
    $env:CHIPMUNKS_RELEASE_STORE_FILE = $signing.storeFile
    $env:CHIPMUNKS_RELEASE_STORE_PASSWORD = $signing.storePassword
    $env:CHIPMUNKS_RELEASE_KEY_ALIAS = $signing.keyAlias
    $env:CHIPMUNKS_RELEASE_KEY_PASSWORD = $signing.keyPassword
    Write-Host '[3/5] Checking launch resources, NAS backup schema and building signed ARM64 APK...'
    Invoke-Checked $node @('client/scripts/check-android-launch.cjs')
    Invoke-Checked $node @('client/scripts/check-android-backup.cjs')
    # Expo can otherwise reuse app.manifest even when the embedded JS bundle changed.
    $gradleArgs = @(':app:createReleaseUpdatesResources', '--rerun', ':app:assembleRelease', '-PreactNativeArchitectures=arm64-v8a', '--max-workers=2', '--console=plain', '-Dorg.gradle.internal.http.connectionTimeout=20000', '-Dorg.gradle.internal.http.socketTimeout=30000')
    # A cold release build exhausts 512 MiB of metaspace in Android Lint.
    # Scope this to the build JVM so the native OTA fingerprint stays unchanged.
    $gradleArgs += '-Dorg.gradle.jvmargs=-Xmx2048m -XX:MaxMetaspaceSize=1024m'
    # Keep GUI cancellation inside its process job instead of reusing a CMD-owned daemon.
    if ($NonInteractive) { $gradleArgs += '--no-daemon' }
    $uri = [Uri]'https://dl.google.com'
    $proxy = [Net.WebRequest]::GetSystemWebProxy().GetProxy($uri)
    if ($proxy -and $proxy.Authority -ne $uri.Authority) {
        $gradleArgs += @("-Dhttps.proxyHost=$($proxy.Host)", "-Dhttps.proxyPort=$($proxy.Port)", "-Dhttp.proxyHost=$($proxy.Host)", "-Dhttp.proxyPort=$($proxy.Port)")
        Write-Host 'Using the existing system proxy for this build only.'
    }
    Set-Location -LiteralPath (Join-Path $buildRoot 'client/android')
    $buildStartedAtMs = Invoke-ReleaseGradle $gradleArgs
    $apk = Join-Path $buildRoot 'client/android/app/build/outputs/apk/release/app-release.apk'
    if (-not (Test-Path -LiteralPath $apk)) { throw 'Gradle returned without producing app-release.apk.' }
    Write-Host '[4/5] Verifying APK signature, package, version and CPU architecture...'
    $signer = Join-Path $buildTools 'apksigner.bat'
    $signature = & $signer verify --verbose --print-certs $apk 2>&1
    $signatureText = $signature -join "`n"
    if ($LASTEXITCODE -ne 0 -or $signatureText -match 'CN=Android Debug') { throw 'APK release signature verification failed.' }
    $signerDigests = [regex]::Matches($signatureText, '(?im)^Signer #\d+ certificate SHA-256 digest:\s*([a-f\d:]+)[ \t]*$')
    if ($signerDigests.Count -ne 1 -or $signerDigests[0].Groups[1].Value.Replace(':', '') -ne $expectedSigningCertificate) {
        throw 'APK release certificate does not match the key verified before the build.'
    }
    $version = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $buildRoot 'client/version.json') | ConvertFrom-Json
    $badging = (& (Join-Path $buildTools 'aapt.exe') dump badging $apk) -join "`n"
    if ($LASTEXITCODE -ne 0 -or $badging -notmatch "name='com.chipmunks.traceability'" -or
        $badging -notmatch ("versionCode='" + $version.versionCode + "'") -or
        $badging -notmatch ("versionName='" + [regex]::Escape($version.version) + "'") -or
        $badging -notmatch "(?m)^native-code: 'arm64-v8a'\s*$" -or $badging -match 'application-debuggable') {
        throw 'Unexpected APK package, version, architecture or debug mode.'
    }
    Invoke-Checked (Join-Path $buildTools 'zipalign.exe') @('-c', '-P', '16', '4', $apk)
    # AAPT optimizes resource filenames, so resolve the launch drawable from the APK resource table.
    $resources = (& (Join-Path $buildTools 'aapt2.exe') dump resources $apk) -join "`n"
    if ($LASTEXITCODE -ne 0) { throw 'Cannot read the APK resource table.' }
    $launchFiles = Get-ApkLaunchFiles -Resources $resources -ReadXml {
        param($file)
        $tree = & (Join-Path $buildTools 'aapt2.exe') dump xmltree --file $file $apk
        if ($LASTEXITCODE -ne 0) { throw 'Cannot read Android 11 launch window XML.' }
        return $tree -join [Environment]::NewLine
    }
    Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($apk)
    try {
        Assert-FreshEmbeddedUpdateManifest -Archive $zip -BuildStartedAtMs $buildStartedAtMs
        Write-Host '[OTA] Verified the embedded update manifest was generated for this build.'
        $appConfigEntry = $zip.GetEntry('assets/app.config')
        if (-not $appConfigEntry) { throw 'APK is missing its Expo app configuration.' }
        $appConfigReader = New-Object IO.StreamReader($appConfigEntry.Open(), [Text.Encoding]::UTF8)
        try {
            try { $packagedAppConfig = $appConfigReader.ReadToEnd() | ConvertFrom-Json }
            catch { throw 'APK Expo configuration could not be parsed.' }
        } finally { $appConfigReader.Dispose() }
        if ($packagedAppConfig.extra.updateServerUrl -ne $releaseUpdateServer) {
            throw 'APK NAS authentication configuration is stale or missing. No APK will be delivered.'
        }
        $builtOta = Get-Content (Join-Path $buildRoot 'client/ota-runtime.json') -Raw | ConvertFrom-Json
        if ($packagedAppConfig.runtimeVersion -ne $builtOta.runtimeVersion -or -not $resources.Contains($builtOta.runtimeVersion)) {
            throw 'APK hot-update runtime verification failed. No APK will be delivered.'
        }
        $nativeNasConfigured = $false
        foreach ($dexEntry in $zip.Entries) {
            if ($dexEntry.FullName -notmatch '^classes\d*\.dex$') { continue }
            $dexStream = $dexEntry.Open()
            $dexBuffer = New-Object IO.MemoryStream
            try {
                $dexStream.CopyTo($dexBuffer)
                if ([Text.Encoding]::UTF8.GetString($dexBuffer.ToArray()).Contains($releaseUpdateServer)) {
                    $nativeNasConfigured = $true
                    break
                }
            } finally {
                $dexStream.Dispose()
                $dexBuffer.Dispose()
            }
        }
        if (-not $nativeNasConfigured) { throw 'APK native NAS authentication is stale or missing. No APK will be delivered.' }
        $bundleEntry = $zip.GetEntry('assets/index.android.bundle')
        if (-not $bundleEntry) { throw 'APK is missing its JavaScript bundle.' }
        $bundleStream = $bundleEntry.Open()
        $bundleBuffer = New-Object IO.MemoryStream
        try {
            $bundleStream.CopyTo($bundleBuffer)
            if (-not [Text.Encoding]::ASCII.GetString($bundleBuffer.ToArray()).Contains($version.version)) {
                throw 'APK JavaScript bundle is stale: current app version is missing.'
            }
        } finally {
            $bundleStream.Dispose()
            $bundleBuffer.Dispose()
        }
        foreach ($launchFile in $launchFiles) {
            if (-not $zip.GetEntry($launchFile)) { throw "APK is missing a branded launch resource: $launchFile" }
        }
    } finally { $zip.Dispose() }
    Write-Host '[5/5] Saving verified APK...'
    $apkName = "$($version.appName)_$($version.version)_arm64_$stamp.apk"
    if ($apkName.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0) { throw 'Invalid output APK filename.' }
    $destination = Join-Path $output $apkName
    $reportName = "$stamp-verification.txt"
    $verificationName = "$apkName.verification.json"
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $apk).Hash.ToLowerInvariant()
    $stage = Join-Path $buildRoot '.chipmunks-apk-metadata'
    Test-AndroidBuildCacheEntry $stage -Directory | Out-Null
    [IO.Directory]::CreateDirectory($stage) | Out-Null
    $stagedSha = Join-Path $stage 'sha256'
    $stagedReport = Join-Path $stage 'verification.txt'
    $stagedVerification = Join-Path $stage 'verification.json'
    $stagedBaseline = Join-Path $stage 'ota-baseline.json'
    foreach ($file in @($stagedSha, $stagedReport, $stagedVerification, $stagedBaseline)) {
        Test-AndroidBuildCacheEntry $file | Out-Null
    }
    [IO.File]::WriteAllText($stagedSha, "$hash  $apkName`n")
    [IO.File]::WriteAllText($stagedReport, "$badging`n$($signature -join "`n")`nSHA256=$hash`n")
    $verification = [ordered]@{ version = $version.version; versionCode = $version.versionCode;
        buildId = $buildId; builtAt = (Get-Date).ToString('o'); file = $apkName;
        length = ([IO.FileInfo]$apk).Length; sha256 = $hash }
    [IO.File]::WriteAllText($stagedVerification, ($verification | ConvertTo-Json))
    $otaBaseline = Get-Content (Join-Path $buildRoot 'client/ota-runtime.json') -Raw | ConvertFrom-Json
    $otaBaseline | Add-Member -NotePropertyName version -NotePropertyValue $version.version
    [IO.File]::WriteAllText($stagedBaseline, ($otaBaseline | ConvertTo-Json))
    Invoke-ApkPublicationGuard $buildId {
        Test-AndroidBuildCacheEntry (Split-Path $output -Parent) -Directory | Out-Null
        foreach ($name in @($apkName, "$apkName.sha256", $reportName, $verificationName)) {
            if (Test-Path -LiteralPath (Join-Path $output $name)) {
                throw 'Output APK or verification file already exists; refusing to overwrite it.'
            }
        }
        Publish-BuildArtifactSet -OutputDirectory $output -Kind 'apk' -ApkBuildId $buildId -Files @(
            @{ Source = $stagedSha; Name = "$apkName.sha256" },
            @{ Source = $stagedReport; Name = $reportName },
            @{ Source = $stagedVerification; Name = $verificationName },
            @{ Source = $apk; Name = $apkName; ExpectedHash = $hash },
            @{ Source = $stagedBaseline; Name = 'ota-baseline.json' }
        )
        Write-Host "APK: $destination`nAPK-BUILD-ID: $buildId`nSHA256: $hash"
        Write-Host "VERIFICATION: $(Join-Path $output $verificationName)`nLog: $logDir\$stamp.log"
        Write-Host 'BUILD SUCCEEDED' -ForegroundColor Green
    }
} catch {
    Write-Host ("BUILD FAILED: " + (Protect-BuildOutput $_.Exception.Message)) -ForegroundColor Red
    if ($_.Exception.Message.Contains('[GUI:ATTENTION:SDK_LICENSE]')) { exit 2 }
    exit 1
} finally {
    if ($managedSigning -and $managedSigning.TemporaryDirectory) { Remove-ManagedSigningWork $managedSigning.TemporaryDirectory }
    foreach ($name in $releaseEnvironment.Keys) {
        $saved = $releaseEnvironment[$name]
        if ($saved.Exists) { [Environment]::SetEnvironmentVariable($name, $saved.Value, 'Process') }
        else { [Environment]::SetEnvironmentVariable($name, $null, 'Process') }
    }
    if ($hadUpdateServerEnv) { $env:UPDATE_SERVER_URL = $previousUpdateServerEnv }
    else { Remove-Item -LiteralPath Env:UPDATE_SERVER_URL -ErrorAction SilentlyContinue }
    if ($hadCiEnv) { $env:CI = $previousCiEnv }
    else { Remove-Item -LiteralPath Env:CI -ErrorAction SilentlyContinue }
    if ($hadCorepackPromptEnv) { $env:COREPACK_ENABLE_DOWNLOAD_PROMPT = $previousCorepackPromptEnv }
    else { Remove-Item -LiteralPath Env:COREPACK_ENABLE_DOWNLOAD_PROMPT -ErrorAction SilentlyContinue }
    $ProgressPreference = $previousProgressPreference
    if ($transcript) { Stop-Transcript | Out-Null }
    if ($cacheLock) { $cacheLock.Dispose() }
    if ($lock) { $lock.Dispose() }
    Set-Location -LiteralPath $repo
}
