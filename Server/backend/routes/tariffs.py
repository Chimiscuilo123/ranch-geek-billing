from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, update
import json
from backend.models.database import get_db
from backend.models.models import (
    StationGroup,
    StationGroupAssignment,
    Tariff,
    TimePack,
    TimeBonus,
    Station,
    TierConfig,
)
from backend.services.crud import ClientService, StationService, TierService
from backend.services.permissions import require_permission
from backend.services.pricing import PricingService, TariffScheduleService
from backend.services.billing import (
    normalize_round_mode,
    normalize_rules,
    total_for_rules,
)
from pydantic import BaseModel
from typing import Any, Optional
from datetime import datetime, timedelta

router = APIRouter(prefix="/tariffs", tags=["Tariffs"])


# ── Schemas ──


class GroupCreate(BaseModel):
    name: str
    description: str = ""
    color: str = "#3b82f6"
    icon: str = ""


class GroupUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    color: Optional[str] = None
    icon: Optional[str] = None
    is_active: Optional[bool] = None


class TariffCreate(BaseModel):
    group_id: int
    name: str
    description: str = ""
    price_per_hour: float = 0.0
    price_per_minute: float = 0.0
    day_of_week: Optional[int] = None
    start_hour: Optional[int] = None
    end_hour: Optional[int] = None
    client_tier: Optional[str] = None
    minimum_minutes: int = 0
    minimum_charge: float = 0.0
    round_to_minutes: int = 1
    priority: int = 0
    is_active: bool = True
    # Motor de tarifas profesional
    engine: str = "hourly"  # "hourly" | "continuous" | "rules"
    active: Optional[bool] = None
    station_id: Optional[int] = None
    min_charge: Optional[float] = None
    tolerance_minutes: int = 0
    round_mode: str = "none"
    round_step: float = 0.0
    pricing_json: Optional[str] = None
    schedule_json: Optional[str] = None
    client_tiers_json: Optional[str] = None
    # También se aceptan los objetos ya parseados (contrato de la UI).
    pricing: Optional[Any] = None
    schedule: Optional[Any] = None
    client_tiers: Optional[Any] = None


class TariffUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    price_per_hour: Optional[float] = None
    price_per_minute: Optional[float] = None
    day_of_week: Optional[int] = None
    start_hour: Optional[int] = None
    end_hour: Optional[int] = None
    client_tier: Optional[str] = None
    minimum_minutes: Optional[int] = None
    minimum_charge: Optional[float] = None
    round_to_minutes: Optional[int] = None
    priority: Optional[int] = None
    is_active: Optional[bool] = None
    engine: Optional[str] = None
    active: Optional[bool] = None
    station_id: Optional[int] = None
    min_charge: Optional[float] = None
    tolerance_minutes: Optional[int] = None
    round_mode: Optional[str] = None
    round_step: Optional[float] = None
    pricing_json: Optional[str] = None
    schedule_json: Optional[str] = None
    client_tiers_json: Optional[str] = None
    pricing: Optional[Any] = None
    schedule: Optional[Any] = None
    client_tiers: Optional[Any] = None


class PackCreate(BaseModel):
    group_id: Optional[int] = None
    name: str
    description: str = ""
    minutes: int
    price: float
    bonus_minutes: int = 0
    bonus_balance: float = 0.0
    discount_percent: float = 0.0
    is_active: bool = True


class PackUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    minutes: Optional[int] = None
    price: Optional[float] = None
    bonus_minutes: Optional[int] = None
    bonus_balance: Optional[float] = None
    discount_percent: Optional[float] = None
    is_active: Optional[bool] = None


class BonusCreate(BaseModel):
    group_id: Optional[int] = None
    name: str
    trigger_minutes: int
    bonus_minutes: int = 0
    bonus_percent: float = 0.0
    is_active: bool = True


class BonusUpdate(BaseModel):
    name: Optional[str] = None
    trigger_minutes: Optional[int] = None
    bonus_minutes: Optional[int] = None
    bonus_percent: Optional[float] = None
    is_active: Optional[bool] = None


class AssignStation(BaseModel):
    station_id: int
    group_id: Optional[int] = None
    tariff_id: Optional[int] = None
    priority: Optional[int] = None
    clear_special: bool = False


class GroupAssign(BaseModel):
    group_id: int
    tariff_id: int
    priority: Optional[int] = None


class SimulateRequest(BaseModel):
    group_id: Optional[int] = None
    station_id: Optional[int] = None
    minutes: int
    client_tier: str = "standard"
    # Simulador con motor por reglas (opcional; si no viene, se usa el simulador actual)
    billing_engine: Optional[str] = None
    rules: Optional[Any] = None
    billing_rules: Optional[Any] = None
    cycle_minutes: int = 0
    billing_cycle_minutes: Optional[int] = None
    minimum_charge: float = 0.0
    tolerance_minutes: int = 0
    # Simulador con matriz horaria (PanCafe)
    prices: Optional[Any] = None
    matrix_prices: Optional[Any] = None
    cells: Optional[Any] = None
    matrix_cells: Optional[Any] = None
    hora_inicio: Optional[str] = None
    no_charge_until_minutes: int = 0
    round_mode: Optional[str] = None
    round_cents: Optional[int] = None
    # Simulador del motor de tarifas profesional (mismo código que las sesiones)
    tariff_id: Optional[int] = None
    engine: Optional[str] = None
    pricing: Optional[Any] = None
    refs: Optional[Any] = None
    after_last: Optional[str] = None
    rate_per_hour: Optional[float] = None
    block_minutes: Optional[int] = None
    billing_block_minutes: Optional[int] = None
    min_charge: Optional[float] = None
    round_step: Optional[float] = None
    minimum_minutes: int = 0
    round_to_minutes: int = 0
    at: Optional[str] = None


def _parse_local_start(value: Optional[str]) -> datetime:
    """Hora local de inicio para el simulador de matriz ("HH:MM" o ISO)."""
    now_local = datetime.now().astimezone()
    text = str(value or "").strip()
    if not text:
        return now_local
    try:
        parsed = datetime.fromisoformat(text)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=now_local.tzinfo)
        return parsed.astimezone()
    except ValueError:
        pass
    try:
        parts = text.split(":")
        hour = max(0, min(23, int(parts[0])))
        minute = max(0, min(59, int(parts[1]))) if len(parts) > 1 else 0
        return now_local.replace(hour=hour, minute=minute, second=0, microsecond=0)
    except (ValueError, IndexError):
        return now_local


# ── Helpers ──


def _group_to_dict(g: StationGroup, tariff_count: int = 0, station_count: int = 0):
    return {
        "id": g.id,
        "name": g.name,
        "description": g.description,
        "color": g.color,
        "icon": g.icon,
        "is_active": g.is_active,
        "tariff_count": tariff_count,
        "station_count": station_count,
    }


def _json_load(value):
    if not value:
        return None
    try:
        return json.loads(value) if isinstance(value, str) else value
    except (TypeError, ValueError):
        return None


async def _clear_other_station_tariffs(db: AsyncSession, station_id: int, keep_id: int | None = None):
    """Una sola tarifa especial por PC: limpia las demás de esa estación."""
    stmt = update(Tariff).where(Tariff.station_id == station_id)
    if keep_id is not None:
        stmt = stmt.where(Tariff.id != keep_id)
    await db.execute(stmt.values(station_id=None))


def _tariff_to_dict(t: Tariff):
    return {
        "id": t.id,
        "group_id": t.group_id,
        "name": t.name,
        "description": t.description,
        "price_per_hour": t.price_per_hour,
        "price_per_minute": t.price_per_minute,
        "day_of_week": t.day_of_week,
        "start_hour": t.start_hour,
        "end_hour": t.end_hour,
        "client_tier": t.client_tier,
        "minimum_minutes": t.minimum_minutes,
        "minimum_charge": t.minimum_charge,
        "round_to_minutes": t.round_to_minutes,
        "priority": t.priority,
        "is_active": t.is_active,
        "engine": getattr(t, "engine", "hourly") or "hourly",
        "active": bool(getattr(t, "active", None) if getattr(t, "active", None) is not None else t.is_active),
        "station_id": getattr(t, "station_id", None),
        "min_charge": float(getattr(t, "min_charge", 0) or 0),
        "tolerance_minutes": int(getattr(t, "tolerance_minutes", 0) or 0),
        "round_mode": getattr(t, "round_mode", "none") or "none",
        "round_step": float(getattr(t, "round_step", 0) or 0),
        "pricing_json": getattr(t, "pricing_json", None) or "",
        "schedule_json": getattr(t, "schedule_json", None) or "",
        "client_tiers_json": getattr(t, "client_tiers_json", None) or "",
        "pricing": _json_load(getattr(t, "pricing_json", None)),
        "schedule": _json_load(getattr(t, "schedule_json", None)),
        "client_tiers": _json_load(getattr(t, "client_tiers_json", None)),
        "created_at": t.created_at.isoformat() if getattr(t, "created_at", None) else None,
        "updated_at": t.updated_at.isoformat() if getattr(t, "updated_at", None) else None,
    }


def _pack_to_dict(p: TimePack):
    return {
        "id": p.id,
        "group_id": p.group_id,
        "name": p.name,
        "description": p.description,
        "minutes": p.minutes,
        "price": p.price,
        "bonus_minutes": p.bonus_minutes,
        "bonus_balance": p.bonus_balance,
        "discount_percent": p.discount_percent,
        "is_active": p.is_active,
    }


def _bonus_to_dict(b: TimeBonus):
    return {
        "id": b.id,
        "group_id": b.group_id,
        "name": b.name,
        "trigger_minutes": b.trigger_minutes,
        "bonus_minutes": b.bonus_minutes,
        "bonus_percent": b.bonus_percent,
        "is_active": b.is_active,
    }


# ── Groups ──


@router.get("/groups")
async def list_groups(db: AsyncSession = Depends(get_db)):
    q = await db.execute(select(StationGroup).order_by(StationGroup.sort_order))
    groups = q.scalars().all()
    result = []
    for g in groups:
        tc = await db.execute(
            select(func.count(Tariff.id)).where(Tariff.group_id == g.id)
        )
        # Fuente única: Station.group_id (la tabla de asignaciones quedó
        # obsoleta y hacía que los grupos mostraran 0 PCs).
        sc = await db.execute(
            select(func.count(Station.id)).where(Station.group_id == g.id)
        )
        result.append(_group_to_dict(g, tc.scalar() or 0, sc.scalar() or 0))
    return result


@router.post("/groups")
async def create_group(data: GroupCreate, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("tarifas"))):
    g = StationGroup(**data.model_dump())
    db.add(g)
    await db.commit()
    await db.refresh(g)
    return _group_to_dict(g)


@router.put("/groups/{group_id}")
async def update_group(
    group_id: int, data: GroupUpdate, db: AsyncSession = Depends(get_db)
):
    g = await db.get(StationGroup, group_id)
    if not g:
        raise HTTPException(404, "Grupo no encontrado")
    for k, v in data.model_dump(exclude_unset=True).items():
        setattr(g, k, v)
    await db.commit()
    return _group_to_dict(g)


@router.delete("/groups/{group_id}")
async def delete_group(group_id: int, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("tarifas"))):
    g = await db.get(StationGroup, group_id)
    if g:
        await db.delete(g)
        await db.commit()
    return {"status": "deleted"}


# ── Tariffs ──


@router.get("/rates")
async def list_tariffs(group_id: int = None, db: AsyncSession = Depends(get_db)):
    q = select(Tariff)
    if group_id:
        q = q.where(Tariff.group_id == group_id)
    q = q.order_by(Tariff.priority.desc(), Tariff.name)
    result = await db.execute(q)
    return [_tariff_to_dict(t) for t in result.scalars().all()]


@router.post("/rates")
async def create_tariff(data: TariffCreate, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("tarifas"))):
    payload = data.model_dump()
    pricing_obj = payload.pop("pricing", None)
    schedule_obj = payload.pop("schedule", None)
    client_tiers_obj = payload.pop("client_tiers", None)
    if not payload.get("pricing_json") and pricing_obj is not None:
        payload["pricing_json"] = json.dumps(pricing_obj, ensure_ascii=False)
    if not payload.get("schedule_json") and schedule_obj is not None:
        payload["schedule_json"] = json.dumps(schedule_obj, ensure_ascii=False)
    if not payload.get("client_tiers_json") and client_tiers_obj is not None:
        payload["client_tiers_json"] = json.dumps(client_tiers_obj, ensure_ascii=False)
    explicit_active = "active" in data.model_fields_set and data.active is not None
    t = Tariff(**payload)
    if not explicit_active:
        t.active = bool(data.is_active)
    if t.price_per_minute == 0 and t.price_per_hour > 0:
        t.price_per_minute = round(t.price_per_hour / 60, 4)
    db.add(t)
    await db.flush()
    if t.station_id is not None:
        await _clear_other_station_tariffs(db, t.station_id, keep_id=t.id)
    await db.commit()
    await db.refresh(t)
    return _tariff_to_dict(t)


@router.put("/rates/{tariff_id}")
async def update_tariff(
    tariff_id: int, data: TariffUpdate, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("tarifas"))
):
    t = await db.get(Tariff, tariff_id)
    if not t:
        raise HTTPException(404, "Tarifa no encontrada")
    fields = data.model_dump(exclude_unset=True)
    pricing_obj = fields.pop("pricing", None)
    schedule_obj = fields.pop("schedule", None)
    client_tiers_obj = fields.pop("client_tiers", None)
    if pricing_obj is not None and "pricing_json" not in fields:
        fields["pricing_json"] = json.dumps(pricing_obj, ensure_ascii=False)
    if schedule_obj is not None and "schedule_json" not in fields:
        fields["schedule_json"] = json.dumps(schedule_obj, ensure_ascii=False)
    if client_tiers_obj is not None and "client_tiers_json" not in fields:
        fields["client_tiers_json"] = json.dumps(client_tiers_obj, ensure_ascii=False)
    explicit_active = "active" in fields
    for k, v in fields.items():
        setattr(t, k, v)
    if not explicit_active and "is_active" in fields:
        t.active = bool(fields["is_active"])
    if t.price_per_minute == 0 and t.price_per_hour > 0:
        t.price_per_minute = round(t.price_per_hour / 60, 4)
    if t.station_id is not None:
        await _clear_other_station_tariffs(db, t.station_id, keep_id=t.id)
    await db.commit()
    await db.refresh(t)
    return _tariff_to_dict(t)


@router.delete("/rates/{tariff_id}")
async def delete_tariff(tariff_id: int, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("tarifas"))):
    t = await db.get(Tariff, tariff_id)
    if t:
        await db.delete(t)
        await db.commit()
    return {"status": "deleted"}


# ── Packs ──


@router.get("/packs")
async def list_packs(group_id: int = None, db: AsyncSession = Depends(get_db)):
    q = select(TimePack)
    if group_id:
        q = q.where(TimePack.group_id == group_id)
    q = q.order_by(TimePack.sort_order, TimePack.minutes)
    result = await db.execute(q)
    return [_pack_to_dict(p) for p in result.scalars().all()]


@router.post("/packs")
async def create_pack(data: PackCreate, db: AsyncSession = Depends(get_db)):
    p = TimePack(**data.model_dump())
    db.add(p)
    await db.commit()
    await db.refresh(p)
    return _pack_to_dict(p)


@router.put("/packs/{pack_id}")
async def update_pack(
    pack_id: int, data: PackUpdate, db: AsyncSession = Depends(get_db)
):
    p = await db.get(TimePack, pack_id)
    if not p:
        raise HTTPException(404, "Pack no encontrado")
    for k, v in data.model_dump(exclude_unset=True).items():
        setattr(p, k, v)
    await db.commit()
    return _pack_to_dict(p)


@router.delete("/packs/{pack_id}")
async def delete_pack(pack_id: int, db: AsyncSession = Depends(get_db)):
    p = await db.get(TimePack, pack_id)
    if p:
        await db.delete(p)
        await db.commit()
    return {"status": "deleted"}


# ── Bonuses ──


@router.get("/bonuses")
async def list_bonuses(group_id: int = None, db: AsyncSession = Depends(get_db)):
    q = select(TimeBonus)
    if group_id:
        q = q.where(TimeBonus.group_id == group_id)
    q = q.order_by(TimeBonus.trigger_minutes)
    result = await db.execute(q)
    return [_bonus_to_dict(b) for b in result.scalars().all()]


@router.post("/bonuses")
async def create_bonus(data: BonusCreate, db: AsyncSession = Depends(get_db)):
    b = TimeBonus(**data.model_dump())
    db.add(b)
    await db.commit()
    await db.refresh(b)
    return _bonus_to_dict(b)


@router.put("/bonuses/{bonus_id}")
async def update_bonus(
    bonus_id: int, data: BonusUpdate, db: AsyncSession = Depends(get_db)
):
    b = await db.get(TimeBonus, bonus_id)
    if not b:
        raise HTTPException(404, "Bonus no encontrado")
    for k, v in data.model_dump(exclude_unset=True).items():
        setattr(b, k, v)
    await db.commit()
    return _bonus_to_dict(b)


@router.delete("/bonuses/{bonus_id}")
async def delete_bonus(bonus_id: int, db: AsyncSession = Depends(get_db)):
    b = await db.get(TimeBonus, bonus_id)
    if b:
        await db.delete(b)
        await db.commit()
    return {"status": "deleted"}


# ── Station Assignment ──


@router.get("/station-assignments")
async def list_assignments(db: AsyncSession = Depends(get_db)):
    """Asignaciones leídas de `Station.group_id` (fuente única de verdad)."""
    q = await db.execute(
        select(Station, StationGroup)
        .outerjoin(StationGroup, Station.group_id == StationGroup.id)
        .where(Station.group_id.isnot(None))
        .order_by(Station.name)
    )
    return [
        {
            "id": station.id,
            "station_id": station.id,
            "station_name": station.name,
            "group_id": station.group_id,
            "group_name": group.name if group else None,
        }
        for station, group in q.all()
    ]


@router.post("/station-assign")
async def assign_station(data: AssignStation, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("tarifas"))):
    """Asigna una estación a una tarifa especial o a un grupo.

    - `{station_id, tariff_id, priority?}`: tarifa especial de la PC; quita la
      especial anterior de esa estación (una sola por PC).
    - `{station_id, group_id}`: escribe `Station.group_id` (fuente única).
    - `{station_id, clear_special:true}`: quita la tarifa especial.
    """
    station = await db.get(Station, data.station_id)
    if not station:
        raise HTTPException(404, "Estación no encontrada")

    if data.clear_special:
        await db.execute(
            update(Tariff).where(Tariff.station_id == data.station_id).values(station_id=None)
        )
        await db.commit()
        return {"status": "cleared", "station_id": data.station_id}

    if data.tariff_id is not None:
        tariff = await db.get(Tariff, data.tariff_id)
        if not tariff:
            raise HTTPException(404, "Tarifa no encontrada")
        # Una sola tarifa especial por PC.
        await db.execute(
            update(Tariff)
            .where(Tariff.station_id == data.station_id, Tariff.id != tariff.id)
            .values(station_id=None)
        )
        tariff.station_id = data.station_id
        if data.priority is not None:
            tariff.priority = int(data.priority)
        await db.commit()
        await db.refresh(tariff)
        return {
            "status": "assigned",
            "station_id": data.station_id,
            "tariff_id": tariff.id,
            "priority": tariff.priority,
        }

    if data.group_id is None:
        raise HTTPException(422, "group_id, tariff_id o clear_special es obligatorio")
    await StationService(db).assign_group(data.station_id, data.group_id)
    return {"status": "assigned", "station_id": data.station_id, "group_id": data.group_id}


@router.delete("/station-assign/{station_id}")
async def clear_station_special_tariff(station_id: int, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("tarifas"))):
    """Quita la tarifa especial de la PC (vuelve a la del grupo/global)."""
    station = await db.get(Station, station_id)
    if not station:
        raise HTTPException(404, "Estación no encontrada")
    await db.execute(
        update(Tariff).where(Tariff.station_id == station_id).values(station_id=None)
    )
    await db.commit()
    return {"status": "cleared", "station_id": station_id}


@router.post("/group-assign")
async def assign_group(data: GroupAssign, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("tarifas"))):
    """Mueve/prioriza una tarifa dentro de un grupo (contrato de la UI)."""
    tariff = await db.get(Tariff, data.tariff_id)
    if not tariff:
        raise HTTPException(404, "Tarifa no encontrada")
    group = await db.get(StationGroup, data.group_id)
    if not group:
        raise HTTPException(404, "Grupo no encontrado")
    tariff.group_id = data.group_id
    if data.priority is not None:
        tariff.priority = int(data.priority)
    await db.commit()
    await db.refresh(tariff)
    return {"status": "assigned", "group_id": tariff.group_id, "tariff_id": tariff.id, "priority": tariff.priority}


# ── Simulate ──


@router.post("/simulate")
async def simulate_charge(data: SimulateRequest, db: AsyncSession = Depends(get_db)):
    """Calculate what a session would cost.

    - Motor por reglas (`billing_engine="rules"`): usa la misma fórmula que el
      cobro real (`billing.total_for_rules`) con reglas, ciclo, mínimo y tolerancia.
    - Sin ese campo: simulador de tarifa por grupo de siempre.
    """
    engine = str(data.billing_engine or "").strip().lower()
    new_engine = str(data.engine or "").strip().lower()

    # ── Accesos rápidos de tiempo: precio por estación (jerarquía real) ──
    if data.station_id is not None:
        station = await db.get(Station, data.station_id)
        if not station:
            raise HTTPException(400, "Estación no encontrada")
        minutes = max(0, int(data.minutes or 0))
        start_local = _parse_local_start(data.at or data.hora_inicio)
        ends_local = start_local + timedelta(minutes=minutes)
        try:
            config = await ClientService(db).get_station_pricing_config(
                data.station_id, data.client_tier or "bronze", at=start_local
            )
            if not config:
                raise HTTPException(400, "No se pudo resolver el precio de la estación")
            # Overrides explícitos del simulador (opcionales).
            if data.min_charge is not None:
                config["min_charge"] = data.min_charge
            if data.tolerance_minutes:
                config["tolerance_minutes"] = data.tolerance_minutes
            if data.round_mode is not None:
                config["round_mode"] = data.round_mode
            if data.round_step is not None:
                config["round_step"] = data.round_step
            result = PricingService.compute(
                config, start_local, ends_local, client_tier=data.client_tier
            )
        except HTTPException:
            raise
        except ValueError as exc:
            return {"ok": False, "error": str(exc), "total": 0.0, "recommended_cost": 0.0}
        payload = result.to_dict()
        payload.update(
            {
                "ok": True,
                "billing_engine": payload["engine"],
                "station_id": data.station_id,
                "minutes": minutes,
                "start_local": start_local.isoformat(),
                "total": payload["amount"],
                "base_cost": payload["amount"],
                "recommended_cost": payload["amount"],
            }
        )
        return payload

    # ── Simulador del motor de tarifas profesional (mismo PricingService) ──
    hourly_inline = (
        new_engine == "hourly" or engine == "hourly"
    ) and (data.rate_per_hour is not None or data.tariff_id is not None)
    if data.tariff_id is not None or new_engine in {"continuous", "rules"} or hourly_inline:
        if not new_engine:
            new_engine = engine
        minutes = max(0, int(data.minutes or 0))
        start_local = _parse_local_start(data.at or data.hora_inicio)
        ends_local = start_local + timedelta(minutes=minutes)
        try:
            if data.tariff_id is not None:
                tariff = await db.get(Tariff, data.tariff_id)
                if not tariff:
                    raise HTTPException(404, "Tarifa no encontrada")
                config = TariffScheduleService.tariff_config(
                    tariff, reason="tariff_id", client_tier=data.client_tier
                )
            else:
                config = {
                    "tariff_id": None,
                    "engine": new_engine,
                    "min_charge": data.min_charge if data.min_charge is not None else data.minimum_charge,
                    "minimum_charge": data.minimum_charge,
                    "tolerance_minutes": data.tolerance_minutes,
                    "round_mode": data.round_mode,
                    "round_step": data.round_step if data.round_step is not None else 0,
                    "price_per_hour": data.rate_per_hour or 0,
                    "block_minutes": data.block_minutes
                    if data.block_minutes is not None
                    else (data.billing_block_minutes or 0),
                    "round_to_minutes": data.round_to_minutes or 0,
                    "minimum_minutes": data.minimum_minutes or 0,
                }
                if new_engine == "hourly":
                    # El rate del body manda sobre cualquier tarifa de grupo.
                    config["price_per_hour"] = data.rate_per_hour or 0
                elif data.pricing is not None:
                    config["pricing"] = data.pricing
                elif new_engine == "continuous":
                    config["pricing"] = {"refs": data.refs or []}
                else:
                    rules = data.rules if data.rules is not None else data.billing_rules
                    config["pricing"] = {"rules": rules or [], "after_last": data.after_last or "last_rate"}
            result = PricingService.compute(
                config, start_local, ends_local, client_tier=data.client_tier
            )
        except HTTPException:
            raise
        except ValueError as exc:
            return {"ok": False, "error": str(exc), "total": 0.0, "recommended_cost": 0.0}
        payload = result.to_dict()
        payload.update(
            {
                "ok": True,
                "billing_engine": payload["engine"],
                "minutes": minutes,
                "start_local": start_local.isoformat(),
                "total": payload["amount"],
                "base_cost": payload["amount"],
                "recommended_cost": payload["amount"],
            }
        )
        return payload

    if engine == "matrix":
        return {
            "ok": False,
            "billing_engine": "matrix",
            "minutes": max(0, int(data.minutes or 0)),
            "total": 0.0,
            "recommended_cost": 0.0,
            "error": "El motor por matriz horaria está retirado. Usá 'Por reglas' o 'Por hora'.",
        }

    if engine == "rules":
        rules = normalize_rules(data.rules if data.rules is not None else data.billing_rules)
        minutes = max(0, int(data.minutes or 0))
        tolerance = max(0, int(data.tolerance_minutes or 0))
        cycle = max(
            0,
            int(
                data.billing_cycle_minutes
                if data.billing_cycle_minutes is not None
                else (data.cycle_minutes or 0)
            ),
        )
        minimum = max(0.0, float(data.minimum_charge or 0.0))
        if not rules:
            return {
                "billing_engine": "rules",
                "rules": [],
                "minutes": minutes,
                "total": 0.0,
                "recommended_cost": 0.0,
                "error": "No hay reglas configuradas",
            }
        total = total_for_rules(
            rules,
            minutes * 60,
            tolerance_minutes=tolerance,
            cycle_minutes=cycle,
            minimum_charge=minimum,
        )
        return {
            "billing_engine": "rules",
            "rules": rules,
            "minutes": minutes,
            "tolerance_minutes": tolerance,
            "cycle_minutes": cycle,
            "minimum_charge": round(minimum, 2),
            "billable_minutes": max(0, minutes - tolerance),
            "base_cost": total,
            "total": total,
            "minimum_applied": minimum > 0 and total == round(minimum, 2),
            "recommended_cost": total,
        }

    if data.group_id is None:
        raise HTTPException(422, "group_id es obligatorio para simular por tarifa")

    group = await db.get(StationGroup, data.group_id)
    if not group:
        raise HTTPException(404, "Grupo no encontrado")

    # Find best matching tariff
    q = (
        select(Tariff)
        .where(
            Tariff.group_id == data.group_id,
            Tariff.is_active == True,
        )
        .order_by(Tariff.priority.desc())
    )
    result = await db.execute(q)
    tariffs = result.scalars().all()

    tariff = tariffs[0] if tariffs else None
    if not tariff:
        return {"error": "No hay tarifas configuradas para este grupo"}

    minutes = data.minutes
    price_per_min = tariff.price_per_minute or (tariff.price_per_hour / 60)
    base_cost = minutes * price_per_min

    # Apply minimum charge
    if minutes < tariff.minimum_minutes:
        base_cost = max(base_cost, tariff.minimum_charge)

    # Check bonuses
    bq = (
        select(TimeBonus)
        .where(
            TimeBonus.group_id == data.group_id,
            TimeBonus.is_active == True,
            TimeBonus.trigger_minutes <= minutes,
        )
        .order_by(TimeBonus.trigger_minutes.desc())
    )
    bresult = await db.execute(bq)
    bonus = bresult.scalars().first()
    bonus_minutes = 0
    if bonus:
        bonus_minutes = bonus.bonus_minutes + int(minutes * bonus.bonus_percent / 100)

    # Check packs
    pq = (
        select(TimePack)
        .where(
            TimePack.is_active == True,
        )
        .where((TimePack.group_id == data.group_id) | (TimePack.group_id.is_(None)))
        .order_by(TimePack.price)
    )
    presult = await db.execute(pq)
    packs = presult.scalars().all()
    best_pack = None
    pack_savings = 0
    for pack in packs:
        if pack.minutes >= minutes:
            pack_cost = pack.price * (1 - pack.discount_percent / 100)
            savings = base_cost - pack_cost
            if savings > pack_savings:
                pack_savings = savings
                best_pack = pack

    return {
        "group": group.name,
        "tariff": tariff.name,
        "minutes": minutes,
        "price_per_minute": price_per_min,
        "price_per_hour": tariff.price_per_hour,
        "base_cost": round(base_cost, 2),
        "minimum_applied": minutes < tariff.minimum_minutes,
        "bonus_minutes": bonus_minutes,
        "total_minutes_with_bonus": minutes + bonus_minutes,
        "best_pack": _pack_to_dict(best_pack) if best_pack else None,
        "pack_savings": round(pack_savings, 2),
        "recommended_cost": round(
            min(base_cost, best_pack.price * (1 - best_pack.discount_percent / 100))
            if best_pack
            else base_cost,
            2,
        ),
    }


# ── Tiers ──────────────────────────────────────────────────────────────────────


class TierCreate(BaseModel):
    tier: str  # slug, e.g. "vip"
    label: str = ""
    color: str = "#3b82f6"
    icon: str = "⭐"
    min_points: int = 0
    discount_percent: float = 0.0
    points_multiplier: float = 1.0
    points_per_amount: float = 100.0
    can_redeem_products: bool = False


class TierUpdate(BaseModel):
    label: Optional[str] = None
    color: Optional[str] = None
    icon: Optional[str] = None
    min_points: Optional[int] = None
    discount_percent: Optional[float] = None
    points_multiplier: Optional[float] = None
    points_per_amount: Optional[float] = None
    can_redeem_products: Optional[bool] = None


def _tier_to_dict(t: TierConfig) -> dict:
    return {
        "id": t.id,
        "tier": t.tier,
        "label": t.label or t.tier.capitalize(),
        "color": t.color or "",
        "icon": t.icon or "",
        "min_points": t.min_points,
        "discount_percent": t.discount_percent,
        "points_multiplier": t.points_multiplier,
        "points_per_amount": t.points_per_amount if t.points_per_amount else 100.0,
        "can_redeem_products": t.can_redeem_products,
    }


@router.get("/tiers")
async def list_tiers(db: AsyncSession = Depends(get_db)):
    svc = TierService(db)
    tiers = await svc.get_all()
    return [_tier_to_dict(t) for t in tiers]


@router.post("/tiers")
async def create_tier(data: TierCreate, db: AsyncSession = Depends(get_db)):
    slug = data.tier.strip().lower().replace(" ", "_")
    if not slug:
        raise HTTPException(400, "El slug del nivel no puede estar vacío")
    svc = TierService(db)
    kwargs = data.model_dump(exclude={"tier"})
    obj = await svc.upsert(slug, **kwargs)
    return _tier_to_dict(obj)


@router.put("/tiers/{tier}")
async def update_tier(tier: str, data: TierUpdate, db: AsyncSession = Depends(get_db)):
    svc = TierService(db)
    obj = await svc.upsert(tier, **data.model_dump(exclude_none=False))
    return _tier_to_dict(obj)


@router.delete("/tiers/{tier}")
async def delete_tier(tier: str, db: AsyncSession = Depends(get_db)):
    from sqlalchemy import delete as sql_delete
    await db.execute(sql_delete(TierConfig).where(TierConfig.tier == tier))
    await db.commit()
    return {"status": "deleted"}


@router.post("/tiers/{client_id}/check-upgrade")
async def check_tier_upgrade(client_id: int, db: AsyncSession = Depends(get_db)):
    """Force-check and apply a tier upgrade for a specific client."""
    svc = TierService(db)
    new_tier = await svc.auto_upgrade(client_id)
    return {"upgraded": new_tier is not None, "new_tier": new_tier}
