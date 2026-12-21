"""Bóveda de cuentas de juegos (etapa 1).

- Las contraseñas se guardan cifradas (Fernet) con una clave local del servidor.
- Una cuenta tiene N licencias (`slots`): se pueden asignar hasta N estaciones.
- Cada asignación queda registrada en `game_account_assignments`.
- El cliente NUNCA recibe la contraseña en claro por la API pública.
"""

from __future__ import annotations

import base64
import hashlib
import logging
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.database import get_db
from backend.models.models import (
    Client,
    GameAccount,
    GameAccountAssignment,
    Station,
)

router = APIRouter(prefix="/game-accounts", tags=["Cuentas de juegos"])
log = logging.getLogger("backend.game_accounts")

PLATFORMS = ("steam", "epic", "riot", "parsec", "other")
def _base_dir() -> Path:
    """Carpeta de datos estable (junto al .exe del servidor o a Server/ en dev)."""
    import sys

    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[2]


_KEY_FILE = _base_dir() / "accounts.key"


def _key() -> bytes:
    """Clave Fernet persistente (se crea la primera vez)."""
    try:
        if _KEY_FILE.is_file():
            raw = _KEY_FILE.read_bytes().strip()
            if raw:
                return raw
    except OSError:
        pass
    key = Fernet.generate_key()
    try:
        _KEY_FILE.write_bytes(key)
        try:
            _KEY_FILE.chmod(0o600)
        except OSError:
            pass
    except OSError:
        log.warning("No se pudo guardar accounts.key; se usa una clave en memoria")
    return key


_FERNET: Fernet | None = None


def _fernet() -> Fernet:
    global _FERNET
    if _FERNET is None:
        _FERNET = Fernet(_key())
    return _FERNET


def encrypt_password(value: str | None) -> str | None:
    text = (value or "").strip()
    if not text:
        return None
    return _fernet().encrypt(text.encode("utf-8")).decode("ascii")


def decrypt_password(value: str | None) -> str | None:
    if not value:
        return None
    try:
        return _fernet().decrypt(value.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError):
        return None


def _fingerprint(value: str | None) -> str:
    return hashlib.sha256((value or "").encode("utf-8")).hexdigest()[:12]


class AccountIn(BaseModel):
    platform: str = "steam"
    game_title: Optional[str] = None
    username: str
    password: Optional[str] = None
    email: Optional[str] = None
    notes: Optional[str] = None
    slots: int = 1
    active: bool = True


class AssignIn(BaseModel):
    station_id: int
    client_id: Optional[int] = None


def _iso(value) -> str | None:
    if isinstance(value, datetime):
        return value.isoformat()
    return value.isoformat() if hasattr(value, "isoformat") else None


def _row(account: GameAccount, in_use: int) -> dict:
    return {
        "id": account.id,
        "platform": (account.platform or "steam").lower(),
        "game_title": account.game_title or "",
        "username": account.username,
        "email": account.email or "",
        "notes": account.notes or "",
        "slots": int(account.slots or 1),
        "in_use": in_use,
        "free": max(0, int(account.slots or 1) - in_use),
        "active": bool(account.active),
        "has_password": bool(account.password_enc),
        "created_at": _iso(account.created_at),
        "updated_at": _iso(account.updated_at),
    }


async def _usage(db: AsyncSession) -> dict[int, int]:
    rows = await db.execute(
        select(GameAccountAssignment.account_id, func.count(GameAccountAssignment.id))
        .where(GameAccountAssignment.ended_at.is_(None))
        .group_by(GameAccountAssignment.account_id)
    )
    return {int(account_id): int(count) for account_id, count in rows.all()}


@router.get("")
async def list_accounts(db: AsyncSession = Depends(get_db)):
    accounts = (await db.execute(select(GameAccount).order_by(GameAccount.platform, GameAccount.username))).scalars().all()
    usage = await _usage(db)
    return {"ok": True, "accounts": [_row(a, usage.get(a.id, 0)) for a in accounts]}


@router.get("/available")
async def available_accounts(platform: Optional[str] = None, db: AsyncSession = Depends(get_db)):
    query = select(GameAccount).where(GameAccount.active.is_(True))
    if platform:
        query = query.where(GameAccount.platform == platform.strip().lower())
    accounts = (await db.execute(query)).scalars().all()
    usage = await _usage(db)
    free = [a for a in accounts if usage.get(a.id, 0) < int(a.slots or 1)]
    return {"ok": True, "accounts": [_row(a, usage.get(a.id, 0)) for a in free]}


@router.post("")
async def create_account(body: AccountIn, db: AsyncSession = Depends(get_db)):
    platform = (body.platform or "steam").strip().lower()
    if platform not in PLATFORMS:
        raise HTTPException(400, f"Plataforma inválida: {platform}")
    username = (body.username or "").strip()
    if not username:
        raise HTTPException(400, "El usuario es obligatorio")
    exists = await db.execute(
        select(GameAccount).where(
            GameAccount.platform == platform,
            func.lower(GameAccount.username) == username.lower(),
        )
    )
    if exists.scalars().first():
        raise HTTPException(409, "Esa cuenta ya existe en esa plataforma")
    account = GameAccount(
        platform=platform,
        game_title=(body.game_title or "").strip() or None,
        username=username,
        password_enc=encrypt_password(body.password),
        email=(body.email or "").strip() or None,
        notes=(body.notes or "").strip() or None,
        slots=max(1, min(50, int(body.slots or 1))),
        active=bool(body.active),
    )
    db.add(account)
    await db.commit()
    await db.refresh(account)
    log.info("Cuenta creada: %s/%s (huella %s)", platform, username, _fingerprint(account.password_enc))
    return {"ok": True, "account": _row(account, 0)}


@router.put("/{account_id}")
async def update_account(account_id: int, body: AccountIn, db: AsyncSession = Depends(get_db)):
    account = await db.get(GameAccount, account_id)
    if not account:
        raise HTTPException(404, "Cuenta no encontrada")
    account.platform = (body.platform or account.platform).strip().lower()
    account.game_title = (body.game_title or "").strip() or None
    account.username = (body.username or account.username).strip()
    account.email = (body.email or "").strip() or None
    account.notes = (body.notes or "").strip() or None
    account.slots = max(1, min(50, int(body.slots or account.slots or 1)))
    account.active = bool(body.active)
    if body.password:  # solo se cambia si viene una nueva
        account.password_enc = encrypt_password(body.password)
    await db.commit()
    await db.refresh(account)
    usage = await _usage(db)
    return {"ok": True, "account": _row(account, usage.get(account.id, 0))}


@router.delete("/{account_id}")
async def delete_account(account_id: int, db: AsyncSession = Depends(get_db)):
    account = await db.get(GameAccount, account_id)
    if not account:
        raise HTTPException(404, "Cuenta no encontrada")
    usage = await _usage(db)
    if usage.get(account.id, 0) > 0:
        raise HTTPException(409, "La cuenta está en uso; cerrá la sesión antes de eliminarla")
    await db.delete(account)
    await db.commit()
    return {"ok": True}


@router.post("/{account_id}/assign")
async def assign_account(account_id: int, body: AssignIn, db: AsyncSession = Depends(get_db)):
    account = await db.get(GameAccount, account_id)
    if not account or not account.active:
        raise HTTPException(404, "Cuenta no disponible")
    station = await db.get(Station, body.station_id)
    if not station:
        raise HTTPException(404, "Estación no encontrada")
    usage = await _usage(db)
    if usage.get(account.id, 0) >= int(account.slots or 1):
        raise HTTPException(409, "No quedan licencias libres para esta cuenta")
    # Una estación no puede tener dos cuentas del mismo juego a la vez.
    current = await db.execute(
        select(GameAccountAssignment).where(
            GameAccountAssignment.station_id == body.station_id,
            GameAccountAssignment.ended_at.is_(None),
        )
    )
    for row in current.scalars().all():
        other = await db.get(GameAccount, row.account_id)
        if other and other.platform == account.platform:
            raise HTTPException(409, "Esa PC ya tiene una cuenta de esa plataforma en uso")
    assignment = GameAccountAssignment(
        account_id=account.id,
        station_id=body.station_id,
        client_id=body.client_id,
    )
    db.add(assignment)
    await db.commit()
    await db.refresh(assignment)
    log.info("Cuenta %s asignada a la estación %s", account.username, body.station_id)
    return {
        "ok": True,
        "assignment_id": assignment.id,
        "account_id": account.id,
        "username": account.username,
        "platform": account.platform,
        "station_id": body.station_id,
        "password": decrypt_password(account.password_enc),  # solo al asignar
    }


class AssignForStationIn(BaseModel):
    station_id: int
    platform: Optional[str] = None
    game_title: Optional[str] = None


@router.post("/assign-for-station")
async def assign_for_station(body: AssignForStationIn, db: AsyncSession = Depends(get_db)):
    """Asigna automáticamente una cuenta libre a una estación.

    Lo usa el menú del cliente cuando el juego "requiere cuenta": pide sin
    elegir cuál, y el servidor toma la primera licencia libre.
    """
    station = await db.get(Station, body.station_id)
    if not station:
        raise HTTPException(404, "Estación no encontrada")
    platform = (body.platform or "").strip().lower() or None

    # ¿La estación ya tiene una cuenta activa de esa plataforma?
    existing = await db.execute(
        select(GameAccountAssignment).where(
            GameAccountAssignment.station_id == body.station_id,
            GameAccountAssignment.ended_at.is_(None),
        )
    )
    for row in existing.scalars().all():
        account = await db.get(GameAccount, row.account_id)
        if account and (platform is None or account.platform == platform):
            return {
                "ok": True,
                "reused": True,
                "assignment_id": row.id,
                "account_id": account.id,
                "username": account.username,
                "platform": account.platform,
                "password": decrypt_password(account.password_enc),
            }

    query = select(GameAccount).where(GameAccount.active.is_(True))
    if platform:
        query = query.where(GameAccount.platform == platform)
    if body.game_title:
        query = query.where(
            (GameAccount.game_title.is_(None))
            | (GameAccount.game_title == "")
            | (func.lower(GameAccount.game_title) == body.game_title.strip().lower())
        )
    accounts = (await db.execute(query.order_by(GameAccount.id))).scalars().all()
    usage = await _usage(db)
    for account in accounts:
        if usage.get(account.id, 0) >= int(account.slots or 1):
            continue
        assignment = GameAccountAssignment(account_id=account.id, station_id=body.station_id)
        db.add(assignment)
        await db.commit()
        await db.refresh(assignment)
        log.info("Cuenta %s asignada automáticamente a estación %s", account.username, body.station_id)
        return {
            "ok": True,
            "reused": False,
            "assignment_id": assignment.id,
            "account_id": account.id,
            "username": account.username,
            "platform": account.platform,
            "password": decrypt_password(account.password_enc),
        }
    raise HTTPException(409, "No hay cuentas disponibles para esa plataforma")


@router.get("/station/{station_id}")
async def station_accounts(station_id: int, db: AsyncSession = Depends(get_db)):
    """Cuentas activas de una estación (para mostrar/liberar desde el menú)."""
    rows = (await db.execute(
        select(GameAccountAssignment).where(
            GameAccountAssignment.station_id == station_id,
            GameAccountAssignment.ended_at.is_(None),
        )
    )).scalars().all()
    out = []
    for row in rows:
        account = await db.get(GameAccount, row.account_id)
        if account:
            out.append({
                "assignment_id": row.id,
                "account_id": account.id,
                "username": account.username,
                "platform": account.platform,
                "game_title": account.game_title or "",
            })
    return {"ok": True, "accounts": out}


@router.post("/{account_id}/release")
async def release_account(account_id: int, body: Optional[dict] = None, db: AsyncSession = Depends(get_db)):
    station_id = None
    if isinstance(body, dict) and body.get("station_id") is not None:
        station_id = int(body["station_id"])
    query = select(GameAccountAssignment).where(
        GameAccountAssignment.account_id == account_id,
        GameAccountAssignment.ended_at.is_(None),
    )
    if station_id is not None:
        query = query.where(GameAccountAssignment.station_id == station_id)
    rows = (await db.execute(query)).scalars().all()
    if not rows:
        raise HTTPException(404, "La cuenta no está en uso")
    now = datetime.now(timezone.utc)
    reason = (body or {}).get("reason") if isinstance(body, dict) else None
    for row in rows:
        row.ended_at = now
        row.closed_reason = (str(reason)[:40] if reason else "manual")
    await db.commit()
    return {"ok": True, "released": len(rows)}


@router.get("/events")
async def account_events(limit: int = 50, db: AsyncSession = Depends(get_db)):
    rows = (
        await db.execute(
            select(GameAccountAssignment)
            .order_by(GameAccountAssignment.id.desc())
            .limit(max(1, min(200, limit)))
        )
    ).scalars().all()
    accounts = {}
    for row in rows:
        if row.account_id not in accounts:
            account = await db.get(GameAccount, row.account_id)
            accounts[row.account_id] = account
    out = []
    for row in rows:
        account = accounts.get(row.account_id)
        out.append({
            "id": row.id,
            "account_id": row.account_id,
            "username": account.username if account else "",
            "platform": account.platform if account else "",
            "station_id": row.station_id,
            "started_at": _iso(row.started_at),
            "ended_at": _iso(row.ended_at),
            "closed_reason": row.closed_reason or "",
            "active": row.ended_at is None,
        })
    return {"ok": True, "events": out}
