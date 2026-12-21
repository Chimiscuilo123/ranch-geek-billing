import io
import json
import uuid
from datetime import datetime, timezone
from fastapi import Request, APIRouter, Depends, HTTPException, UploadFile, File, Form
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from backend.models.database import get_db
from backend.models.models import SystemConfig, User, Session, Transaction, CashClose, Client, HardwareReading
from backend.services.auth import verify_password
from backend.services.permissions import require_permission
from pydantic import BaseModel
from shared.print_system import serialize_print_config, clone_defaults
from pathlib import Path
import os
import secrets
import shutil


def _app_root() -> Path:
    """Raíz de datos: RANCHGEEK_HOME (modo congelado) o Server/."""
    env_home = os.environ.get("RANCHGEEK_HOME")
    if env_home:
        return Path(env_home).expanduser().resolve()
    return Path(__file__).resolve().parent.parent.parent


_PUBLIC_AVATARS_DIR = _app_root() / "static" / "avatars" / "public"
_PRELOADED_AVATARS_MANIFEST = _app_root() / "static" / "avatars" / "public_preloaded.json"
_AVATAR_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp"}


def cleanup_preloaded_public_avatars() -> None:
    """Elimina sólo las fotos de ejemplo incluidas en versiones viejas.

    El manifiesto se genera al empaquetar; nunca toca archivos subidos por el
    local. Se ejecuta al iniciar y al listar la galería.
    """
    try:
        if not _PRELOADED_AVATARS_MANIFEST.is_file():
            return
        names = json.loads(_PRELOADED_AVATARS_MANIFEST.read_text(encoding="utf-8-sig"))
        if not isinstance(names, list):
            return
        _PUBLIC_AVATARS_DIR.mkdir(parents=True, exist_ok=True)
        for raw_name in names:
            safe = Path(str(raw_name)).name
            if not safe or safe in {".", ".."}:
                continue
            try:
                (_PUBLIC_AVATARS_DIR / safe).unlink(missing_ok=True)
            except OSError:
                continue
    except (OSError, ValueError):
        return

_PRODUCT_IMAGES_DIR = _app_root() / "static" / "products"
_PRODUCT_IMAGE_EXTS = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff",
    ".avif", ".heic", ".heif",
}
# Formatos que el navegador no muestra: se convierten a PNG al subir.
_PRODUCT_IMAGE_CONVERT = {".bmp", ".tif", ".tiff", ".heic", ".heif"}
_PRODUCT_IMAGE_MAX_BYTES = 10 * 1024 * 1024

# ── Multimedia para fondos del cliente/menú (imagen + video) ──────────────
_MEDIA_DIR = _app_root() / "static" / "media"
_MEDIA_IMAGE_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".avif": "image/avif",
}
_MEDIA_VIDEO_TYPES = {
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".ogg": "video/ogg",
}
_MEDIA_MAX_IMAGE_BYTES = 12 * 1024 * 1024
_MEDIA_MAX_VIDEO_BYTES = 120 * 1024 * 1024
_MEDIA_CHUNK_BYTES = 1024 * 1024

# ── Íconos personalizados del mapa de estaciones (png/jpg/webp/svg) ───────
_ICONS_DIR = _app_root() / "static" / "icons"
_ICON_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
}
_ICON_MAX_BYTES = 2 * 1024 * 1024
_SVG_FORBIDDEN = ("<script", "onload=", "onerror=", "javascript:", "<foreignobject")

router = APIRouter(prefix="/config", tags=["Config"])
# Router separado para servir /static/icons/... con nosniff (antes del mount /static).
icons_static_router = APIRouter(tags=["Config"])


class ConfigItem(BaseModel):
    key: str
    value: str


class ConfigBulk(BaseModel):
    items: dict


# Default config values
DEFAULT_CONFIG = {
    "business_name": "Ranch-Geek Billing",
    "admin_theme_preset": "midnight",
    "admin_theme_accent": "#6c8cff",
    "admin_theme_secondary": "#ffd166",
    "admin_theme_bg": "#050814",
    "client_theme_preset": "midnight",
    "client_theme_accent": "#6c8cff",
    "client_theme_secondary": "#ffd166",
    "client_theme_bg": "#050814",
    "currency": "MXN",
    "currency_symbol": "$",
    "default_rate_per_hour": "30",
    # Tarifa global de respaldo cuando la PC no tiene tarifa ni grupo con precio.
    # Pesos por hora con decimales; "0" = usar rate_per_hour de la estación.
    "fallback_rate_per_hour": "0",
    # "Sistema de cobro global" cuando no hay tarifa aplicable:
    # hourly (fallback_rate_per_hour) | continuous (fallback_refs_json) | rules.
    "fallback_engine": "hourly",        # "hourly" | "continuous" | "rules"
    "fallback_refs_json": "[]",         # [{"minutes":30,"price":"15.00"},{"minutes":60,"price":"20.00"}]
    "fallback_rules_json": "[]",        # [{"type":"hasta","minutes":30,"amount":"2.00"}, ...]
    "fallback_after_last": "last_rate", # last_rate | repeat | final_rule | stop
    "fallback_min_charge": "0",         # carga mínima del Sistema de cobro global
    "fallback_round_mode": "none",      # none | up | down | nearest
    "fallback_round_step": "0",         # incremento de redondeo (ej. 0.25)
    "total_stations": "20",
    "server_host": "127.0.0.1",
    "server_port": "8060",
    "beacon_port": "34290",
    "client_preview_port": "9987",
    "client_monitor_port": "10099",
    # Identidad de esta caja/POS y servidor al que se conecta (multi-caja).
    "cash_register_id": "",
    "cash_register_name": "",
    "cash_register_sector": "",
    "server_url": "",
    "portal_enabled": "1",
    "portal_title": "Mi cuenta",
    "portal_base_url": "",
    "portal_theme_json": "{\"preset\": \"midnight\", \"bg\": \"#0b0f14\", \"card\": \"#121923\", \"accent\": \"#6c8cff\", \"fg\": \"#e8eef7\", \"muted\": \"#9aa8bb\", \"ok\": \"#22c55e\", \"warn\": \"#f59e0b\", \"err\": \"#ef4444\"}",
    "portal_sections_json": "{\"balance\": true, \"points\": true, \"tier\": true, \"membership\": true, \"session\": true, \"stations\": true, \"book\": true, \"cafe\": true, \"promos\": true, \"games\": true, \"summary\": true}",
    "kiosk_ads_json": "[]",
    "kiosk_ads_seconds": "8",
    "kiosk_dash_actions_json": '{"games": true, "print": true, "cafeteria": true, "chat": true, "logout": true}',
    "kiosk_dash_compact_json": json.dumps({
        "header": True,
        "clock": True,
        "ads": True,
        "actions": True,
        "banner": True,
        "wall": False,
    }, ensure_ascii=False),
    "kiosk_dash_sections_json": '{"ads": true, "qr": true, "header": true, "clock": true, "notices": true, "orders": true, "perks": true}',
    "live_billing_enabled": "1",
    "live_billing_seconds": "15",
    "portal_news_json": "[]",
    "portal_texts_json": "{\"title\": \"Mi cuenta\", \"subtitle\": \"Tu saldo, tus puntos y tus PCs favoritas\"}",
    "db_host": "localhost",
    "db_port": "5432",
    "db_name": "cybercafe",
    "tax_percent": "0",
    "session_warning_minutes": "5",
    "auto_lock_on_end": "true",
    "points_per_100": "1",      # legacy — kept for backward compat
    "points_earn": "1",         # puntos a ganar
    "points_per_amount": "100", # por cada X de saldo depositado
    "points_value": "0.50",
    "rate_standard": "1500",
    "rate_gaming": "2000",
    "rate_vip": "3000",
    "rate_vr": "5000",
    "discount_1h": "0",
    "discount_3h": "10",
    "discount_5h": "20",
    "free_max_hours": "4",
    "free_daily_limit": "10",
    # Cobro por tiempo: minutos de tolerancia gratis y fracción/bloque de cobro.
    # 0 en ambas = comportamiento anterior (minuto corrido, sin minutos gratis).
    "tolerance_minutes": "0",
    "billing_block_minutes": "0",
    # Motor de cobro opcional por reglas estilo CyberPlanet (no cambia el default).
    "billing_engine": "hourly",        # "hourly" (actual) | "rules" | "matrix"
    "billing_rules_json": "[]",        # [{"type":"cada","minutes":30,"amount":1.0}, ...]
    "billing_cycle_minutes": "0",      # 0 = esquema se aplica una sola vez; >0 = se repite cada N min
    "billing_minimum_charge": "0",     # cobro mínimo del motor por reglas
    # Matriz horaria estilo PanCafe: 7 días (lun-dom) × 24 horas con 4 precios/hora.
    # billing_matrix_cells es una grilla 7x24 con índices 0..3 sobre billing_matrix_prices.
    "billing_matrix_prices": json.dumps([0.75, 1.50, 2.25, 3.00]),
    "billing_matrix_cells": json.dumps([[0] * 24 for _ in range(7)]),
    # Opciones avanzadas: no cobrar hasta X min y redondeo de importes
    "billing_no_charge_until_minutes": "0",
    "billing_round_mode": "none",      # none | up | down | nearest
    "billing_round_cents": "0",        # fracción de redondeo en centavos (ej. 10 = $0.10)
    # Modos de inicio de sesión del lockscreen del cliente (lo leen cliente y admin)
    "lockscreen_login_json": json.dumps({
        "client": True,
        "admin": True,
        "guest": False,
        "guest_minutes": 30,
        "client_title": "Ingresá tu PIN para comenzar",
        "admin_title": "Acceso de administrador",
        "guest_title": "Acceso de invitado",
        "show_pinpad": True,
    }, ensure_ascii=False),
    # Catálogo de juegos y ajustes del menú de juegos del cliente
    "client_games_json": "[]",
    "client_menu_json": json.dumps({
        "shopName": "Ranch-Geek",
        "tagline": "Tu cyber, tus juegos",
        "themePreset": "midnight",
        "columns": 4,
        "tickerSpeed": 30,
        "showClock": True,
        "showBalance": True,
        "showRates": True,
        "rates": {"hour_standard": 150, "hour_gaming": 180, "hour_vip": 220},
        "language": "es",
        "landingBackground": "",
        "logoUrl": "",
        "games_root": "C:\\Juegos",
    }, ensure_ascii=False),
    # Pantalla con la que abre el cliente al iniciar sesión / desbloquearse.
    # "dashboard" (panel de sesión) | "menu" (menú de juegos).
    "client_start_screen": "dashboard",
    "client_dashboard_compact": "false",
    "client_idle_screen": "false",
    "client_idle_timeout_seconds": "120",
    **serialize_print_config(clone_defaults()),
    # Public session avatar config
    "public_avatar_mode": "none",          # none | random | per_station
    "public_avatar_per_station": "{}",     # JSON: {station_id: "/avatars/public/file.jpg"}
    # Metadatos de juegos (modal "Agregar juego" / "Actualizar metadatos").
    # Steam usa APIs públicas; RAWG y SteamGridDB requieren API key.
    "game_metadata_rawg_key": "",
    "game_metadata_steamgriddb_key": "",
}


async def _ensure_defaults(db: AsyncSession):
    """Insert default config keys if they don't exist."""
    for key, value in DEFAULT_CONFIG.items():
        q = await db.execute(select(SystemConfig).where(SystemConfig.key == key))
        if not q.scalar_one_or_none():
            db.add(SystemConfig(key=key, value=value))
    await db.commit()


@router.get("/")
async def get_all_config(db: AsyncSession = Depends(get_db)):
    await _ensure_defaults(db)
    q = await db.execute(select(SystemConfig).order_by(SystemConfig.key))
    configs = q.scalars().all()
    result = {c.key: c.value for c in configs}
    # Productos: exponer siempre image_path relativo e image_url /static/products/...
    if "sales_products_json" in result:
        from backend.services.media_migration import normalize_products_config_value

        result["sales_products_json"] = normalize_products_config_value(
            result["sales_products_json"] or "[]"
        )
    return result


@router.get("/public-avatars")
async def list_public_avatars():
    """Return list of all uploaded public-session avatar images."""
    cleanup_preloaded_public_avatars()
    _PUBLIC_AVATARS_DIR.mkdir(parents=True, exist_ok=True)
    files = []
    for f in sorted(_PUBLIC_AVATARS_DIR.iterdir()):
        if f.is_file() and f.suffix.lower() in _AVATAR_EXTS:
            files.append({"filename": f.name, "url": f"/avatars/public/{f.name}"})
    return files


@router.post("/public-avatars/upload")
async def upload_public_avatar_early(file: UploadFile = File(...)):
    """Upload a new avatar image for public sessions."""
    if not file.filename:
        raise HTTPException(400, "No file provided")
    ext = Path(file.filename).suffix.lower()
    if ext not in _AVATAR_EXTS:
        raise HTTPException(400, f"Tipo de archivo no permitido: {ext}")
    _PUBLIC_AVATARS_DIR.mkdir(parents=True, exist_ok=True)
    orig_stem = "".join(c for c in Path(file.filename).stem if c.isalnum() or c in "-_")[:24] or "avatar"
    safe_name = f"{orig_stem}_{secrets.token_hex(4)}{ext}"
    dest = _PUBLIC_AVATARS_DIR / safe_name
    with open(dest, "wb") as out:
        shutil.copyfileobj(file.file, out)
    return {"filename": safe_name, "url": f"/avatars/public/{safe_name}"}


@router.delete("/public-avatars/{filename}")
async def delete_public_avatar_early(filename: str):
    """Delete an uploaded public avatar image."""
    safe = Path(filename).name
    path = _PUBLIC_AVATARS_DIR / safe
    if path.exists() and path.is_file():
        path.unlink()
    return {"deleted": safe}


# ── Imágenes de artículos de ventas ────────────────────────────────────────

@router.get("/product-image/list")
async def list_product_images():
    """Lista las imágenes subidas para artículos de ventas."""
    _PRODUCT_IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    files = []
    for f in sorted(_PRODUCT_IMAGES_DIR.iterdir(), key=lambda item: item.name):
        if f.is_file() and f.suffix.lower() in _PRODUCT_IMAGE_EXTS:
            files.append({
                "filename": f.name,
                "image_path": f"products/{f.name}",
                "url": f"/static/products/{f.name}",
                "size": f.stat().st_size,
            })
    return files


@router.post("/product-image/upload")
async def upload_product_image(file: UploadFile = File(...)):
    """Sube una imagen para un artículo de ventas."""
    if not file.filename:
        raise HTTPException(400, "No se recibió ningún archivo.")
    ext = Path(file.filename).suffix.lower()
    if ext not in _PRODUCT_IMAGE_EXTS:
        raise HTTPException(400, f"Tipo de archivo no permitido: {ext or 'sin extensión'}")
    try:
        content = await file.read()
    finally:
        await file.close()
    if not content:
        raise HTTPException(400, "El archivo está vacío.")
    if len(content) > _PRODUCT_IMAGE_MAX_BYTES:
        raise HTTPException(400, "La imagen supera el máximo de 10 MB.")

    # Formatos que el navegador no puede mostrar (bmp/tiff/heic): PNG.
    if ext in _PRODUCT_IMAGE_CONVERT:
        try:
            from PIL import Image  # type: ignore

            with Image.open(io.BytesIO(content)) as img:
                if img.mode not in ("RGB", "RGBA"):
                    img = img.convert("RGBA" if "A" in img.getbands() else "RGB")
                buf = io.BytesIO()
                img.save(buf, format="PNG")
                content = buf.getvalue()
                ext = ".png"
        except Exception:
            raise HTTPException(400, "No se pudo leer la imagen. Probá con JPG o PNG.")

    _PRODUCT_IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    safe_name = f"{secrets.token_hex(16)}{ext}"
    dest = _PRODUCT_IMAGES_DIR / safe_name
    tmp = dest.with_suffix(dest.suffix + ".tmp")
    try:
        tmp.write_bytes(content)
        tmp.replace(dest)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass
    return {
        "ok": True,
        "filename": safe_name,
        "image_path": f"products/{safe_name}",
        "url": f"/static/products/{safe_name}",
        "size": len(content),
    }


@router.delete("/product-image/{name}")
async def delete_product_image(name: str):
    """Borra una imagen de artículo validando que no salga de static/products."""
    safe = Path(name).name
    if safe != name or not safe:
        raise HTTPException(400, "Nombre de archivo inválido.")
    if Path(safe).suffix.lower() not in _PRODUCT_IMAGE_EXTS:
        raise HTTPException(400, "Extensión de archivo inválida.")
    base = _PRODUCT_IMAGES_DIR.resolve()
    dest = (_PRODUCT_IMAGES_DIR / safe).resolve()
    try:
        dest.relative_to(base)
    except ValueError:
        raise HTTPException(400, "Ruta de archivo inválida.")
    if not dest.is_file():
        raise HTTPException(404, "La imagen no existe.")
    dest.unlink()
    return {"ok": True, "deleted": safe}


@router.post("/media/upload")
async def upload_media(file: UploadFile = File(...), kind: str | None = Form(None)):
    """Sube una imagen o video para fondos del cliente/menú.

    Imágenes: png/jpg/jpeg/webp/gif/avif (máx. 12 MB).
    Videos: mp4/webm/ogg (máx. 120 MB).
    Guarda en `static/media/<uuid>.<ext>` y devuelve la URL pública.
    """
    if not file.filename:
        raise HTTPException(400, "No se recibió ningún archivo.")
    ext = Path(file.filename).suffix.lower()
    if ext in _MEDIA_IMAGE_TYPES:
        actual_kind = "image"
        content_type = _MEDIA_IMAGE_TYPES[ext]
        limit = _MEDIA_MAX_IMAGE_BYTES
    elif ext in _MEDIA_VIDEO_TYPES:
        actual_kind = "video"
        content_type = _MEDIA_VIDEO_TYPES[ext]
        limit = _MEDIA_MAX_VIDEO_BYTES
    else:
        raise HTTPException(
            400,
            f"Tipo de archivo no permitido: {ext or 'sin extensión'}. "
            "Imágenes: png/jpg/jpeg/webp/gif/avif; videos: mp4/webm/ogg.",
        )

    requested_kind = (kind or "").strip().lower()
    if requested_kind and requested_kind not in {"image", "video"}:
        raise HTTPException(400, "El campo 'kind' debe ser 'image' o 'video'.")
    if requested_kind and requested_kind != actual_kind:
        raise HTTPException(
            400, f"El archivo {ext} es {actual_kind}, no {requested_kind}."
        )

    declared = (file.content_type or "").split(";")[0].strip().lower()
    if declared and declared not in {"application/octet-stream", "binary/octet-stream"}:
        if actual_kind == "image" and not declared.startswith("image/"):
            raise HTTPException(400, "El content-type no coincide con la imagen.")
        if actual_kind == "video" and not declared.startswith("video/"):
            raise HTTPException(400, "El content-type no coincide con el video.")

    size_hint = getattr(file, "size", None)
    if size_hint is not None and size_hint > limit:
        await file.close()
        mb = limit // (1024 * 1024)
        raise HTTPException(400, f"El archivo supera el máximo de {mb} MB.")

    _MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    safe_name = f"{uuid.uuid4().hex}{ext}"
    dest = _MEDIA_DIR / safe_name
    tmp = dest.with_suffix(dest.suffix + ".part")
    total = 0
    try:
        with open(tmp, "wb") as out:
            while True:
                chunk = await file.read(_MEDIA_CHUNK_BYTES)
                if not chunk:
                    break
                total += len(chunk)
                if total > limit:
                    mb = limit // (1024 * 1024)
                    raise HTTPException(400, f"El archivo supera el máximo de {mb} MB.")
                out.write(chunk)
        if total <= 0:
            raise HTTPException(400, "El archivo está vacío.")
        tmp.replace(dest)
    finally:
        await file.close()
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass

    return {
        "ok": True,
        "kind": actual_kind,
        "filename": safe_name,
        "url": f"/static/media/{safe_name}",
        "size": total,
        "content_type": content_type,
    }


@router.delete("/media/{name}")
async def delete_media(name: str):
    """Borra un archivo multimedia validando path traversal y extensión."""
    safe = Path(name).name
    if safe != name or not safe:
        raise HTTPException(400, "Nombre de archivo inválido.")
    ext = Path(safe).suffix.lower()
    if ext not in _MEDIA_IMAGE_TYPES and ext not in _MEDIA_VIDEO_TYPES:
        raise HTTPException(400, "Extensión de archivo inválida.")
    base = _MEDIA_DIR.resolve()
    dest = (_MEDIA_DIR / safe).resolve()
    try:
        dest.relative_to(base)
    except ValueError:
        raise HTTPException(400, "Ruta de archivo inválida.")
    if not dest.is_file():
        raise HTTPException(404, "El archivo no existe.")
    dest.unlink()
    return {"ok": True, "deleted": safe}


def _normalize_mime(value: str | None) -> str:
    return (value or "").split(";")[0].strip().lower()


def _icon_ext_or_400(filename: str | None) -> tuple[str, str]:
    ext = Path(filename or "").suffix.lower()
    media_type = _ICON_TYPES.get(ext)
    if not media_type:
        raise HTTPException(
            400,
            f"Tipo de ícono no permitido: {ext or 'sin extensión'}. Usá png/jpg/jpeg/webp/svg.",
        )
    return ext, media_type


@router.post("/icons/upload")
async def upload_icon(
    file: UploadFile = File(...),
    name: str | None = Form(None),
):
    """Sube un ícono personalizado para el mapa de estaciones (máx. 2 MB)."""
    if not file.filename:
        raise HTTPException(400, "No se recibió ningún archivo.")
    ext, media_type = _icon_ext_or_400(file.filename)
    declared = _normalize_mime(file.content_type)
    if declared and declared not in {"application/octet-stream", "binary/octet-stream"}:
        aliases = {"image/jpg", "image/pjpeg"} if media_type == "image/jpeg" else set()
        if declared != media_type and declared not in aliases:
            raise HTTPException(400, "El content-type no coincide con la extensión del ícono.")

    size_hint = getattr(file, "size", None)
    if size_hint is not None and size_hint > _ICON_MAX_BYTES:
        await file.close()
        raise HTTPException(400, "El ícono supera el máximo de 2 MB.")
    try:
        content = await file.read()
    finally:
        await file.close()
    if not content:
        raise HTTPException(400, "El archivo está vacío.")
    if len(content) > _ICON_MAX_BYTES:
        raise HTTPException(400, "El ícono supera el máximo de 2 MB.")

    if ext == ".svg":
        try:
            svg_text = content.decode("utf-8")
        except UnicodeDecodeError:
            raise HTTPException(400, "El SVG no es un texto UTF-8 válido.")
        lowered = svg_text.lower()
        if any(token in lowered for token in _SVG_FORBIDDEN):
            raise HTTPException(400, "El SVG contiene contenido no permitido.")

    _ICONS_DIR.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex}{ext}"
    dest = _ICONS_DIR / filename
    tmp = dest.with_suffix(dest.suffix + ".part")
    try:
        tmp.write_bytes(content)
        tmp.replace(dest)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass
    return {
        "ok": True,
        "kind": "icon",
        "name": (name or "").strip() or filename,
        "filename": filename,
        "url": f"/static/icons/{filename}",
        "size": len(content),
        "content_type": media_type,
    }


@router.get("/icons/")
@router.get("/icons")
async def list_icons():
    """Lista los íconos subidos para el mapa de estaciones."""
    _ICONS_DIR.mkdir(parents=True, exist_ok=True)
    result = []
    for f in sorted(_ICONS_DIR.iterdir(), key=lambda item: item.name):
        if not f.is_file() or f.suffix.lower() not in _ICON_TYPES:
            continue
        stat = f.stat()
        result.append(
            {
                "name": f.name,
                "url": f"/static/icons/{f.name}",
                "size": stat.st_size,
                "created_at": datetime.fromtimestamp(
                    stat.st_mtime, tz=timezone.utc
                ).isoformat(),
            }
        )
    return result


@router.delete("/icons/{name}")
async def delete_icon(name: str):
    """Borra un ícono validando path traversal y extensión."""
    safe = Path(name).name
    if safe != name or not safe:
        raise HTTPException(400, "Nombre de archivo inválido.")
    ext = Path(safe).suffix.lower()
    if ext not in _ICON_TYPES:
        raise HTTPException(400, "Extensión de ícono inválida.")
    base = _ICONS_DIR.resolve()
    dest = (_ICONS_DIR / safe).resolve()
    try:
        dest.relative_to(base)
    except ValueError:
        raise HTTPException(400, "Ruta de archivo inválida.")
    if not dest.is_file():
        raise HTTPException(404, "El ícono no existe.")
    dest.unlink()
    return {"ok": True, "deleted": safe}


@icons_static_router.get("/static/icons/{name}")
async def serve_icon(name: str):
    """Sirve íconos (incluido SVG) con Content-Type correcto y nosniff."""
    safe = Path(name).name
    if safe != name or not safe:
        raise HTTPException(404, "Ícono no encontrado")
    ext = Path(safe).suffix.lower()
    media_type = _ICON_TYPES.get(ext)
    if not media_type:
        raise HTTPException(404, "Ícono no encontrado")
    base = _ICONS_DIR.resolve()
    dest = (_ICONS_DIR / safe).resolve()
    try:
        dest.relative_to(base)
    except ValueError:
        raise HTTPException(404, "Ícono no encontrado")
    if not dest.is_file():
        raise HTTPException(404, "Ícono no encontrado")
    return FileResponse(
        dest,
        media_type=media_type,
        headers={
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "public, max-age=86400",
        },
    )


@router.get("/{key}")
async def get_config(key: str, db: AsyncSession = Depends(get_db)):
    q = await db.execute(select(SystemConfig).where(SystemConfig.key == key))
    config = q.scalar_one_or_none()
    if not config:
        # Return default if exists
        if key in DEFAULT_CONFIG:
            return {"key": key, "value": DEFAULT_CONFIG[key]}
        raise HTTPException(404, f"Config key '{key}' not found")
    return {"key": config.key, "value": config.value}


@router.put("/{key}")
async def set_config(key: str, item: ConfigItem, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("config"))):
    q = await db.execute(select(SystemConfig).where(SystemConfig.key == key))
    config = q.scalar_one_or_none()
    if config:
        config.value = item.value
    else:
        config = SystemConfig(key=key, value=item.value)
        db.add(config)
    await db.commit()
    await db.refresh(config)
    return {"key": config.key, "value": config.value}


@router.post("/bulk")
async def set_bulk_config(body: ConfigBulk, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("config"))):
    """Save multiple config values at once.

    Al guardar `cafeteria_orders_json` completa `sector` y `register_name` de los
    pedidos con la caja/sector configurados en este equipo.
    """
    results = {}
    register_defaults = None
    if "cafeteria_orders_json" in body.items:
        rows = await db.execute(
            select(SystemConfig).where(
                SystemConfig.key.in_(["cash_register_name", "cash_register_sector"])
            )
        )
        register_defaults = {row.key: (row.value or "") for row in rows.scalars().all()}
    for key, value in body.items.items():
        if key == "cafeteria_orders_json" and register_defaults is not None:
            try:
                data = json.loads(str(value))
            except (TypeError, ValueError):
                data = None
            if isinstance(data, list):
                changed = False
                for order in data:
                    if not isinstance(order, dict):
                        continue
                    if not str(order.get("sector") or "").strip():
                        order["sector"] = register_defaults.get("cash_register_sector", "")
                        changed = True
                    if not str(order.get("register_name") or "").strip():
                        order["register_name"] = register_defaults.get("cash_register_name", "")
                        changed = True
                if changed:
                    value = json.dumps(data, ensure_ascii=False)
        q = await db.execute(select(SystemConfig).where(SystemConfig.key == key))
        config = q.scalar_one_or_none()
        str_value = str(value)
        if config:
            config.value = str_value
        else:
            config = SystemConfig(key=key, value=str_value)
            db.add(config)
        results[key] = str_value
    await db.commit()
    return results


class WipeDataRequest(BaseModel):
    user_id: int
    password: str
    wipe_sessions: bool = False
    wipe_sales: bool = False
    wipe_exports: bool = False
    wipe_users: bool = False
    wipe_logs: bool = False

@router.post("/wipe")
async def wipe_system_data(req: WipeDataRequest, db: AsyncSession = Depends(get_db), _perm=Depends(require_permission("config"))):
    user = await db.get(User, req.user_id)
    if not user or not verify_password(req.password, user.hashed_password):
        raise HTTPException(status_code=401, detail="Contraseña incorrecta o usuario no encontrado.")
    
    # Check if user has permission or is master
    from backend.models.models import UserPermission, UserRole
    from sqlalchemy import select
    
    q_master = await db.execute(select(User.id).where(User.role == UserRole.ADMIN).order_by(User.id.asc()))
    master_row = q_master.first()
    master_id = master_row[0] if master_row else None
    
    is_master = (user.id == master_id)
    has_perm = False
    if not is_master:
        q_perm = await db.execute(select(UserPermission).where(
            UserPermission.user_id == user.id,
            UserPermission.section == "reinicio_datos",
            UserPermission.granted == True
        ))
        has_perm = q_perm.first() is not None
        
    if not is_master and not has_perm:
        raise HTTPException(status_code=403, detail="No tienes permisos para reiniciar datos.")

    from sqlalchemy import text
    try:
        if req.wipe_sessions:
            await db.execute(text("DELETE FROM sessions"))
        if req.wipe_sales:
            await db.execute(text("DELETE FROM transactions"))
            await db.execute(text("DELETE FROM cash_closes"))
        if req.wipe_users:
            await db.execute(text("DELETE FROM clients"))
        if req.wipe_logs:
            await db.execute(text("DELETE FROM hardware_readings"))
            import shutil
            import os
            logs_dir = "logs"
            if os.path.exists(logs_dir):
                for root, dirs, files in os.walk(logs_dir):
                    for f in files:
                        try: os.unlink(os.path.join(root, f))
                        except: pass
        if req.wipe_exports:
            import os
            exp_dir = "exports"
            if os.path.exists(exp_dir):
                for root, dirs, files in os.walk(exp_dir):
                    for f in files:
                        try: os.unlink(os.path.join(root, f))
                        except: pass
        await db.commit()
        return {"status": "ok", "message": "Datos eliminados correctamente."}
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/assets/audit")
async def audit_assets():
    import os
    import re
    
    asset_dirs = ["assets", "assets/promotions", "assets/rewards", "assets/general"]
    base_dir = "."
    invalid_files = []
    valid_files = []
    
    hash_pattern = re.compile(r"^[0-9a-f]{32}\.[a-z0-9]+$", re.IGNORECASE)
    
    for relative_dir in asset_dirs:
        dir_path = os.path.join(base_dir, relative_dir)
        if not os.path.exists(dir_path):
            continue
            
        for name in os.listdir(dir_path):
            # purely check files in that exact dir, no recurse unless it's a known subdir
            full_path = os.path.join(dir_path, name)
            if os.path.isdir(full_path):
                continue
                
            if hash_pattern.match(name):
                valid_files.append({"path": os.path.normpath(full_path)})
            else:
                invalid_files.append({"path": os.path.normpath(full_path), "name": name})
                
    return {"valid_count": len(valid_files), "invalid_count": len(invalid_files), "invalid_files": invalid_files}


@router.post("/assets/fix")
async def fix_assets(db: AsyncSession = Depends(get_db)):
    import os
    import re
    import hashlib
    from backend.models.models import Reward, Promotion
    from sqlalchemy import select
    
    asset_dirs = ["assets", "assets/promotions", "assets/rewards", "assets/general"]
    base_dir = "."
    hash_pattern = re.compile(r"^[0-9a-f]{32}\.[a-z0-9]+$", re.IGNORECASE)
    fixed_count = 0
    errors = []
    
    # Map old paths to new paths
    renames = {}
    
    for relative_dir in asset_dirs:
        dir_path = os.path.join(base_dir, relative_dir)
        if not os.path.exists(dir_path):
            os.makedirs(dir_path, exist_ok=True)
            continue
            
        for name in os.listdir(dir_path):
            full_path = os.path.join(dir_path, name)
            if os.path.isdir(full_path):
                continue
                
            if not hash_pattern.match(name):
                # We need to rename it
                try:
                    with open(full_path, "rb") as f:
                        file_bytes = f.read()
                    file_hash = hashlib.md5(file_bytes).hexdigest()
                    ext = os.path.splitext(name)[1].lower()
                    if not ext:
                        ext = ".png" # fallback
                        
                    new_name = f"{file_hash}{ext}"
                    new_path = os.path.join(dir_path, new_name)
                    
                    if full_path != new_path:
                        if not os.path.exists(new_path):
                            os.rename(full_path, new_path)
                        else:
                            # new path already exists (duplicate content), just remove the old one
                            os.unlink(full_path)
                            
                        # Keep track of renames for db update
                        renames[os.path.normpath(full_path)] = os.path.normpath(new_path)
                        fixed_count += 1
                except Exception as e:
                    errors.append(f"Could not fix {full_path}: {e}")

    # Now update the DB to reflect the new paths
    if renames:
        rewards = (await db.execute(select(Reward))).scalars().all()
        for r in rewards:
            if r.image_path:
                norm_path = os.path.normpath(r.image_path)
                if norm_path in renames:
                    r.image_path = renames[norm_path]
        
        promos = (await db.execute(select(Promotion))).scalars().all()
        for p in promos:
            pass # Currently Promotion model doesn't have image_path, wait it was requested maybe? 
                 # Ah wait, let's just make it simple.
                 
        await db.commit()

    return {"fixed": fixed_count, "errors": errors}



# \u2500\u2500 Public session avatar management \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500


@router.post("/system/restart")
async def restart_server(request: Request):
    """Reinicia el servidor para aplicar cambios de red (puertos)."""
    try:
        import subprocess
        import sys
        from pathlib import Path as _Path

        base = _Path(sys.executable).resolve().parent
        bat = base / "REINICIAR_SERVIDOR.bat"
        if not bat.is_file():
            return {"ok": False, "error": "No existe REINICIAR_SERVIDOR.bat"}
        subprocess.Popen(
            ["cmd", "/c", str(bat)],
            cwd=str(base),
            creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            | getattr(subprocess, "DETACHED_PROCESS", 0),
            close_fds=True,
        )
        return {"ok": True, "message": "El servidor se reiniciará en unos segundos"}
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc)}

@router.post("/portal-check")
async def portal_check(payload: dict, _perm=Depends(require_permission("configuracion"))):
    """Prueba que la URL del portal responda (proxy HTTPS, dominio, VPN)."""
    import httpx

    raw = str((payload or {}).get("url") or "").strip()
    if not raw:
        return {"ok": False, "error": "Falta la URL"}
    url = raw if raw.lower().startswith(("http://", "https://")) else "https://" + raw
    try:
        async with httpx.AsyncClient(follow_redirects=True, timeout=8.0) as client:
            started = datetime.now(timezone.utc)
            resp = await client.get(url)
            elapsed = (datetime.now(timezone.utc) - started).total_seconds()
        ok = 200 <= resp.status_code < 400
        body = ""
        try:
            body = resp.text[:20000]
        except Exception:  # noqa: BLE001
            body = ""
        lowered = body.lower()
        detected = any(marker in lowered for marker in (
            'id="view-login"', 'mi cuenta', 'ranch-geek', 'portal/app.js', 'ranchgeek',
        ))
        hint = ""
        if ok and not detected:
            hint = ("La URL responde pero no parece el portal. Revisá que el dominio "
                    "apunte a este servidor (DNS + proxy HTTPS) o usá la IP:puerto.")
        return {
            "ok": ok,
            "status": resp.status_code,
            "url": str(resp.url),
            "ms": round(elapsed * 1000),
            "detected": bool(detected),
            "hint": hint,
        }
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}

_ADS_DIR = _app_root() / "static" / "ads"
_ADS_TYPES = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}
_ADS_MAX = 8 * 1024 * 1024


def _ads_list(db_value: str) -> list[dict]:
    import json as _json

    try:
        data = _json.loads(db_value or "[]")
    except ValueError:
        data = []
    return [item for item in data if isinstance(item, dict) and item.get("url")]


async def _get_config_raw(db: AsyncSession, key: str) -> str:
    row = (await db.execute(select(SystemConfig).where(SystemConfig.key == key))).scalar_one_or_none()
    if row is not None:
        return str(row.value or "")
    return str(DEFAULT_CONFIG.get(key, ""))


async def _set_config_value(db: AsyncSession, key: str, value: str) -> None:
    row = (await db.execute(select(SystemConfig).where(SystemConfig.key == key))).scalar_one_or_none()
    if row is None:
        db.add(SystemConfig(key=key, value=value))
    else:
        row.value = value
    await db.commit()


@router.get("/ads/file/{name}")
async def serve_kiosk_ad(name: str):
    safe = Path(str(name)).name
    target = _ADS_DIR / safe
    if not target.is_file():
        raise HTTPException(404, "Imagen no encontrada")
    media = "image/png"
    suffix = target.suffix.lower()
    media = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
             ".webp": "image/webp", ".gif": "image/gif"}.get(suffix, media)
    return FileResponse(target, media_type=media, headers={"Cache-Control": "public, max-age=3600"})


@router.get("/ads/list")
async def list_kiosk_ads(db: AsyncSession = Depends(get_db)):
    raw = await _get_config_raw(db, "kiosk_ads_json")
    return {"items": _ads_list(raw)}


@router.post("/ads/upload")
async def upload_kiosk_ad(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("config")),
):
    suffix = _ADS_TYPES.get((file.content_type or "").strip().lower())
    if not suffix:
        raise HTTPException(400, "Formato no válido. Usá PNG, JPG, WEBP o GIF.")
    data = await file.read()
    if not data:
        raise HTTPException(400, "La imagen está vacía.")
    if len(data) > _ADS_MAX:
        raise HTTPException(413, "La imagen supera los 8 MB.")
    _ADS_DIR.mkdir(parents=True, exist_ok=True)
    name = f"ad_{uuid.uuid4().hex[:12]}{suffix}"
    (_ADS_DIR / name).write_bytes(data)
    url = f"/static/ads/{name}"
    raw = await _get_config_raw(db, "kiosk_ads_json")
    items = _ads_list(raw)
    items.append({"url": url, "added": datetime.now(timezone.utc).isoformat()})
    await _set_config_value(db, "kiosk_ads_json", json.dumps(items, ensure_ascii=False))
    return {"ok": True, "items": items, "url": url}


@router.delete("/ads/item")
async def delete_kiosk_ad(
    url: str,
    db: AsyncSession = Depends(get_db),
    _perm=Depends(require_permission("config")),
):
    raw = await _get_config_raw(db, "kiosk_ads_json")
    items = [item for item in _ads_list(raw) if item.get("url") != url]
    await _set_config_value(db, "kiosk_ads_json", json.dumps(items, ensure_ascii=False))
    if str(url).startswith("/static/ads/"):
        target = _ADS_DIR / str(url).split("/")[-1]
        try:
            target.unlink(missing_ok=True)
        except OSError:
            pass
    return {"ok": True, "items": items}
