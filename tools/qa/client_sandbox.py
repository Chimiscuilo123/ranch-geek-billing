"""Sandbox del cliente: sirve la UI real y stubea el host nativo.

Uso:
    python tools/qa/client_sandbox.py
Luego abrir http://127.0.0.1:8091/?screen=panel  (modo dev)

No toca el servidor ni el cliente instalados: solo lee la configuración real
(con un JWT de administrador) y sirve los archivos de Cliente/ui.
"""

from __future__ import annotations

import json
import os
import pathlib
import urllib.error
import urllib.request

import uvicorn
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, Response
from jose import jwt

ROOT = pathlib.Path(__file__).resolve().parents[2]
UI = ROOT / "Cliente" / "ui"
SERVER = "http://127.0.0.1:8060"

_secret_path = pathlib.Path(os.environ["LOCALAPPDATA"]) / "RanchGeekBilling" / "server_secret.key"
SECRET = _secret_path.read_text(encoding="utf-8").strip()
TOKEN = jwt.encode({"sub": "1", "username": "diego", "role": "ADMIN"}, SECRET, algorithm="HS256")

app = FastAPI()

CONFIG_OVERRIDE = pathlib.Path(__file__).with_name("parity_config.json")
_real_config: dict | None = None


def real_config() -> dict:
    global _real_config
    if _real_config is None:
        try:
            req = urllib.request.Request(SERVER + "/api/config/", headers={"Authorization": "Bearer " + TOKEN})
            with urllib.request.urlopen(req, timeout=15) as resp:
                _real_config = json.loads(resp.read().decode())
        except Exception:  # noqa: BLE001
            _real_config = {}
    return dict(_real_config)


def proxy(path: str, method: str = "GET", body: bytes | None = None):
    req = urllib.request.Request(
        SERVER + path,
        data=body,
        method=method,
        headers={"Authorization": "Bearer " + TOKEN, "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return Response(resp.read(), status_code=resp.status, media_type=resp.headers.get("Content-Type"))
    except urllib.error.HTTPError as exc:
        return Response(exc.read(), status_code=exc.code, media_type="application/json")
    except Exception as exc:  # noqa: BLE001
        return JSONResponse({"detail": str(exc)}, status_code=502)


@app.websocket("/ws")
async def ws(websocket: WebSocket):
    await websocket.accept()
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        return
    except Exception:  # noqa: BLE001
        return


@app.get("/native/config")
async def native_config():
    return {
        "station": {"id": 1, "name": "QA-DASHBOARD", "type": "standard"},
        "server": SERVER,
        "app_mode": "dev",
        "demo": False,
        "version": "qa",
    }


@app.get("/native/session")
async def native_session():
    return {
        "data": {
            "user": {"id": 3, "username": "chimis", "full_name": "Chimis", "tier": "bronze"},
            "active": True,
        }
    }


@app.get("/native/status")
async def native_status():
    return {"idle_s": 0, "kiosk": True}


@app.get("/native/cover-state")
async def native_cover():
    return {"covered": False}


@app.get("/native/window/mode")
async def native_window_mode():
    return {"mode": "full"}


@app.post("/native/ui-ready")
async def native_ui_ready():
    return {"ok": True}


@app.post("/native/refresh-config")
async def native_refresh():
    return {"ok": True}


@app.api_route("/native/{rest:path}", methods=["GET", "POST", "PUT", "DELETE"])
async def native_any(rest: str):
    return {"ok": True}


@app.get("/api/config/")
async def api_config():
    cfg = real_config()
    if CONFIG_OVERRIDE.exists():
        try:
            cfg.update(json.loads(CONFIG_OVERRIDE.read_text(encoding="utf-8")))
        except ValueError:
            pass
    return cfg


@app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "DELETE"])
async def api_any(rest: str, request: Request):
    body = await request.body()
    return proxy("/api/" + rest, request.method, body or None)


@app.get("/")
async def index():
    return FileResponse(UI / "index.html")


@app.get("/{path:path}")
async def static(path: str):
    target = (UI / path).resolve()
    if not str(target).startswith(str(UI.resolve())) or not target.is_file():
        return JSONResponse({"detail": "not found"}, status_code=404)
    return FileResponse(target)


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8091, log_level="warning")
