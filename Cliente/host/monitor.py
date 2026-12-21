"""Cliente TCP del monitoreo remoto (puerto 10099 del administrador).

Reutiliza el framing real del proyecto (`remote_monitor/protocol.py`): un
`uint32` big-endian con el largo del paquete y, dentro, un byte de tipo
(`0x00` mensaje JSON, `0x01` frame JPEG). El protocolo se carga por ruta de
archivo a propósito: importar `remote_monitor.protocol` dispararía el
`__init__.py` del paquete viejo, que arrastra PySide6 — justo lo que este host
ya no usa. Si el archivo no está (por ejemplo, una PC cliente sin el repo
completo), se usa una réplica local del mismo framing.

El cliente mantiene su propio hilo supervisor: conecta, recibe y, si se cae,
reintenta con backoff 5 → 10 → 20 → 30 s (30 s como techo). En cada conexión
manda `HELLO` y luego un `HEARTBEAT` cada 10 s.
"""

from __future__ import annotations

import importlib.util
import json
import logging
import os
import socket
import struct
import sys
import threading
import time
from enum import Enum
from pathlib import Path
from typing import Any, Callable

__all__ = ["MonitorClient", "MsgType", "Protocol", "pack_message", "pack_frame", "parse_packet"]

_LOG = logging.getLogger("host.monitor")
_PROJECT_ROOT = Path(os.environ.get("RANCHGEEK_HOME") or Path(__file__).resolve().parents[2]).expanduser()
_MAX_PACKET_SIZE = 10 * 1024 * 1024


# ─────────────────────────────────────────────────────────────────────────────
# Framing: se reutiliza el protocolo real si está disponible; si no, se replica.
# ─────────────────────────────────────────────────────────────────────────────


def _load_remote_protocol() -> tuple[Any, Any] | None:
    """Carga `remote_monitor/protocol.py` por ruta, sin ejecutar su paquete."""
    path = _PROJECT_ROOT / "remote_monitor" / "protocol.py"
    if not path.is_file():
        return None
    try:
        spec = importlib.util.spec_from_file_location("_ranchgeek_remote_protocol", path)
        if spec is None or spec.loader is None:
            return None
        module = importlib.util.module_from_spec(spec)
        # Registrar el módulo antes de ejecutarlo: dataclasses y la resolución
        # de anotaciones esperan encontrar `cls.__module__` en sys.modules.
        sys.modules[spec.name] = module
        try:
            spec.loader.exec_module(module)
        except Exception:  # noqa: BLE001
            sys.modules.pop(spec.name, None)
            raise
        return module.MsgType, module.Protocol
    except Exception:  # noqa: BLE001 - si el archivo está roto, se usa la réplica
        _LOG.warning("No se pudo cargar remote_monitor/protocol.py; se usa framing local", exc_info=True)
        return None


class _LocalMsgType(str, Enum):
    """Réplica de `remote_monitor.protocol.MsgType` (solo los usados)."""

    HELLO = "HELLO"
    FRAME = "FRAME"
    START_VIEW = "START_VIEW"
    STOP_VIEW = "STOP_VIEW"
    START_CONTROL = "START_CONTROL"
    STOP_CONTROL = "STOP_CONTROL"
    STREAM_HEARTBEAT = "STREAM_HEARTBEAT"
    INPUT_MOUSE_MOVE = "INPUT_MOUSE_MOVE"
    INPUT_MOUSE_DOWN = "INPUT_MOUSE_DOWN"
    INPUT_MOUSE_UP = "INPUT_MOUSE_UP"
    INPUT_MOUSE_CLICK = "INPUT_MOUSE_CLICK"
    INPUT_MOUSE_SCROLL = "INPUT_MOUSE_SCROLL"
    INPUT_KEY_DOWN = "INPUT_KEY_DOWN"
    INPUT_KEY_UP = "INPUT_KEY_UP"
    HEARTBEAT = "HEARTBEAT"
    DISCONNECT = "DISCONNECT"
    INFO = "INFO"
    ERROR = "ERROR"
    LOCKSCREEN_REFRESH = "LOCKSCREEN_REFRESH"


class _LocalProtocol:
    """Réplica byte a byte del framing de `remote_monitor.protocol.Protocol`."""

    HEADER_SIZE = 8
    MAX_PACKET_SIZE = _MAX_PACKET_SIZE

    @staticmethod
    def pack_message(msg_type: "Enum", data: dict[str, Any]) -> bytes:
        payload = json.dumps(
            {"type": _type_value(msg_type), "data": data}, ensure_ascii=False
        ).encode("utf-8")
        packet = b"\x00" + payload
        return struct.pack(">I", len(packet)) + packet

    @staticmethod
    def pack_frame(
        frame_data: bytes, station_id: str, width: int, height: int, quality: int
    ) -> bytes:
        info = json.dumps(
            {
                "type": "FRAME",
                "station_id": station_id,
                "width": int(width),
                "height": int(height),
                "quality": int(quality),
            },
            ensure_ascii=False,
        ).encode("utf-8")
        packet = b"\x01" + struct.pack(">I", len(info)) + info + frame_data
        return struct.pack(">I", len(packet)) + packet

    @staticmethod
    def parse_packet(data: bytes) -> tuple[Any, Any] | None:
        if not data:
            return None
        packet_type = data[0]
        payload = data[1:]
        if packet_type == 0:
            try:
                message = json.loads(payload.decode("utf-8"))
                return _LocalMsgType(message["type"]), message.get("data", {})
            except (ValueError, KeyError, TypeError):
                return None
        if packet_type == 1:
            try:
                info_length = struct.unpack(">I", payload[:4])[0]
                info = json.loads(payload[4 : 4 + info_length].decode("utf-8"))
                return info, payload[4 + info_length :]
            except (ValueError, KeyError, TypeError, struct.error):
                return None
        return None


def _type_value(msg_type: Any) -> str:
    """Valor string de un MsgType (acepta Enum o str)."""
    return str(getattr(msg_type, "value", msg_type))


_remote = _load_remote_protocol()

if _remote is not None:
    MsgType, Protocol = _remote
else:  # pragma: no cover - depende del despliegue
    MsgType, Protocol = _LocalMsgType, _LocalProtocol


def pack_message(msg_type: Any, data: dict[str, Any]) -> bytes:
    """Serializa un mensaje JSON con el framing del proyecto."""
    return Protocol.pack_message(msg_type, data)


def pack_frame(frame_data: bytes, station_id: str, width: int, height: int, quality: int) -> bytes:
    """Serializa un frame JPEG con el framing del proyecto."""
    return Protocol.pack_frame(frame_data, station_id, width, height, quality)


def parse_packet(data: bytes) -> tuple[Any, Any] | None:
    """Parsea un paquete completo (sin el prefijo de largo)."""
    return Protocol.parse_packet(data)


# ─────────────────────────────────────────────────────────────────────────────
# Cliente
# ─────────────────────────────────────────────────────────────────────────────


class MonitorClient:
    """Conexión persistente y reconectante al servidor de monitoreo del admin.

    Callbacks (todos opcionales, se invocan desde el hilo del monitor y se
    protegen con try/except + log):
        on_message(type_name: str, data: dict)
        on_start_view(profile) / on_start_control(profile)
        on_stop()
        on_input(command: dict)          # formato de `InputExecutor.handle`
        on_connect() / on_disconnect()
    """

    BACKOFF_S = (5.0, 10.0, 20.0, 30.0)
    HEARTBEAT_S = 10.0
    CONNECT_TIMEOUT_S = 5.0
    RECV_TIMEOUT_S = 1.0

    def __init__(
        self,
        server_host: str = "127.0.0.1",
        port: int = 10099,
        station_id: str = "",
        on_message: Callable[[str, dict[str, Any]], None] | None = None,
        station_name: str = "",
        *,
        on_start_view: Callable[[dict[str, Any]], None] | None = None,
        on_start_control: Callable[[dict[str, Any]], None] | None = None,
        on_stop: Callable[[], None] | None = None,
        on_input: Callable[[dict[str, Any]], None] | None = None,
        on_connect: Callable[[], None] | None = None,
        on_disconnect: Callable[[], None] | None = None,
        logger: logging.Logger | None = None,
    ) -> None:
        self._server_host = str(server_host or "127.0.0.1")
        self._port = int(port or 10099)
        self._station_id = str(station_id or self._default_station_id())
        self._station_name = str(station_name or self._station_id)

        self._on_message = on_message
        self._on_start_view = on_start_view
        self._on_start_control = on_start_control
        self._on_stop = on_stop
        self._on_input = on_input
        self._on_connect = on_connect
        self._on_disconnect = on_disconnect
        self._log = logger or _LOG

        self._socket_lock = threading.Lock()
        self._send_lock = threading.RLock()
        self._socket: socket.socket | None = None
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._connected = False
        self._mode = "idle"
        self._profile: dict[str, Any] = {}
        self._stream_size: tuple[int, int] = (0, 0)
        self._last_heartbeat = 0.0

    # ── propiedades ────────────────────────────────────────────────────────

    @property
    def is_connected(self) -> bool:
        """True si el TCP está abierto contra el monitor."""
        return self._connected

    @property
    def mode(self) -> str:
        """'idle' | 'view' | 'control' según el último comando del admin."""
        return self._mode

    @property
    def profile(self) -> dict[str, Any]:
        """Perfil (fps/quality/max_width) del último START_VIEW/START_CONTROL."""
        return dict(self._profile)

    @property
    def is_running(self) -> bool:
        """True si el hilo supervisor está vivo."""
        thread = self._thread
        return thread is not None and thread.is_alive()

    # ── ciclo de vida ──────────────────────────────────────────────────────

    def start(self) -> None:
        """Arranca el supervisor de conexión (idempotente)."""
        if self.is_running:
            return
        self._stop.clear()
        self._thread = threading.Thread(
            target=self._supervisor_loop, name="MonitorClient", daemon=True
        )
        self._thread.start()
        self._log.info(
            "Monitor: conectando a %s:%s como %s",
            self._server_host,
            self._port,
            self._station_id,
        )

    def stop(self, timeout: float = 3.0) -> None:
        """Cierra la conexión y detiene el supervisor. Idempotente."""
        self._stop.set()
        self._close_socket()
        thread = self._thread
        self._thread = None
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=timeout)
            if thread.is_alive():
                self._log.warning("El hilo del monitor no terminó en %.1fs", timeout)
        self._log.info("Monitor: detenido")

    # ── envío ──────────────────────────────────────────────────────────────

    def send_message(self, msg_type: Any, data: dict[str, Any] | None = None) -> bool:
        """Envía un mensaje JSON al admin. False si no hay conexión."""
        try:
            payload = pack_message(msg_type, data or {})
        except Exception:  # noqa: BLE001
            self._log.error("No se pudo serializar el mensaje %s", _type_value(msg_type), exc_info=True)
            return False
        return self._send_bytes(payload)

    def send_frame(self, jpeg: bytes, width: int, height: int, quality: int) -> bool:
        """Envía un frame JPEG al admin (actualiza el tamaño del stream)."""
        if not jpeg:
            return False
        self._stream_size = (int(width), int(height))
        try:
            payload = pack_frame(jpeg, self._station_id, width, height, quality)
        except Exception:  # noqa: BLE001
            self._log.error("No se pudo serializar el frame del monitor", exc_info=True)
            return False
        return self._send_bytes(payload)

    def _send_bytes(self, payload: bytes) -> bool:
        """Escribe un paquete completo; protege la atomicidad del stream TCP."""
        with self._send_lock:
            sock = self._socket
            if sock is None:
                return False
            try:
                sock.sendall(payload)
                return True
            except OSError:
                self._log.info("No se pudo enviar al monitor; se cierra la conexión", exc_info=True)
                self._close_socket()
                return False

    # ── supervisor ─────────────────────────────────────────────────────────

    def _supervisor_loop(self) -> None:
        """Conecta, recibe y reintenta con backoff hasta que se llame stop()."""
        attempt = 0
        try:
            while not self._stop.is_set():
                if attempt > 0:
                    delay = self.BACKOFF_S[min(attempt - 1, len(self.BACKOFF_S) - 1)]
                    self._log.info("Monitor: reintento en %.0fs (intento %d)", delay, attempt)
                    if self._stop.wait(delay):
                        break
                if not self._connect_once():
                    attempt += 1
                    continue
                attempt = 0
                try:
                    self._receive_loop()
                except Exception:  # noqa: BLE001 - el hilo supervisor debe seguir vivo
                    self._log.warning("Monitor: error en el bucle de recepción", exc_info=True)
                finally:
                    self._close_socket()
                if self._stop.is_set():
                    break
                attempt = 1
        except Exception:  # noqa: BLE001
            self._log.exception("Monitor: el supervisor terminó por un error inesperado")
        finally:
            self._close_socket()
            self._log.debug("Monitor: hilo supervisor finalizado")

    def _connect_once(self) -> bool:
        """Intenta un connect; devuelve True si quedó conectado."""
        try:
            sock = socket.create_connection(
                (self._server_host, self._port), timeout=self.CONNECT_TIMEOUT_S
            )
        except OSError:
            self._log.warning(
                "Monitor: no se pudo conectar a %s:%s",
                self._server_host,
                self._port,
                exc_info=True,
            )
            return False
        try:
            sock.settimeout(self.RECV_TIMEOUT_S)
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            self._log.debug("No se pudo configurar el socket del monitor", exc_info=True)
        with self._socket_lock:
            self._socket = sock
            self._connected = True
        self._last_heartbeat = time.monotonic()
        self._log.info("Monitor: conectado a %s:%s", self._server_host, self._port)
        self.send_message(
            MsgType.HELLO,
            {
                "station_id": self._station_id,
                "station_name": self._station_name,
                "host": self._default_station_id(),
            },
        )
        self._fire("on_connect", self._on_connect)
        return True

    def _receive_loop(self) -> None:
        """Lee paquetes hasta que se corte la conexión o se pida stop."""
        buffer = b""
        while not self._stop.is_set():
            sock = self._socket
            if sock is None:
                break
            try:
                chunk = sock.recv(65536)
            except socket.timeout:
                chunk = None
            except OSError:
                self._log.info("Monitor: la conexión se cerró mientras se esperaba data")
                break
            if chunk is not None:
                if not chunk:
                    self._log.info("Monitor: el administrador cerró la conexión")
                    break
                buffer += chunk
                while len(buffer) >= 4:
                    length = struct.unpack(">I", buffer[:4])[0]
                    if length <= 0 or length > _MAX_PACKET_SIZE:
                        self._log.error(
                            "Monitor: paquete inválido (largo=%d); se reinicia la conexión", length
                        )
                        return
                    if len(buffer) < 4 + length:
                        break
                    packet = buffer[4 : 4 + length]
                    buffer = buffer[4 + length :]
                    self._dispatch(packet)
            now = time.monotonic()
            if now - self._last_heartbeat >= self.HEARTBEAT_S:
                self._last_heartbeat = now
                self.send_message(MsgType.HEARTBEAT, {"timestamp": time.time()})

    def _close_socket(self) -> None:
        """Cierra el socket actual y avisa una sola vez que se perdió la conexión."""
        was_connected = self._connected
        with self._socket_lock:
            sock = self._socket
            self._socket = None
            self._connected = False
        if sock is not None:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                self._log.debug("Monitor: shutdown del socket no aplicó", exc_info=True)
            try:
                sock.close()
            except OSError:
                self._log.debug("Monitor: cierre del socket no aplicó", exc_info=True)
        if self._mode != "idle":
            self._mode = "idle"
            self._profile = {}
            self._fire("on_stop", self._on_stop)
        if was_connected:
            self._fire("on_disconnect", self._on_disconnect)

    # ── despacho de mensajes ───────────────────────────────────────────────

    def _dispatch(self, packet: bytes) -> None:
        """Traduce un paquete del admin a callbacks de alto nivel."""
        parsed = parse_packet(packet)
        if not parsed:
            self._log.debug("Monitor: paquete no parseable (%d bytes)", len(packet))
            return
        msg_type, data = parsed
        if not isinstance(msg_type, MsgType):
            # Un frame entrante (dict) no aplica: el cliente es el que transmite.
            return
        if not isinstance(data, dict):
            data = {}
        type_name = _type_value(msg_type)
        self._fire("on_message", self._on_message, type_name, data)

        if type_name == "START_VIEW":
            self._profile = self._profile_from(data, default_fps=3, default_quality=42, default_width=854)
            self._mode = "view"
            self._log.info("Monitor: START_VIEW %s", self._profile)
            self._fire("on_start_view", self._on_start_view, self._profile)
        elif type_name == "START_CONTROL":
            self._profile = self._profile_from(data, default_fps=8, default_quality=55, default_width=1024)
            self._mode = "control"
            self._log.info("Monitor: START_CONTROL %s", self._profile)
            self._fire("on_start_control", self._on_start_control, self._profile)
        elif type_name in ("STOP_VIEW", "STOP_CONTROL"):
            self._mode = "idle"
            self._profile = {}
            self._log.info("Monitor: %s", type_name)
            self._fire("on_stop", self._on_stop)
        elif type_name.startswith("INPUT_"):
            command = self._input_command(type_name, data)
            if command is not None:
                self._fire("on_input", self._on_input, command)
        elif type_name == "DISCONNECT":
            self._log.info("Monitor: el administrador pidió desconectar")
            self._stop.set()
            self._close_socket()
        elif type_name in ("INFO", "ERROR"):
            self._log.info("Monitor: mensaje %s %s", type_name, data)
        else:
            self._log.debug("Monitor: mensaje no manejado %s", type_name)

    def _input_command(self, type_name: str, data: dict[str, Any]) -> dict[str, Any] | None:
        """Normaliza un INPUT_* del protocolo al formato de `InputExecutor.handle`."""
        width, height = self._stream_size
        command: dict[str, Any] = {"stream_width": width, "stream_height": height}
        mapping = {
            "INPUT_MOUSE_MOVE": "mouse_move",
            "INPUT_MOUSE_DOWN": "mouse_down",
            "INPUT_MOUSE_UP": "mouse_up",
            "INPUT_MOUSE_CLICK": "mouse_click",
            "INPUT_MOUSE_SCROLL": "scroll",
            "INPUT_KEY_DOWN": "key_down",
            "INPUT_KEY_UP": "key_up",
        }
        command_type = mapping.get(type_name)
        if command_type is None:
            return None
        command["type"] = command_type
        if type_name.startswith("INPUT_MOUSE"):
            command["x"] = data.get("x", 0)
            command["y"] = data.get("y", 0)
            if type_name in ("INPUT_MOUSE_DOWN", "INPUT_MOUSE_UP", "INPUT_MOUSE_CLICK"):
                command["button"] = data.get("button", "left")
            if type_name == "INPUT_MOUSE_CLICK":
                command["double"] = bool(data.get("double", False))
            if type_name == "INPUT_MOUSE_SCROLL":
                command["scroll_y"] = data.get("scroll_y", 0)
        else:
            command["key"] = data.get("key", "")
        return command

    @staticmethod
    def _profile_from(data: dict[str, Any], *, default_fps: float, default_quality: int, default_width: int) -> dict[str, Any]:
        """Normaliza el perfil de streaming que manda el admin."""
        try:
            fps = float(data.get("fps", default_fps))
        except (TypeError, ValueError):
            fps = default_fps
        try:
            quality = int(data.get("quality", default_quality))
        except (TypeError, ValueError):
            quality = default_quality
        try:
            max_width = int(data.get("max_width", default_width))
        except (TypeError, ValueError):
            max_width = default_width
        return {
            "fps": min(30.0, max(0.5, fps)),
            "quality": min(95, max(10, quality)),
            "max_width": min(3840, max(320, max_width)),
        }

    # ── utilidades ─────────────────────────────────────────────────────────

    @staticmethod
    def _default_station_id() -> str:
        """Identificador de respaldo cuando el host no configuró estación."""
        try:
            return socket.gethostname() or "PC"
        except OSError:
            return "PC"

    def _fire(self, name: str, callback: Callable[..., None] | None, *args: Any) -> None:
        """Invoca un callback del host sin dejar que su error tumbe el monitor."""
        if callback is None:
            return
        try:
            callback(*args)
        except Exception:  # noqa: BLE001
            self._log.error("Monitor: el callback %s falló", name, exc_info=True)


