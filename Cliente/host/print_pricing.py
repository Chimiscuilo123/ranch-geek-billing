"""Cotización de impresión usando la calculadora real del sistema.

La fórmula NO se reimplementa: se importa `_print_system.py` (copia de
`shared/print_system.py`) y se usan sus funciones `load_print_config`,
`analyze_page` y `select_tariff`. Sobre esa base se agregan las reglas que
`calculate_job` no aplicaba: multiplicador por hoja (`sheet_rules`), recargo de
alta cobertura, doble cara, papel especial, cargos mínimos y redondeo
configurable. Todo con `decimal.Decimal` para no arrastrar errores de centavos.

Decisiones documentadas:
- `rounding_mode` se interpreta como **paso** ("0.50" = $0.50) y se redondea
  **hacia arriba** al múltiplo (nunca se cobra menos que la tarifa calculada).
- `copies` multiplica el precio unitario de cada página.
- El cargo mínimo se aplica al total del trabajo (como en `calculate_job`), no
  por página.
- Las páginas en blanco (white >= 99) se omiten si `general.skip_blank_pages`.
- En una impresora monocromática toda página se cotiza como "Forzar negro"
  (misma lógica que el sistema actual), con aviso explícito.
"""

from __future__ import annotations

import logging
import re
import unicodedata
from decimal import Decimal, InvalidOperation, ROUND_CEILING
from typing import Any

try:  # dentro del paquete host
    from . import _print_system as ps
except ImportError:  # ejecutado como script suelto
    import _print_system as ps  # type: ignore[no-redef]

__all__ = [
    "quote",
    "resolve_printer",
    "find_configured_printer",
    "parse_pages_range",
    "normalize_mode",
    "ensure_config",
    "MODE_LABELS",
]

_LOG = logging.getLogger("host.print_pricing")

MODE_LABELS: dict[str, str] = {
    "auto": "Automático",
    "color": "Forzar color",
    "bw": "Forzar negro",
}

_MODE_ALIASES: dict[str, str] = {
    "auto": "auto",
    "automatico": "auto",
    "automático": "auto",
    "automatic": "auto",
    "color": "color",
    "colour": "color",
    "colorido": "color",
    "forzar color": "color",
    "bw": "bw",
    "b/n": "bw",
    "bn": "bw",
    "negro": "bw",
    "mono": "bw",
    "monocromatico": "bw",
    "monocromático": "bw",
    "forzar negro": "bw",
    "grayscale": "bw",
    "grises": "bw",
}

# Nombres de papel normalizados (Windows en español usa Carta/Oficio/A4/A3).
_PAPER_ALIASES: dict[str, str] = {
    "carta": "carta",
    "letter": "carta",
    "oficio": "oficio",
    "legal": "oficio",
    "a4": "a4",
    "a3": "a3",
    "tabloide": "tabloide",
    "tabloid": "tabloide",
    "ejecutivo": "ejecutivo",
    "executive": "ejecutivo",
}

_MAX_RANGE_PAGES = 10000


def _fold(text: Any) -> str:
    """Minúsculas y sin acentos, para comparar nombres."""
    value = str(text or "").strip().casefold()
    normalized = unicodedata.normalize("NFKD", value)
    return "".join(char for char in normalized if not unicodedata.combining(char))


def _slug(text: str) -> str:
    """Identificador estable para impresoras sin configuración."""
    return re.sub(r"[^a-z0-9]+", "_", _fold(text)).strip("_") or "default"


def _as_decimal(value: Any, default: float = 0.0) -> Decimal:
    """Convierte a Decimal tolerando strings/None."""
    try:
        return Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        return Decimal(str(default))


def ensure_config(config: Any) -> dict[str, Any]:
    """Normaliza la config del servidor al formato de `print_system`.

    Acepta tanto el mapa crudo de `/api/config/` (con strings JSON en
    `print_general`, `print_advanced`, etc.) como un dict ya cargado.
    """
    if isinstance(config, dict) and all(
        key in config for key in ("general", "advanced", "printers", "tariffs")
    ):
        return config
    if isinstance(config, dict):
        return ps.load_print_config(config)
    return ps.load_print_config({})


def normalize_mode(mode: Any) -> str:
    """Devuelve 'auto' | 'color' | 'bw' (por defecto 'auto')."""
    return _MODE_ALIASES.get(_fold(mode), "auto")


def parse_pages_range(raw: Any, total_pages: int) -> tuple[list[int], list[str]]:
    """Interpreta un rango de páginas tipo "1-3,5".

    Args:
        raw: None/""/"all" = todas; str con comas y guiones; lista de enteros,
            strings o pares [inicio, fin].
        total_pages: cantidad de páginas del documento.

    Returns:
        (lista ordenada de páginas válidas, avisos). Si nada es válido, todas.
    """
    total = max(0, int(total_pages))
    warnings: list[str] = []
    all_pages = list(range(1, total + 1))
    if raw is None:
        return all_pages, warnings
    if isinstance(raw, str) and _fold(raw) in {"", "all", "todas", "todos", "*", "todo"}:
        return all_pages, warnings
    if isinstance(raw, bool):
        return all_pages, warnings

    tokens: list[str] = []
    if isinstance(raw, int):
        tokens = [str(raw)]
    elif isinstance(raw, str):
        tokens = [part for part in re.split(r"[,;\s]+", raw.strip()) if part]
    elif isinstance(raw, (list, tuple)):
        for item in raw:
            if isinstance(item, (list, tuple)) and len(item) == 2:
                try:
                    start, end = int(item[0]), int(item[1])
                except (TypeError, ValueError):
                    warnings.append(f"Rango de páginas inválido: {item!r}")
                    continue
                tokens.append(f"{start}-{end}")
            elif isinstance(item, dict):
                value = item.get("start", item.get("from"))
                other = item.get("end", item.get("to"))
                if value is not None and other is not None:
                    tokens.append(f"{value}-{other}")
                else:
                    warnings.append(f"Rango de páginas inválido: {item!r}")
            elif isinstance(item, int):
                tokens.append(str(item))
            elif isinstance(item, str):
                tokens.extend(part for part in re.split(r"[,;\s]+", item.strip()) if part)
            else:
                warnings.append(f"Rango de páginas inválido: {item!r}")
    else:
        warnings.append("Rango de páginas no reconocido; se imprimen todas.")
        return all_pages, warnings

    selected: set[int] = set()
    for token in tokens:
        match = re.fullmatch(r"(\d+)\s*-\s*(\d+)", token)
        if match:
            first, last = int(match.group(1)), int(match.group(2))
            if first > last:
                first, last = last, first
            first = max(1, first)
            last = min(total, last)
            if last - first + 1 > _MAX_RANGE_PAGES:
                warnings.append(f"Rango demasiado grande ({token}); se recortó a {_MAX_RANGE_PAGES} páginas.")
                last = first + _MAX_RANGE_PAGES - 1
            selected.update(range(first, last + 1))
            continue
        if token.isdigit():
            number = int(token)
            if 1 <= number <= total:
                selected.add(number)
            else:
                warnings.append(f"La página {number} no existe en el documento.")
            continue
        warnings.append(f"Rango de páginas inválido: {token!r}")

    if not selected:
        warnings.append("No quedaron páginas válidas en el rango; se imprimen todas.")
        return all_pages, warnings
    return sorted(selected), warnings


def _color_capable(printer_type: Any) -> bool:
    """True salvo que la config declare la impresora como monocromática."""
    text = _fold(printer_type)
    return not any(marker in text for marker in ("monocrom", "solo negro", "blanco y negro", "b/n"))


def _match_configured(target: str, printers: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Busca la entrada de config que corresponde al nombre de impresora."""
    folded = _fold(target)
    if not folded:
        return None
    for entry in printers:
        if _fold(entry.get("internal_name")) == folded:
            return entry
    for entry in printers:
        if _fold(entry.get("name")) == folded:
            return entry
    slug = _slug(target)
    for entry in printers:
        if _slug(ps.get_printer_key(entry)) == slug or _slug(entry.get("name", "")) == slug:
            return entry
    for entry in printers:
        name = _fold(entry.get("name"))
        if name and (name in folded or folded in name):
            return entry
    return None


def find_configured_printer(
    target: Any, printers: list[dict[str, Any]]
) -> dict[str, Any] | None:
    """Entrada de `print_printers` que corresponde a un nombre de impresora."""
    if not isinstance(printers, list):
        return None
    return _match_configured(str(target or ""), printers)


def resolve_printer(printer: Any, config_data: dict[str, Any]) -> dict[str, Any]:
    """Resuelve nombre de impresora, tarifa y capacidad de color.

    Si la impresora pedida no está en la configuración de tarifas se usa la
    predeterminada y se marca `tariff_fallback=True` (con aviso) para que la UI
    pueda mostrarlo; así una PC recién instalada puede cotizar igual.
    """
    printers: list[dict[str, Any]] = list(config_data.get("printers") or [])
    tariffs: dict[str, Any] = dict(config_data.get("tariffs") or {})
    requested = str(printer or "").strip()
    warnings: list[str] = []

    match = _match_configured(requested, printers) if requested else None
    direct_match = match
    default_entry = ps.get_default_printer(printers)
    fallback = False
    if match is None and requested:
        match = default_entry
        fallback = True
        warnings.append(
            f"La impresora «{requested}» no está en la configuración de tarifas; "
            "se usó la tarifa de la impresora predeterminada."
        )
    elif match is None:
        match = default_entry

    key = ps.get_printer_key(match) if match else _slug(requested)
    tariff_for_printer = tariffs.get(key) or {}
    priced = bool(tariff_for_printer.get("black") or tariff_for_printer.get("color"))
    if not priced:
        # Buscar la primera impresora con tarifas cargadas (fallback explícito).
        fallback_choices: list[dict[str, Any]] = []
        if default_entry:
            fallback_choices.append(default_entry)
        fallback_choices.extend(entry for entry in printers if entry is not default_entry)
        for entry in fallback_choices:
            candidate_key = ps.get_printer_key(entry)
            candidate = tariffs.get(candidate_key) or {}
            if candidate.get("black") or candidate.get("color"):
                key = candidate_key
                tariff_for_printer = candidate
                priced = True
                if _fold(requested) not in {_fold(entry.get("name")), _fold(candidate_key)}:
                    fallback = True
                    warnings.append(
                        "No hay tarifas cargadas para esta impresora; se usó la tarifa de "
                        f"«{entry.get('name') or candidate_key}»."
                    )
                break

    # La capacidad de color es de la impresora física pedida: si no está en la
    # configuración no se puede saber, así que se asume color (y la UI puede
    # forzar B/N). Sólo se hereda el tipo de la entrada cuando el pedido vino
    # sin impresora y se usa la predeterminada.
    color_entry = direct_match if requested else match
    color_capable = _color_capable(color_entry.get("type") if color_entry else None)
    display_name = requested or (match.get("name") if match else "") or "Impresora predeterminada"
    config_name = str(match.get("name") or "") if match else ""

    return {
        "name": display_name,
        "internal_name": key,
        "config_name": config_name or None,
        "type": (color_entry.get("type") if color_entry else None),
        "color_capable": color_capable,
        "bw_only": not color_capable,
        "priced": priced,
        "tariff_fallback": fallback,
        "tariff_count": sum(len(rules) for rules in tariff_for_printer.values() if isinstance(rules, list)),
        "warnings": warnings,
    }


def _match_sheet_rule(
    advanced: dict[str, Any], paper: str, paper_type: str
) -> tuple[Decimal, dict[str, Any] | None, list[str]]:
    """Busca el multiplicador de hoja por tamaño/tipo de papel."""
    warnings: list[str] = []
    wanted_size = _PAPER_ALIASES.get(_fold(paper), _fold(paper))
    wanted_type = _fold(paper_type)
    rules = [rule for rule in (advanced.get("sheet_rules") or []) if isinstance(rule, dict)]
    size_match: dict[str, Any] | None = None
    for rule in rules:
        rule_size = _PAPER_ALIASES.get(_fold(rule.get("size")), _fold(rule.get("size")))
        if rule_size != wanted_size:
            continue
        if wanted_type and _fold(rule.get("paper_type")) == wanted_type:
            return _as_decimal(rule.get("multiplier"), 1.0), rule, warnings
        if size_match is None:
            size_match = rule
    if size_match is not None:
        multiplier = _as_decimal(size_match.get("multiplier"), 1.0)
        return multiplier, size_match, warnings
    if paper:
        warnings.append(
            f"No hay regla de hoja para el papel «{paper}»; se usa multiplicador 1.0."
        )
    return Decimal("1.0"), None, warnings


def _rounding_step(mode: Any) -> Decimal | None:
    """Paso de redondeo a partir de `rounding_mode` ('0.50', '1.00', 'none')."""
    text = _fold(mode)
    if text in {"", "none", "ninguno", "sin redondeo", "0", "0.00"}:
        return None
    try:
        step = Decimal(text)
    except (InvalidOperation, TypeError, ValueError):
        _LOG.warning("rounding_mode inválido %r; no se redondea", mode)
        return None
    if step <= 0 or step > 100:
        return None
    return step.quantize(Decimal("0.01"))


def _apply_rounding(total: Decimal, mode: Any) -> tuple[Decimal, Decimal]:
    """Redondea hacia arriba al paso configurado. Devuelve (total, delta)."""
    step = _rounding_step(mode)
    if step is None:
        return total.quantize(Decimal("0.01")), Decimal("0.00")
    rounded = (total / step).to_integral_value(rounding=ROUND_CEILING) * step
    delta = (rounded - total).quantize(Decimal("0.01"))
    return rounded.quantize(Decimal("0.01")), delta


def quote(
    analysis: dict[str, Any],
    opts: dict[str, Any] | None,
    config: Any,
    *,
    config_source: str = "local",
) -> dict[str, Any]:
    """Cotiza un trabajo de impresión a partir del análisis de cobertura.

    Args:
        analysis: resultado de `print_analyzer.analyze` (`ok=True`).
        opts: `{printer, mode, copies, pages_range, paper, paper_type, duplex,
            special_paper}`. Todos opcionales.
        config: config cruda del servidor o ya cargada.
        config_source: "server" o "local" (sólo informativo).

    Returns:
        dict con `ok`, desglose por página (`pages`), ajustes, `total`,
        `printer`, `mode`, `warnings` y las páginas a imprimir/omitir.
    """
    if not isinstance(analysis, dict) or not analysis.get("ok"):
        message = (analysis or {}).get("error") if isinstance(analysis, dict) else None
        return {"ok": False, "error": message or "No hay un análisis válido del archivo."}
    config_data = ensure_config(config)
    general: dict[str, Any] = config_data.get("general") or {}
    advanced: dict[str, Any] = config_data.get("advanced") or {}
    options = opts if isinstance(opts, dict) else {}

    mode = normalize_mode(options.get("mode"))
    try:
        copies = int(options.get("copies") or 1)
    except (TypeError, ValueError):
        copies = 1
    copies = max(1, min(99, copies))
    paper = str(options.get("paper") or "A4").strip() or "A4"
    paper_type = str(options.get("paper_type") or "").strip()
    duplex = bool(options.get("duplex"))
    special_paper = bool(options.get("special_paper"))

    printer = resolve_printer(options.get("printer"), config_data)
    warnings: list[str] = list(printer.pop("warnings", []) or [])
    if not printer.get("priced"):
        return {
            "ok": False,
            "error": "No hay tarifas de impresión configuradas en el servidor. Avisá al operador.",
            "warnings": warnings,
        }

    printer_key = str(printer.get("internal_name") or "")
    tariffs = (config_data.get("tariffs") or {}).get(printer_key) or {"black": [], "color": []}

    # En una impresora monocromática, todo se cotiza como forzado a negro.
    if printer.get("bw_only"):
        if mode == "color":
            warnings.append(
                "La impresora es monocromática: el trabajo se cotiza e imprime en blanco y negro."
            )
        if mode != "bw":
            mode = "bw"
    page_override = MODE_LABELS.get(mode, "Automático")

    pages_source = analysis.get("pages") or []
    total_pages = len(pages_source)
    selected_pages, range_warnings = parse_pages_range(options.get("pages_range"), total_pages)
    warnings.extend(range_warnings)

    sheet_multiplier, sheet_rule, sheet_warnings = _match_sheet_rule(advanced, paper, paper_type)
    warnings.extend(sheet_warnings)
    effective_paper_type = (
        str(sheet_rule.get("paper_type"))
        if sheet_rule and sheet_rule.get("paper_type")
        else paper_type
    )

    high_threshold = float(advanced.get("high_coverage_threshold", 72) or 72)
    high_surcharge = _as_decimal(advanced.get("high_coverage_surcharge", 0))
    duplex_surcharge = _as_decimal(advanced.get("duplex_surcharge", 0))
    special_surcharge = _as_decimal(advanced.get("special_paper_surcharge", 0))

    pages_out: list[dict[str, Any]] = []
    subtotal = Decimal("0.00")
    charged_pages = 0
    blank_pages = 0
    print_pages: list[int] = []
    skip_pages: list[int] = []
    missing_rule_warned = False

    for raw_page in pages_source:
        page_number = int(raw_page.get("page") or 0)
        if page_number not in selected_pages:
            continue
        # Regla de "página en blanco": NO alcanza con el % de blanco. Una hoja
        # con una línea de texto mide 99.9 % blanca y se omitía (no se imprimía
        # el texto). Ahora la omisión exige que casi no haya tinta: se mira
        # tinta real = negro + color.
        white_percent = float(raw_page.get("white") or 0.0)
        ink_percent = float(raw_page.get("black") or 0.0) + float(raw_page.get("color") or 0.0)
        pricing_page = raw_page
        if ink_percent < 0.05:
            # prácticamente sin tinta: se presenta como 100 % blanca para que
            # `analyze_page` la omita (si la config permite omitir blancas)
            pricing_page = {**raw_page, "white": 100.0}
        elif white_percent >= 99.0:
            # tiene tinta: se fuerza por debajo del umbral de "blanca" para que
            # se cobre e imprima con la tarifa real del tramo
            pricing_page = {**raw_page, "white": 98.9}
        decision = ps.analyze_page(pricing_page, page_override, general, advanced)
        if decision.get("skip"):
            blank_pages += 1
            skip_pages.append(page_number)
            pages_out.append(
                {
                    "page": page_number,
                    "mode": "Omitida",
                    "coverage": 0.0,
                    "rule": "Página en blanco",
                    "unit_price": 0.0,
                    "copies": copies,
                    "price": 0.0,
                    "skipped": True,
                    "surcharges": [],
                    "sheet_multiplier": 1.0,
                    "sheet_rule": None,
                    "black": raw_page.get("black", 0),
                    "color": raw_page.get("color", 0),
                    "white": raw_page.get("white", 0),
                }
            )
            continue

        coverage = float(decision.get("coverage") or 0.0)
        if decision["mode"] == "black":
            # En B/N el motor imprime en gris TODO el contenido: la tinta real
            # es negro + color. La definición del análisis separa ambos, así
            # que se suman para no regalar una página llena de color impresa en
            # gris (la tarifa usada sigue siendo la real del tramo).
            coverage = min(
                100.0,
                float(raw_page.get("black") or 0.0) + float(raw_page.get("color") or 0.0),
            )
        rule = ps.select_tariff(tariffs, decision["mode"], coverage)
        unit_price = _as_decimal(rule.get("price"), 0.0) if rule else Decimal("0.00")
        if rule is None and not missing_rule_warned:
            warnings.append(
                "Hay páginas sin tarifa para su nivel de cobertura; se cobran a $0.00. "
                "Revisá la configuración de tarifas en el admin."
            )
            missing_rule_warned = True

        surcharges: list[dict[str, Any]] = []
        unit_price *= sheet_multiplier
        if coverage >= high_threshold and high_surcharge > 0:
            unit_price += high_surcharge
            surcharges.append({"label": "Alta cobertura", "amount": float(high_surcharge)})
        if duplex and duplex_surcharge > 0:
            unit_price += duplex_surcharge
            surcharges.append({"label": "Doble cara", "amount": float(duplex_surcharge)})
        if special_paper and special_surcharge > 0:
            unit_price += special_surcharge
            surcharges.append({"label": "Papel especial", "amount": float(special_surcharge)})

        unit_price = unit_price.quantize(Decimal("0.01"))
        page_total = (unit_price * copies).quantize(Decimal("0.01"))
        subtotal += page_total
        charged_pages += 1
        print_pages.append(page_number)
        pages_out.append(
            {
                "page": page_number,
                "mode": "Color" if decision["mode"] == "color" else "Negro",
                "coverage": round(coverage, 1),
                "rule": rule.get("name", "Sin tarifa") if rule else "Sin tarifa",
                "unit_price": float(unit_price),
                "copies": copies,
                "price": float(page_total),
                "skipped": False,
                "surcharges": surcharges,
                "sheet_multiplier": float(sheet_multiplier),
                "sheet_rule": sheet_rule.get("size") if sheet_rule else None,
                "black": raw_page.get("black", 0),
                "color": raw_page.get("color", 0),
                "white": raw_page.get("white", 0),
            }
        )

    general_minimum = _as_decimal(general.get("minimum_charge", 0))
    minimum_applied: Decimal | None = None
    before_minimum = subtotal
    if subtotal < general_minimum:
        minimum_applied = (general_minimum - subtotal).quantize(Decimal("0.01"))
        subtotal = general_minimum

    rounding_mode = str(general.get("rounding_mode") or "0.00")
    total, rounding_delta = _apply_rounding(subtotal, rounding_mode)

    adjustments: list[dict[str, Any]] = []
    if minimum_applied is not None and minimum_applied > 0:
        adjustments.append({"label": "Cargo mínimo", "amount": float(minimum_applied)})
    if rounding_delta > 0:
        adjustments.append(
            {"label": f"Redondeo ({rounding_mode})", "amount": float(rounding_delta)}
        )

    if analysis.get("coverage_estimated"):
        warnings.append("La cobertura es estimada: el total puede variar levemente.")

    return {
        "ok": True,
        "config_source": config_source,
        "printer": printer,
        "mode": mode,
        "mode_label": MODE_LABELS.get(mode, "Automático"),
        "bw_forced": bool(printer.get("bw_only")),
        "copies": copies,
        "paper": paper,
        "paper_type": effective_paper_type,
        "duplex": duplex,
        "special_paper": special_paper,
        "sheet_rule": sheet_rule.get("size") if sheet_rule else None,
        "sheet_multiplier": float(sheet_multiplier),
        "pages": pages_out,
        "page_count": len(pages_out),
        "charged_pages": charged_pages,
        "blank_pages": blank_pages,
        "print_pages": print_pages,
        "skip_pages": skip_pages,
        "selected_pages": selected_pages,
        "subtotal": float(before_minimum.quantize(Decimal("0.01"))),
        "minimum_charge": float(general_minimum),
        "rounding_mode": rounding_mode,
        "rounding_delta": float(rounding_delta),
        "adjustments": adjustments,
        "total": float(total),
        "has_color": bool(analysis.get("has_color")),
        "color_pages": int(analysis.get("color_pages") or 0),
        "estimated": bool(analysis.get("coverage_estimated")),
        "priced": bool(printer.get("priced")),
        "warnings": warnings,
    }
