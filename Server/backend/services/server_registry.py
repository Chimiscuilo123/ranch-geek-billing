"""Detección de servidores duplicados en la red local.

Si alguien instala el rol servidor en otra PC, los clientes pueden descubrir y
usar ese otro servidor (mismo anuncio UDP), y el administrador real deja de ver
las estaciones. Este servicio pregunta por UDP cada minuto y guarda qué otros
servidores respondieron, para avisarlo en el administrador.
"""

from __future__ import annotations

import asyncio
import json
import socket
from datetime import datetime, timezone

from backend.services.beacon import BEACON_MAGIC, BEACON_PORT
import logging

log = logging.getLogger("backend.services.server_registry")

_state: dict = {"checked_at": None, "self": "", "others": []}


def probe_others(timeout: float = 1.5) -> list[dict]:
    """Devuelve los servidores que responden además de este."""
    targets = {"255.255.255.255"}
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.connect(("8.8.8.8", 80))
            own_ip = sock.getsockname()[0]
        finally:
            sock.close()
        parts = own_ip.split(".")
        if len(parts) == 4:
            targets.add(".".join(parts[:3] + ["255"]))
    except OSError:
        pass

    found: dict[str, dict] = {}
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    sock.settimeout(0.3)
    try:
        for target in targets:
            try:
                sock.sendto(BEACON_MAGIC, (target, BEACON_PORT))
            except OSError:
                continue
        import time

        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                data, addr = sock.recvfrom(2048)
            except socket.timeout:
                continue
            except OSError:
                break
            try:
                info = json.loads(data.decode("utf-8", "replace"))
            except ValueError:
                continue
            url = str(info.get("url") or "").rstrip("/")
            if url:
                found[url] = {
                    "url": url,
                    "ip": addr[0],
                    "identity": info.get("identity") or "",
                }
    finally:
        sock.close()
    return list(found.values())


def _own_url() -> str:
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.connect(("8.8.8.8", 80))
            ip = sock.getsockname()[0]
        finally:
            sock.close()
        return f"http://{ip}:8060"
    except OSError:
        return ""


async def refresh(own_url: str | None = None, probe=None) -> dict:
    """Revisa la red y actualiza el estado en memoria.

    ``probe`` y ``own_url`` permiten probar la lógica sin depender de la red.
    """
    others = await asyncio.to_thread(probe or probe_others)
    own = own_url if own_url is not None else _own_url()
    # Se compara por URL: este servidor también responde a su propio anuncio.
    filtered = [item for item in others if item.get("url", "").rstrip("/") != own.rstrip("/")]
    _state.update(
        {
            "checked_at": datetime.now(timezone.utc).isoformat(),
            "self": own,
            "others": filtered,
        }
    )
    if filtered:
        log.warning(
            "Hay otro(s) servidor(es) en la red: %s",
            ", ".join(item["url"] for item in filtered),
        )
    return dict(_state)


def snapshot() -> dict:
    return dict(_state)


async def watch(interval_s: float = 60.0) -> None:
    """Bucle de vigilancia; nunca deja caer la tarea por un error puntual."""
    while True:
        try:
            await refresh()
        except Exception:  # noqa: BLE001 - el vigilante no debe morir
            log.debug("No se pudo revisar la red", exc_info=True)
        await asyncio.sleep(interval_s)
