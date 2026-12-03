param(
  [string]$BackendBaseUrl = '',
  [int]$Port = 19006,
  [int]$ProxyPort = 19007,
  [switch]$NoProxy,
  [switch]$NoOpen,
  [switch]$ClearCache,
  [switch]$Managed,
  [ValidateRange(1, 4)][int]$MaxWorkers = 2,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$DefaultBackendBaseUrl = 'https://erp.chipmunks.fun'
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$ClientDir = Join-Path $RepoRoot 'client'
$Url = 'http://localhost:{0}' -f $Port
$ProxyUrl = 'http://localhost:{0}' -f $ProxyPort
$ProxyScript = Join-Path $PSScriptRoot 'local-backend-proxy.mjs'
$ProxyLogPath = Join-Path $RepoRoot 'client\.local-backend-proxy.log'
$ProxyErrorLogPath = Join-Path $RepoRoot 'client\.local-backend-proxy.err.log'
$BrowserStatusLogPath = Join-Path $ClientDir '.local-web-preview-browser.log'
$repoHash = [Security.Cryptography.SHA256]::Create()
try {
  $PreviewProject = [BitConverter]::ToString($repoHash.ComputeHash([Text.Encoding]::UTF8.GetBytes(
    $RepoRoot.Path.TrimEnd([IO.Path]::DirectorySeparatorChar).ToUpperInvariant()))).Replace('-', '')
} finally { $repoHash.Dispose() }
if ($Managed -and $env:CHIPMUNKS_WEB_PREVIEW_LOG_DIRECTORY) {
  $previewLogDirectory = $env:CHIPMUNKS_WEB_PREVIEW_LOG_DIRECTORY
  [IO.Directory]::CreateDirectory($previewLogDirectory) | Out-Null
  $ProxyLogPath = Join-Path $previewLogDirectory 'proxy.log'
  $ProxyErrorLogPath = Join-Path $previewLogDirectory 'proxy.err.log'
}
$LocalEnvPath = Join-Path $RepoRoot '.env.local'
$ErpProxyConfigPath = Join-Path $RepoRoot 'server\erp-proxy.config.json'

if (Test-Path -LiteralPath $LocalEnvPath) {
  Get-Content -LiteralPath $LocalEnvPath | ForEach-Object {
    $line = $_.Trim()
    if (-not $line -or $line.StartsWith('#') -or -not $line.Contains('=')) {
      return
    }

    $name, $value = $line.Split('=', 2)
    $name = $name.Trim()
    $value = $value.Trim().Trim('"').Trim("'")
    if ($name -and -not [Environment]::GetEnvironmentVariable($name, 'Process')) {
      [Environment]::SetEnvironmentVariable($name, $value, 'Process')
    }
  }
}

function Test-LocalPort {
  param([int]$TargetPort)

  foreach ($listener in [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()) {
    if ($listener.Port -eq $TargetPort -and ([Net.IPAddress]::IsLoopback($listener.Address) -or
        $listener.Address.Equals([Net.IPAddress]::Any) -or $listener.Address.Equals([Net.IPAddress]::IPv6Any))) { return $true }
  }
  return $false
}

function Get-PreviewSession {
  param([int]$TargetPort, [string]$Project, [switch]$Proxy)

  $probeHosts = if ($Proxy) { '127.0.0.1' } else { '127.0.0.1', '[::1]' }
  foreach ($probeHost in $probeHosts) {
    $request = [System.Net.HttpWebRequest]::Create(('http://{0}:{1}/_chipmunks/preview' -f $probeHost, $TargetPort))
    if (!$Proxy) { $request.Host = 'localhost:{0}' -f $TargetPort }
    $request.Proxy = $null
    $request.Timeout = 1500
    $request.ReadWriteTimeout = 1500
    $request.AllowAutoRedirect = $false
    try {
      $response = [System.Net.HttpWebResponse]$request.GetResponse()
      try {
        if ($response.StatusCode -ne [System.Net.HttpStatusCode]::OK -or $response.Headers['X-Chipmunks-Preview-Project'] -ne $Project) { continue }
        $expectedType = if ($Proxy) { 'application/json' } else { 'text/html' }
        if (!$response.ContentType.StartsWith($expectedType, [StringComparison]::OrdinalIgnoreCase)) { continue }
        $session = $response.Headers['X-Chipmunks-Preview-Session']
        if ($session -match '^[0-9a-f]{32}$') { return $session }
      } finally {
        $response.Close()
      }
    } catch [System.Net.WebException] {
      if ($_.Exception.Response) { $_.Exception.Response.Close() }
    }
  }
}

$ResolvedBackendBaseUrl = $BackendBaseUrl.Trim()
if (-not $ResolvedBackendBaseUrl) {
  $ResolvedBackendBaseUrl = $env:EXPO_PUBLIC_BACKEND_BASE_URL
  if ($ResolvedBackendBaseUrl) {
    $ResolvedBackendBaseUrl = $ResolvedBackendBaseUrl.Trim()
  }
}
if (-not $ResolvedBackendBaseUrl) {
  $ResolvedBackendBaseUrl = $env:CHANJET_PROXY_TARGET_WUXI_DUNENG
  if ($ResolvedBackendBaseUrl) {
    $ResolvedBackendBaseUrl = $ResolvedBackendBaseUrl.Trim()
  }
}
if (-not $ResolvedBackendBaseUrl -and (Test-Path -LiteralPath $ErpProxyConfigPath)) {
  try {
    $proxyConfig = Get-Content -LiteralPath $ErpProxyConfigPath -Raw | ConvertFrom-Json
    $ResolvedBackendBaseUrl = [string]$proxyConfig.targets.'wuxi-duneng'
    if ($ResolvedBackendBaseUrl) {
      $ResolvedBackendBaseUrl = $ResolvedBackendBaseUrl.Trim()
    }
  } catch {
    Write-Host 'ERP proxy config is invalid: server\erp-proxy.config.json' -ForegroundColor Red
    exit 1
  }
}
if (-not $ResolvedBackendBaseUrl) {
  $ResolvedBackendBaseUrl = $DefaultBackendBaseUrl
}
if (-not [Uri]::IsWellFormedUriString($ResolvedBackendBaseUrl, [UriKind]::Absolute) -or
    ([Uri]$ResolvedBackendBaseUrl).Scheme -notin @('http','https') -or ([Uri]$ResolvedBackendBaseUrl).UserInfo) {
  throw 'ERP backend must be an HTTP(S) address without embedded credentials.'
}

$FrontendBackendBaseUrl = $ResolvedBackendBaseUrl
if (-not $NoProxy) {
  $FrontendBackendBaseUrl = $ProxyUrl
}

$env:EXPO_PUBLIC_BACKEND_BASE_URL = $FrontendBackendBaseUrl
$env:EXPO_PUBLIC_ERP_WUXI_DUNENG_BASE_URL = $FrontendBackendBaseUrl
$env:EXPO_PUBLIC_ERP_SHANGHAI_CHIPMUNK_BASE_URL = $FrontendBackendBaseUrl
$proxyAccessKey = if ($env:EXPO_PUBLIC_BACKEND_ACCESS_KEY) { $env:EXPO_PUBLIC_BACKEND_ACCESS_KEY } else { $env:BACKEND_ACCESS_KEY }
$env:BACKEND_ACCESS_KEY = $env:BACKEND_ADMIN_KEY = $env:EXPO_PUBLIC_BACKEND_ACCESS_KEY = $null
$env:CHIPMUNKS_WEB_PREVIEW_ACCESS_KEY = $null
$env:EXPO_NO_DOTENV = '1'
$env:EXPO_OFFLINE = '1'
$env:CHIPMUNKS_WEB_PREVIEW_PROJECT = $PreviewProject

$expoArgs = @('exec', 'expo', 'start', '--web', '--localhost', '--port', [string]$Port, '--max-workers', [string]$MaxWorkers)
$LocalExpoCli = Join-Path $ClientDir 'node_modules/expo/bin/cli'
$UseDirectExpo = $Managed -and (Test-Path -LiteralPath $LocalExpoCli -PathType Leaf)
if ($Managed) {
  if (-not $env:CHIPMUNKS_WEB_PREVIEW_SESSION -and -not $DryRun) { throw 'Managed preview session is missing.' }
} else {
  $env:CHIPMUNKS_WEB_PREVIEW_SESSION = [guid]::NewGuid().ToString('N')
}
$env:BROWSER = 'none'
if ($ClearCache) {
  $expoArgs += '--clear'
}

Write-Host ''
Write-Host 'Palm Warehouse local Web preview' -ForegroundColor Cyan
Write-Host ('URL: {0}' -f $Url)
Write-Host ('Frontend backend: {0}' -f $FrontendBackendBaseUrl)
if (-not $NoProxy) {
  Write-Host ('Proxy target: {0}' -f $ResolvedBackendBaseUrl)
}
Write-Host ''

if ($DryRun) {
  Write-Host ('Working directory: {0}' -f $ClientDir)
  if (-not $NoProxy) {
    Write-Host ('Proxy command: node "{0}" --target "{1}" --port {2} --preview-port {3}' -f $ProxyScript, $ResolvedBackendBaseUrl, $ProxyPort, $Port)
  }
  if ($UseDirectExpo) {
    Write-Host ('Command: node "{0}" {1}' -f $LocalExpoCli, (($expoArgs | Select-Object -Skip 2) -join ' '))
  } else {
    Write-Host ('Command: pnpm {0}' -f ($expoArgs -join ' '))
  }
  exit 0
}

if (Test-LocalPort -TargetPort $Port) {
  $runningSession = Get-PreviewSession -TargetPort $Port -Project $PreviewProject
  if ($Managed -or !$runningSession -or
      (!$NoProxy -and (Get-PreviewSession -TargetPort $ProxyPort -Project $PreviewProject -Proxy) -ne $runningSession)) {
    throw "Preview port $Port is occupied by a different or incomplete preview. Stop its owner before retrying."
  }
  Write-Host ('{0} is already running for this project.' -f $Url) -ForegroundColor Yellow
  if (-not $NoOpen) { Start-Process $Url }
  exit 0
}

$nodeCommand = (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $nodeCommand -and $Managed) {
  $cachedNode = Join-Path $env:LOCALAPPDATA 'ChipmunksBuildTools/node/node-v22.23.1-win-x64/node.exe'
  if (Test-Path -LiteralPath $cachedNode -PathType Leaf) { $nodeCommand = $cachedNode }
}
if (-not $nodeCommand) {
  Write-Host 'node was not found. Please install Node.js first.' -ForegroundColor Red
  exit 1
}

$env:PATH = (Split-Path $nodeCommand -Parent) + ';' + $env:PATH
$pnpmCommand = (Get-Command pnpm.cmd -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $pnpmCommand -and $Managed) {
  $cachedPnpm = Join-Path $env:LOCALAPPDATA 'ChipmunksBuildTools/bin/pnpm.cmd'
  if (Test-Path -LiteralPath $cachedPnpm -PathType Leaf) {
    $pnpmCommand = $cachedPnpm
    $env:COREPACK_HOME = Join-Path $env:LOCALAPPDATA 'ChipmunksBuildTools/corepack'
  }
}
if (-not $pnpmCommand -and -not $UseDirectExpo) {
  Write-Host 'pnpm was not found. Please install project dependencies first.' -ForegroundColor Red
  exit 1
}

$proxyProcess = $null
$browserJob = $null
try {
  if (-not $NoProxy) {
    if (Test-LocalPort -TargetPort $ProxyPort) { throw "Preview proxy port $ProxyPort is already occupied. Stop its owner before retrying." }
    Write-Host ('Starting local backend proxy at {0}...' -f $ProxyUrl)
    $proxyArguments = ('"{0}" --target "{1}" --port {2} --preview-port {3}' -f $ProxyScript, $ResolvedBackendBaseUrl, $ProxyPort, $Port)
    $env:CHIPMUNKS_WEB_PREVIEW_ACCESS_KEY = $proxyAccessKey
    try { $proxyProcess = Start-Process `
      -FilePath $nodeCommand `
      -ArgumentList $proxyArguments `
      -WorkingDirectory $RepoRoot `
      -RedirectStandardOutput $ProxyLogPath `
      -RedirectStandardError $ProxyErrorLogPath `
      -WindowStyle Hidden -PassThru } finally { $env:CHIPMUNKS_WEB_PREVIEW_ACCESS_KEY = $null }

    $proxyReady = $false
    $proxyStartupDeadline = [DateTime]::UtcNow.AddSeconds(20)
    while (!$proxyProcess.HasExited -and [DateTime]::UtcNow -lt $proxyStartupDeadline) {
      if ((Get-PreviewSession -TargetPort $ProxyPort -Project $PreviewProject -Proxy) -eq $env:CHIPMUNKS_WEB_PREVIEW_SESSION) { $proxyReady = $true; break }
      Start-Sleep -Milliseconds 300
    }
    if (!$proxyReady) { throw '本地 ERP 代理未就绪。请检查 Node.js 和代理日志后重试。' }
  }
  if (Test-LocalPort -TargetPort $Port) { throw "Preview port $Port was occupied during startup." }
  if (-not $NoOpen) {
    [IO.File]::WriteAllText($BrowserStatusLogPath, '正在等待网页预览就绪。')
    $browserJob = Start-Job -ScriptBlock {
      param($OpenUrl, $OpenPort, $StatusLogPath, $Project, $ExpectedSession, $ProbeCode)
      $probe = [scriptblock]::Create($ProbeCode)
      $deadline = [DateTime]::UtcNow.AddMinutes(10)
      while ([DateTime]::UtcNow -lt $deadline) {
        if ((& $probe -TargetPort $OpenPort -Project $Project) -eq $ExpectedSession) {
          try {
            Start-Process $OpenUrl
            [IO.File]::WriteAllText($StatusLogPath, '已请求默认浏览器打开预览。')
          } catch {
            [IO.File]::WriteAllText($StatusLogPath, ('默认浏览器打开失败：' + $_.Exception.Message))
          }
          return
        }
        Start-Sleep -Milliseconds 500
      }
      [IO.File]::WriteAllText($StatusLogPath, '网页未在 10 分钟内就绪，未打开浏览器。')
    } -ArgumentList $Url, $Port, $BrowserStatusLogPath, $PreviewProject, $env:CHIPMUNKS_WEB_PREVIEW_SESSION, (${function:Get-PreviewSession}.ToString())
  }

  Set-Location $ClientDir
  if ($UseDirectExpo) {
    # Use the project's already installed CLI directly; no pnpm bootstrap,
    # workspace discovery, or package-manager process is needed for preview.
    $directExpoArgs = @($expoArgs | Select-Object -Skip 2)
    & $nodeCommand $LocalExpoCli @directExpoArgs
  } else {
    & $pnpmCommand @expoArgs
  }
  $previewExitCode = $LASTEXITCODE
} finally {
  if ($browserJob) { Remove-Job -Job $browserJob -Force -ErrorAction SilentlyContinue }
  if ($proxyProcess -and -not $proxyProcess.HasExited) { $proxyProcess.Kill() }
}
exit $previewExitCode
