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

from .settings import ClientSettings, DEFAULT_SERVER_PORT, local_app_dir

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

BEACON_PORT = 34290
# El administrador puede cambiar el puerto (Configuración → Red): se prueban
# los habituales para no dejar al cliente sin descubrimiento.
BEACON_PORTS = (34290, 34291, 34292, 34293, 34294, 34295, 34285, 34286)
BEACON_MAGIC = b"RANCHGEEK"


def probe_beacon(timeout: float = 0.8) -> str:
    """Pregunta por UDP y elige el servidor de forma determinista.

    Puede haber más de un servidor en la red (una instalación repetida): se
    juntan todas las respuestas y se prefiere el que ya estaba configurado; si
    no, el de IP más baja (el servidor principal del local).
    """
    import json
    import socket as _socket

    targets = ["255.255.255.255"]
    try:
        for host in _local_hosts():
            parts = host.split(".")
            if len(parts) == 4:
                targets.append(".".join(parts[:3] + ["255"]))
    except Exception:  # noqa: BLE001
        pass
    found: dict[str, str] = {}
    sock = _socket.socket(_socket.AF_INET, _socket.SOCK_DGRAM)
    sock.setsockopt(_socket.SOL_SOCKET, _socket.SO_BROADCAST, 1)
    sock.settimeout(0.25)
    try:
        for target in dict.fromkeys(targets):
            for port in BEACON_PORTS:
                try:
                    sock.sendto(BEACON_MAGIC, (target, port))
                except OSError:
                    continue
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            try:
                data, addr = sock.recvfrom(2048)
            except _socket.timeout:
                continue
            except OSError:
                break
            try:
                info = json.loads(data.decode("utf-8", "replace"))
            except ValueError:
                continue
            url = str(info.get("url") or "").rstrip("/")
            if url.startswith("http"):
                found[str(addr[0])] = url
    finally:
        sock.close()

    if not found:
        return ""
    if len(found) > 1:
        log.warning("Varios servidores en la red: %s", ", ".join(sorted(found.values())))
    cached = load_cached_server()
    if cached:
        cached_host = cached.split("//")[-1].split(":")[0].split("/")[0]
        for ip, url in found.items():
            if ip == cached_host:
                log.info("Servidor descubierto por UDP (el ya configurado): %s", url)
                return url

    def sort_key(item: tuple[str, str]):
        octets = tuple(int(p) for p in item[0].split(".") if p.isdigit())
        return octets

    ip, url = sorted(found.items(), key=sort_key)[0]
    log.info("Servidor descubierto por UDP: %s (%s)", url, ip)
    return url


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


async def scan_for_server(settings: ClientSettings) -> str | None:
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

    def __init__(self, settings: ClientSettings) -> None:
        self.settings = settings
        self.current: str = settings.server_url or load_cached_server()
        self.reachable: bool = False
        self.source: str = "config" if settings.server_url else ("cache" if self.current else "none")
        # Un servidor configurado a mano (config/UI) no se reemplaza por el
        # resultado de un escaneo de la LAN.
        self.prefer_manual: bool = bool(settings.server_url)
        self.detected: list[dict[str, str]] = []
        if self.current:
            self._remember(self.current, self.source)
        self._task: asyncio.Task | None = None
        self._stopped = False
        self._listeners: list[Callable[[str], None]] = []

    # ── descubrimiento / servidores vistos ────────────────────────────────

    def _remember(self, url: str, source: str = "scan") -> None:
        """Recuerda un servidor visto (para `detected` de `/native/server`)."""
        clean = str(url or "").rstrip("/")
        if not clean:
            return
        for entry in self.detected:
            if entry.get("url") == clean:
                entry["source"] = source
                return
        self.detected.append({"url": clean, "source": source})
        del self.detected[:-10]

    def detected_servers(self) -> list[dict[str, str]]:
        """Servidores conocidos: actual + descubiertos (sin duplicados)."""
        result: list[dict[str, str]] = []
        for entry in self.detected:
            url = entry.get("url", "")
            if url and url != self.current:
                result.append(dict(entry))
        if self.current:
            result.insert(0, {"url": self.current, "source": self.source, "current": "true"})
        return result

    def set_manual(self, url: str, *, source: str = "manual") -> None:
        """Fija la URL manualmente (config del operador) y avisa al resto."""
        clean = str(url or "").rstrip("/")
        if not clean:
            return
        self.current = clean
        self.reachable = False
        self.source = source
        self.prefer_manual = True
        self._remember(clean, source)
        save_cached_server(clean, self.settings.effective_name)
        for fn in self._listeners:
            try:
                fn(clean)
            except Exception:  # noqa: BLE001 - un listener no debe tumbar el resolver
                log.debug("listener de resolver falló", exc_info=True)

    def on_change(self, fn: Callable[[str], None]) -> None:
        self._listeners.append(fn)

    def _set(self, url: str, source: str = "resolved") -> None:
        if url and url != self.current:
            self.current = url
            self.source = source
            self._remember(url, source)
            save_cached_server(url, self.settings.effective_name)
            for fn in self._listeners:
                try:
                    fn(url)
                except Exception:  # noqa: BLE001 - un listener no debe tumbar el resolver
                    log.debug("listener de resolver falló", exc_info=True)

    async def resolve_fast(self) -> str:
        """Primer intento rápido: anuncio UDP del servidor y, si no, lo cacheado."""
        try:
            url = await asyncio.to_thread(probe_beacon, 0.8)
            if url:
                async with httpx.AsyncClient() as client:
                    if await _probe(client, url, timeout=1.2):
                        self._set(url, "beacon")
                        self.reachable = True
                        return url
        except Exception:  # noqa: BLE001
            log.debug("Beacon UDP falló", exc_info=True)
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
                if self.prefer_manual:
                    # Servidor configurado a mano: se reintenta esa URL, pero si
                    # sigue caída (IP cambiada por DHCP) se busca en la LAN como
                    # respaldo automático.
                    self.reachable = False
                    self._manual_failures = getattr(self, "_manual_failures", 0) + 1
                    if self._manual_failures >= 2:
                        log.info("Servidor manual sin responder; buscando en la red…")
                        found = None
                        try:
                            found = await scan_for_server(self.settings)
                        except Exception:  # noqa: BLE001
                            found = None
                        if found:
                            log.info("Servidor encontrado automáticamente: %s", found)
                            self.prefer_manual = False
                            self._manual_failures = 0
                            self._set(found, "scan")
                            save_cached_server(found)
                            continue
                        self._manual_failures = 0
                    await asyncio.sleep(5.0)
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
                self._set(found, "scan")
                delay = 2.0
                await asyncio.sleep(1.0)
                continue
            self.reachable = False
            await asyncio.sleep(delay)
            delay = min(60.0, delay * 2)


# ─────────────────────────── registro de estación ─────────────────────────

async def station_exists(
    client: httpx.AsyncClient, base: str, station_id: int
) -> bool | None:
    """Comprueba si el `station_id` guardado todavía existe en el servidor.

    Returns:
        True si existe, False si el servidor responde 404 (base reiniciada o
        estación borrada) y None si no se pudo determinar (error de red/servidor).
    """
    try:
        integer_id = int(station_id)
    except (TypeError, ValueError):
        return False
    if integer_id <= 0:
        return False
    try:
        response = await client.get(f"{base}/api/stations/{integer_id}", timeout=5.0)
    except httpx.HTTPError:
        log.debug("No se pudo verificar la estación #%s", integer_id, exc_info=True)
        return None
    if response.status_code == 404:
        return False
    if response.status_code >= 400:
        return None
    return True


async def ensure_station(
    client: httpx.AsyncClient,
    base: str,
    settings: ClientSettings,
    *,
    name: str | None = None,
) -> dict | None:
    """Garantiza que esta PC exista como estación en el servidor.

    Si ya conocemos el id, lo verificamos; si no, hacemos checkin (que crea o
    actualiza la estación por nombre/MAC). Devuelve {id, name} o None.

    Args:
        name: nombre a registrar; por defecto `settings.effective_name`.
    """
    station_name = str(name or "").strip() or settings.effective_name
    payload = {
        "name": station_name,
        "mac": _mac(),
        "hostname": station_name,
    }
    try:
        # El backend declara el checkin con QUERY PARAMS (name, ip_address,
        # mac_address); mandarlo por JSON devolvía 422 y la estación nunca se
        # registraba. Se manda como params; el JSON queda como respaldo por si
        # el servidor es de una versión que lo acepta por body.
        params = {
            "name": station_name,
            "mac_address": payload["mac"],
        }
        r = await client.post(f"{base}/api/stations/checkin", params=params, timeout=6.0)
        if r.status_code == 422:
            r = await client.post(f"{base}/api/stations/checkin", json=payload, timeout=6.0)
        if r.status_code >= 400:
            return None
        data = r.json()
        sid = int(data.get("id") or data.get("station_id") or 0)
        if not sid:
            return None
        server_name = str(data.get("name") or station_name).strip() or station_name
        if sid != settings.station_id or server_name != settings.station_name:
            settings.station_id = sid
            settings.station_name = server_name
            from .settings import save_local
            save_local({"station_id": sid, "station_name": server_name})
        return {"id": sid, "name": server_name}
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
