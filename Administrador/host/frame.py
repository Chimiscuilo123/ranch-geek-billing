"""Marco nativo de la ventana: maximizado y colores DWM expuestos a la UI.

La UI llama `window.pywebview.api.set_frame_colors({bg, text, accent})` cada vez
que aplica un tema. La ventana se abre maximizada por defecto.
"""

from __future__ import annotations

import ctypes
import logging
import os
import re
import threading
import time
from typing import Any

log = logging.getLogger(__name__)

DEFAULT_BG = "#0b0d12"
DEFAULT_TEXT = "#e5e7eb"
_DWMWA_USE_IMMERSIVE_DARK_MODE = 20
_DWMWA_USE_IMMERSIVE_DARK_MODE_OLD = 19
_DWMWA_BORDER_COLOR = 34
_DWMWA_CAPTION_COLOR = 35
_DWMWA_TEXT_COLOR = 36
_SW_MAXIMIZE = 3
_SW_RESTORE = 9


def _rgb(value: Any, fallback: str) -> tuple[tuple[int, int, int], str]:
    text = str(value or "").strip()
    match = re.fullmatch(r"#?([0-9a-fA-F]{6})", text)
    if not match:
        text = fallback
        match = re.fullmatch(r"#?([0-9a-fA-F]{6})", text)
    raw = match.group(1) if match else "0b0d12"
    rgb = (int(raw[0:2], 16), int(raw[2:4], 16), int(raw[4:6], 16))
    return rgb, "#" + raw.lower()


def _colorref(rgb: tuple[int, int, int]) -> int:
    r, g, b = rgb
    return (b << 16) | (g << 8) | r


def _luminance(rgb: tuple[int, int, int]) -> float:
    r, g, b = rgb
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0


def _dwm_set(hwnd: int, attribute: int, value: int) -> bool:
    try:
        dwmapi = ctypes.WinDLL("dwmapi")
        func = dwmapi.DwmSetWindowAttribute
        func.argtypes = (ctypes.c_void_p, ctypes.c_uint,
                         ctypes.c_void_p, ctypes.c_uint)
        func.restype = ctypes.c_long
        data = ctypes.c_int(value)
        result = func(ctypes.c_void_p(hwnd), attribute,
                      ctypes.byref(data), ctypes.sizeof(data))
        return result == 0
    except Exception:  # noqa: BLE001
        return False


def _force_redraw(hwnd: int) -> None:
    try:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.SetWindowPos.argtypes = (
            ctypes.c_void_p, ctypes.c_void_p,
            ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
            ctypes.c_uint,
        )
        user32.SetWindowPos(
            ctypes.c_void_p(hwnd), None, 0, 0, 0, 0,
            0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020,
        )
    except Exception:  # noqa: BLE001
        pass


def _get_hwnd(window: Any, title: str) -> int:
    native = getattr(window, "native", None)
    if native is not None:
        try:
            handle = getattr(native, "Handle", None)
            if handle is not None:
                try:
                    return int(handle.ToInt64())
                except Exception:  # noqa: BLE001
                    return int(handle.ToInt32())
        except Exception:  # noqa: BLE001
            log.debug("No se pudo leer window.native.Handle", exc_info=True)
    try:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.FindWindowW.restype = ctypes.c_void_p
        user32.FindWindowW.argtypes = (ctypes.c_wchar_p, ctypes.c_wchar_p)
        return int(user32.FindWindowW(None, title) or 0)
    except Exception:  # noqa: BLE001
        return 0


def _apply_frame_now(hwnd: int, bg: str, text: str, accent: str) -> bool:
    if os.name != "nt" or not hwnd:
        return False
    bg_rgb, bg_hex = _rgb(bg, DEFAULT_BG)
    text_rgb, text_hex = _rgb(text, DEFAULT_TEXT)
    accent_rgb, accent_hex = _rgb(accent or bg_hex, bg_hex)
    dark = 1 if _luminance(bg_rgb) < 0.5 else 0
    applied = _dwm_set(hwnd, _DWMWA_USE_IMMERSIVE_DARK_MODE, dark)
    if not applied:
        applied = _dwm_set(hwnd, _DWMWA_USE_IMMERSIVE_DARK_MODE_OLD, dark)
    _dwm_set(hwnd, _DWMWA_CAPTION_COLOR, _colorref(bg_rgb))
    _dwm_set(hwnd, _DWMWA_TEXT_COLOR, _colorref(text_rgb))
    _dwm_set(hwnd, _DWMWA_BORDER_COLOR, _colorref(accent_rgb))
    _force_redraw(hwnd)
    log.info("Marco de ventana: bg=%s text=%s accent=%s dark=%s hwnd=0x%X",
             bg_hex, text_hex, accent_hex, bool(dark), hwnd)
    return True


class WindowFrame:
    """Objeto `js_api` de pywebview y controlador del marco nativo."""

    def __init__(self) -> None:
        self._window: Any = None
        self._title = ""
        self._maximized = False
        self._last = {"bg": DEFAULT_BG, "text": DEFAULT_TEXT, "accent": ""}
        self._t0 = time.monotonic()
        self.allow_close = False
        self.close_prompt_pending = False

    def attach(self, window: Any, title: str) -> None:
        self._window = window
        self._title = title

    # ── API expuesta a la UI ─────────────────────────────────────────────
    def set_frame_colors(self, colors: Any = None) -> dict[str, Any]:
        data = colors if isinstance(colors, dict) else {}
        bg = str(data.get("bg") or DEFAULT_BG)
        text = str(data.get("text") or DEFAULT_TEXT)
        accent = str(data.get("accent") or "")
        self._last = {"bg": bg, "text": text, "accent": accent}
        hwnd = _get_hwnd(self._window, self._title) if self._window is not None else 0
        changed = _apply_frame_now(hwnd, bg, text, accent)
        self._apply_window_background(bg)
        return {"ok": changed, "bg": bg, "text": text, "accent": accent,
                "hwnd": hwnd}

    def frontend_ready(self) -> dict[str, Any]:
        """Marca desde la UI que el DOM terminó de arrancar."""
        log.info("[startup] frontend_ready +%.0f ms",
                 (time.monotonic() - self._t0) * 1000.0)
        return {"ok": True}

    def get_window_state(self) -> dict[str, Any]:
        window = self._window
        state = getattr(window, "state", "") if window is not None else ""
        maxed = bool(getattr(window, "maximized", False)) if window is not None else False
        hwnd = _get_hwnd(window, self._title) if window is not None else 0
        zoomed = False
        if hwnd:
            try:
                user32 = ctypes.WinDLL("user32")
                user32.IsZoomed.argtypes = (ctypes.c_void_p,)
                user32.IsZoomed.restype = ctypes.c_bool
                zoomed = bool(user32.IsZoomed(ctypes.c_void_p(hwnd)))
            except Exception:  # noqa: BLE001
                pass
        return {"ok": True, "state": str(state or ""), "maximized": maxed,
                "zoomed": zoomed, "hwnd": hwnd}

    def close_window(self) -> dict[str, Any]:
        """Cierra la ventana después de que la UI confirmó el corte de caja."""
        self.allow_close = True
        window = self._window
        if window is None:
            return {"ok": False}
        try:
            window.destroy()
            return {"ok": True}
        except Exception:  # noqa: BLE001
            log.exception("No se pudo cerrar la ventana")
            return {"ok": False}

    # ── aplicación diferida ───────────────────────────────────────────────
    def apply_async(self, bg: str = DEFAULT_BG, text: str = DEFAULT_TEXT,
                    accent: str = "", attempts: int = 20) -> None:
        if os.name != "nt":
            return

        def _worker() -> None:
            for _ in range(max(1, attempts)):
                hwnd = _get_hwnd(self._window, self._title) if self._window is not None else 0
                if hwnd:
                    _apply_frame_now(hwnd, bg, text, accent)
                    self._apply_window_background(bg)
                    return
                time.sleep(0.1)
            log.debug("No se pudo aplicar el marco: ventana sin HWND")

        threading.Thread(target=_worker, name="window-frame", daemon=True).start()

    def maximize_async(self, attempts: int = 20) -> None:
        if os.name != "nt":
            return

        def _worker() -> None:
            for _ in range(max(1, attempts)):
                window = self._window
                if window is not None:
                    try:
                        window.maximize()
                        self._maximized = True
                        log.info("Ventana maximizada por defecto")
                        return
                    except Exception:  # noqa: BLE001
                        log.debug("window.maximize falló; se reintenta", exc_info=True)
                time.sleep(0.1)
            log.debug("No se pudo maximizar la ventana")

        threading.Thread(target=_worker, name="window-maximize", daemon=True).start()

    # ── helpers ───────────────────────────────────────────────────────────
    def _apply_window_background(self, bg: str) -> None:
        window = self._window
        if window is None:
            return
        try:
            window.background_color = bg
        except Exception:  # noqa: BLE001
            pass
        try:
            from System.Drawing import ColorTranslator  # type: ignore
            native = getattr(window, "native", None)
            if native is not None:
                native.BackColor = ColorTranslator.FromHtml(bg)
        except Exception:  # noqa: BLE001
            pass

