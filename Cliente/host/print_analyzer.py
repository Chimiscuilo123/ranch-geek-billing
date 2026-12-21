"""Análisis de cobertura de archivos antes de imprimir (PyMuPDF / Pillow).

Clasificación de píxeles (definición verificada contra impresiones reales):

- **blanco**: R, G y B >= 245.
- **color**: `max(R,G,B) - min(R,G,B) > 25` y no blanco.
- **tinta / "negro"**: todo lo que sobra (`100 - blanco - color`). El umbral de
  luminancia < 60 no sirve: el texto con antialias casi no lo alcanza y una
  página de texto daba 0 % de tinta. Los porcentajes de cada página suman
  exactamente 100,0.

El análisis se hace a 100 DPI (rápido y suficiente para decidir tarifa). Para
PDF se renderiza cada página y se cuenta con histogramas de Pillow; si PyMuPDF
no está instalado se degrada a `pypdf` (conteo de páginas + heurística de
operadores de color) y se marca `coverage_estimated: true`.

Soporta PDF, imágenes (JPG/PNG/BMP/WEBP/TIFF/GIF), texto plano (estimado) y
DOCX/PPTX/XLSX/ODF convirtiéndolos con LibreOffice si `soffice` está instalado.
Máximo 200 páginas por trabajo (se rechaza con mensaje claro).
"""

from __future__ import annotations

import copy
import hashlib
import io
import logging
import os
import shutil
import subprocess
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

__all__ = [
    "analyze",
    "AnalysisCache",
    "MAX_PAGES",
    "ANALYSIS_DPI",
    "WHITE_MIN",
    "COLOR_DELTA",
]

_LOG = logging.getLogger("host.print_analyzer")

try:  # PyMuPDF es la vía principal (>=1.24 recomienda `import pymupdf`)
    import pymupdf  # type: ignore
except Exception:  # noqa: BLE001 - dependencia opcional
    pymupdf = None  # type: ignore[assignment]

try:
    from PIL import Image, ImageChops  # type: ignore
except Exception:  # noqa: BLE001
    Image = None  # type: ignore[assignment]
    ImageChops = None  # type: ignore[assignment]

MAX_PAGES = 200
ANALYSIS_DPI = 100
WHITE_MIN = 245
COLOR_DELTA = 25
TXT_LINES_PER_PAGE = 55
MAX_FILE_BYTES = 200 * 1024 * 1024
SOFFICE_TIMEOUT_S = 120.0
_CREATE_NO_WINDOW = 0x08000000

PDF_EXTENSIONS = frozenset({".pdf"})
IMAGE_EXTENSIONS = frozenset({".jpg", ".jpeg", ".png", ".bmp", ".webp", ".gif", ".tif", ".tiff"})
TEXT_EXTENSIONS = frozenset({".txt", ".log", ".csv", ".md", ".text"})
CONVERTIBLE_EXTENSIONS = frozenset({".docx", ".pptx", ".xlsx", ".odt", ".odp", ".ods"})

_KIND_BY_EXT = {
    ".pdf": "pdf",
    **{ext: "image" for ext in IMAGE_EXTENSIONS},
    **{ext: "txt" for ext in TEXT_EXTENSIONS},
    ".docx": "docx",
    ".pptx": "pptx",
    ".xlsx": "xlsx",
    ".odt": "odt",
    ".odp": "odp",
    ".ods": "ods",
}


# ─────────────────────────────────────────────────────────────────────────────
# Utilidades internas
# ─────────────────────────────────────────────────────────────────────────────


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _cache_dir() -> Path:
    """Carpeta de conversiones temporales de LibreOffice."""
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
    root = Path(base) if base else Path.home()
    return root / "RanchGeek" / "print_cache"


def _tenths(part: int, total: int) -> int:
    """Porcentaje en décimas (0..1000) de `part` sobre `total`."""
    if total <= 0:
        return 0
    return max(0, min(1000, int(round(part * 1000.0 / total))))


def _percentages(white_px: int, color_px: int, total_px: int) -> tuple[float, float, float]:
    """Devuelve (color%, tinta%, blanco%) garantizando suma exacta de 100,0."""
    color_t = _tenths(color_px, total_px)
    white_t = min(_tenths(white_px, total_px), 1000 - color_t)
    ink_t = 1000 - white_t - color_t
    return round(color_t / 10.0, 1), round(ink_t / 10.0, 1), round(white_t / 10.0, 1)


def _classify_image(image: Any) -> tuple[float, float, float]:
    """Clasifica una imagen Pillow y devuelve (color%, tinta%, blanco%)."""
    rgb = image.convert("RGB")
    total = int(rgb.width) * int(rgb.height)
    if total <= 0:
        return 0.0, 0.0, 100.0
    # Tope de muestreo: una foto de 24 MP no necesita analizarse entera.
    if total > 4_000_000:
        ratio = (4_000_000.0 / total) ** 0.5
        rgb = rgb.resize(
            (max(1, int(rgb.width * ratio)), max(1, int(rgb.height * ratio))),
            getattr(getattr(Image, "Resampling", Image), "BOX"),
        )
        total = int(rgb.width) * int(rgb.height)
        if total <= 0:
            return 0.0, 0.0, 100.0
    red, green, blue = rgb.split()
    darkest = ImageChops.darker(ImageChops.darker(red, green), blue)
    lightest = ImageChops.lighter(ImageChops.lighter(red, green), blue)
    spread = ImageChops.subtract(lightest, darkest)
    white_px = int(sum(darkest.histogram()[WHITE_MIN:]))
    color_px = int(sum(spread.histogram()[COLOR_DELTA + 1 :]))
    color_px = min(color_px, total)
    white_px = min(white_px, total - color_px)
    return _percentages(white_px, color_px, total)


def _blank_page_number(page_number: int) -> dict[str, Any]:
    """Entrada de página 100 % blanca."""
    return {"page": page_number, "color": 0.0, "black": 0.0, "white": 100.0, "size_mm": [0.0, 0.0]}


def _base_result(path: Path, kind: str) -> dict[str, Any]:
    """Resultado base de análisis (ok=False hasta que se complete)."""
    stat = None
    try:
        stat = path.stat()
    except OSError:
        _LOG.debug("No se pudo leer el tamaño de %s", path, exc_info=True)
    return {
        "ok": False,
        "error": None,
        "filename": path.name,
        "path": str(path),
        "render_path": None,
        "kind": kind,
        "pages": [],
        "total_pages": 0,
        "has_color": False,
        "color_pages": 0,
        "duplex_capable": False,
        "coverage_estimated": False,
        "truncated": False,
        "warnings": [],
        "analyzed_at": _now_iso(),
        "size_bytes": int(stat.st_size) if stat else 0,
        "mtime": float(stat.st_mtime) if stat else 0.0,
        "analysis_dpi": ANALYSIS_DPI,
    }


def _fail(result: dict[str, Any], message: str) -> dict[str, Any]:
    """Marca el resultado como fallido con un mensaje legible."""
    result["ok"] = False
    result["error"] = message
    result["pages"] = []
    result["total_pages"] = 0
    return result


def _finish_pages(result: dict[str, Any]) -> dict[str, Any]:
    """Completa los campos derivados a partir de `pages`."""
    pages: list[dict[str, Any]] = result["pages"]
    result["ok"] = True
    result["total_pages"] = len(pages)
    color_pages = [page for page in pages if float(page.get("color") or 0.0) >= 0.1]
    result["color_pages"] = len(color_pages)
    result["has_color"] = bool(color_pages)
    sizes = {tuple(round(float(v), 0) for v in (page.get("size_mm") or [0, 0])) for page in pages}
    sizes.discard((0.0, 0.0))
    result["duplex_capable"] = len(sizes) <= 1
    return result


# ─────────────────────────────────────────────────────────────────────────────
# Conversión con LibreOffice
# ─────────────────────────────────────────────────────────────────────────────


def _find_soffice() -> str | None:
    """Busca `soffice` en PATH y en las rutas típicas de LibreOffice."""
    found = shutil.which("soffice") or shutil.which("soffice.exe")
    if found:
        return found
    candidates = [
        Path(os.environ.get("PROGRAMFILES", r"C:\Program Files")) / "LibreOffice" / "program" / "soffice.exe",
        Path(os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")) / "LibreOffice" / "program" / "soffice.exe",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    return None


def _convert_to_pdf(path: Path, warnings: list[str]) -> Path | None:
    """Convierte DOCX/PPTX/XLSX a PDF con LibreOffice y lo cachea."""
    soffice = _find_soffice()
    if soffice is None:
        return None
    try:
        stat = path.stat()
    except OSError:
        return None
    digest = hashlib.sha1(
        f"{path.resolve()}|{stat.st_mtime_ns}|{stat.st_size}".encode("utf-8", "ignore")
    ).hexdigest()[:16]
    cache_dir = _cache_dir()
    target = cache_dir / f"{digest}.pdf"
    if target.is_file() and target.stat().st_mtime >= stat.st_mtime:
        return target
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
    except OSError:
        _LOG.warning("No se pudo crear la carpeta de conversión %s", cache_dir, exc_info=True)
        return None
    temp_dir = cache_dir / f"tmp-{digest}"
    try:
        temp_dir.mkdir(parents=True, exist_ok=True)
        command = [
            soffice,
            "--headless",
            "--norestore",
            "--nolockcheck",
            "--convert-to",
            "pdf",
            "--outdir",
            str(temp_dir),
            str(path),
        ]
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=SOFFICE_TIMEOUT_S,
            creationflags=_CREATE_NO_WINDOW if os.name == "nt" else 0,
            check=False,
        )
        produced = temp_dir / f"{path.stem}.pdf"
        if completed.returncode != 0 or not produced.is_file():
            warnings.append(
                "LibreOffice no pudo convertir el archivo; probá otra vez o pasalo a PDF."
            )
            _LOG.warning(
                "Conversión a PDF falló (%s): %s", path.name, (completed.stderr or "")[:300]
            )
            return None
        os.replace(produced, target)
        return target
    except (OSError, subprocess.SubprocessError):
        _LOG.error("Error convirtiendo %s a PDF", path, exc_info=True)
        return None
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


# ─────────────────────────────────────────────────────────────────────────────
# Analizadores por tipo
# ─────────────────────────────────────────────────────────────────────────────


def _analyze_pdf(path: Path, max_pages: int, dpi: int) -> dict[str, Any]:
    """Analiza un PDF renderizando cada página a `dpi`."""
    result = _base_result(path, "pdf")
    if pymupdf is None:
        return _analyze_pdf_fallback(path, max_pages)
    try:
        document = pymupdf.open(str(path))
    except Exception:  # noqa: BLE001 - PDF roto o no soportado
        _LOG.warning("No se pudo abrir el PDF %s", path, exc_info=True)
        return _fail(result, "El PDF no se pudo abrir (¿está dañado o protegido?)")
    try:
        if getattr(document, "needs_pass", False):
            return _fail(result, "El PDF está protegido con contraseña: pedí una copia sin clave.")
        total = int(document.page_count)
        if total <= 0:
            return _fail(result, "El PDF no tiene páginas.")
        if total > max_pages:
            return _fail(
                result,
                f"El documento tiene {total} páginas y el máximo por trabajo es {max_pages}. "
                "Dividilo en partes más chicas.",
            )
        pages: list[dict[str, Any]] = []
        for index in range(total):
            page = document.load_page(index)
            rect = page.rect
            width_mm = round(float(rect.width) * 25.4 / 72.0, 1)
            height_mm = round(float(rect.height) * 25.4 / 72.0, 1)
            pixmap = page.get_pixmap(dpi=dpi, alpha=False)
            image = Image.open(io.BytesIO(pixmap.tobytes("png")))
            color, ink, white = _classify_image(image)
            pages.append(
                {
                    "page": index + 1,
                    "color": color,
                    "black": ink,
                    "white": white,
                    "size_mm": [width_mm, height_mm],
                }
            )
        result["pages"] = pages
        return _finish_pages(result)
    except Exception:  # noqa: BLE001 - una página rota no debe romper todo el análisis
        _LOG.error("Fallo analizando el PDF %s", path, exc_info=True)
        return _fail(result, "No se pudo analizar el PDF (archivo dañado).")
    finally:
        try:
            document.close()
        except Exception:  # noqa: BLE001
            _LOG.debug("No se pudo cerrar el PDF %s", path, exc_info=True)


def _analyze_pdf_fallback(path: Path, max_pages: int) -> dict[str, Any]:
    """Analiza un PDF sin PyMuPDF: pypdf + heurística de operadores de color."""
    result = _base_result(path, "pdf")
    result["coverage_estimated"] = True
    result["warnings"].append(
        "PyMuPDF no está instalado: la cobertura es estimada (pypdf). "
        "Instalá 'pymupdf' para un cálculo exacto."
    )
    try:
        from pypdf import PdfReader  # type: ignore
    except Exception:  # noqa: BLE001
        return _fail(
            result,
            "Faltan 'pymupdf' y 'pypdf' para analizar PDF. Instalá las dependencias del cliente.",
        )
    try:
        reader = PdfReader(str(path))
        if reader.is_encrypted:
            return _fail(result, "El PDF está protegido con contraseña: pedí una copia sin clave.")
        total = len(reader.pages)
        if total <= 0:
            return _fail(result, "El PDF no tiene páginas.")
        if total > max_pages:
            return _fail(
                result,
                f"El documento tiene {total} páginas y el máximo por trabajo es {max_pages}.",
            )
        pages: list[dict[str, Any]] = []
        color_operators = (b" rg", b" RG", b" k", b" K", b" sc", b" scn", b" sh")
        for index, page in enumerate(reader.pages):
            width_mm, height_mm = _pypdf_size_mm(page)
            data = b""
            try:
                contents = page.get_contents()
                if contents is not None:
                    data = contents.get_data() or b""
            except Exception:  # noqa: BLE001
                data = b""
            is_color = any(operator in data for operator in color_operators)
            if is_color:
                pages.append(
                    {
                        "page": index + 1,
                        "color": 15.0,
                        "black": 10.0,
                        "white": 75.0,
                        "size_mm": [width_mm, height_mm],
                    }
                )
            else:
                pages.append(
                    {
                        "page": index + 1,
                        "color": 0.0,
                        "black": 10.0,
                        "white": 90.0,
                        "size_mm": [width_mm, height_mm],
                    }
                )
        result["pages"] = pages
        return _finish_pages(result)
    except Exception:  # noqa: BLE001
        _LOG.error("Fallo analizando el PDF con pypdf %s", path, exc_info=True)
        return _fail(result, "No se pudo analizar el PDF (archivo dañado).")


def _pypdf_size_mm(page: Any) -> tuple[float, float]:
    """Tamaño de la página en mm a partir del mediabox de pypdf."""
    try:
        box = page.mediabox
        width = float(box.width) * 25.4 / 72.0
        height = float(box.height) * 25.4 / 72.0
        return round(width, 1), round(height, 1)
    except Exception:  # noqa: BLE001
        return 210.0, 297.0


def _analyze_image(path: Path) -> dict[str, Any]:
    """Analiza una imagen (una sola página)."""
    result = _base_result(path, "image")
    if Image is None:
        return _fail(result, "Falta Pillow para analizar imágenes. Instalá las dependencias.")
    try:
        with Image.open(path) as opened:
            opened.load()
            image = opened.convert("RGB")
            dpi = opened.info.get("dpi") or (96, 96)
            try:
                dpi_x = float(dpi[0]) if dpi[0] else 96.0
                dpi_y = float(dpi[1]) if dpi[1] else 96.0
            except (TypeError, ValueError, IndexError):
                dpi_x = dpi_y = 96.0
            width_mm = round(image.width / max(1.0, dpi_x) * 25.4, 1)
            height_mm = round(image.height / max(1.0, dpi_y) * 25.4, 1)
            color, ink, white = _classify_image(image)
    except Exception:  # noqa: BLE001
        _LOG.error("No se pudo analizar la imagen %s", path, exc_info=True)
        return _fail(result, "No se pudo abrir la imagen (formato no soportado o dañada).")
    result["pages"] = [
        {
            "page": 1,
            "color": color,
            "black": ink,
            "white": white,
            "size_mm": [width_mm, height_mm],
        }
    ]
    return _finish_pages(result)


def _analyze_text(path: Path) -> dict[str, Any]:
    """Estima páginas y cobertura de un archivo de texto plano."""
    result = _base_result(path, "txt")
    result["coverage_estimated"] = True
    try:
        raw = path.read_bytes()
    except OSError:
        return _fail(result, "No se pudo leer el archivo de texto.")
    text = None
    for encoding in ("utf-8", "cp1252", "latin-1"):
        try:
            text = raw.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        return _fail(result, "No se pudo decodificar el archivo de texto.")
    lines = text.splitlines()
    total_pages = max(1, (len(lines) + TXT_LINES_PER_PAGE - 1) // TXT_LINES_PER_PAGE)
    if total_pages > MAX_PAGES:
        return _fail(
            result,
            f"El archivo estima {total_pages} páginas y el máximo por trabajo es {MAX_PAGES}.",
        )
    pages: list[dict[str, Any]] = []
    for index in range(total_pages):
        start = index * TXT_LINES_PER_PAGE
        chunk = lines[start : start + TXT_LINES_PER_PAGE]
        characters = sum(len(line) for line in chunk)
        if not chunk or characters == 0:
            pages.append(_blank_page_number(index + 1))
            continue
        ink = round(min(30.0, 3.0 + characters / 400.0), 1)
        pages.append(
            {
                "page": index + 1,
                "color": 0.0,
                "black": ink,
                "white": round(100.0 - ink, 1),
                "size_mm": [210.0, 297.0],
            }
        )
    result["pages"] = pages
    result["warnings"].append(
        "Archivo de texto: páginas y cobertura son estimadas (55 líneas por página)."
    )
    return _finish_pages(result)


def _analyze_convertible(path: Path, kind: str, max_pages: int, dpi: int) -> dict[str, Any]:
    """Convierte DOCX/PPTX/XLSX a PDF con LibreOffice y analiza el resultado."""
    result = _base_result(path, kind)
    converted = _convert_to_pdf(path, result["warnings"])
    if converted is None:
        return _fail(
            result,
            "No se pudo convertir el archivo para imprimir. Convertí el archivo a PDF "
            "(o instalá LibreOffice en esta PC).",
        )
    analysis = _analyze_pdf(converted, max_pages, dpi)
    if not analysis.get("ok"):
        result["error"] = analysis.get("error")
        return result
    analysis = dict(analysis)
    analysis["filename"] = path.name
    analysis["path"] = str(path)
    analysis["render_path"] = str(converted)
    analysis["kind"] = kind
    analysis["warnings"] = result["warnings"] + list(analysis.get("warnings") or [])
    analysis["mtime"] = result["mtime"]
    analysis["size_bytes"] = result["size_bytes"]
    analysis["analyzed_at"] = result["analyzed_at"]
    return analysis


# ─────────────────────────────────────────────────────────────────────────────
# API pública
# ─────────────────────────────────────────────────────────────────────────────


def analyze(path: str | Path, *, max_pages: int = MAX_PAGES, dpi: int = ANALYSIS_DPI) -> dict[str, Any]:
    """Analiza un archivo y devuelve cobertura por página y metadatos.

    Nunca lanza: cualquier error se reporta como `ok=False` + `error`.

    Returns:
        dict con `ok`, `filename`, `kind`, `pages` (lista de
        `{page, color, black, white, size_mm}`), `total_pages`, `has_color`,
        `color_pages`, `duplex_capable`, `coverage_estimated`, `warnings`,
        `render_path` (PDF temporal si hubo conversión) y datos del archivo.
    """
    try:
        file_path = Path(path).expanduser()
    except (TypeError, ValueError):
        return _fail(_base_result(Path("archivo-desconocido"), "unknown"), "Ruta inválida.")
    extension = file_path.suffix.lower()
    kind = _KIND_BY_EXT.get(extension, "unknown")
    if not file_path.is_file():
        return _fail(_base_result(file_path, kind), f"No existe el archivo: {file_path.name}")
    try:
        size = file_path.stat().st_size
    except OSError:
        return _fail(_base_result(file_path, kind), "No se pudo leer el archivo.")
    if size <= 0:
        return _fail(_base_result(file_path, kind), "El archivo está vacío.")
    if size > MAX_FILE_BYTES:
        return _fail(_base_result(file_path, kind), "El archivo es demasiado grande (máximo 200 MB).")

    try:
        if extension in PDF_EXTENSIONS:
            return _analyze_pdf(file_path, max_pages, dpi)
        if extension in IMAGE_EXTENSIONS:
            return _analyze_image(file_path)
        if extension in TEXT_EXTENSIONS:
            return _analyze_text(file_path)
        if extension in CONVERTIBLE_EXTENSIONS:
            return _analyze_convertible(file_path, kind, max_pages, dpi)
        return _fail(
            _base_result(file_path, kind),
            f"Formato no soportado ({extension or 'sin extensión'}). "
            "Se aceptan PDF, imágenes, TXT y documentos de Office.",
        )
    except Exception:  # noqa: BLE001 - contrato: analyze() nunca lanza
        _LOG.error("Fallo inesperado analizando %s", file_path, exc_info=True)
        return _fail(_base_result(file_path, kind), "No se pudo analizar el archivo.")


class AnalysisCache:
    """Caché en memoria de análisis (por ruta + mtime + tamaño)."""

    def __init__(self, *, ttl_s: float = 600.0, max_items: int = 16) -> None:
        self._lock = threading.RLock()
        self._ttl = max(30.0, float(ttl_s))
        self._max_items = max(2, int(max_items))
        self._items: dict[str, tuple[float, dict[str, Any]]] = {}

    def _key(self, path: Path) -> str:
        try:
            stat = path.stat()
            return f"{path.resolve()}|{stat.st_mtime_ns}|{stat.st_size}"
        except OSError:
            return str(path)

    def get(self, path: str | Path) -> dict[str, Any] | None:
        """Devuelve el análisis cacheado (copia) o None si no está o venció."""
        key = self._key(Path(path))
        with self._lock:
            entry = self._items.get(key)
            if entry is None:
                return None
            timestamp, analysis = entry
            if time.monotonic() - timestamp > self._ttl:
                self._items.pop(key, None)
                return None
            return copy.deepcopy(analysis)

    def put(self, path: str | Path, analysis: dict[str, Any]) -> None:
        """Guarda un análisis y poda la caché."""
        if not isinstance(analysis, dict) or not analysis.get("ok"):
            return
        key = self._key(Path(path))
        with self._lock:
            self._items[key] = (time.monotonic(), copy.deepcopy(analysis))
            if len(self._items) > self._max_items:
                oldest = min(self._items.items(), key=lambda item: item[1][0])[0]
                self._items.pop(oldest, None)

    def get_or_analyze(self, path: str | Path, **kwargs: Any) -> dict[str, Any]:
        """Devuelve el análisis cacheado o lo calcula y lo guarda."""
        cached = self.get(path)
        if cached is not None:
            return cached
        analysis = analyze(path, **kwargs)
        self.put(path, analysis)
        return analysis


    def clear(self) -> None:
        with self._lock:
            self._items.clear()
