import json
from copy import deepcopy


DEFAULT_PRINT_GENERAL = {
    "enabled": True,
    "analyze_color_intensity": True,
    "count_grayscale_as_color": False,
    "skip_blank_pages": True,
    "analysis_precision": "Alta",
    "rounding_mode": "0.50",
    "minimum_charge": 2.0,
    "operator_approval": True,
}

DEFAULT_PRINT_ADVANCED = {
    "min_color_percent": 18,
    "high_coverage_threshold": 72,
    "high_coverage_surcharge": 2.5,
    "duplex_surcharge": 1.0,
    "special_paper_surcharge": 3.0,
    "exclude_blank_pages": True,
    "sheet_rules": [
        {"size": "A4", "paper_type": "Bond 75g", "multiplier": 1.0},
        {"size": "Carta", "paper_type": "Bond 75g", "multiplier": 1.0},
        {"size": "Oficio", "paper_type": "Bond 90g", "multiplier": 1.35},
        {"size": "A3", "paper_type": "Couché", "multiplier": 1.8},
    ],
}

DEFAULT_PRINT_PRINTERS = [
    {
        "name": "HP LaserJet Pro M404",
        "internal_name": "printer_hplj_m404",
        "type": "Láser monocromática",
        "active": True,
        "default": True,
    },
    {
        "name": "Epson EcoTank L6270",
        "internal_name": "printer_eps_l6270",
        "type": "Inyección color",
        "active": True,
        "default": False,
    },
    {
        "name": "Brother HL-L8360CDW",
        "internal_name": "printer_brother_color",
        "type": "Láser color",
        "active": False,
        "default": False,
    },
]

DEFAULT_PRINT_TARIFFS = {
    "printer_hplj_m404": {
        "black": [
            {
                "name": "B/N Baja cobertura",
                "max_percent": 20,
                "price": 2.5,
                "paper_type": "Bond 75g",
                "size": "A4",
                "active": True,
            },
            {
                "name": "B/N Media cobertura",
                "max_percent": 55,
                "price": 3.5,
                "paper_type": "Bond 75g",
                "size": "Carta",
                "active": True,
            },
            {
                "name": "B/N Alta cobertura",
                "max_percent": 100,
                "price": 5.0,
                "paper_type": "Bond 90g",
                "size": "Oficio",
                "active": True,
            },
        ],
        "color": [
            {
                "name": "Color soporte",
                "max_percent": 30,
                "price": 5.5,
                "paper_type": "Bond 75g",
                "size": "A4",
                "active": True,
            },
            {
                "name": "Color foto ligera",
                "max_percent": 65,
                "price": 7.0,
                "paper_type": "Bond 90g",
                "size": "Carta",
                "active": True,
            },
            {
                "name": "Color cobertura alta",
                "max_percent": 100,
                "price": 9.5,
                "paper_type": "Couché",
                "size": "A4",
                "active": True,
            },
        ],
    },
    "printer_eps_l6270": {
        "black": [
            {
                "name": "Eco B/N",
                "max_percent": 40,
                "price": 2.0,
                "paper_type": "Bond 75g",
                "size": "Carta",
                "active": True,
            },
            {
                "name": "B/N precisión",
                "max_percent": 100,
                "price": 3.2,
                "paper_type": "Bond 90g",
                "size": "Oficio",
                "active": True,
            },
        ],
        "color": [
            {
                "name": "Color estándar",
                "max_percent": 45,
                "price": 4.8,
                "paper_type": "Bond 75g",
                "size": "A4",
                "active": True,
            },
            {
                "name": "Color intenso",
                "max_percent": 100,
                "price": 6.8,
                "paper_type": "Fotográfico",
                "size": "A4",
                "active": True,
            },
        ],
    },
}

DEFAULT_PRINT_HISTORY = [
    {
        "user": "gamer01",
        "pc": "PC-03",
        "document": "reglamento_torneo.pdf",
        "printer": "HP LaserJet Pro M404",
        "pages": 4,
        "cost": 14.0,
        "date": "2026-03-20 19:42",
        "operator": "Caja 1",
        "status": "Aprobada",
    },
    {
        "user": "lucia",
        "pc": "PC-08",
        "document": "tarea_historia.docx",
        "printer": "Epson EcoTank L6270",
        "pages": 7,
        "cost": 31.6,
        "date": "2026-03-20 18:15",
        "operator": "Admin",
        "status": "Impresa",
    },
    {
        "user": "invitado",
        "pc": "PC-01",
        "document": "curriculum.pdf",
        "printer": "HP LaserJet Pro M404",
        "pages": 2,
        "cost": 7.0,
        "date": "2026-03-20 16:58",
        "operator": "Caja 2",
        "status": "Pendiente",
    },
]

DEFAULT_SAMPLE_JOB = {
    "document_name": "presentacion_cliente.pdf",
    "document_type": "PDF",
    "paper_size": "A4",
    "paper_type": "Bond 75g",
    "page_count": 6,
    "duplex": False,
    "special_paper": False,
    "pages": [
        {"page": 1, "black": 22, "color": 0, "white": 78},
        {"page": 2, "black": 15, "color": 38, "white": 47},
        {"page": 3, "black": 48, "color": 0, "white": 52},
        {"page": 4, "black": 10, "color": 62, "white": 28},
        {"page": 5, "black": 0, "color": 0, "white": 100},
        {"page": 6, "black": 36, "color": 18, "white": 46},
    ],
}


def clone_defaults():
    return {
        "general": deepcopy(DEFAULT_PRINT_GENERAL),
        "advanced": deepcopy(DEFAULT_PRINT_ADVANCED),
        "printers": deepcopy(DEFAULT_PRINT_PRINTERS),
        "tariffs": deepcopy(DEFAULT_PRINT_TARIFFS),
        "history": deepcopy(DEFAULT_PRINT_HISTORY),
    }


def _parse_json(raw, default):
    if not raw:
        return deepcopy(default)
    try:
        return json.loads(raw)
    except Exception:
        return deepcopy(default)


def serialize_print_config(data):
    return {
        "print_general": json.dumps(data["general"], ensure_ascii=False),
        "print_advanced": json.dumps(data["advanced"], ensure_ascii=False),
        "print_printers": json.dumps(data["printers"], ensure_ascii=False),
        "print_tariffs": json.dumps(data["tariffs"], ensure_ascii=False),
        "print_history": json.dumps(data["history"], ensure_ascii=False),
    }


def load_print_config(config_map):
    defaults = clone_defaults()
    return {
        "general": _parse_json(config_map.get("print_general"), defaults["general"]),
        "advanced": _parse_json(
            config_map.get("print_advanced"), defaults["advanced"]
        ),
        "printers": _parse_json(config_map.get("print_printers"), defaults["printers"]),
        "tariffs": _parse_json(config_map.get("print_tariffs"), defaults["tariffs"]),
        "history": _parse_json(config_map.get("print_history"), defaults["history"]),
    }


def get_default_printer(printers):
    for printer in printers:
        if printer.get("default"):
            return printer
    return printers[0] if printers else None


def get_printer_key(printer):
    return printer.get("internal_name") or printer.get("name", "").lower().replace(" ", "_")


def select_tariff(printer_tariffs, mode, coverage):
    rules = printer_tariffs.get(mode, [])
    active_rules = [rule for rule in rules if rule.get("active", True)]
    active_rules.sort(key=lambda item: float(item.get("max_percent", 100)))
    for rule in active_rules:
        if coverage <= float(rule.get("max_percent", 100)):
            return rule
    return active_rules[-1] if active_rules else None


def analyze_page(page_data, mode_override, general, advanced):
    color_percent = float(page_data.get("color", 0))
    black_percent = float(page_data.get("black", 0))
    white_percent = float(page_data.get("white", 0))

    if general.get("skip_blank_pages") and white_percent >= 99:
        return {
            "mode": "blank",
            "coverage": 0,
            "skip": True,
        }

    if mode_override == "Forzar negro":
        return {"mode": "black", "coverage": black_percent, "skip": False}

    if mode_override == "Forzar color":
        return {
            "mode": "color",
            "coverage": max(color_percent, black_percent),
            "skip": False,
        }

    threshold = float(advanced.get("min_color_percent", 18))
    grayscale_as_color = general.get("count_grayscale_as_color", False)
    detected_as_color = color_percent >= threshold or (
        grayscale_as_color and black_percent >= threshold and color_percent > 0
    )
    if detected_as_color:
        return {
            "mode": "color",
            "coverage": max(color_percent, black_percent),
            "skip": False,
        }
    return {"mode": "black", "coverage": black_percent, "skip": False}


def calculate_job(printer_key, config_data, job_data, page_mode="Automático", page_filter=None):
    general = config_data["general"]
    advanced = config_data["advanced"]
    tariffs = config_data["tariffs"].get(printer_key, {"black": [], "color": []})
    pages = []
    total = 0.0
    selected_pages = set(page_filter or [])

    for raw_page in job_data.get("pages", []):
        page_number = int(raw_page.get("page", 0))
        if selected_pages and page_number not in selected_pages:
            continue

        analysis = analyze_page(raw_page, page_mode, general, advanced)
        if analysis["skip"]:
            pages.append(
                {
                    "page": page_number,
                    "mode": "Omitida",
                    "coverage": 0,
                    "price": 0.0,
                    "rule": "Página en blanco",
                    "black": raw_page.get("black", 0),
                    "color": raw_page.get("color", 0),
                    "white": raw_page.get("white", 0),
                }
            )
            continue

        rule = select_tariff(tariffs, analysis["mode"], analysis["coverage"])
        price = float(rule.get("price", 0.0)) if rule else 0.0

        if analysis["coverage"] >= float(advanced.get("high_coverage_threshold", 72)):
            price += float(advanced.get("high_coverage_surcharge", 0))
        if job_data.get("duplex"):
            price += float(advanced.get("duplex_surcharge", 0))
        if job_data.get("special_paper"):
            price += float(advanced.get("special_paper_surcharge", 0))

        total += price
        pages.append(
            {
                "page": page_number,
                "mode": "Color" if analysis["mode"] == "color" else "Negro",
                "coverage": round(float(analysis["coverage"]), 1),
                "price": round(price, 2),
                "rule": rule.get("name", "Sin tarifa") if rule else "Sin tarifa",
                "black": raw_page.get("black", 0),
                "color": raw_page.get("color", 0),
                "white": raw_page.get("white", 0),
            }
        )

    total = max(total, float(general.get("minimum_charge", 0)))
    return {
        "pages": pages,
        "total": round(total, 2),
        "page_count": len(pages),
    }
