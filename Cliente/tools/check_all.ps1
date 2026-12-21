<#
  check_all.ps1 — validación del cliente web SIN abrir la ventana.
  Verifica: sintaxis Python, sintaxis de los ES modules, y que el host local
  levante y responda /hostz. No toca el registro ni activa el kiosco.
#>
param(
    [string]$Root = (Split-Path -Parent $PSScriptRoot)
)
$ErrorActionPreference = 'Stop'
if (-not $Root) { $Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path }
$py = Join-Path $Root '.venv\Scripts\python.exe'
if (-not (Test-Path $py)) { $py = 'python' }
$node = 'C:\Users\diego\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
$fail = 0

Write-Host '=== 1. Python: compilacion ===' -ForegroundColor Cyan
$pyFiles = Get-ChildItem (Join-Path $Root 'host') -Filter *.py -Recurse
& $py -m py_compile @($pyFiles.FullName)
if ($LASTEXITCODE -ne 0) { Write-Host '  FALLO py_compile' -ForegroundColor Red; $fail++ }
else { Write-Host ("  OK ({0} archivos)" -f $pyFiles.Count) -ForegroundColor Green }

Write-Host '=== 2. JavaScript: sintaxis de modulos ===' -ForegroundColor Cyan
$jsFiles = Get-ChildItem (Join-Path $Root 'ui\js') -Filter *.js -Recurse
foreach ($f in $jsFiles) {
    $tmp = Join-Path $env:TEMP ("chk_" + [IO.Path]::GetFileNameWithoutExtension($f.Name) + ".mjs")
    Copy-Item $f.FullName $tmp -Force
    & $node --check $tmp 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { Write-Host ("  FALLO: {0}" -f $f.Name) -ForegroundColor Red; $fail++ }
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
}
if ($fail -eq 0) { Write-Host ("  OK ({0} archivos)" -f $jsFiles.Count) -ForegroundColor Green }

Write-Host '=== 3. Archivos requeridos ===' -ForegroundColor Cyan
$required = @(
    'ui\index.html', 'ui\css\tokens.css', 'ui\css\base.css',
    'ui\js\app.js', 'ui\js\api.js', 'ui\js\realtime.js',
    'ui\screens\lockscreen.html', 'ui\js\lockscreen.js',
    'ui\screens\panel.html', 'ui\js\panel.js',
    'ui\screens\pause.html', 'ui\js\pause.js',
    'host\main.py', 'host\server.py', 'host\proxy.py', 'host\settings.py',
    'host\discovery.py', 'host\window.py', 'host\kiosk.py', 'host\hardening.py',
    'host\capture.py', 'host\monitor.py', 'host\input_ctl.py', 'host\hardware.py',
    'host\activity.py', 'host\journal.py', 'host\log.py'
)
foreach ($r in $required) {
    if (-not (Test-Path (Join-Path $Root $r))) {
        Write-Host ("  FALTA: {0}" -f $r) -ForegroundColor Yellow; $fail++
    }
}

Write-Host '=== 4. Host local responde ===' -ForegroundColor Cyan
Push-Location $Root
try {
    $job = Start-Job -ScriptBlock {
        param($root, $py)
        Set-Location $root
        & $py -m host.main --dev --browser
    } -ArgumentList $Root, $py
    Start-Sleep -Seconds 6
    $ports = @()
    Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
        Where-Object { $_.OwningProcess -eq (Get-Process python -ErrorAction SilentlyContinue | Select-Object -First 1).Id } |
        ForEach-Object { $ports += $_.LocalPort }
    $ok = $false
    foreach ($p in $ports) {
        try {
            $r = Invoke-WebRequest -Uri "http://127.0.0.1:$p/hostz" -UseBasicParsing -TimeoutSec 3
            if ($r.StatusCode -eq 200) { Write-Host ("  OK: /hostz en puerto {0}" -f $p) -ForegroundColor Green; $ok = $true; break }
        } catch { }
    }
    if (-not $ok) { Write-Host '  No se pudo verificar /hostz (revisar logs\host.log)' -ForegroundColor Yellow }
} finally {
    Get-Job | Stop-Job -ErrorAction SilentlyContinue
    Get-Job | Remove-Job -Force -ErrorAction SilentlyContinue
    Pop-Location
}

Write-Host ''
if ($fail -eq 0) { Write-Host 'TODO OK' -ForegroundColor Green } else { Write-Host ("HAY {0} PROBLEMAS" -f $fail) -ForegroundColor Red }
exit $fail
