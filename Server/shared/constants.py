from enum import Enum


class StationStatus(str, Enum):
    AVAILABLE = "available"
    IN_USE = "in_use"
    PAUSED = "paused"
    LOCKED = "locked"
    OFFLINE = "offline"
    MAINTENANCE = "maintenance"


class SessionStatus(str, Enum):
    ACTIVE = "active"
    PAUSED = "paused"
    PENDING_PAYMENT = "pending_payment"
    COMPLETED = "completed"
    CANCELLED = "cancelled"


class UserRole(str, Enum):
    ADMIN = "ADMIN"
    CASHIER = "CASHIER"
    CLIENT = "CLIENT"


# Sections that cashiers can have access to
PERMISSION_SECTIONS = [
    ("estaciones", "Estaciones", "Ver y controlar PCs"),
    ("clientes", "Clientes", "Gestionar clientes"),
    ("sesiones", "Sesiones", "Ver historial de sesiones"),
    ("caja", "Caja", "Caja registradora e ingresos"),
    ("reportes", "Reportes", "Ver y exportar reportes"),
    ("promociones", "Promociones", "Gestionar promociones"),
    ("premios", "Premios", "Gestionar recompensas"),
    ("configuracion", "Configuracion", "Configuracion del sistema"),
    ("tiempo_gratis", "Tiempo Gratis", "Asignar tiempo sin cobrar"),
    ("cobrar", "Cobrar Tiempo", "Cobrar tiempo a clientes"),
    ("agregar_saldo", "Agregar Saldo", "Recargar saldo a clientes"),
    ("reinicio_datos", "Reinicio de datos", "Permite borrar datos del sistema"),
]

DEFAULT_ADMIN_PERMISSIONS = [s[0] for s in PERMISSION_SECTIONS]
DEFAULT_CASHIER_PERMISSIONS = [
    "ventas",
    "cafeteria",
    "estaciones",
    "estaciones_ver",
    "estaciones_iniciar",
    "estaciones_cobrar",
    "clientes",
    "clientes_ver",
    "clientes_saldo",
    "sesiones",
    "caja",
    "tiempo_gratis",
    "cobrar",
    "agregar_saldo",
    "reportes",
    "reportes_ver",
]


class StationType(str, Enum):
    GAMING = "gaming"
    STANDARD = "standard"
    VIP = "vip"
    VR = "vr"
    SMART_TV = "smart_tv"
    CONSOLE = "console"


class PaymentMethod(str, Enum):
    CASH = "cash"
    CARD = "card"
    TRANSFER = "transfer"
    WALLET = "wallet"


class MembershipTier(str, Enum):
    BRONZE = "bronze"
    SILVER = "silver"
    GOLD = "gold"
    PLATINUM = "platinum"
    DIAMOND = "diamond"


STATUS_COLORS = {
    StationStatus.AVAILABLE: "#10b981",
    StationStatus.IN_USE: "#3b82f6",
    StationStatus.PAUSED: "#f59e0b",
    StationStatus.LOCKED: "#ef4444",
    StationStatus.OFFLINE: "#6b7280",
    StationStatus.MAINTENANCE: "#8b5cf6",
}

TIER_COLORS = {
    MembershipTier.BRONZE: "#cd7f32",
    MembershipTier.SILVER: "#c0c0c0",
    MembershipTier.GOLD: "#ffd700",
    MembershipTier.PLATINUM: "#e5e4e2",
    MembershipTier.DIAMOND: "#b9f2ff",
}

def has_permission(user_dict: dict, section: str) -> bool:
    if not isinstance(user_dict, dict):
        return False
    role = user_dict.get("role")
    if role == UserRole.MASTER.value:
        return True
    perms = user_dict.get("permissions", [])
    if not isinstance(perms, list):
        return False
    for p in perms:
        if isinstance(p, dict) and p.get("section") == section and p.get("granted"):
            return True
    return False
