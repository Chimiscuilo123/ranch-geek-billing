"""Bloqueo y apagado por inactividad real del cliente.

- Sólo cuenta mouse/teclado (`GetLastInputInfo`), no procesos: un video puede
  estar reproduciéndose y aun así no hay actividad si nadie toca la PC.
- Sesión activa sin actividad -> pausa/bloquea la sesión y avisa al cajero.
- PC bloqueada/pausada sin actividad -> apaga Windows (con unos segundos de
  gracia y cancelación si vuelve a haber input).
"""

from __future__ import annotations

import asyncio
import json
import logging
import subprocess
import time
from typing import Any

from .activity import seconds_since_input

log = logging.getLogger("host.inactivity")


def _truthy(value: Any) -> bool:
    return value is True or str(value).strip().lower() in {"true", "1", "si", "sí"}


def _minutes(value: Any, fallback: int) -> int:
    try:
        return max(1, min(120, int(float(value))))
    except (TypeError, ValueError):
        return fallback


class InactivityWatcher:
    """Vigila inactividad y ejecuta bloqueo/apagado según la configuración."""

    def __init__(self, runtime: Any) -> None:
        self.runtime = runtime
        self._task: asyncio.Task | None = None
        self._stopping = False
        self._settings = {
            "lock_enabled": False,
            "lock_minutes": 10,
            "poweroff_enabled": False,
            "poweroff_minutes": 5,
            "alert_enabled": True,
        }
        self._settings_at = 0.0
        self._server_session_cache: dict[str, Any] | None = None
        self._server_session_at = 0.0
        self._session: dict[str, Any] | None = None
        self._locked = False
        self._locked_at = 0.0
        self._alerted = False
        self._shutdown_started = False
        self._shutdown_at = 0.0

    def start(self) -> None:
        if self.runtime.settings.demo or self.runtime.settings.dev:
            return
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._run(), name="RanchGeekInactivity")

    async def stop(self) -> None:
        self._stopping = True
        self._cancel_shutdown()
        task = self._task
        self._task = None
        if task is not None:
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass

    async def _refresh_settings(self) -> dict[str, Any]:
        now = time.monotonic()
        if now - self._settings_at < 15.0:
            return self._settings
        self._settings_at = now
        try:
            raw, _source = await self.runtime.get_client_config_raw()
            payload = raw.get("client_runtime_options_json") if isinstance(raw, dict) else None
            data = json.loads(payload) if isinstance(payload, str) else payload
            cfg = data.get("inactivity") if isinstance(data, dict) else None
            if not isinstance(cfg, dict):
                cfg = {}
            self._settings = {
                "lock_enabled": _truthy(cfg.get("lock_enabled", False)),
                "lock_minutes": _minutes(cfg.get("lock_minutes", 10), 10),
                "poweroff_enabled": _truthy(cfg.get("poweroff_enabled", False)),
                "poweroff_minutes": _minutes(cfg.get("poweroff_minutes", 5), 5),
                "alert_enabled": cfg.get("alert_enabled", True) is not False,
            }
        except Exception:  # noqa: BLE001
            log.debug("No se pudo leer la configuración de inactividad", exc_info=True)
        return self._settings

    def _journal_session(self) -> dict[str, Any] | None:
        journal = self.runtime.get_journal()
        load = getattr(journal, "load", None) if journal else None
        if not callable(load):
            return None
        try:
            data = load() or {}
        except Exception:  # noqa: BLE001
            return None
        if not isinstance(data, dict) or not data.get("active"):
            return None
        user = data.get("user")
        if not isinstance(user, dict):
            return None
        return user

    async def _server_session(self, station_id: int) -> dict[str, Any] | None:
        # La lista de sesiones activas es pesada para el servidor: se consulta
        # como mucho cada 20 s (antes se pedía cada 2 s, ~30 veces por minuto,
        # y eso trababa la interfaz de toda la estación).
        now = time.monotonic()
        if self._server_session_at and (now - self._server_session_at) < 20.0:
            return self._server_session_cache
        try:
            rows = await self.runtime.upstream.json("GET", "/api/dashboard/active-sessions")
        except Exception:  # noqa: BLE001
            return self._server_session_cache
        found: dict[str, Any] | None = None
        if isinstance(rows, list):
            for row in rows:
                if not isinstance(row, dict):
                    continue
                if int(row.get("station_id") or 0) == station_id:
                    found = row
                    break
        self._server_session_cache = found
        self._server_session_at = now
        return found

    async def _send_alert(self, station_id: int, message: str, session: dict[str, Any] | None = None) -> None:
        if not self._settings.get("alert_enabled", True):
            return
        body = {
            "message": message,
            "session_id": int((session or {}).get("id") or (session or {}).get("session_id") or 0) or None,
            "client_name": str((session or {}).get("client_name") or ""),
            "free": bool((session or {}).get("free")),
        }
        try:
            await self.runtime.upstream.request(
                "POST", f"/api/stations/{station_id}/inactivity", json_body=body
            )
        except Exception:  # noqa: BLE001
            log.warning("No se pudo enviar la alerta de inactividad", exc_info=True)

    async def _lock_session(self, station_id: int, session: dict[str, Any]) -> None:
        sid = int(session.get("id") or session.get("session_id") or 0)
        if sid <= 0:
            return
        try:
            await self.runtime.upstream.request(
                "POST", f"/api/stations/sessions/{sid}/pause", json_body=None
            )
            log.warning("Sesión %s pausada por inactividad", sid)
            self._locked = True
            self._locked_at = time.monotonic()
        except Exception:  # noqa: BLE001
            log.warning("No se pudo pausar la sesión por inactividad", exc_info=True)
            return
        if not self._alerted:
            self._alerted = True
            await self._send_alert(
                station_id,
                f"PC sin mouse/teclado por {self._settings['lock_minutes']} min. La sesión fue bloqueada.",
                session,
            )

    def _schedule_shutdown(self) -> None:
        if self._shutdown_started:
            return
        try:
            subprocess.Popen(
                ["shutdown", "/s", "/t", "30", "/f"],
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            self._shutdown_started = True
            self._shutdown_at = time.monotonic() + 30.0
            log.warning("Apagado programado por inactividad (30 s de gracia)")
        except Exception:  # noqa: BLE001
            log.error("No se pudo programar el apagado por inactividad", exc_info=True)

    def _cancel_shutdown(self) -> None:
        if not self._shutdown_started:
            return
        try:
            subprocess.Popen(
                ["shutdown", "/a"],
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            log.info("Apagado por inactividad cancelado por actividad del usuario")
        except Exception:  # noqa: BLE001
            log.debug("No se pudo cancelar el apagado", exc_info=True)
        self._shutdown_started = False
        self._shutdown_at = 0.0

    async def _run(self) -> None:
        log.info("Vigilancia de inactividad activa")
        try:
            while not self._stopping:
                await asyncio.sleep(2.0)
                await self._tick()
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            log.exception("La vigilancia de inactividad falló")
        finally:
            log.info("Vigilancia de inactividad detenida")

    async def _tick(self) -> None:
        idle = float(seconds_since_input())
        if idle < 5.0:
            self._alerted = False
            self._locked = False
            self._locked_at = 0.0
            self._cancel_shutdown()
            return

        await self._refresh_settings()
        station_id = int(self.runtime.station.get("id") or self.runtime.settings.station_id or 0)
        if station_id <= 0:
            return
        journal_user = self._journal_session()
        server_session = await self._server_session(station_id)
        session = server_session if isinstance(server_session, dict) else journal_user
        is_active = bool(session) and str((session or {}).get("status") or "active").lower() == "active"

        if is_active:
            # Una sesión activa nunca debe apagarse. Si el cajero la reanudó
            # mientras el usuario seguía sin tocar la PC, se limpia el estado
            # del bloqueo y se vuelve a evaluar si corresponde bloquearla.
            self._cancel_shutdown()
            if self._locked:
                self._locked = False
                self._locked_at = 0.0
            if self._settings.get("lock_enabled") and idle >= self._settings["lock_minutes"] * 60:
                await self._lock_session(station_id, session or {})
            return

        # Sin sesión activa: el apagado es opcional y sólo corre si está
        # habilitado. Al deshabilitarlo se cancela cualquier apagado pendiente.
        if not self._settings.get("poweroff_enabled"):
            self._cancel_shutdown()
            self._locked_at = 0.0
            return

        if self._locked_at <= 0.0:
            self._locked_at = time.monotonic()
            log.info(
                "PC sin sesión o bloqueada; inicia cuenta de apagado por inactividad (%s min)",
                self._settings["poweroff_minutes"],
            )
        locked_for = time.monotonic() - self._locked_at
        if locked_for >= self._settings["poweroff_minutes"] * 60:
            self._schedule_shutdown()
