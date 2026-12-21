# capture_qa_tabs.ps1 — capturas puntuales de pestañas dentro de Tarifas y Configuración (QA).

param(
    [string]$OutDir = "G:\respaldo\Desktop\PROYECTOS\SistemaCyberCafe-WebView2\docs\capturas\qa"
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class QaTab {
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
$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
[QaTab]::SetForegroundWindow($hwnd) | Out-Null

function All-Buttons() {
    $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
    return $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
}

function Find-Button([string]$name) {
    $btns = All-Buttons
    foreach ($b in $btns) { if ($b.Current.Name -eq $name) { return $b } }
    foreach ($b in $btns) { if ($b.Current.Name -like "*$name*") { return $b } }
    return $null
}

function Get-NavButtons() {
    $leftEdge = $root.Current.BoundingRectangle.Left + 40
    $list = @()
    $btns = All-Buttons
    foreach ($b in $btns) {
        if ($b.Current.Name -ne '') { continue }
        if ($b.Current.BoundingRectangle.Left -gt ($leftEdge + 220)) { continue }
        $list += $b
    }
    return @($list | Sort-Object { $_.Current.BoundingRectangle.Top })
}

function Invoke-Any($element) {
    if (-not $element) { return }
    try { $element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); return } catch { }
    $r = $element.Current.BoundingRectangle
    [QaTab]::SetCursorPos([int]($r.Left + $r.Width / 2), [int]($r.Top + $r.Height / 2)) | Out-Null
    Start-Sleep -Milliseconds 150
    [QaTab]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
    [QaTab]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
}

function Capture([string]$name) {
    [QaTab]::SetForegroundWindow($hwnd) | Out-Null
    Start-Sleep -Milliseconds 800
    $rect = New-Object QaTab+RECT
    [QaTab]::GetWindowRect($hwnd, [ref]$rect) | Out-Null
    $w = $rect.Right - $rect.Left
    $h = $rect.Bottom - $rect.Top
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $g.GetHdc()
    [QaTab]::PrintWindow($hwnd, $hdc, 2) | Out-Null
    $g.ReleaseHdc($hdc)
    $g.Dispose()
    $bmp.Save((Join-Path $OutDir $name), [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    Write-Host "captura: $name"
}

$nav = Get-NavButtons
if ($nav.Count -gt 6) { Invoke-Any $nav[6]; Start-Sleep -Seconds 5 }
$tab = Find-Button 'Tarifas'
if ($tab) { Invoke-Any $tab; Start-Sleep -Seconds 5; Capture 'qa-11-tarifas-tab.png' }
$tab = Find-Button 'Niveles'
if ($tab) { Invoke-Any $tab; Start-Sleep -Seconds 5; Capture 'qa-12-niveles.png' }

$nav = Get-NavButtons
if ($nav.Count -gt 9) { Invoke-Any $nav[9]; Start-Sleep -Seconds 5 }
$tab = Find-Button 'Red'
if ($tab) { Invoke-Any $tab; Start-Sleep -Seconds 5; Capture 'qa-13-config-red.png' }
$tab = Find-Button 'Portal'
if ($tab) { Invoke-Any $tab; Start-Sleep -Seconds 5; Capture 'qa-14-config-portal.png' }

Write-Host "listo"
