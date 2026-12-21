"""Apartados de estaciones: reservas por fecha y hora.

Un apartado ocupa una PC durante un rango de tiempo. Se valida que no se
solapen dos apartados activos en la misma estación.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.database import get_db
from backend.models.models import Station, StationReservation
from backend.services.permissions import require_permission

router = APIRouter(prefix="/reservations", tags=["Apartados"])

ACTIVE_STATUSES = ("confirmed", "in_progress")


class ReservationIn(BaseModel):
    station_id: int
    client_name: str = Field(default="", max_length=120)
    client_phone: str = Field(default="", max_length=40)
    start_at: datetime
    end_at: datetime
    notes: str = Field(default="", max_length=400)


def _parse_day(value: str) -> tuple[datetime, datetime]:
    try:
        day = datetime.fromisoformat(value[:10])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Fecha inválida") from exc
    return day, day + timedelta(days=1)


def _as_utc(value: datetime) -> datetime:
    """Normaliza a UTC sin zona (la base guarda naive)."""
    if value.tzinfo is not None:
        return value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def _out(row: StationReservation) -> dict:
    return {
        "id": row.id,
        "station_id": row.station_id,
        "client_name": row.client_name,
        "client_phone": row.client_phone,
        "start_at": row.start_at.isoformat() + "Z",
        "end_at": row.end_at.isoformat() + "Z",
        "notes": row.notes,
        "status": row.status,
    }


async def _ensure_free(
    db: AsyncSession,
    station_id: int,
    start: datetime,
    end: datetime,
    ignore_id: int | None = None,
) -> None:
    if end <= start:
        raise HTTPException(status_code=400, detail="La hora final debe ser mayor")
    if (end - start) > timedelta(hours=24):
        raise HTTPException(status_code=400, detail="Un apartado no puede durar más de 24 h")
    stmt = select(StationReservation).where(
        StationReservation.station_id == station_id,
        StationReservation.status.in_(ACTIVE_STATUSES),
        and_(StationReservation.start_at < end, StationReservation.end_at > start),
    )
    if ignore_id:
        stmt = stmt.where(StationReservation.id != ignore_id)
    clash = (await db.execute(stmt)).scalars().first()
    if clash:
        raise HTTPException(status_code=409, detail="Ese horario ya está apartado en esa PC")


@router.get("")
async def list_reservations(
    date: str = Query(default="", description="YYYY-MM-DD"),
    station_id: int | None = None,
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("estaciones")),
):
    stmt = select(StationReservation)
    if date:
        start, end = _parse_day(date)
        stmt = stmt.where(
            StationReservation.status.in_(ACTIVE_STATUSES),
            and_(StationReservation.start_at < end, StationReservation.end_at > start),
        )
    if station_id:
        stmt = stmt.where(StationReservation.station_id == station_id)
    rows = (await db.execute(stmt.order_by(StationReservation.start_at))).scalars().all()
    return [_out(row) for row in rows]


@router.get("/today")
async def reservations_today(
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("estaciones")),
):
    """Apartados de hoy con el nombre de la estación (para el tablero)."""
    start = datetime.utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    end = start + timedelta(days=1)
    stmt = (
        select(StationReservation, Station.name)
        .join(Station, Station.id == StationReservation.station_id)
        .where(
            StationReservation.status.in_(ACTIVE_STATUSES),
            and_(StationReservation.start_at < end, StationReservation.end_at > start),
        )
        .order_by(StationReservation.start_at)
    )
    rows = (await db.execute(stmt)).all()
    return [{**_out(row), "station_name": name} for row, name in rows]


@router.post("", status_code=201)
async def create_reservation(
    payload: ReservationIn,
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("estaciones")),
):
    station = (await db.execute(select(Station).where(Station.id == payload.station_id))).scalars().first()
    if not station:
        raise HTTPException(status_code=404, detail="La estación no existe")
    start = _as_utc(payload.start_at)
    end = _as_utc(payload.end_at)
    await _ensure_free(db, payload.station_id, start, end)
    row = StationReservation(
        station_id=payload.station_id,
        client_name=payload.client_name.strip(),
        client_phone=payload.client_phone.strip(),
        start_at=start,
        end_at=end,
        notes=payload.notes.strip(),
        status="confirmed",
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return _out(row)


@router.put("/{reservation_id}")
async def update_reservation(
    reservation_id: int,
    payload: ReservationIn,
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("estaciones")),
):
    row = (
        await db.execute(select(StationReservation).where(StationReservation.id == reservation_id))
    ).scalars().first()
    if not row:
        raise HTTPException(status_code=404, detail="El apartado no existe")
    start = _as_utc(payload.start_at)
    end = _as_utc(payload.end_at)
    await _ensure_free(db, payload.station_id, start, end, ignore_id=reservation_id)
    row.station_id = payload.station_id
    row.client_name = payload.client_name.strip()
    row.client_phone = payload.client_phone.strip()
    row.start_at = start
    row.end_at = end
    row.notes = payload.notes.strip()
    await db.commit()
    await db.refresh(row)
    return _out(row)


@router.delete("/{reservation_id}")
async def cancel_reservation(
    reservation_id: int,
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("estaciones")),
):
    row = (
        await db.execute(select(StationReservation).where(StationReservation.id == reservation_id))
    ).scalars().first()
    if not row:
        raise HTTPException(status_code=404, detail="El apartado no existe")
    row.status = "cancelled"
    await db.commit()
    return {"ok": True}
