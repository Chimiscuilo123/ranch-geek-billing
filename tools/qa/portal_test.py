"""Prueba del portal de clientes (API + capturas móviles)."""

from __future__ import annotations

import json
import pathlib
import subprocess
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:8070"
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
OUT = pathlib.Path(r"G:\respaldo\Desktop\PROYECTOS\SistemaCyberCafe-WebView2\docs\capturas")


def call(method: str, path: str, body=None, token: str = ""):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read()
            return resp.status, json.loads(raw.decode() or "null")
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            return exc.code, json.loads(raw.decode() or "null")
        except ValueError:
            return exc.code, raw[:200]


def shot(url: str, name: str, width: int = 430, height: int = 932) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    target = OUT / name
    subprocess.run([
        EDGE, "--headless=new", "--disable-gpu", "--hide-scrollbars",
        f"--window-size={width},{height}", f"--screenshot={target}", url,
    ], timeout=90, check=False)
    print("captura:", name, target.stat().st_size if target.exists() else "sin archivo")


def main() -> int:
    print("config:", call("GET", "/api/portal/config"))
    status, login = call("POST", "/api/portal/login", {"username": "demo1", "password": "demo1234"})
    print("login:", status)
    if status != 200:
        print(login)
        return 1
    token = login["token"]
    for path in ("/api/portal/me", "/api/portal/stations", "/api/portal/promotions",
                 "/api/portal/reservations", "/api/portal/orders", "/api/portal/games"):
        status, body = call("GET", path, token=token)
        preview = str(body)[:110]
        print(f"  {path}: {status} -> {preview}")
    shot(f"{BASE}/portal/", "40-portal-login.png")
    shot(f"{BASE}/portal/#token={token}", "41-portal-inicio.png")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
