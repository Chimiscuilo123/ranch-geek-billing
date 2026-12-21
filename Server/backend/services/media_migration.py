"""Migración idempotente de multimedia legacy (rutas absolutas de Windows).

Al arrancar el servidor:
- copia imágenes de productos referenciadas por ruta absoluta/file:// a
  `static/products/<slug-hash>.<ext>` y deja `image_path` relativo;
- copia fondos/logos/videos del menú a `static/media/...` y deja rutas
  relativas servibles por el proxy del cliente;
- normaliza URLs `http://127.0.0.1:8060/static/...` / `http://<ip>:8060/...`
  a rutas relativas;
- limpia referencias locales inexistentes (con log).

Es idempotente: una segunda pasada no vuelve a copiar ni reescribe lo ya
normalizado.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import shutil
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.models import SystemConfig

logger = logging.getLogger(__name__)

PRODUCT_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".bmp"}
MEDIA_EXTS = {
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".svg",
    ".mp4", ".webm", ".ogg",
}
MENU_FIELDS = (
    "logoUrl",
    "landingBackground",
    "libraryBackground",
    "landingVideo",
    "libraryVideo",
)
MENU_LIST_FIELDS = ("landingWallpapers", "libraryWallpapers")
GAME_FIELDS = ("posterUrl", "bannerUrl", "iconUrl")


def _app_root() -> Path:
    env_home = os.environ.get("RANCHGEEK_HOME")
    if env_home:
        return Path(env_home).expanduser().resolve()
    import sys

    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    # backend/services/media_migration.py -> administrador/
    return Path(__file__).resolve().parent.parent.parent


_PRODUCTS_DIR = _app_root() / "static" / "products"
_MEDIA_DIR = _app_root() / "static" / "media"
_ABS_RE = re.compile(r"^(?:[A-Za-z]:[\\/]|\\\\)")


def _is_local_path(value: str) -> bool:
    return bool(_ABS_RE.match(value)) or value.lower().startswith("file://")


def _local_path(value: str) -> Path:
    text = value.strip()
    if text.lower().startswith("file://"):
        parsed = urlparse(text)
        text = unquote(parsed.path or "")
        if re.match(r"^/[A-Za-z]:/", text):
            text = text[1:]
    return Path(text)


def _slug(value: str) -> str:
    base = re.sub(r"[^A-Za-z0-9_-]+", "-", value or "").strip("-").lower()
    return (base[:40] or "archivo")


def _import_local(src: Path, dest_dir: Path, allowed_exts: set[str]) -> str | None:
    try:
        if not src.is_file():
            return None
    except OSError:
        return None
    ext = src.suffix.lower()
    if ext not in allowed_exts:
        return None
    dest_dir.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha1(str(src.resolve()).encode("utf-8", "ignore")).hexdigest()[:10]
    filename = f"{_slug(src.stem)}-{digest}{ext}"
    dest = dest_dir / filename
    if not dest.exists():
        try:
            shutil.copy2(src, dest)
            logger.info("Multimedia legacy importada: %s -> %s", src, dest)
        except OSError as exc:
            logger.warning("No se pudo copiar multimedia legacy %s: %s", src, exc)
            return None
    return filename


def _normalize_remote_url(value: str) -> str | None:
    """Convierte una URL local/127.0.0.1 a su ruta relativa; None si no aplica."""
    if not value or not value.lower().startswith(("http://", "https://")):
        return None
    parsed = urlparse(value)
    path = unquote(parsed.path or "")
    if not path:
        return ""
    return path


def _normalize_local_media(value: Any, *, menu: bool) -> tuple[Any, bool]:
    """Devuelve (valor_normalizado, cambió) para un campo de menú/fondo."""
    if value is None:
        return value, False
    text = str(value).strip()
    if not text:
        return text, text != value
    if _is_local_path(text):
        src = _local_path(text)
        filename = _import_local(src, _MEDIA_DIR, MEDIA_EXTS)
        if filename:
            return (f"media/{filename}" if menu else f"/static/media/{filename}"), True
        logger.warning("Multimedia local inexistente/ inválida, se limpia: %s", text)
        return "", True
    remote = _normalize_remote_url(text)
    if remote is not None:
        if remote.startswith("/static/media/"):
            name = Path(remote).name
            return (f"media/{name}" if menu else remote), True
        if remote.startswith("/static/"):
            return remote, True
        return remote, True
    # Rutas ya relativas: normaliza /static/media/x para el menú.
    if menu and text.startswith("/static/media/"):
        return f"media/{Path(text).name}", True
    return text, False


def _normalize_product(item: dict) -> bool:
    changed = False
    path = str(item.get("image_path") or "").strip()
    url = str(item.get("image_url") or "").strip()
    if path and _is_local_path(path):
        filename = _import_local(_local_path(path), _PRODUCTS_DIR, PRODUCT_IMAGE_EXTS)
        if filename:
            item["image_path"] = f"products/{filename}"
            item["image_url"] = f"/static/products/{filename}"
        else:
            logger.warning("Imagen de producto inexistente, se limpia: %s", path)
            item["image_path"] = ""
            item["image_url"] = ""
        changed = True
    elif path:
        clean = path.replace("\\", "/")
        if clean.startswith("/static/products/"):
            clean = clean[len("/static/"):]
        elif clean.startswith("static/products/"):
            clean = clean[len("static/"):]
        if clean.startswith("products/"):
            item["image_path"] = clean
            item["image_url"] = f"/static/{clean}"
            changed = changed or item.get("image_url") != f"/static/{clean}"
        else:
            item["image_path"] = clean
    # Normaliza image_url absoluta (http://127.0.0.1:8060/static/products/x).
    if url:
        remote = _normalize_remote_url(url)
        if remote is not None:
            if remote.startswith("/static/products/") and not item.get("image_path"):
                item["image_path"] = f"products/{Path(remote).name}"
            item["image_url"] = remote
            changed = True
    if not item.get("image_path"):
        item["image_url"] = ""
    elif not item.get("image_url"):
        item["image_url"] = f"/static/{str(item['image_path']).lstrip('/')}"
        changed = True
    return changed


def normalize_products_config_value(raw: str) -> str:
    """Normaliza image_path/image_url para exponerlos en /api/config/."""
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return raw
    if not isinstance(data, list):
        return raw
    changed = False
    for item in data:
        if isinstance(item, dict):
            changed = _normalize_product(item) or changed
    return json.dumps(data, ensure_ascii=False) if changed else raw


async def _load_config(db: AsyncSession, key: str) -> str | None:
    row = (await db.execute(select(SystemConfig).where(SystemConfig.key == key))).scalar_one_or_none()
    return row.value if row else None


async def _save_config(db: AsyncSession, key: str, value: str) -> None:
    row = (await db.execute(select(SystemConfig).where(SystemConfig.key == key))).scalar_one_or_none()
    if row:
        row.value = value
    else:
        db.add(SystemConfig(key=key, value=value))


async def migrate_legacy_media(db: AsyncSession) -> dict:
    """Ejecuta la migración multimedia legacy; devuelve un resumen de cambios."""
    summary = {"products": 0, "menu": 0, "background": 0, "games": 0}

    # 1) Productos de venta.
    raw_products = await _load_config(db, "sales_products_json")
    if raw_products:
        try:
            products = json.loads(raw_products)
        except (TypeError, ValueError):
            products = None
        if isinstance(products, list):
            changed = False
            for item in products:
                if isinstance(item, dict):
                    changed = _normalize_product(item) or changed
            if changed:
                await _save_config(db, "sales_products_json", json.dumps(products, ensure_ascii=False))
                summary["products"] += 1

    # 2) client_menu_json.
    raw_menu = await _load_config(db, "client_menu_json")
    if raw_menu:
        try:
            menu = json.loads(raw_menu)
        except (TypeError, ValueError):
            menu = None
        if isinstance(menu, dict):
            changed = False
            for field in MENU_FIELDS:
                if field in menu:
                    menu[field], field_changed = _normalize_local_media(menu[field], menu=True)
                    changed = changed or field_changed
            for field in MENU_LIST_FIELDS:
                values = menu.get(field)
                if isinstance(values, list):
                    new_values = []
                    for value in values:
                        normalized, field_changed = _normalize_local_media(value, menu=True)
                        new_values.append(normalized)
                        changed = changed or field_changed
                    menu[field] = new_values
            if changed:
                await _save_config(db, "client_menu_json", json.dumps(menu, ensure_ascii=False))
                summary["menu"] += 1

    # 3) Fondo global del cliente.
    raw_bg = await _load_config(db, "client_bg_url")
    if raw_bg:
        normalized, changed = _normalize_local_media(raw_bg, menu=False)
        if changed:
            await _save_config(db, "client_bg_url", str(normalized or ""))
            summary["background"] += 1

    # 4) Juegos: posters/banners relativos y URLs locales normalizadas.
    raw_games = await _load_config(db, "client_games_json")
    if raw_games:
        try:
            games = json.loads(raw_games)
        except (TypeError, ValueError):
            games = None
        game_list = games.get("games") if isinstance(games, dict) else games
        if isinstance(game_list, list):
            changed = False
            for game in game_list:
                if not isinstance(game, dict):
                    continue
                for field in GAME_FIELDS:
                    if field in game:
                        game[field], field_changed = _normalize_local_media(game[field], menu=True)
                        changed = changed or field_changed
            if changed:
                payload = json.dumps(games, ensure_ascii=False)
                await _save_config(db, "client_games_json", payload)
                summary["games"] += 1

    if any(summary.values()):
        await db.commit()
        logger.info("Migración multimedia legacy aplicada: %s", summary)
    return summary
