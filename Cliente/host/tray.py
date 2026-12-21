"""Icono de bandeja del cliente para restaurar el dashboard compacto.

Sólo Windows. Usa Shell_NotifyIconW (sin dependencias externas) y expone un
menú con: Abrir dashboard, Modo compacto y Mini barra. El icono queda siempre
en la bandeja mientras el cliente corre; la ventana compacta/mini nunca aparece
en la barra de tareas.
"""

from __future__ import annotations

import ctypes
import logging
import os
import platform
import threading
from pathlib import Path
from typing import Any, Callable

log = logging.getLogger("host.tray")

_IS_WINDOWS = platform.system() == "Windows"
_WM_APP = 0x8060
_WM_TRAY = _WM_APP + 1
_WM_TRAY_UPDATE = _WM_APP + 2
_WM_CLOSE = 0x0010
_WM_LBUTTONDBLCLK = 0x0203
_WM_RBUTTONUP = 0x0205
_NIM_ADD = 0
_NIM_MODIFY = 1
_NIM_DELETE = 2
_NIF_MESSAGE = 0x00000001
_NIF_ICON = 0x00000002
_NIF_TIP = 0x00000004
_IMAGE_ICON = 1
_LR_LOADFROMFILE = 0x00000010
_MF_STRING = 0x00000000
_TPM_RETURNCMD = 0x0100
_TPM_LEFTALIGN = 0x0000
_MODE_IDS = {"normal": 1, "compact": 2, "mini": 3}

if _IS_WINDOWS:
    from ctypes import wintypes

    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _shell32 = ctypes.WinDLL("shell32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    class _GUID(ctypes.Structure):
        _fields_ = [
            ("Data1", wintypes.DWORD),
            ("Data2", wintypes.WORD),
            ("Data3", wintypes.WORD),
            ("Data4", ctypes.c_ubyte * 8),
        ]

    class _NOTIFYICONDATAW(ctypes.Structure):
        _fields_ = [
            ("cbSize", wintypes.DWORD),
            ("hWnd", ctypes.c_void_p),
            ("uID", wintypes.UINT),
            ("uFlags", wintypes.UINT),
            ("uCallbackMessage", wintypes.UINT),
            ("hIcon", ctypes.c_void_p),
            ("szTip", wintypes.WCHAR * 128),
            ("dwState", wintypes.DWORD),
            ("dwStateMask", wintypes.DWORD),
            ("szInfo", wintypes.WCHAR * 256),
            ("uTimeoutOrVersion", wintypes.UINT),
            ("szInfoTitle", wintypes.WCHAR * 64),
            ("dwInfoFlags", wintypes.DWORD),
            ("guidItem", _GUID),
            ("hBalloonIcon", ctypes.c_void_p),
        ]

    class _WNDCLASSW(ctypes.Structure):
        _fields_ = [
            ("style", wintypes.UINT),
            ("lpfnWndProc", ctypes.c_void_p),
            ("cbClsExtra", ctypes.c_int),
            ("cbWndExtra", ctypes.c_int),
            ("hInstance", ctypes.c_void_p),
            ("hIcon", ctypes.c_void_p),
            ("hCursor", ctypes.c_void_p),
            ("hbrBackground", ctypes.c_void_p),
            ("lpszMenuName", wintypes.LPCWSTR),
            ("lpszClassName", wintypes.LPCWSTR),
        ]

    _WNDPROC = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, ctypes.c_void_p, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)

    _user32.DefWindowProcW.argtypes = (ctypes.c_void_p, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)
    _user32.DefWindowProcW.restype = ctypes.c_ssize_t
    _user32.RegisterClassW.argtypes = (ctypes.POINTER(_WNDCLASSW),)
    _user32.RegisterClassW.restype = wintypes.ATOM
    _user32.CreateWindowExW.argtypes = (
        wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
        ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
        ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p,
    )
    _user32.CreateWindowExW.restype = ctypes.c_void_p
    _user32.DestroyWindow.argtypes = (ctypes.c_void_p,)
    _user32.DestroyWindow.restype = wintypes.BOOL
    _user32.PostMessageW.argtypes = (ctypes.c_void_p, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)
    _user32.PostMessageW.restype = wintypes.BOOL
    _user32.GetMessageW.argtypes = (ctypes.POINTER(wintypes.MSG), ctypes.c_void_p, wintypes.UINT, wintypes.UINT)
    _user32.GetMessageW.restype = wintypes.BOOL
    _user32.TranslateMessage.argtypes = (ctypes.POINTER(wintypes.MSG),)
    _user32.TranslateMessage.restype = wintypes.BOOL
    _user32.DispatchMessageW.argtypes = (ctypes.POINTER(wintypes.MSG),)
    _user32.DispatchMessageW.restype = ctypes.c_ssize_t
    _user32.LoadImageW.argtypes = (ctypes.c_void_p, wintypes.LPCWSTR, wintypes.UINT, ctypes.c_int, ctypes.c_int, wintypes.UINT)
    _user32.LoadImageW.restype = ctypes.c_void_p
    _user32.LoadIconW.argtypes = (ctypes.c_void_p, ctypes.c_void_p)
    _user32.LoadIconW.restype = ctypes.c_void_p
    _user32.DestroyIcon.argtypes = (ctypes.c_void_p,)
    _user32.DestroyIcon.restype = wintypes.BOOL
    _user32.CreatePopupMenu.argtypes = ()
    _user32.CreatePopupMenu.restype = ctypes.c_void_p
    _user32.AppendMenuW.argtypes = (ctypes.c_void_p, wintypes.UINT, ctypes.c_size_t, wintypes.LPCWSTR)
    _user32.AppendMenuW.restype = wintypes.BOOL
    _user32.TrackPopupMenu.argtypes = (
        ctypes.c_void_p, wintypes.UINT, ctypes.c_int, ctypes.c_int,
        ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p,
    )
    _user32.TrackPopupMenu.restype = wintypes.UINT
    _user32.DestroyMenu.argtypes = (ctypes.c_void_p,)
    _user32.DestroyMenu.restype = wintypes.BOOL
    _user32.GetCursorPos.argtypes = (ctypes.POINTER(wintypes.POINT),)
    _user32.GetCursorPos.restype = wintypes.BOOL
    _user32.SetForegroundWindow.argtypes = (ctypes.c_void_p,)
    _user32.SetForegroundWindow.restype = wintypes.BOOL
    _user32.PostQuitMessage.argtypes = (ctypes.c_int,)
    _user32.PostQuitMessage.restype = None
    _shell32.Shell_NotifyIconW.argtypes = (wintypes.DWORD, ctypes.POINTER(_NOTIFYICONDATAW))
    _shell32.Shell_NotifyIconW.restype = wintypes.BOOL
    _kernel32.GetModuleHandleW.argtypes = (wintypes.LPCWSTR,)
    _kernel32.GetModuleHandleW.restype = ctypes.c_void_p


class TrayIcon:
    """Icono de bandeja con menú para volver del dashboard compacto."""

    def __init__(self, on_mode: Callable[[str], Any], icon_path: str | Path) -> None:
        self._on_mode = on_mode
        self._icon_path = str(icon_path)
        self._thread: threading.Thread | None = None
        self._hwnd: int = 0
        self._icon: int = 0
        self._visible = False
        self._mode = "normal"
        self._added = False
        self._lock = threading.Lock()
        self._ready = threading.Event()
        self._wndproc_cb = None
        self._class_name = f"RanchGeekTray_{os.getpid()}"

    def start(self) -> None:
        if not _IS_WINDOWS or self._thread is not None:
            return
        self._thread = threading.Thread(target=self._run, name="RanchGeekTray", daemon=True)
        self._thread.start()
        self._ready.wait(timeout=2.0)

    def stop(self) -> None:
        if not _IS_WINDOWS:
            return
        hwnd = self._hwnd
        if hwnd:
            try:
                _user32.PostMessageW(ctypes.c_void_p(hwnd), _WM_CLOSE, 0, 0)
            except Exception:  # noqa: BLE001
                pass
        thread = self._thread
        if thread is not None:
            thread.join(timeout=2.0)
        self._thread = None

    def set_visible(self, mode: str) -> None:
        mode = mode if mode in _MODE_IDS else "normal"
        with self._lock:
            self._mode = mode
            # El icono queda siempre en la bandeja mientras el cliente corre;
            # el modo sólo cambia el tooltip y el tamaño de la ventana.
            self._visible = True
        hwnd = self._hwnd
        if hwnd:
            try:
                _user32.PostMessageW(ctypes.c_void_p(hwnd), _WM_TRAY_UPDATE, 0, 0)
            except Exception:  # noqa: BLE001
                pass

    # ── hilo Win32 ────────────────────────────────────────────────────────
    def _run(self) -> None:
        try:
            self._create_window()
            self._load_icon()
            self._ready.set()
            self._sync_icon()
            msg = wintypes.MSG()
            while _user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
                _user32.TranslateMessage(ctypes.byref(msg))
                _user32.DispatchMessageW(ctypes.byref(msg))
        except Exception:  # noqa: BLE001
            log.exception("No se pudo iniciar el icono de bandeja")
        finally:
            self._remove_icon()
            if self._icon:
                try:
                    _user32.DestroyIcon(ctypes.c_void_p(self._icon))
                except Exception:  # noqa: BLE001
                    pass
                self._icon = 0
            if self._hwnd:
                try:
                    _user32.DestroyWindow(ctypes.c_void_p(self._hwnd))
                except Exception:  # noqa: BLE001
                    pass
                self._hwnd = 0
            self._ready.set()

    def _create_window(self) -> None:
        hinstance = _kernel32.GetModuleHandleW(None)
        self._wndproc_cb = _WNDPROC(self._wndproc)
        wc = _WNDCLASSW()
        wc.style = 0
        wc.lpfnWndProc = ctypes.cast(self._wndproc_cb, ctypes.c_void_p)
        wc.hInstance = hinstance
        wc.lpszClassName = self._class_name
        _user32.RegisterClassW(ctypes.byref(wc))
        hwnd = _user32.CreateWindowExW(
            0, self._class_name, "RanchGeekTray", 0,
            0, 0, 0, 0, None, None, hinstance, None,
        )
        if not hwnd:
            raise RuntimeError("CreateWindowExW falló")
        self._hwnd = int(hwnd)

    def _load_icon(self) -> None:
        path = Path(self._icon_path)
        if path.is_file():
            self._icon = int(_user32.LoadImageW(None, str(path), _IMAGE_ICON, 16, 16, _LR_LOADFROMFILE) or 0)
        if not self._icon:
            self._icon = int(_user32.LoadIconW(None, ctypes.c_void_p(32512)) or 0)

    def _notify_data(self) -> _NOTIFYICONDATAW:
        data = _NOTIFYICONDATAW()
        data.cbSize = ctypes.sizeof(_NOTIFYICONDATAW)
        data.hWnd = ctypes.c_void_p(self._hwnd)
        data.uID = 1
        data.uFlags = _NIF_MESSAGE | _NIF_ICON | _NIF_TIP
        data.uCallbackMessage = _WM_TRAY
        data.hIcon = ctypes.c_void_p(self._icon)
        data.szTip = "Ranch-Geek · Cliente"
        return data

    def _add_icon(self) -> None:
        if not self._hwnd or not self._icon:
            return
        data = self._notify_data()
        _shell32.Shell_NotifyIconW(_NIM_ADD if not self._added else _NIM_MODIFY, ctypes.byref(data))
        self._added = True
        self._update_tooltip()

    def _update_tooltip(self) -> None:
        if not self._hwnd:
            return
        data = self._notify_data()
        mode = {"normal": "normal", "compact": "compacto", "mini": "mini"}.get(self._mode, self._mode)
        data.szTip = f"Ranch-Geek · Dashboard {mode}"
        _shell32.Shell_NotifyIconW(_NIM_MODIFY, ctypes.byref(data))

    def _remove_icon(self) -> None:
        if not self._hwnd:
            return
        try:
            data = self._notify_data()
            _shell32.Shell_NotifyIconW(_NIM_DELETE, ctypes.byref(data))
        except Exception:  # noqa: BLE001
            pass
        self._added = False

    def _sync_icon(self) -> None:
        with self._lock:
            visible = self._visible
            mode = self._mode
        if visible:
            self._add_icon()
        else:
            self._remove_icon()
        self._update_tooltip()

    def _show_menu(self) -> None:
        menu = _user32.CreatePopupMenu()
        if not menu:
            return
        try:
            _user32.AppendMenuW(ctypes.c_void_p(menu), _MF_STRING, 1, "Abrir dashboard")
            _user32.AppendMenuW(ctypes.c_void_p(menu), _MF_STRING, 2, "Modo compacto")
            _user32.AppendMenuW(ctypes.c_void_p(menu), _MF_STRING, 3, "Mini barra")
            point = wintypes.POINT()
            _user32.GetCursorPos(ctypes.byref(point))
            _user32.SetForegroundWindow(ctypes.c_void_p(self._hwnd))
            command = int(_user32.TrackPopupMenu(
                ctypes.c_void_p(menu),
                _TPM_RETURNCMD | _TPM_LEFTALIGN,
                point.x, point.y, 0, ctypes.c_void_p(self._hwnd), None,
            ) or 0)
        finally:
            _user32.DestroyMenu(ctypes.c_void_p(menu))
        mode = {1: "normal", 2: "compact", 3: "mini"}.get(command)
        if mode:
            self._dispatch_mode(mode)

    def _dispatch_mode(self, mode: str) -> None:
        try:
            self._on_mode(mode)
        except Exception:  # noqa: BLE001
            log.exception("No se pudo cambiar el modo desde la bandeja")

    def _wndproc(self, hwnd, message, wparam, lparam):
        if message == _WM_TRAY:
            event = int(lparam or 0) & 0xFFFF
            if event == _WM_LBUTTONDBLCLK:
                self._dispatch_mode("normal")
                return 0
            if event == _WM_RBUTTONUP:
                self._show_menu()
                return 0
        elif message == _WM_TRAY_UPDATE:
            self._sync_icon()
            return 0
        elif message == _WM_CLOSE:
            _user32.DestroyWindow(ctypes.c_void_p(hwnd))
            _user32.PostQuitMessage(0)
            return 0
        return _user32.DefWindowProcW(ctypes.c_void_p(hwnd), message, wparam, lparam)
