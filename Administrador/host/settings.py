"""Configuración del host del administrador.

Precedencia: defaults → config/admin.json → %LOCALAPPDATA%/RanchGeekBilling/admin.json → CLI.
"""

from __future__ import annotations

import json
import os
import socket
from dataclasses import dataclass
from pathlib import Path
from typing import Any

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
# Puerto fijo del host local del administrador. Además de evitar colisiones con
# el API, mantiene el mismo origen para que la sesión del panel sobreviva al
# cerrar y volver a abrir el administrador desde la bandeja.
DEFAULT_ADMIN_HOST_PORT = 8765
SERVER_CONFIG_NAME = "server_config.json"
ADMIN_BEHAVIOR_NAME = "admin_behavior.json"
ADMIN_BEHAVIOR_DEFAULT = {
    "close_action": "cash_close",
    "logout_action": "cash_close",
    "minimize_action": "tray",
}
_ADMIN_BEHAVIOR_VALUES = {
    "close_action": {"cash_close", "minimize", "close"},
    "logout_action": {"cash_close", "close"},
    "minimize_action": {"tray", "taskbar"},
}


def server_config_path() -> Path:
    """Archivo de caja remota: RANCHGEEK_HOME/carpeta del .exe."""
    return ROOT / SERVER_CONFIG_NAME


def local_app_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
    root = Path(base) if base else Path.home()
    d = root / APP_NAME
    try:
        d.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    return d


@dataclass
class AdminSettings:
    server_url: str = ""
    allow_scan: bool = True
    dev: bool = False
    demo: bool = False
    browser: bool = False
    host_port: int = DEFAULT_ADMIN_HOST_PORT
    lan: bool = False            # panel accesible desde el celular (0.0.0.0)
    public_url: str = ""        # URL base propia para el panel (dominio/VPN)
    station_id: int = 0          # no se usa en el admin; discovery.py lo referencia
    operator_name: str = ""
    cash_register_mode: str = "server"
    cash_register_name: str = ""
    cash_register_sector: str = ""

    @property
    def effective_name(self) -> str:
        if self.operator_name:
            return self.operator_name
        try:
            return socket.gethostname().split(".")[0]
        except OSError:
            return "Admin"

    def public(self) -> dict[str, Any]:
        if self.dev:
            mode = "dev"
        elif self.demo:
            mode = "demo"
        else:
            mode = "prod"
        return {
            "server": self.server_url,
            "version": _version(),
            "app_mode": mode,
            "demo": bool(self.demo),
            "host": self.effective_name,
            "cash_register_mode": self.cash_register_mode,
            "cash_register_name": self.cash_register_name,
            "cash_register_sector": self.cash_register_sector,
            "lan": bool(self.lan),
            "public_url": self.public_url,
        }


def _version() -> str:
    try:
        return (ROOT / "VERSION").read_text(encoding="utf-8").strip()
    except OSError:
        return "1.1.1-beta"


def version() -> str:
    """Etiqueta única de versión visible en UI y barra de título."""
    return _version()


def _read_json(path: Path) -> dict[str, Any]:
    try:
        with path.open("r", encoding="utf-8-sig") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def normalize_admin_behavior(data: Any) -> dict[str, str]:
    raw = data if isinstance(data, dict) else {}
    out = dict(ADMIN_BEHAVIOR_DEFAULT)
    for key, allowed in _ADMIN_BEHAVIOR_VALUES.items():
        value = str(raw.get(key) or "").strip().lower()
        if value in allowed:
            out[key] = value
    return out


def load_admin_behavior() -> dict[str, str]:
    """Comportamiento de esta PC del administrador (bandeja/cierre/corte)."""
    return normalize_admin_behavior(_read_json(local_app_dir() / ADMIN_BEHAVIOR_NAME))


def save_admin_behavior(data: Any) -> dict[str, str]:
    behavior = normalize_admin_behavior(data)
    path = local_app_dir() / ADMIN_BEHAVIOR_NAME
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(behavior, indent=2, ensure_ascii=False), encoding="utf-8")
    return behavior


def load_config_file() -> dict[str, Any]:
    data = _read_json(CONFIG_DIR / "admin.json")
    data.update(_read_json(local_app_dir() / "admin.json"))
    return data


def _normalize_server(url: str) -> str:
    url = url.strip().rstrip("/")
    if not url:
        return ""
    if not url.startswith(("http://", "https://")):
        url = "http://" + url
    head = url.split("://", 1)[0]
    hostpart = url[len(head) + 3:]
    if hostpart and ":" not in hostpart.split("/")[0]:
        url = f"{head}://{hostpart}:{DEFAULT_SERVER_PORT}"
    return url.rstrip("/")


def load_server_config_data() -> dict[str, Any]:
    """Datos de caja remota (server_config.json), priorizando %LOCALAPPDATA%."""
    for path in (
        local_app_dir() / SERVER_CONFIG_NAME,
        ROOT / SERVER_CONFIG_NAME,
        CONFIG_DIR / SERVER_CONFIG_NAME,
    ):
        data = _read_json(path)
        if data:
            return data
    return {}


def load_server_config() -> str:
    """Lee server_config.json (caja remota).

    El endpoint /native/server-config lo escribe en %LOCALAPPDATA%, pero antes
    sólo se leía desde la carpeta de la app: al reiniciar se perdía el modo
    caja. Ahora se revisan las tres ubicaciones, empezando por la de usuario.
    """
    return _normalize_server(str(load_server_config_data().get("server_url") or ""))


def load_settings(cli: dict[str, Any] | None = None) -> AdminSettings:
    raw = load_config_file()
    file_server = load_server_config()
    cash_config = load_server_config_data()
    server_url = file_server or _normalize_server(
        str(raw.get("server_url") or "")
    )
    if not server_url:
        server_url = f"http://127.0.0.1:{DEFAULT_SERVER_PORT}"
    settings = AdminSettings(
        server_url=server_url,
        # Caja remota: si server_config.json fija el servidor, no escanear la LAN.
        allow_scan=bool(raw.get("allow_scan", True)) and not bool(file_server),
        operator_name=str(raw.get("operator_name") or ""),
        cash_register_mode=str(cash_config.get("cash_register_mode") or "server"),
        cash_register_name=str(cash_config.get("cash_register_name") or ""),
        cash_register_sector=str(cash_config.get("cash_register_sector") or ""),
        lan=bool(raw.get("lan", False)),
        public_url=str(raw.get("public_url") or "").strip(),
    )
    cli = cli or {}
    if cli.get("server"):
        settings.server_url = _normalize_server(str(cli["server"]))
    if cli.get("dev"):
        settings.dev = True
    if cli.get("demo"):
        settings.demo = True
        settings.allow_scan = False
    if cli.get("browser"):
        settings.browser = True
    if cli.get("host_port") is not None:
        requested = int(cli.get("host_port") or 0)
        settings.host_port = requested or DEFAULT_ADMIN_HOST_PORT
    return settings




def save_lan_flag(enabled: bool) -> None:
    """Guarda el flag lan en %LOCALAPPDATA%/RanchGeekBilling/admin.json."""
    path = local_app_dir() / "admin.json"
    data = _read_json(path)
    data["lan"] = bool(enabled)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass


TOKEN_FILE_NAME = "host_token.txt"


def load_host_token() -> str:
    """Token estable del panel: sobrevive a reinicios para que el enlace no caduque."""
    path = local_app_dir() / TOKEN_FILE_NAME
    try:
        token = path.read_text(encoding="utf-8").strip()
    except OSError:
        token = ""
    if len(token) >= 20:
        return token
    import secrets

    token = secrets.token_urlsafe(32)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(token, encoding="utf-8")
    except OSError:
        pass
    return token


def save_public_url(url: str) -> None:
    path = local_app_dir() / "admin.json"
    data = _read_json(path)
    data["public_url"] = str(url or "").strip()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass
