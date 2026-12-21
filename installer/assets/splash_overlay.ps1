# splash_overlay.ps1 — Pantalla de inicio de Ranch-Geek sobre la pantalla de
# inicio de sesión de Windows (WinSta0\Winlogon). Se ejecuta como SYSTEM y la
# lanza boot_launcher.ps1 al arrancar.
# Seguridad: se cierra sola a los 60 s, o si existe C:\ProgramData\RanchGeek\splash.off,
# o cuando aparece una sesión de usuario iniciada.

$ErrorActionPreference = 'SilentlyContinue'
$base = $PSScriptRoot
$offFile = Join-Path $base 'splash.off'
$log = Join-Path $base 'splash_overlay.log'
$started = Get-Date

function Write-Log($msg) {
    try { Add-Content -Path $log -Value ("{0}  {1}" -f (Get-Date -Format 'HH:mm:ss'), $msg) } catch { }
}

if (Test-Path $offFile) { Write-Log 'desactivado por splash.off'; exit 0 }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$media = $null
foreach ($name in @('startup.gif', 'startup.png', 'startup.jpg', 'startup.jpeg', 'startup.bmp')) {
    $candidate = Join-Path $base $name
    if (Test-Path $candidate) { $media = $candidate; break }
}

$form = New-Object System.Windows.Forms.Form
$form.FormBorderStyle = 'None'
$form.StartPosition = 'Manual'
$form.Bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$form.BackColor = [System.Drawing.Color]::Black
$form.TopMost = $true
$form.ShowInTaskbar = $false
$form.Cursor = [System.Windows.Forms.Cursors]::Default

$picture = New-Object System.Windows.Forms.PictureBox
$picture.Dock = 'Fill'
$picture.BackColor = [System.Drawing.Color]::Black
$picture.SizeMode = [System.Windows.Forms.PictureBoxSizeMode]::Zoom
$form.Controls.Add($picture)

$animation = $null
if ($media) {
    try {
        $image = [System.Drawing.Image]::FromFile($media)
        $picture.Image = $image
        if ([System.Drawing.Imaging.FrameDimension]::new($image.FrameDimensionsList[0]).ToString()) {
            $dimension = New-Object System.Drawing.Imaging.FrameDimension($image.FrameDimensionsList[0])
            if ($image.GetFrameCount($dimension) -gt 1) {
                $animation = $image
                Add-Type -AssemblyName System.Drawing
                $handler = {
                    param($sender, $eventArgs)
                    try { [System.Drawing.Image]::AnimatorUpdateFrames() ; $picture.Invalidate() } catch { }
                }
                $script:frameTimer = New-Object System.Windows.Forms.Timer
                $script:frameTimer.Interval = 100
                $script:frameTimer.Add_Tick($handler)
                [System.Drawing.Image]::AnimatorAnimate($image, New-Object EventHandler { param($s, $e) })
                $script:frameTimer.Start()
            }
        }
    } catch {
        Write-Log ("no se pudo cargar $media : " + $_.Exception.Message)
        $picture.Visible = $false
    }
} else {
    $picture.Visible = $false
}

if (-not $picture.Visible) {
    $label = New-Object System.Windows.Forms.Label
    $label.Dock = 'Fill'
    $label.TextAlign = 'MiddleCenter'
    $label.ForeColor = [System.Drawing.Color]::FromArgb(230, 230, 230)
    $label.BackColor = [System.Drawing.Color]::Black
    $label.Font = New-Object System.Drawing.Font('Segoe UI', 28, [System.Drawing.FontStyle]::Regular)
    $label.Text = 'Ranch-Geek'
    $form.Controls.Add($label)
}

# Cierre automático / por bandera / por sesión iniciada
$watch = New-Object System.Windows.Forms.Timer
$watch.Interval = 1000
$watch.Add_Tick({
    if (Test-Path $offFile) { $form.Close(); return }
    if (((Get-Date) - $started).TotalSeconds -gt 60) { $form.Close(); return }
    try {
        if ([System.Diagnostics.Process]::GetProcessesByName('explorer').Count -gt 0) { $form.Close() }
    } catch { }
})
$watch.Start()

Write-Log ("mostrando overlay media=" + ($(if ($media) { $media } else { 'texto' })))
[System.Windows.Forms.Application]::Run($form)
Write-Log 'overlay cerrado'
