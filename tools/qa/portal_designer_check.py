"""Prueba el diseñador del portal dentro del panel con CDP (Edge headless)."""

from __future__ import annotations

import asyncio
import json
import re
import sys
import urllib.request

import websockets

CDP = "http://127.0.0.1:9222"


def http_json(path: str):
    with urllib.request.urlopen(CDP + path, timeout=10) as resp:
        return json.loads(resp.read().decode())


async def main() -> int:
    token = sys.argv[1]
    targets = http_json("/json")
    page = next((t for t in targets if t.get("type") == "page"), None)
    if not page:
        print("sin pestañas")
        return 1
    ws_url = page["webSocketDebuggerUrl"]

    async with websockets.connect(ws_url, max_size=8 * 1024 * 1024) as ws:
        counter = 0

        async def send(method: str, params=None):
            nonlocal counter
            counter += 1
            msg_id = counter
            await ws.send(json.dumps({"id": msg_id, "method": method, "params": params or {}}))
            while True:
                raw = await ws.recv()
                data = json.loads(raw)
                if data.get("id") == msg_id:
                    return data

        await send("Page.enable")
        await send("Runtime.enable")
        await send("Page.navigate", {"url": f"http://127.0.0.1:8765/?t={token}"})
        await asyncio.sleep(6)

        expr = r"""
(async () => {
  const token = new URLSearchParams(location.search).get('t') || '';
  const hdr = { 'x-host-token': token };
  const host = document.createElement('div');
  document.body.appendChild(host);
  try {
    const resp = await fetch('screens/portal.html', { cache: 'no-store' });
    if (!resp.ok) return 'FETCH ' + resp.status;
    const doc = new DOMParser().parseFromString(await resp.text(), 'text/html');
    const section = doc.querySelector('#screen-portal');
    if (!section) return 'NO SECTION';
    host.replaceChildren(section);
    const mod = await import('/js/portal.js');
    const api = {
      get: async (p) => (await fetch('/api' + p, { headers: hdr })).json(),
      post: async (p, body) => (await fetch('/api' + p, { method: 'POST', headers: {...hdr, 'Content-Type': 'application/json'}, body: JSON.stringify(body || {}) })).json(),
    };
    await mod.mount(host, { api });
    const link = host.querySelector('#pt-link');
    return 'OK | campos=' + host.querySelectorAll('input,select,button').length + ' | enlace=' + (link ? link.value : 'sin link');
  } catch (err) {
    return 'ERR ' + err.message + ' || ' + (err.stack || '').split('\n').slice(0, 3).join(' | ');
  }
})()
"""
        result = await send("Runtime.evaluate", {
            "expression": expr,
            "awaitPromise": True,
            "returnByValue": True,
        })
        value = (result.get("result", {}).get("result", {}) or {}).get("value")
        print("RESULTADO:", value)
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
