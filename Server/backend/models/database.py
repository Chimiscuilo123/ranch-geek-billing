import logging
import os
from pathlib import Path

from sqlalchemy import inspect, text
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession, async_sessionmaker
from sqlalchemy.orm import DeclarativeBase
from config import get_settings

settings = get_settings()
logger = logging.getLogger(__name__)

# Use SQLite by default for local development, change to True for PostgreSQL
USE_POSTGRES = False


def _app_root() -> Path:
    """Raíz de datos: RANCHGEEK_HOME (modo congelado) o Server/."""
    env_home = os.environ.get("RANCHGEEK_HOME")
    if env_home:
        return Path(env_home).expanduser().resolve()
    return Path(__file__).resolve().parent.parent.parent


_DB_PATH = _app_root() / "cybercafe.db"
try:
    _DB_PATH.parent.mkdir(parents=True, exist_ok=True)
except OSError:
    pass

if USE_POSTGRES:
    engine = create_async_engine(
        settings.DATABASE_URL, echo=False, pool_size=20, max_overflow=10
    )
else:
    engine = create_async_engine(f"sqlite+aiosqlite:///{_DB_PATH}", echo=False)

async_session = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


async def get_db():
    async with async_session() as session:
        try:
            yield session
        finally:
            await session.close()


async def init_db():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)


# Columnas de cobro que se agregan a bases ya existentes (idempotente).
_SESSION_BILLING_COLUMNS = (
    ("tolerance_minutes", "INTEGER DEFAULT 0"),
    ("billing_block_minutes", "INTEGER DEFAULT 0"),
    ("billing_engine", "VARCHAR(20) DEFAULT 'hourly'"),
    ("billing_rules_json", "TEXT"),
    ("billing_cycle_minutes", "INTEGER DEFAULT 0"),
    ("billing_minimum_charge", "FLOAT DEFAULT 0"),
    ("billing_matrix_prices", "TEXT"),
    ("billing_matrix_cells", "TEXT"),
    ("charged_amount", "FLOAT DEFAULT 0"),
    ("billing_round_mode", "VARCHAR(10) DEFAULT 'none'"),
    ("billing_round_cents", "INTEGER DEFAULT 0"),
    ("billing_no_charge_until_minutes", "INTEGER DEFAULT 0"),
    # Snapshot del motor de tarifas profesional
    ("tariff_id", "INTEGER"),
    ("pricing_engine", "VARCHAR(20)"),
    ("pricing_json", "TEXT"),
    ("min_charge", "NUMERIC(10,2) DEFAULT 0"),
    ("round_mode", "VARCHAR(10) DEFAULT 'none'"),
    ("round_step", "NUMERIC(10,2) DEFAULT 0"),
)

# Columnas nuevas de la entidad tarifa (motor continuo / reglas).
_TARIFF_PRICING_COLUMNS = (
    ("engine", "VARCHAR(20) DEFAULT 'hourly'"),
    ("active", "BOOLEAN DEFAULT 1"),
    ("station_id", "INTEGER"),
    ("min_charge", "NUMERIC(10,2) DEFAULT 0"),
    ("tolerance_minutes", "INTEGER DEFAULT 0"),
    ("round_mode", "VARCHAR(10) DEFAULT 'none'"),
    ("round_step", "NUMERIC(10,2) DEFAULT 0"),
    ("pricing_json", "TEXT"),
    ("schedule_json", "TEXT"),
    ("client_tiers_json", "TEXT"),
    ("updated_at", "DATETIME"),
)

# Fuente única de verdad de la asignación estación → grupo.
_STATION_GROUP_COLUMNS = (
    ("group_id", "INTEGER"),
)

# Datos de arqueo y caja/máquina del corte. Las columnas de montos son nuevas;
# operator_id ya existía, pero el corte ahora se puede consultar por usuario.
_CASH_CLOSE_COLUMNS = (
    ("register_name", "VARCHAR(120)"),
    ("opening_cash", "NUMERIC(10,2) DEFAULT 0"),
    ("counted_cash", "NUMERIC(10,2)"),
    ("difference", "NUMERIC(10,2)"),
)


_SUPPORT_CHAT_COLUMNS = (
    ("thread_key", "VARCHAR(48)"),
    ("target_station_id", "INTEGER"),
    ("attachment", "VARCHAR(400)"),
)


async def ensure_support_chat_columns(bind_engine=None) -> list[str]:
    """Agrega las columnas del chat de soporte/pc-a-pc si faltan (idempotente)."""
    target = bind_engine or engine
    async with target.begin() as conn:
        return await _ensure_columns(conn, "support_messages", _SUPPORT_CHAT_COLUMNS)

async def _ensure_columns(conn, table: str, columns) -> list[str]:
    existing = await conn.run_sync(
        lambda sync_conn: {
            column["name"] for column in inspect(sync_conn).get_columns(table)
        }
    )
    added: list[str] = []
    for column, ddl in columns:
        if column in existing:
            continue
        await conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}"))
        added.append(column)
    return added


async def ensure_session_billing_columns(bind_engine=None) -> list[str]:
    """Migración automática e idempotente de columnas de cobro/tarifas.

    - `sessions`: tolerancia/bloques/reglas/matriz (inertes) + snapshot del motor
      profesional (`tariff_id`, `pricing_engine`, `pricing_json`, `min_charge`,
      `round_mode`, `round_step`).
    - `tariffs`: `engine`, `active`, `station_id`, `min_charge`,
      `tolerance_minutes`, `round_mode`, `round_step`, `pricing_json`,
      `schedule_json`, `client_tiers_json`, `updated_at`.

    Se ejecuta al arrancar la app; la segunda ejecución no hace ALTER.
    Acepta un engine alternativo para poder probarla contra una base aislada.
    """
    target = bind_engine or engine
    session_added: list[str] = []
    tariff_added: list[str] = []
    station_added: list[str] = []
    cash_added: list[str] = []
    async with target.begin() as conn:
        session_added = await _ensure_columns(conn, "sessions", _SESSION_BILLING_COLUMNS)
        tariff_added = await _ensure_columns(conn, "tariffs", _TARIFF_PRICING_COLUMNS)
        station_added = await _ensure_columns(conn, "stations", _STATION_GROUP_COLUMNS)
        cash_added = await _ensure_columns(conn, "cash_closes", _CASH_CLOSE_COLUMNS)
        if "active" in tariff_added:
            # Las tarifas viejas mantienen su estado de activación previo.
            await conn.execute(text("UPDATE tariffs SET active = COALESCE(is_active, 1)"))
        # Estaciones sin tarifa propia heredan la tarifa global.
        await conn.execute(text(
            "UPDATE stations SET rate_per_hour = CAST(("
            "SELECT value FROM system_config WHERE key = 'default_rate_per_hour'"
            ") AS REAL) WHERE (rate_per_hour IS NULL OR rate_per_hour <= 0) "
            "AND EXISTS (SELECT 1 FROM system_config WHERE key = 'default_rate_per_hour')"
        ))
        # Migra la asignación legacy (station_group_assignments) a Station.group_id.
        tables = await conn.run_sync(lambda sync_conn: set(inspect(sync_conn).get_table_names()))
        if "station_group_assignments" in tables:
            await conn.execute(
                text(
                    "UPDATE stations SET group_id = ("
                    "SELECT a.group_id FROM station_group_assignments a "
                    "WHERE a.station_id = stations.id"
                    ") WHERE group_id IS NULL"
                )
            )
        # Tabla nueva de cajas/POS (multi-caja).
        from backend.models.models import CashRegister

        await conn.run_sync(
            lambda sync_conn: CashRegister.__table__.create(sync_conn, checkfirst=True)
        )
    if station_added:
        logger.info(
            "Migración automática stations: columnas agregadas %s", ", ".join(station_added)
        )
    if session_added:
        logger.info(
            "Migración automática sessions: columnas agregadas %s", ", ".join(session_added)
        )
    if tariff_added:
        logger.info(
            "Migración automática tariffs: columnas agregadas %s", ", ".join(tariff_added)
        )
    if cash_added:
        logger.info(
            "Migración automática cash_closes: columnas agregadas %s", ", ".join(cash_added)
        )
    return session_added + tariff_added + station_added + cash_added

_HW_DETAIL_COLUMNS = (
    ("details_json", "TEXT"),
)


async def ensure_hardware_reading_columns(bind_engine=None) -> list[str]:
    """Agrega la columna details_json a hardware_readings en bases existentes."""
    target = bind_engine or engine
    async with target.begin() as conn:
        return await _ensure_columns(conn, "hardware_readings", _HW_DETAIL_COLUMNS)
