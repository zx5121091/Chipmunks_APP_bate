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
} finally {
    $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([IO.Path]::DirectorySeparatorChar)
    if ([IO.Path]::GetDirectoryName($root) -eq $tempRoot -and
        [IO.Path]::GetFileName($root) -match '^cw-publication-test-[0-9a-f]{32}$' -and [IO.Directory]::Exists($root)) {
        [IO.Directory]::Delete($root, $true)
    }
}
