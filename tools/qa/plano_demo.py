"""Genera un plano de ejemplo ordenado (estilo Senet) y lo aplica al servidor QA.

Salas con etiqueta y borde punteado, PCs en filas prolijas, muebles y flechas.
"""

from __future__ import annotations

import json
import os
import pathlib
import sqlite3
import sys

import httpx
from jose import jwt

QA = pathlib.Path(os.environ.get("QA_DIR", r"G:\respaldo\Desktop\PROYECTOS\SistemaCyberCafe-WebView2\_qa"))
DB = QA / "cybercafe.db"
BASE = os.environ.get("QA_BASE", "http://127.0.0.1:8070")
SECRET = (pathlib.Path(os.environ["LOCALAPPDATA"]) / "RanchGeekBilling" / "server_secret.key").read_text().strip()
OUT = pathlib.Path(r"G:\respaldo\Desktop\PROYECTOS\SistemaCyberCafe-WebView2\docs\capturas\plano-demo.json")


def token() -> str:
    con = sqlite3.connect(DB)
    row = con.execute("SELECT id, username, role FROM users LIMIT 1").fetchone()
    con.close()
    return jwt.encode({"sub": str(row[0]), "username": row[1], "role": row[2]}, SECRET, algorithm="HS256")


def stations_by_name() -> dict[str, str]:
    con = sqlite3.connect(DB)
    rows = con.execute("SELECT id, name FROM stations").fetchall()
    con.close()
    return {name: str(sid) for sid, name in rows}


def build() -> dict:
    ids = stations_by_name()

    def pc(name: str, x: float, y: float) -> dict:
        return {
            "station_id": ids.get(name, "0"),
            "x": round(x, 4),
            "y": round(y, 4),
            "rotation": 0,
            "scale": 1.25,
            "flipX": False,
            "flipY": False,
            "zone": "",
        }

    stations = [
        # Zona DUO (arriba a la izquierda)
        pc("Demo-PC11", 0.085, 0.170),
        pc("Demo-PC12", 0.140, 0.170),
        # BOOTCAMP fila superior
        pc("Demo-PC01", 0.290, 0.150),
        pc("Demo-PC02", 0.355, 0.150),
        pc("Demo-PC03", 0.420, 0.150),
        # BOOTCAMP fila inferior
        pc("Demo-PC04", 0.290, 0.300),
        pc("Demo-PC05", 0.355, 0.300),
        pc("Demo-PC06", 0.420, 0.300),
        # PREMIUM
        pc("Demo-PC07", 0.700, 0.150),
        pc("Demo-PC08", 0.770, 0.150),
        pc("Demo-PC09", 0.700, 0.300),
        # ESTÁNDAR (banda inferior)
        pc("Demo-PC10", 0.180, 0.720),
        pc("DESKTOP-3EKVKSJ", 0.290, 0.720),
    ]

    zones = [
        {"id": "z-duo", "label": "DUO", "x": 0.040, "y": 0.080, "w": 0.140, "h": 0.170,
         "color": "#38bdf8", "fill": "rgba(56,189,248,0.10)", "openings": []},
        {"id": "z-boot-a", "label": "BOOTCAMP", "x": 0.250, "y": 0.075, "w": 0.250, "h": 0.130,
         "color": "#22c55e", "fill": "rgba(34,197,94,0.08)",
         "openings": [{"side": "bottom", "start": 0.42, "size": 0.16}]},
        {"id": "z-boot-b", "label": "BOOTCAMP", "x": 0.250, "y": 0.235, "w": 0.250, "h": 0.130,
         "color": "#22c55e", "fill": "rgba(34,197,94,0.08)",
         "openings": [{"side": "top", "start": 0.42, "size": 0.16}]},
        {"id": "z-premium", "label": "PREMIUM", "x": 0.660, "y": 0.075, "w": 0.230, "h": 0.290,
         "color": "#a855f7", "fill": "rgba(168,85,247,0.10)", "openings": []},
        {"id": "z-standard", "label": "ESTÁNDAR", "x": 0.060, "y": 0.600, "w": 0.340, "h": 0.260,
         "color": "#60a5fa", "fill": "rgba(96,165,250,0.08)",
         "openings": [{"side": "top", "start": 0.30, "size": 0.18}]},
        {"id": "z-lounge", "label": "LIVING", "x": 0.450, "y": 0.600, "w": 0.200, "h": 0.260,
         "color": "#f59e0b", "fill": "rgba(245,158,11,0.08)", "openings": []},
        {"id": "z-box", "label": "ARENA", "x": 0.700, "y": 0.600, "w": 0.270, "h": 0.260,
         "color": "#ef4444", "fill": "rgba(239,68,68,0.08)", "openings": []},
    ]

    walls = [
        # Muros exteriores: línea completa (más parecido a un plano real)
        {"type": "rect", "x1": 0.030, "y1": 0.060, "x2": 0.970, "y2": 0.380, "width": 3, "dashed": False},
        {"type": "rect", "x1": 0.030, "y1": 0.570, "x2": 0.970, "y2": 0.880, "width": 3, "dashed": False},
        # Divisiones internas: punteadas (se pueden cambiar desde el editor)
        {"type": "line", "x1": 0.210, "y1": 0.060, "x2": 0.210, "y2": 0.380, "width": 2, "dashed": True},
        {"type": "line", "x1": 0.510, "y1": 0.060, "x2": 0.510, "y2": 0.380, "width": 2, "dashed": True},
        {"type": "line", "x1": 0.640, "y1": 0.060, "x2": 0.640, "y2": 0.380, "width": 2, "dashed": False},
        {"type": "line", "x1": 0.030, "y1": 0.480, "x2": 0.970, "y2": 0.480, "width": 2, "dashed": True},
        {"type": "line", "x1": 0.430, "y1": 0.480, "x2": 0.430, "y2": 0.570, "width": 2, "dashed": True},
        {"type": "line", "x1": 0.680, "y1": 0.480, "x2": 0.680, "y2": 0.570, "width": 2, "dashed": True},
    ]

    icons = [
        # Living: sillones grandes
        {"type": "sofa", "x": 0.505, "y": 0.640, "size": 44, "rotation": 0},
        {"type": "sofa", "x": 0.575, "y": 0.640, "size": 44, "rotation": 0},
        {"type": "sofa", "x": 0.645, "y": 0.640, "size": 44, "rotation": 0},
        # Arena: recepción, TV grande y arcade
        {"type": "reception", "x": 0.760, "y": 0.640, "size": 40, "rotation": 0},
        {"type": "tv_big", "x": 0.860, "y": 0.640, "size": 40, "rotation": 0},
        {"type": "arcade", "x": 0.930, "y": 0.640, "size": 36, "rotation": 0},
        # Servicios
        {"type": "bath", "x": 0.075, "y": 0.840, "size": 30, "rotation": 0},
        {"type": "exit", "x": 0.930, "y": 0.840, "size": 30, "rotation": 0},
        {"type": "stairs", "x": 0.050, "y": 0.440, "size": 30, "rotation": 90},
        {"type": "wifi", "x": 0.500, "y": 0.440, "size": 26, "rotation": 0},
        {"type": "aircon", "x": 0.300, "y": 0.440, "size": 28, "rotation": 0},
        {"type": "extinguisher", "x": 0.360, "y": 0.440, "size": 24, "rotation": 0},
        {"type": "plant", "x": 0.040, "y": 0.100, "size": 26, "rotation": 0},
        {"type": "plant", "x": 0.955, "y": 0.100, "size": 26, "rotation": 0},
        {"type": "counter_l", "x": 0.760, "y": 0.760, "size": 40, "rotation": 0},
        {"type": "billiard", "x": 0.500, "y": 0.760, "size": 42, "rotation": 0},
        {"type": "whiteboard", "x": 0.300, "y": 0.790, "size": 30, "rotation": 0},
        {"type": "foosball", "x": 0.560, "y": 0.790, "size": 36, "rotation": 0},
        {"type": "desktop_pc", "x": 0.630, "y": 0.440, "size": 26, "rotation": 0},
        {"type": "window", "x": 0.500, "y": 0.062, "size": 28, "rotation": 0},
    ]

    arrows = [
        {"x1": 0.470, "y1": 0.500, "x2": 0.520, "y2": 0.500},
        {"x1": 0.700, "y1": 0.500, "x2": 0.760, "y2": 0.500},
        {"x1": 0.300, "y1": 0.900, "x2": 0.300, "y2": 0.860},
    ]

    return {
        "width": 1600,
        "height": 1000,
        "style": "schematic",
        "background_url": "",
        "stations": stations,
        "zones": zones,
        "walls": walls,
        "icons": icons,
        "arrows": arrows,
        "wall_cells": [],
        "layers": [
            {"id": "zones", "label": "Zonas", "visible": True, "locked": False, "z": 0},
            {"id": "walls", "label": "Paredes", "visible": True, "locked": False, "z": 1},
            {"id": "icons", "label": "Muebles", "visible": True, "locked": False, "z": 2},
            {"id": "stations", "label": "PCs", "visible": True, "locked": False, "z": 3},
        ],
    }


def main() -> int:
    plan = build()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding="utf-8")
    print("plano guardado:", OUT, "| PCs:", len(plan["stations"]))
    headers = {"Authorization": "Bearer " + token(), "Content-Type": "application/json"}
    with httpx.Client(base_url=BASE, timeout=20) as client:
        resp = client.post("/api/config/bulk", headers=headers,
                           json={"items": {"station_map_json": json.dumps(plan, ensure_ascii=False)}})
        print("aplicado en servidor:", resp.status_code)
    return 0


if __name__ == "__main__":
    sys.exit(main())
