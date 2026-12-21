"""
shared/ntp_clock.py
────────────────────────────────────────────────────────────────────────────
Reloj NTP para billing seguro.

Problema que resuelve:
    Si alguien cambia la hora del PC servidor (o del admin) durante una sesión
    activa, el cálculo `datetime.now() - started_at` daría un tiempo incorrecto,
    cobrando de más o de menos al cliente.

Solución:
    Al iniciar el servidor se consulta la hora real a `pool.ntp.org`. Se calcula
    el OFFSET entre esa hora y el reloj local.  Todas las llamadas posteriores a
    `ntp_utc_now()` devuelven `datetime.now(UTC) + offset`, corrigiendo cualquier
    desvío del reloj local.

    Si el NTP no está disponible (sin internet), el módulo cae silenciosamente
    al reloj local y registra el aviso en el log — el sistema sigue funcionando.

Uso:
    from shared.ntp_clock import ntp_utc_now, start_ntp_sync, get_ntp_status

    # Al arrancar el servidor:
    await start_ntp_sync()           # primera sincronización + tarea periódica

    # En SessionService._utc_now():
    return ntp_utc_now()             # en lugar de datetime.now(timezone.utc)
"""

from __future__ import annotations

import asyncio
import logging
import threading
import time as _time
from datetime import datetime, timedelta, timezone
from typing import Optional

logger = logging.getLogger(__name__)

# ── Estado interno (thread-safe) ──────────────────────────────────────────────

_lock   = threading.Lock()
_offset: Optional[float] = None        # segundos: NTP_time - local_time
_last_sync: Optional[float] = None     # time.monotonic() de la última sync
_sync_ok: bool = False

# Servidores NTP en orden de preferencia
_NTP_SERVERS = [
    "pool.ntp.org",
    "time.cloudflare.com",
    "time.google.com",
    "time.windows.com",
]

# Intervalo de re-sincronización (segundos)
_RESYNC_INTERVAL = 3600          # 1 hora
_DRIFT_WARN_THRESHOLD = 5.0      # segundos — avisar si el reloj difiere en más de esto
_DRIFT_CRITICAL_THRESHOLD = 60.0 # segundos — aviso crítico


# ── Consulta NTP (síncrona, en hilo) ─────────────────────────────────────────

def _fetch_ntp_offset(server: str, timeout: float = 3.0) -> Optional[float]:
    """
    Consulta un servidor NTP y devuelve el offset en segundos.
    Implementación pura con socket UDP — no requiere ntplib.
    Si falla, devuelve None.
    """
    import socket
    import struct

    NTP_PORT    = 123
    NTP_EPOCH   = 2208988800      # segundos entre 1900-01-01 y 1970-01-01
    NTP_PACKET  = b'\x1b' + b'\x00' * 47

    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(timeout)

        t_send = _time.time()
        sock.sendto(NTP_PACKET, (server, NTP_PORT))
        data, _ = sock.recvfrom(1024)
        t_recv = _time.time()
        sock.close()

        if len(data) < 48:
            return None

        # Timestamp de transmisión del servidor (bytes 40-47)
        tx_int, tx_frac = struct.unpack("!II", data[40:48])
        tx_unix = (tx_int - NTP_EPOCH) + tx_frac / 2**32

        # Offset aproximado: ntp_tx - round_trip_midpoint
        t_mid   = (t_send + t_recv) / 2.0
        offset  = tx_unix - t_mid
        return offset

    except Exception as exc:
        logger.debug("[NTP] %s → %s", server, exc)
        return None


def _sync_blocking() -> bool:
    """Intenta sincronizar con cada servidor NTP. Actualiza _offset. Thread-safe."""
    global _offset, _last_sync, _sync_ok

    for server in _NTP_SERVERS:
        offset = _fetch_ntp_offset(server)
        if offset is None:
            continue

        with _lock:
            prev_offset = _offset
            _offset     = offset
            _last_sync  = _time.monotonic()
            _sync_ok    = True

        abs_offset = abs(offset)
        if abs_offset >= _DRIFT_CRITICAL_THRESHOLD:
            logger.critical(
                "[NTP] ⚠ DESVÍO CRÍTICO del reloj del servidor: %.1f s "
                "(servidor=%s).  El billing puede verse afectado.",
                offset, server,
            )
        elif abs_offset >= _DRIFT_WARN_THRESHOLD:
            logger.warning(
                "[NTP] Desvío del reloj local detectado: %.1f s (servidor=%s). "
                "Corrección NTP aplicada.",
                offset, server,
            )
        else:
            logger.info("[NTP] ✓ Reloj sincronizado (offset=%.3f s, servidor=%s)", offset, server)

        if prev_offset is not None:
            drift = abs(offset - prev_offset)
            if drift >= _DRIFT_WARN_THRESHOLD:
                logger.warning(
                    "[NTP] Cambio de offset entre sincronizaciones: %.1f s "
                    "— posible manipulación del reloj detectada.",
                    drift,
                )
        return True

    # Todos los servidores fallaron
    with _lock:
        _sync_ok = False
    logger.warning(
        "[NTP] No se pudo contactar ningún servidor NTP. "
        "Usando reloj local — el billing podría ser impreciso si el reloj está manipulado."
    )
    return False


# ── API pública ───────────────────────────────────────────────────────────────

def ntp_utc_now() -> datetime:
    """
    Devuelve la hora UTC actual corregida por el offset NTP.
    Si no hay offset disponible, devuelve datetime.now(UTC) sin corrección.
    """
    with _lock:
        off = _offset

    if off is None:
        return datetime.now(timezone.utc)

    return datetime.now(timezone.utc) + timedelta(seconds=off)


def get_ntp_status() -> dict:
    """Devuelve el estado actual de la sincronización NTP."""
    with _lock:
        off      = _offset
        ok       = _sync_ok
        last     = _last_sync

    age_s = None
    if last is not None:
        age_s = int(_time.monotonic() - last)

    return {
        "synced":       ok,
        "offset_s":     round(off, 4) if off is not None else None,
        "last_sync_age_s": age_s,
        "servers":      _NTP_SERVERS,
    }


async def start_ntp_sync():
    """
    Realiza la primera sincronización NTP en un executor (no bloquea el event loop)
    y lanza una tarea periódica de re-sincronización cada _RESYNC_INTERVAL segundos.

    Llamar una sola vez al arrancar el servidor (en el lifespan de FastAPI).
    """
    loop = asyncio.get_event_loop()

    # Primera sync (bloqueante, en executor)
    await loop.run_in_executor(None, _sync_blocking)

    # Tarea periódica de re-sync
    asyncio.create_task(_periodic_resync(), name="ntp_resync")
    logger.info("[NTP] Tarea de re-sincronización periódica iniciada (cada %d s)", _RESYNC_INTERVAL)


async def _periodic_resync():
    """Loop de re-sincronización NTP en segundo plano."""
    while True:
        await asyncio.sleep(_RESYNC_INTERVAL)
        loop = asyncio.get_event_loop()
        try:
            await loop.run_in_executor(None, _sync_blocking)
        except Exception as exc:
            logger.error("[NTP] Error en re-sincronización periódica: %s", exc)
