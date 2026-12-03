param([string]$RecoverRepository)

function Get-BuildPublicationHash([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if ($null -eq $item) { return $null }
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Unsafe build publication file: $Path"
    }
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256 -ErrorAction Stop).Hash
}

function Copy-BuildPublicationFile([string]$Source, [string]$Destination) {
    $inputStream = [IO.File]::OpenRead($Source)
    try {
        $outputStream = [IO.File]::Open($Destination, 'CreateNew', 'Write', 'None')
        try { $inputStream.CopyTo($outputStream); $outputStream.Flush($true) }
        finally { $outputStream.Dispose() }
    } finally { $inputStream.Dispose() }
}

function Write-BuildPublicationMarker([string]$Path, [string]$Value) {
    $temporaryPath = $Path + '.part'
    $stream = [IO.File]::Open($temporaryPath, 'CreateNew', 'Write', 'None')
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($Value)
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush($true)
    } finally { $stream.Dispose() }
    [IO.File]::Move($temporaryPath, $Path)
}

function Assert-BuildPublicationName([string]$Name) {
    if (!$Name -or $Name -in @('.', '..') -or $Name.EndsWith('.') -or $Name.EndsWith(' ') -or
        $Name.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0 -or $Name -match '[/\\:]' -or
        $Name.StartsWith('.chipmunks-publication-', [StringComparison]::OrdinalIgnoreCase)) {
        throw "Invalid build publication file name: $Name"
    }
}

function Assert-BuildPublicationDirectory([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Unsafe build publication directory: $Path"
    }
}

function Set-BuildPublicationFile([string]$Source, [string]$Destination, [string]$Displaced) {
    if ([IO.File]::Exists($Destination)) { [IO.File]::Replace($Source, $Destination, $Displaced) }
    else { [IO.File]::Move($Source, $Destination) }
}

function Clear-BuildPublicationDirectory([string]$Directory) {
    # Only remove regular files belonging to this reserved transaction directory.
    $members = @(Get-ChildItem -LiteralPath $Directory -Force -ErrorAction Stop)
    foreach ($member in $members) {
        if ($member.PSIsContainer -or ($member.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            $member.Name -notmatch '^(?:journal\.json(?:\.part)?|committed(?:\.part)?|\d+\.(?:new|old|replaced|restore|discarded))$') {
            throw "Unexpected entry in build publication recovery directory: $($member.FullName)"
        }
    }
    # Remove the journal first, after the caller has verified the final state.
    # If cleanup is interrupted the remaining files can be safely discarded.
    [IO.File]::Delete((Join-Path $Directory 'journal.json'))
    foreach ($member in $members) { [IO.File]::Delete($member.FullName) }
    [IO.Directory]::Delete($Directory)
}

function Repair-BuildArtifactPublication {
    param([Parameter(Mandatory)][string]$OutputDirectory, [Parameter(Mandatory)][ValidateSet('apk','sync')][string]$Kind)

    $directory = Join-Path $OutputDirectory ".chipmunks-publication-$Kind"
    if (!(Test-Path -LiteralPath $directory)) { return }
    Assert-BuildPublicationDirectory $OutputDirectory
    Assert-BuildPublicationDirectory $directory
    $journal = Join-Path $directory 'journal.json'
    if (!(Get-BuildPublicationHash $journal)) { Clear-BuildPublicationDirectory $directory; return }
    $parsed = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($journal)) -ErrorAction Stop
    $entries = @($parsed)
    if ($entries.Count -lt 1 -or $entries.Count -gt 16) { throw "Invalid build publication journal: $journal" }
    $committed = Get-BuildPublicationHash (Join-Path $directory 'committed')
    $names = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($entry in $entries) {
        Assert-BuildPublicationName $entry.name
        if (!$names.Add($entry.name) -or $entry.newHash -notmatch '^[A-F0-9]{64}$' -or
            ($entry.oldHash -and $entry.oldHash -notmatch '^[A-F0-9]{64}$')) { throw "Invalid build publication journal: $journal" }
    }
    for ($i = $entries.Count - 1; $i -ge 0; $i--) {
        $entry = $entries[$i]
        $destination = Join-Path $OutputDirectory $entry.name
        $actual = Get-BuildPublicationHash $destination
        if ($committed) {
            if ($actual -ne $entry.newHash) { throw "Committed build publication changed: $destination" }
            continue
        }
        if ($actual -eq $entry.oldHash) { continue }
        if ($actual -and $actual -ne $entry.newHash) { throw "Build publication file changed during recovery: $destination" }
        if (!$entry.oldHash) { [IO.File]::Delete($destination); continue }

        $backup = Join-Path $directory "$i.old"
        if ((Get-BuildPublicationHash $backup) -ne $entry.oldHash) { throw "Invalid build publication rollback backup: $backup" }
        $restore = Join-Path $directory "$i.restore"
        $discarded = Join-Path $directory "$i.discarded"
        foreach ($path in @($restore, $discarded)) {
            if (Get-BuildPublicationHash $path) { [IO.File]::Delete($path) }
        }
        Copy-BuildPublicationFile $backup $restore
        Set-BuildPublicationFile $restore $destination $discarded
        if ((Get-BuildPublicationHash $destination) -ne $entry.oldHash) { throw "Build publication rollback verification failed: $destination" }
    }
    Clear-BuildPublicationDirectory $directory
}

function Publish-BuildArtifactSet {
    param([Parameter(Mandatory)][string]$OutputDirectory, [Parameter(Mandatory)][ValidateSet('apk','sync')][string]$Kind,
        [Parameter(Mandatory)][ValidateCount(1,16)][object[]]$Files)

    [IO.Directory]::CreateDirectory($OutputDirectory) | Out-Null
    Assert-BuildPublicationDirectory $OutputDirectory
    Repair-BuildArtifactPublication -OutputDirectory $OutputDirectory -Kind $Kind
    $directory = Join-Path $OutputDirectory ".chipmunks-publication-$Kind"
    [IO.Directory]::CreateDirectory($directory) | Out-Null
    $entries = @()
    $names = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    try {
        for ($i = 0; $i -lt $Files.Count; $i++) {
            $file = $Files[$i]
            Assert-BuildPublicationName $file.Name
            if (!$names.Add($file.Name)) { throw "Duplicate build publication file: $($file.Name)" }
            $newHash = Get-BuildPublicationHash $file.Source
            if (!$newHash) { throw "Missing staged build file: $($file.Source)" }
            if (($file -is [Collections.IDictionary]) -and $file.Contains('ExpectedHash') -and $newHash -ne $file.ExpectedHash) {
                throw "Staged build file no longer matches its verification: $($file.Source)"
            }
            $staged = Join-Path $directory "$i.new"
            Copy-BuildPublicationFile $file.Source $staged
            if ((Get-BuildPublicationHash $staged) -ne $newHash) { throw "Staged build file changed: $($file.Source)" }
            $destination = Join-Path $OutputDirectory $file.Name
            $oldHash = Get-BuildPublicationHash $destination
            if ($oldHash) {
                $backup = Join-Path $directory "$i.old"
                Copy-BuildPublicationFile $destination $backup
                if ((Get-BuildPublicationHash $backup) -ne $oldHash) { throw "Existing build file changed: $destination" }
            }
            $entries += @{ name = $file.Name; newHash = $newHash; oldHash = $oldHash }
        }
        Write-BuildPublicationMarker (Join-Path $directory 'journal.json') (ConvertTo-Json -InputObject $entries -Compress)
        for ($i = 0; $i -lt $entries.Count; $i++) {
            $entry = $entries[$i]
            $destination = Join-Path $OutputDirectory $entry.name
            if ((Get-BuildPublicationHash $destination) -ne $entry.oldHash) { throw "Existing build file changed: $destination" }
            Set-BuildPublicationFile (Join-Path $directory "$i.new") $destination (Join-Path $directory "$i.replaced")
        }
        foreach ($entry in $entries) {
            if ((Get-BuildPublicationHash (Join-Path $OutputDirectory $entry.name)) -ne $entry.newHash) {
                throw "Final build file failed verification: $($entry.name)"
            }
        }
        Write-BuildPublicationMarker (Join-Path $directory 'committed') 'verified'
    } catch {
        $publicationError = $_
        try { Repair-BuildArtifactPublication -OutputDirectory $OutputDirectory -Kind $Kind }
        catch { throw "Build publication failed: $publicationError Recovery files were retained at $directory. Recovery error: $_" }
        throw $publicationError
    }
    try { Clear-BuildPublicationDirectory $directory }
    catch { Write-Warning "Build delivered. Recovery files will be cleaned on the next build: $directory" }
}

if ($RecoverRepository) {
    $ErrorActionPreference = 'Stop'
    $root = [IO.Path]::GetFullPath($RecoverRepository)
    $failures = @()
    foreach ($target in @(@{ Kind = 'apk'; Output = 'dist/apk'; Logs = 'logs/android-build' },
        @{ Kind = 'sync'; Output = 'scripts/dist'; Logs = 'logs/sync-build' })) {
        $output = Join-Path $root $target.Output
        if (!(Test-Path -LiteralPath (Join-Path $output ('.chipmunks-publication-' + $target.Kind)))) { continue }
        $lease = $null
        try {
            $logDirectory = Join-Path $root $target.Logs
            [IO.Directory]::CreateDirectory($logDirectory) | Out-Null
            $lease = [IO.File]::Open((Join-Path $logDirectory 'build.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
            Repair-BuildArtifactPublication -OutputDirectory $output -Kind $target.Kind
        } catch { $failures += ($target.Kind + ': ' + $_.Exception.Message) }
        finally { if ($lease) { $lease.Dispose() } }
    }
    if ($failures.Count) { throw ($failures -join [Environment]::NewLine) }
}
