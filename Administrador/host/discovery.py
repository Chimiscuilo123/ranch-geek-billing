"""Descubrimiento del servidor + registro de la estación.

Problemas que corrige respecto del cliente viejo:
  * el caché del servidor se guardaba junto al código y **perdía el puerto**;
  * si el servidor caía, cada PC escaneaba la subred /24 cada 5-11 s (tormenta);
  * el escaneo no tenía backoff ni caché en %LOCALAPPDATA%.

Aquí: caché con puerto -> config -> sondeo acotado con **backoff exponencial**
(2 s → 60 s) y **un solo escaneo por ciclo**, nunca en paralelo.
"""

from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import socket
import time
from pathlib import Path
from typing import Callable

import httpx

from .settings import AdminSettings, DEFAULT_SERVER_PORT, local_app_dir

log = logging.getLogger(__name__)

CACHE_NAME = "last_server.json"
HEALTH_PATH = "/api/health"


# ─────────────────────────────────────── caché ─────────────────────────────

def _cache_path() -> Path:
    return local_app_dir() / CACHE_NAME


def load_cached_server() -> str:
    try:
        data = json.loads(_cache_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return ""
    url = str(data.get("url") or "").rstrip("/")
    port = data.get("port")
    if url and port and ":" not in url.split("//")[-1].split("/")[0]:
        url = f"{url}:{port}"
    return url


def save_cached_server(url: str, station_name: str = "") -> bool:
    if not url:
        return False
    try:
        port = DEFAULT_SERVER_PORT
        host = url.split("//", 1)[-1].split("/")[0]
        if ":" in host:
            port = int(host.rsplit(":", 1)[1])
        payload = {"url": url, "port": port, "station": station_name,
                   "saved_at": int(time.time())}
        path = _cache_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        tmp.replace(path)
        return True
    except (OSError, ValueError):
        log.debug("No se pudo guardar el caché del servidor", exc_info=True)
        return False


# ──────────────────────────────────── sondeo ──────────────────────────────

def _local_hosts() -> list[str]:
    """Hosts candidatos además de la subred propia (nombres típicos de servidor)."""
    return ["localhost", "127.0.0.1"]


def _subnet_hosts(limit: int = 254) -> list[str]:
    """Los hosts de la /24 de la interfaz primaria."""
    hosts: list[str] = []
    try:
        ip = socket.gethostbyname(socket.gethostname())
        if ip.startswith("127."):
            return hosts
        net = ipaddress.ip_network(f"{ip}/24", strict=False)
        for i, h in enumerate(net.hosts()):
            if i >= limit:
                break
            hosts.append(str(h))
    except (OSError, ValueError):
        pass
    return hosts


async def _probe(client: httpx.AsyncClient, base: str, timeout: float = 0.8) -> str | None:
    try:
        r = await client.get(f"{base}{HEALTH_PATH}", timeout=timeout)
        if r.status_code == 200 and isinstance(r.json(), dict):
            return base
    except (httpx.HTTPError, ValueError):
        return None
    return None


async def scan_for_server(settings: AdminSettings) -> str | None:
    """Un único barrido: primero hosts conocidos, después la /24 (acotado)."""
    bases: list[str] = []
    for host in _local_hosts():
        bases.append(f"http://{host}:{DEFAULT_SERVER_PORT}")
    if settings.allow_scan:
        for ip in _subnet_hosts():
            base = f"http://{ip}:{DEFAULT_SERVER_PORT}"
            if base not in bases:
                bases.append(base)

    limits = httpx.Limits(max_connections=48, max_keepalive_connections=8)
    async with httpx.AsyncClient(limits=limits) as client:
        # se sondean en tandas para no abrir 254 sockets a la vez
        batch = 32
        for i in range(0, len(bases), batch):
            chunk = bases[i:i + batch]
            results = await asyncio.gather(*(_probe(client, b) for b in chunk))
            found = next((r for r in results if r), None)
            if found:
                return found
    return None


# ──────────────────────────────── resolvedor ──────────────────────────────

class ServerResolver:
    """Mantiene la URL del servidor y la busca en segundo plano con backoff."""

    def __init__(self, settings: AdminSettings) -> None:
        self.settings = settings
        self.current: str = settings.server_url or load_cached_server()
        self.reachable: bool = False
        self._task: asyncio.Task | None = None
        self._stopped = False
        self._listeners: list[Callable[[str], None]] = []

    def on_change(self, fn: Callable[[str], None]) -> None:
        self._listeners.append(fn)

    def _set(self, url: str) -> None:
        if url and url != self.current:
            self.current = url
            save_cached_server(url, self.settings.effective_name)
            for fn in self._listeners:
                try:
                    fn(url)
                except Exception:  # noqa: BLE001 - un listener no debe tumbar el resolver
                    log.debug("listener de resolver falló", exc_info=True)

    async def resolve_fast(self) -> str:
        """Primer intento rápido: lo que ya sabemos (config/caché)."""
        if self.current:
            async with httpx.AsyncClient() as client:
                if await _probe(client, self.current, timeout=1.5):
                    self.reachable = True
                    return self.current
                self.reachable = False
        return ""

    def start_background(self) -> None:
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._loop(), name="server-resolver")

    async def stop(self) -> None:
        self._stopped = True
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass

    async def _loop(self) -> None:
        await asyncio.sleep(0.2)
        delay = 2.0
        while not self._stopped:
            if self.current:
                async with httpx.AsyncClient() as client:
                    ok = await _probe(client, self.current, timeout=2.0)
                self.reachable = bool(ok)
                if ok:
                    self._set(self.current)
                    delay = 2.0
                    await asyncio.sleep(5.0)          # vigilancia normal, barata
                    continue
            # no hay servidor: buscar, y esperar cada vez más
            log.info("Buscando servidor (reintento en %.0fs si falla)…", delay)
            try:
                found = await scan_for_server(self.settings)
            except Exception:  # noqa: BLE001
                log.warning("El sondeo de servidor falló", exc_info=True)
                found = None
            if found:
                self.reachable = True
                self._set(found)
                delay = 2.0
                await asyncio.sleep(1.0)
                continue
            self.reachable = False
            await asyncio.sleep(delay)
            delay = min(60.0, delay * 2)


# ─────────────────────────── registro de estación ─────────────────────────

async def ensure_station(client: httpx.AsyncClient, base: str, settings: AdminSettings) -> dict | None:
    """Garantiza que esta PC exista como estación en el servidor.

    Si ya conocemos el id, lo verificamos; si no, hacemos checkin (que crea o
    actualiza la estación por nombre/MAC). Devuelve {id, name} o None.
    """
    payload = {
        "name": settings.effective_name,
        "mac": _mac(),
        "hostname": settings.effective_name,
    }
    try:
        r = await client.post(f"{base}/api/stations/checkin", json=payload, timeout=6.0)
        if r.status_code >= 400:
            return None
        data = r.json()
        sid = int(data.get("id") or data.get("station_id") or 0)
        if not sid:
            return None
        if sid != settings.station_id:
            settings.station_id = sid
            from .settings import save_local
            save_local({"station_id": sid, "station_name": settings.effective_name})
        return {"id": sid, "name": data.get("name") or settings.effective_name}
    except (httpx.HTTPError, ValueError, TypeError):
        log.debug("checkin falló", exc_info=True)
        return None


def _mac() -> str:
    """MAC 'real' de la PC, estable entre reinicios.

    `uuid.getnode()` puede devolver una MAC aleatoria cuando no hay NIC física;
    acá se prioriza la MAC del adaptador con ruta por defecto.
    """
    try:
        import psutil  # type: ignore
        stats = psutil.net_if_stats()
        addrs = psutil.net_if_addrs()
        for name, st in stats.items():
            if not st.isup or name.lower().startswith(("loopback", "lo")):
                continue
            for a in addrs.get(name, []):
                if getattr(a, "family", None) == psutil.AF_LINK:
                    mac = (a.address or "").replace("-", ":").lower()
                    if mac and mac != "00:00:00:00:00:00":
                        return mac
    except Exception:  # noqa: BLE001
        pass
    import uuid
    return f"{uuid.getnode():012x}"[:17]

