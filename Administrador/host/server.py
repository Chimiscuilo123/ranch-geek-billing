"""Servidor local del administrador (127.0.0.1).

Sirve la UI, hace de proxy hacia el servidor de facturación (`/api`, `/ws/admin`)
y, en MODO DEMO, responde con los datos de ejemplo de `mock_api.py`.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import re
import time
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from . import mock_api
from .discovery import ServerResolver
from .proxy import Upstream, UpstreamError
from .settings import AdminSettings, UI_DIR, _normalize_server, _read_json, local_app_dir
from .settings import load_admin_behavior, save_admin_behavior

log = logging.getLogger(__name__)

def _loopback(request):
    try:
        host = request.client.host if request.client else ""
    except Exception:  # noqa: BLE001
        host = ""
    return host in ("127.0.0.1", "::1", "localhost")


def _lan_ip() -> str:
    import socket

    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        sock.close()
        return ip
    except OSError:
        return "127.0.0.1"


def _hostname() -> str:
    import socket

    try:
        return socket.gethostname().split(".")[0]
    except OSError:
        return "admin"


T0 = time.time()
TOKEN_HEADER = "x-host-token"
NO_TOKEN_PREFIXES = ("/css/", "/js/", "/screens/", "/assets/", "/favicon")


class HostRuntime:
    def __init__(self, settings: AdminSettings, token: str) -> None:
        self.settings = settings
        self.token = token
        self.resolver = ServerResolver(settings)
        self.upstream = Upstream(self.resolver)
        self.started_at = time.time()

    @property
    def use_mock(self) -> bool:
        """El demo siempre usa datos de ejemplo; si no, proxy real."""
        return bool(self.settings.demo)

    async def start(self) -> None:
        await self.upstream.start()
        await self.resolver.resolve_fast()
        self.resolver.start_background()
        if self.settings.demo:
            log.info("Modo DEMO: /api responde con datos de ejemplo")

    async def stop(self) -> None:
        await self.resolver.stop()
        await self.upstream.aclose()

    def status(self) -> dict[str, Any]:
        return {
            "uptime_s": round(time.time() - self.started_at, 1),
            "server_reachable": self.resolver.reachable and bool(self.upstream.base),
            "server": self.upstream.base,
            "demo": bool(self.settings.demo),
            "version": self.settings.public()["version"],
        }


def create_app(runtime: HostRuntime) -> FastAPI:
    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        await runtime.start()
        try:
            yield
        finally:
            await runtime.stop()

    app = FastAPI(title="Ranch-Geek Admin Host", version="2.0", lifespan=lifespan,
                  docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def _auth(request: Request, call_next):
        path = request.url.path
        if path == "/hostz" or path.startswith("/hostz/") or path.startswith(NO_TOKEN_PREFIXES):
            return await call_next(request)
        if path.startswith(("/api/", "/native")):
            token = request.headers.get(TOKEN_HEADER) or request.query_params.get("t")
            if token != runtime.token:
                return JSONResponse({"detail": "Token de host inválido"}, status_code=403)
        response = await call_next(request)
        if path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        elif path == "/" or path.endswith((".html", ".js", ".css")):
            # La UI se actualiza con el instalador: nunca servir versiones viejas.
            response.headers["Cache-Control"] = "no-store, must-revalidate"
        return response

    @app.exception_handler(UpstreamError)
    async def _upstream_error(_request: Request, exc: UpstreamError):
        status = exc.status if 400 <= exc.status < 600 else 502
        return JSONResponse({"detail": exc.detail}, status_code=status)

    @app.get("/hostz/check")
    async def hostz_check(request: Request, url: str = ""):
        if not _loopback(request):
            return JSONResponse({"detail": "solo local"}, status_code=403)
        target = str(url or "").strip()
        if not target:
            return {"ok": False, "error": "Falta la URL"}
        if not target.lower().startswith(("http://", "https://")):
            target = "https://" + target
        import httpx

        started = time.time()
        try:
            async with httpx.AsyncClient(follow_redirects=True, timeout=8.0) as client:
                resp = await client.get(target)
            elapsed = round((time.time() - started) * 1000)
            return {
                "ok": 200 <= resp.status_code < 400,
                "status": resp.status_code,
                "ms": elapsed,
                "url": str(resp.url),
            }
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}



    @app.post("/hostz/firewall")
    async def hostz_firewall(request: Request):
        """Abre los puertos de Ranch-Geek en el firewall (pide elevación)."""
        if not _loopback(request):
            return JSONResponse({"detail": "solo local"}, status_code=403)
        import ctypes
        import sys
        import tempfile

        app_dir = str(Path(sys.executable).resolve().parent)
        rules = [
            ("Ranch-Geek Servidor (TCP 8060)", "dir=in action=allow protocol=TCP localport=8060 profile=any"),
            ("Ranch-Geek Servidor (UDP 34290)", "dir=in action=allow protocol=UDP localport=34290 profile=any"),
            ("Ranch-Geek Monitor (TCP 10099)", "dir=in action=allow protocol=TCP localport=10099 profile=any"),
            ("Ranch-Geek Admin (TCP 8765)", "dir=in action=allow protocol=TCP localport=8765 profile=any"),
            ("Ranch-Geek Cliente (vista previa 9987)", "dir=in action=allow protocol=TCP localport=9987 profile=any"),
        ]
        lines = ["@echo off"]
        for name, spec in rules:
            lines.append(f'netsh advfirewall firewall delete rule name="{name}" >nul 2>&1')
            lines.append(f'netsh advfirewall firewall add rule name="{name}" {spec} >nul 2>&1')
        if app_dir:
            for exe in ("Servidor\\RanchGeekServidor.exe", "Administrador\\RanchGeekAdministrador.exe"):
                prog = f"{app_dir}\\{exe}"
                lines.append(f'netsh advfirewall firewall add rule name="Ranch-Geek programa ({exe})" dir=in action=allow program="{prog}" enable=yes profile=any >nul 2>&1')
        lines.append("exit /b 0")
        script = Path(tempfile.gettempdir()) / "ranchgeek_firewall.cmd"
        script.write_text("\r\n".join(lines), encoding="mbcs", errors="replace")
        try:
            rc = ctypes.windll.shell32.ShellExecuteW(None, "runas", "cmd.exe", f'/c "{script}"', None, 0)
        except Exception as exc:  # noqa: BLE001
            return JSONResponse({"ok": False, "detail": str(exc)}, status_code=500)
        if rc <= 32:
            return JSONResponse({
                "ok": False,
                "detail": "No se pudo pedir elevación (UAC cancelado o no disponible).",
                "code": rc,
            }, status_code=409)
        return {"ok": True, "launched": True, "rules": [r[0] for r in rules], "script": str(script)}


    @app.get("/hostz/lan")
    async def lan_state(request: Request):
        if not _loopback(request):
            return JSONResponse({"detail": "solo local"}, status_code=403)
        return {
            "lan": bool(runtime.settings.lan),
            "port": int(runtime.settings.host_port),
            "ip": _lan_ip(),
            "hostname": _hostname(),
            "public_url": runtime.settings.public_url,
            "token": runtime.token,
        }

    @app.post("/hostz/lan")
    async def lan_set(request: Request, payload: dict):
        if not _loopback(request):
            return JSONResponse({"detail": "solo local"}, status_code=403)
        from .settings import save_lan_flag

        enabled = bool((payload or {}).get("enabled"))
        save_lan_flag(enabled)
        public_url = str((payload or {}).get("public_url") or "").strip()
        if public_url:
            from .settings import save_public_url

            save_public_url(public_url)
        return {"ok": True, "lan": enabled, "public_url": public_url, "restart": True}

    @app.get("/hostz")
    async def hostz():
        return {"ok": True, "version": runtime.settings.public()["version"],
                "demo": bool(runtime.settings.demo),
                "uptime_s": round(time.time() - T0, 1),
                "server": runtime.upstream.base or None}

    # ── API: mock (demo) o proxy real ───────────────────────────────────
    @app.api_route("/api/{path:path}",
                   methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
    async def api_proxy(path: str, request: Request):
        body = None
        raw_content = None
        content_type = request.headers.get("content-type", "")
        if request.method in ("POST", "PUT", "PATCH", "DELETE"):
            raw = await request.body()
            if raw:
                if content_type.lower().startswith("multipart/form-data"):
                    raw_content = raw
                else:
                    try:
                        body = json.loads(raw)
                    except ValueError:
                        body = None

        if runtime.use_mock:
            status, payload = mock_api.handle(request.method, "/" + path,
                                              dict(request.query_params), body)
            return JSONResponse(payload, status_code=status)

        resp = await runtime.upstream.request(
            request.method, f"/api/{path}",
            params=dict(request.query_params), json_body=body,
            content=raw_content,
            headers=dict(request.headers))
        passthrough = {k: v for k, v in resp.headers.items()
                       if k.lower() not in ("content-encoding", "content-length",
                                            "transfer-encoding", "connection",
                                            "keep-alive", "set-cookie")}
        return Response(content=resp.content, status_code=resp.status_code,
                        headers=passthrough, media_type=resp.headers.get("content-type"))

    @app.get("/avatars/public/{path:path}")
    async def public_avatar_upstream(path: str):
        """Sirve las fotos públicas del servidor a la galería del admin."""
        if runtime.use_mock:
            return JSONResponse({"detail": "No disponible en demo"}, status_code=404)
        try:
            resp = await runtime.upstream.request("GET", f"/avatars/public/{path}")
        except UpstreamError as exc:
            return JSONResponse({"detail": str(exc)}, status_code=exc.status)
        passthrough = {k: v for k, v in resp.headers.items()
                       if k.lower() in ("content-type", "cache-control", "etag",
                                        "last-modified", "content-disposition")}
        return Response(content=resp.content, status_code=resp.status_code,
                        headers=passthrough, media_type=resp.headers.get("content-type"))

    @app.get("/static/{path:path}")
    async def static_upstream(path: str, request: Request):
        """Expone las imágenes estáticas del servidor (productos, etc.) al admin."""
        if runtime.use_mock:
            base_dir = (local_app_dir() / "demo_static").resolve()
            target = (base_dir / path).resolve()
            try:
                target.relative_to(base_dir)
            except ValueError:
                return JSONResponse({"detail": "Recurso inválido"}, status_code=404)
            if target.is_file():
                return FileResponse(str(target))
            return JSONResponse({"detail": "Recurso no disponible en demo"}, status_code=404)
        try:
            resp = await runtime.upstream.request("GET", f"/static/{path}")
        except UpstreamError as exc:
            return JSONResponse({"detail": str(exc)}, status_code=exc.status)
        passthrough = {k: v for k, v in resp.headers.items()
                       if k.lower() in ("content-type", "cache-control", "etag",
                                        "last-modified", "content-disposition")}
        return Response(content=resp.content, status_code=resp.status_code,
                        headers=passthrough, media_type=resp.headers.get("content-type"))

    # ── WebSocket ───────────────────────────────────────────────────────
    @app.websocket("/ws")
    async def ws_endpoint(ws: WebSocket):
        if ws.query_params.get("t") != runtime.token:
            await ws.close(code=4403)
            return
        await ws.accept()

        if runtime.use_mock:
            counter = 0
            try:
                while True:
                    await asyncio.sleep(8)
                    counter += 1
                    await ws.send_text(json.dumps(mock_api.next_ws_event(counter)))
            except (WebSocketDisconnect, RuntimeError):
                return

        try:
            url = _admin_ws_url(runtime)
        except UpstreamError:
            await ws.close(code=1011)
            return
        try:
            import websockets  # type: ignore
        except ImportError:
            await ws.close(code=1011)
            return

        try:
            async with websockets.connect(url, ping_interval=20, ping_timeout=15,
                                          max_size=2 ** 20) as up:
                async def up_to_ui():
                    try:
                        async for msg in up:
                            if isinstance(msg, bytes):
                                await ws.send_bytes(msg)
                            else:
                                await ws.send_text(msg)
                    except Exception:  # noqa: BLE001
                        pass

                pump = asyncio.create_task(up_to_ui())
                try:
                    while True:
                        data = await ws.receive_text()
                        await up.send(data)
                except WebSocketDisconnect:
                    pass
                finally:
                    pump.cancel()
        except Exception:  # noqa: BLE001
            log.debug("WebSocket upstream cerrado", exc_info=True)
            try:
                await ws.close()
            except RuntimeError:
                pass

    # ── nativo mínimo ───────────────────────────────────────────────────
    @app.get("/native/config")
    async def native_config():
        data = runtime.settings.public()
        data.update(runtime.status())
        data["admin_behavior"] = load_admin_behavior()
        return data

    @app.post("/api/ui-log")
    async def api_ui_log(payload: dict | None = None):
        """Errores de la interfaz (los manda ui/js/diag.js) al log del host."""
        data = payload or {}
        kind = str(data.get("kind") or "?")
        msg = str(data.get("msg") or "")[:900]
        href = str(data.get("href") or "")
        log.warning("UI %s: %s [%s]", kind, msg, href)
        return {"ok": True}

    @app.get("/native/admin-behavior")
    async def native_admin_behavior():
        return {"ok": True, "behavior": load_admin_behavior()}

    @app.post("/native/admin-behavior")
    async def native_admin_behavior_set(payload: dict):
        try:
            behavior = save_admin_behavior(payload or {})
        except OSError as exc:
            return JSONResponse(
                {"ok": False, "error": f"No se pudo guardar el comportamiento: {exc}"},
                status_code=500,
            )
        return {"ok": True, "behavior": behavior}

    @app.get("/native/status")
    async def native_status():
        return runtime.status()
    @app.get("/native/server")
    async def native_server():
        """Estado actual de la conexión con el servidor de facturación."""
        return {
            "ok": True,
            "server_url": runtime.resolver.current or runtime.settings.server_url,
            "online": bool(runtime.resolver.reachable),
            "resolved": runtime.upstream.base,
        }

    @app.post("/native/connection/test")
    async def native_connection_test(payload: dict):
        """Prueba una dirección de servidor sin guardarla."""
        raw = str(payload.get("url") or runtime.resolver.current
                  or runtime.settings.server_url or "").strip()
        if not raw:
            return JSONResponse({"ok": False, "error": "Falta la dirección del servidor"},
                                status_code=400)
        url = _normalize_server(raw)
        started = time.monotonic()
        try:
            async with httpx.AsyncClient(timeout=4.0) as client:
                resp = await client.get(f"{url}/api/health")
            return {
                "ok": resp.status_code == 200,
                "url": url,
                "status": resp.status_code,
                "latency_ms": int((time.monotonic() - started) * 1000),
            }
        except Exception as exc:  # noqa: BLE001
            return JSONResponse({"ok": False, "url": url,
                                 "error": f"No responde: {exc}"}, status_code=502)

    @app.post("/native/server-config")
    async def native_server_config(payload: dict):
        """Persiste la configuración de este equipo (server_config.json)."""
        data = {
            "server_url": _normalize_server(str(payload.get("server_url") or "").strip()),
            "cash_register_mode": str(payload.get("cash_register_mode") or "server"),
            "cash_register_name": str(payload.get("cash_register_name") or ""),
            "cash_register_sector": str(payload.get("cash_register_sector") or ""),
        }
        try:
            destino = local_app_dir() / "server_config.json"
            destino.parent.mkdir(parents=True, exist_ok=True)
            destino.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
        except Exception as exc:  # noqa: BLE001
            return JSONResponse({"ok": False, "error": f"No se pudo escribir server_config.json: {exc}"},
                                status_code=500)
        if data["server_url"]:
            runtime.settings.server_url = data["server_url"]
        return {"ok": True, "path": str(destino), "config": data,
                "restart_required": True,
                "message": "Reiniciá el administrador para aplicar el modo caja."}

    @app.post("/native/server")
    async def native_server_set(payload: dict):
        """Guarda el servidor, lo prueba y reconecta el proxy."""
        raw = str(payload.get("url") or "").strip()
        if not raw:
            return JSONResponse({"ok": False, "error": "Falta la dirección del servidor"},
                                status_code=400)
        url = _normalize_server(raw)
        if not re.match(r"^https?://[^\s/]+(:\d{2,5})?$", url):
            return JSONResponse(
                {"ok": False, "error": "Dirección inválida (ej: 192.168.0.93:8060)"},
                status_code=400)
        runtime.settings.server_url = url
        try:
            runtime.resolver._set(url)
        except Exception:  # noqa: BLE001
            log.debug("no se pudo notificar al resolver", exc_info=True)
        try:
            online = bool(await runtime.resolver.resolve_fast())
        except Exception:  # noqa: BLE001
            online = False
        try:
            destino = local_app_dir() / "admin.json"
            actual = _read_json(destino) if destino.is_file() else {}
            actual["server_url"] = url
            destino.parent.mkdir(parents=True, exist_ok=True)
            destino.write_text(json.dumps(actual, indent=2, ensure_ascii=False), encoding="utf-8")
        except Exception:  # noqa: BLE001
            log.debug("no se pudo guardar el servidor en admin.json", exc_info=True)
        return {
            "ok": True,
            "server_url": url,
            "online": online,
            "error": None if online else "El servidor no responde todavía",
        }

    @app.post("/native/window")
    async def native_window(payload: dict):
        action = str(payload.get("action") or "").lower()
        fn = runtime.window_actions.get(action) if hasattr(runtime, "window_actions") else None
        if not fn:
            return JSONResponse({"ok": False, "error": f"acción no soportada: {action}"},
                                status_code=400)
        try:
            return {"ok": bool(fn(payload.get("value")))}
        except Exception:  # noqa: BLE001
            return JSONResponse({"ok": False, "error": "falló la acción"}, status_code=500)

    @app.post("/native/wol")
    async def native_wol(payload: dict):
        """Wake on LAN: manda el paquete mágico al MAC de la PC.

        El backend no expone endpoint para esto; lo hace el host en la red local
        (UDP broadcast a los puertos 9 y 7).
        """
        mac = str(payload.get("mac") or "").strip()
        try:
            sent = await asyncio.to_thread(_send_magic_packet, mac)
        except ValueError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
        except OSError as exc:
            return JSONResponse({"ok": False, "error": f"no se pudo enviar: {exc}"},
                                status_code=502)
        return {"ok": True, "mac": mac, "sent_to": sent}

    @app.post("/native/xlsx/parse")
    async def native_xlsx_parse(payload: dict):
        """Lee un .xlsx (archivo subido en base64 o ruta del equipo) y devuelve
        encabezados, filas, mapeo detectado y departamentos."""
        from . import xlsx

        try:
            result = await asyncio.to_thread(
                xlsx.parse_workbook,
                data_b64=payload.get("data_b64"),
                path=payload.get("path"),
                sheet=payload.get("sheet"),
            )
        except FileNotFoundError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=404)
        except ValueError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
        except RuntimeError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=501)
        except Exception as exc:  # noqa: BLE001
            log.warning("xlsx parse falló", exc_info=True)
            return JSONResponse({"ok": False, "error": f"No se pudo leer el archivo: {exc}"},
                                status_code=422)
        return result

    @app.post("/native/file-base64")
    async def native_file_base64(payload: dict):
        """Lee un archivo local de imagen y lo devuelve como data URL (para re-subirlo)."""
        raw = str((payload or {}).get("path") or "").strip().strip('"')
        if not raw:
            return JSONResponse({"ok": False, "error": "Falta la ruta del archivo"}, status_code=400)
        try:
            file_path = Path(raw).expanduser()
            if not file_path.is_file():
                return JSONResponse({"ok": False, "error": "El archivo no existe en esta PC"}, status_code=404)
            if file_path.stat().st_size > 8 * 1024 * 1024:
                return JSONResponse({"ok": False, "error": "El archivo supera 8 MB"}, status_code=400)
            ext = file_path.suffix.lower()
            mime = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
                    ".webp": "image/webp", ".gif": "image/gif"}.get(ext)
            if not mime:
                return JSONResponse({"ok": False, "error": "Formato de imagen no permitido"}, status_code=400)
            encoded = base64.b64encode(file_path.read_bytes()).decode("ascii")
            return {"ok": True, "name": file_path.name, "mime": mime,
                    "data_url": f"data:{mime};base64,{encoded}"}
        except Exception as exc:  # noqa: BLE001
            return JSONResponse({"ok": False, "error": f"No se pudo leer la imagen: {exc}"},
                                status_code=500)

    @app.post("/native/demo-product-image")
    async def native_demo_product_image(payload: dict):
        """Guarda una imagen subida en demo y la expone en /static/products/."""
        try:
            data_url = str((payload or {}).get("data_url") or "")
            name_raw = str((payload or {}).get("filename") or "producto.png")
            if not data_url.startswith("data:image/"):
                return JSONResponse({"ok": False, "error": "Imagen inválida"}, status_code=400)
            header, encoded = data_url.split(",", 1)
            mime = header[5:].split(";", 1)[0]
            ext = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}.get(mime)
            if not ext:
                return JSONResponse({"ok": False, "error": "Formato no permitido"}, status_code=400)
            safe = "".join(ch if ch.isalnum() or ch in "._-" else "-" for ch in Path(name_raw).stem)[:48] or "imagen"
            name = f"{safe}-{int(time.time() * 1000)}{ext}"
            target = local_app_dir() / "demo_static" / "products" / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(base64.b64decode(encoded))
            return {"ok": True, "name": name, "path": f"/static/products/{name}",
                    "url": f"/static/products/{name}"}
        except Exception as exc:  # noqa: BLE001
            return JSONResponse({"ok": False, "error": f"No se pudo guardar la imagen: {exc}"},
                                status_code=500)

    @app.post("/native/read-text")
    async def native_read_text(payload: dict):
        """Lee un archivo de texto del equipo.

        Lo usa la pantalla Juegos para importar un `games.json` por ruta (el
        navegador no puede leer rutas absolutas por seguridad). Con el mismo
        token que el resto de /native.
        """
        raw = str(payload.get("path") or "").strip().strip('"').strip("'")
        if not raw:
            return JSONResponse({"ok": False, "error": "Falta la ruta del archivo"},
                                status_code=400)
        ruta = Path(raw).expanduser()
        if not ruta.is_file():
            return JSONResponse({"ok": False, "error": f"No existe el archivo: {raw}"},
                                status_code=404)
        if ruta.suffix.lower() not in (".json", ".txt", ".csv", ".md"):
            return JSONResponse(
                {"ok": False, "error": "Solo se leen .json, .txt, .csv o .md"}, status_code=400)
        try:
            if ruta.stat().st_size > 8 * 1024 * 1024:
                return JSONResponse({"ok": False, "error": "El archivo supera los 8 MB"},
                                    status_code=413)
            contenido = await asyncio.to_thread(ruta.read_text, "utf-8", "replace")
        except OSError as exc:
            return JSONResponse({"ok": False, "error": f"No se pudo leer: {exc}"},
                                status_code=500)
        return {"ok": True, "path": str(ruta), "name": ruta.name,
                "size": len(contenido), "content": contenido}

    @app.post("/native/xlsx/build")
    async def native_xlsx_build(payload: dict):
        """Genera el .xlsx del catálogo con el formato del archivo de origen."""
        from . import xlsx

        products = payload.get("products")
        if not isinstance(products, list):
            return JSONResponse({"ok": False, "error": "products debe ser una lista"},
                                status_code=400)
        try:
            result = await asyncio.to_thread(
                xlsx.build_workbook, products,
                sheet_name=str(payload.get("sheet") or "Sheet1"))
        except RuntimeError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=501)
        except Exception as exc:  # noqa: BLE001
            log.warning("xlsx build falló", exc_info=True)
            return JSONResponse({"ok": False, "error": f"No se pudo generar: {exc}"},
                                status_code=500)
        return result

    if UI_DIR.is_dir():
        # La UI se sirve sin caché: si no, el WebView2 sigue usando el JS/CSS
        # viejo después de actualizar y los cambios "no aparecen".
        @app.middleware("http")
        async def _no_cache_ui(request, call_next):  # noqa: ANN001
            response = await call_next(request)
            path = request.url.path or ""
            if not path.startswith("/api"):
                response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
                response.headers["Pragma"] = "no-cache"
                response.headers["Expires"] = "0"
            return response

        # Alias /ui para enlaces/iframes que usan esa base (el menú admin se
        # sirve igual desde la raíz para no romper las rutas relativas).
        app.mount("/ui", StaticFiles(directory=str(UI_DIR), html=True), name="ui_alias")
        app.mount("/", StaticFiles(directory=str(UI_DIR), html=True), name="ui")
    else:  # pragma: no cover
        log.error("No existe el directorio de UI: %s", UI_DIR)

    return app


def _send_magic_packet(mac: str) -> list[str]:
    """Envía 6×0xFF + 16×MAC por broadcast. Devuelve los destinos usados."""
    import socket

    clean = re.sub(r"[^0-9A-Fa-f]", "", mac or "")
    if len(clean) != 12:
        raise ValueError("MAC inválida (se esperan 12 dígitos hexadecimales)")
    raw = bytes.fromhex(clean)
    packet = b"\xff" * 6 + raw * 16

    sent: list[str] = []
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        for port in (9, 7):
            sock.sendto(packet, ("255.255.255.255", port))
            sent.append(f"255.255.255.255:{port}")
    return sent


def _admin_ws_url(runtime: HostRuntime) -> str:
    base = runtime.upstream.base
    if not base:
        raise UpstreamError(503, "Sin conexión con el servidor")
    if base.startswith("https://"):
        ws = "wss://" + base[len("https://"):]
    elif base.startswith("http://"):
        ws = "ws://" + base[len("http://"):]
    else:
        ws = "ws://" + base
    return f"{ws}/ws/admin"


# atributo dinámico para que /native/window no rompa si no se configuró
HostRuntime.window_actions = {}  # type: ignore[attr-defined]
