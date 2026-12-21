"""Lectura y escritura de Excel (.xlsx) para el catálogo de ventas.

Corre en el host (Python, con openpyxl), no en el navegador: así se soportan
archivos reales de Excel sin librerías en el frontend.

Dos operaciones:
  * parse_workbook(...)  -> detecta encabezados, mapea columnas y devuelve filas
  * build_workbook(...)  -> genera un .xlsx con el mismo formato que usa el
                            archivo de origen (Código, Producto, P. Costo, ...)

La detección de columnas es **automática** por nombre de encabezado y, si no
coincide, por el contenido de la columna (EAN, precios con $, etc.).
"""

from __future__ import annotations

import base64
import io
import logging
import re
import unicodedata
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

MAX_ROWS = 50_000            # tope de seguridad
SAMPLE_ROWS = 12             # filas de vista previa que devuelve el parse

# campos destino del producto (los mismos del catálogo del admin)
TARGET_FIELDS = [
    ("barcode", "Código de barras"),
    ("description", "Descripción"),
    ("sale_price", "Precio venta"),
    ("cost", "Precio costo"),
    ("wholesale_price", "Precio mayoreo"),
    ("category", "Categoría / Departamento"),
    ("stock", "Existencia"),
    ("minimum", "Inventario mínimo"),
    ("maximum", "Inventario máximo"),
    ("sale_mode", "Tipo de venta"),
    ("points_cost", "Puntos"),
    ("wait_minutes", "Tiempo de preparación"),
]

# alias de encabezados (se comparan normalizados: sin acentos, minúsculas, sin puntos)
_ALIASES: dict[str, tuple[str, ...]] = {
    "barcode": ("codigo", "codigo de barras", "codigo de barra", "barcode", "sku",
                "clave", "code", "ean", "upc", "cod"),
    "description": ("producto", "descripcion", "nombre", "articulo", "name",
                    "descripcion del producto", "concepto"),
    "sale_price": ("p venta", "precio venta", "precio de venta", "venta", "precio",
                   "precio publico", "pvp", "publico", "sale price"),
    "cost": ("p costo", "precio costo", "precio de costo", "costo", "cost", "compra",
             "precio compra"),
    "wholesale_price": ("p mayoreo", "precio mayoreo", "mayoreo", "precio de mayoreo",
                        "wholesale", "mayor"),
    "category": ("departamento", "categoria", "rubro", "familia", "seccion",
                 "linea", "department", "category", "depto"),
    "stock": ("existencia", "existencias", "stock", "cantidad", "inventario",
              "unidades", "qty", "cant"),
    "minimum": ("inv minimo", "inventario minimo", "minimo", "min", "stock minimo",
                "punto de reorden"),
    "maximum": ("inv maximo", "inventario maximo", "maximo", "max", "stock maximo"),
    "sale_mode": ("tipo de venta", "tipo venta", "modo de venta", "unidad de venta",
                  "presentacion", "sale mode"),
    "points_cost": ("puntos", "pts", "puntos costo", "points"),
    "wait_minutes": ("preparacion", "tiempo de preparacion", "espera",
                     "tiempo de espera", "wait"),
}

# columnas del archivo de origen (para exportar igual que abarro.xlsx)
EXPORT_HEADERS = [
    "Código", "Producto", "P. Costo", "P. Venta", "P. Mayoreo",
    "Departamento", "Existencia", "Inv. Mínimo", "Inv. Máximo", "Tipo de Venta",
]

_SALE_MODE_TO_QT = {
    "unidad": "Por unidad/pza",
    "pza": "Por unidad/pza",
    "pieza": "Por unidad/pza",
    "por unidad": "Por unidad/pza",
    "granel": "A granel",
    "a granel": "A granel",
    "kilo": "A granel",
    "kg": "A granel",
    "peso": "A granel",
    "paquete": "Como paquete (kit)",
    "kit": "Como paquete (kit)",
    "como paquete": "Como paquete (kit)",
}
_QT_TO_SALE_MODE = {
    "Por unidad/pza": "UNIDAD",
    "A granel": "GRANEL",
    "Como paquete (kit)": "PAQUETE",
}


# ────────────────────────────── utilidades ──────────────────────────────

def _norm(text: Any) -> str:
    """Normaliza un encabezado: sin acentos, minúsculas, sin puntuación."""
    s = unicodedata.normalize("NFKD", str(text or ""))
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = s.lower().replace(".", " ").replace("_", " ").replace("-", " ")
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _to_number(value: Any) -> float | None:
    """Convierte '$1,234.50', '1.234,50', '-' o '' en número."""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip()
    if text in ("", "-", "—", "N/A", "n/a", "NA"):
        return None
    text = text.replace("$", "").replace(" ", "").replace("%", "")
    # formato europeo 1.234,50 -> 1234.50
    if "," in text and "." in text and text.rfind(",") > text.rfind("."):
        text = text.replace(".", "").replace(",", ".")
    else:
        text = text.replace(",", "")
    try:
        return float(text)
    except ValueError:
        return None


def _to_int(value: Any) -> int | None:
    n = _to_number(value)
    return int(round(n)) if n is not None else None


def _guess_by_content(samples: list[str]) -> str | None:
    """Si el encabezado no coincide, adivina el campo por el contenido."""
    values = [s for s in samples if str(s or "").strip() not in ("", "-")]
    if not values:
        return None
    numeric = [v for v in values if _to_number(v) is not None]
    money = [v for v in values if "$" in str(v)]
    digits = [v for v in values if re.fullmatch(r"\s*\d{6,14}\s*", str(v))]
    if len(money) >= max(1, len(values) * 0.6):
        return "money"                       # se decide por orden después
    if len(digits) >= max(1, len(values) * 0.6):
        return "barcode"
    if len(numeric) >= max(1, len(values) * 0.8):
        return "number"
    cleaned = [str(v).strip() for v in values]
    if len(set(cleaned)) == len(cleaned) and len(cleaned) >= 3:
        return "text"
    return None


def detect_mapping(headers: list[str], rows: list[list[Any]]) -> tuple[dict[int, str | None], list[str]]:
    """Devuelve {índice_columna: campo_destino} y avisos."""
    mapping: dict[int, str | None] = {}
    used: set[str] = set()
    warnings: list[str] = []

    for idx, header in enumerate(headers):
        key = _norm(header)
        target: str | None = None
        if key:
            for field, aliases in _ALIASES.items():
                if field in used:
                    continue
                if key in aliases or any(key.startswith(a + " ") or key == a for a in aliases):
                    target = field
                    break
        mapping[idx] = target
        if target:
            used.add(target)

    # segunda pasada por contenido para columnas sin encabezado reconocido
    columns = len(headers)
    for idx in range(columns):
        if mapping[idx]:
            continue
        samples = [r[idx] if idx < len(r) else "" for r in rows[:40]]
        guess = _guess_by_content(samples)
        if guess == "barcode" and "barcode" not in used:
            mapping[idx] = "barcode"
            used.add("barcode")
        elif guess == "money":
            for field in ("sale_price", "cost", "wholesale_price"):
                if field not in used:
                    mapping[idx] = field
                    used.add(field)
                    break

    if "description" not in used:
        warnings.append("No se detectó la columna de descripción/producto: elegila a mano.")
    if "sale_price" not in used:
        warnings.append("No se detectó el precio de venta: elegilo a mano.")
    return mapping, warnings


def _read_workbook(source: bytes | None, path: str | None):
    try:
        import openpyxl  # type: ignore
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError("Falta openpyxl en el host (pip install openpyxl)") from exc

    if path:
        p = Path(path)
        if not p.is_file():
            raise FileNotFoundError(f"No existe el archivo: {path}")
        if p.suffix.lower() not in (".xlsx", ".xlsm"):
            raise ValueError("Solo se soportan .xlsx / .xlsm (guardá el .xls como .xlsx)")
        return openpyxl.load_workbook(str(p), read_only=True, data_only=True)

    if not source:
        raise ValueError("No se recibió el archivo")
    return openpyxl.load_workbook(io.BytesIO(source), read_only=True, data_only=True)


def parse_workbook(*, data_b64: str | None = None, path: str | None = None,
                   sheet: str | None = None) -> dict[str, Any]:
    """Lee un .xlsx y devuelve encabezados, filas, mapeo detectado y avisos."""
    source = base64.b64decode(data_b64) if data_b64 else None
    wb = _read_workbook(source, path)
    try:
        names = list(wb.sheetnames)
        ws = wb[sheet] if sheet and sheet in names else wb[names[0]]
        raw: list[list[Any]] = []
        for i, row in enumerate(ws.iter_rows(values_only=True)):
            if i >= MAX_ROWS:
                break
            if row is None:
                continue
            if all(c is None or str(c).strip() == "" for c in row):
                continue                      # filas vacías
            raw.append(list(row))
        headers = [("" if c is None else str(c).strip()) for c in (raw[0] if raw else [])]
        while headers and headers[-1] == "":
            headers.pop()
        body = raw[1:] if raw else []
        body = [r[: len(headers)] + [None] * max(0, len(headers) - len(r)) for r in body]

        mapping, warnings = detect_mapping(headers, body)
        departments: set[str] = set()
        cat_idx = next((i for i, f in mapping.items() if f == "category"), None)
        if cat_idx is not None:
            for r in body:
                v = r[cat_idx] if cat_idx < len(r) else None
                if v is not None and str(v).strip():
                    departments.add(str(v).strip())

        def _cell(v: Any) -> Any:
            if v is None:
                return ""
            if isinstance(v, (int, float)):
                return v
            return str(v)

        return {
            "ok": True,
            "sheets": names,
            "sheet": ws.title,
            "headers": headers,
            "rows": [[_cell(c) for c in r] for r in body],
            "total_rows": len(body),
            "preview": [[_cell(c) for c in r] for r in body[:SAMPLE_ROWS]],
            "mapping": {str(k): v for k, v in mapping.items()},
            "fields": [{"key": k, "label": lbl} for k, lbl in TARGET_FIELDS],
            "departments": sorted(departments),
            "warnings": warnings,
        }
    finally:
        try:
            wb.close()
        except Exception:  # noqa: BLE001
            pass


# ─────────────────────────────── escritura ──────────────────────────────

def _sale_mode_label(value: Any) -> str:
    key = _norm(value)
    if not key:
        return "UNIDAD"
    if key in _SALE_MODE_TO_QT:
        return _QT_TO_SALE_MODE.get(_SALE_MODE_TO_QT[key], "UNIDAD")
    for word, qt in _SALE_MODE_TO_QT.items():
        if word in key:
            return _QT_TO_SALE_MODE.get(qt, "UNIDAD")
    return str(value).strip().upper()[:20] or "UNIDAD"


def build_workbook(products: list[dict[str, Any]], *, sheet_name: str = "Sheet1") -> dict[str, Any]:
    """Genera un .xlsx con el MISMO formato del archivo de origen."""
    try:
        import openpyxl  # type: ignore
        from openpyxl.styles import Font
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError("Falta openpyxl en el host (pip install openpyxl)") from exc

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = sheet_name or "Sheet1"
    ws.append(EXPORT_HEADERS)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    ws.freeze_panes = "A2"

    for p in products or []:
        if not isinstance(p, dict):
            continue
        ws.append([
            p.get("barcode") or p.get("codigo") or "",
            p.get("description") or p.get("name") or "",
            float(_to_number(p.get("cost")) or 0.0),
            float(_to_number(p.get("sale_price")) or _to_number(p.get("price")) or 0.0),
            float(_to_number(p.get("wholesale_price")) or 0.0),
            p.get("category") or "General",
            _to_number(p.get("stock")) if p.get("stock") not in (None, "") else "-",
            _to_number(p.get("minimum")) if p.get("minimum") not in (None, "") else "-",
            _to_number(p.get("maximum")) if p.get("maximum") not in (None, "") else "-",
            _sale_mode_label(p.get("sale_mode")),
        ])

    for letter, width in zip("ABCDEFGHIJ", (16, 42, 11, 11, 11, 22, 11, 12, 12, 14)):
        ws.column_dimensions[letter].width = width

    buf = io.BytesIO()
    wb.save(buf)
    data = buf.getvalue()
    return {
        "ok": True,
        "filename": "catalogo_ventas.xlsx",
        "data_b64": base64.b64encode(data).decode("ascii"),
        "rows": max(0, len(products or [])),
        "mime": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }
