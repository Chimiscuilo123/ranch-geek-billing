"""Inicia sesión en el panel (Edge/CDP), captura el diálogo de turno y la pantalla."""

from __future__ import annotations

import asyncio
import base64
import json
import sys
import urllib.request

import websockets

CDP = "http://127.0.0.1:9222"


def http_json(path: str):
    with urllib.request.urlopen(CDP + path, timeout=10) as resp:
        return json.loads(resp.read().decode())


async def main() -> int:
    token = sys.argv[1]
    user = sys.argv[2]
    password = sys.argv[3]
    shot_path = sys.argv[4]

    page = next((t for t in http_json("/json") if t.get("type") == "page"), None)
    if not page:
        print("sin pestañas")
        return 1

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

        await send("Page.enable")
        await send("Runtime.enable")
        await send("Log.enable")
        events = []

        async def drain(seconds=0.0):
            try:
                while True:
                    raw = await asyncio.wait_for(ws.recv(), timeout=seconds)
                    data = json.loads(raw)
                    method = data.get("method", "")
                    if method in ("Runtime.consoleAPICalled", "Runtime.exceptionThrown", "Log.entryAdded"):
                        events.append(json.dumps(data)[:400])
            except Exception:
                return
        await send("Emulation.setDeviceMetricsOverride", {
            "width": 1280, "height": 860, "deviceScaleFactor": 1, "mobile": False,
        })
        await send("Page.navigate", {"url": f"http://127.0.0.1:8765/?t={token}"})
        await asyncio.sleep(6)

        login = f"""
(async () => {{
  const u = document.querySelector('#lg-user');
  const p = document.querySelector('#lg-pass');
  if (!u || !p) return 'sin login';
  u.value = {json.dumps(user)};
  p.value = {json.dumps(password)};
  u.dispatchEvent(new Event('input', {{ bubbles: true }}));
  p.dispatchEvent(new Event('input', {{ bubbles: true }}));
  document.querySelector('#lg-submit').click();
  return 'click';
}})()
"""
        await send("Runtime.evaluate", {"expression": login, "awaitPromise": True, "returnByValue": True})
        await asyncio.sleep(8)
        await drain(0.2)
        print("eventos:", events[-6:])

        state = await send("Runtime.evaluate", {
            "expression": "JSON.stringify({modal: !!document.querySelector('.adm-modal, .modal'), title: document.querySelector('.adm-modal__title, .modal__title')?.textContent || '', amount: document.querySelector('.shift-amount__input')?.value || '', error: document.querySelector('#lg-error')?.textContent || ''})",
            "returnByValue": True,
        })
        print("estado:", (state.get("result", {}).get("result", {}) or {}).get("value"))

        shot = await send("Page.captureScreenshot", {"format": "png"})
        open(shot_path, "wb").write(base64.b64decode(shot["result"]["data"]))
        print("captura:", shot_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
