import sys
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
import os
import secrets
from backend.models.database import (
    async_session,
    init_db,
    ensure_session_billing_columns,
    ensure_hardware_reading_columns,
)
from backend.seeding import seed_menu_catalog
from backend.routes import (
    stations,
    clients,
    dashboard,
    ws,
    users,
    config,
    tariffs,
    lockscreen,
    promotions,
    codes,
    print as print_routes,
    game_metadata,
    cash,
    cash_shift,
    cafeteria,
    backup,
    updates,
    local_fs,
    game_accounts,
    support,
    remote,
    reservations,
    portal,
    rewards,
)
from backend.utils.logger import configure_logging, get_logger
from shared.ntp_clock import start_ntp_sync
from config import get_settings

configure_logging()
logger = get_logger(__name__)

settings = get_settings()
SERVER_STARTED_AT = datetime.now(timezone.utc)
SERVER_INSTANCE_ID = secrets.token_hex(8)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    # Migración automática de columnas de cobro (tolerancia / bloques) en bases viejas.
    try:
        await ensure_session_billing_columns()
        await ensure_hardware_reading_columns()
        from backend.models.database import ensure_support_chat_columns
        try:
            await ensure_support_chat_columns()
        except Exception:  # noqa: BLE001
            pass
    except Exception:
        logger.exception("Migración automática de cobro por bloques falló")
    # Importa multimedia legacy (rutas absolutas de Windows) a static/ y normaliza URLs.
    try:
        from backend.services.media_migration import migrate_legacy_media

        async with async_session() as _media_db:
            await migrate_legacy_media(_media_db)
    except Exception:
        logger.exception("Migración automática de multimedia legacy falló")
    try:
        async with async_session() as _db:
            await seed_menu_catalog(_db)
            from backend.seeding import remove_bada_games

            await remove_bada_games(_db)
    except Exception:
        logger.exception("No se pudo sembrar el catálogo del menú")
    try:
        from backend.routes.config import cleanup_preloaded_public_avatars

        cleanup_preloaded_public_avatars()
    except Exception:
        logger.exception("No se pudieron limpiar las fotos públicas de ejemplo")
    logger.info(
        "%s server started on %s:%s (instance %s)",
        settings.APP_NAME,
        settings.SERVER_HOST,
        settings.SERVER_PORT,
        SERVER_INSTANCE_ID,
    )

    # ── Sincronización NTP (reloj de billing seguro) ──────────────────────────
    await start_ntp_sync()

    import asyncio
    from backend.services.background_tasks import monitor_offline_stations
    from backend.services.backups import backup_scheduler

    bg_task = asyncio.create_task(monitor_offline_stations())
    # Vigila si hay otro servidor Ranch-Geek en la red (los clientes podrían
    # conectarse a él y el administrador dejaría de verlos).
    try:
        from backend.services import server_registry

        registry_task = asyncio.create_task(server_registry.watch(), name="server-registry")
    except Exception:  # noqa: BLE001
        registry_task = None
        logger.exception("No se pudo vigilar la red en busca de otros servidores")
    backup_task = asyncio.create_task(backup_scheduler(), name="backup-scheduler")

    # Cobro en vivo: descuenta el saldo mientras la sesión corre y cierra la
    # cuenta cuando se queda sin saldo (sin fiado).
    from backend.services.live_billing import live_billing_loop

    live_stop = asyncio.Event()
    live_task = asyncio.create_task(live_billing_loop(live_stop), name="live-billing")

    # Descubrimiento instantáneo para los clientes (UDP 34290).
    try:
        from backend.services.beacon import start_beacon, stop_beacon

        await start_beacon(settings.APP_NAME or "RanchGeek", int(settings.SERVER_PORT),
                   port=int(getattr(settings, "BEACON_PORT", 34290)))
    except Exception:  # noqa: BLE001 - nunca impedir el arranque
        logger.exception("No se pudo iniciar el anuncio UDP del servidor")

    yield
    live_stop.set()
    live_task.cancel()
    bg_task.cancel()
    backup_task.cancel()
    if registry_task is not None:
        registry_task.cancel()
    try:
        from backend.services.beacon import stop_beacon

        stop_beacon()
    except Exception:  # noqa: BLE001
        pass
    try:
        from backend.services.backups import run_shutdown_backup

        shutdown_backup = await run_shutdown_backup()
        if shutdown_backup and shutdown_backup.get("ok"):
            logger.info("Respaldo al cerrar el sistema completado.")
    except Exception:  # noqa: BLE001 - nunca impedir el apagado
        logger.exception("No se pudo completar el respaldo al cerrar el sistema.")
    logger.info("%s server shutting down.", settings.APP_NAME)


app = FastAPI(
    title=settings.APP_NAME,
    version=settings.APP_VERSION,
    lifespan=lifespan,
)

@app.middleware("http")
async def _static_cors(request, call_next):
    """Permite leer /static desde la UI local del cliente (otro origen).

    El cliente sirve su interfaz en http://127.0.0.1:<puerto> y descarga el
    GIF/video de la pantalla de inicio desde este servidor: sin esta cabecera
    el navegador bloquea el fetch por CORS y el archivo nunca llega.
    """
    response = await call_next(request)
    if request.url.path.startswith("/static/"):
        response.headers["Access-Control-Allow-Origin"] = "*"
        response.headers["Access-Control-Allow-Methods"] = "GET, HEAD, OPTIONS"
        response.headers["Access-Control-Allow-Headers"] = "*"
    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins_list,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)

app.include_router(stations.router, prefix="/api")
app.include_router(clients.router, prefix="/api")
app.include_router(dashboard.router, prefix="/api")
app.include_router(users.router, prefix="/api")
app.include_router(config.router, prefix="/api")
app.include_router(config.icons_static_router)
app.include_router(tariffs.router, prefix="/api")
app.include_router(promotions.router, prefix="/api")
app.include_router(codes.router, prefix="/api")
app.include_router(print_routes.router, prefix="/api")
app.include_router(game_metadata.router, prefix="/api")
app.include_router(cash.router, prefix="/api")
app.include_router(cash_shift.router, prefix="/api")
app.include_router(cafeteria.router, prefix="/api")
app.include_router(backup.router, prefix="/api")
app.include_router(updates.router)
app.include_router(local_fs.router, prefix="/api")
app.include_router(game_accounts.router, prefix="/api")
app.include_router(updates.router_api)
app.include_router(support.router, prefix="/api")
app.include_router(remote.router, prefix="/api")
app.include_router(reservations.router, prefix="/api")
app.include_router(portal.router, prefix="/api")
app.include_router(rewards.router, prefix="/api")
app.include_router(lockscreen.router)
app.include_router(ws.router)

# Portal web para clientes (móvil): /portal
from backend.models.database import _app_root as _rg_app_root  # noqa: E402

_PORTAL_DIR = _rg_app_root() / "static" / "portal"
try:
    _PORTAL_DIR.mkdir(parents=True, exist_ok=True)
    app.mount("/portal", StaticFiles(directory=str(_PORTAL_DIR), html=True), name="portal")
except Exception:  # noqa: BLE001 - si falla, la API igual arranca
    pass

# Serve uploaded public avatars as static files
def _app_root() -> Path:
    """Raíz de datos: RANCHGEEK_HOME (modo congelado) o Server/."""
    env_home = os.environ.get("RANCHGEEK_HOME")
    if env_home:
        return Path(env_home).expanduser().resolve()
    if getattr(sys, 'frozen', False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent


_PUBLIC_AVATARS_DIR = _app_root() / "static" / "avatars" / "public"
_PUBLIC_AVATARS_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/avatars/public", StaticFiles(directory=str(_PUBLIC_AVATARS_DIR)), name="public_avatars")

# Servir imágenes de artículos de ventas y recursos estáticos del servidor.
_PRODUCT_STATIC_DIR = _app_root() / "static"
_PRODUCT_STATIC_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/static", StaticFiles(directory=str(_PRODUCT_STATIC_DIR)), name="static_products")


@app.get("/")
async def root():
    return {
        "app": settings.APP_NAME,
        "version": settings.APP_VERSION,
        "status": "running",
    }


@app.get("/api/health")
async def health():
    from shared.ntp_clock import get_ntp_status
    ntp = get_ntp_status()
    return {
        "status": "ok",
        "started_at": SERVER_STARTED_AT.isoformat(),
        "instance_id": SERVER_INSTANCE_ID,
        "ntp": ntp,
    }


@app.get("/api/ntp-status")
async def ntp_status():
    """Devuelve el estado de sincronización NTP del servidor de billing."""
    from shared.ntp_clock import get_ntp_status, ntp_utc_now
    ntp = get_ntp_status()
    return {
        **ntp,
        "server_time_ntp": ntp_utc_now().isoformat(),
        "warning": (
            "Reloj local sin corrección NTP — posible imprecisión en billing"
            if not ntp["synced"] else None
        ),
    }


@app.get("/api/diagnostics/servers")
async def diagnostics_servers():
    """Servidores Ranch-Geek detectados en la red (además de este)."""
    from backend.services import server_registry

    return server_registry.snapshot()
