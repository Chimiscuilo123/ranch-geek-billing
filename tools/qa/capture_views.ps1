# capture_views.ps1 — captura una vista del tablero (Lista, Compacto, Mapa, Hardware).
# Uso: capture_views.ps1 -Button "Mapa" -Out "12-mapa-sin-imagen.png"
param(
    [Parameter(Mandatory = $true)][string]$Button,
    [Parameter(Mandatory = $true)][string]$Out,
    [string]$OutDir = "G:\respaldo\Desktop\PROYECTOS\SistemaCyberCafe-WebView2\docs\capturas",
    [int]$Wait = 3
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinCapV {
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

$proc = Get-Process RanchGeekAdministrador -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $proc) { throw "No hay administrador abierto" }
$hwnd = $proc.MainWindowHandle
$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)

function Find-Button([string]$name) {
    $cond = New-Object System.Windows.Automation.AndCondition(
        (New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
            [System.Windows.Automation.ControlType]::Button)),
        (New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::NameProperty, $name))
    )
    return $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
}

function Get-NavButtons() {
    $cond = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Button)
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
    try {
        $element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        return
    } catch { }
    $rect = $element.Current.BoundingRectangle
    $x = [int]($rect.Left + $rect.Width / 2)
    $y = [int]($rect.Top + $rect.Height / 2)
    [WinCapV]::SetCursorPos($x, $y) | Out-Null
    Start-Sleep -Milliseconds 120
    [WinCapV]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)   # left down
    [WinCapV]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)   # left up
}

# Ir a Estaciones (primer ítem del menú) antes de tocar el selector de vista.
$nav = Get-NavButtons
if ($nav.Count -gt 0) {
    Invoke-Any $nav[0]
    Start-Sleep -Seconds 4
}

$btn = Find-Button $Button
if (-not $btn) { throw "No encontré el botón '$Button'" }
Invoke-Any $btn
Start-Sleep -Seconds $Wait

[WinCapV]::SetForegroundWindow($hwnd) | Out-Null
Start-Sleep -Milliseconds 600
$rect = New-Object WinCapV+RECT
[WinCapV]::GetWindowRect($hwnd, [ref]$rect) | Out-Null
$w = $rect.Right - $rect.Left
$h = $rect.Bottom - $rect.Top
$bmp = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
[WinCapV]::PrintWindow($hwnd, $hdc, 2) | Out-Null
$g.ReleaseHdc($hdc)
$g.Dispose()
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$bmp.Save((Join-Path $OutDir $Out), [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Host "captura: $Out ($w x $h)"
