"""RanchGeekBilling — launcher de escritorio y bandeja del sistema.

Un solo acceso levanta el servidor (oculto) y el administrador. Al cerrar la
ventana del administrador, el servidor sigue vivo en la bandeja; sólo se
detiene con "Detener servidor" o al elegir esa opción en "Salir".
"""

from __future__ import annotations

import argparse
import ctypes
import json
import logging
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path
from typing import Any, Callable, Optional

APP_NAME = "RanchGeekBilling"
APP_TITLE = "Ranch-Geek Billing"
ADMIN_EXE = "RanchGeekAdministrador.exe"
SERVER_EXE = "RanchGeekServidor.exe"
ADMIN_TITLE = "Ranch-Geek Billing - Administracion"
SERVER_URL = "http://127.0.0.1:8060"
HEALTH_URL = SERVER_URL + "/api/health"
PANEL_LOCK_NAME = "panel_web.json"
MUTEX_NAME = r"Local\RanchGeekBilling"
EVENT_SHOW = r"Local\RanchGeekBilling.Show"
EVENT_STOP_SERVER = r"Local\RanchGeekBilling.StopServer"
CREATE_NO_WINDOW = 0x08000000
MB_YESNOCANCEL = 0x00000003
MB_YESNO = 0x00000004
MB_ICONERROR = 0x00000010
MB_ICONQUESTION = 0x00000020
IDYES = 6
IDNO = 7
IDCANCEL = 2
SW_RESTORE = 9
EVENT_MODIFY_STATE = 0x0002
WAIT_OBJECT_0 = 0

log = logging.getLogger(APP_NAME)


def _base_dir() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    # installer/launcher/launcher.py -> raíz de la distribución
    return Path(__file__).resolve().parents[2]


def _resolve_data(args: argparse.Namespace) -> Path:
    value = str(args.data or os.environ.get("RANCHGEEK_HOME") or "").strip()
    return Path(value).expanduser().resolve() if value else _base_dir()


def _configure_logging(data_dir: Path) -> None:
    log_dir = data_dir / "logs"
    try:
        log_dir.mkdir(parents=True, exist_ok=True)
        handlers: list[logging.Handler] = [
            logging.FileHandler(log_dir / "launcher.log", encoding="utf-8")
        ]
        if sys.stderr is not None:
            handlers.append(logging.StreamHandler())
        logging.basicConfig(
            level=logging.INFO,
            format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
            handlers=handlers,
            force=True,
        )
    except Exception:  # noqa: BLE001
        logging.basicConfig(level=logging.INFO)


def _user32() -> Any:
    return ctypes.WinDLL("user32", use_last_error=True)


def _kernel32() -> Any:
    return ctypes.WinDLL("kernel32", use_last_error=True)


def _close_handle(handle: int) -> None:
    try:
        _kernel32().CloseHandle(ctypes.c_void_p(handle))
    except Exception:  # noqa: BLE001
        pass


def _create_mutex(name: str) -> tuple[int, bool]:
    """Devuelve (handle, ya_existía). El handle se conserva en el launcher."""
    kernel32 = _kernel32()
    kernel32.CreateMutexW.restype = ctypes.c_void_p
    kernel32.CreateMutexW.argtypes = (ctypes.c_void_p, ctypes.c_bool, ctypes.c_wchar_p)
    handle = kernel32.CreateMutexW(None, False, name)
    last = ctypes.get_last_error()
    if not handle:
        raise OSError(ctypes.FormatError(last))
    return int(handle), last == 183  # ERROR_ALREADY_EXISTS


def _create_event(name: str) -> int:
    kernel32 = _kernel32()
    kernel32.CreateEventW.restype = ctypes.c_void_p
    kernel32.CreateEventW.argtypes = (
        ctypes.c_void_p, ctypes.c_bool, ctypes.c_bool, ctypes.c_wchar_p,
    )
    handle = kernel32.CreateEventW(None, False, False, name)
    if not handle:
        raise OSError(ctypes.get_last_error())
    return int(handle)


def _open_and_set_event(name: str, attempts: int = 25) -> bool:
    kernel32 = _kernel32()
    kernel32.OpenEventW.restype = ctypes.c_void_p
    kernel32.OpenEventW.argtypes = (ctypes.c_uint, ctypes.c_bool, ctypes.c_wchar_p)
    kernel32.SetEvent.argtypes = (ctypes.c_void_p,)
    for _ in range(max(1, attempts)):
        handle = kernel32.OpenEventW(EVENT_MODIFY_STATE, False, name)
        if handle:
            try:
                kernel32.SetEvent(handle)
                return True
            finally:
                _close_handle(int(handle))
        time.sleep(0.1)
    return False


def _wait_event(handle: int, stop: threading.Event,
                 callback: Callable[[], None]) -> None:
    kernel32 = _kernel32()
    kernel32.WaitForSingleObject.argtypes = (ctypes.c_void_p, ctypes.c_uint)
    while not stop.is_set():
        result = kernel32.WaitForSingleObject(ctypes.c_void_p(handle), 500)
        if result == WAIT_OBJECT_0:
            try:
                callback()
            except Exception:  # noqa: BLE001
                log.exception("Error procesando comando del launcher")
    _close_handle(handle)


def _iter_windows() -> list[tuple[int, str]]:
    """Ventanas top-level visibles: (hwnd, título)."""
    user32 = _user32()
    user32.EnumWindows.restype = ctypes.c_bool
    user32.GetWindowThreadProcessId.argtypes = (
        ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong),
    )
    user32.GetWindowTextLengthW.argtypes = (ctypes.c_void_p,)
    user32.GetWindowTextW.argtypes = (
        ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int,
    )
    user32.IsWindowVisible.argtypes = (ctypes.c_void_p,)
    found: list[tuple[int, str]] = []
    enum_proc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

    def _callback(hwnd: int, _lparam: int) -> bool:
        if not user32.IsWindowVisible(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return True
        buffer = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buffer, length + 1)
        found.append((int(hwnd), buffer.value))
        return True

    user32.EnumWindows(enum_proc(_callback), None)
    return found


def _find_admin_hwnd() -> int:
    user32 = _user32()
    user32.FindWindowW.restype = ctypes.c_void_p
    user32.FindWindowW.argtypes = (ctypes.c_wchar_p, ctypes.c_wchar_p)
    exact = user32.FindWindowW(None, ADMIN_TITLE)
    if exact:
        return int(exact)
    for hwnd, title in _iter_windows():
        if title.startswith("Ranch-Geek Billing"):
            return hwnd
    return 0


def _bring_admin_front() -> bool:
    hwnd = _find_admin_hwnd()
    if not hwnd:
        return False
    user32 = _user32()
    user32.ShowWindow.argtypes = (ctypes.c_void_p, ctypes.c_int)
    user32.SetForegroundWindow.argtypes = (ctypes.c_void_p,)
    try:
        user32.ShowWindow(ctypes.c_void_p(hwnd), SW_RESTORE)
        user32.SetForegroundWindow(ctypes.c_void_p(hwnd))
        return True
    except Exception:  # noqa: BLE001
        log.debug("No se pudo traer el administrador al frente", exc_info=True)
        return False


def _message(text: str, title: str, flags: int) -> int:
    try:
        return int(_user32().MessageBoxW(None, text, title, flags))
    except Exception:  # noqa: BLE001
        log.error("%s: %s", title, text)
        return IDCANCEL


def _health_ok(timeout: float = 1.0) -> bool:
    try:
        with urllib.request.urlopen(HEALTH_URL, timeout=timeout) as response:
            return 200 <= int(response.status) < 300
    except Exception:  # noqa: BLE001
        return False


class Launcher:
    def __init__(self, base: Path, data_dir: Path, args: argparse.Namespace) -> None:
        self.base = base
        self.data_dir = data_dir
        self.args = args
        self.server_dir = base / "Servidor"
        self.admin_dir = base / "Administrador"
        self.server_exe = self.server_dir / SERVER_EXE
        self.admin_exe = self.admin_dir / ADMIN_EXE
        self.logs_dir = data_dir / "logs"
        self._lock = threading.RLock()
        self._admin_lock = threading.Lock()
        self._stop = threading.Event()
        self._server_starting = False
        self._server_proc: Optional[subprocess.Popen] = None
        self._admin_proc: Optional[subprocess.Popen] = None
        self._server_owned = False
        self._server_external = False
        self._event_handles: list[int] = []
        self._icon: Any = None
        self._mutex_handle = 0
        self._child_env = os.environ.copy()
        if args.data:
            self._child_env["RANCHGEEK_HOME"] = str(data_dir)
        self._t0 = time.monotonic()

    def _phase(self, text: str) -> None:
        log.info("[startup] %-34s +%.0f ms", text,
                 (time.monotonic() - self._t0) * 1000.0)

    # ── arranque ─────────────────────────────────────────────────────────
    def run(self, mutex_handle: int) -> None:
        self._mutex_handle = mutex_handle
        self._phase("launcher main")
        self._start_event_workers()
        self._create_icon()
        self._phase("tray ready; starting server")
        threading.Thread(target=self._bootstrap, name="startup", daemon=True).start()
        self._icon.run()

    def _bootstrap(self) -> None:
        """Arranca el servidor y abre el admin recién cuando está en línea.

        Antes se abría el admin primero y, si el servidor fallaba, el usuario
        veía una ventana sin backend. Ahora el orden es: servidor → health →
        administrador. Si falla, se muestra el error con la ruta del log.
        """
        with self._lock:
            self._server_starting = True
        self._refresh_menu()
        threading.Thread(target=self._server_worker, name="server-startup",
                         daemon=True).start()

    def _server_worker(self) -> None:
        try:
            if self._ensure_server():
                self._phase("server healthy")
                self.open_admin()
            else:
                self._show_server_error()
        finally:
            with self._lock:
                self._server_starting = False
            self._refresh_menu()

    def _set_tray_title(self, text: str) -> None:
        if self._icon is None:
            return
        try:
            self._icon.title = text
        except Exception:  # noqa: BLE001
            pass

    @staticmethod
    def _port_in_use(host: str = "127.0.0.1", port: int = 8060) -> bool:
        try:
            with socket.create_connection((host, port), timeout=0.35):
                return True
        except OSError:
            return False

    def _ensure_server(self) -> bool:
        self._phase("health check start")
        if _health_ok():
            self._server_external = True
            self._phase("server already healthy")
            log.info("Servidor ya estaba en línea; no lo inicia el launcher")
            return True
        if self._port_in_use():
            log.warning("Puerto 8060 ocupado sin /api/health: esperando servidor existente")
            self._set_tray_title(f"{APP_TITLE} — esperando servidor…")
            deadline = time.monotonic() + 15.0
            while time.monotonic() < deadline:
                if _health_ok():
                    self._server_external = True
                    self._phase("existing server healthy")
                    return True
                time.sleep(0.5)
            log.error("Puerto 8060 ocupado pero el servidor no responde")
            return False
        if not self.server_exe.is_file():
            log.error("No se encontró el servidor: %s", self.server_exe)
            return False
        log.info("Iniciando servidor: %s", self.server_exe)
        try:
            self.logs_dir.mkdir(parents=True, exist_ok=True)
            server_output = open(  # noqa: SIM115 - el hijo hereda el handle
                self.logs_dir / "servidor-launcher.log", "ab", buffering=0
            )
            try:
                self._server_proc = subprocess.Popen(
                    [str(self.server_exe)],
                    cwd=str(self.server_dir),
                    env=self._child_env,
                    stdin=subprocess.DEVNULL,
                    stdout=server_output,
                    stderr=subprocess.STDOUT,
                    creationflags=CREATE_NO_WINDOW,
                )
            finally:
                server_output.close()
            self._server_owned = True
        except Exception:  # noqa: BLE001
            log.exception("No se pudo lanzar el servidor")
            return False
        self._phase("server process spawned")
        started = time.monotonic()
        deadline = started + 40.0
        warned = False
        while time.monotonic() < deadline:
            elapsed = time.monotonic() - started
            if _health_ok():
                self._phase("server healthy")
                log.info("Servidor en línea (pid=%s)", self._server_proc.pid)
                self._set_tray_title(APP_TITLE)
                return True
            if self._server_proc.poll() is not None:
                log.error("El servidor terminó con código %s", self._server_proc.returncode)
                return False
            if elapsed >= 1.0:
                self._set_tray_title(
                    f"{APP_TITLE} — Iniciando servidor… {int(elapsed)} s")
            if elapsed >= 15.0 and not warned:
                warned = True
                log.warning("El servidor tarda más de 15 s; se sigue esperando")
                try:
                    self._icon.notify("El servidor está tardando más de 15 s. "
                                      "Podés ver los logs desde la bandeja.")
                except Exception:  # noqa: BLE001
                    pass
            time.sleep(0.5)
        log.warning("El servidor no respondió en 40s")
        return False

    def _show_server_error(self) -> None:
        server_log = self.server_dir / "logs" / "servidor.log"
        message = (
            "No se pudo iniciar el servidor de Ranch-Geek Billing.\n\n"
            f"Revisá el log:\n{server_log}\n\n"
            "Sí = Reintentar\nNo = Ver logs\nCancelar = seguir en la bandeja"
        )
        result = _message(message, APP_TITLE, MB_YESNOCANCEL | MB_ICONERROR)
        if result == IDYES:
            threading.Thread(target=self._retry_server, name="retry-server",
                             daemon=True).start()
        elif result == IDNO:
            self.open_logs()

    def _retry_server(self) -> None:
        with self._lock:
            if self._server_starting:
                return
            self._server_starting = True
        self._refresh_menu()
        try:
            if self._ensure_server():
                self.open_admin()
            else:
                self._show_server_error()
        finally:
            with self._lock:
                self._server_starting = False
            self._refresh_menu()

    # ── administrador ────────────────────────────────────────────────────
    def open_admin(self) -> bool:
        if _bring_admin_front():
            return True
        with self._admin_lock:
            if _bring_admin_front():
                return True
            if not self.admin_exe.is_file():
                _message(
                    f"No se encontró el administrador:\n{self.admin_exe}",
                    APP_TITLE, MB_ICONERROR,
                )
                return False
            try:
                log.info("Abriendo administrador: %s", self.admin_exe)
                self._admin_proc = subprocess.Popen(
                    [str(self.admin_exe)],
                    cwd=str(self.admin_dir),
                    env=self._child_env,
                )
                threading.Thread(target=self._watch_admin,
                                 args=(self._admin_proc,),
                                 name="admin-watch", daemon=True).start()
                return True
            except Exception:  # noqa: BLE001
                log.exception("No se pudo abrir el administrador")
                return False

    def _watch_admin(self, proc: subprocess.Popen) -> None:
        try:
            proc.wait()
            log.info("El administrador se cerró; el servidor sigue en la bandeja")
        except Exception:  # noqa: BLE001
            log.exception("Error esperando al administrador")

    # ── servidor ─────────────────────────────────────────────────────────
    def stop_server(self, *, confirm: bool) -> bool:
        with self._lock:
            proc = self._server_proc
            if not self._server_owned or proc is None or proc.poll() is not None:
                _message("El servidor no fue iniciado por este launcher.",
                         APP_TITLE, MB_ICONERROR)
                return False
            if confirm:
                result = _message(
                    "¿Detener el servidor?\n\n"
                    "El administrador y los clientes van a perder conexión.",
                    APP_TITLE, MB_YESNO | MB_ICONQUESTION,
                )
                if result != IDYES:
                    return False
            pid = proc.pid
            log.info("Deteniendo servidor (pid=%s)", pid)
            try:
                subprocess.run(
                    ["taskkill", "/PID", str(pid), "/T", "/F"],
                    capture_output=True, creationflags=CREATE_NO_WINDOW,
                )
                proc.wait(timeout=8)
            except Exception:  # noqa: BLE001
                log.exception("No se pudo detener el servidor")
                try:
                    proc.kill()
                except Exception:  # noqa: BLE001
                    pass
            self._server_proc = None
            self._server_owned = False
            self._server_external = False
            self._refresh_menu()
            return True

    # ── bandeja ──────────────────────────────────────────────────────────
    def _tray_image(self) -> Any:
        try:
            from PIL import Image, ImageDraw
        except ImportError:
            raise RuntimeError("Falta Pillow para el icono de bandeja")
        candidates = [
            self.base / "ranchgeek.ico",
            Path(__file__).resolve().parents[1] / "assets" / "ranchgeek.ico",
        ]
        for path in candidates:
            if path.is_file():
                return Image.open(path).convert("RGBA")
        image = Image.new("RGBA", (64, 64), (11, 13, 18, 255))
        draw = ImageDraw.Draw(image)
        draw.ellipse((8, 8, 56, 56), fill=(34, 197, 94, 255))
        draw.rectangle((18, 18, 46, 46), fill=(11, 13, 18, 255))
        return image

    def _create_icon(self) -> None:
        import pystray
        self._icon = pystray.Icon(
            APP_NAME,
            self._tray_image(),
            APP_TITLE,
            menu=pystray.Menu(*self._menu_items()),
        )

    def _menu_items(self) -> list[Any]:
        import pystray
        online = _health_ok(timeout=0.7)
        if online:
            status = "Servidor en línea"
        elif self._server_starting:
            status = "Iniciando servidor…"
        else:
            status = "Servidor detenido"
        items: list[Any] = [
            pystray.MenuItem("Abrir administrador", self._menu_open_admin,
                             default=True),
            pystray.MenuItem("Abrir panel web", self._menu_open_web,
                             enabled=not self._panel_web_blocked()),
            pystray.MenuItem("Bloquear panel web", self._menu_toggle_web,
                             checked=lambda _item: self._panel_web_blocked()),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem(status, None, enabled=False),
        ]
        if not online and not self._server_starting:
            items.append(pystray.MenuItem("Reintentar servidor",
                                          self._menu_retry_server))
        items.extend([
            pystray.MenuItem("Ver carpeta de datos", self._menu_open_data),
            pystray.MenuItem("Ver logs", self._menu_open_logs),
            pystray.Menu.SEPARATOR,
        ])
        proc = self._server_proc
        if self._server_owned and proc is not None and proc.poll() is None:
            items.append(pystray.MenuItem("Detener servidor",
                                          self._menu_stop_server))
        items.append(pystray.MenuItem("Salir", self._menu_quit))
        return items

    def _refresh_menu(self) -> None:
        if self._icon is None:
            return
        try:
            import pystray
            self._icon.menu = pystray.Menu(*self._menu_items())
            self._icon.update_menu()
        except Exception:  # noqa: BLE001
            log.debug("No se pudo actualizar el menú de bandeja", exc_info=True)

    def _menu_open_admin(self, _icon: Any = None, _item: Any = None) -> None:
        if _health_ok():
            self.open_admin()
        else:
            threading.Thread(target=self._retry_server, name="retry-server",
                             daemon=True).start()

    def _panel_lock_path(self) -> Path:
        base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
        if base:
            return Path(base) / APP_NAME / PANEL_LOCK_NAME
        return self.data_dir / PANEL_LOCK_NAME

    def _panel_web_blocked(self) -> bool:
        try:
            data = json.loads(self._panel_lock_path().read_text(encoding="utf-8"))
            return bool(data.get("blocked"))
        except (OSError, ValueError):
            return False

    def _set_panel_web_blocked(self, blocked: bool) -> None:
        path = self._panel_lock_path()
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(
                json.dumps({"blocked": bool(blocked)}, ensure_ascii=False),
                encoding="utf-8",
            )
        except OSError:
            log.exception("No se pudo guardar el bloqueo del panel web")
        if blocked:
            self._clear_admin_web_descriptors()

    def _admin_web_paths(self) -> list[Path]:
        candidates: list[Path] = []
        base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
        if base:
            candidates.append(Path(base) / APP_NAME / "admin_web.json")
        candidates.extend([
            self.admin_dir / "logs" / "admin_web.json",
            self.admin_dir / "admin_web.json",
            self.base / "admin_web.json",
        ])
        return candidates

    def _clear_admin_web_descriptors(self) -> None:
        for path in self._admin_web_paths():
            try:
                path.unlink()
            except FileNotFoundError:
                pass
            except OSError:
                log.debug("No se pudo borrar %s", path, exc_info=True)

    def _admin_web_url(self) -> str:
        if self._panel_web_blocked():
            return ""
        for path in self._admin_web_paths():
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            url = str(data.get("url") or "").strip()
            if not url:
                continue
            try:
                with urllib.request.urlopen(url, timeout=1.5) as response:
                    if 200 <= int(response.status) < 400:
                        return url
            except Exception:  # noqa: BLE001
                continue
        return ""

    def _menu_open_web(self, _icon: Any = None, _item: Any = None) -> None:
        if self._panel_web_blocked():
            _message(
                "El panel web está bloqueado.\n\n"
                "Para habilitarlo, hacé clic derecho en el icono de Ranch-Geek "
                "y desmarcá «Bloquear panel web».",
                APP_TITLE, MB_ICONERROR,
            )
            return
        threading.Thread(target=self._open_web_or_admin, name="open-web-panel",
                         daemon=True).start()

    def _menu_toggle_web(self, _icon: Any = None, _item: Any = None) -> None:
        blocked = self._panel_web_blocked()
        self._set_panel_web_blocked(not blocked)
        self._refresh_menu()

    def _open_web_or_admin(self) -> None:
        # Abrir el panel web del ADMIN (host con token), no http://…:8060,
        # que es el API del servidor y sólo devuelve JSON.
        url = self._admin_web_url()
        if url:
            webbrowser.open(url)
            return
        # Si el admin todavía no está abierto, abrirlo y esperar a que escriba
        # el descriptor; después abrir el navegador.
        self.open_admin()
        for _ in range(12):
            time.sleep(0.35)
            url = self._admin_web_url()
            if url:
                webbrowser.open(url)
                return

    def _menu_open_data(self, _icon: Any = None, _item: Any = None) -> None:
        self._open_folder(self.data_dir)

    def _menu_open_logs(self, _icon: Any = None, _item: Any = None) -> None:
        self.open_logs()

    def _menu_retry_server(self, _icon: Any = None, _item: Any = None) -> None:
        threading.Thread(target=self._retry_server, name="retry-server",
                         daemon=True).start()

    def _menu_stop_server(self, _icon: Any = None, _item: Any = None) -> None:
        # Nunca bloquear el hilo del menú de pystray con un MessageBox/taskkill:
        # hacerlo en un worker evita que "Detener servidor" y "Salir" se traben.
        threading.Thread(target=lambda: self.stop_server(confirm=True),
                         name="stop-server", daemon=True).start()

    def _menu_quit(self, _icon: Any = None, _item: Any = None) -> None:
        threading.Thread(target=self.quit, name="quit-launcher", daemon=True).start()

    def _open_folder(self, path: Path) -> None:
        try:
            path.mkdir(parents=True, exist_ok=True)
            os.startfile(str(path))  # type: ignore[attr-defined]
        except Exception:  # noqa: BLE001
            log.exception("No se pudo abrir %s", path)

    def open_logs(self) -> None:
        self._open_folder(self.logs_dir)

    def quit(self) -> None:
        proc = self._server_proc
        owned = self._server_owned and proc is not None and proc.poll() is None
        if owned:
            result = _message(
                "¿Detener también el servidor al salir?\n\n"
                "Sí = detener servidor y salir\n"
                "No = salir y dejar el servidor funcionando\n"
                "Cancelar = volver a la bandeja",
                APP_TITLE, MB_YESNOCANCEL | MB_ICONQUESTION,
            )
            if result == IDCANCEL:
                return
            if result == IDYES:
                self.stop_server(confirm=False)
        else:
            result = _message(
                "El servidor no fue iniciado por este launcher o ya está detenido.\n\n"
                "¿Salir de la bandeja?",
                APP_TITLE, MB_YESNO | MB_ICONQUESTION,
            )
            if result != IDYES:
                return
        self.shutdown()

    # ── eventos / cierre ─────────────────────────────────────────────────
    def _start_event_workers(self) -> None:
        for name, callback in (
            (EVENT_SHOW, self._on_show_event),
            (EVENT_STOP_SERVER, self._on_stop_server_event),
        ):
            handle = _create_event(name)
            self._event_handles.append(handle)
            threading.Thread(target=_wait_event,
                             args=(handle, self._stop, callback),
                             name=f"event-{name.rsplit('.', 1)[-1]}",
                             daemon=True).start()

    def _on_show_event(self) -> None:
        # Si el servidor se cayó, el clic en "Ranch-Geek" no debe abrir un admin
        # huérfano: primero se reintenta el backend.
        if _health_ok():
            self.open_admin()
        else:
            threading.Thread(target=self._retry_server, name="retry-server",
                             daemon=True).start()

    def _on_stop_server_event(self) -> None:
        self.stop_server(confirm=False)

    def shutdown(self) -> None:
        self._stop.set()
        if self._icon is not None:
            try:
                self._icon.stop()
            except Exception:  # noqa: BLE001
                pass
        if self._mutex_handle:
            _close_handle(self._mutex_handle)
            self._mutex_handle = 0
        log.info("Launcher finalizado")
        # Red de seguridad: en algunos equipos pystray no termina su loop y la
        # ventana de "Salir" queda colgada. El servidor ya se detuvo (si
        # correspondía); forzamos la salida del launcher, no de sus hijos.
        try:
            threading.Timer(2.0, lambda: os._exit(0)).start()
        except Exception:  # noqa: BLE001
            pass


def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog=APP_NAME, description=APP_TITLE)
    parser.add_argument("--data", default="",
                        help="carpeta de datos (también RANCHGEEK_HOME)")
    parser.add_argument("--stop-server", action="store_true",
                        help="pide al launcher activo que detenga el servidor")
    parser.add_argument("--show", action="store_true",
                        help="trae al frente el administrador del launcher activo")
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(argv)
    base = _base_dir()
    data_dir = _resolve_data(args)
    _configure_logging(data_dir)

    try:
        mutex_handle, already = _create_mutex(MUTEX_NAME)
    except Exception:  # noqa: BLE001
        log.exception("No se pudo crear el mutex de instancia única")
        return 1

    if already:
        _close_handle(mutex_handle)
        if args.stop_server:
            ok = _open_and_set_event(EVENT_STOP_SERVER)
            log.info("Comando detener servidor: %s", "enviado" if ok else "sin instancia")
            return 0 if ok else 2
        ok = _open_and_set_event(EVENT_SHOW)
        if not ok:
            _bring_admin_front()
        log.info("Ya hay una instancia; se pidió abrir el administrador")
        return 0

    launcher = Launcher(base, data_dir, args)
    try:
        launcher.run(mutex_handle)
    except Exception:  # noqa: BLE001
        log.exception("El launcher falló")
        return 1
    finally:
        launcher.shutdown()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
