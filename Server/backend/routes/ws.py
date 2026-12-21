from fastapi import APIRouter, WebSocket, WebSocketDisconnect, Depends
from sqlalchemy.ext.asyncio import AsyncSession
from backend.models.database import get_db
from backend.services.websocket_manager import ws_manager
import json

router = APIRouter(tags=["WebSocket"])


@router.websocket("/ws/admin")
async def admin_ws(websocket: WebSocket):
    await ws_manager.connect_admin(websocket)
    try:
        while True:
            data = await websocket.receive_text()
            try:
                msg = json.loads(data)
            except json.JSONDecodeError:
                continue
            if not isinstance(msg, dict):
                continue
            msg_type = msg.get("type")
            if msg_type == "ping":
                await websocket.send_json({"type": "pong"})
    except WebSocketDisconnect:
        pass
    finally:
        ws_manager.disconnect_admin(websocket)


@router.websocket("/ws/client/{station_id}")
async def client_ws(websocket: WebSocket, station_id: int):
    await ws_manager.connect_client(websocket, station_id)
    try:
        while True:
            data = await websocket.receive_text()
            try:
                msg = json.loads(data)
            except json.JSONDecodeError:
                continue
            if not isinstance(msg, dict):
                continue
            msg_type = msg.get("type")
            if msg_type == "ping":
                await websocket.send_json({"type": "pong"})
            elif msg_type == "resource_update":
                await ws_manager.broadcast_admin(
                    {
                        "type": "resource_update",
                        "station_id": station_id,
                        "data": msg.get("data", {}),
                    }
                )
    except WebSocketDisconnect:
        pass
    finally:
        ws_manager.disconnect_client(station_id, websocket)


@router.websocket("/ws/station/{station_id}")
async def station_ws(websocket: WebSocket, station_id: int):
    await ws_manager.connect_station(websocket, station_id)
    try:
        while True:
            data = await websocket.receive_text()
            try:
                msg = json.loads(data)
            except json.JSONDecodeError:
                continue
            if not isinstance(msg, dict):
                continue
            if msg.get("type") == "ping":
                await websocket.send_json({"type": "pong"})
    except WebSocketDisconnect:
        pass
    finally:
        ws_manager.disconnect_station(station_id, websocket)
