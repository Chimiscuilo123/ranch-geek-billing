"""Lanzador de juegos del ciber: catálogo remoto, lanzamiento y escaneo.

El catálogo sale de la config del servidor (`client_games_json`, con ajustes en
`client_menu_json`), se cachea en `%LOCALAPPDATA%\\RanchGeek\\games_cache.json`
y sobrevive a un corte de red. Sólo se lanzan ids de ese catálogo: el host nunca
acepta un comando o una ruta arbitraria desde la UI.

Resolución de rutas:
- `exePath`/`altExePath` pueden ser absolutas (`C:\\Juegos\\...`) o relativas a
  la carpeta de juegos. La raíz sale de `client_menu_json.games_root` →
  `games_root` de la config → `settings` → `C:\\Juegos`.
- Una ruta relativa se resuelve contra la raíz y **no puede escapar** de ella
  (se valida con `os.path.commonpath` después de normalizar mayúsculas).
- Si falta `exePath` se prueba `altExePath` (con sus argumentos y workingDir).
- Funciona con espacios y acentos (se pasa lista de argumentos a `Popen`, nunca
  una shell).

Seguridad y robustez:
- `runAsAdmin` sólo si el catálogo lo pide explícitamente (ShellExecute "runas").
- Procesos lanzados con `Popen` (sin shell); `/stop` hace terminate + kill a los
  5 s. Los elevados no exponen PID: no se pueden matar desde el host.
- Un fallo de lanzamiento devuelve error legible, nunca propaga excepción.
- Todo queda en el log del host (`host.log`).
"""

from __future__ import annotations

import copy
import json
import logging
import os
import re
import shlex
import subprocess
import threading
import time
import webbrowser
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

__all__ = ["GameLauncher", "DEFAULT_GAMES_ROOT"]

_LOG = logging.getLogger("host.games")

DEFAULT_GAMES_ROOT = r"C:\Juegos"
CACHE_SCHEMA_VERSION = 1
MAX_SCAN_DEPTH = 3
MAX_SCAN_RESULTS = 300
KILL_TIMEOUT_S = 5.0

_CREATE_NO_WINDOW = 0x08000000
_SKIP_DIRECTORIES = frozenset({".git", ".svn", "__pycache__", "node_modules", "$recycle.bin"})
_WEB_INDEX_NAMES = frozenset({"index.html", "index.htm"})


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _default_cache_path() -> Path:
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
    root = Path(base) if base else Path.home()
    return root / "RanchGeek" / "games_cache.json"


def _norm(path: Path | str) -> str:
    """Ruta normalizada (absoluta y con mayúsculas normalizadas en Windows)."""
    return os.path.normcase(os.path.abspath(str(path)))


def _is_inside(path: Path | str, root: Path | str) -> bool:
    """True si `path` queda dentro de `root` (o es el mismo)."""
    try:
        normalized_path = _norm(path)
        normalized_root = _norm(root)
        return os.path.commonpath([normalized_path, normalized_root]) == normalized_root
    except ValueError:
        return False


def _expand(value: str) -> str:
    """Expande variables de entorno y ~; quita comillas externas."""
    text = str(value or "").strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in ('"', "'"):
        text = text[1:-1]
    return os.path.expandvars(os.path.expanduser(text)).strip()


def _split_arguments(raw: Any) -> list[str]:
    """Parte el string de argumentos respetando comillas de Windows."""
    if raw is None or raw == "":
        return []
    if isinstance(raw, (list, tuple)):
        return [str(item) for item in raw if str(item).strip()]
    text = str(raw).strip()
    if not text:
        return []
    try:
        tokens = shlex.split(text, posix=False)
    except ValueError:
        _LOG.warning("Argumentos con comillas inválidas: %r; se usan tal cual", text)
        return [text]
    cleaned: list[str] = []
    for token in tokens:
        if len(token) >= 2 and token[0] == token[-1] and token[0] in ('"', "'"):
            token = token[1:-1]
        if token:
            cleaned.append(token)
    return cleaned


def _game_title_from_path(path: Path) -> str:
    """Título legible a partir de un ejecutable (sin .exe ni guiones bajos)."""
    stem = path.stem.replace("_", " ").replace("-", " ").strip()
    return re.sub(r"\s+", " ", stem) or path.parent.name or "Juego"


class GameLauncher:
    """Catálogo + lanzamiento/parada/escaneo de juegos (thread-safe)."""

    def __init__(
        self,
        *,
        default_root: str | Path = DEFAULT_GAMES_ROOT,
        cache_path: str | Path | None = None,
        prefer_webview: bool = True,
        browser_opener: Callable[[str], Any] | None = None,
        webview_factory: Callable[[str, str], bool] | None = None,
    ) -> None:
        """Crea el lanzador.

        Args:
            default_root: carpeta base si el servidor no configura `games_root`.
            cache_path: ruta del catálogo cacheado (default %LOCALAPPDATA%).
            prefer_webview: intenta abrir juegos web en una ventana WebView2 si
                el host proveyó `webview_factory`; si no, usa el navegador.
            browser_opener: función para abrir URLs (inyectable en pruebas).
            webview_factory: callable `(title, url) -> bool` que el host puede
                aportar para abrir ventanas WebView2 dinámicas.
        """
        self._lock = threading.RLock()
        self._default_root = Path(_expand(str(default_root)) or DEFAULT_GAMES_ROOT)
        self._cache_path = Path(cache_path) if cache_path else _default_cache_path()
        self._prefer_webview = bool(prefer_webview)
        self._open_browser = browser_opener or webbrowser.open
        self._webview_factory = webview_factory

        self._games: list[dict[str, Any]] = []
        self._by_id: dict[str, dict[str, Any]] = {}
        self._menu: dict[str, Any] = {}
        self._exe_root: Path = self._default_root
        self._source = "empty"
        self._warnings: list[str] = []
        self._running: dict[str, dict[str, Any]] = {}
        self._pending_launch: set[str] = set()
        # Cuentas de juegos: mapa gameId -> plataforma y datos del servidor.
        self._accounts_required: dict[str, str] = {}
        self._robots: dict[str, dict[str, Any]] = {}
        self._server_base: str = ""
        self._station_id: int = 0

        self._load_cache()

    # ── estado público ─────────────────────────────────────────────────────

    @property
    def exe_root(self) -> Path:
        """Carpeta base actual de los juegos."""
        with self._lock:
            return self._exe_root

    @property
    def source(self) -> str:
        """'server' | 'cache' | 'empty' según de dónde salió el catálogo."""
        with self._lock:
            return self._source

    def get_game(self, game_id: str) -> dict[str, Any] | None:
        """Entrada del catálogo por id (copia) o None."""
        with self._lock:
            game = self._by_id.get(str(game_id or "").strip())
            return copy.deepcopy(game) if game else None

    def catalog(self) -> dict[str, Any]:
        """Estado completo del catálogo para `GET /native/games/catalog`."""
        with self._lock:
            games = [self._public_game(game) for game in self._games]
            return {
                "source": self._source,
                "games": games,
                "menu": copy.deepcopy(self._menu),
                "exe_root": str(self._exe_root),
                "warnings": list(self._warnings),
            }

    def _public_game(self, game: dict[str, Any]) -> dict[str, Any]:
        """Entrada del catálogo con la ruta resuelta y si está instalado."""
        public = copy.deepcopy(game)
        try:
            resolved = self._resolve_launch_target(game)
        except ValueError as exc:
            public["resolved_path"] = None
            public["available"] = False
            public["resolve_error"] = str(exc)
            return public
        if resolved["kind"] == "web":
            public["resolved_path"] = resolved.get("url")
            public["available"] = bool(resolved.get("url"))
            public["launch_kind"] = "web"
            return public
        public["resolved_path"] = str(resolved["path"]) if resolved["path"] else None
        public["available"] = bool(resolved["path"])
        public["launch_kind"] = resolved["kind"]
        return public

    # ── catálogo remoto / caché ────────────────────────────────────────────

    def refresh(self, raw_config: dict[str, Any] | None) -> dict[str, Any]:
        self._read_accounts_config(raw_config)
        """Procesa la config del servidor y devuelve el estado del catálogo.

        Si el servidor no manda `client_games_json` válido, conserva el último
        catálogo cacheado (o queda vacío con un aviso).
        """
        raw = raw_config if isinstance(raw_config, dict) else {}
        menu = self._parse_json_object(raw.get("client_menu_json"))
        raw_games = raw.get("client_games_json")
        games: list[dict[str, Any]] | None = None
        warnings: list[str] = []
        if isinstance(raw_games, str) and raw_games.strip():
            try:
                parsed = json.loads(raw_games)
            except ValueError:
                warnings.append("client_games_json no es JSON válido; se usa el catálogo cacheado.")
                parsed = None
            if isinstance(parsed, list):
                games = [entry for entry in parsed if isinstance(entry, dict) and entry.get("id")]
            elif parsed is not None:
                warnings.append("client_games_json no es una lista; se usa el catálogo cacheado.")
        elif isinstance(raw_games, list):
            games = [entry for entry in raw_games if isinstance(entry, dict) and entry.get("id")]

        if games is not None:
            exe_root = self._resolve_root(menu, raw)
            with self._lock:
                self._games = games
                self._by_id = {str(game.get("id")): game for game in games}
                self._menu = menu
                self._exe_root = exe_root
                self._source = "server"
                self._warnings = warnings
            self._save_cache()
            _LOG.info(
                "Catálogo de juegos actualizado: %d juegos (raíz=%s)", len(games), exe_root
            )
            return self.catalog()

        # Sin catálogo del servidor: usar la caché ya cargada.
        with self._lock:
            if self._games:
                self._source = "cache"
                warnings.append(
                    "El servidor no envió el catálogo de juegos; se usa el último guardado."
                )
            else:
                self._source = "empty"
                warnings.append("No hay catálogo de juegos configurado en el servidor.")
            self._warnings = warnings
        return self.catalog()

    def _read_accounts_config(self, raw_config: dict[str, Any] | None) -> None:
        """Guarda el mapa de juegos que requieren cuenta y el server/estación."""
        cfg = raw_config if isinstance(raw_config, dict) else {}
        raw = cfg.get("game_accounts_required_json")
        mapping: dict[str, str] = {}
        if isinstance(raw, str) and raw.strip():
            try:
                import json

                parsed = json.loads(raw)
                if isinstance(parsed, dict):
                    for key, value in parsed.items():
                        if isinstance(key, str) and isinstance(value, str) and key.strip():
                            mapping[key.strip()] = value.strip().lower()
            except (ValueError, TypeError):
                mapping = {}
        self._accounts_required = mapping
        robots_raw = cfg.get("game_accounts_robots_json")
        robots: dict[str, dict[str, Any]] = {}
        if isinstance(robots_raw, str) and robots_raw.strip():
            try:
                import json as _json

                parsed_robots = _json.loads(robots_raw)
                if isinstance(parsed_robots, dict):
                    for key, value in parsed_robots.items():
                        if isinstance(key, str) and isinstance(value, dict):
                            robots[key.strip().lower()] = {
                                "enabled": bool(value.get("enabled", True)),
                                "exe": str(value.get("exe") or "").strip(),
                                "args": str(value.get("args") or "").strip(),
                                "delay_s": float(value.get("delay_s") or 0),
                                "steps": value.get("steps") if isinstance(value.get("steps"), list) else [],
                            }
            except (ValueError, TypeError):
                robots = {}
        self._robots = robots
        base = str(cfg.get("server") or cfg.get("server_url") or "").rstrip("/")
        if base:
            self._server_base = base
        try:
            self._station_id = int(cfg.get("station_id") or 0)
        except (TypeError, ValueError):
            self._station_id = 0

    def _assign_game_account(self, platform: str) -> dict[str, Any]:
        """Pide una cuenta libre al servidor (sin exponer la contraseña a la UI)."""
        if not self._server_base or not self._station_id:
            return {"ok": False, "error": "Falta configuración de servidor o estación."}
        try:
            import json
            import urllib.request

            payload = json.dumps({"station_id": self._station_id, "platform": platform}).encode()
            req = urllib.request.Request(
                self._server_base + "/api/game-accounts/assign-for-station",
                data=payload,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=12) as resp:
                data = json.loads(resp.read().decode() or "{}")
            if isinstance(data, dict) and data.get("ok"):
                return data
            return {"ok": False, "error": "Sin cuentas disponibles."}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"No se pudo pedir la cuenta: {exc}"}

    def _resolve_root(self, menu: dict[str, Any], raw_config: dict[str, Any]) -> Path:
        """Raíz de juegos: menú → config → settings → default."""
        candidates = [
            menu.get("games_root") if isinstance(menu, dict) else None,
            raw_config.get("games_root"),
        ]
        for candidate in candidates:
            if isinstance(candidate, str) and candidate.strip():
                return Path(_expand(candidate))
        return self._default_root

    @staticmethod
    def _parse_json_object(raw: Any) -> dict[str, Any]:
        """Convierte `client_menu_json` (string JSON o dict) en dict."""
        if isinstance(raw, dict):
            return raw
        if isinstance(raw, str) and raw.strip():
            try:
                parsed = json.loads(raw)
            except ValueError:
                _LOG.warning("client_menu_json no es JSON válido; se ignora", exc_info=True)
                return {}
            return parsed if isinstance(parsed, dict) else {}
        return {}

    # ── caché en disco ─────────────────────────────────────────────────────

    def _load_cache(self) -> None:
        """Carga el último catálogo guardado (si existe y es válido)."""
        try:
            data = json.loads(self._cache_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return
        except (OSError, ValueError):
            _LOG.warning("No se pudo leer la caché de juegos %s", self._cache_path, exc_info=True)
            return
        if not isinstance(data, dict):
            return
        games = data.get("games")
        if not isinstance(games, list):
            return
        with self._lock:
            self._games = [game for game in games if isinstance(game, dict) and game.get("id")]
            self._by_id = {str(game.get("id")): game for game in self._games}
            menu = data.get("menu")
            self._menu = menu if isinstance(menu, dict) else {}
            cached_root = data.get("exe_root")
            if isinstance(cached_root, str) and cached_root.strip():
                self._exe_root = Path(_expand(cached_root))
            self._source = "cache"
        _LOG.info("Catálogo de juegos cargado de caché: %d juegos", len(self._games))

    def _save_cache(self) -> None:
        """Guarda el catálogo de forma atómica (nunca rompe el host)."""
        with self._lock:
            payload = json.dumps(
                {
                    "schema_version": CACHE_SCHEMA_VERSION,
                    "saved_at": _now_iso(),
                    "games": self._games,
                    "menu": self._menu,
                    "exe_root": str(self._exe_root),
                },
                ensure_ascii=False,
                separators=(",", ":"),
            )
        temporary = self._cache_path.with_name(self._cache_path.name + f".tmp-{os.getpid()}")
        try:
            self._cache_path.parent.mkdir(parents=True, exist_ok=True)
            with open(temporary, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, self._cache_path)
        except OSError:
            _LOG.error("No se pudo guardar la caché de juegos %s", self._cache_path, exc_info=True)
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                _LOG.debug("No se pudo borrar el temporal de caché de juegos", exc_info=True)

    # ── resolución de rutas ────────────────────────────────────────────────

    def _candidate_path(self, raw_path: Any) -> Path | None:
        """Resuelve una ruta del catálogo contra la raíz de juegos.

        Las rutas relativas deben quedar dentro de la raíz (anti `../..`).
        Las absolutas se respetan tal cual (el admin ya las configuró).
        """
        text = _expand(str(raw_path or ""))
        if not text:
            return None
        path = Path(text)
        if path.is_absolute() or re.match(r"^[A-Za-z]:[\\/]", text):
            return path
        with self._lock:
            root = self._exe_root
        candidate = root / path
        if not _is_inside(candidate, root):
            raise ValueError(f"La ruta relativa sale de la carpeta de juegos: {text}")
        return candidate

    def _working_dir(self, raw_dir: Any, exe: Path) -> Path:
        """Working directory del juego (o la carpeta del exe como fallback)."""
        try:
            candidate = self._candidate_path(raw_dir)
        except ValueError:
            _LOG.warning("workingDir fuera de la raíz de juegos: %r; se usa el del exe", raw_dir)
            candidate = None
        if candidate is not None and candidate.is_dir():
            return candidate
        return exe.parent

    def _resolve_launch_target(self, game: dict[str, Any]) -> dict[str, Any]:
        """Elige ejecutable (principal o alternativo) y arma los datos de lanzamiento."""
        if bool(game.get("isWebUrl")) and str(game.get("webUrl") or "").strip():
            url = _expand(str(game["webUrl"]))
            return {
                "kind": "web",
                "path": None,
                "url": url,
                "arguments": [],
                "working_dir": None,
                "title": str(game.get("title") or "Juego web"),
            }
        attempts = (
            (game.get("exePath"), game.get("arguments"), game.get("workingDir")),
            (game.get("altExePath"), game.get("altArguments"), game.get("altWorkingDir")),
        )
        checked: list[str] = []
        for raw_exe, raw_arguments, raw_workdir in attempts:
            if not raw_exe:
                continue
            candidate = self._candidate_path(raw_exe)
            if candidate is None:
                continue
            checked.append(str(candidate))
            if candidate.is_file():
                return {
                    "kind": "exe",
                    "path": candidate,
                    "url": None,
                    "arguments": _split_arguments(raw_arguments),
                    "working_dir": self._working_dir(raw_workdir, candidate),
                    "title": str(game.get("title") or candidate.stem),
                }
        expected = checked[0] if checked else str(game.get("exePath") or game.get("altExePath") or "")
        return {
            "kind": "exe",
            "path": None,
            "url": None,
            "arguments": [],
            "working_dir": None,
            "title": str(game.get("title") or ""),
            "missing": expected,
        }

    # ── lanzamiento ────────────────────────────────────────────────────────

    def launch(self, game_id: str, *, elevated_ok: bool = True) -> dict[str, Any]:
        """Lanza un juego del catálogo.

        Returns:
            `{ok, game:{id,title,...}, pid, launched_at}` o
            `{ok:False, code, error}` con code en
            `not_found|disabled|already_running|not_installed|unsafe_path|launch_failed`.
        """
        game_key = str(game_id or "").strip()
        if not game_key:
            return {"ok": False, "code": "not_found", "error": "Falta el id del juego."}
        with self._lock:
            game = self._by_id.get(game_key)
            if game is None:
                return {
                    "ok": False,
                    "code": "not_found",
                    "error": f"El juego «{game_key}» no está en el catálogo.",
                }
            if game.get("enabled") is False:
                return {
                    "ok": False,
                    "code": "disabled",
                    "error": f"El juego «{game.get('title') or game_key}» está deshabilitado.",
                }
            if game_key in self._running:
                entry = self._running[game_key]
                return {
                    "ok": False,
                    "code": "already_running",
                    "error": (
                        f"«{game.get('title') or game_key}» ya está en ejecución"
                        + (f" (PID {entry.get('pid')})" if entry.get("pid") else "")
                        + "."
                    ),
                }
            if game_key in self._pending_launch:
                return {
                    "ok": False,
                    "code": "already_running",
                    "error": f"«{game.get('title') or game_key}» se está lanzando en este momento.",
                }
            self._pending_launch.add(game_key)
        try:
            return self._do_launch(game_key, game, elevated_ok=elevated_ok)
        finally:
            with self._lock:
                self._pending_launch.discard(game_key)

    def _do_launch(
        self, game_key: str, game: dict[str, Any], *, elevated_ok: bool
    ) -> dict[str, Any]:
        """Resolución y lanzamiento propiamente dicho (ya validado el id)."""
        try:
            target = self._resolve_launch_target(game)
        except ValueError as exc:
            return {"ok": False, "code": "unsafe_path", "error": str(exc)}

        # Juegos que requieren cuenta: se pide una libre y se inicia sesión.
        platform = self._accounts_required.get(game_key) or self._accounts_required.get(str(game.get("id") or ""))
        account = None
        if platform:
            account = self._assign_game_account(platform)
            if not account or not account.get("ok"):
                return {
                    "ok": False,
                    "code": "no_account",
                    "error": (account or {}).get("error") or "No hay cuentas disponibles para ese juego.",
                }
            robot = {}
            for candidate_id, candidate in (self._robots or {}).items():
                target_platform = str(candidate.get("platform") or candidate_id).lower()
                if target_platform == platform and candidate.get("enabled", True):
                    robot = candidate
                    break
            if not robot:
                robot = self._robots.get(platform) or {}
            try:
                user = str(account.get("username") or "")
                password = str(account.get("password") or "")
                steps = robot.get("steps") or []
                if robot.get("enabled", True):
                    import shlex
                    import subprocess as _sp

                    # 1) lanzar SIEMPRE el ejecutable configurado del robot
                    if robot.get("exe"):
                        from . import launch_util  # type: ignore

                        ok_launch, detail_launch = launch_util.start_program(
                            str(robot.get("exe")), str(robot.get("args") or ""), user, password
                        )
                        log.info("Lanzador del robot %s: %s", platform, detail_launch)
                        if not ok_launch:
                            log.warning("Robot %s: %s", platform, detail_launch)
                    # 2) ejecutar la secuencia de interacción
                    if steps:
                        from . import robot_engine  # type: ignore

                        result = robot_engine.run_steps(steps, user=user, password=password)
                        log.info("Robot %s: ok=%s pasos=%s", platform, result.get("ok"), result.get("executed"))
                        if not result.get("ok"):
                            log.warning("Robot %s avisó: %s", platform, result.get("error"))
                delay = max(0.0, min(60.0, float(robot.get("delay_s") or 0)))
                if delay:
                    import time as _time

                    _time.sleep(delay)
            except Exception as exc:  # noqa: BLE001
                log.warning("Robot de %s falló: %s", platform, exc)

        if target["kind"] == "web":
            return self._launch_web(game, target)
        if not target["path"]:
            missing = target.get("missing") or game.get("exePath") or game.get("altExePath") or ""
            return {
                "ok": False,
                "code": "not_installed",
                "error": f"No se encontró el ejecutable: {missing}",
            }
        exe: Path = target["path"]
        arguments: list[str] = target["arguments"]
        working_dir = target["working_dir"] or exe.parent
        title = str(game.get("title") or exe.stem)

        if bool(game.get("runAsAdmin")):
            if not elevated_ok:
                return {
                    "ok": False,
                    "code": "launch_failed",
                    "error": "El juego requiere permisos de administrador y el host no lo permite.",
                }
            return self._launch_elevated(game, exe, arguments, working_dir, title)

        try:
            popen = subprocess.Popen(
                [str(exe), *arguments],
                cwd=str(working_dir),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                shell=False,
                close_fds=True,
            )
        except (OSError, ValueError) as exc:
            _LOG.error("No se pudo lanzar %s (%s)", exe, exc, exc_info=True)
            return {
                "ok": False,
                "code": "launch_failed",
                "error": f"No se pudo iniciar «{title}»: {exc}",
            }
        launched_at = _now_iso()
        entry = {
            "id": game_key,
            "title": title,
            "pid": int(popen.pid),
            "popen": popen,
            "started_at": launched_at,
            "started_monotonic": time.monotonic(),
            "elevated": False,
            "kind": "exe",
            "exe": str(exe),
            "arguments": arguments,
        }
        with self._lock:
            self._running[game_key] = entry
        _LOG.info(
            "Juego lanzado: %s (id=%s, pid=%s, exe=%s, args=%s, cwd=%s)",
            title,
            game_key,
            popen.pid,
            exe,
            arguments,
            working_dir,
        )
        return {
            "ok": True,
            "game": {
                "id": game_key,
                "title": title,
                "exe": str(exe),
                "kind": "exe",
                "arguments": arguments,
                "working_dir": str(working_dir),
            },
            "pid": int(popen.pid),
            "launched_at": launched_at,
        }

    def _launch_elevated(
        self,
        game: dict[str, Any],
        exe: Path,
        arguments: list[str],
        working_dir: Path,
        title: str,
    ) -> dict[str, Any]:
        """Lanza con ShellExecute "runas" (UAC). No expone PID."""
        import ctypes

        try:
            shell32 = ctypes.WinDLL("shell32", use_last_error=True)
            shell32.ShellExecuteW.argtypes = (
                ctypes.c_void_p,
                ctypes.c_wchar_p,
                ctypes.c_wchar_p,
                ctypes.c_wchar_p,
                ctypes.c_wchar_p,
                ctypes.c_int,
            )
            shell32.ShellExecuteW.restype = ctypes.c_void_p
            parameters = subprocess.list2cmdline(arguments) if arguments else None
            result = shell32.ShellExecuteW(
                None,
                "runas",
                str(exe),
                parameters,
                str(working_dir),
                1,  # SW_SHOWNORMAL
            )
            code = int(result or 0)
        except (OSError, ValueError) as exc:
            _LOG.error("Falló ShellExecute runas para %s: %s", exe, exc, exc_info=True)
            return {
                "ok": False,
                "code": "launch_failed",
                "error": f"No se pudo lanzar «{title}» como administrador: {exc}",
            }
        if code <= 32:
            _LOG.warning("ShellExecute runas devolvió %s para %s (¿UAC cancelado?)", code, exe)
            return {
                "ok": False,
                "code": "launch_failed",
                "error": (
                    f"No se pudo lanzar «{title}» como administrador "
                    f"(código {code}; puede haberse cancelado el UAC)."
                ),
            }
        launched_at = _now_iso()
        game_key = str(game.get("id"))
        entry = {
            "id": game_key,
            "title": title,
            "pid": None,
            "popen": None,
            "started_at": launched_at,
            "started_monotonic": time.monotonic(),
            "elevated": True,
            "kind": "exe",
            "exe": str(exe),
            "arguments": arguments,
        }
        with self._lock:
            self._running[game_key] = entry
        _LOG.info("Juego lanzado como administrador: %s (exe=%s)", title, exe)
        return {
            "ok": True,
            "game": {
                "id": game_key,
                "title": title,
                "exe": str(exe),
                "kind": "exe",
                "arguments": arguments,
                "working_dir": str(working_dir),
                "elevated": True,
            },
            "pid": None,
            "launched_at": launched_at,
        }

    def _launch_web(self, game: dict[str, Any], target: dict[str, Any]) -> dict[str, Any]:
        """Abre un juego web en ventana WebView2 (si hay factory) o navegador."""
        url = str(target.get("url") or "").strip()
        title = str(target.get("title") or game.get("title") or "Juego web")
        if not url:
            return {
                "ok": False,
                "code": "not_installed",
                "error": f"El juego web «{title}» no tiene URL configurada.",
            }
        method = ""
        if self._prefer_webview and self._webview_factory is not None:
            try:
                if self._webview_factory(title, url):
                    method = "webview"
            except Exception:  # noqa: BLE001 - si falla, se usa el navegador
                _LOG.warning("No se pudo abrir el juego web en WebView2", exc_info=True)
        if not method:
            try:
                self._open_browser(url)
                method = "browser"
            except Exception:  # noqa: BLE001
                _LOG.error("No se pudo abrir el juego web %s", url, exc_info=True)
                return {
                    "ok": False,
                    "code": "launch_failed",
                    "error": f"No se pudo abrir «{title}» en el navegador.",
                }
        launched_at = _now_iso()
        game_key = str(game.get("id"))
        with self._lock:
            self._running[game_key] = {
                "id": game_key,
                "title": title,
                "pid": None,
                "popen": None,
                "started_at": launched_at,
                "started_monotonic": time.monotonic(),
                "elevated": False,
                "kind": "web",
                "url": url,
            }
        _LOG.info("Juego web abierto (%s): %s -> %s", method, title, url)
        return {
            "ok": True,
            "game": {"id": game_key, "title": title, "kind": "web", "url": url},
            "pid": None,
            "launched_at": launched_at,
            "method": method,
        }

    # ── parada / procesos vivos ────────────────────────────────────────────

    def stop(self, game_id: str) -> dict[str, Any]:
        """Detiene el proceso lanzado: terminate y `kill` a los 5 s."""
        game_key = str(game_id or "").strip()
        with self._lock:
            entry = self._running.get(game_key)
        if entry is None:
            return {
                "ok": False,
                "code": "not_running",
                "error": f"El juego «{game_key}» no está corriendo (según este host).",
            }
        popen = entry.get("popen")
        title = entry.get("title") or game_key
        if popen is None:
            with self._lock:
                self._running.pop(game_key, None)
            message = (
                "Proceso elevado o ventana web: el host no puede cerrarlo automáticamente."
            )
            _LOG.info("Juego quitado del registro (sin proceso controlable): %s", title)
            return {
                "ok": True,
                "id": game_key,
                "pid": entry.get("pid"),
                "title": title,
                "stopped": False,
                "message": message,
            }
        forced = False
        try:
            if popen.poll() is None:
                popen.terminate()
                try:
                    popen.wait(timeout=KILL_TIMEOUT_S)
                except subprocess.TimeoutExpired:
                    forced = True
                    _LOG.warning("«%s» no cerró en %.0fs; se fuerza kill", title, KILL_TIMEOUT_S)
                    popen.kill()
                    try:
                        popen.wait(timeout=3.0)
                    except subprocess.TimeoutExpired:
                        _LOG.error("«%s» sigue vivo después de kill", title)
        except OSError:
            _LOG.warning("Error terminando «%s»", title, exc_info=True)
        with self._lock:
            self._running.pop(game_key, None)
        _LOG.info("Juego detenido: %s (pid=%s, forzado=%s)", title, entry.get("pid"), forced)
        return {
            "ok": True,
            "id": game_key,
            "pid": entry.get("pid"),
            "title": title,
            "stopped": True,
            "forced": forced,
        }

    def running(self) -> list[dict[str, Any]]:
        """Juegos en ejecución; descarta los procesos que ya terminaron."""
        now = time.monotonic()
        finished: list[str] = []
        result: list[dict[str, Any]] = []
        with self._lock:
            entries = list(self._running.items())
        for game_key, entry in entries:
            popen = entry.get("popen")
            if popen is not None:
                exit_code = popen.poll()
                if exit_code is not None:
                    finished.append(game_key)
                    _LOG.info(
                        "El juego %s terminó solo (código %s)", entry.get("title"), exit_code
                    )
                    continue
            started = float(entry.get("started_monotonic") or now)
            result.append(
                {
                    "id": game_key,
                    "pid": entry.get("pid"),
                    "title": entry.get("title") or game_key,
                    "started_at": entry.get("started_at"),
                    "elapsed_s": round(max(0.0, now - started), 1),
                    "kind": entry.get("kind") or "exe",
                    "elevated": bool(entry.get("elevated")),
                    "exe": entry.get("exe"),
                }
            )
        if finished:
            with self._lock:
                for game_key in finished:
                    self._running.pop(game_key, None)
        result.sort(key=lambda item: str(item.get("started_at") or ""))
        return result

    def close(self, *, kill_games: bool = False) -> None:
        """Limpia el estado al apagar el host. Por defecto NO mata juegos."""
        if kill_games:
            for game_key in [item["id"] for item in self.running()]:
                self.stop(game_key)
        with self._lock:
            self._running.clear()
        _LOG.debug("Lanzador de juegos cerrado (kill_games=%s)", kill_games)

    def update_games_local(self, games: list[dict[str, Any]]) -> dict[str, Any]:
        """Actualiza el catálogo en memoria y en la caché local (orden/favoritos).

        Lo usa el menú cuando el servidor no responde al guardar el orden de los
        juegos: el cambio queda visible en esta PC hasta la próxima sincronización.
        """
        if not isinstance(games, list):
            raise ValueError("games debe ser una lista de objetos")
        clean = [copy.deepcopy(game) for game in games if isinstance(game, dict) and game.get("id")]
        with self._lock:
            self._games = clean
            self._by_id = {str(game.get("id")): game for game in clean}
        self._save_cache()
        _LOG.info("Catálogo de juegos actualizado localmente: %d juegos", len(clean))
        return {"games": len(clean)}

    # ── escaneo de carpeta ─────────────────────────────────────────────────

    def scan(self, path: str | Path | None = None, *, max_depth: int = MAX_SCAN_DEPTH) -> dict[str, Any]:
        """Busca .exe e index.html hasta `max_depth` niveles (no instala nada)."""
        root = self._scan_root(path)
        if root is None:
            return {
                "ok": False,
                "code": "invalid_path",
                "error": "La carpeta indicada no existe o no es un directorio.",
            }
        depth_limit = max(1, min(6, int(max_depth or MAX_SCAN_DEPTH)))
        candidates: list[dict[str, Any]] = []
        truncated = False
        failures = 0
        try:
            for current, dirnames, filenames in os.walk(root, topdown=True, onerror=self._on_walk_error):
                try:
                    relative_dir = Path(current).relative_to(root)
                except ValueError:
                    relative_dir = Path()
                depth = len(relative_dir.parts)
                if depth >= depth_limit:
                    dirnames[:] = []
                else:
                    dirnames[:] = [
                        directory
                        for directory in dirnames
                        if not directory.startswith(".") and directory.lower() not in _SKIP_DIRECTORIES
                    ]
                for filename in filenames:
                    lower = filename.lower()
                    if lower.endswith(".exe"):
                        kind = "exe"
                    elif lower in _WEB_INDEX_NAMES:
                        kind = "web"
                    else:
                        continue
                    full_path = Path(current) / filename
                    if len(candidates) >= MAX_SCAN_RESULTS:
                        truncated = True
                        break
                    candidates.append(self._scan_candidate(root, full_path, kind))
                if truncated:
                    break
        except OSError:
            _LOG.error("Error escaneando la carpeta de juegos %s", root, exc_info=True)
            failures += 1
        candidates.sort(key=lambda item: (item["kind"] != "exe", item["rel_path"].casefold()))
        _LOG.info("Escaneo de juegos en %s: %d candidatos", root, len(candidates))
        return {
            "ok": True,
            "path": str(root),
            "exe_root": str(self.exe_root),
            "count": len(candidates),
            "candidates": candidates,
            "truncated": truncated,
            "warnings": [] if candidates else ["No se encontraron ejecutables ni index.html."],
            "errors": failures,
        }

    def _scan_root(self, path: str | Path | None) -> Path | None:
        """Valida la carpeta a escanear (relativa a la raíz de juegos o absoluta)."""
        if path is None or str(path).strip() == "":
            with self._lock:
                root = self._exe_root
            try:
                return root if root.is_dir() else None
            except OSError:
                return None
        text = _expand(str(path))
        try:
            candidate = self._candidate_path(text)
        except ValueError as exc:
            _LOG.warning("Escaneo rechazado: %s", exc)
            return None
        if candidate is None:
            return None
        try:
            return candidate.resolve() if candidate.is_dir() else None
        except OSError:
            return None

    @staticmethod
    def _on_walk_error(error: OSError) -> None:
        """Permisos denegados en una subcarpeta: se ignora y se sigue."""
        _LOG.debug("Carpeta inaccesible durante el escaneo: %s", error)

    def _scan_candidate(self, root: Path, full_path: Path, kind: str) -> dict[str, Any]:
        """Arma la entrada de un candidato del escaneo."""
        try:
            relative = full_path.relative_to(root).as_posix()
        except ValueError:
            relative = full_path.name
        if kind == "exe":
            title = _game_title_from_path(full_path)
            exe_path = str(full_path)
        else:
            parent = full_path.parent
            title = parent.name
            if title.lower() in {"dist", "build", "public", "www", "html"} and parent != root:
                title = parent.parent.name or title
            exe_path = str(full_path)
        try:
            size_mb = round(full_path.stat().st_size / (1024 * 1024), 2)
        except OSError:
            size_mb = 0.0
        return {
            "title": title,
            "exePath": exe_path,
            "rel_path": relative,
            "kind": kind,
            "size_mb": size_mb,
            "folder": full_path.parent.name,
        }
