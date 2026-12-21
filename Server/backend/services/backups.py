"""Copias de seguridad del servidor (base + multimedia) con ruta secundaria.

- **Ruta principal**: donde se crea el respaldo (por defecto ``Servidor/backups``).
- **Ruta secundaria**: por ejemplo un pendrive/USB. Se copia ahí después de
  verificar el respaldo; opcionalmente se puede *mover* (dejar sólo la copia
  secundaria, útil cuando la principal es un disco pequeño).
- **Programación**: diaria o semanal, con retención (cantidad de copias).

La copia de SQLite usa la API de backup (consistente aunque el servidor esté
escribiendo), y se verifica ``PRAGMA integrity_check`` al terminar.

La configuración vive en ``system_config`` (claves ``backup_*``), así la ven el
servidor, la tarea programada y el panel del administrador.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.models import SystemConfig

log = logging.getLogger(__name__)

BACKUP_PREFIX = "RanchGeek-backup-"
DEFAULTS: dict[str, str] = {
    "backup_enabled": "false",
    "backup_primary_path": "",
    "backup_secondary_path": "",
    "backup_secondary_mode": "copy",   # copy | move
    "backup_frequency": "daily",       # daily | weekly | manual
    "backup_time": "03:00",
    "backup_weekday": "0",             # 0=lunes ... 6=domingo
    "backup_keep": "7",
    "backup_include_db": "true",
    "backup_include_static": "true",
    "backup_include_assets": "true",
    "backup_on_shutdown": "false",
    "backup_on_cash_close": "false",
    "backup_last_run": "",
    "backup_last_status": "",
    "backup_last_error": "",
    "backup_last_path": "",
    "backup_last_secondary": "",
}
SECRET_KEYS = set()
_KEYS = tuple(DEFAULTS)
_run_lock = asyncio.Lock()


def _data_root() -> Path:
    env = os.environ.get("RANCHGEEK_HOME")
    if env:
        return Path(env).expanduser().resolve()
    return Path(__file__).resolve().parents[2]


def _default_primary() -> Path:
    return _data_root() / "backups"


def _bool(value: Any, default: bool = False) -> bool:
    text = str(value if value is not None else "").strip().lower()
    if text in {"1", "true", "si", "sí", "yes", "on"}:
        return True
    if text in {"0", "false", "no", "off"}:
        return False
    return default


def _int(value: Any, default: int, minimum: int = 0, maximum: int = 10099) -> int:
    try:
        number = int(str(value).strip())
    except (TypeError, ValueError):
        number = default
    return max(minimum, min(maximum, number))


def _path(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    try:
        return str(Path(text).expanduser().resolve())
    except OSError:
        return text


def _normalize(raw: dict[str, Any]) -> dict[str, str]:
    data = {key: str(raw.get(key, DEFAULTS[key])) for key in _KEYS}
    primary = _path(raw.get("backup_primary_path")) or str(_default_primary())
    secondary = _path(raw.get("backup_secondary_path"))
    if secondary and secondary == primary:
        secondary = ""
    mode = str(raw.get("backup_secondary_mode") or "copy").strip().lower()
    if mode not in {"copy", "move"}:
        mode = "copy"
    frequency = str(raw.get("backup_frequency") or "daily").strip().lower()
    if frequency not in {"daily", "weekly", "manual"}:
        frequency = "daily"
    time_text = str(raw.get("backup_time") or "03:00").strip()
    try:
        hour, minute = (int(part) for part in time_text.split(":", 1))
        if not (0 <= hour <= 23 and 0 <= minute <= 59):
            raise ValueError
        time_text = f"{hour:02d}:{minute:02d}"
    except (ValueError, TypeError):
        time_text = "03:00"
    data.update({
        "backup_enabled": "true" if _bool(raw.get("backup_enabled"), False) else "false",
        "backup_primary_path": primary,
        "backup_secondary_path": secondary,
        "backup_secondary_mode": mode,
        "backup_frequency": frequency,
        "backup_time": time_text,
        "backup_weekday": str(_int(raw.get("backup_weekday"), 0, 0, 6)),
        "backup_keep": str(_int(raw.get("backup_keep"), 7, 1, 60)),
        "backup_include_db": "true" if _bool(raw.get("backup_include_db"), True) else "false",
        "backup_include_static": "true" if _bool(raw.get("backup_include_static"), True) else "false",
        "backup_include_assets": "true" if _bool(raw.get("backup_include_assets"), True) else "false",
        "backup_on_shutdown": "true" if _bool(raw.get("backup_on_shutdown"), False) else "false",
        "backup_on_cash_close": "true" if _bool(raw.get("backup_on_cash_close"), False) else "false",
    })
    return data


async def get_backup_settings(db: AsyncSession) -> dict[str, Any]:
    rows = (await db.execute(select(SystemConfig).where(SystemConfig.key.in_(list(_KEYS))))).scalars().all()
    raw = {row.key: row.value for row in rows}
    normalized = _normalize(raw)
    # Las claves de estado se devuelven tal cual (no se normalizan a defaults).
    for key in ("backup_last_run", "backup_last_status", "backup_last_error",
                "backup_last_path", "backup_last_secondary"):
        normalized[key] = str(raw.get(key) or "")
    normalized["backup_primary_default"] = str(_default_primary())
    return normalized


async def save_backup_settings(db: AsyncSession, payload: dict[str, Any]) -> dict[str, Any]:
    current = await get_backup_settings(db)
    merged = {**current, **(payload or {})}
    normalized = _normalize(merged)
    for key, value in normalized.items():
        row = (await db.execute(select(SystemConfig).where(SystemConfig.key == key))).scalar_one_or_none()
        if row:
            row.value = value
        else:
            db.add(SystemConfig(key=key, value=value))
    await db.commit()
    return await get_backup_settings(db)


async def _set_status(db: AsyncSession, **values: str) -> None:
    for key, value in values.items():
        config_key = f"backup_{key}"
        row = (await db.execute(select(SystemConfig).where(SystemConfig.key == config_key))).scalar_one_or_none()
        if row:
            row.value = value
        else:
            db.add(SystemConfig(key=config_key, value=value))
    await db.commit()


def _ensure_dir(path: Path) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    probe = path / ".write-test"
    probe.write_text("ok", encoding="utf-8")
    probe.unlink(missing_ok=True)
    return path


def _folder_size(path: Path) -> int:
    total = 0
    if not path.exists():
        return 0
    for item in path.rglob("*"):
        try:
            if item.is_file():
                total += item.stat().st_size
        except OSError:
            continue
    return total


def _copy_sqlite(source: Path, destination: Path) -> None:
    src = sqlite3.connect(f"file:{source}?mode=ro", uri=True, timeout=30)
    try:
        dest = sqlite3.connect(str(destination), timeout=30)
        try:
            src.backup(dest)
            dest.commit()
        finally:
            dest.close()
    finally:
        src.close()
    check = sqlite3.connect(f"file:{destination}?mode=ro", uri=True, timeout=30)
    try:
        result = check.execute("PRAGMA integrity_check").fetchone()
    finally:
        check.close()
    if not result or str(result[0]).lower() != "ok":
        raise RuntimeError(f"La copia de la base no pasó integrity_check: {result}")


def _copy_tree(source: Path, destination: Path) -> None:
    if not source.exists():
        return
    shutil.copytree(source, destination, dirs_exist_ok=True)


def _prune(root: Path, keep: int) -> None:
    if not root.is_dir():
        return
    backups = sorted(
        (item for item in root.iterdir() if item.is_dir() and item.name.startswith(BACKUP_PREFIX)),
        key=lambda item: item.name,
        reverse=True,
    )
    for old in backups[max(1, keep):]:
        shutil.rmtree(old, ignore_errors=True)


def list_backups(settings: dict[str, Any]) -> dict[str, Any]:
    def _scan(path_text: str) -> list[dict[str, Any]]:
        path = Path(path_text) if path_text else None
        if not path or not path.is_dir():
            return []
        items = []
        for item in sorted(path.iterdir(), key=lambda p: p.name, reverse=True):
            if not item.is_dir() or not item.name.startswith(BACKUP_PREFIX):
                continue
            manifest: dict[str, Any] = {}
            try:
                manifest = json.loads((item / "manifest.json").read_text(encoding="utf-8"))
            except (OSError, ValueError):
                pass
            items.append({
                "name": item.name,
                "path": str(item),
                "created_at": manifest.get("created_at") or "",
                "size_bytes": _folder_size(item),
                "components": manifest.get("components") or [],
                "app_version": manifest.get("app_version") or "",
                "db_integrity": manifest.get("db_integrity") or "",
            })
        return items

    primary = _scan(str(settings.get("backup_primary_path") or ""))
    secondary = _scan(str(settings.get("backup_secondary_path") or ""))
    return {
        "primary_path": settings.get("backup_primary_path") or "",
        "secondary_path": settings.get("backup_secondary_path") or "",
        "primary": primary,
        "secondary": secondary,
    }


def _create_backup(
    *,
    primary_root: Path,
    secondary_root: Path,
    secondary_mode: str,
    keep: int,
    include_db: bool,
    include_static: bool,
    include_assets: bool,
    data_root: Path,
    app_version: str,
) -> dict[str, Any]:
    primary_root = _ensure_dir(primary_root)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    name = f"{BACKUP_PREFIX}{stamp}"
    counter = 0
    while (primary_root / name).exists():
        counter += 1
        name = f"{BACKUP_PREFIX}{stamp}-{counter}"
    final = primary_root / name
    partial = primary_root / f".{name}.partial"
    shutil.rmtree(partial, ignore_errors=True)
    partial.mkdir(parents=True)

    components: list[str] = []
    try:
        if include_db:
            source_db = data_root / "cybercafe.db"
            if not source_db.is_file():
                raise FileNotFoundError(f"No existe la base: {source_db}")
            _copy_sqlite(source_db, partial / "cybercafe.db")
            components.append("database")
        if include_static:
            _copy_tree(data_root / "static", partial / "static")
            components.append("static")
        if include_assets:
            _copy_tree(data_root / "assets", partial / "assets")
            components.append("assets")
        manifest = {
            "created_at": datetime.now().isoformat(timespec="seconds"),
            "app_version": app_version,
            "components": components,
            "db_integrity": "ok" if include_db else "not-included",
            "source": str(data_root),
        }
        (partial / "manifest.json").write_text(
            json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8"
        )
        partial.rename(final)
    except Exception:
        shutil.rmtree(partial, ignore_errors=True)
        raise

    secondary_path = ""
    try:
        if secondary_root:
            secondary_root = _ensure_dir(secondary_root)
            destination = secondary_root / final.name
            shutil.rmtree(destination, ignore_errors=True)
            shutil.copytree(final, destination)
            if include_db:
                _copy_sqlite_verify(destination / "cybercafe.db")
            secondary_path = str(destination)
            if secondary_mode == "move":
                # Sólo se mueve si la copia secundaria quedó verificada.
                shutil.rmtree(final, ignore_errors=True)
    except Exception as exc:
        log.exception("No se pudo copiar el respaldo a la ruta secundaria")
        # La copia principal queda intacta; se informa el error pero no se pierde.
        secondary_error = str(exc)
    else:
        secondary_error = ""
    finally:
        _prune(primary_root, keep)
        if secondary_root:
            _prune(secondary_root, keep)

    size_bytes = _folder_size(Path(secondary_path) if secondary_path else final)
    return {
        "name": name,
        "path": str(final if not (secondary_mode == "move" and secondary_path) else secondary_path),
        "primary_path": str(final),
        "secondary_path": secondary_path,
        "secondary_error": secondary_error,
        "size_bytes": size_bytes,
        "components": components,
        "created_at": datetime.now().isoformat(timespec="seconds"),
    }


def _copy_sqlite_verify(path: Path) -> None:
    if not path.is_file():
        raise RuntimeError("La copia secundaria no tiene cybercafe.db")
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=30)
    try:
        result = conn.execute("PRAGMA integrity_check").fetchone()
    finally:
        conn.close()
    if not result or str(result[0]).lower() != "ok":
        raise RuntimeError(f"La copia secundaria no pasó integrity_check: {result}")


def _validate_restore_db(path: Path) -> None:
    if not path.is_file():
        raise ValueError(f"No existe el archivo de respaldo: {path}")
    if path.stat().st_size <= 0:
        raise ValueError("El archivo de respaldo está vacío.")
    _copy_sqlite_verify(path)
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=30)
    try:
        tables = {
            str(row[0])
            for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
    finally:
        conn.close()
    if not {"users", "system_config"}.issubset(tables):
        raise ValueError("El archivo no parece una base de Ranch-Geek válida.")


def restore_database(source_path: str | Path) -> dict[str, Any]:
    """Restaura la base desde un .db o desde una carpeta de respaldo.

    Deja una copia de seguridad de la base actual en ``pre-restore`` y devuelve
    ``restart_required``: el servidor debe reiniciarse para que las conexiones
    abiertas suelten la base anterior.
    """
    source = Path(str(source_path)).expanduser()
    if source.is_dir():
        source = source / "cybercafe.db"
    source = source.resolve()
    live = _data_root() / "cybercafe.db"
    if source == live:
        raise ValueError("Elegí un respaldo, no la base que está en uso.")
    _validate_restore_db(source)

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    safety_dir = _data_root() / "pre-restore"
    safety_dir.mkdir(parents=True, exist_ok=True)
    safety = safety_dir / f"cybercafe-before-restore-{stamp}.db"
    if live.is_file():
        _copy_sqlite(live, safety)

    src = sqlite3.connect(f"file:{source}?mode=ro", uri=True, timeout=30)
    dst = sqlite3.connect(str(live), timeout=30)
    try:
        src.backup(dst)
        try:
            dst.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        except sqlite3.DatabaseError:
            pass
    finally:
        dst.close()
        src.close()

    return {
        "ok": True,
        "restart_required": True,
        "source": str(source),
        "safety_copy": str(safety) if safety.is_file() else "",
        "size_bytes": source.stat().st_size,
        "restored_at": datetime.now().isoformat(timespec="seconds"),
    }


async def run_backup(db: AsyncSession, *, trigger: str = "manual") -> dict[str, Any]:
    """Crea una copia, la replica a la ruta secundaria y registra el estado."""
    if _run_lock.locked():
        return {"ok": False, "error": "Ya hay un respaldo en curso."}
    async with _run_lock:
        settings = await get_backup_settings(db)
        try:
            result = await asyncio.to_thread(
                _create_backup,
                primary_root=Path(settings["backup_primary_path"] or _default_primary()),
                secondary_root=Path(settings["backup_secondary_path"]) if settings.get("backup_secondary_path") else None,
                secondary_mode=settings.get("backup_secondary_mode") or "copy",
                keep=_int(settings.get("backup_keep"), 7, 1, 60),
                include_db=_bool(settings.get("backup_include_db"), True),
                include_static=_bool(settings.get("backup_include_static"), True),
                include_assets=_bool(settings.get("backup_include_assets"), True),
                data_root=_data_root(),
                app_version=_app_version(),
            )
        except Exception as exc:  # noqa: BLE001 - se informa en la UI
            log.exception("Respaldo falló")
            await _set_status(
                db,
                last_run=datetime.now().isoformat(timespec="seconds"),
                last_status="error",
                last_error=str(exc)[:500],
            )
            return {"ok": False, "error": str(exc)}
        await _set_status(
            db,
            last_run=datetime.now().isoformat(timespec="seconds"),
            last_status="ok",
            last_error=result.get("secondary_error") or "",
            last_path=result.get("path") or "",
            last_secondary=result.get("secondary_path") or "",
        )
        result.update({"ok": True, "trigger": trigger})
        return result


def _app_version() -> str:
    try:
        from config import get_settings

        return get_settings().APP_VERSION
    except Exception:  # noqa: BLE001
        return "?"


async def is_backup_due(settings: dict[str, Any], now: datetime | None = None) -> bool:
    if not _bool(settings.get("backup_enabled"), False):
        return False
    frequency = str(settings.get("backup_frequency") or "daily").lower()
    if frequency == "manual":
        return False
    current = now or datetime.now()
    try:
        hour, minute = (int(p) for p in str(settings.get("backup_time") or "03:00").split(":", 1))
    except (TypeError, ValueError):
        hour, minute = 3, 0
    scheduled = current.replace(hour=hour, minute=minute, second=0, microsecond=0)
    if frequency == "weekly":
        weekday = _int(settings.get("backup_weekday"), 0, 0, 6)
        scheduled = scheduled - timedelta(days=(scheduled.weekday() - weekday) % 7)
        if scheduled > current:
            scheduled -= timedelta(days=7)
    if current < scheduled:
        return False
    last_raw = str(settings.get("backup_last_run") or "").strip()
    if last_raw:
        try:
            last = datetime.fromisoformat(last_raw)
            if last >= scheduled:
                return False
        except ValueError:
            pass
    return True


async def next_backup_at(settings: dict[str, Any], now: datetime | None = None) -> str:
    if not _bool(settings.get("backup_enabled"), False):
        return ""
    frequency = str(settings.get("backup_frequency") or "daily").lower()
    if frequency == "manual":
        return ""
    current = now or datetime.now()
    try:
        hour, minute = (int(p) for p in str(settings.get("backup_time") or "03:00").split(":", 1))
    except (TypeError, ValueError):
        hour, minute = 3, 0
    scheduled = current.replace(hour=hour, minute=minute, second=0, microsecond=0)
    if frequency == "weekly":
        weekday = _int(settings.get("backup_weekday"), 0, 0, 6)
        scheduled = scheduled - timedelta(days=(scheduled.weekday() - weekday) % 7)
        if scheduled <= current:
            scheduled += timedelta(days=7)
    elif scheduled <= current:
        scheduled += timedelta(days=1)
    return scheduled.isoformat(timespec="seconds")


async def backup_status(db: AsyncSession) -> dict[str, Any]:
    settings = await get_backup_settings(db)
    return {
        "settings": settings,
        "running": _run_lock.locked(),
        "next_run": await next_backup_at(settings),
        "last_run": settings.get("backup_last_run") or "",
        "last_status": settings.get("backup_last_status") or "",
        "last_error": settings.get("backup_last_error") or "",
        "last_path": settings.get("backup_last_path") or "",
        "last_secondary": settings.get("backup_last_secondary") or "",
    }


async def _run_background(trigger: str) -> None:
    from backend.models.database import async_session

    try:
        async with async_session() as db:
            await run_backup(db, trigger=trigger)
    except Exception:  # noqa: BLE001 - la tarea no debe tumbar el servidor
        log.exception("Respaldo en segundo plano falló")


async def start_backup(trigger: str = "manual") -> dict[str, Any]:
    """Inicia el respaldo sin bloquear la petición HTTP; la UI consulta estado."""
    if _run_lock.locked():
        return {"ok": False, "error": "Ya hay un respaldo en curso."}
    asyncio.create_task(_run_background(trigger), name="backup-run")
    return {"ok": True, "started": True, "trigger": trigger}


async def maybe_backup_on_cash_close(db: AsyncSession) -> dict[str, Any] | None:
    """Dispara un respaldo después del cierre de caja (si está activado)."""
    try:
        settings = await get_backup_settings(db)
        if not _bool(settings.get("backup_on_cash_close"), False):
            return None
        log.info("Cierre de caja: iniciando respaldo")
        return await start_backup("cash_close")
    except Exception:  # noqa: BLE001 - nunca romper el cierre de caja
        log.exception("No se pudo iniciar el respaldo al cerrar caja")
        return None


async def run_shutdown_backup() -> dict[str, Any] | None:
    """Respaldo al cerrar el servidor (cierre normal, no taskkill /F)."""
    from backend.models.database import async_session

    try:
        async with async_session() as db:
            settings = await get_backup_settings(db)
            if not _bool(settings.get("backup_on_shutdown"), False):
                return None
            log.info("Cierre del sistema: iniciando respaldo")
            return await run_backup(db, trigger="shutdown")
    except Exception:  # noqa: BLE001 - no impedir el apagado
        log.exception("Respaldo al cerrar el sistema falló")
        return None


async def backup_scheduler() -> None:
    """Tarea de fondo: revisa cada minuto si toca respaldar."""
    from backend.models.database import async_session

    await asyncio.sleep(20)
    while True:
        try:
            async with async_session() as db:
                settings = await get_backup_settings(db)
                if await is_backup_due(settings):
                    log.info("Respaldo programado: iniciando")
                    await run_backup(db, trigger="scheduler")
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            log.exception("Revisión de respaldo programado falló")
        await asyncio.sleep(60)
