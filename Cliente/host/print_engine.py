"""Motor de impresión real (pythonnet + GDI+) y navegador de impresoras.

Tres responsabilidades:

1. **Navegador**: `list_printers()` combina `PrinterSettings.InstalledPrinters`
   (pythonnet) con el estado de WMI (`Win32_Printer`: offline, papel, errores) y
   con la config de tarifas del servidor (`print_printers[].type` define si la
   impresora es monocromática).
2. **Impresión**: `print_pages()` renderiza cada página con PyMuPDF a PNG, la
   carga en GDI+ desde memoria (`MemoryStream` + `Image.FromStream`, manteniendo
   el stream vivo) y la dibuja en `PrintPage`. En modo B/N se renderiza con
   `colorspace=pymupdf.csGRAY`, así el gris sale de verdad a la impresora.
3. **Cola del spooler**: helpers de WMI para el watcher de intercepción
   (`pause_printers`, `list_spool_jobs`, `cancel_spool_job`).

Cuidados aprendidos en pruebas reales:
- NUNCA copiar píxeles con `Marshal.Copy`/`LockBits` (AccessViolationException).
- En cada `PrintPage` hay que asignar `args.HasMorePages = i < total`, si no
  GDI+ imprime sólo la primera página.
- Las impresoras virtuales ("Microsoft Print to PDF") no piden nombre de archivo
  si se usa `PrintToFile=True` + `PrintFileName`.

Todo es tolerante a fallos: sin pythonnet las funciones devuelven error legible
y el host sigue funcionando.
"""

from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

try:  # dentro del paquete host
    from . import _print_system as ps
    from . import print_analyzer, print_pricing
except ImportError:  # ejecutado como script suelto
    import _print_system as ps  # type: ignore[no-redef]
    import print_analyzer  # type: ignore[no-redef]
    import print_pricing  # type: ignore[no-redef]

__all__ = [
    "list_printers",
    "print_pages",
    "pause_printers",
    "list_spool_jobs",
    "cancel_spool_job",
    "virtual_output_path",
]

_LOG = logging.getLogger("host.print_engine")

_CREATE_NO_WINDOW = 0x08000000
WMI_TIMEOUT_S = 5.0
WMI_CACHE_S = 30.0
_PRINT_DPI = 150
_MAX_DPI = 300
_MIN_DPI = 72

_clr_state: dict[str, Any] = {"loaded": False, "error": None}
_wmi_cache: dict[str, Any] = {"at": 0.0, "data": {}}
_duplex_cache: dict[str, tuple[float, bool | None]] = {}
_lock = threading.RLock()

# Estados de Win32_Printer.PrinterStatus
_PRINTER_STATUS_LABELS = {
    1: "Otro",
    2: "Desconocido",
    3: "Listo",
    4: "Imprimiendo",
    5: "Calentando",
    6: "Detenida",
    7: "Sin conexión",
}
# Estados de Win32_Printer.DetectedErrorState
_ERROR_STATE_LABELS = {
    0: None,
    1: "Otro error",
    2: None,
    3: "Poco papel",
    4: "Sin papel",
    5: "Poco tóner",
    6: "Sin tóner",
    7: "Puerta abierta",
    8: "Atasco de papel",
    9: "Sin conexión",
    10: "Requiere servicio",
    11: "Bandeja de salida llena",
}
_VIRTUAL_MARKERS = ("print to pdf", "xps document writer", "onenote", "fax", "adobe pdf")
_VIRTUAL_OUTPUT_OK = ("print to pdf", "xps document writer")


# ─────────────────────────────────────────────────────────────────────────────
# Carga de .NET / GDI+
# ─────────────────────────────────────────────────────────────────────────────


def _load_clr() -> bool:
    """Carga pythonnet y System.Drawing una sola vez."""
    with _lock:
        if _clr_state["loaded"]:
            return True
        if _clr_state["error"] is not None:
            return False
        try:
            import clr  # type: ignore

            clr.AddReference("System.Drawing")
            _clr_state["loaded"] = True
            return True
        except Exception as exc:  # noqa: BLE001 - dependencia opcional
            _clr_state["error"] = str(exc)
            _LOG.warning(
                "pythonnet/System.Drawing no disponible: no se puede imprimir (%s)", exc,
                exc_info=True,
            )
            return False


def _gdi_types() -> Any:
    """Devuelve los tipos de GDI+ necesarios o None si no hay .NET."""
    if not _load_clr():
        return None
    try:
        from System.Drawing import Image, RectangleF  # type: ignore
        from System.Drawing.Printing import Margins, PrintDocument, PrinterSettings  # type: ignore
        from System.IO import MemoryStream  # type: ignore

        return {
            "Image": Image,
            "RectangleF": RectangleF,
            "Margins": Margins,
            "PrintDocument": PrintDocument,
            "PrinterSettings": PrinterSettings,
            "MemoryStream": MemoryStream,
        }
    except Exception:  # noqa: BLE001
        _LOG.error("No se pudieron importar los tipos de System.Drawing", exc_info=True)
        return None


def _installed_printer_names() -> list[str]:
    """Nombres de impresoras instaladas (vacío si no hay .NET)."""
    if not _load_clr():
        return []
    try:
        from System.Drawing.Printing import PrinterSettings  # type: ignore

        return [str(name) for name in PrinterSettings.InstalledPrinters]
    except Exception:  # noqa: BLE001
        _LOG.error("No se pudieron enumerar las impresoras", exc_info=True)
        return []


def _default_printer_name() -> str:
    """Nombre de la impresora predeterminada de Windows (o '')."""
    if not _load_clr():
        return ""
    try:
        from System.Drawing.Printing import PrinterSettings  # type: ignore

        return str(PrinterSettings().PrinterName or "")
    except Exception:  # noqa: BLE001
        _LOG.debug("No se pudo leer la impresora predeterminada", exc_info=True)
        return ""


def _can_duplex(printer_name: str) -> bool | None:
    """Capacidad de doble cara según el driver (None si no se puede saber)."""
    now = time.monotonic()
    with _lock:
        cached = _duplex_cache.get(printer_name)
        if cached and now - cached[0] < 10.0:
            return cached[1]
    result: bool | None = None
    if _load_clr():
        try:
            from System.Drawing.Printing import PrinterSettings  # type: ignore

            settings = PrinterSettings()
            settings.PrinterName = printer_name
            if settings.IsValid:
                result = bool(settings.CanDuplex)
        except Exception:  # noqa: BLE001
            _LOG.debug("No se pudo consultar CanDuplex de %s", printer_name, exc_info=True)
    with _lock:
        _duplex_cache[printer_name] = (now, result)
    return result


# ─────────────────────────────────────────────────────────────────────────────
# WMI (estado de impresoras y cola del spooler)
# ─────────────────────────────────────────────────────────────────────────────


def _run_powershell(script: str, timeout: float = WMI_TIMEOUT_S) -> str | None:
    """Ejecuta PowerShell oculto y devuelve stdout (o None)."""
    try:
        completed = subprocess.run(
            [
                "powershell",
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
                script,
            ],
            capture_output=True,
            text=True,
            timeout=timeout,
            creationflags=_CREATE_NO_WINDOW if os.name == "nt" else 0,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        _LOG.warning("PowerShell no respondió a tiempo", exc_info=True)
        return None
    if completed.returncode != 0:
        _LOG.debug("PowerShell devolvió %s: %s", completed.returncode, (completed.stderr or "")[:300])
        return None
    return completed.stdout


def _wmi_printer_info(*, force: bool = False) -> dict[str, dict[str, Any]]:
    """Estado de las impresoras vía Win32_Printer (cacheado 30 s)."""
    now = time.monotonic()
    with _lock:
        if not force and _wmi_cache["data"] and now - _wmi_cache["at"] < WMI_CACHE_S:
            return dict(_wmi_cache["data"])
    script = (
        "Get-CimInstance Win32_Printer | Select-Object Name,PrinterStatus,WorkOffline,"
        "DetectedErrorState,Duplex,Default | ConvertTo-Json -Compress"
    )
    output = _run_powershell(script)
    data: dict[str, dict[str, Any]] = {}
    if output:
        try:
            parsed = json.loads(output)
        except ValueError:
            parsed = None
        items = parsed if isinstance(parsed, list) else [parsed] if isinstance(parsed, dict) else []
        for item in items:
            if not isinstance(item, dict) or not item.get("Name"):
                continue
            name = str(item["Name"])
            data[name] = {
                "status_code": _as_int(item.get("PrinterStatus")),
                "work_offline": bool(item.get("WorkOffline")),
                "error_code": _as_int(item.get("DetectedErrorState")),
                "wmi_duplex": _as_int(item.get("Duplex")),
                "is_default": bool(item.get("Default")),
            }
    with _lock:
        _wmi_cache["at"] = now
        _wmi_cache["data"] = data
    return data


def _as_int(value: Any) -> int | None:
    """Convierte a int tolerando None y strings."""
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _printer_state(info: dict[str, Any] | None) -> tuple[bool | None, str, str | None]:
    """Traduce el estado WMI a (online, etiqueta, error legible)."""
    if not info:
        return None, "Desconocido", None
    status_code = info.get("status_code")
    error_code = info.get("error_code")
    offline = bool(info.get("work_offline")) or status_code == 7 or error_code == 9
    error_label = _ERROR_STATE_LABELS.get(int(error_code)) if error_code is not None else None
    status_label = _PRINTER_STATUS_LABELS.get(int(status_code), "Desconocido") if status_code is not None else "Desconocido"
    return (not offline), status_label, error_label


def _is_virtual_printer(printer_name: str) -> bool:
    """True para impresoras que generan archivos (PDF/XPS/OneNote/Fax)."""
    folded = print_pricing._fold(printer_name)  # noqa: SLF001 - helper interno estable
    return any(marker in folded for marker in _VIRTUAL_MARKERS)


def _virtual_output_supported(printer_name: str) -> bool:
    """True si la impresora virtual escribe archivo con PrintToFile sin diálogo."""
    folded = print_pricing._fold(printer_name)  # noqa: SLF001
    return any(marker in folded for marker in _VIRTUAL_OUTPUT_OK)


def virtual_output_path(printer_name: str, filename: str = "") -> Path:
    """Ruta de salida por defecto para una impresora virtual."""
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
    root = Path(base) if base else Path.home()
    folder = root / "RanchGeek" / "print_output"
    stem = re.sub(r"[^A-Za-z0-9_.-]+", "_", (filename or "impresion")).strip("._")[:60]
    stamp = time.strftime("%Y%m%d-%H%M%S")
    extension = ".xps" if "xps" in print_pricing._fold(printer_name) else ".pdf"  # noqa: SLF001
    return folder / f"{stem}_{stamp}{extension}"


# ─────────────────────────────────────────────────────────────────────────────
# Navegador de impresoras
# ─────────────────────────────────────────────────────────────────────────────


def list_printers(config: Any = None, *, force_refresh: bool = False) -> list[dict[str, Any]]:
    """Lista impresoras instaladas con estado, color y tarifa asociada.

    Args:
        config: config de impresión (cruda del servidor o cargada).
        force_refresh: ignora la caché de WMI.

    Returns:
        Lista de dicts; cada uno con `name`, `internal_name`, `color_capable`,
        `bw_only`, `online`, `status`, `error_state`, `is_default`, `virtual`,
        `in_config`, `active`, `priced`, `duplex_capable`, `type`.
    """
    try:
        config_data = print_pricing.ensure_config(config)
        configured = list(config_data.get("printers") or [])
        tariffs = dict(config_data.get("tariffs") or {})
        installed = _installed_printer_names()
        wmi_info = _wmi_printer_info(force=force_refresh)
        default_name = _default_printer_name()
        printers: list[dict[str, Any]] = []
        for name in installed:
            entry = print_pricing.find_configured_printer(name, configured)
            internal_name = ps.get_printer_key(entry) if entry else print_pricing._slug(name)  # noqa: SLF001
            printer_tariffs = tariffs.get(internal_name) or {}
            priced = bool(printer_tariffs.get("black") or printer_tariffs.get("color"))
            color_capable = (
                print_pricing._color_capable(entry.get("type"))  # noqa: SLF001
                if entry
                else True
            )
            info = wmi_info.get(name)
            online, status, error_state = _printer_state(info)
            printers.append(
                {
                    "name": name,
                    "display_name": name,
                    "internal_name": internal_name,
                    "config_name": (entry.get("name") if entry else None),
                    "type": (entry.get("type") if entry else None),
                    "color_capable": color_capable,
                    "bw_only": not color_capable,
                    "in_config": entry is not None,
                    "active": bool(entry.get("active", True)) if entry else True,
                    "priced": priced,
                    "online": online,
                    "status": status,
                    "error_state": error_state,
                    "work_offline": bool((info or {}).get("work_offline")),
                    "is_default": bool((info or {}).get("is_default")) or name == default_name,
                    "duplex_capable": _can_duplex(name),
                    "virtual": _is_virtual_printer(name),
                }
            )
        printers.sort(
            key=lambda item: (
                not item["is_default"],
                not item["online"] if item["online"] is not None else False,
                not item["priced"],
                print_pricing._fold(item["name"]),  # noqa: SLF001
            )
        )
        return printers
    except Exception:  # noqa: BLE001 - el host no debe caerse por enumerar impresoras
        _LOG.error("No se pudo enumerar las impresoras", exc_info=True)
        return []


# ─────────────────────────────────────────────────────────────────────────────
# Render de páginas para imprimir
# ─────────────────────────────────────────────────────────────────────────────


def _ensure_renderable_pdf(path: Path, analysis: dict[str, Any] | None) -> tuple[Path | None, list[str]]:
    """Devuelve un PDF del que se puedan renderizar páginas.

    PDF → sí mismo; DOCX/PPTX/XLSX → el convertido por LibreOffice (lo analiza
    si no vino); TXT → PDF temporal armado con PyMuPDF.
    """
    warnings: list[str] = []
    suffix = path.suffix.lower()
    if suffix == ".pdf":
        return path, warnings
    if suffix in print_analyzer.CONVERTIBLE_EXTENSIONS:
        render_path = (analysis or {}).get("render_path")
        if render_path and Path(render_path).is_file():
            return Path(render_path), warnings
        converted = print_analyzer.analyze(path)
        render_path = converted.get("render_path") if converted.get("ok") else None
        if render_path and Path(render_path).is_file():
            return Path(render_path), warnings
        warnings.append("No se pudo convertir el documento a PDF para imprimir.")
        return None, warnings
    if suffix in print_analyzer.TEXT_EXTENSIONS:
        return _text_to_pdf(path), warnings
    return None, warnings


def _text_to_pdf(path: Path) -> Path | None:
    """Arma un PDF simple a partir de un TXT (55 líneas por página)."""
    if print_analyzer.pymupdf is None:
        _LOG.warning("Se necesita PyMuPDF para imprimir texto plano")
        return None
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    try:
        document = print_analyzer.pymupdf.open()
        lines = text.splitlines() or [""]
        per_page = print_analyzer.TXT_LINES_PER_PAGE
        for start in range(0, len(lines), per_page):
            page = document.new_page(width=595, height=842)  # A4 en puntos
            chunk = "\n".join(lines[start : start + per_page])
            page.insert_textbox(
                print_analyzer.pymupdf.Rect(40, 40, 555, 800),
                chunk,
                fontsize=10,
                fontname="helv",
            )
        cache_dir = print_analyzer._cache_dir()  # noqa: SLF001
        cache_dir.mkdir(parents=True, exist_ok=True)
        target = cache_dir / f"txt-{abs(hash((str(path.resolve()), time.time()))) & 0xFFFFFFFF:x}.pdf"
        document.save(str(target))
        document.close()
        return target
    except Exception:  # noqa: BLE001
        _LOG.error("No se pudo convertir el TXT a PDF para imprimir", exc_info=True)
        return None


def _render_pages_png(
    path: Path,
    page_numbers: list[int],
    *,
    gray_pages: set[int],
    dpi: int,
    analysis: dict[str, Any] | None = None,
) -> tuple[list[bytes], list[str]]:
    """Renderiza páginas a PNG (grises o color) y devuelve bytes + avisos."""
    warnings: list[str] = []
    suffix = path.suffix.lower()
    pngs: list[bytes] = []
    if suffix in print_analyzer.IMAGE_EXTENSIONS:
        if print_analyzer.Image is None:
            return [], ["Falta Pillow para imprimir imágenes."]
        try:
            with print_analyzer.Image.open(path) as opened:
                opened.load()
                image = opened.convert("L" if 1 in gray_pages else "RGB")
                buffer = _bytes_io()
                image.save(buffer, format="PNG")
                return [buffer.getvalue()], warnings
        except Exception:  # noqa: BLE001
            _LOG.error("No se pudo preparar la imagen %s para imprimir", path, exc_info=True)
            return [], ["No se pudo preparar la imagen para imprimir."]

    pdf_path, pdf_warnings = _ensure_renderable_pdf(path, analysis)
    warnings.extend(pdf_warnings)
    if pdf_path is None:
        return [], warnings or ["Formato no imprimible."]
    if print_analyzer.pymupdf is None:
        return [], ["Se necesita PyMuPDF para renderizar las páginas a imprimir."]
    try:
        document = print_analyzer.pymupdf.open(str(pdf_path))
    except Exception:  # noqa: BLE001
        _LOG.error("No se pudo abrir %s para imprimir", pdf_path, exc_info=True)
        return [], ["No se pudo abrir el documento para imprimir."]
    try:
        total = int(document.page_count)
        for number in page_numbers:
            index = number - 1
            if index < 0 or index >= total:
                warnings.append(f"La página {number} no existe; se omite.")
                continue
            page = document.load_page(index)
            colorspace = (
                print_analyzer.pymupdf.csGRAY if number in gray_pages else print_analyzer.pymupdf.csRGB
            )
            pixmap = page.get_pixmap(dpi=dpi, colorspace=colorspace, alpha=False)
            pngs.append(pixmap.tobytes("png"))
    except Exception:  # noqa: BLE001
        _LOG.error("Fallo renderizando páginas de %s", pdf_path, exc_info=True)
        return [], ["Fallo renderizando las páginas para imprimir."]
    finally:
        try:
            document.close()
        except Exception:  # noqa: BLE001
            _LOG.debug("No se pudo cerrar el PDF de impresión", exc_info=True)
    return pngs, warnings


def _bytes_io() -> Any:
    import io

    return io.BytesIO()


# ─────────────────────────────────────────────────────────────────────────────
# Impresión
# ─────────────────────────────────────────────────────────────────────────────


def _find_paper_size(printer_settings: Any, paper: str) -> Any | None:
    """Busca el PaperSize por nombre (localizado) con fallback por tamaño."""
    wanted = print_pricing._PAPER_ALIASES.get(print_pricing._fold(paper), print_pricing._fold(paper))  # noqa: SLF001
    names_by_size = {
        "a4": ("a4",),
        "carta": ("carta", "letter"),
        "oficio": ("oficio", "legal", "folio"),
        "a3": ("a3",),
        "tabloide": ("tabloide", "tabloid", "11x17"),
        "ejecutivo": ("ejecutivo", "executive"),
    }
    candidates = names_by_size.get(wanted, (wanted,))
    try:
        sizes = list(printer_settings.PaperSizes)
    except Exception:  # noqa: BLE001
        _LOG.debug("No se pudo leer PaperSizes", exc_info=True)
        return None
    for size in sizes:
        name = print_pricing._fold(getattr(size, "PaperName", ""))  # noqa: SLF001
        if any(candidate in name for candidate in candidates):
            return size
    # Fallback por dimensiones (1/100 de pulgada): A4 = 827 x 1169.
    target = {
        "a4": (827, 1169),
        "carta": (850, 1100),
        "oficio": (850, 1400),
        "a3": (1169, 1654),
    }.get(wanted)
    if target:
        for size in sizes:
            try:
                width = int(size.Width)
                height = int(size.Height)
            except (TypeError, ValueError):
                continue
            if abs(width - target[0]) <= 25 and abs(height - target[1]) <= 25:
                return size
    return None


def _dispose_all(objects: list[Any]) -> None:
    """Libera objetos .NET tolerando errores."""
    for obj in objects:
        try:
            obj.Dispose()
        except Exception:  # noqa: BLE001
            _LOG.debug("No se pudo liberar un objeto .NET de impresión", exc_info=True)


def print_pages(
    path: str | Path,
    printer: str,
    *,
    mode: str = "auto",
    copies: int = 1,
    pages: list[int] | None = None,
    bw_pages: list[int] | None = None,
    paper: str = "A4",
    duplex: bool = False,
    output_file: str | Path | None = None,
    dpi: int = _PRINT_DPI,
    analysis: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Imprime páginas de un archivo por GDI+ y devuelve el resultado.

    Args:
        path: archivo a imprimir (PDF, imagen, TXT, DOCX/PPTX/XLSX convertibles).
        printer: nombre exacto de la impresora de Windows.
        mode: "auto" | "color" | "bw". En "auto", las páginas de `bw_pages` se
            renderizan en grises (la decisión de cobro la toma `print_pricing`).
        copies: 1..99.
        pages: páginas 1-based a imprimir (None = todas). Ya vienen filtradas por
            la cotización (sin páginas en blanco omitidas).
        bw_pages: páginas que deben salir en escala de grises.
        paper: "A4" | "Carta" | "Oficio" | "A3"...
        duplex: pide doble cara al driver (si no lo soporta se avisa).
        output_file: archivo de salida para impresoras virtuales; si es None y la
            impresora es "Microsoft Print to PDF"/XPS, se genera una ruta.
        dpi: resolución de render (150 por defecto, 72..300).

    Returns:
        dict con `ok`, `queued_pages`, `copies`, `printer`, `mode`, `output_file`,
        `elapsed_s`, `warnings` y `error` (None si salió bien).
    """
    result: dict[str, Any] = {
        "ok": False,
        "error": None,
        "printer": str(printer or ""),
        "mode": mode,
        "copies": 1,
        "queued_pages": 0,
        "requested_pages": list(pages) if pages else [],
        "output_file": None,
        "elapsed_s": 0.0,
        "warnings": [],
    }
    try:
        file_path = Path(path).expanduser()
    except (TypeError, ValueError):
        result["error"] = "Ruta de archivo inválida."
        return result
    if not file_path.is_file():
        result["error"] = f"No existe el archivo a imprimir: {file_path.name}"
        return result
    printer_name = str(printer or "").strip()
    if not printer_name:
        result["error"] = "No se indicó impresora."
        return result
    try:
        copies_value = max(1, min(99, int(copies)))
    except (TypeError, ValueError):
        copies_value = 1
    result["copies"] = copies_value
    dpi_value = _clamp_int(dpi, _MIN_DPI, _MAX_DPI, _PRINT_DPI)

    types = _gdi_types()
    if types is None:
        result["error"] = (
            "No se puede imprimir: falta pythonnet/System.Drawing en esta PC "
            "(instalá las dependencias del cliente)."
        )
        return result

    normalized_mode = print_pricing.normalize_mode(mode)
    gray_pages = set(int(page) for page in (bw_pages or []) if isinstance(page, int))
    warnings: list[str] = result["warnings"]

    # ── 1) resolver páginas válidas del documento ──────────────────────────
    source_pdf, pdf_warnings = _ensure_renderable_pdf(file_path, analysis)
    warnings.extend(pdf_warnings)
    if source_pdf is None and file_path.suffix.lower() not in print_analyzer.IMAGE_EXTENSIONS:
        result["error"] = "No se pudo preparar el archivo para imprimir."
        return result
    total_pages = _document_page_count(source_pdf) if source_pdf is not None else 1
    selected: list[int]
    if pages:
        selected = [int(number) for number in pages]
    else:
        selected = list(range(1, total_pages + 1))
    selected = [number for number in selected if 1 <= number <= total_pages]
    if not selected:
        result["error"] = "No hay páginas para imprimir (fuera de rango o documento vacío)."
        return result
    if normalized_mode == "bw":
        gray_pages = set(selected)
    else:
        gray_pages = {page for page in gray_pages if page in selected}
    result["selected_pages"] = selected

    # ── 2) renderizar a PNG (gris o color) ─────────────────────────────────
    render_pdf = source_pdf if source_pdf is not None else file_path
    pngs, render_warnings = _render_pages_png(
        render_pdf,
        selected,
        gray_pages=gray_pages,
        dpi=dpi_value,
        analysis=analysis,
    )
    warnings.extend(render_warnings)
    if not pngs:
        result["error"] = render_warnings[0] if render_warnings else "No se pudo renderizar ninguna página."
        return result

    # ── 3) cargar imágenes en GDI+ (MemoryStream vivo hasta terminar) ─────
    streams: list[Any] = []
    images: list[Any] = []
    try:
        for png in pngs:
            stream = types["MemoryStream"](png)
            streams.append(stream)
            images.append(types["Image"].FromStream(stream))
    except Exception:  # noqa: BLE001
        _LOG.error("No se pudieron cargar las imágenes en GDI+", exc_info=True)
        _dispose_all(streams)
        result["error"] = "No se pudieron preparar las imágenes para imprimir."
        return result

    # ── 4) configurar el trabajo ───────────────────────────────────────────
    started = time.monotonic()
    document = None
    try:
        document = types["PrintDocument"]()
        document.DocumentName = _document_name(file_path)
        document.PrinterSettings.PrinterName = printer_name
        if not bool(document.PrinterSettings.IsValid):
            result["error"] = f"La impresora «{printer_name}» no está disponible."
            return result
        document.PrinterSettings.Copies = copies_value
        document.DefaultPageSettings.Margins = types["Margins"](0, 0, 0, 0)
        paper_size = _find_paper_size(document.PrinterSettings, paper) if paper else None
        if paper_size is not None:
            document.DefaultPageSettings.PaperSize = paper_size
        else:
            warnings.append(f"No se encontró el papel «{paper}»; se usa el predeterminado.")
        if duplex:
            try:
                from System.Drawing.Printing import Duplex  # type: ignore

                document.PrinterSettings.Duplex = Duplex.Vertical
                if not bool(document.PrinterSettings.CanDuplex):
                    warnings.append("La impresora no informa soporte de doble cara.")
            except Exception:  # noqa: BLE001
                _LOG.debug("No se pudo pedir doble cara", exc_info=True)
                warnings.append("No se pudo activar el doble cara en esta impresora.")

        resolved_output: Path | None = None
        if output_file:
            resolved_output = Path(output_file).expanduser()
        elif _virtual_output_supported(printer_name):
            resolved_output = virtual_output_path(printer_name, file_path.name)
            warnings.append(
                "Impresora virtual: la salida se guardó automáticamente en el archivo indicado."
            )
        elif _is_virtual_printer(printer_name):
            result["error"] = (
                f"La impresora «{printer_name}» es virtual y necesita un archivo de salida. "
                "Elegí una impresora física."
            )
            return result
        if resolved_output is not None:
            try:
                resolved_output.parent.mkdir(parents=True, exist_ok=True)
            except OSError:
                result["error"] = "No se pudo crear la carpeta de salida de la impresión."
                return result
            document.PrinterSettings.PrintToFile = True
            document.PrinterSettings.PrintFileName = str(resolved_output)
            result["output_file"] = str(resolved_output)

        state = {"index": 0, "calls": 0}
        rectangle_f = types["RectangleF"]

        def _on_print_page(_sender: Any, args: Any) -> None:
            state["calls"] += 1
            if state["index"] >= len(images):
                args.HasMorePages = False
                return
            image = images[state["index"]]
            bounds = args.PageBounds
            try:
                image_width = float(image.Width)
                image_height = float(image.Height)
                bounds_width = float(bounds.Width)
                bounds_height = float(bounds.Height)
                scale = min(bounds_width / image_width, bounds_height / image_height)
                draw_width = image_width * scale
                draw_height = image_height * scale
                left = (bounds_width - draw_width) / 2.0
                top = (bounds_height - draw_height) / 2.0
                args.Graphics.DrawImage(
                    image,
                    rectangle_f(left, top, draw_width, draw_height),
                )
            except Exception:  # noqa: BLE001 - dibujar nunca debe cortar el trabajo
                _LOG.error("Fallo dibujando una página en GDI+", exc_info=True)
            state["index"] += 1
            args.HasMorePages = state["index"] < len(images)

        document.PrintPage += _on_print_page
        document.Print()
        result["queued_pages"] = len(images)
        result["elapsed_s"] = round(time.monotonic() - started, 2)
        if resolved_output is not None:
            if resolved_output.is_file() and resolved_output.stat().st_size > 0:
                result["ok"] = True
            else:
                result["error"] = (
                    "El trabajo se envió pero no apareció el archivo de salida "
                    f"({resolved_output})."
                )
        else:
            result["ok"] = True
        _LOG.info(
            "Impresión enviada: %s | %s págs | copias=%d | impresora=%s | %.2fs",
            file_path.name,
            result["queued_pages"],
            copies_value,
            printer_name,
            result["elapsed_s"],
        )
    except Exception as exc:  # noqa: BLE001 - un fallo de impresión no debe tumbar el host
        _LOG.error("Fallo imprimiendo %s en %s", file_path.name, printer_name, exc_info=True)
        result["error"] = f"No se pudo imprimir: {_describe_exception(exc)}"
    finally:
        if document is not None:
            try:
                document.Dispose()
            except Exception:  # noqa: BLE001
                _LOG.debug("No se pudo liberar el PrintDocument", exc_info=True)
        _dispose_all(images)
        _dispose_all(streams)
    return result


def _describe_exception(exc: BaseException) -> str:
    """Mensaje corto y útil de una excepción de .NET/Python."""
    message = str(exc).strip()
    if not message:
        message = type(exc).__name__
    return message[:300]


def _clamp_int(value: Any, minimum: int, maximum: int, fallback: int) -> int:
    """Clamp de un entero tolerando strings."""
    try:
        number = int(value)
    except (TypeError, ValueError):
        return fallback
    return max(minimum, min(maximum, number))


def _document_name(path: Path) -> str:
    """Nombre corto del documento para la cola del spooler."""
    return path.stem[:80] or "documento"


def _document_page_count(pdf_path: Path | None) -> int:
    """Cantidad de páginas del PDF a imprimir (1 si no se puede saber)."""
    if pdf_path is None or print_analyzer.pymupdf is None:
        return 1
    try:
        document = print_analyzer.pymupdf.open(str(pdf_path))
        try:
            return max(1, int(document.page_count))
        finally:
            document.close()
    except Exception:  # noqa: BLE001
        _LOG.debug("No se pudo contar las páginas de %s", pdf_path, exc_info=True)
        return 1


# ─────────────────────────────────────────────────────────────────────────────
# Cola del spooler (para el watcher de intercepción)
# ─────────────────────────────────────────────────────────────────────────────


def _ps_quote(text: str) -> str:
    """Escapa un literal para PowerShell (comillas simples duplicadas)."""
    return "'" + str(text).replace("'", "''") + "'"


def pause_printers(printer_names: list[str], paused: bool) -> dict[str, bool]:
    """Pausa o reanuda impresoras (PrintManagement: Suspend/Resume-Printer)."""
    results: dict[str, bool] = {}
    cmdlet = "Suspend-Printer" if paused else "Resume-Printer"
    for name in printer_names:
        if not name:
            continue
        output = _run_powershell(
            f"$ErrorActionPreference='Stop'; {cmdlet} -Name {_ps_quote(name)}; 'ok'",
            timeout=8.0,
        )
        results[name] = output is not None
        if results[name]:
            _LOG.info("%s: %s", "Impresora pausada" if paused else "Impresora reanudada", name)
        else:
            _LOG.warning(
                "No se pudo %s la impresora %s",
                "pausar" if paused else "reanudar",
                name,
            )
    return results


def list_spool_jobs() -> list[dict[str, Any]]:
    """Trabajos en la cola del spooler (Win32_PrintJob)."""
    script = (
        "Get-CimInstance Win32_PrintJob | Select-Object Name,Document,Owner,TotalPages,"
        "JobId,PrinterName,Status,Submitted | ConvertTo-Json -Compress"
    )
    output = _run_powershell(script, timeout=8.0)
    if not output:
        return []
    try:
        parsed = json.loads(output)
    except ValueError:
        _LOG.debug("La cola del spooler no devolvió JSON válido")
        return []
    items = parsed if isinstance(parsed, list) else [parsed] if isinstance(parsed, dict) else []
    jobs: list[dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        printer_name = str(item.get("PrinterName") or "").strip()
        if not printer_name:
            # Win32_PrintJob suele exponer "NombreImpresora, JobId" en Name.
            raw_name = str(item.get("Name") or "").strip()
            printer_name = raw_name.rsplit(",", 1)[0].strip() if "," in raw_name else raw_name
        jobs.append(
            {
                "job_id": _as_int(item.get("JobId")),
                "printer": printer_name,
                "document": str(item.get("Document") or ""),
                "owner": str(item.get("Owner") or ""),
                "pages": _as_int(item.get("TotalPages")) or 0,
                "status": str(item.get("Status") or ""),
                "submitted": str(item.get("Submitted") or ""),
            }
        )
    return jobs


def cancel_spool_job(printer_name: str, job_id: int) -> bool:
    """Cancela un trabajo del spooler (Remove-PrintJob)."""
    script = (
        "$ErrorActionPreference='Stop'; "
        f"Remove-PrintJob -PrinterName {_ps_quote(printer_name)} -ID {int(job_id)}; 'ok'"
    )
    output = _run_powershell(script, timeout=8.0)
    if output is None:
        _LOG.warning("No se pudo cancelar el trabajo %s de %s", job_id, printer_name)
        return False
    _LOG.info("Trabajo %s cancelado en %s", job_id, printer_name)
    return True
