"""Chat de soporte entre el cliente (estación) y el mostrador (administrador).

Endpoints:
  POST /api/support/messages          → cliente envía un mensaje
  GET  /api/support/messages          → historial de una estación (cliente o staff)
  POST /api/support/messages/reply    → el mostrador responde
  GET  /api/support/threads           → conversaciones para el administrador
  POST /api/support/messages/read     → marcar leídos

Cada mensaje se guarda en la tabla `support_messages` y se avisa por WebSocket
(evento `support_message`) al mostrador y a la estación correspondiente.
"""

from __future__ import annotations

from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.database import get_db
from backend.models.models import Client, Station, SupportMessage
from backend.services.websocket_manager import ws_manager

router = APIRouter(tags=["Soporte"])

MAX_BODY = 1000


class MessageIn(BaseModel):
    station_id: int
    body: str
    client_id: Optional[int] = None
    author_name: Optional[str] = None
    attachment: Optional[str] = None
    # "staff" (por defecto) o el id de la estación destino (chat PC a PC).
    peer: Optional[str] = None


class ReplyIn(BaseModel):
    station_id: int
    body: str
    author_name: Optional[str] = None
    attachment: Optional[str] = None


class ReadIn(BaseModel):
    station_id: int
    side: str = "staff"  # staff | client


def _iso(value) -> str:
    if isinstance(value, datetime):
        return value.isoformat()
    return value.isoformat() if hasattr(value, "isoformat") else ""


def _row(msg: SupportMessage) -> dict:
    return {
        "id": msg.id,
        "station_id": msg.station_id,
        "client_id": msg.client_id,
        "author": msg.author,
        "author_name": msg.author_name or ("Mostrador" if msg.author == "staff" else "Cliente"),
        "body": msg.body,
        "created_at": _iso(msg.created_at),
        "read_by_staff": bool(msg.read_by_staff),
        "read_by_client": bool(msg.read_by_client),
        "thread_key": msg.thread_key or f"station:{msg.station_id}",
        "attachment": msg.attachment or "",
        "target_station_id": msg.target_station_id,
    }


def _thread_key(station_id: int, peer) -> str:
    """station:<id> para hablar con el mostrador, pc:<a>-<b> entre estaciones."""
    peer_text = str(peer or "staff").strip().lower()
    if peer_text in ("", "staff", "admin", "mostrador", "soporte"):
        return f"station:{int(station_id)}"
    try:
        other = int(peer_text)
    except (TypeError, ValueError):
        return f"station:{int(station_id)}"
    a, b = sorted([int(station_id), other])
    return f"pc:{a}-{b}"


def _clean_body(raw: str) -> str:
    body = (raw or "").strip()
    if not body:
        raise HTTPException(400, "El mensaje está vacío")
    return body[:MAX_BODY]


@router.post("/support/messages")
async def send_message(payload: MessageIn, db: AsyncSession = Depends(get_db)):
    """Mensaje del cliente hacia el mostrador."""
    station = await db.get(Station, payload.station_id)
    if not station:
        raise HTTPException(404, "Estación no encontrada")
    author_name = (payload.author_name or "").strip()[:120]
    if not author_name and payload.client_id:
        client = await db.get(Client, payload.client_id)
        author_name = (client.full_name or client.username) if client else ""
    thread = _thread_key(payload.station_id, payload.peer)
    peer_text = str(payload.peer or "staff").strip().lower()
    target_station = None
    if thread.startswith("pc:"):
        try:
            target_station = int(peer_text)
        except (TypeError, ValueError):
            target_station = None
    msg = SupportMessage(
        station_id=payload.station_id,
        client_id=payload.client_id,
        author="client",
        author_name=author_name[:120],
        body=_clean_body(payload.body),
        read_by_client=True,
        thread_key=thread,
        attachment=(payload.attachment or "")[:400] or None,
        target_station_id=target_station,
    )
    db.add(msg)
    await db.commit()
    await db.refresh(msg)
    data = _row(msg)
    await ws_manager.notify_state_change("support_message", data)
    return {"ok": True, "message": data}


@router.post("/support/messages/reply")
async def reply_message(payload: ReplyIn, db: AsyncSession = Depends(get_db)):
    """Respuesta del mostrador hacia una estación."""
    station = await db.get(Station, payload.station_id)
    if not station:
        raise HTTPException(404, "Estación no encontrada")
    msg = SupportMessage(
        station_id=payload.station_id,
        author="staff",
        author_name=(payload.author_name or "Mostrador").strip()[:120],
        body=_clean_body(payload.body),
        read_by_staff=True,
        thread_key=f"station:{int(payload.station_id)}",
        attachment=(payload.attachment or "")[:400] or None,
    )
    db.add(msg)
    await db.flush()
    # Lo que el staff respondió queda leído de su lado.
    await db.execute(
        update(SupportMessage)
        .where(
            SupportMessage.station_id == payload.station_id,
            SupportMessage.author == "client",
            SupportMessage.read_by_staff.is_(False),
        )
        .values(read_by_staff=True)
    )
    await db.commit()
    await db.refresh(msg)
    data = _row(msg)
    await ws_manager.notify_state_change("support_message", data)
    return {"ok": True, "message": data}


@router.delete("/support/messages/{message_id}")
async def delete_support_message(message_id: int, db: AsyncSession = Depends(get_db)):
    """Borra un mensaje del chat (solo mostrador)."""
    msg = await db.get(SupportMessage, message_id)
    if not msg:
        raise HTTPException(404, "Mensaje no encontrado")
    station_id = msg.station_id
    await db.delete(msg)
    await db.commit()
    return {"ok": True, "station_id": station_id}


@router.delete("/support/threads/{station_id}")
async def delete_support_thread(station_id: int, db: AsyncSession = Depends(get_db)):
    """Borra toda la conversación de una estación."""
    keys = [f"station:{station_id}"]
    result = await db.execute(
        delete(SupportMessage).where(
            or_(
                SupportMessage.thread_key.in_(keys),
                SupportMessage.station_id == station_id,
            )
        )
    )
    await db.commit()
    return {"ok": True, "deleted": int(result.rowcount or 0)}

@router.get("/support/messages")
async def list_messages(
    station_id: int,
    since_id: int = 0,
    side: str = "client",
    peer: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
):
    """Historial del hilo. Marca como leídos los mensajes del otro lado."""
    if side == "client":
        thread = _thread_key(station_id, peer)
        q = select(SupportMessage).where(SupportMessage.thread_key == thread)
    else:
        # El mostrador ve todo lo del hilo de esa estación.
        q = select(SupportMessage).where(
            SupportMessage.thread_key == f"station:{int(station_id)}"
        )
    if since_id:
        q = q.where(SupportMessage.id > since_id)
    rows = (await db.execute(q.order_by(SupportMessage.id))).scalars().all()

    other = "staff" if side == "client" else "client"
    pending = [r for r in rows if r.author == other and (
        (side == "client" and not r.read_by_client) or (side == "staff" and not r.read_by_staff)
    )]
    if pending:
        field = SupportMessage.read_by_client if side == "client" else SupportMessage.read_by_staff
        await db.execute(
            update(SupportMessage).where(SupportMessage.id.in_([r.id for r in pending])).values(**{field.key: True})
        )
        await db.commit()
        for r in rows:
            if r.author == other:
                if side == "client":
                    r.read_by_client = True
                else:
                    r.read_by_staff = True
    return {"ok": True, "messages": [_row(r) for r in rows]}


@router.get("/support/threads")
async def list_threads(db: AsyncSession = Depends(get_db)):
    """Conversaciones agrupadas por estación (para el administrador)."""
    rows = (await db.execute(select(SupportMessage).where(SupportMessage.thread_key.like("station:%")).order_by(SupportMessage.id))).scalars().all()
    by_station: dict[int, dict] = {}
    for msg in rows:
        sid = int(msg.station_id or 0)
        slot = by_station.setdefault(sid, {"station_id": sid, "last": msg, "unread": 0, "total": 0})
        slot["last"] = msg
        slot["total"] += 1
        if msg.author == "client" and not msg.read_by_staff:
            slot["unread"] += 1
    stations = {}
    if by_station:
        station_rows = (await db.execute(
            select(Station).where(Station.id.in_(list(by_station.keys())))
        )).scalars().all()
        stations = {s.id: s for s in station_rows}
    out = []
    for sid, slot in by_station.items():
        station = stations.get(sid)
        last: SupportMessage = slot["last"]
        out.append({
            "station_id": sid,
            "station_name": (station.name if station else f"PC {sid}"),
            "unread": slot["unread"],
            "total": slot["total"],
            "last_body": last.body,
            "last_author": last.author,
            "last_at": _iso(last.created_at),
        })
    out.sort(key=lambda item: item["last_at"], reverse=True)
    return {"ok": True, "threads": out}


@router.post("/support/messages/read")
async def mark_read(payload: ReadIn, db: AsyncSession = Depends(get_db)):
    field = SupportMessage.read_by_client if payload.side == "client" else SupportMessage.read_by_staff
    other = "staff" if payload.side == "client" else "client"
    await db.execute(
        update(SupportMessage)
        .where(
            SupportMessage.station_id == payload.station_id,
            SupportMessage.author == other,
            field.is_(False),
        )
        .values(**{field.key: True})
    )
    await db.commit()
    return {"ok": True}
