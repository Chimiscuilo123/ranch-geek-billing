"""Configuración del cliente (propia, sin `pydantic-settings` ni el `.env` del servidor).

Orden de precedencia (gana el último):
    defaults  ->  config/cliente.json  ->  %LOCALAPPDATA%/RanchGeekBilling/cliente.json  ->  argumentos CLI

Esto corrige un problema del cliente viejo: `shared/api_client.py` importaba `config.py`
(el del servidor) y por lo tanto cada PC cargaba el `.env` con `DB_PASSWORD` y `SECRET_KEY`.
"""

from __future__ import annotations

import ipaddress
import json
import logging
import os
import re
import socket
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

APP_NAME = "RanchGeekBilling"

def _app_root() -> Path:
    """Raíz de datos: RANCHGEEK_HOME (modo congelado) o la carpeta del código."""
    env_home = os.environ.get("RANCHGEEK_HOME")
    if env_home:
        return Path(env_home).expanduser().resolve()
    return Path(__file__).resolve().parents[1]


ROOT = _app_root()
UI_DIR = ROOT / "ui"
CONFIG_DIR = ROOT / "config"
LOG_DIR = ROOT / "logs"

DEFAULT_SERVER_PORT = 8060
DEFAULT_MONITOR_PORT = 10099

# Hostname simple (RFC 1123): letras/dígitos/guiones separados por puntos.
_HOSTNAME_RE = re.compile(
    r"(?=.{1,253}$)"
    r"[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
    r"(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*"
)


def local_app_dir() -> Path:
    """%LOCALAPPDATA%/RanchGeekBilling, con fallback a la carpeta del usuario."""
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
    root = Path(base) if base else Path.home()
    d = root / APP_NAME
    try:
        d.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    return d


@dataclass
class KioskSettings:
    enabled: bool = True
    block_win: bool = True
    block_alt_f4: bool = True
    block_alt_tab: bool = True
    block_ctrl_esc: bool = True
    block_ctrl_shift_esc: bool = True
    block_ctrl_alt_del: bool = True
    block_alt_esc: bool = True
    block_alt_space: bool = True
    disable_taskmgr: bool = True
    always_on_top: bool = False
    always_behind: bool = True
    respect_taskbar: bool = False
    cover_taskbar: bool = True
    minimize_to_taskbar: bool = True
    minimize_action: str = "mini"
    block_minimize: bool = True
    block_close_button: bool = True
    fullscreen: bool = True
    hidden_drives: list[str] = field(default_factory=list)

    @classmethod
    def from_dict(cls, data: dict[str, Any] | None) -> "KioskSettings":
        data = data or {}
        out = cls()
        for f in out.__dataclass_fields__:
            if f not in data:
                continue
            if f == "hidden_drives" and isinstance(data[f], (list, tuple)):
                out.hidden_drives = [
                    str(letter).strip().upper()
                    for letter in data[f]
                    if len(str(letter).strip()) == 1
                ]
            elif isinstance(data[f], bool):
                setattr(out, f, data[f])
            elif isinstance(data[f], str):
                setattr(out, f, data[f])
        return out


@dataclass
class ClientSettings:
    # identidad de la estación
    station_id: int = 0
    station_name: str = ""
    # red
    server_url: str = ""
    monitor_port: int = DEFAULT_MONITOR_PORT
    frame_port: int = 9987          # vista previa HTTP para el administrador
    allow_scan: bool = True
    # ejecución
    dev: bool = False
    demo: bool = False
    browser: bool = False
    host_port: int = 0                 # 0 = puerto libre asignado por el SO
    # comportamiento
    kiosk: KioskSettings = field(default_factory=KioskSettings)
    capture_fps: int = 3
    capture_quality: int = 55
    capture_max_width: int = 1024
    idle_pause_seconds: int = 30

    # ── identidad ──────────────────────────────────────────────────────────
    @property
    def effective_name(self) -> str:
        if self.station_name:
            return self.station_name
        try:
            return socket.gethostname().split(".")[0]
        except OSError:
            return "PC"

    def public(self) -> dict[str, Any]:
        """Lo que la UI puede ver (sin secretos ni rutas)."""
        if self.dev:
            mode = "dev"
        elif self.demo:
            mode = "demo"
        else:
            mode = "kiosk"
        return {
            "station": {"id": self.station_id, "name": self.effective_name},
            "server": self.server_url,
            "monitor_port": self.monitor_port,
            "version": _version(),
            "build": build_stamp(),
            "platform": "windows",
            "app_mode": mode,
            "demo": bool(self.demo),
        }


def _version() -> str:
    try:
        return (ROOT / "VERSION").read_text(encoding="utf-8").strip()
    except OSError:
        return "1.1.1-beta"


def version() -> str:
    """Etiqueta única de versión visible en UI y barra de título."""
    return _version()


def build_stamp() -> str:
    """Marca de compilación: fecha del .exe (o "dev" si corre desde el código).

    Sirve para saber con certeza qué build está instalado en una PC, mirando
    `host.log` o `GET /native/config`.
    """
    try:
        import sys
        import time

        if getattr(sys, "frozen", False):
            exe = Path(sys.executable)
            return time.strftime("%Y%m%d-%H%M", time.localtime(exe.stat().st_mtime))
    except Exception:  # noqa: BLE001 - la marca nunca debe romper el arranque
        pass
    return "dev"


# ────────────────────────────────────────── carga ──────────────────────────

def _read_json(path: Path) -> dict[str, Any]:
    try:
        with path.open("r", encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _merge(dst: dict[str, Any], src: dict[str, Any]) -> dict[str, Any]:
    for k, v in src.items():
        if isinstance(v, dict) and isinstance(dst.get(k), dict):
            _merge(dst[k], v)
        else:
            dst[k] = v
    return dst


def load_config_file() -> dict[str, Any]:
    """config/cliente.json (del repo) + %LOCALAPPDATA% (de la PC)."""
    data = _read_json(CONFIG_DIR / "cliente.json")
    _merge(data, _read_json(local_app_dir() / "cliente.json"))
    return data


def save_local(overrides: dict[str, Any]) -> None:
    """Guarda overrides por PC (ej: station_id asignado por el servidor)."""
    path = local_app_dir() / "cliente.json"
    current = _read_json(path)
    _merge(current, overrides)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(current, indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)
    except OSError:
        pass


def load_settings(cli: dict[str, Any] | None = None) -> ClientSettings:
    raw = load_config_file()
    settings = ClientSettings(
        station_id=int(raw.get("station_id") or 0),
        station_name=str(raw.get("station_name") or ""),
        server_url=str(raw.get("server_url") or ""),
        monitor_port=int(raw.get("monitor_port") or DEFAULT_MONITOR_PORT),
        allow_scan=bool(raw.get("allow_scan", True)),
        capture_fps=int(raw.get("capture_fps") or 3),
        capture_quality=int(raw.get("capture_quality") or 55),
        capture_max_width=int(raw.get("capture_max_width") or 1024),
        idle_pause_seconds=int(raw.get("idle_pause_seconds") or 30),
        kiosk=KioskSettings.from_dict(raw.get("kiosk")),
    )

    cli = cli or {}
    if cli.get("station_name"):
        settings.station_name = str(cli["station_name"])
    if cli.get("station_id") is not None:
        settings.station_id = int(cli["station_id"])
    if cli.get("server"):
        settings.server_url = _normalize_server(str(cli["server"]))
    if cli.get("dev"):
        settings.dev = True
    if cli.get("demo"):
        settings.demo = True
    if cli.get("browser"):
        settings.browser = True
    if cli.get("no_kiosk"):
        settings.kiosk.enabled = False
    if cli.get("host_port") is not None:
        settings.host_port = int(cli["host_port"])

    # El modo dev nunca activa kiosco (sería imposible de depurar).
    if settings.dev:
        settings.kiosk.enabled = False

    # El modo demo es de sólo prueba: no bloquea nada, no escribe en el registro,
    # no captura la pantalla ni inyecta input, y no escanea la red.
    if settings.demo:
        settings.kiosk.enabled = False
        settings.allow_scan = False
        for attr in ("block_win", "block_alt_f4", "block_alt_tab", "block_ctrl_esc",
                     "block_ctrl_shift_esc", "block_alt_esc", "block_alt_space",
                     "disable_taskmgr", "always_on_top"):
            setattr(settings.kiosk, attr, False)

    if settings.server_url:
        settings.server_url = _normalize_server(settings.server_url)
    return settings


def _normalize_server(url: str) -> str:
    """Normaliza la URL del servidor (compatible con el formato viejo).

    Acepta "192.168.0.93", "192.168.0.93:8060" y "http://192.168.0.93:8060".
    Ante un valor inválido devuelve "" para no romper el arranque.
    """
    try:
        return normalize_server_url(url)
    except ValueError:
        logging.getLogger(__name__).warning("URL de servidor inválida en la config: %r", url)
        return ""


def normalize_server_url(raw: object) -> str:
    """Valida y normaliza la URL base del servidor de facturación.

    Acepta IP o hostname con puerto opcional (default 8060) y esquema opcional
    (http por defecto). Rechaza rutas, credenciales y puertos fuera de rango.

    Raises:
        ValueError: si el formato no es válido.
    """
    text = str(raw or "").strip()
    if not text:
        return ""
    if "://" not in text:
        text = "http://" + text
    parsed = urlsplit(text)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("El servidor debe empezar con http:// o https://.")
    if parsed.username or parsed.password:
        raise ValueError("La URL del servidor no debe incluir usuario ni contraseña.")
    host = parsed.hostname
    if not host:
        raise ValueError("Falta el host o la IP del servidor.")
    if parsed.path not in ("", "/") or parsed.query or parsed.fragment:
        raise ValueError("La URL del servidor no debe incluir ruta ni parámetros.")
    try:
        ipaddress.ip_address(host)
    except ValueError:
        if not _HOSTNAME_RE.fullmatch(host):
            raise ValueError(
                "El host del servidor no es una IP ni un nombre válido."
            ) from None
    try:
        port = parsed.port
    except ValueError:
        raise ValueError("El puerto del servidor no es válido.") from None
    if port is None:
        port = DEFAULT_SERVER_PORT
    if not 1 <= port <= 65535:
        raise ValueError("El puerto del servidor debe estar entre 1 y 65535.")
    return f"{parsed.scheme}://{host}:{port}"


