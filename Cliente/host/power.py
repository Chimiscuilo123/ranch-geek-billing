"""Acciones de energía del host (reiniciar, apagar, cerrar sesión, suspender).

Este módulo sólo construye el comando y lo ejecuta; la autorización vive en el
endpoint `/native/power` de `server.py`.

Guardia de seguridad (documentada también en el endpoint):
- Se permite cuando el **kiosco NO está activo** (`KioskGuard.is_active == False`;
  el runtime lo pone en ese estado al llamar `POST /native/kiosk {enabled:false}`
  o al apagar la estación).
- O cuando el host corre en **demo/dev**, modos pensados para pruebas.

Nunca se ejecuta nada sin `confirm:true`. `dry_run:true` devuelve el comando que
se ejecutaría sin lanzarlo (imprescindible para pruebas y para la UI).
"""

from __future__ import annotations

import logging
import os
import platform
import subprocess

__all__ = [
    "ACTIONS",
    "DEFAULT_DELAY_S",
    "MAX_DELAY_S",
    "PowerError",
    "build_command",
    "execute_command",
    "normalize_delay",
    "power_allowed",
]

_LOG = logging.getLogger("host.power")

ACTIONS = ("restart", "shutdown", "logoff", "sleep")
DEFAULT_DELAY_S = 0
MAX_DELAY_S = 300
_EXECUTE_TIMEOUT_S = 15.0
_CREATE_NO_WINDOW = 0x08000000
_IS_WINDOWS = platform.system() == "Windows"


class PowerError(RuntimeError):
    """Falla al ejecutar la acción de energía."""


def normalize_delay(value: object) -> int:
    """Valida `delay_s` (0..300, default 0). Lanza ValueError si no es numérico."""
    if value is None or value == "":
        return DEFAULT_DELAY_S
    if isinstance(value, bool):
        raise ValueError("delay_s debe ser un número entero de segundos.")
    try:
        delay = int(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        raise ValueError("delay_s debe ser un número entero de segundos.") from None
    return max(0, min(MAX_DELAY_S, delay))


def build_command(action: str, delay_s: int = DEFAULT_DELAY_S) -> list[str]:
    """Comando de Windows para la acción pedida.

    Args:
        action: restart | shutdown | logoff | sleep.
        delay_s: 0..300 (sólo aplica a restart/shutdown).
    """
    normalized = str(action or "").strip().lower()
    delay = max(0, min(MAX_DELAY_S, int(delay_s)))
    if normalized == "restart":
        return ["shutdown", "/r", "/t", str(delay), "/f"]
    if normalized == "shutdown":
        return ["shutdown", "/s", "/t", str(delay), "/f"]
    if normalized == "logoff":
        # `shutdown /l` no admite /t; se mantiene /f por compatibilidad.
        return ["shutdown", "/l", "/f"]
    if normalized == "sleep":
        return ["rundll32.exe", "powrprof.dll,SetSuspendState", "0,1,0"]
    raise ValueError(f"Acción de energía desconocida: {action!r}")


def execute_command(command: list[str]) -> None:
    """Ejecuta el comando sin bloquear la consola y reporta fallas.

    Se llama desde `asyncio.to_thread`, nunca desde el event loop.
    """
    if not command:
        raise PowerError("Comando de energía vacío.")
    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=_EXECUTE_TIMEOUT_S,
            creationflags=_CREATE_NO_WINDOW if os.name == "nt" else 0,
            check=False,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise PowerError(f"No se pudo ejecutar la acción de energía: {exc}") from exc
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout or "").strip()
        raise PowerError(
            f"El comando de energía devolvió {completed.returncode}: {detail[:300]}"
        )
    _LOG.debug("Comando de energía ejecutado: %s", command)


def power_allowed(*, kiosk_active: bool, demo: bool, dev: bool, trusted: bool = False) -> tuple[bool, str]:
    """Autoriza la acción de energía según kiosco y modo de ejecución.

    Returns:
        (allowed, reason). `reason` explica el bloqueo cuando allowed es False.
    """
    # `trusted` = la orden viene del servidor (administrador). El bloqueo del
    # kiosco impide que un usuario apague el equipo, no que el mostrador lo haga.
    if kiosk_active and not (demo or dev) and not trusted:
        return False, "Kiosco bloqueado"
    if not _IS_WINDOWS:
        return False, "Las acciones de energía sólo están disponibles en Windows."
    return True, ""
