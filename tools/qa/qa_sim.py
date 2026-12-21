"""Simulación de QA: siembra datos, recorre la API y limpia.

- Crea un grupo, tarifas, 8 PCs, 5 clientes, paquetes, sesiones cerradas,
  transacciones, productos de cafetería y apartados.
- Llama a todos los GET del OpenAPI con un token de administrador y reporta
  los que fallan (500 / 422 inesperado).
- Prueba los reportes con rango de fechas.
- Borra todo lo sembrado (por ids guardados), dejando la base como estaba.
"""

from __future__ import annotations

import json
import os
import pathlib
import sqlite3
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta

from jose import jwt

DB = pathlib.Path(os.environ.get("QA_DB", r"C:\RanchGeek\Servidor\cybercafe.db"))
BASE = os.environ.get("QA_BASE", "http://127.0.0.1:8060")
TAG = "QA-"
SECRET = (pathlib.Path(os.environ["LOCALAPPDATA"]) / "RanchGeekBilling" / "server_secret.key").read_text().strip()

created: dict[str, list[int]] = {k: [] for k in (
    "station_groups", "tariffs", "stations", "clients", "time_packs",
    "sessions", "transactions", "station_reservations",
)}


def token() -> str:
    con = sqlite3.connect(DB)
    row = con.execute("SELECT id, username, role FROM users LIMIT 1").fetchone()
    con.close()
    return jwt.encode({"sub": str(row[0]), "username": row[1], "role": row[2]}, SECRET, algorithm="HS256")


def api(method: str, path: str, body=None, timeout: float = 25.0):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method, headers={
        "Content-Type": "application/json",
        "Authorization": "Bearer " + token(),
    })
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            try:
                return resp.status, json.loads(raw.decode() or "null")
            except ValueError:
                return resp.status, raw[:120]
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            return exc.code, json.loads(raw.decode() or "null")
        except ValueError:
            return exc.code, raw[:200]
    except Exception as exc:  # noqa: BLE001
        return 0, str(exc)


def seed() -> None:
    con = sqlite3.connect(DB)
    cur = con.cursor()
    now = datetime.utcnow()

    cur.execute(
        "INSERT INTO station_groups (name, description, color, icon, is_active, sort_order, created_at)"
        " VALUES (?,?,?,?,1,99,?)",
        (f"{TAG}VIP", "grupo de prueba", "#6c8cff", "star", now),
    )
    group_id = cur.lastrowid
    created["station_groups"].append(group_id)

    for name, price, hour_from, hour_to in (
        (f"{TAG}Día", 30.0, 8, 20),
        (f"{TAG}Noche", 45.0, 20, 8),
    ):
        cur.execute(
            "INSERT INTO tariffs (group_id, name, description, price_per_hour, price_per_minute,"
            " day_of_week, start_hour, end_hour, client_tier, minimum_minutes, minimum_charge,"
            " round_to_minutes, priority, is_active, created_at, active, engine)"
            " VALUES (?,?,?,?,?,NULL,?,?,NULL,60,0,1,0,1,?,1,'hourly')",
            (group_id, name, "tarifa de prueba", price, price / 60.0, hour_from, hour_to, now),
        )
        created["tariffs"].append(cur.lastrowid)

    for index in range(1, 9):
        cur.execute(
            "INSERT INTO stations (name, station_type, status, ip_address, mac_address,"
            " rate_per_hour, group_id, is_online, created_at, updated_at)"
            " VALUES (?,?,?,?,?,?,?,1,?,?)",
            (f"{TAG}PC{index}", "STANDARD", "AVAILABLE", f"192.168.77.{index}",
             f"02:00:00:00:77:{index:02x}", 30.0, group_id, now, now),
        )
        created["stations"].append(cur.lastrowid)

    for index in range(1, 6):
        cur.execute(
            "INSERT INTO clients (username, full_name, balance, points, tier, total_spent,"
            " is_active, created_at, updated_at)"
            " VALUES (?,?,?,?,?,?,1,?,?)",
            (f"{TAG}c{index}".lower(), f"{TAG}Cliente {index}", 100.0 + index, index, "BRONZE", 0.0, now, now),
        )
        created["clients"].append(cur.lastrowid)

    for name, price, minutes in ((f"{TAG}Pack 1h", 25.0, 60), (f"{TAG}Pack 3h", 65.0, 180)):
        cur.execute(
            "INSERT INTO time_packs (group_id, name, description, minutes, price, bonus_minutes,"
            " bonus_balance, discount_percent, is_active, sort_order, created_at)"
            " VALUES (?,?,?,?,?,0,0,0,1,0,?)",
            (group_id, name, "paquete de prueba", minutes, price, now),
        )
        created["time_packs"].append(cur.lastrowid)

    # Sesiones cerradas de los últimos 3 días + una abierta
    for day in range(1, 4):
        for index, station_id in enumerate(created["stations"][:4], start=1):
            started = now - timedelta(days=day, hours=index)
            ended = started + timedelta(minutes=90)
            cost = 45.0
            cur.execute(
                "INSERT INTO sessions (station_id, client_id, status, rate_per_hour, total_seconds,"
                " total_cost, started_at, ended_at, tariff_id)"
                " VALUES (?,?,?,?,?,?,?,?,?)",
                (station_id, created["clients"][index - 1], "COMPLETED", 30.0, 5400, cost,
                 started, ended, created["tariffs"][0]),
            )
            session_id = cur.lastrowid
            created["sessions"].append(session_id)
            cur.execute(
                "INSERT INTO transactions (client_id, session_id, amount, payment_method,"
                " description, created_at) VALUES (?,?,?,?,?,?)",
                (created["clients"][index - 1], session_id, cost, "CASH",
                 f"{TAG}consumo sesión", ended),
            )
            created["transactions"].append(cur.lastrowid)

    open_started = now - timedelta(minutes=40)
    cur.execute(
        "INSERT INTO sessions (station_id, client_id, status, rate_per_hour, total_seconds,"
        " total_cost, started_at, tariff_id) VALUES (?,?,?,?,?,?,?,?)",
        (created["stations"][4], created["clients"][4], "ACTIVE", 30.0, 2400, 20.0,
         open_started, created["tariffs"][0]),
    )
    created["sessions"].append(cur.lastrowid)

    # Apartados de hoy (uno en curso, uno más tarde)
    for offset_hours, station_index in ((1, 6), (3, 7)):
        start = now.replace(minute=0, second=0, microsecond=0) + timedelta(hours=offset_hours)
        cur.execute(
            "INSERT INTO station_reservations (station_id, client_name, client_phone, start_at,"
            " end_at, notes, status, created_at) VALUES (?,?,?,?,?,?,?,?)",
            (created["stations"][station_index], f"{TAG}Reserva {offset_hours}",
             "5550000000", start, start + timedelta(hours=1), TAG, "confirmed", now),
        )
        created["station_reservations"].append(cur.lastrowid)

    con.commit()
    con.close()
    print("sembrado:", {k: len(v) for k, v in created.items() if v})


def sweep() -> list[tuple]:
    problems = []
    code, spec = api("GET", "/openapi.json")
    if code != 200 or not isinstance(spec, dict):
        print("no se pudo leer openapi:", code, spec)
        return problems
    paths = spec.get("paths", {})
    print("rutas en el servidor:", len(paths))
    for path, ops in sorted(paths.items()):
        if "get" not in ops:
            continue
        if any(part in path for part in ("/ws", "/updates/setup", "/print/", "/local_fs")):
            continue
        url = path.replace("{station_id}", str(created["stations"][0] if created["stations"] else 1))
        url = url.replace("{session_id}", str(created["sessions"][0] if created["sessions"] else 1))
        url = url.replace("{client_id}", str(created["clients"][0] if created["clients"] else 1))
        url = url.replace("{user_id}", "1").replace("{reservation_id}", "1")
        for name in ("code", "id", "job_id", "message_id", "account_id", "promotion_id", "tariff_id", "design_id"):
            url = url.replace("{" + name + "}", "1")
        if "{" in url:
            continue
        status, body = api("GET", url, timeout=20.0)
        if status == 0 or status >= 500:
            problems.append((status, "GET", url, str(body)[:180]))
        elif status in (422, 404) and "report" not in url:
            problems.append((status, "GET", url, str(body)[:120]))
    return problems


def reports() -> list[tuple]:
    out = []
    today = datetime.utcnow().date()
    start = (today - timedelta(days=7)).isoformat()
    end = today.isoformat()
    checks = [
        f"/api/dashboard/report/summary?start={start}&end={end}",
        f"/api/dashboard/report/by-station-type?start={start}&end={end}",
        f"/api/dashboard/report/by-client-tier?start={start}&end={end}",
        f"/api/dashboard/report/hourly?target_date={end}",
        f"/api/dashboard/report/top-clients?start={start}&end={end}&limit=5",
        f"/api/dashboard/report/station-usage?start={start}&end={end}",
        f"/api/dashboard/report/member-sessions?start={start}&end={end}",
        f"/api/dashboard/report/transactions?start={start}&end={end}&limit=20",
        f"/api/dashboard/revenue-report?start={start}&end={end}",
        "/api/dashboard/metrics",
        "/api/dashboard/active-sessions",
        "/api/dashboard/session-history?limit=10",
        f"/api/reservations/today",
    ]
    for path in checks:
        status, body = api("GET", path, timeout=25.0)
        empty = body in (None, [], {}, "")
        flag = "OK" if status == 200 else f"FALLA {status}"
        if status == 200 and empty and "today" not in path:
            flag = "VACÍO"
        print(f"  {flag:12} {path}  -> {str(body)[:90]}")
        if status != 200:
            out.append((status, path, str(body)[:160]))
    return out


def cleanup() -> None:
    con = sqlite3.connect(DB)
    cur = con.cursor()
    for table in ("transactions", "sessions", "station_reservations"):
        ids = created[table]
        if ids:
            cur.execute(f"DELETE FROM {table} WHERE id IN ({','.join('?' * len(ids))})", ids)
    for table in ("clients", "time_packs", "stations", "tariffs", "station_groups"):
        ids = created[table]
        if ids:
            cur.execute(f"DELETE FROM {table} WHERE id IN ({','.join('?' * len(ids))})", ids)
    con.commit()
    con.close()
    print("limpieza: datos sembrados eliminados")


def main() -> int:
    seed()
    print("── barrido de la API ──")
    problems = sweep()
    print("fallos de barrido:", len(problems))
    for item in problems:
        print("  ", item)
    print("── reportes ──")
    report_problems = reports()
    print("fallos en reportes:", len(report_problems))
    if os.environ.get("QA_KEEP") != "1":
        cleanup()
    return 0 if not problems and not report_problems else 1


if __name__ == "__main__":
    sys.exit(main())
