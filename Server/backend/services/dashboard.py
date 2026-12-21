from sqlalchemy import select, func, and_, cast, Integer
from sqlalchemy.ext.asyncio import AsyncSession
from datetime import datetime, timedelta, date, timezone
import json
from backend.models.models import (
    Station,
    Session,
    Client,
    Transaction,
    Promotion,
    User,
    StationGroup,
    StationGroupAssignment,
    TierConfig,
    SystemConfig,
)
from shared.constants import StationStatus, SessionStatus, StationType, MembershipTier
from shared.schemas import DashboardMetrics
from backend.services.billing import (
    as_utc,
    elapsed_seconds as billing_elapsed_seconds,
    normalize_billing_engine,
    normalize_matrix_cells,
    normalize_matrix_prices,
    normalize_round_mode,
    normalize_rules,
    total_for_elapsed,
)

_PUBLIC_CLIENT_NAMES = {"PUBLICO", "GENERAL", "PUBLICO_GENERAL", "__PUBLIC__"}


def _ensure_utc(value: datetime | None) -> datetime | None:
    return as_utc(value)


def _derive_session_mode(
    client_name: str = "",
    client_role: str | None = None,
    rate_per_hour: float = 0.0,
) -> str:
    role_name = str(client_role or "").strip().lower()
    if role_name in {"admin", "cashier"}:
        return "staff"
    if str(client_name or "").strip().upper() in _PUBLIC_CLIENT_NAMES:
        return "free" if float(rate_per_hour or 0.0) <= 0.0 else "public"
    return "member"


def build_live_session_snapshot(
    session: Session,
    *,
    station_name: str = "",
    client_name: str = "",
    client_full_name: str = "",
    client_avatar_path: str | None = None,
    client_tier: str = "bronze",
    client_balance: float = 0.0,
    client_points: int = 0,
    client_email: str | None = None,
    client_role: str | None = None,
    tier_label: str | None = None,
) -> dict:
    started_at = _ensure_utc(session.started_at)
    paused_at = _ensure_utc(getattr(session, "paused_at", None))
    elapsed_seconds = billing_elapsed_seconds(session)
    rate_per_hour = float(session.rate_per_hour or 0.0)
    tolerance_minutes = max(0, int(getattr(session, "tolerance_minutes", 0) or 0))
    billing_block_minutes = max(0, int(getattr(session, "billing_block_minutes", 0) or 0))
    block_price = (
        round(rate_per_hour * (billing_block_minutes / 60.0), 2)
        if billing_block_minutes > 0 and rate_per_hour > 0
        else 0.0
    )
    billing_engine = normalize_billing_engine(getattr(session, "billing_engine", "hourly"))
    pricing_engine = str(getattr(session, "pricing_engine", "") or "").strip().lower()
    if pricing_engine not in {"continuous", "rules", "hourly"}:
        pricing_engine = "hourly"
    if pricing_engine in {"continuous", "rules"}:
        # El panel usa billing_engine como motor activo de la sesión.
        billing_engine = pricing_engine
    billing_rules = normalize_rules(getattr(session, "billing_rules_json", None)) if billing_engine == "rules" else []
    tariff_id = getattr(session, "tariff_id", None)
    pricing_json = getattr(session, "pricing_json", None) or ""
    min_charge = float(getattr(session, "min_charge", 0) or 0)
    round_mode = normalize_round_mode(getattr(session, "round_mode", "none"))
    round_step = float(getattr(session, "round_step", 0) or 0)
    billing_cycle_minutes = max(0, int(getattr(session, "billing_cycle_minutes", 0) or 0))
    billing_minimum_charge = float(getattr(session, "billing_minimum_charge", 0.0) or 0.0)
    billing_matrix_prices = normalize_matrix_prices(getattr(session, "billing_matrix_prices", None))
    billing_matrix_cells = normalize_matrix_cells(
        getattr(session, "billing_matrix_cells", None), len(billing_matrix_prices)
    )
    billing_round_mode = normalize_round_mode(getattr(session, "billing_round_mode", "none"))
    billing_round_cents = max(0, int(getattr(session, "billing_round_cents", 0) or 0))
    billing_no_charge_until_minutes = max(
        0, int(getattr(session, "billing_no_charge_until_minutes", 0) or 0)
    )
    total_cost = total_for_elapsed(session, elapsed_seconds)

    session_mode = _derive_session_mode(
        client_name=client_name,
        client_role=client_role,
        rate_per_hour=rate_per_hour,
    )
    # Live dashboards and charge dialogs must never display an amount for a
    # complimentary or staff session, even if legacy data has a stale rate.
    if session_mode in {"free", "staff"}:
        total_cost = 0.0

    return {
        "session_id": session.id,
        "station_id": session.station_id,
        "client_id": session.client_id,
        "station_name": station_name,
        "client_name": client_name,
        "client_full_name": client_full_name,
        "client_avatar_path": client_avatar_path,
        "client_tier": client_tier or "bronze",
        "client_tier_label": tier_label or (client_tier or "bronze").capitalize(),
        "client_balance": float(client_balance or 0.0),
        "client_points": int(client_points or 0),
        "client_email": client_email,
        "client_role": client_role,
        "free": session_mode in {"free", "staff"},
        "session_mode": session_mode,
        "status": session.status.value if session.status else "active",
        "started_at": started_at.isoformat() if started_at else None,
        "paused_at": paused_at.isoformat() if paused_at else None,
        "elapsed_seconds": elapsed_seconds,
        "total_seconds": elapsed_seconds,
        "display_total_seconds": elapsed_seconds,
        "total_cost": total_cost,
        "display_total_cost": total_cost,
        "rate_per_hour": rate_per_hour,
        "minutes_limit": int(session.minutes_limit or 0),
        "money_limit": float(session.money_limit or 0.0),
        "billing_mode": getattr(session, "billing_mode", "hourly") or "hourly",
        "flat_rate_amount": float(getattr(session, "flat_rate_amount", 0.0) or 0.0),
        "minimum_minutes": int(getattr(session, "minimum_minutes", 0) or 0),
        "round_to_minutes": int(getattr(session, "round_to_minutes", 1) or 1),
        "minimum_charge": float(getattr(session, "minimum_charge", 0.0) or 0.0),
        "tolerance_minutes": tolerance_minutes,
        "billing_block_minutes": billing_block_minutes,
        "block_price": block_price,
        "billing_engine": billing_engine,
        "billing_rules": billing_rules,
        "billing_cycle_minutes": billing_cycle_minutes,
        "billing_minimum_charge": billing_minimum_charge,
        "billing_matrix_prices": billing_matrix_prices,
        "billing_matrix_cells": billing_matrix_cells,
        "billing_round_mode": billing_round_mode,
        "billing_round_cents": billing_round_cents,
        "billing_no_charge_until_minutes": billing_no_charge_until_minutes,
        # Snapshot del motor de tarifas profesional
        "tariff_id": tariff_id,
        "pricing_engine": pricing_engine,
        "pricing_json": pricing_json,
        "min_charge": min_charge,
        "round_mode": round_mode,
        "round_step": round_step,
    }


async def _get_tier_label_map(db: AsyncSession) -> dict[str, str]:
    rows = (await db.execute(select(TierConfig.tier, TierConfig.label))).all()
    return {
        str(tier): str(label or "").strip()
        for tier, label in rows
        if tier is not None
    }


async def get_dashboard_metrics(db: AsyncSession) -> DashboardMetrics:
    total_q = await db.execute(select(func.count(Station.id)))
    total = total_q.scalar() or 0

    in_use_q = await db.execute(
        select(func.count(Station.id)).where(Station.status == StationStatus.IN_USE)
    )
    in_use = in_use_q.scalar() or 0

    available_q = await db.execute(
        select(func.count(Station.id)).where(Station.status == StationStatus.AVAILABLE)
    )
    available = available_q.scalar() or 0

    offline_q = await db.execute(
        select(func.count(Station.id)).where(Station.status == StationStatus.OFFLINE)
    )
    offline = offline_q.scalar() or 0

    today_start = datetime.combine(date.today(), datetime.min.time())
    revenue_q = await db.execute(
        select(func.coalesce(func.sum(Transaction.amount), 0.0)).where(
            Transaction.created_at >= today_start
        )
    )
    today_revenue = revenue_q.scalar() or 0.0

    sessions_q = await db.execute(
        select(func.count(Session.id)).where(Session.started_at >= today_start)
    )
    today_sessions = sessions_q.scalar() or 0

    active_q = await db.execute(
        select(func.count(func.distinct(Session.client_id))).where(
            Session.status == SessionStatus.ACTIVE
        )
    )
    active_clients = active_q.scalar() or 0

    avg_q = await db.execute(
        select(func.coalesce(func.avg(Session.total_seconds), 0.0)).where(
            Session.started_at >= today_start
        )
    )
    avg_sec = avg_q.scalar() or 0.0
    avg_minutes = round(float(avg_sec) / 60, 1)

    return DashboardMetrics(
        total_stations=total,
        stations_in_use=in_use,
        stations_available=available,
        stations_offline=offline,
        today_revenue=today_revenue,
        today_sessions=today_sessions,
        active_clients=active_clients,
        avg_session_minutes=avg_minutes,
    )


async def get_active_sessions(db: AsyncSession, include_pending: bool = False):
    statuses = [SessionStatus.ACTIVE, SessionStatus.PAUSED]
    if include_pending:
        statuses.append(SessionStatus.PENDING_PAYMENT)

    tier_labels = await _get_tier_label_map(db)
    q = await db.execute(
        select(
            Session,
            Station.name,
            Client.username,
            Client.full_name,
            Client.avatar_path,
            Client.tier,
            Client.balance,
            Client.points,
            Client.email,
            User.role,
        )
        .join(Station, Session.station_id == Station.id)
        .outerjoin(Client, Session.client_id == Client.id)
        .outerjoin(User, Client.user_id == User.id)
        .where(Session.status.in_(statuses))
        .order_by(Session.started_at.desc())
    )
    results = []
    for (
        session,
        station_name,
        client_name,
        client_full_name,
        client_avatar_path,
        client_tier,
        client_balance,
        client_points,
        client_email,
        client_role,
    ) in q.all():
        tier_value = client_tier.value if client_tier else "bronze"
        snapshot = build_live_session_snapshot(
            session,
            station_name=station_name or "",
            client_name=client_name or "",
            client_full_name=client_full_name or "",
            client_avatar_path=client_avatar_path,
            client_tier=tier_value,
            client_balance=float(client_balance or 0.0),
            client_points=int(client_points or 0),
            client_email=client_email,
            client_role=client_role.value if client_role else None,
            tier_label=tier_labels.get(str(tier_value)) or str(tier_value).capitalize(),
        )

        # Resolve public avatar if client is public and has no avatar set
        if str(client_name or "").strip().upper() in _PUBLIC_CLIENT_NAMES and not client_avatar_path:
            snapshot["client_avatar_path"] = await _resolve_public_avatar(
                db, session_id=session.id, station_id=session.station_id
            )

        print(
            "[dashboard:active_session] "
            f"session_id={snapshot.get('session_id')} "
            f"station={snapshot.get('station_name')} "
            f"client={snapshot.get('client_name')} "
            f"role={snapshot.get('client_role') or '-'} "
            f"rate={snapshot.get('rate_per_hour', 0.0):.2f} "
            f"elapsed={snapshot.get('elapsed_seconds', 0)} "
            f"total={snapshot.get('display_total_cost', 0.0):.2f} "
            f"balance={snapshot.get('client_balance', 0.0):.2f} "
            f"points={snapshot.get('client_points', 0)}"
        )
        results.append(snapshot)
    return results


async def _resolve_public_avatar(db: AsyncSession, session_id: int, station_id: int) -> str | None:
    """Pick an avatar URL for a public session based on the configured mode."""
    q = await db.execute(
        select(SystemConfig).where(
            SystemConfig.key.in_(["public_avatar_mode", "public_avatar_per_station"])
        )
    )
    cfg = {row.key: row.value for row in q.scalars().all()}
    mode = cfg.get("public_avatar_mode") or "none"

    if mode == "none":
        return None

    if mode == "per_station":
        try:
            mapping = json.loads(cfg.get("public_avatar_per_station") or "{}")
        except Exception:
            mapping = {}
        return mapping.get(str(station_id)) or None

    if mode == "random":
        # Fetch the pool dynamically from the filesystem (no extra DB round-trip)
        import os
        from pathlib import Path as _Path
        _home = os.environ.get("RANCHGEEK_HOME")
        _base = _Path(_home).expanduser().resolve() if _home else _Path(__file__).resolve().parent.parent.parent
        pool_dir = _base / "static" / "avatars" / "public"
        exts = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
        pool = sorted(str(f.name) for f in pool_dir.iterdir() if f.is_file() and f.suffix.lower() in exts)
        if not pool:
            return None
        # Deterministic per session so it doesn't change on every poll
        idx = session_id % len(pool)
        return f"/avatars/public/{pool[idx]}"

    return None


async def get_revenue_report(db: AsyncSession, start_date: date, end_date: date):
    start_dt = datetime.combine(start_date, datetime.min.time())
    end_dt = datetime.combine(end_date, datetime.max.time())

    q = await db.execute(
        select(
            func.date(Transaction.created_at).label("date"),
            func.sum(Transaction.amount).label("revenue"),
            func.count(Transaction.id).label("transactions"),
        )
        .where(
            and_(Transaction.created_at >= start_dt, Transaction.created_at <= end_dt)
        )
        .group_by(func.date(Transaction.created_at))
        .order_by(func.date(Transaction.created_at))
    )
    return [
        {
            "date": str(row.date),
            "revenue": row.revenue,
            "transactions": row.transactions,
        }
        for row in q.all()
    ]


async def get_revenue_by_station_type(
    db: AsyncSession, start_date: date, end_date: date
) -> list[dict]:
    """Revenue breakdown grouped by station type."""
    start_dt = datetime.combine(start_date, datetime.min.time())
    end_dt = datetime.combine(end_date, datetime.max.time())

    q = await db.execute(
        select(
            Station.station_type,
            func.coalesce(func.sum(Session.total_cost), 0.0).label("revenue"),
            func.count(Session.id).label("sessions"),
            func.coalesce(func.avg(Session.total_seconds), 0.0).label("avg_seconds"),
        )
        .join(Session, Session.station_id == Station.id)
        .where(
            and_(
                Session.started_at >= start_dt,
                Session.started_at <= end_dt,
                Session.status == SessionStatus.COMPLETED,
            )
        )
        .group_by(Station.station_type)
        .order_by(func.sum(Session.total_cost).desc())
    )
    return [
        {
            "station_type": row.station_type.value if row.station_type else "unknown",
            "revenue": round(float(row.revenue), 2),
            "sessions": row.sessions,
            "avg_minutes": round(float(row.avg_seconds) / 60, 1),
        }
        for row in q.all()
    ]


async def get_revenue_by_client_tier(
    db: AsyncSession, start_date: date, end_date: date
) -> list[dict]:
    """Revenue breakdown grouped by client membership tier."""
    start_dt = datetime.combine(start_date, datetime.min.time())
    end_dt = datetime.combine(end_date, datetime.max.time())

    q = await db.execute(
        select(
            Client.tier,
            func.coalesce(func.sum(Session.total_cost), 0.0).label("revenue"),
            func.count(Session.id).label("sessions"),
            func.count(func.distinct(Session.client_id)).label("unique_clients"),
        )
        .join(Session, Session.client_id == Client.id)
        .where(
            and_(
                Session.started_at >= start_dt,
                Session.started_at <= end_dt,
                Session.status == SessionStatus.COMPLETED,
            )
        )
        .group_by(Client.tier)
        .order_by(func.sum(Session.total_cost).desc())
    )
    return [
        {
            "tier": row.tier.value if row.tier else "unknown",
            "revenue": round(float(row.revenue), 2),
            "sessions": row.sessions,
            "unique_clients": row.unique_clients,
        }
        for row in q.all()
    ]


async def get_hourly_usage(db: AsyncSession, target_date: date) -> list[dict]:
    """Sessions started per hour for a given day (useful for peak-hour analysis)."""
    start_dt = datetime.combine(target_date, datetime.min.time())
    end_dt = datetime.combine(target_date, datetime.max.time())

    q = await db.execute(
        select(
            func.strftime("%H", Session.started_at).label("hour"),
            func.count(Session.id).label("sessions"),
            func.coalesce(func.sum(Session.total_cost), 0.0).label("revenue"),
        )
        .where(
            and_(Session.started_at >= start_dt, Session.started_at <= end_dt)
        )
        .group_by(func.strftime("%H", Session.started_at))
        .order_by(func.strftime("%H", Session.started_at))
    )
    rows = {int(row.hour): {"sessions": row.sessions, "revenue": round(float(row.revenue), 2)} for row in q.all()}

    return [
        {
            "hour": h,
            "sessions": rows.get(h, {}).get("sessions", 0),
            "revenue": rows.get(h, {}).get("revenue", 0.0),
        }
        for h in range(24)
    ]


async def get_top_clients(
    db: AsyncSession, start_date: date, end_date: date, limit: int = 10
) -> list[dict]:
    """Top clients by revenue in the given period."""
    start_dt = datetime.combine(start_date, datetime.min.time())
    end_dt = datetime.combine(end_date, datetime.max.time())

    q = await db.execute(
        select(
            Client.id,
            Client.username,
            Client.full_name,
            Client.tier,
            func.coalesce(func.sum(Session.total_cost), 0.0).label("period_spent"),
            func.count(Session.id).label("sessions"),
            func.coalesce(func.sum(Session.total_seconds), 0).label("total_seconds"),
        )
        .join(Session, Session.client_id == Client.id)
        .where(
            and_(
                Session.started_at >= start_dt,
                Session.started_at <= end_dt,
                Session.status == SessionStatus.COMPLETED,
            )
        )
        .group_by(Client.id, Client.username, Client.full_name, Client.tier)
        .order_by(func.sum(Session.total_cost).desc())
        .limit(limit)
    )
    return [
        {
            "client_id": row.id,
            "username": row.username,
            "full_name": row.full_name,
            "tier": row.tier.value if row.tier else "unknown",
            "period_spent": round(float(row.period_spent), 2),
            "sessions": row.sessions,
            "total_hours": round(float(row.total_seconds or 0) / 3600, 2),
        }
        for row in q.all()
    ]


async def get_station_usage(
    db: AsyncSession, start_date: date, end_date: date
) -> list[dict]:
    """Per-station usage statistics for the given period."""
    start_dt = datetime.combine(start_date, datetime.min.time())
    end_dt = datetime.combine(end_date, datetime.max.time())

    q = await db.execute(
        select(
            Station.id,
            Station.name,
            Station.station_type,
            func.count(Session.id).label("sessions"),
            func.coalesce(func.sum(Session.total_cost), 0.0).label("revenue"),
            func.coalesce(func.sum(Session.total_seconds), 0).label("total_seconds"),
        )
        .outerjoin(
            Session,
            and_(
                Session.station_id == Station.id,
                Session.started_at >= start_dt,
                Session.started_at <= end_dt,
                Session.status == SessionStatus.COMPLETED,
            ),
        )
        .group_by(Station.id, Station.name, Station.station_type)
        .order_by(func.sum(Session.total_cost).desc())
    )
    return [
        {
            "station_id": row.id,
            "station_name": row.name,
            "station_type": row.station_type.value if row.station_type else "unknown",
            "sessions": row.sessions,
            "revenue": round(float(row.revenue), 2),
            "total_hours": round(float(row.total_seconds or 0) / 3600, 2),
        }
        for row in q.all()
    ]


async def get_period_summary(
    db: AsyncSession, start_date: date, end_date: date
) -> dict:
    """High-level summary for a date range (for reports export)."""
    start_dt = datetime.combine(start_date, datetime.min.time())
    end_dt = datetime.combine(end_date, datetime.max.time())

    revenue_q = await db.execute(
        select(func.coalesce(func.sum(Transaction.amount), 0.0)).where(
            and_(Transaction.created_at >= start_dt, Transaction.created_at <= end_dt)
        )
    )
    total_revenue = float(revenue_q.scalar() or 0.0)

    sessions_q = await db.execute(
        select(
            func.count(Session.id),
            func.coalesce(func.avg(Session.total_seconds), 0.0),
            func.coalesce(func.sum(Session.total_seconds), 0),
        ).where(
            and_(
                Session.started_at >= start_dt,
                Session.started_at <= end_dt,
                Session.status == SessionStatus.COMPLETED,
            )
        )
    )
    row = sessions_q.one()
    total_sessions = row[0] or 0
    avg_seconds = float(row[1] or 0.0)
    total_seconds = int(row[2] or 0)

    clients_q = await db.execute(
        select(func.count(func.distinct(Session.client_id))).where(
            and_(Session.started_at >= start_dt, Session.started_at <= end_dt)
        )
    )
    unique_clients = clients_q.scalar() or 0

    days = max(1, (end_date - start_date).days + 1)

    return {
        "start_date": start_date.isoformat(),
        "end_date": end_date.isoformat(),
        "days": days,
        "total_revenue": round(total_revenue, 2),
        "avg_daily_revenue": round(total_revenue / days, 2),
        "total_sessions": total_sessions,
        "avg_daily_sessions": round(total_sessions / days, 1),
        "avg_session_minutes": round(avg_seconds / 60, 1),
        "total_hours_sold": round(total_seconds / 3600, 2),
        "unique_clients": unique_clients,
    }


async def get_member_sessions_report(
    db: AsyncSession, start_date: date, end_date: date, client_id: int = None
) -> list[dict]:
    """Sessions per member in a date range. Pass client_id to filter to one member."""
    start_dt = datetime.combine(start_date, datetime.min.time())
    end_dt = datetime.combine(end_date, datetime.max.time())

    conditions = [
        Session.started_at >= start_dt,
        Session.started_at <= end_dt,
    ]
    if client_id:
        conditions.append(Session.client_id == client_id)

    q = await db.execute(
        select(
            Session,
            Client.username,
            Client.full_name,
            Client.tier,
            Station.name.label("station_name"),
        )
        .join(Client, Session.client_id == Client.id, isouter=True)
        .join(Station, Session.station_id == Station.id, isouter=True)
        .where(and_(*conditions))
        .order_by(Session.started_at.desc())
    )
    rows = []
    for session, username, full_name, tier, station_name in q.all():
        rows.append({
            "id": session.id,
            "client_id": session.client_id,
            "username": username or f"ID:{session.client_id}",
            "full_name": full_name or "",
            "tier": tier.value if tier else "bronze",
            "station_name": station_name or f"PC {session.station_id}",
            "started_at": session.started_at.isoformat() if session.started_at else None,
            "ended_at": session.ended_at.isoformat() if session.ended_at else None,
            "total_seconds": session.total_seconds or 0,
            "total_cost": round(float(session.total_cost or 0), 2),
            "status": session.status.value if session.status else "completed",
        })
    return rows


async def get_revenue_by_group(
    db: AsyncSession, start_date: date, end_date: date
) -> list[dict]:
    """Revenue breakdown grouped by station group (tariff area)."""
    start_dt = datetime.combine(start_date, datetime.min.time())
    end_dt = datetime.combine(end_date, datetime.max.time())

    q = await db.execute(
        select(
            StationGroup.id,
            StationGroup.name,
            StationGroup.color,
            func.coalesce(func.sum(Session.total_cost), 0.0).label("revenue"),
            func.count(Session.id).label("sessions"),
            func.count(func.distinct(Session.station_id)).label("stations"),
            func.coalesce(func.avg(Session.total_seconds), 0.0).label("avg_seconds"),
        )
        .join(StationGroupAssignment, StationGroupAssignment.group_id == StationGroup.id)
        .join(Station, Station.id == StationGroupAssignment.station_id)
        .outerjoin(
            Session,
            and_(
                Session.station_id == Station.id,
                Session.started_at >= start_dt,
                Session.started_at <= end_dt,
                Session.status == SessionStatus.COMPLETED,
            ),
        )
        .group_by(StationGroup.id, StationGroup.name, StationGroup.color)
        .order_by(func.sum(Session.total_cost).desc())
    )
    return [
        {
            "group_id": row.id,
            "group_name": row.name,
            "group_color": row.color,
            "revenue": round(float(row.revenue), 2),
            "sessions": row.sessions,
            "stations": row.stations,
            "avg_minutes": round(float(row.avg_seconds) / 60, 1),
        }
        for row in q.all()
    ]


async def get_transactions_report(
    db: AsyncSession, start_date: date, end_date: date
) -> list[dict]:
    """All transactions (cafetería / balance movements) in a date range."""
    from backend.models.models import User as UserModel
    start_dt = datetime.combine(start_date, datetime.min.time())
    end_dt = datetime.combine(end_date, datetime.max.time())

    q = await db.execute(
        select(
            Transaction,
            Client.username.label("client_username"),
            Client.full_name.label("client_fullname"),
            UserModel.username.label("operator_username"),
        )
        .join(Client, Transaction.client_id == Client.id, isouter=True)
        .join(UserModel, Transaction.operator_id == UserModel.id, isouter=True)
        .where(
            and_(
                Transaction.created_at >= start_dt,
                Transaction.created_at <= end_dt,
            )
        )
        .order_by(Transaction.created_at.desc())
    )
    rows = []
    for tx, client_username, client_fullname, operator_username in q.all():
        rows.append({
            "id": tx.id,
            "client_id": tx.client_id,
            "client_username": client_username or ("---" if tx.client_id is None else f"ID:{tx.client_id}"),
            "client_fullname": client_fullname or "",
            "session_id": tx.session_id,
            "amount": round(float(tx.amount or 0), 2),
            "payment_method": tx.payment_method.value if tx.payment_method else "cash",
            "description": tx.description or "",
            "operator": operator_username or "---",
            "created_at": tx.created_at.isoformat() if tx.created_at else None,
        })
    return rows
