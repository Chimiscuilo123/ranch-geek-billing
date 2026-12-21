"""Diagnóstico: monta config.html + config.js y vuelca el DOM de la pestaña Red."""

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
    page = next((t for t in http_json("/json") if t.get("type") == "page"), None)
    if not page:
        print("sin pestañas")
        return 1

    async with websockets.connect(page["webSocketDebuggerUrl"], max_size=16 * 1024 * 1024) as ws:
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
        await asyncio.sleep(5)

        expr = r"""
(async () => {
  const token = new URLSearchParams(location.search).get('t') || '';
  const hdr = { 'x-host-token': token };
  const resp = await fetch('screens/config.html', { cache: 'no-store' });
  const html = await resp.text();
  const box = document.createElement('div');
  box.id = 'diag-config';
  document.body.appendChild(box);
  box.innerHTML = html;
  const api = {
    get: async (p) => (await fetch('/api' + p, { headers: hdr })).json(),
    post: async (p, body) => (await fetch('/api' + p, { method: 'POST', headers: {...hdr, 'Content-Type': 'application/json'}, body: JSON.stringify(body || {}) })).json(),
    put: async () => ({}), del: async () => ({}),
  };
  const ctx = { api, auth: { user: { role: 'admin' }, isMaster: true } };
  let mountError = '';
  try {
    const mod = await import('/js/config.js');
    await mod.mount(box, ctx);
  } catch (err) {
    mountError = err.message;
  }
  const tab = box.querySelector('#cfg-tab-red');
  if (tab) tab.click();
  await new Promise((r) => setTimeout(r, 2500));
  const net = box.querySelector('#cfg-net-root');
  const children = [];
  if (net) {
    for (const child of net.children) {
      children.push((child.tagName || '?') + '.' + (child.className || '') + ' :: ' +
        (child.textContent || '').trim().slice(0, 60));
    }
  }
  const empty = [];
  box.querySelectorAll('#cfg-net-root *').forEach((el) => {
    if (!el.children.length && !(el.textContent || '').trim()) {
      empty.push((el.tagName || '?') + '.' + (el.className || ''));
    }
  });
  return JSON.stringify({ mountError, children, empty: empty.slice(0, 10) }, null, 1);
})()
"""
        result = await send("Runtime.evaluate", {"expression": expr, "awaitPromise": True, "returnByValue": True})
        print((result.get("result", {}).get("result", {}) or {}).get("value"))
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
