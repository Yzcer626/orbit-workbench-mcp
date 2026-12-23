param([string]$Cli, [switch]$Desktop)

# Only start an installed service. Never change its startup type or elevate.
$service = Get-Service -Name Tailscale -ErrorAction SilentlyContinue
if ($service.Status -eq 'Stopped') {
    Start-Service -Name Tailscale -ErrorAction SilentlyContinue
    $service.Refresh()
    if ($service.Status -ne 'Stopped') { 'starting' }
} elseif ($service.Status -eq 'StartPending') {
    'starting'
}

# A tray in another Windows session does not serve this desktop.
if (!$Desktop -or ![IO.Path]::IsPathRooted($Cli)) { return }
$tray = Join-Path (Split-Path -Parent $Cli) 'tailscale-ipn.exe'
if (!(Test-Path -LiteralPath $tray -PathType Leaf)) { return }
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$running = Get-Process -Name tailscale-ipn -ErrorAction SilentlyContinue | Where-Object SessionId -eq $session
if (!$running) {
    Start-Process -FilePath $tray -WindowStyle Hidden -ErrorAction SilentlyContinue
}
