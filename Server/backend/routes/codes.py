"""
Routes for Access Codes (vouchers / pre-paid codes).
Allows creating individual codes, batches, redeeming them and
managing print-design templates.
"""
from datetime import datetime, timezone, timedelta
import json
import random
import string
import uuid
from typing import Optional, List

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, delete
from pydantic import BaseModel

from backend.models.database import get_db
from backend.models.models import AccessCode, AccessCodeDesign, Client

router = APIRouter(prefix="/codes", tags=["AccessCodes"])


# ─── Helpers ────────────────────────────────────────────────────────────────

_ALPHA_ALPHANUM = string.ascii_uppercase + string.digits
_ALPHA_NUMERIC  = string.digits
_ALPHA_ALPHA    = string.ascii_uppercase

_CODE_ALPHABETS: dict[str, str] = {
    "alphanum": _ALPHA_ALPHANUM,
    "numeric":  _ALPHA_NUMERIC,
    "alpha":    _ALPHA_ALPHA,
}


def _gen_random_part(length: int, code_type: str = "alphanum") -> str:
    alphabet = _CODE_ALPHABETS.get(code_type, _ALPHA_ALPHANUM)
    return "".join(random.choice(alphabet) for _ in range(length))


async def _gen_unique_code(
    db: AsyncSession, prefix: str, body_len: int, code_type: str = "alphanum"
) -> str:
    pre = (prefix or "").upper()[:4]
    for _ in range(50):
        candidate = pre + _gen_random_part(body_len, code_type)
        res = await db.execute(select(AccessCode.id).where(AccessCode.code == candidate))
        if not res.scalar_one_or_none():
            return candidate
    # Fallback con uuid
    return pre + uuid.uuid4().hex[:body_len].upper()


def _to_dict(c: AccessCode) -> dict:
    return {
        "id": c.id,
        "code": c.code,
        "password": c.password or "",
        "prefix": c.prefix or "",
        "batch_id": c.batch_id or "",
        "minutes": int(c.minutes or 0),
        "value": float(c.value or 0.0),
        "redeemable_account": bool(c.redeemable_account),
        "expires_before_use_at": c.expires_before_use_at.isoformat() if c.expires_before_use_at else None,
        "consume_in_one_session": bool(c.consume_in_one_session),
        "expires_after_use_minutes": c.expires_after_use_minutes,
        "status": c.status or "active",
        "redeemed_at": c.redeemed_at.isoformat() if c.redeemed_at else None,
        "redeemed_by_client_id": c.redeemed_by_client_id,
        "redeemed_as": c.redeemed_as,
        "remaining_minutes": c.remaining_minutes,
        "notes": c.notes or "",
        "created_at": c.created_at.isoformat() if c.created_at else None,
    }


def _refresh_status(c: AccessCode) -> None:
    """Update status field according to expiration / use."""
    if c.status in ("used", "disabled"):
        return
    now = datetime.now(timezone.utc)
    if c.expires_before_use_at and not c.redeemed_at:
        exp = c.expires_before_use_at
        if exp.tzinfo is None:
            exp = exp.replace(tzinfo=timezone.utc)
        if now > exp:
            c.status = "expired"


# ─── Schemas ────────────────────────────────────────────────────────────────


class CodeCreate(BaseModel):
    prefix: str = ""
    body_length: int = 5  # 5..10
    code_type: str = "alphanum"   # alphanum | numeric | alpha
    password: Optional[str] = None
    password_prefix: Optional[str] = None
    password_length: Optional[int] = None  # si se manda, generar por código
    password_type: str = "alphanum"        # alphanum | numeric | alpha
    minutes: int = 0
    value: float = 0.0
    redeemable_account: bool = True
    expires_before_use_at: Optional[str] = None  # ISO
    consume_in_one_session: bool = False
    expires_after_use_minutes: Optional[int] = None
    notes: Optional[str] = ""


class CodeUpdate(BaseModel):
    password: Optional[str] = None
    minutes: Optional[int] = None
    value: Optional[float] = None
    redeemable_account: Optional[bool] = None
    expires_before_use_at: Optional[str] = None
    consume_in_one_session: Optional[bool] = None
    expires_after_use_minutes: Optional[int] = None
    status: Optional[str] = None
    notes: Optional[str] = None


class BatchCreate(CodeCreate):
    quantity: int = 1


class RedeemRequest(BaseModel):
    code: str
    password: Optional[str] = None
    client_id: Optional[int] = None
    redeem_as: str = "time"  # time | money


class DesignSave(BaseModel):
    id: Optional[int] = None
    name: str
    layout_type: str = "visual"
    width_mm: float = 80.0
    height_mm: float = 50.0
    margin_color: str = "#ffffff"
    payload_json: str = "{}"
    is_default: bool = False


# ─── Endpoints ───────────────────────────────────────────────────────────────


@router.get("")
async def list_codes(
    batch_id: Optional[str] = None,
    status: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
):
    q = select(AccessCode).order_by(AccessCode.created_at.desc())
    if batch_id:
        q = q.where(AccessCode.batch_id == batch_id)
    if status:
        q = q.where(AccessCode.status == status)
    res = await db.execute(q)
    rows = res.scalars().all()
    out = []
    for r in rows:
        _refresh_status(r)
        out.append(_to_dict(r))
    await db.commit()
    return out


@router.post("")
async def create_code(payload: CodeCreate, db: AsyncSession = Depends(get_db)):
    if payload.minutes <= 0 and payload.value <= 0:
        raise HTTPException(status_code=400, detail="El código debe tener tiempo o valor.")

    body_len  = max(5, min(10, int(payload.body_length or 5)))
    code_type = payload.code_type or "alphanum"
    code = await _gen_unique_code(db, payload.prefix or "", body_len, code_type)

    # Auto-generar contraseña si se mandan prefix/length pero no contraseña explícita
    password = payload.password or None
    if not password and payload.password_length:
        pwd_type = payload.password_type or "alphanum"
        pwd_pre  = (payload.password_prefix or "").upper()[:4]
        password = pwd_pre + _gen_random_part(
            max(2, min(10, int(payload.password_length))), pwd_type
        )

    exp_before = None
    if payload.expires_before_use_at:
        try:
            exp_before = datetime.fromisoformat(payload.expires_before_use_at.replace("Z", "+00:00"))
        except Exception:
            exp_before = None

    obj = AccessCode(
        code=code,
        password=password,
        prefix=(payload.prefix or "").upper()[:4] or None,
        minutes=int(payload.minutes or 0),
        value=float(payload.value or 0.0),
        redeemable_account=bool(payload.redeemable_account),
        expires_before_use_at=exp_before,
        consume_in_one_session=bool(payload.consume_in_one_session),
        expires_after_use_minutes=payload.expires_after_use_minutes,
        notes=payload.notes or "",
        status="active",
    )
    db.add(obj)
    await db.commit()
    await db.refresh(obj)
    return _to_dict(obj)


@router.post("/batch")
async def create_batch(payload: BatchCreate, db: AsyncSession = Depends(get_db)):
    if payload.minutes <= 0 and payload.value <= 0:
        raise HTTPException(status_code=400, detail="El código debe tener tiempo o valor.")
    qty       = max(1, min(2000, int(payload.quantity or 1)))
    body_len  = max(5, min(10, int(payload.body_length or 5)))
    code_type = getattr(payload, "code_type", "alphanum") or "alphanum"
    pwd_type  = getattr(payload, "password_type", "alphanum") or "alphanum"
    batch_id  = uuid.uuid4().hex[:16].upper()

    exp_before = None
    if payload.expires_before_use_at:
        try:
            exp_before = datetime.fromisoformat(payload.expires_before_use_at.replace("Z", "+00:00"))
        except Exception:
            exp_before = None

    created: List[dict] = []
    for _ in range(qty):
        code_str = await _gen_unique_code(db, payload.prefix or "", body_len, code_type)

        # Contraseña por código: si payload.password se usa igual para todos;
        # si manda password_length se genera una contraseña única por código
        per_pwd = payload.password or None
        if not per_pwd and getattr(payload, "password_length", None):
            pwd_pre = (getattr(payload, "password_prefix", None) or "").upper()[:4]
            per_pwd = pwd_pre + _gen_random_part(
                max(2, min(10, int(payload.password_length))), pwd_type
            )

        obj = AccessCode(
            code=code_str,
            password=per_pwd,
            prefix=(payload.prefix or "").upper()[:4] or None,
            batch_id=batch_id,
            minutes=int(payload.minutes or 0),
            value=float(payload.value or 0.0),
            redeemable_account=bool(payload.redeemable_account),
            expires_before_use_at=exp_before,
            consume_in_one_session=bool(payload.consume_in_one_session),
            expires_after_use_minutes=payload.expires_after_use_minutes,
            notes=payload.notes or "",
            status="active",
        )
        db.add(obj)
        # Flush para asegurar unicidad antes del siguiente
        await db.flush()
        created.append(_to_dict(obj))
    await db.commit()
    return {"batch_id": batch_id, "count": len(created), "codes": created}


@router.put("/{code_id}")
async def update_code(code_id: int, payload: CodeUpdate, db: AsyncSession = Depends(get_db)):
    obj = await db.get(AccessCode, code_id)
    if not obj:
        raise HTTPException(status_code=404, detail="Código no encontrado")

    data = payload.model_dump(exclude_unset=True)
    if "expires_before_use_at" in data and data["expires_before_use_at"]:
        try:
            data["expires_before_use_at"] = datetime.fromisoformat(
                data["expires_before_use_at"].replace("Z", "+00:00")
            )
        except Exception:
            data.pop("expires_before_use_at", None)

    for k, v in data.items():
        setattr(obj, k, v)

    await db.commit()
    await db.refresh(obj)
    return _to_dict(obj)


@router.delete("/{code_id}")
async def delete_code(code_id: int, db: AsyncSession = Depends(get_db)):
    obj = await db.get(AccessCode, code_id)
    if not obj:
        raise HTTPException(status_code=404, detail="Código no encontrado")
    await db.delete(obj)
    await db.commit()
    return {"ok": True}


@router.delete("/batch/{batch_id}")
async def delete_batch(batch_id: str, db: AsyncSession = Depends(get_db)):
    res = await db.execute(delete(AccessCode).where(AccessCode.batch_id == batch_id))
    await db.commit()
    return {"deleted": res.rowcount or 0}


@router.post("/redeem")
async def redeem_code(payload: RedeemRequest, db: AsyncSession = Depends(get_db)):
    res = await db.execute(select(AccessCode).where(AccessCode.code == payload.code.upper()))
    obj = res.scalar_one_or_none()
    if not obj:
        raise HTTPException(status_code=404, detail="Código no válido")

    _refresh_status(obj)

    if obj.status in ("used", "expired", "disabled"):
        raise HTTPException(status_code=400, detail=f"Código no disponible ({obj.status})")
    if obj.password and obj.password != (payload.password or ""):
        raise HTTPException(status_code=403, detail="Contraseña incorrecta")

    redeem_as = (payload.redeem_as or "time").lower()
    if redeem_as not in ("time", "money"):
        redeem_as = "time"

    obj.redeemed_at = datetime.now(timezone.utc)
    obj.redeemed_by_client_id = payload.client_id
    obj.redeemed_as = redeem_as

    if redeem_as == "time" and obj.minutes > 0:
        obj.remaining_minutes = obj.minutes
        if obj.consume_in_one_session:
            obj.status = "used"
        else:
            obj.status = "in_use"
    else:
        # Cobro como dinero / saldo
        obj.status = "used"
        if payload.client_id:
            client = await db.get(Client, payload.client_id)
            if client and obj.value > 0 and obj.redeemable_account:
                client.balance = float(client.balance or 0.0) + float(obj.value)

    await db.commit()
    await db.refresh(obj)
    return _to_dict(obj)


# ─── Designs ────────────────────────────────────────────────────────────────


def _design_to_dict(d: AccessCodeDesign) -> dict:
    try:
        payload = json.loads(d.payload_json) if d.payload_json else {}
    except Exception:
        payload = {}
    return {
        "id": d.id,
        "name": d.name,
        "layout_type": d.layout_type,
        "width_mm": d.width_mm,
        "height_mm": d.height_mm,
        "margin_color": d.margin_color,
        "payload": payload,
        "is_default": bool(d.is_default),
    }


@router.get("/designs")
async def list_designs(db: AsyncSession = Depends(get_db)):
    res = await db.execute(select(AccessCodeDesign).order_by(AccessCodeDesign.id.desc()))
    return [_design_to_dict(d) for d in res.scalars().all()]


@router.post("/designs")
async def save_design(payload: DesignSave, db: AsyncSession = Depends(get_db)):
    obj: Optional[AccessCodeDesign] = None
    if payload.id:
        obj = await db.get(AccessCodeDesign, payload.id)
    if obj is None:
        obj = AccessCodeDesign()
        db.add(obj)

    obj.name = payload.name
    obj.layout_type = payload.layout_type
    obj.width_mm = float(payload.width_mm or 80.0)
    obj.height_mm = float(payload.height_mm or 50.0)
    obj.margin_color = payload.margin_color or "#ffffff"
    obj.payload_json = payload.payload_json or "{}"
    obj.is_default = bool(payload.is_default)

    if obj.is_default:
        # desactivar default en otros
        res = await db.execute(select(AccessCodeDesign).where(AccessCodeDesign.id != (obj.id or -1)))
        for other in res.scalars().all():
            other.is_default = False

    await db.commit()
    await db.refresh(obj)
    return _design_to_dict(obj)


@router.delete("/designs/{design_id}")
async def delete_design(design_id: int, db: AsyncSession = Depends(get_db)):
    obj = await db.get(AccessCodeDesign, design_id)
    if not obj:
        raise HTTPException(status_code=404, detail="Diseño no encontrado")
    await db.delete(obj)
    await db.commit()
    return {"ok": True}

class RedeemClientRequest(BaseModel):
    code: str
    password: Optional[str] = None
    client_id: Optional[int] = None
    station_id: Optional[int] = None


@router.post("/redeem-client")
async def redeem_client(payload: RedeemClientRequest, db: AsyncSession = Depends(get_db)):
    """Acredita a la cuenta del cliente el saldo de un código (canje del cliente)."""
    res = await db.execute(select(AccessCode).where(AccessCode.code == payload.code.upper()))
    obj = res.scalar_one_or_none()
    if not obj:
        raise HTTPException(status_code=404, detail="Código no válido")
    _refresh_status(obj)
    if obj.status in ("used", "expired", "disabled"):
        raise HTTPException(status_code=400, detail=f"Código no disponible ({obj.status})")
    if obj.password and obj.password != (payload.password or ""):
        raise HTTPException(status_code=403, detail="Contraseña incorrecta")
    if not payload.client_id:
        raise HTTPException(status_code=400, detail="Iniciá sesión con tu cuenta para canjear saldo")
    if not (obj.value > 0 and obj.redeemable_account):
        raise HTTPException(status_code=400, detail="Este código no acredita saldo a una cuenta")

    client = await db.get(Client, payload.client_id)
    if client is None:
        raise HTTPException(status_code=400, detail="La cuenta del cliente no existe")
    credited = float(obj.value)
    client.balance = float(client.balance or 0.0) + credited
    obj.status = "used"
    obj.redeemed_at = datetime.now(timezone.utc)
    obj.redeemed_by_client_id = payload.client_id
    obj.redeemed_as = "money"
    await db.commit()
    await db.refresh(obj)
    return {
        "ok": True,
        "code": obj.code,
        "credited": credited,
        "balance": float(client.balance or 0.0),
    }
