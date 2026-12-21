"""Metadatos de juegos para el admin (modal "Agregar juego").

Fuentes soportadas por `POST /api/config/game-metadata/lookup`:

- **steam**: API pública de la tienda (sin API key):
  `appdetails?appids=<id>&l=spanish` y `storesearch/?term=<q>`; las portadas se
  arman con el CDN de Steam (`library_600x900.jpg`, `header.jpg`, `logo.png`).
- **rawg**: `api.rawg.io/api/games?search=<q>&key=<KEY>` con la key de config
  `game_metadata_rawg_key`.
- **steamgrid**: `steamgriddb.com/api/v2/search/autocomplete/<q>` con header
  `Authorization: Bearer <KEY>` y la key `game_metadata_steamgriddb_key`.

Errores de red/API se devuelven como `{"ok": false, "error": "..."}` (nunca 500).
Las respuestas exitosas se cachean en memoria 5 minutos por (source, query/appId).
"""

from __future__ import annotations

import asyncio
import copy
import time
from typing import Any, Optional
from urllib.parse import quote

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.database import get_db
from backend.models.models import SystemConfig

router = APIRouter(prefix="/config/game-metadata", tags=["Game Metadata"])

TIMEOUT_SECONDS = 6.0
CACHE_TTL_SECONDS = 300.0  # 5 minutos
_STEAM_CDN = "https://cdn.akamai.steamstatic.com/steam/apps"
_STEAM_DETAILS_URL = "https://store.steampowered.com/api/appdetails"
_STEAM_SEARCH_URL = "https://store.steampowered.com/api/storesearch/"
_RAWG_GAMES_URL = "https://api.rawg.io/api/games"
_STEAMGRID_SEARCH_URL = "https://www.steamgriddb.com/api/v2/search/autocomplete"

_VALID_SOURCES = {"steam", "rawg", "steamgrid"}

# cache: clave normalizada -> (monotonic_ts, payload)
_CACHE: dict[str, tuple[float, dict]] = {}


class GameMetadataRequest(BaseModel):
    query: Optional[str] = None
    appId: Optional[int | str] = None
    source: str


# ── Helpers ───────────────────────────────────────────────────────────────────


def _cache_get(key: str) -> Optional[dict]:
    entry = _CACHE.get(key)
    if not entry:
        return None
    created_at, payload = entry
    if time.monotonic() - created_at > CACHE_TTL_SECONDS:
        _CACHE.pop(key, None)
        return None
    return copy.deepcopy(payload)


def _cache_set(key: str, payload: dict) -> None:
    # Sólo se cachean respuestas exitosas (los errores se reintentan).
    if payload.get("ok"):
        _CACHE[key] = (time.monotonic(), copy.deepcopy(payload))


def _empty_result() -> dict:
    return {
        "title": "",
        "description": "",
        "developer": "",
        "publisher": "",
        "releaseDate": "",
        "genres": [],
        "coverUrl": "",
        "bannerUrl": "",
        "iconUrl": "",
        "appId": None,
    }


def _clean(value: Any, max_len: int = 1200) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    return text[:max_len] if text else ""


def _join_names(items: Any) -> str:
    if not isinstance(items, list):
        return ""
    names = []
    for item in items:
        if isinstance(item, dict):
            name = _clean(item.get("name"))
        else:
            name = _clean(item)
        if name:
            names.append(name)
    return ", ".join(names)


def _steam_cover(app_id: Any) -> str:
    return f"{_STEAM_CDN}/{app_id}/library_600x900.jpg" if app_id else ""


def _steam_banner(app_id: Any) -> str:
    return f"{_STEAM_CDN}/{app_id}/header.jpg" if app_id else ""


def _steam_icon(app_id: Any) -> str:
    return f"{_STEAM_CDN}/{app_id}/logo.png" if app_id else ""


async def _get_config_value(db: AsyncSession, key: str) -> str:
    result = await db.execute(select(SystemConfig).where(SystemConfig.key == key))
    row = result.scalar_one_or_none()
    return _clean(getattr(row, "value", ""), 4000)


async def _integration_key(db: AsyncSession, kind: str) -> str:
    """Key de config; si está vacía, usa la que guarda el panel del menú.

    El configurador original guarda `integrations.rawgKey` /
    `integrations.steamGridDbKey` dentro de `client_menu_json`; así esas
    claves funcionan sin duplicarlas en la configuración general.
    """
    valor = await _get_config_value(db, f"game_metadata_{kind}_key")
    if valor:
        return valor
    try:
        import json

        crudo = await _get_config_value(db, "client_menu_json")
        if not crudo:
            return ""
        datos = json.loads(crudo)
        ints = datos.get("integrations") if isinstance(datos, dict) else None
        if not isinstance(ints, dict):
            return ""
        if kind == "rawg":
            return str(ints.get("rawgKey") or "").strip()
        if kind == "steamgriddb":
            return str(ints.get("steamGridDbKey") or "").strip()
    except Exception:
        return ""
    return ""


async def _get_json(client: httpx.AsyncClient, url: str, **kwargs) -> Any:
    response = await client.get(url, **kwargs)
    if response.status_code >= 400:
        raise httpx.HTTPStatusError(
            f"HTTP {response.status_code}", request=response.request, response=response
        )
    return response.json()


# ── Fuente: Steam ─────────────────────────────────────────────────────────────


async def _lookup_steam(client: httpx.AsyncClient, query: str, app_id: Optional[str]) -> dict:
    # appId explícito o query numérica -> appdetails; si no, storesearch por nombre.
    resolved_id = app_id
    if not resolved_id and query.isdigit():
        resolved_id = query

    if resolved_id:
        payload = await _get_json(
            client,
            _STEAM_DETAILS_URL,
            params={"appids": str(resolved_id), "l": "spanish", "cc": "US"},
        )
        data = (payload or {}).get(str(resolved_id), {})
        if not data.get("success") or not isinstance(data.get("data"), dict):
            return {
                "ok": False,
                "source": "steam",
                "error": f"Steam no devolvió datos para el appId {resolved_id}",
            }
        details = data["data"]
        result = _empty_result()
        result.update(
            {
                "title": _clean(details.get("name"), 200),
                "description": _clean(
                    details.get("short_description") or details.get("detailed_description")
                ),
                "developer": _join_names(details.get("developers")),
                "publisher": _join_names(details.get("publishers")),
                "releaseDate": _clean(
                    (details.get("release_date") or {}).get("date"), 40
                ),
                "genres": [
                    _clean(g.get("description"), 60)
                    for g in (details.get("genres") or [])
                    if isinstance(g, dict) and g.get("description")
                ],
                "coverUrl": _steam_cover(resolved_id),
                "bannerUrl": _steam_banner(resolved_id),
                "iconUrl": _steam_icon(resolved_id),
                "appId": int(resolved_id) if str(resolved_id).isdigit() else resolved_id,
            }
        )
        return {"ok": True, "source": "steam", "results": [result]}

    if not query:
        return {"ok": False, "source": "steam", "error": "Falta 'query' o 'appId'"}

    payload = await _get_json(
        client,
        _STEAM_SEARCH_URL,
        params={"term": query, "l": "spanish", "cc": "US"},
    )
    items = (payload or {}).get("items") or []
    results = []
    for item in items[:10]:
        if not isinstance(item, dict):
            continue
        app = item.get("id")
        result = _empty_result()
        result.update(
            {
                "title": _clean(item.get("name"), 200),
                "coverUrl": _steam_cover(app) or _clean(item.get("tiny_image")),
                "bannerUrl": _steam_banner(app),
                "iconUrl": _clean(item.get("tiny_image")) or _steam_icon(app),
                "appId": app,
            }
        )
        results.append(result)
    return {"ok": True, "source": "steam", "results": results}


# ── Fuente: RAWG ──────────────────────────────────────────────────────────────


async def _lookup_rawg(
    client: httpx.AsyncClient, query: str, api_key: str
) -> dict:
    if not api_key:
        return {
            "ok": False,
            "source": "rawg",
            "error": "Falta la API key de RAWG (Configuración)",
        }
    if not query:
        return {"ok": False, "source": "rawg", "error": "Falta 'query' para buscar en RAWG"}

    payload = await _get_json(
        client,
        _RAWG_GAMES_URL,
        params={"search": query, "key": api_key, "page_size": 10},
    )
    items = (payload or {}).get("results") or []
    results = []
    for item in items[:10]:
        if not isinstance(item, dict):
            continue
        result = _empty_result()
        result.update(
            {
                "title": _clean(item.get("name"), 200),
                "description": _clean(item.get("description_raw") or item.get("description")),
                "releaseDate": _clean(item.get("released"), 40),
                "genres": [
                    _clean(g.get("name"), 60)
                    for g in (item.get("genres") or [])
                    if isinstance(g, dict) and g.get("name")
                ],
                "coverUrl": _clean(item.get("background_image")),
                "bannerUrl": _clean(item.get("background_image")),
                "appId": item.get("id"),
            }
        )
        developer = _join_names(item.get("developers"))
        publisher = _join_names(item.get("publishers"))
        if developer:
            result["developer"] = developer
        if publisher:
            result["publisher"] = publisher
        results.append(result)

    # El listado de RAWG no trae descripción/desarrolladores: se enriquece el
    # primer resultado con el detalle (si falla, se devuelve lo que ya hay).
    if results and results[0].get("appId"):
        try:
            detail = await _get_json(
                client,
                f"{_RAWG_GAMES_URL}/{results[0]['appId']}",
                params={"key": api_key},
            )
            if isinstance(detail, dict):
                results[0]["description"] = _clean(
                    detail.get("description_raw") or detail.get("description"),
                    results[0]["description"] or 1200,
                ) or results[0]["description"]
                results[0]["developer"] = _join_names(detail.get("developers")) or results[0]["developer"]
                results[0]["publisher"] = _join_names(detail.get("publishers")) or results[0]["publisher"]
                results[0]["coverUrl"] = _clean(detail.get("background_image")) or results[0]["coverUrl"]
                results[0]["bannerUrl"] = results[0]["coverUrl"] or results[0]["bannerUrl"]
        except Exception:
            pass

    return {"ok": True, "source": "rawg", "results": results}


# ── Fuente: SteamGridDB ───────────────────────────────────────────────────────


async def _lookup_steamgrid(
    client: httpx.AsyncClient, query: str, api_key: str
) -> dict:
    if not api_key:
        return {
            "ok": False,
            "source": "steamgrid",
            "error": "Falta la API key de SteamGridDB (Configuración)",
        }
    if not query:
        return {
            "ok": False,
            "source": "steamgrid",
            "error": "Falta 'query' para buscar en SteamGridDB",
        }

    payload = await _get_json(
        client,
        f"{_STEAMGRID_SEARCH_URL}/{quote(query)}",
        headers={"Authorization": f"Bearer {api_key}"},
    )
    items = (payload or {}).get("data") or []
    results = []
    for item in items[:10]:
        if not isinstance(item, dict):
            continue
        result = _empty_result()
        result.update(
            {
                "title": _clean(item.get("name"), 200),
                "appId": item.get("id"),
            }
        )
        results.append(result)
    return {"ok": True, "source": "steamgrid", "results": results}


# ── Endpoint ──────────────────────────────────────────────────────────────────


@router.post("/lookup")
async def lookup_game_metadata(
    payload: GameMetadataRequest,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Busca metadatos de un juego en Steam, RAWG o SteamGridDB."""
    source = _clean(payload.source, 20).lower()
    if source not in _VALID_SOURCES:
        raise HTTPException(
            status_code=400,
            detail="Fuente inválida. Valores permitidos: steam, rawg, steamgrid",
        )

    query = _clean(payload.query, 200)
    app_id = None
    if payload.appId is not None:
        app_id = _clean(payload.appId, 40)

    if not query and not app_id:
        return {
            "ok": False,
            "source": source,
            "error": "Se requiere 'query' o 'appId'",
        }

    cache_key = f"{source}:{app_id or ''}:{query.lower()}"
    cached = _cache_get(cache_key)
    if cached is not None:
        cached["cached"] = True
        return cached

    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS, follow_redirects=True) as client:
            if source == "steam":
                result = await _lookup_steam(client, query, app_id)
            elif source == "rawg":
                api_key = await _integration_key(db, "rawg")
                result = await _lookup_rawg(client, query, api_key)
            else:
                api_key = await _integration_key(db, "steamgriddb")
                result = await _lookup_steamgrid(client, app_id or query, api_key)
    except (httpx.TimeoutException, asyncio.TimeoutError):
        return {
            "ok": False,
            "source": source,
            "error": f"Tiempo de espera agotado consultando {source}",
        }
    except httpx.HTTPStatusError as exc:
        return {
            "ok": False,
            "source": source,
            "error": f"{source} respondió HTTP {exc.response.status_code}",
        }
    except Exception as exc:  # red/DNS/JSON inesperado: no romper el endpoint
        return {
            "ok": False,
            "source": source,
            "error": f"No se pudo consultar {source}: {_clean(exc, 200)}",
        }

    result["cached"] = False
    _cache_set(cache_key, result)
    return result
