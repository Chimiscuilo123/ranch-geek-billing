"""Proxy HTTP/WebSocket entre la UI local y el servidor real.

Punto clave de rendimiento: **un solo `httpx.AsyncClient` de larga vida** con
keep-alive, en lugar de crear un cliente (y un handshake TCP) por request como
hacía `shared/api_client.py` en el cliente viejo.
"""

from __future__ import annotations

import logging
from typing import Any

import httpx

from .discovery import ServerResolver

log = logging.getLogger(__name__)

CONNECT_TIMEOUT = 8.0
READ_TIMEOUT = 45.0
WRITE_TIMEOUT = 45.0
POOL_TIMEOUT = 8.0

# Cabeceras del upstream que no deben reenviarse al navegador
_DROP_RESPONSE_HEADERS = {
    "content-encoding", "content-length", "transfer-encoding", "connection",
    "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer",
    "upgrade",
}
# Cabeceras del navegador que no deben reenviarse al upstream
_DROP_REQUEST_HEADERS = {
    "host", "connection", "content-length", "accept-encoding", "origin", "referer",
    "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest", "x-host-token",
}


class UpstreamError(Exception):
    def __init__(self, status: int, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.detail = detail


class Upstream:
    """Cliente único hacia el servidor de facturación."""

    def __init__(self, resolver: ServerResolver) -> None:
        self.resolver = resolver
        self._client: httpx.AsyncClient | None = None

    @property
    def base(self) -> str:
        return self.resolver.current or ""

    @property
    def available(self) -> bool:
        return bool(self.base)

    async def start(self) -> None:
        if self._client is None:
            self._client = httpx.AsyncClient(
                timeout=httpx.Timeout(
                    connect=CONNECT_TIMEOUT,
                    read=READ_TIMEOUT,
                    write=WRITE_TIMEOUT,
                    pool=POOL_TIMEOUT,
                ),
                limits=httpx.Limits(max_connections=24, max_keepalive_connections=12,
                                    keepalive_expiry=30.0),
                follow_redirects=False,
                headers={"User-Agent": "RanchGeek-Client/2.0 (WebView2)"},
            )
            log.debug("Upstream iniciado")

    async def aclose(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    def _require(self) -> tuple[httpx.AsyncClient, str]:
        if self._client is None:
            raise UpstreamError(503, "El proxy no está iniciado")
        if not self.base:
            raise UpstreamError(503, "Sin conexión con el servidor")
        return self._client, self.base

    async def request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: Any = None,
        content: bytes | None = None,
        headers: dict[str, str] | None = None,
        retry: bool = True,
    ) -> httpx.Response:
        """Reenvía una petición. Los GET se reintentan una vez si hubo error de red."""
        client, base = self._require()
        url = f"{base}{path}"
        clean = {k: v for k, v in (headers or {}).items()
                 if k.lower() not in _DROP_REQUEST_HEADERS}

        attempt = 0
        while True:
            attempt += 1
            try:
                request_kwargs = {"params": params, "headers": clean}
                if content is not None:
                    request_kwargs["content"] = content
                else:
                    request_kwargs["json"] = json_body
                return await client.request(method, url, **request_kwargs)
            except (httpx.ConnectError, httpx.ConnectTimeout, httpx.ReadTimeout,
                    httpx.RemoteProtocolError, httpx.PoolTimeout) as exc:
                self.resolver.reachable = False
                if retry and method.upper() == "GET" and attempt < 3:
                    log.debug("Reintentando %s %s (%s)", method, path, exc)
                    continue
                raise UpstreamError(502, f"Servidor no disponible: {exc.__class__.__name__}") from exc
            except httpx.HTTPError as exc:
                raise UpstreamError(502, f"Error de red: {exc}") from exc

    async def json(self, method: str, path: str, **kwargs: Any) -> Any:
        resp = await self.request(method, path, **kwargs)
        if resp.status_code >= 400:
            raise UpstreamError(resp.status_code, resp.text[:400])
        try:
            return resp.json()
        except ValueError:
            return None

    async def stream(self, path: str) -> httpx.Response:
        """GET en streaming (imágenes, video de fondo). El llamador cierra la respuesta."""
        client, base = self._require()
        req = client.build_request("GET", f"{base}{path}")
        try:
            resp = await client.send(req, stream=True)
        except httpx.HTTPError as exc:
            raise UpstreamError(502, f"Servidor no disponible: {exc.__class__.__name__}") from exc
        if resp.status_code >= 400:
            await resp.aclose()
            raise UpstreamError(resp.status_code, "Recurso no encontrado")
        return resp

    def ws_url(self, station_id: int) -> str:
        if not self.base:
            raise UpstreamError(503, "Sin conexión con el servidor")
        base = self.base
        if base.startswith("https://"):
            ws = "wss://" + base[len("https://"):]
        else:
            ws = "ws://" + base[len("http://"):] if base.startswith("http://") else "ws://" + base
        return f"{ws}/ws/client/{int(station_id)}"
