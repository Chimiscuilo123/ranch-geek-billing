"""Canonical, side-effect free session billing calculations.

Every persisted charge must be calculated here.  UI code can display a cached
snapshot, but it must never be the authority for the amount stored in a
session or transaction.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
import math

DEFAULT_MATRIX_PRICES = (0.75, 1.50, 2.25, 3.00)
MATRIX_DAYS = 7
MATRIX_HOURS = 24


def as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def normalize_rules(raw) -> list[dict]:
    """Normaliza reglas de cobro ("cada"/"hasta") desde JSON string o lista.

    Formato esperado: {"type":"cada","minutes":30,"amount":1.0} o
    {"type":"hasta","minutes":60,"amount":2.5}. Reglas inválidas se descartan.
    """
    data = raw
    if isinstance(raw, str):
        if not raw.strip():
            return []
        try:
            data = json.loads(raw)
        except (TypeError, ValueError):
            return []
    if not isinstance(data, list):
        return []

    rules: list[dict] = []
    for item in data:
        if not isinstance(item, dict):
            continue
        rule_type = str(item.get("type") or "").strip().lower()
        if rule_type not in {"cada", "hasta"}:
            continue
        try:
            minutes = float(item.get("minutes") or 0)
            amount = float(item.get("amount") or 0)
        except (TypeError, ValueError):
            continue
        if minutes <= 0 or amount < 0:
            continue
        minutes_value = int(minutes) if float(minutes).is_integer() else minutes
        amount_value = int(amount) if float(amount).is_integer() else amount
        rules.append({"type": rule_type, "minutes": minutes_value, "amount": amount_value})
    return rules


def total_for_rules(
    rules,
    seconds: int,
    *,
    tolerance_minutes: int = 0,
    cycle_minutes: int = 0,
    minimum_charge: float = 0.0,
) -> float:
    """Compatibilidad: cobro por reglas históricas en un solo motor (Decimal).

    La fórmula vive en ``PricingService``/``LegacyRulesEngine``; esta función
    sólo adapta la firma antigua. No agregar cálculos nuevos acá.
    """
    from backend.services.pricing import PricingService

    start = datetime(2000, 1, 1, tzinfo=timezone.utc)
    end = start + timedelta(seconds=max(0, int(seconds)))
    result = PricingService.compute(
        {
            "engine": "rules_legacy",
            "rules": rules,
            "tolerance_minutes": max(0, int(tolerance_minutes or 0)),
            "billing_cycle_minutes": max(0, int(cycle_minutes or 0)),
            "billing_minimum_charge": max(0.0, float(minimum_charge or 0.0)),
        },
        start,
        end,
    )
    return float(result.amount)


def elapsed_seconds(session, now: datetime | None = None) -> int:
    """Return billable elapsed time, excluding pauses and never using local UI time."""
    started_at = as_utc(getattr(session, "started_at", None))
    if not started_at:
        return max(0, int(getattr(session, "total_seconds", 0) or 0))

    reference = as_utc(now) or datetime.now(timezone.utc)
    status = str(getattr(getattr(session, "status", None), "value", getattr(session, "status", ""))).lower()
    if status == "paused":
        reference = as_utc(getattr(session, "paused_at", None)) or reference
    elif status in {"pending_payment", "completed", "cancelled"}:
        reference = as_utc(getattr(session, "ended_at", None)) or reference

    return max(
        0,
        int((reference - started_at).total_seconds())
        - int(getattr(session, "total_paused_seconds", 0) or 0),
    )



def normalize_matrix_prices(raw) -> list[float]:
    """Normaliza los 4 precios/hora de la matriz (JSON string o lista)."""
    data = raw
    if isinstance(raw, str):
        try:
            data = json.loads(raw)
        except (TypeError, ValueError):
            data = []
    if not isinstance(data, (list, tuple)):
        data = []
    prices: list[float] = []
    for index in range(4):
        value = data[index] if index < len(data) else None
        try:
            price = float(value)
        except (TypeError, ValueError):
            price = DEFAULT_MATRIX_PRICES[index]
        if price < 0:
            price = DEFAULT_MATRIX_PRICES[index]
        prices.append(price)
    return prices


def normalize_matrix_cells(raw, price_count: int = 4) -> list[list[int]]:
    """Normaliza la grilla 7 días × 24 horas de índices de precio (0..3)."""
    data = raw
    if isinstance(raw, str):
        try:
            data = json.loads(raw)
        except (TypeError, ValueError):
            data = []
    if not isinstance(data, (list, tuple)):
        data = []
    max_index = max(0, int(price_count) - 1)
    cells: list[list[int]] = []
    for day in range(MATRIX_DAYS):
        row = data[day] if day < len(data) and isinstance(data[day], (list, tuple)) else []
        normal_row: list[int] = []
        for hour in range(MATRIX_HOURS):
            try:
                index = int(row[hour]) if hour < len(row) else 0
            except (TypeError, ValueError):
                index = 0
            normal_row.append(max(0, min(max_index, index)))
        cells.append(normal_row)
    return cells


def normalize_round_mode(value) -> str:
    mode = str(value or "none").strip().lower()
    return mode if mode in {"none", "up", "down", "nearest"} else "none"


def normalize_billing_engine(value) -> str:
    """Motores globales activos: hourly | rules.

    El motor "matrix" quedó retirado por pedido del dueño; cualquier valor que no
    sea "rules" se trata como "hourly" (el código de matriz sigue en el repo,
    inerte, por si se reactiva).
    """
    engine = str(value or "hourly").strip().lower()
    return "rules" if engine == "rules" else "hourly"



# El motor por matriz horaria (PanCafe) está retirado. Las sesiones nuevas
# cobran con PricingService; las columnas billing_matrix_* se conservan sólo
# para poder mostrar/exportar sesiones históricas.


def total_for_elapsed(session, seconds: int | None = None, now: datetime | None = None) -> float:
    """Único punto de cobro de una sesión.

    Toda la fórmula (profesional, reglas históricas, bloques, tolerancia,
    mínimos, redondeo y precio fijo) vive en ``PricingService``. Esta función
    sólo calcula el tiempo efectivo y devuelve el importe como float para los
    consumidores históricos.
    """
    seconds = elapsed_seconds(session, now) if seconds is None else max(0, int(seconds))
    from backend.services.pricing import PricingService

    return float(PricingService.compute_session(session, seconds, now).amount)
