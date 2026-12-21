"""API de ejemplo para el MODO DEMO del administrador.

Permite recorrer toda la UI sin servidor y **sin tocar la base real**.
Cubre los endpoints que usan las pantallas; lo que no está implementado
devuelve 404 y la pantalla debe mostrar su estado vacío.

No pretende ser fiel al 100%: es un juego de datos coherente y variado.
"""

from __future__ import annotations

import json
import math
import re
from urllib.parse import quote
from datetime import datetime, timedelta, timezone
from typing import Any

NOW = datetime.now(timezone.utc)
TODAY = NOW.date().isoformat()
YDAY = (NOW.date() - timedelta(days=1)).isoformat()






def _load_demo_menu() -> str:
    """Config del menú de juegos de ejemplo (su config.json real, 28 claves)."""
    from pathlib import Path

    ruta = Path(__file__).with_name("demo_menu.json")
    try:
        if ruta.is_file():
            return ruta.read_text(encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass
    return json.dumps({"shopName": "Ranch-Geek", "tagline": "ZONA GAMER",
                       "language": "es", "themePreset": "midnight"}, ensure_ascii=False)
def _load_demo_games() -> str:
    """Catálogo de juegos de ejemplo (25: 20 de Steam + 5 instalados del local)."""
    from pathlib import Path

    ruta = Path(__file__).with_name("demo_games.json")
    try:
        if ruta.is_file():
            return ruta.read_text(encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass
    return "[]"
def _iso(dt: datetime) -> str:
    return dt.isoformat()


# ── defaults REALES de impresión y del cliente ───────────────────────────────
# Se toman de shared/print_system.py y del admin Qt cuando están en disco para
# que el demo no invente valores distintos a los del producto.
def _load_shared_print() -> dict[str, str] | None:
    from pathlib import Path
    import sys as _sys

    raiz = Path(__file__).resolve()
    candidatos = [
        raiz.parents[2] / "shared",              # administrador_web/host -> proyecto/shared
        raiz.parents[2] / "Server" / "shared",   # distribucion: Administrador/host -> dist/Server/shared
        raiz.parents[3] / "shared",
    ]
    for carpeta in candidatos:
        if (carpeta / "print_system.py").is_file():
            try:
                if str(carpeta.parent) not in _sys.path:
                    _sys.path.insert(0, str(carpeta.parent))
                from shared.print_system import serialize_print_config, clone_defaults  # type: ignore

                return serialize_print_config(clone_defaults())
            except Exception:  # noqa: BLE001
                return None
    return None


_PRINT_DEFAULTS = _load_shared_print() or {
    "print_general": json.dumps({
        "enabled": True, "analyze_color_intensity": True, "count_grayscale_as_color": False,
        "skip_blank_pages": True, "analysis_precision": "Alta", "rounding_mode": "0.50",
        "minimum_charge": 2.0, "operator_approval": True}),
    "print_advanced": json.dumps({
        "min_color_percent": 18, "high_coverage_threshold": 72,
        "high_coverage_surcharge": 2.5, "duplex_surcharge": 1.0,
        "special_paper_surcharge": 3.0, "exclude_blank_pages": True,
        "sheet_rules": [
            {"size": "A4", "paper_type": "Bond 75g", "multiplier": 1.0},
            {"size": "Carta", "paper_type": "Bond 75g", "multiplier": 1.0},
            {"size": "Oficio", "paper_type": "Bond 90g", "multiplier": 1.35},
            {"size": "A3", "paper_type": "Couché", "multiplier": 1.8},
        ]}),
    "print_printers": json.dumps([
        {"name": "HP LaserJet Pro M404", "internal_name": "printer_hplj_m404",
         "type": "Láser monocromática", "active": True, "default": True},
        {"name": "Epson EcoTank L6270", "internal_name": "printer_eps_l6270",
         "type": "Inyección color", "active": True, "default": False},
    ]),
    "print_tariffs": json.dumps({}),
    "print_history": json.dumps([]),
}

# Opciones del cliente (client_runtime_options_json) — mismas claves que
# administrador/admin/ui/pages/settings_page.py::_default_client_runtime_config
CLIENT_RUNTIME: dict[str, Any] = {
    "session_general": {
        "limited_login": False, "limited_time_login": False, "allow_terminal_switch": True,
        "send_wol": False, "minimize_animation": True,
        "stay_on_top": False, "show_start_time": True, "show_elapsed_time": True,
        "sync_clock": True, "check_wallpaper": False,
        "check_resolution": False, "client_can_view_message": True, "auto_open_login": False,
        "show_terminal_name": True, "receive_order_requests": True,
        "allow_cross_terminal_changes": False, "start_billing_on_connect": False,
    },
    "limited_time": {
        "show_current_cost": True, "show_start_hour": True, "show_remaining_time": True,
        "default_paid_advance": False, "hide_close_log_window": False,
        "default_time_change": True, "lock_rate_change": False, "warn_before_end": True,
        "warn_minutes": 5, "osd_warning": True, "audio_warning": True,
        "repeat_each_minute": False, "ignore_minimum_charge": False,
        "receive_orders_limited": True,
    },
    "member_sessions": {
        "member_can_open": True, "member_can_close": True, "member_can_change_password": True,
        "client_panel_mode": "Mostrar el tiempo quedado", "warn_low_balance": True,
        "low_balance_amount": 5.0, "member_osd_warning": True, "member_audio_warning": True,
        "member_repeat_each_minute": False, "allow_balance_transfer": True,
        "lower_limit": 10.0, "auto_close_after_restart": False,
    },
    "prohibited_programs": {"enabled": False, "rules": []},
    "program_termination": {"mode": "Automático", "processes": []},
    "word_filter": {
        "enabled": False, "report_to_server": False, "level": "Medio",
        "show_notification": True,
        "message": "El acceso ha sido impedido por la gestión debido a la detección de sitio prohibido.",
        "words": [],
    },
    "file_protection": {"enabled": False, "report_to_server": True, "paths": []},
    "kiosk_security": {
        "enabled": True, "block_winkey": True, "block_altf4": True, "block_alttab": True,
        "block_ctrl_esc": True, "block_ctrl_shift_esc": True, "block_ctrl_alt_del": True,
        "disable_taskmgr_registry": True, "always_on_top": True, "block_minimize": True,
        "block_close_button": True,
    },
    "registration": {
        "allow_registration": True, "use_expiry": False, "expiry_value": 1,
        "expiry_unit": "years", "default_tier": "bronze",
    },
}


def _ago(minutes: int) -> str:
    return _iso(NOW - timedelta(minutes=minutes))


RATE = 180.0

STATIONS = [
    {"id": 1, "name": "PC-01", "station_type": "gaming", "status": "in_use",
     "session_id": 1001, "current_user": "Luis Ramírez", "client_username": "luisr",
     "started_at": _ago(72), "session_elapsed_seconds": 4320, "session_total_cost": 216.0,
     "rate_per_hour": RATE, "total_earned_today": 216.0, "is_online": True,
     "group_id": 1, "group_name": "Zona Gamer", "group_color": "#22c55e", "group_icon": "🎮",
     "cpu_usage": 62.5, "ram_usage": 71.0},
    {"id": 2, "name": "PC-02", "station_type": "gaming", "status": "in_use",
     "session_id": 1002, "current_user": "Ana Torres", "client_username": "anatorres",
     "started_at": _ago(28), "session_elapsed_seconds": 1680, "session_total_cost": 84.0,
     "rate_per_hour": RATE, "total_earned_today": 84.0, "is_online": True,
     "group_id": 1, "group_name": "Zona Gamer", "group_color": "#22c55e", "group_icon": "🎮",
     "cpu_usage": 44.0, "ram_usage": 58.0},
    {"id": 3, "name": "PC-03", "station_type": "standard", "status": "available",
     "session_id": None, "current_user": None, "client_username": None,
     "started_at": None, "session_elapsed_seconds": 0, "session_total_cost": 0.0,
     "rate_per_hour": 120.0, "total_earned_today": 360.0, "is_online": True,
     "group_id": 2, "group_name": "Zona General", "group_color": "#38bdf8", "group_icon": "🖥️",
     "cpu_usage": 4.0, "ram_usage": 22.0},
    {"id": 4, "name": "PC-04", "station_type": "standard", "status": "paused",
     "session_id": 1004, "current_user": "Carlos Méndez", "client_username": "cmendez",
     "started_at": _ago(55), "session_elapsed_seconds": 3300, "session_total_cost": 110.0,
     "rate_per_hour": 120.0, "total_earned_today": 110.0, "is_online": True,
     "group_id": 2, "group_name": "Zona General", "group_color": "#38bdf8", "group_icon": "🖥️",
     "cpu_usage": 1.0, "ram_usage": 18.0},
    {"id": 5, "name": "PC-05", "station_type": "vip", "status": "in_use",
     "session_id": 1005, "current_user": "Sofía Vega", "client_username": "sofiavg",
     "started_at": _ago(12), "session_elapsed_seconds": 720, "session_total_cost": 66.0,
     "rate_per_hour": 330.0, "total_earned_today": 66.0, "is_online": True,
     "group_id": 3, "group_name": "Zona VIP", "group_color": "#f59e0b", "group_icon": "👑",
     "cpu_usage": 71.0, "ram_usage": 77.0},
    {"id": 6, "name": "PC-06", "station_type": "vip", "status": "available",
     "session_id": None, "current_user": None, "client_username": None,
     "started_at": None, "session_elapsed_seconds": 0, "session_total_cost": 0.0,
     "rate_per_hour": 330.0, "total_earned_today": 990.0, "is_online": True,
     "group_id": 3, "group_name": "Zona VIP", "group_color": "#f59e0b", "group_icon": "👑",
     "cpu_usage": 0.0, "ram_usage": 20.0},
    {"id": 7, "name": "PC-07", "station_type": "standard", "status": "maintenance",
     "session_id": None, "current_user": None, "client_username": None,
     "started_at": None, "session_elapsed_seconds": 0, "session_total_cost": 0.0,
     "rate_per_hour": 120.0, "total_earned_today": 0.0, "is_online": False,
     "group_id": 2, "group_name": "Zona General", "group_color": "#38bdf8", "group_icon": "🖥️",
     "cpu_usage": 0.0, "ram_usage": 0.0},
    {"id": 8, "name": "PC-08", "station_type": "gaming", "status": "offline",
     "session_id": None, "current_user": None, "client_username": None,
     "started_at": None, "session_elapsed_seconds": 0, "session_total_cost": 0.0,
     "rate_per_hour": RATE, "total_earned_today": 0.0, "is_online": False,
     "group_id": 1, "group_name": "Zona Gamer", "group_color": "#22c55e", "group_icon": "🎮",
     "cpu_usage": 0.0, "ram_usage": 0.0},
]

CLIENTS = [
    {"id": 1, "username": "luisr", "full_name": "Luis Ramírez", "email": "luis@mail.com",
     "phone": "555-1001", "pin": "1234", "has_password": True, "avatar_path": None,
     "balance": 420.5, "points": 480, "tier": "gold",
     "total_spent": 5400.0, "is_active": True, "membership_expires_at": _iso(NOW + timedelta(days=12))},
    {"id": 2, "username": "anatorres", "full_name": "Ana Torres", "email": None,
     "phone": "555-1002", "pin": "2345", "has_password": False, "avatar_path": None,
     "balance": 85.0, "points": 120, "tier": "silver",
     "total_spent": 1800.0, "is_active": True, "membership_expires_at": _iso(NOW + timedelta(days=45))},
    {"id": 3, "username": "cmendez", "full_name": "Carlos Méndez", "email": None,
     "phone": None, "pin": "3456", "balance": 12.0, "points": 30, "tier": "bronze",
     "total_spent": 300.0, "is_active": True, "membership_expires_at": None},
    {"id": 4, "username": "sofiavg", "full_name": "Sofía Vega", "email": "sofia@mail.com",
     "phone": "555-1004", "pin": "4567", "balance": 980.0, "points": 2100, "tier": "vip",
     "total_spent": 22400.0, "is_active": True, "membership_expires_at": _iso(NOW + timedelta(days=180))},
    {"id": 5, "username": "jperez", "full_name": "Jorge Pérez", "email": None,
     "phone": None, "pin": "5678", "balance": 0.0, "points": 0, "tier": "bronze",
     "total_spent": 0.0, "is_active": False, "membership_expires_at": None},
    {"id": 6, "username": "marta", "full_name": "Marta Ruiz", "email": None,
     "phone": "555-1006", "pin": "6789", "balance": 250.0, "points": 640, "tier": "silver",
     "total_spent": 3200.0, "is_active": True, "membership_expires_at": _iso(NOW + timedelta(days=8))},
]

def _client_shape(client: dict) -> dict:
    out = dict(client)
    out["has_pin"] = bool(str(client.get("pin") or "").strip())
    out["has_password"] = bool(client.get("has_password") or client.get("hashed_password"))
    out["avatar_path"] = client.get("avatar_path")
    out.pop("pin", None)
    out.pop("password", None)
    out.pop("hashed_password", None)
    return out


TIERS = [
    {"tier": "bronze", "label": "Bronce", "min_points": 0, "multiplier": 1.0, "color": "#cd7f32",
     "icon": "🥉", "points_per_amount": 1.0},
    {"tier": "silver", "label": "Plata", "min_points": 500, "multiplier": 1.1, "color": "#c0c0c0",
     "icon": "🥈", "points_per_amount": 1.2},
    {"tier": "gold", "label": "Oro", "min_points": 1500, "multiplier": 1.25, "color": "#f5c542",
     "icon": "🥇", "points_per_amount": 1.5},
    {"tier": "platinum", "label": "Platino", "min_points": 3000, "multiplier": 1.4,
     "color": "#8b9dc3", "icon": "💎", "points_per_amount": 1.8},
    {"tier": "vip", "label": "VIP", "min_points": 5000, "multiplier": 1.5, "color": "#22c55e",
     "icon": "👑", "points_per_amount": 2.0},
]

GROUPS = [
    {"id": 1, "name": "Zona Gamer", "color": "#22c55e", "icon": "🎮", "description": "PCs gamer"},
    {"id": 2, "name": "Zona General", "color": "#38bdf8", "icon": "🖥️", "description": "Uso general"},
    {"id": 3, "name": "Zona VIP", "color": "#f59e0b", "icon": "👑", "description": "Cabinas VIP"},
]

RATES = [
    {"id": 1, "group_id": 1, "name": "Gaming hora", "rate_per_hour": 180.0,
     "minimum_minutes": 30, "billing_mode": "hourly", "active": True,
     "engine": "hourly", "station_id": None},
    {"id": 2, "group_id": 2, "name": "Estándar hora", "rate_per_hour": 120.0,
     "minimum_minutes": 30, "billing_mode": "hourly", "active": True,
     "engine": "hourly", "station_id": None},
    {"id": 3, "group_id": 3, "name": "VIP día", "rate_per_hour": 330.0,
     "minimum_minutes": 60, "billing_mode": "hourly", "active": True,
     "engine": "hourly", "station_id": None, "priority": 10,
     "day_of_week": None, "start_hour": 8, "end_hour": 20},
    {"id": 4, "group_id": 2, "name": "Estándar noche", "rate_per_hour": 90.0,
     "minimum_minutes": 60, "billing_mode": "hourly", "active": False,
     "engine": "hourly", "station_id": None, "priority": 20,
     "day_of_week": None, "start_hour": 20, "end_hour": 8},
    {"id": 5, "group_id": 3, "name": "VIP noche", "rate_per_hour": 400.0,
     "minimum_minutes": 60, "billing_mode": "hourly", "active": True,
     "engine": "hourly", "station_id": None, "priority": 20,
     "day_of_week": None, "start_hour": 20, "end_hour": 8},
]


def _rate_applies_now(rate: dict, hour: int) -> bool:
    start = rate.get("start_hour")
    end = rate.get("end_hour")
    if start is None or end is None:
        return True
    start = int(start)
    end = int(end)
    if start == end:
        return True
    if start < end:
        return start <= hour < end
    return hour >= start or hour < end


def _pick_station_rate(station: dict) -> tuple[dict | None, str]:
    if not station:
        return None, "global"
    special = next((r for r in RATES if r.get("station_id") == station.get("id")), None)
    if special:
        return special, "special"
    group_rates = [r for r in RATES if r.get("group_id") == station.get("group_id") and r.get("active")]
    hour = datetime.now().hour
    candidates = [r for r in group_rates if _rate_applies_now(r, hour)] or group_rates
    if not candidates:
        return None, "global"
    candidates.sort(key=lambda r: (int(r.get("priority") or 0)), reverse=True)
    return candidates[0], "group"


def _money(x: float) -> float:
    return round(float(x) + 1e-9, 2)


def _sim_apply_charges(amount: float, minimum: float, round_mode: str, round_step: float):
    before = _money(max(0.0, amount))
    minimum = max(0.0, float(minimum or 0))
    after = max(before, minimum) if before > 0 else before
    mode = str(round_mode or "none").lower()
    step = max(0.0, float(round_step or 0))
    rounded = after
    if mode in {"up", "down", "nearest"} and step > 0:
        if mode == "up":
            rounded = math.ceil(after / step) * step
        elif mode == "down":
            rounded = math.floor(after / step) * step
        else:
            rounded = round(after / step) * step
        rounded = _money(rounded)
    return _money(before), _money(after), _money(rounded), (minimum > before + 0.0001), abs(rounded - after) > 0.0001


def _sim_continuous(refs: list, minutes: float) -> tuple[float, str]:
    rows = sorted([(float(r.get("minutes") or 0), float(r.get("price") or 0))
                   for r in refs if float(r.get("minutes") or 0) > 0], key=lambda r: r[0])
    if not rows:
        return 0.0, "Sin referencias"
    if minutes <= rows[0][0]:
        return (rows[0][1] * minutes) / rows[0][0], f"{minutes:g} min × ${rows[0][1]:g}/{rows[0][0]:g} min"
    for i in range(1, len(rows)):
        pmin, pprice = rows[i - 1]
        cmin, cprice = rows[i]
        if minutes <= cmin:
            span = cmin - pmin
            if span <= 0:
                return cprice, f"tramo {cmin:g} min"
            value = pprice + ((minutes - pmin) * (cprice - pprice) / span)
            return value, f"interpolación {pmin:g}-{cmin:g} min"
    lmin, lprice = rows[-1]
    if lmin <= 0:
        return lprice, "última referencia"
    return lprice + ((minutes - lmin) * (lprice / lmin)), f"extrapolación desde {lmin:g} min"


def _sim_rules(rules: list, minutes: float, after_last: str, cycle: float) -> tuple[float, str]:
    rows = [{"type": str(r.get("type") or "hasta").lower(), "minutes": float(r.get("minutes") or 0),
             "amount": float(r.get("amount") or 0)} for r in rules if float(r.get("minutes") or 0) > 0]
    each = next((r for r in rows if r["type"] == "cada"), None)
    if each:
        blocks = math.ceil(minutes / each["minutes"])
        return blocks * each["amount"], f"{blocks} bloque(s) × ${each['amount']:g}"
    tiers = sorted([r for r in rows if r["type"] != "cada"], key=lambda r: r["minutes"])
    if not tiers:
        return 0.0, "Sin reglas"
    def amount_for(value):
        found = next((r for r in tiers if value <= r["minutes"]), None)
        return found["amount"] if found else tiers[-1]["amount"]
    if cycle > 0:
        cycles = int(minutes // cycle)
        residual = minutes % cycle
        total = cycles * amount_for(cycle)
        label = f"{cycles} ciclo(s) × ${amount_for(cycle):g}"
        if residual > 0:
            total += amount_for(residual)
            label += f" + tramo {residual:g} min"
        return total, label
    for tier in tiers:
        if minutes <= tier["minutes"]:
            return tier["amount"], f"tramo hasta {tier['minutes']:g} min"
    last = tiers[-1]
    mode = str(after_last or "last_rate")
    if mode == "stop":
        return last["amount"], "último tramo (sin excedente)"
    if mode == "last_rate":
        extra = (minutes - last["minutes"]) * (last["amount"] / max(1.0, last["minutes"]))
        return last["amount"] + extra, "último precio por minuto"
    blocks = math.ceil((minutes - last["minutes"]) / max(1.0, last["minutes"]))
    return last["amount"] + blocks * last["amount"], "repetición del último tramo"


def _simulate_billing(payload: dict, station: dict | None, effective_rate: dict | None, source: str) -> dict:
    minutes = max(0.0, float(payload.get("minutes") or 0))
    tolerance = max(0.0, float(payload.get("tolerance_minutes") or (effective_rate or {}).get("tolerance_minutes") or 0))
    block = max(0, int(float(payload.get("billing_block_minutes") or payload.get("block_minutes") or (effective_rate or {}).get("billing_block_minutes") or 0)))
    billable = max(0.0, minutes - tolerance)
    if block > 0:
        billable = math.ceil(billable / block) * block
    pricing = payload.get("pricing") if isinstance(payload.get("pricing"), dict) else {}
    rate_cfg = effective_rate or {}
    if not pricing:
        raw_pricing = rate_cfg.get("pricing", rate_cfg.get("pricing_json"))
        if isinstance(raw_pricing, dict):
            pricing = raw_pricing
        elif isinstance(raw_pricing, str) and raw_pricing.strip():
            try:
                parsed = json.loads(raw_pricing)
                if isinstance(parsed, dict):
                    pricing = parsed
            except (TypeError, ValueError):
                pricing = {}
    engine = str(payload.get("engine") or payload.get("billing_engine")
                 or pricing.get("engine") or rate_cfg.get("engine") or "hourly").lower()
    if engine not in {"continuous", "rules", "hourly"}:
        engine = "hourly"
    rate = float((effective_rate or {}).get("rate_per_hour")
                 or (station or {}).get("rate_per_hour") or RATE)
    direct_rules = isinstance(payload.get("rules"), list) and payload.get("rules")
    rules = payload.get("rules") if direct_rules else (pricing.get("rules") if isinstance(pricing.get("rules"), list) else [])
    refs = pricing.get("refs") if isinstance(pricing.get("refs"), list) else []
    after_last = str(pricing.get("after_last") or payload.get("after_last") or "last_rate")
    cycle = float(payload.get("cycle_minutes") or 0)
    if engine == "continuous" and refs:
        subtotal, label = _sim_continuous(refs, billable)
    elif engine == "rules" and rules:
        if direct_rules:
            subtotal, label = _sim_rules(rules, billable, "stop", cycle)
        else:
            subtotal, label = _sim_rules(rules, billable, after_last, 0)
    else:
        engine = "hourly"
        subtotal = (rate * billable) / 60.0
        label = f"{billable:g} min × ${rate:g}/h"
    minimum = float(payload.get("min_charge", payload.get("minimum_charge", rate_cfg.get("minimum_charge") or 0)) or 0)
    round_mode = str(payload.get("round_mode") or rate_cfg.get("round_mode") or "none")
    round_step = float(payload.get("round_step") or rate_cfg.get("round_step") or 0)
    before, after_min, final, min_applied, rounding_applied = _sim_apply_charges(
        subtotal, minimum, round_mode, round_step)
    return {
        "station_id": payload.get("station_id"),
        "minutes": minutes,
        "engine": engine,
        "billing_engine": engine,
        "rate_per_hour": rate if engine == "hourly" else 0,
        "billable_minutes": billable,
        "free_minutes": tolerance,
        "amount_before_rounding": before,
        "before_rounding": before,
        "minimum_charge": _money(minimum),
        "minimum_applied": min_applied,
        "rounding_mode": round_mode if round_mode in {"up", "down", "nearest"} else "none",
        "rounding_step": round_step,
        "rounding_applied": _money(final - after_min) if rounding_applied else 0,
        "amount": final,
        "total": final,
        "amount_str": f"${final:,.2f}",
        "rule_used": label,
        "tariff_id": (effective_rate or {}).get("id"),
        "tariff_name": (effective_rate or {}).get("name") or "Cobro global",
        "source": source,
        "breakdown": [{"label": label, "amount": after_min}],
        "detail": [{"concept": label, "amount": after_min}],
    }


def _station_pricing_shape(station: dict) -> dict:
    out = dict(station)
    rate, source = _pick_station_rate(station)
    out["tariff_name"] = (rate or {}).get("name") or "Cobro global"
    out["tariff_source"] = source
    out["tariff_id"] = (rate or {}).get("id")
    return out

PACKS = [
    {"id": 1, "group_id": 1, "name": "Pack 5 horas", "hours": 5, "price": 750.0, "active": True},
    {"id": 2, "group_id": 1, "name": "Pack 10 horas", "hours": 10, "price": 1400.0, "active": True},
    {"id": 3, "group_id": 2, "name": "Pack 3 horas", "hours": 3, "price": 300.0, "active": True},
]

BONUSES = [
    {"id": 1, "name": "Recarga 500", "min_amount": 500.0, "bonus_percent": 10.0,
     "bonus_amount": 0.0, "active": True},
    {"id": 2, "name": "Recarga 1000", "min_amount": 1000.0, "bonus_percent": 15.0,
     "bonus_amount": 0.0, "active": True},
]

USERS = [
    {"id": 1, "username": "admin", "full_name": "Administrador", "role": "ADMIN",
     "is_active": True, "is_master": True,
     "permissions": ["estaciones", "clientes", "sesiones", "caja", "reportes",
                     "promociones", "premios", "configuracion", "tiempo_gratis",
                     "cobrar", "agregar_saldo", "reinicio_datos"]},
    {"id": 2, "username": "cajero", "full_name": "Cajero Turno Mañana", "role": "CASHIER",
     "is_active": True, "is_master": False,
     "permissions": ["estaciones", "clientes", "sesiones", "caja", "tiempo_gratis",
                     "cobrar", "agregar_saldo"]},
    {"id": 3, "username": "turno_noche", "full_name": "Cajero Turno Noche", "role": "CASHIER",
     "is_active": False, "is_master": False, "permissions": ["estaciones", "clientes", "caja"]},
]

# Productos con la FORMA REAL del backend (sales_products_json):
# {id, description, sale_price, category, icon_key, barcode, wholesale_price}
# Se agregan también name/price como alias para compatibilidad hacia atrás.
def _prod(pid: int, desc: str, price: float, cat: str, icon: str, barcode: str,
          wholesale: float | None = None) -> dict:
    cost = round(price * 0.65, 2)
    return {
        "id": pid, "description": desc, "sale_price": price,
        "category": cat, "icon_key": icon, "barcode": barcode,
        "wholesale_price": wholesale if wholesale is not None else round(price * 0.8, 2),
        "image_path": "",
        "margin_percent": 20,
        "name": desc, "price": price,          # alias compatibles
        # campos completos del catálogo (Qt)
        "sale_mode": "Unidad/pza",
        "cost": cost,
        "inventory_enabled": pid not in (12, 13),   # servicios no llevan stock
        "allow_points": pid in (1, 3, 7, 8, 10),
        "points_cost": 50 if pid in (1, 3) else 0,
        "stock": 0 if pid in (12, 13) else 24 + pid * 3,
        "minimum": 0 if pid in (12, 13) else 5,
        "wait_minutes": 3 if pid in (4, 5, 6, 9) else 0,
    }


def _demo_product_photo(kind: str, bg: str, fg: str, label: str) -> str:
    shapes = {
        "drink": f'<rect x="32" y="18" width="32" height="56" rx="8" fill="{fg}"/><rect x="29" y="16" width="38" height="10" rx="5" fill="#e2e8f0"/><path d="M38 44h20" stroke="{bg}" stroke-width="5" stroke-linecap="round"/>',
        "water": f'<path d="M42 14h12v12l8 12v38a8 8 0 0 1-8 8H42a8 8 0 0 1-8-8V38l8-12z" fill="{fg}"/><rect x="37" y="48" width="22" height="18" rx="3" fill="{bg}" opacity=".35"/>',
        "coffee": f'<path d="M22 34h48v28a14 14 0 0 1-14 14H36a14 14 0 0 1-14-14z" fill="{fg}"/><path d="M70 40h6a9 9 0 0 1 0 18h-6" fill="none" stroke="{fg}" stroke-width="5"/><path d="M34 24c-4-6 4-8 0-14M48 24c-4-6 4-8 0-14M62 24c-4-6 4-8 0-14" fill="none" stroke="{fg}" stroke-width="3" stroke-linecap="round"/>',
        "snack": f'<path d="M24 30h48l-5 48H29z" fill="{fg}"/><path d="M24 30h48l-4 10H28z" fill="#fef3c7"/><path d="M36 48l8-6M48 58l10-8M36 68l8-4" stroke="{bg}" stroke-width="4" stroke-linecap="round"/>',
    }
    body = shapes.get(kind, shapes["snack"])
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">'
           f'<rect width="96" height="96" rx="18" fill="{bg}"/>{body}'
           f'<text x="48" y="92" text-anchor="middle" font-family="Arial, sans-serif" font-size="9" font-weight="700" fill="{fg}">{label}</text>'
           f'</svg>')
    return "data:image/svg+xml;charset=utf-8," + quote(svg)


PRODUCTS = [
    _prod(1, "Coca-Cola 355ml", 25.0, "Bebidas", "drink", "7501055300017"),
    _prod(2, "Agua 500ml", 15.0, "Bebidas", "water", "7501055300024"),
    _prod(3, "Sprite 355ml", 25.0, "Bebidas", "drink", "7501055300031"),
    _prod(4, "Café Negro (Med)", 30.0, "Bebidas", "coffee", "2000000000014"),
    _prod(5, "Latte (Caliente)", 30.0, "Bebidas", "coffee", "2000000000021"),
    _prod(6, "Capuchino (Med)", 20.0, "Bebidas", "coffee", "2000000000038"),
    _prod(7, "Papas Fritas", 20.0, "Snacks", "snack", "7501055300048"),
    _prod(8, "Donut Glaseada", 25.0, "Snacks", "snack", "2000000000045"),
    _prod(9, "Bagel", 40.0, "Snacks", "snack", "2000000000052"),
    _prod(10, "Galletas", 18.0, "Snacks", "snack", "7501055300055"),
    _prod(11, "USB 1 Gb", 20.0, "Accesorios", "usb", "2000000000069"),
    _prod(12, "Impresión B/N", 1.50, "Servicios", "print", "2000000000076"),
    _prod(13, "Impresión Color", 3.00, "Servicios", "print", "2000000000083"),
    _prod(14, "Audífonos", 35.0, "Accesorios", "headset", "2000000000090"),
]
_DEMO_PRODUCT_PHOTOS = {
    1: ("drink", "#7f1d1d", "#fecaca", "COLA"),
    2: ("water", "#0c4a6e", "#bae6fd", "AGUA"),
    4: ("coffee", "#3f2a1d", "#f5d0a9", "CAFE"),
    7: ("snack", "#7c2d12", "#fed7aa", "PAPAS"),
}
for _product in PRODUCTS:
    _photo = _DEMO_PRODUCT_PHOTOS.get(_product["id"])
    if _photo:
        _product["image_path"] = _demo_product_photo(*_photo)

# Ventas del día (sales_history_json)
SALES_HISTORY = [
    {"ticket_no": 1001, "folio": "A-1001", "client_name": "Luis Ramírez",
     "pc_name": "PC-01", "cashier": "Cajero", "status": "Cobrada",
     "payment_method": "Efectivo", "total": 65.0, "item_count": 3,
     "created_at": _ago(37),
     "items": [{"id": 1, "name": "Coca-Cola 355ml", "qty": 1, "unit_price": 25.0, "subtotal": 25.0},
               {"id": 7, "name": "Papas Fritas", "qty": 2, "unit_price": 20.0, "subtotal": 40.0}]},
    {"ticket_no": 1002, "folio": "A-1002", "client_name": "Público general",
     "pc_name": "Sin asignar", "cashier": "Cajero", "status": "Cobrada",
     "payment_method": "Tarjeta", "total": 100.0, "item_count": 4,
     "created_at": _ago(92),
     "items": [{"id": 12, "name": "Impresión B/N", "qty": 4, "unit_price": 25.0, "subtotal": 100.0}]},
    {"ticket_no": 1003, "folio": "A-1003", "client_name": "Ana Torres",
     "pc_name": "PC-02", "cashier": "Cajero", "status": "Pendiente",
     "payment_method": "Efectivo", "total": 30.0, "item_count": 1,
     "created_at": _ago(14),
     "items": [{"id": 4, "name": "Café Negro (Med)", "qty": 1, "unit_price": 30.0, "subtotal": 30.0}]},
]

CHAT = [
    {"id": 1, "from": "luisr", "to": "admin", "text": "¿Me traés una Coca?",
     "ts": _ago(18), "read": False},
    {"id": 2, "from": "admin", "to": "luisr", "text": "Enseguida 👌", "ts": _ago(16), "read": True},
    {"id": 3, "from": "anatorres", "to": "admin", "text": "Se me cortó el juego, ¿podés pausarme?",
     "ts": _ago(7), "read": False},
]

ORDERS = [
    {"id": 1, "client_name": "Luis Ramírez", "station_name": "PC-01",
     "items": [{"name": "Coca-Cola 600ml", "qty": 1, "price": 25.0}], "total": 25.0,
     "status": "pending", "sector": "PISO 1", "created_at": _ago(18)},
    {"id": 2, "client_name": "Sofía Vega", "station_name": "PC-05",
     "items": [{"name": "Sandwich", "qty": 1, "price": 45.0},
               {"name": "Café americano", "qty": 1, "price": 20.0}], "total": 65.0,
     "status": "preparing", "sector": "PISO 2", "created_at": _ago(9)},
    {"id": 3, "client_name": "Ana Torres", "station_name": "PC-02",
     "items": [{"name": "Papas fritas", "qty": 2, "price": 30.0}], "total": 60.0,
     "status": "delivered", "sector": "COCINA", "created_at": _ago(45)},
]

PROMOTIONS = [
    {"id": 1, "name": "2x1 martes", "title": "2x1 martes",
     "description": "Dos horas al precio de una", "promo_type": "discount",
     "value": 50.0, "discount_percent": 50.0, "bonus_minutes": 0,
     "bonus_balance": 0.0, "min_purchase": 0.0, "active": True,
     "is_active": True, "min_tier": "bronze", "starts_at": None, "ends_at": None},
    {"id": 2, "name": "Noche gamer", "title": "Noche gamer",
     "description": "20% de descuento después de las 22h", "promo_type": "discount",
     "value": 20.0, "discount_percent": 20.0, "bonus_minutes": 0,
     "bonus_balance": 0.0, "min_purchase": 0.0, "active": True,
     "is_active": True, "min_tier": "silver", "starts_at": None, "ends_at": None},
]

REWARDS = [
    {"id": 1, "name": "Hora gratis", "description": "Canjeá 500 puntos",
     "points_cost": 500, "stock": 10, "min_tier": "silver",
     "is_active": True, "image_path": None},
    {"id": 2, "name": "Snack gratis", "description": "Canjeá 200 puntos",
     "points_cost": 200, "stock": -1, "min_tier": "bronze",
     "is_active": True, "image_path": None},
]

CONFIG: dict[str, str] = {
    "business_name": "Cyber Café El Ranch",
    "business_phone": "555-123-4567",
    "business_address": "Av. Principal 123",
    "currency": "MXN",
    "default_rate_per_hour": "150",
    "round_to_minutes": "15",
    "minimum_minutes": "30",
    "minimum_charge": "20",
    "kiosk_enabled": "true",
    "lockscreen_title": "Bienvenido al Cyber",
    "lockscreen_welcome": "Ingresá tu PIN para comenzar",
    "lockscreen_footer": "Consultá en recepción por promociones",
    "sales_products_json": json.dumps(PRODUCTS, ensure_ascii=False),
    "sales_categories_json": json.dumps(
        ["Bebidas", "Snacks", "Accesorios", "Servicios", "General"], ensure_ascii=False),
    "sales_history_json": json.dumps(SALES_HISTORY, ensure_ascii=False),
    "sales_ticket_printer_json": json.dumps(
        {"enabled": True, "printer": "HP LaserJet Pro M404", "copies": 1,
         "width_mm": 80, "show_logo": True, "footer": "¡Gracias por su compra!"},
        ensure_ascii=False),
    "sales_kiosk_json": json.dumps(
        {"enabled": True, "layout": "grid", "columns": 4, "show_images": True,
         "card_size": "mediano"}, ensure_ascii=False),
    "station_presets_json": json.dumps(
        [{"minutes": 15, "label": "15 min"}, {"minutes": 30, "label": "30 min"},
         {"minutes": 45, "label": "45 min"}, {"minutes": 60, "label": "60 min"},
         {"minutes": 90, "label": "90 min"}, {"minutes": 120, "label": "120 min"},
         {"minutes": 180, "label": "180 min"}], ensure_ascii=False),
    "chat_messages_json": json.dumps(CHAT, ensure_ascii=False),
    "cafeteria_orders_json": json.dumps(ORDERS, ensure_ascii=False),
    "client_notifications_json": json.dumps(
        [{"id": 1, "title": "Promo del día", "text": "2x1 en horas de gaming",
          "created_at": _ago(120)}], ensure_ascii=False),
    "print_printers": json.dumps(
        [{"name": "HP LaserJet Pro M404", "internal_name": "printer_hplj_m404",
          "type": "Láser monocromática", "active": True, "default": True}], ensure_ascii=False),
    "print_advanced": json.dumps({"duplex_surcharge": 1.0, "high_coverage_threshold": 72},
                                 ensure_ascii=False),
    # impresión completa (defaults reales de shared/print_system.py)
    **_PRINT_DEFAULTS,
    # catálogo de juegos (formato del menú del dueño) y ajustes del menú
    "client_games_json": _load_demo_games(),
    "client_menu_json": _load_demo_menu(),
    # configuración del cliente (la lee la app cliente tal cual)
    "client_runtime_options_json": json.dumps(CLIENT_RUNTIME, ensure_ascii=False),
    "client_start_screen": "dashboard",
    "fallback_rate_per_hour": "0",
    "public_avatar_mode": "random",
    "station_map_json": json.dumps({'style': 'schematic', 'background_url': '', 'width': 1600, 'height': 1000, 'stations': [{'station_id': '1', 'x': 0.18, 'y': 0.25, 'rotation': 0, 'scale': 1, 'zone': ''}, {'station_id': '2', 'x': 0.36, 'y': 0.25, 'rotation': 0, 'scale': 1, 'zone': ''}, {'station_id': '3', 'x': 0.54, 'y': 0.25, 'rotation': 0, 'scale': 1, 'zone': ''}, {'station_id': '4', 'x': 0.76, 'y': 0.25, 'rotation': 0, 'scale': 1, 'zone': ''}, {'station_id': '5', 'x': 0.88, 'y': 0.38, 'rotation': 0, 'scale': 1, 'zone': ''}, {'station_id': '6', 'x': 0.18, 'y': 0.7, 'rotation': 0, 'scale': 1, 'zone': ''}, {'station_id': '7', 'x': 0.38, 'y': 0.7, 'rotation': 0, 'scale': 1, 'zone': ''}, {'station_id': '8', 'x': 0.58, 'y': 0.7, 'rotation': 0, 'scale': 1, 'zone': ''}], 'zones': [{'id': 'z1', 'label': 'GAMER', 'x': 0.08, 'y': 0.12, 'w': 0.45, 'h': 0.28, 'color': '#22c55e', 'openings': []}, {'id': 'z2', 'label': 'VIP', 'x': 0.66, 'y': 0.12, 'w': 0.26, 'h': 0.28, 'color': '#f59e0b', 'openings': []}, {'id': 'z3', 'label': 'DUO', 'x': 0.08, 'y': 0.58, 'w': 0.6, 'h': 0.3, 'color': '#38bdf8', 'openings': []}], 'walls': [{'type': 'rect', 'x1': 0.06, 'y1': 0.08, 'x2': 0.62, 'y2': 0.46, 'width': 2}], 'icons': [{'type': 'table', 'x': 0.32, 'y': 0.55, 'size': 34, 'rotation': 0}, {'type': 'plant', 'x': 0.86, 'y': 0.72, 'size': 34, 'rotation': 0}], 'arrows': []}, ensure_ascii=False),
    "client_bg_type": "none",
    "client_bg_url": "",
    "client_bg_scope": "both",
    "billing_engine": "hourly",
    "fallback_engine": "continuous",
    "fallback_refs_json": json.dumps([{"minutes": 30, "price": 15}, {"minutes": 60, "price": 20}]),
    "fallback_rules_json": json.dumps([{"type": "hasta", "minutes": 30, "amount": 2}, {"type": "hasta", "minutes": 60, "amount": 3.5}]),
    "fallback_after_last": "last_rate",
    "fallback_rate_per_hour": "0",
    "fallback_min_charge": "0",
    "fallback_round_mode": "none",
    "fallback_round_step": "0.25",
    "tolerance_minutes": "0",
    "billing_block_minutes": "0",
    "admin_start_screen": "estaciones",
    "admin_start_view": "cards",
    "cash_register_mode": "server",
    "cash_register_name": "CAJA 1",
    "cash_register_sector": "PISO 1",
    "server_url": "",
    "client_loading_enabled": "false",
    "client_loading_gif_url": "",
    "client_loading_duration_ms": "0",
    "client_loading_message": "Cargando…",
}

_METRICS = {
    "total_revenue": 12480.0,
    "today_revenue": 1866.0,
    "active_sessions": 3,
    "total_sessions_today": 14,
    "total_stations": len(STATIONS),
    "occupied_stations": 3,
    "available_stations": 3,
    "total_clients": len(CLIENTS),
    "active_clients": 5,
    "avg_session_minutes": 68.0,
    "average_ticket": 133.3,
}


def _session_rows() -> list[dict]:
    return [
        {"id": s["session_id"], "station_id": s["id"], "client_id": s["id"],
         "status": "paused" if s["status"] == "paused" else "active",
         "started_at": s["started_at"], "ended_at": None,
         "total_seconds": s["session_elapsed_seconds"],
         "total_cost": s["session_total_cost"], "station_name": s["name"],
         "client_name": s["client_username"], "client_full_name": s["current_user"],
         "tier": "gold", "rate_per_hour": s["rate_per_hour"],
         "elapsed_seconds": s["session_elapsed_seconds"],
         "minutes_limit": 0, "money_limit": 0.0}
        for s in STATIONS if s["session_id"]
    ]


def _history_rows() -> list[dict]:
    rows = []
    for i in range(18):
        start = NOW - timedelta(hours=3 * i + 1, minutes=25)
        secs = 3600 + i * 420
        rows.append({
            "id": 5000 + i, "station_id": (i % len(STATIONS)) + 1,
            "client_id": (i % len(CLIENTS)) + 1,
            "status": "completed" if i % 7 else "cancelled",
            "started_at": _iso(start), "ended_at": _iso(start + timedelta(seconds=secs)),
            "total_seconds": secs, "total_cost": round(secs / 3600 * RATE, 2),
        })
    return rows


def _hourly() -> list[dict]:
    hours = []
    for h in range(24):
        load = {14: 5, 15: 6, 16: 7, 17: 8, 18: 8, 19: 7, 20: 6, 21: 5}.get(h, 0)
        hours.append({"hour": h, "sessions": load,
                      "revenue": round(load * RATE * 0.8, 2)})
    return hours


def _revenue_week() -> list[dict]:
    return [{"date": (NOW.date() - timedelta(days=d)).isoformat(),
             "revenue": round(1200 + 180 * d + (7 - d) * 90, 2),
             "sessions": 9 + d} for d in range(6, -1, -1)]


_EXTRA_CASH_MOVEMENTS: list[dict] = []


def _cash_movements() -> list[dict]:
    base = [
        {"id": 900 + i, "created_at": _ago(15 * i + 5),
         "description": d, "payment_method": m, "amount": a, "operator_name": "Cajero"}
        for i, (d, m, a) in enumerate([
            ("Recarga saldo Luis Ramírez", "cash", 200.0),
            ("Venta cafetería", "cash", 65.0),
            ("Recarga saldo Ana Torres", "card", 100.0),
            ("Venta cafetería", "cash", 25.0),
            ("Retiro para cambio", "cash", -100.0),
            ("Recarga saldo Sofía Vega", "transfer", 500.0),
            ("Venta cafetería", "cash", 45.0),
        ])
    ]
    return list(_EXTRA_CASH_MOVEMENTS) + base


# ─────────────────────────────── dispatch ────────────────────────────────

_ID = re.compile(r"/(\d+)(?:/|$)")


def handle(method: str, path: str, params: dict[str, Any] | None, body: Any) -> tuple[int, Any]:
    """Devuelve (status_code, payload)."""
    method = method.upper()
    params = params or {}
    p = "/" + path.strip("/")
    if p.startswith("/api"):
        p = p[4:]
    p = p or "/"

    # ── lecturas ────────────────────────────────────────────────────────
    if method == "GET":
        if p == "/stations":
            return 200, [_station_pricing_shape(st) for st in STATIONS]
        m = re.fullmatch(r"/stations/(\d+)", p)
        if m:
            st = next((s for s in STATIONS if s["id"] == int(m.group(1))), None)
            return (200, _station_pricing_shape(st)) if st else (404, {"detail": "No encontrada"})
        m = re.fullmatch(r"/stations/(\d+)/logs", p)
        if m:
            sid = int(m.group(1))
            return 200, [
                {"id": i + 1, "station_id": sid, "action": a, "detail": d,
                 "created_at": _ago(15 * i + 3)}
                for i, (a, d) in enumerate([
                    ("start", "Sesión iniciada por Luis Ramírez"),
                    ("session", "60 minutos cargados"),
                    ("pause", "Sesión pausada por el operador"),
                    ("resume", "Sesión reanudada"),
                    ("end", "Sesión cobrada: $180.00"),
                    ("hardware", "CPU 62% · RAM 71%"),
                ])
            ][: 6]
        m = re.fullmatch(r"/stations/(\d+)/hardware-readings", p)
        if m:
            return 200, []
        if p == "/clients":
            active_only = str(params.get("active_only", "true")).lower() != "false"
            return 200, [_client_shape(c) for c in CLIENTS if c["is_active"] or not active_only]
        m = re.fullmatch(r"/clients/(\d+)", p)
        if m:
            c = next((c for c in CLIENTS if c["id"] == int(m.group(1))), None)
            return (200, _client_shape(c)) if c else (404, {"detail": "No encontrado"})
        m = re.fullmatch(r"/clients/(\d+)/history", p)
        if m:
            return 200, {"sessions": _history_rows()[:6], "transactions": _cash_movements()[:4],
                         "total_spent": 5400.0}
        m = re.fullmatch(r"/clients/(\d+)/benefits", p)
        if m:
            return 200, {"tier": "gold", "tier_label": "Oro", "multiplier": 1.25,
                         "promotions": PROMOTIONS, "rewards": [],
                         "next_tier": "platinum", "points_to_next": 1020}
        if p == "/dashboard/metrics":
            return 200, _METRICS
        if p == "/dashboard/active-sessions":
            return 200, _session_rows()
        if p == "/dashboard/session-history":
            return 200, _history_rows()
        if p == "/dashboard/revenue-report":
            return 200, _revenue_week()
        if p == "/dashboard/report/summary":
            return 200, {"revenue": 12480.0, "sessions": 96, "unique_clients": 24,
                         "avg_minutes": 68.0, "top_day": TODAY, "start": params.get("start"),
                         "end": params.get("end")}
        if p == "/dashboard/report/revenue-by-group":
            return 200, [{"group_name": g["name"], "revenue": 4200.0 + i * 900,
                          "sessions": 30 + i * 6} for i, g in enumerate(GROUPS)]
        if p == "/dashboard/report/by-station-type":
            return 200, [{"station_type": t, "revenue": v, "sessions": s} for t, v, s in [
                ("gaming", 6200.0, 42), ("standard", 3900.0, 38), ("vip", 2380.0, 16)]]
        if p == "/dashboard/report/by-client-tier":
            return 200, [{"tier": t, "revenue": v, "sessions": s} for t, v, s in [
                ("gold", 4800.0, 28), ("silver", 3200.0, 24), ("bronze", 2100.0, 20),
                ("vip", 2380.0, 16)]]
        if p == "/dashboard/report/hourly":
            return 200, _hourly()
        if p == "/dashboard/report/station-usage":
            return 200, [{"station_id": s["id"], "station_name": s["name"],
                          "sessions": 6 + s["id"], "hours": round(9.5 + s["id"] * 0.7, 1),
                          "revenue": round(1800 + s["id"] * 210, 2)} for s in STATIONS]
        if p == "/dashboard/report/top-clients":
            return 200, [{"client_id": c["id"], "client_name": c["full_name"],
                          "username": c["username"], "tier": c["tier"],
                          "revenue": round(2400 - i * 320, 2), "sessions": 12 - i}
                         for i, c in enumerate(CLIENTS[:5])]
        if p == "/dashboard/report/transactions":
            return 200, _cash_movements()
        if p == "/dashboard/report/member-sessions":
            return 200, _history_rows()[:8]
        if p == "/dashboard/cash-movements":
            return 200, _cash_movements()
        if p == "/dashboard/cash-summary":
            movs = _cash_movements()
            return 200, {"date": params.get("date") or TODAY,
                         "total_cash": 735.0, "total_card": 100.0,
                         "total": 835.0,
                         "total_sales": 420.0, "total_sessions": 315.0,
                         "total_general": 100.0,
                         "movements": len(movs) or 8,
                         "count": len(movs),
                         "by_method": {"cash": 735.0, "card": 100.0, "transfer": 0.0},
                         "since": _ago(600),
                         "closes": 1, "last_close": _ago(600)}
        if p == "/dashboard/cash-closes":
            return 200, [{"id": 1, "closed_at": _ago(600), "operator_name": "Cajero",
                          "total_cash": 235.0, "total_card": 100.0,
                          "total_transfer": 500.0, "notes": "Cierre turno mañana"},
                         {"id": 2, "closed_at": _ago(1500), "operator_name": "Cajero",
                          "total_cash": 640.0, "total_card": 0.0,
                          "total_transfer": 0.0, "notes": ""}]
        if p == "/dashboard/promotions/active":
            return 200, [x for x in PROMOTIONS if x["active"]]
        if p == "/tariffs/groups":
            return 200, GROUPS
        if p == "/tariffs/rates":
            gid = params.get("group_id")
            return 200, [r for r in RATES if not gid or r["group_id"] == int(gid)]
        if p == "/tariffs/packs":
            return 200, PACKS
        if p == "/tariffs/bonuses":
            return 200, BONUSES
        if p == "/tariffs/tiers":
            return 200, TIERS
        if p == "/tariffs/station-assignments":
            assignments = []
            for s in STATIONS:
                special = next((r for r in RATES if r.get("station_id") == s["id"]), None)
                assignments.append({"station_id": s["id"], "station_name": s["name"],
                                    "group_id": s["group_id"], "group_name": s["group_name"],
                                    "tariff_id": special["id"] if special else None})
            return 200, assignments
        if p == "/promotions":
            return 200, PROMOTIONS
        if p == "/promotions/active":
            return 200, [x for x in PROMOTIONS if x["active"]]
        if p == "/rewards":
            return 200, REWARDS
        if p == "/rewards/active":
            return 200, [{"id": 1, "name": "Hora gratis", "description": "Canjeá 500 puntos",
                          "min_tier": "silver", "points_cost": 500},
                         {"id": 2, "name": "Snack gratis", "description": "Canjeá 200 puntos",
                          "min_tier": "bronze", "points_cost": 200}]
        if p == "/users":
            return 200, [{k: v for k, v in u.items() if k != "permissions"} for u in USERS]
        m = re.fullmatch(r"/users/(\d+)/permissions", p)
        if m:
            u = next((u for u in USERS if u["id"] == int(m.group(1))), None)
            return (200, u["permissions"]) if u else (404, {"detail": "No encontrado"})
        if p == "/config":
            return 200, dict(CONFIG)
        m = re.fullmatch(r"/config/([A-Za-z0-9_]+)", p)
        if m:
            key = m.group(1)
            return (200, {"key": key, "value": CONFIG.get(key)}) if key in CONFIG else (
                404, {"detail": "No encontrado"})
        if p == "/codes":
            return 200, [{"id": i, "code": f"CYBER-{1000 + i}", "status": "available",
                          "batch_id": "lote-1", "value_minutes": 60} for i in range(6)]

    # ── escrituras (demo: los cambios viven en memoria hasta reiniciar) ──
    if method in {"POST", "PUT", "DELETE", "PATCH"}:
        if p == "/dashboard/cash-close":
            return 200, {"id": 99, "total_cash": 735.0, "total_card": 100.0,
                         "total": 835.0, "expected_cash": 735.0,
                         "counted_cash": None, "difference": None,
                         "created_at": _ago(0)}
        if p == "/users/login":
            username = (body or {}).get("username") or "admin"
            user = next((u for u in USERS if u["username"] == username), USERS[0])
            return 200, {**{k: v for k, v in user.items() if k != "permissions"},
                         "permissions": user["permissions"]}
        if p == "/tariffs/simulate":
            payload = dict(body or {})
            station_id = payload.get("station_id")
            station = None
            if station_id is not None:
                try:
                    station = next((st for st in STATIONS if st["id"] == int(station_id)), None)
                except (TypeError, ValueError):
                    station = None
            effective_rate, source = _pick_station_rate(station) if station else (None, "global")
            tariff_id = payload.get("tariff_id")
            if tariff_id is not None:
                try:
                    chosen = next((r for r in RATES if r["id"] == int(tariff_id)), None)
                except (TypeError, ValueError):
                    chosen = None
                if chosen:
                    effective_rate, source = chosen, "selected"
            return 200, _simulate_billing(payload, station, effective_rate, source)
        if p == "/stations/checkin":
            return 404, {"detail": "No disponible en demo"}
        if p == "/stations" and method == "POST":
            data = dict(body or {})
            data["id"] = max([x["id"] for x in STATIONS] or [0]) + 1
            group = next((g for g in GROUPS if g["id"] == data.get("group_id")), None)
            data["status"] = "available"
            data["is_online"] = True
            data["session_id"] = None
            data["current_user"] = None
            data["client_username"] = None
            data["started_at"] = None
            data["session_elapsed_seconds"] = 0
            data["session_total_cost"] = 0.0
            data["total_earned_today"] = 0.0
            data["cpu_usage"] = 0.0
            data["ram_usage"] = 0.0
            data["group_name"] = group["name"] if group else None
            data["group_color"] = group.get("color") if group else None
            data["group_icon"] = group.get("icon") if group else None
            STATIONS.append(data)
            return 201, data
        m = re.fullmatch(r"/stations/(\d+)", p)
        if m and method in {"PUT", "PATCH"}:
            st = next((x for x in STATIONS if x["id"] == int(m.group(1))), None)
            if not st:
                return 404, {"detail": "No encontrada"}
            data = dict(body or {})
            group = next((g for g in GROUPS if g["id"] == data.get("group_id")), None)
            if "group_id" in data:
                data["group_name"] = group["name"] if group else None
                data["group_color"] = group.get("color") if group else None
                data["group_icon"] = group.get("icon") if group else None
            st.update(data)
            return 200, st
        if p == "/tariffs/rates" and method == "POST":
            data = dict(body or {})
            data["id"] = max([x["id"] for x in RATES] or [0]) + 1
            data.setdefault("group_id", None)
            data.setdefault("engine", "hourly")
            data.setdefault("active", True)
            data.setdefault("rate_per_hour", float(data.get("price_per_hour") or 0))
            data.setdefault("minimum_minutes", 0)
            data.setdefault("billing_mode", "hourly")
            data.setdefault("station_id", None)
            RATES.append(data)
            return 201, data
        m = re.fullmatch(r"/tariffs/rates/(\d+)", p)
        if m and method in {"PUT", "PATCH"}:
            rate = next((x for x in RATES if x["id"] == int(m.group(1))), None)
            if not rate:
                return 404, {"detail": "No encontrada"}
            data = dict(body or {})
            old_station = rate.get("station_id")
            rate.update(data)
            if "station_id" in data and data.get("station_id") is None and old_station is not None:
                st = next((x for x in STATIONS if x["id"] == int(old_station)), None)
                if st:
                    group_rate = next((r for r in RATES if r.get("group_id") == st.get("group_id")
                                       and r.get("station_id") is None and r.get("active")), None)
                    st["rate_per_hour"] = (group_rate or {}).get("rate_per_hour", RATE)
            return 200, rate
        if p == "/tariffs/station-assign" and method == "POST":
            data = dict(body or {})
            station_id = data.get("station_id")
            tariff_id = data.get("tariff_id")
            if station_id is None or tariff_id is None:
                return 422, {"detail": "station_id y tariff_id son obligatorios"}
            st = next((x for x in STATIONS if x["id"] == int(station_id)), None)
            rate = next((x for x in RATES if x["id"] == int(tariff_id)), None)
            if not st or not rate:
                return 404, {"detail": "No encontrada"}
            for other in RATES:
                if other.get("station_id") == int(station_id) and other["id"] != int(tariff_id):
                    other["station_id"] = None
            rate["station_id"] = int(station_id)
            st["rate_per_hour"] = rate["rate_per_hour"]
            return 200, {"status": "assigned", "station_id": station_id, "tariff_id": tariff_id}
        m = re.fullmatch(r"/stations/(\d+)/(shutdown|lock|unlock|reboot)", p)
        if m and method == "POST":
            st = next((x for x in STATIONS if x["id"] == int(m.group(1))), None)
            if not st:
                return 404, {"detail": "No encontrada"}
            action = m.group(2)
            if action == "shutdown":
                st["status"] = "offline"
                st["is_online"] = False
            elif action == "lock":
                st["status"] = "locked"
            elif action == "unlock":
                st["status"] = "available"
            elif action == "reboot":
                st["status"] = "available"
            return 200, {"status": st["status"]}
        m = re.fullmatch(r"/stations/sessions/(\d+)/cancel", p)
        if m and method == "POST":
            return 200, {"status": "cancelled", "session_id": int(m.group(1))}
        m = re.fullmatch(r"/stations/(\d+)", p)
        if m and method == "DELETE":
            before = len(STATIONS)
            STATIONS[:] = [x for x in STATIONS if x["id"] != int(m.group(1))]
            return (204, None) if len(STATIONS) < before else (404, {"detail": "No encontrada"})
        if p == "/promotions" and method == "POST":
            data = dict(body or {})
            data["id"] = max([x["id"] for x in PROMOTIONS] or [0]) + 1
            data.setdefault("title", data.get("name") or "Promoción")
            data.setdefault("name", data["title"])
            data.setdefault("discount_percent", float(data.get("value") or 0))
            data.setdefault("bonus_minutes", 0)
            data.setdefault("bonus_balance", 0.0)
            data.setdefault("min_purchase", 0.0)
            data.setdefault("is_active", True)
            data["active"] = bool(data["is_active"])
            PROMOTIONS.append(data)
            return 201, data
        m = re.fullmatch(r"/promotions/(\d+)", p)
        if m and method in {"PUT", "PATCH"}:
            item = next((x for x in PROMOTIONS if x["id"] == int(m.group(1))), None)
            if not item:
                return 404, {"detail": "No encontrado"}
            item.update(body or {})
            item["name"] = item.get("title") or item.get("name") or "Promoción"
            item["active"] = bool(item.get("is_active", item.get("active", True)))
            item["value"] = float(item.get("discount_percent", item.get("value", 0)) or 0)
            return 200, item
        if m and method == "DELETE":
            before = len(PROMOTIONS)
            PROMOTIONS[:] = [x for x in PROMOTIONS if x["id"] != int(m.group(1))]
            return (204, None) if len(PROMOTIONS) < before else (404, {"detail": "No encontrado"})
        if p == "/rewards" and method == "POST":
            data = dict(body or {})
            data["id"] = max([x["id"] for x in REWARDS] or [0]) + 1
            data.setdefault("stock", -1)
            data.setdefault("is_active", True)
            REWARDS.append(data)
            return 201, data
        m = re.fullmatch(r"/rewards/(\d+)", p)
        if m and method in {"PUT", "PATCH"}:
            item = next((x for x in REWARDS if x["id"] == int(m.group(1))), None)
            if not item:
                return 404, {"detail": "No encontrado"}
            item.update(body or {})
            return 200, item
        if m and method == "DELETE":
            before = len(REWARDS)
            REWARDS[:] = [x for x in REWARDS if x["id"] != int(m.group(1))]
            return (204, None) if len(REWARDS) < before else (404, {"detail": "No encontrado"})
        # ── saldo y puntos: se aplican en memoria para que la UI lo muestre ──
        if p == "/clients" and method == "POST":
            data = dict(body or {})
            username = str(data.get("username") or "").strip()
            if not username:
                return 400, {"detail": "El usuario es obligatorio"}
            if any(str(c.get("username", "")).lower() == username.lower() for c in CLIENTS):
                return 400, {"detail": "Username already exists"}
            data["id"] = max([c["id"] for c in CLIENTS] or [0]) + 1
            data["username"] = username
            data.setdefault("full_name", None)
            data.setdefault("email", None)
            data.setdefault("phone", None)
            data.setdefault("tier", "bronze")
            data.setdefault("balance", 0.0)
            data.setdefault("points", 0)
            data.setdefault("total_spent", 0.0)
            data.setdefault("is_active", True)
            data.setdefault("membership_expires_at", None)
            data["has_password"] = bool(data.get("password"))
            data["avatar_path"] = data.get("avatar_path")
            CLIENTS.append(data)
            return 201, _client_shape(data)
        m = re.fullmatch(r"/clients/(\d+)", p)
        if m and method in {"PUT", "PATCH"}:
            client = next((c for c in CLIENTS if c["id"] == int(m.group(1))), None)
            if not client:
                return 404, {"detail": "No encontrado"}
            data = dict(body or {})
            if data.get("password"):
                client["has_password"] = True
            if data.get("pin") is not None:
                client["pin"] = data.get("pin")
            for key, value in data.items():
                if key in {"password", "pin"}:
                    continue
                client[key] = value
            return 200, _client_shape(client)
        m = re.fullmatch(r"/clients/(\d+)/avatar", p)
        if m and method == "POST":
            client = next((c for c in CLIENTS if c["id"] == int(m.group(1))), None)
            if not client:
                return 404, {"detail": "No encontrado"}
            path = f"/static/avatars/client-{client['id']}.png"
            client["avatar_path"] = path
            return 200, {"avatar_path": path, "url": path}
        m = re.fullmatch(r"/clients/(\d+)/add-balance", p)
        if m:
            c = next((c for c in CLIENTS if c["id"] == int(m.group(1))), None)
            if not c:
                return 404, {"detail": "Cliente no encontrado"}
            try:
                amount = float(params.get("amount") or 0)
            except (TypeError, ValueError):
                return 400, {"detail": "Monto inválido"}
            if c["balance"] + amount < 0:
                return 400, {"detail": "Saldo insuficiente"}
            c["balance"] = round(c["balance"] + amount, 2)
            return 200, {"ok": True, "balance": c["balance"], "amount": amount,
                         "method": params.get("method") or "cash", "demo": True}
        m = re.fullmatch(r"/clients/(\d+)/(add-points|redeem-points|spend-points)", p)
        if m:
            c = next((c for c in CLIENTS if c["id"] == int(m.group(1))), None)
            if not c:
                return 404, {"detail": "Cliente no encontrado"}
            try:
                pts = int(params.get("points") or 0)
            except (TypeError, ValueError):
                return 400, {"detail": "Puntos inválidos"}
            delta = pts if m.group(2) == "add-points" else -abs(pts)
            if c["points"] + delta < 0:
                return 400, {"detail": "Puntos insuficientes"}
            c["points"] = int(c["points"] + delta)
            return 200, {"ok": True, "points": c["points"], "delta": delta, "demo": True}
        # config/bulk: se aplica en memoria para que el POS y las pantallas
        # de configuración tengan continuidad durante la demo.
        if p in ("/config/bulk",):
            items = (body or {}).get("items") or {}
            for key, value in items.items():
                CONFIG[str(key)] = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
            return 200, {"ok": True, "updated": len(items), "demo": True}
        m = re.fullmatch(r"/config/([A-Za-z0-9_]+)", p)
        if m and method in ("PUT", "POST"):
            key = m.group(1)
            value = (body or {}).get("value")
            CONFIG[key] = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
            return 200, {"ok": True, "key": key, "value": CONFIG[key], "demo": True}
        if p == "/dashboard/cash-movement" and method == "POST":
            data = dict(body or {})
            amount = float(data.get("amount") or 0)
            movement = {
                "id": 900 + len(_cash_movements()) + 1,
                "created_at": _ago(0),
                "description": str(data.get("description") or "Venta cafetería"),
                "payment_method": str(data.get("payment_method") or "cash"),
                "amount": round(amount, 2),
                "operator_name": "Admin",
            }
            _EXTRA_CASH_MOVEMENTS.insert(0, movement)
            return 201, movement
        # el resto: ok genérico (la UI refresca y ve los mismos datos)
        return 200, {"ok": True, "detail": "Modo demo: cambio no persistido"}

    return 404, {"detail": f"Endpoint no disponible en demo: {method} {p}"}


# ─────────────────────────── eventos WS de demo ──────────────────────────

_EVENT_TYPES = ["station_updated", "session_updated", "chat_message", "cafeteria_order"]


def next_ws_event(counter: int) -> dict[str, Any]:
    """Eventos periódicos para que la UI del demo se sienta viva."""
    kind = _EVENT_TYPES[counter % len(_EVENT_TYPES)]
    return {"type": kind, "demo": True, "ts": _iso(NOW)}
