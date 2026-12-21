"""Inactividad real del usuario a partir de `GetLastInputInfo`.

No usa hilos ni timers: el host pregunta "¿cuántos segundos pasaron desde el
último mouse/teclado?" bajo demanda. Es la señal que usa la UI para congelar
animaciones y la que puede usar el kiosco para pausar una sesión por inactividad.
"""

from __future__ import annotations

import ctypes
import logging
import platform
from ctypes import wintypes

__all__ = ["seconds_since_input", "idle_seconds", "is_idle", "last_input_tick_ms"]

_IS_WINDOWS = platform.system() == "Windows"
_LOG = logging.getLogger("host.activity")

if _IS_WINDOWS:
    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    class _LASTINPUTINFO(ctypes.Structure):
        """LASTINPUTINFO de winuser.h."""

        _fields_ = [
            ("cbSize", wintypes.UINT),
            ("dwTime", wintypes.DWORD),
        ]

    _user32.GetLastInputInfo.argtypes = (ctypes.POINTER(_LASTINPUTINFO),)
    _user32.GetLastInputInfo.restype = wintypes.BOOL
    _kernel32.GetTickCount.argtypes = ()
    _kernel32.GetTickCount.restype = wintypes.DWORD


def _query_last_input_tick() -> int | None:
    """Devuelve el tick (ms) del último input, o None si la API falla."""
    if not _IS_WINDOWS:
        return None
    info = _LASTINPUTINFO()
    info.cbSize = ctypes.sizeof(_LASTINPUTINFO)
    try:
        if not _user32.GetLastInputInfo(ctypes.byref(info)):
            _LOG.debug("GetLastInputInfo falló (error=%s)", ctypes.get_last_error())
            return None
        return int(info.dwTime)
    except (OSError, ValueError):
        _LOG.warning("GetLastInputInfo no disponible", exc_info=True)
        return None


def last_input_tick_ms() -> int | None:
    """Tick de `GetTickCount()` del último input (para diagnóstico)."""
    return _query_last_input_tick()


def seconds_since_input() -> float:
    """Segundos transcurridos desde el último mouse/teclado.

    Returns:
        Segundos (>= 0). Devuelve 0.0 si la plataforma no es Windows o la
        consulta falla, para que la UI nunca reciba un valor negativo o None.
    """
    if not _IS_WINDOWS:
        return 0.0
    last_tick = _query_last_input_tick()
    if last_tick is None:
        return 0.0
    try:
        now = int(_kernel32.GetTickCount()) & 0xFFFFFFFF
        # DWORD da la vuelta cada ~49.7 días: la resta modular mantiene el
        # resultado correcto también justo después del wrap.
        delta_ms = (now - last_tick) & 0xFFFFFFFF
        return max(0.0, delta_ms / 1000.0)
    except (OSError, ValueError):
        _LOG.warning("No se pudo calcular el tiempo de inactividad", exc_info=True)
        return 0.0


def idle_seconds() -> float:
    """Alias de `seconds_since_input()` (nombre usado por /native/status)."""
    return seconds_since_input()


def is_idle(threshold_s: float) -> bool:
    """True si el usuario lleva más de `threshold_s` segundos sin tocar nada."""
    if threshold_s <= 0:
        return True
    return seconds_since_input() >= float(threshold_s)
