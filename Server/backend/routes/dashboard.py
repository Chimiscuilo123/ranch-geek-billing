from fastapi import APIRouter, Depends, Header
from pydantic import BaseModel
from typing import Optional
from sqlalchemy.ext.asyncio import AsyncSession
from backend.models.database import get_db
from backend.services.dashboard import (
    get_dashboard_metrics,
    get_active_sessions,
    get_revenue_report,
    get_revenue_by_station_type,
    get_revenue_by_client_tier,
    get_revenue_by_group,
    get_hourly_usage,
    get_top_clients,
    get_station_usage,
    get_period_summary,
    get_member_sessions_report,
    get_transactions_report,
)
from backend.services.crud import SessionService, PromotionService
from shared.schemas import DashboardMetrics
from datetime import date

router = APIRouter(prefix="/dashboard", tags=["Dashboard"])


@router.get("/metrics", response_model=DashboardMetrics)
async def metrics(db: AsyncSession = Depends(get_db)):
    return await get_dashboard_metrics(db)


@router.get("/active-sessions")
async def active_sessions(
    include_pending: bool = False, db: AsyncSession = Depends(get_db)
):
    return await get_active_sessions(db, include_pending=include_pending)


@router.get("/session-history")
async def session_history(
    limit: int = 50, offset: int = 0, db: AsyncSession = Depends(get_db)
):
    svc = SessionService(db)
    sessions = await svc.get_history(limit, offset)
    result = []
    for s in sessions:
        result.append(
            {
                "id": s.id,
                "station_id": s.station_id,
                "client_id": s.client_id,
                "status": s.status.value,
                "started_at": s.started_at.isoformat() if s.started_at else None,
                "ended_at": s.ended_at.isoformat() if s.ended_at else None,
                "total_seconds": s.total_seconds,
                "total_cost": s.total_cost,
            }
        )
    return result


@router.get("/revenue-report")
async def revenue_report(start: date, end: date, db: AsyncSession = Depends(get_db)):
    return await get_revenue_report(db, start, end)


# ─── Extended analytics ───────────────────────────────────────────────────────


@router.get("/report/summary")
async def period_summary(start: date, end: date, db: AsyncSession = Depends(get_db)):
    """High-level KPIs for a date range."""
    return await get_period_summary(db, start, end)


@router.get("/report/by-station-type")
async def revenue_by_station_type(
    start: date, end: date, db: AsyncSession = Depends(get_db)
):
    """Revenue and session count broken down by station type."""
    return await get_revenue_by_station_type(db, start, end)


@router.get("/report/by-client-tier")
async def revenue_by_client_tier(
    start: date, end: date, db: AsyncSession = Depends(get_db)
):
    """Revenue and session count broken down by client membership tier."""
    return await get_revenue_by_client_tier(db, start, end)


@router.get("/report/hourly")
async def hourly_usage(target_date: date, db: AsyncSession = Depends(get_db)):
    """Sessions and revenue per hour for a specific day (peak-hour analysis)."""
    return await get_hourly_usage(db, target_date)


@router.get("/report/top-clients")
async def top_clients(
    start: date, end: date, limit: int = 10, db: AsyncSession = Depends(get_db)
):
    """Top N clients by revenue in the given period."""
    return await get_top_clients(db, start, end, limit)


@router.get("/report/station-usage")
async def station_usage(start: date, end: date, db: AsyncSession = Depends(get_db)):
    """Per-station sessions, revenue, and hours for the given period."""
    return await get_station_usage(db, start, end)


@router.get("/report/member-sessions")
async def member_sessions_report(
    start: date, end: date, client_id: int = None, db: AsyncSession = Depends(get_db)
):
    """Sessions filtered by date range and optionally by a specific member."""
    return await get_member_sessions_report(db, start, end, client_id)


@router.get("/report/transactions")
async def transactions_report(
    start: date, end: date, db: AsyncSession = Depends(get_db)
):
    """All financial transactions (cafetería / balance movements) in a date range."""
    return await get_transactions_report(db, start, end)


class CashMovementIn(BaseModel):
    amount: float
    description: Optional[str] = None
    payment_method: str = "cash"
    operator_id: Optional[int] = None


@router.post("/cash-movement")
async def register_cash_movement(
    body: CashMovementIn,
    db: AsyncSession = Depends(get_db),
):
    """Register a standalone income (+) or expense (-) not tied to a client."""
    from backend.models.models import Transaction
    from shared.constants import PaymentMethod

    try:
        method = PaymentMethod(body.payment_method.lower())
    except ValueError:
        method = PaymentMethod.CASH

    description = (body.description or "").strip()
    if not description:
        description = "Ingreso" if body.amount >= 0 else "Gasto"

    tx = Transaction(
        client_id=None,
        session_id=None,
        amount=round(body.amount, 2),
        payment_method=method,
        description=description,
        operator_id=body.operator_id,
    )
    db.add(tx)
    await db.commit()
    await db.refresh(tx)
    return {
        "id": tx.id,
        "amount": tx.amount,
        "description": tx.description,
        "created_at": tx.created_at.isoformat() if tx.created_at else None,
    }


@router.get("/cash-movements")
async def get_cash_movements(
    date: str = None,
    db: AsyncSession = Depends(get_db),
):
    """Get all cash movements for a date."""
    from backend.models.models import Transaction
    from sqlalchemy import select

    query = select(Transaction)
    if date:
        from datetime import datetime

        try:
            d = datetime.fromisoformat(date)
            query = query.where(
                Transaction.created_at >= d.replace(hour=0, minute=0, second=0)
            ).where(Transaction.created_at <= d.replace(hour=23, minute=59, second=59))
        except ValueError:
            pass

    query = query.order_by(Transaction.created_at.desc())
    result = await db.execute(query)
    transactions = result.scalars().all()

    movements = []
    for tx in transactions:
        movements.append(
            {
                "id": tx.id,
                "amount": tx.amount,
                "description": tx.description,
                "movement_type": "Ingreso" if tx.amount >= 0 else "Gasto",
                "payment_method": tx.payment_method.value
                if tx.payment_method
                else "cash",
                "operator_id": tx.operator_id,
                "created_at": tx.created_at.isoformat() if tx.created_at else None,
            }
        )
    return movements


@router.get("/cash-summary")
async def get_cash_summary(
    date: str = None,
    operator_id: Optional[int] = None,
    register_name: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
):
    """Resumen del turno actual.

    Con ``operator_id`` el corte es por cajero/administrador. Sin él se mantiene
    el resumen global histórico para reportes antiguos.
    """
    from backend.models.models import Transaction
    from sqlalchemy import select, func
    query = select(Transaction)
    if operator_id:
        query = query.where(Transaction.operator_id == operator_id)
    if date:
        from datetime import datetime

        try:
            d = datetime.fromisoformat(date)
            query = query.where(
                Transaction.created_at >= d.replace(hour=0, minute=0, second=0)
            ).where(Transaction.created_at <= d.replace(hour=23, minute=59, second=59))
        except ValueError:
            pass
    else:
        # If no date, scope to current open shift (since last close).
        from backend.models.models import CashClose
        last_close_query = select(CashClose)
        if operator_id:
            last_close_query = last_close_query.where(CashClose.operator_id == operator_id)
        if register_name:
            last_close_query = last_close_query.where(CashClose.register_name == register_name)
        last_close_query = last_close_query.order_by(CashClose.created_at.desc()).limit(1)
        last_close_result = await db.execute(last_close_query)
        last_close = last_close_result.scalar_one_or_none()
        if last_close and last_close.created_at:
            query = query.where(Transaction.created_at > last_close.created_at)

    result = await db.execute(query)
    transactions = result.scalars().all()

    total_cash = 0.0
    total_card = 0.0
    total_sales = 0.0
    total_sessions = 0.0
    total_general = 0.0
    since = None
    for tx in transactions:
        if tx.payment_method and tx.payment_method.value == "card":
            total_card += tx.amount
        else:
            total_cash += tx.amount
        desc = str(tx.description or "").strip().lower()
        if tx.session_id:
            total_sessions += tx.amount
        elif desc.startswith("venta pos"):
            total_sales += tx.amount
        else:
            total_general += tx.amount
    if not date and last_close and last_close.created_at:
        since = last_close.created_at.isoformat()

    return {
        "total_cash": total_cash,
        "total_card": total_card,
        "total": total_cash + total_card,
        "total_sales": total_sales,
        "total_sessions": total_sessions,
        "total_general": total_general,
        "movements": len(transactions),
        "since": since,
        "operator_id": operator_id,
        "register_name": register_name,
    }


class CashCloseIn(BaseModel):
    operator_id: Optional[int] = None
    register_name: Optional[str] = None
    notes: Optional[str] = None
    opening_cash: Optional[float] = None
    counted_cash: Optional[float] = None


@router.post("/cash-close")
async def register_cash_close(
    body: CashCloseIn,
    db: AsyncSession = Depends(get_db),
):
    """Register a cash close (corte de caja) for an operator/register."""
    from backend.models.models import CashClose, Transaction
    from sqlalchemy import select

    query = select(Transaction)
    if body.operator_id:
        query = query.where(Transaction.operator_id == body.operator_id)
    last_close_query = select(CashClose)
    if body.operator_id:
        last_close_query = last_close_query.where(CashClose.operator_id == body.operator_id)
    if body.register_name:
        last_close_query = last_close_query.where(CashClose.register_name == body.register_name)
    last_close_query = last_close_query.order_by(CashClose.created_at.desc()).limit(1)
    last_close_result = await db.execute(last_close_query)
    last_close = last_close_result.scalar_one_or_none()
    
    if last_close and last_close.created_at:
        query = query.where(Transaction.created_at > last_close.created_at)

    result = await db.execute(query)
    transactions = result.scalars().all()

    total_cash = 0.0
    total_card = 0.0
    total_expenses = 0.0
    for tx in transactions:
        if tx.payment_method and tx.payment_method.value == "card":
            total_card += tx.amount
        else:
            total_cash += tx.amount
        if tx.amount < 0:
            total_expenses += abs(tx.amount)

    close = CashClose(
        operator_id=body.operator_id,
        register_name=(body.register_name or "")[:120] or None,
        total_cash=total_cash,
        total_card=total_card,
        total_expenses=total_expenses,
        opening_cash=float(body.opening_cash or 0),
        counted_cash=float(body.counted_cash) if body.counted_cash is not None else None,
        notes=body.notes,
    )
    expected_cash = float(body.opening_cash or 0) + total_cash
    counted_cash = close.counted_cash
    difference = (counted_cash - expected_cash) if counted_cash is not None else None
    close.difference = difference
    if counted_cash is not None or body.opening_cash is not None:
        close.notes = (
            f"{close.notes or ''}\n[Arqueo] "
            f"fondo={float(body.opening_cash or 0):.2f} · "
            f"contado={counted_cash if counted_cash is not None else 0:.2f} · "
            f"diferencia={(difference or 0):.2f}"
        ).strip()
    db.add(close)
    await db.commit()
    await db.refresh(close)

    # Disparador opcional: respaldo después del cierre de caja (no bloquea).
    from backend.services.backups import maybe_backup_on_cash_close

    await maybe_backup_on_cash_close(db)

    return {
        "id": close.id,
        "operator_id": close.operator_id,
        "register_name": close.register_name,
        "total_cash": close.total_cash,
        "total_card": close.total_card,
        "total_expenses": close.total_expenses,
        "total": close.total_cash + close.total_card,
        "opening_cash": close.opening_cash,
        "expected_cash": expected_cash,
        "counted_cash": counted_cash,
        "difference": difference,
        "created_at": close.created_at.isoformat() if close.created_at else None,
    }


@router.get("/cash-closes")
async def get_cash_closes(
    limit: int = 50,
    db: AsyncSession = Depends(get_db),
):
    """Get cash close history."""
    from backend.models.models import CashClose
    from sqlalchemy import select

    query = select(CashClose).order_by(CashClose.created_at.desc()).limit(limit)
    result = await db.execute(query)
    closes = result.scalars().all()

    return [
        {
            "id": c.id,
            "operator_id": c.operator_id,
            "register_name": c.register_name,
            "total_cash": c.total_cash,
            "total_card": c.total_card,
            "total_expenses": c.total_expenses,
            "opening_cash": c.opening_cash,
            "counted_cash": c.counted_cash,
            "difference": c.difference,
            "notes": c.notes,
            "created_at": c.created_at.isoformat() if c.created_at else None,
        }
        for c in closes
    ]


@router.get("/report/revenue-by-group")
async def revenue_by_group(start: str, end: str, db: AsyncSession = Depends(get_db)):
    start_date = date.fromisoformat(start)
    end_date = date.fromisoformat(end)
    return await get_revenue_by_group(db, start_date, end_date)


@router.get("/promotions/active")
async def active_promotions(db: AsyncSession = Depends(get_db)):
    svc = PromotionService(db)
    promos = await svc.get_active()
    return [
        {
            "id": p.id,
            "title": p.title,
            "description": p.description,
            "discount_percent": p.discount_percent,
            "bonus_minutes": p.bonus_minutes,
            "bonus_balance": p.bonus_balance,
        }
        for p in promos
    ]
