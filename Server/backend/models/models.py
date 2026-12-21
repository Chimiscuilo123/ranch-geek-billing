from datetime import datetime

from sqlalchemy import (
    Column,
    Integer,
    String,
    Float,
    Boolean,
    DateTime,
    Enum,
    ForeignKey,
    Numeric,
    Text,
    BigInteger,
)
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from .database import Base
from shared.constants import (
    StationStatus,
    SessionStatus,
    StationType,
    PaymentMethod,
    MembershipTier,
    UserRole,
)


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, autoincrement=True)
    username = Column(String(50), unique=True, nullable=False, index=True)
    hashed_password = Column(String(255), nullable=False)
    full_name = Column(String(100))
    email = Column(String(100), unique=True)
    phone = Column(String(20))
    role = Column(Enum(UserRole), default=UserRole.CLIENT)
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    client = relationship("Client", back_populates="user", uselist=False)
    permissions = relationship(
        "UserPermission", back_populates="user", cascade="all, delete-orphan"
    )


class UserPermission(Base):
    __tablename__ = "user_permissions"

    id = Column(Integer, primary_key=True, autoincrement=True)
    user_id = Column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    section = Column(String(50), nullable=False)
    granted = Column(Boolean, default=True)

    user = relationship("User", back_populates="permissions")

    __table_args__ = (
        # UniqueConstraint("user_id", "section"),
    )


class CashRegister(Base):
    """Caja/POS registrada en este servidor (multi-caja)."""

    __tablename__ = "cash_registers"

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(100), nullable=False, unique=True, index=True)
    sector = Column(String(100), nullable=True)
    active = Column(Boolean, default=True)
    last_seen = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class Client(Base):
    __tablename__ = "clients"

    id = Column(Integer, primary_key=True, autoincrement=True)
    user_id = Column(Integer, ForeignKey("users.id"), unique=True)
    username = Column(String(50), unique=True, nullable=False, index=True)
    full_name = Column(String(100))
    email = Column(String(100))
    phone = Column(String(20))
    pin = Column(String(10))
    # Contraseña de la cuenta del cliente (lockscreen: usuario + contraseña).
    # El PIN sigue existiendo como credencial corta alternativa.
    hashed_password = Column(String(255), nullable=True)
    balance = Column(Float, default=0.0)
    points = Column(Integer, default=0)
    tier = Column(Enum(MembershipTier), default=MembershipTier.BRONZE)
    total_spent = Column(Float, default=0.0)
    avatar_path = Column(String(255))
    is_active = Column(Boolean, default=True)
    membership_expires_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    user = relationship("User", back_populates="client")
    sessions = relationship("Session", back_populates="client")
    transactions = relationship("Transaction", back_populates="client")


class Station(Base):
    __tablename__ = "stations"

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(50), unique=True, nullable=False)
    station_type = Column(Enum(StationType), default=StationType.STANDARD)
    status = Column(Enum(StationStatus), default=StationStatus.AVAILABLE)
    ip_address = Column(String(45))
    mac_address = Column(String(17))
    rate_per_hour = Column(Float, default=0.0)
    # Grupo de la estación: fuente única de verdad para la asignación
    # estación ↔ grupo ↔ tarifa (la tabla legacy se mantiene espejada).
    group_id = Column(Integer, ForeignKey("station_groups.id", ondelete="SET NULL"), nullable=True, index=True)
    cpu_usage = Column(Float, default=0.0)
    ram_usage = Column(Float, default=0.0)
    gpu_usage = Column(Float, default=0.0)
    is_online = Column(Boolean, default=False)
    last_seen = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    sessions = relationship("Session", back_populates="station")
    hardware_readings = relationship(
        "HardwareReading", back_populates="station", cascade="all, delete-orphan"
    )


class HardwareReading(Base):
    __tablename__ = "hardware_readings"

    id = Column(Integer, primary_key=True, autoincrement=True)
    station_id = Column(
        Integer,
        ForeignKey("stations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    cpu_percent = Column(Float, default=0.0)
    cpu_temp = Column(Float, default=0.0)
    gpu_percent = Column(Float, default=0.0)
    gpu_temp = Column(Float, default=0.0)
    ram_percent = Column(Float, default=0.0)
    mb_temp = Column(Float, default=0.0)
    fan_rpm = Column(Integer, default=0)
    lan_mbps = Column(Float, default=0.0)
    uptime_seconds = Column(BigInteger, default=0)
    # Componentes y datos extendidos (CPU/GPU/placa/monitor/teclado/discos) en JSON.
    details_json = Column(Text)
    recorded_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)

    station = relationship("Station", back_populates="hardware_readings")


class Session(Base):
    __tablename__ = "sessions"

    id = Column(Integer, primary_key=True, autoincrement=True)
    station_id = Column(Integer, ForeignKey("stations.id"), nullable=False)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=False)
    status = Column(Enum(SessionStatus), default=SessionStatus.ACTIVE)
    rate_per_hour = Column(Float, default=0.0)
    total_seconds = Column(Integer, default=0)
    total_cost = Column(Float, default=0.0)
    charged_amount = Column(Float, default=0.0)  # cobrado en vivo del saldo
    started_at = Column(DateTime(timezone=True), server_default=func.now())
    ended_at = Column(DateTime(timezone=True))
    paused_at = Column(DateTime(timezone=True))
    total_paused_seconds = Column(Integer, default=0)
    minutes_limit = Column(Integer, default=0)    # 0 = unlimited
    money_limit   = Column(Float,   default=0.0)  # 0.0 = unlimited
    # Billing parameters (copied from Tariff at session start)
    billing_mode     = Column(String(20), default="hourly")  # "hourly" | "flat_rate"
    flat_rate_amount = Column(Float,   default=0.0)  # precio fijo para paquetes flat_rate
    minimum_minutes  = Column(Integer, default=0)    # mínimo cobrable en minutos (0=sin mínimo)
    round_to_minutes = Column(Integer, default=1)    # redondear tiempo al múltiplo de X min
    minimum_charge   = Column(Float,   default=0.0)  # cobro mínimo en dinero
    # Tolerancia (minutos gratis antes de empezar a cobrar) y cobro por fracción/bloques
    tolerance_minutes = Column(Integer, default=0)       # 0 = sin tolerancia
    billing_block_minutes = Column(Integer, default=0)   # 0 = minuto corrido / comportamiento previo
    # Motor de cobro opcional por reglas estilo CyberPlanet (snapshot al iniciar sesión)
    billing_engine = Column(String(20), default="hourly")   # "hourly" | "rules" | "matrix"
    billing_rules_json = Column(Text)                        # JSON de reglas (si engine="rules")
    billing_cycle_minutes = Column(Integer, default=0)       # 0 = esquema se aplica una sola vez
    billing_minimum_charge = Column(Float, default=0.0)      # cobro mínimo del motor por reglas/matriz
    # Matriz horaria estilo PanCafe (7 días × 24 horas, 4 precios/hora) + opciones avanzadas
    billing_matrix_prices = Column(Text)                     # JSON [precio1..precio4] por hora
    billing_matrix_cells = Column(Text)                      # JSON 7x24 con índices 0..3
    billing_round_mode = Column(String(10), default="none")  # none | up | down | nearest
    billing_round_cents = Column(Integer, default=0)         # fracción de redondeo en centavos
    billing_no_charge_until_minutes = Column(Integer, default=0)  # no cobrar hasta X min
    # ── Snapshot del motor de tarifas profesional ────────────────────────────
    tariff_id = Column(Integer, nullable=True)
    pricing_engine = Column(String(20), nullable=True)  # continuous | rules | hourly
    pricing_json = Column(Text)                          # copia de refs/reglas al iniciar
    min_charge = Column(Numeric(10, 2), default=0)       # carga mínima snapshoteada
    round_mode = Column(String(10), default="none")      # redondeo snapshoteado
    round_step = Column(Numeric(10, 2), default=0)       # fracción de redondeo snapshoteada

    station = relationship("Station", back_populates="sessions")
    client = relationship("Client", back_populates="sessions")


class Transaction(Base):
    __tablename__ = "transactions"

    id = Column(Integer, primary_key=True, autoincrement=True)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=True)
    session_id = Column(Integer, ForeignKey("sessions.id"), nullable=True)
    amount = Column(Float, nullable=False)
    payment_method = Column(Enum(PaymentMethod), default=PaymentMethod.CASH)
    description = Column(Text)
    operator_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    client = relationship("Client", back_populates="transactions")


class CashClose(Base):
    __tablename__ = "cash_closes"

    id = Column(Integer, primary_key=True, autoincrement=True)
    operator_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    register_name = Column(String(120), nullable=True)
    total_cash = Column(Float, default=0.0)
    total_card = Column(Float, default=0.0)
    total_expenses = Column(Float, default=0.0)
    opening_cash = Column(Float, default=0.0)
    counted_cash = Column(Float, nullable=True)
    difference = Column(Float, nullable=True)
    notes = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class TierConfig(Base):
    """Configures thresholds and benefits for each membership tier."""

    __tablename__ = "tier_configs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    tier = Column(
        String(20), unique=True, nullable=False
    )  # bronze/silver/gold/platinum/diamond
    label = Column(String(50), default="")
    color = Column(String(20), default="")   # hex color, e.g. #FFD700
    icon = Column(String(200), default="")   # emoji or "img:{filename}" for custom images
    min_points = Column(Integer, default=0)
    discount_percent = Column(Float, default=0.0)  # discount on session time
    points_multiplier = Column(Float, default=1.0)  # points earned multiplier
    points_per_amount = Column(Float, default=100.0)  # $X spent = 1 point (per-tier override)
    can_redeem_products = Column(
        Boolean, default=False
    )  # can buy cafeteria products with points
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class Promotion(Base):
    __tablename__ = "promotions"

    id = Column(Integer, primary_key=True, autoincrement=True)
    title = Column(String(100), nullable=False)
    description = Column(Text)
    discount_percent = Column(Float, default=0.0)
    bonus_minutes = Column(Integer, default=0)
    bonus_balance = Column(Float, default=0.0)
    min_purchase = Column(Float, default=0.0)
    min_tier = Column(String(20), nullable=True)  # null = visible to all tiers
    is_active = Column(Boolean, default=True)
    starts_at = Column(DateTime(timezone=True))
    ends_at = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class Reward(Base):
    __tablename__ = "rewards"

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(100), nullable=False)
    description = Column(Text)
    points_cost = Column(Integer, nullable=False)
    image_path = Column(String(255))
    stock = Column(Integer, default=-1)
    min_tier = Column(String(20), nullable=True)  # null = available to all tiers
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class ClientNotification(Base):
    __tablename__ = "client_notifications"

    id = Column(Integer, primary_key=True, autoincrement=True)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=True)
    station_id = Column(Integer, ForeignKey("stations.id"), nullable=True)
    title = Column(String(100), nullable=False)
    message = Column(Text, nullable=False)
    notification_type = Column(String(20), default="info")
    is_read = Column(Boolean, default=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class SystemConfig(Base):
    __tablename__ = "system_config"

    id = Column(Integer, primary_key=True, autoincrement=True)
    key = Column(String(50), unique=True, nullable=False)
    value = Column(Text)
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


# ═══════════════════════════════════════════════════════
#  TARIFF SYSTEM MODELS
# ═══════════════════════════════════════════════════════


class StationReservation(Base):
    """Apartado de una PC para un cliente (reserva por fecha y hora)."""

    __tablename__ = "station_reservations"

    id = Column(Integer, primary_key=True, index=True)
    station_id = Column(Integer, ForeignKey("stations.id", ondelete="CASCADE"), nullable=False, index=True)
    client_name = Column(String(120), nullable=False, default="")
    client_phone = Column(String(40), nullable=False, default="")
    start_at = Column(DateTime, nullable=False, index=True)
    end_at = Column(DateTime, nullable=False, index=True)
    notes = Column(String(400), nullable=False, default="")
    status = Column(String(20), nullable=False, default="confirmed")
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)
    created_by = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)


class StationGroup(Base):
    """Group of stations (e.g., Standard, Gaming, VIP, VR)."""

    __tablename__ = "station_groups"

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(50), unique=True, nullable=False)
    description = Column(Text)
    color = Column(String(7), default="#3b82f6")
    icon = Column(String(10), default="")
    is_active = Column(Boolean, default=True)
    sort_order = Column(Integer, default=0)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class StationGroupAssignment(Base):
    """Assigns a station to a group."""

    __tablename__ = "station_group_assignments"

    id = Column(Integer, primary_key=True, autoincrement=True)
    station_id = Column(
        Integer, ForeignKey("stations.id", ondelete="CASCADE"), nullable=False
    )
    group_id = Column(
        Integer, ForeignKey("station_groups.id", ondelete="CASCADE"), nullable=False
    )

    __table_args__ = (
        # UniqueConstraint("station_id", "group_id"),
    )


class Tariff(Base):
    """A tariff/rate rule within a group."""

    __tablename__ = "tariffs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    group_id = Column(
        Integer, ForeignKey("station_groups.id", ondelete="CASCADE"), nullable=False
    )
    name = Column(String(100), nullable=False)
    description = Column(Text)

    # Rate
    price_per_hour = Column(Float, default=0.0)
    price_per_minute = Column(Float, default=0.0)

    # Schedule
    day_of_week = Column(Integer, nullable=True)  # 0=Mon, 6=Sun, null=all days
    start_hour = Column(Integer, nullable=True)  # 0-23, null=all day
    end_hour = Column(Integer, nullable=True)  # 0-23

    # Client type
    client_tier = Column(
        String(20), nullable=True
    )  # null=all, or bronze/silver/gold/platinum/diamond

    # Minimum charge
    minimum_minutes = Column(Integer, default=0)
    minimum_charge = Column(Float, default=0.0)

    # Rounding
    round_to_minutes = Column(Integer, default=1)  # round time to nearest X minutes

    # Priority (higher = takes precedence)
    priority = Column(Integer, default=0)

    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    # ── Motor de tarifas profesional (Fase 1) ────────────────────────────────
    engine = Column(String(20), default="hourly")  # "continuous" | "rules" | "hourly" (legacy)
    active = Column(Boolean, default=True)          # nuevo flag de selección
    station_id = Column(Integer, nullable=True, index=True)  # tarifa especial de PC
    min_charge = Column(Numeric(10, 2), default=0)  # carga mínima (Decimal)
    tolerance_minutes = Column(Integer, default=0)  # minutos gratis de la tarifa
    round_mode = Column(String(10), default="none") # none | up | down | nearest
    round_step = Column(Numeric(10, 2), default=0)  # fracción de redondeo (ej. 0.25)
    pricing_json = Column(Text)                     # refs (continuous) o rules+after_last
    schedule_json = Column(Text)                    # días/horas de vigencia
    client_tiers_json = Column(Text)                # niveles/clientes a los que aplica
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class TimePack(Base):
    """Prepaid time packages (e.g., 3 hours for $5000)."""

    __tablename__ = "time_packs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    group_id = Column(
        Integer, ForeignKey("station_groups.id", ondelete="CASCADE"), nullable=True
    )  # null=applies to all
    name = Column(String(100), nullable=False)
    description = Column(Text)
    minutes = Column(Integer, nullable=False)
    price = Column(Float, nullable=False)
    bonus_minutes = Column(Integer, default=0)
    bonus_balance = Column(Float, default=0.0)
    discount_percent = Column(Float, default=0.0)
    is_active = Column(Boolean, default=True)
    sort_order = Column(Integer, default=0)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class TimeBonus(Base):
    """Bonus rules (e.g., buy 2 hours, get 30 min free)."""

    __tablename__ = "time_bonuses"

    id = Column(Integer, primary_key=True, autoincrement=True)
    group_id = Column(
        Integer, ForeignKey("station_groups.id", ondelete="CASCADE"), nullable=True
    )
    name = Column(String(100), nullable=False)
    trigger_minutes = Column(Integer, nullable=False)  # min minutes to trigger
    bonus_minutes = Column(Integer, default=0)
    bonus_percent = Column(Float, default=0.0)  # % of time as bonus
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


# ═══════════════════════════════════════════════════════
#  STATION ACTIVITY LOG
# ═══════════════════════════════════════════════════════


class StationLog(Base):
    """Registro de actividad de una estación (encendido, sesiones, bloqueos, etc.)."""

    __tablename__ = "station_logs"

    id             = Column(Integer, primary_key=True, autoincrement=True)
    station_id     = Column(Integer, ForeignKey("stations.id", ondelete="CASCADE"), nullable=False, index=True)
    event_type     = Column(String(50),  nullable=False)   # session_start | session_end | lock | unlock | shutdown | reboot | wol | admin_start | free_start
    description    = Column(String(255), nullable=True)    # texto legible
    operator_name  = Column(String(100), nullable=True)    # quien disparó la acción
    client_name    = Column(String(100), nullable=True)    # usuario de la sesión (si aplica)
    timestamp      = Column(DateTime(timezone=True), server_default=func.now(), index=True)


# ═══════════════════════════════════════════════════════
#  LOCK SCREEN CONFIG MODELS
# ═══════════════════════════════════════════════════════


class LockScreenBackground(Base):
    """Background configuration for lock screen."""

    __tablename__ = "lock_screen_backgrounds"

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(100), nullable=False)
    file_path = Column(String(255), nullable=False)
    background_type = Column(String(20), default="image")  # image, gif, video
    # Scope: null = global, group_id = per group, station_id = per PC
    group_id = Column(
        Integer, ForeignKey("station_groups.id", ondelete="SET NULL"), nullable=True
    )
    station_id = Column(
        Integer, ForeignKey("stations.id", ondelete="SET NULL"), nullable=True
    )
    is_active = Column(Boolean, default=True)
    sort_order = Column(Integer, default=0)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class LockScreenPromo(Base):
    """Promotions shown on the lock screen."""

    __tablename__ = "lock_screen_promos"

    id = Column(Integer, primary_key=True, autoincrement=True)
    icon = Column(String(10), default="🎮")
    title = Column(String(100), nullable=False)
    description = Column(String(255))
    color = Column(String(7), default="#3b82f6")
    is_active = Column(Boolean, default=True)
    sort_order = Column(Integer, default=0)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class LockScreenSetting(Base):
    """General lock screen settings."""

    __tablename__ = "lock_screen_settings"

    id = Column(Integer, primary_key=True, autoincrement=True)
    key = Column(String(50), unique=True, nullable=False)
    value = Column(Text)
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


# ═══════════════════════════════════════════════════════
#  ACCESS CODES (vouchers / pre-paid codes)
# ═══════════════════════════════════════════════════════


class AccessCode(Base):
    """
    Códigos de acceso / bonificación / pago.
    Pueden contener tiempo (minutos), valor monetario, o ambos.
    Si tiene ambos, al canjear se elige sólo UNO.
    """

    __tablename__ = "access_codes"

    id = Column(Integer, primary_key=True, autoincrement=True)
    code = Column(String(20), unique=True, nullable=False, index=True)
    password = Column(String(20), nullable=True)
    prefix = Column(String(4), nullable=True)
    batch_id = Column(String(40), nullable=True, index=True)

    minutes = Column(Integer, default=0)
    value = Column(Float, default=0.0)
    redeemable_account = Column(Boolean, default=True)

    expires_before_use_at = Column(DateTime(timezone=True), nullable=True)
    consume_in_one_session = Column(Boolean, default=False)
    expires_after_use_minutes = Column(Integer, nullable=True)

    status = Column(String(20), default="active")  # active | in_use | used | expired | disabled
    redeemed_at = Column(DateTime(timezone=True), nullable=True)
    redeemed_by_client_id = Column(
        Integer, ForeignKey("clients.id", ondelete="SET NULL"), nullable=True
    )
    redeemed_as = Column(String(10), nullable=True)  # 'time' | 'money'
    remaining_minutes = Column(Integer, nullable=True)

    notes = Column(String(255), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class AccessCodeDesign(Base):
    """Diseños de impresión personalizados para códigos (canvas)."""

    __tablename__ = "access_code_designs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(100), nullable=False)
    layout_type = Column(String(20), default="visual")  # 'ticket' | 'visual'
    width_mm = Column(Float, default=80.0)
    height_mm = Column(Float, default=50.0)
    margin_color = Column(String(7), default="#ffffff")
    payload_json = Column(Text)  # JSON con elementos
    is_default = Column(Boolean, default=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


# ═══════════════════════════════════════════════════════
#  PRINT JOBS (historial de impresión reportado por el cliente)
# ═══════════════════════════════════════════════════════


class PrintJob(Base):
    """Trabajo de impresión que el cliente reporta al servidor.

    Reemplaza gradualmente el historial que el admin lee de la clave de
    configuración `print_history` (esa clave no se toca todavía).
    """

    __tablename__ = "print_jobs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    station_id = Column(Integer, nullable=True, index=True)
    station_name = Column(String(64), nullable=True)
    client_id = Column(Integer, nullable=True, index=True)
    client_name = Column(String(120), nullable=True)
    filename = Column(String(255), nullable=True)
    printer = Column(String(120), nullable=True)
    mode = Column(String(16), default="auto")          # color | bw | auto
    copies = Column(Integer, default=1)
    pages = Column(Integer, default=0)
    total = Column(Float, default=0.0)
    status = Column(String(24), default="pending")     # pending | printed | failed | cancelled
    approved_by = Column(String(120), nullable=True)
    origin = Column(String(16), default="file")        # file | queue
    error = Column(String(255), nullable=True)

class SupportMessage(Base):
    """Mensaje del chat de soporte entre un cliente y el mostrador."""

    __tablename__ = "support_messages"

    id = Column(Integer, primary_key=True, autoincrement=True)
    station_id = Column(Integer, ForeignKey("stations.id"), nullable=True, index=True)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=True)
    author = Column(String(16), nullable=False, default="client")  # client | staff
    author_name = Column(String(120), default="")
    body = Column(Text, nullable=False)
    read_by_staff = Column(Boolean, default=False)
    read_by_client = Column(Boolean, default=False)
    # Hilo del chat: "station:<id>" (cliente ↔ mostrador) o "pc:<a>-<b>" (PC a PC).
    thread_key = Column(String(48), index=True)
    attachment = Column(String(400), nullable=True)
    target_station_id = Column(Integer, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)

# ── Cuentas de juegos (bóveda de credenciales) ──────────────────────────────
class GameAccount(Base):
    """Una cuenta de tienda/juego con N licencias simultáneas."""

    __tablename__ = "game_accounts"

    id = Column(Integer, primary_key=True, autoincrement=True)
    platform = Column(String(40), nullable=False, default="steam")
    game_title = Column(String(160), nullable=True)
    username = Column(String(160), nullable=False)
    password_enc = Column(Text, nullable=True)
    email = Column(String(200), nullable=True)
    notes = Column(Text, nullable=True)
    slots = Column(Integer, nullable=False, default=1)      # licencias simultáneas
    active = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class GameAccountAssignment(Base):
    """Uso activo (o histórico) de una cuenta por una estación."""

    __tablename__ = "game_account_assignments"

    id = Column(Integer, primary_key=True, autoincrement=True)
    account_id = Column(Integer, ForeignKey("game_accounts.id"), nullable=False)
    station_id = Column(Integer, ForeignKey("stations.id"), nullable=True)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=True)
    started_at = Column(DateTime(timezone=True), server_default=func.now())
    ended_at = Column(DateTime(timezone=True), nullable=True)
    closed_reason = Column(String(40), nullable=True)



class RewardRedemption(Base):
    """Canje de un premio con puntos (pendiente de entrega en el local)."""

    __tablename__ = "reward_redemptions"

    id = Column(Integer, primary_key=True, autoincrement=True)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=False, index=True)
    reward_id = Column(Integer, ForeignKey("rewards.id"), nullable=False, index=True)
    points_spent = Column(Integer, default=0)
    status = Column(String(16), default="pending")  # pending | delivered | cancelled
    code = Column(String(24), unique=True)
    operator_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    delivered_at = Column(DateTime(timezone=True), nullable=True)
