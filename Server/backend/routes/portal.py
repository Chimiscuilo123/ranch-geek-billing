"""Portal web para clientes (móvil): login, PCs, apartados, saldo, cafeteria.

API pública en /api/portal/*. El token es un JWT propio con `typ="client"` para
no mezclarse con el token del personal.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, File, Header, HTTPException, Query, UploadFile
from jose import JWTError, jwt
from pydantic import BaseModel, Field
from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.database import get_db
from backend.models.models import (
    Client,
    GameAccount,
    GameAccountAssignment,
    Promotion,
    Reward,
    Transaction,
    Session,
    Station,
    StationGroup,
    StationReservation,
    SystemConfig,
)
from backend.services.auth import verify_password
from config import get_settings

router = APIRouter(prefix="/portal", tags=["Portal clientes"])
settings = get_settings()

CLIENT_TYP = "client"


class PortalLoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=120)


class PortalReservationIn(BaseModel):
    station_id: int
    start_at: datetime
    end_at: datetime
    phone: str = Field(default="", max_length=40)
    notes: str = Field(default="", max_length=200)


def _client_token(client_id: int, username: str) -> str:
    payload = {
        "sub": str(client_id),
        "username": username,
        "typ": CLIENT_TYP,
        "exp": datetime.now(timezone.utc) + timedelta(hours=12),
    }
    return jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM)


async def current_client(
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
) -> Client:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "Falta el token")
    token = authorization.split(" ", 1)[1].strip()
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
    except JWTError as exc:
        raise HTTPException(401, "Token inválido") from exc
    if payload.get("typ") != CLIENT_TYP:
        raise HTTPException(403, "Token no es de cliente")
    try:
        client_id = int(payload.get("sub") or 0)
    except ValueError as exc:
        raise HTTPException(401, "Token inválido") from exc
    client = await db.get(Client, client_id)
    if not client or not client.is_active:
        raise HTTPException(403, "Cuenta desactivada")
    return client


async def _config_value(db: AsyncSession, key: str, default: str = "") -> str:
    row = (await db.execute(select(SystemConfig).where(SystemConfig.key == key))).scalars().first()
    return row.value if row and row.value is not None else default


def _out_client(client: Client) -> dict:
    return {
        "id": client.id,
        "username": client.username,
        "full_name": client.full_name or client.username,
        "balance": float(client.balance or 0),
        "points": int(client.points or 0),
        "tier": (client.tier.value if hasattr(client.tier, "value") else str(client.tier or "")).lower(),
        "membership_expires_at": client.membership_expires_at.isoformat() if client.membership_expires_at else None,
        "total_spent": float(client.total_spent or 0),
        "avatar_path": client.avatar_path or "",
    }


def _json_or(db_value: str, default: dict) -> dict:
    import json

    try:
        parsed = json.loads(db_value) if db_value else {}
    except ValueError:
        parsed = {}
    if not isinstance(parsed, dict):
        parsed = {}
    merged = dict(default)
    merged.update(parsed)
    return merged


_DEFAULT_THEME = {
    "preset": "midnight", "bg": "#0b0f14", "card": "#121923", "accent": "#6c8cff",
    "fg": "#e8eef7", "muted": "#9aa8bb", "ok": "#22c55e", "warn": "#f59e0b", "err": "#ef4444",
}
_DEFAULT_SECTIONS = {
    "balance": True, "points": True, "tier": True, "membership": True, "session": True,
    "stations": True, "book": True, "cafe": True, "promos": True, "games": True, "summary": True,
    "topups": True, "news": True, "gamesRanking": True,
}
_DEFAULT_TEXTS = {"title": "Mi cuenta", "subtitle": "Tu saldo, tus puntos y tus PCs favoritas"}


@router.get("/config")
async def portal_config(db: AsyncSession = Depends(get_db)):
    return {
        "enabled": (await _config_value(db, "portal_enabled", "1")).lower() not in ("0", "false", ""),
        "title": await _config_value(db, "portal_title", "Mi cuenta"),
        "business_name": await _config_value(db, "business_name", "Ranch-Geek"),
        "base_url": await _config_value(db, "portal_base_url", ""),
        "theme": _json_or(await _config_value(db, "portal_theme_json", ""), _DEFAULT_THEME),
        "sections": _json_or(await _config_value(db, "portal_sections_json", ""), _DEFAULT_SECTIONS),
        "texts": _json_or(await _config_value(db, "portal_texts_json", ""), _DEFAULT_TEXTS),
        "points_per_amount": float(await _config_value(db, "points_per_amount", "100") or 100),
        "points_value": float(await _config_value(db, "points_value", "0.50") or 0.5),
    }


@router.post("/login")
async def portal_login(payload: PortalLoginIn, db: AsyncSession = Depends(get_db)):
    if (await _config_value(db, "portal_enabled", "1")).lower() in ("0", "false"):
        raise HTTPException(403, "El portal está deshabilitado")
    username = payload.username.strip().lstrip("@").lower()
    client = (
        await db.execute(select(Client).where(func.lower(Client.username) == username))
    ).scalars().first()
    if not client or not (client.hashed_password or "").strip():
        raise HTTPException(401, "Usuario o contraseña incorrectos")
    if not verify_password(payload.password, client.hashed_password):
        raise HTTPException(401, "Usuario o contraseña incorrectos")
    if not client.is_active:
        raise HTTPException(403, "Cuenta desactivada")
    return {"token": _client_token(client.id, client.username), "client": _out_client(client)}


@router.get("/me")
async def portal_me(
    db: AsyncSession = Depends(get_db),
    client: Client = Depends(current_client),
):
    activa = (
        await db.execute(
            select(Session, Station)
            .join(Station, Station.id == Session.station_id)
            .where(Session.client_id == client.id, Session.status.in_(("ACTIVE", "PAUSED")))
            .order_by(Session.id.desc())
            .limit(1)
        )
    ).first()
    session_info = None
    if activa:
        session, station = activa
        started = session.started_at or datetime.utcnow()
        elapsed = max(0, int((datetime.utcnow() - started).total_seconds()))
        session_info = {
            "session_id": session.id,
            "station_id": station.id,
            "station_name": station.name,
            "started_at": started.isoformat() + "Z",
            "elapsed_seconds": elapsed,
            "rate_per_hour": float(session.rate_per_hour or 0),
            "estimated_cost": round(float(session.rate_per_hour or 0) * elapsed / 3600.0, 2),
        }
    return {"client": _out_client(client), "session": session_info}


@router.get("/stations")
async def portal_stations(db: AsyncSession = Depends(get_db)):
    rows = (
        await db.execute(
            select(Station, StationGroup)
            .outerjoin(StationGroup, StationGroup.id == Station.group_id)
            .order_by(Station.name)
        )
    ).all()
    out = []
    for station, group in rows:
        status = station.status.value if hasattr(station.status, "value") else str(station.status or "")
        out.append({
            "id": station.id,
            "name": station.name,
            "status": status.lower(),
            "group_name": group.name if group else "",
            "rate_per_hour": float(station.rate_per_hour or 0),
            "online": bool(station.is_online),
        })
    return out


@router.get("/promotions")
async def portal_promotions(db: AsyncSession = Depends(get_db)):
    promos = (
        await db.execute(
            select(Promotion).where(Promotion.is_active.is_(True)).order_by(Promotion.id.desc()).limit(20)
        )
    ).scalars().all()
    rewards = (
        await db.execute(
            select(Reward).where(Reward.is_active.is_(True)).order_by(Reward.points_cost).limit(20)
        )
    ).scalars().all()
    return {
        "promotions": [
            {
                "id": p.id,
                "title": p.title,
                "description": p.description or "",
                "discount_percent": float(p.discount_percent or 0),
                "bonus_minutes": int(p.bonus_minutes or 0),
                "bonus_balance": float(p.bonus_balance or 0),
            }
            for p in promos
        ],
        "rewards": [
            {
                "id": r.id,
                "name": r.name,
                "description": r.description or "",
                "points_cost": int(r.points_cost or 0),
                "stock": int(r.stock or 0),
            }
            for r in rewards
        ],
    }


@router.get("/reservations")
async def portal_reservations(
    db: AsyncSession = Depends(get_db),
    client: Client = Depends(current_client),
):
    rows = (
        await db.execute(
            select(StationReservation, Station.name)
            .join(Station, Station.id == StationReservation.station_id)
            .where(
                StationReservation.status.in_(("confirmed", "in_progress")),
                StationReservation.start_at >= datetime.utcnow() - timedelta(hours=2),
                StationReservation.client_name == (client.full_name or client.username),
            )
            .order_by(StationReservation.start_at)
            .limit(30)
        )
    ).all()
    return [
        {
            "id": row.id,
            "station_id": row.station_id,
            "station_name": name,
            "start_at": row.start_at.isoformat() + "Z",
            "end_at": row.end_at.isoformat() + "Z",
            "status": row.status,
        }
        for row, name in rows
    ]


@router.post("/reservations", status_code=201)
async def portal_create_reservation(
    payload: PortalReservationIn,
    db: AsyncSession = Depends(get_db),
    client: Client = Depends(current_client),
):
    station = await db.get(Station, payload.station_id)
    if not station:
        raise HTTPException(404, "La PC no existe")
    start = payload.start_at.astimezone(timezone.utc).replace(tzinfo=None) if payload.start_at.tzinfo else payload.start_at
    end = payload.end_at.astimezone(timezone.utc).replace(tzinfo=None) if payload.end_at.tzinfo else payload.end_at
    if end <= start:
        raise HTTPException(400, "El horario es inválido")
    if (end - start) > timedelta(hours=6):
        raise HTTPException(400, "Máximo 6 horas por apartado desde el portal")
    clash = (
        await db.execute(
            select(StationReservation).where(
                StationReservation.station_id == payload.station_id,
                StationReservation.status.in_(("confirmed", "in_progress")),
                and_(StationReservation.start_at < end, StationReservation.end_at > start),
            )
        )
    ).scalars().first()
    if clash:
        raise HTTPException(409, "Ese horario ya está apartado")
    row = StationReservation(
        station_id=payload.station_id,
        client_name=client.full_name or client.username,
        client_phone=payload.phone.strip(),
        start_at=start,
        end_at=end,
        notes=payload.notes.strip(),
        status="confirmed",
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {
        "id": row.id,
        "station_id": row.station_id,
        "station_name": station.name,
        "start_at": row.start_at.isoformat() + "Z",
        "end_at": row.end_at.isoformat() + "Z",
        "status": row.status,
    }


@router.delete("/reservations/{reservation_id}")
async def portal_cancel_reservation(
    reservation_id: int,
    db: AsyncSession = Depends(get_db),
    client: Client = Depends(current_client),
):
    row = await db.get(StationReservation, reservation_id)
    if not row or row.client_name != (client.full_name or client.username):
        raise HTTPException(404, "El apartado no existe")
    row.status = "cancelled"
    await db.commit()
    return {"ok": True}


@router.get("/orders")
async def portal_orders(
    limit: int = Query(default=10, ge=1, le=50),
    db: AsyncSession = Depends(get_db),
    client: Client = Depends(current_client),
):
    import json

    raw = await _config_value(db, "cafeteria_orders_json", "[]")
    try:
        orders = json.loads(raw) if raw else []
    except ValueError:
        orders = []
    mine = [
        order for order in orders
        if str(order.get("client_id") or "") == str(client.id)
        or str(order.get("client_name") or "").strip().lower() in {
            (client.full_name or "").strip().lower(), client.username.strip().lower()
        }
    ]
    return mine[-limit:][::-1]


@router.get("/games")
async def portal_games(
    db: AsyncSession = Depends(get_db),
    client: Client = Depends(current_client),
):
    rows = (
        await db.execute(
            select(GameAccount, GameAccountAssignment, Station.name)
            .join(GameAccountAssignment, GameAccountAssignment.account_id == GameAccount.id)
            .outerjoin(Station, Station.id == GameAccountAssignment.station_id)
            .where(GameAccountAssignment.client_id == client.id)
            .order_by(GameAccountAssignment.id.desc())
            .limit(40)
        )
    ).all()

    def mask(text: str) -> str:
        value = str(text or "")
        if len(value) <= 2:
            return "••"
        return value[:2] + "•" * max(3, len(value) - 2)

    games = []
    seen = {}
    for account, assignment, station_name in rows:
        key = (account.platform, account.game_title)
        if key in seen:
            seen[key]["plays"] += 1
            continue
        item = {
            "platform": account.platform,
            "title": account.game_title,
            "username": mask(account.username),
            "station_name": station_name or "",
            "last_used": assignment.started_at.isoformat() + "Z" if assignment.started_at else None,
            "plays": 1,
        }
        seen[key] = item
        games.append(item)
    games.sort(key=lambda row: (row["plays"], row["last_used"] or ""), reverse=True)
    return games

@router.get("/news")
async def portal_news(db: AsyncSession = Depends(get_db)):
    """Noticias / avisos publicados por el local."""
    import json

    raw = await _config_value(db, "portal_news_json", "[]")
    try:
        items = json.loads(raw) if raw else []
    except ValueError:
        items = []
    if not isinstance(items, list):
        items = []
    clean = []
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()
        body = str(item.get("body") or "").strip()
        if not title and not body:
            continue
        clean.append({
            "id": str(item.get("id") or f"n{index + 1}"),
            "title": title or "Aviso",
            "body": body,
            "date": str(item.get("date") or ""),
            "pinned": bool(item.get("pinned")),
        })
    clean.sort(key=lambda row: (not row["pinned"], row["date"]), reverse=False)
    return clean[:20]


@router.get("/topups")
async def portal_topups(
    limit: int = Query(default=8, ge=1, le=30),
    db: AsyncSession = Depends(get_db),
    client: Client = Depends(current_client),
):
    """Últimas recargas de saldo del cliente (sin consumos de sesión)."""
    rows = (
        await db.execute(
            select(Transaction)
            .where(
                Transaction.client_id == client.id,
                Transaction.session_id.is_(None),
                Transaction.amount > 0,
            )
            .order_by(Transaction.created_at.desc())
            .limit(limit)
        )
    ).scalars().all()
    total = (
        await db.execute(
            select(func.coalesce(func.sum(Transaction.amount), 0)).where(
                Transaction.client_id == client.id,
                Transaction.session_id.is_(None),
                Transaction.amount > 0,
            )
        )
    ).scalar() or 0
    return {
        "total": float(total),
        "balance": float(client.balance or 0),
        "items": [
            {
                "id": row.id,
                "amount": float(row.amount or 0),
                "method": (row.payment_method.value if hasattr(row.payment_method, "value") else str(row.payment_method or "")).lower(),
                "description": row.description or "",
                "date": row.created_at.isoformat() + "Z" if row.created_at else None,
            }
            for row in rows
        ],
    }


@router.get("/games/top")
async def portal_games_top(
    limit: int = Query(default=8, ge=1, le=30),
    db: AsyncSession = Depends(get_db),
):
    """Juegos más jugados en el local (ranking público para el cliente)."""
    rows = (
        await db.execute(
            select(GameAccount.game_title, GameAccount.platform, func.count(GameAccountAssignment.id).label("plays"))
            .join(GameAccountAssignment, GameAccountAssignment.account_id == GameAccount.id)
            .group_by(GameAccount.game_title, GameAccount.platform)
            .order_by(func.count(GameAccountAssignment.id).desc())
            .limit(limit)
        )
    ).all()
    return [
        {"title": title or platform, "platform": platform, "plays": int(plays)}
        for title, platform, plays in rows
    ]

@router.post("/rewards/{reward_id}/redeem")
async def portal_redeem_reward(
    reward_id: int,
    db: AsyncSession = Depends(get_db),
    client: Client = Depends(current_client),
):
    from backend.models.models import Reward
    from backend.services import rewards_flow

    reward = await db.get(Reward, reward_id)
    if not reward or not reward.is_active:
        raise HTTPException(404, "Premio no disponible")
    try:
        redemption = await rewards_flow.redeem_reward(db, client=client, reward=reward)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {
        "ok": True,
        "code": redemption.code,
        "reward": reward.name,
        "points_spent": int(redemption.points_spent or 0),
        "points": int(client.points or 0),
        "status": redemption.status,
    }


@router.get("/redemptions")
async def portal_redemptions(
    db: AsyncSession = Depends(get_db),
    client: Client = Depends(current_client),
):
    from sqlalchemy import select as _select

    from backend.models.models import Reward, RewardRedemption

    rows = (
        await db.execute(
            _select(RewardRedemption)
            .where(RewardRedemption.client_id == client.id)
            .order_by(RewardRedemption.created_at.desc())
            .limit(30)
        )
    ).scalars().all()
    out = []
    for row in rows:
        reward = await db.get(Reward, row.reward_id)
        out.append({
            "id": row.id,
            "code": row.code,
            "status": row.status,
            "points_spent": int(row.points_spent or 0),
            "reward_name": reward.name if reward else "",
            "created_at": row.created_at.isoformat() + "Z" if row.created_at else None,
        })
    return out

@router.get("/qr.png")
async def portal_qr(view: str = "", size: int = 260, data: str = ""):
    """QR para abrir el portal (menú del local) en el celular del cliente."""
    import io
    import socket

    import qrcode
    from fastapi.responses import Response

    def _lan_ip() -> str:
        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            sock.connect(("8.8.8.8", 80))
            ip = sock.getsockname()[0]
            sock.close()
            return ip
        except OSError:
            return "127.0.0.1"

    try:
        from config import get_settings

        port = int(getattr(get_settings(), "SERVER_PORT", 8060) or 8060)
    except Exception:  # noqa: BLE001
        port = 8060

    target = str(data or "").strip()
    if not target:
        target = f"http://{_lan_ip()}:{port}/portal/"
        if view:
            target += f"?view={view}"

    qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, box_size=8, border=2)
    qr.add_data(target[:900])
    qr.make(fit=True)
    img = qr.make_image(fill_color="black", back_color="white")
    side = max(160, min(600, int(size or 260)))
    img = img.resize((side, side))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return Response(content=buf.getvalue(), media_type="image/png",
                    headers={"Cache-Control": "no-store"})


@router.get("/share-url")
async def portal_share_url(view: str = ""):
    """URL pública del portal (la misma que usa el QR)."""
    import socket

    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        sock.close()
    except OSError:
        ip = "127.0.0.1"
    try:
        from config import get_settings

        port = int(getattr(get_settings(), "SERVER_PORT", 8060) or 8060)
    except Exception:  # noqa: BLE001
        port = 8060
    url = f"http://{ip}:{port}/portal/"
    if view:
        url += f"?view={view}"
    return {"url": url}


@router.put("/me/profile")
async def portal_update_profile(
    payload: dict,
    db: AsyncSession = Depends(get_db),
    client: Client = Depends(current_client),
):
    """El cliente edita su nombre y contraseña desde el portal."""
    from backend.services.auth import hash_password

    data = payload or {}
    if "full_name" in data:
        client.full_name = str(data.get("full_name") or "").strip() or None
    if "email" in data:
        client.email = str(data.get("email") or "").strip() or None
    if "phone" in data:
        client.phone = str(data.get("phone") or "").strip() or None
    password = str(data.get("password") or "")
    if password:
        if len(password) < 6:
            raise HTTPException(400, "La contraseña debe tener al menos 6 caracteres.")
        client.hashed_password = hash_password(password)
    await db.commit()
    await db.refresh(client)
    return {
        "ok": True,
        "client": {
            "id": client.id,
            "username": client.username,
            "full_name": client.full_name,
            "email": client.email,
            "phone": client.phone,
            "points": int(client.points or 0),
            "balance": float(client.balance or 0),
        },
    }


@router.post("/me/avatar")
async def portal_upload_avatar(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    client: Client = Depends(current_client),
):
    """Foto de perfil del cliente desde el portal."""
    from pathlib import Path as _Path

    allowed = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
    ext = _Path(file.filename or "").suffix.lower()
    if ext not in allowed:
        raise HTTPException(400, "Formato no válido. Usá PNG, JPG, WEBP o GIF.")
    data = await file.read()
    if not data:
        raise HTTPException(400, "La imagen está vacía.")
    if len(data) > 5 * 1024 * 1024:
        raise HTTPException(413, "La imagen supera los 5 MB.")
    from backend.routes.clients import _CLIENT_AVATARS_DIR

    _CLIENT_AVATARS_DIR.mkdir(parents=True, exist_ok=True)
    for old in _CLIENT_AVATARS_DIR.glob(f"{client.id}.*"):
        try:
            old.unlink()
        except OSError:
            pass
    dest = _CLIENT_AVATARS_DIR / f"{client.id}{'.jpg' if ext == '.jpeg' else ext}"
    dest.write_bytes(data)
    client.avatar_path = str(dest)
    await db.commit()
    return {"ok": True, "avatar_url": f"/api/clients/{client.id}/avatar"}


@router.delete("/me/avatar")
async def portal_delete_avatar(
    db: AsyncSession = Depends(get_db),
    client: Client = Depends(current_client),
):
    from backend.routes.clients import _CLIENT_AVATARS_DIR

    client.avatar_path = None
    await db.commit()
    for old in _CLIENT_AVATARS_DIR.glob(f"{client.id}.*"):
        try:
            old.unlink()
        except OSError:
            pass
    return {"ok": True}
