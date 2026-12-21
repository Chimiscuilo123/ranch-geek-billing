import logging
import hashlib
import socket
from pathlib import Path
from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func
from backend.models.database import get_db
from backend.models.models import Station, Session, User, SystemConfig, Client, TierConfig, StationLog, StationGroup
from backend.services.crud import StationService, SessionService, ClientService
from backend.services.dashboard import build_live_session_snapshot
from backend.services.websocket_manager import ws_manager
from shared.schemas import (
    StationResponse,
    StationCreate,
    SessionCreate,
    SessionResponse,
)
from shared.constants import (StationStatus, StationType, SessionStatus, UserRole,
                             PaymentMethod)
from typing import List, Optional
from pydantic import BaseModel
from datetime import datetime, timezone
import json

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/stations", tags=["Stations"])


def _lan_ip() -> str:
    """IP de LAN de esta PC (para que los clientes puedan descargar el setup)."""
    import re

    candidates: list[str] = []
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = str(info[4][0])
            if ip.startswith("127.") or ip in candidates:
                continue
            candidates.append(ip)
    except OSError:
        pass

    def score(ip: str) -> int:
        if ip.startswith("192.168."):
            return 0
        if ip.startswith("10."):
            return 1
        if re.match(r"^172\.(1[6-9]|2\d|3[01])\.", ip):
            return 2
        if ip.startswith("169.254."):
            return 8
        if ip.startswith("100."):
            # 100.64/10 = CGNAT (Tailscale y similares): el cliente no llega.
            return 9
        return 5

    usable = [ip for ip in candidates if score(ip) < 9]
    if not usable:
        return ""
    usable.sort(key=score)
    return usable[0]


class EndSessionBody(BaseModel):
    """Forma de pago al cerrar la sesión (wallet = descuenta de la cuenta)."""

    payment_method: str = "cash"      # cash | card | transfer | wallet
    operator_id: int | None = None
    already_charged: bool = False     # el admin ya registró el cobro/movimiento


class TimeAction(BaseModel):
    minutes: int = 60
    free: bool = False
    tariff_id: int | None = None    # if set, use this tariff's rate/params to start the session
    minutes_limit: int = 0          # 0 = unlimited (open session)
    money_limit: float = 0.0        # 0.0 = unlimited
    billing_mode: str = "hourly"    # "hourly" | "flat_rate" (paquete precio fijo)
    flat_rate_amount: float = 0.0   # precio fijo para billing_mode="flat_rate"


class RateUpdate(BaseModel):
    tariff_id: int


class InactivityAlertBody(BaseModel):
    message: str = "PC sin movimiento"
    session_id: int | None = None
    client_name: str = ""
    free: bool = False


class StartClientBody(BaseModel):
    """Body para iniciar sesión de un cliente en una estación.

    El admin web usa `?client_id=N` (compatibilidad), mientras que el cliente
    nuevo manda JSON `{"client_id": N}`. El endpoint acepta ambos formatos.
    """

    client_id: int


class StationCreateBody(BaseModel):
    name: str
    station_type: str = "standard"
    ip_address: Optional[str] = None
    mac_address: Optional[str] = None
    rate_per_hour: float = 0.0
    group_id: Optional[int] = None


async def _station_effective_tariff(db: AsyncSession, station_id: int) -> dict:
    """Tarifa efectiva de una estación: especial PC > grupo > global."""
    from backend.services.pricing import TariffScheduleService

    snapshot = await TariffScheduleService(db).resolve(station_id=station_id)
    if snapshot:
        source = "station" if snapshot.get("reason") == "station_special" else "group"
        return {
            "tariff_id": snapshot.get("tariff_id"),
            "tariff_name": snapshot.get("name") or "",
            "tariff_source": source,
        }
    return {
        "tariff_id": None,
        "tariff_name": "Sistema de cobro global",
        "tariff_source": "global",
    }


async def _build_station_session_payload(
    db: AsyncSession, station: Station, session: Session
) -> dict:
    client = await db.get(Client, session.client_id) if session.client_id else None
    user = await db.get(User, client.user_id) if client and client.user_id else None
    tier_value = (
        client.tier.value if client and hasattr(client.tier, "value") else str(client.tier or "bronze")
        if client
        else "bronze"
    )
    tier_label = ""
    if tier_value:
        tier_q = await db.execute(select(TierConfig).where(TierConfig.tier == tier_value))
        tier_row = tier_q.scalar_one_or_none()
        if tier_row:
            tier_label = tier_row.label or ""
    role_value = user.role.value if user and hasattr(user.role, "value") else str(user.role or "") if user else None
    snapshot = build_live_session_snapshot(
        session,
        station_name=station.name or "",
        client_name=client.username if client else "",
        client_full_name=(client.full_name or client.username or "") if client else "",
        client_avatar_path=client.avatar_path if client else None,
        client_tier=tier_value or "bronze",
        client_balance=float(client.balance or 0.0) if client else 0.0,
        client_points=int(client.points or 0) if client else 0,
        client_email=client.email if client else "",
        client_role=role_value,
        tier_label=tier_label or None,
    )
    print(
        f"[stations:snapshot] station_id={station.id} session_id={session.id} "
        f"status={session.status.value if hasattr(session.status, 'value') else session.status} "
        f"rate={float(session.rate_per_hour or 0.0):.2f} "
        f"elapsed={snapshot.get('elapsed_seconds')} total={snapshot.get('display_total_cost')}"
    )
    return snapshot


@router.get("/")
async def list_stations(db: AsyncSession = Depends(get_db)):
    svc = StationService(db)
    stations = await svc.get_all()
    group_map = await svc.get_group_map()
    result = []
    for s in stations:
        ginfo = group_map.get(s.id, {})

        # Get active session info - use client_id directly to avoid lazy loading
        session_info = {}
        from backend.models.models import Session, SessionStatus

        active_q = await db.execute(
            select(Session)
            .where(
                Session.station_id == s.id,
                Session.status.in_(
                    [SessionStatus.ACTIVE, SessionStatus.PAUSED, SessionStatus.PENDING_PAYMENT]
                ),
            )
            .order_by(Session.started_at.desc())
            .limit(1)
        )
        active_session = active_q.scalar_one_or_none()
        if active_session and active_session.client_id:
            # Get client name directly from client_id using a separate query
            from backend.models.models import Client

            client_q = await db.execute(
                select(Client).where(Client.id == active_session.client_id).limit(1)
            )
            client = client_q.scalar_one_or_none()
            if client:
                linked_user = await db.get(User, client.user_id) if client.user_id else None
                role_value = (
                    linked_user.role.value if linked_user and hasattr(linked_user.role, "value")
                    else str(linked_user.role or "") if linked_user else None
                )
                session_info = build_live_session_snapshot(
                    active_session,
                    station_name=s.name or "",
                    client_name=client.username or "",
                    client_full_name=client.full_name or client.username or "",
                    client_avatar_path=client.avatar_path,
                    client_tier=client.tier.value if client.tier else "bronze",
                    client_balance=float(client.balance or 0.0),
                    client_points=int(client.points or 0),
                    client_email=client.email,
                    client_role=role_value,
                )

        effective_tariff = await _station_effective_tariff(db, s.id)
        result.append(
            {
                "id": s.id,
                "name": s.name,
                "station_type": s.station_type.value if s.station_type else "standard",
                "status": s.status.value if s.status else "available",
                "ip_address": s.ip_address,
                "mac_address": s.mac_address,
                "rate_per_hour": float(session_info.get("rate_per_hour") or s.rate_per_hour or 0.0),
                "session_rate_per_hour": float(session_info.get("rate_per_hour") or 0.0),
                "session_total_cost": float(session_info.get("display_total_cost") or 0.0),
                "session_id": session_info.get("session_id"),
                "current_user": session_info.get("client_full_name") or session_info.get("client_name"),
                "client_username": session_info.get("client_name"),
                "started_at": session_info.get("started_at"),
                "session_remaining_seconds": int(session_info.get("elapsed_seconds") or 0),
                "session_elapsed_seconds": int(session_info.get("elapsed_seconds") or 0),
                "session_minutes_limit": int(active_session.minutes_limit or 0) if active_session else 0,
                "session_money_limit": float(active_session.money_limit or 0.0) if active_session else 0.0,
                # Cobro configurable: minutos gratis + fracción/bloque
                "tolerance_minutes": int(session_info.get("tolerance_minutes") or 0),
                "billing_block_minutes": int(session_info.get("billing_block_minutes") or 0),
                "block_price": float(session_info.get("block_price") or 0.0),
                "session_tolerance_minutes": int(session_info.get("tolerance_minutes") or 0),
                "session_billing_block_minutes": int(session_info.get("billing_block_minutes") or 0),
                "session_block_price": float(session_info.get("block_price") or 0.0),
                # Motor de cobro opcional por reglas (CyberPlanet)
                "billing_engine": session_info.get("billing_engine") or "hourly",
                "billing_rules": session_info.get("billing_rules") or [],
                "billing_cycle_minutes": int(session_info.get("billing_cycle_minutes") or 0),
                "billing_minimum_charge": float(session_info.get("billing_minimum_charge") or 0.0),
                "billing_matrix_prices": session_info.get("billing_matrix_prices") or [],
                "billing_matrix_cells": session_info.get("billing_matrix_cells") or [],
                "billing_round_mode": session_info.get("billing_round_mode") or "none",
                "billing_round_cents": int(session_info.get("billing_round_cents") or 0),
                "billing_no_charge_until_minutes": int(session_info.get("billing_no_charge_until_minutes") or 0),
                "tariff_id": effective_tariff.get("tariff_id"),
                "tariff_name": effective_tariff.get("tariff_name"),
                "tariff_source": effective_tariff.get("tariff_source"),
                "session_tariff_id": session_info.get("tariff_id"),
                "pricing_engine": session_info.get("pricing_engine") or "hourly",
                "pricing_json": session_info.get("pricing_json") or "",
                "min_charge": float(session_info.get("min_charge") or 0),
                "round_mode": session_info.get("round_mode") or "none",
                "round_step": float(session_info.get("round_step") or 0),
                "total_earned_today": getattr(s, "total_earned_today", 0.0),
                "cpu_usage": s.cpu_usage,
                "ram_usage": s.ram_usage,
                "is_online": bool(s.is_online or s.id in ws_manager.client_connections),
                "client_connected": s.id in ws_manager.client_connections,
                "created_at": s.created_at.isoformat() if s.created_at else None,
                "group_id": s.group_id if getattr(s, "group_id", None) is not None else ginfo.get("group_id"),
                "group_name": ginfo.get("group_name"),
                "group_color": ginfo.get("group_color"),
                "group_icon": ginfo.get("group_icon"),
            }
        )
    return result


@router.get("/hardware-ranking")
async def get_hardware_ranking(limit: int = 5, db: AsyncSession = Depends(get_db)):
    """Top N stations by avg CPU temperature in the last 24 h."""
    from backend.models.models import HardwareReading
    from sqlalchemy import func as _func, desc as _desc
    from datetime import timedelta, timezone

    since = datetime.now(timezone.utc) - timedelta(hours=24)
    stmt = (
        select(
            HardwareReading.station_id,
            _func.avg(HardwareReading.cpu_temp).label("cpu_temp_avg"),
            _func.max(HardwareReading.cpu_temp).label("cpu_temp_max"),
            _func.avg(HardwareReading.gpu_temp).label("gpu_temp_avg"),
            _func.max(HardwareReading.gpu_temp).label("gpu_temp_max"),
            _func.count(HardwareReading.id).label("reading_count"),
        )
        .where(HardwareReading.recorded_at >= since)
        .group_by(HardwareReading.station_id)
        .order_by(_desc("cpu_temp_avg"))
        .limit(limit)
    )
    rows = (await db.execute(stmt)).all()
    result = []
    for row in rows:
        st = (
            await db.execute(select(Station).where(Station.id == row.station_id))
        ).scalar_one_or_none()
        result.append(
            {
                "station_id": row.station_id,
                "station_name": st.name if st else f"PC{row.station_id}",
                "cpu_temp_avg": round(float(row.cpu_temp_avg or 0), 1),
                "cpu_temp_max": round(float(row.cpu_temp_max or 0), 1),
                "gpu_temp_avg": round(float(row.gpu_temp_avg or 0), 1),
                "gpu_temp_max": round(float(row.gpu_temp_max or 0), 1),
                "reading_count": row.reading_count,
            }
        )
    return result


@router.get("/{station_id}", response_model=StationResponse)
async def get_station(station_id: int, db: AsyncSession = Depends(get_db)):
    """Devuelve una estación con su sesión activa.

    Importante: `session_id`/`current_user` se calculan igual que en el
    listado; antes el GET individual los devolvía vacíos y el cliente no
    detectaba una sesión abierta desde el administrador.
    """
    svc = StationService(db)
    station = await svc.get_by_id(station_id)
    if not station:
        raise HTTPException(404, "Station not found")
    activa = await db.execute(
        select(Session).where(
            Session.station_id == station_id,
            Session.status.in_([SessionStatus.ACTIVE, SessionStatus.PAUSED]),
        ).order_by(Session.id.desc()).limit(1)
    )
    sesion = activa.scalar_one_or_none()
    datos = StationResponse.model_validate(station).model_dump()
    effective = await _station_effective_tariff(db, station_id)
    datos.update(
        {
            "group_id": getattr(station, "group_id", None),
            "group_name": None,
            "tariff_id": effective["tariff_id"],
            "tariff_name": effective["tariff_name"],
            "tariff_source": effective["tariff_source"],
            "session_tariff_id": None,
        }
    )
    if getattr(station, "group_id", None) is not None:
        group = await db.get(StationGroup, station.group_id)
        if group:
            datos["group_name"] = group.name
    if sesion is not None:
        cliente = await db.get(Client, sesion.client_id) if sesion.client_id else None
        snapshot = build_live_session_snapshot(
            sesion,
            station_name=station.name or "",
            client_name=cliente.username if cliente else "",
            client_full_name=(cliente.full_name or cliente.username or "") if cliente else "",
            client_avatar_path=cliente.avatar_path if cliente else None,
            client_tier=cliente.tier.value if cliente and cliente.tier else "bronze",
            client_balance=float(cliente.balance or 0.0) if cliente else 0.0,
            client_points=int(cliente.points or 0) if cliente else 0,
            client_email=cliente.email if cliente else "",
        )
        datos.update(
            {
                "session_id": sesion.id,
                "current_user": (cliente.full_name or cliente.username) if cliente else None,
                "session_rate_per_hour": snapshot["rate_per_hour"],
                "session_total_cost": snapshot["display_total_cost"],
                "session_elapsed_seconds": snapshot["elapsed_seconds"],
                "session_remaining_seconds": snapshot["elapsed_seconds"],
                "session_minutes_limit": snapshot["minutes_limit"],
                "session_money_limit": snapshot["money_limit"],
                # Cobro configurable: minutos gratis + fracción/bloque
                "tolerance_minutes": snapshot["tolerance_minutes"],
                "billing_block_minutes": snapshot["billing_block_minutes"],
                "block_price": snapshot["block_price"],
                "session_tolerance_minutes": snapshot["tolerance_minutes"],
                "session_billing_block_minutes": snapshot["billing_block_minutes"],
                "session_block_price": snapshot["block_price"],
                # Motor de cobro opcional por reglas (CyberPlanet)
                "billing_engine": snapshot["billing_engine"],
                "billing_rules": snapshot["billing_rules"],
                "billing_cycle_minutes": snapshot["billing_cycle_minutes"],
                "billing_minimum_charge": snapshot["billing_minimum_charge"],
                "billing_matrix_prices": snapshot["billing_matrix_prices"],
                "billing_matrix_cells": snapshot["billing_matrix_cells"],
                "billing_round_mode": snapshot["billing_round_mode"],
                "billing_round_cents": snapshot["billing_round_cents"],
                "billing_no_charge_until_minutes": snapshot["billing_no_charge_until_minutes"],
                "session_tariff_id": snapshot["tariff_id"],
                "tariff_id": snapshot["tariff_id"],
                "pricing_engine": snapshot["pricing_engine"],
                "pricing_json": snapshot["pricing_json"],
                "min_charge": snapshot["min_charge"],
                "round_mode": snapshot["round_mode"],
                "round_step": snapshot["round_step"],
            }
        )
        # OJO: no tocar `status` con el estado de la SESIÓN ("active" no es un
        # estado válido de estación). La estación ya queda "in_use" al abrir.
    return datos


async def _global_default_rate(db: AsyncSession) -> float:
    from backend.models.models import SystemConfig

    row = (
        await db.execute(select(SystemConfig).where(SystemConfig.key == "default_rate_per_hour"))
    ).scalar_one_or_none()
    try:
        value = float(row.value) if row is not None else 0.0
    except (TypeError, ValueError):
        value = 0.0
    return value if value > 0 else float(settings.DEFAULT_RATE_PER_HOUR or 0.0)


@router.post("/")
async def create_station(data: StationCreateBody, db: AsyncSession = Depends(get_db)):
    svc = StationService(db)
    station = await svc.create(
        name=data.name,
        station_type=StationType(data.station_type),
        ip=data.ip_address,
        mac=data.mac_address,
        rate=float(data.rate_per_hour or 0.0) or await _global_default_rate(db),
    )
    if data.group_id is not None:
        await svc.assign_group(station.id, data.group_id)
    return {
        "id": station.id,
        "name": station.name,
        "status": station.status.value,
        "station_type": station.station_type.value,
        "ip_address": station.ip_address,
        "mac_address": station.mac_address,
        "rate_per_hour": station.rate_per_hour,
        "is_online": station.is_online,
        "created_at": station.created_at.isoformat(),
        "group_id": data.group_id,
        "cpu_usage": 0.0,
        "ram_usage": 0.0,
        "session_remaining_seconds": 0,
        "total_earned_today": 0.0,
    }


class SwapBody(BaseModel):
    station_id_a: int
    station_id_b: int


class MoveSessionBody(BaseModel):
    from_station_id: int
    to_station_id: int


@router.post("/move-session")
async def move_session(body: MoveSessionBody, db: AsyncSession = Depends(get_db)):
    """Mueve la sesión activa de una estación a otra (arrastrar PC sobre PC)."""
    src = await db.get(Station, body.from_station_id)
    dst = await db.get(Station, body.to_station_id)
    if not src or not dst:
        raise HTTPException(404, "Estación no encontrada")
    if src.id == dst.id:
        raise HTTPException(400, "Es la misma estación")

    async def _active(sid: int):
        q = await db.execute(
            select(Session).where(
                Session.station_id == sid,
                Session.status.in_([SessionStatus.ACTIVE, SessionStatus.PAUSED]),
            ).order_by(Session.started_at.desc()).limit(1)
        )
        return q.scalar_one_or_none()

    session = await _active(src.id)
    if not session:
        raise HTTPException(400, "La PC de origen no tiene una sesión activa")
    if await _active(dst.id):
        raise HTTPException(400, "La PC de destino ya tiene una sesión")

    previous_status = session.status
    session.station_id = dst.id
    src.status = StationStatus.AVAILABLE
    # El destino queda en uso aunque estuviera apagado o en mantenimiento.
    dst.status = (
        StationStatus.PAUSED if previous_status == SessionStatus.PAUSED else StationStatus.IN_USE
    )
    if hasattr(dst, "is_online") and dst.is_online is None:
        dst.is_online = False
    await db.commit()

    await ws_manager.notify_state_change(
        "session_moved",
        {
            "session_id": session.id,
            "from_station_id": src.id,
            "to_station_id": dst.id,
            "station_id": dst.id,
        },
    )
    await _log_station_event(
        db, dst.id, "move",
        f"Sesión movida de {src.name} a {dst.name}",
    )
    return {
        "ok": True,
        "session_id": session.id,
        "from_station_id": src.id,
        "to_station_id": dst.id,
    }


@router.post("/swap")
async def swap_stations(body: SwapBody, db: AsyncSession = Depends(get_db)):
    """Intercambia las sesiones activas entre dos estaciones."""
    id_a, id_b = body.station_id_a, body.station_id_b

    station_a = await db.get(Station, id_a)
    station_b = await db.get(Station, id_b)
    if not station_a or not station_b:
        raise HTTPException(404, "Estación no encontrada")

    async def _get_active(sid: int):
        q = await db.execute(
            select(Session).where(
                Session.station_id == sid,
                Session.status.in_([SessionStatus.ACTIVE, SessionStatus.PAUSED]),
            ).order_by(Session.started_at.desc()).limit(1)
        )
        return q.scalar_one_or_none()

    sess_a = await _get_active(id_a)
    sess_b = await _get_active(id_b)

    # Move sessions to the opposite station
    if sess_a:
        sess_a.station_id = id_b
    if sess_b:
        sess_b.station_id = id_a

    # Swap station status flags
    status_a = station_a.status
    status_b = station_b.status
    station_a.status = status_b
    station_b.status = status_a

    await db.commit()

    await ws_manager.notify_state_change(
        "stations_swapped", {"station_id_a": id_a, "station_id_b": id_b}
    )
    await _log_station_event(
        db, id_a, "swap",
        f"Terminal intercambiada: {station_a.name} ↔ {station_b.name}",
    )

    return {"ok": True, "station_id_a": id_a, "station_id_b": id_b}


@router.post("/checkin")
async def checkin_station(
    name: str,
    request: Request,
    ip_address: Optional[str] = None,
    mac_address: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
):
    """Client app calls this on startup to register/update its station."""
    client_ip = ip_address or (request.client.host if request.client else None)
    now = datetime.now(timezone.utc)
    svc = StationService(db)

    normalized_name = str(name or "").strip()
    normalized_mac = str(mac_address or "").strip().upper()
    station = None

    # MAC is the physical identity.  A copied station.json must never make two
    # real PCs share a monitor stream or active session just because their
    # configured names happen to match.
    if normalized_mac:
        result = await db.execute(
            select(Station).where(func.upper(Station.mac_address) == normalized_mac)
        )
        station = result.scalar_one_or_none()

    if station is None:
        result = await db.execute(select(Station).where(Station.name == normalized_name))
        station = result.scalar_one_or_none()
        if (station and station.mac_address and normalized_mac
                and str(station.mac_address).upper() != normalized_mac):
            # El nombre ya existe con otra MAC. Si nadie la está usando, la PC
            # real adopta el nombre y se actualiza la MAC (cambios de placa/red
            # o una estación creada a mano con datos viejos). Solo se rechaza
            # cuando hay una sesión activa: ahí sí serían dos PCs distintas.
            en_uso = await db.execute(
                select(Session).where(
                    Session.station_id == station.id,
                    Session.status.in_([SessionStatus.ACTIVE, SessionStatus.PAUSED]),
                ).limit(1)
            )
            if en_uso.scalar_one_or_none() is not None:
                raise HTTPException(
                    409,
                    f"La estación '{normalized_name}' ya está vinculada a otra PC "
                    "con una sesión activa. Cierra esa sesión o cambia el nombre "
                    "de esta PC.",
                )
            logger.warning(
                "checkin: la estación '%s' (#%s) cambia de MAC %s -> %s",
                normalized_name, station.id, station.mac_address, normalized_mac,
            )

    if not station:
        station = Station(
            name=normalized_name,
            ip_address=client_ip,
            mac_address=normalized_mac or None,
            is_online=True,
            last_seen=now,
        )
        db.add(station)
    else:
        if client_ip:
            station.ip_address = client_ip
        if normalized_mac:
            station.mac_address = normalized_mac
        station.is_online = True
        station.last_seen = now
        active_q = await db.execute(
            select(Session)
            .where(
                Session.station_id == station.id,
                Session.status.in_([SessionStatus.ACTIVE, SessionStatus.PAUSED]),
            )
            .order_by(Session.started_at.desc())
            .limit(1)
        )
        active_session = active_q.scalar_one_or_none()
        if active_session:
            station.status = (
                StationStatus.PAUSED
                if active_session.status == SessionStatus.PAUSED
                else StationStatus.IN_USE
            )
        elif station.status == StationStatus.OFFLINE:
            station.status = StationStatus.AVAILABLE
        await svc.unarchive(station.id)

    await db.commit()
    await db.refresh(station)

    await ws_manager.notify_state_change(
        "station_online", {"station_id": station.id, "name": station.name}
    )
    return {
        "id": station.id,
        "name": station.name,
        "status": station.status.value if station.status else "available",
        "ip_address": station.ip_address,
    }


@router.put("/{station_id}")
async def update_station(
    station_id: int, data: StationCreateBody, db: AsyncSession = Depends(get_db)
):
    svc = StationService(db)
    station = await svc.update(
        station_id=station_id,
        name=data.name,
        station_type=StationType(data.station_type),
        ip=data.ip_address,
        mac=data.mac_address,
        rate=float(data.rate_per_hour or 0.0) or await _global_default_rate(db),
    )
    if not station:
        raise HTTPException(404, "Station not found")
    await svc.assign_group(station_id, data.group_id)
    gmap = await svc.get_group_map()
    ginfo = gmap.get(station_id, {})
    return {
        "id": station.id,
        "name": station.name,
        "status": station.status.value,
        "station_type": station.station_type.value,
        "ip_address": station.ip_address,
        "mac_address": station.mac_address,
        "rate_per_hour": station.rate_per_hour,
        "is_online": station.is_online,
        "created_at": station.created_at.isoformat(),
        "group_id": ginfo.get("group_id"),
        "group_name": ginfo.get("group_name"),
        "cpu_usage": station.cpu_usage,
        "ram_usage": station.ram_usage,
        "session_remaining_seconds": 0,
        "total_earned_today": 0.0,
    }


@router.delete("/{station_id}")
async def delete_station(station_id: int, db: AsyncSession = Depends(get_db)):
    svc = StationService(db)
    result = await svc.delete(station_id)
    if not result:
        raise HTTPException(404, "Station not found")
    if isinstance(result, dict):
        station = result.get("station")
        status = result.get("status") or "deleted"
        return {
            "status": status,
            "station_id": getattr(station, "id", station_id),
            "name": getattr(station, "name", None),
        }
    return {"status": "deleted", "station_id": station_id}


@router.post("/{station_id}/archive")
async def archive_station(station_id: int, db: AsyncSession = Depends(get_db)):
    svc = StationService(db)
    result = await svc.archive(station_id)
    if not result:
        raise HTTPException(404, "Station not found")
    station = result.get("station")
    return {
        "status": "archived",
        "station_id": getattr(station, "id", station_id),
        "name": getattr(station, "name", None),
    }


# --- Session actions ---


@router.post("/{station_id}/start")
async def start_session(
    station_id: int, body: TimeAction, db: AsyncSession = Depends(get_db)
):
    svc = SessionService(db)
    station_svc = StationService(db)
    client_svc = ClientService(db)
    station = await station_svc.get_by_id(station_id)
    if not station:
        raise HTTPException(404, "Station not found")
    if station.status in (StationStatus.IN_USE, StationStatus.PAUSED):
        # Si la tarjeta quedó desactualizada pero hay sesión activa, devolverla
        # (inicio idempotente). Si no hay ninguna, corregir el estado y seguir.
        _q = await db.execute(
            select(Session).where(
                Session.station_id == station_id,
                Session.status.in_([SessionStatus.ACTIVE, SessionStatus.PAUSED]),
            ).order_by(Session.started_at.desc()).limit(1)
        )
        _existing = _q.scalar_one_or_none()
        if _existing is not None:
            return await _build_station_session_payload(db, station, _existing)
        station.status = StationStatus.AVAILABLE
        await db.commit()

    # Doble candado: verificar sesión activa en DB aunque el status no refleje IN_USE
    from backend.models.models import Session as _Session
    _active_q = await db.execute(
        select(_Session).where(
            _Session.station_id == station_id,
            _Session.status.in_([SessionStatus.ACTIVE, SessionStatus.PAUSED]),
        ).limit(1)
    )
    _active_session = _active_q.scalar_one_or_none()
    if _active_session is not None:
        # Doble clic o reintento: la sesión ya existe; devolverla en vez de
        # mostrar un error contradictorio con la tarjeta.
        if station.status != StationStatus.IN_USE:
            station.status = StationStatus.IN_USE
            await db.commit()
        return await _build_station_session_payload(db, station, _active_session)

    print(f"[START] Station {station_id} status: {station.status}, free: {body.free}")

    if body.free:
        session = await svc.start_free_session(station_id)
        if not session:
            raise HTTPException(400, "No se puede iniciar sesión gratuita")
        await ws_manager.notify_state_change(
            "session_started",
            {
                "station_id": station_id,
                "station_name": station.name,
                "session_id": session.id,
                "free": True,
            },
        )
        await _log_station_event(db, station_id, "free_start",
                                 f"Sesión gratuita iniciada en {station.name}")
        return await _build_station_session_payload(db, station, session)

    # Manual start - no client required, no balance check
    # This is for "Iniciar" button - general start without account
    rate = 0.0
    billing_mode = body.billing_mode or "hourly"
    flat_rate_amount = float(body.flat_rate_amount or 0.0)
    minimum_minutes = 0
    round_to_minutes = 1
    minimum_charge = 0.0

    if body.tariff_id:
        from backend.models.models import Tariff as TariffModel
        tariff_obj = await db.get(TariffModel, body.tariff_id)
        if tariff_obj:
            rate = float(tariff_obj.price_per_hour or 0.0)
            minimum_minutes = int(tariff_obj.minimum_minutes or 0)
            round_to_minutes = max(1, int(tariff_obj.round_to_minutes or 1))
            minimum_charge = float(tariff_obj.minimum_charge or 0.0)
    if rate <= 0 and billing_mode != "flat_rate":
        rate = await client_svc.get_tariff_rate_for_station(station_id, "bronze")
    if rate <= 0 and billing_mode != "flat_rate":
        rate = float(station.rate_per_hour or 1500.0)
    session = await svc.start_manual_session(
        station_id, rate,
        minutes_limit=body.minutes_limit,
        money_limit=body.money_limit,
        billing_mode=billing_mode,
        flat_rate_amount=flat_rate_amount,
        minimum_minutes=minimum_minutes,
        round_to_minutes=round_to_minutes,
        minimum_charge=minimum_charge,
        tariff_id=body.tariff_id,
    )
    if not session:
        raise HTTPException(
            400, "No se puede iniciar la estación. Verifica que esté disponible."
        )

    await ws_manager.notify_state_change(
        "session_started",
        {
            "station_id": station_id,
            "station_name": station.name,
            "session_id": session.id,
        },
    )
    limit_desc = (f" — límite {body.minutes_limit} min" if body.minutes_limit
                  else f" — límite ${body.money_limit:.2f}" if body.money_limit else "")
    await _log_station_event(db, station_id, "session_start",
                             f"Sesión iniciada en {station.name}{limit_desc}")
    return await _build_station_session_payload(db, station, session)


class ExtendSession(BaseModel):
    minutes_add: int = 0
    money_add: float = 0.0


@router.post("/{station_id}/session/extend")
async def extend_station_session(
    station_id: int, body: ExtendSession, db: AsyncSession = Depends(get_db)
):
    """Add minutes or money to the active session's limit.
    If the session currently has no limit (0), the new limit is calculated from
    current elapsed + the added amount, effectively giving that much time from now.
    """
    from datetime import timezone as _tz
    from backend.services.dashboard import build_live_session_snapshot

    active_q = await db.execute(
        select(Session).where(
            Session.station_id == station_id,
            Session.status.in_([SessionStatus.ACTIVE, SessionStatus.PAUSED]),
        ).order_by(Session.started_at.desc()).limit(1)
    )
    session = active_q.scalar_one_or_none()
    if not session:
        raise HTTPException(404, "No active session for this station")

    if body.minutes_add > 0:
        if session.minutes_limit == 0:
            # Open session: anchor limit to elapsed + extra
            started_at = session.started_at
            if started_at and started_at.tzinfo is None:
                started_at = started_at.replace(tzinfo=_tz.utc)
            elapsed = int((datetime.now(_tz.utc) - started_at).total_seconds()
                          - (session.total_paused_seconds or 0)) if started_at else 0
            session.minutes_limit = max(0, elapsed // 60) + body.minutes_add
        else:
            session.minutes_limit += body.minutes_add

    if body.money_add > 0:
        if session.money_limit == 0.0:
            # Open session: anchor money limit to what's been spent + extra
            started_at = session.started_at
            if started_at and started_at.tzinfo is None:
                started_at = started_at.replace(tzinfo=_tz.utc)
            elapsed = int((datetime.now(_tz.utc) - started_at).total_seconds()
                          - (session.total_paused_seconds or 0)) if started_at else 0
            spent = (elapsed / 3600.0) * float(session.rate_per_hour or 0.0)
            session.money_limit = round(spent, 2) + body.money_add
        else:
            session.money_limit += body.money_add

    await db.commit()
    await db.refresh(session)

    station = await db.get(Station, station_id)
    return await _build_station_session_payload(db, station, session)


@router.post("/{station_id}/start-client")
async def start_session_for_client(
    station_id: int,
    body: StartClientBody | None = Body(default=None),
    client_id: int | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    from backend.models.models import Client as ClientModel

    # Acepta body JSON ({"client_id": N}) o query string (?client_id=N).
    target_client_id = body.client_id if body is not None else client_id
    if target_client_id is None:
        raise HTTPException(
            422, "client_id es obligatorio (body JSON {\"client_id\": N} o query ?client_id=N)"
        )
    client_id = target_client_id

    svc = SessionService(db)
    station_svc = StationService(db)
    client_svc = StationService(db)  # reuse db
    station = await station_svc.get_by_id(station_id)
    if not station:
        raise HTTPException(404, "Station not found")

    # Check if client already has an active session
    from backend.models.models import Session
    from shared.constants import SessionStatus

    q_active = await db.execute(
        select(Session)
        .where(
            Session.client_id == client_id,
            Session.status.in_([SessionStatus.ACTIVE, SessionStatus.PAUSED]),
            Session.station_id != station_id,
        )
        .limit(1)
    )
    if q_active.scalar_one_or_none():
        raise HTTPException(400, "El usuario ya tiene una sesión activa en otra PC.")
    # Resolve client tier for tariff lookup
    client_q = await db.execute(select(ClientModel).where(ClientModel.id == client_id))
    client_obj = client_q.scalar_one_or_none()
    if not client_obj:
        raise HTTPException(404, "Cliente no encontrado")
    if not client_obj.is_active:
        raise HTTPException(400, "La cuenta seleccionada está desactivada.")
    client_tier = "bronze"
    if client_obj and client_obj.tier:
        client_tier = (
            client_obj.tier.value
            if hasattr(client_obj.tier, "value")
            else str(client_obj.tier)
        )
    # Get rate from tariff group, fall back to station rate
    from backend.services.crud import ClientService as CS

    cs = CS(db)
    rate = await cs.get_tariff_rate_for_station(station_id, client_tier)
    if rate <= 0:
        rate = float(station.rate_per_hour or 1500.0)
    benefits = await cs.get_client_benefits(client_id)
    tier_cfg = (benefits or {}).get("tier_config") or {}
    discount_percent = float(tier_cfg.get("discount_percent") or 0.0)
    if discount_percent > 0:
        rate = round(rate * max(0.0, 1.0 - (discount_percent / 100.0)), 2)
    print(
        "[stations:start-client] "
        f"station_id={station_id} client_id={client_id} tier={client_tier} "
        f"discount={discount_percent:.2f} final_rate={rate:.2f} "
        f"balance={float(client_obj.balance or 0.0):.2f} points={int(client_obj.points or 0)}"
    )
    session = await svc.start_session(
        station_id, client_id, rate, skip_balance_check=False
    )
    if not session:
        raise HTTPException(400, "No se pudo iniciar la sesión para esta cuenta.")
    await ws_manager.notify_state_change(
        "session_started",
        {"station_id": station_id, "session_id": session.id, "rate_per_hour": rate},
    )
    await _log_station_event(
        db, station_id, "session_start",
        f"Sesión iniciada por {client_obj.username} en {station.name}",
        client_name=client_obj.username,
    )
    return await _build_station_session_payload(db, station, session)


@router.post("/{station_id}/start-admin")
async def start_session_for_admin(
    station_id: int, username: str, allow_multi: bool = False, db: AsyncSession = Depends(get_db)
):
    station_svc = StationService(db)
    session_svc = SessionService(db)
    client_svc = ClientService(db)

    station = await station_svc.get_by_id(station_id)
    if not station:
        raise HTTPException(404, "Station not found")
    if station.status in (StationStatus.IN_USE, StationStatus.PAUSED):
        # Si la tarjeta quedó desactualizada pero hay sesión activa, devolverla
        # (inicio idempotente). Si no hay ninguna, corregir el estado y seguir.
        _q = await db.execute(
            select(Session).where(
                Session.station_id == station_id,
                Session.status.in_([SessionStatus.ACTIVE, SessionStatus.PAUSED]),
            ).order_by(Session.started_at.desc()).limit(1)
        )
        _existing = _q.scalar_one_or_none()
        if _existing is not None:
            return await _build_station_session_payload(db, station, _existing)
        station.status = StationStatus.AVAILABLE
        await db.commit()

    user_q = await db.execute(select(User).where(User.username == username))
    user = user_q.scalar_one_or_none()
    if not user:
        raise HTTPException(404, "Usuario no encontrado")
    if not user.is_active:
        raise HTTPException(403, "La cuenta administrativa está desactivada")

    role_value = user.role.value if hasattr(user.role, "value") else str(user.role)
    if role_value not in (UserRole.ADMIN.value, UserRole.CASHIER.value):
        raise HTTPException(400, "La cuenta seleccionada no es administrativa")

    avatar_map: dict[str, str] = {}
    cfg_q = await db.execute(
        select(SystemConfig).where(SystemConfig.key == "user_avatars_json")
    )
    cfg = cfg_q.scalar_one_or_none()
    if cfg and cfg.value:
        try:
            parsed = json.loads(cfg.value)
            if isinstance(parsed, dict):
                avatar_map = parsed
        except Exception:
            avatar_map = {}

    client = await client_svc.get_or_create_user_client(
        user, avatar_map.get(str(user.id))
    )
    if not client:
        raise HTTPException(400, "No se pudo preparar la cuenta administrativa")

    if not allow_multi:
        q_active = await db.execute(
            select(Session)
            .where(
                Session.client_id == client.id,
                Session.status.in_([SessionStatus.ACTIVE, SessionStatus.PAUSED]),
                Session.station_id != station_id,
            )
            .limit(1)
        )
        if q_active.scalar_one_or_none():
            raise HTTPException(
                400, "La cuenta administrativa ya tiene una sesión activa en otra PC."
            )

    session = await session_svc.start_session(
        station_id, client.id, 0.0, skip_balance_check=True
    )
    if not session:
        raise HTTPException(400, "No se pudo iniciar la sesión administrativa")

    await ws_manager.notify_state_change(
        "session_started",
        {
            "station_id": station_id,
            "station_name": station.name,
            "session_id": session.id,
            "free": True,
            "role": role_value,
        },
    )
    await _log_station_event(db, station_id, "admin_start",
                             f"Sesión administrativa iniciada en {station.name}",
                             operator_name=username, client_name=username)
    return await _build_station_session_payload(db, station, session)


@router.post("/{station_id}/inactivity")
async def station_inactivity_alert(
    station_id: int,
    body: InactivityAlertBody,
    db: AsyncSession = Depends(get_db),
):
    """Alerta del cliente por inactividad. La consume el Administrador por WS."""
    station = (await db.execute(select(Station).where(Station.id == station_id))).scalar_one_or_none()
    if not station:
        raise HTTPException(404, "Station not found")
    message = (body.message or "PC sin movimiento")[:255]
    db.add(StationLog(
        station_id=station_id,
        event_type="inactivity_alert",
        description=message,
        client_name=(body.client_name or "")[:100] or None,
        operator_name="Cliente automático",
    ))
    await db.commit()
    await ws_manager.notify_state_change("station_inactivity", {
        "station_id": station_id,
        "station_name": station.name,
        "session_id": body.session_id,
        "message": message,
        "free": bool(body.free),
        "client_name": body.client_name or "",
    })
    return {"ok": True}


@router.post("/sessions/{session_id}/pause")
async def pause_session(session_id: int, db: AsyncSession = Depends(get_db)):
    svc = SessionService(db)
    session = await svc.pause_session(session_id)
    if not session:
        raise HTTPException(404, "Session not found")
    await ws_manager.notify_state_change(
        "session_paused", {"station_id": session.station_id, "session_id": session.id}
    )
    return {"status": "paused"}


@router.post("/sessions/{session_id}/resume")
async def resume_session(session_id: int, db: AsyncSession = Depends(get_db)):
    svc = SessionService(db)
    session = await svc.resume_session(session_id)
    if not session:
        raise HTTPException(404, "Session not found")
    await ws_manager.notify_state_change(
        "session_resumed", {"station_id": session.station_id, "session_id": session.id}
    )
    return {"status": "active"}


@router.post("/sessions/{session_id}/close")
async def close_session(session_id: int, db: AsyncSession = Depends(get_db)):
    svc = SessionService(db)
    session = await svc.close_session(session_id)
    if not session:
        raise HTTPException(404, "Session not found")
    await ws_manager.notify_state_change(
        "session_closed",
        {
            "station_id": session.station_id,
            "session_id": session.id,
            "status": session.status.value if hasattr(session.status, "value") else str(session.status),
            "total_cost": session.total_cost,
            "total_seconds": session.total_seconds,
        },
    )
    mins = int((session.total_seconds or 0) / 60)
    await _log_station_event(db, session.station_id, "session_end",
                             f"Sesión cobrada — ${session.total_cost:.2f} / {mins} min")
    return {
        "status": session.status.value if hasattr(session.status, "value") else str(session.status),
        "cost": session.total_cost,
        "seconds": session.total_seconds,
    }


@router.post("/sessions/{session_id}/end")
async def end_session(
    session_id: int,
    body: EndSessionBody | None = None,
    db: AsyncSession = Depends(get_db),
):
    """Cierra y cobra la sesión.

    `payment_method` (body opcional):
      * `wallet` → descuenta el total del **saldo del cliente** (sin caja);
      * `cash` / `card` / `transfer` → solo registra la transacción
        (el movimiento de caja lo crea el admin si corresponde).
    """
    svc = SessionService(db)
    crudo = (body.payment_method if body else "cash") or "cash"
    try:
        metodo = PaymentMethod(str(crudo).strip().lower())
    except ValueError:
        raise HTTPException(
            400, "Forma de pago inválida (cash, card, transfer, wallet)")
    session = await svc.settle_session(
        session_id,
        payment_method=metodo,
        operator_id=body.operator_id if body else None,
        charge_member_balance=metodo == PaymentMethod.WALLET,
        already_charged=bool(body.already_charged) if body else False,
    )
    if not session:
        raise HTTPException(404, "Session not found")
    await ws_manager.notify_state_change(
        "session_ended",
        {
            "station_id": session.station_id,
            "session_id": session.id,
            "total_cost": session.total_cost,
            "total_seconds": session.total_seconds,
        },
    )
    mins = int((session.total_seconds or 0) / 60)
    await _log_station_event(db, session.station_id, "session_end",
                             f"Sesión cobrada — ${session.total_cost:.2f} / {mins} min")
    saldo = None
    if session.client_id:
        from backend.models.models import Client as _Client
        cliente = await db.get(_Client, session.client_id)
        if cliente is not None:
            saldo = float(cliente.balance or 0.0)
    try:
        await _release_station_game_accounts(db, int(session.station_id or 0), "sesion_fin")
    except Exception:  # noqa: BLE001
        logger.warning("No se pudieron liberar cuentas de juego", exc_info=True)
    return {
        "status": "completed",
        "cost": session.total_cost,
        "seconds": session.total_seconds,
        "payment_method": metodo.value,
        "balance": saldo,
    }


@router.post("/sessions/{session_id}/cancel")
async def cancel_session(session_id: int, db: AsyncSession = Depends(get_db)):
    """Release a station without collecting or creating a transaction."""
    svc = SessionService(db)
    session = await svc.cancel_session(session_id)
    if not session:
        raise HTTPException(404, "Session not found")
    await ws_manager.notify_state_change(
        "session_cancelled",
        {"station_id": session.station_id, "session_id": session.id},
    )
    await _log_station_event(
        db, session.station_id, "session_cancelled",
        f"Sesión cancelada sin cobro — {int((session.total_seconds or 0) / 60)} min",
    )
    return {"status": "cancelled", "seconds": session.total_seconds}


@router.post("/sessions/{session_id}/add-time")
async def add_time(
    session_id: int, body: TimeAction, db: AsyncSession = Depends(get_db)
):
    svc = SessionService(db)
    await svc.add_time(session_id, body.minutes)
    return {"added_minutes": body.minutes}


class ConvertSessionBody(BaseModel):
    mode: str = "limited"          # "limited" | "open"
    minutes: int = 0               # minutos desde ahora para el modo limitado
    money_limit: float = 0.0


@router.post("/sessions/{session_id}/convert")
async def convert_session(
    session_id: int, body: ConvertSessionBody, db: AsyncSession = Depends(get_db)
):
    """Convierte una sesión entre tiempo abierto y tiempo limitado."""
    session = await db.get(Session, session_id)
    if not session:
        raise HTTPException(404, "Session not found")
    if session.status not in (SessionStatus.ACTIVE, SessionStatus.PAUSED):
        raise HTTPException(400, "La sesión no está activa")
    mode = str(body.mode or "").strip().lower()
    if mode not in ("limited", "open"):
        raise HTTPException(400, "Modo inválido (usá 'limited' u 'open')")

    if mode == "limited":
        minutes = max(0, int(body.minutes or 0))
        money = max(0.0, float(body.money_limit or 0.0))
        if minutes <= 0 and money <= 0:
            raise HTTPException(400, "Indicá minutos o un límite de dinero.")
        elapsed = int((session.total_seconds or 0) / 60) if session.total_seconds else 0
        session.minutes_limit = elapsed + minutes if minutes > 0 else 0
        session.money_limit = money
    else:
        session.minutes_limit = 0
        session.money_limit = 0.0

    await db.commit()
    await db.refresh(session)
    station = await db.get(Station, session.station_id)
    await ws_manager.notify_state_change(
        "session_updated",
        {"station_id": session.station_id, "session_id": session.id,
         "minutes_limit": int(session.minutes_limit or 0),
         "money_limit": float(session.money_limit or 0.0)},
    )
    return {
        "ok": True,
        "mode": "limited" if session.minutes_limit else "open",
        "minutes_limit": int(session.minutes_limit or 0),
        "money_limit": float(session.money_limit or 0.0),
        "session": await _build_station_session_payload(db, station, session),
    }


@router.post("/sessions/{session_id}/change-rate")
async def change_session_rate(
    session_id: int, body: RateUpdate, db: AsyncSession = Depends(get_db)
):
    """Change the billing rate of an active session by selecting a different tariff."""
    from backend.models.models import Tariff as TariffModel
    session = await db.get(Session, session_id)
    if not session:
        raise HTTPException(404, "Session not found")
    if session.status not in (SessionStatus.ACTIVE, SessionStatus.PAUSED):
        raise HTTPException(400, "Session is not active")
    tariff = await db.get(TariffModel, body.tariff_id)
    if not tariff:
        raise HTTPException(404, "Tariff not found")
    rate = float(tariff.price_per_hour or 0.0)
    if rate <= 0:
        # Tarifas por reglas/matriz no tienen precio fijo: usan la tarifa global.
        rate = await _global_default_rate(db)
    session.rate_per_hour = rate
    await db.commit()
    await db.refresh(session)
    await ws_manager.notify_state_change(
        "session_rate_changed",
        {"station_id": session.station_id, "session_id": session.id,
         "new_rate": session.rate_per_hour},
    )
    return {"ok": True, "new_rate": session.rate_per_hour}


@router.post("/{station_id}/lock")
async def lock_station(station_id: int, db: AsyncSession = Depends(get_db)):
    svc = StationService(db)
    station = await svc.update_status(station_id, StationStatus.LOCKED)
    await ws_manager.notify_state_change("station_locked", {"station_id": station_id})
    name = station.name if station else f"PC {station_id}"
    await _log_station_event(db, station_id, "lock", f"{name} bloqueada")
    return {"status": "locked"}


@router.post("/{station_id}/unlock")
async def unlock_station(station_id: int, db: AsyncSession = Depends(get_db)):
    svc = StationService(db)
    station = await svc.update_status(station_id, StationStatus.AVAILABLE)
    await ws_manager.notify_state_change("station_unlocked", {"station_id": station_id})
    name = station.name if station else f"PC {station_id}"
    await _log_station_event(db, station_id, "unlock", f"{name} desbloqueada")
    return {"status": "available"}


@router.post("/{station_id}/update-client")
async def update_client(station_id: int, request: Request, force: bool = False):
    """Envía al cliente la orden de descargar y ejecutar el instalador.

    El paquete se sirve desde ``Servidor/updates/RanchGeek-Setup.exe``.
    """
    from backend.routes.updates import UPDATE_FILE, find_update_package, updates_dir

    package = find_update_package()
    if package is None:
        raise HTTPException(
            404,
            "No hay paquete de actualización en " + str(updates_dir() / "RanchGeek-Setup.exe") +
            ". Copiá RanchGeek-Setup.exe o RanchGeek-Setup-1.1.1.exe en esa carpeta.",
        )
    if station_id not in ws_manager.client_connections:
        raise HTTPException(409, "El cliente no está conectado en este momento.")

    base = str(request.base_url).rstrip("/")
    host = (request.url.hostname or "").lower()
    port = request.url.port or 8060
    if host in {"127.0.0.1", "localhost", "::1"} or host.startswith("100."):
        # localhost o una IP de VPN/Tailscale (100.64/10): el cliente no puede
        # descargar desde ahí, se usa la IP de LAN de este servidor.
        lan = _lan_ip()
        if lan:
            logger.info(
                "Actualización del cliente: %s no sirve para el cliente, se usa http://%s:%s",
                host, lan, port,
            )
            base = f"http://{lan}:{port}"

    sha256 = hashlib.sha256()
    with package.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            sha256.update(chunk)

    await ws_manager.send_to_client(station_id, {
        "type": "client_update",
        "data": {
            "url": f"{base}/updates/{UPDATE_FILE}",
            "sha256": sha256.hexdigest(),
            "size": package.stat().st_size,
            "version": "1.1.1",
            "package_mtime": int(package.stat().st_mtime),
            "force": bool(force),
        },
    })
    return {
        "ok": True,
        "queued": True,
        "url": f"{base}/updates/{UPDATE_FILE}",
        "size": package.stat().st_size,
        "package_mtime": int(package.stat().st_mtime),
        "force": bool(force),
    }


@router.post("/{station_id}/reboot")
async def reboot_station(station_id: int, db: AsyncSession = Depends(get_db)):
    """Pide al cliente un reinicio de Windows (por WebSocket)."""
    if station_id not in ws_manager.client_connections:
        raise HTTPException(409, "El cliente no está conectado en este momento.")
    await ws_manager.send_to_client(station_id, {
        "type": "client_power",
        "data": {"action": "restart", "delay_s": 0},
    })
    await _log_station_event(db, station_id, "reboot", "Reinicio remoto solicitado")
    return {"ok": True, "queued": True}




class StationCommandIn(BaseModel):
    action: str
    payload: Optional[dict] = None


@router.post("/{station_id}/cmd")
async def station_command(station_id: int, body: StationCommandIn):
    """Envía un comando al cliente por WebSocket (apps, ejecutar, volumen, archivos)."""
    if station_id not in ws_manager.client_connections:
        raise HTTPException(409, "El cliente no está conectado en este momento.")
    action = str(body.action or "").strip().lower()
    if action not in ("apps", "exec", "batch", "volume", "file", "audio_list", "audio_set",
                      "fs_list", "fs_mkdir", "fs_delete", "fs_download", "fs_upload", "drives",
                      "kill", "installed", "net", "system", "audio_list", "audio_set", "robot_test", "cursor",
                      "sync_config"):
        raise HTTPException(400, "Comando no soportado")
    logger.info("cmd -> estación %s: %s", station_id, action)
    await ws_manager.send_to_client(station_id, {
        "type": "client_command",
        "data": {"action": action, "payload": body.payload or {}},
    })
    return {"ok": True, "queued": True}


@router.post("/{station_id}/cmd-result")
async def station_command_result(station_id: int, body: dict):
    """El cliente devuelve el resultado de un comando; se reenvía a los administradores."""
    await ws_manager.notify_state_change("client_command_result", {
        "station_id": station_id,
        "action": (body or {}).get("action"),
        "ok": bool((body or {}).get("ok", True)),
        "output": (body or {}).get("output") or "",
        "data": (body or {}).get("data") or {},
    })
    return {"ok": True}




async def _release_station_game_accounts(db: AsyncSession, station_id: int, reason: str = "sesion_fin") -> int:
    """Libera las cuentas de juegos asignadas a una estación al cerrar sesión."""
    from datetime import datetime, timezone

    from backend.models.models import GameAccountAssignment

    rows = (await db.execute(
        select(GameAccountAssignment).where(
            GameAccountAssignment.station_id == station_id,
            GameAccountAssignment.ended_at.is_(None),
        )
    )).scalars().all()
    if not rows:
        return 0
    now = datetime.now(timezone.utc)
    for row in rows:
        row.ended_at = now
        row.closed_reason = reason
    await db.commit()
    return len(rows)


@router.post("/{station_id}/shutdown")
async def shutdown_station(station_id: int, db: AsyncSession = Depends(get_db)):
    svc = StationService(db)
    station = await svc.update_status(station_id, StationStatus.OFFLINE)
    await ws_manager.notify_state_change("station_shutdown", {"station_id": station_id})
    name = station.name if station else f"PC {station_id}"
    await _log_station_event(db, station_id, "shutdown", f"{name} apagada")
    return {"status": "offline"}


# ── Hardware Monitoring ────────────────────────────────────────────────────────


class HardwareReadingIn(BaseModel):
    cpu_percent: float = 0.0
    cpu_temp: float = 0.0
    gpu_percent: float = 0.0
    gpu_temp: float = 0.0
    ram_percent: float = 0.0
    mb_temp: float = 0.0
    fan_rpm: int = 0
    lan_mbps: float = 0.0
    uptime_seconds: int = 0
    details: Optional[dict] = None


def _reading_dict(r) -> dict:
    return {
        "id": r.id,
        "station_id": r.station_id,
        "cpu_percent": r.cpu_percent,
        "cpu_temp": r.cpu_temp,
        "gpu_percent": r.gpu_percent,
        "gpu_temp": r.gpu_temp,
        "ram_percent": r.ram_percent,
        "mb_temp": r.mb_temp,
        "fan_rpm": r.fan_rpm,
        "lan_mbps": r.lan_mbps,
        "uptime_seconds": r.uptime_seconds,
        "recorded_at": r.recorded_at.isoformat() if r.recorded_at else None,
    }


@router.post("/{station_id}/heartbeat")
async def station_heartbeat(station_id: int, db: AsyncSession = Depends(get_db)):
    """Latido del cliente: mantiene la estación en línea sin el monitor TCP viejo."""
    result = await db.execute(select(Station).where(Station.id == station_id))
    station = result.scalar_one_or_none()
    if station is None:
        raise HTTPException(404, "Estación no encontrada")
    was_offline = not bool(station.is_online) or station.status == StationStatus.OFFLINE
    station.is_online = True
    station.last_seen = datetime.now(timezone.utc)
    # Si estaba marcada OFFLINE por un corte, se recupera el estado real:
    # con sesión activa vuelve a IN_USE; sin sesión, a AVAILABLE.
    if station.status == StationStatus.OFFLINE:
        active = await db.execute(
            select(Session).where(
                Session.station_id == station_id,
                Session.status.in_(
                    [SessionStatus.ACTIVE, SessionStatus.PAUSED, SessionStatus.PENDING_PAYMENT]
                ),
            ).limit(1)
        )
        has_session = active.scalar_one_or_none() is not None
        station.status = StationStatus.IN_USE if has_session else StationStatus.AVAILABLE
    await db.commit()
    if was_offline:
        # Avisa al administrador para que la PC aparezca sin pulsar "Actualizar".
        await ws_manager.notify_state_change(
            "station_online", {"station_id": station_id, "name": station.name}
        )
    return {"ok": True, "station_id": station_id, "status": station.status.value}


@router.post("/{station_id}/hardware-reading")
async def post_hardware_reading(
    station_id: int,
    body: HardwareReadingIn,
    db: AsyncSession = Depends(get_db),
):
    """Client PC pushes a hardware snapshot."""
    from backend.models.models import HardwareReading

    row = HardwareReading(
        station_id=station_id,
        cpu_percent=body.cpu_percent,
        cpu_temp=body.cpu_temp,
        gpu_percent=body.gpu_percent,
        gpu_temp=body.gpu_temp,
        ram_percent=body.ram_percent,
        mb_temp=body.mb_temp,
        fan_rpm=body.fan_rpm,
        lan_mbps=body.lan_mbps,
        uptime_seconds=body.uptime_seconds,
        details_json=json.dumps(body.details) if getattr(body, "details", None) else None,
    )
    db.add(row)
    # Reflejar la última lectura en la estación: así el tablero muestra los
    # porcentajes desde el primer render (sin esperar la consulta por PC).
    try:
        station_row = (
            await db.execute(select(Station).where(Station.id == station_id))
        ).scalar_one_or_none()
        if station_row is not None:
            station_row.cpu_usage = float(body.cpu_percent or 0)
            station_row.ram_usage = float(body.ram_percent or 0)
            station_row.gpu_usage = float(body.gpu_percent or 0)
            station_row.is_online = True
            station_row.last_seen = datetime.now(timezone.utc)
            # Si llegó telemetría, la PC está viva: no puede quedar el estado
            # "apagada" con el punto verde de conectada.
            if station_row.status == StationStatus.OFFLINE:
                activa = await db.execute(
                    select(Session).where(
                        Session.station_id == station_row.id,
                        Session.status.in_((
                            SessionStatus.ACTIVE,
                            SessionStatus.PAUSED,
                            SessionStatus.PENDING_PAYMENT,
                        )),
                    ).limit(1)
                )
                station_row.status = (
                    StationStatus.IN_USE if activa.scalar_one_or_none() is not None
                    else StationStatus.AVAILABLE
                )
            db.add(station_row)
    except Exception:  # noqa: BLE001 - nunca romper la ingesta
        pass
    await db.commit()
    await db.refresh(row)
    return {
        "id": row.id,
        "recorded_at": row.recorded_at.isoformat() if row.recorded_at else None,
    }


@router.get("/{station_id}/hardware")
async def station_hardware(station_id: int, db: AsyncSession = Depends(get_db)):
    """Última lectura de hardware + componentes (tolera columnas faltantes)."""
    from backend.models.models import HardwareReading, Station

    station = (await db.execute(select(Station).where(Station.id == station_id))).scalar_one_or_none()
    if station is None:
        raise HTTPException(404, "Estación no encontrada")

    details: dict = {}
    reading = None
    try:
        reading = (
            await db.execute(
                select(HardwareReading)
                .where(HardwareReading.station_id == station_id)
                .order_by(HardwareReading.recorded_at.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
    except Exception:  # noqa: BLE001 - columna nueva ausente en bases viejas
        try:
            await db.rollback()
        except Exception:  # noqa: BLE001
            pass
        reading = None

    if reading is not None:
        try:
            raw = getattr(reading, "details_json", None)
            if raw:
                details = json.loads(raw) or {}
        except Exception:  # noqa: BLE001
            details = {}

    def num(value) -> float:
        try:
            return float(value or 0)
        except Exception:  # noqa: BLE001
            return 0.0

    return {
        "station_id": station.id,
        "station_name": station.name,
        "is_online": bool(station.is_online),
        "last_seen": station.last_seen.isoformat() if station.last_seen else None,
        "cpu_percent": num(getattr(reading, "cpu_percent", 0)) or num(station.cpu_usage),
        "ram_percent": num(getattr(reading, "ram_percent", 0)) or num(station.ram_usage),
        "gpu_percent": num(getattr(reading, "gpu_percent", 0)) or num(station.gpu_usage),
        "lan_mbps": num(getattr(reading, "lan_mbps", 0)),
        "uptime_seconds": int(num(getattr(reading, "uptime_seconds", 0))),
        "cpu_temp": num(getattr(reading, "cpu_temp", 0)),
        "gpu_temp": num(getattr(reading, "gpu_temp", 0)),
        "recorded_at": reading.recorded_at.isoformat() if reading is not None and reading.recorded_at else None,
        "details": details,
    }


@router.get("/{station_id}/hardware-readings")
async def get_hardware_readings(
    station_id: int,
    period: str = "1d",
    limit: int = 200,
    db: AsyncSession = Depends(get_db),
):
    """Hardware readings for a station within the given period."""
    from backend.models.models import HardwareReading
    from sqlalchemy import desc as _desc
    from datetime import timedelta, timezone

    period_map = {"1h": 1 / 24, "6h": 0.25, "1d": 1, "7d": 7, "30d": 30}
    days = period_map.get(period, 1)
    since = datetime.now(timezone.utc) - timedelta(days=days)

    from sqlalchemy import desc as _desc

    # Traer las N más RECIENTES (DESC + LIMIT), luego invertir para mostrar ASC en la gráfica
    stmt = (
        select(HardwareReading)
        .where(HardwareReading.station_id == station_id)
        .where(HardwareReading.recorded_at >= since)
        .order_by(_desc(HardwareReading.recorded_at))
        .limit(limit)
    )
    readings = (await db.execute(stmt)).scalars().all()
    return [_reading_dict(r) for r in reversed(readings)]


# ── Station Activity Log ──────────────────────────────────────────────────────

async def _log_station_event(
    db: AsyncSession,
    station_id: int,
    event_type: str,
    description: str,
    operator_name: str = None,
    client_name: str = None,
):
    """Registra un evento de actividad para una estación."""
    try:
        entry = StationLog(
            station_id=station_id,
            event_type=event_type,
            description=description,
            operator_name=operator_name,
            client_name=client_name,
        )
        db.add(entry)
        await db.commit()
    except Exception:
        pass   # el log nunca debe romper el flujo principal


@router.get("/{station_id}/logs")
async def get_station_logs(
    station_id: int,
    limit: int = 100,
    db: AsyncSession = Depends(get_db),
):
    """Retorna el historial de actividad de una estación."""
    from sqlalchemy import desc as _desc
    stmt = (
        select(StationLog)
        .where(StationLog.station_id == station_id)
        .order_by(_desc(StationLog.timestamp))
        .limit(limit)
    )
    rows = (await db.execute(stmt)).scalars().all()
    return [
        {
            "id":            r.id,
            "event_type":    r.event_type,
            "description":   r.description,
            "operator_name": r.operator_name,
            "client_name":   r.client_name,
            "timestamp":     r.timestamp.isoformat() if r.timestamp else None,
        }
        for r in rows
    ]


@router.get("/logs/all")
async def get_all_station_logs(
    station_id: int = None,
    days: int = 30,
    limit: int = 500,
    db: AsyncSession = Depends(get_db),
):
    """Retorna logs de todas las estaciones (para reportes de uso)."""
    from sqlalchemy import desc as _desc
    from datetime import timedelta

    since = datetime.now(timezone.utc) - timedelta(days=days)
    stmt = select(StationLog, Station.name).join(
        Station, StationLog.station_id == Station.id
    ).where(StationLog.timestamp >= since)
    if station_id:
        stmt = stmt.where(StationLog.station_id == station_id)
    stmt = stmt.order_by(_desc(StationLog.timestamp)).limit(limit)
    rows = (await db.execute(stmt)).all()
    return [
        {
            "id":            r.StationLog.id,
            "station_id":    r.StationLog.station_id,
            "station_name":  r.name,
            "event_type":    r.StationLog.event_type,
            "description":   r.StationLog.description,
            "operator_name": r.StationLog.operator_name,
            "client_name":   r.StationLog.client_name,
            "timestamp":     r.StationLog.timestamp.isoformat() if r.StationLog.timestamp else None,
        }
        for r in rows
    ]


@router.get("/{station_id}/debug-session")
async def debug_station_session(station_id: int, db: AsyncSession = Depends(get_db)):
    """Diagnóstico: estado real de la estación y sus sesiones activas en la BD."""
    from datetime import timedelta
    station = await db.get(Station, station_id)
    if not station:
        raise HTTPException(404, "Station not found")

    active_q = await db.execute(
        select(Session).where(
            Session.station_id == station_id,
            Session.status.in_([
                SessionStatus.ACTIVE, SessionStatus.PAUSED, SessionStatus.PENDING_PAYMENT
            ]),
        )
    )
    sessions = active_q.scalars().all()

    from shared.ntp_clock import ntp_utc_now
    now    = ntp_utc_now()
    cutoff = now - timedelta(minutes=5)

    return {
        "station_id":              station.id,
        "station_name":            station.name,
        "is_online":               station.is_online,
        "status":                  station.status.value if station.status else None,
        "last_seen":               station.last_seen.isoformat() if station.last_seen else None,
        "last_seen_is_null":       station.last_seen is None,
        "last_seen_older_than_5m": (
            station.last_seen < cutoff if station.last_seen else None
        ),
        "cutoff": cutoff.isoformat(),
        "active_sessions": [
            {
                "id":         s.id,
                "status":     s.status.value if s.status else None,
                "started_at": s.started_at.isoformat() if s.started_at else None,
                "client_id":  s.client_id,
            }
            for s in sessions
        ],
    }
