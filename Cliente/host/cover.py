"""Cubierta nativa instantánea del cliente.

Se muestra **antes** de importar FastAPI, uvicorn y pywebview (que son los que
tardan segundos) para que el escritorio de Windows nunca quede a la vista.
Es una ventana Win32 negra a pantalla completa con el logo del local.

La cubierta se cierra sola cuando la UI avisa que está lista: el host escribe
el archivo ``ui_ready.flag`` y este módulo lo vigila desde un hilo propio.
También se cierra por tiempo máximo para no quedar colgada si algo falla.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from pathlib import Path

log = logging.getLogger("host.cover")

_IS_WINDOWS = os.name == "nt"
_state_lock = threading.Lock()
_controller: "CoverController | None" = None


def ready_flag_path() -> Path:
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("TEMP") or "."
    return Path(base) / "RanchGeekBilling" / "ui_ready.flag"


class CoverController:
    def __init__(self) -> None:
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._visible = threading.Event()
        self._hwnd = 0
        self._media = None
        self._t0 = time.monotonic()

    # ── API pública ───────────────────────────────────────────────────────
    def start(self, timeout_s: float = 90.0) -> None:
        if not _IS_WINDOWS:
            return
        self._thread = threading.Thread(
            target=self._run, args=(float(timeout_s),), name="CoverWindow", daemon=True
        )
        self._thread.start()

    def wait_visible(self, timeout: float = 3.0) -> bool:
        return self._visible.wait(timeout)

    def hide(self) -> None:
        self._stop.set()

    # ── implementación ────────────────────────────────────────────────────
    def _run(self, timeout_s: float) -> None:
        try:
            import ctypes
            from ctypes import wintypes
        except Exception:  # noqa: BLE001 - sin ctypes no hay cubierta
            return

        user32 = ctypes.windll.user32
        gdi32 = ctypes.windll.gdi32
        kernel32 = ctypes.windll.kernel32

        WS_POPUP = 0x80000000
        WS_VISIBLE = 0x10000000
        WS_EX_TOPMOST = 0x00000008
        WS_EX_TOOLWINDOW = 0x00000080
        SW_SHOW = 5
        COLOR_WINDOW = 5
        FW_BOLD = 700

        hinst = kernel32.GetModuleHandleW(None)

        LRESULT = ctypes.c_ssize_t
        WNDPROC = ctypes.WINFUNCTYPE(
            LRESULT, wintypes.HWND, ctypes.c_uint, wintypes.WPARAM, LRESULT
        )
        user32.DefWindowProcW.restype = LRESULT
        user32.DefWindowProcW.argtypes = [
            wintypes.HWND, ctypes.c_uint, wintypes.WPARAM, LRESULT
        ]

        def _wndproc(hwnd, msg, wparam, lparam):  # noqa: ANN001, ARG001
            if msg == 0x0002:  # WM_DESTROY
                user32.PostQuitMessage(0)
                return 0
            if msg == 0x000F:  # WM_PAINT
                drawn = False
                if self._media is not None:
                    try:
                        ps = self._paint_struct()
                        hdc = user32.BeginPaint(hwnd, ctypes.byref(ps))
                        if hdc:
                            w = user32.GetSystemMetrics(0)
                            h = user32.GetSystemMetrics(1)
                            drawn = self._media.draw(
                                user32, gdi32, hdc, w, h,
                                int((time.monotonic() - self._t0) * 1000),
                            )
                            user32.EndPaint(hwnd, ctypes.byref(ps))
                    except Exception:  # noqa: BLE001
                        log.debug("Cubierta: error dibujando el medio", exc_info=True)
                        drawn = False
                if not drawn:
                    self._paint_black(user32, gdi32, hwnd)
                return 0
            return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

        proc = WNDPROC(_wndproc)
        self._wndproc_ref = proc  # evitar que el GC lo libere

        class WNDCLASSW(ctypes.Structure):
            _fields_ = [
                ("style", ctypes.c_uint),
                ("lpfnWndProc", WNDPROC),
                ("cbClsExtra", ctypes.c_int),
                ("cbWndExtra", ctypes.c_int),
                ("hInstance", wintypes.HINSTANCE),
                ("hIcon", wintypes.HICON),
                ("hCursor", wintypes.HANDLE),
                ("hbrBackground", wintypes.HBRUSH),
                ("lpszMenuName", wintypes.LPCWSTR),
                ("lpszClassName", wintypes.LPCWSTR),
            ]

        # Medio configurado en el administrador (imagen o GIF animado).
        media = None
        try:
            from .cover_media import CoverMedia, media_file  # type: ignore

            path = media_file()
            if path is not None:
                media = CoverMedia(path)
                if not media.ok:
                    media = None
                else:
                    self._media = media
        except Exception:  # noqa: BLE001
            log.debug("Cubierta: sin medio configurado", exc_info=True)

        class_name = f"RanchGeekCover{os.getpid()}"
        wc = WNDCLASSW()
        wc.style = 0
        wc.lpfnWndProc = proc
        wc.hInstance = hinst
        wc.hbrBackground = gdi32.CreateSolidBrush(0x00000000)  # negro
        wc.lpszClassName = class_name
        if not user32.RegisterClassW(ctypes.byref(wc)):
            log.debug("Cubierta: no se pudo registrar la clase de ventana")
            return

        width = user32.GetSystemMetrics(0)
        height = user32.GetSystemMetrics(1)
        hwnd = user32.CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
            class_name,
            "Ranch-Geek",
            WS_POPUP | WS_VISIBLE,
            0,
            0,
            width,
            height,
            None,
            None,
            hinst,
            None,
        )
        if not hwnd:
            log.debug("Cubierta: no se pudo crear la ventana")
            return
        self._hwnd = int(hwnd)
        self._t0 = time.monotonic()
        user32.ShowWindow(hwnd, SW_SHOW)
        user32.UpdateWindow(hwnd)
        self._visible.set()
        log.info("Cubierta nativa visible (%sx%s)", width, height)
        try:
            if self._media is not None and self._media.ok:
                marker = media_marker_path()
                marker.parent.mkdir(parents=True, exist_ok=True)
                marker.write_text("1", encoding="utf-8")
        except Exception:  # noqa: BLE001
            pass

        deadline = time.monotonic() + timeout_s
        msg = wintypes.MSG()
        try:
            while not self._stop.is_set() and time.monotonic() < deadline:
                # 2) bombear mensajes (sin bloquear) para que la ventana pinte
                while user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, 1):
                    user32.TranslateMessage(ctypes.byref(msg))
                    user32.DispatchMessageW(ctypes.byref(msg))
                if self._media is not None:
                    try:
                        user32.InvalidateRect(hwnd, None, False)
                    except Exception:  # noqa: BLE001
                        pass
                time.sleep(0.08)
        finally:
            try:
                user32.DestroyWindow(hwnd)
            except Exception:  # noqa: BLE001
                pass
            self._hwnd = 0
            self._visible.clear()
            log.info("Cubierta nativa cerrada")

    def _paint_black(self, user32, gdi32, hwnd) -> None:
        """Fondo negro liso: si el usuario no configuró medios, no se muestra texto."""
        import ctypes
        from ctypes import wintypes

        try:
            ps = self._paint_struct()
            hdc = user32.BeginPaint(hwnd, ctypes.byref(ps))
            if hdc:
                brush = gdi32.CreateSolidBrush(0x00000000)
                rect = wintypes.RECT(0, 0, user32.GetSystemMetrics(0), user32.GetSystemMetrics(1))
                user32.FillRect(hdc, ctypes.byref(rect), brush)
                gdi32.DeleteObject(brush)
                user32.EndPaint(hwnd, ctypes.byref(ps))
        except Exception:  # noqa: BLE001
            log.debug("Cubierta: error pintando el fondo", exc_info=True)

    @staticmethod
    def _paint_struct():
        import ctypes
        from ctypes import wintypes

        class PAINTSTRUCT(ctypes.Structure):
            _fields_ = [
                ("hdc", wintypes.HDC),
                ("fErase", wintypes.BOOL),
                ("rcPaint", wintypes.RECT),
                ("fRestore", wintypes.BOOL),
                ("fIncUpdate", wintypes.BOOL),
                ("rgbReserved", ctypes.c_byte * 32),
            ]

        return PAINTSTRUCT()

    @staticmethod
    def _client_rect(user32, hwnd):  # noqa: ANN001
        import ctypes
        from ctypes import wintypes

        rect = wintypes.RECT()
        user32.GetClientRect(hwnd, ctypes.byref(rect))
        rect.right = rect.right - rect.left
        rect.bottom = rect.bottom - rect.top
        rect.left = 0
        rect.top = 0
        return rect


def show_cover() -> CoverController:
    """Crea y muestra la cubierta (no bloquea). Devuelve el controlador."""
    global _controller
    with _state_lock:
        if _controller is not None:
            return _controller
        _controller = CoverController()
        _controller.start()
        return _controller


def hide_cover() -> None:
    with _state_lock:
        if _controller is not None:
            _controller.hide()
