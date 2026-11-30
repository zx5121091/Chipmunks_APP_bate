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

  $client = [System.Net.Sockets.TcpClient]::new()
  try {
    $asyncResult = $client.BeginConnect('127.0.0.1', $TargetPort, $null, $null)
    if (-not $asyncResult.AsyncWaitHandle.WaitOne(500)) {
      return $false
    }

    $client.EndConnect($asyncResult)
    return $true
  } catch {
    return $false
  } finally {
    $client.Close()
  }
}

function Test-PreviewPageReady {
  param([int]$TargetPort)

  $request = [System.Net.HttpWebRequest]::Create(('http://127.0.0.1:{0}/' -f $TargetPort))
  $request.Proxy = $null
  $request.Timeout = 1200
  $request.ReadWriteTimeout = 1200
  $request.AllowAutoRedirect = $false
  try {
    $response = [System.Net.HttpWebResponse]$request.GetResponse()
    try {
      return $response.StatusCode -eq [System.Net.HttpStatusCode]::OK -and $response.ContentType.StartsWith('text/html', [StringComparison]::OrdinalIgnoreCase)
    } finally {
      $response.Close()
    }
  } catch {
    return $false
  }
}

function Test-PreviewProxyReady {
  param([int]$TargetPort)

  $request = [System.Net.HttpWebRequest]::Create(('http://127.0.0.1:{0}/_chipmunks/preview' -f $TargetPort))
  $request.Proxy = $null
  $request.Timeout = 1200
  $request.ReadWriteTimeout = 1200
  try {
    $response = [System.Net.HttpWebResponse]$request.GetResponse()
    try {
      if ($response.StatusCode -ne [System.Net.HttpStatusCode]::OK) { return $false }
      $reader = [System.IO.StreamReader]::new($response.GetResponseStream())
      try {
        $payload = $reader.ReadToEnd() | ConvertFrom-Json
        return $payload.service -eq 'chipmunks-preview-proxy' -and $payload.ready -eq $true
      } finally {
        $reader.Dispose()
      }
    } finally {
      $response.Close()
    }
  } catch {
    return $false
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
if (-not $ResolvedBackendBaseUrl) {
  Write-Host 'ERP backend URL is not configured.' -ForegroundColor Red
  Write-Host 'Set CHANJET_PROXY_TARGET_WUXI_DUNENG or update server\erp-proxy.config.json.' -ForegroundColor Yellow
  exit 1
}

$FrontendBackendBaseUrl = $ResolvedBackendBaseUrl
if (-not $NoProxy) {
  $FrontendBackendBaseUrl = $ProxyUrl
}

$env:EXPO_PUBLIC_BACKEND_BASE_URL = $FrontendBackendBaseUrl
$env:EXPO_PUBLIC_ERP_WUXI_DUNENG_BASE_URL = $FrontendBackendBaseUrl
$env:EXPO_PUBLIC_ERP_SHANGHAI_CHIPMUNK_BASE_URL = $FrontendBackendBaseUrl
if (-not $env:EXPO_PUBLIC_BACKEND_ACCESS_KEY -and $env:BACKEND_ACCESS_KEY) {
  $env:EXPO_PUBLIC_BACKEND_ACCESS_KEY = $env:BACKEND_ACCESS_KEY
}

$expoArgs = @('exec', 'expo', 'start', '--web', '--offline', '--port', [string]$Port, '--max-workers', [string]$MaxWorkers)
$LocalExpoCli = Join-Path $ClientDir 'node_modules/expo/bin/cli'
$UseDirectExpo = $Managed -and (Test-Path -LiteralPath $LocalExpoCli -PathType Leaf)
if ($Managed) {
  if (-not $env:CHIPMUNKS_WEB_PREVIEW_SESSION -and -not $DryRun) { throw 'Managed preview session is missing.' }
}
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
    Write-Host ('Proxy command: node "{0}" --target "{1}" --port {2}' -f $ProxyScript, $ResolvedBackendBaseUrl, $ProxyPort)
  }
  if ($UseDirectExpo) {
    Write-Host ('Command: node "{0}" {1}' -f $LocalExpoCli, (($expoArgs | Select-Object -Skip 2) -join ' '))
  } else {
    Write-Host ('Command: pnpm {0}' -f ($expoArgs -join ' '))
  }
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

if (-not $NoProxy) {
  if (Test-LocalPort -TargetPort $ProxyPort) {
    if ($Managed) { throw "Preview proxy port $ProxyPort is already occupied. Stop its existing owner before retrying." }
    if (-not (Test-PreviewProxyReady -TargetPort $ProxyPort)) {
      throw "代理端口 $ProxyPort 已被其他程序占用，但没有返回本地 ERP 代理就绪标识。请关闭占用程序后重试。"
    }
    Write-Host ('Local backend proxy is already running at {0}.' -f $ProxyUrl) -ForegroundColor Yellow
  } else {
    Write-Host ('Starting local backend proxy at {0}...' -f $ProxyUrl)
    $proxyArguments = ('"{0}" --target "{1}" --port {2}' -f $ProxyScript, $ResolvedBackendBaseUrl, $ProxyPort)
    $proxyProcess = Start-Process `
      -FilePath $nodeCommand `
      -ArgumentList $proxyArguments `
      -WorkingDirectory $RepoRoot `
      -RedirectStandardOutput $ProxyLogPath `
      -RedirectStandardError $ProxyErrorLogPath `
      -WindowStyle Hidden -PassThru

    $proxyStartupDeadline = [DateTime]::UtcNow.AddSeconds(6)
    while ([DateTime]::UtcNow -lt $proxyStartupDeadline) {
      if ($proxyProcess.HasExited) {
        break
      }
      if (Test-LocalPort -TargetPort $ProxyPort) {
        break
      }

      Start-Sleep -Milliseconds 300
    }
    if ($proxyProcess.HasExited -or -not (Test-LocalPort -TargetPort $ProxyPort)) {
      if (-not $proxyProcess.HasExited) { $proxyProcess.Kill() }
      throw '本地 ERP 代理未能在 6 秒内启动，网页预览没有继续启动。请检查 Node.js 和代理错误日志后重试。'
    }
  }
}

if (Test-LocalPort -TargetPort $Port) {
  if ($Managed) {
    if ($proxyProcess -and -not $proxyProcess.HasExited) { $proxyProcess.Kill() }
    throw "Preview port $Port is already occupied. Stop its existing owner before retrying."
  }
  if (-not (Test-PreviewPageReady -TargetPort $Port)) {
    throw "预览端口 $Port 已被占用，但没有返回可用的网页。为避免打开错误页面，请确认占用进程后重试。"
  }
  Write-Host ('{0} is already running. Opening browser.' -f $Url) -ForegroundColor Yellow
  Write-Host 'If ERP fetch still fails, close the existing Expo window and run this script again.' -ForegroundColor Yellow
  if (-not $NoOpen) {
    Start-Process $Url
  }
  exit 0
}

if (-not $NoOpen) {
  if (Test-Path -LiteralPath $BrowserStatusLogPath) {
    Remove-Item -LiteralPath $BrowserStatusLogPath -Force -ErrorAction SilentlyContinue
  }
  Start-Job -ScriptBlock {
    param([string]$OpenUrl, [int]$OpenPort, [string]$StatusLogPath)

    function Test-PreviewPageReadyInJob {
      param([int]$TargetPort)

      $request = [System.Net.HttpWebRequest]::Create(('http://127.0.0.1:{0}/' -f $TargetPort))
      $request.Proxy = $null
      $request.Timeout = 1200
      $request.ReadWriteTimeout = 1200
      $request.AllowAutoRedirect = $false
      try {
        $response = [System.Net.HttpWebResponse]$request.GetResponse()
        try {
          return $response.StatusCode -eq [System.Net.HttpStatusCode]::OK -and $response.ContentType.StartsWith('text/html', [StringComparison]::OrdinalIgnoreCase)
        } finally {
          $response.Close()
        }
      } catch {
        return $false
      }
    }

    $browserStartupDeadline = [DateTime]::UtcNow.AddSeconds(90)
    while ([DateTime]::UtcNow -lt $browserStartupDeadline) {
      if (Test-PreviewPageReadyInJob -TargetPort $OpenPort) {
        try {
          Start-Process $OpenUrl
          [IO.File]::WriteAllText($StatusLogPath, ('已请求默认浏览器打开预览：' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')))
        } catch {
          [IO.File]::WriteAllText($StatusLogPath, ('默认浏览器打开失败：' + $_.Exception.Message))
        }
        return
      }

      Start-Sleep -Milliseconds 500
    }

    [IO.File]::WriteAllText($StatusLogPath, ('网页未在 90 秒内就绪，未打开浏览器：' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')))
  } -ArgumentList $Url, $Port, $BrowserStatusLogPath | Out-Null
}

Set-Location $ClientDir
try {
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
  if ($Managed -and $proxyProcess -and -not $proxyProcess.HasExited) { $proxyProcess.Kill() }
}
exit $previewExitCode
