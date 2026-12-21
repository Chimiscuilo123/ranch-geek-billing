"""Endurecimiento del host: instancia única, watchdog y autostart.

- `SingleInstance`: un named mutex de Win32 (`CreateMutexW`) garantiza una sola
  instancia por sesión. Reemplaza al `QLocalSocket` del cliente viejo — acá no
  hay Qt. Usa prefijo `Local\\` (por sesión de usuario); `Global\\` requeriría
  privilegios de servicio y no es lo que necesita una estación de cyber.
- `Watchdog`: hilo daemon que consulta un `is_alive_fn`; si el componente murió
  ejecuta `on_dead()` una sola vez y avisa. Sin busy-wait (`Event.wait`).
- `install_autostart` / `remove_autostart` / `is_autostart_installed`: la clave
  `HKCU\\...\\Run` es reversible y no requiere administrador. **Nada de esto se
  ejecuta solo**: solo cuando el host lo pide explícitamente.
"""

from __future__ import annotations

import logging
import os
import platform
import re
import tempfile
import threading
from pathlib import Path
from typing import Callable

__all__ = [
    "SingleInstance",
    "Watchdog",
    "install_autostart",
    "remove_autostart",
    "is_autostart_installed",
    "AUTOSTART_NAME",
]

_IS_WINDOWS = platform.system() == "Windows"
_LOG = logging.getLogger("host.hardening")

_AUTOSTART_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
AUTOSTART_NAME = "RanchGeekClienteWeb"
_ERROR_ALREADY_EXISTS = 183


# ─────────────────────────────────────────────────────────────────────────────
# Instancia única
# ─────────────────────────────────────────────────────────────────────────────


class SingleInstance:
    """Mutex de Win32 (o lockfile como fallback) para una sola instancia."""

    def __init__(self, name: str = "RanchGeekClienteWeb", *, scope: str = "local") -> None:
        """Args:
        name: nombre lógico del mutex/clave.
        scope: 'local' (por sesión de usuario, recomendado) o 'global'.
        """
        safe_name = re.sub(r"[^A-Za-z0-9_.-]+", "_", name or "app")
        prefix = "Local\\" if str(scope).lower() != "global" else "Global\\"
        self.name = prefix + safe_name
        self._lock = threading.Lock()
        self._handle: int | None = None
        self._lock_path: Path | None = None
        self._acquired = False
        self._already_running = False

    @property
    def already_running(self) -> bool:
        """True si `acquire()` encontró otra instancia con el mismo nombre."""
        return self._already_running

    def acquire(self) -> bool:
        """Intenta tomar la exclusividad. True si esta instancia puede arrancar."""
        with self._lock:
            if self._acquired:
                return True
            if _IS_WINDOWS:
                acquired = self._acquire_mutex()
            else:
                acquired = self._acquire_lockfile()
            self._acquired = acquired
            self._already_running = not acquired
            if acquired:
                _LOG.info("Instancia única adquirida: %s", self.name)
            else:
                _LOG.info("Ya hay otra instancia corriendo: %s", self.name)
            return acquired

    def release(self) -> None:
        """Libera el mutex/lockfile. Idempotente."""
        with self._lock:
            if _IS_WINDOWS:
                self._release_mutex()
            else:
                self._release_lockfile()
            self._acquired = False

    def __enter__(self) -> "SingleInstance":
        self.acquire()
        return self

    def __exit__(self, _exc_type, _exc, _tb) -> None:
        self.release()

    # ── Win32 ──────────────────────────────────────────────────────────────

    def _acquire_mutex(self) -> bool:
        """Crea el mutex; si ERROR_ALREADY_EXISTS, otra instancia ya está."""
        import ctypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CreateMutexW.argtypes = (ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p)
        kernel32.CreateMutexW.restype = ctypes.c_void_p
        kernel32.CloseHandle.argtypes = (ctypes.c_void_p,)
        kernel32.CloseHandle.restype = ctypes.c_int
        try:
            handle = kernel32.CreateMutexW(None, False, self.name)
            # GetLastError se debe leer inmediatamente después de CreateMutexW.
            error = ctypes.get_last_error()
        except OSError:
            _LOG.error("No se pudo crear el mutex %s", self.name, exc_info=True)
            return False
        if not handle:
            _LOG.error("CreateMutexW devolvió NULL para %s (error=%s)", self.name, error)
            return False
        if error == _ERROR_ALREADY_EXISTS:
            kernel32.CloseHandle(handle)
            return False
        self._handle = int(handle)
        return True

    def _release_mutex(self) -> None:
        """Cierra el mutex abierto por esta instancia."""
        handle = self._handle
        self._handle = None
        if handle is None:
            return
        try:
            import ctypes

            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel32.CloseHandle.argtypes = (ctypes.c_void_p,)
            kernel32.CloseHandle.restype = ctypes.c_int
            kernel32.CloseHandle(ctypes.c_void_p(handle))
        except OSError:
            _LOG.debug("No se pudo cerrar el mutex de instancia única", exc_info=True)

    # ── fallback no Windows (desarrollo) ───────────────────────────────────

    def _acquire_lockfile(self) -> bool:
        """Lockfile con O_EXCL; limpia el lock si el PID dueño ya no existe."""
        path = Path(tempfile.gettempdir()) / f"{self.name.replace(chr(92), '_')}.lock"
        for attempt in (0, 1):
            try:
                fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            except FileExistsError:
                if attempt == 0 and self._lockfile_is_stale(path):
                    try:
                        path.unlink()
                    except OSError:
                        _LOG.debug("No se pudo limpiar el lockfile viejo %s", path, exc_info=True)
                    continue
                return False
            except OSError:
                _LOG.error("No se pudo crear el lockfile %s", path, exc_info=True)
                return False
            try:
                os.write(fd, str(os.getpid()).encode("ascii"))
            finally:
                os.close(fd)
            self._lock_path = path
            return True
        return False

    @staticmethod
    def _lockfile_is_stale(path: Path) -> bool:
        """True si el lockfile apunta a un proceso que ya no corre."""
        try:
            pid = int(path.read_text(encoding="ascii").strip() or "0")
        except (OSError, ValueError):
            return True
        if pid <= 0:
            return True
        try:
            os.kill(pid, 0)
            return False
        except ProcessLookupError:
            return True
        except PermissionError:
            return False
        except OSError:
            return True

    def _release_lockfile(self) -> None:
        """Borra el lockfile de esta instancia."""
        path = self._lock_path
        self._lock_path = None
        if path is None:
            return
        try:
            path.unlink(missing_ok=True)
        except OSError:
            _LOG.debug("No se pudo borrar el lockfile %s", path, exc_info=True)


# ─────────────────────────────────────────────────────────────────────────────
# Watchdog
# ─────────────────────────────────────────────────────────────────────────────


class Watchdog:
    """Vigila un componente con un hilo daemon; dispara `on_dead` una vez."""

    def __init__(
        self,
        interval_s: float,
        is_alive_fn: Callable[[], bool],
        on_dead: Callable[[], None],
        *,
        name: str = "host-watchdog",
    ) -> None:
        self._interval = max(0.5, float(interval_s))
        self._is_alive = is_alive_fn
        self._on_dead = on_dead
        self._name = name
        self._log = logging.getLogger(f"host.watchdog.{name}")
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    @property
    def is_running(self) -> bool:
        """True si el hilo del watchdog está vivo."""
        thread = self._thread
        return thread is not None and thread.is_alive()

    def start(self) -> None:
        """Arranca el watchdog (idempotente)."""
        if self.is_running:
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name=f"Watchdog-{self._name}", daemon=True)
        self._thread.start()
        self._log.info("Watchdog iniciado (intervalo=%.1fs)", self._interval)

    def stop(self, timeout: float = 2.0) -> None:
        """Detiene el watchdog. Idempotente."""
        self._stop.set()
        thread = self._thread
        self._thread = None
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=timeout)
            if thread.is_alive():
                self._log.warning("El watchdog no terminó en %.1fs", timeout)

    def _loop(self) -> None:
        """Espera `interval_s` entre chequeos (Event.wait, sin busy-wait)."""
        while not self._stop.wait(self._interval):
            try:
                alive = bool(self._is_alive())
            except Exception:  # noqa: BLE001 - la función vigilada no debe matar al watchdog
                self._log.error("is_alive_fn lanzó una excepción", exc_info=True)
                alive = False
            if alive:
                continue
            self._log.error("Componente vigilado caído; se ejecuta on_dead()")
            try:
                self._on_dead()
            except Exception:  # noqa: BLE001
                self._log.error("on_dead lanzó una excepción", exc_info=True)
            # Se avisa una sola vez: reiniciar el host es decisión del llamador.
            return


# ─────────────────────────────────────────────────────────────────────────────
# Autostart (HKCU\...\Run)
# ─────────────────────────────────────────────────────────────────────────────


def _quote_command(command: str) -> str:
    """Entrecomilla el ejecutable si la ruta tiene espacios y no viene entre comillas."""
    command = command.strip()
    if not command:
        return command
    if command.startswith('"'):
        return command
    if " " in command:
        executable, separator, arguments = command.partition(" ")
        return f'"{executable}"{separator}{arguments}'
    return command


def install_autostart(exe_cmd: str, name: str = AUTOSTART_NAME) -> bool:
    """Registra `exe_cmd` en HKCU\\...\\Run. Devuelve True si quedó guardado."""
    if not _IS_WINDOWS:
        _LOG.warning("install_autostart solo aplica en Windows")
        return False
    command = _quote_command(exe_cmd)
    if not command:
        _LOG.error("install_autostart: comando vacío")
        return False
    try:
        import winreg

        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, _AUTOSTART_KEY) as key:
            winreg.SetValueEx(key, name, 0, winreg.REG_SZ, command)
        _LOG.info("Autostart instalado (%s): %s", name, command)
        return True
    except OSError:
        _LOG.error("No se pudo instalar el autostart %s", name, exc_info=True)
        return False


def remove_autostart(name: str = AUTOSTART_NAME) -> bool:
    """Borra la entrada de autostart. True si ya no está (o no había)."""
    if not _IS_WINDOWS:
        return False
    try:
        import winreg

        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER, _AUTOSTART_KEY, 0, winreg.KEY_SET_VALUE
        ) as key:
            winreg.DeleteValue(key, name)
        _LOG.info("Autostart quitado: %s", name)
        return True
    except FileNotFoundError:
        _LOG.info("Autostart no estaba instalado: %s", name)
        return True
    except OSError:
        _LOG.error("No se pudo quitar el autostart %s", name, exc_info=True)
        return False


def is_autostart_installed(name: str = AUTOSTART_NAME) -> bool:
    """True si la entrada de autostart existe en HKCU."""
    if not _IS_WINDOWS:
        return False
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, _AUTOSTART_KEY) as key:
            winreg.QueryValueEx(key, name)
            return True
    except FileNotFoundError:
        return False
    except OSError:
        _LOG.warning("No se pudo leer el autostart %s", name, exc_info=True)
        return False
