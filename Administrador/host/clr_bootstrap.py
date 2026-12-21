"""Prepara pythonnet y pywebview para que .NET Framework pueda cargarlos.

Problema real: cuando la instalación vive en una unidad que Windows marca con
*zona Internet* (por ejemplo un disco secundario como ``G:``), .NET Framework
se niega a cargar ensamblados desde esa ruta y la ventana WebView2 no abre::

    RuntimeError: Failed to resolve Python.Runtime.Loader.Initialize
    FileLoadException: ... Microsoft.Web.WebView2.Core.dll ... operación no admitida

El síntoma para el usuario es que ``DEMO.bat`` / ``INICIAR.bat`` no abren la
ventana (el log dice "La ventana falló").  La causa de fondo es la política
``loadFromRemoteSources`` de .NET Framework.

Solución: copiar los paquetes ``pythonnet`` y ``webview`` a
``%LOCALAPPDATA%`` (disco del sistema, zona MyComputer) y poner esa copia
primero en ``sys.path``.  Así los ensamblados se cargan desde una ruta de
confianza sin tocar el Python del usuario ni la configuración del equipo.

Se debe llamar **antes** de importar ``webview``/``clr``.  Esta función no
importa los paquetes (importarlos dispararía la carga del runtime): solo los
localiza con ``find_spec`` y copia los archivos.
"""

from __future__ import annotations

import importlib.util
import logging
import os
import shutil
import sys
import tempfile
from pathlib import Path

__all__ = ["stage_pythonnet"]

log = logging.getLogger(__name__)

_STAGE_DIR = "pythonnet-runtime"
_ENV_OVERRIDE = "RANCHGEEK_PYTHONNET_STAGE"

# Paquete -> archivos que deben existir para considerar la copia completa.
_PACKAGES: dict[str, tuple[str, ...]] = {
    "pythonnet": ("__init__.py", "runtime/Python.Runtime.dll"),
    "webview": (
        "__init__.py",
        "lib/Microsoft.Web.WebView2.Core.dll",
        "lib/Microsoft.Web.WebView2.WinForms.dll",
    ),
}


def _system_drive() -> str:
    drive = (os.environ.get("SystemDrive") or "C:").rstrip("\\/")
    return (drive + "\\").lower()


def _stage_roots() -> list[Path]:
    """Carpetas candidatas para la copia, solo en el disco del sistema.

    Nunca se usa una carpeta relativa ni otro disco: copiar a la misma unidad
    "no confiable" no arreglaría nada y ensuciaría la instalación.
    """
    override = os.environ.get(_ENV_OVERRIDE)
    if override:
        return [Path(override).expanduser()]

    candidates: list[Path] = []
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
    if base:
        candidates.append(Path(base) / "RanchGeekBilling" / _STAGE_DIR)
    try:
        tmp = Path(tempfile.gettempdir())
        # tempfile cae al cwd si TEMP no es escribible; nunca usar el cwd
        # (ensuciaría la carpeta de la app y podría estar en otra unidad).
        if tmp.resolve() != Path.cwd().resolve():
            candidates.append(tmp / "RanchGeekBilling" / _STAGE_DIR)
    except OSError:
        pass
    programdata = os.environ.get("ProgramData")
    if programdata:
        candidates.append(Path(programdata) / "RanchGeekBilling" / _STAGE_DIR)
    system_drive = os.environ.get("SystemDrive") or "C:"
    candidates.append(Path(system_drive + "\\") / "RanchGeekRuntime" / _STAGE_DIR)
    profile = os.environ.get("USERPROFILE")
    if profile:
        candidates.append(
            Path(profile) / "AppData" / "Local" / "RanchGeekBilling" / _STAGE_DIR
        )

    system = Path(_system_drive())
    roots: list[Path] = []
    for candidate in candidates:
        try:
            if candidate.is_absolute() and candidate.drive.lower() == system.drive.lower():
                if candidate not in roots:
                    roots.append(candidate)
        except (OSError, ValueError):
            continue
    return roots


def _needs_copy(source: Path, target: Path, required: tuple[str, ...]) -> bool:
    """True si falta la copia o quedó de una versión distinta."""
    if not all((target / rel).is_file() for rel in required):
        return True
    try:
        for rel in required:
            if (target / rel).stat().st_size != (source / rel).stat().st_size:
                return True
    except OSError:
        return True
    return False


def _stage_package(name: str, required: tuple[str, ...]) -> Path | None:
    try:
        spec = importlib.util.find_spec(name)
    except (ImportError, ValueError):
        return None
    if spec is None or not spec.origin:
        return None

    source = Path(spec.origin).resolve().parent
    try:
        same_drive = source.drive.lower() == Path(_system_drive()).drive.lower()
    except (OSError, ValueError):
        same_drive = False
    if same_drive:
        return None

    for root in _stage_roots():
        target = root / name
        try:
            if _needs_copy(source, target, required):
                root.mkdir(parents=True, exist_ok=True)
                shutil.copytree(
                    source,
                    target,
                    dirs_exist_ok=True,
                    ignore=shutil.ignore_patterns("__pycache__"),
                )
        except OSError:
            log.debug("No se pudo copiar %s a %s", name, target, exc_info=True)
            continue
        if str(root) not in sys.path:
            sys.path.insert(0, str(root))
        log.info("%s preparado en %s (origen: %s)", name, target, source)
        return Path(root)

    log.warning("%s no se pudo preparar; se usa el original en %s", name, source)
    return None


def stage_pythonnet() -> Path | None:
    """Copia pythonnet/webview al disco del sistema si viven en otra unidad.

    Devuelve la carpeta agregada a ``sys.path`` o ``None`` si no hizo falta.
    No lanza: si algo falla, se sigue usando el paquete original.
    """
    if os.name != "nt":
        return None

    staged: Path | None = None
    for name, required in _PACKAGES.items():
        root = _stage_package(name, required)
        if root is not None:
            staged = root
    return staged
