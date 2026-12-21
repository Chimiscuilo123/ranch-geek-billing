# boot_launcher.ps1 — Arranque temprano de Ranch-Geek (como SYSTEM al iniciar Windows).
#  1) Muestra la pantalla de inicio SOBRE el escritorio de inicio de sesión (WinSta0\Winlogon).
#  2) Cuando hay sesión de usuario, lanza el cliente en ella (antes de que Explorer termine).
# Si algo falla NO bloquea Windows: solo deja constancia en el log.

$ErrorActionPreference = 'SilentlyContinue'

# Localiza el cliente: primero la ruta real de instalación (registro), luego las típicas.
$candidates = New-Object System.Collections.Generic.List[string]
try {
    $ip = (Get-ItemProperty 'HKLM:\SOFTWARE\Ranch-Geek\Billing' -ErrorAction SilentlyContinue).InstallPath
    if ($ip) { $candidates.Add((Join-Path $ip 'Cliente\RanchGeekCliente.exe')) }
} catch { }
foreach ($base in @('C:\RanchGeekCliente', 'C:\RanchGeek', (Join-Path $env:ProgramFiles 'RanchGeek'),
                    (Join-Path ${env:ProgramFiles(x86)} 'RanchGeek'))) {
    if ($base) { $candidates.Add((Join-Path $base 'Cliente\RanchGeekCliente.exe')) }
}
$exe = $null
foreach ($cand in $candidates) {
    if ($cand -and (Test-Path $cand)) { $exe = $cand; break }
}
$base = $PSScriptRoot
$log = Join-Path $base 'boot_launcher.log'
$overlay = Join-Path $base 'splash_overlay.ps1'
$offFile = Join-Path $base 'splash.off'

function Write-Log($msg) {
    try {
        if (-not (Test-Path $base)) { New-Item -ItemType Directory -Path $base -Force | Out-Null }
        Add-Content -Path $log -Value ("{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg)
    } catch { }
}

Write-Log '--- boot_launcher iniciado ---'

if (-not $exe) {
    Write-Log ("No se encontró el cliente. Rutas probadas: " + ($candidates -join ' | '))
    exit 0
}
Write-Log ("cliente encontrado: " + $exe)

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class RgLauncher
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute;
        public int dwFlags, wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PROCESS_INFORMATION
    {
        public IntPtr hProcess, hThread;
        public int dwProcessId, dwThreadId;
    }

    [DllImport("kernel32.dll")] public static extern int WTSGetActiveConsoleSessionId();
    [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(int access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)] public static extern bool CloseHandle(IntPtr handle);
    [DllImport("wtsapi32.dll", SetLastError = true)] public static extern bool WTSQueryUserToken(int sessionId, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] public static extern bool OpenProcessToken(IntPtr process, int access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] public static extern bool DuplicateTokenEx(IntPtr existingToken, int desiredAccess, IntPtr tokenAttributes, int impersonationLevel, int tokenType, out IntPtr newToken);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CreateProcessAsUser(IntPtr token, string app, string cmdLine, IntPtr pAttr, IntPtr tAttr, bool inherit, int flags, IntPtr env, string workDir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);

    static STARTUPINFO BuildStartup(string desktop)
    {
        STARTUPINFO si = new STARTUPINFO();
        si.cb = Marshal.SizeOf(si);
        si.lpDesktop = desktop;
        return si;
    }

    public static bool LaunchOnWinlogon(string commandLine, string workDir, int sessionId)
    {
        System.Diagnostics.Process target = null;
        foreach (var proc in System.Diagnostics.Process.GetProcessesByName("winlogon"))
        {
            if (proc.SessionId == sessionId) { target = proc; break; }
        }
        if (target == null) return false;

        IntPtr procHandle = OpenProcess(0x0400, false, target.Id);
        if (procHandle == IntPtr.Zero) return false;
        IntPtr token;
        if (!OpenProcessToken(procHandle, 0x0002 | 0x0008 | 0x0001, out token)) { CloseHandle(procHandle); return false; }

        STARTUPINFO si = BuildStartup("winsta0\\Winlogon");
        PROCESS_INFORMATION pi;
        bool ok = CreateProcessAsUser(token, null, commandLine, IntPtr.Zero, IntPtr.Zero, false, 0x00000010,
            IntPtr.Zero, workDir, ref si, out pi);
        if (ok) { CloseHandle(pi.hProcess); CloseHandle(pi.hThread); }
        CloseHandle(token);
        CloseHandle(procHandle);
        return ok;
    }

    public static bool LaunchInSession(string commandLine, string workDir)
    {
        int session = WTSGetActiveConsoleSessionId();
        if (session < 1) return false;
        IntPtr userToken;
        if (!WTSQueryUserToken(session, out userToken)) return false;
        IntPtr primary;
        if (!DuplicateTokenEx(userToken, 0x02000000, IntPtr.Zero, 2, 1, out primary)) { CloseHandle(userToken); return false; }

        STARTUPINFO si = BuildStartup("winsta0\\default");
        PROCESS_INFORMATION pi;
        bool ok = CreateProcessAsUser(primary, null, commandLine, IntPtr.Zero, IntPtr.Zero, false, 0x00000010,
            IntPtr.Zero, workDir, ref si, out pi);
        if (ok) { CloseHandle(pi.hProcess); CloseHandle(pi.hThread); }
        CloseHandle(primary);
        CloseHandle(userToken);
        return ok;
    }
}
"@

if (-not ('RgLauncher' -as [type])) { Write-Log 'ERROR: no se pudo compilar el lanzador'; exit 0 }

# 1) Overlay sobre la pantalla de inicio de sesión
if ((Test-Path $overlay) -and -not (Test-Path $offFile)) {
    $session = [RgLauncher]::WTSGetActiveConsoleSessionId()
    $cmdLine = 'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $overlay + '"'
    $okOverlay = [RgLauncher]::LaunchOnWinlogon($cmdLine, $base, $session)
    Write-Log ("overlay=" + $okOverlay + " sesion=" + $session)
} else {
    Write-Log 'overlay no configurado o desactivado (splash.off)'
}

# 2) Espera la sesión de usuario y lanza el cliente en ella
for ($i = 0; $i -lt 180; $i++) {
    $ok = [RgLauncher]::LaunchInSession(('"' + $exe + '" --watchdog'), (Split-Path $exe -Parent))
    if ($ok) { Write-Log 'cliente lanzado en la sesión del usuario'; break }
    Start-Sleep -Milliseconds 500
}

exit 0
