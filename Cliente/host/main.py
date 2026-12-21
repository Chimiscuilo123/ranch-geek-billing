"""Punto de entrada del cliente WebView2.

Arranque:
    1. argumentos + configuración propia (sin `.env` del servidor)
    2. instancia única (si ya corre, sale)
    3. servidor local en 127.0.0.1:<puerto libre> con token de sesión
    4. ventana WebView2 (o navegador en modo dev)
    5. al cerrar: se apaga todo (kiosco, captura, monitor, proxy)

Uso:
    python -m host.main                      # kiosco normal
    python -m host.main --dev                # desarrollo (DevTools, sin kiosco)
    python -m host.main --dev --browser      # UI en el navegador del sistema
    python -m host.main --server 192.168.1.10 --station PC-01
"""

from __future__ import annotations

import argparse
import os
import asyncio
import logging
import secrets
import subprocess
import sys
import threading
import time
from pathlib import Path

if __package__ in (None, ""):  # permite `python host/main.py`
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    __package__ = "host"

import uvicorn

from .server import HostRuntime, create_app
from .settings import LOG_DIR, UI_DIR, load_settings

log = logging.getLogger(__name__)


def _ensure_streams() -> None:
    """pythonw.exe no tiene stdout/stderr (son None) y cualquier `print()` rompe
    el proceso con AttributeError. Se redirigen a un archivo de log del cliente.
    """
    if sys.stdout is not None and sys.stderr is not None:
        return
    try:
        LOG_DIR.mkdir(parents=True, exist_ok=True)
        stream = open(LOG_DIR / "console.log", "a", encoding="utf-8", buffering=1)
    except Exception:  # noqa: BLE001 - sin consola no se puede avisar de otra forma
        import io

        stream = io.StringIO()
    if sys.stdout is None:
        sys.stdout = stream
    if sys.stderr is None:
        sys.stderr = stream


_ensure_streams()


def _configure_logging(dev: bool) -> None:
    """Configura el logging con el módulo del host, tolerando firmas distintas."""
    try:
        from .log import configure_logging  # type: ignore
    except ImportError:
        logging.basicConfig(
            level=logging.DEBUG if dev else logging.INFO,
            format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
        )
        return
    level = logging.DEBUG if dev else logging.INFO
    try:
        configure_logging(LOG_DIR, console=dev, level=level)
    except TypeError:
        try:
            configure_logging(LOG_DIR)
        except Exception:  # noqa: BLE001
            logging.basicConfig(level=level)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(prog="cliente_web", description="Cliente Ranch-Geek (WebView2)")
    p.add_argument("--dev", action="store_true", help="modo desarrollo: sin kiosco, con DevTools")
    p.add_argument("--demo", action="store_true",
                   help="modo PRUEBA: sin kiosco, sin registro, sin captura, con datos de ejemplo")
    p.add_argument("--browser", action="store_true", help="usar el navegador del sistema en vez de WebView2")
    p.add_argument("--server", default="", help="URL o IP del servidor (ej: 192.168.1.10)")
    p.add_argument("--station", dest="station_name", default="", help="nombre de la estación (ej: PC-01)")
    p.add_argument("--station-id", dest="station_id", type=int, default=None, help="id de estación ya registrado")
    p.add_argument("--no-kiosk", action="store_true", help="no activar el bloqueo de kiosco")
    p.add_argument("--host-port", type=int, default=0, help="puerto fijo del servidor local (0 = automático)")
    p.add_argument("--no-watchdog", action="store_true", help="no instalar el relanzador automático")
    p.add_argument("--watchdog", action="store_true",
                   help="modo vigilante: relanza el cliente si se cierra")
    return p.parse_args(argv)


def _ui_failed_marker() -> "Path":
    """Marca de fallo de UI para que el vigilante no entre en bucle."""
    from pathlib import Path as _Path

    return _Path(__file__).resolve().parents[1] / "logs" / "ui_failed.flag"


def _log_startup_hook() -> None:
    """Registra cómo está enganchado el arranque (Userinit) para diagnóstico."""
    try:
        import winreg

        path = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon"
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, path, 0,
                            winreg.KEY_READ | winreg.KEY_WOW64_64KEY) as key:
            value, _ = winreg.QueryValueEx(key, "Userinit")
        hooked = "RanchGeekCliente" in str(value)
        log.info("Arranque: Userinit=%s (cliente enganchado: %s)", value, "sí" if hooked else "no")
    except Exception:  # noqa: BLE001
        log.debug("No se pudo leer Userinit", exc_info=True)


def _has_visible_window(pid: int) -> bool:
    """True si el proceso tiene alguna ventana visible (aunque esté minimizada)."""
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.WinDLL("user32", use_last_error=True)
        found = False
        proc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

        def callback(hwnd: int, _lparam: int) -> bool:
            nonlocal found
            owner = wintypes.DWORD()
            user32.GetWindowThreadProcessId(wintypes.HWND(hwnd), ctypes.byref(owner))
            if owner.value == pid and user32.IsWindowVisible(wintypes.HWND(hwnd)):
                found = True
            return True

        user32.EnumWindows(proc(callback), 0)
        return found
    except Exception:  # noqa: BLE001
        # Si no se puede consultar, no se toca el cliente.
        return True


def _run_watchdog(argv: list[str] | None = None) -> int:
    """Proceso separado que relanza el cliente si alguien lo cierra.

    El cliente normal queda como hijo; si el hijo termina (cierre forzado,
    task manager, crash), el vigilante lo vuelve a abrir. Se usa desde el
    inicio automático para que el cliente no se pueda "saltar" cerrando la UI.
    """
    raw = list(sys.argv[1:] if argv is None else argv)
    child_args = [arg for arg in raw if arg != "--watchdog"]

    from .hardening import SingleInstance  # type: ignore

    guard = SingleInstance("RanchGeekClienteWatchdog")
    try:
        if not guard.acquire():
            log.info("El vigilante del cliente ya está activo")
            return 0
    except Exception:  # noqa: BLE001
        log.debug("No se pudo crear el mutex del vigilante", exc_info=True)
        guard = None

    frozen = bool(getattr(sys, "frozen", False))
    if frozen:
        command = [sys.executable] + child_args
        cwd = str(Path(sys.executable).resolve().parent)
    else:
        command = [sys.executable, "-m", "host.main"] + child_args
        cwd = str(Path(__file__).resolve().parents[1])

    def client_already_running() -> bool:
        """True si otra instancia normal del cliente ya tiene el mutex.

        Se consulta con OpenMutex: crear el mutex desde acá loguearía
        "ya hay otra instancia" en cada vuelta del vigilante.
        """
        try:
            import ctypes

            SYNCHRONIZE = 0x00100000
            handle = ctypes.windll.kernel32.OpenMutexW(
                SYNCHRONIZE, False, "Local\\RanchGeekClientWebView2"
            )
            if handle:
                ctypes.windll.kernel32.CloseHandle(handle)
                return True
            return False
        except Exception:  # noqa: BLE001
            return False

    log.info("Vigilante del cliente iniciado: %s", command)
    child: subprocess.Popen | None = None
    child_started = 0.0
    hidden_since = 0.0
    waited_logged = False
    delay = 2.0
    from .settings import local_app_dir

    update_lock = local_app_dir() / "update.lock"
    try:
        while True:
            if update_lock.exists():
                # Hay una actualización en curso: no relanzar el cliente viejo.
                # Si el candado quedó viejo (script interrumpido) se ignora para
                # no dejar la estación sin cliente.
                try:
                    age = time.time() - update_lock.stat().st_mtime
                except OSError:
                    age = 0.0
                if age < 600.0:
                    time.sleep(2.0)
                    continue
                log.warning(
                    "update.lock quedó viejo (%.0f min); se ignora y se relanza el cliente",
                    age / 60.0,
                )
            # Si la UI falló hace poco, no se relanza en bucle: se espera.
            try:
                marker = _ui_failed_marker()
                if marker.exists() and (time.time() - marker.stat().st_mtime) < 600.0:
                    if not waited_logged:
                        log.warning("La UI falló hace poco: el vigilante espera (revisar logs)")
                        waited_logged = True
                    time.sleep(30.0)
                    continue
            except Exception:  # noqa: BLE001
                pass
            if child is None or child.poll() is not None:
                if child is not None:
                    log.warning("El cliente terminó (código %s); relanzando", child.returncode)
                    time.sleep(delay)
                    delay = min(15.0, delay + 1.0)
                if client_already_running():
                    if not waited_logged:
                        log.info("Ya hay un cliente abierto; el vigilante espera")
                        waited_logged = True
                    time.sleep(15.0)
                    continue
                waited_logged = False
                try:
                    child = subprocess.Popen(
                        command,
                        cwd=cwd,
                        stdin=subprocess.DEVNULL,
                        close_fds=True,
                    )
                    child_started = time.monotonic()
                    hidden_since = 0.0
                    log.info("Cliente relanzado (pid=%s)", child.pid)
                except Exception:  # noqa: BLE001
                    log.exception("No se pudo relanzar el cliente")
            elif (time.monotonic() - child_started) > 8.0:
                # Proceso vivo pero sin ventana: se cerró la UI sin terminar el
                # proceso. Se relanza igual.
                if not _has_visible_window(child.pid):
                    if hidden_since <= 0:
                        hidden_since = time.monotonic()
                    elif (time.monotonic() - hidden_since) > 6.0:
                        log.warning("Cliente sin ventana visible; reiniciando")
                        try:
                            child.terminate()
                        except Exception:  # noqa: BLE001
                            pass
                        hidden_since = 0.0
                else:
                    hidden_since = 0.0
            time.sleep(2.0)
    except KeyboardInterrupt:
        log.info("Vigilante detenido")
    finally:
        if child is not None and child.poll() is None:
            try:
                child.terminate()
            except Exception:  # noqa: BLE001
                pass
        if guard:
            guard.release()
    return 0


def _wait_until_started(server: uvicorn.Server, timeout: float = 15.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if server.started:
            return True
        if server.should_exit:
            return False
        time.sleep(0.05)
    return False


def _server_port(server: uvicorn.Server) -> int:
    try:
        for srv in server.servers:
            for sock in srv.sockets:
                return int(sock.getsockname()[1])
    except Exception:  # noqa: BLE001
        pass
    return 0


def _exigir_interfaz() -> None:
    """Aborta con un aviso claro si el .exe se copió sin la carpeta ``ui``."""
    index = UI_DIR / "index.html"
    if index.is_file():
        return
    log.error("Interfaz ausente: no se encontró %s", index)
    mensaje = (
        "No se encontró la interfaz de la aplicación.\n\n"
        f"Falta la carpeta 'ui' (o su index.html) en:\n{UI_DIR}\n\n"
        "Copiá la carpeta COMPLETA del programa o volvé a ejecutar el instalador."
    )
    try:
        import ctypes

        ctypes.windll.user32.MessageBoxW(
            0, mensaje, "Ranch-Geek — Interfaz no encontrada", 0x10
        )
    except Exception:  # noqa: BLE001
        log.exception("No se pudo mostrar el aviso de interfaz ausente")
    raise SystemExit(1)


def _repair_broken_shell() -> None:
    """Si el Shell de Windows apunta a un archivo nuestro que ya no existe,
    lo devuelve a explorer.exe. Evita dejar la PC sin escritorio."""
    if os.name != "nt":
        return
    try:
        import winreg  # type: ignore

        key = winreg.OpenKey(
            winreg.HKEY_LOCAL_MACHINE,
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon",
            0,
            winreg.KEY_READ | winreg.KEY_WRITE,
        )
    except OSError:
        return
    try:
        try:
            value, _kind = winreg.QueryValueEx(key, "Shell")
        except FileNotFoundError:
            value = "explorer.exe"
        text = str(value or "")
        lowered = text.lower()
        if "ranchgeek" in lowered or "start_kiosk" in lowered:
            # Ruta referenciada (entre comillas o suelta).
            candidate = text
            for quote in ('"', "'"):
                parts = [p for p in text.split(quote) if p.strip()]
                if len(parts) >= 2:
                    candidate = parts[1]
                    break
            candidate = candidate.replace("cmd.exe /c", "").strip().strip('"')
            if not candidate or not os.path.exists(candidate):
                winreg.SetValueEx(key, "Shell", 0, winreg.REG_SZ, "explorer.exe")
                log.warning("Shell de Windows roto (%s): restaurado a explorer.exe", text)
    except OSError:
        log.debug("No se pudo revisar el Shell de Windows", exc_info=True)
    finally:
        try:
            key.Close()
        except OSError:
            pass


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    _configure_logging(args.dev)
    _repair_broken_shell()
    _log_startup_hook()
    if args.watchdog:
        return _run_watchdog(argv)

    settings = load_settings({
        "dev": args.dev,
        "demo": args.demo,
        "browser": args.browser,
        "server": args.server,
        "station_name": args.station_name,
        "station_id": args.station_id,
        "no_kiosk": args.no_kiosk,
        "host_port": args.host_port,
    })
    _exigir_interfaz()

    # ── instancia única (en demo se permite abrir varias para comparar) ──
    single = None
    if not settings.demo:
        try:
            from .hardening import SingleInstance  # type: ignore
            single = SingleInstance("RanchGeekClientWebView2")
            if not single.acquire():
                log.warning("Ya hay un cliente abierto en esta PC; saliendo.")
                return 0
        except Exception:  # noqa: BLE001
            log.debug("single instance no disponible", exc_info=True)
            single = None

    token = secrets.token_urlsafe(32)
    runtime = HostRuntime(settings, token)
    runtime.init_tray(UI_DIR / "favicon.ico")
    app = create_app(runtime)

    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=settings.host_port,
        log_level="warning" if not settings.dev else "info",
        access_log=False,
        lifespan="on",
        # Sin consola no hay stderr: uvicorn no debe aplicar su dictConfig.
        log_config=uvicorn.config.LOGGING_CONFIG if sys.stderr is not None else None,
    )
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, name="local-server", daemon=True)
    thread.start()

    if not _wait_until_started(server):
        log.error("El servidor local no arrancó")
        if single:
            single.release()
        return 1

    port = _server_port(server)
    if not port:
        log.error("No se pudo determinar el puerto local")
        server.should_exit = True
        if single:
            single.release()
        return 1

    url = f"http://127.0.0.1:{port}/?t={token}"
    try:
        from .settings import build_stamp, version

        log.info(
            "Ranch-Geek Cliente v%s build %s (estación %s)",
            version(),
            build_stamp(),
            settings.effective_name,
        )
    except Exception:  # noqa: BLE001 - la marca es informativa
        pass
    log.info("UI local en http://127.0.0.1:%s/ (estación %s, modo %s)",
             port, settings.effective_name,
             "demo" if settings.demo else ("dev" if settings.dev else "kiosco"))

    if settings.demo:
        print("", flush=True)
        print("=" * 66, flush=True)
        print("  MODO DEMO — no bloquea el teclado ni toca el registro", flush=True)
        print("=" * 66, flush=True)
        print(f"  Panel de sesión : {url}", flush=True)
        print(f"  Pantalla bloqueo: {url}&screen=lockscreen", flush=True)
        print(f"  Pausa           : {url}&screen=pause", flush=True)
        print("", flush=True)
        print("  Datos de ejemplo cargados. Cerrá esta ventana para terminar.", flush=True)
        print("", flush=True)

    exit_code = 0
    try:
        if settings.browser:
            from .window import open_in_browser
            open_in_browser(url)
            log.info("Modo navegador activo. Ctrl+C para salir.")
            while thread.is_alive():
                time.sleep(0.5)
        else:
            _run_window(runtime, url, settings)
    except KeyboardInterrupt:
        log.info("Cerrando por Ctrl+C")
    except Exception:  # noqa: BLE001
        log.exception("La ventana falló")
        exit_code = 1
    finally:
        runtime.stop_tray()
        server.should_exit = True
        thread.join(timeout=5)
        if single:
            single.release()
    return exit_code


def _run_window(runtime: HostRuntime, url: str, settings) -> None:
    """Abre WebView2 y conecta las acciones de ventana con el runtime."""
    from .window import WindowUnavailable, open_in_browser, open_window

    def on_shown(state: dict) -> None:
        runtime.window_actions.update(state.get("actions") or {})
        hwnd = int(state.get("hwnd") or 0)
        # kiosco: hook de teclado + always-on-top sobre la ventana real
        if not settings.dev and not settings.demo:
            kiosk = runtime.get_kiosk()
            if kiosk:
                attach = getattr(kiosk, "attach_window", None)
                if callable(attach):
                    try:
                        attach(hwnd or None)
                    except Exception:  # noqa: BLE001
                        log.debug("No se pudo adjuntar la ventana al kiosco", exc_info=True)
                if settings.kiosk.enabled:
                    enable = getattr(kiosk, "enable", None)
                    if callable(enable):
                        try:
                            try:
                                enable(hwnd or None)
                            except TypeError:
                                enable()
                            log.info("Kiosco activado")
                        except Exception:  # noqa: BLE001
                            log.warning("no se pudo activar el kiosco", exc_info=True)
        if not settings.dev and not settings.demo:
            # watchdog: si el proceso muere, se relanza solo al iniciar sesión
            try:
                from .hardening import install_autostart  # type: ignore
                if getattr(sys, "frozen", False):
                    cmd = f'"{sys.executable}" --watchdog'
                else:
                    cmd = f'"{sys.executable}" -m host.main --watchdog'
                try:
                    install_autostart(cmd)
                except TypeError:
                    install_autostart()
            except Exception:  # noqa: BLE001
                log.debug("autostart no disponible", exc_info=True)

    try:
        open_window(url, dev=settings.dev, on_shown=on_shown)
    except WindowUnavailable as exc:
        # La vista no se pudo crear (por ejemplo pythonnet/WebView2 roto tras
        # una actualización a medias). Se libera el kiosco y se escribe una
        # marca para que el vigilante no reintente en bucle: así la PC queda
        # usable con Windows normal en vez de una pantalla bloqueada.
        log.error("%s", exc)
        try:
            marker = _ui_failed_marker()
            marker.parent.mkdir(parents=True, exist_ok=True)
            marker.write_text(str(time.time()), encoding="utf-8")
        except Exception:  # noqa: BLE001
            pass
        try:
            kiosk = runtime.get_kiosk()
            if kiosk is not None:
                for name in ("disable", "close", "restore_window"):
                    fn = getattr(kiosk, name, None)
                    if callable(fn):
                        try:
                            fn()
                        except Exception:  # noqa: BLE001
                            pass
        except Exception:  # noqa: BLE001
            pass
        log.critical("Sin interfaz: se libera el kiosco y se sale del cliente")
        return


if __name__ == "__main__":
    raise SystemExit(main())
