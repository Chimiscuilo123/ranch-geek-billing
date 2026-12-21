"""Cobro en vivo: descuenta el saldo del cliente mientras la sesión corre.

Cada pocos segundos se calcula el costo acumulado de cada sesión activa de un
cliente registrado y se descuenta del saldo sólo la parte nueva. Cuando el saldo
no alcanza para cubrir el siguiente tramo, la sesión se cierra automáticamente
(sin dejar fiado).
"""

from __future__ import annotations

import asyncio
import logging

from sqlalchemy import select

from backend.models.database import async_session
from backend.models.models import Client, PaymentMethod, Session, SessionStatus, SystemConfig
from backend.services.crud import SessionService
from backend.services.websocket_manager import ws_manager

log = logging.getLogger(__name__)

DEFAULT_SECONDS = 15
MIN_SECONDS = 5


async def _config_value(db, key: str, default: str) -> str:
    row = (
        await db.execute(select(SystemConfig).where(SystemConfig.key == key))
    ).scalar_one_or_none()
    if row is None or row.value is None:
        return default
    return str(row.value)


async def charge_sessions_once() -> dict[str, int]:
    """Un ciclo de cobro. Devuelve cuántas sesiones se cobraron y cerraron."""
    charged = 0
    closed = 0
    async with async_session() as db:
        enabled = (await _config_value(db, "live_billing_enabled", "1")).strip().lower()
        if enabled in ("0", "false", "no", ""):
            return {"charged": 0, "closed": 0, "skipped": 1}

        rows = (
            await db.execute(
                select(Session).where(
                    Session.status == SessionStatus.ACTIVE,
                    Session.client_id.is_not(None),
                )
            )
        ).scalars().all()

        svc = SessionService(db)
        for session in rows:
            try:
                client = await db.get(Client, session.client_id)
                if client is None:
                    continue
                if svc._is_public_client(client):
                    continue
                if await svc._is_staff_session(client):
                    continue

                seconds = svc._compute_elapsed_seconds(session)
                cost = float(svc._compute_session_total(session, seconds) or 0.0)
                paid_before = float(session.charged_amount or 0.0)
                delta = round(cost - paid_before, 2)
                if delta <= 0.009:
                    continue

                available = max(0.0, float(client.balance or 0.0))
                pay = min(delta, available)
                if pay > 0:
                    client.balance = round(available - pay, 2)
                    session.charged_amount = round(paid_before + pay, 2)
                charged += 1

                if pay + 0.009 < delta:
                    # Saldo agotado: cerrar la sesión con lo ya cobrado.
                    await db.commit()
                    await svc.settle_session(
                        session.id,
                        payment_method=PaymentMethod.WALLET,
                        charge_member_balance=False,
                    )
                    closed += 1
                    await ws_manager.notify_state_change(
                        "session_ended",
                        {
                            "station_id": session.station_id,
                            "session_id": session.id,
                            "reason": "sin_saldo",
                            "total_cost": cost,
                            "charged": session.charged_amount,
                        },
                    )
                    log.info(
                        "Sesión %s cerrada por saldo insuficiente (cobrado %.2f de %.2f)",
                        session.id, session.charged_amount, cost,
                    )
                    continue

                await db.commit()
                try:
                    await ws_manager.notify_state_change(
                        "balance_updated",
                        {"client_id": client.id, "balance": client.balance},
                    )
                except Exception:  # noqa: BLE001
                    pass
            except Exception:  # noqa: BLE001
                await db.rollback()
                log.exception("No se pudo cobrar la sesión %s", getattr(session, "id", "?"))
    return {"charged": charged, "closed": closed, "skipped": 0}


async def live_billing_loop(stop: asyncio.Event) -> None:
    """Bucle de cobro; se detiene cuando el evento `stop` se activa."""
    log.info("Cobro en vivo iniciado")
    while not stop.is_set():
        interval = DEFAULT_SECONDS
        try:
            async with async_session() as db:
                raw = await _config_value(db, "live_billing_seconds", str(DEFAULT_SECONDS))
            interval = max(MIN_SECONDS, int(float(raw or DEFAULT_SECONDS)))
        except Exception:  # noqa: BLE001
            interval = DEFAULT_SECONDS

        try:
            result = await charge_sessions_once()
            if result.get("closed"):
                log.info("Cobro en vivo: %s cobradas, %s cerradas",
                         result.get("charged", 0), result.get("closed", 0))
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            log.exception("Error en el bucle de cobro en vivo")

        try:
            await asyncio.wait_for(stop.wait(), timeout=interval)
        except asyncio.TimeoutError:
            continue
