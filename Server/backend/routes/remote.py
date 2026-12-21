"""Vista previa remota: pide el último frame al host de la estación."""

from __future__ import annotations

import httpx
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.database import get_db
from backend.models.models import Station

router = APIRouter(prefix="/stations", tags=["Remote"])

FRAME_PORT = 9987


@router.get("/{station_id}/frame")
async def station_frame(station_id: int, db: AsyncSession = Depends(get_db)):
    station = (await db.execute(select(Station).where(Station.id == station_id))).scalar_one_or_none()
    if station is None:
        raise HTTPException(404, "Estación no encontrada")
    ip = (station.ip_address or "").strip()
    if not ip:
        raise HTTPException(404, "La estación no tiene IP registrada")
    url = f"http://{ip}:{FRAME_PORT}/frame"
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.get(url)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(404, "Sin vista previa") from exc
    if resp.status_code != 200 or not resp.content:
        raise HTTPException(404, "Sin vista previa")
    return Response(content=resp.content, media_type="image/jpeg", headers={"Cache-Control": "no-store"})
