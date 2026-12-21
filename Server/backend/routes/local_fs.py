"""Explorador de archivos de la PC donde corre el servidor/administrador.

Se usa en el diálogo de "Transferir archivos" para el panel izquierdo (local),
mientras el derecho es la PC cliente (por WebSocket).
"""

from __future__ import annotations

import base64
import os
import shutil
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

router = APIRouter(tags=["Archivos"])

MAX_FILE_BYTES = 12 * 1024 * 1024


_KNOWN = {
    "desktop": ["Desktop", "Escritorio", "OneDrive/Desktop", "OneDrive/Escritorio"],
    "downloads": ["Downloads", "Descargas", "OneDrive/Downloads"],
    "documents": ["Documents", "Documentos", "OneDrive/Documents"],
    "pictures": ["Pictures", "Imagenes", "Imágenes"],
}


def _special_path(raw: str) -> str | None:
    key = str(raw or "").strip().lower()
    if key == "home":
        return str(Path.home())
    if key not in _KNOWN:
        return None
    base = Path.home()
    for candidate in _KNOWN[key]:
        path = base / candidate
        if path.exists():
            return str(path)
    return str(base / _KNOWN[key][0])


def _drives() -> list[str]:
    if os.name != "nt":
        return ["/"]
    found = []
    for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
        root = f"{letter}:\\"
        if os.path.exists(root):
            found.append(root)
    return found


def _entries(target: Path) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    try:
        for item in target.iterdir():
            try:
                stat = item.stat()
                rows.append({
                    "name": item.name,
                    "is_dir": item.is_dir(),
                    "size": 0 if item.is_dir() else int(stat.st_size),
                    "modified": int(stat.st_mtime),
                })
            except OSError:
                continue
    except PermissionError:
        pass
    rows.sort(key=lambda row: (not row["is_dir"], row["name"].lower()))
    return rows


class FsPath(BaseModel):
    path: str = ""


class FsName(FsPath):
    name: str


@router.get("/fs/local")
async def list_local(path: str = ""):
    special = _special_path(path)
    target = Path(special) if special else (Path(path) if path else Path.home())
    if target.is_file():
        target = target.parent
    if not target.exists() or not target.is_dir():
        target = Path.home()
    parent = target.parent if target.parent != target else None
    return {
        "ok": True,
        "path": str(target),
        "parent": str(parent) if parent else "",
        "drives": _drives(),
        "entries": _entries(target),
    }


@router.post("/fs/local/mkdir")
async def make_dir(body: FsName):
    target = Path(body.path) / body.name
    try:
        target.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"ok": True, "path": str(target)}


@router.post("/fs/local/delete")
async def delete_local(body: FsPath):
    target = Path(body.path)
    if not target.exists():
        raise HTTPException(404, "No existe")
    try:
        if target.is_dir():
            shutil.rmtree(target)
        else:
            target.unlink()
    except OSError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"ok": True}


@router.get("/fs/local/file")
async def download_local(path: str):
    target = Path(path)
    if not target.is_file():
        raise HTTPException(404, "No es un archivo")
    if target.stat().st_size > MAX_FILE_BYTES:
        raise HTTPException(400, "El archivo supera 12 MB")
    data = target.read_bytes()
    return {
        "ok": True,
        "name": target.name,
        "content_b64": base64.b64encode(data).decode("ascii"),
    }


@router.post("/fs/local/file")
async def upload_local(request: Request, path: str = ""):
    raw = await request.body()
    name = str(request.headers.get("x-file-name") or "").strip()
    if not name:
        raise HTTPException(400, "Falta X-File-Name")
    if len(raw) > MAX_FILE_BYTES:
        raise HTTPException(400, "El archivo supera 12 MB")
    folder = Path(path) if path else Path.home()
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / name
    target.write_bytes(raw)
    return {"ok": True, "path": str(target), "size": len(raw)}
