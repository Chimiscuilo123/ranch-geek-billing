"""Simulación local de la API para el MODO DEMO del cliente.

En `--demo` no hay servidor de facturación. Antes de este módulo el host seguía
mandando `/api/*` al proxy, así que el lockscreen no podía validar nada. Acá se
responden localmente los endpoints necesarios para probar los **tres modos de
acceso** (cliente por PIN, administrador y invitado) y un `GET /api/config/`
mínimo con `lockscreen_login_json` habilitando los tres.

Reglas:
- Sólo se usa cuando `settings.demo` es `True`; en dev/prod el proxy queda
  exactamente igual (el interceptor vive en `api_proxy` y no se invoca).
- Los datos son ficticios y locales: no se inventan clientes del backend.
- Cada sesión iniciada actualiza el journal de demo (`demo_session.json`, el
  mismo que usa `HostRuntime._seed_demo_session`) para que el panel la muestre.
"""

from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from datetime import datetime, timezone
from typing import Any
from urllib.parse import parse_qs

__all__ = ["handle_demo_api", "parse_request_body", "DEMO_CONFIG_PREFIXES"]

_LOG = logging.getLogger("host.demo_api")

DEMO_CLIENT_ID = 10099
DEMO_ADMIN_ID = 1
DEMO_GUEST_ID = 0
DEMO_RATE_PER_HOUR = 150.0
DEMO_GUEST_MINUTES = 30

# Rutas GET que en demo deben responder 200 vacío aunque el proxy falle.
DEMO_CONFIG_PREFIXES = ("config", "logs")

_STATIONS_RE = re.compile(
    r"^stations/(?P<station_id>\d+)/(?P<action>start|start-client|start-admin)$"
)
_LOGIN_MODES = {
    "client": True,
    "admin": True,
    "guest": True,
    "guest_minutes": DEMO_GUEST_MINUTES,
    "client_title": "Ingresá con tu cuenta",
    "admin_title": "Acceso de administrador",
    "guest_title": "Acceso de invitado",
    "client_hint": "Usuario y contraseña de tu cuenta",
    "admin_hint": "Usuario y contraseña del personal",
    "show_pinpad": False,
}

# Usuarios del login demo con usuario+contraseña (el PIN queda como respaldo).
_DEMO_CLIENT_USERS = frozenset({"cliente", "cliente_demo", "demo"})
_DEMO_STAFF_USERS: dict[str, dict[str, Any]] = {
    "admin": {
        "id": DEMO_ADMIN_ID,
        "username": "admin",
        "full_name": "Administrador Demo",
        "role": "admin",
        "is_active": True,
        "is_master": True,
    },
    "diego": {
        "id": 2,
        "username": "diego",
        "full_name": "Diego",
        "role": "admin",
        "is_active": True,
        "is_master": True,
    },
}

_STATION_PRESETS = [
    {"minutes": 15, "label": "15 min"},
    {"minutes": 30, "label": "30 min"},
    {"minutes": 60, "label": "1 hora"},
    {"minutes": 120, "label": "2 horas"},
]


def _demo_data(name: str, default: Any) -> Any:
    """Lee un JSON de apoyo del modo demo (juegos y menú completos)."""
    try:
        return json.loads((Path(__file__).with_name(name)).read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 - si falta el archivo, demo mínimo
        return default


# Catálogo y configuración del menú de juegos del demo (mismo que el admin demo).
DEMO_GAMES: list[dict[str, Any]] = _demo_data("demo_games.json", [])
DEMO_MENU: dict[str, Any] = _demo_data("demo_menu.json", {})

# Cobro por bloques con tolerancia: para que el tarifador del demo lo muestre.
DEMO_TOLERANCE_MINUTES = 4
DEMO_BLOCK_MINUTES = 30

_DEMO_CONFIG: dict[str, str] = {
    "business_name": "Ranch-Geek Demo",
    "currency": "MXN",
    "currency_symbol": "$",
    "default_rate_per_hour": "150",
    "client_start_screen": "dashboard",
    "client_dashboard_compact": "false",
    # La demo arranca en reposo para poder probar el clic + login.
    "client_idle_screen": "true",
    "client_idle_timeout_seconds": "45",
    "client_idle_bg_type": "image",
    "client_idle_bg_url": "/menu/media/wallpapers/steam-hero-1091500.jpg",
    "client_login_bg_type": "image",
    "client_login_bg_url": "/menu/media/wallpapers/steam-hero-1172470.jpg",
    "round_to_minutes": "1",
    "minimum_minutes": "0",
    "minimum_charge": "0",
    "lockscreen_title": "Bienvenido a Ranch-Geek",
    "lockscreen_welcome": "Modo demo: probá el acceso de cliente, administrador e invitado.",
    "lockscreen_footer": "Demo local — no hace falta servidor",
    "lockscreen_login_json": json.dumps(_LOGIN_MODES, ensure_ascii=False),
    "station_presets_json": json.dumps(_STATION_PRESETS, ensure_ascii=False),
    "client_games_json": json.dumps(DEMO_GAMES, ensure_ascii=False),
    "client_menu_json": json.dumps(DEMO_MENU, ensure_ascii=False),
    # Cafetería demo: la misma foto/forma que vende el servidor real.
    "sales_products_json": json.dumps([{
        "id": 4,
        "barcode": "02",
        "description": "Maruchan",
        "sale_mode": "Por unidad/pza",
        "cost": 18.0,
        "sale_price": 21.6,
        "wholesale_price": 19.5,
        "category": "Snacks",
        "inventory_enabled": False,
        "allow_points": True,
        "points_cost": 5000,
        "stock": 5.0,
        "minimum": 2.0,
        "icon_key": "general",
        "image_path": "products/producto_maruchan.webp",
    }], ensure_ascii=False),
    "tolerance_minutes": str(DEMO_TOLERANCE_MINUTES),
    "billing_block_minutes": str(DEMO_BLOCK_MINUTES),
    "demo": "true",
}


def demo_config() -> dict[str, str]:
    """Copia del config mínimo que se sirve en `GET /api/config/` en demo."""
    return dict(_DEMO_CONFIG)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _body_dict(body: Any) -> dict[str, Any]:
    """Normaliza el cuerpo de la request a dict (tolerante a None)."""
    return body if isinstance(body, dict) else {}


def _body_int(body: dict[str, Any], key: str, default: int) -> int:
    try:
        value = int(body.get(key, default))
    except (TypeError, ValueError):
        return default
    return max(1, min(24 * 60, value))


def _query_int(query: dict[str, Any], key: str) -> int | None:
    raw = (query or {}).get(key)
    try:
        return int(str(raw))
    except (TypeError, ValueError):
        return None


def demo_client(client_id: int = DEMO_CLIENT_ID) -> dict[str, Any]:
    """Cliente ficticio que devuelve `/api/clients/login` (sin PIN)."""
    return {
        "id": client_id,
        "username": "cliente_demo",
        "full_name": "Cliente Demo",
        "email": "demo@ranchgeek.local",
        "balance": 120.0,
        "points": 50,
        "tier": "bronze",
        "is_active": True,
        "has_password": True,
    }



def _session_payload(
    runtime: Any,
    *,
    station_id: int,
    client_name: str,
    client_id: int | None,
    rate_per_hour: float,
    minutes: int | None,
    mode: str,
) -> dict[str, Any]:
    """Arma la respuesta de las tres variantes de `start`."""
    station = getattr(runtime, "station", None) or {}
    started_at = _now_iso()
    session_id = 9000 + int(station_id)
    payload: dict[str, Any] = {
        "ok": True,
        "id": session_id,
        "session_id": session_id,
        "station_id": int(station_id),
        "station_name": station.get("name") or "",
        "status": "active",
        "started_at": started_at,
        "client_id": client_id,
        "client_name": client_name,
        "rate_per_hour": rate_per_hour,
        "tolerance_minutes": DEMO_TOLERANCE_MINUTES,
        "billing_block_minutes": DEMO_BLOCK_MINUTES,
        "minutes": minutes,
        "minutes_limit": minutes or 0,
        "demo": True,
        "mode": mode,
    }
    user = _journal_user(
        runtime,
        station_id=int(station_id),
        client_name=client_name,
        client_id=client_id,
        rate_per_hour=rate_per_hour,
        minutes=minutes,
        mode=mode,
        started_at=started_at,
        session_id=session_id,
    )
    _save_demo_journal(runtime, user=user, station_id=int(station_id), started_at=started_at,
                       session_id=session_id, minutes=minutes, mode=mode)
    _LOG.info(
        "MODO DEMO: sesión %s iniciada (%s, estación %s, $%.2f/h)",
        session_id,
        mode,
        station_id,
        rate_per_hour,
    )
    return payload


def _journal_user(
    runtime: Any,
    *,
    station_id: int,
    client_name: str,
    client_id: int | None,
    rate_per_hour: float,
    minutes: int | None,
    mode: str,
    started_at: str,
    session_id: int,
) -> dict[str, Any]:
    """Usuario con la forma que espera el panel en el journal local."""
    station = getattr(runtime, "station", None) or {}
    station_name = station.get("name") or ""
    if mode == "admin":
        return {
            "id": DEMO_ADMIN_ID,
            "client_id": DEMO_ADMIN_ID,
            "username": "admin",
            "full_name": "Administrador Demo",
            "role": "admin",
            "is_master": True,
            "balance": 0.0,
            "points": 0,
            "tier": "admin",
            "tier_label": "Administrador",
            "status": "active",
            "started_at": started_at,
            "rate_per_hour": 0.0,
            "round_to_minutes": 1,
            "station_id": station_id,
            "station_name": station_name,
            "session_id": session_id,
            "minutes": minutes,
        }
    if mode == "guest":
        return {
            "id": None,
            "client_id": DEMO_GUEST_ID,
            "username": "invitado",
            "full_name": "Invitado",
            "balance": 0.0,
            "points": 0,
            "tier": "guest",
            "tier_label": "Invitado",
            "status": "active",
            "started_at": started_at,
            "rate_per_hour": rate_per_hour,
            "round_to_minutes": 1,
            "station_id": station_id,
            "station_name": station_name,
            "session_id": session_id,
            "minutes": minutes,
        }
    client = demo_client(client_id or DEMO_CLIENT_ID)
    return {
        "id": int(client_id or DEMO_CLIENT_ID),
        "client_id": int(client_id or DEMO_CLIENT_ID),
        "username": client["username"],
        "full_name": client_name or client["full_name"],
        "email": client["email"],
        "balance": float(client["balance"]),
        "points": int(client["points"]),
        "tier": client["tier"],
        "tier_label": "Bronce",
        "status": "active",
        "started_at": started_at,
        "rate_per_hour": rate_per_hour,
        "round_to_minutes": 1,
        "station_id": station_id,
        "station_name": station_name,
        "session_id": session_id,
        "minutes": minutes,
    }


def _save_demo_journal(
    runtime: Any,
    *,
    user: dict[str, Any],
    station_id: int,
    started_at: str,
    session_id: int,
    minutes: int | None,
    mode: str,
) -> None:
    """Actualiza `demo_session.json` para que el panel muestre la sesión."""
    try:
        journal = runtime.get_journal()
        if journal is None:
            return
        journal.save(
            {
                "user": user,
                "station_id": station_id,
                "started_at": started_at,
                "active": True,
                "demo": True,
                "mode": mode,
                "session_id": session_id,
                "minutes": minutes,
            }
        )
    except Exception:  # noqa: BLE001 - el demo no debe romperse por el journal
        _LOG.warning("MODO DEMO: no se pudo guardar el journal de demo", exc_info=True)


def _handle_clients_login(body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    """Login de cliente: modelo nuevo usuario+contraseña, PIN legacy de respaldo."""
    username = str(body.get("username") or body.get("user") or "").strip()
    password = str(body.get("password") or body.get("pass") or "")
    if username:
        if username.casefold() in _DEMO_CLIENT_USERS and password.strip():
            return 200, demo_client()
        _LOG.debug("MODO DEMO: usuario de cliente desconocido %r", username[:40])
        return 401, {"detail": "Usuario o contraseña incorrectos"}
    # Respaldo legacy: PIN de 4-8 dígitos distinto de 0000.
    pin = str(body.get("pin") or "").strip()
    valid = pin.isdigit() and 4 <= len(pin) <= 8 and pin != "0000"
    if not valid:
        _LOG.debug("MODO DEMO: PIN inválido %r", pin[:12])
        return 401, {"detail": "Credenciales invalidas"}
    return 200, demo_client()


def _handle_users_login(body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    """Login de personal: admin o diego (el usuario real de producción)."""
    username = str(body.get("username") or "").strip().casefold()
    password = str(body.get("password") or "")
    staff = _DEMO_STAFF_USERS.get(username)
    if staff is None or not password.strip():
        return 401, {"detail": "Credenciales invalidas"}
    return 200, {
        "user": dict(staff),
        "access_token": "demo-token",
        "token_type": "bearer",
    }


def _handle_station_start(
    runtime: Any, station_id: int, action: str, query: dict[str, Any], body: dict[str, Any]
) -> tuple[int, dict[str, Any]]:
    if action == "start-admin":
        username = str(
            query.get("username") or body.get("username") or "admin"
        ).strip() or "admin"
        minutes = _body_int(body, "minutes", 0) or None
        return 200, _session_payload(
            runtime,
            station_id=station_id,
            client_name="Administrador Demo",
            client_id=DEMO_ADMIN_ID,
            rate_per_hour=0.0,
            minutes=minutes,
            mode="admin",
        )
    if action == "start-client":
        client_id = _query_int(query, "client_id")
        if client_id is None:
            try:
                client_id = int(body.get("client_id") or DEMO_CLIENT_ID)
            except (TypeError, ValueError):
                client_id = DEMO_CLIENT_ID
        minutes = _body_int(body, "minutes", DEMO_GUEST_MINUTES)
        return 200, _session_payload(
            runtime,
            station_id=station_id,
            client_name="Cliente Demo",
            client_id=client_id,
            rate_per_hour=DEMO_RATE_PER_HOUR,
            minutes=minutes,
            mode="client",
        )
    minutes = _body_int(body, "minutes", DEMO_GUEST_MINUTES)
    return 200, _session_payload(
        runtime,
        station_id=station_id,
        client_name="Invitado",
        client_id=DEMO_GUEST_ID,
        rate_per_hour=DEMO_RATE_PER_HOUR,
        minutes=minutes,
        mode="guest",
    )


def handle_demo_api(
    runtime: Any,
    method: str,
    path: str,
    query: dict[str, Any] | None = None,
    body: Any = None,
) -> tuple[int, dict[str, Any]] | None:
    """Responde localmente una ruta `/api/*` en modo demo.

    Args:
        runtime: `HostRuntime` (se usa `settings.demo`, `station` y el journal).
        method: verbo HTTP.
        path: ruta **después** de `/api/` (FastAPI la entrega sin barra inicial).
        query: parámetros de query.
        body: cuerpo ya parseado (dict) o None.

    Returns:
        `(status_code, payload)` si la ruta se simula, o `None` para que siga
        por el proxy/caché normal.
    """
    if not getattr(getattr(runtime, "settings", None), "demo", False):
        return None
    method = str(method or "GET").upper()
    route = str(path or "").strip("/")
    query = query or {}
    data = _body_dict(body)

    if method == "POST" and route == "clients/login":
        return _handle_clients_login(data)
    if method == "POST" and route == "users/login":
        return _handle_users_login(data)
    stations = _STATIONS_RE.match(route)
    if method == "POST" and stations:
        try:
            station_id = int(stations.group("station_id"))
        except (TypeError, ValueError):
            return None
        return _handle_station_start(runtime, station_id, stations.group("action"), query, data)
    if method == "GET":
        if route in ("", "config"):
            return 200, demo_config()
        # Otros GET de config/logs: 200 vacío coherente (no datos inventados).
        if route.startswith("logs") or route.endswith("/logs"):
            return 200, []
        if route.startswith("config/"):
            return 200, {}
    return None


def parse_request_body(raw: bytes, content_type: str = "") -> dict[str, Any] | None:
    """Parsea el cuerpo de la request de forma tolerante (JSON o form)."""
    if not raw:
        return None
    try:
        text = raw.decode("utf-8", "replace")
    except Exception:  # noqa: BLE001
        return None
    ctype = (content_type or "").lower()
    if "json" in ctype or text.lstrip().startswith(("{", "[")):
        try:
            parsed = json.loads(text)
        except ValueError:
            return None
        return parsed if isinstance(parsed, dict) else None
    if "x-www-form-urlencoded" in ctype:
        try:
            parsed_form = parse_qs(text, keep_blank_values=True)
        except ValueError:
            return None
        return {key: values[0] for key, values in parsed_form.items() if values}
    return None
