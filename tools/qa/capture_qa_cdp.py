"""Capturas del panel QA (host 8766) navegando por el DOM con CDP."""

from __future__ import annotations

import asyncio
import base64
import json
import os
import pathlib
import sys
import urllib.request

import websockets

CDP = "http://127.0.0.1:9222"
OUT = pathlib.Path(r"G:\respaldo\Desktop\PROYECTOS\SistemaCyberCafe-WebView2\docs\capturas\qa")


def http_json(path: str):
    with urllib.request.urlopen(CDP + path, timeout=10) as resp:
        return json.loads(resp.read().decode())


async def main() -> int:
    token = pathlib.Path(os.environ["TEMP"]) / "qa_admin_token.txt"
    token = token.read_text(encoding="utf-8").strip()
    page = next((t for t in http_json("/json") if t.get("type") == "page"), None)
    if not page:
        print("sin pestaña")
        return 1

    OUT.mkdir(parents=True, exist_ok=True)
    async with websockets.connect(page["webSocketDebuggerUrl"], max_size=32 * 1024 * 1024) as ws:
        counter = 0

        async def send(method: str, params=None):
            nonlocal counter
            counter += 1
            msg_id = counter
            await ws.send(json.dumps({"id": msg_id, "method": method, "params": params or {}}))
            while True:
                data = json.loads(await ws.recv())
                if data.get("id") == msg_id:
                    return data

        async def js(expr: str):
            r = await send("Runtime.evaluate", {"expression": expr, "awaitPromise": True, "returnByValue": True})
            return (r.get("result", {}).get("result", {}) or {}).get("value")

        async def shot(name: str):
            data = await send("Page.captureScreenshot", {"format": "png"})
            (OUT / name).write_bytes(base64.b64decode(data["result"]["data"]))
            print("captura:", name)

        await send("Page.enable")
        await send("Runtime.enable")
        await send("Emulation.setDeviceMetricsOverride", {"width": 1500, "height": 950, "deviceScaleFactor": 1, "mobile": False})
        await send("Page.navigate", {"url": f"http://127.0.0.1:8766/?t={token}"})
        await asyncio.sleep(6)

        # login si hace falta
        state = await js("JSON.stringify({login: !!document.querySelector('#lg-user')})")
        print("estado:", state)
        if json.loads(state).get("login"):
            await js("""
(() => {
  document.querySelector('#lg-user').value = 'diego';
  document.querySelector('#lg-pass').value = 'demo1234';
  document.querySelector('#lg-submit').click();
  return 'login';
})()
""")
            await asyncio.sleep(7)

        # cerrar turno si aparece
        await js("""
(() => {
  const b = [...document.querySelectorAll('.dialog button')].find(x => x.textContent.trim() === 'Después');
  if (b) b.click();
  return !!b;
})()
""")
        await asyncio.sleep(1)

        async def nav(label: str, wait: float = 3.5):
            await js(f"""
(() => {{
  const item = [...document.querySelectorAll('.adm-nav__item')].find(b => b.textContent.includes({json.dumps(label)}));
  if (item) item.click();
  return !!item;
}})()
""")
            await asyncio.sleep(wait)

        async def click_text(label: str, wait: float = 3.0):
            await js(f"""
(() => {{
  const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === {json.dumps(label)});
  if (b) b.click();
  return !!b;
}})()
""")
            await asyncio.sleep(wait)

        await nav("Estaciones")
        await shot("cdp-01-estaciones.png")
        await nav("Ventas")
        await shot("cdp-02-ventas.png")
        await nav("Promociones")
        await shot("cdp-03-promociones.png")
        await nav("Tarifas")
        await shot("cdp-04-tarifas-grupos.png")
        await click_text("Tarifas")
        await shot("cdp-05-tarifas-tab.png")
        await click_text("Niveles")
        await shot("cdp-06-niveles.png")
        await nav("Configuración")
        await shot("cdp-07-config.png")
        await click_text("Red")
        await shot("cdp-08-config-red.png")
        await click_text("Portal")
        await shot("cdp-09-config-portal.png")
        await nav("Notificaciones")
        await shot("cdp-10-notificaciones.png")
        await nav("Reportes")
        await shot("cdp-11-reportes.png")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
