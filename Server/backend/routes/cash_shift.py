"""Turno de caja: apertura con efectivo inicial y consulta para el corte.

Se guarda en system_config para no requerir migraciones:

- ``shift_opened_at``      ISO de apertura (vacío = turno cerrado)
- ``shift_initial_cash``   efectivo con el que arrancó la caja
- ``shift_register``       nombre de la caja
- ``shift_last_close_at``  ISO del último corte
- ``shift_last_total``     total del último corte
"""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.database import get_db
from backend.models.models import SystemConfig

router = APIRouter(prefix="/cash/shift", tags=["Caja"])

_KEYS = {
    "opened_at": "shift_opened_at",
    "initial_cash": "shift_initial_cash",
    "register": "shift_register",
    "last_close_at": "shift_last_close_at",
    "last_total": "shift_last_total",
}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


async def _get(db: AsyncSession, key: str, default: str = "") -> str:
    row = (
        await db.execute(select(SystemConfig).where(SystemConfig.key == key))
    ).scalar_one_or_none()
    if row is None or row.value is None:
        return default
    return str(row.value)


async def _set(db: AsyncSession, key: str, value: str) -> None:
    row = (
        await db.execute(select(SystemConfig).where(SystemConfig.key == key))
    ).scalar_one_or_none()
    if row is None:
        db.add(SystemConfig(key=key, value=value))
    else:
        row.value = value
    await db.commit()


class OpenShiftBody(BaseModel):
    initial_cash: float = 0.0
    register_name: str = ""


class CloseShiftBody(BaseModel):
    total: float = 0.0


@router.get("")
async def shift_state(
    db: AsyncSession = Depends(get_db),
):
    opened_at = await _get(db, _KEYS["opened_at"])
    initial = float(await _get(db, _KEYS["initial_cash"], "0") or 0)
    register = await _get(db, _KEYS["register"])
    last_close = await _get(db, _KEYS["last_close_at"])
    last_total = float(await _get(db, _KEYS["last_total"], "0") or 0)
    return {
        "open": bool(opened_at),
        "opened_at": opened_at or None,
        "initial_cash": initial,
        "register": register,
        "last_close_at": last_close or None,
        "last_total": last_total,
    }


@router.post("/open")
async def open_shift(
    body: OpenShiftBody,
    db: AsyncSession = Depends(get_db),
):
    initial = max(0.0, float(body.initial_cash or 0))
    await _set(db, _KEYS["initial_cash"], f"{initial:.2f}")
    await _set(db, _KEYS["register"], str(body.register_name or "").strip())
    await _set(db, _KEYS["opened_at"], _now())
    return {"ok": True, "open": True, "initial_cash": initial}


@router.post("/close")
async def close_shift(
    body: CloseShiftBody,
    db: AsyncSession = Depends(get_db),
):
    await _set(db, _KEYS["opened_at"], "")
    await _set(db, _KEYS["last_close_at"], _now())
    await _set(db, _KEYS["last_total"], f"{float(body.total or 0):.2f}")
    return {"ok": True, "open": False}
