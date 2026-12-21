"""Lectura de hardware para `/native/hardware`: CPU, RAM, GPU, discos y LAN.

- psutil (si está instalado) aporta CPU/RAM/discos/red.
- El nombre de CPU y GPU se consulta una sola vez (WMI o nvidia-smi) y se cachea:
  nunca se paga una llamada a WMI por cada request de la UI.
- Toda consulta externa (nvidia-smi, PowerShell/WMI) corre con `timeout=3` y sin
  ventana de consola; si no responde, se devuelve lo que haya con `null`/0.
- LAN se calcula con dos muestras de `psutil.net_io_counters`; si el tiempo entre
  muestras es demasiado corto se devuelve el último valor medido (no se duerme
  dentro del request HTTP).
"""

from __future__ import annotations

import logging
import platform
import subprocess
import threading
import time
from typing import Any

__all__ = ["HardwareReader"]

try:  # psutil es opcional: el host debe arrancar aunque falte
    import psutil
except Exception:  # noqa: BLE001 - import opcional, se degrada con log
    psutil = None  # type: ignore[assignment]

_IS_WINDOWS = platform.system() == "Windows"
_LOG = logging.getLogger("host.hardware")

_CREATE_NO_WINDOW = 0x08000000
_CMD_TIMEOUT_S = 3.0


def _run_quiet(args: list[str], timeout: float = _CMD_TIMEOUT_S) -> str | None:
    """Ejecuta un comando sin consola visible y devuelve stdout (o None)."""
    try:
        completed = subprocess.run(
            args,
            capture_output=True,
            text=True,
            timeout=timeout,
            creationflags=_CREATE_NO_WINDOW if _IS_WINDOWS else 0,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if completed.returncode != 0:
        return None
    return completed.stdout.strip()


class HardwareReader:
    """Colector de métricas de hardware con caché de identidad (CPU/GPU)."""

    def __init__(self, *, name_cache_ttl_s: float = 300.0) -> None:
        self._lock = threading.Lock()
        self._cpu_name = ""
        self._gpu_name = ""
        self._names_at = 0.0
        self._components_at = 0.0
        self._temps_at = 0.0
        self._cpu_temp = 0.0
        self._gpu_temp = 0.0
        self._motherboard = ""
        self._monitor = ""
        self._keyboard = ""
        self._mouse = ""
        self._os_name = ""
        self._hostname = ""
        self._name_cache_ttl_s = name_cache_ttl_s
        self._net_prev: tuple[float, int] | None = None
        self._lan_mbps = 0.0
        if psutil is not None:
            # Primera muestra descartable: cpu_percent() sin intervalo necesita
            # una llamada previa para tener una referencia.
            try:
                psutil.cpu_percent(interval=None)
                psutil.net_io_counters()
            except Exception:  # noqa: BLE001
                _LOG.warning("psutil no pudo inicializar métricas", exc_info=True)

    # ── API pública ────────────────────────────────────────────────────────

    def collect(self) -> dict[str, Any]:
        """Devuelve el dict que consume `/native/hardware`. Nunca lanza."""
        data: dict[str, Any] = {
            "cpu_percent": 0.0,
            "ram_percent": 0.0,
            "ram_used_mb": 0.0,
            "ram_total_mb": 0.0,
            "cpu_name": "",
            "gpu_name": "",
            "motherboard": "",
            "monitor": "",
            "keyboard": "",
            "mouse": "",
            "os": "",
            "hostname": "",
            "disks": [],
            "lan_mbps": 0.0,
            "uptime_seconds": 0,
            "cpu_temp": 0.0,
            "gpu_temp": 0.0,
        }
        if psutil is None:
            self._ensure_components()
            self._ensure_names()
            data["cpu_name"] = self._cpu_name
            data["gpu_name"] = self._gpu_name
            data["motherboard"] = self._motherboard
            data["monitor"] = self._monitor
            data["keyboard"] = self._keyboard
            data["mouse"] = self._mouse
            data["os"] = self._os_name
            data["hostname"] = self._hostname
            return data

        try:
            data["cpu_percent"] = round(float(psutil.cpu_percent(interval=None)), 1)
        except Exception:  # noqa: BLE001
            _LOG.warning("No se pudo leer cpu_percent", exc_info=True)

        try:
            vm = psutil.virtual_memory()
            data["ram_percent"] = round(float(vm.percent), 1)
            data["ram_used_mb"] = round(float(vm.used) / (1024 * 1024), 0)
            data["ram_total_mb"] = round(float(vm.total) / (1024 * 1024), 0)
        except Exception:  # noqa: BLE001
            _LOG.warning("No se pudo leer la memoria RAM", exc_info=True)

        self._ensure_components()
        self._ensure_names()
        data["cpu_name"] = self._cpu_name
        data["gpu_name"] = self._gpu_name
        try:
            import time as _time
            import psutil as _ps
            data["uptime_seconds"] = int(_time.time() - _ps.boot_time())
        except Exception:  # noqa: BLE001
            data["uptime_seconds"] = 0
        try:
            cpu_temp, gpu_temp = self._read_temps()
            data["cpu_temp"] = cpu_temp
            data["gpu_temp"] = gpu_temp
        except Exception:  # noqa: BLE001
            data["cpu_temp"] = 0.0
            data["gpu_temp"] = 0.0
        data["disks"] = self._read_disks()
        data["lan_mbps"] = self._read_lan_mbps()
        return data

    def close(self) -> None:
        """Libera referencias (subprocess es puntual: no hay nada persistente)."""
        with self._lock:
            self._net_prev = None

    # ── nombres de CPU/GPU (cacheados) ─────────────────────────────────────

    _COMPONENTS_PS = r"""
$ErrorActionPreference = 'SilentlyContinue'
function _Val($obj, $prop) { if ($obj) { try { return [string]$obj.$prop } catch { return '' } } return '' }
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$gpu = Get-CimInstance Win32_VideoController | Where-Object { $_.Name -notmatch 'Basic|Básico' } | Select-Object -First 1
if (-not $gpu) { $gpu = Get-CimInstance Win32_VideoController | Select-Object -First 1 }
$bb = Get-CimInstance Win32_BaseBoard | Select-Object -First 1
$kb = Get-CimInstance Win32_Keyboard | Select-Object -First 1
$ms = Get-CimInstance Win32_PointingDevice | Select-Object -First 1
$os = Get-CimInstance Win32_OperatingSystem | Select-Object -First 1
$mon = ''
try {
  $monObj = Get-CimInstance Win32_DesktopMonitor | Select-Object -First 1
  $mon = _Val $monObj 'Name'
} catch {}
if (-not $mon) {
  try {
    $mid = Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorID | Select-Object -First 1
    if ($mid -and $mid.UserFriendlyName) {
      $mon = (-join ([char[]]$mid.UserFriendlyName | Where-Object { $_ -ne 0 })).Trim()
    }
  } catch {}
}
$board = ((_Val $bb 'Manufacturer') + ' ' + (_Val $bb 'Product')).Trim()
[pscustomobject]@{
  cpu_name = _Val $cpu 'Name'
  gpu_name = _Val $gpu 'Name'
  motherboard = $board
  monitor = $mon
  keyboard = _Val $kb 'Description'
  mouse = _Val $ms 'Description'
  os = _Val $os 'Caption'
} | ConvertTo-Json -Compress
"""

    def _ensure_components(self) -> None:
        """Placa, monitor, teclado, mouse y SO en una sola consulta cacheada."""
        now = time.time()
        if self._components_at and now - self._components_at < self._name_cache_ttl_s:
            return
        with self._lock:
            if self._components_at and now - self._components_at < self._name_cache_ttl_s:
                return
            try:
                import socket as _socket
                self._hostname = _socket.gethostname()
            except Exception:  # noqa: BLE001
                self._hostname = ""
            out = None
            if _IS_WINDOWS:
                out = _run_quiet(
                    ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                     "-Command", self._COMPONENTS_PS],
                    timeout=8.0,
                )
            if out:
                try:
                    import json as _json
                    data = _json.loads(out) or {}
                    self._motherboard = (data.get("motherboard") or self._motherboard or "").strip()
                    self._monitor = (data.get("monitor") or self._monitor or "").strip()
                    self._keyboard = (data.get("keyboard") or self._keyboard or "").strip()
                    self._mouse = (data.get("mouse") or self._mouse or "").strip()
                    self._os_name = (data.get("os") or self._os_name or "").strip()
                    cpu_name = (data.get("cpu_name") or "").strip()
                    gpu_name = (data.get("gpu_name") or "").strip()
                    if cpu_name:
                        self._cpu_name = cpu_name
                    if gpu_name:
                        self._gpu_name = gpu_name
                except Exception:  # noqa: BLE001
                    _LOG.debug("no se pudo parsear el JSON de componentes", exc_info=True)
            self._components_at = now

    def _ensure_names(self) -> None:
        """Resuelve nombre de CPU/GPU una vez; si falló, reintenta cada TTL."""
        with self._lock:
            if self._cpu_name and self._gpu_name:
                return
            now = time.monotonic()
            if self._names_at and (now - self._names_at) < self._name_cache_ttl_s:
                return
            cpu, gpu = self._query_names()
            self._cpu_name = self._cpu_name or cpu or platform.processor() or ""
            self._gpu_name = self._gpu_name or gpu or ""
            self._names_at = now
            if not (self._cpu_name or self._gpu_name):
                _LOG.debug("No se pudo obtener el nombre de CPU/GPU")

    def _query_names(self) -> tuple[str, str]:
        """CPU y GPU en una sola pasada: nvidia-smi primero, después WMI."""
        gpu = self._query_gpu_nvidia()
        cpu = ""
        if _IS_WINDOWS:
            cpu, wmi_gpu = self._query_wmi_names()
            gpu = gpu or wmi_gpu
        return cpu, gpu

    @staticmethod
    def _query_gpu_nvidia() -> str:
        """Nombre de la primera GPU NVIDIA vía nvidia-smi (rápido si existe)."""
        output = _run_quiet(
            [
                "nvidia-smi",
                "--query-gpu=name",
                "--format=csv,noheader,nounits",
            ]
        )
        if not output:
            return ""
        first_line = output.splitlines()[0].strip()
        return first_line if 0 < len(first_line) <= 120 else ""

    @staticmethod
    def _query_wmi_names() -> tuple[str, str]:
        """CPU y GPU vía CIM/WMI de PowerShell (una sola invocación)."""
        script = (
            "$ErrorActionPreference='SilentlyContinue';"
            "$cpu=(Get-CimInstance Win32_Processor | Select-Object -First 1).Name;"
            "$gpu=(Get-CimInstance Win32_VideoController | Select-Object -First 1).Name;"
            "Write-Output ($cpu + '|' + $gpu)"
        )
        output = _run_quiet(
            [
                "powershell",
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
                script,
            ]
        )
        if not output:
            return "", ""
        cpu, _, gpu = output.partition("|")
        return cpu.strip()[:120], gpu.strip()[:120]

    # ── discos ─────────────────────────────────────────────────────────────

    _TEMPS_PS = r"""
$ErrorActionPreference = 'SilentlyContinue'
$cpu = 0; $gpu = 0
try {
  $z = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature | Select-Object -First 1
  if ($z -and $z.CurrentTemperature) { $cpu = [math]::Round(($z.CurrentTemperature / 10) - 273.15, 1) }
} catch {}
if (-not $cpu -or $cpu -le 0) {
  try {
    $p = Get-CimInstance -Namespace root/cimv2 -ClassName Win32_PerfFormattedData_Counters_ThermalZoneInformation | Select-Object -First 1
    if ($p -and $p.Temperature) { $cpu = [math]::Round(($p.Temperature / 10) - 273.15, 1) }
  } catch {}
}
if (-not $cpu -or $cpu -le 0) {
  try {
    $s = Get-CimInstance -Namespace root/LibreHardwareMonitor -ClassName Sensor | Where-Object { $_.SensorType -eq 'Temperature' -and $_.Name -match 'CPU' } | Select-Object -First 1
    if ($s) { $cpu = [math]::Round([double]$s.Value, 1) }
  } catch {}
}
try {
  $g = (& nvidia-smi --query-gpu=temperature.gpu --format=csv,noheader,nounits 2>$null | Select-Object -First 1)
  if ($g) { $gpu = [double]$g }
} catch {}
[pscustomobject]@{cpu=$cpu;gpu=$gpu} | ConvertTo-Json -Compress
"""

    def _read_temps(self) -> tuple[float, float]:
        """(cpu_temp, gpu_temp) en °C desde ACPI, contador térmico o LHM."""
        now = time.time()
        if self._temps_at and now - self._temps_at < 20.0:
            return self._cpu_temp, self._gpu_temp
        cpu_temp = self._cpu_temp
        gpu_temp = self._gpu_temp
        if _IS_WINDOWS:
            out = _run_quiet(
                ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                 "-Command", self._TEMPS_PS],
                timeout=8.0,
            )
            if out:
                try:
                    import json as _json
                    data = _json.loads(out) or {}
                    cpu_temp = float(data.get("cpu") or 0)
                    gpu_temp = float(data.get("gpu") or 0)
                except Exception:  # noqa: BLE001
                    pass
        self._cpu_temp = round(cpu_temp, 1)
        self._gpu_temp = round(gpu_temp, 1)
        self._temps_at = now
        return self._cpu_temp, self._gpu_temp

    @staticmethod
    def _read_disks() -> list[dict[str, Any]]:
        """Discos fijos con total/libre en GB (sin unidades extraíbles)."""
        if psutil is None:
            return []
        disks: list[dict[str, Any]] = []
        try:
            partitions = psutil.disk_partitions(all=False)
        except Exception:  # noqa: BLE001
            _LOG.warning("No se pudieron enumerar los discos", exc_info=True)
            return disks
        for part in partitions:
            try:
                if not part.fstype or "cdrom" in (part.opts or ""):
                    continue
                usage = psutil.disk_usage(part.mountpoint)
            except (OSError, PermissionError):
                # Unidades de red caídas o sin permisos: se omiten sin ruido.
                _LOG.debug("Disco no legible: %s", part.mountpoint, exc_info=True)
                continue
            except Exception:  # noqa: BLE001
                _LOG.warning("Fallo leyendo el disco %s", part.mountpoint, exc_info=True)
                continue
            disks.append(
                {
                    "mount": part.mountpoint,
                    "total_gb": round(usage.total / (1024**3), 1),
                    "free_gb": round(usage.free / (1024**3), 1),
                    "used_gb": round((usage.total - usage.free) / (1024**3), 1),
                    "percent": round(float(usage.percent), 1),
                }
            )
        return disks

    # ── LAN (throughput medido entre dos llamadas) ─────────────────────────

    def _read_lan_mbps(self) -> float:
        """Mbps de subida+bajada desde la última lectura de `/native/hardware`."""
        if psutil is None:
            return 0.0
        try:
            counters = psutil.net_io_counters()
            total_bytes = int(counters.bytes_recv) + int(counters.bytes_sent)
        except Exception:  # noqa: BLE001
            _LOG.warning("No se pudo leer net_io_counters", exc_info=True)
            return self._lan_mbps
        now = time.monotonic()
        with self._lock:
            previous = self._net_prev
            self._net_prev = (now, total_bytes)
        if previous is None:
            return 0.0
        elapsed = now - previous[0]
        if elapsed < 0.2:
            # Dos requests seguidos: no hay ventana de medición válida.
            return self._lan_mbps
        delta = total_bytes - previous[1]
        if delta < 0:
            # El contador se reinició (interfaz caída/reconectada).
            self._lan_mbps = 0.0
            return 0.0
        mbps = (delta * 8.0) / elapsed / 1_000_000.0
        if 0.0 <= mbps < 100_000.0:
            self._lan_mbps = round(mbps, 2)
        return self._lan_mbps
