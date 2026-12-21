"""Comandos remotos del administrador sobre la PC cliente.

Se exponen por `POST /native/cmd` (el host valida el token como el resto).
Acciones:
  - apps    : lista de aplicaciones en ejecución (top 25 por memoria)
  - exec    : ejecuta un programa o comando
  - batch   : escribe y ejecuta un archivo .bat/.ps1 temporal
  - volume  : sube/baja/silencia el volumen
  - file    : guarda un archivo enviado por el administrador (base64)
"""

from __future__ import annotations

import base64
import logging
import os
import platform
import re
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any

__all__ = ["run_command"]

_LOG = logging.getLogger("host.commands")
_IS_WINDOWS = platform.system() == "Windows"
_CREATE_NO_WINDOW = 0x08000000
_MAX_OUTPUT = 4000
_MAX_FILE_BYTES = 12 * 1024 * 1024


def _run(args: list[str], timeout: float = 20.0) -> tuple[int, str]:
    try:
        completed = subprocess.run(
            args,
            capture_output=True,
            text=True,
            timeout=timeout,
            creationflags=_CREATE_NO_WINDOW if _IS_WINDOWS else 0,
            check=False,
        )
        output = (completed.stdout or "") + (completed.stderr or "")
        return completed.returncode, output.strip()[:_MAX_OUTPUT]
    except subprocess.TimeoutExpired:
        return -1, "Tiempo de espera agotado"
    except OSError as exc:
        return -1, str(exc)


def _files_dir() -> Path:
    root = Path(os.environ.get("RANCHGEEK_HOME") or Path(__file__).resolve().parents[1])
    folder = root / "files"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def _list_apps() -> dict[str, Any]:
    rows: list[dict[str, Any]] = []
    try:
        import psutil  # type: ignore

        for proc in psutil.process_iter(["pid", "name", "memory_info", "cpu_percent"]):
            try:
                info = proc.info
                name = (info.get("name") or "").strip()
                if not name:
                    continue
                memory = 0
                if info.get("memory_info"):
                    memory = int(info["memory_info"].rss / (1024 * 1024))
                try:
                    path = proc.exe() or ""
                except Exception:  # noqa: BLE001
                    path = ""
                rows.append({
                    "pid": int(info.get("pid") or 0),
                    "name": name,
                    "memory_mb": memory,
                    "path": path,
                })
            except Exception:  # noqa: BLE001
                continue
    except Exception:  # noqa: BLE001
        return {"apps": [], "error": "psutil no disponible"}
    rows.sort(key=lambda row: row["memory_mb"], reverse=True)
    return {"apps": rows[:25]}


def _volume(payload: dict[str, Any]) -> dict[str, Any]:
    action = str(payload.get("action") or "mute").strip().lower()
    level = payload.get("level")
    if not _IS_WINDOWS:
        return {"ok": False, "error": "Solo Windows"}
    # Teclas multimedia (0xAD bajar, 0xAF subir, 0xAE silenciar) vía PowerShell.
    key_map = {"down": 0xAE, "up": 0xAF, "mute": 0xAD}
    try:
        if action == "set" and level is not None:
            pct = max(0, min(100, int(level)))
            steps = max(1, round((100 - pct) / 2))
            key = 0xAE
        else:
            key = key_map.get(action, 0xAD)
            steps = 1
        script = (
            "$s=New-Object -ComObject WScript.Shell;"
            f"1..{steps} | ForEach-Object {{ $s.SendKeys([char]{key}) }}"
        )
        code, out = _run(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                          "-Command", script], timeout=12)
        return {"ok": code == 0, "output": out, "action": action, "level": level}
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc)}


def _exec(payload: dict[str, Any]) -> dict[str, Any]:
    command = str(payload.get("command") or "").strip()
    if not command:
        return {"ok": False, "error": "Comando vacío"}
    timeout = float(payload.get("timeout_s") or 30)
    # Se ejecuta con shell para aceptar rutas con espacios / UNC.
    try:
        completed = subprocess.run(
            command,
            shell=True,
            capture_output=True,
            text=True,
            timeout=timeout,
            creationflags=_CREATE_NO_WINDOW if _IS_WINDOWS else 0,
            check=False,
        )
        output = ((completed.stdout or "") + (completed.stderr or "")).strip()[:_MAX_OUTPUT]
        return {"ok": completed.returncode == 0, "code": completed.returncode, "output": output}
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "Tiempo de espera agotado"}
    except OSError as exc:
        return {"ok": False, "error": str(exc)}


def _batch(payload: dict[str, Any]) -> dict[str, Any]:
    content = str(payload.get("content") or "")
    if not content.strip():
        return {"ok": False, "error": "Contenido vacío"}
    extension = ".ps1" if str(payload.get("kind") or "").lower() == "ps1" else ".bat"
    name = re.sub(r"[^A-Za-z0-9._-]", "", str(payload.get("name") or f"rg_{int(time.time())}"))
    if not name.lower().endswith(extension):
        name += extension
    path = Path(tempfile.gettempdir()) / name
    path.write_text(content, encoding="utf-8", errors="replace")
    if extension == ".ps1":
        return _exec({"command": f'powershell -NoProfile -ExecutionPolicy Bypass -File "{path}"',
                      "timeout_s": payload.get("timeout_s") or 60})
    return _exec({"command": f'cmd /c "{path}"', "timeout_s": payload.get("timeout_s") or 60})


def _file(payload: dict[str, Any]) -> dict[str, Any]:
    raw = str(payload.get("content_b64") or "")
    name = re.sub(r"[^A-Za-z0-9._-]", "_", str(payload.get("name") or f"archivo_{int(time.time())}"))
    if not raw:
        return {"ok": False, "error": "Archivo vacío"}
    data = base64.b64decode(raw)
    if len(data) > _MAX_FILE_BYTES:
        return {"ok": False, "error": "Archivo demasiado grande (máx. 12 MB)"}
    folder = _files_dir()
    target = folder / name
    target.write_bytes(data)
    result: dict[str, Any] = {"ok": True, "path": str(target), "size": len(data)}
    if payload.get("run"):
        result["exec"] = _exec({"command": f'"{target}"' if not name.endswith((".bat", ".ps1", ".cmd")) else f'cmd /c "{target}"'})
    return result




# ── Explorador de archivos remoto ────────────────────────────────────────────
_DRIVES: list[str] = []


def _windows_drives() -> list[str]:
    if not _IS_WINDOWS:
        return ["/"]
    found = []
    for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
        root = f"{letter}:\\"
        if os.path.exists(root):
            found.append(root)
    return found


_SPECIAL_FOLDERS = {
    "desktop": ["Desktop", "Escritorio", "OneDrive/Desktop", "OneDrive/Escritorio"],
    "downloads": ["Downloads", "Descargas", "OneDrive/Downloads"],
    "documents": ["Documents", "Documentos", "OneDrive/Documents"],
    "pictures": ["Pictures", "Imagenes", "Imágenes"],
}


def _special(raw: str) -> str | None:
    key = str(raw or "").strip().lower()
    import os as _os
    profile = Path(_os.environ.get("USERPROFILE") or Path.home())
    if key == "home":
        return str(profile)
    if key not in _SPECIAL_FOLDERS:
        return None
    for candidate in _SPECIAL_FOLDERS[key]:
        path = profile / candidate
        if path.exists():
            return str(path)
    return str(profile / _SPECIAL_FOLDERS[key][0])


def _safe_path(raw: Any) -> Path:
    text = str(raw or "").strip()
    if not text:
        return Path.home()
    return Path(text)


def _entries(path: Path) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    try:
        for item in path.iterdir():
            try:
                stat = item.stat()
                rows.append({
                    "name": item.name,
                    "is_dir": item.is_dir(),
                    "size": 0 if item.is_dir() else int(stat.st_size),
                    "modified": int(stat.st_mtime),
                })
            except OSError:
                continue
    except PermissionError:
        pass
    rows.sort(key=lambda row: (not row["is_dir"], row["name"].lower()))
    return rows


def _fs_list(payload: dict[str, Any]) -> dict[str, Any]:
    special = _special(payload.get("path"))
    target = Path(special) if special else _safe_path(payload.get("path"))
    if target.is_file():
        target = target.parent
    if not target.exists():
        target = Path.home()
    parent = target.parent if target.parent != target else None
    return {
        "ok": True,
        "path": str(target),
        "parent": str(parent) if parent else "",
        "drives": _windows_drives(),
        "entries": _entries(target),
    }


def _fs_mkdir(payload: dict[str, Any]) -> dict[str, Any]:
    base = _safe_path(payload.get("path"))
    name = str(payload.get("name") or "").strip()
    if not name:
        return {"ok": False, "error": "Falta el nombre"}
    target = base / name
    target.mkdir(parents=True, exist_ok=True)
    return {"ok": True, "path": str(target)}


def _fs_delete(payload: dict[str, Any]) -> dict[str, Any]:
    target = _safe_path(payload.get("path"))
    if not target.exists():
        return {"ok": False, "error": "No existe"}
    try:
        if target.is_dir():
            import shutil

            shutil.rmtree(target)
        else:
            target.unlink()
        return {"ok": True}
    except OSError as exc:
        return {"ok": False, "error": str(exc)}


def _fs_download(payload: dict[str, Any]) -> dict[str, Any]:
    target = _safe_path(payload.get("path"))
    if not target.is_file():
        return {"ok": False, "error": "No es un archivo"}
    size = target.stat().st_size
    if size > _MAX_FILE_BYTES:
        return {"ok": False, "error": "El archivo supera 12 MB"}
    data = target.read_bytes()
    return {
        "ok": True,
        "name": target.name,
        "size": size,
        "content_b64": base64.b64encode(data).decode("ascii"),
    }


def _fs_upload(payload: dict[str, Any]) -> dict[str, Any]:
    folder = _safe_path(payload.get("path"))
    name = re.sub(r"[^A-Za-z0-9._ -]", "_", str(payload.get("name") or "")).strip()
    raw = str(payload.get("content_b64") or "")
    if not name or not raw:
        return {"ok": False, "error": "Faltan datos"}
    data = base64.b64decode(raw)
    if len(data) > _MAX_FILE_BYTES:
        return {"ok": False, "error": "El archivo supera 12 MB"}
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / name
    target.write_bytes(data)
    return {"ok": True, "path": str(target), "size": len(data)}




_PROTECTED = {
    "system", "system idle process", "explorer.exe", "winlogon.exe", "csrss.exe",
    "services.exe", "lsass.exe", "smss.exe", "wininit.exe", "svchost.exe",
    "RanchGeekCliente.exe", "python.exe", "RanchGeekCliente",
}


def _kill(payload: dict[str, Any]) -> dict[str, Any]:
    pids = payload.get("pids")
    if not isinstance(pids, list):
        pid = int(payload.get("pid") or 0)
        pids = [pid] if pid else []
    if not pids:
        return {"ok": False, "error": "Falta el PID"}
    import psutil  # type: ignore

    killed: list[int] = []
    failed: list[dict[str, Any]] = []
    for raw in pids[:100]:
        try:
            pid = int(raw)
        except (TypeError, ValueError):
            continue
        try:
            proc = psutil.Process(pid)
            if proc.name().lower() in _PROTECTED or pid in (0, 4):
                failed.append({"pid": pid, "error": "protegido"})
                continue
            proc.terminate()
            killed.append(pid)
        except Exception as exc:  # noqa: BLE001
            failed.append({"pid": pid, "error": str(exc)})
    return {"ok": True, "killed": killed, "failed": failed}


def _installed(payload: dict[str, Any]) -> dict[str, Any]:
    if not _IS_WINDOWS:
        return {"ok": True, "items": []}
    script = (
        "Get-ItemProperty "
        "'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',"
        "'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' "
        "| Where-Object { $_.DisplayName } "
        "| Select-Object DisplayName,DisplayVersion,Publisher "
        "| Sort-Object DisplayName | ConvertTo-Json -Compress"
    )
    code, out = _run(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                      "-Command", script], timeout=30)
    items: list[dict[str, Any]] = []
    if out:
        try:
            import json

            parsed = json.loads(out)
            for row in (parsed if isinstance(parsed, list) else [parsed]):
                items.append({
                    "name": row.get("DisplayName") or "",
                    "version": row.get("DisplayVersion") or "",
                    "publisher": row.get("Publisher") or "",
                })
        except Exception:  # noqa: BLE001
            pass
    return {"ok": True, "items": items}


def _net(payload: dict[str, Any]) -> dict[str, Any]:
    if not _IS_WINDOWS:
        return {"ok": True}
    code, out = _run(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                      "-Command",
                      "Get-NetIPConfiguration | Where-Object { $_.IPv4Address } | ForEach-Object { "
                      "[pscustomobject]@{adapter=$_.InterfaceAlias; ip=$_.IPv4Address.IPAddress; "
                      "mac=$_.NetAdapter.MacAddress; gateway=$_.IPv4DefaultGateway.NextHop} } "
                      "| ConvertTo-Json -Compress"], timeout=20)
    items: list[dict[str, Any]] = []
    if out:
        try:
            import json

            parsed = json.loads(out)
            for row in (parsed if isinstance(parsed, list) else [parsed]):
                items.append({
                    "adapter": row.get("adapter") or "",
                    "ip": row.get("ip") or "",
                    "mac": row.get("mac") or "",
                    "gateway": row.get("gateway") or "",
                })
        except Exception:  # noqa: BLE001
            pass
    return {"ok": True, "items": items}


def _system(payload: dict[str, Any]) -> dict[str, Any]:
    info: dict[str, Any] = {"ok": True}
    try:
        import platform as _platform

        info["hostname"] = _platform.node()
        info["os"] = f"{_platform.system()} {_platform.release()} {_platform.version()}"
        info["cpu"] = _platform.processor()
        info["arch"] = _platform.machine()
    except Exception:  # noqa: BLE001
        pass
    try:
        import psutil  # type: ignore

        info["cpu_percent"] = psutil.cpu_percent(interval=0.2)
        info["ram_percent"] = psutil.virtual_memory().percent
        info["ram_total_gb"] = round(psutil.virtual_memory().total / (1024 ** 3), 1)
        info["uptime_s"] = int(__import__("time").time() - psutil.boot_time())
        info["processes"] = len(psutil.pids())
    except Exception:  # noqa: BLE001
        pass
    return info




# ── Dispositivos de audio ────────────────────────────────────────────────────
_AUDIO_PS = r"""
Add-Type @"
using System;
using System.Runtime.InteropServices;
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IntPtr device);
    int GetDevice(string id, out IntPtr device);
    int RegisterEndpointNotificationCallback(IntPtr client);
    int UnregisterEndpointNotificationCallback(IntPtr client);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
    int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    int OpenPropertyStore(int access, out IntPtr properties);
    int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    int GetState(out int state);
}
[Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceCollection {
    int GetCount(out int count);
    int Item(int index, out IntPtr device);
}
"@
"""


def _audio_devices(payload: dict[str, Any]) -> dict[str, Any]:
    if not _IS_WINDOWS:
        return {"ok": True, "devices": []}
    script = (
        "$d = Get-PnpDevice -Class AudioEndpoint -Status OK | "
        "Select-Object FriendlyName, InstanceId; $d | ConvertTo-Json -Compress"
    )
    code, out = _run(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], timeout=25)
    items: list[dict[str, Any]] = []
    if out:
        try:
            import json

            parsed = json.loads(out)
            for row in (parsed if isinstance(parsed, list) else [parsed]):
                name = str(row.get("FriendlyName") or "").strip()
                if name:
                    items.append({"name": name, "id": row.get("InstanceId") or ""})
        except Exception:  # noqa: BLE001
            pass
    return {"ok": True, "devices": items}


def _audio_set(payload: dict[str, Any]) -> dict[str, Any]:
    if not _IS_WINDOWS:
        return {"ok": False, "error": "Solo Windows"}
    name = str(payload.get("name") or "").strip()
    if not name:
        return {"ok": False, "error": "Falta el dispositivo"}
    script = (
        "$ErrorActionPreference='Stop';"
        "if (-not (Get-Module -ListAvailable AudioDeviceCmdlets)) { throw 'Sin AudioDeviceCmdlets' };"
        "Import-Module AudioDeviceCmdlets;"
        "Get-AudioDevice -List | Where-Object { $_.Name -like '*" + name.replace("'", "''") + "*' } | "
        "Set-AudioDevice -ErrorAction Stop | Out-Null; 'ok'"
    )
    code, out = _run(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], timeout=30)
    ok = code == 0 and 'ok' in (out or '').lower()
    if not ok:
        return {"ok": False, "error": out.strip()[:400] or "No se pudo cambiar el dispositivo (requiere AudioDeviceCmdlets)"}
    return {"ok": True, "device": name}


def _cursor(payload: dict[str, Any]) -> dict[str, Any]:
    """Posición actual del cursor (para el botón «Capturar»)."""
    try:
        import ctypes

        class _P(ctypes.Structure):
            _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]

        point = _P()
        ctypes.windll.user32.GetCursorPos(ctypes.byref(point))
        return {"ok": True, "x": int(point.x), "y": int(point.y)}
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc)}


def _robot_test(payload: dict[str, Any]) -> dict[str, Any]:
    """Ejecuta los pasos de un robot con credenciales de prueba (sin tocar cuentas)."""
    steps = payload.get("steps")
    exe = str(payload.get("exe") or "").strip()
    args = str(payload.get("args") or "").strip()
    if (not isinstance(steps, list) or not steps) and not exe:
        return {"ok": False, "error": "El robot no tiene pasos ni ejecutable"}
    from . import robot_engine  # type: ignore

    launched = False
    detail = ""
    if exe:
        from . import launch_util  # type: ignore

        launched, detail = launch_util.start_program(exe, args, "USUARIO_DEMO", "CLAVE_DEMO")
        if not launched and not steps:
            return {"ok": False, "error": detail}

    _LOG.info("robot_test: lanzando %s (%s) pasos=%s", exe or "(sin exe)", detail or "-", len(steps or []))
    # El launcher debe quedar al frente: si los pasos no traen "focus", se busca
    # la ventana por el nombre del ejecutable antes de escribir nada.
    fuerza_ventana = ""
    lowered = exe.lower()
    if "epic" in lowered:
        fuerza_ventana = "Epic"
    elif "steam" in lowered:
        fuerza_ventana = "Steam"
    tiene_focus = any(str(s.get("type", "")).strip().lower() == "focus" for s in (steps or []) if isinstance(s, dict))
    if launched and fuerza_ventana and not tiene_focus:
        ok_focus = robot_engine.wait_and_focus(fuerza_ventana, 20)
        _LOG.info("robot_test: foco automático en '%s' -> %s", fuerza_ventana, ok_focus)
    result = robot_engine.run_steps(steps or [], user="USUARIO_DEMO", password="CLAVE_DEMO")
    if launched and fuerza_ventana and not tiene_focus:
        result.setdefault("log", []).insert(0, f"enfoca {fuerza_ventana} (automático)")
    for line in (result.get("log") or []):
        _LOG.info("robot_test paso: %s", line)
    _LOG.info("robot_test: ok=%s error=%s", result.get("ok"), result.get("error") or "-")
    result["launched"] = launched
    result.setdefault("log", []).insert(0, f"lanzar: {detail or exe}")
    return result


def run_command(action: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    """Punto de entrada único: nunca lanza, siempre devuelve dict con ok."""
    data = payload if isinstance(payload, dict) else {}
    action = str(action or "").strip().lower()
    try:
        if action == "robot_test":
            return _robot_test(data)
        if action == "cursor":
            return _cursor(data)
        if action == "apps":
            return {"ok": True, **_list_apps()}
        if action == "kill":
            return _kill(data)
        if action == "installed":
            return _installed(data)
        if action == "net":
            return _net(data)
        if action == "system":
            return _system(data)
        if action == "volume":
            return _volume(data)
        if action == "audio_list":
            return _audio_devices(data)
        if action == "audio_set":
            return _audio_set(data)
        if action == "exec":
            return _exec(data)
        if action == "batch":
            return _batch(data)
        if action == "file":
            return _file(data)
        if action == "fs_list":
            return _fs_list(data)
        if action == "fs_mkdir":
            return _fs_mkdir(data)
        if action == "fs_delete":
            return _fs_delete(data)
        if action == "fs_download":
            return _fs_download(data)
        if action == "fs_upload":
            return _fs_upload(data)
        if action == "drives":
            return {"ok": True, "drives": _windows_drives()}
        return {"ok": False, "error": f"Acción desconocida: {action}"}
    except Exception as exc:  # noqa: BLE001
        _LOG.warning("comando %s falló", action, exc_info=True)
        return {"ok": False, "error": str(exc)}
