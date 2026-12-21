import asyncio
import logging
from datetime import datetime, timezone, timedelta
from sqlalchemy import select, update, or_
from backend.models.database import async_session
from backend.models.models import Station, Session
from shared.constants import SessionStatus, StationStatus, PaymentMethod
from backend.services.crud import SessionService
from backend.services.websocket_manager import ws_manager
from shared.ntp_clock import ntp_utc_now

logger = logging.getLogger(__name__)

# Cuánto tiempo sin checkin antes de considerar una PC offline
_OFFLINE_CUTOFF_MINUTES = 5


async def _force_close_session(db, sess_id: int, station_id: int, now):
    """
    Cierre de emergencia: marca la sesión COMPLETED y la estación OFFLINE
    directamente en la BD sin pasar por la lógica financiera.
    Se usa cuando end_session/close_session fallan.
    """
    try:
        await db.execute(
            update(Session)
            .where(Session.id == sess_id)
            .values(
                status=SessionStatus.COMPLETED,
                ended_at=now,
            )
        )
        await db.execute(
            update(Station)
            .where(Station.id == station_id)
            .values(
                is_online=False,
                status=StationStatus.OFFLINE,
            )
        )
        await db.commit()
        logger.warning(
            "Sesión %s cerrada por fuerza (fallback) — estación %s marcada OFFLINE",
            sess_id, station_id,
        )
    except Exception as force_exc:
        logger.error(
            "Error en _force_close_session para sesión %s: %s",
            sess_id, force_exc, exc_info=True,
        )
        try:
            await db.rollback()
        except Exception:
            pass


async def monitor_offline_stations():
    logger.info("Started background monitor for offline stations (cutoff=%dm)", _OFFLINE_CUTOFF_MINUTES)
    while True:
        try:
            await asyncio.sleep(5)
            now    = ntp_utc_now()
            cutoff = now - timedelta(minutes=_OFFLINE_CUTOFF_MINUTES)

            async with async_session() as db:

                # ── 1. Detectar estaciones sin checkin reciente ───────────────
                q_stale = await db.execute(
                    select(Station).where(
                        Station.is_online == True,
                        Station.last_seen.isnot(None),
                        Station.last_seen < cutoff,
                    )
                )
                stale = q_stale.scalars().all()

                for st in stale:
                    if st.id in getattr(ws_manager, "client_connections", {}):
                        # El cliente está conectado por WebSocket: sigue vivo,
                        # solo faltaba el latido. Se refresca y no se marca.
                        st.is_online = True
                        st.last_seen = ntp_utc_now()
                        continue
                    logger.info(
                        "Station %s (%s) offline — last_seen=%s",
                        st.id, st.name, st.last_seen,
                    )
                    st.is_online = False
                    st.status    = StationStatus.OFFLINE
                    await ws_manager.notify_state_change(
                        "station_offline", {"station_id": st.id}
                    )

                if stale:
                    await db.commit()

                # ── 2. Aplicar límites de sesiones en estaciones conectadas ──
                # El contador del cliente es solo una presentación. Esta tarea
                # garantiza que el límite persista aunque el panel admin no esté
                # abierto o el cliente se reconecte después de una caída.
                q_limited = await db.execute(
                    select(Session).join(Station, Session.station_id == Station.id).where(
                        Session.status.in_([SessionStatus.ACTIVE, SessionStatus.PAUSED]),
                        Station.is_online == True,
                    )
                )
                limited_sessions = q_limited.scalars().all()
                limit_service = SessionService(db)
                for limited in limited_sessions:
                    elapsed = limit_service._compute_elapsed_seconds(limited)
                    reached_minutes = bool(
                        limited.minutes_limit and elapsed >= int(limited.minutes_limit) * 60
                    )
                    current_total = limit_service._compute_session_total(limited, elapsed)
                    money_seconds = None
                    if limited.money_limit:
                        hourly = float(limited.rate_per_hour or 0.0)
                        if hourly > 0:
                            money_seconds = float(limited.money_limit) / hourly * 3600.0
                    reached_money = bool(
                        limited.money_limit and (
                            (money_seconds is not None and elapsed >= money_seconds)
                            or current_total >= float(limited.money_limit)
                        )
                    )
                    if not (reached_minutes or reached_money):
                        continue
                    # Sesión limitada: el precio del paquete ya se cobró al
                    # iniciar. Al llegar al límite se cierra y libera sin
                    # generar otro movimiento de caja.
                    cap = None
                    if reached_money and limited.money_limit:
                        cap = float(limited.money_limit)
                    elif reached_minutes and limited.minutes_limit:
                        cap = round(float(limited.minutes_limit) * float(limited.rate_per_hour or 0.0) / 60.0, 2)
                    closed = await limit_service.settle_session(
                        limited.id,
                        payment_method=PaymentMethod.CASH,
                        operator_id=None,
                        charge_member_balance=False,
                        already_charged=True,
                        cap_total=cap,
                    )
                    if closed:
                        logger.info(
                            "Session %s reached its configured limit: minutes=%s money=%s",
                            limited.id, reached_minutes, reached_money,
                        )
                        if reached_money and money_seconds is not None and closed.total_seconds:
                            closed.total_seconds = min(int(closed.total_seconds), int(money_seconds))
                            await db.commit()
                        await ws_manager.notify_state_change(
                            "session_limit_reached",
                            {"station_id": closed.station_id, "session_id": closed.id},
                        )
                        await ws_manager.notify_state_change(
                            "session_ended",
                            {"station_id": closed.station_id, "session_id": closed.id,
                             "total_cost": closed.total_cost, "total_seconds": closed.total_seconds},
                        )

                # ── 3. Cerrar sesiones de las PCs offline ─────────────────────
                # Cubre 4 casos de "PC apagada":
                #   A) last_seen existe y es antigua          → PC fue apagada normalmente
                #   B) last_seen NULL y is_online=False       → PC creada manual, nunca conectó
                #   C) last_seen NULL y is_online=NULL        → mismo tratamiento que False
                #   D) last_seen NULL y is_online=True        → marcada online por WS/admin pero sin checkin
                # Solo se cierran sesiones que siguen activas/pausadas.
                # PENDING_PAYMENT ya fue cerrada (tiene ended_at guardado) y está
                # esperando cobro manual — el monitor no debe recalcularle el tiempo.
                q_sess = await db.execute(
                    select(Session)
                    .join(Station, Session.station_id == Station.id)
                    .where(
                        Session.status.in_([
                            SessionStatus.ACTIVE,
                            SessionStatus.PAUSED,
                        ]),
                        or_(
                            # Caso A: tenía checkins pero dejó de enviarlos
                            Station.last_seen.isnot(None) & (Station.last_seen < cutoff),
                            # Caso B/C/D: nunca hizo checkin (last_seen NULL) — sin importar is_online
                            Station.last_seen.is_(None),
                        ),
                    )
                )
                sessions_to_close = q_sess.scalars().all()

                # Log diagnóstico detallado
                print(
                    f"[monitor] ciclo: now={now.isoformat()} cutoff={cutoff.isoformat()} "
                    f"sesiones a cerrar={len(sessions_to_close)}"
                )
                for sess in sessions_to_close:
                    print(
                        f"[monitor]   sesión id={sess.id} station_id={sess.station_id} "
                        f"status={sess.status} client_id={sess.client_id} "
                        f"started_at={sess.started_at}"
                    )

                # Precarga last_seen de cada estación involucrada para calcular
                # el ended_at correcto (momento real del apagado, no "ahora").
                station_last_seen: dict[int, datetime | None] = {}
                for sess in sessions_to_close:
                    if sess.station_id not in station_last_seen:
                        st_obj = await db.get(Station, sess.station_id)
                        station_last_seen[sess.station_id] = (
                            st_obj.last_seen if st_obj else None
                        )

                svc = SessionService(db)
                for sess in sessions_to_close:
                    sess_id    = sess.id
                    station_id = sess.station_id

                    # Usar last_seen de la estación como ended_at cuando esté disponible.
                    # Esto evita inflar el costo si el servidor estuvo apagado mientras
                    # la sesión seguía "abierta" en la BD.
                    last_seen = station_last_seen.get(station_id)
                    ended_at_override = last_seen if last_seen else now

                    print(
                        f"[monitor] cerrando sesión {sess_id} (estación {station_id})"
                        f" ended_at={'last_seen' if last_seen else 'now'}={ended_at_override.isoformat()}…"
                    )

                    try:
                        await svc.close_session(sess_id, ended_at=ended_at_override)

                        # close_session pone la estación en AVAILABLE —
                        # la volvemos a poner OFFLINE porque la PC sigue apagada.
                        station = await db.get(Station, station_id)
                        if station:
                            station.is_online = False
                            station.status    = StationStatus.OFFLINE
                            await db.commit()

                        await ws_manager.notify_state_change(
                            "session_ended",
                            {"station_id": station_id, "session_id": sess_id},
                        )
                        await ws_manager.notify_state_change(
                            "station_offline", {"station_id": station_id}
                        )
                        print(f"[monitor] sesión {sess_id} cerrada OK")

                    except Exception as end_exc:
                        logger.error(
                            "Error al cerrar sesión %s (estación %s): %s",
                            sess_id, station_id, end_exc, exc_info=True,
                        )
                        print(
                            f"[monitor] ERROR cerrando sesión {sess_id}: {end_exc} "
                            f"— intentando cierre forzado…"
                        )
                        try:
                            await db.rollback()
                        except Exception:
                            pass
                        # Fallback: cierre directo sin lógica financiera
                        await _force_close_session(db, sess_id, station_id, ended_at_override)
                        await ws_manager.notify_state_change(
                            "session_ended",
                            {"station_id": station_id, "session_id": sess_id},
                        )
                        await ws_manager.notify_state_change(
                            "station_offline", {"station_id": station_id}
                        )

        except asyncio.CancelledError:
            break
        except Exception as e:
            logger.error("Error en monitor_offline_stations: %s", e, exc_info=True)
            print(f"[monitor] EXCEPCIÓN GLOBAL: {e}")
