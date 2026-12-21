"""Motor de robots de inicio de sesión (sin dependencias externas).

Pasos soportados (lista de diccionarios):
  {"type": "run",   "value": "C:\\...\\steam.exe", "args": "-login"}   lanza un programa
  {"type": "focus", "value": "Steam"}                                  enfoca una ventana por título
  {"type": "type",  "value": "texto {user} {pass}"}                    escribe texto (soporta unicode)
  {"type": "key",   "value": "enter|tab|esc|down|..."}                 pulsa una tecla
  {"type": "wait",  "value": 1500}                                     espera milisegundos
  {"type": "click", "x": 100, "y": 200}                                clic en coordenadas de pantalla

Los marcadores {user} y {pass} se sustituyen antes de ejecutar. El motor nunca
registra la contraseña: los logs la enmascaran.
"""

from __future__ import annotations

import ctypes
import logging
import platform
import subprocess
import time
from typing import Any

__all__ = ["run_steps", "SUPPORTED"]

log = logging.getLogger("host.robot")
_IS_WINDOWS = platform.system() == "Windows"

SUPPORTED = (
    "run", "focus", "type", "key", "wait", "click", "focus_click",
    "type_username", "type_password", "paste_username", "paste_password",
)

_KEYS = {
    "enter": 0x0D, "tab": 0x09, "esc": 0x1B, "escape": 0x1B, "space": 0x20,
    "backspace": 0x08, "delete": 0x2E, "up": 0x26, "down": 0x28, "left": 0x25, "right": 0x27,
    "home": 0x24, "end": 0x23, "f2": 0x71, "f5": 0x74,
}

if _IS_WINDOWS:
    _user32 = ctypes.WinDLL("user32", use_last_error=True)

    class _KEYBDINPUT(ctypes.Structure):
        _fields_ = [("wVk", ctypes.c_ushort), ("wScan", ctypes.c_ushort),
                    ("dwFlags", ctypes.c_ulong), ("time", ctypes.c_ulong),
                    ("dwExtraInfo", ctypes.POINTER(ctypes.c_ulong))]

    class _INPUT(ctypes.Structure):
        class _U(ctypes.Union):
            _fields_ = [("ki", _KEYBDINPUT)]
        _anonymous_ = ("u",)
        _fields_ = [("type", ctypes.c_ulong), ("u", _U)]

    def _send_key(vk: int, *, unicode_char: bool = False, keyup: bool = False) -> None:
        flags = 0x0004 if unicode_char else 0  # KEYEVENTF_UNICODE
        if keyup:
            flags |= 0x0002  # KEYEVENTF_KEYUP
        if unicode_char and keyup:
            flags |= 0x0002
        entry = _INPUT(type=1)
        entry.ki = _KEYBDINPUT(wVk=0 if unicode_char else vk, wScan=vk if unicode_char else 0,
                               dwFlags=flags, time=0, dwExtraInfo=None)
        _user32.SendInput(1, ctypes.byref(entry), ctypes.sizeof(_INPUT))

    def _type_text(text: str) -> None:
        for ch in text:
            code = ord(ch)
            _send_key(code, unicode_char=True)
            _send_key(code, unicode_char=True, keyup=True)
            time.sleep(0.01)

    def _press(vk: int) -> None:
        _send_key(vk)
        _send_key(vk, keyup=True)

    def _focus_window(title: str) -> bool:
        if not title:
            return False
        found: list[int] = []

        @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
        def _enum(hwnd, _lparam):
            length = _user32.GetWindowTextLengthW(hwnd)
            if length <= 0:
                return True
            buf = ctypes.create_unicode_buffer(length + 1)
            _user32.GetWindowTextW(hwnd, buf, length + 1)
            if title.lower() in buf.value.lower() and _user32.IsWindowVisible(hwnd):
                found.append(hwnd)
                return False
            return True

        _user32.EnumWindows(_enum, 0)
        if not found:
            return False
        hwnd = found[0]
        _user32.ShowWindow(hwnd, 9)  # SW_RESTORE
        _user32.SetForegroundWindow(hwnd)
        return True

    def _click(x: int, y: int) -> None:
        _user32.SetCursorPos(int(x), int(y))
        time.sleep(0.05)
        _user32.mouse_event(0x0002, 0, 0, 0, 0)  # LEFTDOWN
        _user32.mouse_event(0x0004, 0, 0, 0, 0)  # LEFTUP
else:  # pragma: no cover - solo Windows en producción
    def _type_text(text: str) -> None:
        raise RuntimeError("Automatización disponible solo en Windows")

    def _press(vk: int) -> None:
        raise RuntimeError("Automatización disponible solo en Windows")

    def _focus_window(title: str) -> bool:
        return False

    def _click(x: int, y: int) -> None:
        raise RuntimeError("Automatización disponible solo en Windows")


def wait_and_focus(title: str, timeout_s: float = 20.0) -> bool:
    """Espera hasta que aparezca una ventana con ese título y la trae al frente."""
    if not title:
        return False
    end = time.monotonic() + max(1.0, float(timeout_s))
    while time.monotonic() < end:
        try:
            if _focus_window(title):
                return True
        except Exception:  # noqa: BLE001
            pass
        time.sleep(0.5)
    return False


def run_steps(steps: list[dict[str, Any]], *, user: str = "", password: str = "") -> dict[str, Any]:
    """Ejecuta la lista de pasos. Devuelve `{ok, executed, log, error}`."""
    if not isinstance(steps, list) or not steps:
        return {"ok": False, "executed": 0, "log": [], "error": "El robot no tiene pasos"}

    trail: list[str] = []
    executed = 0
    started = time.monotonic()
    for index, raw in enumerate(steps, start=1):
        if not isinstance(raw, dict):
            continue
        kind = str(raw.get("type") or "").strip().lower()
        if kind not in SUPPORTED and not kind.startswith("press_"):
            trail.append(f"#{index} tipo desconocido: {kind}")
            continue
        try:
            if kind == "wait":
                amount = float(raw.get("value") or 0)
                ms = amount * 1000.0 if amount < 120 else amount
                ms = max(0, min(120000, int(ms)))
                time.sleep(ms / 1000.0)
                trail.append(f"#{index} espera {ms} ms (valor bruto {raw.get('value')!r}, transcurrido {int((time.monotonic()-started)*1000)} ms)")
            elif kind == "run":
                exe = str(raw.get("value") or "").strip()
                if not exe:
                    trail.append(f"#{index} run sin ejecutable")
                    continue
                extra = str(raw.get("args") or "").replace("{user}", user).replace("{pass}", password)
                cmd = f'"{exe}"' + (f" {extra}" if extra.strip() else "")
                subprocess.Popen(cmd, shell=True, close_fds=True)
                trail.append(f"#{index} ejecuta {exe}")
            elif kind == "focus":
                ok = _focus_window(str(raw.get("value") or ""))
                trail.append(f"#{index} enfoca '{raw.get('value')}' -> {ok}")
            elif kind == "type":
                text = str(raw.get("value") or "").replace("{user}", user).replace("{pass}", password)
                _type_text(text)
                safe = text.replace(password, "***") if password else text
                trail.append(f"#{index} escribe '{safe}'")
            elif kind.startswith("press_"):
                raw_name = kind[6:]
                name = raw_name.strip().lower()
                vk = _KEYS.get(name)
                count = max(1, min(20, int(float(raw.get("value") or 1))))
                if vk is None:
                    trail.append(f"#{index} tecla no soportada: {name}")
                    continue
                for _ in range(count):
                    _press(vk)
                    time.sleep(0.05)
                trail.append(f"#{index} {name} x{count}")
            elif kind == "key":
                name = str(raw.get("value") or "").strip().lower()
                vk = _KEYS.get(name)
                if vk is None:
                    trail.append(f"#{index} tecla no soportada: {name}")
                    continue
                _press(vk)
                trail.append(f"#{index} tecla {name}")
            elif kind in ("click", "focus_click"):
                value = str(raw.get("value") or "")
                x = int(float(raw.get("x") or 0))
                y = int(float(raw.get("y") or 0))
                if value and (raw.get("x") in (None, 0, "0", "")) and "," in value:
                    parts = [p.strip() for p in value.split(",")]
                    try:
                        x = int(float(parts[0] or 0))
                        y = int(float(parts[1] or 0))
                    except (ValueError, IndexError):
                        pass
                _click(x, y)
                trail.append(f"#{index} clic {x},{y}")
            elif kind in ("type_username", "paste_username"):
                _type_text(user)
                trail.append(f"#{index} escribe usuario")
            elif kind in ("type_password", "paste_password"):
                _type_text(password)
                trail.append(f"#{index} escribe contraseña (oculta)")
            executed += 1
            log.info("paso %s (%s) t+%sms", index, kind, int((time.monotonic()-started)*1000))
        except Exception as exc:  # noqa: BLE001
            trail.append(f"#{index} ERROR: {exc}")
            return {"ok": False, "executed": executed, "log": trail, "error": str(exc)}

    return {"ok": True, "executed": executed, "log": trail, "error": ""}
