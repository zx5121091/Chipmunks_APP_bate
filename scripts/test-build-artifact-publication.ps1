$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'build-artifact-publication.ps1')

$root = Join-Path ([IO.Path]::GetTempPath()) ('cw-publication-test-' + [Guid]::NewGuid().ToString('N'))
$source = Join-Path $root 'source'
$output = Join-Path $root 'output'
$directory = Join-Path $output '.chipmunks-publication-sync'
$older = Join-Path $output 'existing.bin'
$added = Join-Path $output 'new.bin'

function Assert-Content($path, $expected) {
    if ([IO.File]::ReadAllText($path) -ne $expected) { throw "Unexpected content at $path" }
}

function New-ApkFixture([string]$Stamp) {
    $name = "warehouse_V1_arm64_$Stamp.apk"
    $content = [ordered]@{}
    $content[$name] = "APK fixture $Stamp"
    [IO.File]::WriteAllText((Join-Path $source $name), $content[$name])
    $hash = (Get-BuildPublicationHash (Join-Path $source $name)).ToLowerInvariant()
    $content["$name.sha256"] = "$hash  $name`n"
    $content["$name.verification.json"] = ConvertTo-Json @{ file = $name; sha256 = $hash; buildId = $taskId; version = 'V1'; length = $content[$name].Length }
    $content["$Stamp-verification.txt"] = "SHA256=$hash`n"
    $content['ota-baseline.json'] = ConvertTo-Json @{ version = 'V1'; runtimeVersion = 'android-' + ('a' * 32); stamp = $Stamp }
    foreach ($key in $content.Keys) {
        $path = Join-Path $source $key
        [IO.File]::WriteAllText($path, $content[$key])
        @{ Name = $key; Source = $path; ExpectedHash = Get-BuildPublicationHash $path }
    }
}

try {
    [IO.Directory]::CreateDirectory($source) | Out-Null
    [IO.Directory]::CreateDirectory($output) | Out-Null
    $first = Join-Path $source 'existing.bin'
    $second = Join-Path $source 'new.bin'
    [IO.File]::WriteAllText($first, 'new version')
    [IO.File]::WriteAllText($second, 'new file')
    [IO.File]::WriteAllText($older, 'original version')
    $oldHash = Get-BuildPublicationHash $older
    $newHash = Get-BuildPublicationHash $first
    $files = @(@{ Source = $first; Name = 'existing.bin'; ExpectedHash = $newHash }, @{ Source = $second; Name = 'new.bin' })
    $entries = @(@{ name = 'existing.bin'; newHash = $newHash; oldHash = $oldHash },
        @{ name = 'new.bin'; newHash = (Get-BuildPublicationHash $second); oldHash = $null })

    Publish-BuildArtifactSet -OutputDirectory $output -Kind sync -Files $files
    Assert-Content $older 'new version'
    Assert-Content $added 'new file'
    if (Test-Path -LiteralPath $directory) { throw 'Committed journal remains after normal publication.' }
    Write-Output 'PASS complete publication'

    [IO.Directory]::CreateDirectory($directory) | Out-Null
    [IO.File]::WriteAllText((Join-Path $directory '0.old'), 'original version')
    Write-BuildPublicationMarker (Join-Path $directory 'journal.json') (ConvertTo-Json -InputObject $entries -Compress)
    Repair-BuildArtifactPublication -OutputDirectory $output -Kind sync
    Assert-Content $older 'original version'
    if (Test-Path -LiteralPath $added) { throw 'Rollback retained a new file from an uncommitted set.' }
    Write-Output 'PASS interrupted publication rollback'

    Publish-BuildArtifactSet -OutputDirectory $output -Kind sync -Files $files
    [IO.Directory]::CreateDirectory($directory) | Out-Null
    Write-BuildPublicationMarker (Join-Path $directory 'journal.json') (ConvertTo-Json -InputObject $entries -Compress)
    Write-BuildPublicationMarker (Join-Path $directory 'committed') 'verified'
    Repair-BuildArtifactPublication -OutputDirectory $output -Kind sync
    Assert-Content $older 'new version'
    Assert-Content $added 'new file'
    if (Test-Path -LiteralPath $directory) { throw 'Recovered journal remains.' }
    Write-Output 'PASS cleanup of a committed interrupted publication'

    [IO.File]::WriteAllText($first, 'modified after verification')
    try { Publish-BuildArtifactSet -OutputDirectory $output -Kind sync -Files $files; throw 'Expected a hash validation failure.' }
    catch { if ($_.Exception.Message -notlike '*no longer matches its verification*') { throw } }
    Assert-Content $older 'new version'
    Write-Output 'PASS changed build source refused before final files change'

    $taskId = [Guid]::NewGuid().ToString('N')
    $oldApk = @(New-ApkFixture '20261210_210000')
    Publish-BuildArtifactSet -OutputDirectory $output -Kind apk -ApkBuildId $taskId -Files $oldApk
    $oldBaseline = [IO.File]::ReadAllText((Join-Path $output 'ota-baseline.json'))
    $next = @(New-ApkFixture '20261210_180000_005')
    $foreign = Join-Path $output 'manual-copy.apk'
    [IO.File]::WriteAllText($foreign, 'keep')
    $handCopy = Join-Path $output 'warehouse_V1_arm64_20261210_100001.apk'
    [IO.File]::WriteAllText($handCopy, 'keep')
    $sha = $next | Where-Object { $_.Name -like '*.sha256' }
    [IO.File]::WriteAllText($sha.Source, 'mismatched fixture checksum')
    $sha.ExpectedHash = Get-BuildPublicationHash $sha.Source
    try { Publish-BuildArtifactSet -OutputDirectory $output -Kind apk -Files $next; throw 'Expected rollback.' }
    catch { if ($_.Exception.Message -notlike '*metadata does not match*') { throw } }
    Assert-Content (Join-Path $output 'ota-baseline.json') $oldBaseline
    foreach ($file in $oldApk) {
        if ((Get-BuildPublicationHash (Join-Path $output $file.Name)) -ne $file.ExpectedHash) { throw 'Previous delivery changed.' }
    }
    if (Test-Path -LiteralPath (Join-Path $output $next[0].Name)) { throw 'Rejected APK remained.' }
    Write-Output 'PASS mismatched APK sidecar rolls back new delivery and preserves old APK and baseline'

    $next = @(New-ApkFixture '20261210_180000_005')
    $locked = [IO.File]::Open((Join-Path $output $oldApk[0].Name), 'Open', 'Read', 'Read')
    try { Publish-BuildArtifactSet -OutputDirectory $output -Kind apk -ApkBuildId $taskId -Files $next }
    finally { $locked.Dispose() }
    if (!(Test-Path -LiteralPath (Join-Path $output $oldApk[0].Name))) { throw 'In-use APK was removed.' }
    $journalEntries = @($next | ForEach-Object { @{ name = $_.Name; newHash = $_.ExpectedHash; oldHash = $null } })
    $apkJournal = Join-Path $output '.chipmunks-publication-apk'
    [IO.Directory]::CreateDirectory($apkJournal) | Out-Null
    Write-BuildPublicationMarker (Join-Path $apkJournal 'journal.json') (ConvertTo-Json -InputObject $journalEntries -Compress)
    Write-BuildPublicationMarker (Join-Path $apkJournal 'committed') 'verified'
    Repair-BuildArtifactPublication -OutputDirectory $output -Kind apk
    foreach ($file in $oldApk) {
        if ($file.Name -ne 'ota-baseline.json' -and (Test-Path -LiteralPath (Join-Path $output $file.Name))) { throw 'Old APK set survived recovery.' }
    }
    Write-Output 'PASS locked old APK defers pruning and committed recovery retries it'

    $last = @(New-ApkFixture '20261210_170000_001')
    Publish-BuildArtifactSet -OutputDirectory $output -Kind apk -ApkBuildId $taskId -Files $last
    foreach ($file in $last) {
        if ((Get-BuildPublicationHash (Join-Path $output $file.Name)) -ne $file.ExpectedHash) { throw 'Newest successful delivery incomplete.' }
    }
    foreach ($file in $next) {
        if ($file.Name -ne 'ota-baseline.json' -and (Test-Path -LiteralPath (Join-Path $output $file.Name))) { throw 'Old APK set survived.' }
    }
    Assert-Content $foreign 'keep'
    Assert-Content $handCopy 'keep'
    Write-Output 'PASS latest successful delivery wins regardless of timestamp, retaining its baseline and unrelated files'
} finally {
    $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([IO.Path]::DirectorySeparatorChar)
    if ([IO.Path]::GetDirectoryName($root) -eq $tempRoot -and
        [IO.Path]::GetFileName($root) -match '^cw-publication-test-[0-9a-f]{32}$' -and [IO.Directory]::Exists($root)) {
        [IO.Directory]::Delete($root, $true)
    }
}
