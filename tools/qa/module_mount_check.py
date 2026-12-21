"""Monta un módulo de pantalla del panel con CDP y devuelve el error real.

Uso:
  python tools/qa/module_mount_check.py <token> <modulo> [markup]
    modulo: portal | config_red | config | ...
    markup: ruta opcional (screens/x.html) que se inyecta antes de montar
"""

from __future__ import annotations

import asyncio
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
    module = sys.argv[2]
    markup = sys.argv[3] if len(sys.argv) > 3 else ""

    page = next((t for t in http_json("/json") if t.get("type") == "page"), None)
    if not page:
        print("sin pestañas")
        return 1

    async with websockets.connect(page["webSocketDebuggerUrl"], max_size=8 * 1024 * 1024) as ws:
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
        await send("Page.navigate", {"url": f"http://127.0.0.1:8765/?t={token}"})
        await asyncio.sleep(6)

        expr = f"""
(async () => {{
  const token = new URLSearchParams(location.search).get('t') || '';
  const hdr = {{ 'x-host-token': token }};
  const host = document.createElement('div');
  document.body.appendChild(host);
  try {{
    const markupPath = {json.dumps(markup)};
    if (markupPath) {{
      const resp = await fetch(markupPath, {{ cache: 'no-store' }});
      if (!resp.ok) return 'FETCH ' + resp.status;
      const doc = new DOMParser().parseFromString(await resp.text(), 'text/html');
      const target = doc.body.firstElementChild;
      if (target) host.replaceChildren(target);
    }}
    const mod = await import('/js/{module}.js');
    const api = {{
      get: async (p) => (await fetch('/api' + p, {{ headers: hdr }})).json(),
      post: async (p, body) => (await fetch('/api' + p, {{ method: 'POST', headers: {{...hdr, 'Content-Type': 'application/json'}}, body: JSON.stringify(body || {{}}) }})).json(),
      put: async () => ({{}}), del: async () => ({{}}),
    }};
    await mod.mount(host, {{ api, auth: {{ user: {{ role: 'admin', permissions: ['*'] }} }} }});
    return 'OK | nodos=' + host.querySelectorAll('*').length;
  }} catch (err) {{
    return 'ERR ' + err.message + ' || ' + (err.stack || '').split('\\n').slice(0, 4).join(' | ');
  }}
}})()
"""
        result = await send("Runtime.evaluate", {"expression": expr, "awaitPromise": True, "returnByValue": True})
        print("RESULTADO:", (result.get("result", {}).get("result", {}) or {}).get("value"))
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
