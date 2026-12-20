$ErrorActionPreference = 'Stop'
$buildScript = Join-Path $PSScriptRoot 'build-android-release.ps1'
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($buildScript, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
Add-Type -AssemblyName System.IO.Compression
foreach ($name in @('Protect-BuildOutput', 'Invoke-Checked', 'Invoke-ReleaseGradle', 'Assert-BuildSources', 'Sync-BuildSourceFolder', 'Assert-FreshEmbeddedUpdateManifest', 'Get-ApkLaunchFiles',
    'Test-AndroidBuildCacheEntry', 'Assert-AndroidBuildCacheOwnership', 'Open-AndroidBuildCache')) {
    $definition = @($ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name }, $false))
    if ($definition.Count -ne 1) { throw "Expected one build helper: $name" }
    . ([scriptblock]::Create($definition[0].Extent.Text))
}

$fixture = [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) ('chipmunks-build-source-test-' + [guid]::NewGuid().ToString('N')))).TrimEnd('\')
$passed = 0

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw $Message }
}
function Assert-Throws {
    param([scriptblock]$Action, [string]$Expected)
    $caught = $null
    try { & $Action } catch { $caught = $_.Exception.Message }
    if (-not $caught -or $caught -notlike "*$Expected*") { throw "Expected '$Expected'; received '$caught'" }
}
function Test-Case {
    param([string]$Name, [scriptblock]$Action)
    & $Action
    $script:passed++
    Write-Host "PASS: $Name"
}
function Test-EmbeddedManifest {
    param([string]$Content, [long]$BuildStartedAtMs)
    $buffer = [IO.MemoryStream]::new()
    try {
        $writer = [IO.Compression.ZipArchive]::new($buffer, [IO.Compression.ZipArchiveMode]::Create, $true)
        try {
            if ($Content) {
                $entry = $writer.CreateEntry('assets/app.manifest')
                $text = [IO.StreamWriter]::new($entry.Open())
                try { $text.Write($Content) } finally { $text.Dispose() }
            }
        } finally { $writer.Dispose() }
        $buffer.Position = 0
        $reader = [IO.Compression.ZipArchive]::new($buffer, [IO.Compression.ZipArchiveMode]::Read, $true)
        try { Assert-FreshEmbeddedUpdateManifest -Archive $reader -BuildStartedAtMs $BuildStartedAtMs }
        finally { $reader.Dispose() }
    } finally { $buffer.Dispose() }
}
function Assert-FixturePath {
    param([string]$Path)
    $absolute = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    if ($absolute -ne $fixture -and -not $absolute.StartsWith($fixture + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing cleanup outside test fixture: $absolute"
    }
    return $absolute
}
function Remove-FixtureTree {
    param([string]$Path)
    $absolute = Assert-FixturePath $Path
    if (Test-Path -LiteralPath $absolute) { Remove-Item -LiteralPath $absolute -Recurse -Force }
}

try {
    # Match the optimized names and numerical Android attributes in aapt2 output.
    $launchResources = @'
  resource 0x7f050001 color/splashscreen_background
    () #ffffffff
    (night) #ff121212
  resource 0x7f070000 drawable/warehouse_splash_window
    () (file) res/a.xml type=XML
  resource 0x7f070001 drawable/warehouse_splash_version
    (xxxhdpi) (file) res/b.png type=PNG
    (night-xxxhdpi) (file) res/c.png type=PNG
  resource 0x7f110001 style/Theme.App.SplashScreen
    () (style) size=4
      0x01010054=@drawable/warehouse_splash_window
      0x0101062f=@drawable/warehouse_splash_version
      windowSplashScreenAnimatedIcon(0x7f030000)=@drawable/splashscreen_logo
      windowSplashScreenBackground(0x7f030001)=@color/splashscreen_background
  resource 0x7f070002 drawable/splashscreen_logo
'@
    foreach ($density in @('mdpi','hdpi','xhdpi','xxhdpi','xxxhdpi')) {
        foreach ($mode in @('', 'night-')) {
            $launchResources += [Environment]::NewLine + "    ($mode$density) (file) res/$mode$density.png type=PNG"
        }
    }
    $layerTree = @'
  E: layer-list (line=1)
    E: item (line=2)
      A: android:drawable(0x01010199)=@0x7f050001
    E: item (line=3)
      A: android:drawable(0x01010199)=@0x7f070002
    E: item (line=4)
      A: android:drawable(0x01010199)=@0x7f070001
'@
    $readWindow = { param($entry) Assert-True ($entry -ceq 'res/a.xml') 'Wrong optimized XML path'; return $layerTree }
    Test-Case 'launch verification accepts the branded window and returns all packaged files' {
        $files = @(Get-ApkLaunchFiles $launchResources $readWindow)
        Assert-True ($files.Count -eq 13 -and $files -contains 'res/a.xml' -and $files -contains 'res/c.png') 'Incomplete launch files'
        $named = $launchResources.Replace('0x01010054=', 'android:windowBackground(0x01010054)=')
        Assert-True (@(Get-ApkLaunchFiles $named $readWindow).Count -eq 13) 'Named Android resource was not accepted'
    }
    Test-Case 'launch verification rejects a plain background or a missing logo layer' {
        Assert-Throws { Get-ApkLaunchFiles ($launchResources.Replace('@drawable/warehouse_splash_window', '@color/splashscreen_background')) $readWindow } 'Android 11 launch theme'
        Assert-Throws { Get-ApkLaunchFiles $launchResources { $layerTree.Replace('0x7f070002', '0x7f050001') } } 'expected drawable/splashscreen_logo'
        Assert-Throws { Get-ApkLaunchFiles $launchResources { 'E: layer-list' } } 'background, logo and version'
    }
    Test-Case 'launch verification rejects missing night resources and wrong version references' {
        Assert-Throws { Get-ApkLaunchFiles ($launchResources.Replace('res/c.png type=PNG', 'res/c.xml type=XML')) $readWindow } 'warehouse_splash_version (night-xxxhdpi)'
        Assert-Throws { Get-ApkLaunchFiles ($launchResources.Replace('res/night-hdpi.png type=PNG', 'res/bad.xml type=XML')) $readWindow } 'splashscreen_logo (night-hdpi)'
        Assert-Throws { Get-ApkLaunchFiles ($launchResources.Replace('@drawable/warehouse_splash_version', '@drawable/splashscreen_logo')) $readWindow } 'Android 12+ launch theme'
        Assert-Throws { Get-ApkLaunchFiles ($launchResources.Replace('@color/splashscreen_background', '@color/other')) $readWindow } 'Android 12+ launch theme'
    }
    $source = Join-Path $fixture 'source'
    $cache = Join-Path $fixture 'cache'
    New-Item -ItemType Directory -Path (Join-Path $source 'client/android'), (Join-Path $source 'server'), $cache -Force | Out-Null
    foreach ($file in @('package.json', 'client/package.json', 'server/package.json')) { [IO.File]::WriteAllText((Join-Path $source $file), '{}') }
    foreach ($file in @('pnpm-workspace.yaml', 'pnpm-lock.yaml', '.npmrc')) { [IO.File]::WriteAllText((Join-Path $source $file), '') }

    $gradleStub = Join-Path $fixture 'gradlew.bat'
    Test-Case 'Gradle reports incomplete NDK version without copying local paths into the summary' {
        [IO.File]::WriteAllLines($gradleStub, @('@echo off', 'echo ^> [CXX1101] NDK at C:\private path\ndk\27.0.12077973 did not have a source.properties file 1>&2', 'exit /b 1'))
        $message = $null
        try { Invoke-Checked $gradleStub @() } catch { $message = $_.Exception.Message }
        Assert-True ($message -like '*exit 1*NDK 27.0.12077973*source.properties*' -and $message -notlike '*private path*') "Unexpected summary: $message"
    }
    Test-Case 'Gradle identifies a failed NDK install and a JVM metaspace failure' {
        [IO.File]::WriteAllLines($gradleStub, @('@echo off', 'echo "Install NDK (Side by side) 27.0.12077973 v.27.0.12077973" failed.', 'exit /b 1'))
        Assert-Throws { Invoke-Checked $gradleStub @() } 'NDK 27.0.12077973'
        [IO.File]::WriteAllLines($gradleStub, @('@echo off', 'echo ^> Metaspace 1>&2', 'exit /b 1'))
        Assert-Throws { Invoke-Checked $gradleStub @() } 'MaxMetaspaceSize'
    }
    Test-Case 'Gradle success and unrelated failures retain their original exit behavior' {
        [IO.File]::WriteAllLines($gradleStub, @('@echo off', 'echo ^> Metaspace', 'exit /b 0'))
        Invoke-Checked $gradleStub @()
        [IO.File]::WriteAllLines($gradleStub, @('@echo off', 'echo Configured max metaspace is 512 MiB', 'exit /b 7'))
        Assert-Throws { Invoke-Checked $gradleStub @() } 'failed (exit 7). See the build log.'
    }

    Push-Location -LiteralPath $fixture
    try {
        $releaseArgs = @(':app:createReleaseUpdatesResources', '--rerun', ':app:assembleRelease', '--max-workers=2')
        $taskError = "echo Execution failed for task ':app:createReleaseUpdatesResources'."
        $crash = "echo ^> Process 'command 'cmd'' finished with non-zero exit value -1073741819 ^(NTSTATUS 0xC0000005^) 1>&2"
        Test-Case 'Only the failed updates command is retried once with serialized Gradle and a fresh manifest cutoff' {
            [IO.File]::WriteAllLines($gradleStub, @('@echo off', '>>retry.txt echo %*', 'if exist first.flag exit /b 0',
                'echo first>first.flag', $taskError, $crash, 'exit /b 1'))
            $started = Invoke-ReleaseGradle $releaseArgs
            $calls = @(Get-Content -LiteralPath 'retry.txt')
            Assert-True ($calls.Count -eq 2 -and $calls[0] -eq ($releaseArgs -join ' ')) 'Wrong initial Gradle invocation.'
            Assert-True ($calls[1] -eq ':app:createReleaseUpdatesResources --rerun :app:assembleRelease --max-workers=1 --no-parallel') 'Retry lost a task or changed its order.'
            $first = [DateTimeOffset]::new((Get-Item -LiteralPath 'first.flag').LastWriteTimeUtc).ToUnixTimeMilliseconds()
            Assert-True ($started -is [long] -and $started -ge $first) 'Manifest freshness was measured from the failed attempt.'
        }
        Test-Case 'Two consecutive resource crashes fail with the Windows code and stop' {
            [IO.File]::WriteAllLines($gradleStub, @('@echo off', 'echo call>>twice.txt', $taskError, $crash, 'exit /b 1'))
            Assert-Throws { Invoke-ReleaseGradle $releaseArgs } '0xC0000005'
            Assert-True (@(Get-Content -LiteralPath 'twice.txt').Count -eq 2) 'Expected exactly one retry.'
        }
        Test-Case 'Other tasks, normal errors and multiple failures do not retry' {
            foreach ($scenario in @(
                @('echo call>>other.txt', "echo Execution failed for task ':app:compileReleaseKotlin'.", $crash),
                @('echo call>>other.txt', $taskError, "echo ^> Process 'command 'cmd'' finished with non-zero exit value 1"),
                @('echo call>>other.txt', 'echo FAILURE: Build completed with 2 failures.', $taskError, $crash)
            )) {
                [IO.File]::WriteAllLines($gradleStub, (@('@echo off') + $scenario + @('exit /b 1')))
                Assert-Throws { Invoke-ReleaseGradle $releaseArgs } 'exit 1'
            }
            Assert-True (@(Get-Content -LiteralPath 'other.txt').Count -eq 3) 'Unrelated Gradle failures must not retry.'
        }
    } finally { Pop-Location }

    Test-Case 'optional patches are not required build inputs' { Assert-BuildSources $source }
    Test-Case 'an unmarked directory is never claimed or mutated by the APK build' {
        Assert-Throws { Open-AndroidBuildCache $cache $source } 'not an owned APK cache'
        Assert-True (@(Get-ChildItem -LiteralPath $cache -Force).Count -eq 0) 'An unmarked directory was mutated.'
    }
    Test-Case 'a legacy APK cache is claimed once and cannot be used by a second checkout' {
        $marker = Join-Path $cache '.chipmunks-build-cache'
        $owner = Join-Path $cache '.chipmunks-build-cache-owner'
        [IO.File]::WriteAllText($marker, 'chipmunks-android-build-v1')
        Assert-AndroidBuildCacheOwnership $cache $source
        Assert-True (-not [IO.File]::Exists($owner)) 'Read-only cache validation changed the legacy cache.'
        $lease = Open-AndroidBuildCache $cache $source
        try {
            Assert-True ([IO.File]::ReadAllText($owner) -eq $source) 'The cache did not record its owner.'
            Assert-Throws { Open-AndroidBuildCache (Join-Path $cache '.') $source } 'Another APK build is using this buildRoot'
        } finally { $lease.Dispose() }
        Assert-Throws { Open-AndroidBuildCache $cache (Join-Path $fixture 'another-checkout') } 'another project checkout'
        $lease = Open-AndroidBuildCache $cache $source
        $lease.Dispose()
    }
    Test-Case 'a new APK cache becomes visible with its marker and owner' {
        $newCache = Join-Path $fixture 'new-cache'
        $lease = Open-AndroidBuildCache $newCache $source
        try {
            Assert-True ([IO.File]::ReadAllText((Join-Path $newCache '.chipmunks-build-cache')) -eq 'chipmunks-android-build-v1') 'Missing valid cache marker.'
            Assert-True ([IO.File]::ReadAllText((Join-Path $newCache '.chipmunks-build-cache-owner')) -eq $source) 'Missing cache owner.'
        } finally { $lease.Dispose() }
    }
    Test-Case 'OTA runtime generation writes only inside the selected cache' {
        $generator = Join-Path $PSScriptRoot 'ota-runtime.cjs'
        $cacheResources = Join-Path $cache 'client/android/app/src/main/res/values'
        New-Item -ItemType Directory -Path $cacheResources -Force | Out-Null
        $sourceRuntime = Join-Path (Split-Path $PSScriptRoot -Parent) 'client/ota-runtime.json'
        $sourceResource = Join-Path (Split-Path $PSScriptRoot -Parent) 'client/android/app/src/main/res/values/warehouse_ota.xml'
        $originalHashes = @(Get-FileHash -LiteralPath $sourceRuntime, $sourceResource | ForEach-Object Hash)
        $runtime = & node $generator --prepare --root $cache
        Assert-True ($LASTEXITCODE -eq 0 -and $runtime -match '^android-[0-9a-f]{32}$') 'Could not generate the cache runtime.'
        $cacheRuntime = Get-Content -Raw -LiteralPath (Join-Path $cache 'client/ota-runtime.json') | ConvertFrom-Json
        Assert-True ($cacheRuntime.runtimeVersion -eq $runtime) 'The cache runtime metadata is incorrect.'
        Assert-True ([IO.File]::ReadAllText((Join-Path $cacheResources 'warehouse_ota.xml')).Contains($runtime)) 'The cache runtime resource is incorrect.'
        $sourceHashes = @(Get-FileHash -LiteralPath $sourceRuntime, $sourceResource | ForEach-Object Hash)
        Assert-True (-not (Compare-Object $originalHashes $sourceHashes)) 'The generated source runtime was modified.'
    }
    Test-Case 'APK release validates embedded update identity and build time' {
        $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $buildStart = $now - 1000
        $id = [Guid]::NewGuid().ToString('D')
        Test-EmbeddedManifest (@{ id = $id; commitTime = $now } | ConvertTo-Json -Compress) $buildStart
        Assert-Throws { Test-EmbeddedManifest (@{ id = $id; commitTime = $buildStart - 1 } | ConvertTo-Json -Compress) $buildStart } 'timestamp is outside this build'
        Assert-Throws { Test-EmbeddedManifest (@{ id = $id; commitTime = $now + 60000 } | ConvertTo-Json -Compress) $buildStart } 'timestamp is outside this build'
        Assert-Throws { Test-EmbeddedManifest (@{ id = 'invalid'; commitTime = $now } | ConvertTo-Json -Compress) $buildStart } 'invalid ID or timestamp'
        Assert-Throws { Test-EmbeddedManifest '' $buildStart } 'missing its embedded Expo update manifest'
    }
    Test-Case 'missing optional patches succeed and reset stale exit code' {
        $global:LASTEXITCODE = 16
        Sync-BuildSourceFolder $source $cache 'patches'
        Assert-True ($LASTEXITCODE -eq 0) 'Missing optional folder retained a failing exit code.'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $cache 'patches'))) 'Missing patches created an unnecessary cache folder.'
    }
    Test-Case 'existing patches mirror files and remove obsolete cached files' {
        New-Item -ItemType Directory -Path (Join-Path $source 'patches'), (Join-Path $cache 'patches') | Out-Null
        [IO.File]::WriteAllText((Join-Path $source 'patches/current.patch'), 'current patch contents')
        [IO.File]::WriteAllText((Join-Path $cache 'patches/obsolete.patch'), 'obsolete')
        Sync-BuildSourceFolder $source $cache 'patches'
        Assert-True ((Get-Content -Raw -LiteralPath (Join-Path $cache 'patches/current.patch')) -eq 'current patch contents') 'Patch was not copied intact.'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $cache 'patches/obsolete.patch'))) 'Obsolete cached patch survived mirror.'
    }
    Test-Case 'removing optional source patches removes stale cache patches' {
        Remove-FixtureTree (Join-Path $source 'patches')
        Sync-BuildSourceFolder $source $cache 'patches'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $cache 'patches'))) 'Stale cached patch folder survived.'
    }
    Test-Case 'missing required client source is rejected' {
        Assert-Throws { Sync-BuildSourceFolder (Join-Path $fixture 'missing-source') $cache 'client' } 'Missing required source directory: client'
    }
    Test-Case 'missing Android source is rejected by preflight' {
        Remove-FixtureTree (Join-Path $source 'client/android')
        try { Assert-Throws { Assert-BuildSources $source } 'Missing required build input: client/android' }
        finally { New-Item -ItemType Directory -Path (Join-Path $source 'client/android') | Out-Null }
    }
    foreach ($manifest in @('package.json', 'client/package.json', 'server/package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml')) {
        Test-Case "missing patches referenced by $manifest are rejected" {
            $path = Join-Path $source $manifest
            $original = [IO.File]::ReadAllText($path)
            try {
                $content = if ($manifest.EndsWith('.json')) { '{"pnpm":{"patchedDependencies":{"demo@1.0.0":"patches/demo.patch"}}}' } else { "patchedDependencies:`n  demo@1.0.0: patches/demo.patch`n" }
                [IO.File]::WriteAllText($path, $content)
                Assert-Throws { Assert-BuildSources $source } "Missing patches directory referenced by $manifest"
            } finally { [IO.File]::WriteAllText($path, $original) }
        }
    }
    Test-Case 'redirected cache patch folder is rejected without touching its target' {
        $redirected = Join-Path $fixture 'redirect-target'
        $junction = Join-Path $cache 'patches'
        New-Item -ItemType Directory -Path $redirected | Out-Null
        [IO.File]::WriteAllText((Join-Path $redirected 'sentinel.txt'), 'preserve')
        New-Item -ItemType Junction -Path $junction -Target $redirected | Out-Null
        try {
            Assert-Throws { Sync-BuildSourceFolder $source $cache 'patches' } 'Refusing a redirected build directory'
            Assert-True ((Get-Content -Raw -LiteralPath (Join-Path $redirected 'sentinel.txt')) -eq 'preserve') 'Redirect target was altered.'
        } finally {
            # Delete the junction itself, never traverse its target (also safe on Windows PowerShell 5.1).
            $safeJunction = Assert-FixturePath $junction
            [IO.Directory]::Delete($safeJunction)
        }
    }
    Test-Case 'obsolete cached patches with a nested junction are left intact' {
        $redirected = Join-Path $fixture 'nested-redirect-target'
        $patches = Join-Path $cache 'patches'
        $junction = Join-Path $patches 'nested-link'
        New-Item -ItemType Directory -Path $redirected, $patches | Out-Null
        [IO.File]::WriteAllText((Join-Path $redirected 'sentinel.txt'), 'preserve')
        New-Item -ItemType Junction -Path $junction -Target $redirected | Out-Null
        try {
            Assert-Throws { Sync-BuildSourceFolder $source $cache 'patches' } 'cached patches containing a link'
            Assert-True ([IO.File]::ReadAllText((Join-Path $redirected 'sentinel.txt')) -eq 'preserve') 'A nested link target was altered.'
        } finally { [IO.Directory]::Delete((Assert-FixturePath $junction)) }
    }
    Write-Host "PASSED: $passed source synchronization checks (PowerShell $($PSVersionTable.PSVersion)). No APK build was started."
} finally {
    Remove-FixtureTree $fixture
}
