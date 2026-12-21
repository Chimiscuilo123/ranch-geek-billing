from pydantic import BaseModel, Field
from datetime import datetime
from typing import Optional
from .constants import (
    StationStatus,
    SessionStatus,
    StationType,
    PaymentMethod,
    MembershipTier,
    UserRole,
)


class StationBase(BaseModel):
    name: str
    station_type: StationType = StationType.STANDARD
    ip_address: Optional[str] = None
    mac_address: Optional[str] = None
    rate_per_hour: float = 0.0


class StationCreate(StationBase):
    pass


class StationResponse(StationBase):
    id: int
    status: StationStatus
    current_user: Optional[str] = None
    session_remaining_seconds: int = 0
    total_earned_today: float = 0.0
    # Pueden venir NULL (estación nueva sin lecturas de hardware):
    # con float estricto el GET individual devolvía 500.
    cpu_usage: Optional[float] = 0.0
    ram_usage: Optional[float] = 0.0
    is_online: bool = False
    created_at: datetime
    # Info de la sesión activa (incluye cobro por tolerancia/bloques para el cliente)
    session_id: Optional[int] = None
    session_rate_per_hour: float = 0.0
    session_total_cost: float = 0.0
    session_elapsed_seconds: int = 0
    session_minutes_limit: int = 0
    session_money_limit: float = 0.0
    tolerance_minutes: int = 0
    billing_block_minutes: int = 0
    block_price: float = 0.0
    session_tolerance_minutes: int = 0
    session_billing_block_minutes: int = 0
    session_block_price: float = 0.0
    billing_engine: str = "hourly"
    billing_rules: list = Field(default_factory=list)
    billing_cycle_minutes: int = 0
    billing_minimum_charge: float = 0.0
    billing_matrix_prices: list = Field(default_factory=list)
    billing_matrix_cells: list = Field(default_factory=list)
    billing_round_mode: str = "none"
    billing_round_cents: int = 0
    billing_no_charge_until_minutes: int = 0
    tariff_id: Optional[int] = None
    tariff_name: Optional[str] = None
    tariff_source: str = "global"
    session_tariff_id: Optional[int] = None
    group_id: Optional[int] = None
    group_name: Optional[str] = None
    pricing_engine: str = "hourly"
    pricing_json: str = ""
    min_charge: float = 0.0
    round_mode: str = "none"
    round_step: float = 0.0

    class Config:
        from_attributes = True


class ClientBase(BaseModel):
    username: str
    full_name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    pin: Optional[str] = None
    avatar_path: Optional[str] = None
    tier: Optional[MembershipTier] = MembershipTier.BRONZE
    is_active: Optional[bool] = True
    membership_expires_at: Optional[datetime] = None


class ClientCreate(ClientBase):
    password: Optional[str] = None


class ClientUpdate(BaseModel):
    username: Optional[str] = None
    full_name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    pin: Optional[str] = None
    avatar_path: Optional[str] = None
    password: Optional[str] = None
    tier: Optional[MembershipTier] = None
    is_active: Optional[bool] = None
    membership_expires_at: Optional[datetime] = None


class ClientResponse(BaseModel):
    """Respuesta pública de un cliente.

    NUNCA incluye `pin` ni `hashed_password`: sólo los booleanos derivados
    `has_pin` / `has_password` para que el admin muestre el estado de credenciales.
    """

    id: int
    user_id: Optional[int] = None
    username: str
    full_name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    avatar_path: Optional[str] = None
    avatar_url: Optional[str] = None
    tier: MembershipTier = MembershipTier.BRONZE
    balance: float = 0.0
    points: int = 0
    total_spent: float = 0.0
    is_active: bool = True
    created_at: datetime
    membership_expires_at: Optional[datetime] = None
    has_pin: bool = False
    has_password: bool = False

    class Config:
        from_attributes = True


class TransferRequest(BaseModel):
    target_username: str
    transfer_type: str  # "balance" or "points"
    amount: float


class SessionBase(BaseModel):
    station_id: int
    client_id: int
    rate_per_hour: float


class SessionCreate(SessionBase):
    pass


class SessionResponse(SessionBase):
    id: int
    status: SessionStatus
    started_at: datetime
    ended_at: Optional[datetime]
    total_seconds: int
    total_cost: float
    client_name: Optional[str] = None
    station_name: Optional[str] = None

    class Config:
        from_attributes = True


class TransactionBase(BaseModel):
    client_id: int
    amount: float
    payment_method: PaymentMethod
    description: Optional[str] = None


class TransactionCreate(TransactionBase):
    pass


class TransactionResponse(TransactionBase):
    id: int
    created_at: datetime

    class Config:
        from_attributes = True


class DashboardMetrics(BaseModel):
    total_stations: int = 0
    stations_in_use: int = 0
    stations_available: int = 0
    stations_offline: int = 0
    today_revenue: float = 0.0
    today_sessions: int = 0
    active_clients: int = 0
    avg_session_minutes: float = 0.0


class WebSocketMessage(BaseModel):
    type: str
    data: Optional[dict] = None
    station_id: Optional[int] = None
    timestamp: datetime = Field(default_factory=datetime.now)


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


# ---- User Management Schemas ----


class UserCreate(BaseModel):
    username: str
    password: str
    full_name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    avatar_path: Optional[str] = None
    role: UserRole = UserRole.CASHIER
    permissions: Optional[list[str]] = None


class UserUpdate(BaseModel):
    full_name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    avatar_path: Optional[str] = None
    role: Optional[UserRole] = None
    password: Optional[str] = None
    is_active: Optional[bool] = None
    permissions: Optional[list[str]] = None


class UserPermissionResponse(BaseModel):
    section: str
    granted: bool


class UserResponse(BaseModel):
    id: int
    username: str
    full_name: Optional[str]
    email: Optional[str]
    phone: Optional[str]
    avatar_path: Optional[str] = None
    role: UserRole
    is_active: bool
    is_master: bool = False
    permissions: list[str] = []
    effective_permissions: list[str] = []
    created_at: datetime

    class Config:
        from_attributes = True
