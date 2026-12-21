"""Pedidos de cafetería con sector y caja de origen (multi-caja)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.database import get_db
from backend.models.models import SystemConfig

router = APIRouter(prefix="/cafeteria", tags=["Cafeteria"])

ORDERS_KEY = "cafeteria_orders_json"


class CafeteriaOrderIn(BaseModel):
    order: dict[str, Any]


async def _config_value(db: AsyncSession, key: str) -> str:
    row = (
        await db.execute(select(SystemConfig).where(SystemConfig.key == key))
    ).scalar_one_or_none()
    return (row.value or "") if row else ""


async def _load_orders(db: AsyncSession) -> list[dict]:
    raw = await _config_value(db, ORDERS_KEY)
    if not raw:
        return []
    import json

    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return []
    if isinstance(data, dict):
        # Acepta formatos históricos {hilo: [pedidos]}.
        orders = []
        for value in data.values():
            if isinstance(value, list):
                orders.extend(item for item in value if isinstance(item, dict))
        return orders
    if isinstance(data, list):
        return [item for item in data if isinstance(item, dict)]
    return []


async def _save_orders(db: AsyncSession, orders: list[dict]) -> None:
    import json

    value = json.dumps(orders, ensure_ascii=False)
    row = (
        await db.execute(select(SystemConfig).where(SystemConfig.key == ORDERS_KEY))
    ).scalar_one_or_none()
    if row:
        row.value = value
    else:
        db.add(SystemConfig(key=ORDERS_KEY, value=value))
    await db.commit()


@router.get("/orders")
async def list_cafeteria_orders(
    sector: str | None = None,
    register_name: str | None = None,
    status: str | None = None,
    db: AsyncSession = Depends(get_db),
):
    """Lista pedidos; filtra por sector/caja/estado (case-insensitive)."""
    orders = await _load_orders(db)
    sector_filter = (sector or "").strip().lower()
    register_filter = (register_name or "").strip().lower()
    status_filter = (status or "").strip().lower()
    result = []
    for order in orders:
        if sector_filter and str(order.get("sector") or "").strip().lower() != sector_filter:
            continue
        if register_filter and str(order.get("register_name") or "").strip().lower() != register_filter:
            continue
        if status_filter and str(order.get("status") or "").strip().lower() != status_filter:
            continue
        result.append(order)
    return result


@router.post("/orders")
async def create_cafeteria_order(
    payload: CafeteriaOrderIn, db: AsyncSession = Depends(get_db)
):
    """Agrega un pedido agregando `sector` y `register_name` de la caja actual."""
    order = dict(payload.order)
    if not order:
        raise HTTPException(400, "El pedido está vacío.")
    orders = await _load_orders(db)
    if not order.get("id"):
        numeric_ids = []
        for item in orders:
            raw_id = str(item.get("id") or "")
            if raw_id.isdigit():
                numeric_ids.append(int(raw_id))
        order["id"] = max(numeric_ids or [0]) + 1
    order.setdefault("status", "pending")
    order.setdefault("created_at", datetime.now(timezone.utc).isoformat())
    if not (order.get("sector") or "").strip():
        order["sector"] = await _config_value(db, "cash_register_sector")
    if not (order.get("register_name") or "").strip():
        order["register_name"] = await _config_value(db, "cash_register_name")
    orders.append(order)
    await _save_orders(db, orders)
    return order


@router.patch("/orders/{order_id}")
async def update_cafeteria_order(
    order_id: int, payload: dict[str, Any], db: AsyncSession = Depends(get_db)
):
    """Actualiza un pedido (estado, sector, caja u otros campos)."""
    orders = await _load_orders(db)
    for order in orders:
        if str(order.get("id")) == str(order_id):
            order.update(payload or {})
            await _save_orders(db, orders)
            return order
    raise HTTPException(404, "Pedido no encontrado.")
