import os
import mimetypes
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, UploadFile, File
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession
from backend.models.database import get_db
from pydantic import BaseModel
from sqlalchemy import func, select
from backend.models.models import Client, PaymentMethod, Transaction
from backend.services.auth import hash_password, verify_password
from backend.services.crud import ClientService
from shared.constants import MembershipTier
from shared.schemas import ClientCreate, ClientResponse, ClientUpdate, TransferRequest
from typing import List, Optional

router = APIRouter(prefix="/clients", tags=["Clients"])

_AVATAR_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
_AVATAR_MAX_BYTES = 10 * 1024 * 1024


def _app_root() -> Path:
    """Raíz de datos: RANCHGEEK_HOME (modo congelado) o la carpeta del server."""
    env_home = os.environ.get("RANCHGEEK_HOME")
    if env_home:
        return Path(env_home).expanduser().resolve()
    return Path(__file__).resolve().parent.parent.parent


_CLIENT_AVATARS_DIR = _app_root() / "static" / "avatars" / "clients"


def _avatar_url(client: Client) -> Optional[str]:
    return f"/api/clients/{client.id}/avatar" if (client.avatar_path or "").strip() else None


def _validate_pin(pin: Optional[str]) -> Optional[str]:
    """PIN opcional: 4-8 dígitos; vacío/None lo quita."""
    if pin is None:
        return None
    text = str(pin).strip()
    if not text:
        return None
    if not (4 <= len(text) <= 8 and text.isdigit()):
        raise HTTPException(400, "El PIN debe tener entre 4 y 8 dígitos numéricos")
    return text


class ClientLoginRequest(BaseModel):
    """Login del cliente en la PC.

    - NUEVA credencial: {"username": "...", "password": "..."} (contraseña de la cuenta).
    - LEGACY:          {"pin": "1234", "station_id": 3} (se mantiene por compatibilidad).
    """

    username: Optional[str] = None
    password: Optional[str] = None
    pin: Optional[str] = None
    station_id: Optional[int] = None


def _client_to_dict(client: Client) -> dict:
    """Respuesta pública del cliente: sin `pin` ni `hashed_password`."""
    return {
        "id": client.id,
        "user_id": client.user_id,
        "username": client.username,
        "full_name": client.full_name,
        "email": client.email,
        "phone": client.phone,
        "avatar_path": client.avatar_path,
        "avatar_url": _avatar_url(client),
        "tier": client.tier or MembershipTier.BRONZE,
        "balance": float(client.balance or 0.0),
        "points": int(client.points or 0),
        "total_spent": float(client.total_spent or 0.0),
        "is_active": bool(client.is_active),
        "created_at": client.created_at,
        "membership_expires_at": client.membership_expires_at,
        "has_pin": bool((client.pin or "").strip()),
        "has_password": bool((client.hashed_password or "").strip()),
    }


def _hash_password_value(password: Optional[str]) -> Optional[str]:
    """Devuelve el hash bcrypt o None para vacío/None (no loggea la contraseña)."""
    if password is None:
        return None
    text = str(password)
    if not text.strip():
        return None
    return hash_password(text)


@router.post("/login")
async def client_login(payload: ClientLoginRequest, db: AsyncSession = Depends(get_db)):
    """Login del cliente con usuario+contraseña (nuevo) o PIN (legacy).

    Nunca devuelve `pin` ni `hashed_password`; sólo `has_pin`/`has_password`.
    """
    username = (payload.username or "").strip()
    if username:
        if payload.password is None:
            raise HTTPException(401, "Usuario o contraseña invalidos")
        q = await db.execute(
            select(Client).where(func.lower(Client.username) == username.lower())
        )
        client = q.scalars().first()
        if not client:
            raise HTTPException(401, "Usuario o contraseña invalidos")
        if not client.is_active:
            raise HTTPException(401, "Cuenta desactivada. Contactá al administrador.")
        if not (client.hashed_password or "").strip():
            raise HTTPException(401, "Esta cuenta no tiene contraseña configurada")
        if not verify_password(str(payload.password), client.hashed_password):
            raise HTTPException(401, "Usuario o contraseña invalidos")
        return _client_to_dict(client)

    if payload.password is not None:
        raise HTTPException(401, "Usuario o contraseña invalidos")

    # ── Legacy: acceso por PIN (se mantiene para el cliente/demo actuales) ──
    pin = (payload.pin or "").strip()
    if not (4 <= len(pin) <= 10):
        raise HTTPException(401, "PIN invalido")
    if pin == "0000":
        raise HTTPException(401, "PIN invalido")  # el comodin historico ya no existe

    q = await db.execute(select(Client).where(Client.pin == pin))
    client = q.scalars().first()
    if not client:
        raise HTTPException(401, "PIN invalido")  # mensaje unico: no revelar si existe
    if not client.is_active:
        raise HTTPException(401, "Cuenta desactivada. Contactá al administrador.")

    return _client_to_dict(client)


@router.get("/", response_model=List[ClientResponse])
async def list_clients(active_only: bool = True, db: AsyncSession = Depends(get_db)):
    svc = ClientService(db)
    clients = await svc.get_all(active_only)
    return [_client_to_dict(client) for client in clients]


@router.get("/{client_id}", response_model=ClientResponse)
async def get_client(client_id: int, db: AsyncSession = Depends(get_db)):
    svc = ClientService(db)
    client = await svc.get_by_id(client_id)
    if not client:
        raise HTTPException(404, "Client not found")
    return _client_to_dict(client)


@router.get("/{client_id}/history")
async def get_client_history(client_id: int, db: AsyncSession = Depends(get_db)):
    svc = ClientService(db)
    history = await svc.get_member_history(client_id)
    if history is None:
        raise HTTPException(404, "Client not found")
    return history


@router.get("/{client_id}/benefits")
async def get_client_benefits(client_id: int, db: AsyncSession = Depends(get_db)):
    """Returns the tier config + promotions + rewards accessible to this client."""
    svc = ClientService(db)
    result = await svc.get_client_benefits(client_id)
    if not result:
        raise HTTPException(404, "Client not found")
    return result


@router.get("/{client_id}/avatar")
async def get_client_avatar(client_id: int, db: AsyncSession = Depends(get_db)):
    svc = ClientService(db)
    client = await svc.get_by_id(client_id)
    if not client:
        raise HTTPException(404, "Client not found")
    avatar_path = (client.avatar_path or "").strip()
    if not avatar_path or not os.path.exists(avatar_path):
        raise HTTPException(404, "Avatar not found")
    media_type = mimetypes.guess_type(avatar_path)[0] or "image/png"
    return FileResponse(avatar_path, media_type=media_type)


@router.post("/{client_id}/avatar", response_model=ClientResponse)
async def upload_client_avatar(
    client_id: int, file: UploadFile = File(...), db: AsyncSession = Depends(get_db)
):
    """Sube la fotografía del cliente a static/avatars/clients/<id>.<ext>."""
    svc = ClientService(db)
    client = await svc.get_by_id(client_id)
    if not client:
        raise HTTPException(404, "Client not found")
    if not file.filename:
        raise HTTPException(400, "No se recibió ningún archivo.")
    ext = Path(file.filename).suffix.lower()
    if ext not in _AVATAR_EXTS:
        raise HTTPException(400, f"Tipo de archivo no permitido: {ext or 'sin extensión'}")
    try:
        content = await file.read()
    finally:
        await file.close()
    if not content:
        raise HTTPException(400, "El archivo está vacío.")
    if len(content) > _AVATAR_MAX_BYTES:
        raise HTTPException(400, "La imagen supera el máximo de 10 MB.")

    _CLIENT_AVATARS_DIR.mkdir(parents=True, exist_ok=True)
    # Reemplaza cualquier avatar anterior del cliente (distinta extensión incluida).
    for old in _CLIENT_AVATARS_DIR.glob(f"{client_id}.*"):
        try:
            old.unlink()
        except OSError:
            pass
    dest = _CLIENT_AVATARS_DIR / f"{client_id}{ext}"
    tmp = dest.with_suffix(dest.suffix + ".tmp")
    try:
        tmp.write_bytes(content)
        tmp.replace(dest)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass
    client.avatar_path = str(dest)
    await db.commit()
    await db.refresh(client)
    return _client_to_dict(client)


@router.delete("/{client_id}/avatar", response_model=ClientResponse)
async def delete_client_avatar(client_id: int, db: AsyncSession = Depends(get_db)):
    svc = ClientService(db)
    client = await svc.get_by_id(client_id)
    if not client:
        raise HTTPException(404, "Client not found")
    avatar_path = (client.avatar_path or "").strip()
    if avatar_path and os.path.exists(avatar_path):
        try:
            os.remove(avatar_path)
        except OSError:
            pass
    client.avatar_path = None
    await db.commit()
    await db.refresh(client)
    return _client_to_dict(client)


@router.post("/", response_model=ClientResponse)
async def create_client(data: ClientCreate, db: AsyncSession = Depends(get_db)):
    svc = ClientService(db)
    hashed_password = _hash_password_value(data.password)
    pin = _validate_pin(data.pin)
    active_value = True if data.is_active is None else bool(data.is_active)
    existing = await svc.get_by_username(data.username)
    if existing:
        if existing.is_active:
            raise HTTPException(400, "Username already exists")
        # Reactivate soft-deleted client with new data
        client = await svc.update(
            existing.id,
            full_name=data.full_name,
            email=data.email,
            phone=data.phone,
            pin=pin,
            avatar_path=data.avatar_path,
            tier=data.tier,
            is_active=active_value,
            membership_expires_at=data.membership_expires_at,
        )
        if client and hashed_password:
            client.hashed_password = hashed_password
            await db.commit()
            await db.refresh(client)
        return _client_to_dict(client)
    client = await svc.create(
        username=data.username,
        full_name=data.full_name,
        email=data.email,
        phone=data.phone,
        pin=pin,
        avatar_path=data.avatar_path,
        tier=data.tier,
        is_active=active_value,
        membership_expires_at=data.membership_expires_at,
    )
    if client and hashed_password:
        client.hashed_password = hashed_password
        await db.commit()
        await db.refresh(client)
    return _client_to_dict(client)


@router.post("/{client_id}/add-balance")
async def add_balance(
    client_id: int,
    amount: float,
    method: str = "cash",
    db: AsyncSession = Depends(get_db),
):
    svc = ClientService(db)
    client = await svc.add_balance(client_id, amount, method)
    if not client:
        raise HTTPException(404, "Client not found")

    # Promociones de recarga: bono de saldo si la recarga alcanza el mínimo.
    bonus = 0.0
    promo_name = ""
    try:
        from backend.models.models import Promotion
        from sqlalchemy import select as _select

        now = datetime.now(timezone.utc)
        promos = (
            await db.execute(
                _select(Promotion).where(Promotion.is_active == True)  # noqa: E712
            )
        ).scalars().all()
        tier_value = {"bronze": 0, "silver": 1, "gold": 2, "platinum": 3}
        client_tier = tier_value.get(str(getattr(client, "tier", "") or "").lower(), 0)
        for promo in promos:
            if float(promo.bonus_balance or 0) <= 0:
                continue
            if promo.starts_at and promo.starts_at > now:
                continue
            if promo.ends_at and promo.ends_at < now:
                continue
            if float(promo.min_purchase or 0) > float(amount or 0):
                continue
            if promo.min_tier and client_tier < tier_value.get(str(promo.min_tier).lower(), 0):
                continue
            bonus = round(float(promo.bonus_balance), 2)
            promo_name = promo.title
            break
        if bonus > 0:
            client.balance = round(float(client.balance or 0) + bonus, 2)
            db.add(
                Transaction(
                    client_id=client.id,
                    session_id=None,
                    amount=bonus,
                    payment_method=PaymentMethod.CASH,
                    description=f"Bono promoción: {promo_name}",
                )
            )
            await db.commit()
            await db.refresh(client)
    except Exception:  # noqa: BLE001
        await db.rollback()

    return {"balance": client.balance, "bonus": bonus, "promotion": promo_name}


@router.post("/{client_id}/redeem-points")
async def redeem_points(
    client_id: int, points: int, db: AsyncSession = Depends(get_db)
):
    svc = ClientService(db)
    result = await svc.redeem_points(client_id, points)
    if not result["success"]:
        raise HTTPException(400, result.get("message", "Error"))
    return result


@router.post("/{client_id}/spend-points")
async def spend_points(
    client_id: int, points: int, db: AsyncSession = Depends(get_db)
):
    svc = ClientService(db)
    result = await svc.spend_points(client_id, points)
    if not result["success"]:
        raise HTTPException(400, result.get("message", "Error"))
    return result


@router.post("/{client_id}/add-points")
async def add_points(
    client_id: int, points: int, db: AsyncSession = Depends(get_db)
):
    svc = ClientService(db)
    result = await svc.add_points(client_id, points)
    if not result["success"]:
        raise HTTPException(400, result.get("message", "Error"))
    return result


@router.put("/{client_id}", response_model=ClientResponse)
async def update_client(
    client_id: int, data: ClientUpdate, db: AsyncSession = Depends(get_db)
):
    svc = ClientService(db)
    payload = data.model_dump(exclude_unset=True)

    # PIN opcional: validar 4-8 dígitos antes de persistir.
    if "pin" in payload:
        payload["pin"] = _validate_pin(payload["pin"])

    # La contraseña se hashea acá y NUNCA se guarda en texto plano ni se devuelve.
    # - password ausente        → no se toca.
    # - password: null          → no se toca (no borra la existente).
    # - password: ""            → se borra la contraseña configurada.
    # - password: "texto"       → se guarda su hash bcrypt.
    password_provided = "password" in payload
    password_value = payload.pop("password", None)

    client = await svc.update(client_id, **payload)
    if not client:
        raise HTTPException(404, "Client not found")

    if password_provided and password_value is not None:
        text = str(password_value)
        client.hashed_password = hash_password(text) if text.strip() else None
        await db.commit()
        await db.refresh(client)

    return _client_to_dict(client)


@router.post("/{client_id}/transfer")
async def transfer_balance_or_points(
    client_id: int, req: TransferRequest, db: AsyncSession = Depends(get_db)
):
    svc = ClientService(db)
    
    source = await svc.get_by_id(client_id)
    if not source:
        raise HTTPException(404, "Source client not found")
        
    target = await svc.get_by_username(req.target_username)
    if not target:
        raise HTTPException(404, "Target user not found")
        
    if source.id == target.id:
        raise HTTPException(400, "Cannot transfer to yourself")

    amount = float(req.amount)
    if amount <= 0:
        raise HTTPException(400, "Amount must be greater than zero")

    if req.transfer_type == "balance":
        if (source.balance or 0) < amount:
            raise HTTPException(400, "Insufficient balance")
        source.balance = float(source.balance or 0) - amount
        target.balance = float(target.balance or 0) + amount
        db.add(Transaction(
            client_id=source.id,
            amount=-amount,
            description=f"Transferencia de saldo a @{target.username}",
        ))
        db.add(Transaction(
            client_id=target.id,
            amount=amount,
            description=f"Transferencia de saldo de @{source.username}",
        ))
    elif req.transfer_type == "points":
        pts = int(amount)
        if (source.points or 0) < pts:
            raise HTTPException(400, "Insufficient points")
        source.points = int(source.points or 0) - pts
        target.points = int(target.points or 0) + pts
        db.add(Transaction(
            client_id=source.id,
            amount=0.0,
            description=f"Transferencia de {pts} pts a @{target.username}",
        ))
        db.add(Transaction(
            client_id=target.id,
            amount=0.0,
            description=f"Transferencia de {pts} pts de @{source.username}",
        ))
    else:
        raise HTTPException(400, "Invalid transfer type")

    await db.commit()
    return {"success": True, "message": "Transferencia completada con exito."}


@router.delete("/{client_id}")
async def deactivate_client(client_id: int, db: AsyncSession = Depends(get_db)):
    svc = ClientService(db)
    await svc.delete(client_id)
    return {"status": "deactivated"}
