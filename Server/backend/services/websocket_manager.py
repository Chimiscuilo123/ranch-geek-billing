from fastapi import WebSocket
from typing import Dict, Set
import asyncio
import json
import logging
from datetime import datetime

logger = logging.getLogger(__name__)


class ConnectionManager:
    def __init__(self):
        self.admin_connections: Set[WebSocket] = set()
        self.client_connections: Dict[int, WebSocket] = {}  # station_id -> websocket
        self.station_connections: Dict[int, WebSocket] = {}

    async def connect_admin(self, websocket: WebSocket):
        await websocket.accept()
        self.admin_connections.add(websocket)

    async def connect_client(self, websocket: WebSocket, station_id: int):
        await websocket.accept()
        previous = self.client_connections.get(station_id)
        self.client_connections[station_id] = websocket
        if previous and previous is not websocket:
            try:
                await previous.close(code=1000, reason="Replaced by a newer connection")
            except Exception:
                pass

    async def connect_station(self, websocket: WebSocket, station_id: int):
        await websocket.accept()
        previous = self.station_connections.get(station_id)
        self.station_connections[station_id] = websocket
        if previous and previous is not websocket:
            try:
                await previous.close(code=1000, reason="Replaced by a newer connection")
            except Exception:
                pass

    def disconnect_admin(self, websocket: WebSocket):
        self.admin_connections.discard(websocket)

    def disconnect_client(self, station_id: int, websocket: WebSocket | None = None):
        """No eliminar una reconexión nueva al cerrar el socket anterior."""
        current = self.client_connections.get(station_id)
        if websocket is None or current is websocket:
            self.client_connections.pop(station_id, None)

    def disconnect_station(self, station_id: int, websocket: WebSocket | None = None):
        current = self.station_connections.get(station_id)
        if websocket is None or current is websocket:
            self.station_connections.pop(station_id, None)

    async def broadcast_admin(self, message: dict):
        dead = set()
        for ws in self.admin_connections:
            try:
                await ws.send_json(message)
            except Exception as exc:
                logger.debug("Admin WebSocket disconnected: %s", exc)
                dead.add(ws)
        self.admin_connections -= dead

    async def send_to_client(self, station_id: int, message: dict):
        ws = self.client_connections.get(station_id)
        if ws:
            try:
                await ws.send_json(message)
            except Exception as exc:
                logger.debug("Client WebSocket for station %s disconnected: %s", station_id, exc)
                self.client_connections.pop(station_id, None)


    async def notify_state_change(self, event_type: str, data: dict):
        message = {
            "type": event_type,
            "data": data,
            "timestamp": datetime.now().isoformat(),
        }
        await self.broadcast_admin(message)
        station_id = data.get("station_id")
        if station_id:
            await self.send_to_client(station_id, message)


ws_manager = ConnectionManager()
