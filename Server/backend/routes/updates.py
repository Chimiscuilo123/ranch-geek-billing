"""Archivos de actualización del cliente.

El instalador deja una copia de sí mismo en ``Servidor/updates`` para que el
administrador pueda enviar la actualización a una PC cliente sin ir físicamente
a ella.
"""

from __future__ import annotations

import sys
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse

router = APIRouter(tags=["Actualizaciones"])

UPDATE_FILE = "RanchGeek-Setup.exe"


def updates_dir() -> Path:
    if getattr(sys, "frozen", False):
        # Servidor/  (el .exe está en Servidor/RanchGeekServidor.exe)
        return Path(sys.executable).resolve().parent / "updates"
    return Path(__file__).resolve().parents[2] / "updates"


def find_update_package() -> Path | None:
    """Acepta RanchGeek-Setup.exe o el nombre versionado que copió el usuario."""
    folder = updates_dir()
    preferred = folder / UPDATE_FILE
    if preferred.is_file():
        return preferred
    if not folder.is_dir():
        return None
    candidates = [p for p in folder.glob("RanchGeek-Setup*.exe") if p.is_file()]
    if not candidates:
        return None
    return max(candidates, key=lambda p: p.stat().st_mtime)


@router.get("/updates/RanchGeek-Setup.exe")
async def download_client_setup():
    path = find_update_package()
    if path is None:
        raise HTTPException(
            404,
            "No hay paquete de actualización. Copiá RanchGeek-Setup.exe (o "
            "RanchGeek-Setup-1.1.1.exe) en Servidor\\updates.",
        )
    return FileResponse(
        path,
        media_type="application/vnd.microsoft.portable-executable",
        filename=UPDATE_FILE,
    )

# ── Carga manual del paquete ────────────────────────────────────────────────
@router.get("/updates/package/status")
async def update_package_status():
    """Indica si hay paquete y cuál es, para mostrarlo en el administrador."""
    path = find_update_package()
    folder = updates_dir()
    return {
        "ok": path is not None,
        "folder": str(folder),
        "file": path.name if path else None,
        "size": path.stat().st_size if path else 0,
        "updated_at": path.stat().st_mtime if path else 0,
    }


@router.post("/updates/package")
async def upload_update_package(request: Request):
    """Guarda el instalador elegido a mano en Servidor/updates/RanchGeek-Setup.exe.

    Se sube el archivo como cuerpo crudo (el navegador no expone rutas locales).
    """
    raw = await request.body()
    if not raw:
        raise HTTPException(400, "El archivo está vacío")
    if len(raw) < 1024 * 1024:
        raise HTTPException(400, "El archivo parece incompleto (menos de 1 MB)")
    folder = updates_dir()
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / UPDATE_FILE
    tmp = target.with_suffix(".exe.tmp")
    tmp.write_bytes(raw)
    tmp.replace(target)
    # También se conserva el nombre versionado para el histórico.
    try:
        name = str(request.headers.get("x-file-name") or "").strip()
        if name.lower().endswith(".exe") and name.lower() != UPDATE_FILE.lower():
            safe = "".join(ch for ch in name if ch.isalnum() or ch in "._-")[:80]
            if safe:
                (folder / safe).write_bytes(raw)
    except Exception:  # noqa: BLE001 - copia opcional
        pass
    return {"ok": True, "file": target.name, "path": str(target), "size": len(raw)}

# Alias bajo /api para que el administrador (que proxya /api) lo use.
router_api = APIRouter(prefix="/api", tags=["Actualizaciones"])

@router_api.get("/updates/package/status")
async def api_update_package_status():
    """Alias bajo /api (el administrador proxya /api)."""
    return await update_package_status()


@router_api.post("/updates/package")
async def api_upload_update_package(request: Request):
    """Alias bajo /api para subir el instalador desde el administrador."""
    return await upload_update_package(request)
