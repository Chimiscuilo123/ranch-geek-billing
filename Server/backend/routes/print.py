"""Endpoints de HISTORIAL DE IMPRESIÓN.

El cliente (host de impresión) reporta cada trabajo con POST /api/print/jobs y
cierra el ciclo con PATCH /api/print/jobs/{id}. El admin podrá leer la lista y el
resumen por impresora.

Nota: la clave de configuración `print_history` NO se modifica; el admin seguirá
leyendo ese JSON hasta que se migre a esta tabla.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.database import get_db
from backend.models.models import PrintJob

router = APIRouter(prefix="/print", tags=["Print"])

# Tamaños máximos alineados con las columnas del modelo (String(n)).
_MAX_STATION_NAME = 64
_MAX_CLIENT_NAME = 120
_MAX_FILENAME = 255
_MAX_PRINTER = 120
_MAX_APPROVED_BY = 120
_MAX_ERROR = 255

_VALID_MODES = {"color", "bw", "auto"}
_VALID_STATUSES = {"pending", "printed", "failed", "cancelled"}
_VALID_ORIGINS = {"file", "queue"}


# ── Schemas ───────────────────────────────────────────────────────────────────


class PrintJobCreate(BaseModel):
    station_id: Optional[int] = None
    station_name: Optional[str] = Field(default=None, max_length=_MAX_STATION_NAME)
    client_id: Optional[int] = None
    client_name: Optional[str] = Field(default=None, max_length=_MAX_CLIENT_NAME)
    filename: Optional[str] = Field(default=None, max_length=_MAX_FILENAME)
    printer: Optional[str] = Field(default=None, max_length=_MAX_PRINTER)
    mode: Optional[str] = Field(default="auto", max_length=16)
    copies: Optional[int] = None
    pages: Optional[int] = None
    total: Optional[float] = None
    status: Optional[str] = Field(default="pending", max_length=24)
    approved_by: Optional[str] = Field(default=None, max_length=_MAX_APPROVED_BY)
    origin: Optional[str] = Field(default="file", max_length=16)
    error: Optional[str] = Field(default=None, max_length=_MAX_ERROR)
    created_at: Optional[datetime] = None


class PrintJobUpdate(BaseModel):
    status: Optional[str] = Field(default=None, max_length=24)
    error: Optional[str] = Field(default=None, max_length=_MAX_ERROR)
    total: Optional[float] = None


# ── Helpers ───────────────────────────────────────────────────────────────────


def _clean_text(value: Optional[str], max_length: int) -> Optional[str]:
    """Recorta y normaliza un texto opcional (None si queda vacío)."""
    if value is None:
        return None
    text = str(value).strip()
    return text[:max_length] if text else None


def _clean_int(value: Optional[int], default: int = 0) -> int:
    if value is None:
        return default
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return default


def _clean_float(value: Optional[float], default: float = 0.0) -> float:
    if value is None:
        return default
    try:
        return round(max(0.0, float(value)), 2)
    except (TypeError, ValueError):
        return default


def _clean_choice(value: Optional[str], allowed: set[str], default: str) -> str:
    text = str(value or "").strip().lower()
    return text if text in allowed else default


def _to_utc_naive(value: Optional[datetime]) -> Optional[datetime]:
    """Normaliza a UTC naive (SQLite guarda CURRENT_TIMESTAMP sin tz)."""
    if value is None:
        return None
    if value.tzinfo is not None:
        return value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def _job_to_dict(job: PrintJob) -> dict:
    return {
        "id": job.id,
        "created_at": job.created_at.isoformat() if job.created_at else None,
        "station_id": job.station_id,
        "station_name": job.station_name or "",
        "client_id": job.client_id,
        "client_name": job.client_name or "",
        "filename": job.filename or "",
        "printer": job.printer or "",
        "mode": job.mode or "auto",
        "copies": int(job.copies or 0),
        "pages": int(job.pages or 0),
        "total": round(float(job.total or 0.0), 2),
        "status": job.status or "pending",
        "approved_by": job.approved_by,
        "origin": job.origin or "file",
        "error": job.error,
    }


# ── Endpoints ─────────────────────────────────────────────────────────────────


@router.post("/jobs", status_code=201)
async def create_print_job(
    payload: PrintJobCreate,
    db: AsyncSession = Depends(get_db),
):
    """Registra un trabajo de impresión y devuelve su id."""
    job = PrintJob(
        created_at=_to_utc_naive(payload.created_at),
        station_id=payload.station_id,
        station_name=_clean_text(payload.station_name, _MAX_STATION_NAME),
        client_id=payload.client_id,
        client_name=_clean_text(payload.client_name, _MAX_CLIENT_NAME),
        filename=_clean_text(payload.filename, _MAX_FILENAME),
        printer=_clean_text(payload.printer, _MAX_PRINTER),
        mode=_clean_choice(payload.mode, _VALID_MODES, "auto"),
        copies=_clean_int(payload.copies, 1),
        pages=_clean_int(payload.pages, 0),
        total=_clean_float(payload.total, 0.0),
        status=_clean_choice(payload.status, _VALID_STATUSES, "pending"),
        approved_by=_clean_text(payload.approved_by, _MAX_APPROVED_BY),
        origin=_clean_choice(payload.origin, _VALID_ORIGINS, "file"),
        error=_clean_text(payload.error, _MAX_ERROR),
    )
    db.add(job)
    await db.commit()
    await db.refresh(job)
    return {"id": job.id}


@router.patch("/jobs/{job_id}")
async def update_print_job(
    job_id: int,
    payload: PrintJobUpdate,
    db: AsyncSession = Depends(get_db),
):
    """Cierra el ciclo de un trabajo: estado, error y total final."""
    job = await db.get(PrintJob, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Trabajo de impresión no encontrado")

    data = payload.model_dump(exclude_unset=True)
    if "status" in data and data["status"] is not None:
        job.status = _clean_choice(data["status"], _VALID_STATUSES, job.status or "pending")
    if "error" in data:
        job.error = _clean_text(data["error"], _MAX_ERROR)
    if "total" in data and data["total"] is not None:
        job.total = _clean_float(data["total"], float(job.total or 0.0))

    await db.commit()
    await db.refresh(job)
    return _job_to_dict(job)


@router.get("/jobs")
async def list_print_jobs(
    limit: int = Query(50, ge=1, le=500),
    station_id: Optional[int] = None,
    client_id: Optional[int] = None,
    status: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
):
    """Historial de impresión (más recientes primero) con filtros opcionales."""
    stmt = select(PrintJob).order_by(PrintJob.created_at.desc(), PrintJob.id.desc())
    if station_id is not None:
        stmt = stmt.where(PrintJob.station_id == station_id)
    if client_id is not None:
        stmt = stmt.where(PrintJob.client_id == client_id)
    if status:
        normalized = str(status).strip().lower()
        if normalized in _VALID_STATUSES:
            stmt = stmt.where(PrintJob.status == normalized)
        else:
            return []
    stmt = stmt.limit(limit)
    rows = (await db.execute(stmt)).scalars().all()
    return [_job_to_dict(job) for job in rows]


@router.get("/jobs/summary")
async def print_jobs_summary(
    date_from: Optional[datetime] = Query(default=None, alias="from"),
    date_to: Optional[datetime] = Query(default=None, alias="to"),
    db: AsyncSession = Depends(get_db),
):
    """Totales del historial en un rango: trabajos, páginas, importe y por impresora."""
    conditions = []
    start = _to_utc_naive(date_from)
    end = _to_utc_naive(date_to)
    if start is not None:
        conditions.append(PrintJob.created_at >= start)
    if end is not None:
        conditions.append(PrintJob.created_at <= end)

    totals_stmt = select(
        func.count(PrintJob.id),
        func.coalesce(func.sum(PrintJob.pages), 0),
        func.coalesce(func.sum(PrintJob.total), 0.0),
    )
    if conditions:
        totals_stmt = totals_stmt.where(*conditions)
    count, pages, total = (await db.execute(totals_stmt)).one()

    by_printer_stmt = select(
        PrintJob.printer,
        func.coalesce(func.sum(PrintJob.pages), 0).label("pages"),
        func.coalesce(func.sum(PrintJob.total), 0.0).label("total"),
    )
    if conditions:
        by_printer_stmt = by_printer_stmt.where(*conditions)
    by_printer_stmt = by_printer_stmt.group_by(PrintJob.printer).order_by(
        func.coalesce(func.sum(PrintJob.total), 0.0).desc()
    )
    by_printer_rows = (await db.execute(by_printer_stmt)).all()

    return {
        "count": int(count or 0),
        "pages": int(pages or 0),
        "total": round(float(total or 0.0), 2),
        "by_printer": [
            {
                "printer": row.printer or "",
                "pages": int(row.pages or 0),
                "total": round(float(row.total or 0.0), 2),
            }
            for row in by_printer_rows
        ],
        "from": date_from.isoformat() if date_from else None,
        "to": date_to.isoformat() if date_to else None,
    }
