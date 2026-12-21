"""Ventana WebView2 (EdgeChromium) que muestra la UI.

Se usa `pywebview`, que en Windows monta el control **WebView2** oficial
(Microsoft Edge Evergreen). Si no está instalado, se degrada a modo navegador
con un mensaje claro en lugar de morir con un traceback.

Por qué pywebview y no PythonNet a mano: el control WebView2 necesita un host
WinForms/WPF; pywebview ya resuelve eso y expone la ventana. La UI no depende de
esa decisión: es el mismo servidor local en `127.0.0.1`.
"""

from __future__ import annotations

import ctypes
import json
import logging
import os
import shutil
import tempfile
import threading
import time
import webbrowser
from pathlib import Path
from typing import Any, Callable

from .frame import DEFAULT_BG, DEFAULT_TEXT, WindowFrame
from .settings import load_admin_behavior, version as app_version

log = logging.getLogger(__name__)

# Única fuente visible: Administrador/VERSION (1.0.0-beta).
TITLE = f"Ranch-Geek Billing · Administración — v{app_version()}"
_WINDOW_T0 = time.monotonic()

# Barra de título integrada al tema oscuro de la UI (Windows 10/11).
# DWM usa COLORREF (0x00BBGGRR): #0b0d12 -> B=0x12 G=0x0d R=0x0b.
_TITLE_BAR_BG = 0x00120D0B     # mismo --bg del tokens.css
_TITLE_BAR_FG = 0x00EBE7E5     # texto claro (#e5e7eb)
_DWMWA_USE_IMMERSIVE_DARK_MODE = 20
_DWMWA_USE_IMMERSIVE_DARK_MODE_OLD = 19
_DWMWA_BORDER_COLOR = 34
_DWMWA_CAPTION_COLOR = 35
_DWMWA_TEXT_COLOR = 36


class WindowUnavailable(RuntimeError):
    pass


def _load_webview() -> Any:
    # En unidades marcadas como "zona Internet" (discos secundarios), .NET
    # Framework se niega a cargar Python.Runtime.dll y pywebview no abre.
    # stage_pythonnet() copia pythonnet al disco del sistema antes del import.
    try:
        from .clr_bootstrap import stage_pythonnet

        stage_pythonnet()
    except Exception:  # noqa: BLE001 - si falla, se intenta igual con el original
        log.debug("No se pudo preparar pythonnet", exc_info=True)
    try:
        import webview  # type: ignore
        return webview
    except ImportError as exc:  # pragma: no cover
        raise WindowUnavailable(
            "Falta pywebview. Instalá las dependencias con install.bat "
            "(pip install -r requirements.txt) o arrancá con --browser."
        ) from exc


def find_hwnd(title: str = TITLE) -> int:
    """Handle de la ventana para aplicar kiosco/always-on-top desde Win32."""
    try:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.FindWindowW.restype = ctypes.c_void_p
        user32.FindWindowW.argtypes = (ctypes.c_wchar_p, ctypes.c_wchar_p)
        hwnd = user32.FindWindowW(None, title)
        return int(hwnd or 0)
    except Exception:  # noqa: BLE001
        return 0


def _dwm_set(hwnd: int, attribute: int, value: int) -> bool:
    """Aplica un atributo DWM. Devuelve False si el SO no lo soporta."""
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


def _force_frame_redraw(hwnd: int) -> None:
    """Fuerza el repintado del marco tras cambiar atributos DWM."""
    try:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.SetWindowPos.argtypes = (
            ctypes.c_void_p, ctypes.c_void_p,
            ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
            ctypes.c_uint,
        )
        swp_nosize, swp_nomove, swp_nozorder = 0x0001, 0x0002, 0x0004
        swp_noactivate, swp_framechanged = 0x0010, 0x0020
        user32.SetWindowPos(
            ctypes.c_void_p(hwnd), None, 0, 0, 0, 0,
            swp_nosize | swp_nomove | swp_nozorder
            | swp_noactivate | swp_framechanged,
        )
    except Exception:  # noqa: BLE001
        pass


def _apply_dark_title_bar_now(hwnd: int) -> bool:
    """OSCUrece la barra nativa conservando minimizar/cerrar/arrastre/snap."""
    if not hwnd or os.name != "nt":
        return False
    dark = _dwm_set(hwnd, _DWMWA_USE_IMMERSIVE_DARK_MODE, 1)
    if not dark:
        # Windows 10 anterior a 2004 usa el atributo 19.
        dark = _dwm_set(hwnd, _DWMWA_USE_IMMERSIVE_DARK_MODE_OLD, 1)
    # Windows 11: color exacto del tema y bordes, sin franja blanca.
    _dwm_set(hwnd, _DWMWA_BORDER_COLOR, _TITLE_BAR_BG)
    _dwm_set(hwnd, _DWMWA_CAPTION_COLOR, _TITLE_BAR_BG)
    _dwm_set(hwnd, _DWMWA_TEXT_COLOR, _TITLE_BAR_FG)
    if dark:
        _force_frame_redraw(hwnd)
    return bool(dark)


def _window_hwnd(window: Any, title: str) -> int:
    """Obtiene el HWND real de pywebview (WinForms) con fallback por título."""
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
    return find_hwnd(title)


def _find_hwnd_by_pid() -> int:
    """Fallback: ventana visible del proceso actual (si el título no coincide)."""
    try:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.EnumWindows.argtypes = (
            ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p),
            ctypes.c_void_p,
        )
        user32.GetWindowThreadProcessId.argtypes = (
            ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong),
        )
        user32.GetWindowTextLengthW.argtypes = (ctypes.c_void_p,)
        user32.GetWindowTextW.argtypes = (
            ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int,
        )
        user32.IsWindowVisible.argtypes = (ctypes.c_void_p,)
        found: list[int] = []
        pid = os.getpid()

        def _callback(hwnd: int, _lparam: int) -> bool:
            owner = ctypes.c_ulong()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
            if owner.value != pid or not user32.IsWindowVisible(hwnd):
                return True
            length = user32.GetWindowTextLengthW(hwnd)
            if length <= 0:
                return True
            buffer = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buffer, length + 1)
            if "Ranch-Geek" in buffer.value:
                found.append(int(hwnd))
                return False
            return True

        user32.EnumWindows(
            ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p,
                               ctypes.c_void_p)(_callback),
            None,
        )
        return found[0] if found else 0
    except Exception:  # noqa: BLE001
        return 0


def _show_window_command(window: Any, title: str, command: int) -> bool:
    """Oculta/minimiza la ventana nativa sin depender del hilo de pywebview."""
    hwnd = _window_hwnd(window, title) or _find_hwnd_by_pid()
    if not hwnd:
        return False
    try:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.ShowWindow.argtypes = (ctypes.c_void_p, ctypes.c_int)
        user32.ShowWindow.restype = ctypes.c_bool
        return bool(user32.ShowWindow(ctypes.c_void_p(hwnd), int(command)))
    except Exception:  # noqa: BLE001
        log.debug("No se pudo cambiar la visibilidad de la ventana", exc_info=True)
        return False


def apply_dark_title_bar(window: Any, title: str = TITLE,
                          attempts: int = 20) -> None:
    """Aplica la barra oscura después de que la ventana existe (con reintentos)."""
    if os.name != "nt":
        return

    def _worker() -> None:
        for _ in range(max(1, attempts)):
            hwnd = _window_hwnd(window, title) or _find_hwnd_by_pid()
            if hwnd and _apply_dark_title_bar_now(hwnd):
                log.info("Barra de título integrada al tema oscuro (hwnd=0x%X)", hwnd)
                return
            time.sleep(0.1)
        log.debug("DWM no disponible: se conserva la barra de título nativa")

    threading.Thread(target=_worker, name="dwm-title-bar", daemon=True).start()


def _cleanup_old_webview_profiles(root: Path, app: str) -> None:
    """Borra perfiles WebView2 de ejecuciones anteriores (más de 2 días)."""
    cutoff = time.time() - 2 * 24 * 3600
    try:
        for entry in root.glob(f"WebView2-{app}-*"):
            if not entry.is_dir():
                continue
            try:
                if entry.stat().st_mtime < cutoff:
                    shutil.rmtree(entry, ignore_errors=True)
            except OSError:
                continue
    except OSError:
        pass


def _prepare_webview_storage(app: str = "admin", *, stable: bool = False) -> str:
    """Perfil WebView2 del administrador.

    El perfil del administrador es estable para conservar localStorage (la
    sesión sobrevive a cerrar/reabrir). Si el perfil estable está bloqueado o
    no se puede escribir, se cae a un perfil nuevo por ejecución para que el
    panel siempre abra.
    """
    root = Path(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")) / "RanchGeekBilling"
    name = f"WebView2-{app}" if stable else f"WebView2-{app}-{os.getpid()}-{int(time.time())}"
    candidates = [root / name]
    try:
        tmp = Path(tempfile.gettempdir())
        # Si TEMP no es escribible, tempfile devuelve el cwd: no usarlo para
        # no meter el perfil WebView2 dentro de la carpeta de la aplicación.
        if tmp.resolve() != Path.cwd().resolve():
            candidates.append(tmp / "RanchGeekBilling" / name)
    except OSError:
        pass
    for base in (
        os.environ.get("ProgramData"),
        (os.environ.get("SystemDrive") or "C:") + "\\RanchGeekRuntime",
    ):
        if base:
            candidates.append(Path(base) / "RanchGeekBilling" / name)
    # Último recurso: la carpeta de trabajo (en esta PC el sandbox/AV bloquea
    # AppData/ProgramData pero G:\ sí es escribible). Se excluye del installer.
    try:
        candidates.append(Path.cwd() / ".ranchgeek-webview" / name)
    except OSError:
        pass
    for candidate in candidates:
        try:
            candidate.mkdir(parents=True, exist_ok=True)
            probe = candidate / ".write-test"
            probe.write_text("ok", encoding="utf-8")
            probe.unlink(missing_ok=True)
            _cleanup_old_webview_profiles(root, app)
            return str(candidate)
        except OSError:
            log.debug("Perfil WebView2 no escribible: %s", candidate, exc_info=True)
    return str(candidates[0])


def open_window(
    url: str,
    *,
    dev: bool = False,
    title: str = TITLE,
    on_shown: Callable[[dict[str, Any]], None] | None = None,
) -> None:
    """Abre la ventana y bloquea el hilo principal hasta que se cierra."""
    webview = _load_webview()

    # Endurecimiento del navegador embebido
    try:
        webview.settings["ALLOW_DOWNLOADS"] = False
        webview.settings["OPEN_DEVTOOLS_IN_DEBUG"] = bool(dev)
    except Exception:  # noqa: BLE001
        log.debug("No se pudieron ajustar los settings de pywebview", exc_info=True)

    frame = WindowFrame()
    window = webview.create_window(
        title,
        url,
        width=1366,
        height=768,
        min_size=(1024, 600),
        fullscreen=False,
        frameless=False,
        easy_drag=False,
        confirm_close=False,
        background_color=DEFAULT_BG,
        text_select=False,
        js_api=frame,
    )
    frame.attach(window, title)

    def _on_closing() -> bool:
        """Aplica el comportamiento configurado al pulsar la X.

        `closing` corre en el hilo de la GUI. Llamar a `evaluate_js` desde ahí
        bloquea WebView2 y deja la ventana como "No responde"; el aviso a la UI
        se lanza en un hilo aparte y el cierre se cancela de inmediato.
        """
        if getattr(frame, "allow_close", False):
            return True
        if getattr(frame, "close_prompt_pending", False):
            return False

        behavior = load_admin_behavior()
        action = behavior.get("close_action", "cash_close")
        if action == "close":
            frame.allow_close = True
            return True
        if action == "minimize":
            frame.close_prompt_pending = True

            def _minimize_window() -> None:
                try:
                    # SW_HIDE = 0, SW_MINIMIZE = 6. Se usa Win32 porque
                    # window.hide() desde otro hilo no siempre surte efecto.
                    command = 6 if behavior.get("minimize_action") == "taskbar" else 0
                    _show_window_command(window, title, command)
                finally:
                    frame.close_prompt_pending = False

            threading.Thread(
                target=_minimize_window,
                name="admin-minimize",
                daemon=True,
            ).start()
            return False

        frame.close_prompt_pending = True

        def _request_close_prompt() -> None:
            try:
                ready = window.evaluate_js(
                    "typeof window.__ADMIN_REQUEST_CLOSE__ === 'function'"
                )
                if ready:
                    window.evaluate_js("window.__ADMIN_REQUEST_CLOSE__()")
            except Exception:  # noqa: BLE001
                log.exception("No se pudo pedir el corte de caja al cerrar")
            finally:
                frame.close_prompt_pending = False

        threading.Thread(
            target=_request_close_prompt,
            name="close-cash-prompt",
            daemon=True,
        ).start()
        return False

    try:
        window.events.closing += _on_closing
    except Exception:  # noqa: BLE001
        log.debug("No se pudo suscribir al evento closing", exc_info=True)

    actions: dict[str, Callable[[Any], bool]] = {}

    def _safe(fn: Callable[..., Any]) -> Callable[[Any], bool]:
        def wrapper(value: Any = None) -> bool:
            try:
                fn()
                return True
            except Exception:  # noqa: BLE001
                log.debug("acción de ventana falló", exc_info=True)
                return False
        return wrapper

    actions["close"] = _safe(lambda: window.destroy())
    actions["minimize"] = _safe(lambda: window.minimize())
    actions["fullscreen"] = _safe(lambda: window.toggle_fullscreen())

    def _always_on_top(value: Any) -> bool:
        want = value is None or bool(value)
        try:
            window.on_top = want
        except Exception:  # noqa: BLE001
            log.debug("on_top no soportado por esta versión de pywebview", exc_info=True)
        return True

    actions["always_on_top"] = _always_on_top

    state: dict[str, Any] = {"actions": actions, "hwnd": 0}

    def _on_shown() -> None:
        state["hwnd"] = _window_hwnd(window, title)
        # Ventana maximizada por defecto y marco con los colores iniciales.
        # La UI vuelve a llamar set_frame_colors al cargar/cambiar el tema.
        frame.maximize_async()
        frame.apply_async(DEFAULT_BG, DEFAULT_TEXT)
        log.info("Ventana lista (hwnd=%s, dev=%s) +%.0f ms", state["hwnd"], dev, (time.monotonic() - _WINDOW_T0) * 1000.0)
        if on_shown:
            try:
                on_shown(state)
            except Exception:  # noqa: BLE001
                log.warning("callback on_shown falló", exc_info=True)

    try:
        window.events.shown += _on_shown
    except Exception:  # noqa: BLE001
        log.debug("no se pudo suscribir al evento shown", exc_info=True)

    storage = _prepare_webview_storage("admin", stable=True)

    log.info("Abriendo WebView2 (EdgeChromium)…")
    try:
        webview.start(
            gui="edgechromium",
            debug=bool(dev),
            private_mode=False,
            storage_path=storage,
        )
    except Exception as exc:  # noqa: BLE001 - se degrada a navegador en main.py
        log.error("No se pudo iniciar WebView2", exc_info=True)
        raise WindowUnavailable(
            f"No se pudo abrir la ventana WebView2: {exc}"
        ) from exc


def open_in_browser(url: str) -> None:
    """Modo de desarrollo / plan B: cualquier navegador sirve como UI."""
    log.info("Modo navegador: %s", url)
    webbrowser.open(url)





