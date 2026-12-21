import json
import logging
import os
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel

logger = logging.getLogger(__name__)
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from backend.models.database import get_db
from backend.models.models import SystemConfig, User, UserPermission
from backend.services.auth import hash_password, verify_password, create_access_token
from backend.services.permissions import (
    effective_permissions,
    get_current_user_optional,
    require_permission,
)
from shared.schemas import UserCreate, UserUpdate, UserResponse
from shared.constants import (
    UserRole,
    DEFAULT_ADMIN_PERMISSIONS,
    DEFAULT_CASHIER_PERMISSIONS,
)

router = APIRouter(prefix="/users", tags=["Users"])
USER_AVATARS_KEY = "user_avatars_json"
_APP_ROOT = Path(os.environ.get("RANCHGEEK_HOME") or Path(__file__).resolve().parents[2])
_USER_AVATARS_DIR = _APP_ROOT / "static" / "avatars" / "users"
_AVATAR_TYPES = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
}
_AVATAR_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".gif"}


class LoginRequest(BaseModel):
    username: str
    password: str


async def _get_master_admin_id(db: AsyncSession) -> int | None:
    q = await db.execute(
        select(User.id).where(User.role == UserRole.ADMIN).order_by(User.id.asc())
    )
    row = q.first()
    return row[0] if row else None


def _user_to_response(
    user: User,
    permissions: list[str],
    is_master: bool = False,
    avatar_path: str | None = None,
) -> dict:
    return {
        "id": user.id,
        "username": user.username,
        "full_name": user.full_name,
        "email": user.email,
        "phone": user.phone,
        "avatar_path": avatar_path,
        "role": user.role.value if hasattr(user.role, "value") else str(user.role),
        "is_active": user.is_active,
        "is_master": is_master,
        "permissions": permissions,
        "effective_permissions": effective_permissions(user.role),
        "created_at": user.created_at.isoformat() if user.created_at else None,
    }


async def _get_user_avatar_map(db: AsyncSession) -> dict[str, str]:
    q = await db.execute(select(SystemConfig).where(SystemConfig.key == USER_AVATARS_KEY))
    row = q.scalar_one_or_none()
    if not row or not row.value:
        return {}
    try:
        value = json.loads(row.value)
    except Exception as exc:
        logger.warning("Failed to parse user avatar map from DB: %s", exc)
        return {}
    return value if isinstance(value, dict) else {}


async def _save_user_avatar_map(db: AsyncSession, avatar_map: dict[str, str]):
    q = await db.execute(select(SystemConfig).where(SystemConfig.key == USER_AVATARS_KEY))
    row = q.scalar_one_or_none()
    encoded = json.dumps(avatar_map, ensure_ascii=False)
    if row:
        row.value = encoded
    else:
        db.add(SystemConfig(key=USER_AVATARS_KEY, value=encoded))
    await db.commit()


async def _get_user_permissions(db: AsyncSession, user_id: int) -> list[str]:
    q = await db.execute(
        select(UserPermission.section).where(
            UserPermission.user_id == user_id, UserPermission.granted == True
        )
    )
    return [row[0] for row in q.all()]


async def _set_user_permissions(db: AsyncSession, user_id: int, sections: list[str]):
    # Delete existing
    from sqlalchemy import delete

    await db.execute(delete(UserPermission).where(UserPermission.user_id == user_id))
    # Insert new
    for section in sections:
        perm = UserPermission(user_id=user_id, section=section, granted=True)
        db.add(perm)
    await db.commit()


@router.get("/me")
async def get_me(
    user: User | None = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    """Usuario autenticado con sus permisos efectivos por rol."""
    if not user:
        raise HTTPException(401, "No autenticado")
    perms = await _get_user_permissions(db, user.id)
    master_admin_id = await _get_master_admin_id(db)
    avatar_map = await _get_user_avatar_map(db)
    data = _user_to_response(
        user,
        perms,
        user.id == master_admin_id,
        avatar_map.get(str(user.id)),
    )
    effective = effective_permissions(user.role)
    data["permissions"] = perms if perms else effective
    data["legacy_permissions"] = perms
    return data


class MyProfileUpdate(BaseModel):
    full_name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    password: Optional[str] = None


def _header_user_id(request: Request) -> int | None:
    raw = request.headers.get("x-user-id") or ""
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        return None
    return value or None


@router.put("/me/profile")
async def update_my_profile(
    data: MyProfileUpdate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """El propio usuario edita su perfil (sin depender del permiso 'usuarios')."""
    user_id = _header_user_id(request)
    if not user_id:
        raise HTTPException(401, "No se pudo identificar al usuario.")
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(404, "Usuario no encontrado.")
    if data.full_name is not None:
        user.full_name = data.full_name.strip() or None
    if data.email is not None:
        user.email = data.email.strip() or None
    if data.phone is not None:
        user.phone = data.phone.strip() or None
    if data.password:
        if len(data.password) < 6:
            raise HTTPException(400, "La contraseña debe tener al menos 6 caracteres.")
        user.hashed_password = hash_password(data.password)
    await db.commit()
    await db.refresh(user)
    return {
        "ok": True,
        "user": {
            "id": user.id,
            "username": user.username,
            "full_name": user.full_name,
            "email": user.email,
            "phone": user.phone,
            "role": user.role.value if hasattr(user.role, "value") else str(user.role),
            "avatar_path": (await _get_user_avatar_map(db)).get(str(user.id)) or "",
        },
    }


@router.post("/me/avatar")
async def upload_my_avatar(
    request: Request,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
):
    user_id = _header_user_id(request)
    if not user_id:
        raise HTTPException(401, "No se pudo identificar al usuario.")
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(404, "Usuario no encontrado.")
    suffix = _AVATAR_TYPES.get((file.content_type or "").strip().lower())
    if not suffix:
        raw_suffix = Path(file.filename or "").suffix.lower()
        if raw_suffix not in _AVATAR_SUFFIXES:
            raise HTTPException(400, "Formato no válido. Usá PNG, JPG, WEBP o GIF.")
        suffix = ".jpg" if raw_suffix == ".jpeg" else raw_suffix
    data = await file.read()
    if not data:
        raise HTTPException(400, "La imagen está vacía.")
    if len(data) > 5 * 1024 * 1024:
        raise HTTPException(413, "La imagen supera los 5 MB.")
    _USER_AVATARS_DIR.mkdir(parents=True, exist_ok=True)
    destination = _USER_AVATARS_DIR / f"user_{user.id}{suffix}"
    destination.write_bytes(data)
    avatar_map = await _get_user_avatar_map(db)
    avatar_map[str(user.id)] = str(destination)
    await _save_user_avatar_map(db, avatar_map)
    for old in _USER_AVATARS_DIR.glob(f"user_{user.id}.*"):
        if old.resolve() != destination.resolve():
            try:
                old.unlink(missing_ok=True)
            except OSError:
                pass
    return {"ok": True, "avatar_url": f"/api/users/{user.id}/avatar"}


@router.delete("/me/avatar")
async def delete_my_avatar(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    user_id = _header_user_id(request)
    if not user_id:
        raise HTTPException(401, "No se pudo identificar al usuario.")
    avatar_map = await _get_user_avatar_map(db)
    avatar_map.pop(str(user_id), None)
    await _save_user_avatar_map(db, avatar_map)
    for old in _USER_AVATARS_DIR.glob(f"user_{user_id}.*"):
        try:
            old.unlink(missing_ok=True)
        except OSError:
            pass
    return {"ok": True}

@router.get("/", response_model=list[UserResponse])
async def list_users(
    db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("usuarios"))
):
    q = await db.execute(select(User).order_by(User.created_at.desc()))
    users = q.scalars().all()
    master_admin_id = await _get_master_admin_id(db)
    avatar_map = await _get_user_avatar_map(db)
    result = []
    for user in users:
        perms = await _get_user_permissions(db, user.id)
        result.append(
            _user_to_response(
                user,
                perms,
                user.id == master_admin_id,
                avatar_map.get(str(user.id)),
            )
        )
    return result


@router.get("/{user_id}")
async def get_user(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("usuarios")),
):
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(404, "Usuario no encontrado")
    perms = await _get_user_permissions(db, user.id)
    master_admin_id = await _get_master_admin_id(db)
    avatar_map = await _get_user_avatar_map(db)
    return _user_to_response(
        user, perms, user.id == master_admin_id, avatar_map.get(str(user.id))
    )


@router.get("/{user_id}/avatar")
async def get_user_avatar(user_id: int, db: AsyncSession = Depends(get_db)):
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(404, "Usuario no encontrado")
    avatar_map = await _get_user_avatar_map(db)
    avatar_path = str(avatar_map.get(str(user.id)) or "").strip()
    if not avatar_path:
        raise HTTPException(404, "Avatar no configurado")
    path = Path(avatar_path)
    if not path.exists() or not path.is_file():
        raise HTTPException(404, "Archivo de avatar no encontrado")
    media_type = "image/png"
    suffix = path.suffix.lower()
    if suffix in {".jpg", ".jpeg"}:
        media_type = "image/jpeg"
    elif suffix == ".webp":
        media_type = "image/webp"
    return FileResponse(path, media_type=media_type, filename=path.name)


@router.post("/{user_id}/avatar")
async def upload_user_avatar(
    user_id: int,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("usuarios")),
):
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(404, "Usuario no encontrado")
    suffix = _AVATAR_TYPES.get((file.content_type or "").strip().lower())
    if not suffix:
        raw_suffix = Path(file.filename or "").suffix.lower()
        if raw_suffix not in _AVATAR_SUFFIXES:
            raise HTTPException(400, "Formato no válido. Usá PNG, JPG, WEBP o GIF.")
        suffix = ".jpg" if raw_suffix == ".jpeg" else raw_suffix
    data = await file.read()
    if not data:
        raise HTTPException(400, "La imagen está vacía.")
    if len(data) > 5 * 1024 * 1024:
        raise HTTPException(413, "La imagen supera los 5 MB.")
    try:
        _USER_AVATARS_DIR.mkdir(parents=True, exist_ok=True)
        destination = _USER_AVATARS_DIR / f"user_{user.id}{suffix}"
        destination.write_bytes(data)
    except OSError as exc:
        raise HTTPException(500, f"No se pudo guardar la foto: {exc}") from exc

    avatar_map = await _get_user_avatar_map(db)
    old_value = str(avatar_map.get(str(user.id)) or "").strip()
    avatar_map[str(user.id)] = str(destination)
    await _save_user_avatar_map(db, avatar_map)

    for old in _USER_AVATARS_DIR.glob(f"user_{user.id}.*"):
        if old.resolve() != destination.resolve():
            try:
                old.unlink(missing_ok=True)
            except OSError:
                pass
    if old_value and old_value != str(destination):
        old_path = Path(old_value)
        try:
            if old_path.resolve().parent == _USER_AVATARS_DIR.resolve():
                old_path.unlink(missing_ok=True)
        except OSError:
            pass
    return {
        "ok": True,
        "avatar_path": str(destination),
        "avatar_url": f"/api/users/{user.id}/avatar",
    }


@router.delete("/{user_id}/avatar")
async def delete_user_avatar(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("usuarios")),
):
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(404, "Usuario no encontrado")
    avatar_map = await _get_user_avatar_map(db)
    old_value = str(avatar_map.pop(str(user.id), "") or "").strip()
    await _save_user_avatar_map(db, avatar_map)
    if old_value:
        try:
            old_path = Path(old_value)
            if old_path.resolve().parent == _USER_AVATARS_DIR.resolve():
                old_path.unlink(missing_ok=True)
        except OSError:
            pass
    return {"ok": True, "avatar_path": None}


@router.post("/", response_model=UserResponse)
async def create_user(
    data: UserCreate,
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("usuarios")),
):
    # Check duplicate
    existing = await db.execute(select(User).where(User.username == data.username))
    if existing.scalar_one_or_none():
        raise HTTPException(400, "El nombre de usuario ya existe")

    # Default permissions based on role (empty list = usuario sin permisos).
    perms = data.permissions
    if perms is None:
        if data.role == UserRole.ADMIN:
            perms = DEFAULT_ADMIN_PERMISSIONS
        elif data.role == UserRole.CASHIER:
            perms = DEFAULT_CASHIER_PERMISSIONS
        else:
            perms = []

    user = User(
        username=data.username,
        hashed_password=hash_password(data.password),
        full_name=data.full_name,
        email=data.email,
        phone=data.phone,
        role=data.role,
        is_active=True,
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)

    # Set permissions
    await _set_user_permissions(db, user.id, perms)
    if data.avatar_path is not None:
        avatar_map = await _get_user_avatar_map(db)
        avatar_value = str(data.avatar_path or "").strip()
        if avatar_value:
            avatar_map[str(user.id)] = avatar_value
        else:
            avatar_map.pop(str(user.id), None)
        await _save_user_avatar_map(db, avatar_map)

    master_admin_id = await _get_master_admin_id(db)
    avatar_map = await _get_user_avatar_map(db)
    return _user_to_response(
        user, perms, user.id == master_admin_id, avatar_map.get(str(user.id))
    )


@router.put("/{user_id}")
async def update_user(
    user_id: int,
    data: UserUpdate,
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("usuarios")),
):
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(404, "Usuario no encontrado")

    if data.full_name is not None:
        user.full_name = data.full_name
    if data.email is not None:
        user.email = data.email
    if data.phone is not None:
        user.phone = data.phone
    if data.role is not None:
        user.role = data.role
    if data.password is not None and data.password.strip():
        user.hashed_password = hash_password(data.password)
    if data.is_active is not None:
        user.is_active = data.is_active

    await db.commit()
    await db.refresh(user)

    if data.avatar_path is not None:
        avatar_map = await _get_user_avatar_map(db)
        avatar_value = str(data.avatar_path or "").strip()
        if avatar_value:
            avatar_map[str(user.id)] = avatar_value
        else:
            avatar_map.pop(str(user.id), None)
        await _save_user_avatar_map(db, avatar_map)

    # Update permissions if provided
    if data.permissions is not None:
        await _set_user_permissions(db, user.id, data.permissions)

    perms = await _get_user_permissions(db, user.id)
    master_admin_id = await _get_master_admin_id(db)
    avatar_map = await _get_user_avatar_map(db)
    return _user_to_response(
        user, perms, user.id == master_admin_id, avatar_map.get(str(user.id))
    )


@router.delete("/{user_id}")
async def deactivate_user(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("usuarios")),
):
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(404, "Usuario no encontrado")
    master_admin_id = await _get_master_admin_id(db)
    if user.id == master_admin_id:
        raise HTTPException(400, "No se puede desactivar la cuenta maestra")
    if user.role == UserRole.ADMIN:
        # Check if there are other active admins
        q = await db.execute(
            select(User).where(
                User.role == UserRole.ADMIN, User.is_active == True, User.id != user_id
            )
        )
        if not q.scalars().all():
            raise HTTPException(
                400, "No se puede desactivar el unico administrador activo"
            )
    user.is_active = False
    await db.commit()
    return {"status": "deactivated"}


@router.delete("/{user_id}/purge")
async def purge_user(
    user_id: int,
    actor_id: int,
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("usuarios")),
):
    actor = await db.get(User, actor_id)
    if not actor or not actor.is_active:
        raise HTTPException(403, "Usuario operador no valido")
    master_admin_id = await _get_master_admin_id(db)
    if actor.id != master_admin_id:
        raise HTTPException(403, "Solo la cuenta maestra puede eliminar usuarios")

    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(404, "Usuario no encontrado")
    if user.id == master_admin_id:
        raise HTTPException(400, "No se puede eliminar la cuenta maestra")

    await db.delete(user)
    await db.commit()
    return {"status": "purged"}


@router.post("/{user_id}/activate")
async def activate_user(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("usuarios")),
):
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(404, "Usuario no encontrado")
    user.is_active = True
    await db.commit()
    return {"status": "activated"}


@router.get("/{user_id}/permissions")
async def get_permissions(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("usuarios")),
):
    perms = await _get_user_permissions(db, user_id)
    user = await db.get(User, user_id)
    return {
        "user_id": user_id,
        "permissions": perms,
        "effective_permissions": effective_permissions(user.role) if user else [],
    }


@router.put("/{user_id}/permissions")
async def update_permissions(
    user_id: int,
    permissions: list[str],
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("usuarios")),
):
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(404, "Usuario no encontrado")
    await _set_user_permissions(db, user_id, permissions)
    return {"user_id": user_id, "permissions": permissions}


@router.post("/login")
async def login_user(body: LoginRequest, db: AsyncSession = Depends(get_db)):
    q = await db.execute(select(User).where(User.username == body.username))
    user = q.scalar_one_or_none()
    if not user or not verify_password(body.password, user.hashed_password):
        raise HTTPException(401, "Credenciales invalidas")
    if not user.is_active:
        raise HTTPException(403, "Usuario desactivado")
    perms = await _get_user_permissions(db, user.id)
    master_admin_id = await _get_master_admin_id(db)
    avatar_map = await _get_user_avatar_map(db)
    response = _user_to_response(
        user, perms, user.id == master_admin_id, avatar_map.get(str(user.id))
    )
    role = user.role.value if hasattr(user.role, "value") else str(user.role)
    response["access_token"] = create_access_token(
        {"user_id": user.id, "username": user.username, "role": role}
    )
    response["token_type"] = "bearer"
    response["permissions"] = perms if perms else effective_permissions(user.role)
    response["legacy_permissions"] = perms
    return response
