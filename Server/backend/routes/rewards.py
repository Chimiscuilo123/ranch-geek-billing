"""Canjes de premios: redención (admin), listado y entrega."""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.database import get_db
from backend.models.models import Client, Reward, RewardRedemption
from backend.services import rewards_flow

router = APIRouter(prefix="/rewards", tags=["Premios"])


class RedeemBody(BaseModel):
    client_id: int


def _row(redemption: RewardRedemption, client: Client | None, reward: Reward | None) -> dict:
    return {
        "id": redemption.id,
        "code": redemption.code,
        "status": redemption.status,
        "points_spent": int(redemption.points_spent or 0),
        "created_at": redemption.created_at.isoformat() + "Z" if redemption.created_at else None,
        "delivered_at": redemption.delivered_at.isoformat() + "Z" if redemption.delivered_at else None,
        "client_id": redemption.client_id,
        "client_name": (client.full_name or client.username) if client else "",
        "reward_id": redemption.reward_id,
        "reward_name": reward.name if reward else "",
    }


@router.post("/{reward_id}/redeem")
async def redeem_reward(
    reward_id: int,
    body: RedeemBody,
    db: AsyncSession = Depends(get_db),
):
    """Canjea un premio para un cliente (mostrador)."""
    reward = await db.get(Reward, reward_id)
    if not reward:
        raise HTTPException(404, "Premio no encontrado")
    client = await db.get(Client, body.client_id)
    if not client:
        raise HTTPException(404, "Cliente no encontrado")
    try:
        redemption = await rewards_flow.redeem_reward(db, client=client, reward=reward)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {
        "ok": True,
        "redemption": _row(redemption, client, reward),
        "points": int(client.points or 0),
    }


@router.get("/redemptions")
async def list_redemptions(
    status: str = "pending",
    limit: int = 100,
    db: AsyncSession = Depends(get_db),
):
    rows = await rewards_flow.pending_redemptions(db, status=status, limit=limit)
    out = []
    for row in rows:
        client = await db.get(Client, row.client_id)
        reward = await db.get(Reward, row.reward_id)
        out.append(_row(row, client, reward))
    return out


@router.post("/redemptions/{redemption_id}/deliver")
async def deliver(redemption_id: int, db: AsyncSession = Depends(get_db)):
    redemption = await db.get(RewardRedemption, redemption_id)
    if not redemption:
        raise HTTPException(404, "Canje no encontrado")
    try:
        await rewards_flow.deliver_redemption(db, redemption, operator_id=None)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    redemption.delivered_at = datetime.now(timezone.utc)
    await db.commit()
    return {"ok": True, "id": redemption.id, "status": redemption.status}


@router.post("/redemptions/{redemption_id}/cancel")
async def cancel(redemption_id: int, db: AsyncSession = Depends(get_db)):
    redemption = await db.get(RewardRedemption, redemption_id)
    if not redemption:
        raise HTTPException(404, "Canje no encontrado")
    try:
        await rewards_flow.cancel_redemption(db, redemption)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"ok": True, "id": redemption.id, "status": redemption.status}
