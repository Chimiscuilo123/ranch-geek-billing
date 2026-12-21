"""Multi-caja: cajas/POS registradas en el servidor.

Las cajas son equipos que se conectan al servidor. Cada una se registra con
nombre y sector; el servidor guarda la identidad en la tabla `cash_registers` y
en la configuración del equipo (`cash_register_id/name/sector`, `server_url`).
"""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.database import get_db
from backend.models.models import CashRegister, SystemConfig

router = APIRouter(prefix="/cash", tags=["Cash Registers"])


class RegisterCashBody(BaseModel):
    name: str
    sector: str | None = None
    active: bool | None = True
    server_url: str | None = None


class UpdateCashBody(BaseModel):
    name: str | None = None
    sector: str | None = None
    active: bool | None = None


def _normalize_server(value: str | None) -> str:
    return (value or "").strip().rstrip("/").lower()


async def _config_value(db: AsyncSession, key: str) -> str:
    row = (
        await db.execute(select(SystemConfig).where(SystemConfig.key == key))
    ).scalar_one_or_none()
    return (row.value or "") if row else ""


async def _set_config(db: AsyncSession, key: str, value: str) -> None:
    row = (
        await db.execute(select(SystemConfig).where(SystemConfig.key == key))
    ).scalar_one_or_none()
    if row:
        row.value = value
    else:
        db.add(SystemConfig(key=key, value=value))


def _register_to_dict(register: CashRegister, server_url: str = "") -> dict:
    return {
        "id": register.id,
        "name": register.name,
        "sector": register.sector,
        "active": bool(register.active),
        "last_seen": register.last_seen.isoformat() if register.last_seen else None,
        "created_at": register.created_at.isoformat() if register.created_at else None,
        "server_url": server_url or "",
    }


async def _ensure_cash_table(db: AsyncSession) -> None:
    """Crea `cash_registers` si la base todavía no fue migrada."""
    conn = await db.connection()
    await conn.run_sync(
        lambda sync_conn: CashRegister.__table__.create(sync_conn, checkfirst=True)
    )


@router.post("/registers/register")
async def register_cash(body: RegisterCashBody, db: AsyncSession = Depends(get_db)):
    """Registra/actualiza una caja y la vincula a este servidor."""
    # Crea la tabla si la base todavía no fue migrada (entornos de prueba).
    await _ensure_cash_table(db)
    name = (body.name or "").strip()
    if not name:
        raise HTTPException(400, "El nombre de la caja es obligatorio.")
    sector = (body.sector or "").strip() or None

    current_server = await _config_value(db, "server_url")
    requested_server = (body.server_url or "").strip() or current_server
    if requested_server and current_server and _normalize_server(requested_server) != _normalize_server(current_server):
        raise HTTPException(
            409,
            "Esta caja ya está vinculada a otro servidor. Usá la URL del servidor configurado.",
        )

    register = (
        await db.execute(select(CashRegister).where(CashRegister.name == name))
    ).scalar_one_or_none()
    now = datetime.now(timezone.utc)
    if register is None:
        register = CashRegister(name=name, sector=sector, active=True, last_seen=now)
        db.add(register)
    else:
        register.sector = sector if sector is not None else register.sector
        register.active = True if body.active is None else bool(body.active)
        register.last_seen = now
    await db.flush()

    await _set_config(db, "cash_register_id", str(register.id))
    await _set_config(db, "cash_register_name", register.name)
    await _set_config(db, "cash_register_sector", register.sector or "")
    if requested_server:
        await _set_config(db, "server_url", requested_server)
    await db.commit()
    await db.refresh(register)
    return _register_to_dict(register, requested_server)


@router.get("/registers")
async def list_cash_registers(active_only: bool = False, db: AsyncSession = Depends(get_db)):
    await _ensure_cash_table(db)
    q = select(CashRegister).order_by(CashRegister.name)
    if active_only:
        q = q.where(CashRegister.active == True)  # noqa: E712
    rows = (await db.execute(q)).scalars().all()
    server_url = await _config_value(db, "server_url")
    return [_register_to_dict(register, server_url) for register in rows]


@router.patch("/registers/{register_id}")
async def update_cash_register(
    register_id: int, body: UpdateCashBody, db: AsyncSession = Depends(get_db)
):
    await _ensure_cash_table(db)
    register = await db.get(CashRegister, register_id)
    if not register:
        raise HTTPException(404, "Caja no encontrada.")
    if body.name is not None:
        name = body.name.strip()
        if not name:
            raise HTTPException(400, "El nombre de la caja es obligatorio.")
        duplicate = (
            await db.execute(
                select(CashRegister).where(
                    CashRegister.name == name, CashRegister.id != register_id
                )
            )
        ).scalar_one_or_none()
        if duplicate:
            raise HTTPException(409, "Ya existe otra caja con ese nombre.")
        register.name = name
    if body.sector is not None:
        register.sector = body.sector.strip() or None
    if body.active is not None:
        register.active = bool(body.active)
    register.last_seen = register.last_seen or datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(register)
    server_url = await _config_value(db, "server_url")
    return _register_to_dict(register, server_url)
