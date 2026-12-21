"""Prueba del modo control desde el panel: doble clic + portapapeles."""

from __future__ import annotations

import asyncio
import base64
import ctypes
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
sys.path.insert(0, str(HERE))
import rfb_server  # noqa: E402

EVENTS = HERE / "events.jsonl"
SHOT = ROOT / "docs" / "capturas" / "rfb-control-demo.png"
CDP = "http://127.0.0.1:9222"
PY = sys.executable
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
procs: list[subprocess.Popen] = []


def spawn(args):
    p = subprocess.Popen(args, cwd=str(ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    procs.append(p)
    return p


def kill_all():
    for p in procs:
        try:
            p.terminate()
        except Exception:  # noqa: BLE001
            pass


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
    (HERE / "target_clicks.jsonl").write_text("", encoding="utf-8")

    # ventana objetivo (el test la crea y la cierra)
    win = "RanchGeek Kiosk Test"
    for proc in subprocess.run(
        ["powershell", "-NoProfile", "-Command",
         "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -like '*target_window.py*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"],
        capture_output=True, text=True).args and []:
        pass
    spawn([PY, str(HERE / "target_window.py")])
    hwnd = 0
    for _ in range(20):
        time.sleep(0.5)
        hwnd = ctypes.windll.user32.FindWindowW(None, win)
        if hwnd:
            break
    if not hwnd:
        raise RuntimeError("no se pudo abrir la ventana objetivo")
    ctypes.windll.user32.ShowWindow(hwnd, 9)   # SW_RESTORE
    ctypes.windll.user32.SetForegroundWindow(hwnd)
    time.sleep(1.2)

    spawn([PY, str(HERE / "rfb_server.py"), "--port", "5901", "--fps", "10",
           "--dry-run", "--events", str(EVENTS), "--window-title", win])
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
        profile = pathlib.Path(os.environ["TEMP"]) / f"edge-rfbui-{int(time.time())}"
        spawn([EDGE, "--headless=new", "--disable-gpu", "--no-first-run",
               "--no-default-browser-check", f"--user-data-dir={profile}",
               "--remote-debugging-port=9222", "about:blank"])
        for _ in range(24):
            time.sleep(0.5)
            if cdp_ready():
                break
    if not cdp_ready():
        raise RuntimeError("Edge sin CDP")

    page = next(t for t in http_json("/json") if t.get("type") == "page")
    async with websockets.connect(page["webSocketDebuggerUrl"], max_size=64 * 1024 * 1024) as ws:
        s = Sess(ws)
        await s.send("Page.enable")
        await s.send("Runtime.enable")
        await s.send("Emulation.setDeviceMetricsOverride",
                     {"width": 1200, "height": 820, "deviceScaleFactor": 1, "mobile": False})
        await s.send("Page.navigate", {"url": "http://127.0.0.1:8092/control-demo.html"})
        await asyncio.sleep(3)

        await s.js("document.querySelector('.card').dispatchEvent(new MouseEvent('dblclick', {bubbles:true}))")
        await asyncio.sleep(7)

        modal_open = await s.js("document.getElementById('modal').classList.contains('open')")
        frames = await s.js("document.getElementById('view').contentWindow.__rfb?.state.frames || 0")
        size = await s.js("JSON.stringify([document.getElementById('view').contentWindow.__rfb?.state.width, document.getElementById('view').contentWindow.__rfb?.state.height])")

        await s.js("document.getElementById('view').contentWindow.__rfb.sendClipboard('hola desde el visor')")
        await asyncio.sleep(1.2)
        rfb_server.set_clipboard_text("texto enviado por el servidor")
        await asyncio.sleep(2.2)
        got_clip = await s.js("document.getElementById('view').contentWindow.__rfb.state.clipboard")

        print("debug botones:", await s.js("JSON.stringify({combo: typeof document.getElementById('view').contentWindow.__rfb?.sendKeyCombo, qbtns: document.querySelectorAll('.qbtn').length, target: !!document.querySelector('.qbtn[data-combo=\"0xFFE9,0xFFC1\"]')})"))
        await s.js("document.querySelector('.qbtn[data-combo=\"0xFFE9,0xFFC1\"]').click()")
        await asyncio.sleep(0.9)

        shot = await s.send("Page.captureScreenshot", {"format": "png"})
        SHOT.write_bytes(base64.b64decode(shot["result"]["data"]))

    events = [json.loads(l) for l in EVENTS.read_text(encoding="utf-8").splitlines() if l.strip()]
    clip_in_events = any(e.get("type") == "clipboard" and "hola desde el visor" in e.get("text", "") for e in events)
    combo_events = [e for e in events if e.get("type") == "key"]
    combo_ok = any(e.get("key") == 0xFFE9 and e.get("down") == 1 for e in combo_events) and any(
        e.get("key") == 0xFFC1 and e.get("down") == 1 for e in combo_events)

    checks = {
        "doble clic abre control": bool(modal_open),
        "visor conectado con frames": int(frames) >= 3,
        "tamaño del visor": json.loads(size or "[0,0]")[0] > 200,
        "captura solo de la ventana": json.loads(size or "[0,0]") == [900, 600],
        "portapapeles visor→servidor": clip_in_events,
        "portapapeles servidor→visor": got_clip == "texto enviado por el servidor",
        "atajo Alt+F4 enviado": combo_ok,
        "captura del modo control": SHOT.exists() and SHOT.stat().st_size > 10000,
    }
    print("frames:", frames, "size:", size, "clip:", repr(got_clip))
    for k, v in checks.items():
        print(("OK  " if v else "FAIL") + "  " + k)
    print("RESULTADO:", "PASS" if all(checks.values()) else "FAIL")
    kill_all()
    return 0 if all(checks.values()) else 1


if __name__ == "__main__":
    try:
        raise SystemExit(asyncio.run(main()))
    finally:
        kill_all()
