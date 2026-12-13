<#
  One command to run CreatorFlow locally (Windows PowerShell 5.1+).

    .\dev.cmd start      Docker services (Postgres, Redis, storage) + backend (:4000) + web (:3000)
    .\dev.cmd stop       stop the backend, the web app and the Docker services
    .\dev.cmd stop -KeepInfra   stop only the backend and the web app (Docker keeps running)
    .\dev.cmd restart    stop the apps, then start everything
    .\dev.cmd status     what is running
    .\dev.cmd logs       follow the backend log (logs web: the web log)

  Production build (the compiled apps instead of the development servers):
    .\dev.cmd prod       stop the apps, build everything, start the built backend and web app
    .\dev.cmd build      only build (shared package, backend to dist/, web to apps/web/.next-prod)
    .\dev.cmd start -Prod -NoBuild   start the last build without building again
    .\dev.cmd restart -Prod          rebuild and restart in production mode
  The web build goes to .next-prod, so it never clashes with `next dev` (which uses .next). The backend runs from
  dist/ with the same .env as development (NODE_ENV stays as .env sets it, so simulation keeps working locally).

  The apps run in the background; their output goes to .dev/backend.log and .dev/web.log.
  Docker containers are started with `docker compose start` (the existing containers, never recreated); only when
  none exist yet (first run on a new machine) are they created with `docker compose up -d`.
#>
param(
  [Parameter(Position = 0)][ValidateSet('start', 'stop', 'restart', 'status', 'logs', 'build', 'prod')][string]$Command = 'status',
  [Parameter(Position = 1)][string]$Which = 'backend',
  [switch]$KeepInfra,
  [switch]$Prod,
  [switch]$NoBuild
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$DevDir = Join-Path $Root '.dev'
$WebDist = '.next-prod'
$Apps = @(
  @{ Name = 'backend'; Dir = (Join-Path $Root 'apps\backend'); Port = 4000; Url = 'http://localhost:4000/health'; Open = 'http://localhost:4000'
     Dev = 'npm run dev'; Prod = 'node dist/main.js' },
  @{ Name = 'web'; Dir = (Join-Path $Root 'apps\web'); Port = 3000; Url = 'http://localhost:3000/'; Open = 'http://localhost:3000'
     Dev = 'npm run dev'; Prod = "set `"NEXT_DIST_DIR=$WebDist`" && npm run start" }
)
if ($Command -eq 'prod') { $Prod = $true }
$Mode = 'dev'
if ($Prod) { $Mode = 'prod' }

function Write-Step($msg) { Write-Host "-> $msg" -ForegroundColor Cyan }
function Write-Ok($msg) { Write-Host "   $msg" -ForegroundColor Green }
function Write-Warn2($msg) { Write-Host "   $msg" -ForegroundColor Yellow }

function Get-Listener([int]$Port) {
  $c = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { return [int]$c.OwningProcess }
  return $null
}

function Test-Url([string]$Url) {
  try {
    $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 5
    return ($r.StatusCode -ge 200 -and $r.StatusCode -lt 500)
  } catch {
    if ($_.Exception.Response) { return $true } # any HTTP answer means the server is up
    return $false
  }
}

# The top of a node/cmd process chain (npm -> cmd -> ts-node-dev/next -> node), so the whole run is stopped.
function Get-RunRoot([int]$ProcessId) {
  $current = Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
  if (-not $current) { return $ProcessId }
  while ($true) {
    $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($current.ParentProcessId)" -ErrorAction SilentlyContinue
    if (-not $parent -or @('node.exe', 'cmd.exe') -notcontains $parent.Name) { break }
    $current = $parent
  }
  return [int]$current.ProcessId
}

function Stop-Tree([int]$ProcessId) {
  & taskkill.exe /PID $ProcessId /T /F 2>$null | Out-Null
}

# ---------- Docker ----------

function Start-Infra {
  Write-Step 'Docker services (Postgres :5433, Redis :6380, storage :9000)'
  & docker info *> $null
  if ($LASTEXITCODE -ne 0) {
    Write-Warn2 'Docker is not running. Starting Docker Desktop...'
    $desktop = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (-not (Test-Path $desktop)) { throw 'Docker Desktop is not installed or not running. Start it, then run this again.' }
    Start-Process $desktop | Out-Null
    $deadline = (Get-Date).AddSeconds(120)
    do { Start-Sleep -Seconds 3; & docker info *> $null } while ($LASTEXITCODE -ne 0 -and (Get-Date) -lt $deadline)
    if ($LASTEXITCODE -ne 0) { throw 'Docker did not start within 2 minutes.' }
  }
  Push-Location $Root
  try {
    $existing = & docker compose ps -a -q
    if ($existing) { & docker compose start | Out-Null } else { Write-Warn2 'No containers yet: creating them (first run).'; & docker compose up -d | Out-Null }
    if ($LASTEXITCODE -ne 0) { throw 'docker compose failed (see the message above).' }
    # Wait for Postgres and Redis health checks.
    $deadline = (Get-Date).AddSeconds(60)
    do {
      $states = & docker compose ps --format '{{.Service}} {{.Health}}'
      $waiting = @($states | Where-Object { $_ -match '\s(starting|unhealthy)$' })
      if ($waiting.Count -eq 0) { break }
      Start-Sleep -Seconds 2
    } while ((Get-Date) -lt $deadline)
    Write-Ok 'Docker services are up.'
  } finally { Pop-Location }
}

function Stop-Infra {
  Write-Step 'Docker services'
  & docker info *> $null
  if ($LASTEXITCODE -ne 0) { Write-Ok 'Docker is not running.'; return }
  Push-Location $Root
  try { & docker compose stop | Out-Null; Write-Ok 'Stopped (containers and data kept).' } finally { Pop-Location }
}

# ---------- Build (production) ----------

function Invoke-BuildStep([string]$Name, [string]$Dir, [string]$CmdLine) {
  $log = Join-Path $DevDir "build-$Name.log"
  Write-Host "   building $Name..." -NoNewline
  $sw = [Diagnostics.Stopwatch]::StartNew()
  Push-Location $Dir
  try { & cmd.exe /c "$CmdLine > `"$log`" 2>&1" } finally { Pop-Location }
  if ($LASTEXITCODE -ne 0) {
    Write-Host ' failed' -ForegroundColor Red
    Get-Content $log -Tail 25 | ForEach-Object { Write-Host "     $_" }
    throw "Build of $Name failed. Full output: $log"
  }
  Write-Host (" done ({0} s)" -f [int]$sw.Elapsed.TotalSeconds) -ForegroundColor Green
}

function Invoke-Build {
  Write-Step 'Production build'
  New-Item -ItemType Directory -Force $DevDir | Out-Null
  Invoke-BuildStep 'shared' (Join-Path $Root 'packages\shared') 'npm run build'
  Invoke-BuildStep 'backend' (Join-Path $Root 'apps\backend') 'npm run build'
  Invoke-BuildStep 'web' (Join-Path $Root 'apps\web') "set `"NEXT_DIST_DIR=$WebDist`" && npm run build"
}

function Test-Built {
  return (Test-Path (Join-Path $Root 'apps\backend\dist\main.js')) -and (Test-Path (Join-Path $Root "apps\web\$WebDist\BUILD_ID"))
}

function Get-AppMode($app) {
  $f = Join-Path $DevDir "$($app.Name).mode"
  if (Test-Path $f) { return (Get-Content $f -Raw).Trim() }
  return 'dev' # started by hand with npm run dev
}

# ---------- Apps ----------

# Launches every app that is not running yet, all at once, then waits for each to answer (the backend compiles its
# TypeScript on start, which can take a few minutes on a busy machine; the web app compiles a page on first visit).
function Start-Apps {
  New-Item -ItemType Directory -Force $DevDir | Out-Null
  $launched = @()
  foreach ($app in $Apps) {
    if (Get-Listener $app.Port) {
      $running = Get-AppMode $app
      if ($running -eq $Mode) { Write-Step "$($app.Name) on :$($app.Port)"; Write-Ok "already running ($Mode) -> $($app.Open)"; continue }
      Write-Warn2 "$($app.Name) is running in $running mode; switching to $Mode."
      Stop-App $app
    }
    $log = Join-Path $DevDir "$($app.Name).log"
    $cmdLine = $app.Dev
    if ($Mode -eq 'prod') { $cmdLine = $app.Prod }
    $p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "$cmdLine > `"$log`" 2>&1" -WorkingDirectory $app.Dir -WindowStyle Hidden -PassThru
    Set-Content -Path (Join-Path $DevDir "$($app.Name).pid") -Value $p.Id -Encoding ascii
    Set-Content -Path (Join-Path $DevDir "$($app.Name).mode") -Value $Mode -Encoding ascii
    $launched += @{ App = $app; Proc = $p; Log = $log }
  }
  if ($launched.Count -eq 0) { return }
  Write-Step ("starting {0} in {1} mode (a development start can take a few minutes)..." -f (($launched | ForEach-Object { $_.App.Name }) -join ' and '), $Mode)
  $deadline = (Get-Date).AddSeconds(360)
  $pending = [System.Collections.ArrayList]@($launched)
  while ($pending.Count -gt 0 -and (Get-Date) -lt $deadline) {
    foreach ($l in @($pending)) {
      if ($l.Proc.HasExited) { Write-Warn2 "$($l.App.Name) exited during startup. See $($l.Log)"; $pending.Remove($l) }
      elseif (Test-Url $l.App.Url) { Write-Ok "$($l.App.Name) ready -> $($l.App.Open)"; $pending.Remove($l) }
    }
    if ($pending.Count -gt 0) { Start-Sleep -Seconds 3 }
  }
  foreach ($l in $pending) { Write-Warn2 "$($l.App.Name) is not answering after 6 minutes; it may still be compiling. See $($l.Log)" }
}

function Stop-App($app) {
  Write-Step "$($app.Name) on :$($app.Port)"
  $stopped = $false
  $pidFile = Join-Path $DevDir "$($app.Name).pid"
  if (Test-Path $pidFile) {
    $id = [int](Get-Content $pidFile -Raw).Trim()
    if (Get-Process -Id $id -ErrorAction SilentlyContinue) { Stop-Tree $id; $stopped = $true }
    Remove-Item $pidFile -Force
  }
  Remove-Item (Join-Path $DevDir "$($app.Name).mode") -Force -ErrorAction SilentlyContinue
  # Also stop a copy started by hand (e.g. `npm run dev` in another terminal) that holds the port.
  $listener = Get-Listener $app.Port
  if ($listener) {
    $proc = Get-Process -Id $listener -ErrorAction SilentlyContinue
    if ($proc -and $proc.ProcessName -eq 'node') { Stop-Tree (Get-RunRoot $listener); $stopped = $true }
    elseif ($proc) { Write-Warn2 "port $($app.Port) is held by $($proc.ProcessName) (pid $listener), not a node server; left alone." }
  }
  Start-Sleep -Milliseconds 500
  if (Get-Listener $app.Port) { Write-Warn2 "port $($app.Port) is still in use." }
  elseif ($stopped) { Write-Ok 'stopped' }
  else { Write-Ok 'was not running' }
}

function Show-Status {
  Write-Step 'Status'
  foreach ($app in $Apps) {
    $listener = Get-Listener $app.Port
    if ($listener -and (Test-Url $app.Url)) { Write-Ok ("{0,-8} running   {1}  ({2} mode, pid {3})" -f $app.Name, $app.Open, (Get-AppMode $app), $listener) }
    elseif ($listener) { Write-Warn2 ("{0,-8} starting  port {1} open, not answering yet" -f $app.Name, $app.Port) }
    else { Write-Host ("   {0,-8} stopped" -f $app.Name) }
  }
  & docker info *> $null
  if ($LASTEXITCODE -ne 0) { Write-Host '   docker   not running'; return }
  Push-Location $Root
  try { & docker compose ps -a --format '{{.Service}}: {{.Status}}' | ForEach-Object { Write-Host ("   docker   $_") } } finally { Pop-Location }
}

switch ($Command) {
  { $_ -in 'start', 'prod' } {
    if ($Mode -eq 'prod') {
      if ($Command -eq 'prod') { foreach ($app in $Apps) { Stop-App $app } } # rebuild: the web build replaces .next-prod
      if (-not $NoBuild) {
        if ($Command -ne 'prod' -and (Get-AppMode $Apps[1]) -eq 'prod' -and (Get-Listener $Apps[1].Port)) { Stop-App $Apps[1] }
        Invoke-Build
      } elseif (-not (Test-Built)) { Write-Warn2 'No build found; building first.'; Invoke-Build }
    }
    Start-Infra
    Start-Apps
    Write-Host ''
    Write-Host "CreatorFlow is running ($Mode): web http://localhost:3000, API http://localhost:4000" -ForegroundColor Green
    Write-Host 'Logs: .dev\backend.log, .dev\web.log   Stop: .\dev.cmd stop'
  }
  'stop' {
    foreach ($app in $Apps) { Stop-App $app }
    if (-not $KeepInfra) { Stop-Infra }
  }
  'restart' {
    foreach ($app in $Apps) { Stop-App $app }
    if ($Mode -eq 'prod' -and (-not $NoBuild -or -not (Test-Built))) { Invoke-Build }
    Start-Infra
    Start-Apps
  }
  'build' { Invoke-Build; Write-Ok 'Built. Start it with: .\dev.cmd start -Prod -NoBuild' }
  'status' { Show-Status }
  'logs' {
    $log = Join-Path $DevDir "$Which.log"
    if (-not (Test-Path $log)) { throw "No log yet: $log (start the apps with .\dev.cmd start)" }
    Get-Content $log -Tail 50 -Wait
  }
}
