"""Utilidad de lanzamiento tolerante para robots y pruebas.

- Si la ruta existe, se ejecuta con argumentos.
- Si no existe pero parece protocolo/URL/.lnk, se usa `os.startfile`.
- Si tampoco, se resuelven ubicaciones típicas de lanzadores.
Nunca lanza excepción: devuelve (ok, detalle) para mostrarlo en el log.
"""

from __future__ import annotations

import os
import platform
import subprocess
from pathlib import Path

_IS_WINDOWS = platform.system() == "Windows"

# Rutas típicas por si el admin dejó la de fábrica.
_FALLBACKS = {
    "epicgameslauncher.exe": [
        r"C:\Program Files (x86)\Epic Games\Launcher\Portal\Binaries\Win32\EpicGamesLauncher.exe",
        r"C:\Program Files\Epic Games\Launcher\Portal\Binaries\Win32\EpicGamesLauncher.exe",
    ],
    "steam.exe": [
        r"C:\Program Files (x86)\Steam\steam.exe",
        r"C:\Program Files\Steam\steam.exe",
        r"C:\Steam\steam.exe",
    ],
}


def _resolve(exe: str) -> str:
    text = (exe or "").strip().strip('"')
    if not text:
        return ""
    if os.path.exists(text):
        return text
    for key, candidates in _FALLBACKS.items():
        if text.lower().endswith(key) or text.lower() == key:
            for candidate in candidates:
                if os.path.exists(candidate):
                    return candidate
    return ""


def start_program(exe: str, args: str = "", user: str = "", password: str = "") -> tuple[bool, str]:
    """Lanza un programa. Devuelve (ok, detalle legible)."""
    raw = (exe or "").strip().strip('"')
    if not raw:
        return False, "sin ejecutable configurado"

    expanded = (args or "").replace("{user}", user).replace("{pass}", password)
    resolved = _resolve(raw)
    if resolved:
        try:
            import shlex

            subprocess.Popen([resolved, *shlex.split(expanded)], close_fds=True)
            return True, f"ejecutado {resolved}"
        except OSError as exc:
            return False, f"no se pudo ejecutar {resolved}: {exc}"

    # Protocolo / .lnk / UWP → startfile
    if _IS_WINDOWS and (raw.endswith(".lnk") or "://" in raw or "." not in Path(raw).name):
        try:
            os.startfile(raw)  # type: ignore[attr-defined]
            return True, f"abierto con el sistema: {raw}"
        except OSError as exc:
            return False, f"no se pudo abrir {raw}: {exc}"

    return False, f"no existe el ejecutable: {raw}"
