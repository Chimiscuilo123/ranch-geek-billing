"""Canje de premios y entrega en el local.

- El cliente (portal) o el administrador canjean puntos por un premio.
- Se crea un canje `pending` con un código que el cliente muestra en recepción.
- El admin lo marca `delivered` al entregarlo, o `cancelled` para devolver puntos.
"""

from __future__ import annotations

import secrets

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.models import Client, Reward, RewardRedemption

TIER_ORDER = {"bronze": 0, "silver": 1, "gold": 2, "platinum": 3}


def _tier_value(value: str | None) -> int:
    return TIER_ORDER.get(str(value or "").strip().lower(), 0)


def new_code() -> str:
    return "RG-" + secrets.token_hex(3).upper()


async def redeem_reward(
    db: AsyncSession,
    *,
    client: Client,
    reward: Reward,
    operator_id: int | None = None,
) -> RewardRedemption:
    """Valida, descuenta puntos y crea el canje pendiente."""
    if not reward.is_active:
        raise ValueError("El premio no está disponible.")
    if reward.stock is not None and reward.stock == 0:
        raise ValueError("No queda stock de este premio.")
    if _tier_value(client.tier) < _tier_value(reward.min_tier):
        raise ValueError("Tu nivel no alcanza para este premio.")
    cost = int(reward.points_cost or 0)
    if int(client.points or 0) < cost:
        raise ValueError("No tenés puntos suficientes.")

    client.points = int(client.points or 0) - cost
    if reward.stock is not None and reward.stock > 0:
        reward.stock = int(reward.stock) - 1

    redemption = RewardRedemption(
        client_id=client.id,
        reward_id=reward.id,
        points_spent=cost,
        status="pending",
        code=new_code(),
        operator_id=operator_id,
    )
    db.add(redemption)
    await db.commit()
    await db.refresh(redemption)
    return redemption


async def cancel_redemption(db: AsyncSession, redemption: RewardRedemption) -> None:
    if redemption.status != "pending":
        raise ValueError("Solo se pueden cancelar canjes pendientes.")
    client = await db.get(Client, redemption.client_id)
    if client is not None:
        client.points = int(client.points or 0) + int(redemption.points_spent or 0)
    reward = await db.get(Reward, redemption.reward_id)
    if reward is not None and reward.stock is not None and reward.stock >= 0:
        reward.stock = int(reward.stock) + 1
    redemption.status = "cancelled"
    await db.commit()


async def deliver_redemption(db: AsyncSession, redemption: RewardRedemption, operator_id: int | None = None) -> None:
    if redemption.status != "pending":
        raise ValueError("Ese canje ya no está pendiente.")
    redemption.status = "delivered"
    if operator_id:
        redemption.operator_id = operator_id
    await db.commit()


async def pending_redemptions(db: AsyncSession, status: str = "pending", limit: int = 100):
    query = select(RewardRedemption).order_by(RewardRedemption.created_at.desc()).limit(limit)
    if status and status != "all":
        query = query.where(RewardRedemption.status == status)
    return (await db.execute(query)).scalars().all()
