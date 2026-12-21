"""Kiosco (modo usuario seguro): hook de teclado Win32, registro y ventana.

Es el reemplazo del `kiosk_guard.py` de PySide6, sin nada de Qt. Lo que hace
cuando está activo:

- Hook de bajo nivel `WH_KEYBOARD_LL` en un hilo propio con un **message loop
  bloqueante** (`GetMessageW`): no hay polling ni busy-wait, el hilo no consume
  CPU hasta que hay una tecla.
- Bloquea Win, Alt+F4, Alt+Tab, Ctrl+Esc, Ctrl+Shift+Esc, Alt+Esc y Alt+Space.
  (Ctrl+Alt+Supr es la Secure Attention Sequence: Windows no permite bloquearla
  desde un hook LL; se descarta explícitamente pero no hay garantía real.)
- Registro `DisableTaskMgr` en HKCU **solo** si `enable_registry=True`; restaura
  el valor anterior (o borra el valor si no existía) al desactivar.
- Ventana: always-on-top, sin botón de cerrar (quita `WS_SYSMENU`), sin
  minimizar, y opcionalmente pantalla completa real.
- Subclase del WndProc (`SetWindowLongPtrW(GWLP_WNDPROC)`) para que WM_CLOSE y
  SC_CLOSE/SC_MINIMIZE no cierren ni minimicen la ventana ni desde el menú del
  sistema o la barra de tareas.

Regla de oro: **nunca** llamar a esto en la máquina de desarrollo. `main.py` lo
crea con `enable_registry=False` y `enabled=False` en modo `--dev`. Todo el
módulo degrada sin excepción si no está en Windows y todos los métodos públicos
se pueden llamar sin miedo antes de tener la ventana.
"""

from __future__ import annotations

import logging
import platform
import threading
from typing import Any

__all__ = ["KioskGuard"]

_IS_WINDOWS = platform.system() == "Windows"
_LOG = logging.getLogger("host.kiosk")

# ── Constantes Win32 (valores fijos de winuser.h) ─────────────────────────────
WH_KEYBOARD_LL = 13
WM_KEYDOWN = 0x0100
WM_KEYUP = 0x0101
WM_SYSKEYDOWN = 0x0104
WM_SYSKEYUP = 0x0105
WM_QUIT = 0x0012
WM_CLOSE = 0x0010
WM_SYSCOMMAND = 0x0112
WM_GETMINMAXINFO = 0x0024
WM_NCCALCSIZE = 0x0083
WM_NCHITTEST = 0x0084
HTCLIENT = 1
WS_THICKFRAME = 0x00040000
SC_CLOSE = 0xF060
SC_MINIMIZE = 0xF020
LLKHF_ALTDOWN = 0x20

VK_LWIN = 0x5B
VK_RWIN = 0x5C
VK_TAB = 0x09
VK_ESCAPE = 0x1B
VK_F4 = 0x73
VK_DELETE = 0x2E
VK_CONTROL = 0x11
VK_SHIFT = 0x10
VK_SPACE = 0x20

GWL_STYLE = -16
GWLP_WNDPROC = -4
WS_SYSMENU = 0x00080000
WS_MINIMIZEBOX = 0x00020000
WS_POPUP = 0x80000000
WS_VISIBLE = 0x10000000
WS_OVERLAPPEDWINDOW = 0x00CF0000

SW_SHOW = 5
SW_MINIMIZE = 6
SW_RESTORE = 9
SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOZORDER = 0x0004
SWP_NOACTIVATE = 0x0010
SWP_FRAMECHANGED = 0x0020
SWP_SHOWWINDOW = 0x0040
MONITOR_DEFAULTTOPRIMARY = 1

_REG_PATH = r"Software\Microsoft\Windows\CurrentVersion\Policies\System"
_TASKMGR_VALUE = "DisableTaskMgr"
_DRIVES_REG_PATH = r"Software\Microsoft\Windows\CurrentVersion\Policies\Explorer"
_DRIVES_VALUE = "NoDrives"

# ── settings ──────────────────────────────────────────────────────────────────
_DEFAULT_SETTINGS: dict[str, Any] = {
    "enabled": True,
    "block_winkey": True,
    "block_altf4": True,
    "block_alttab": True,
    "block_ctrl_esc": True,
    "block_ctrl_shift_esc": True,
    "block_alt_esc": True,
    "block_alt_space": True,
    "block_ctrl_alt_del": True,
    "disable_taskmgr_registry": True,
    "always_on_top": False,
    "always_behind": True,
    "respect_taskbar": False,
    "cover_taskbar": True,
    "minimize_to_taskbar": True,
    "minimize_action": "mini",
    "block_minimize": True,
    "block_close_button": True,
    "fullscreen": True,
    "hidden_drives": [],
}

# Nombres equivalentes que usa `host/settings.py` (KioskSettings) y afines.
_SETTING_ALIASES: dict[str, str] = {
    "block_win": "block_winkey",
    "block_alt_f4": "block_altf4",
    "block_alt_tab": "block_alttab",
    "disable_taskmgr": "disable_taskmgr_registry",
    "alwaysontop": "always_on_top",
    "block_close": "block_close_button",
}


def _normalize_settings(settings: dict[str, Any] | None) -> dict[str, Any]:
    """Mezcla settings sobre los defaults, aceptando alias de nombres."""
    merged = dict(_DEFAULT_SETTINGS)
    for key, value in (settings or {}).items():
        canonical = _SETTING_ALIASES.get(str(key), str(key))
        if canonical not in merged:
            continue
        if isinstance(merged[canonical], bool):
            merged[canonical] = bool(value)
        else:
            merged[canonical] = value
    raw_drives = merged.get("hidden_drives")
    letters = raw_drives if isinstance(raw_drives, (list, tuple)) else []
    merged["hidden_drives"] = sorted({
        str(letter).strip().upper() for letter in letters
        if len(str(letter).strip()) == 1 and "A" <= str(letter).strip().upper() <= "Z"
    })
    return merged


# ── Win32 (solo Windows) ─────────────────────────────────────────────────────
if _IS_WINDOWS:
    import ctypes
    import ctypes.wintypes as wintypes

    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)

    class _KBDLLHOOKSTRUCT(ctypes.Structure):
        _fields_ = [
            ("vkCode", wintypes.DWORD),
            ("scanCode", wintypes.DWORD),
            ("flags", wintypes.DWORD),
            ("time", wintypes.DWORD),
            ("dwExtraInfo", ctypes.POINTER(ctypes.c_ulong)),
        ]

    class _RECT(ctypes.Structure):
        _fields_ = [
            ("left", wintypes.LONG),
            ("top", wintypes.LONG),
            ("right", wintypes.LONG),
            ("bottom", wintypes.LONG),
        ]

    class _MONITORINFO(ctypes.Structure):
        _fields_ = [
            ("cbSize", wintypes.DWORD),
            ("rcMonitor", _RECT),
            ("rcWork", _RECT),
            ("dwFlags", wintypes.DWORD),
        ]

    class _MINMAXINFO(ctypes.Structure):
        """WM_GETMINMAXINFO: permite achicar la ventana al tamaño de la mini barra."""

        _fields_ = [
            ("ptReserved", wintypes.POINT),
            ("ptMaxSize", wintypes.POINT),
            ("ptMaxPosition", wintypes.POINT),
            ("ptMinTrackSize", wintypes.POINT),
            ("ptMaxTrackSize", wintypes.POINT),
        ]

    _LONG_PTR = ctypes.c_ssize_t
    _ULONG_PTR = ctypes.c_size_t
    _HOOKPROC = ctypes.WINFUNCTYPE(_LONG_PTR, ctypes.c_int, _ULONG_PTR, _LONG_PTR)
    _WNDPROC = ctypes.WINFUNCTYPE(
        _LONG_PTR, ctypes.c_void_p, ctypes.c_uint, _ULONG_PTR, _LONG_PTR
    )

    # Firmas explícitas de 64 bits: sin esto ctypes trunca los punteros y
    # SetWindowsHookExW falla con ERROR_MOD_NOT_FOUND (126). Es el mismo bug
    # que ya se había corregido en el cliente PySide6.
    _user32.SetWindowsHookExW.argtypes = (
        ctypes.c_int,
        _HOOKPROC,
        ctypes.c_void_p,
        wintypes.DWORD,
    )
    _user32.SetWindowsHookExW.restype = ctypes.c_void_p
    _user32.UnhookWindowsHookEx.argtypes = (ctypes.c_void_p,)
    _user32.UnhookWindowsHookEx.restype = wintypes.BOOL
    _user32.CallNextHookEx.argtypes = (ctypes.c_void_p, ctypes.c_int, _ULONG_PTR, _LONG_PTR)
    _user32.CallNextHookEx.restype = _LONG_PTR
    _user32.GetAsyncKeyState.argtypes = (ctypes.c_int,)
    _user32.GetAsyncKeyState.restype = ctypes.c_short
    _user32.GetMessageW.argtypes = (
        ctypes.POINTER(wintypes.MSG),
        ctypes.c_void_p,
        wintypes.UINT,
        wintypes.UINT,
    )
    _user32.GetMessageW.restype = wintypes.BOOL
    _user32.PeekMessageW.argtypes = (
        ctypes.POINTER(wintypes.MSG),
        ctypes.c_void_p,
        wintypes.UINT,
        wintypes.UINT,
        wintypes.UINT,
    )
    _user32.PeekMessageW.restype = wintypes.BOOL
    _user32.TranslateMessage.argtypes = (ctypes.POINTER(wintypes.MSG),)
    _user32.TranslateMessage.restype = wintypes.BOOL
    _user32.DispatchMessageW.argtypes = (ctypes.POINTER(wintypes.MSG),)
    _user32.DispatchMessageW.restype = _LONG_PTR
    _user32.PostThreadMessageW.argtypes = (
        wintypes.DWORD,
        wintypes.UINT,
        wintypes.WPARAM,
        wintypes.LPARAM,
    )
    _user32.PostThreadMessageW.restype = wintypes.BOOL
    _kernel32.GetModuleHandleW.argtypes = (wintypes.LPCWSTR,)
    _kernel32.GetModuleHandleW.restype = ctypes.c_void_p
    _kernel32.GetCurrentThreadId.argtypes = ()
    _kernel32.GetCurrentThreadId.restype = wintypes.DWORD

    _user32.SetWindowPos.argtypes = (
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_uint,
    )
    _user32.SetWindowPos.restype = wintypes.BOOL
    _user32.ShowWindow.argtypes = (ctypes.c_void_p, ctypes.c_int)
    _user32.ShowWindow.restype = wintypes.BOOL
    _user32.IsWindow.argtypes = (ctypes.c_void_p,)
    _user32.IsWindow.restype = wintypes.BOOL
    _user32.GetWindowRect.argtypes = (ctypes.c_void_p, ctypes.POINTER(_RECT))
    _user32.GetWindowRect.restype = wintypes.BOOL
    _user32.MonitorFromWindow.argtypes = (ctypes.c_void_p, wintypes.DWORD)
    _user32.MonitorFromWindow.restype = ctypes.c_void_p
    _user32.GetMonitorInfoW.argtypes = (ctypes.c_void_p, ctypes.POINTER(_MONITORINFO))
    _user32.GetMonitorInfoW.restype = wintypes.BOOL
    _user32.CallWindowProcW.argtypes = (
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_uint,
        _ULONG_PTR,
        _LONG_PTR,
    )
    _user32.CallWindowProcW.restype = _LONG_PTR

    # En Windows de 64 bits siempre existen las variantes *PtrW; el fallback
    # mantiene el módulo importable en un Windows de 32 bits.
    _SetWindowLongPtrW = getattr(_user32, "SetWindowLongPtrW", _user32.SetWindowLongW)
    _SetWindowLongPtrW.argtypes = (ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p)
    _SetWindowLongPtrW.restype = ctypes.c_void_p
    _GetWindowLongPtrW = getattr(_user32, "GetWindowLongPtrW", _user32.GetWindowLongW)
    _GetWindowLongPtrW.argtypes = (ctypes.c_void_p, ctypes.c_int)
    _GetWindowLongPtrW.restype = ctypes.c_void_p

    _HWND_TOPMOST = ctypes.c_void_p(0xFFFFFFFFFFFFFFFF)
    _HWND_NOTOPMOST = ctypes.c_void_p(0xFFFFFFFFFFFFFFFE)
    _HWND_TOP = ctypes.c_void_p(0)
    _HWND_BOTTOM = ctypes.c_void_p(1)
    _GWL_EXSTYLE = -20
    _WS_EX_TOOLWINDOW = 0x00000080
    _WS_EX_APPWINDOW = 0x00040000

    def _hwnd(value: Any) -> ctypes.c_void_p:
        """Convierte un hwnd (int, c_void_p o None) al tipo de ctypes."""
        return ctypes.c_void_p(int(value or 0))

    def _get_window_style(hwnd: Any) -> int:
        """Estilo actual de la ventana (GWL_STYLE)."""
        return int(_GetWindowLongPtrW(_hwnd(hwnd), GWL_STYLE) or 0)

    def _set_window_style(hwnd: Any, style: int) -> None:
        """Aplica un nuevo GWL_STYLE."""
        _SetWindowLongPtrW(_hwnd(hwnd), GWL_STYLE, ctypes.c_void_p(style & 0xFFFFFFFFFFFFFFFF))


    def _dwm_round(hwnd: Any, enabled: bool = True, border: int = 0x00555555) -> None:
        """Esquinas redondeadas (Win11) y borde sutil para compacto/mini barra."""
        if not _IS_WINDOWS:
            return
        try:
            dwm = ctypes.windll.dwmapi
            root = _user32.GetAncestor(_hwnd(hwnd), 2)  # GA_ROOT
            target = root or _hwnd(hwnd)
            pref = ctypes.c_int(2 if enabled else 0)  # DWMWCP_ROUND / DEFAULT
            dwm.DwmSetWindowAttribute(target, 33, ctypes.byref(pref), ctypes.sizeof(pref))
            color = ctypes.c_uint(border if enabled else 0xFFFFFFFE)  # COLOR_NONE
            dwm.DwmSetWindowAttribute(target, 34, ctypes.byref(color), ctypes.sizeof(color))
        except Exception:  # noqa: BLE001
            pass

    def _win_set_topmost(hwnd: Any, enabled: bool) -> None:
        """Activa/desactiva always-on-top sin mover ni redimensionar."""
        insert_after = _HWND_TOPMOST if enabled else _HWND_NOTOPMOST
        _user32.SetWindowPos(
            _hwnd(hwnd),
            insert_after,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        )

    def _win_set_bottom(hwnd: Any) -> None:
        """Manda la ventana al fondo sin activarla."""
        _user32.SetWindowPos(
            _hwnd(hwnd),
            _HWND_BOTTOM,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        )

    def _set_appwindow(hwnd: Any, enabled: bool) -> None:
        """Asegura que la ventana aparezca (o no) en la barra de tareas."""
        ex = int(_GetWindowLongPtrW(_hwnd(hwnd), _GWL_EXSTYLE) or 0)
        if enabled:
            new_ex = (ex | _WS_EX_APPWINDOW) & ~_WS_EX_TOOLWINDOW
        else:
            new_ex = ex & ~_WS_EX_APPWINDOW
        if new_ex != ex:
            _SetWindowLongPtrW(_hwnd(hwnd), _GWL_EXSTYLE, ctypes.c_void_p(new_ex & 0xFFFFFFFFFFFFFFFF))
            _force_redraw(hwnd)

    def _set_toolwindow(hwnd: Any) -> None:
        """Oculta la ventana de la barra de tareas y de Alt+Tab."""
        ex = int(_GetWindowLongPtrW(_hwnd(hwnd), _GWL_EXSTYLE) or 0)
        new_ex = (ex | _WS_EX_TOOLWINDOW) & ~_WS_EX_APPWINDOW
        if new_ex != ex:
            _SetWindowLongPtrW(_hwnd(hwnd), _GWL_EXSTYLE, ctypes.c_void_p(new_ex & 0xFFFFFFFFFFFFFFFF))
            _force_redraw(hwnd)

    def _force_redraw(hwnd: Any) -> None:
        _user32.SetWindowPos(
            _hwnd(hwnd),
            ctypes.c_void_p(0),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        )

    def _win_build() -> int:
        """Build de Windows (22000+ = Windows 11, con esquinas DWM)."""
        class _OSVERSIONINFO(ctypes.Structure):
            _fields_ = [
                ("dwOSVersionInfoSize", ctypes.c_ulong),
                ("dwMajorVersion", ctypes.c_ulong),
                ("dwMinorVersion", ctypes.c_ulong),
                ("dwBuildNumber", ctypes.c_ulong),
                ("dwPlatformId", ctypes.c_ulong),
                ("szCSDVersion", ctypes.c_wchar * 128),
            ]

        info = _OSVERSIONINFO()
        info.dwOSVersionInfoSize = ctypes.sizeof(info)
        try:
            ctypes.windll.ntdll.RtlGetVersion(ctypes.byref(info))
            return int(info.dwBuildNumber)
        except Exception:  # noqa: BLE001
            return 0

    def _dwm_set_corners(hwnd: Any, preference: int) -> None:
        """Pide a DWM las esquinas redondeadas del Windows 11 (22000+).

        Es la única forma fiable con WebView2: la región de ventana (SetWindowRgn)
        no recorta el contenido compuesto por DirectComposition.
        preference: 1 = sin redondear (pantalla completa), 2 = redondeado,
                    3 = redondeado chico.
        """
        try:
            dwmapi = ctypes.WinDLL("dwmapi", use_last_error=True)
            root = _user32.GetAncestor(_hwnd(hwnd), 2)  # GA_ROOT
            target = root or _hwnd(hwnd)
            # Sin borde de 1px: el marco extendido sólo debe aportar redondeo.
            if int(preference) in (2, 3):
                border = ctypes.c_int(0x00555555)  # gris sutil
            else:
                border = ctypes.c_int(0xFFFFFFFE if int(preference) != 1 else 0xFFFFFFFF)
            dwmapi.DwmSetWindowAttribute(
                _hwnd(hwnd), 34, ctypes.byref(border), ctypes.sizeof(border)  # DWMWA_BORDER_COLOR
            )
            value = ctypes.c_int(int(preference))
            result = dwmapi.DwmSetWindowAttribute(
                target,
                33,  # DWMWA_WINDOW_CORNER_PREFERENCE
                ctypes.byref(value),
                ctypes.sizeof(value),
            )
            _LOG.info("Esquinas DWM: preferencia=%s resultado=%s", preference, result)
        except Exception:  # noqa: BLE001
            _LOG.debug("DwmSetWindowAttribute no disponible", exc_info=True)

    def _dwm_blur_behind(hwnd: Any, enabled: bool) -> None:
        """Deja transparente el fondo de la ventana (para que el recorte redondeado
        muestre el escritorio y no el marco gris que pinta Windows detrás)."""
        try:
            dwmapi = ctypes.WinDLL("dwmapi", use_last_error=True)

            class _DWM_BLURBEHIND(ctypes.Structure):
                _fields_ = [
                    ("dwFlags", ctypes.c_ulong),
                    ("fEnable", ctypes.c_int),
                    ("hRgnBlur", ctypes.c_void_p),
                    ("fTransitionOnMaximized", ctypes.c_int),
                ]

            bb = _DWM_BLURBEHIND()
            bb.dwFlags = 0x1  # DWM_BB_ENABLE
            bb.fEnable = 1 if enabled else 0
            bb.hRgnBlur = None
            result = dwmapi.DwmEnableBlurBehindWindow(_hwnd(hwnd), ctypes.byref(bb))
            _LOG.info("Fondo DWM transparente: %s resultado=%s", enabled, result)
        except Exception:  # noqa: BLE001
            _LOG.debug("DwmEnableBlurBehindWindow no disponible", exc_info=True)

    def _dwm_extend_frame(hwnd: Any, enabled: bool) -> None:
        """Marca la ventana como "con marco" para DWM.

        Sin esto, una ventana WS_POPUP sin título NO se redondea aunque se pida
        DWMWCP_ROUND: DWM sólo redondea ventanas que considera con marco.
        Con márgenes -1 DWM conserva el área cliente completa (la pinta el
        WebView) pero aplica redondeo y sombra.
        """
        try:
            dwmapi = ctypes.WinDLL("dwmapi", use_last_error=True)

            class _MARGINS(ctypes.Structure):
                _fields_ = [
                    ("cxLeftWidth", ctypes.c_int),
                    ("cxRightWidth", ctypes.c_int),
                    ("cyTopHeight", ctypes.c_int),
                    ("cyBottomHeight", ctypes.c_int),
                ]

            margins = _MARGINS(-1, -1, -1, -1) if enabled else _MARGINS(0, 0, 0, 0)
            result = dwmapi.DwmExtendFrameIntoClientArea(
                _hwnd(hwnd), ctypes.byref(margins)
            )
            _LOG.info("Marco DWM extendido: %s resultado=%s", enabled, result)
        except Exception:  # noqa: BLE001
            _LOG.debug("DwmExtendFrameIntoClientArea no disponible", exc_info=True)

    def _set_window_region(hwnd: Any, radius: int) -> None:
        """Recorta la ventana con esquinas redondeadas (radio 0 = sin recorte).

        OJO: WebView2 dibuja con DirectComposition y normalmente IGNORA la región
        de la ventana. Para redondear de verdad se usa `_dwm_set_corners`; esta
        función queda como refuerzo para hosts sin DWM.
        """
        try:
            if radius <= 0:
                _user32.SetWindowRgn(_hwnd(hwnd), None, True)
                return
            rect = _window_rect(hwnd)
            if rect is None:
                return
            width = max(1, int(rect[2]) - int(rect[0]))
            height = max(1, int(rect[3]) - int(rect[1]))
            rgn = _gdi32.CreateRoundRectRgn(
                0, 0, width + 1, height + 1, int(radius) * 2, int(radius) * 2
            )
            if not rgn:
                _LOG.warning("No se pudo crear la región redondeada (%sx%s)", width, height)
                return
            if not _user32.SetWindowRgn(_hwnd(hwnd), ctypes.c_void_p(rgn), True):
                _LOG.warning(
                    "SetWindowRgn falló (%sx%s radio %s, error=%s)",
                    width, height, radius, ctypes.get_last_error(),
                )
                _gdi32.DeleteObject(ctypes.c_void_p(rgn))
                return
            _LOG.info("Recorte redondeado aplicado: %sx%s radio %s", width, height, radius)
        except Exception:  # noqa: BLE001
            _LOG.debug("No se pudo redondear la ventana", exc_info=True)

    def _window_rect(hwnd: Any) -> tuple[int, int, int, int] | None:
        """Rectángulo actual de la ventana o None si falla."""
        rect = _RECT()
        if not _user32.GetWindowRect(_hwnd(hwnd), ctypes.byref(rect)):
            return None
        return int(rect.left), int(rect.top), int(rect.right), int(rect.bottom)

    def _monitor_rect(hwnd: Any) -> tuple[int, int, int, int] | None:
        """Rectángulo del monitor donde vive la ventana."""
        monitor = _user32.MonitorFromWindow(_hwnd(hwnd), MONITOR_DEFAULTTOPRIMARY)
        if not monitor:
            return None
        info = _MONITORINFO()
        info.cbSize = ctypes.sizeof(_MONITORINFO)
        if not _user32.GetMonitorInfoW(monitor, ctypes.byref(info)):
            return None
        rect = info.rcMonitor
        return int(rect.left), int(rect.top), int(rect.right), int(rect.bottom)

    def _monitor_work_rect(hwnd: Any) -> tuple[int, int, int, int] | None:
        """Área de trabajo del monitor: excluye la barra de tareas."""
        monitor = _user32.MonitorFromWindow(_hwnd(hwnd), MONITOR_DEFAULTTOPRIMARY)
        if not monitor:
            return None
        info = _MONITORINFO()
        info.cbSize = ctypes.sizeof(_MONITORINFO)
        if not _user32.GetMonitorInfoW(monitor, ctypes.byref(info)):
            return None
        rect = info.rcWork
        return int(rect.left), int(rect.top), int(rect.right), int(rect.bottom)

    # ── registro (DisableTaskMgr) ─────────────────────────────────────────

    def _read_taskmgr_value() -> int | None:
        """Valor actual de DisableTaskMgr (None si no existe o no se puede leer)."""
        try:
            import winreg
        except ImportError:
            return None
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, _REG_PATH, 0, winreg.KEY_READ) as key:
                value, _kind = winreg.QueryValueEx(key, _TASKMGR_VALUE)
                return int(value)
        except FileNotFoundError:
            return None
        except OSError:
            _LOG.warning("No se pudo leer DisableTaskMgr del registro", exc_info=True)
            return None

    def _write_taskmgr_value(value: int) -> None:
        """Escribe DisableTaskMgr (1 = bloqueado) en HKCU."""
        import winreg

        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, _REG_PATH) as key:
            winreg.SetValueEx(key, _TASKMGR_VALUE, 0, winreg.REG_DWORD, int(value))

    def _delete_taskmgr_value() -> None:
        """Borra DisableTaskMgr (estado original sin la política)."""
        import winreg

        try:
            with winreg.OpenKey(
                winreg.HKEY_CURRENT_USER, _REG_PATH, 0, winreg.KEY_SET_VALUE
            ) as key:
                winreg.DeleteValue(key, _TASKMGR_VALUE)
        except FileNotFoundError:
            return
        except OSError:
            _LOG.warning("No se pudo borrar DisableTaskMgr del registro", exc_info=True)

    def _read_nodrives_value() -> int | None:
        try:
            import winreg
        except ImportError:
            return None
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, _DRIVES_REG_PATH, 0, winreg.KEY_READ) as key:
                value, _kind = winreg.QueryValueEx(key, _DRIVES_VALUE)
                return int(value)
        except FileNotFoundError:
            return None
        except OSError:
            _LOG.warning("No se pudo leer NoDrives del registro", exc_info=True)
            return None

    def _write_nodrives_value(value: int) -> None:
        import winreg

        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, _DRIVES_REG_PATH) as key:
            winreg.SetValueEx(key, _DRIVES_VALUE, 0, winreg.REG_DWORD, int(value))

    def _delete_nodrives_value() -> None:
        import winreg

        try:
            with winreg.OpenKey(
                winreg.HKEY_CURRENT_USER, _DRIVES_REG_PATH, 0, winreg.KEY_SET_VALUE
            ) as key:
                winreg.DeleteValue(key, _DRIVES_VALUE)
        except FileNotFoundError:
            return
        except OSError:
            _LOG.warning("No se pudo borrar NoDrives del registro", exc_info=True)


class KioskGuard:
    """Controla el bloqueo de kiosco de una estación (una instancia por proceso)."""

    def __init__(self, *, enable_registry: bool = True, logger: logging.Logger | None = None) -> None:
        """Crea el guard.

        Args:
            enable_registry: si es False (modo desarrollo) **nunca** toca el
                registro de Windows; el resto del kiosco funciona igual.
            logger: logger opcional (por defecto `host.kiosk`).
        """
        self._log = logger or _LOG
        self._enable_registry = bool(enable_registry)
        self._lock = threading.RLock()
        self._settings: dict[str, Any] = dict(_DEFAULT_SETTINGS)
        self._active = False
        self._hwnd: int | None = None
        self._last_hwnd: int | None = None

        # hook de teclado
        self._hook_thread: threading.Thread | None = None
        self._hook_handle: Any = None
        self._hook_proc: Any = None
        self._hook_tid: int | None = None
        self._hook_ready = threading.Event()
        self._stop_hook = threading.Event()

        # ventana
        self._saved_style: int | None = None
        self._wndproc_cb: Any = None
        self._old_wndproc: int | None = None
        self._wndproc_hwnd: int | None = None
        self._fullscreen_hwnd: int | None = None
        self._pre_fullscreen_style: int | None = None
        self._restore_rect: tuple[int, int, int, int] | None = None
        self._window_mode = "normal"
        self._cover_override: bool | None = None
        # Ventana con marco nativo (para que Windows la redondee) pero sin área
        # no-cliente: el contenido ocupa todo el rectángulo.
        self._frameless_frame = False
        # Cerrar la ventana NUNCA termina el proceso salvo que el host lo pida
        # explícitamente (reinicio, apagado o actualización).
        self._allow_close = False

        # registro
        self._taskmgr_applied = False
        self._taskmgr_previous: int | None = None
        self._taskmgr_saved = False
        self._nodrives_applied = False
        self._nodrives_previous: int | None = None
        self._nodrives_saved = False

    # ── propiedades ────────────────────────────────────────────────────────

    @property
    def is_active(self) -> bool:
        """True si el kiosco está bloqueando la estación."""
        return self._active

    @property
    def settings(self) -> dict[str, Any]:
        """Copia de los settings vigentes."""
        return dict(self._settings)

    @property
    def hook_installed(self) -> bool:
        """True si el hook de teclado de bajo nivel quedó instalado."""
        return self._hook_handle is not None

    # ── API pública ────────────────────────────────────────────────────────

    def apply(self, settings: dict[str, Any] | None) -> None:
        """Aplica un dict completo de ajustes (incluye `enabled`).

        Si el kiosco ya estaba activo, reinicia hook y ventana para que los
        cambios de bloqueo tengan efecto de inmediato.
        """
        merged = _normalize_settings(settings)
        with self._lock:
            self._settings = merged
        if not merged["enabled"]:
            self.disable()
            return
        if self._active:
            self._log.info("Kiosco: reaplicando ajustes en caliente")
            if _IS_WINDOWS:
                self._apply_registry()
                self._apply_no_drives()
                self._stop_hook_thread()
                self._start_hook_thread()
            with self._lock:
                hwnd = self._hwnd
            if hwnd:
                self._apply_window_flags(hwnd, locked=True)
        else:
            self.enable()

    def enable(self, hwnd: int | None = None) -> bool:
        """Activa el kiosco; si se pasa `hwnd`, también bloquea esa ventana.

        Returns:
            True si el kiosco quedó activo (aunque sea degradado sin hook).
        """
        with self._lock:
            if not self._settings.get("enabled", True):
                self._log.info("Kiosco: no se activa (deshabilitado por configuración)")
                return False
            if hwnd is not None:
                self._hwnd = int(hwnd)
                self._last_hwnd = self._hwnd
            elif self._hwnd is None and self._last_hwnd is not None:
                # Re-enable desde la UI: se reengancha la misma ventana.
                self._hwnd = self._last_hwnd
            already_active = self._active
            self._active = True
            target = self._hwnd

        if not already_active and _IS_WINDOWS:
            self._apply_registry()
            self._apply_no_drives()
            if not self._start_hook_thread():
                self._log.warning("Kiosco: activo pero SIN hook de teclado (degradado)")
        if target:
            self._apply_window_flags(target, locked=True)
        self._log.info("Kiosco ACTIVO (hwnd=%s)", target)
        return True

    def disable(self, *, taskbar: bool = False) -> None:
        """Desactiva el kiosco y restaura registro, ventana y hook.

        Args:
            taskbar: si es True, el cliente vuelve a mostrar su botón en la
                barra de tareas. Solo lo usa la salida a Windows del técnico
                (`/native/kiosk {exit:true}`); en el resto de los casos el
                cliente sigue oculto para no ensuciar la barra.
        """
        with self._lock:
            was_active = self._active
            self._active = False
            target = self._hwnd
        self._restore_registry()
        self._restore_no_drives()
        self._stop_hook_thread()
        if target and _IS_WINDOWS:
            self._apply_window_flags(target, locked=False, taskbar=taskbar)
        with self._lock:
            self._hwnd = None
        if was_active:
            self._log.info("Kiosco DESACTIVADO (barra de tareas: %s)", "sí" if taskbar else "no")
        else:
            self._log.debug("Kiosco: disable() sin kiosco activo")

    def close(self) -> None:
        """Alias de `disable()` para el apagado ordenado del host."""
        self.allow_close(True)
        self.disable()

    def block_close_event(self, event: Any = None) -> bool:
        """Pensado para el evento de cierre de la ventana (pywebview/Qt-like).

        Devuelve True si hay que bloquear el cierre. Si recibe un evento con
        `ignore()`/`cancel()`, lo invoca. Ejemplo con pywebview:

            def _on_closing():
                return not guard.block_close_event()
        """
        if not self._active or not bool(self._settings.get("block_close_button", True)):
            return False
        if event is not None:
            for attribute in ("ignore", "cancel"):
                callback = getattr(event, attribute, None)
                if callable(callback):
                    try:
                        callback()
                        break
                    except Exception:  # noqa: BLE001
                        self._log.warning(
                            "No se pudo cancelar el evento de cierre de la ventana", exc_info=True
                        )
        return True

    def nativeEvent(self, message: Any, _event_type: Any = None) -> tuple[bool, int]:
        """Compatibilidad estilo Qt: filtra WM_CLOSE/WM_SYSCOMMAND de un MSG*.

        Args:
            message: dirección del `MSG` (int, c_void_p) o el propio MSG.

        Returns:
            (bloqueado, resultado). Si bloqueado es True se debe cortar el evento.
        """
        if not self._active or not _IS_WINDOWS:
            return False, 0
        try:
            if hasattr(message, "message"):
                msg = message
            else:
                address = int(message)
                if not address:
                    return False, 0
                msg = ctypes.cast(address, ctypes.POINTER(wintypes.MSG)).contents
            if int(msg.message) == WM_CLOSE and bool(
                self._settings.get("block_close_button", True)
            ):
                return True, 0
            if int(msg.message) == WM_SYSCOMMAND:
                command = int(msg.wParam) & 0xFFF0
                if command == SC_CLOSE and bool(self._settings.get("block_close_button", True)):
                    return True, 0
                if command == SC_MINIMIZE and bool(self._settings.get("block_minimize", True)):
                    return True, 0
        except (TypeError, ValueError, OSError):
            self._log.debug("nativeEvent: mensaje no interpretable", exc_info=True)
        return False, 0

    def set_always_on_top(self, hwnd: int | None, enabled: bool) -> bool:
        """Activa/desactiva always-on-top de la ventana indicada."""
        if not _IS_WINDOWS:
            return False
        hwnd = hwnd or self._hwnd or self._last_hwnd
        if not hwnd:
            return False
        try:
            _win_set_topmost(hwnd, enabled)
            return True
        except Exception:  # noqa: BLE001
            self._log.error("No se pudo cambiar always-on-top", exc_info=True)
            return False

    def _minimize_by_action(self, hwnd: int | None) -> None:
        """Cerrar/minimizar no debe terminar el cliente.

        `minimize_action` (configurado por el administrador) decide el destino:
        mini barra (por defecto), barra de tareas, área de notificaciones
        (bandeja, se restaura con doble clic en el icono) o ignorar.
        """
        if not _IS_WINDOWS or not hwnd:
            return
        action = str(self._settings.get("minimize_action", "mini")).strip().lower()
        if action == "ignore":
            self._log.info("Minimizar ignorado por configuración")
            return
        if action == "taskbar":
            try:
                _set_appwindow(hwnd, True)
                _user32.ShowWindow(_hwnd(hwnd), SW_MINIMIZE)
                self._log.info("Cliente minimizado a la barra de tareas")
            except Exception:  # noqa: BLE001
                self._log.debug("No se pudo minimizar a la barra", exc_info=True)
            return
        if action == "tray":
            # Ventana oculta + icono en el área de notificaciones. Se restaura
            # con doble clic en el icono (la bandeja llama a set_window_mode).
            try:
                _set_toolwindow(hwnd)
                _set_window_region(hwnd, 0)
                _user32.ShowWindow(_hwnd(hwnd), SW_HIDE)
                self._log.info("Cliente enviado al área de notificaciones")
            except Exception:  # noqa: BLE001
                self._log.debug("No se pudo ocultar la ventana a la bandeja", exc_info=True)
            return
        # Mini barra: ventana pequeña, visible y por encima de la barra.
        self.set_window_mode("mini")

    def minimize(self, action: str | None = None) -> bool:
        """Minimiza el cliente. `action` permite forzar el destino desde el menú
        (`mini`, `taskbar`, `tray`, `ignore`); sin action se usa la config."""
        with self._lock:
            hwnd = self._hwnd or self._last_hwnd
        if not hwnd or not _IS_WINDOWS:
            return False
        wanted = str(action or "").strip().lower()
        if wanted not in {"mini", "taskbar", "tray", "ignore"}:
            wanted = ""
        with self._lock:
            previous = self._settings.get("minimize_action")
            if wanted:
                self._settings["minimize_action"] = wanted
        try:
            self._minimize_by_action(int(hwnd))
        finally:
            if wanted:
                with self._lock:
                    if previous is not None:
                        self._settings["minimize_action"] = previous
        return True

    def move_by(self, dx: int, dy: int) -> bool:
        """Mueve la ventana (compacto arrastrable), sin salir del área de trabajo."""
        if not _IS_WINDOWS:
            return False
        with self._lock:
            hwnd = self._hwnd or self._last_hwnd
        if not hwnd:
            return False
        hwnd = int(hwnd)
        rect = _window_rect(hwnd)
        if rect is None:
            return False
        width = max(1, int(rect[2]) - int(rect[0]))
        height = max(1, int(rect[3]) - int(rect[1]))
        x = int(rect[0]) + int(dx)
        y = int(rect[1]) + int(dy)
        bounds = _monitor_work_rect(hwnd) or _monitor_rect(hwnd)
        if bounds is not None:
            left, top, right, bottom = bounds
            x = max(int(left), min(x, int(right) - width))
            y = max(int(top), min(y, int(bottom) - height))
        try:
            _user32.SetWindowPos(
                _hwnd(hwnd),
                0,
                x,
                y,
                0,
                0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            )
            return True
        except Exception:  # noqa: BLE001
            self._log.debug("No se pudo mover la ventana", exc_info=True)
            return False

    def allow_close(self, enabled: bool = True) -> None:
        """Permite (o vuelve a bloquear) el cierre real de la ventana.

        El host lo usa antes de reiniciar/apagar/actualizar. Sin esto, el
        WndProc convierte cualquier WM_CLOSE en una minimización a mini barra,
        así que ni la X, ni Alt+F4, ni `window.destroy()` pueden terminar el
        cliente por accidente.
        """
        with self._lock:
            self._allow_close = bool(enabled)
        self._log.info("Cierre de ventana permitido: %s", bool(enabled))

    @property
    def close_allowed(self) -> bool:
        with self._lock:
            return bool(self._allow_close)

    def _effective_cover(self) -> bool:
        if self._cover_override is not None:
            return bool(self._cover_override)
        return bool(self._settings.get("cover_taskbar", True)) and not bool(
            self._settings.get("respect_taskbar", False)
        )

    def set_cover(self, enabled: bool | None) -> None:
        """Fuerza (True), restaura la config (None) o desactiva (False) la
        cobertura de la barra de tareas. La lockscreen lo usa para taparla
        siempre, aunque el dashboard tenga otra preferencia.
        """
        with self._lock:
            self._cover_override = None if enabled is None else bool(enabled)
            hwnd = self._hwnd or self._last_hwnd
        if not hwnd or not _IS_WINDOWS:
            return
        try:
            if self._cover_override is True:
                with self._lock:
                    self._fullscreen_hwnd = None
                self.set_fullscreen(int(hwnd), True)
                # El cover es la PANTALLA DE BLOQUEO: debe tapar la barra de
                # tareas aunque el dashboard viva al fondo el resto del tiempo.
                _win_set_topmost(int(hwnd), True)
            elif self._active:
                with self._lock:
                    self._fullscreen_hwnd = None
                self._apply_window_flags(int(hwnd), locked=True)
            else:
                with self._lock:
                    self._fullscreen_hwnd = None
                self.set_fullscreen(int(hwnd), True)
            self._log.info("Cobertura de barra: %s", self._cover_override)
        except Exception:  # noqa: BLE001
            self._log.debug("No se pudo forzar la cobertura de barra", exc_info=True)

    def attach_window(self, hwnd: int | None) -> None:
        """Guarda la ventana aunque el kiosco esté deshabilitado.

        Así las acciones de compacto/mini siguen pudiendo redimensionar la
        ventana cuando el bloqueo de kiosco está apagado. Además, desde el
        arranque el cliente queda fuera de la barra de tareas y con el WndProc
        que impide que un cierre accidental termine el proceso.
        """
        if not hwnd:
            return
        with self._lock:
            self._hwnd = int(hwnd)
            self._last_hwnd = self._hwnd
        if not _IS_WINDOWS:
            return
        try:
            if self._active:
                self._apply_window_flags(int(hwnd), locked=True)
            else:
                _set_toolwindow(int(hwnd))
                _install_ok = self._install_wndproc(int(hwnd))
                if not _install_ok:
                    self._log.warning("Kiosco: no se pudo proteger el cierre de la ventana")
        except Exception:  # noqa: BLE001
            self._log.debug("No se pudo preparar la ventana adjunta", exc_info=True)

    @property
    def window_mode(self) -> str:
        with self._lock:
            return str(self._window_mode or "normal")

    def set_window_mode(self, mode: str) -> str:
        """Cambia entre ventana normal, dashboard compacto y mini barra."""
        mode = str(mode or "normal").strip().lower()
        if mode not in {"normal", "compact", "mini"}:
            mode = "normal"
        with self._lock:
            self._window_mode = mode
            self._settings["fullscreen"] = mode == "normal"
            hwnd = self._hwnd or self._last_hwnd
        self._log.info("Modo de ventana: %s (hwnd=%s, activo=%s)", mode, hwnd, self._active)
        if hwnd:
            _dwm_round(int(hwnd), mode != "normal")
            if self._active:
                self._apply_window_flags(int(hwnd), locked=True)
            else:
                # El kiosco puede estar deshabilitado por configuración, pero
                # los modos del dashboard deben seguir funcionando.
                if mode == "normal":
                    self.set_fullscreen(int(hwnd), True)
                else:
                    self.set_fullscreen(int(hwnd), False)
                    self._apply_compact_bounds(int(hwnd), mode)
                _dwm_round(int(hwnd), mode != "normal")
                if mode == "mini":
                    _win_set_topmost(int(hwnd), False)
                    _win_set_bottom(int(hwnd))
                else:
                    # El compacto se comporta como una ventana normal: si abrís
                    # otra cosa, se va atrás en vez de quedar siempre encima.
                    _win_set_topmost(int(hwnd), False)

        # pywebview puede maximizar la ventana un instante después de que el
        # host la achica. Se reafirma el modo un par de veces.
        def _reapply(delay: float) -> None:
            def _run() -> None:
                try:
                    with self._lock:
                        if self._window_mode != mode:
                            return
                        target = self._hwnd or self._last_hwnd
                    if not target:
                        return
                    if self._active:
                        self._apply_window_flags(int(target), locked=True)
                    elif mode != "normal":
                        self._apply_compact_bounds(int(target), mode)
                        _dwm_round(int(target), True)
                except Exception:  # noqa: BLE001
                    pass

            threading.Timer(delay, _run).start()

        _reapply(0.6)
        _reapply(1.5)
        return mode

    def _apply_compact_bounds(self, hwnd: int, mode: str) -> None:
        if not _IS_WINDOWS:
            return
        rect = _monitor_work_rect(hwnd) or _monitor_rect(hwnd)
        if rect is None:
            return
        left, top, right, bottom = rect
        margin = 12
        work_w = max(320, right - left)
        work_h = max(320, bottom - top)

        def clamp(value: float, low: int, high: int) -> int:
            return int(max(low, min(high, round(value))))

        if mode == "mini":
            # Pastilla: más ancha que alta y chica en relación a la pantalla.
            width = clamp(work_w * 0.30, 280, 340)
            height = clamp(work_h * 0.10, 72, 90)
        else:
            # Columna compacta: el contenido necesita altura para no encimarse,
            # pero tampoco sobrar espacio abajo. ~32% del ancho, ~74% del alto.
            width = clamp(work_w * 0.32, 360, 400)
            height = clamp(work_h * 0.74, 520, 700)
        x = max(left + margin, right - width - margin)
        y = max(top + margin, bottom - height - margin)
        # Sin marco: en compacto/mini la ventana no debe mostrar barra de título
        # (era el "marco negro" que se veía alrededor de la mini barra).
        try:
            style = _get_window_style(hwnd)
            if self._saved_style is None:
                self._saved_style = style
            frameless = (style & ~WS_OVERLAPPEDWINDOW) | WS_POPUP | WS_VISIBLE
            if frameless != style:
                _set_window_style(hwnd, frameless)
        except Exception:  # noqa: BLE001
            self._log.debug("No se pudo quitar el marco de la ventana compacta", exc_info=True)
        # Si la ventana venía maximizada o en fullscreen, SetWindowPos por sí
        # solo no le cambia el tamaño: primero hay que restaurarla.
        _user32.ShowWindow(_hwnd(hwnd), SW_RESTORE)
        _user32.SetWindowPos(
            _hwnd(hwnd),
            _HWND_TOP,
            x,
            y,
            width,
            height,
            SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        )
        # Ventana con marco nativo (pero sin barra de título): Windows 11 solo
        # redondea ventanas que considera "con marco". El WndProc responde a
        # WM_NCCALCSIZE para que el contenido ocupe toda la ventana, así el
        # redondeo lo recorta Windows y no queda ninguna esquina visible.
        try:
            style = _get_window_style(hwnd)
            if self._saved_style is None:
                self._saved_style = style
            with self._lock:
                self._frameless_frame = True
            framed = (style & ~WS_OVERLAPPEDWINDOW) | WS_POPUP | WS_THICKFRAME | WS_VISIBLE
            if framed != style:
                _set_window_style(hwnd, framed)
        except Exception:  # noqa: BLE001
            self._log.debug("No se pudo aplicar el marco nativo", exc_info=True)
        _dwm_extend_frame(hwnd, False)
        _dwm_set_corners(hwnd, 2)
        # Sin recorte: la tarjeta ocupa la ventana completa (rectangular), así no
        # queda ninguna esquina fuera de lugar.
        _set_window_region(hwnd, 0)
        if mode == "mini":
            # La mini barra va SIEMPRE al fondo (no tapa otras ventanas) y su
            # posición es fija. El compacto, en cambio, se puede arrastrar.
            _win_set_topmost(hwnd, False)
            _win_set_bottom(hwnd)
        else:
            # El compacto se comporta como una ventana normal (no queda encima
            # de todo): se va atrás cuando abrís otra cosa.
            _win_set_topmost(hwnd, False)

    def set_fullscreen(self, hwnd: int | None, enabled: bool) -> bool:
        """Pone la ventana en pantalla completa real (borderless) o la restaura."""
        if not _IS_WINDOWS:
            return False
        hwnd = hwnd or self._hwnd or self._last_hwnd
        if not hwnd:
            return False
        hwnd = int(hwnd)
        try:
            if enabled:
                if self._fullscreen_hwnd != hwnd:
                    self._restore_rect = _window_rect(hwnd)
                    self._pre_fullscreen_style = _get_window_style(hwnd)
                    self._fullscreen_hwnd = hwnd
                cover = self._effective_cover()
                rect = _monitor_rect(hwnd) if cover else _monitor_work_rect(hwnd)
                if rect is None:
                    return False
                left, top, right, bottom = rect
                style = _get_window_style(hwnd)
                with self._lock:
                    self._frameless_frame = False
                _set_window_style(hwnd, (style & ~WS_OVERLAPPEDWINDOW) | WS_POPUP | WS_VISIBLE)
                # Pantalla completa = rectángulo: sin esquinas redondeadas.
                _set_window_region(hwnd, 0)
                _dwm_blur_behind(hwnd, False)
                _dwm_extend_frame(hwnd, False)
                # En compacto/mini la ventana debe quedar redondeada; en normal
                # (pantalla completa) Windows no redondea por diseño.
                _dwm_set_corners(hwnd, 2 if self._window_mode in ("compact", "mini") else 1)
                _user32.SetWindowPos(
                    _hwnd(hwnd),
                    _HWND_TOP,
                    left,
                    top,
                    max(1, right - left),
                    max(1, bottom - top),
                    SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_NOACTIVATE,
                )
                return True
            if self._fullscreen_hwnd != hwnd:
                return True
            if self._pre_fullscreen_style is not None:
                _set_window_style(hwnd, self._pre_fullscreen_style)
            rect = self._restore_rect
            if rect is not None:
                _user32.SetWindowPos(
                    _hwnd(hwnd),
                    _HWND_TOP,
                    rect[0],
                    rect[1],
                    max(1, rect[2] - rect[0]),
                    max(1, rect[3] - rect[1]),
                    SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_NOACTIVATE,
                )
            self._fullscreen_hwnd = None
            self._pre_fullscreen_style = None
            self._restore_rect = None
            return True
        except Exception:  # noqa: BLE001
            self._log.error("Kiosco: no se pudo cambiar el modo pantalla completa", exc_info=True)

    def _apply_window_flags(self, hwnd: int, *, locked: bool, taskbar: bool = False) -> None:
        """Aplica o revierte los flags de ventana del kiosco."""
        if not _IS_WINDOWS:
            return
        try:
            if locked:
                style = _get_window_style(hwnd)
                if self._saved_style is None:
                    self._saved_style = style
                base_style = self._saved_style if self._saved_style is not None else style
                new_style = base_style
                if bool(self._settings.get("block_close_button", True)):
                    new_style &= ~WS_SYSMENU
                if bool(self._settings.get("block_minimize", True)):
                    new_style &= ~WS_MINIMIZEBOX
                if new_style != style:
                    _set_window_style(hwnd, new_style)
                self._install_wndproc(hwnd)
                mode = str(self._window_mode or "normal")
                if mode == "normal" and bool(self._settings.get("fullscreen", True)):
                    self.set_fullscreen(hwnd, True)
                elif mode != "normal":
                    self.set_fullscreen(hwnd, False)
                    self._apply_compact_bounds(hwnd, mode)
                # El cliente vive fuera de la barra de tareas.
                _set_toolwindow(hwnd)
                # Dos estados separados:
                #   · BLOQUEO (cover): pantalla completa + siempre al frente,
                #     así tapa la barra de tareas.
                #   · DASHBOARD: al fondo, como wallpaper.
                cover = self._effective_cover()
                always_behind = bool(self._settings.get("always_behind", True))
                always_top = bool(self._settings.get("always_on_top", False))
                if mode in ("compact", "mini"):
                    always_top = False
                if cover:
                    self.set_fullscreen(int(hwnd), True)
                    _win_set_topmost(int(hwnd), True)
                elif always_behind:
                    _win_set_topmost(int(hwnd), False)
                    _win_set_bottom(int(hwnd))
                else:
                    _win_set_topmost(int(hwnd), always_top)
            else:
                self.set_fullscreen(hwnd, False)
                with self._lock:
                    self._frameless_frame = False
                _set_window_region(hwnd, 0)
                _dwm_blur_behind(hwnd, False)
                _dwm_extend_frame(hwnd, False)
                # En compacto/mini la ventana debe quedar redondeada; en normal
                # (pantalla completa) Windows no redondea por diseño.
                _dwm_set_corners(hwnd, 2 if self._window_mode in ("compact", "mini") else 1)
                self._install_wndproc(hwnd)
                if self._saved_style is not None:
                    _set_window_style(hwnd, self._saved_style)
                    self._saved_style = None
                _win_set_topmost(hwnd, False)
                if taskbar:
                    _set_appwindow(hwnd, True)
                else:
                    _set_toolwindow(hwnd)
                if _user32.IsWindow(_hwnd(hwnd)):
                    _user32.ShowWindow(_hwnd(hwnd), SW_RESTORE)
                    _user32.SetWindowPos(
                        _hwnd(hwnd),
                        _HWND_TOP,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE
                        | SWP_NOSIZE
                        | SWP_NOZORDER
                        | SWP_NOACTIVATE
                        | SWP_FRAMECHANGED,
                    )
        except Exception:  # noqa: BLE001
            self._log.error("Kiosco: no se pudieron aplicar los flags de ventana", exc_info=True)


    # ── registro ───────────────────────────────────────────────────────────

    def _apply_registry(self) -> None:
        """Aplica DisableTaskMgr guardando el valor previo para restaurarlo."""
        if not _IS_WINDOWS or not self._enable_registry:
            return
        if not bool(self._settings.get("disable_taskmgr_registry", True)):
            return
        try:
            if not self._taskmgr_saved:
                self._taskmgr_previous = _read_taskmgr_value()
                self._taskmgr_saved = True
            _write_taskmgr_value(1)
            self._taskmgr_applied = True
        except OSError:
            self._log.error("No se pudo deshabilitar el Administrador de tareas", exc_info=True)

    def _restore_registry(self) -> None:
        """Restaura DisableTaskMgr al estado previo (o lo borra si no existía)."""
        if not _IS_WINDOWS or not self._enable_registry or not self._taskmgr_applied:
            return
        try:
            if self._taskmgr_saved and self._taskmgr_previous is not None:
                _write_taskmgr_value(int(self._taskmgr_previous))
            else:
                _delete_taskmgr_value()
        except OSError:
            self._log.error("No se pudo restaurar DisableTaskMgr", exc_info=True)
        finally:
            self._taskmgr_applied = False
            self._taskmgr_saved = False
            self._taskmgr_previous = None

    def _apply_no_drives(self) -> None:
        """Oculta en el Explorador las letras configuradas (HKCU NoDrives)."""
        if not _IS_WINDOWS or not self._enable_registry:
            return
        letters = self._settings.get("hidden_drives") or []
        mask = 0
        for letter in letters:
            text = str(letter).strip().upper()
            if len(text) == 1 and "A" <= text <= "Z":
                mask |= 1 << (ord(text) - ord("A"))
        if not mask:
            self._restore_no_drives()
            return
        try:
            if not self._nodrives_saved:
                self._nodrives_previous = _read_nodrives_value()
                self._nodrives_saved = True
            _write_nodrives_value(mask)
            self._nodrives_applied = True
        except OSError:
            self._log.error("No se pudieron ocultar las unidades de disco", exc_info=True)

    def _restore_no_drives(self) -> None:
        """Restaura NoDrives al valor que tenía antes del kiosco."""
        if not _IS_WINDOWS or not self._enable_registry or not self._nodrives_applied:
            return
        try:
            if self._nodrives_saved and self._nodrives_previous is not None:
                _write_nodrives_value(int(self._nodrives_previous))
            else:
                _delete_nodrives_value()
        except OSError:
            self._log.error("No se pudo restaurar NoDrives", exc_info=True)
        finally:
            self._nodrives_applied = False
            self._nodrives_saved = False
            self._nodrives_previous = None

    # ── hook de teclado ────────────────────────────────────────────────────

    def _start_hook_thread(self) -> bool:
        """Arranca el hilo del hook y espera a que quede instalado."""
        if not _IS_WINDOWS:
            return False
        with self._lock:
            if self._hook_thread is not None and self._hook_thread.is_alive():
                return self._hook_handle is not None
            self._stop_hook.clear()
            self._hook_ready.clear()
            self._hook_thread = threading.Thread(
                target=self._hook_loop, name="KioskKeyboardHook", daemon=True
            )
            self._hook_thread.start()
        if not self._hook_ready.wait(2.0):
            self._log.error("Kiosco: el hook de teclado no arrancó a tiempo")
            return False
        return self._hook_handle is not None

    def _stop_hook_thread(self) -> None:
        """Desinstala el hook y termina el hilo con WM_QUIT (sin busy-wait)."""
        if not _IS_WINDOWS:
            return
        with self._lock:
            thread = self._hook_thread
            self._hook_thread = None
        if thread is None:
            return
        self._stop_hook.set()
        tid = self._hook_tid
        if tid:
            # El message queue ya existe (se forzó con PeekMessageW), pero un
            # breve reintento cubre la carrera de creación de la cola.
            for _ in range(20):
                if _user32.PostThreadMessageW(tid, WM_QUIT, 0, 0):
                    break
                self._stop_hook.wait(0.01)
        thread.join(timeout=2.0)
        if thread.is_alive():
            self._log.warning("Kiosco: el hilo del hook no terminó en 2s")

    def _hook_loop(self) -> None:
        """Hilo del hook: message loop bloqueante con GetMessageW."""
        hook_handle: Any = None
        try:
            callback = _HOOKPROC(self._hook_proc_fn)
            self._hook_proc = callback
            module = _kernel32.GetModuleHandleW(None)
            hook_handle = _user32.SetWindowsHookExW(WH_KEYBOARD_LL, callback, module, 0)
            if not hook_handle:
                self._log.error(
                    "Kiosco: no se pudo instalar el hook de teclado (error=%s)",
                    ctypes.get_last_error(),
                )
                return
            self._hook_handle = hook_handle
            # Forzar la creación de la cola de mensajes ANTES de publicar el tid,
            # así PostThreadMessageW(WM_QUIT) nunca compite con la creación.
            message = wintypes.MSG()
            _user32.PeekMessageW(ctypes.byref(message), None, 0, 0, 0)
            self._hook_tid = int(_kernel32.GetCurrentThreadId())
            self._hook_ready.set()

            while not self._stop_hook.is_set():
                result = _user32.GetMessageW(ctypes.byref(message), None, 0, 0)
                if result == 0:  # WM_QUIT
                    break
                if result == -1:
                    self._log.error(
                        "Kiosco: GetMessageW falló (error=%s)", ctypes.get_last_error()
                    )
                    break
                _user32.TranslateMessage(ctypes.byref(message))
                _user32.DispatchMessageW(ctypes.byref(message))
        except Exception:  # noqa: BLE001 - el hilo no puede morir en silencio
            self._log.exception("Kiosco: error inesperado en el hilo del hook")
        finally:
            self._hook_ready.set()
            if hook_handle:
                try:
                    _user32.UnhookWindowsHookEx(hook_handle)
                except Exception:  # noqa: BLE001
                    self._log.debug("Kiosco: no se pudo desinstalar el hook", exc_info=True)
            self._hook_handle = None
            self._hook_tid = None
            self._hook_proc = None
            self._log.debug("Kiosco: hilo del hook finalizado")

    def _hook_proc_fn(self, n_code: int, w_param: int, l_param: int) -> int:
        """Callback del hook LL: devuelve 1 para tragar la tecla, CallNext si no."""
        try:
            if n_code >= 0 and w_param in (WM_KEYDOWN, WM_SYSKEYDOWN):
                keyboard = ctypes.cast(
                    l_param, ctypes.POINTER(_KBDLLHOOKSTRUCT)
                ).contents
                vk = int(keyboard.vkCode)
                alt = bool(keyboard.flags & LLKHF_ALTDOWN)
                ctrl = bool(_user32.GetAsyncKeyState(VK_CONTROL) & 0x8060)
                shift = bool(_user32.GetAsyncKeyState(VK_SHIFT) & 0x8060)
                if self._is_blocked(vk, alt=alt, ctrl=ctrl, shift=shift):
                    return 1
        except Exception:  # noqa: BLE001
            self._log.debug("Kiosco: error evaluando una tecla", exc_info=True)
        return _user32.CallNextHookEx(None, n_code, w_param, l_param)

    def _is_blocked(self, vk: int, *, alt: bool, ctrl: bool, shift: bool) -> bool:
        """Decide si la tecla cae en alguno de los atajos bloqueados."""
        settings = self._settings

        def block(name: str) -> bool:
            return bool(settings.get(name, True))

        if block("block_winkey") and vk in (VK_LWIN, VK_RWIN):
            return True
        if block("block_altf4") and vk == VK_F4 and alt:
            return True
        if block("block_alttab") and vk == VK_TAB and alt:
            return True
        if block("block_ctrl_esc") and vk == VK_ESCAPE and ctrl and not shift:
            return True
        if block("block_ctrl_shift_esc") and vk == VK_ESCAPE and ctrl and shift:
            return True
        if block("block_alt_esc") and vk == VK_ESCAPE and alt:
            return True
        if block("block_alt_space") and vk == VK_SPACE and alt:
            return True
        if block("block_ctrl_alt_del") and vk == VK_DELETE and ctrl and alt:
            return True
        return False


    def _install_wndproc(self, hwnd: int) -> bool:
        """Subclasea el WndProc para tragar WM_CLOSE/SC_CLOSE/SC_MINIMIZE."""
        if not _IS_WINDOWS:
            return False
        with self._lock:
            if self._wndproc_hwnd == int(hwnd):
                return True
        self._detach_wndproc()
        try:
            callback = _WNDPROC(self._window_proc)
            old = _SetWindowLongPtrW(
                _hwnd(hwnd), GWLP_WNDPROC, ctypes.cast(callback, ctypes.c_void_p)
            )
        except Exception:  # noqa: BLE001
            self._log.error("Kiosco: no se pudo subclasear el WndProc", exc_info=True)
            return False
        if not old:
            self._log.warning(
                "Kiosco: SetWindowLongPtrW(GWLP_WNDPROC) devolvió 0 (error=%s)",
                ctypes.get_last_error(),
            )
            return False
        self._wndproc_cb = callback
        self._old_wndproc = int(old)
        self._wndproc_hwnd = int(hwnd)
        return True

    def _detach_wndproc(self) -> None:
        """Devuelve el WndProc original al sistema (idempotente)."""
        with self._lock:
            hwnd = self._wndproc_hwnd
            old = self._old_wndproc
            self._wndproc_hwnd = None
            self._old_wndproc = None
            self._wndproc_cb = None
        if not _IS_WINDOWS or not hwnd or not old:
            return
        try:
            if _user32.IsWindow(_hwnd(hwnd)):
                _SetWindowLongPtrW(_hwnd(hwnd), GWLP_WNDPROC, ctypes.c_void_p(old))
        except Exception:  # noqa: BLE001
            self._log.debug("Kiosco: no se pudo restaurar el WndProc", exc_info=True)

    def _window_proc(self, hwnd: Any, msg: int, w_param: Any, l_param: Any) -> int:
        """WndProc del kiosco: filtra cierre/minimización y delega el resto.

        El filtro de cierre NO depende de `_active`: la ventana del cliente
        nunca debe poder terminar el proceso por la X, Alt+F4 o un cierre
        accidental. Solo se deja pasar cuando el host llamó a `allow_close()`.
        """
        try:
            message = int(msg)
            if message == WM_GETMINMAXINFO:
                # pywebview crea la ventana con min_size (1024x600) y Windows
                # ignora cualquier reducción por debajo de eso: la mini barra
                # quedaba como una ventana gigante con una tira abajo. Se libera
                # el mínimo para que compacto/mini puedan achicarse de verdad.
                try:
                    info = ctypes.cast(
                        ctypes.c_void_p(int(l_param or 0)), ctypes.POINTER(_MINMAXINFO)
                    ).contents
                    info.ptMinTrackSize.x = 220
                    info.ptMinTrackSize.y = 64
                except Exception:  # noqa: BLE001
                    pass
                return 0
            if message == WM_NCCALCSIZE and self._frameless_frame:
                # Cliente = ventana completa: el contenido tapa el marco y sólo
                # se ve el redondeo nativo que dibuja Windows.
                return 0
            if message == WM_NCHITTEST and self._frameless_frame:
                # Con marco pero sin bordes: nada de redimensionar arrastrando.
                return HTCLIENT
            if message in (WM_CLOSE, WM_SYSCOMMAND) and not self._allow_close:
                if message == WM_CLOSE:
                    self._minimize_by_action(hwnd)
                    return 0
                command = int(w_param) & 0xFFF0
                if command == SC_CLOSE:
                    self._minimize_by_action(hwnd)
                    return 0
                if command == SC_MINIMIZE and self._active and bool(
                    self._settings.get("block_minimize", True)
                ):
                    self._minimize_by_action(hwnd)
                    return 0
        except Exception:  # noqa: BLE001
            self._log.debug("Kiosco: error en el WndProc", exc_info=True)
        old = self._old_wndproc
        if not old:
            return 0
        return int(
            _user32.CallWindowProcW(
                ctypes.c_void_p(old),
                ctypes.c_void_p(int(hwnd or 0)),
                int(msg),
                int(w_param or 0),
                int(l_param or 0),
            )
        )
