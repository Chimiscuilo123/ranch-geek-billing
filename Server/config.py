from pydantic_settings import BaseSettings
from pydantic import Field, field_validator
from functools import lru_cache
from pathlib import Path
import os
import secrets
import warnings

_INSECURE_DEFAULT_KEY = "cybercafe-pro-secret-key-change-in-production"


def _app_root() -> Path:
    """Raíz de datos: RANCHGEEK_HOME (modo congelado) o la carpeta del código."""
    env_home = os.environ.get("RANCHGEEK_HOME")
    if env_home:
        return Path(env_home).expanduser().resolve()
    return Path(__file__).resolve().parent


APP_ROOT = _app_root()


def _load_or_create_local_secret() -> str:
    """Provide a stable secret for local installs that do not use .env yet."""
    secret_file = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "RanchGeekBilling" / "server_secret.key"
    try:
        existing = secret_file.read_text(encoding="utf-8").strip()
        if len(existing) >= 32:
            return existing
    except OSError:
        pass
    generated = secrets.token_urlsafe(48)
    try:
        secret_file.parent.mkdir(parents=True, exist_ok=True)
        secret_file.write_text(generated, encoding="utf-8")
    except OSError:
        # The key still remains random for this process if the disk is readonly.
        pass
    return generated


class Settings(BaseSettings):
    APP_NAME: str = "Ranch-Geek Billing"
    APP_VERSION: str = "1.1.1-beta"

    # Database
    DB_HOST: str = "localhost"
    DB_PORT: int = 5432
    DB_NAME: str = "cybercafe"
    DB_USER: str = "postgres"
    DB_PASSWORD: str = ""

    # Server
    SERVER_HOST: str = "0.0.0.0"
    SERVER_PORT: int = 8060
    BEACON_PORT: int = 34290
    CLIENT_PREVIEW_PORT: int = 9987
    CLIENT_MONITOR_PORT: int = 10099

    # CORS — comma-separated list of allowed origins
    ALLOWED_ORIGINS: str = "http://localhost:8060,http://127.0.0.1:8060"

    # Auth
    SECRET_KEY: str = Field(default_factory=_load_or_create_local_secret)
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 1440

    # Pricing
    DEFAULT_RATE_PER_HOUR: float = 1500.0
    CURRENCY: str = "ARS"

    # Cyber
    TOTAL_STATIONS: int = 20

    @field_validator("SECRET_KEY")
    @classmethod
    def secret_key_must_be_changed(cls, v: str) -> str:
        if v == _INSECURE_DEFAULT_KEY:
            warnings.warn(
                "SECRET_KEY used the legacy insecure default; generating a local replacement.",
                stacklevel=2,
            )
            return _load_or_create_local_secret()
        return v

    @property
    def allowed_origins_list(self) -> list[str]:
        return [o.strip() for o in self.ALLOWED_ORIGINS.split(",") if o.strip()]

    @property
    def DATABASE_URL(self) -> str:
        return f"postgresql+asyncpg://{self.DB_USER}:{self.DB_PASSWORD}@{self.DB_HOST}:{self.DB_PORT}/{self.DB_NAME}"

    @property
    def DATABASE_URL_SYNC(self) -> str:
        return f"postgresql+psycopg2://{self.DB_USER}:{self.DB_PASSWORD}@{self.DB_HOST}:{self.DB_PORT}/{self.DB_NAME}"

    class Config:
        env_file = str(APP_ROOT / ".env")
        env_file_encoding = "utf-8"


@lru_cache()
def get_settings() -> Settings:
    return Settings()

def apply_network_config(db_path: str) -> dict:
    """Aplica los puertos guardados en system_config (los edita el admin).

    Devuelve el dict de valores aplicados. Se llama antes de abrir sockets,
    así el cambio hecho en Configuración → Red toma efecto al reiniciar.
    """
    import sqlite3
    from pathlib import Path as _Path

    keys = {
        "server_port": "SERVER_PORT",
        "beacon_port": "BEACON_PORT",
        "client_preview_port": "CLIENT_PREVIEW_PORT",
        "client_monitor_port": "CLIENT_MONITOR_PORT",
    }
    applied = {}
    path = _Path(db_path)
    if not path.is_file():
        return applied
    try:
        con = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=5)
        try:
            cur = con.execute("SELECT key, value FROM system_config")
            values = {k: v for k, v in cur.fetchall()}
        finally:
            con.close()
    except Exception:  # noqa: BLE001
        return applied
    s = get_settings()
    for key, attr in keys.items():
        raw = values.get(key)
        if not raw:
            continue
        try:
            port = int(str(raw).strip())
        except ValueError:
            continue
        if 1 <= port <= 65535:
            setattr(s, attr, port)
            applied[key] = port
    return applied
