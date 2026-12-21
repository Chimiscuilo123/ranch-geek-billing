"""Captura de pantallas del administrador (Edge headless + CDP).

Requiere:
- Servidor QA en 8070 con datos "demo".
- Admin host aislado apuntando a 8070, cuya URL sale de su log.
Captura: estaciones, apartados, tarifas, ventas, clientes, reportes.
"""

from __future__ import annotations

import asyncio
import json
import os
import pathlib
import re
import subprocess
import time
import urllib.request

import websockets

EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
OUT = pathlib.Path(os.environ.get("SHOTS_DIR", r"G:\respaldo\Desktop\PROYECTOS\SistemaCyberCafe-WebView2\docs\capturas"))
LOG = pathlib.Path(r"C:\RanchGeek\Administrador\logs\host.log")
PORT = 9333
USER = "diego"
PASSWORD = "demo1234"
SCREENS = [
    ("estaciones", "01-estaciones.png"),
    ("tarifas", "02-tarifas.png"),
    ("ventas", "03-ventas.png"),
    ("clientes", "04-clientes.png"),
    ("apartados", "05-apartados.png"),
    ("reportes", "06-reportes.png"),
]


def admin_url() -> str:
    text = LOG.read_text(encoding="utf-8", errors="ignore")
    found = re.findall(r"Administrador en (http://127\.0\.0\.1:\d+/\?t=[\w-]+)", text)
    if not found:
        raise SystemExit("no se encontró la URL del administrador en el log")
    return found[-1]


class CDP:
    def __init__(self, ws) -> None:
        self.ws = ws
        self.id = 0

    async def call(self, method: str, params: dict | None = None) -> dict:
        self.id += 1
        await self.ws.send(json.dumps({"id": self.id, "method": method, "params": params or {}}))
        while True:
            msg = json.loads(await self.ws.recv())
            if msg.get("id") == self.id:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg.get("result", {})

    async def js(self, expr: str):
        res = await self.call("Runtime.evaluate", {
            "expression": expr, "awaitPromise": True, "returnByValue": True,
        })
        return res.get("result", {}).get("value")

    async def shot(self, path: pathlib.Path) -> None:
        data = await self.call("Page.captureScreenshot", {"format": "png", "captureBeyondViewport": False})
        import base64
        path.write_bytes(base64.b64decode(data["data"]))
        print("captura:", path.name, path.stat().st_size, "bytes")


async def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    url = admin_url()
    print("UI:", url)
    profile = pathlib.Path(os.environ["TEMP"]) / "edge-cdp-profile"
    proc = subprocess.Popen([
        EDGE, "--headless=new", f"--remote-debugging-port={PORT}",
        f"--user-data-dir={profile}", "--window-size=1680,1000",
        "--disable-gpu", "--no-first-run", "--no-default-browser-check", "about:blank",
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        target = None
        for _ in range(40):
            time.sleep(0.5)
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json/list", timeout=2) as resp:
                    targets = json.loads(resp.read().decode())
                pages = [t for t in targets if t.get("type") == "page"]
                if pages:
                    target = pages[0]
                    break
            except Exception:  # noqa: BLE001
                continue
        if not target:
            raise SystemExit("Edge no expuso depuración")

        async with websockets.connect(target["webSocketDebuggerUrl"], max_size=40 * 1024 * 1024) as ws:
            cdp = CDP(ws)
            await cdp.call("Page.enable")
            await cdp.call("Runtime.enable")
            await cdp.call("Emulation.setDeviceMetricsOverride", {
                "width": 1680, "height": 1000, "deviceScaleFactor": 1, "mobile": False,
            })
            await cdp.call("Page.navigate", {"url": url})
            await asyncio.sleep(6)

            # login
            filled = await cdp.js(f"""
            (() => {{
              const u = document.querySelector('#lg-user');
              const p = document.querySelector('#lg-pass');
              if (!u || !p) return 'sin-formulario';
              u.value = {json.dumps(USER)};
              p.value = {json.dumps(PASSWORD)};
              u.dispatchEvent(new Event('input', {{bubbles:true}}));
              p.dispatchEvent(new Event('input', {{bubbles:true}}));
              const b = document.querySelector('#lg-submit');
              if (b) b.click();
              return 'login-enviado';
            }})()
            """)
            print("login:", filled)
            await asyncio.sleep(8)

            for page, filename in SCREENS:
                ok = await cdp.js(f"""
                (() => {{
                  const b = document.querySelector('.adm-nav__item[data-page="{page}"]');
                  if (!b) return 'sin-boton';
                  b.click();
                  return 'ok';
                }})()
                """)
                await asyncio.sleep(4.5)
                print(f"{page}: {ok}")
                await cdp.shot(OUT / filename)
    finally:
        proc.terminate()


if __name__ == "__main__":
    asyncio.run(main())
