# capture_admin_uia.ps1 — capturas del panel usando UI Automation + PrintWindow.
# El admin debe estar logueado o mostrar el login (usuario demo/demo1234).

param(
    [string]$OutDir = "G:\respaldo\Desktop\PROYECTOS\SistemaCyberCafe-WebView2\docs\capturas",
    [string]$User = "diego",
    [string]$Password = "demo1234"
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinCap {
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

function Find-Edit([int]$index) {
    $cond = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Edit)
    $edits = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
    if ($edits.Count -le $index) { return $null }
    return $edits[$index]
}

function Get-NavButtons() {
    # Los ítems del menú lateral llegan sin nombre accesible: se identifican por
    # estar dentro de la barra izquierda y ordenados de arriba a abajo.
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

function Invoke-Nav([int]$index) {
    $nav = Get-NavButtons
    if ($nav.Count -le $index) { return $false }
    $pattern = $nav[$index].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    $pattern.Invoke()
    return $true
}

function Invoke-Btn([string]$name) {
    $btn = Find-Button $name
    if (-not $btn) { return $false }
    $pattern = $btn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    $pattern.Invoke()
    return $true
}

function Set-Edit([int]$index, [string]$value) {
    $edit = Find-Edit $index
    if (-not $edit) { return $false }
    $pattern = $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    $pattern.SetValue($value)
    return $true
}

function Save-Window([string]$name) {
    [WinCap]::SetForegroundWindow($hwnd) | Out-Null
    Start-Sleep -Milliseconds 700
    $rect = New-Object WinCap+RECT
    [WinCap]::GetWindowRect($hwnd, [ref]$rect) | Out-Null
    $w = $rect.Right - $rect.Left
    $h = $rect.Bottom - $rect.Top
    if ($w -le 0 -or $h -le 0) { throw "Ventana sin tamaño" }
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $g.GetHdc()
    [WinCap]::PrintWindow($hwnd, $hdc, 2) | Out-Null   # PW_RENDERFULLCONTENT
    $g.ReleaseHdc($hdc)
    $g.Dispose()
    $path = Join-Path $OutDir $name
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    Write-Host "captura: $name ($w x $h)"
}

# ── Login (si hace falta) ──
if (Find-Button "Ingresar") {
    Write-Host "login…"
    Set-Edit 0 $User | Out-Null
    Set-Edit 1 $Password | Out-Null
    Start-Sleep -Milliseconds 250
    if (-not (Invoke-Btn "Ingresar")) { throw "No se pudo pulsar Ingresar" }
    Start-Sleep -Seconds 6
}

Start-Sleep -Seconds 1
# Orden del menú: estaciones, apartados, ventas, clientes, reportes,
# promociones, tarifas, juegos, notificaciones, configuración.
$screens = @(
    @{ Idx = 0; File = "01-estaciones.png"; Wait = 4 },
    @{ Idx = 6; File = "02-tarifas.png";    Wait = 4 },
    @{ Idx = 2; File = "03-ventas.png";     Wait = 4 },
    @{ Idx = 3; File = "04-clientes.png";   Wait = 4 },
    @{ Idx = 1; File = "05-apartados.png";  Wait = 5 },
    @{ Idx = 4; File = "06-reportes.png";   Wait = 5 }
)

foreach ($screen in $screens) {
    $ok = Invoke-Nav $screen.Idx
    if (-not $ok) {
        Write-Host "AVISO: no encontré el ítem de menú $($screen.Idx)"
        continue
    }
    Start-Sleep -Seconds $screen.Wait
    Save-Window $screen.File
}

Write-Host "listo: $OutDir"
