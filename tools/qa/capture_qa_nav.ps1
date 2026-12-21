# capture_qa_nav.ps1 — capturas de pantalla del panel en el entorno QA (8070 / host 8766).
# Uso: powershell -File tools/qa/capture_qa_nav.ps1 -User diego -Pass demo1234

param(
    [string]$User = "diego",
    [string]$Pass = "demo1234",
    [string]$OutDir = "G:\respaldo\Desktop\PROYECTOS\SistemaCyberCafe-WebView2\docs\capturas\qa"
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class QaCap {
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$proc = Get-Process RanchGeekAdministrador -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $proc) { throw "No hay administrador abierto" }
$hwnd = $proc.MainWindowHandle
[QaCap]::SetForegroundWindow($hwnd) | Out-Null
Start-Sleep -Seconds 1
$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)

function Find-Button([string]$name) {
    $cond = New-Object System.Windows.Automation.AndCondition(
        (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)),
        (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $name))
    )
    return $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
}

function Get-NavButtons() {
    $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
    $leftEdge = $root.Current.BoundingRectangle.Left + 40
    $list = @()
    foreach ($b in $all) {
        if ($b.Current.Name -ne '') { continue }
        if ($b.Current.BoundingRectangle.Left -gt ($leftEdge + 220)) { continue }
        $list += $b
    }
    return @($list | Sort-Object { $_.Current.BoundingRectangle.Top })
}

function Invoke-Any($element) {
    if (-not $element) { return }
    try { $element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); return } catch { }
    $rect = $element.Current.BoundingRectangle
    [QaCap]::SetCursorPos([int]($rect.Left + $rect.Width / 2), [int]($rect.Top + $rect.Height / 2)) | Out-Null
    Start-Sleep -Milliseconds 120
    [QaCap]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
    [QaCap]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
}

function Capture([string]$name) {
    [QaCap]::SetForegroundWindow($hwnd) | Out-Null
    Start-Sleep -Milliseconds 700
    $rect = New-Object QaCap+RECT
    [QaCap]::GetWindowRect($hwnd, [ref]$rect) | Out-Null
    $w = $rect.Right - $rect.Left
    $h = $rect.Bottom - $rect.Top
    if ($w -le 0 -or $h -le 0) { return }
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $g.GetHdc()
    [QaCap]::PrintWindow($hwnd, $hdc, 2) | Out-Null
    $g.ReleaseHdc($hdc)
    $g.Dispose()
    $path = Join-Path $OutDir $name
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    Write-Host "captura: $name"
}

# ── login si hace falta ────────────────────────────────────────────────────
$loginBtn = Find-Button 'Ingresar'
if ($loginBtn) {
    $edits = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,
        (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)))
    if ($edits.Count -ge 2) {
        $edits[0].SetFocus()
        [System.Windows.Automation.ValuePattern]$vp0 = $edits[0].GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        $vp0.SetValue($User)
        [System.Windows.Automation.ValuePattern]$vp1 = $edits[1].GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        $vp1.SetValue($Pass)
    }
    Invoke-Any $loginBtn
    Start-Sleep -Seconds 7
}

# ── diálogo de turno (si aparece) ──────────────────────────────────────────
$shift = Find-Button 'Abrir turno'
if ($shift) {
    Capture 'qa-00-turno.png'
    $later = Find-Button 'Después'
    if ($later) { Invoke-Any $later; Start-Sleep -Seconds 2 }
}

$screens = @(
    @{ i = 0; name = 'qa-01-estaciones.png' },
    @{ i = 1; name = 'qa-02-ventas.png' },
    @{ i = 2; name = 'qa-03-clientes.png' },
    @{ i = 3; name = 'qa-04-apartados.png' },
    @{ i = 4; name = 'qa-05-reportes.png' },
    @{ i = 5; name = 'qa-06-promociones.png' },
    @{ i = 6; name = 'qa-07-tarifas-grupos.png' },
    @{ i = 7; name = 'qa-08-juegos.png' },
    @{ i = 8; name = 'qa-09-notificaciones.png' },
    @{ i = 9; name = 'qa-10-config.png' }
)

foreach ($screen in $screens) {
    $nav = Get-NavButtons
    if ($nav.Count -le $screen.i) { continue }
    Invoke-Any $nav[$screen.i]
    Start-Sleep -Seconds 4
    Capture $screen.name
}

# ── Tarifas: pestañas Tarifas y Niveles ────────────────────────────────────
$nav = Get-NavButtons
if ($nav.Count -gt 6) { Invoke-Any $nav[6]; Start-Sleep -Seconds 4 }
$tabTarifas = Find-Button 'Tarifas'
if ($tabTarifas) { Invoke-Any $tabTarifas; Start-Sleep -Seconds 4; Capture 'qa-11-tarifas-tab.png' }
$tabNiveles = Find-Button 'Niveles'
if ($tabNiveles) { Invoke-Any $tabNiveles; Start-Sleep -Seconds 4; Capture 'qa-12-niveles.png' }

# ── Configuración: Red y Portal ────────────────────────────────────────────
$nav = Get-NavButtons
if ($nav.Count -gt 9) { Invoke-Any $nav[9]; Start-Sleep -Seconds 4 }
$tabRed = Find-Button 'Red'
if ($tabRed) { Invoke-Any $tabRed; Start-Sleep -Seconds 4; Capture 'qa-13-config-red.png' }
$tabPortal = Find-Button 'Portal'
if ($tabPortal) { Invoke-Any $tabPortal; Start-Sleep -Seconds 4; Capture 'qa-14-config-portal.png' }

Write-Host "listo: $OutDir"
