"""Anuncio UDP del servidor (descubrimiento instantáneo para los clientes).

El cliente manda un datagrama con la firma ``RANCHGEEK`` al puerto 34290
(difusión) y este servicio responde con la URL del servidor. Así el cliente
encuentra al servidor en milisegundos, sin recorrer la subred completa.
"""

from __future__ import annotations

import asyncio
import json
import logging
import socket

log = logging.getLogger("backend.services.beacon")

BEACON_PORT = 34290
BEACON_MAGIC = b"RANCHGEEK"

_transport: asyncio.DatagramTransport | None = None


def _lan_ip_for(peer_ip: str = "") -> str:
    """IP local que usan los clientes: la de la interfaz que llega al cliente."""
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            if peer_ip:
                sock.connect((peer_ip, 9))
            else:
                sock.connect(("8.8.8.8", 80))
            return sock.getsockname()[0]
        finally:
            sock.close()
    except OSError:
        return "127.0.0.1"


class _BeaconProtocol(asyncio.DatagramProtocol):
    def __init__(self, identity: str, http_port: int) -> None:
        self.identity = identity
        self.http_port = http_port
        self.transport: asyncio.DatagramTransport | None = None

    def connection_made(self, transport) -> None:  # type: ignore[override]
        self.transport = transport

    def datagram_received(self, data: bytes, addr) -> None:
        if not data.startswith(BEACON_MAGIC):
            return
        payload = {
            "type": "ranchgeek",
            "identity": self.identity,
            "port": self.http_port,
            "url": f"http://{_lan_ip_for(str(addr[0]))}:{self.http_port}",
        }
        if self.transport is not None:
            try:
                self.transport.sendto(json.dumps(payload).encode("utf-8"), addr)
            except OSError:  # el cliente se fue: no es un error
                pass


async def start_beacon(identity: str, http_port: int, port: int = BEACON_PORT) -> bool:
    """Arranca el responderdor UDP. Devuelve False si el puerto está ocupado."""
    global _transport
    loop = asyncio.get_running_loop()
    try:
        transport, _ = await loop.create_datagram_endpoint(
            lambda: _BeaconProtocol(identity, http_port),
            local_addr=("0.0.0.0", port),
            allow_broadcast=True,
            reuse_port=False,
        )
    except OSError as exc:
        log.warning("Beacon UDP no disponible en el puerto %s: %s", port, exc)
        return False
    _transport = transport  # type: ignore[assignment]
    log.info("Beacon UDP escuchando en 0.0.0.0:%s (identidad %s)", port, identity)
    return True


def stop_beacon() -> None:
    global _transport
    if _transport is not None:
        try:
            _transport.close()
        except Exception:  # noqa: BLE001
            pass
        _transport = None
