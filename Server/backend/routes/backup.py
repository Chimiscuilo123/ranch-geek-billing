"""API de copias de seguridad (ruta principal + secundaria/USB)."""

from __future__ import annotations

import shutil
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.database import get_db
from backend.services import backups
from backend.services.permissions import require_permission

router = APIRouter(prefix="/backup", tags=["Backup"])


class PathTestIn(BaseModel):
    path: str = ""


class RestoreIn(BaseModel):
    path: str = ""


class BackupSettingsIn(BaseModel):
    backup_enabled: Any = None
    backup_primary_path: Any = None
    backup_secondary_path: Any = None
    backup_secondary_mode: Any = None
    backup_frequency: Any = None
    backup_time: Any = None
    backup_weekday: Any = None
    backup_keep: Any = None
    backup_include_db: Any = None
    backup_include_static: Any = None
    backup_include_assets: Any = None
    backup_on_shutdown: Any = None
    backup_on_cash_close: Any = None


@router.get("/status")
async def status(db: AsyncSession = Depends(get_db)):
    return await backups.backup_status(db)


@router.get("/settings")
async def get_settings(db: AsyncSession = Depends(get_db)):
    return await backups.get_backup_settings(db)


@router.put("/settings")
async def put_settings(
    data: BackupSettingsIn,
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("configuracion")),
):
    payload = {key: value for key, value in data.model_dump().items() if value is not None}
    return await backups.save_backup_settings(db, payload)


@router.post("/run")
async def run_now(
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("configuracion")),
):
    # No se espera la copia completa acá: puede tardar minutos con un USB.
    result = await backups.start_backup("manual")
    if not result.get("ok"):
        raise HTTPException(409, result.get("error") or "No se pudo iniciar el respaldo")
    return result


@router.get("/list")
async def list_files(db: AsyncSession = Depends(get_db)):
    settings = await backups.get_backup_settings(db)
    return backups.list_backups(settings)


@router.post("/restore")
async def restore_from_path(
    data: RestoreIn,
    _perm=Depends(require_permission("configuracion")),
):
    raw = str(data.path or "").strip()
    if not raw:
        raise HTTPException(400, "Indicá la carpeta o el archivo .db del respaldo.")
    try:
        return backups.restore_database(raw)
    except (ValueError, OSError) as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 - devolver error legible al admin
        raise HTTPException(500, f"No se pudo restaurar: {exc}") from exc


@router.post("/restore-upload")
async def restore_from_upload(
    file: UploadFile = File(...),
    _perm=Depends(require_permission("configuracion")),
):
    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in {".db", ".sqlite", ".sqlite3"}:
        raise HTTPException(400, "Subí un archivo .db, .sqlite o .sqlite3.")
    temp = backups._data_root() / f".restore-upload-{uuid.uuid4().hex}.db"
    try:
        with open(temp, "wb") as out:
            shutil.copyfileobj(file.file, out)
        return backups.restore_database(temp)
    except (ValueError, OSError) as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, f"No se pudo restaurar: {exc}") from exc
    finally:
        temp.unlink(missing_ok=True)


@router.post("/test-path")
async def test_path(data: PathTestIn, _perm=Depends(require_permission("configuracion"))):
    raw = str(data.path or "").strip()
    if not raw:
        return {"ok": False, "error": "Falta la ruta"}
    try:
        path = Path(raw).expanduser().resolve()
        path.mkdir(parents=True, exist_ok=True)
        probe = path / ".write-test"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
    except OSError as exc:
        return {"ok": False, "path": raw, "error": f"No se puede escribir: {exc}"}
    free = 0
    try:
        free = shutil.disk_usage(path).free
    except OSError:
        pass
    return {"ok": True, "path": str(path), "free_bytes": free}
