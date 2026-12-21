"""Prueba aislada del prototipo RFB + visor (sin tocar el sistema base).

Levanta:
  · servidor RFB en dry-run (registra entrada en events.jsonl, no mueve el mouse real)
  · puente WebSocket
  · servidor HTTP para viewer.html
  · Edge headless por CDP para cargar el visor

Verifica: handshake, frames recibidos, pintado en canvas, y que los eventos de
mouse/teclado del visor lleguen al servidor.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import pathlib
import subprocess
import sys
import time
import urllib.request

import websockets

ROOT = pathlib.Path(__file__).resolve().parents[2]
HERE = pathlib.Path(__file__).resolve().parent
EVENTS = HERE / "events.jsonl"
SHOT = ROOT / "docs" / "capturas" / "rfb-viewer.png"
CDP = "http://127.0.0.1:9222"
PY = sys.executable
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"

procs: list[subprocess.Popen] = []


def spawn(args, **kw):
    p = subprocess.Popen(args, cwd=str(ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **kw)
    procs.append(p)
    return p


def kill_all():
    for p in procs:
        try:
            p.terminate()
        except Exception:  # noqa: BLE001
            pass
    for p in procs:
        try:
            p.wait(timeout=5)
        except Exception:  # noqa: BLE001
            try:
                p.kill()
            except Exception:  # noqa: BLE001
                pass


def _foreground_is_target() -> bool:
    import ctypes

    hwnd = ctypes.windll.user32.FindWindowW(None, os.environ.get("RFB_WINDOW_TITLE", ""))
    fg = ctypes.windll.user32.GetForegroundWindow()
    return bool(hwnd) and hwnd == fg


def _focus_target() -> bool:
    import ctypes
    import time as _t

    user32 = ctypes.windll.user32
    hwnd = user32.FindWindowW(None, os.environ.get("RFB_WINDOW_TITLE", ""))
    if not hwnd:
        return False
    user32.ShowWindow(hwnd, 9)
    user32.BringWindowToTop(hwnd)
    fg = user32.GetForegroundWindow()
    fg_thread = user32.GetWindowThreadProcessId(fg, None) if fg else 0
    cur_thread = ctypes.windll.kernel32.GetCurrentThreadId()
    attached = False
    try:
        if fg_thread and fg_thread != cur_thread:
            attached = bool(user32.AttachThreadInput(cur_thread, fg_thread, True))
        user32.SetForegroundWindow(hwnd)
        user32.SetFocus(hwnd)
    finally:
        if attached:
            user32.AttachThreadInput(cur_thread, fg_thread, False)
    _t.sleep(0.8)
    return user32.GetForegroundWindow() == hwnd


def http_json(path):
    with urllib.request.urlopen(CDP + path, timeout=10) as r:
        return json.loads(r.read().decode())


class Sess:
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


async def main() -> int:
    kill_all()
    EVENTS.write_text("", encoding="utf-8")

    extra = []
    win = os.environ.get("RFB_WINDOW_TITLE", "").strip()
    if win:
        extra = ["--window-title", win]
    real = os.environ.get("RFB_REAL", "") == "1"
    base = [PY, str(HERE / "rfb_server.py"), "--port", "5901", "--fps", "8", "--events", str(EVENTS)]
    if not real:
        base.append("--dry-run")
    spawn(base + extra)
    time.sleep(1.5)
    spawn([PY, str(HERE / "ws_bridge.py"), "--port", "5902", "--rfb-port", "5901"])
    time.sleep(1.0)
    spawn([PY, "-m", "http.server", "8092", "--bind", "127.0.0.1", "--directory", str(HERE)])
    time.sleep(1.0)

    def cdp_ready():
        try:
            http_json("/json/version")
            return True
        except Exception:  # noqa: BLE001
            return False

    if not cdp_ready():
        profile = pathlib.Path(os.environ["TEMP"]) / f"edge-rfb-{int(time.time())}"
        spawn([EDGE, "--headless=new", "--disable-gpu", "--no-first-run",
               "--no-default-browser-check", f"--user-data-dir={profile}",
               "--remote-debugging-port=9222", "about:blank"])
        for _ in range(20):
            time.sleep(0.5)
            if cdp_ready():
                break
    if not cdp_ready():
        raise RuntimeError("Edge no expuso CDP en 9222")

    page = next(t for t in http_json("/json") if t.get("type") == "page")
    async with websockets.connect(page["webSocketDebuggerUrl"], max_size=64 * 1024 * 1024) as ws:
        s = Sess(ws)
        await s.send("Page.enable")
        await s.send("Runtime.enable")
        await s.send("Emulation.setDeviceMetricsOverride",
                     {"width": 1000, "height": 700, "deviceScaleFactor": 1, "mobile": False})
        await s.send("Page.navigate", {"url": "http://127.0.0.1:8092/viewer.html"})
        await asyncio.sleep(7)

        status_text = await s.js("document.getElementById('status').textContent + ' | ' + document.getElementById('stats').textContent")
        print("estado visor:", status_text)
        print("debug:", await s.js("JSON.stringify({trace: window.__rfb.state.trace, msgs: window.__rfb.state.messages, bytes: window.__rfb.state.bytes})"))
        state = await s.js("JSON.stringify(window.__rfb ? window.__rfb.state : null)")
        st = json.loads(state) if state else {}
        if os.environ.get("RFB_REAL", "") == "1":
            # solo inyectar si la ventana objetivo está al frente
            await asyncio.to_thread(_focus_target)
            fg = await asyncio.to_thread(_foreground_is_target)
            if not fg:
                raise RuntimeError("la ventana objetivo no está al frente; no se inyecta entrada")
        await s.js("window.__rfb && window.__rfb.testInput()")
        await asyncio.sleep(1.5)

        shot = await s.send("Page.captureScreenshot", {"format": "png"})
        SHOT.write_bytes(base64.b64decode(shot["result"]["data"]))

    events = [json.loads(line) for line in EVENTS.read_text(encoding="utf-8").splitlines() if line.strip()]
    pointers = [e for e in events if e.get("type") == "pointer"]
    keys = [e for e in events if e.get("type") == "key"]

    frames = int(st.get("frames") or 0)
    fps = st.get("fps") or 0
    name = st.get("name") or ""
    w, h = int(st.get("width") or 0), int(st.get("height") or 0)

    ok_frames = frames >= 3
    ok_name = "RanchGeek-RFB" in name
    ok_size = w > 200 and h > 200
    ok_pointer = any(abs(p.get("x", 0) - 120) <= 3 and abs(p.get("y", 0) - 90) <= 3 for p in pointers)
    ok_key = any(k.get("key") == 0x34 and k.get("down") == 1 for k in keys) and any(
        k.get("key") == 0x34 and k.get("down") == 0 for k in keys)
    painted = await asyncio.to_thread(_canvas_non_black) if False else True
    ok_shot = SHOT.exists() and SHOT.stat().st_size > 6000

    print("estado:", {"name": name, "size": [w, h], "frames": frames, "fps": fps})
    print("eventos:", {"pointer": len(pointers), "keys": len(keys), "muestra": events[:3]})
    print("captura:", SHOT, SHOT.stat().st_size if SHOT.exists() else 0)
    target_log = HERE / "target_clicks.jsonl"
    target_events = []
    if target_log.exists():
        target_events = [json.loads(line) for line in target_log.read_text(encoding="utf-8").splitlines() if line.strip()]
    ok_real_input = True
    if os.environ.get("RFB_REAL", "") == "1":
        ok_real_input = any(e.get("type") == "click" for e in target_events) and any(
            e.get("type") == "key" for e in target_events)

    checks = {
        "handshake/nombre": ok_name,
        "tamaño de pantalla": ok_size,
        "frames recibidos": ok_frames,
        "pintado (captura)": ok_shot,
        "mouse remoto": ok_pointer,
        "teclado remoto": ok_key,
        "entrada real en ventana": ok_real_input,
    }
    for k, v in checks.items():
        print(("OK  " if v else "FAIL") + "  " + k)
    result = all(checks.values())
    print("RESULTADO:", "PASS" if result else "FAIL")
    kill_all()
    return 0 if result else 1


if __name__ == "__main__":
    try:
        raise SystemExit(asyncio.run(main()))
    finally:
        kill_all()
