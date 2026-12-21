"""Siembra datos "vistosos" para capturas: grupos, tarifas, productos, ventas,
sesiones activas y apartados."""

from __future__ import annotations

import json
import os
import pathlib
import sqlite3
from datetime import datetime, timedelta

DB = pathlib.Path(os.environ["QA_DB"])
TAG = "Demo"


def main() -> None:
    con = sqlite3.connect(DB)
    cur = con.cursor()
    now = datetime.utcnow()

    # ── productos de venta (config) ──
    products = [
        {"id": "p1", "name": "Café americano", "sale_price": 25.0, "category": "Bebidas", "icon": "☕", "stock": 40},
        {"id": "p2", "name": "Capuchino", "sale_price": 35.0, "category": "Bebidas", "icon": "🥛", "stock": 30},
        {"id": "p3", "name": "Refresco 600 ml", "sale_price": 22.0, "category": "Bebidas", "icon": "🥤", "stock": 60},
        {"id": "p4", "name": "Agua 1 L", "sale_price": 15.0, "category": "Bebidas", "icon": "💧", "stock": 80},
        {"id": "p5", "name": "Maruchan", "sale_price": 28.0, "category": "Comida", "icon": "🍜", "stock": 35},
        {"id": "p6", "name": "Sándwich", "sale_price": 45.0, "category": "Comida", "icon": "🥪", "stock": 18},
        {"id": "p7", "name": "Papas fritas", "sale_price": 30.0, "category": "Snacks", "icon": "🍟", "stock": 25},
        {"id": "p8", "name": "Chocolate", "sale_price": 20.0, "category": "Snacks", "icon": "🍫", "stock": 40},
        {"id": "p9", "name": "Hora extra", "sale_price": 30.0, "category": "Servicios", "icon": "⏱", "stock": 999},
    ]
    value = json.dumps(products, ensure_ascii=False)
    row = con.execute("SELECT id FROM system_config WHERE key='sales_products_json'").fetchone()
    if row:
        con.execute("UPDATE system_config SET value=? WHERE id=?", (value, row[0]))
    else:
        con.execute("INSERT INTO system_config (key, value) VALUES ('sales_products_json', ?)", (value,))

    # ── grupos y tarifas ──
    groups = [
        ("Demo Estándar", "PC de uso general", "#38bdf8", "desktop"),
        ("Demo VIP", "PC gamer de gama alta", "#a855f7", "star"),
        ("Demo Gaming", "Consolas y joysticks", "#f59e0b", "gamepad"),
    ]
    group_ids = []
    for sort, (name, desc, color, icon) in enumerate(groups, start=1):
        cur.execute(
            "INSERT INTO station_groups (name, description, color, icon, is_active, sort_order, created_at)"
            " VALUES (?,?,?,?,1,?,?)", (name, desc, color, icon, sort, now))
        group_ids.append(cur.lastrowid)

    tariffs = [
        (group_ids[0], "Estándar día", 30.0, 8, 20),
        (group_ids[0], "Estándar noche", 40.0, 20, 8),
        (group_ids[1], "VIP día", 55.0, 9, 19),
        (group_ids[1], "VIP noche", 70.0, 19, 9),
        (group_ids[2], "Gaming 1 hora", 50.0, 0, 24),
        (group_ids[2], "Gaming madrugada", 35.0, 0, 6),
    ]
    for group_id, name, price, h_from, h_to in tariffs:
        cur.execute(
            "INSERT INTO tariffs (group_id, name, description, price_per_hour, price_per_minute,"
            " day_of_week, start_hour, end_hour, minimum_minutes, minimum_charge, round_to_minutes,"
            " priority, is_active, created_at, active, engine)"
            " VALUES (?,?,?,?,?,NULL,?,?,30,0,1,0,1,?,1,'hourly')",
            (group_id, name, "Tarifa de demostración", price, price / 60.0, h_from, h_to, now))

    # ── estaciones ──
    stations = []
    for index in range(1, 13):
        group_index = 0 if index <= 5 else (1 if index <= 9 else 2)
        status = "IN_USE" if index in (1, 3, 7, 10) else ("MAINTENANCE" if index == 12 else "AVAILABLE")
        cur.execute(
            "INSERT INTO stations (name, station_type, status, ip_address, mac_address,"
            " rate_per_hour, group_id, cpu_usage, ram_usage, is_online, created_at, updated_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            (f"{TAG}-PC{index:02d}", "STANDARD", status, f"192.168.10.{index}",
             f"02:00:00:10:{index:02x}:01", 30.0 + group_index * 20, group_ids[group_index],
             float(10 + index * 3), float(30 + index * 4), 1, now, now))
        stations.append(cur.lastrowid)

    # ── clientes ──
    clients = []
    tiers = ["BRONZE", "SILVER", "GOLD", "BRONZE", "SILVER", "GOLD"]
    names = ["Ana Torres", "Luis Pérez", "Marta Gómez", "Diego Ruiz", "Sofía Mena", "Iván Lara"]
    for index, (name, tier) in enumerate(zip(names, tiers), start=1):
        cur.execute(
            "INSERT INTO clients (username, full_name, balance, points, tier, total_spent,"
            " is_active, created_at, updated_at) VALUES (?,?,?,?,?,?,1,?,?)",
            (f"{TAG.lower()}{index}", name, 80.0 * index, index * 7, tier, 250.0 * index, now, now))
        clients.append(cur.lastrowid)

    # ── paquetes ──
    for group_id in group_ids:
        for name, price, minutes in (("Pack 1 h", 25.0, 60), ("Pack 3 h", 65.0, 180), ("Pack 5 h", 95.0, 300)):
            cur.execute(
                "INSERT INTO time_packs (group_id, name, description, minutes, price, bonus_minutes,"
                " bonus_balance, discount_percent, is_active, sort_order, created_at)"
                " VALUES (?,?,?,?,?,0,0,0,1,0,?)", (group_id, f"{TAG} {name}", "Paquete demo", minutes, price, now))

    # ── sesiones cerradas (5 días) ──
    for day in range(1, 6):
        for step, station_id in enumerate(stations[:6]):
            start = now - timedelta(days=day, hours=3 + step)
            end = start + timedelta(minutes=45 + step * 15)
            cost = 25.0 + step * 7.5
            cur.execute(
                "INSERT INTO sessions (station_id, client_id, status, rate_per_hour, total_seconds,"
                " total_cost, started_at, ended_at) VALUES (?,?,?,?,?,?,?,?)",
                (station_id, clients[step % len(clients)], "COMPLETED", 30.0 + step * 5,
                 int((end - start).total_seconds()), cost, start, end))
            session_id = cur.lastrowid
            cur.execute(
                "INSERT INTO transactions (client_id, session_id, amount, payment_method, description, created_at)"
                " VALUES (?,?,?,?,?,?)",
                (clients[step % len(clients)], session_id, cost, "CASH", f"{TAG} sesión PC{step + 1}", end))

    # ── sesiones activas ──
    for station_id, minutes in ((stations[0], 95), (stations[2], 40), (stations[6], 12), (stations[9], 210)):
        start = now - timedelta(minutes=minutes)
        cur.execute(
            "INSERT INTO sessions (station_id, client_id, status, rate_per_hour, total_seconds,"
            " total_cost, started_at) VALUES (?,?,?,?,?,?,?)",
            (station_id, clients[minutes % len(clients)], "ACTIVE", 45.0, minutes * 60,
             minutes * 0.75, start))

    # ── pedidos de cafetería ──
    orders = [
        {"id": 101, "station_id": stations[0], "client_name": "Ana Torres", "sector": "PISO 1",
         "items": [{"name": "Café americano", "price": 25.0, "qty": 2}], "total": 50.0,
         "status": "pending", "created_at": now.isoformat()},
        {"id": 102, "station_id": stations[2], "client_name": "Marta Gómez", "sector": "PISO 1",
         "items": [{"name": "Maruchan", "price": 28.0, "qty": 1}, {"name": "Refresco 600 ml", "price": 22.0, "qty": 1}],
         "total": 50.0, "status": "paid", "created_at": now.isoformat()},
    ]
    raw = json.dumps(orders, ensure_ascii=False)
    row = con.execute("SELECT id FROM system_config WHERE key='cafeteria_orders_json'").fetchone()
    if row:
        con.execute("UPDATE system_config SET value=? WHERE id=?", (raw, row[0]))
    else:
        con.execute("INSERT INTO system_config (key, value) VALUES ('cafeteria_orders_json', ?)", (raw,))

    # ── apartados ──
    for offset, station_index in ((1, 4), (2, 5), (4, 8)):
        start = now.replace(minute=0, second=0, microsecond=0) + timedelta(hours=offset)
        cur.execute(
            "INSERT INTO station_reservations (station_id, client_name, client_phone, start_at, end_at,"
            " notes, status, created_at) VALUES (?,?,?,?,?,?,?,?)",
            (stations[station_index], f"{TAG} reserva {offset}", "5512345678", start,
             start + timedelta(hours=2), "Apartado de demostración", "confirmed", now))


    # ── recargas de saldo (para el top de recargas del portal) ──
    for index, amount in enumerate((100.0, 150.0, 200.0)):
        when = now - timedelta(days=index + 1)
        con.execute(
            "INSERT INTO transactions (client_id, session_id, amount, payment_method, description, created_at)"
            " VALUES (?, NULL, ?, 'CASH', ?, ?)",
            (clients[0], amount, f"{TAG} recarga {int(amount)}", when))

    # ── cuentas de juego + partidas (ranking y "mis juegos") ──
    games = [("Steam", "Counter-Strike 2", "cs_demo1"), ("Epic", "Fortnite", "fn_demo1"),
             ("Riot", "League of Legends", "lol_demo1")]
    for platform, title, username in games:
        cur.execute(
            "INSERT INTO game_accounts (platform, game_title, username, slots, active, created_at, updated_at)"
            " VALUES (?,?,?,1,1,?,?)", (platform, title, username, now, now))
        account_id = cur.lastrowid
        for plays in range(3):
            cur.execute(
                "INSERT INTO game_account_assignments (account_id, station_id, client_id, started_at)"
                " VALUES (?,?,?,?)", (account_id, stations[0], clients[0], now - timedelta(hours=plays + 1)))

    con.commit()
    con.close()
    print("demo sembrada: grupos", len(group_ids), "| estaciones", len(stations), "| clientes", len(clients))
    print("productos:", len(products), "| tarifas:", len(tariffs), "| pedidos:", len(orders))


if __name__ == "__main__":
    main()
