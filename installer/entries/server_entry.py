"""Punto de entrada congelado del SERVIDOR Ranch-Geek (FastAPI + SQLite).

- Normal: ``RanchGeekServidor.exe [--host H] [--port P]`` levanta uvicorn.
- Instalación: ``RanchGeekServidor.exe --setup setup.json`` aplica la config
  inicial y el usuario administrador, y termina con código 0 (sin ventana ni
  servidor). Cualquier error sale con código 1 y un mensaje claro.

En modo congelado la raíz de datos es la carpeta del .exe (``RANCHGEEK_HOME``):
ahí viven ``cybercafe.db``, ``logs``, ``static``, ``assets`` y ``.env``.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import sys
from pathlib import Path

log = logging.getLogger("RanchGeekServidor")

_CONFIG_KEYS = (
    "business_name",
    "currency",
    "currency_symbol",
    "default_rate_per_hour",
    "fallback_rate_per_hour",
    "fallback_engine",
    "cash_register_mode",
    "cash_register_name",
    "cash_register_sector",
)


def _application_dir() -> Path:
    """Carpeta de la app: la del .exe (congelado) o ``Server/`` en el repo."""
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[2] / "Server"


def _bootstrap() -> Path:
    """Fija RANCHGEEK_HOME/chdir antes de importar backend/config."""
    home = _application_dir()
    os.environ["RANCHGEEK_HOME"] = str(home)
    try:
        os.chdir(home)
    except OSError:
        pass
    if not getattr(sys, "frozen", False) and str(home) not in sys.path:
        sys.path.insert(0, str(home))
    return home


def _configure_logging() -> None:
    # Compilado sin consola (--noconsole) sys.stdout es None: el log va solo al
    # archivo para no romper el arranque.
    handlers: list[logging.Handler] = []
    if sys.stdout is not None:
        handlers.append(logging.StreamHandler(sys.stdout))
    try:
        from logging.handlers import RotatingFileHandler

        logs_dir = Path(os.environ.get("RANCHGEEK_HOME") or Path.cwd()) / "logs"
        logs_dir.mkdir(parents=True, exist_ok=True)
        handlers.append(
            RotatingFileHandler(
                logs_dir / "servidor.log",
                maxBytes=5 * 1024 * 1024,
                backupCount=5,
                encoding="utf-8",
            )
        )
    except OSError:
        pass
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
        handlers=handlers,
        force=True,
    )


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="RanchGeekServidor")
    parser.add_argument("--host", default="", help="host de escucha (default .env/0.0.0.0)")
    parser.add_argument("--port", type=int, default=0, help="puerto (default .env/8060)")
    parser.add_argument(
        "--setup",
        default="",
        metavar="SETUP_JSON",
        help="aplica la configuración inicial + usuario admin y sale",
    )
    return parser.parse_args(argv)


def _load_setup_payload(path_text: str) -> tuple[Path, dict]:
    """Lee y valida el JSON de setup (ruta relativa al CWD o absoluta)."""
    candidate = Path(path_text).expanduser()
    if not candidate.is_absolute():
        candidate = (Path.cwd() / candidate).resolve()
    if not candidate.is_file():
        raise FileNotFoundError(f"No existe el archivo de setup: {candidate}")
    try:
        raw = candidate.read_text(encoding="utf-8-sig")
    except OSError as exc:
        raise OSError(f"No se pudo leer el setup {candidate}: {exc}") from exc
    try:
        payload = json.loads(raw)
    except ValueError as exc:
        raise ValueError(f"El setup no es JSON válido ({candidate}): {exc}") from exc
    if not isinstance(payload, dict):
        raise ValueError("El setup debe ser un objeto JSON con sus 6 claves.")
    return candidate, payload


async def _apply_setup(payload: dict) -> dict:
    """Escribe la config inicial y crea/actualiza el usuario ADMIN."""
    from sqlalchemy import delete, select

    from backend.models.database import async_session, engine, init_db
    from backend.models.models import SystemConfig, User, UserPermission
    from backend.services.auth import hash_password
    from shared.constants import DEFAULT_ADMIN_PERMISSIONS, UserRole

    username = str(payload.get("admin_username") or payload.get("username") or "admin").strip() or "admin"
    password = str(payload.get("admin_password") or payload.get("password") or "")
    if not password.strip():
        raise ValueError("Falta 'admin_password' en el setup (no puede quedar vacío).")
    full_name = str(payload.get("admin_full_name") or "Administrador").strip() or "Administrador"

    values: dict[str, str] = {}
    for key in _CONFIG_KEYS:
        if key not in payload or payload[key] is None:
            continue
        text = str(payload[key]).strip()
        if key == "default_rate_per_hour":
            try:
                float(text)
            except ValueError:
                raise ValueError(f"default_rate_per_hour inválido: {payload[key]!r}") from None
        values[key] = text

    await init_db()
    async with async_session() as db:
        for key, value in values.items():
            row = (
                await db.execute(select(SystemConfig).where(SystemConfig.key == key))
            ).scalar_one_or_none()
            if row:
                row.value = value
            else:
                db.add(SystemConfig(key=key, value=value))
        user = (
            await db.execute(select(User).where(User.username == username))
        ).scalar_one_or_none()
        hashed = hash_password(password)
        if user is None:
            user = User(
                username=username,
                hashed_password=hashed,
                full_name=full_name,
                role=UserRole.ADMIN,
                is_active=True,
            )
            db.add(user)
            await db.flush()
        else:
            user.hashed_password = hashed
            user.full_name = full_name or user.full_name
            user.role = UserRole.ADMIN
            user.is_active = True
        await db.execute(delete(UserPermission).where(UserPermission.user_id == user.id))
        for section in DEFAULT_ADMIN_PERMISSIONS:
            db.add(UserPermission(user_id=user.id, section=section, granted=True))
        await db.commit()
        result = {"username": username, "user_id": user.id, "config": values}
    await engine.dispose()
    return result


def _run_server(host: str, port: int) -> int:
    """Levanta uvicorn con la app FastAPI del proyecto."""
    import uvicorn

    from backend.main import app
    import config as server_config

    settings = server_config.get_settings()
    listen_host = host or settings.SERVER_HOST or "0.0.0.0"
    # Puertos guardados por el administrador (Configuración → Red)
    try:
        from config import apply_network_config  # type: ignore

        db_path = Path(os.environ.get("RANCHGEEK_HOME", ".")) / "cybercafe.db"
        applied = apply_network_config(str(db_path))
        if applied:
            logging.getLogger("ranchgeek").info("Puertos desde configuración: %s", applied)
    except Exception:  # noqa: BLE001
        pass

    listen_port = int(port or settings.SERVER_PORT or 8060)
    log.info(
        "Servidor Ranch-Geek en http://%s:%s (datos en %s)",
        listen_host,
        listen_port,
        os.environ.get("RANCHGEEK_HOME", "?"),
    )
    # log_config=None: uvicorn no intenta escribir a stdout/stderr (no hay
    # consola); usa el logging ya configurado (archivo rotativo).
    uvicorn.run(
        app,
        host=listen_host,
        port=listen_port,
        log_level="info",
        access_log=False,
        log_config=None,
    )
    return 0


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)
    home = _bootstrap()
    _configure_logging()

    if args.setup:
        try:
            setup_path, payload = _load_setup_payload(args.setup)
            log.info("Aplicando setup %s (home=%s)", setup_path, home)
            result = asyncio.run(_apply_setup(payload))
            log.info(
                "SETUP OK — admin '%s' (id=%s), config=%s",
                result["username"],
                result["user_id"],
                ", ".join(sorted(result["config"].keys())) or "(sin cambios)",
            )
            return 0
        except (FileNotFoundError, ValueError, OSError) as exc:
            log.error("SETUP FALLÓ: %s", exc)
            return 1
        except Exception:  # noqa: BLE001
            log.exception("SETUP FALLÓ por un error inesperado")
            return 1

    try:
        return _run_server(args.host, args.port)
    except KeyboardInterrupt:
        log.info("Servidor detenido por el operador")
        return 0
    except Exception:  # noqa: BLE001
        log.exception("El servidor no pudo arrancar")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
