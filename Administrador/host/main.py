"""Punto de entrada del administrador WebView2.

    python -m host.main                 # ventana WebView2, servidor real
    python -m host.main --dev           # desarrollo (DevTools, consola)
    python -m host.main --demo          # datos de ejemplo, sin servidor
    python -m host.main --browser       # abre el navegador del sistema
    python -m host.main --server 192.168.1.10
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import secrets
import sys
import threading
import time
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    __package__ = "host"

import uvicorn

from .server import HostRuntime, create_app
from .settings import LOG_DIR, ROOT, UI_DIR, load_settings, local_app_dir

log = logging.getLogger(__name__)
_START_AT = time.monotonic()


def _phase(text: str) -> None:
    log.info("[startup] %-34s +%.0f ms", text,
             (time.monotonic() - _START_AT) * 1000.0)


def _ensure_streams() -> None:
    """Sin consola (`.exe` windowed) stdout/stderr son None y uvicorn intenta
    configurar un handler a stderr: falla con "'NoneType' has no attribute
    'isatty'". Se redirigen a un archivo antes de configurar nada.
    """
    if sys.stdout is not None and sys.stderr is not None:
        return
    try:
        LOG_DIR.mkdir(parents=True, exist_ok=True)
        stream = open(LOG_DIR / "console.log", "a", encoding="utf-8", buffering=1)
    except Exception:  # noqa: BLE001
        import io

        stream = io.StringIO()
    if sys.stdout is None:
        sys.stdout = stream
    if sys.stderr is None:
        sys.stderr = stream


_ensure_streams()


def _configure_logging(dev: bool) -> None:
    try:
        from .log import configure_logging  # type: ignore
    except ImportError:
        logging.basicConfig(
            level=logging.DEBUG if dev else logging.INFO,
            format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")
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
    p = argparse.ArgumentParser(prog="admin_web", description="Administrador Ranch-Geek (WebView2)")
    p.add_argument("--dev", action="store_true", help="modo desarrollo con DevTools")
    p.add_argument("--demo", action="store_true", help="datos de ejemplo, sin servidor")
    p.add_argument("--browser", action="store_true", help="usar el navegador del sistema")
    p.add_argument("--server", default="", help="URL o IP del servidor (ej: 192.168.1.10)")
    p.add_argument("--host-port", type=int, default=0, help="puerto fijo del host local")
    return p.parse_args(argv)


def _wait_started(server: uvicorn.Server, timeout: float = 15.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if server.started:
            return True
        if server.should_exit:
            return False
        time.sleep(0.05)
    return False


def _port(server: uvicorn.Server) -> int:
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


def _panel_web_blocked() -> bool:
    """Lee el bloqueo que administra la bandeja del launcher."""
    try:
        data = json.loads((local_app_dir() / "panel_web.json").read_text(encoding="utf-8"))
        return bool(data.get("blocked"))
    except (OSError, ValueError):
        return False


def _remove_admin_web_descriptor() -> None:
    for candidate in (
        local_app_dir() / "admin_web.json",
        LOG_DIR / "admin_web.json",
        ROOT / "admin_web.json",
    ):
        try:
            candidate.unlink()
        except FileNotFoundError:
            pass
        except OSError:
            log.debug("No se pudo borrar el descriptor %s", candidate, exc_info=True)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    _configure_logging(args.dev or args.demo)
    _phase("admin main start")

    settings = load_settings({
        "dev": args.dev, "demo": args.demo, "browser": args.browser,
        "server": args.server, "host_port": args.host_port,
    })
    _phase("settings loaded")
    _exigir_interfaz()
    _phase("interface checked")

    single = None
    if not settings.demo:
        try:
            from .hardening import SingleInstance  # type: ignore
            single = SingleInstance("RanchGeekAdminWebView2")
            if not single.acquire():
                log.warning("Ya hay un administrador abierto; saliendo.")
                return 0
        except Exception:  # noqa: BLE001
            single = None

    from .settings import load_host_token  # noqa: PLC0415

    token = load_host_token()
    runtime = HostRuntime(settings, token)
    app = create_app(runtime)
    # log_config=None evita que uvicorn aplique su dictConfig (handler a
    # stderr) cuando el proceso corre sin consola.
    server = uvicorn.Server(uvicorn.Config(
        app, host=("0.0.0.0" if settings.lan else "127.0.0.1"), port=settings.host_port,
        log_level="warning" if not settings.dev else "info",
        access_log=False, lifespan="on",
        log_config=None if sys.stderr is None else uvicorn.config.LOGGING_CONFIG))
    thread = threading.Thread(target=server.run, name="local-server", daemon=True)
    thread.start()
    _phase("local uvicorn thread started")

    if not _wait_started(server):
        log.error("El servidor local no arrancó")
        if single:
            single.release()
        return 1
    _phase("local uvicorn ready")

    port = _port(server)
    if not port:
        log.error("No se pudo determinar el puerto local")
        server.should_exit = True
        if single:
            single.release()
        return 1

    url = f"http://127.0.0.1:{port}/?t={token}"
    modo = "demo" if settings.demo else ("dev" if settings.dev else "produccion")
    log.info("Administrador en %s (modo %s)", url, modo)
    _phase("window opening")

    # Descriptor para que el launcher pueda abrir el panel web real (con token)
    # desde la bandeja, en vez de abrir http://127.0.0.1:8060 (el API JSON).
    # Si el dueño bloqueó el panel web, no se deja ningún descriptor abierto.
    descriptor = None
    if _panel_web_blocked():
        _remove_admin_web_descriptor()
        log.info("Panel web bloqueado desde la bandeja; no se publica el descriptor")
    else:
        descriptor_data = json.dumps({
            "url": url,
            "port": port,
            "pid": os.getpid(),
            "started_at": time.time(),
        })
        for candidate in (
            local_app_dir() / "admin_web.json",
            LOG_DIR / "admin_web.json",
            ROOT / "admin_web.json",
        ):
            try:
                candidate.parent.mkdir(parents=True, exist_ok=True)
                candidate.write_text(descriptor_data, encoding="utf-8")
                descriptor = candidate
                break
            except OSError:
                continue
        if descriptor is None:
            log.warning("No se pudo escribir el descriptor del panel web del administrador")

    if settings.demo:
        print("", flush=True)
        print("=" * 68, flush=True)
        print("  ADMIN — MODO DEMO (datos de ejemplo, no toca la base real)", flush=True)
        print("=" * 68, flush=True)
        print(f"  Abrí: {url}", flush=True)
        print("  Login: cualquier usuario y contraseña (o directamente 'admin')", flush=True)
        print("  Cerrá esta ventana para terminar.", flush=True)
        print("", flush=True)

    exit_code = 0
    try:
        if settings.browser:
            from .window import open_in_browser
            open_in_browser(url)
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
        server.should_exit = True
        thread.join(timeout=5)
        if single:
            single.release()
        if descriptor is not None:
            try:
                current = json.loads(descriptor.read_text(encoding="utf-8"))
                if int(current.get("pid") or 0) == os.getpid():
                    descriptor.unlink(missing_ok=True)
            except (OSError, ValueError):
                pass
    return exit_code


def _run_window(runtime: HostRuntime, url: str, settings) -> None:
    from .window import WindowUnavailable, open_in_browser, open_window

    def on_shown(state: dict) -> None:
        try:
            runtime.window_actions.update(state.get("actions") or {})
        except Exception:  # noqa: BLE001
            pass

    try:
        open_window(url, dev=settings.dev, on_shown=on_shown)
    except WindowUnavailable as exc:
        log.error("%s", exc)
        if _panel_web_blocked():
            log.error("Panel web bloqueado; no se abre el navegador como respaldo")
            return
        log.warning("Se abre en el navegador del sistema.")
        open_in_browser(url)
        try:
            while True:
                time.sleep(0.5)
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
