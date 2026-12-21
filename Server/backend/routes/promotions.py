from fastapi import APIRouter, Depends, HTTPException
from backend.services.permissions import require_permission
from sqlalchemy.ext.asyncio import AsyncSession
from pydantic import BaseModel
from typing import Optional
from datetime import datetime
from backend.models.database import get_db
from backend.services.crud import PromotionService, RewardService

router = APIRouter(tags=["Promotions & Rewards"])


# ── Schemas ────────────────────────────────────────────────────────────────────

class PromotionIn(BaseModel):
    title: str
    description: Optional[str] = None
    discount_percent: float = 0.0
    bonus_minutes: int = 0
    bonus_balance: float = 0.0
    min_purchase: float = 0.0
    min_tier: Optional[str] = None
    is_active: bool = True
    starts_at: Optional[datetime] = None
    ends_at: Optional[datetime] = None


class RewardIn(BaseModel):
    name: str
    description: Optional[str] = None
    points_cost: int
    stock: int = -1
    image_path: Optional[str] = None
    min_tier: Optional[str] = None
    is_active: bool = True


def _promo_dict(p) -> dict:
    return {
        "id": p.id,
        "title": p.title,
        "description": p.description or "",
        "discount_percent": p.discount_percent,
        "bonus_minutes": p.bonus_minutes,
        "bonus_balance": p.bonus_balance,
        "min_purchase": p.min_purchase,
        "min_tier": p.min_tier,
        "is_active": p.is_active,
        "starts_at": p.starts_at.isoformat() if p.starts_at else None,
        "ends_at": p.ends_at.isoformat() if p.ends_at else None,
        "created_at": p.created_at.isoformat() if p.created_at else None,
    }


def _reward_dict(r) -> dict:
    return {
        "id": r.id,
        "name": r.name,
        "description": r.description or "",
        "points_cost": r.points_cost,
        "stock": r.stock,
        "image_path": r.image_path or "",
        "min_tier": r.min_tier,
        "is_active": r.is_active,
        "created_at": r.created_at.isoformat() if r.created_at else None,
    }


# ── Promotion routes ───────────────────────────────────────────────────────────

@router.get("/promotions/")
async def list_promotions(db: AsyncSession = Depends(get_db)):
    svc = PromotionService(db)
    return [_promo_dict(p) for p in await svc.get_all()]


@router.get("/promotions/active")
async def active_promotions(db: AsyncSession = Depends(get_db)):
    svc = PromotionService(db)
    return [_promo_dict(p) for p in await svc.get_active()]


@router.post("/promotions/", status_code=201)
async def create_promotion(body: PromotionIn, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("promociones"))):
    svc = PromotionService(db)
    p = await svc.create(**body.model_dump())
    return _promo_dict(p)


@router.put("/promotions/{promo_id}")
async def update_promotion(promo_id: int, body: PromotionIn, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("promociones"))):
    svc = PromotionService(db)
    p = await svc.update(promo_id, **body.model_dump())
    if not p:
        raise HTTPException(404, "Promotion not found")
    return _promo_dict(p)


@router.delete("/promotions/{promo_id}", status_code=204)
async def delete_promotion(promo_id: int, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("promociones"))):
    svc = PromotionService(db)
    await svc.delete(promo_id)


# ── Reward routes ──────────────────────────────────────────────────────────────

@router.get("/rewards/")
async def list_rewards(db: AsyncSession = Depends(get_db)):
    svc = RewardService(db)
    return [_reward_dict(r) for r in await svc.get_all()]


@router.get("/rewards/active")
async def active_rewards(db: AsyncSession = Depends(get_db)):
    svc = RewardService(db)
    return [_reward_dict(r) for r in await svc.get_active()]


@router.post("/rewards/", status_code=201)
async def create_reward(body: RewardIn, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("promociones"))):
    svc = RewardService(db)
    r = await svc.create(**body.model_dump())
    return _reward_dict(r)


@router.put("/rewards/{reward_id}")
async def update_reward(reward_id: int, body: RewardIn, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("promociones"))):
    svc = RewardService(db)
    r = await svc.update(reward_id, **body.model_dump())
    if not r:
        raise HTTPException(404, "Reward not found")
    return _reward_dict(r)


@router.delete("/rewards/{reward_id}", status_code=204)
async def delete_reward(reward_id: int, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("promociones"))):
    svc = RewardService(db)
    await svc.delete(reward_id)
