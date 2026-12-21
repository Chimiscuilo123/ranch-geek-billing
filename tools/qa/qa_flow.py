"""Flujo de negocio de QA: abrir cuenta, pedido, cerrar, caja y reportes."""

from __future__ import annotations

import json
import os
import pathlib
import sqlite3
import urllib.error
import urllib.request

from jose import jwt

QA = pathlib.Path(r"G:\respaldo\Desktop\PROYECTOS\SistemaCyberCafe-WebView2\_qa")
DB = pathlib.Path(os.environ.get("QA_DB") or (QA / "cybercafe.db"))
BASE = "http://127.0.0.1:8070"
SECRET = (pathlib.Path(os.environ["LOCALAPPDATA"]) / "RanchGeekBilling" / "server_secret.key").read_text().strip()


def token() -> str:
    con = sqlite3.connect(DB)
    row = con.execute("SELECT id, username, role FROM users LIMIT 1").fetchone()
    con.close()
    return jwt.encode({"sub": str(row[0]), "username": row[1], "role": row[2]}, SECRET, algorithm="HS256")


def call(method: str, path: str, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method, headers={
        "Content-Type": "application/json", "Authorization": "Bearer " + token()})
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            raw = resp.read()
            try:
                return resp.status, json.loads(raw.decode() or "null")
            except ValueError:
                return resp.status, raw[:150]
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            return exc.code, json.loads(raw.decode() or "null")
        except ValueError:
            return exc.code, raw[:200]
    except Exception as exc:  # noqa: BLE001
        return 0, str(exc)


def find_qa_station() -> int | None:
    con = sqlite3.connect(DB)
    row = con.execute("SELECT id FROM stations WHERE name LIKE 'QA-%' ORDER BY id LIMIT 1").fetchone()
    con.close()
    return row[0] if row else None


def find_qa_client() -> int | None:
    con = sqlite3.connect(DB)
    row = con.execute("SELECT id FROM clients WHERE username LIKE 'qa-%' ORDER BY id LIMIT 1").fetchone()
    con.close()
    return row[0] if row else None


def main() -> int:
    station_id = find_qa_station()
    client_id = find_qa_client()
    print("estación QA:", station_id, "| cliente QA:", client_id)
    if not station_id or not client_id:
        print("faltan datos sembrados: correr qa_sim.py con QA_KEEP=1")
        return 2

    print("\n── abrir cuenta ──")
    status, opened = call("POST", f"/api/stations/{station_id}/start-client", {
        "client_id": client_id,
    })
    print("start:", status, str(opened)[:160])

    print("\n── pedido de cafetería ──")
    status, order = call("POST", "/api/cafeteria/orders", {
        "order": {
            "station_id": station_id,
            "client_id": client_id,
            "items": [{"name": "QA-Café", "price": 25.0, "qty": 1},
                      {"name": "QA-Galleta", "price": 12.5, "qty": 2}],
            "total": 50.0,
            "notes": "QA flujo",
        },
    })
    print("orden:", status, str(order)[:200])

    print("\n── listar órdenes de hoy ──")
    status, orders = call("GET", "/api/cafeteria/orders")
    print("orders:", status, "cantidad:", len(orders) if isinstance(orders, list) else orders)

    print("\n── cerrar sesión ──")
    con = sqlite3.connect(DB)
    session = con.execute(
        "SELECT id FROM sessions WHERE station_id=? AND status IN ('ACTIVE','PAUSED') ORDER BY id DESC LIMIT 1",
        (station_id,),
    ).fetchone()
    con.close()
    if session:
        status, closed = call("POST", f"/api/stations/sessions/{session[0]}/close", {"payment_method": "CASH"})
        print("close:", status, str(closed)[:200])
    else:
        print("no hay sesión abierta")

    print("\n── caja: registrar apertura y resumen ──")
    status, reg = call("POST", "/api/cash/registers/register", {"name": "QA-CAJA", "opening_amount": 500.0})
    print("register:", status, str(reg)[:160])
    for path in ("/api/cash/registers", "/api/cash/registers/current"):
        status, body = call("GET", path)
        print(f"  {path}: {status}", str(body)[:120])

    print("\n── reportes después del flujo ──")
    for path in ("/api/dashboard/report/summary?start=2026-11-23&end=2026-11-30",
                 "/api/dashboard/report/transactions?start=2026-11-23&end=2026-11-30&limit=20",
                 "/api/dashboard/report/station-usage?start=2026-11-23&end=2026-11-30",
                 "/api/dashboard/report/by-station-type?start=2026-11-23&end=2026-11-30",
                 "/api/dashboard/report/member-sessions?start=2026-11-23&end=2026-11-30"):
        status, body = call("GET", path)
        ok = "OK" if status == 200 else f"FALLA {status}"
        print(f"  {ok:9} {path.split('?')[0]} -> {str(body)[:100]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
