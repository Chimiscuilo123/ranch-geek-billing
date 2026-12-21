"""Paridad cliente ↔ vista previa en varias configuraciones y resoluciones.

Requiere:
  - sandbox del cliente en 127.0.0.1:8091 (tools/qa/client_sandbox.py)
  - admin en 127.0.0.1:8765 con token
  - Edge headless con CDP en 127.0.0.1:9222

Escribe el layout de cada caso en parity_config.json (el sandbox lo usa como
override de /api/config/) y mide la geometría real de los cuadros en ambos
lados, normalizada al contenedor.
"""

from __future__ import annotations

import asyncio
import json
import os
import pathlib
import urllib.request

import websockets

CDP = "http://127.0.0.1:9222"
TOKEN_FILE = pathlib.Path(os.environ["LOCALAPPDATA"]) / "RanchGeekBilling" / "host_token.txt"
CFG = pathlib.Path(__file__).with_name("parity_config.json")

CASES = [
    ("actual-6-3-3-3", {"order": ["clock", "ads", "orders", "perks", "notices", "actions"],
                        "span": {"clock": 6, "ads": 3, "orders": 3, "perks": 3, "notices": 12, "actions": 12}}),
    ("cuartos", {"order": ["clock", "ads", "orders", "perks", "notices", "actions"],
                 "span": {"clock": 3, "ads": 3, "orders": 3, "perks": 3, "notices": 12, "actions": 12}}),
    ("mitades", {"order": ["clock", "ads", "orders", "perks", "notices", "actions"],
                 "span": {"clock": 6, "ads": 6, "orders": 6, "perks": 6, "notices": 12, "actions": 12}}),
    ("avisos-primero", {"order": ["notices", "clock", "ads", "orders", "perks", "actions"],
                        "span": {"clock": 8, "ads": 4, "orders": 4, "perks": 4, "notices": 12, "actions": 12}}),
    ("todo-ancho", {"order": ["ads", "clock", "orders", "perks", "notices", "actions"],
                    "span": {"clock": 12, "ads": 12, "orders": 12, "perks": 12, "notices": 12, "actions": 12}}),
    ("dos-tercios", {"order": ["clock", "ads", "orders", "perks", "notices", "actions"],
                     "span": {"clock": 8, "ads": 4, "orders": 8, "perks": 4, "notices": 12, "actions": 12}}),
    ("reloj-ancho", {"order": ["ads", "clock", "orders", "perks", "notices", "actions"],
                     "span": {"clock": 9, "ads": 3, "orders": 3, "perks": 3, "notices": 12, "actions": 12}}),
    ("avisos-al-final", {"order": ["clock", "ads", "orders", "perks", "actions", "notices"],
                         "span": {"clock": 4, "ads": 4, "orders": 4, "perks": 6, "notices": 6, "actions": 12}}),
]

SECTIONS = {"ads": True, "qr": True, "header": True, "clock": True, "notices": True, "orders": True, "perks": True}
ACTIONS = {"games": True, "print": True, "cafeteria": True, "chat": True, "logout": True}

RESOLUTIONS = [(1024, 768), (1280, 800), (1366, 768), (1600, 900), (1920, 1080)]

KEYS = ["ads", "clock", "orders", "perks", "notices", "actions"]


def http_json(path: str):
    with urllib.request.urlopen(CDP + path, timeout=10) as resp:
        return json.loads(resp.read().decode())


class Session:
    def __init__(self, ws):
        self.ws = ws
        self.id = 0

    async def send(self, method, params=None):
        self.id += 1
        mid = self.id
        await self.ws.send(json.dumps({"id": mid, "method": method, "params": params or {}}))
        while True:
            data = json.loads(await self.ws.recv())
            if data.get("id") == mid:
                return data

    async def js(self, expr):
        r = await self.send("Runtime.evaluate", {"expression": expr, "awaitPromise": True, "returnByValue": True})
        return (r.get("result", {}).get("result", {}) or {}).get("value")


async def open_tab(url: str):
    target = http_json("/json/new?" + urllib.parse.quote(url, safe="")) if False else None
    ws_url = await new_target(url)
    ws = await websockets.connect(ws_url, max_size=64 * 1024 * 1024)
    sess = Session(ws)
    await sess.send("Page.enable")
    await sess.send("Runtime.enable")
    return sess


async def new_target(url: str) -> str:
    # usa el endpoint HTTP de CDP para crear la pestaña
    import urllib.parse

    req = urllib.request.Request(f"{CDP}/json/new?{urllib.parse.quote(url, safe=':/?&=')}", method="PUT")
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode())["webSocketDebuggerUrl"]


CLIENT_MEASURE = """
(() => {
  const dash = document.getElementById('pn-dash');
  if (!dash) return null;
  const base = dash.getBoundingClientRect();
  const map = {ads:'pn-ads', clock:'pn-clock-card', notices:'pn-notices-card', orders:'pn-orders-card', perks:'pn-perks-card', actions:'pn-actions'};
  const out = {};
  for (const [key, id] of Object.entries(map)) {
    const el = document.getElementById(id);
    if (!el || el.hidden) continue;
    const r = el.getBoundingClientRect();
    out[key] = { x: (r.left-base.left)/base.width, y: (r.top-base.top)/base.width, w: r.width/base.width, h: r.height/base.width };
  }
  return { blocks: out, width: base.width };
})()
"""

PREVIEW_MEASURE = """
(() => {
  const grid = document.querySelector('.cfg-preview__grid');
  if (!grid) return null;
  const base = grid.getBoundingClientRect();
  const out = {};
  for (const el of grid.querySelectorAll('[data-block]')) {
    if (el.hidden) continue;
    const r = el.getBoundingClientRect();
    out[el.dataset.block] = { x: (r.left-base.left)/base.width, y: (r.top-base.top)/base.width, w: r.width/base.width, h: r.height/base.width };
  }
  return { blocks: out, width: base.width };
})()
"""


async def measure_preview(sess: Session, layout: dict, width: int, height: int):
    token = TOKEN_FILE.read_text(encoding="utf-8").strip()
    await sess.send("Emulation.setDeviceMetricsOverride", {"width": width, "height": height, "deviceScaleFactor": 1, "mobile": False})
    await sess.send("Page.navigate", {"url": f"http://127.0.0.1:8765/?t={token}&_={__import__('time').time()}"})
    await asyncio.sleep(3.5)
    expr = """
(async () => {
  document.body.innerHTML = '';
  for (const href of ['css/tokens.css','css/base.css','css/admin.css','css/config.css']) {
    if (!document.querySelector(`link[href="${href}"]`)) {
      const l=document.createElement('link'); l.rel='stylesheet'; l.href=href; document.head.appendChild(l);
    }
  }
  await new Promise(r => setTimeout(r, 600));
  const host=document.createElement('div'); host.className='adm-screen'; host.style.padding='0'; document.body.appendChild(host);
  const api={ token:'stub', post:async()=>({}), get:async()=>({
    kiosk_ads_json: JSON.stringify(window.__ads || []),
    kiosk_ads_seconds:'8',
    kiosk_dash_sections_json: JSON.stringify(window.__sections || {}),
    kiosk_dash_layout_json: JSON.stringify(window.__layout || {}),
    kiosk_dash_actions_json: JSON.stringify(window.__actions || {})
  })};
  const mod=await import('/js/config_dashboard.js?v='+Date.now());
  await mod.mount(host,{api});
  await new Promise(r => setTimeout(r, 1200));
  return 'ok';
})()
""".replace("__LAYOUT__", json.dumps(layout))
    # inyecta variables globales
    await sess.js(f"window.__layout={json.dumps(layout)}; window.__sections={json.dumps(SECTIONS)}; window.__actions={json.dumps(ACTIONS)}; window.__ads=[];")
    await sess.js(expr)
    await asyncio.sleep(0.5)
    return await sess.js(PREVIEW_MEASURE)


async def measure_client(sess: Session, width: int, height: int):
    await sess.send("Emulation.setDeviceMetricsOverride", {"width": width, "height": height, "deviceScaleFactor": 1, "mobile": False})
    await sess.send("Page.navigate", {"url": f"http://127.0.0.1:8091/?screen=panel&_={__import__('time').time()}"})
    await asyncio.sleep(6)
    return await sess.js(CLIENT_MEASURE)


async def main() -> int:
    client = await open_tab("about:blank")
    preview = await open_tab("about:blank")
    failures = 0
    report = []

    only = os.environ.get("PARITY_CASES", "").strip()
    res_only = os.environ.get("PARITY_RES", "").strip()
    cases = [c for c in CASES if not only or c[0] in only.split(",")]
    resolutions = [r for r in RESOLUTIONS if not res_only or f"{r[0]}x{r[1]}" in res_only.split(",")]
    for name, layout in cases:
        CFG.write_text(json.dumps({
            "kiosk_dash_layout_json": json.dumps(layout),
            "kiosk_dash_sections_json": json.dumps(SECTIONS),
            "kiosk_dash_actions_json": json.dumps(ACTIONS),
        }), encoding="utf-8")
        for (w, h) in resolutions:
            c = await measure_client(client, w, h)
            p = await measure_preview(preview, layout, w, h)
            if not c or not p:
                report.append((name, w, h, "SIN DATOS"))
                failures += 1
                continue
            keys = [k for k in KEYS if k in c["blocks"] and k in p["blocks"]]
            diffs = []
            heights = []
            for k in keys:
                # estructura: posición horizontal y ancho; el alto depende del
                # contenido real de la sesión (chips/barra solo con bloques).
                diffs.append(abs(c["blocks"][k]["x"] - p["blocks"][k]["x"]))
                diffs.append(abs(c["blocks"][k]["w"] - p["blocks"][k]["w"]))
                heights.append(abs(c["blocks"][k]["h"] - p["blocks"][k]["h"]))
            def seq(blocks):
                return [k for k, _ in sorted(blocks.items(), key=lambda kv: (round(kv[1]["y"], 3), kv[1]["x"]))]
            order_ok = seq(c["blocks"]) == seq(p["blocks"])
            worst = max(diffs) if diffs else 1
            hdiff = max(heights) if heights else 0
            ok = worst <= 0.05 and order_ok and len(keys) >= 4
            report.append((name, w, h, f"{'OK' if ok else 'DIF'} x/w={worst:.3f} alto={hdiff:.3f} orden={'ok' if order_ok else 'no'}"))
            if not ok:
                failures += 1
                if os.environ.get("PARITY_DEBUG"):
                    print(name, w, h)
                    print("  cliente:", json.dumps(c["blocks"], sort_keys=True)[:600])
                    print("  preview:", json.dumps(p["blocks"], sort_keys=True)[:600])

    for row in report:
        print(" | ".join(str(x) for x in row))
    print(f"\ncasos: {len(report)} · fallos: {failures}")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
