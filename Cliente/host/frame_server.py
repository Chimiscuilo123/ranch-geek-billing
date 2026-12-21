"""Servidor mínimo de vista previa (HTTP) para el administrador.

Escucha en un puerto fijo del equipo cliente y devuelve el último frame JPEG
capturado por `ScreenCapture`. Solo atiende `/frame` (lectura), con timeout
corto y sin bloquear el resto del host: si no hay captura disponible responde
503 y la UI del administrador muestra "Sin vista previa".
"""

from __future__ import annotations

import logging
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

__all__ = ["start_frame_server"]

_LOG = logging.getLogger("host.frame_server")
DEFAULT_FRAME_PORT = 9987


class _FrameHandler(BaseHTTPRequestHandler):
    runtime: Any = None
    server_version = "RanchGeekFrame/1.0"

    def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A003
        _LOG.debug("frame %s", fmt % args)

    def do_GET(self) -> None:  # noqa: N802
        if self.path.split("?")[0] != "/frame":
            self.send_error(404, "not found")
            return
        runtime = self.runtime
        capture = runtime.get_capture() if runtime is not None else None
        if capture is None:
            self.send_error(503, "capture unavailable")
            return
        try:
            if not capture.is_running:
                capture.start()
            data = capture.grab_jpeg(max_age_s=3.0)
        except Exception:  # noqa: BLE001
            _LOG.debug("frame grab failed", exc_info=True)
            data = None
        if not data:
            self.send_error(503, "no frame")
            return
        try:
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Cache-Control", "no-store, max-age=0")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass


def start_frame_server(runtime: Any, port: int = DEFAULT_FRAME_PORT) -> threading.Thread | None:
    """Arranca el servidor de vista previa en un hilo daemon."""
    if not port or port <= 0:
        return None
    handler = type("FrameHandler", (_FrameHandler,), {"runtime": runtime})
    try:
        httpd = ThreadingHTTPServer(("0.0.0.0", int(port)), handler)
    except OSError:
        _LOG.warning("puerto de vista previa %s ocupado; se desactiva", port)
        return None
    thread = threading.Thread(target=httpd.serve_forever, name="frame-preview", daemon=True)
    thread.start()
    _LOG.info("Vista previa disponible en http://0.0.0.0:%s/frame", port)
    return thread
