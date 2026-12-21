"""
Lock Screen Configuration Routes — async version
"""

from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, desc, func
from pydantic import BaseModel
from typing import Optional, List
from datetime import datetime

from backend.models.database import get_db
from backend.models.models import (
    LockScreenBackground,
    LockScreenPromo,
    LockScreenSetting,
)

router = APIRouter(prefix="/api/lockscreen", tags=["lock_screen"])


def _app_root() -> Path:
    """Raíz de datos: RANCHGEEK_HOME (modo congelado) o Server/."""
    import os
    env_home = os.environ.get("RANCHGEEK_HOME")
    if env_home:
        return Path(env_home).expanduser().resolve()
    return Path(__file__).resolve().parents[2]


_PROJECT_ROOT = _app_root()
_CLIENT_VISUAL_MEDIA_DIR = (_PROJECT_ROOT / "assets" / "videos").resolve()
_LOCKSCREEN_BG_DIR = (_PROJECT_ROOT / "assets" / "lockscreen").resolve()
for _dir in (_CLIENT_VISUAL_MEDIA_DIR, _LOCKSCREEN_BG_DIR):
    try:
        _dir.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass


# ═══════════════════════════════════════════════════════
#  PYDANTIC SCHEMAS
# ═══════════════════════════════════════════════════════


class BackgroundBase(BaseModel):
    name: str
    file_path: str
    background_type: str = "image"
    group_id: Optional[int] = None
    station_id: Optional[int] = None
    is_active: bool = True
    sort_order: int = 0


class BackgroundCreate(BackgroundBase):
    pass


class BackgroundResponse(BackgroundBase):
    id: int
    created_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class PromoBase(BaseModel):
    icon: str = "🎮"
    title: str
    description: Optional[str] = None
    color: str = "#3b82f6"
    is_active: bool = True
    sort_order: int = 0


class PromoCreate(PromoBase):
    pass


class PromoResponse(PromoBase):
    id: int
    created_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class SettingBase(BaseModel):
    key: str
    value: Optional[str] = None


class SettingCreate(SettingBase):
    pass


class SettingResponse(SettingBase):
    id: int

    class Config:
        from_attributes = True


class LockScreenConfigResponse(BaseModel):
    backgrounds: List[BackgroundResponse]
    promos: List[PromoResponse]
    settings: List[SettingResponse]


# ═══════════════════════════════════════════════════════
#  BACKGROUND ROUTES
# ═══════════════════════════════════════════════════════


@router.get("/backgrounds", response_model=List[BackgroundResponse])
async def get_backgrounds(
    group_id: Optional[int] = None,
    station_id: Optional[int] = None,
    db: AsyncSession = Depends(get_db),
):
    stmt = select(LockScreenBackground).where(LockScreenBackground.is_active == True)

    if group_id is not None:
        stmt = stmt.where(
            (LockScreenBackground.group_id == group_id)
            | (LockScreenBackground.group_id == None)
        )
    elif station_id is not None:
        stmt = stmt.where(
            (LockScreenBackground.station_id == station_id)
            | (LockScreenBackground.station_id == None)
        )

    stmt = stmt.order_by(LockScreenBackground.sort_order)
    result = await db.execute(stmt)
    return result.scalars().all()


@router.get(
    "/backgrounds/for-station/{station_id}", response_model=Optional[BackgroundResponse]
)
async def get_background_for_station(
    station_id: int, db: AsyncSession = Depends(get_db)
):
    from backend.models.models import Station, StationGroupAssignment

    station = await db.get(Station, station_id)
    if not station:
        raise HTTPException(status_code=404, detail="Station not found")

    result = await db.execute(
        select(StationGroupAssignment).where(
            StationGroupAssignment.station_id == station_id
        )
    )
    group_assignment = result.scalar_one_or_none()
    group_id = group_assignment.group_id if group_assignment else None

    base_stmt = select(LockScreenBackground).where(
        LockScreenBackground.is_active == True
    )

    # 1. Per-station
    r = await db.execute(
        base_stmt.where(LockScreenBackground.station_id == station_id)
        .order_by(LockScreenBackground.sort_order.desc())
    )
    bg = r.scalar_one_or_none()
    if bg:
        return bg

    # 2. Per-group
    if group_id:
        r = await db.execute(
            base_stmt.where(LockScreenBackground.group_id == group_id)
            .order_by(LockScreenBackground.sort_order.desc())
        )
        bg = r.scalar_one_or_none()
        if bg:
            return bg

    # 3. Global
    r = await db.execute(
        base_stmt.where(
            (LockScreenBackground.group_id == None)
            & (LockScreenBackground.station_id == None)
        ).order_by(LockScreenBackground.sort_order.desc())
    )
    return r.scalar_one_or_none()


@router.get("/media/{filename}")
async def get_client_visual_media(filename: str):
    safe_name = Path(filename).name
    for search_dir in (_CLIENT_VISUAL_MEDIA_DIR, _LOCKSCREEN_BG_DIR):
        target = (search_dir / safe_name).resolve()
        if search_dir not in target.parents and target != search_dir:
            continue
        if target.exists() and target.is_file():
            return FileResponse(target)
    raise HTTPException(status_code=404, detail="Media not found")


@router.post("/backgrounds", response_model=BackgroundResponse)
async def create_background(
    data: BackgroundCreate, db: AsyncSession = Depends(get_db)
):
    background = LockScreenBackground(**data.model_dump())
    db.add(background)
    await db.commit()
    await db.refresh(background)
    return background


@router.put("/backgrounds/{background_id}", response_model=BackgroundResponse)
async def update_background(
    background_id: int, data: BackgroundCreate, db: AsyncSession = Depends(get_db)
):
    background = await db.get(LockScreenBackground, background_id)
    if not background:
        raise HTTPException(status_code=404, detail="Background not found")

    for key, value in data.model_dump().items():
        setattr(background, key, value)

    await db.commit()
    await db.refresh(background)
    return background


@router.delete("/backgrounds/{background_id}")
async def delete_background(
    background_id: int, db: AsyncSession = Depends(get_db)
):
    background = await db.get(LockScreenBackground, background_id)
    if not background:
        raise HTTPException(status_code=404, detail="Background not found")

    await db.delete(background)
    await db.commit()
    return {"success": True}


# ═══════════════════════════════════════════════════════
#  PROMO ROUTES
# ═══════════════════════════════════════════════════════


@router.get("/promos", response_model=List[PromoResponse])
async def get_promos(db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(LockScreenPromo)
        .where(LockScreenPromo.is_active == True)
        .order_by(LockScreenPromo.sort_order)
    )
    return result.scalars().all()


@router.post("/promos", response_model=PromoResponse)
async def create_promo(data: PromoCreate, db: AsyncSession = Depends(get_db)):
    promo = LockScreenPromo(**data.model_dump())
    db.add(promo)
    await db.commit()
    await db.refresh(promo)
    return promo


@router.put("/promos/{promo_id}", response_model=PromoResponse)
async def update_promo(
    promo_id: int, data: PromoCreate, db: AsyncSession = Depends(get_db)
):
    promo = await db.get(LockScreenPromo, promo_id)
    if not promo:
        raise HTTPException(status_code=404, detail="Promo not found")

    for key, value in data.model_dump().items():
        setattr(promo, key, value)

    await db.commit()
    await db.refresh(promo)
    return promo


@router.delete("/promos/{promo_id}")
async def delete_promo(promo_id: int, db: AsyncSession = Depends(get_db)):
    promo = await db.get(LockScreenPromo, promo_id)
    if not promo:
        raise HTTPException(status_code=404, detail="Promo not found")

    await db.delete(promo)
    await db.commit()
    return {"success": True}


# ═══════════════════════════════════════════════════════
#  SETTINGS ROUTES
# ═══════════════════════════════════════════════════════


@router.get("/settings", response_model=List[SettingResponse])
async def get_settings(db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(LockScreenSetting))
    return result.scalars().all()


@router.get("/settings/{key}", response_model=SettingResponse)
async def get_setting(key: str, db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(LockScreenSetting).where(LockScreenSetting.key == key)
    )
    setting = result.scalar_one_or_none()
    if not setting:
        raise HTTPException(status_code=404, detail="Setting not found")
    return setting


@router.put("/settings/{key}", response_model=SettingResponse)
async def upsert_setting(
    key: str, data: SettingCreate, db: AsyncSession = Depends(get_db)
):
    result = await db.execute(
        select(LockScreenSetting).where(LockScreenSetting.key == key)
    )
    setting = result.scalar_one_or_none()
    if setting:
        setting.value = data.value
    else:
        setting = LockScreenSetting(key=key, value=data.value)
        db.add(setting)

    await db.commit()
    await db.refresh(setting)
    return setting


# ═══════════════════════════════════════════════════════
#  FULL CONFIG ROUTE
# ═══════════════════════════════════════════════════════


@router.get("/config", response_model=LockScreenConfigResponse)
async def get_full_config(db: AsyncSession = Depends(get_db)):
    bg_result = await db.execute(
        select(LockScreenBackground)
        .where(LockScreenBackground.is_active == True)
        .order_by(LockScreenBackground.sort_order)
    )
    promo_result = await db.execute(
        select(LockScreenPromo)
        .where(LockScreenPromo.is_active == True)
        .order_by(LockScreenPromo.sort_order)
    )
    setting_result = await db.execute(select(LockScreenSetting))

    return {
        "backgrounds": bg_result.scalars().all(),
        "promos": promo_result.scalars().all(),
        "settings": setting_result.scalars().all(),
    }


# ═══════════════════════════════════════════════════════
#  TOPUP RANKING ROUTE
# ═══════════════════════════════════════════════════════


@router.get("/topups")
async def get_topup_ranking(limit: int = 10, db: AsyncSession = Depends(get_db)):
    from backend.models.models import Client, Transaction

    # Solo recargas de saldo reales (no consume de sesiones ni transferencias).
    RECARGA_DESC = ("Balance top-up", "Recarga de saldo", "Recarga", "Top-up", "Deposito", "Depósito")
    stmt = (
        select(
            Client.username,
            Client.full_name,
            func.sum(Transaction.amount).label("total"),
        )
        .join(Transaction, Transaction.client_id == Client.id)
        .where(
            Transaction.amount > 0,
            Transaction.description.in_(RECARGA_DESC),
        )
        .group_by(Client.id, Client.username, Client.full_name)
        .order_by(desc("total"))
        .limit(limit)
    )
    result = await db.execute(stmt)
    rows = result.all()

    return [
        {
            "rank": i + 1,
            "username": row.username or row.full_name or "Anonimo",
            "total": float(row.total),
        }
        for i, row in enumerate(rows)
    ]
