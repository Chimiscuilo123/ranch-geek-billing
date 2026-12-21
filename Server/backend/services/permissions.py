"""Permisos efectivos por rol (ADMIN / CASHIER / CLIENT).

El frontend del admin puede seguir funcionando sin token (se mantiene la
compatibilidad histórica), pero cuando se identifica al usuario por
`Authorization: Bearer <token>` (devuelto por `/api/users/login`) o por
`X-User-Id`, los endpoints sensibles aplican la matriz de permisos.

Matriz:
- ADMIN: todos los permisos.
- CASHIER: ventas, cafeteria, estaciones (ver/iniciar/cobrar), clientes
  (ver/saldo), reportes (ver), caja y operaciones de sesión; SIN config,
  tarifas, usuarios, promociones, juegos ni impresión.
- CLIENT: sin permisos de administración.
"""

from __future__ import annotations

from fastapi import Depends, Header, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.database import get_db
from backend.models.models import User, UserPermission
from backend.services.auth import decode_token

ALL_PERMISSIONS = [
    "ventas",
    "cafeteria",
    "estaciones",
    "estaciones_ver",
    "estaciones_iniciar",
    "estaciones_cobrar",
    "clientes",
    "clientes_ver",
    "clientes_saldo",
    "reportes",
    "reportes_ver",
    "caja",
    "sesiones",
    "tiempo_gratis",
    "cobrar",
    "agregar_saldo",
    "premios",
    "config",
    "configuracion",
    "tarifas",
    "usuarios",
    "promociones",
    "juegos",
    "impresion",
    "reinicio_datos",
]

CASHIER_PERMISSIONS = {
    "ventas",
    "cafeteria",
    "estaciones",
    "estaciones_ver",
    "estaciones_iniciar",
    "estaciones_cobrar",
    "clientes",
    "clientes_ver",
    "clientes_saldo",
    "reportes",
    "reportes_ver",
    "caja",
    "sesiones",
    "tiempo_gratis",
    "cobrar",
    "agregar_saldo",
}

# Permisos que un CASHIER nunca recibe aunque tenga permisos personalizados.
CASHIER_DENIED = {"config", "configuracion", "tarifas", "usuarios", "promociones", "juegos", "impresion"}

_ALIASES = {
    "configuracion": "config",
    "tariffs": "tarifas",
    "users": "usuarios",
    "promotions": "promociones",
    "games": "juegos",
    "print": "impresion",
    "sales": "ventas",
    "cash": "caja",
    "reports": "reportes",
}


def normalize_permission(permission: str) -> str:
    return _ALIASES.get(str(permission or "").strip().lower(), str(permission or "").strip().lower())


def role_value(user: User | None) -> str:
    if not user or not user.role:
        return "CLIENT"
    return user.role.value if hasattr(user.role, "value") else str(user.role)


def effective_permissions(role) -> list[str]:
    value = role.value if hasattr(role, "value") else str(role or "CLIENT")
    value = value.upper()
    if value == "ADMIN":
        return list(ALL_PERMISSIONS)
    if value == "CASHIER":
        return sorted(CASHIER_PERMISSIONS)
    return []


def has_permission(role, permission: str) -> bool:
    permission = normalize_permission(permission)
    value = role.value if hasattr(role, "value") else str(role or "CLIENT")
    value = value.upper()
    if value == "ADMIN":
        return True
    if value == "CASHIER":
        if permission in CASHIER_DENIED:
            return False
        return permission in CASHIER_PERMISSIONS or permission == "caja"
    return False


_PARENT_PERMISSIONS = {"estaciones", "clientes", "reportes"}


def has_permission_for_user(user: User | None, permission: str, custom: set[str] | None = None) -> bool:
    """Permiso efectivo: rol + permisos personalizados (subpermisos)."""
    if user is None:
        return True  # compatibilidad histórica
    permission = normalize_permission(permission)
    value = role_value(user).upper()
    if value == "ADMIN":
        return True
    if value != "CASHIER":
        return False
    if permission in CASHIER_DENIED:
        return False
    custom = custom or set()
    if not custom:
        return has_permission(user.role, permission)
    if permission in custom:
        return True
    # Un permiso madre (estaciones/clientes/reportes) se considera permitido
    # si el usuario tiene al menos un subpermiso de esa sección.
    if permission in _PARENT_PERMISSIONS:
        prefix = permission + "_"
        return any(item.startswith(prefix) for item in custom)
    return False


async def get_user_permission_set(user: User | None, db: AsyncSession) -> set[str]:
    if user is None:
        return set()
    rows = await db.execute(
        select(UserPermission.section).where(
            UserPermission.user_id == user.id,
            UserPermission.granted == True,  # noqa: E712
        )
    )
    return {normalize_permission(row[0]) for row in rows.all() if row[0]}


async def get_current_user_optional(
    authorization: str | None = Header(None),
    x_user_id: str | None = Header(None),
    x_user: str | None = Header(None),
    db: AsyncSession = Depends(get_db),
) -> User | None:
    """Identifica al usuario por Bearer token o cabeceras de compatibilidad.

    Si no hay identidad devuelve None para no romper a los clientes/paneles
    históricos que llaman sin token.
    """
    user_id = None
    if authorization and authorization.lower().startswith("bearer "):
        payload = decode_token(authorization.split(" ", 1)[1].strip())
        if payload:
            user_id = payload.get("user_id") or payload.get("sub")
    if user_id is None and x_user_id:
        user_id = x_user_id
    if user_id is None and x_user:
        q = await db.execute(select(User).where(User.username == x_user))
        user = q.scalars().first()
        return user if user and user.is_active else None
    if user_id is None:
        return None
    try:
        user = await db.get(User, int(user_id))
    except (TypeError, ValueError):
        return None
    return user if user and user.is_active else None



def require_permission(permission: str):
    """Dependencia FastAPI: 403 si el usuario identificado no tiene permiso."""
    required = normalize_permission(permission)

    async def dependency(
        user: User | None = Depends(get_current_user_optional),
        db: AsyncSession = Depends(get_db),
    ):
        if user is None:
            # Compatibilidad: llamadas históricas sin identidad.
            return None
        custom = await get_user_permission_set(user, db)
        if not has_permission_for_user(user, required, custom):
            raise HTTPException(403, f"Permiso insuficiente: {required}")
        return user

    return dependency
