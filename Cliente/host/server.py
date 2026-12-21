"""Servidor local del cliente (127.0.0.1).

Hace tres cosas y solo tres:
  1. sirve la UI (HTML/CSS/JS) del directorio `ui/`;
  2. hace de proxy hacia el servidor de facturación (`/api`, `/media`, `/ws`);
  3. expone los comandos nativos (`/native/*`) que el navegador no puede hacer.

Escucha **solo en 127.0.0.1** y exige un token por sesión en `/api` y `/native`.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import socket
import subprocess
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

import httpx
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

from .discovery import ServerResolver, ensure_station, station_exists
from .proxy import Upstream, UpstreamError
from .settings import (
    ClientSettings,
    ROOT,
    UI_DIR,
    local_app_dir,
    normalize_server_url,
    save_local,
)

log = logging.getLogger(__name__)

T0 = time.time()
TOKEN_HEADER = "x-host-token"
NO_TOKEN_PREFIXES = ("/css/", "/js/", "/screens/", "/assets/", "/favicon")


# ─────────────────────────────────────── runtime ──────────────────────────

class HostRuntime:
    """Estado compartido entre el servidor local, la ventana y los agentes nativos."""

    def __init__(self, settings: ClientSettings, token: str) -> None:
        self.settings = settings
        self.token = token
        self.resolver = ServerResolver(settings)
        self.upstream = Upstream(self.resolver)
        self.started_at = time.time()

        self.kiosk: Any = None
        self.capture: Any = None
        self.monitor: Any = None
        self.hardware: Any = None
        self.journal: Any = None
        self.input: Any = None
        # impresión (gestor de impresión por archivo)
        self.print_jobs: Any = None
        self.print_analysis: Any = None
        self.print_watcher: Any = None
        self._print_config: dict[str, Any] | None = None
        self._print_config_at: float = 0.0
        self._print_config_source: str = "local"
        # juegos (catálogo del Game Menu Quick)
        self.games: Any = None
        self._client_config: dict[str, Any] | None = None
        self._client_config_at: float = 0.0
        self._client_config_source: str = "local"
        self.content_guard: Any = None
        self.tray: Any = None
        self.inactivity_watcher: Any = None
        # menú completo del dueño (puente window.api)
        self.menu_bridge: Any = None
        self.menu_close_requested = False
        self.menu_minimize_requested = False
        self.window_actions: dict[str, Callable[[Any], bool]] = {}
        self.station: dict[str, Any] = {
            "id": settings.station_id, "name": settings.effective_name,
        }
        self._capture_task: asyncio.Task | None = None
        self._station_task: asyncio.Task | None = None

    # ── ciclo de vida ────────────────────────────────────────────────────
    async def start(self) -> None:
        await self.upstream.start()
        self.resolver.on_change(self._on_server_found)
        await self.resolver.resolve_fast()
        self.resolver.start_background()
        self._station_task = asyncio.create_task(self._station_loop(), name="station")
        try:
            from .frame_server import start_frame_server  # type: ignore
            start_frame_server(self, int(getattr(self.settings, "frame_port", 9987) or 9987))
        except Exception:  # noqa: BLE001
            log.debug("vista previa desactivada", exc_info=True)
        if self.settings.demo:
            self._seed_demo_session()

    def _seed_demo_session(self) -> None:
        """Carga una sesión de ejemplo para poder recorrer la UI sin servidor.

        Solo en `--demo`. Usa un journal aparte (`demo_session.json`) para no
        tocar la sesión real de la PC.
        """
        journal = self.get_journal()
        if not journal:
            return
        load = getattr(journal, "load", None)
        if callable(load):
            try:
                if load():
                    return          # ya hay datos: no pisar
            except Exception:  # noqa: BLE001
                pass
        save = getattr(journal, "save", None)
        if not callable(save):
            return
        try:
            from datetime import datetime, timedelta, timezone
            started = datetime.now(timezone.utc) - timedelta(minutes=47)
            iso = started.isoformat()
            demo_user = {
                "id": 12,
                "username": "cliente_demo",
                "full_name": "Cliente Demo",
                "client_id": 12,
                "session_id": 9001,
                "station_id": self.station.get("id") or 1,
                "station_name": "PC-01",
                "tier": "gold",
                "tier_label": "Oro",
                "balance": 420.5,
                "points": 480,
                "status": "active",
                "started_at": iso,
                "rate_per_hour": 180.0,
                "round_to_minutes": 1,
            }
            save({
                "user": demo_user,
                "station_id": demo_user["station_id"],
                "started_at": iso,
                "active": True,
                "demo": True,
            })
            log.info("Sesión de DEMO cargada (Cliente Demo, 47 min, $180/h)")
        except Exception:  # noqa: BLE001
            log.warning("no se pudo preparar la sesión de demo", exc_info=True)

    async def stop(self) -> None:
        for task in (self._capture_task, self._station_task):
            if task:
                task.cancel()
                try:
                    await task
                except (asyncio.CancelledError, Exception):  # noqa: BLE001
                    pass
        # siempre restaurar el kiosco al salir (no dejar la PC bloqueada)
        if self.kiosk and self.kiosk is not False:
            fn = getattr(self.kiosk, "disable", None)
            if callable(fn):
                try:
                    try:
                        fn()
                    except TypeError:
                        fn(None)
                except Exception:  # noqa: BLE001
                    log.debug("no se pudo desactivar el kiosco", exc_info=True)
        for comp in (self.monitor, self.capture, self.input):
            if comp is None or comp is False:
                continue
            for meth in ("stop", "close", "shutdown", "release_all"):
                fn = getattr(comp, meth, None)
                if callable(fn):
                    try:
                        fn()
                    except Exception:  # noqa: BLE001
                        log.debug("error al detener %r", comp, exc_info=True)
                    if meth in ("stop", "close"):
                        break
        if self.print_watcher is not None and self.print_watcher is not False:
            try:
                self.print_watcher.stop()
            except Exception:  # noqa: BLE001
                log.debug("no se pudo detener el watcher de impresión", exc_info=True)
        if self.games is not None and self.games is not False:
            try:
                self.games.close(kill_games=False)  # no matar juegos al cerrar
            except Exception:  # noqa: BLE001
                log.debug("no se pudo cerrar el lanzador de juegos", exc_info=True)
        if self.menu_bridge is not None and self.menu_bridge is not False:
            try:
                self.menu_bridge.close()
            except Exception:  # noqa: BLE001
                log.debug("no se pudo cerrar el puente del menú", exc_info=True)
        await self.resolver.stop()
        await self.upstream.aclose()

    def _on_server_found(self, url: str) -> None:
        log.info("Servidor: %s", url)
        # el registro de estación se reintenta en el loop, no acá

    async def _station_loop(self) -> None:
        """Registra/verifica la estación; si falla reintenta cada 20 s.

        Además detecta el caso "el id guardado ya no existe en el servidor"
        (base reiniciada / estación borrada) y vuelve a registrar la PC.
        """
        while True:
            try:
                base = self.upstream.base
                if not base:
                    await _station_sleep(5)
                    continue
                async with httpx.AsyncClient() as client:
                    saved_id = int(self.settings.station_id or 0)
                    if saved_id > 0:
                        exists = await station_exists(client, base, saved_id)
                        if exists is False:
                            log.warning(
                                "La estación #%s guardada ya no existe en %s; "
                                "se vuelve a registrar.",
                                saved_id,
                                base,
                            )
                            self.settings.station_id = 0
                            self.settings.station_name = ""
                            save_local({"station_id": 0, "station_name": ""})
                    info = await ensure_station(client, base, self.settings)
                if info:
                    self.station = info
                    log.info("Estación registrada/verificada: %s (#%s)", info["name"], info["id"])
                    self._start_monitor_if_possible()
                    try:
                        await self._push_hardware(base)
                    except Exception:  # noqa: BLE001
                        log.debug("envío de hardware falló", exc_info=True)
                    try:
                        await self._push_heartbeat(base)
                    except Exception:  # noqa: BLE001
                        log.debug("latido falló", exc_info=True)
                    # Cada ciclo (60 s) se refresca el latido: así el servidor
                    # nunca marca la estación como apagada estando encendida.
                    for _ in range(4):
                        await _station_sleep(15)
                        try:
                            await self._push_heartbeat(base)
                        except Exception:  # noqa: BLE001
                            pass
                    continue
                log.warning(
                    "No se pudo registrar la estación en %s; reintento en 20 s.", base
                )
                await _station_sleep(20)
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001
                log.warning("registro de estación falló; reintento en 20 s", exc_info=True)
                await _station_sleep(20)

    async def _push_heartbeat(self, base: str) -> None:
        """Latido HTTP: la estación queda en línea aunque no haya monitor TCP."""
        station_id = int(self.station.get("id") or self.settings.station_id or 0)
        if station_id <= 0 or not base:
            return
        try:
            async with httpx.AsyncClient() as client:
                await client.post(f"{base}/api/stations/{station_id}/heartbeat", timeout=5.0)
        except Exception:  # noqa: BLE001 - el próximo ciclo reintenta
            log.debug("Latido falló", exc_info=True)

    async def _push_hardware(self, base: str) -> None:
        """Envía una lectura de hardware (con componentes) al servidor."""
        station_id = int(self.station.get("id") or self.settings.station_id or 0)
        if station_id <= 0 or not base:
            return
        hw = self.get_hardware()
        if hw is None:
            return
        data = await asyncio.to_thread(hw.collect)
        body = {
            "cpu_percent": float(data.get("cpu_percent") or 0),
            "ram_percent": float(data.get("ram_percent") or 0),
            "gpu_percent": 0.0,
            "cpu_temp": float(data.get("cpu_temp") or 0),
            "gpu_temp": float(data.get("gpu_temp") or 0),
            "lan_mbps": float(data.get("lan_mbps") or 0),
            "uptime_seconds": int(data.get("uptime_seconds") or 0),
            "details": {
                "cpu_name": data.get("cpu_name") or "",
                "gpu_name": data.get("gpu_name") or "",
                "motherboard": data.get("motherboard") or "",
                "monitor": data.get("monitor") or "",
                "keyboard": data.get("keyboard") or "",
                "mouse": data.get("mouse") or "",
                "os": data.get("os") or "",
                "hostname": data.get("hostname") or "",
                "ram_total_mb": data.get("ram_total_mb") or 0,
                "ram_used_mb": data.get("ram_used_mb") or 0,
                "disks": data.get("disks") or [],
            },
        }
        async with httpx.AsyncClient() as client:
            await client.post(
                f"{base}/api/stations/{station_id}/hardware-reading",
                json=body,
                timeout=5.0,
            )

    # ── componentes nativos (import perezoso y tolerante) ────────────────
    def get_kiosk(self) -> Any:
        if self.kiosk is None:
            try:
                from .kiosk import KioskGuard  # type: ignore
                reg = self.settings.kiosk.disable_taskmgr and not self.settings.dev
                try:
                    self.kiosk = KioskGuard(enable_registry=reg)
                except TypeError:
                    self.kiosk = KioskGuard()
                apply = getattr(self.kiosk, "apply", None) or getattr(self.kiosk, "apply_settings", None)
                if callable(apply):
                    s = self.settings.kiosk
                    apply({
                        "enabled": s.enabled,
                        "block_winkey": s.block_win,
                        "block_altf4": s.block_alt_f4,
                        "block_alttab": s.block_alt_tab,
                        "block_ctrl_esc": s.block_ctrl_esc,
                        "block_ctrl_shift_esc": s.block_ctrl_shift_esc,
                        "block_alt_esc": s.block_alt_esc,
                        "block_alt_space": s.block_alt_space,
                        "block_ctrl_alt_del": s.block_ctrl_alt_del,
                        "disable_taskmgr_registry": s.disable_taskmgr,
                        "always_on_top": s.always_on_top,
                        "always_behind": s.always_behind,
                        "respect_taskbar": s.respect_taskbar,
                        "cover_taskbar": s.cover_taskbar,
                        "minimize_to_taskbar": s.minimize_to_taskbar,
                        "minimize_action": s.minimize_action,
                        "block_minimize": s.block_minimize,
                        "block_close_button": s.block_close_button,
                        "fullscreen": s.fullscreen,
                        "hidden_drives": s.hidden_drives,
                    })
            except Exception:  # noqa: BLE001
                log.warning("Kiosco no disponible", exc_info=True)
                self.kiosk = False  # marcador: no reintentar
        return self.kiosk or None

    def get_content_guard(self) -> Any:
        if self.content_guard is None:
            try:
                from .content_guard import ContentGuard  # type: ignore

                self.content_guard = ContentGuard()
                self.content_guard.start()
            except Exception:  # noqa: BLE001
                log.warning("Guard de contenido no disponible", exc_info=True)
                self.content_guard = False
        return self.content_guard or None

    async def sync_content_guard_settings(self) -> None:
        """Mantiene al guard con la configuración remota (programas/palabras/archivos)."""
        if self.settings.demo or self.settings.dev:
            return
        for attempt in range(6):
            try:
                raw, _source = await self.get_client_config_raw(force=attempt > 0)
                payload = raw.get("client_runtime_options_json") if isinstance(raw, dict) else None
                data = json.loads(payload) if isinstance(payload, str) else payload
                if isinstance(data, dict):
                    guard = self.get_content_guard()
                    if guard is not None:
                        guard.update(data)
                    return
            except Exception:  # noqa: BLE001
                log.debug("No se pudo leer la configuración del guard", exc_info=True)
            await asyncio.sleep(2.0)

    def init_tray(self, icon_path: Any) -> None:
        if self.tray is not None or self.settings.demo or self.settings.dev:
            return
        try:
            from .tray import TrayIcon  # type: ignore

            self.tray = TrayIcon(self.set_window_mode, icon_path)
            self.tray.start()
            self.tray.set_visible("normal")
        except Exception:  # noqa: BLE001
            log.warning("Icono de bandeja no disponible", exc_info=True)
            self.tray = None

    def stop_tray(self) -> None:
        tray = self.tray
        self.tray = None
        if tray is not None:
            try:
                tray.stop()
            except Exception:  # noqa: BLE001
                log.debug("No se pudo cerrar el icono de bandeja", exc_info=True)

    def set_window_mode(self, mode: str) -> str:
        """Cambia el tamaño del dashboard y muestra/oculta el icono de bandeja."""
        mode = mode if mode in {"normal", "compact", "mini"} else "normal"
        kiosk = self.get_kiosk()
        if kiosk is not None:
            fn = getattr(kiosk, "set_window_mode", None)
            if callable(fn):
                try:
                    fn(mode)
                except Exception:  # noqa: BLE001
                    log.warning("No se pudo aplicar el modo de ventana", exc_info=True)
        try:
            from .window import evaluate_js
            script = (
                "window.__rgWindowMode ? window.__rgWindowMode(%r) : ("
                "document.documentElement.dataset.windowMode=%r,"
                "document.querySelector('.pn-screen')?.classList.toggle('is-compact', %r),"
                "document.querySelector('.pn-screen')?.classList.toggle('is-mini', %r),"
                "document.querySelector('.pn-compact')?.removeAttribute('hidden')"
                ")" % (mode, mode, mode == "compact", mode == "mini", mode == "compact")
            )
            evaluate_js(script)
        except Exception:  # noqa: BLE001
            log.debug("no se pudo avisar el modo a la UI", exc_info=True)
        if self.tray is not None:
            try:
                self.tray.set_visible(mode)
            except Exception:  # noqa: BLE001
                log.debug("No se pudo actualizar el icono de bandeja", exc_info=True)
        return mode

    def get_capture(self) -> Any:
        if self.settings.demo:
            return None          # en demo no se captura la pantalla
        if self.capture is None:
            try:
                from .capture import ScreenCapture  # type: ignore
                self.capture = ScreenCapture(
                    fps=self.settings.capture_fps,
                    quality=self.settings.capture_quality,
                    max_width=self.settings.capture_max_width,
                )
            except Exception:  # noqa: BLE001
                log.warning("Captura no disponible", exc_info=True)
                self.capture = False
        return self.capture or None

    def get_hardware(self) -> Any:
        if self.hardware is None:
            try:
                from .hardware import HardwareReader  # type: ignore
                self.hardware = HardwareReader()
            except Exception:  # noqa: BLE001
                log.warning("Hardware no disponible", exc_info=True)
                self.hardware = False
        return self.hardware or None

    def get_journal(self) -> Any:
        if self.journal is None:
            try:
                from .journal import SessionJournal  # type: ignore
                from .settings import local_app_dir
                # en demo se usa un journal aparte para no ensuciar el real
                path = (local_app_dir() / "sessions" / "demo_session.json"
                        if self.settings.demo else None)
                self.journal = SessionJournal(path) if path else SessionJournal()
            except Exception:  # noqa: BLE001
                log.warning("Journal no disponible", exc_info=True)
                self.journal = False
        return self.journal or None

    def get_input(self) -> Any:
        if self.settings.demo:
            return None          # en demo no se inyecta mouse/teclado
        if self.input is None:
            try:
                from .input_ctl import InputExecutor  # type: ignore
                self.input = InputExecutor(enabled=not self.settings.dev)
            except Exception:  # noqa: BLE001
                log.warning("Control de entrada no disponible", exc_info=True)
                self.input = False
        return self.input or None

    # ── impresión: componentes y config ──────────────────────────────────
    def get_print_jobs(self) -> Any:
        """Cola local persistente de trabajos de impresión."""
        if self.print_jobs is None:
            try:
                from .print_jobs import JobStore  # type: ignore

                self.print_jobs = JobStore()
            except Exception:  # noqa: BLE001
                log.warning("Cola de impresión no disponible", exc_info=True)
                self.print_jobs = False
        return self.print_jobs or None

    def get_print_analysis(self) -> Any:
        """Caché de análisis de archivos (evita reanalizar al recotizar)."""
        if self.print_analysis is None:
            try:
                from .print_analyzer import AnalysisCache  # type: ignore

                self.print_analysis = AnalysisCache()
            except Exception:  # noqa: BLE001
                log.warning("Caché de análisis de impresión no disponible", exc_info=True)
                self.print_analysis = False
        return self.print_analysis or None

    def get_print_watcher(self) -> Any:
        """Watcher opcional de la cola del spooler (se crea bajo demanda)."""
        if self.print_watcher is None:
            store = self.get_print_jobs()
            if store is None:
                return None
            try:
                from .print_jobs import PrintQueueWatcher  # type: ignore

                self.print_watcher = PrintQueueWatcher(
                    store,
                    config_provider=self.print_config_snapshot,
                    station_id=self.station.get("id") or self.settings.station_id,
                    station_name=self.station.get("name") or self.settings.effective_name,
                )
            except Exception:  # noqa: BLE001
                log.warning("Watcher de impresión no disponible", exc_info=True)
                self.print_watcher = False
        return self.print_watcher or None

    def print_config_snapshot(self) -> dict[str, Any]:
        """Última config de impresión cargada (sync, para el watcher)."""
        if self._print_config is not None:
            return self._print_config
        try:
            from . import print_pricing  # type: ignore

            return print_pricing.ensure_config({})
        except Exception:  # noqa: BLE001
            log.debug("No se pudo obtener config de impresión por defecto", exc_info=True)
            return {}

    async def get_print_config(self, *, force: bool = False) -> tuple[dict[str, Any], str]:
        """Config de impresión con caché de 60 s.

        Returns:
            (config cargada en formato print_system, "server" | "local").
        """
        now = time.monotonic()
        if not force and self._print_config is not None and now - self._print_config_at < 60.0:
            return self._print_config, self._print_config_source
        from . import print_pricing  # type: ignore

        raw: dict[str, Any] = {}
        source = "local"
        try:
            payload = await self.upstream.json("GET", "/api/config/")
            if isinstance(payload, dict):
                candidate = payload.get("config") if isinstance(payload.get("config"), dict) else payload
                if isinstance(candidate, dict) and candidate:
                    raw = candidate
                    source = "server"
        except Exception:  # noqa: BLE001 - sin servidor se usan los defaults locales
            log.debug("config de impresión local (servidor no disponible)", exc_info=True)
            raw = {}
            source = "local"
        loaded = print_pricing.ensure_config(raw)
        self._print_config = loaded
        self._print_config_at = now
        self._print_config_source = source
        return loaded, source

    # ── juegos: lanzador por catálogo ────────────────────────────────────
    def get_games(self) -> Any:
        """Lanzador de juegos (catálogo remoto + caché local)."""
        if self.games is None:
            try:
                from .games import GameLauncher  # type: ignore

                root = str(getattr(self.settings, "games_root", "") or "") or r"C:\Juegos"
                self.games = GameLauncher(
                    default_root=root,
                    prefer_webview=not self.settings.browser,
                )
            except Exception:  # noqa: BLE001
                log.warning("Lanzador de juegos no disponible", exc_info=True)
                self.games = False
        return self.games or None

    # ── menú completo (puente window.api) ────────────────────────────────
    def get_menu_bridge(self) -> Any:
        """Puente del menú (estado, player*, saves, eventos, layout)."""
        if self.menu_bridge is None:
            try:
                from .menu_bridge import MenuBridge  # type: ignore

                self.menu_bridge = MenuBridge()
                launcher = self.get_games()

                def _running() -> list[dict[str, Any]]:
                    return launcher.running() if launcher is not None else []

                def _autosave_interval() -> float | None:
                    try:
                        from .menu_bridge import MenuBridge

                        config = MenuBridge.parse_config(self._client_config or {})
                    except Exception:  # noqa: BLE001
                        return None
                    saves = config.get("playerSaves") if isinstance(config, dict) else None
                    if not isinstance(saves, dict) or not saves.get("autoSave"):
                        return None
                    minutes = float(saves.get("autoCaptureMinutes") or 10)
                    return max(60.0, minutes * 60.0)

                self.menu_bridge.start_watcher(
                    _running, autosave_interval_fn=_autosave_interval
                )
            except Exception:  # noqa: BLE001
                log.warning("Puente del menú no disponible", exc_info=True)
                self.menu_bridge = False
        return self.menu_bridge or None

    def session_client_user(self) -> dict[str, Any] | None:
        """Cliente de la sesión actual según el journal local (o None)."""
        journal = self.get_journal()
        if journal is None:
            return None
        try:
            data = journal.load() or {}
        except Exception:  # noqa: BLE001
            log.debug("no se pudo leer el journal para el menú", exc_info=True)
            return None
        user = data.get("user") if isinstance(data, dict) else None
        return user if isinstance(user, dict) else None

    def invalidate_client_config(self) -> None:
        """Fuerza a reconsultar `/api/config/` en la próxima llamada."""
        self._client_config_at = 0.0

    async def sync_remote_kiosk_settings(self) -> None:
        """Aplica al kiosco la configuración de Seguridad Kiosco del servidor.

        El cliente puede arrancar antes que el servidor; se reintenta unas veces.
        Se aplica en caliente sobre la ventana ya abierta.
        """
        if self.settings.demo or self.settings.dev:
            return
        for attempt in range(8):
            try:
                raw, _source = await self.get_client_config_raw(force=attempt > 0)
                payload = raw.get("client_runtime_options_json") if isinstance(raw, dict) else None
                data = json.loads(payload) if isinstance(payload, str) else payload
                kiosk = data.get("kiosk_security") if isinstance(data, dict) else None
                drive_hiding = data.get("drive_hiding") if isinstance(data, dict) else None
                if isinstance(kiosk, dict) or isinstance(drive_hiding, dict):
                    guard = self.get_kiosk()
                    if guard is not None and guard is not False:
                        settings = dict(kiosk or {})
                        settings.setdefault("enabled", True)
                        if isinstance(drive_hiding, dict):
                            settings["hidden_drives"] = [
                                str(letter).strip().upper()
                                for letter in (drive_hiding.get("letters") or [])
                                if len(str(letter).strip()) == 1
                            ]
                        guard.apply(settings)
                        log.info("Kiosco actualizado desde la configuración del servidor")
                    return
            except Exception:  # noqa: BLE001 - arrancar nunca debe fallar por esto
                log.debug("No se pudo leer la configuración remota del kiosco", exc_info=True)
            await asyncio.sleep(2.0)

    async def get_client_config_raw(self, *, force: bool = False) -> tuple[dict[str, Any], str]:
        """Config cruda del servidor (`/api/config/`) con caché de 60 s.

        Devuelve (dict de config, "server" | "local"). Si el servidor no
        responde, el dict queda vacío y cada consumidor usa su propio fallback.
        """
        now = time.monotonic()
        if self.settings.demo:
            # En demo no hay servidor: los juegos/menú salen de demo_api.
            try:
                from .demo_api import demo_config  # type: ignore

                return dict(demo_config()), "demo"
            except Exception:  # noqa: BLE001 - sin demo_api se degrada
                return {}, "local"
        if not force and self._client_config is not None and now - self._client_config_at < 60.0:
            return self._client_config, self._client_config_source
        raw: dict[str, Any] = {}
        source = "local"
        try:
            payload = await self.upstream.json("GET", "/api/config/")
            if isinstance(payload, dict):
                candidate = (
                    payload.get("config") if isinstance(payload.get("config"), dict) else payload
                )
                if isinstance(candidate, dict) and candidate:
                    raw = candidate
                    source = "server"
        except Exception:  # noqa: BLE001 - sin servidor se usa la caché local
            log.debug("config cruda del cliente no disponible", exc_info=True)
        self._client_config = raw
        self._client_config_at = now
        self._client_config_source = source
        return raw, source

    def _start_monitor_if_possible(self) -> None:
        if self.settings.demo:
            return              # en demo no se abre el canal de monitoreo
        if self.monitor or not self.upstream.base:
            return
        try:
            from .monitor import MonitorClient  # type: ignore
            base = self.upstream.base
            host = base.split("//", 1)[-1].split("/")[0].split(":")[0]
            station = self.station.get("id") or self.settings.station_id
            self.monitor = MonitorClient(
                server_host=host,
                port=self.settings.monitor_port,
                station_id=str(station),
                station_name=str(self.station.get("name") or self.settings.effective_name),
                on_start_view=self._on_start_view,
                on_start_control=self._on_start_control,
                on_stop=self._on_monitor_stop,
                on_input=self._on_input,
                on_connect=lambda: log.info("Monitor remoto conectado"),
                on_disconnect=lambda: log.info("Monitor remoto desconectado"),
            )
            start = getattr(self.monitor, "start", None)
            if callable(start):
                start()
                log.info("Monitor remoto conectando a %s:%s", host, self.settings.monitor_port)
        except Exception:  # noqa: BLE001
            log.warning("Monitor remoto no disponible", exc_info=True)
            self.monitor = None

    # ── eventos del admin remoto ─────────────────────────────────────────
    def _on_start_view(self, profile: dict[str, Any] | None) -> None:
        self._capture_configure(profile)
        self._capture_loop_start()

    def _on_start_control(self, profile: dict[str, Any] | None) -> None:
        self._capture_configure(profile)
        self._capture_loop_start()

    def _on_monitor_stop(self) -> None:
        self._capture_loop_stop()

    def _on_input(self, command: dict[str, Any] | None) -> None:
        ex = self.get_input()
        if not ex or not command:
            return
        handle = getattr(ex, "handle", None)
        if callable(handle):
            try:
                handle(command)
            except Exception:  # noqa: BLE001
                log.debug("comando de entrada falló", exc_info=True)

    def _capture_configure(self, profile: dict[str, Any] | None) -> None:
        cap = self.get_capture()
        if not cap or not profile:
            return
        configure = getattr(cap, "configure", None)
        if not callable(configure):
            return
        try:
            configure(
                fps=profile.get("fps"),
                quality=profile.get("quality"),
                max_width=profile.get("max_width") or profile.get("width"),
            )
        except TypeError:
            try:
                configure(profile)
            except Exception:  # noqa: BLE001
                log.debug("configure de captura falló", exc_info=True)
        except Exception:  # noqa: BLE001
            log.debug("configure de captura falló", exc_info=True)

    def _capture_loop_start(self) -> None:
        cap = self.get_capture()
        if not cap:
            return
        start = getattr(cap, "start", None)
        if callable(start):
            try:
                start()
            except Exception:  # noqa: BLE001
                log.debug("no se pudo iniciar la captura", exc_info=True)
        if self._capture_task is None or self._capture_task.done():
            self._capture_task = asyncio.create_task(self._capture_loop(), name="capture-loop")

    def _capture_loop_stop(self) -> None:
        if self._capture_task and not self._capture_task.done():
            self._capture_task.cancel()
        self._capture_task = None
        cap = self.capture if self.capture is not False else None
        stop = getattr(cap, "stop", None)
        if callable(stop):
            try:
                stop()
            except Exception:  # noqa: BLE001
                log.debug("no se pudo detener la captura", exc_info=True)

    async def _capture_loop(self) -> None:
        """Bombea frames al admin mientras haya una sesión de monitoreo abierta.

        `send_frame(jpeg, width, height, quality)` es la firma del MonitorClient.
        """
        mon = self.monitor
        if not mon:
            return
        while True:
            cap = self.capture if self.capture is not False else None
            grab = getattr(cap, "grab_jpeg", None)
            if not callable(grab):
                await asyncio.sleep(0.5)
                continue
            profile = getattr(mon, "profile", None) or {}
            fps = float(profile.get("fps") or self.settings.capture_fps or 3)
            fps = max(0.5, min(10.0, fps))
            await asyncio.sleep(1.0 / fps)
            try:
                frame = await asyncio.to_thread(grab)
            except Exception:  # noqa: BLE001
                log.debug("frame falló", exc_info=True)
                continue
            if not frame:
                continue
            size = getattr(cap, "frame_size", None) or (0, 0)
            try:
                width, height = int(size[0]), int(size[1])
            except (TypeError, IndexError, ValueError):
                width, height = 0, 0
            quality = int(profile.get("quality") or self.settings.capture_quality or 55)
            sender = getattr(mon, "send_frame", None)
            if callable(sender):
                try:
                    sender(frame, width, height, quality)
                except TypeError:
                    try:
                        sender(frame)
                    except Exception:  # noqa: BLE001
                        log.debug("envío de frame falló", exc_info=True)
                except Exception:  # noqa: BLE001
                    log.debug("envío de frame falló", exc_info=True)

    # ── estado ───────────────────────────────────────────────────────────
    def status(self) -> dict[str, Any]:
        mon = self.monitor if self.monitor is not False else None
        cap = self.capture if self.capture is not False else None
        idle = 0.0
        try:
            from .activity import seconds_since_input  # type: ignore
            idle = float(seconds_since_input())
        except Exception:  # noqa: BLE001
            idle = 0.0
        return {
            "kiosk_active": bool(getattr(self.kiosk, "is_active", False)),
            "monitor_connected": bool(getattr(mon, "is_connected", False)),
            "capturing": bool(getattr(cap, "is_running", False)),
            "uptime_s": round(time.time() - self.started_at, 1),
            "idle_s": round(idle, 1),
            "server_reachable": self.resolver.reachable and bool(self.upstream.base),
            "server": self.upstream.base,
            "station": self.station,
            "version": self.settings.public()["version"],
            "demo": bool(self.settings.demo),
            "menu_close_requested": bool(self.menu_close_requested),
            "menu_minimize_requested": bool(self.menu_minimize_requested),
        }


# ────────────────────────────────── aplicación ────────────────────────────

def create_app(runtime: HostRuntime) -> FastAPI:
    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        await runtime.start()
        try:
            if not runtime.settings.demo and not runtime.settings.dev:
                asyncio.create_task(runtime.sync_remote_kiosk_settings(), name="kiosk-remote-settings")
                guard = runtime.get_content_guard()
                if guard is not None:
                    guard.set_active(bool(runtime.settings.kiosk.enabled))
                asyncio.create_task(runtime.sync_content_guard_settings(), name="content-guard-settings")
                from .inactivity import InactivityWatcher  # type: ignore
                runtime.inactivity_watcher = InactivityWatcher(runtime)
                runtime.inactivity_watcher.start()
            yield
        finally:
            if runtime.inactivity_watcher is not None:
                try:
                    await runtime.inactivity_watcher.stop()
                except Exception:  # noqa: BLE001
                    pass
                runtime.inactivity_watcher = None
            guard = runtime.content_guard
            if guard and guard is not False:
                try:
                    guard.stop()
                except Exception:  # noqa: BLE001
                    pass
            await runtime.stop()

    app = FastAPI(title="Ranch-Geek Client Host", version="2.0", lifespan=lifespan,
                  docs_url=None, redoc_url=None, openapi_url=None)

    # ── autenticación del token local ────────────────────────────────────
    @app.middleware("http")
    async def _auth(request: Request, call_next):
        path = request.url.path
        if path == "/hostz" or path.startswith(NO_TOKEN_PREFIXES):
            return await call_next(request)
        # Solo en modo dev: permite probar la ventana desde una consola local.
        if runtime.settings.dev and path.startswith("/native/window/"):
            return await call_next(request)
        if path.startswith(("/api/", "/native")):
            token = request.headers.get(TOKEN_HEADER) or request.query_params.get("t")
            if token != runtime.token:
                return JSONResponse({"detail": "Token de host inválido"}, status_code=403)
        response = await call_next(request)
        if path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        elif not path.startswith(("/native", "/hostz")):
            # La UI se sirve SIEMPRE sin caché: al actualizar el cliente, el
            # WebView no debe reutilizar HTML/CSS/JS viejos.
            response.headers["Cache-Control"] = "no-store, must-revalidate"
            response.headers["Pragma"] = "no-cache"
            response.headers["Expires"] = "0"
        return response

    # ── errores del upstream en JSON (nunca un stacktrace en la UI) ──────
    @app.exception_handler(UpstreamError)
    async def _upstream_error(_request: Request, exc: UpstreamError):
        status = exc.status if 400 <= exc.status < 600 else 502
        return JSONResponse({"detail": exc.detail}, status_code=status)

    # ── diagnóstico ──────────────────────────────────────────────────────
    @app.get("/hostz")
    async def hostz():
        return {
            "ok": True,
            "version": runtime.settings.public()["version"],
            "uptime_s": round(time.time() - T0, 1),
            "server": runtime.upstream.base or None,
            "station": runtime.station,
        }

    # ── proxy de la API ──────────────────────────────────────────────────
    @app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
    async def api_proxy(path: str, request: Request):
        raw = b""
        if request.method in ("POST", "PUT", "PATCH", "DELETE"):
            raw = await request.body()

        # MODO DEMO: simular localmente los logins/sesiones antes de ir al proxy.
        # En dev/prod (`settings.demo` False) esta rama no se ejecuta: el proxy
        # sigue comportándose exactamente igual que siempre.
        if runtime.settings.demo:
            from .demo_api import handle_demo_api, parse_request_body  # type: ignore

            demo_response = handle_demo_api(
                runtime,
                request.method,
                path,
                dict(request.query_params),
                parse_request_body(raw, request.headers.get("content-type", "")),
            )
            if demo_response is not None:
                status_code, demo_payload = demo_response
                log.debug("MODO DEMO: %s /api/%s local", request.method, path)
                return JSONResponse(demo_payload, status_code=status_code)

        body = None
        if request.method in ("POST", "PUT", "PATCH", "DELETE"):
            if raw:
                ctype = request.headers.get("content-type", "")
                if "application/json" in ctype:
                    import json
                    try:
                        body = json.loads(raw)
                    except ValueError:
                        body = None
                else:
                    return JSONResponse({"detail": "Solo se acepta application/json"}, status_code=415)
        resp = await runtime.upstream.request(
            request.method,
            f"/api/{path}",
            params=dict(request.query_params),
            json_body=body,
            headers=dict(request.headers),
        )
        passthrough = {
            k: v for k, v in resp.headers.items()
            if k.lower() not in ("content-encoding", "content-length", "transfer-encoding",
                                "connection", "keep-alive", "set-cookie")
        }
        return Response(content=resp.content, status_code=resp.status_code,
                        headers=passthrough, media_type=resp.headers.get("content-type"))

    # ── proxy de binarios (avatares, fondos, videos) ─────────────────────
    async def _binary_proxy(upstream_path: str, request: Request,
                            *, cache_control: str | None = None):
        """Reenvía GET binarios preservando Range/If-Range y respuestas 206."""
        try:
            up = await runtime.upstream.stream(
                upstream_path, headers=dict(request.headers)
            )
        except UpstreamError as exc:
            return JSONResponse({"detail": exc.detail}, status_code=exc.status)

        passthrough = {}
        for key in ("content-length", "content-range", "accept-ranges",
                    "cache-control", "etag", "last-modified",
                    "content-disposition"):
            value = up.headers.get(key)
            if value is not None:
                passthrough[key] = value
        if cache_control:
            passthrough.setdefault("Cache-Control", cache_control)
        ctype = up.headers.get("content-type") or "application/octet-stream"

        async def gen():
            try:
                async for chunk in up.aiter_bytes(64 * 1024):
                    yield chunk
            finally:
                await up.aclose()

        return StreamingResponse(gen(), status_code=up.status_code,
                                 media_type=ctype, headers=passthrough)

    @app.get("/media/{path:path}")
    async def media_proxy(path: str, request: Request):
        return await _binary_proxy("/" + path.lstrip("/"), request,
                                   cache_control="public, max-age=300")

    # ── proxy de estáticos del servidor (productos, avatares, video) ────
    @app.get("/static/{path:path}")
    async def static_proxy(path: str, request: Request):
        """Expone /static/products, /static/avatars y /static/media del servidor."""
        # En MODO DEMO no hay servidor: servir la foto de cafetería del fixture.
        if runtime.settings.demo and path.startswith("products/"):
            base_dir = (ROOT / "demo_media").resolve()
            candidate = (base_dir / path.replace("\\", "/")).resolve()
            try:
                candidate.relative_to(base_dir)
            except ValueError:
                candidate = None
            if candidate is not None and candidate.is_file():
                return FileResponse(str(candidate), headers={
                    "Cache-Control": "public, max-age=300",
                })
        return await _binary_proxy(f"/static/{path}", request)

    # ── proxy del WebSocket ──────────────────────────────────────────────
    @app.websocket("/ws")
    async def ws_proxy(ws: WebSocket):
        if ws.query_params.get("t") != runtime.token:
            await ws.close(code=4403)
            return
        try:
            url = runtime.upstream.ws_url(runtime.station.get("id") or runtime.settings.station_id)
        except UpstreamError:
            await ws.close(code=1011)
            return
        await ws.accept()

        try:
            import websockets  # type: ignore
        except ImportError:
            await ws.close(code=1011)
            return

        try:
            async with websockets.connect(url, ping_interval=20, ping_timeout=15,
                                          max_size=2 ** 20) as up:
                async def up_to_ui():
                    try:
                        async for msg in up:
                            if isinstance(msg, bytes):
                                await ws.send_bytes(msg)
                            else:
                                await ws.send_text(msg)
                    except Exception:  # noqa: BLE001
                        pass

                pump = asyncio.create_task(up_to_ui())
                try:
                    while True:
                        data = await ws.receive_text()
                        await up.send(data)
                except WebSocketDisconnect:
                    pass
                finally:
                    pump.cancel()
        except Exception:  # noqa: BLE001
            log.debug("WebSocket upstream cerrado", exc_info=True)
            try:
                await ws.close()
            except RuntimeError:
                pass

    # ── comandos nativos ─────────────────────────────────────────────────
    @app.get("/native/config")
    async def native_config():
        public = runtime.settings.public()
        public["station"] = runtime.station
        return public

    @app.get("/native/status")
    async def native_status():
        return runtime.status()

    # ── conexión con el servidor y registro de la estación ───────────────
    @app.get("/native/server")
    async def native_server_status():
        """Estado de la conexión y del registro de esta PC."""
        settings = runtime.settings
        station_id = int(settings.station_id or 0)
        server_url = str(
            settings.server_url or runtime.resolver.current or runtime.upstream.base or ""
        ).rstrip("/")
        online = bool(server_url) and bool(runtime.resolver.reachable)
        station = (
            {"id": station_id, "name": settings.effective_name}
            if station_id > 0
            else None
        )
        return {
            "ok": True,
            "server_url": server_url,
            "online": online,
            "station": station,
            "registered": station_id > 0,
            "config_source": runtime.resolver.source,
            "error": "" if online else (
                "Servidor no configurado" if not server_url else "Sin conexión con el servidor"
            ),
            "detected": runtime.resolver.detected_servers(),
        }

    @app.post("/native/server")
    async def native_server_set(payload: dict):
        """Fija la URL del servidor (persistida) y prueba `/api/health`."""
        raw = str(payload.get("url") or "").strip()
        if not raw:
            return JSONResponse({"ok": False, "error": "Falta la URL del servidor."}, status_code=400)
        try:
            url = normalize_server_url(raw)
        except ValueError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
        try:
            save_local({"server_url": url})
        except Exception:  # noqa: BLE001
            log.warning("No se pudo guardar la URL del servidor en el archivo local", exc_info=True)
        runtime.settings.server_url = url
        runtime.resolver.set_manual(url)
        health = await _health_check(url, timeout=3.0)
        runtime.resolver.reachable = bool(health.get("ok"))
        if health.get("ok"):
            log.info("Servidor configurado: %s (online, %sms)", url, health.get("latency_ms"))
            return {"ok": True, "server_url": url, "online": True}
        log.warning(
            "Servidor configurado: %s (sin respuesta: %s)", url, health.get("error")
        )
        return {
            "ok": True,
            "server_url": url,
            "online": False,
            "error": health.get("error") or "El servidor no responde.",
        }

    @app.post("/native/station/register")
    async def native_station_register(payload: dict | None = None):
        """Hace el checkin contra el servidor y guarda station_id/name."""
        requested = str((payload or {}).get("name") or "").strip()
        name = requested or runtime.settings.effective_name
        if not name:
            return JSONResponse(
                {"ok": False, "error": "El nombre de la estación no puede estar vacío."},
                status_code=400,
            )
        if len(name) > 64:
            return JSONResponse(
                {"ok": False, "error": "El nombre no puede superar los 64 caracteres."},
                status_code=400,
            )
        base = runtime.upstream.base
        if not base:
            return JSONResponse(
                {"ok": False, "error": "Sin conexión con el servidor"}, status_code=503
            )
        previous_id = int(runtime.settings.station_id or 0)
        try:
            async with httpx.AsyncClient() as client:
                info = await ensure_station(client, base, runtime.settings, name=name)
        except Exception:  # noqa: BLE001 - nunca tumbar el host por el registro
            log.warning("Registro manual de estación falló", exc_info=True)
            info = None
        if not info:
            return JSONResponse(
                {
                    "ok": False,
                    "error": "No se pudo registrar la estación en el servidor.",
                },
                status_code=502,
            )
        runtime.station = info
        created = previous_id <= 0 or int(info.get("id") or 0) != previous_id
        log.info(
            "Estación registrada manualmente: %s (#%s) created=%s",
            info.get("name"),
            info.get("id"),
            created,
        )
        return {
            "ok": True,
            "station": {"id": info.get("id"), "name": info.get("name")},
            "created": bool(created),
        }

    @app.post("/native/station/reset")
    async def native_station_reset():
        """Borra el station_id local para volver a registrar la PC."""
        try:
            save_local({"station_id": 0, "station_name": ""})
        except Exception:  # noqa: BLE001
            log.warning("No se pudo borrar el station_id local", exc_info=True)
        runtime.settings.station_id = 0
        runtime.settings.station_name = ""
        runtime.station = {"id": 0, "name": runtime.settings.effective_name}
        log.info("Registro local de estación borrado (station_id=0)")
        return {"ok": True}

    @app.post("/native/connection/test")
    async def native_connection_test(payload: dict | None = None):
        """Prueba `GET {url}/api/health` sin guardar nada."""
        raw = str((payload or {}).get("url") or "").strip()
        if raw:
            try:
                url = normalize_server_url(raw)
            except ValueError as exc:
                return JSONResponse(
                    {"ok": False, "error": str(exc)}, status_code=400
                )
        else:
            url = str(
                runtime.settings.server_url
                or runtime.resolver.current
                or runtime.upstream.base
                or ""
            ).rstrip("/")
            if not url:
                return JSONResponse(
                    {"ok": False, "error": "No hay una URL de servidor configurada."},
                    status_code=400,
                )
            try:
                url = normalize_server_url(url)
            except ValueError:
                pass
        health = await _health_check(url, timeout=3.0)
        result: dict[str, Any] = {
            "ok": bool(health.get("ok")),
            "server_url": url,
            "latency_ms": health.get("latency_ms"),
        }
        version = str(health.get("version") or "").strip()
        if version:
            result["version"] = version
        if not health.get("ok"):
            result["error"] = health.get("error") or "El servidor no respondió."
        return result

    @app.post("/native/update-client")
    async def native_update_client(payload: dict):
        """Descarga el instalador del servidor y lo ejecuta en modo silencioso."""
        url = str(payload.get("url") or "").strip()
        expected = str(payload.get("sha256") or "").strip().lower()
        force = bool(payload.get("force"))
        if not url.startswith(("http://", "https://")):
            return JSONResponse({"ok": False, "error": "URL inválida"}, status_code=400)
        # Anti-degradación: solo se instala si el paquete es MÁS NUEVO que el
        # cliente instalado (por fecha de compilación), salvo que se fuerce.
        try:
            package_mtime = int(payload.get("package_mtime") or 0)
            local_mtime = int(Path(sys.executable).resolve().stat().st_mtime)
            if package_mtime and not force and package_mtime <= local_mtime + 5:
                log.info(
                    "Actualización ignorada: el paquete (%s) no es más nuevo que el cliente (%s)",
                    package_mtime, local_mtime,
                )
                return {
                    "ok": True,
                    "skipped": True,
                    "reason": "El cliente ya está al día (el paquete no es más nuevo).",
                    "package_mtime": package_mtime,
                    "local_mtime": local_mtime,
                }
        except OSError:
            log.debug("No se pudo comparar fechas del paquete", exc_info=True)
        # El servidor arma la URL con el host que usó el ADMIN para entrar (puede
        # ser una IP de VPN/Tailscale que el cliente no alcanza). Se reescribe al
        # host del servidor que ESTE cliente tiene configurado.
        try:
            from urllib.parse import urlsplit, urlunsplit

            own_base = str(getattr(runtime.upstream, "base", "") or runtime.settings.server_url or "").strip()
            if own_base.startswith(("http://", "https://")):
                own = urlsplit(own_base)
                target = urlsplit(url)
                if own.netloc and target.netloc and own.netloc.lower() != target.netloc.lower():
                    fixed = urlunsplit((own.scheme or "http", own.netloc, target.path, target.query, ""))
                    log.info("Actualización: se cambia %s por %s (host del servidor del cliente)", url, fixed)
                    url = fixed
        except Exception:  # noqa: BLE001
            log.debug("No se pudo reescribir la URL de actualización", exc_info=True)
        # Vía preferida: tarea programada elevada. No pide UAC y sobrevive al
        # cierre del cliente actual.
        meta = local_app_dir() / "update.json"
        script = (
            Path(sys.executable).resolve().parent / "client_update.ps1"
            if getattr(sys, "frozen", False)
            else ROOT / "client_update.ps1"
        )
        log.info(
            "Actualización pedida: url=%s sha256=%s script=%s (%s)",
            url,
            (expected or "(sin hash)")[:16],
            script,
            "ok" if script.is_file() else "FALTA",
        )
        try:
            meta.write_text(json.dumps({
                "url": url,
                "sha256": expected,
                "version": payload.get("version") or "1.1.1",
            }), encoding="utf-8")
            if script.is_file():
                # Si una ejecución anterior quedó colgada, la tarea se niega a
                # arrancar ("está ejecutándose actualmente"). Se termina primero.
                try:
                    subprocess.run(
                        ["schtasks.exe", "/End", "/TN", "RanchGeekClienteUpdate"],
                        capture_output=True,
                        timeout=10,
                    )
                except Exception:  # noqa: BLE001
                    log.debug("No se pudo terminar la tarea de actualización", exc_info=True)
                result = subprocess.run(
                    ["schtasks.exe", "/Run", "/TN", "RanchGeekClienteUpdate"],
                    capture_output=True,
                    timeout=15,
                )
                log.info(
                    "Tarea de actualización: exit=%s salida=%s",
                    result.returncode,
                    (result.stdout or result.stderr or b"").decode("utf-8", "replace").strip()[:200],
                )
                if result.returncode == 0:
                    return {"ok": True, "task": True, "queued": True}
                # La tarea no existe (cliente instalado con un build viejo): se
                # ejecuta el mismo script a mano para no quedarse sin actualizar.
                log.warning("No se pudo lanzar la tarea; ejecutando %s directamente", script)
                subprocess.Popen(
                    [
                        "powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass",
                        "-File", str(script),
                    ],
                    close_fds=True,
                )
                return {"ok": True, "task": False, "queued": True}
            log.warning("No está %s; se usa el instalador directo", script)
        except Exception:  # noqa: BLE001
            log.warning("No se pudo iniciar la tarea de actualización; se usa el instalador directo", exc_info=True)

        folder = local_app_dir() / "updates"
        folder.mkdir(parents=True, exist_ok=True)
        dest = folder / "RanchGeek-Setup.exe"
        tmp = dest.with_suffix(".part")
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(600.0), follow_redirects=True) as client:
                async with client.stream("GET", url) as response:
                    response.raise_for_status()
                    digest = hashlib.sha256()
                    with tmp.open("wb") as fh:
                        async for chunk in response.aiter_bytes(1024 * 1024):
                            fh.write(chunk)
                            digest.update(chunk)
            if expected and digest.hexdigest().lower() != expected:
                tmp.unlink(missing_ok=True)
                return JSONResponse(
                    {"ok": False, "error": "El archivo descargado no coincide con la versión esperada."},
                    status_code=400,
                )
            tmp.replace(dest)
        except Exception as exc:  # noqa: BLE001
            tmp.unlink(missing_ok=True)
            log.warning("No se pudo descargar la actualización", exc_info=True)
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=502)

        app_root = Path(sys.executable).resolve().parent.parent if getattr(sys, "frozen", False) else ROOT
        lock = local_app_dir() / "update.lock"
        try:
            lock.write_text("updating\n", encoding="utf-8")
        except OSError:
            pass
        args = [
            str(dest),
            "/VERYSILENT",
            "/SUPPRESSMSGBOXES",
            "/NORESTART",
            "/COMPONENTS=cliente",
            f"/DIR={app_root}",
        ]
        try:
            subprocess.Popen(
                args,
                close_fds=True,
                creationflags=getattr(subprocess, "DETACHED_PROCESS", 0)
                | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0),
            )
        except Exception as exc:  # noqa: BLE001
            try:
                lock.unlink(missing_ok=True)
            except OSError:
                pass
            log.warning("No se pudo iniciar el instalador de actualización", exc_info=True)
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)
        return {"ok": True, "started": True, "path": str(dest)}

    @app.post("/native/window/cover")
    async def native_window_cover(payload: dict):
        kiosk = runtime.get_kiosk()
        if kiosk is None:
            return JSONResponse({"ok": False, "error": "kiosco no disponible"}, status_code=501)
        enabled = payload.get("enabled")
        if enabled is not None:
            enabled = bool(enabled)
        try:
            kiosk.set_cover(enabled)
        except Exception as exc:  # noqa: BLE001
            log.warning("No se pudo aplicar cobertura de barra", exc_info=True)
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)
        return {"ok": True}

    @app.get("/native/window/mode")
    async def native_window_mode_get():
        kiosk = runtime.get_kiosk()
        mode = getattr(kiosk, "window_mode", "normal") if kiosk else "normal"
        # Qué debe hacer el botón "Minimizar" del dashboard compacto (lo elige
        # el administrador en Seguridad del cliente).
        action = "mini"
        if kiosk is not None:
            settings = getattr(kiosk, "settings", None)
            if isinstance(settings, dict):
                action = str(settings.get("minimize_action") or "mini").strip().lower()
        return {"ok": True, "mode": mode, "minimize_action": action}


    def _kiosk_hide() -> bool:
        """Oculta el dashboard durante la prueba/lanzamiento (SW_HIDE)."""
        try:
            import ctypes

            kiosk = runtime.get_kiosk()
            hwnd = getattr(kiosk, "_hwnd", None) if kiosk is not None else None
            if not hwnd:
                return False
            ctypes.windll.user32.ShowWindow(ctypes.c_void_p(int(hwnd)), 0)  # SW_HIDE
            log.info("Dashboard oculto para la prueba")
            return True
        except Exception:  # noqa: BLE001
            log.debug("No se pudo ocultar el dashboard", exc_info=True)
            return False

    def _kiosk_show() -> bool:
        try:
            import ctypes

            kiosk = runtime.get_kiosk()
            hwnd = getattr(kiosk, "_hwnd", None) if kiosk is not None else None
            if not hwnd:
                return False
            ctypes.windll.user32.ShowWindow(ctypes.c_void_p(int(hwnd)), 9)  # SW_RESTORE
            try:
                kiosk = runtime.get_kiosk()
                cover = getattr(kiosk, "set_cover", None) if kiosk is not None else None
                if callable(cover):
                    cover(True)   # el bloqueo vuelve a tapar la barra de tareas
            except Exception:  # noqa: BLE001
                log.debug("set_cover(True) falló", exc_info=True)
            ctypes.windll.user32.SetWindowPos(ctypes.c_void_p(int(hwnd)), ctypes.c_void_p(1), 0, 0, 0, 0, 0x0013)
            log.info("Dashboard restaurado tras la prueba")
            return True
        except Exception:  # noqa: BLE001
            log.debug("No se pudo restaurar el dashboard", exc_info=True)
            return False

    def _kiosk_to_background() -> bool:
        """Deja el dashboard detrás (sin tapar el juego) sin cerrarlo."""
        try:
            kiosk = runtime.get_kiosk()
            if kiosk is None:
                return False
            hwnd = getattr(kiosk, "_hwnd", None)
            try:
                cover = getattr(kiosk, "set_cover", None)
                if callable(cover):
                    cover(False)   # quita la cobertura de barra mientras se juega
            except Exception:  # noqa: BLE001
                log.debug("set_cover(False) falló", exc_info=True)
            setter = getattr(kiosk, "set_always_on_top", None)
            if callable(setter):
                try:
                    if bool(setter(hwnd, False)):
                        log.info("Dashboard al fondo (sin always-on-top)")
                        return True
                except Exception:  # noqa: BLE001
                    log.debug("set_always_on_top falló", exc_info=True)
            fn = getattr(kiosk, "minimize", None)
            if callable(fn):
                return bool(fn())
            return False
        except Exception:  # noqa: BLE001
            log.debug("No se pudo mandar el dashboard al fondo", exc_info=True)
            return False

    def _kiosk_restore() -> bool:
        """Devuelve el dashboard a su sitio SIN traerlo al frente si es wallpaper."""
        try:
            kiosk = runtime.get_kiosk()
            if kiosk is None:
                return False
            settings = getattr(kiosk, "_settings", {}) or {}
            if bool(settings.get("always_behind", True)):
                # Modo fondo: solo se asegura de que siga detrás.
                try:
                    kiosk.set_always_on_top(getattr(kiosk, "_hwnd", None), False)
                except Exception:  # noqa: BLE001
                    log.debug("set_always_on_top(False) falló", exc_info=True)
                return True
            setter = getattr(kiosk, "set_always_on_top", None)
            if callable(setter):
                try:
                    setter(getattr(kiosk, "_hwnd", None), True)
                except Exception:  # noqa: BLE001
                    log.debug("set_always_on_top(True) falló", exc_info=True)
            for name in ("restore", "show", "focus"):
                fn = getattr(kiosk, name, None)
                if callable(fn):
                    try:
                        return bool(fn())
                    except Exception:  # noqa: BLE001
                        continue
            return False
        except Exception:  # noqa: BLE001
            log.debug("No se pudo restaurar el kiosco", exc_info=True)
            return False

    @app.post("/native/window/minimize")
    async def native_window_minimize(payload: dict | None = None):
        kiosk = runtime.get_kiosk()
        if kiosk is None:
            return JSONResponse({"ok": False, "error": "kiosco no disponible"}, status_code=501)
        fn = getattr(kiosk, "minimize", None)
        if not callable(fn):
            return JSONResponse({"ok": False, "error": "minimizar no disponible"}, status_code=501)
        try:
            ok = bool(fn())
        except Exception as exc:  # noqa: BLE001
            log.warning("No se pudo minimizar el cliente", exc_info=True)
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)
        return {"ok": ok}

    @app.post("/native/window/move")
    async def native_window_move(payload: dict):
        """Arrastra la ventana compacta (dx/dy en píxeles)."""
        try:
            dx = int(payload.get("dx") or 0)
            dy = int(payload.get("dy") or 0)
        except (TypeError, ValueError):
            return JSONResponse({"ok": False, "error": "dx/dy inválidos"}, status_code=400)
        if dx == 0 and dy == 0:
            return {"ok": True}
        kiosk = runtime.get_kiosk()
        if kiosk is None:
            return JSONResponse({"ok": False, "error": "kiosco no disponible"}, status_code=501)
        fn = getattr(kiosk, "move_by", None)
        if not callable(fn):
            return JSONResponse({"ok": False, "error": "mover no disponible"}, status_code=501)
        return {"ok": bool(fn(dx, dy))}

    @app.post("/native/window/mode")
    async def native_window_mode(payload: dict):
        mode = str(payload.get("mode") or "normal").strip().lower()
        if mode not in {"normal", "compact", "mini"}:
            return JSONResponse({"ok": False, "error": "Modo inválido"}, status_code=400)
        kiosk = runtime.get_kiosk()
        if kiosk is None:
            return JSONResponse({"ok": False, "error": "kiosco no disponible"}, status_code=501)
        fn = getattr(kiosk, "set_window_mode", None)
        if not callable(fn):
            return JSONResponse({"ok": False, "error": "modo compacto no disponible"}, status_code=501)
        try:
            applied = runtime.set_window_mode(mode)
        except Exception as exc:  # noqa: BLE001
            log.warning("No se pudo cambiar el modo de ventana", exc_info=True)
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)
        return {"ok": True, "mode": applied}

    @app.post("/native/panic")
    async def native_panic(payload: dict):
        """Salida de emergencia: desbloquea el kiosco y devuelve Explorer.

        Pensado para cuando la PC quedó sin barra de tareas.
        """
        import os as _os
        import subprocess as _subprocess

        kiosk = runtime.get_kiosk()
        try:
            if kiosk is not None:
                kiosk.disable()
        except Exception:  # noqa: BLE001
            log.warning("panic: no se pudo desactivar el kiosco", exc_info=True)
        try:
            import winreg  # type: ignore

            key = winreg.OpenKey(
                winreg.HKEY_LOCAL_MACHINE,
                r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon",
                0, winreg.KEY_WRITE,
            )
            winreg.SetValueEx(key, "Shell", 0, winreg.REG_SZ, "explorer.exe")
            key.Close()
        except OSError:
            pass
        try:
            for policy in (r"Software\Microsoft\Windows\CurrentVersion\Policies\System",):
                import winreg  # type: ignore

                key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, policy, 0, winreg.KEY_SET_VALUE)
                try:
                    winreg.DeleteValue(key, "DisableTaskMgr")
                except FileNotFoundError:
                    pass
                key.Close()
        except OSError:
            pass
        try:
            _subprocess.Popen(["explorer.exe"], close_fds=True)
        except OSError:
            pass
        log.warning("PANIC: kiosco desactivado y Explorer restaurado")
        return {"ok": True}

    @app.post("/native/kiosk")
    async def native_kiosk(payload: dict):
        enabled = bool(payload.get("enabled"))
        if runtime.settings.demo:
            return JSONResponse(
                {"ok": False, "error": "El modo demo no bloquea el equipo"}, status_code=409
            )
        kiosk = runtime.get_kiosk()
        if kiosk is None:
            return JSONResponse({"ok": False, "error": "kiosco no disponible"}, status_code=501)
        try:
            active = False
            if enabled:
                fn = getattr(kiosk, "enable", None)
                if callable(fn):
                    try:
                        fn()
                    except TypeError:
                        fn(None)
                active = bool(getattr(kiosk, "is_active", True))
            else:
                # `exit: true` = el técnico sale a Windows y necesita el botón
                # del cliente en la barra de tareas. En cualquier otro caso el
                # cliente sigue oculto para no ensuciar la barra.
                show_taskbar = bool(payload.get("exit"))
                fn = getattr(kiosk, "disable", None)
                if callable(fn):
                    try:
                        fn(taskbar=show_taskbar)
                    except TypeError:
                        try:
                            fn()
                        except TypeError:
                            fn(None)
                active = False
            guard = runtime.get_content_guard()
            if guard is not None:
                guard.set_active(bool(active))
            return {"ok": True, "active": active}
        except Exception as exc:  # noqa: BLE001
            log.warning("kiosk falló", exc_info=True)
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)

    @app.post("/native/log")
    async def native_log(payload: dict):
        """Registra una línea que manda la UI (pantallas, avisos, errores).

        Sirve para diagnosticar sin abrir DevTools en el equipo del cliente.
        """
        message = str(payload.get("message") or "").strip()[:800]
        if not message:
            return {"ok": False}
        level = str(payload.get("level") or "info").lower()
        writer = {"warn": log.warning, "error": log.error}.get(level, log.info)
        writer("UI: %s", message)
        return {"ok": True}

    @app.post("/native/capture")
    async def native_capture(payload: dict):
        action = str(payload.get("action") or "").lower()
        cap = runtime.get_capture()
        if cap is None:
            return JSONResponse({"ok": False, "error": "captura no disponible"}, status_code=501)
        if action == "start":
            # perfil opcional en el body; si no viene, se usa la config del cliente
            runtime._capture_configure({
                "fps": payload.get("fps"),
                "quality": payload.get("quality"),
                "max_width": payload.get("max_width") or payload.get("width"),
            })
            fn = getattr(cap, "start", None)
            if callable(fn):
                fn()
            return {"ok": True, "capturing": bool(getattr(cap, "is_running", True))}
        if action == "stop":
            runtime._capture_loop_stop()
            return {"ok": True, "capturing": False}
        return JSONResponse({"ok": False, "error": "acción inválida"}, status_code=400)

    @app.post("/native/game-account")
    async def native_game_account(payload: dict):
        """Pide una cuenta al servidor y lanza el juego (robot simple por tienda).

        La contraseña NUNCA se devuelve a la UI: se usa aquí para el lanzamiento.
        """
        import asyncio as _asyncio

        body = payload or {}
        station_id = int(body.get("station_id") or (runtime.settings.station_id or 0))
        platform = str(body.get("platform") or "steam").strip().lower()
        game_exe = str(body.get("exe") or "").strip()
        game_args = str(body.get("args") or "").strip()
        if not station_id:
            return {"ok": False, "error": "Esta PC no tiene estación configurada"}

        try:
            data = await runtime.upstream.json(
                "POST",
                "/api/game-accounts/assign-for-station",
                json={"station_id": station_id, "platform": platform},
            )
        except Exception as exc:  # noqa: BLE001
            log.warning("No se pudo asignar cuenta: %s", exc)
            return {"ok": False, "error": "No hay cuentas disponibles o el servidor no respondió"}

        if not isinstance(data, dict) or not data.get("ok"):
            return {"ok": False, "error": "Sin cuentas disponibles"}
        if body.get("release_only"):
            return {"ok": True, "username": data.get("username")}

        command = None
        if platform == "steam":
            # Robótica simple de Steam: -login usuario contraseña
            command = f'"steam.exe" -login "{data.get("username")}" "{data.get("password")}"'
        elif game_exe:
            command = f'"{game_exe}"' + (f' {game_args}' if game_args else "")

        launched = False
        if command:
            try:
                import subprocess as _subprocess

                _subprocess.Popen(command, shell=True, close_fds=True)
                launched = True
            except OSError as exc:
                log.warning("No se pudo lanzar el juego: %s", exc)

        log.info("Cuenta %s (%s) asignada a la estación %s; lanzado=%s",
                 data.get("username"), platform, station_id, launched)
        return {"ok": True, "username": data.get("username"), "platform": platform, "launched": launched}

    @app.delete("/native/boot-media")
    async def native_boot_media_clear():
        """Borra la imagen/GIF de la pantalla de inicio (cuando se desactiva)."""
        from pathlib import Path as _Path

        folder = _Path(sys.executable).resolve().parent.parent / "Boot"
        target = folder / "startup.gif"
        removed = False
        try:
            target.unlink()
            removed = True
        except OSError:
            pass
        try:
            (folder / "splash.off").write_text("1", encoding="utf-8")
        except OSError:
            pass
        log.info("Pantalla de inicio borrada: %s (existía=%s)", target, removed)
        return {"ok": True, "removed": removed}

    @app.post("/native/ui-ready")
    async def native_ui_ready():
        """La UI avisa que ya pintó la pantalla visible (bloqueo/panel)."""
        try:
            from .cover import ready_flag_path

            flag = ready_flag_path()
            flag.parent.mkdir(parents=True, exist_ok=True)
            flag.write_text("1", encoding="utf-8")
            log.info("Arranque nativo: UI lista, se puede retirar el fundido")
            return {"ok": True}
        except Exception:  # noqa: BLE001
            return {"ok": False}

    @app.get("/native/cover-state")
    async def native_cover_state():
        """¿La cubierta nativa ya mostró el medio? (para no repetir la carga)."""
        try:
            from .cover import media_marker_path  # type: ignore

            marker = media_marker_path()
            shown = marker.exists()
            if shown:
                marker.unlink()
            return {"ok": True, "media_shown": bool(shown),
                    "from_stub": bool(os.environ.get("RANCHGEEK_BOOT_STUB"))}
        except Exception:  # noqa: BLE001
            return {"ok": True, "media_shown": False}

    @app.post("/native/boot-fetch")
    async def native_boot_fetch(payload: dict):
        """Descarga la pantalla de inicio desde el servidor y la guarda.

        Lo hace el HOST (httpx), no el navegador: así no depende de CORS ni del
        origen de la UI, que era lo que impedía que el GIF llegara a Boot.
        """
        import httpx

        raw_url = str(payload.get("url") or "").strip()
        if not raw_url:
            return JSONResponse({"ok": False, "error": "falta url"}, status_code=400)
        url = raw_url
        if not url.startswith(("http://", "https://")):
            base = str(getattr(runtime.upstream, "base", "") or "").rstrip("/")
            if not base:
                base = str(getattr(runtime.settings, "server_url", "") or "").rstrip("/")
            if not base:
                return JSONResponse({"ok": False, "error": "sin servidor"}, status_code=409)
            url = base + (url if url.startswith("/") else "/" + url)
        try:
            async with httpx.AsyncClient() as client:
                resp = await client.get(url, timeout=30.0, follow_redirects=True)
            if resp.status_code != 200 or not resp.content:
                return JSONResponse(
                    {"ok": False, "error": f"HTTP {resp.status_code}"}, status_code=502
                )
            ctype = str(resp.headers.get("content-type") or "").lower()
        except Exception as exc:  # noqa: BLE001
            log.warning("No se pudo descargar la pantalla de inicio", exc_info=True)
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=502)

        if "mp4" in ctype:
            suffix = ".mp4"
        elif "webm" in ctype:
            suffix = ".webm"
        elif "jpeg" in ctype or "jpg" in ctype:
            suffix = ".jpg"
        elif "png" in ctype:
            suffix = ".png"
        elif "webp" in ctype:
            suffix = ".webp"
        else:
            suffix = ".gif"

        folder = Path(sys.executable).resolve().parent.parent / "Boot"
        folder.mkdir(parents=True, exist_ok=True)
        for old in folder.glob("startup.*"):
            try:
                old.unlink()
            except OSError:
                pass
        target = folder / f"startup{suffix}"
        target.write_bytes(resp.content)
        try:
            (folder / "splash.off").unlink()
        except OSError:
            pass
        log.info("Pantalla de inicio descargada: %s (%s bytes, %s)", target, len(resp.content), ctype)
        return {"ok": True, "path": str(target), "bytes": len(resp.content), "type": ctype}

    @app.get("/native/server-url")
    async def native_server_url():
        """URL del servidor que usa este cliente (para descargar medios)."""
        try:
            base = str(getattr(runtime.upstream, "base", "") or "").rstrip("/")
        except Exception:  # noqa: BLE001
            base = ""
        if not base:
            base = str(getattr(runtime.settings, "server_url", "") or "").rstrip("/")
        return {"ok": bool(base), "url": base}

    @app.post("/native/boot-poster")
    async def native_boot_poster(request: Request):
        """Guarda el primer cuadro de un video como imagen de la cubierta."""
        from pathlib import Path as _Path

        raw = await request.body()
        if not raw:
            return {"ok": False, "error": "imagen vacía"}
        folder = _Path(sys.executable).resolve().parent.parent / "Boot"
        folder.mkdir(parents=True, exist_ok=True)
        for old in folder.glob("startup.*"):
            try:
                old.unlink()
            except OSError:
                pass
        target = folder / "startup.png"
        target.write_bytes(raw)
        try:
            (folder / "splash.off").unlink()
        except OSError:
            pass
        log.info("Cubierta: póster del video guardado (%s bytes)", len(raw))
        return {"ok": True, "path": str(target)}

    @app.post("/native/boot-media")
    async def native_boot_media(request: Request):
        """Guarda la imagen/GIF de la pantalla de inicio en <app>\\Boot."""
        import base64 as _b64
        import os as _os
        from pathlib import Path as _Path

        raw = await request.body()
        if not raw:
            return {"ok": False, "error": "archivo vacío"}
        # Se guarda junto a la instalación: <app>\Boot\startup.gif
        folder = _Path(sys.executable).resolve().parent.parent / "Boot"
        if not folder.parent.exists():
            folder = _Path(_os.environ.get("ProgramData", r"C:\ProgramData")) / "RanchGeek"
        folder.mkdir(parents=True, exist_ok=True)
        # Extensión según el tipo real del archivo (gif/png/mp4...)
        ctype = str(request.headers.get("content-type") or "").lower()
        if "mp4" in ctype:
            suffix = ".mp4"
        elif "webm" in ctype:
            suffix = ".webm"
        elif "jpeg" in ctype or "jpg" in ctype:
            suffix = ".jpg"
        elif "png" in ctype:
            suffix = ".png"
        elif "webp" in ctype:
            suffix = ".webp"
        else:
            suffix = ".gif"
        for old in folder.glob("startup.*"):
            try:
                old.unlink()
            except OSError:
                pass
        target = folder / f"startup{suffix}"
        target.write_bytes(raw)
        try:
            (folder / "splash.off").unlink()
        except OSError:
            pass
        log.info("Pantalla de inicio actualizada: %s (%s bytes)", target, len(raw))
        return {"ok": True, "path": str(target), "size": len(raw)}

    @app.post("/native/cmd")
    async def native_cmd(payload: dict):
        """Comandos remotos del administrador (apps, ejecutar, volumen, archivos)."""
        from . import commands  # type: ignore

        action = str((payload or {}).get("action") or "").strip().lower()
        data = (payload or {}).get("payload") or {}
        if action == "sync_config":
            runtime.invalidate_client_config()
            return {"ok": True, "output": "configuración recargada"}
        # La prueba del robot necesita ver el launcher: el kiosco se aparta.
        if action == "robot_test":
            await asyncio.to_thread(_kiosk_to_background)
            await asyncio.to_thread(_kiosk_hide)
            await asyncio.sleep(0.5)
        result = await asyncio.to_thread(commands.run_command, action, data)
        if action == "robot_test":
            await asyncio.to_thread(_kiosk_show)
        log.info("Comando remoto %s: ok=%s", action, bool(result.get("ok")))
        return {"action": action, **(result or {})}

    @app.get("/native/hardware")
    async def native_hardware():
        hw = runtime.get_hardware()
        if hw is None:
            return JSONResponse({"ok": False, "error": "hardware no disponible"}, status_code=501)
        try:
            data = await asyncio.to_thread(hw.collect)
            return data
        except Exception as exc:  # noqa: BLE001
            log.warning("lectura de hardware falló", exc_info=True)
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)

    @app.get("/native/session")
    async def native_session_get():
        journal = runtime.get_journal()
        data = None
        load = getattr(journal, "load", None)
        if callable(load):
            try:
                data = load()
            except Exception:  # noqa: BLE001
                data = None
        return {"data": data}

    @app.post("/native/session")
    async def native_session_set(payload: dict):
        journal = runtime.get_journal()
        save = getattr(journal, "save", None)
        if callable(save):
            try:
                save(payload.get("data") or {})
            except Exception:  # noqa: BLE001
                log.debug("journal save falló", exc_info=True)
        return {"ok": True}

    @app.delete("/native/session")
    async def native_session_clear():
        journal = runtime.get_journal()
        clear = getattr(journal, "clear", None)
        if callable(clear):
            try:
                clear()
            except Exception:  # noqa: BLE001
                log.debug("journal clear falló", exc_info=True)
        return {"ok": True}

    @app.post("/native/print-job")
    async def native_print_job(payload: dict):
        total, detail, count = await _calculate_print(runtime, payload)
        return {"ok": True, "total": total, "detail": detail, "page_count": count}

    @app.post("/native/window")
    async def native_window(payload: dict):
        action = str(payload.get("action") or "").lower()
        fn = runtime.window_actions.get(action)
        if not fn:
            return JSONResponse({"ok": False, "error": f"acción no soportada: {action}"}, status_code=400)
        try:
            ok = fn(payload.get("value"))
        except Exception:  # noqa: BLE001
            log.warning("acción de ventana falló", exc_info=True)
            ok = False
        return {"ok": bool(ok)}

    @app.post("/native/launch")
    async def native_launch(payload: dict):
        target = str(payload.get("target") or "").strip().lower()
        ok, err = _launch(target)
        if not ok:
            return JSONResponse({"ok": False, "error": err}, status_code=400)
        return {"ok": True, "launched": target}

    # ── impresión (gestor de impresión por archivo) ──────────────────────
    print_approve_lock = asyncio.Lock()

    def _print_fail(message: str, status_code: int = 400) -> JSONResponse:
        return JSONResponse({"ok": False, "error": message}, status_code=status_code)

    @app.get("/native/print/printers")
    async def native_print_printers(force: bool = False):
        """Impresoras instaladas con estado, capacidad de color y tarifa."""
        config, source = await runtime.get_print_config(force=force)
        from . import print_engine  # type: ignore

        printers = await asyncio.to_thread(
            print_engine.list_printers, config, force_refresh=bool(force)
        )
        default_name = next(
            (printer["name"] for printer in printers if printer.get("is_default")),
            printers[0]["name"] if printers else "",
        )
        return {
            "ok": True,
            "config_source": source,
            "printers": printers,
            "default_printer": default_name,
        }

    @app.post("/native/print/pick")
    async def native_print_pick(payload: dict | None = None):
        """Abre el diálogo nativo de archivo y devuelve la ruta elegida."""
        path = await asyncio.to_thread(_pick_file_blocking)
        if not path:
            return {"ok": False, "cancelled": True, "path": None, "error": "No se eligió ningún archivo"}
        return {"ok": True, "cancelled": False, "path": str(path), "filename": Path(path).name}

    @app.post("/native/print/analyze")
    async def native_print_analyze(payload: dict):
        """Analiza un archivo y devuelve cobertura por página + cotización."""
        try:
            path = _print_allowed_path(payload.get("path"))
        except ValueError as exc:
            return _print_fail(str(exc))
        config, source = await runtime.get_print_config()
        analysis = await _analyze_for_print(runtime, path)
        if not analysis.get("ok"):
            return _print_fail(analysis.get("error") or "No se pudo analizar el archivo", 422)
        from . import print_pricing  # type: ignore

        quote = print_pricing.quote(
            analysis, _print_quote_opts(payload), config, config_source=source
        )
        if not quote.get("ok"):
            return _print_fail(quote.get("error") or "No se pudo cotizar la impresión", 422)
        return {
            "ok": True,
            "config_source": source,
            "path": str(path),
            "filename": path.name,
            "analysis": _public_analysis(analysis),
            "quote": quote,
        }

    @app.post("/native/print/quote")
    async def native_print_quote(payload: dict):
        """Recotiza un archivo ya analizado (usa la caché de análisis)."""
        try:
            path = _print_allowed_path(payload.get("path"))
        except ValueError as exc:
            return _print_fail(str(exc))
        config, source = await runtime.get_print_config()
        analysis = await _analyze_for_print(runtime, path)
        if not analysis.get("ok"):
            return _print_fail(analysis.get("error") or "No se pudo analizar el archivo", 422)
        from . import print_pricing  # type: ignore

        quote = print_pricing.quote(
            analysis, _print_quote_opts(payload), config, config_source=source
        )
        if not quote.get("ok"):
            return _print_fail(quote.get("error") or "No se pudo cotizar la impresión", 422)
        return {"ok": True, "config_source": source, "path": str(path), "quote": quote}

    @app.post("/native/print/submit")
    async def native_print_submit(payload: dict):
        """Crea un trabajo `pending` con el total recalculado en el host."""
        try:
            path = _print_allowed_path(payload.get("path"))
        except ValueError as exc:
            return _print_fail(str(exc))
        config, source = await runtime.get_print_config()
        analysis = await _analyze_for_print(runtime, path)
        if not analysis.get("ok"):
            return _print_fail(analysis.get("error") or "No se pudo analizar el archivo", 422)
        from . import print_pricing  # type: ignore

        options = _print_quote_opts(payload)
        quote = print_pricing.quote(analysis, options, config, config_source=source)
        if not quote.get("ok"):
            return _print_fail(quote.get("error") or "No se pudo cotizar la impresión", 422)
        if not quote.get("priced"):
            return _print_fail(
                "No hay tarifas de impresión configuradas para esta impresora.", 409
            )
        station = runtime.station or {}
        session_client = _print_client_info(runtime)
        client_id = payload.get("client_id") or session_client.get("client_id")
        client_name = (
            str(payload.get("client_name") or "").strip()
            or session_client.get("client_name") or ""
        )
        jobs = runtime.get_print_jobs()
        if jobs is None:
            return _print_fail("La cola de impresión no está disponible", 500)
        job = await asyncio.to_thread(
            jobs.create,
            {
                "station_id": station.get("id") or runtime.settings.station_id,
                "station_name": station.get("name") or runtime.settings.effective_name,
                "client_id": client_id,
                "client_name": client_name,
                "filename": path.name,
                "path": str(path),
                "printer": options.get("printer") or quote["printer"].get("name") or "",
                "mode": quote.get("mode") or "auto",
                "copies": int(quote.get("copies") or 1),
                "pages": int(quote.get("charged_pages") or 0),
                "pages_range": options.get("pages_range"),
                "paper": quote.get("paper") or "A4",
                "duplex": bool(quote.get("duplex")),
                "unit_breakdown": quote.get("pages") or [],
                "total": float(quote.get("total") or 0.0),
                "estimated": bool(quote.get("estimated")),
                "quote": quote,
            },
        )
        log.info(
            "Impresión pendiente %s: %s (%s págs) $%.2f",
            job["id"],
            path.name,
            quote.get("charged_pages"),
            quote.get("total") or 0.0,
        )
        return {"ok": True, "job": job, "quote": quote}

    @app.post("/native/print/{job_id}/approve")
    async def native_print_approve(job_id: str, payload: dict):
        """Aprueba (cobra si corresponde) e imprime el trabajo."""
        jobs = runtime.get_print_jobs()
        if jobs is None:
            return _print_fail("La cola de impresión no está disponible", 500)
        method = str(payload.get("method") or "efectivo").strip().lower()
        if method not in ("saldo", "efectivo"):
            return _print_fail("Método de pago inválido: usá 'saldo' o 'efectivo'")
        async with print_approve_lock:
            job = await asyncio.to_thread(jobs.get, job_id)
            if job is None:
                return _print_fail("Trabajo de impresión no encontrado", 404)
            if job.get("status") != "pending":
                return _print_fail(
                    f"El trabajo está en estado «{job.get('status')}»; no se puede aprobar.", 409
                )
            total = float(job.get("total") or 0.0)
            client_id = payload.get("client_id") or job.get("client_id")
            approved_by = str(payload.get("approved_by") or "operador")
            if method == "saldo" and total > 0:
                if not client_id:
                    return _print_fail("Falta el cliente para cobrar el saldo.", 400)
                try:
                    await runtime.upstream.json(
                        "POST",
                        f"/api/clients/{int(client_id)}/add-balance",
                        params={"amount": -total, "method": "wallet"},
                    )
                except (UpstreamError, ValueError, TypeError) as exc:
                    detail = getattr(exc, "detail", None) or "No se pudo cobrar el saldo"
                    return _print_fail(f"Cobro de saldo fallido: {detail}", 502)
                log.info("Cobro de impresión %s: cliente %s, $%.2f", job_id, client_id, total)

            approved = await asyncio.to_thread(
                jobs.set_status,
                job_id,
                "approved",
                only_from={"pending"},
                approved_by=approved_by,
                payment_method=method,
            )
            if approved is None:
                return _print_fail("El trabajo cambió de estado; recargá la lista.", 409)

            source = str(approved.get("source") or "client")
            path_text = str(approved.get("path") or "")
            if source == "watcher" or not path_text:
                done = await asyncio.to_thread(jobs.set_status, job_id, "done", printed_pages=0)
                return {
                    "ok": True,
                    "job": done,
                    "printed": False,
                    "message": "Trabajo interceptado del spooler: se cobró y no hay archivo para reimprimir.",
                }
            try:
                path = _print_allowed_path(path_text)
            except ValueError as exc:
                failed = await asyncio.to_thread(jobs.set_status, job_id, "failed", error=str(exc))
                return _print_fail(str(exc), 500)
            analysis = await _analyze_for_print(runtime, path)
            quote = approved.get("quote") or {}
            print_plan = [int(number) for number in (quote.get("print_pages") or [])]
            if not print_plan:
                failed = await asyncio.to_thread(
                    jobs.set_status, job_id, "failed", error="No hay páginas para imprimir"
                )
                return _print_fail("El trabajo no tiene páginas imprimibles.", 409)
            bw_pages = [
                int(entry.get("page"))
                for entry in (quote.get("pages") or [])
                if isinstance(entry, dict)
                and entry.get("mode") == "Negro"
                and not entry.get("skipped")
                and isinstance(entry.get("page"), int)
            ]
            await asyncio.to_thread(jobs.set_status, job_id, "printing")
            from . import print_engine  # type: ignore

            result = await asyncio.to_thread(
                print_engine.print_pages,
                path,
                str(approved.get("printer") or ""),
                mode=str(quote.get("mode") or approved.get("mode") or "auto"),
                copies=int(approved.get("copies") or 1),
                pages=print_plan,
                bw_pages=bw_pages,
                paper=str(quote.get("paper") or approved.get("paper") or "A4"),
                duplex=bool(quote.get("duplex")),
                analysis=analysis if analysis.get("ok") else None,
            )
            if result.get("ok"):
                done = await asyncio.to_thread(
                    jobs.set_status,
                    job_id,
                    "done",
                    printed_pages=int(result.get("queued_pages") or 0),
                    output_file=result.get("output_file"),
                )
                log.info("Impresión completada %s (%s págs)", job_id, result.get("queued_pages"))
                return {"ok": True, "job": done, "printed": True, "print": result}
            message = result.get("error") or "Fallo de impresión"
            if method == "saldo" and total > 0:
                message += (
                    " El saldo ya fue debitado; avisá al operador para revertir el cobro "
                    "si no se imprimió."
                )
            failed = await asyncio.to_thread(
                jobs.set_status, job_id, "failed", error=message
            )
            log.error("Impresión fallida %s: %s", job_id, result.get("error"))
            return JSONResponse(
                {"ok": False, "error": message, "job": failed, "print": result},
                status_code=500,
            )

    @app.post("/native/print/{job_id}/cancel")
    async def native_print_cancel(job_id: str):
        """Cancela un trabajo pendiente o aprobado (nunca uno imprimiéndose)."""
        jobs = runtime.get_print_jobs()
        if jobs is None:
            return _print_fail("La cola de impresión no está disponible", 500)
        job = await asyncio.to_thread(jobs.get, job_id)
        if job is None:
            return _print_fail("Trabajo de impresión no encontrado", 404)
        cancelled = await asyncio.to_thread(jobs.cancel, job_id)
        if cancelled is None:
            return _print_fail(
                f"No se puede cancelar un trabajo en estado «{job.get('status')}».", 409
            )
        return {"ok": True, "job": cancelled}

    @app.get("/native/print/jobs")
    async def native_print_jobs(limit: int = 50):
        """Últimos trabajos de impresión (más nuevos primero)."""
        jobs = runtime.get_print_jobs()
        if jobs is None:
            return {"ok": True, "jobs": []}
        limit_value = max(1, min(200, int(limit or 50)))
        items = await asyncio.to_thread(jobs.list, limit_value)
        return {"ok": True, "jobs": items}

    @app.post("/native/print/purge")
    async def native_print_purge(payload: dict | None = None):
        """Limpia el historial local (conserva pendientes salvo que se pida todo)."""
        jobs = runtime.get_print_jobs()
        if jobs is None:
            return {"ok": True, "removed": 0}
        keep_pending = bool((payload or {}).get("keep_pending", True))
        removed = await asyncio.to_thread(jobs.purge, keep_pending=keep_pending)
        return {"ok": True, "removed": removed}

    @app.get("/native/print/watch/status")
    async def native_print_watch_status():
        watcher = runtime.get_print_watcher()
        if watcher is None:
            return {"ok": True, "running": False, "watched_printers": [], "paused_printers": [],
                    "created_jobs": 0, "seen_jobs": 0, "last_poll": None,
                    "error": "watcher no disponible"}
        return {"ok": True, **watcher.status()}

    @app.post("/native/print/watch/start")
    async def native_print_watch_start():
        watcher = runtime.get_print_watcher()
        if watcher is None:
            return _print_fail("El watcher de impresión no está disponible", 501)
        status = await asyncio.to_thread(watcher.start)
        return {"ok": True, **status}

    @app.post("/native/print/watch/stop")
    async def native_print_watch_stop():
        watcher = runtime.get_print_watcher()
        if watcher is None:
            return {"ok": True, "running": False}
        status = await asyncio.to_thread(watcher.stop)
        return {"ok": True, **status}

    # ── juegos (lanzador del Game Menu Quick) ────────────────────────────
    def _games_fail(message: str, status_code: int = 400) -> JSONResponse:
        return JSONResponse({"ok": False, "error": message}, status_code=status_code)

    @app.get("/native/games/catalog")
    async def native_games_catalog(force: bool = False):
        """Catálogo de juegos + ajustes del menú + raíz de ejecutables."""
        launcher = runtime.get_games()
        if launcher is None:
            return _games_fail("El lanzador de juegos no está disponible", 501)
        raw, _config_source = await runtime.get_client_config_raw(force=force)
        state = await asyncio.to_thread(launcher.refresh, raw)
        return {"ok": True, **state}

    @app.post("/native/games/launch")
    async def native_games_launch(payload: dict):
        """Lanza un juego del catálogo (nunca un comando arbitrario)."""
        launcher = runtime.get_games()
        if launcher is None:
            return _games_fail("El lanzador de juegos no está disponible", 501)
        game_id = str(payload.get("id") or "").strip()
        if not game_id:
            return _games_fail("Falta el id del juego.")
        # El juego y el launcher deben quedar al frente: el kiosco se minimiza.
        if bool(payload.get("hide_client", True)):
            await asyncio.to_thread(_kiosk_to_background)
            await asyncio.sleep(0.6)
        result = await asyncio.to_thread(launcher.launch, game_id)
        if result.get("ok"):
            return result
        code = str(result.get("code") or "launch_failed")
        status = 404 if code == "not_found" else 400
        return JSONResponse(result, status_code=status)

    @app.post("/native/games/stop")
    async def native_games_stop(payload: dict):
        """Detiene el proceso lanzado (terminate + kill a los 5 s)."""
        launcher = runtime.get_games()
        if launcher is None:
            return _games_fail("El lanzador de juegos no está disponible", 501)
        game_id = str(payload.get("id") or "").strip()
        if not game_id:
            return _games_fail("Falta el id del juego.")
        result = await asyncio.to_thread(launcher.stop, game_id)
        await asyncio.to_thread(_kiosk_restore)
        if result.get("ok"):
            return result
        return JSONResponse(result, status_code=400)

    @app.get("/native/games/running")
    async def native_games_running():
        """Juegos en ejecución (descarta procesos que ya terminaron)."""
        launcher = runtime.get_games()
        if launcher is None:
            return {"ok": True, "running": []}
        running = await asyncio.to_thread(launcher.running)
        return {"ok": True, "running": running}

    @app.post("/native/games/scan")
    async def native_games_scan(payload: dict | None = None):
        """Busca .exe e index.html hasta 3 niveles para importar al catálogo."""
        launcher = runtime.get_games()
        if launcher is None:
            return _games_fail("El lanzador de juegos no está disponible", 501)
        path = (payload or {}).get("path") or None
        result = await asyncio.to_thread(launcher.scan, path)
        if not result.get("ok"):
            status = 404 if result.get("code") == "invalid_path" else 400
            return JSONResponse(result, status_code=status)
        return result

    @app.post("/native/games/report")
    async def native_games_report(payload: dict):
        """Reporta una partida al servidor si el endpoint existe (404 = ignorar)."""
        launcher = runtime.get_games()
        if launcher is None:
            return _games_fail("El lanzador de juegos no está disponible", 501)
        action = str(payload.get("action") or "").strip().lower()
        if action not in ("start", "stop"):
            return _games_fail("Acción inválida: usá 'start' o 'stop'.")
        game_id = str(payload.get("id") or "").strip()
        game = await asyncio.to_thread(launcher.get_game, game_id)
        if game is None:
            return _games_fail(f"El juego «{game_id}» no está en el catálogo.", 404)
        station = runtime.station or {}
        report = {
            "game_id": game_id,
            "game_title": game.get("title") or game_id,
            "action": action,
            "station_id": station.get("id") or runtime.settings.station_id,
            "station_name": station.get("name") or runtime.settings.effective_name,
            "timestamp": time.time(),
        }
        try:
            response = await runtime.upstream.request(
                "POST", "/api/game-sessions", json_body=report
            )
        except UpstreamError as exc:
            log.debug("no se pudo reportar la partida: %s", exc.detail)
            return {"ok": True, "reported": False, "warning": "Sin conexión con el servidor."}
        if response.status_code == 404:
            # El backend todavía no expone el endpoint: se ignora en silencio.
            log.debug("El servidor no expone /api/game-sessions (404); reporte omitido")
            return {"ok": True, "reported": False}
        if response.status_code >= 400:
            log.debug("Reporte de partida rechazado: %s", response.status_code)
            return {"ok": True, "reported": False, "warning": f"El servidor devolvió {response.status_code}."}
        log.info("Partida reportada: %s (%s)", game_id, action)
        return {"ok": True, "reported": True}

    # ── menú completo del dueño (puente window.api) ──────────────────────
    from .menu_bridge import MenuError, resolve_media_root, safe_media_path  # type: ignore

    def _menu_fail(message: str, status_code: int = 400) -> JSONResponse:
        return JSONResponse({"ok": False, "error": message}, status_code=status_code)

    def _menu_bridge() -> Any:
        return runtime.get_menu_bridge()

    def _session_user() -> dict[str, Any] | None:
        return runtime.session_client_user()

    @app.get("/native/menu/state")
    async def native_menu_state(force: bool = False):
        """Estado completo del menú: shop, config (28 claves), games, player..."""
        bridge = _menu_bridge()
        if bridge is None:
            return _menu_fail("El puente del menú no está disponible", 501)
        bundle = await _menu_bundle(runtime, force=force)
        state = await asyncio.to_thread(
            bridge.build_state,
            raw_config=bundle["raw"],
            catalog=bundle["catalog"],
            session_user=bundle["session_user"],
            system=bundle["system"],
            server_online=bundle["server_online"],
            ui_dir=UI_DIR,
        )
        state["layout"] = await asyncio.to_thread(bridge.load_position)
        try:
            raw = bundle["raw"]
            payload = raw.get("client_runtime_options_json") if isinstance(raw, dict) else None
            runtime_config = json.loads(payload) if isinstance(payload, str) else payload
            registration = runtime_config.get("registration") if isinstance(runtime_config, dict) else None
            state["access"] = {
                "allow_registration": bool(isinstance(registration, dict) and registration.get("allow_registration") is True),
            }
        except Exception:  # noqa: BLE001 - nunca romper el menú por una config rara
            state["access"] = {"allow_registration": False}
        return state

    @app.get("/native/menu/games")
    async def native_menu_games(force: bool = False):
        """Catálogo de juegos con `posterUrl` completado desde los posters locales."""
        bridge = _menu_bridge()
        if bridge is None:
            return _menu_fail("El puente del menú no está disponible", 501)
        bundle = await _menu_bundle(runtime, force=force)
        state = await asyncio.to_thread(
            bridge.build_state,
            raw_config=bundle["raw"],
            catalog=bundle["catalog"],
            session_user=bundle["session_user"],
            system=bundle["system"],
            server_online=bundle["server_online"],
            ui_dir=UI_DIR,
        )
        return {"ok": True, "games": state["games"]}

    @app.post("/native/menu/launch-game")
    async def native_menu_launch_game(payload: dict):
        """Lanza un juego del catálogo y emite `game-started`."""
        game = payload.get("game") if isinstance(payload.get("game"), dict) else payload
        game_id = str(game.get("id") or game.get("gameId") or "").strip()
        if not game_id:
            return _menu_fail("Falta el id del juego.")
        launcher = runtime.get_games()
        if launcher is None:
            return _menu_fail("El lanzador de juegos no está disponible", 501)
        result = await asyncio.to_thread(launcher.launch, game_id)
        if not result.get("ok"):
            code = str(result.get("code") or "launch_failed")
            return JSONResponse(result, status_code=404 if code == "not_found" else 400)
        bridge = _menu_bridge()
        if bridge is not None:
            launched = result.get("game") or {}
            bridge.emit(
                "game-started",
                {
                    "id": game_id,
                    "gameId": game_id,
                    "title": launched.get("title") or game.get("title") or game_id,
                    "pid": result.get("pid"),
                    "launched_at": result.get("launched_at"),
                },
            )
        return result

    @app.post("/native/menu/launch-app")
    async def native_menu_launch_app(payload: dict):
        """Abre un acceso rápido configurado (target del host, exe o URL)."""
        bridge = _menu_bridge()
        if bridge is None:
            return _menu_fail("El puente del menú no está disponible", 501)
        app_payload = payload.get("app") if isinstance(payload.get("app"), dict) else payload
        bundle = await _menu_bundle(runtime)
        config = _menu_config_cached(runtime)
        if not config and isinstance(bundle["catalog"].get("menu"), dict):
            config = bundle["catalog"]["menu"]
        quick_apps = config.get("quick_apps") if isinstance(config.get("quick_apps"), list) else []
        try:
            return await asyncio.to_thread(
                bridge.launch_quick_app,
                app_payload,
                quick_apps,
                target_launcher=_launch,
            )
        except MenuError as exc:
            return _menu_fail(exc.message, exc.status)
        except Exception:  # noqa: BLE001
            log.error("No se pudo abrir el acceso rápido del menú", exc_info=True)
            return _menu_fail("No se pudo abrir el acceso rápido.", 500)

    @app.post("/native/menu/close")
    async def native_menu_close():
        """La app pide volver al panel del cliente."""
        runtime.menu_close_requested = True
        log.info("Menú: pedido de cierre (volver al panel)")
        return {"ok": True, "close_requested": True}

    @app.post("/native/menu/minimize")
    async def native_menu_minimize(payload: dict | None = None):
        target = str((payload or {}).get("target") or "").strip().lower()
        runtime.menu_minimize_requested = True
        kiosk = runtime.get_kiosk()
        applied = False
        if kiosk is not None:
            fn = getattr(kiosk, "minimize", None)
            if callable(fn):
                try:
                    applied = bool(fn(target or None))
                except TypeError:
                    applied = bool(fn())
        log.info("Menú: pedido de minimizar (destino=%s, aplicado=%s)", target or "config", applied)
        return {"ok": True, "minimize_requested": True, "target": target or "auto"}

    @app.post("/native/menu/dashboard")
    async def native_menu_dashboard(payload: dict | None = None):
        mode = str((payload or {}).get("mode") or "normal").strip().lower()
        if mode not in {"normal", "compact", "mini"}:
            return JSONResponse({"ok": False, "error": "Modo inválido"}, status_code=400)
        runtime.menu_close_requested = True
        try:
            applied = runtime.set_window_mode(mode)
        except Exception as exc:  # noqa: BLE001
            log.warning("Menú: no se pudo cambiar el modo del dashboard", exc_info=True)
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)
        log.info("Menú: abrir dashboard en modo %s", applied)
        return {"ok": True, "mode": applied}

    @app.post("/native/chat/upload")
    async def native_chat_upload(request: Request):
        """Reenvía un adjunto del chat al servidor.

        Recibe el archivo como cuerpo crudo (no usa multipart: el host no
        depende de `python-multipart` para arrancar).
        """
        import httpx  # local: no hace falta en el resto del host
        from urllib.parse import unquote

        base = runtime.upstream.base
        if not base:
            return JSONResponse({"ok": False, "error": "Sin conexión con el servidor"}, status_code=503)
        try:
            raw = await request.body()
        except Exception:  # noqa: BLE001
            return JSONResponse({"ok": False, "error": "No se pudo leer el archivo"}, status_code=400)
        if not raw:
            return JSONResponse({"ok": False, "error": "Archivo vacío"}, status_code=400)
        name = unquote(request.headers.get("x-file-name") or "chat.png")
        content_type = request.headers.get("content-type") or "application/octet-stream"
        files = {"file": (name or "chat.png", raw, content_type)}
        try:
            async with httpx.AsyncClient(timeout=90.0) as client:
                resp = await client.post(f"{base}/api/config/media/upload", files=files)
        except Exception as exc:  # noqa: BLE001
            log.warning("Chat: fallo al subir adjunto", exc_info=True)
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=502)
        try:
            data = resp.json()
        except Exception:  # noqa: BLE001
            data = {}
        if resp.status_code >= 400 or not isinstance(data, dict):
            detail = data.get("detail") if isinstance(data, dict) else None
            return JSONResponse({"ok": False, "error": detail or "El servidor rechazó el archivo"}, status_code=502)
        return {"ok": True, "url": data.get("url") or data.get("path") or ""}

    @app.get("/native/menu/system-info")
    async def native_menu_system_info():
        bridge = _menu_bridge()
        system = _system_payload(runtime)
        if bridge is not None:
            system["session"] = _station_player(bridge.player_status(_session_user()))
        return {"ok": True, **system}

    @app.post("/native/menu/save-games")
    async def native_menu_save_games(payload: dict):
        """Persiste orden/favoritos en `client_games_json` (server o caché local)."""
        games = payload.get("games")
        if not isinstance(games, list):
            return _menu_fail("'games' debe ser una lista.")
        cleaned = [game for game in games if isinstance(game, dict) and game.get("id")]
        persisted = False
        try:
            response = await runtime.upstream.request(
                "POST",
                "/api/config/bulk",
                json_body={
                    "items": {
                        "client_games_json": json.dumps(cleaned, ensure_ascii=False)
                    }
                },
            )
            persisted = response.status_code < 400
            if not persisted:
                log.warning(
                    "No se pudo persistir el orden de juegos (HTTP %s)", response.status_code
                )
        except UpstreamError as exc:
            log.debug("Guardado de juegos sin servidor: %s", exc.detail)
        launcher = runtime.get_games()
        if launcher is not None:
            try:
                await asyncio.to_thread(launcher.update_games_local, cleaned)
            except Exception:  # noqa: BLE001
                log.warning("No se pudo actualizar el catálogo local", exc_info=True)
        if persisted:
            runtime.invalidate_client_config()
        return {"ok": True, "persisted": bool(persisted), "count": len(cleaned)}

    @app.post("/native/refresh-config")
    async def native_refresh_config():
        """El administrador pidió reenviar la configuración: se descarta la caché."""
        runtime.invalidate_client_config()
        return {"ok": True}

    @app.post("/native/menu/save-position")
    async def native_menu_save_position(payload: dict):
        bridge = _menu_bridge()
        if bridge is None:
            return _menu_fail("El puente del menú no está disponible", 501)
        try:
            return await asyncio.to_thread(
                bridge.save_position, payload.get("x"), payload.get("y")
            )
        except MenuError as exc:
            return _menu_fail(exc.message, exc.status)

    @app.get("/native/menu/position")
    async def native_menu_position():
        bridge = _menu_bridge()
        if bridge is None:
            return {"ok": True, "x": None, "y": None}
        return await asyncio.to_thread(bridge.load_position)

    @app.get("/native/menu/events")
    async def native_menu_events(since: int = 0):
        """Eventos de juegos/autosave desde `since` (seq incremental)."""
        bridge = _menu_bridge()
        if bridge is None:
            return {"ok": True, "seq": 0, "events": []}
        return await asyncio.to_thread(bridge.events_since, since)

    # ── player* (mapeado a la sesión del host y al PIN del backend) ──────
    def _station_player(player: dict[str, Any]) -> dict[str, Any]:
        """Sesiones walk-in: la cuenta del menú es la PC (ej. PC05).

        El cliente Público es compartido por todos los walk-in; mostrarlo como
        cuenta del menú no le dice nada al jugador. Se usa el nombre de la
        estación como "cuenta base" del menú.
        """
        try:
            if not player or not player.get("signedIn"):
                return player
            usuario = str(player.get("username") or "").strip().lower()
            if not usuario.startswith(("publico", "público", "invitado", "guest")):
                return player
            estacion = ""
            if isinstance(runtime.station, dict):
                estacion = str(runtime.station.get("name") or "").strip()
            estacion = estacion or str(runtime.settings.effective_name or "").strip()
            if not estacion:
                return player
            base = dict(player)
            # Walk-in / invitado: no es una cuenta real. El menú debe ofrecer
            # "Iniciar sesión" para que el jugador pueda entrar con la suya.
            base["username"] = estacion
            base["name"] = estacion
            base["is_station_account"] = True
            base["guest"] = True
            base["signedIn"] = False
            return base
        except Exception:  # noqa: BLE001 - nunca romper el menú por esto
            return player
    @app.get("/native/menu/player/status")
    @app.get("/native/menu/player-status")
    async def native_menu_player_status():
        bridge = _menu_bridge()
        if bridge is None:
            return _menu_fail("El puente del menú no está disponible", 501)
        player = _station_player(bridge.player_status(_session_user()))
        return {"ok": True, **player}

    @app.post("/native/menu/player/login")
    @app.post("/native/menu/player-login")
    async def native_menu_player_login(payload: dict):
        """Login del menú por usuario/contraseña o PIN legacy."""
        bridge = _menu_bridge()
        if bridge is None:
            return _menu_fail("El puente del menú no está disponible", 501)
        username = str(payload.get("user") or payload.get("username") or "").strip()
        secret = str(
            payload.get("pass") or payload.get("password") or payload.get("pin") or ""
        ).strip()
        if not secret:
            return _menu_fail("Ingresá tu contraseña o PIN.")
        client = None
        if username:
            try:
                candidate = await runtime.upstream.json(
                    "POST",
                    "/api/clients/login",
                    json_body={"username": username, "password": secret},
                )
                if isinstance(candidate, dict) and candidate.get("id"):
                    client = candidate
            except UpstreamError:
                client = None
        if client is None:
            station = runtime.station or {}
            station_id = station.get("id") or runtime.settings.station_id or None
            try:
                candidate = await runtime.upstream.json(
                    "POST",
                    "/api/clients/login",
                    json_body={"pin": secret, "station_id": station_id},
                )
            except UpstreamError as exc:
                if exc.status == 401:
                    return _menu_fail("Usuario, contraseña o PIN incorrecto.", 401)
                return _menu_fail(f"No se pudo validar el acceso: {exc.detail}", 502)
            if not isinstance(candidate, dict) or not (candidate.get("id") or candidate.get("client_id")):
                return _menu_fail("Usuario, contraseña o PIN incorrecto.", 401)
            client = candidate
            if username:
                haystack = f"{client.get('username') or ''} {client.get('full_name') or ''}".lower()
                if username.lower() not in haystack:
                    return _menu_fail("Ese PIN no corresponde al usuario indicado.", 401)
        session = _session_user() or {}
        rate = 0.0
        session_id = session.get("client_id") or session.get("id")
        client_id = client.get("id") or client.get("client_id")
        if session_id is not None and str(session_id) == str(client_id):
            rate = float(session.get("rate_per_hour") or 0)
        try:
            player = bridge.player_login(client, rate=rate)
        except MenuError as exc:
            return _menu_fail(exc.message, exc.status)
        log.info("Menú: login del cliente %s", client_id)
        return {"ok": True, **player}

    @app.post("/native/menu/player/signup")
    @app.post("/native/menu/player-signup")
    async def native_menu_player_signup(payload: dict | None = None):
        bridge = _menu_bridge()
        if bridge is None:
            return _menu_fail("El puente del menú no está disponible", 501)
        data = payload if isinstance(payload, dict) else {}
        username = str(data.get("user") or data.get("username") or "").strip()
        password = str(data.get("pass") or data.get("password") or "")
        if not re.fullmatch(r"[A-Za-z0-9._-]{3,32}", username):
            return _menu_fail("Usuario inválido: 3 a 32 caracteres (letras, números, . _ -).", 400)
        if len(password.strip()) < 4:
            return _menu_fail("La contraseña debe tener al menos 4 caracteres.", 400)
        raw, _source = await runtime.get_client_config_raw()
        runtime_payload = raw.get("client_runtime_options_json") if isinstance(raw, dict) else None
        runtime_config = json.loads(runtime_payload) if isinstance(runtime_payload, str) else runtime_payload
        registration = runtime_config.get("registration") if isinstance(runtime_config, dict) else None
        if not isinstance(registration, dict) or registration.get("allow_registration") is not True:
            return _menu_fail("El registro está deshabilitado. Pedí ayuda en recepción.", 403)
        body: dict[str, Any] = {
            "username": username,
            "password": password,
            "full_name": username,
            "tier": str(registration.get("default_tier") or "bronze"),
        }
        if registration.get("use_expiry"):
            try:
                value = max(1, int(registration.get("expiry_value") or 1))
            except (TypeError, ValueError):
                value = 1
            unit = str(registration.get("expiry_unit") or "years").lower()
            now = datetime.now(timezone.utc)
            if unit == "days":
                expires = now + timedelta(days=value)
            elif unit == "weeks":
                expires = now + timedelta(weeks=value)
            elif unit == "months":
                expires = now + timedelta(days=value * 30)
            else:
                expires = now + timedelta(days=value * 365)
            body["membership_expires_at"] = expires.isoformat()
        try:
            created = await runtime.upstream.json("POST", "/api/clients/", json_body=body)
        except UpstreamError as exc:
            detail = str(exc.detail or "")
            if exc.status == 400 and "exists" in detail.lower():
                return _menu_fail("Ese usuario ya existe.", 409)
            return _menu_fail(f"No se pudo crear la cuenta: {detail or exc.status}", 502)
        if not isinstance(created, dict) or not created.get("id"):
            return _menu_fail("El servidor no devolvió la cuenta creada.", 502)
        try:
            player = bridge.player_login(created, rate=0.0)
        except MenuError as exc:
            return _menu_fail(exc.message, exc.status)
        log.info("Menú: cuenta creada para %s", username)
        return {"ok": True, **player}

    @app.post("/native/menu/player/logout")
    @app.post("/native/menu/player-logout")
    async def native_menu_player_logout():
        bridge = _menu_bridge()
        if bridge is None:
            return _menu_fail("El puente del menú no está disponible", 501)
        player = bridge.player_logout()
        return {"ok": True, **player}

    @app.post("/native/menu/player/change-password")
    @app.post("/native/menu/player-change-password")
    async def native_menu_player_change_password(payload: dict | None = None):
        return _menu_fail("Cambiá el PIN en recepción.", 400)

    @app.post("/native/menu/player/prepare")
    @app.post("/native/menu/player-prepare")
    async def native_menu_player_prepare(payload: dict | None = None):
        bridge = _menu_bridge()
        if bridge is None:
            return _menu_fail("El puente del menú no está disponible", 501)
        try:
            return await asyncio.to_thread(
                bridge.player_prepare,
                _session_user(),
                payload or {},
                require_login=True,
            )
        except MenuError as exc:
            return _menu_fail(exc.message, exc.status)

    @app.post("/native/menu/player/save")
    @app.post("/native/menu/player-save")
    async def native_menu_player_save(payload: dict):
        bridge = _menu_bridge()
        if bridge is None:
            return _menu_fail("El puente del menú no está disponible", 501)
        config = _menu_config_cached(runtime)
        saves_config = config.get("playerSaves") if isinstance(config.get("playerSaves"), dict) else {}
        max_snapshots = int(saves_config.get("maxSnapshots") or 5)
        try:
            return await asyncio.to_thread(
                bridge.player_save,
                _session_user(),
                payload,
                max_snapshots=max_snapshots,
            )
        except MenuError as exc:
            return _menu_fail(exc.message, exc.status)

    @app.post("/native/menu/player/restore")
    @app.post("/native/menu/player-restore")
    async def native_menu_player_restore(payload: dict | None = None):
        bridge = _menu_bridge()
        if bridge is None:
            return _menu_fail("El puente del menú no está disponible", 501)
        try:
            return await asyncio.to_thread(
                bridge.player_restore, _session_user(), payload or {}
            )
        except MenuError as exc:
            return _menu_fail(exc.message, exc.status)

    @app.post("/native/menu/player/clear-game")
    @app.post("/native/menu/player-clear-game")
    async def native_menu_player_clear_game(payload: dict | None = None):
        bridge = _menu_bridge()
        if bridge is None:
            return _menu_fail("El puente del menú no está disponible", 501)
        try:
            return await asyncio.to_thread(
                bridge.player_clear_game, _session_user(), payload or {}
            )
        except MenuError as exc:
            return _menu_fail(exc.message, exc.status)

    @app.post("/native/menu/player/my-games")
    @app.get("/native/menu/player/my-games")
    @app.post("/native/menu/player-my-games")
    @app.get("/native/menu/player-my-games")
    async def native_menu_player_my_games():
        bridge = _menu_bridge()
        if bridge is None:
            return _menu_fail("El puente del menú no está disponible", 501)
        try:
            return await asyncio.to_thread(bridge.player_my_games, _session_user())
        except MenuError as exc:
            return _menu_fail(exc.message, exc.status)

    @app.post("/native/menu/player/track")
    @app.post("/native/menu/player-track")
    async def native_menu_player_track(payload: dict | None = None):
        bridge = _menu_bridge()
        if bridge is None:
            return _menu_fail("El puente del menú no está disponible", 501)
        try:
            return await asyncio.to_thread(
                bridge.player_track, _session_user(), payload or {}
            )
        except MenuError as exc:
            return _menu_fail(exc.message, exc.status)

    # ── media del menú (posters, wallpapers, branding) ───────────────────
    @app.get("/menu-media/{media_path:path}")
    async def menu_media(media_path: str):
        """Sirve `posters/…` y `wallpapers/…` desde `<ui>/menu/media`."""
        # Acepta las dos formas que usan las configs/UI: `posters/x.jpg` y
        # `media/posters/x.jpg` (el prefijo `media/` ya es la raíz servida).
        media_path = str(media_path or "").replace("\\", "/").lstrip("/")
        if media_path.startswith("media/"):
            media_path = media_path[len("media/"):]
        raw, _config_source = await runtime.get_client_config_raw()
        try:
            from .menu_bridge import MenuBridge  # type: ignore

            config = MenuBridge.parse_config(raw)
        except Exception:  # noqa: BLE001
            config = {}
        root = resolve_media_root(config, UI_DIR)
        candidate = safe_media_path(root, media_path)
        if candidate is None or not candidate.is_file():
            log.debug("menu-media no encontrado: %s", media_path)
            return JSONResponse({"ok": False, "error": "Archivo no encontrado"}, status_code=404)
        return FileResponse(
            str(candidate), headers={"Cache-Control": "public, max-age=300"}
        )

    # ── energía (modo administrador del lockscreen) ──────────────────────
    def _kiosk_active() -> bool:
        """Flag de guardia: `KioskGuard.is_active` (lo apaga /native/kiosk false).

        No crea el kiosco si todavía no existe: en ese caso se considera libre.
        """
        kiosk = runtime.kiosk
        if kiosk is None or kiosk is False:
            return False
        return bool(getattr(kiosk, "is_active", False))

    def _power_allowed(trusted: bool = False) -> tuple[bool, str]:
        from . import power  # type: ignore

        return power.power_allowed(
            kiosk_active=_kiosk_active(),
            demo=bool(runtime.settings.demo),
            dev=bool(runtime.settings.dev),
            trusted=bool(trusted),
        )

    @app.get("/native/power")
    async def native_power_status():
        """Indica si la UI puede mostrar las acciones de energía."""
        from . import power  # type: ignore

        allowed, reason = _power_allowed(trusted)
        return {
            "ok": True,
            "allowed": allowed,
            "reason": reason,
            "kiosk_active": _kiosk_active(),
            "demo": bool(runtime.settings.demo),
            "actions": list(power.ACTIONS),
            "dry_run_supported": True,
        }

    @app.post("/native/power")
    async def native_power(payload: dict):
        """Reinicia/apaga/cierra sesión/suspende, con confirmación explícita."""
        from . import power  # type: ignore

        action = str(payload.get("action") or "").strip().lower()
        # Una orden del servidor (botón Reiniciar/Apagar del administrador) se
        # ejecuta aunque el kiosco esté bloqueado.
        trusted = bool(payload.get("remote"))
        if action not in power.ACTIONS:
            return JSONResponse(
                {"ok": False, "error": f"Acción inválida: {action or '(vacía)'}"},
                status_code=400,
            )
        if payload.get("confirm") is not True:
            return JSONResponse(
                {"ok": False, "error": "Falta confirmación"}, status_code=400
            )
        allowed, reason = _power_allowed(trusted)
        if not allowed:
            return JSONResponse({"ok": False, "error": reason or "No permitido"}, status_code=403)
        try:
            delay = power.normalize_delay(payload.get("delay_s"))
            command = power.build_command(action, delay)
        except ValueError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)

        dry_run = bool(payload.get("dry_run"))
        if dry_run:
            log.warning(
                "POWER (dry_run): acción=%s delay=%ss comando=%s", action, delay, command
            )
            return {
                "ok": True,
                "dry_run": True,
                "executed": False,
                "action": action,
                "command": command,
                "delay_s": delay,
            }

        # Acción destructiva y deliberada: queda en host.log a nivel warning.
        log.warning("POWER: ejecutando %s en %ss (comando=%s)", action, delay, command)
        try:
            await asyncio.to_thread(power.execute_command, command)
        except power.PowerError as exc:
            log.error("POWER: falló la acción %s: %s", action, exc, exc_info=True)
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)
        except Exception:  # noqa: BLE001 - nunca tumbar el host por energía
            log.error("POWER: fallo inesperado ejecutando %s", action, exc_info=True)
            return JSONResponse(
                {"ok": False, "error": "No se pudo ejecutar la acción de energía."},
                status_code=500,
            )
        log.warning("POWER: acción %s ejecutada (delay=%ss)", action, delay)
        return {
            "ok": True,
            "dry_run": False,
            "executed": True,
            "action": action,
            "command": command,
            "delay_s": delay,
        }

    # ── estático (siempre al final: es el catch-all) ─────────────────────
    if UI_DIR.is_dir():
        # Sin caché: tras una actualización el WebView2 debe cargar el JS/CSS
        # nuevos (con caché se seguía viendo la interfaz vieja).
        @app.middleware("http")
        async def _no_cache_ui(request, call_next):  # noqa: ANN001
            response = await call_next(request)
            path = request.url.path or ""
            if not path.startswith("/api") and not path.startswith("/native") and not path.startswith("/ws"):
                response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
                response.headers["Pragma"] = "no-cache"
                response.headers["Expires"] = "0"
            return response

        app.mount("/", StaticFiles(directory=str(UI_DIR), html=True), name="ui")
    else:  # pragma: no cover
        log.error("No existe el directorio de UI: %s", UI_DIR)

    return app


# ─────────────────────────────── helpers ─────────────────────────────────

# ── menú: helpers ────────────────────────────────────────────────────────


def _local_ip() -> str:
    """IP local de la PC (sin resolver DNS externo si es posible)."""
    try:
        probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            probe.connect(("8.8.8.8", 80))
            return str(probe.getsockname()[0])
        finally:
            probe.close()
    except OSError:
        pass
    try:
        return socket.gethostbyname(socket.gethostname())
    except OSError:
        return "127.0.0.1"


def _system_payload(runtime: HostRuntime) -> dict[str, Any]:
    """Datos del equipo para el menú y `system-info`."""
    station = runtime.station or {}
    station_id = station.get("id")
    station_name = str(station.get("name") or "")
    try:
        hostname = socket.gethostname()
    except OSError:
        hostname = "PC"
    return {
        "hostname": hostname,
        "ip_local": _local_ip(),
        # La app del menú espera `station` como texto (computadora); se agrega
        # el id y el nombre por separado para el resto de los consumidores.
        "station": station_name or (str(station_id) if station_id is not None else ""),
        "station_id": station_id,
        "station_name": station_name,
        "uptime_s": round(time.time() - runtime.started_at, 1),
        "platform": "windows",
    }


async def _station_sleep(seconds: float) -> None:
    """Espera del loop de estación (inyectable en pruebas)."""
    await asyncio.sleep(seconds)


async def _health_check(base: str, timeout: float = 3.0) -> dict[str, Any]:
    """Prueba `GET {base}/api/health` y mide la latencia.

    Returns:
        dict con `ok`, `latency_ms` y `version`/`error` según corresponda.
    """
    base = str(base or "").strip().rstrip("/")
    started = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(timeout)) as client:
            response = await client.get(f"{base}/api/health")
    except (httpx.HTTPError, OSError) as exc:
        latency = round((time.monotonic() - started) * 1000, 1)
        return {
            "ok": False,
            "latency_ms": latency,
            "error": f"No se pudo conectar con el servidor ({exc.__class__.__name__}).",
        }
    latency = round((time.monotonic() - started) * 1000, 1)
    if response.status_code != 200:
        return {
            "ok": False,
            "latency_ms": latency,
            "error": f"El servidor respondió HTTP {response.status_code}.",
        }
    try:
        data = response.json()
    except ValueError:
        data = {}
    version = ""
    if isinstance(data, dict):
        version = str(data.get("version") or data.get("app_version") or "")
    return {
        "ok": True,
        "latency_ms": latency,
        "version": version,
        "instance_id": str(data.get("instance_id") or "") if isinstance(data, dict) else "",
    }


async def _menu_bundle(runtime: HostRuntime, *, force: bool = False) -> dict[str, Any]:
    """Config + catálogo + sesión + sistema para los endpoints del menú."""
    raw, config_source = await runtime.get_client_config_raw(force=force)
    launcher = runtime.get_games()
    if launcher is not None:
        try:
            catalog = await asyncio.to_thread(launcher.refresh, raw)
        except Exception:  # noqa: BLE001
            log.warning("No se pudo refrescar el catálogo para el menú", exc_info=True)
            catalog = {"source": "empty", "games": [], "menu": {}, "exe_root": r"C:\Juegos", "warnings": []}
    else:
        catalog = {"source": "empty", "games": [], "menu": {}, "exe_root": r"C:\Juegos", "warnings": []}
    return {
        "raw": raw,
        "catalog": catalog,
        "session_user": runtime.session_client_user(),
        "system": _system_payload(runtime),
        "server_online": config_source == "server",
    }


def _menu_config_cached(runtime: HostRuntime) -> dict[str, Any]:
    """Config del menú desde la última respuesta del servidor (sync)."""
    raw = runtime._client_config if isinstance(runtime._client_config, dict) else {}
    if not raw:
        return {}
    try:
        from .menu_bridge import MenuBridge  # type: ignore

        return MenuBridge.parse_config(raw)
    except Exception:  # noqa: BLE001
        return {}


# ── impresión: helpers ───────────────────────────────────────────────────


def _print_allowed_path(raw: Any) -> Path:
    """Valida la ruta de un archivo a imprimir. Lanza ValueError con mensaje."""
    text = str(raw or "").strip().strip('"')
    if not text:
        raise ValueError("Falta la ruta del archivo a imprimir.")
    path = Path(text).expanduser()
    try:
        path = path.resolve()
    except OSError:
        log.debug("No se pudo resolver la ruta %s", text, exc_info=True)
    if not path.is_file():
        raise ValueError(f"No existe el archivo: {path.name}")
    # Import perezoso: no cargar Pillow/PyMuPDF si nadie usa impresión.
    from . import print_analyzer  # type: ignore

    allowed = (
        print_analyzer.PDF_EXTENSIONS
        | print_analyzer.IMAGE_EXTENSIONS
        | print_analyzer.TEXT_EXTENSIONS
        | print_analyzer.CONVERTIBLE_EXTENSIONS
    )
    extension = path.suffix.lower()
    if extension not in allowed:
        raise ValueError(
            f"Formato no soportado: {extension or 'sin extensión'}. "
            "Se aceptan PDF, imágenes, TXT y documentos de Office."
        )
    return path


def _print_quote_opts(payload: dict[str, Any]) -> dict[str, Any]:
    """Extrae las opciones de cotización del cuerpo de los endpoints."""
    pages_range = payload.get("pages_range")
    if pages_range is None:
        pages_range = payload.get("pages")
    return {
        "printer": payload.get("printer") or "",
        "mode": payload.get("mode") or "auto",
        "copies": payload.get("copies") or 1,
        "pages_range": pages_range,
        "paper": payload.get("paper") or "A4",
        "paper_type": payload.get("paper_type") or "",
        "duplex": bool(payload.get("duplex")),
        "special_paper": bool(payload.get("special_paper")),
    }


def _public_analysis(analysis: dict[str, Any]) -> dict[str, Any]:
    """Copia del análisis sin rutas internas de conversión."""
    return {key: value for key, value in analysis.items() if key != "render_path"}


async def _analyze_for_print(runtime: HostRuntime, path: Path) -> dict[str, Any]:
    """Analiza un archivo usando la caché (en un hilo, sin bloquear el loop)."""
    cache = runtime.get_print_analysis()
    if cache is None:
        from . import print_analyzer  # type: ignore

        return await asyncio.to_thread(print_analyzer.analyze, path)
    return await asyncio.to_thread(cache.get_or_analyze, path)


def _print_client_info(runtime: HostRuntime) -> dict[str, Any]:
    """Cliente de la sesión actual (del journal local), si existe."""
    info: dict[str, Any] = {"client_id": None, "client_name": ""}
    journal = runtime.get_journal()
    if journal is None:
        return info
    try:
        data = journal.load() or {}
    except Exception:  # noqa: BLE001
        log.debug("no se pudo leer el journal para el cliente de impresión", exc_info=True)
        return info
    if not isinstance(data, dict):
        return info
    user = data.get("user") if isinstance(data.get("user"), dict) else {}
    if isinstance(user, dict):
        info["client_id"] = user.get("client_id") or user.get("id")
        info["client_name"] = str(user.get("full_name") or user.get("username") or "")
    return info


def _pick_file_blocking() -> str | None:
    """Abre el diálogo nativo de archivo y devuelve la ruta elegida."""
    # 1) pywebview: usa la ventana WebView2 ya abierta (diálogo nativo real).
    try:
        import webview  # type: ignore

        windows = getattr(webview, "windows", None) or []
        if windows:
            create_dialog = getattr(windows[0], "create_file_dialog", None)
            if callable(create_dialog):
                result = create_dialog(
                    webview.OPEN_DIALOG,
                    allow_multiple=False,
                    file_types=(
                        "Documentos e imágenes (*.pdf;*.jpg;*.jpeg;*.png;*.bmp;*.webp;*.txt;*.docx;*.pptx;*.xlsx)",
                        "Todos los archivos (*.*)",
                    ),
                )
                if not result:
                    return None
                first = result[0] if isinstance(result, (list, tuple)) else result
                return str(first)
    except Exception:  # noqa: BLE001 - sin ventana pywebview se usa tkinter
        log.debug("pywebview no pudo abrir el diálogo; se usa tkinter", exc_info=True)
    return _pick_file_tk()


def _pick_file_tk() -> str | None:
    """Diálogo de archivo con tkinter en su propio hilo.

    Se usa cuando no hay ventana pywebview (modo navegador o servidor solo).
    """
    try:
        import tkinter
        from tkinter import filedialog
    except Exception:  # noqa: BLE001
        log.warning("No hay pywebview ni tkinter para abrir el diálogo de archivo")
        return None
    result: dict[str, str | None] = {"path": None}

    def _worker() -> None:
        root = None
        try:
            root = tkinter.Tk()
            root.withdraw()
            try:
                root.attributes("-topmost", True)
            except Exception:  # noqa: BLE001
                log.debug("tkinter no aceptó -topmost", exc_info=True)
            result["path"] = filedialog.askopenfilename(
                parent=root,
                title="Elegir archivo para imprimir",
                filetypes=[
                    (
                        "Documentos e imágenes",
                        "*.pdf *.jpg *.jpeg *.png *.bmp *.webp *.txt *.docx *.pptx *.xlsx",
                    ),
                    ("Todos los archivos", "*.*"),
                ],
            ) or None
        except Exception:  # noqa: BLE001
            log.warning("El diálogo tkinter falló", exc_info=True)
        finally:
            if root is not None:
                try:
                    root.destroy()
                except Exception:  # noqa: BLE001
                    log.debug("No se pudo cerrar el root de tkinter", exc_info=True)

    thread = threading.Thread(target=_worker, name="PrintPickDialog", daemon=True)
    thread.start()
    thread.join(timeout=300.0)
    if thread.is_alive():
        log.warning("El diálogo de archivo sigue abierto; se responde sin ruta")
        return None
    return result["path"]


async def _calculate_print(runtime: HostRuntime, payload: dict) -> tuple[float, list[dict], int]:
    """Calcula el precio de un trabajo de impresión usando la calculadora existente."""
    pages = max(0, min(500, int(payload.get("pages") or 0)))
    color = bool(payload.get("color"))
    printer_name = str(payload.get("printer") or "")
    duplex = bool(payload.get("duplex"))

    cfg_map: dict[str, Any] = {}
    try:
        cfg_map = await runtime.upstream.json("GET", "/api/config/") or {}
        if isinstance(cfg_map, dict) and "config" in cfg_map and isinstance(cfg_map["config"], dict):
            cfg_map = cfg_map["config"]
    except (UpstreamError, ValueError):
        cfg_map = {}

    try:
        import sys
        if str(ROOT.parent) not in sys.path:
            sys.path.insert(0, str(ROOT.parent))
        from shared.print_system import (  # type: ignore
            DEFAULT_SAMPLE_JOB, calculate_job, load_print_config,
        )

        config_data = load_print_config(cfg_map if isinstance(cfg_map, dict) else {})
        printers = config_data.get("printers") or []
        key = ""
        for p in printers:
            if printer_name and str(p.get("name", "")).lower() == printer_name.lower():
                key = str(p.get("internal_name") or "")
                break
        if not key and printers:
            key = str(printers[0].get("internal_name") or "")

        job = dict(DEFAULT_SAMPLE_JOB)
        job["page_count"] = pages
        job["pages"] = [
            {"page": i + 1,
             "black": 0 if color else 1000,
             "color": 1000 if color else 0,
             "white": 0}
            for i in range(pages)
        ]
        result = calculate_job(key, config_data, job)
        total = float(result.get("total") or 0.0)
        if duplex:
            adv = config_data.get("advanced") or {}
            total += float(adv.get("duplex_surcharge") or 0.0) * max(1, pages // 2)
        detail = result.get("pages") or []
        return round(total, 2), detail, int(result.get("page_count") or pages)
    except Exception:  # noqa: BLE001
        # Fallback honesto: sin calculadora, no inventar precios.
        log.warning("calculadora de impresión no disponible", exc_info=True)
        return 0.0, [], pages


# objetivos permitidos para /native/launch (whitelist, nunca shell libre)
_LAUNCH_WHITELIST: dict[str, list[str]] = {
    "steam": [r"C:\Program Files (x86)\Steam\steam.exe"],
    "discord": [os.path.expandvars(r"%LOCALAPPDATA%\Discord\Update.exe")],
    "navegador": ["msedge.exe"],
    "explorador": ["explorer.exe"],
    "calculadora": ["calc.exe"],
    "bloc": ["notepad.exe"],
}


def _launch(target: str) -> tuple[bool, str]:
    if not target:
        return False, "target vacío"
    candidates = _LAUNCH_WHITELIST.get(target)
    if candidates is None:
        return False, f"objetivo no permitido: {target}"
    for cand in candidates:
        try:
            if os.path.sep in cand:
                if os.path.exists(cand):
                    os.startfile(cand)  # noqa: S606 - ruta de whitelist
                    return True, ""
                continue
            os.startfile(cand)  # noqa: S606 - ejecutable en PATH
            return True, ""
        except OSError:
            continue
    return False, "no se encontró el programa"
