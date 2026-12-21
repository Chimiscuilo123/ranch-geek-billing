"""Puente entre la app de menú del dueño (`window.api`) y el host nativo.

La app original es HTML/CSS/JS y llama a `window.api` con 22 métodos. Este
módulo concentra la lógica del puente (estado, player*, saves locales, eventos,
layout y media), y `server.py` expone los endpoints `/native/menu/*` y
`/menu-media/*` que consume el shim de la UI.

Decisiones:
- **Config**: se devuelve el `client_menu_json` tal cual llega del servidor (28
  claves del menú original). Si el servidor no responde, se usa el catálogo
  cacheado por `GameLauncher` y `server_online=False`.
- **Jugador**: NO hay una base de usuarios paralela. El jugador sale de la
  sesión del host (journal) o de un login por PIN contra el backend
  (`POST /api/clients/login`). `playerLogout` sólo desloguea del menú, no cierra
  la sesión de la PC.
- **Saves**: locales, por cliente y juego:
  `%LOCALAPPDATA%\\RanchGeek\\saves\\<client_id>\\<game_id>.json`.
  Se guarda cualquier JSON que mande la app y se devuelve igual.
- **Eventos**: cola en memoria (últimos 200) con `seq` incremental. Un watcher
  de procesos detecta `game-exited` cuando termina un juego lanzado y emite
  `autosave` periódico si la config lo pide.
- **Media**: se sirve desde `<ui>/menu/media` (o `media_root` de la config) con
  protección contra `../..`.
"""

from __future__ import annotations

import copy
import json
import logging
import os
import re
import subprocess
import threading
import time
import webbrowser
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

__all__ = [
    "MenuBridge",
    "MenuError",
    "default_saves_root",
    "default_layout_path",
    "resolve_media_root",
    "safe_media_path",
]

_LOG = logging.getLogger("host.menu_bridge")

DEFAULT_GAMES_ROOT = r"C:\Juegos"
MAX_EVENTS = 200
MAX_SCAN_SAVES = 200
DEFAULT_MAX_SNAPSHOTS = 5

# Aliases entre los targets del menú y los del host (`/native/launch`).
_TARGET_ALIASES = {
    "browser": "navegador",
    "navegador": "navegador",
    "web": "navegador",
    "calculator": "calculadora",
    "calculadora": "calculadora",
    "calc": "calculadora",
    "notepad": "bloc",
    "notas": "bloc",
    "bloc": "bloc",
    "explorer": "explorador",
    "explorador": "explorador",
    "steam": "steam",
    "discord": "discord",
    "discordapp": "discord",
}

_COMPUTED_GAME_KEYS = ("resolved_path", "available", "launch_kind", "resolve_error")


class MenuError(Exception):
    """Error de negocio del menú (se traduce a `{ok:false,error}` + status)."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status = int(status)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _app_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
    root = Path(base) if base else Path.home()
    return root / "RanchGeek"


def default_saves_root() -> Path:
    """Carpeta raíz de saves locales por cliente."""
    return _app_dir() / "saves"


def default_layout_path() -> Path:
    """Archivo donde se guarda la posición flotante del menú."""
    return _app_dir() / "menu_layout.json"


def _safe_filename(value: Any, fallback: str = "item") -> str:
    """Nombre seguro para usar como archivo (sin separadores ni `..`)."""
    text = str(value or "").strip()
    text = re.sub(r"[^A-Za-z0-9_.-]+", "_", text)
    text = text.strip("._")
    return (text or fallback)[:80]


def _expand(value: Any) -> str:
    text = str(value or "").strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in ('"', "'"):
        text = text[1:-1]
    return os.path.expandvars(os.path.expanduser(text)).strip()


def _is_inside(path: Path | str, root: Path | str) -> bool:
    """True si `path` está dentro de `root` (comparación normalizada)."""
    try:
        normalized_path = os.path.normcase(os.path.abspath(str(path)))
        normalized_root = os.path.normcase(os.path.abspath(str(root)))
        return os.path.commonpath([normalized_path, normalized_root]) == normalized_root
    except ValueError:
        return False


def _parse_json(raw: Any) -> Any:
    if not isinstance(raw, str):
        return raw
    text = raw.strip()
    if not text:
        return None
    try:
        return json.loads(text)
    except ValueError:
        _LOG.warning("JSON inválido en config del menú (%d bytes)", len(raw))
        return None


def _parse_float(value: Any, fallback: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return fallback


def _parse_int(value: Any, fallback: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return fallback


def _split_arguments(raw: Any) -> list[str]:
    """Parte argumentos como string respetando comillas (mismo criterio que games)."""
    if raw is None or raw == "":
        return []
    if isinstance(raw, (list, tuple)):
        return [str(item) for item in raw if str(item).strip()]
    import shlex

    text = str(raw).strip()
    try:
        tokens = shlex.split(text, posix=False)
    except ValueError:
        return [text]
    cleaned: list[str] = []
    for token in tokens:
        if len(token) >= 2 and token[0] == token[-1] and token[0] in ('"', "'"):
            token = token[1:-1]
        if token:
            cleaned.append(token)
    return cleaned


def _game_id_from(payload: Any) -> str:
    """Extrae el id de juego de cualquiera de las formas que manda la app."""
    if isinstance(payload, str):
        return payload.strip()
    if not isinstance(payload, dict):
        return ""
    candidates = [
        payload.get("gameId"),
        payload.get("game_id"),
        payload.get("id"),
        (payload.get("game") or {}).get("id") if isinstance(payload.get("game"), dict) else None,
        (payload.get("game") or {}).get("gameId") if isinstance(payload.get("game"), dict) else None,
    ]
    for candidate in candidates:
        text = str(candidate or "").strip()
        if text:
            return text
    return ""


def resolve_media_root(config: dict[str, Any] | None, ui_dir: Path | str) -> Path:
    """Raíz de media del menú: `<ui>/menu/media` o `media_root` de la config."""
    menu = config if isinstance(config, dict) else {}
    ui_root = Path(ui_dir)
    default_root = ui_root / "menu" / "media"
    for key in ("media_root", "mediaRoot", "mediaPath", "media_path"):
        raw = menu.get(key)
        if isinstance(raw, str) and raw.strip():
            candidate = Path(_expand(raw))
            if candidate.is_absolute():
                return candidate
            return (ui_root / "menu" / candidate).resolve()
    return default_root


def safe_media_path(root: Path | str, relative: str) -> Path | None:
    """Resuelve una ruta de media dentro de `root`; None si escapa o es inválida."""
    root_path = Path(root)
    text = str(relative or "").replace("\\", "/").strip().lstrip("/")
    parts = [part for part in text.split("/") if part not in ("", ".")]
    if not parts or any(part == ".." for part in parts):
        return None
    try:
        candidate = (root_path.joinpath(*parts)).resolve()
        root_resolved = root_path.resolve()
    except OSError:
        return None
    if not _is_inside(candidate, root_resolved):
        return None
    return candidate


_POSTER_RE = re.compile(r"^(steam|catalog)-(\d+)\.(jpe?g|png|webp)$", re.IGNORECASE)
_REMOTE_MEDIA_RE = re.compile(r"^(https?:)?//|^data:", re.IGNORECASE)


def _is_remote_media(value: str) -> bool:
    return bool(_REMOTE_MEDIA_RE.match(str(value or "").strip()))


def _media_file_exists(media_root: Path | str, relative: Any) -> bool:
    """True si `relative` apunta a un archivo servible dentro de `media_root`."""
    text = str(relative or "").replace("\\", "/").strip()
    if not text or _is_remote_media(text):
        return False
    if text.startswith("media/"):
        text = text[len("media/"):]
    candidate = safe_media_path(media_root, text)
    return bool(candidate and candidate.is_file())


def _scan_posters(media_root: Path | str) -> dict[str, dict[str, str]]:
    """Mapa de posters empaquetados: {'steam': {'730': 'media/posters/steam-730.jpg'}, ...}."""
    result: dict[str, dict[str, str]] = {"steam": {}, "catalog": {}}
    posters_dir = Path(media_root) / "posters"
    try:
        names = sorted(posters_dir.iterdir(), key=lambda path: path.name.lower())
    except OSError:
        return result
    for path in names:
        if not path.is_file():
            continue
        match = _POSTER_RE.match(path.name)
        if not match:
            continue
        kind, number, _ext = match.groups()
        result.setdefault(kind.lower(), {})[number] = f"media/posters/{path.name}"
    return result


def _poster_pool(media_root: Path | str) -> list[str]:
    """Lista ordenada de posters empaquetados (Steam primero) para el landing."""
    posters_dir = Path(media_root) / "posters"
    try:
        names = sorted(
            (path.name for path in posters_dir.iterdir() if path.is_file()),
            key=lambda name: (0 if name.lower().startswith("steam-") else 1, name.lower()),
        )
    except OSError:
        return []
    return [f"media/posters/{name}" for name in names if _POSTER_RE.match(name)]


def _valid_wallpaper_list(media_root: Path | str, raw: Any) -> list[str]:
    """Deja sólo wallpapers existentes (omite rutas rotas y registra el aviso)."""
    if not isinstance(raw, list):
        return []
    valid: list[str] = []
    for item in raw:
        if not isinstance(item, str) or not item.strip():
            continue
        value = item.strip()
        if _is_remote_media(value) or _media_file_exists(media_root, value):
            if value not in valid:
                valid.append(value)
        else:
            _LOG.warning("Wallpaper del menú inexistente (se omite): %s", value)
    return valid


def _first_wallpaper(media_root: Path | str) -> str:
    wallpapers_dir = Path(media_root) / "wallpapers"
    try:
        names = sorted(path.name for path in wallpapers_dir.iterdir() if path.is_file())
    except OSError:
        return ""
    for name in names:
        if Path(name).suffix.lower() in (".jpg", ".jpeg", ".png", ".webp", ".svg"):
            return f"media/wallpapers/{name}"
    return ""


def _poster_number(value: Any) -> str:
    """Normaliza appId/id numérico a string sin decimales (730.0 → "730")."""
    if value is None or isinstance(value, bool):
        return ""
    try:
        if isinstance(value, float):
            if not value.is_integer():
                return ""
            return str(int(value))
        if isinstance(value, int):
            return str(value)
    except (TypeError, ValueError):
        return ""
    text = str(value).strip()
    return text if text.isdigit() else ""


def _enrich_game_poster(
    game: dict[str, Any], posters: dict[str, dict[str, str]]
) -> dict[str, Any]:
    """Completa `posterUrl` con el poster empaquetado (appId→steam / id→catalog)."""
    enriched = copy.deepcopy(game)
    if str(enriched.get("posterUrl") or enriched.get("coverUrl") or "").strip():
        return enriched
    app_values: list[str] = []
    for key in ("appId", "app_id", "appid", "steamAppId", "steam_appid", "steamId", "steam_id"):
        number = _poster_number(enriched.get(key))
        if number and number not in app_values:
            app_values.append(number)
    for number in app_values:
        if number in posters.get("steam", {}):
            enriched["posterUrl"] = posters["steam"][number]
            return enriched
    is_local = bool(
        enriched.get("exePath")
        or enriched.get("exe_path")
        or enriched.get("exe")
        or enriched.get("executable")
    )
    if is_local:
        # Juego local sin poster: el menú usa wallpaper, no inventar portada.
        return enriched
    game_id = _poster_number(enriched.get("id"))
    if game_id:
        if game_id in posters.get("catalog", {}):
            enriched["posterUrl"] = posters["catalog"][game_id]
            return enriched
        # Algunos catálogos usan el appId de Steam como id.
        if game_id in posters.get("steam", {}):
            enriched["posterUrl"] = posters["steam"][game_id]
    return enriched


def _empty_player() -> dict[str, Any]:
    """Jugador vacío (menú sin sesión iniciada)."""
    return {
        "signedIn": False,
        "client_id": None,
        "username": "",
        "name": "",
        "balance": 0.0,
        "points": 0,
        "remaining_seconds": 0,
        "rate": 0.0,
        "hours": 0.0,
        "tier": None,
        "tier_label": "",
        "avatar": None,
        "trackedGames": [],
    }


class MenuBridge:
    """Estado y operaciones del menú (thread-safe, sin dependencias de FastAPI)."""

    def __init__(
        self,
        *,
        saves_root: str | Path | None = None,
        layout_path: str | Path | None = None,
        events_max: int = MAX_EVENTS,
        poll_s: float = 2.0,
    ) -> None:
        self._lock = threading.RLock()
        self._saves_root = Path(saves_root) if saves_root else default_saves_root()
        self._layout_path = Path(layout_path) if layout_path else default_layout_path()
        self._events: deque[dict[str, Any]] = deque(maxlen=max(10, int(events_max)))
        self._seq = 0
        self._menu_player: dict[str, Any] | None = None
        self._logged_out = False
        self._started_at = time.time()

        self._watch_stop = threading.Event()
        self._watch_thread: threading.Thread | None = None
        self._running_fn: Callable[[], list[dict[str, Any]]] | None = None
        self._autosave_fn: Callable[[], float | None] | None = None
        self._last_running: dict[str, dict[str, Any]] = {}
        self._recent_started: dict[str, float] = {}
        self._last_autosave = 0.0
        self._poll_s = max(0.2, float(poll_s))

    # ── configuración / estado ─────────────────────────────────────────────

    @staticmethod
    def parse_config(raw_config: dict[str, Any] | None) -> dict[str, Any]:
        """`client_menu_json` completo (dict) o {}."""
        raw = raw_config if isinstance(raw_config, dict) else {}
        parsed = _parse_json(raw.get("client_menu_json"))
        return parsed if isinstance(parsed, dict) else {}

    @staticmethod
    def parse_games(raw_config: dict[str, Any] | None) -> list[dict[str, Any]] | None:
        """`client_games_json` como lista de dicts; None si no vino del server."""
        raw = raw_config if isinstance(raw_config, dict) else {}
        parsed = _parse_json(raw.get("client_games_json"))
        # El admin guarda `{"schema_version":1, "games":[...]}`; versiones viejas
        # guardaban una lista pelada. Se aceptan las dos formas.
        if isinstance(parsed, dict):
            parsed = parsed.get("games")
        if not isinstance(parsed, list):
            return None
        return [game for game in parsed if isinstance(game, dict) and game.get("id")]

    def build_state(
        self,
        *,
        raw_config: dict[str, Any] | None,
        catalog: dict[str, Any] | None,
        session_user: dict[str, Any] | None,
        system: dict[str, Any] | None,
        server_online: bool,
        ui_dir: Path | str | None = None,
    ) -> dict[str, Any]:
        """Arma el JSON de `GET /native/menu/state`."""
        catalog = catalog if isinstance(catalog, dict) else {}
        config = self.parse_config(raw_config)
        if not config:
            cached_menu = catalog.get("menu")
            config = copy.deepcopy(cached_menu) if isinstance(cached_menu, dict) else {}
        config = copy.deepcopy(config)
        games = self.parse_games(raw_config)
        if games is None:
            games = [
                self._clean_game(game)
                for game in (catalog.get("games") or [])
                if isinstance(game, dict)
            ]

        # ── posters empaquetados y wallpapers (modo congelado incluido) ──────
        media_root = resolve_media_root(config, ui_dir) if ui_dir is not None else None
        if media_root is not None:
            posters = _scan_posters(media_root)
            games = [_enrich_game_poster(game, posters) for game in games]
            config["landingWallpapers"] = _valid_wallpaper_list(
                media_root, config.get("landingWallpapers")
            )
            config["libraryWallpapers"] = _valid_wallpaper_list(
                media_root, config.get("libraryWallpapers")
            )
            poster_pool = _poster_pool(media_root)
            if not games and poster_pool:
                # Sin catálogo en la base: las portadas empaquetadas son el arte
                # del landing (el menú las toma de landingWallpapers).
                existing = list(config.get("landingWallpapers") or [])
                config["landingWallpapers"] = list(
                    dict.fromkeys(poster_pool + existing)
                )
                if not _media_file_exists(media_root, config.get("landingBackground")):
                    config["landingBackground"] = poster_pool[0]
            if not _media_file_exists(media_root, config.get("landingBackground")):
                fallback_wallpaper = _first_wallpaper(media_root)
                if fallback_wallpaper:
                    config["landingBackground"] = fallback_wallpaper
            if not _media_file_exists(media_root, config.get("libraryBackground")):
                fallback_wallpaper = _first_wallpaper(media_root)
                if fallback_wallpaper:
                    config["libraryBackground"] = fallback_wallpaper

        quick_apps = config.get("quick_apps")
        if not isinstance(quick_apps, list):
            quick_apps = []
        exe_root = (
            str(config.get("games_root") or "").strip()
            or str((raw_config or {}).get("games_root") or "").strip()
            or str(catalog.get("exe_root") or "").strip()
            or DEFAULT_GAMES_ROOT
        )
        player = self.player_status(session_user)
        saves = self.player_saves_index(session_user)
        shop = {
            "shopName": config.get("shopName") or "",
            "tagline": config.get("tagline") or "",
            "logoUrl": config.get("logoUrl") or "",
            "branchName": config.get("branchName") or "",
            "language": config.get("language") or "es",
        }
        warnings = list(catalog.get("warnings") or [])
        if not server_online:
            warnings.append("Sin conexión con el servidor: se usa la última configuración guardada.")
        system_data = dict(system or {})
        system_data["server_online"] = bool(server_online)
        return {
            "ok": True,
            "source": str(catalog.get("source") or "empty"),
            "server_online": bool(server_online),
            "shop": shop,
            "config": config,
            "games": games,
            "quickApps": copy.deepcopy(quick_apps),
            "player": player,
            "playerSaves": saves,
            "customPresets": copy.deepcopy(config.get("customPresets") or []),
            "exe_root": exe_root,
            "system": system_data,
            "warnings": warnings,
        }

    @staticmethod
    def _clean_game(game: dict[str, Any]) -> dict[str, Any]:
        """Quita campos calculados por el lanzador (deja el catálogo original)."""
        return {key: copy.deepcopy(value) for key, value in game.items() if key not in _COMPUTED_GAME_KEYS}

    # ── jugador ────────────────────────────────────────────────────────────

    def player_status(self, session_user: dict[str, Any] | None) -> dict[str, Any]:
        """Jugador actual del menú (login del menú o cliente de la sesión)."""
        player = self._active_player(session_user)
        if not player:
            return _empty_player()
        player = copy.deepcopy(player)
        client_id = player.get("client_id")
        tracked: list[str] = []
        if client_id is not None:
            try:
                tracked = self._load_tracked(client_id)
            except Exception:  # noqa: BLE001 - el índice es opcional
                _LOG.debug("No se pudo leer los juegos seguidos", exc_info=True)
        player["trackedGames"] = tracked
        return player

    def _active_player(self, session_user: dict[str, Any] | None) -> dict[str, Any] | None:
        with self._lock:
            if self._menu_player is not None:
                return copy.deepcopy(self._menu_player)
            logged_out = bool(self._logged_out)
        session = session_user if isinstance(session_user, dict) else None
        has_client = bool(session and (session.get("client_id") or session.get("id")))
        if logged_out:
            # Un logout anterior en el menú no puede tapar una sesión nueva de la PC:
            # si el cliente volvió a iniciar sesión, el estado se resetea solo.
            if not has_client:
                return None
            with self._lock:
                self._logged_out = False
                self._menu_player = None
        if not session:
            return None
        return self._player_from_session(session)

    @staticmethod
    def _remaining(balance: float, rate: float) -> tuple[int, float]:
        if rate <= 0:
            return 0, 0.0
        seconds = max(0.0, balance / rate * 3600.0)
        return int(seconds), round(seconds / 3600.0, 2)

    def _player_from_session(self, user: dict[str, Any]) -> dict[str, Any]:
        balance = _parse_float(user.get("balance"))
        rate = _parse_float(user.get("rate_per_hour") or user.get("rate"))
        remaining, hours = self._remaining(balance, rate)
        return {
            "signedIn": True,
            "client_id": user.get("client_id") or user.get("id"),
            "username": str(user.get("username") or ""),
            "name": str(user.get("full_name") or user.get("name") or user.get("username") or "Cliente"),
            "balance": round(balance, 2),
            "points": _parse_int(user.get("points")),
            "remaining_seconds": remaining,
            "rate": round(rate, 2),
            "hours": hours,
            "tier": user.get("tier"),
            "tier_label": str(user.get("tier_label") or ""),
            "avatar": user.get("avatar_path") or user.get("avatar"),
            "session_started_at": user.get("started_at"),
            "source": "session",
        }

    def _player_from_client(self, client: dict[str, Any], *, rate: float = 0.0) -> dict[str, Any]:
        balance = _parse_float(client.get("balance"))
        remaining, hours = self._remaining(balance, rate)
        return {
            "signedIn": True,
            "client_id": client.get("id") or client.get("client_id"),
            "username": str(client.get("username") or ""),
            "name": str(client.get("full_name") or client.get("username") or "Cliente"),
            "balance": round(balance, 2),
            "points": _parse_int(client.get("points")),
            "remaining_seconds": remaining,
            "rate": round(rate, 2),
            "hours": hours,
            "tier": client.get("tier"),
            "tier_label": str(client.get("tier_label") or ""),
            "avatar": client.get("avatar_path") or client.get("avatar"),
            "session_started_at": None,
            "source": "menu_login",
        }

    def player_login(self, client: dict[str, Any], *, rate: float = 0.0) -> dict[str, Any]:
        """Registra el jugador logueado por PIN en el menú."""
        if not isinstance(client, dict) or not (client.get("id") or client.get("client_id")):
            raise MenuError("El servidor no devolvió un cliente válido.", 502)
        player = self._player_from_client(client, rate=rate)
        try:
            player["trackedGames"] = self._load_tracked(player.get("client_id"))
        except Exception:  # noqa: BLE001
            player["trackedGames"] = []
        with self._lock:
            self._menu_player = player
            self._logged_out = False
        _LOG.info("Menú: cliente logueado por PIN (%s)", player.get("client_id"))
        return dict(player)

    def player_logout(self) -> dict[str, Any]:
        """Desloguea del menú (no cierra la sesión de la PC)."""
        with self._lock:
            self._menu_player = None
            self._logged_out = True
        return _empty_player()

    def _require_player(self, session_user: dict[str, Any] | None) -> dict[str, Any]:
        player = self._active_player(session_user)
        if not player or not player.get("signedIn"):
            raise MenuError("Inicia sesión", 401)
        if player.get("client_id") is None:
            raise MenuError("El cliente de la sesión no tiene id; no se pueden usar los guardados.", 400)
        return player

    # ── saves locales ──────────────────────────────────────────────────────

    def _client_dir(self, client_id: Any) -> Path:
        return self._saves_root / _safe_filename(client_id, "cliente")

    def _game_file(self, client_id: Any, game_id: str) -> Path:
        return self._client_dir(client_id) / f"{_safe_filename(game_id, 'juego')}.json"

    def _tracked_file(self, client_id: Any) -> Path:
        return self._client_dir(client_id) / "_tracked.json"

    def _load_saves(self, client_id: Any, game_id: str) -> list[dict[str, Any]]:
        path = self._game_file(client_id, game_id)
        try:
            raw = path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return []
        except OSError:
            _LOG.error("No se pudo leer el save %s", path, exc_info=True)
            return []
        try:
            data = json.loads(raw)
        except ValueError:
            _LOG.warning("Save corrupto en %s; se ignora", path, exc_info=True)
            return []
        saves = data.get("saves") if isinstance(data, dict) else None
        if not isinstance(saves, list):
            return []
        return [save for save in saves if isinstance(save, dict)]

    def _write_saves(self, client_id: Any, game_id: str, saves: list[dict[str, Any]]) -> None:
        path = self._game_file(client_id, game_id)
        payload = json.dumps(
            {"game_id": game_id, "updated_at": _now_iso(), "saves": saves},
            ensure_ascii=False,
            separators=(",", ":"),
        )
        temporary = path.with_name(path.name + f".tmp-{os.getpid()}")
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            with open(temporary, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, path)
        except OSError:
            _LOG.error("No se pudo guardar el save %s", path, exc_info=True)
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                _LOG.debug("No se pudo borrar el temporal del save", exc_info=True)
            raise MenuError("No se pudo guardar la partida en el disco.", 500) from None

    def player_saves_index(
        self, session_user: dict[str, Any] | None
    ) -> dict[str, list[dict[str, Any]]]:
        """{gameId: [{slot, saved_at}]} del jugador actual (vacío si no hay)."""
        player = self._active_player(session_user)
        if not player or player.get("client_id") is None:
            return {}
        client_id = player["client_id"]
        index: dict[str, list[dict[str, Any]]] = {}
        directory = self._client_dir(client_id)
        try:
            files = sorted(directory.glob("*.json"))
        except OSError:
            return {}
        for path in files:
            if path.name.startswith("_"):
                continue
            game_id = path.stem
            slots = [
                {"slot": save.get("slot"), "saved_at": save.get("saved_at")}
                for save in self._load_saves(client_id, game_id)
            ]
            if slots:
                index[game_id] = slots
        return index

    def player_prepare(
        self,
        session_user: dict[str, Any] | None,
        payload: dict[str, Any],
        *,
        require_login: bool = False,
    ) -> dict[str, Any]:
        """Devuelve el jugador y los saves disponibles antes de lanzar."""
        player = self._active_player(session_user)
        if (not player or not player.get("signedIn")) and require_login:
            raise MenuError("Inicia sesión", 401)
        game_id = _game_id_from(payload)
        slots: list[dict[str, Any]] = []
        restored_blob: dict[str, Any] | None = None
        if player and player.get("client_id") is not None and game_id:
            saves = self._load_saves(player["client_id"], game_id)
            slots = [
                {"slot": save.get("slot"), "saved_at": save.get("saved_at")}
                for save in saves
            ]
            if saves:
                latest = max(saves, key=lambda save: str(save.get("saved_at") or ""))
                restored_blob = {
                    "slot": latest.get("slot"),
                    "savedAt": latest.get("saved_at"),
                    "data": copy.deepcopy(latest.get("data")),
                }
        return {
            "ok": True,
            "player": player if player else _empty_player(),
            "gameId": game_id,
            "slots": slots,
            "restoredBlob": restored_blob,
            "canLaunch": True,
        }

    def player_save(
        self,
        session_user: dict[str, Any] | None,
        payload: dict[str, Any],
        *,
        max_snapshots: int = DEFAULT_MAX_SNAPSHOTS,
    ) -> dict[str, Any]:
        """Guarda una partida (cualquier JSON) en un slot local."""
        player = self._require_player(session_user)
        game_id = _game_id_from(payload)
        if not game_id:
            raise MenuError("Falta el id del juego para guardar.", 400)
        saves = self._load_saves(player["client_id"], game_id)
        requested_slot = payload.get("slot") if isinstance(payload, dict) else None
        if requested_slot is None:
            numbers = [
                _parse_int(save.get("slot"))
                for save in saves
                if save.get("slot") is not None
            ]
            slot = (max(numbers) + 1) if numbers else 1
        else:
            slot = _parse_int(requested_slot, 1)
        entry = {
            "slot": slot,
            "saved_at": _now_iso(),
            "data": copy.deepcopy(payload),
        }
        saves = [save for save in saves if _parse_int(save.get("slot")) != slot]
        saves.append(entry)
        saves.sort(key=lambda save: str(save.get("saved_at") or ""))
        limit = max(1, min(50, int(max_snapshots or DEFAULT_MAX_SNAPSHOTS)))
        if len(saves) > limit:
            saves = saves[-limit:]
        self._write_saves(player["client_id"], game_id, saves)
        _LOG.info(
            "Save guardado: cliente %s juego %s slot %s", player["client_id"], game_id, slot
        )
        return {
            "ok": True,
            "gameId": game_id,
            "slot": slot,
            "savedAt": entry["saved_at"],
            "slots": len(saves),
        }

    def player_restore(
        self, session_user: dict[str, Any] | None, payload: dict[str, Any]
    ) -> dict[str, Any]:
        """Devuelve un slot concreto o la lista de slots si no se pidió ninguno."""
        player = self._require_player(session_user)
        game_id = _game_id_from(payload)
        if not game_id:
            raise MenuError("Falta el id del juego para restaurar.", 400)
        saves = self._load_saves(player["client_id"], game_id)
        requested_slot = payload.get("slot") if isinstance(payload, dict) else None
        if requested_slot is None:
            latest = None
            if saves:
                latest = max(saves, key=lambda save: str(save.get("saved_at") or ""))
            return {
                "ok": True,
                "gameId": game_id,
                "slots": [
                    {"slot": save.get("slot"), "saved_at": save.get("saved_at")}
                    for save in saves
                ],
                "restoredBlob": (
                    {
                        "slot": latest.get("slot"),
                        "savedAt": latest.get("saved_at"),
                        "data": copy.deepcopy(latest.get("data")),
                    }
                    if latest
                    else None
                ),
            }
        slot = _parse_int(requested_slot)
        for save in saves:
            if _parse_int(save.get("slot")) == slot:
                return {
                    "ok": True,
                    "gameId": game_id,
                    "slot": save.get("slot"),
                    "savedAt": save.get("saved_at"),
                    "data": copy.deepcopy(save.get("data")),
                }
        raise MenuError(f"No hay un guardado en el slot {slot}.", 404)

    def player_clear_game(
        self, session_user: dict[str, Any] | None, payload: dict[str, Any]
    ) -> dict[str, Any]:
        """Borra todos los saves locales de un juego."""
        player = self._require_player(session_user)
        game_id = _game_id_from(payload)
        if not game_id:
            raise MenuError("Falta el id del juego.", 400)
        path = self._game_file(player["client_id"], game_id)
        cleared = False
        try:
            path.unlink()
            cleared = True
        except FileNotFoundError:
            cleared = False
        except OSError:
            _LOG.error("No se pudieron borrar los saves de %s", path, exc_info=True)
            raise MenuError("No se pudieron borrar los guardados.", 500) from None
        return {"ok": True, "gameId": game_id, "cleared": cleared}

    def _load_tracked(self, client_id: Any) -> list[str]:
        path = self._tracked_file(client_id)
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return []
        except (OSError, ValueError):
            _LOG.warning("Índice de seguimiento corrupto en %s", path, exc_info=True)
            return []
        tracked = data.get("tracked") if isinstance(data, dict) else None
        if not isinstance(tracked, list):
            return []
        return [str(item) for item in tracked if str(item).strip()]

    def _write_tracked(self, client_id: Any, tracked: list[str]) -> None:
        path = self._tracked_file(client_id)
        payload = json.dumps({"tracked": tracked}, ensure_ascii=False, separators=(",", ":"))
        temporary = path.with_name(path.name + f".tmp-{os.getpid()}")
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            with open(temporary, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, path)
        except OSError:
            _LOG.error("No se pudo guardar el índice de seguimiento", exc_info=True)

    def player_my_games(self, session_user: dict[str, Any] | None) -> dict[str, Any]:
        """Juegos con saves locales del cliente + cuáles sigue (tracked)."""
        player = self._require_player(session_user)
        client_id = player["client_id"]
        tracked = self._load_tracked(client_id)
        games: list[dict[str, Any]] = []
        directory = self._client_dir(client_id)
        try:
            files = sorted(directory.glob("*.json"))[:MAX_SCAN_SAVES]
        except OSError:
            files = []
        for path in files:
            if path.name.startswith("_"):
                continue
            game_id = path.stem
            saves = self._load_saves(client_id, game_id)
            if not saves:
                continue
            last_saved = max(str(save.get("saved_at") or "") for save in saves)
            games.append(
                {
                    "gameId": game_id,
                    "snapshots": len(saves),
                    "lastSave": last_saved,
                    "lastSavedAt": last_saved,
                    "snapshotsList": [
                        {
                            "file": str(save.get("slot")),
                            "slot": save.get("slot"),
                            "createdAt": save.get("saved_at"),
                        }
                        for save in saves
                    ],
                    "tracked": game_id in tracked,
                }
            )
        return {"ok": True, "games": games, "tracked": tracked}

    def player_track(
        self, session_user: dict[str, Any] | None, payload: dict[str, Any]
    ) -> dict[str, Any]:
        """Marca/desmarca un juego como seguido (índice local)."""
        player = self._require_player(session_user)
        game_id = _game_id_from(payload)
        if not game_id:
            raise MenuError("Falta el id del juego.", 400)
        tracked = self._load_tracked(player["client_id"])
        wanted = bool(payload.get("tracked", True))
        if wanted and game_id not in tracked:
            tracked.append(game_id)
        elif not wanted and game_id in tracked:
            tracked = [item for item in tracked if item != game_id]
        self._write_tracked(player["client_id"], tracked)
        return {"ok": True, "gameId": game_id, "tracked": wanted}

    # ── eventos ────────────────────────────────────────────────────────────

    def emit(self, event_type: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        """Encola un evento para `GET /native/menu/events`."""
        with self._lock:
            self._seq += 1
            event = {
                "seq": self._seq,
                "type": str(event_type),
                "payload": copy.deepcopy(payload or {}),
                "at": _now_iso(),
            }
            self._events.append(event)
            if event_type == "game-started":
                game_id = str((payload or {}).get("id") or "")
                if game_id:
                    # Se recuerda para poder emitir game-exited aunque el proceso
                    # termine entre dos sondeos del watcher.
                    self._recent_started[game_id] = time.monotonic()
        _LOG.debug("Evento de menú #%s %s", event["seq"], event_type)
        return event

    def events_since(self, since: int = 0) -> dict[str, Any]:
        """Eventos con seq > since (más el seq actual)."""
        try:
            last = int(since or 0)
        except (TypeError, ValueError):
            last = 0
        with self._lock:
            events = [copy.deepcopy(event) for event in self._events if event["seq"] > last]
            current = self._seq
        return {"ok": True, "seq": current, "events": events}

    def start_watcher(
        self,
        running_fn: Callable[[], list[dict[str, Any]]],
        *,
        autosave_interval_fn: Callable[[], float | None] | None = None,
    ) -> None:
        """Arranca el watcher de procesos (emite game-exited / autosave)."""
        with self._lock:
            if self._watch_thread is not None and self._watch_thread.is_alive():
                self._running_fn = running_fn
                self._autosave_fn = autosave_interval_fn
                return
            self._running_fn = running_fn
            self._autosave_fn = autosave_interval_fn
            self._watch_stop.clear()
            self._watch_thread = threading.Thread(
                target=self._watch_loop, name="MenuEventsWatcher", daemon=True
            )
            self._watch_thread.start()
        _LOG.info("Watcher de eventos del menú iniciado")

    def stop_watcher(self, timeout: float = 2.0) -> None:
        """Detiene el watcher de procesos."""
        self._watch_stop.set()
        thread = self._watch_thread
        self._watch_thread = None
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=timeout)
            if thread.is_alive():
                _LOG.warning("El watcher del menú no terminó en %.1fs", timeout)

    def _watch_loop(self) -> None:
        """Sondea los juegos corriendo y emite eventos (sin busy-wait)."""
        last_autosave = time.monotonic()
        first_poll = True
        while not self._watch_stop.wait(self._poll_s):
            running_fn = self._running_fn
            if running_fn is None:
                continue
            try:
                running = running_fn() or []
            except Exception:  # noqa: BLE001 - el watcher no puede morir en silencio
                _LOG.error("Watcher del menú: fallo consultando juegos", exc_info=True)
                continue
            current: dict[str, dict[str, Any]] = {}
            for entry in running:
                if not isinstance(entry, dict) or not entry.get("id"):
                    continue
                current[str(entry["id"])] = entry
            with self._lock:
                previous = dict(self._last_running)
                self._last_running = dict(current)
                recent_started = dict(self._recent_started)
            now = time.monotonic()
            for game_id, started_at in recent_started.items():
                if game_id in current:
                    # Ya se observó corriendo: el watcher normal se encarga del exit.
                    with self._lock:
                        self._recent_started.pop(game_id, None)
                    continue
                if now - started_at >= self._poll_s * 2.0:
                    # Nunca llegó a verse corriendo (arrancó y murió entre sondeos):
                    # se emite igual el exit para que la UI no quede "jugando".
                    with self._lock:
                        self._recent_started.pop(game_id, None)
                    self.emit(
                        "game-exited",
                        {
                            "id": game_id,
                            "gameId": game_id,
                            "title": game_id,
                            "seconds": round(now - started_at, 1),
                        },
                    )
            if not first_poll:
                for game_id in set(previous) - set(current):
                    with self._lock:
                        self._recent_started.pop(game_id, None)
                    entry = previous.get(game_id) or {}
                    elapsed = round(
                        float(entry.get("elapsed_s") or 0.0) + self._poll_s, 1
                    )
                    self.emit(
                        "game-exited",
                        {
                            "id": game_id,
                            "gameId": game_id,
                            "title": entry.get("title") or game_id,
                            "pid": entry.get("pid"),
                            "seconds": elapsed,
                        },
                    )
            first_poll = False
            autosave_fn = self._autosave_fn
            if current and autosave_fn is not None:
                try:
                    interval = autosave_fn()
                except Exception:  # noqa: BLE001
                    interval = None
                if interval and interval > 0 and time.monotonic() - last_autosave >= interval:
                    last_autosave = time.monotonic()
                    # La app espera `{game}` para llamar a playerSave(game).
                    for game_id, info in current.items():
                        self.emit(
                            "autosave",
                            {
                                "game": {
                                    "id": game_id,
                                    "title": info.get("title") or game_id,
                                },
                                "games": sorted(current.keys()),
                                "at": _now_iso(),
                            },
                        )
            elif not current:
                last_autosave = time.monotonic()
        _LOG.debug("Watcher de eventos del menú finalizado")

    # ── layout ─────────────────────────────────────────────────────────────

    def save_position(self, x: Any, y: Any) -> dict[str, Any]:
        """Guarda la posición flotante del menú (porcentajes 0..100)."""
        try:
            x_value = round(min(100.0, max(0.0, float(x))), 3)
            y_value = round(min(100.0, max(0.0, float(y))), 3)
        except (TypeError, ValueError):
            raise MenuError("Posición inválida.", 400) from None
        saved_at = _now_iso()
        payload = json.dumps(
            {"x": x_value, "y": y_value, "saved_at": saved_at},
            ensure_ascii=False,
            separators=(",", ":"),
        )
        temporary = self._layout_path.with_name(self._layout_path.name + f".tmp-{os.getpid()}")
        try:
            self._layout_path.parent.mkdir(parents=True, exist_ok=True)
            with open(temporary, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, self._layout_path)
        except OSError:
            _LOG.error("No se pudo guardar la posición del menú", exc_info=True)
            raise MenuError("No se pudo guardar la posición del menú.", 500) from None
        return {"ok": True, "x": x_value, "y": y_value, "saved_at": saved_at}

    def load_position(self) -> dict[str, Any]:
        """Última posición flotante guardada (o None)."""
        try:
            data = json.loads(self._layout_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {"ok": True, "x": None, "y": None}
        except (OSError, ValueError):
            _LOG.warning("Layout del menú corrupto en %s", self._layout_path, exc_info=True)
            return {"ok": True, "x": None, "y": None}
        return {
            "ok": True,
            "x": data.get("x") if isinstance(data, dict) else None,
            "y": data.get("y") if isinstance(data, dict) else None,
            "saved_at": data.get("saved_at") if isinstance(data, dict) else None,
        }

    # ── accesos rápidos ────────────────────────────────────────────────────

    def launch_quick_app(
        self,
        app_payload: Any,
        quick_apps: list[dict[str, Any]],
        *,
        target_launcher: Callable[[str], tuple[bool, str]],
    ) -> dict[str, Any]:
        """Abre un acceso rápido configurado (target del host, exe o URL)."""
        app = app_payload if isinstance(app_payload, dict) else {"id": app_payload}
        app_id = str(app.get("id") or app.get("appId") or "").strip()
        entry = self._find_quick_app(app, quick_apps)
        if entry is None and app_id:
            raise MenuError(f"El acceso rápido «{app_id}» no está configurado.", 404)
        source = entry if entry is not None else app
        label = str(source.get("label") or source.get("name") or app_id or "Aplicación")

        target = str(source.get("target") or "").strip()
        if target:
            if "://" in target:
                try:
                    webbrowser.open(target)
                    return {"ok": True, "launched": target, "type": "url", "label": label}
                except Exception:  # noqa: BLE001
                    _LOG.error("No se pudo abrir la URL del acceso rápido", exc_info=True)
                    raise MenuError("No se pudo abrir la URL del acceso rápido.", 502) from None
            mapped = _TARGET_ALIASES.get(target.lower(), target.lower())
            ok, error = target_launcher(mapped)
            if ok:
                return {"ok": True, "launched": mapped, "type": "target", "label": label}
            raise MenuError(error or f"No se pudo abrir «{label}».", 400)

        exe_path = str(source.get("exePath") or source.get("exe") or app.get("exePath") or "").strip()
        if exe_path:
            allowed = [
                str(item.get("exePath") or "").strip()
                for item in quick_apps
                if isinstance(item, dict)
            ]
            if not self._is_allowed_exe(exe_path, allowed):
                raise MenuError("El ejecutable no está configurado como acceso rápido.", 403)
            exe = Path(_expand(exe_path))
            if not exe.is_file():
                raise MenuError(f"No se encontró el ejecutable: {exe}", 404)
            arguments = _split_arguments(source.get("arguments"))
            working_dir = str(source.get("workingDir") or source.get("working_dir") or "").strip()
            cwd = Path(_expand(working_dir)) if working_dir else exe.parent
            if not cwd.is_dir():
                cwd = exe.parent
            try:
                popen = subprocess.Popen(
                    [str(exe), *arguments],
                    cwd=str(cwd),
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    shell=False,
                    close_fds=True,
                )
            except (OSError, ValueError) as exc:
                _LOG.error("No se pudo lanzar el acceso rápido %s", exe, exc_info=True)
                raise MenuError(f"No se pudo iniciar «{label}»: {exc}", 500) from None
            _LOG.info("Acceso rápido lanzado: %s (pid=%s)", label, popen.pid)
            return {"ok": True, "launched": str(exe), "pid": int(popen.pid), "type": "exe", "label": label}

        url = str(source.get("url") or app.get("url") or "").strip()
        if url:
            try:
                webbrowser.open(url)
            except Exception:  # noqa: BLE001
                _LOG.error("No se pudo abrir la URL del acceso rápido", exc_info=True)
                raise MenuError("No se pudo abrir la URL del acceso rápido.", 502) from None
            return {"ok": True, "launched": url, "type": "url", "label": label}
        raise MenuError(f"El acceso rápido «{label}» no tiene destino configurado.", 400)

    @staticmethod
    def _find_quick_app(
        app: dict[str, Any], quick_apps: list[dict[str, Any]]
    ) -> dict[str, Any] | None:
        """Busca el acceso rápido por id, target o ruta de ejecutable."""
        app_id = str(app.get("id") or app.get("appId") or "").strip()
        app_target = str(app.get("target") or "").strip().lower()
        app_exe = str(app.get("exePath") or app.get("exe") or "").strip()
        for entry in quick_apps:
            if not isinstance(entry, dict):
                continue
            if app_id and str(entry.get("id") or "").strip() == app_id:
                return entry
            if app_target and str(entry.get("target") or "").strip().lower() == app_target:
                return entry
            if app_exe and str(entry.get("exePath") or "").strip() == app_exe:
                return entry
        return None

    @staticmethod
    def _is_allowed_exe(exe_path: str, allowed: list[str]) -> bool:
        """True si el exe coincide con el catálogo de accesos rápidos."""
        target = os.path.normcase(os.path.abspath(_expand(exe_path)))
        for candidate in allowed:
            if not candidate:
                continue
            if os.path.normcase(os.path.abspath(_expand(candidate))) == target:
                return True
        return False

    # ── limpieza ───────────────────────────────────────────────────────────

    def close(self, *, kill_apps: bool = False) -> None:
        """Detiene el watcher al apagar el host (no mata juegos)."""
        self.stop_watcher()
        _LOG.debug("Menú: puente cerrado (kill_apps=%s)", kill_apps)
