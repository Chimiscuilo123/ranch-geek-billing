"""Registro (logging) del host nativo: archivo rotativo + consola opcional.

Todo el host escribe con `get_logger(...)`; nunca con `print()`. El archivo
rota a 5 MB y se conservan 5 copias, de modo que una PC de cyber café puede
estar meses encendida sin llenar el disco. `configure_logging()` es idempotente:
llamarla de nuevo reemplaza solo los handlers que puso este módulo.
"""

from __future__ import annotations

import logging
import logging.handlers
import sys
from pathlib import Path

__all__ = [
    "configure_logging",
    "get_logger",
    "set_level",
    "log_file",
    "LOG_MAX_BYTES",
    "LOG_BACKUPS",
]

LOG_MAX_BYTES = 5 * 1024 * 1024
LOG_BACKUPS = 5
LOG_FORMAT = "%(asctime)s %(levelname)-7s [%(name)s] %(message)s"
LOG_DATEFMT = "%Y-%m-%d %H:%M:%S"
_HANDLER_MARK = "_ranchgeek_host_handler"

_log_file: Path | None = None


def _drop_own_handlers(root: logging.Logger) -> None:
    """Quita los handlers de una configuración anterior de este módulo."""
    for handler in list(root.handlers):
        if getattr(handler, _HANDLER_MARK, False):
            try:
                root.removeHandler(handler)
                handler.close()
            except Exception:  # noqa: BLE001 - cerrar un handler nunca debe tumbar el host
                logging.getLogger(__name__).debug(
                    "No se pudo cerrar un handler previo de logging", exc_info=True
                )


def configure_logging(
    log_dir: str | Path,
    *,
    console: bool = True,
    level: int = logging.INFO,
    filename: str = "host.log",
) -> Path:
    """Configura el logging del host y devuelve la ruta del archivo.

    Args:
        log_dir: carpeta de logs (se crea si no existe).
        console: si es True agrega un handler a stderr (útil en `--dev`;
            se omite automáticamente si el proceso no tiene stderr, como pythonw).
        level: nivel mínimo global (INFO por defecto).
        filename: nombre del archivo de log dentro de `log_dir`.

    Returns:
        Ruta absoluta del archivo de log, incluso si no se pudo abrir
        (en ese caso solo queda el handler de consola).
    """
    global _log_file
    log_path = Path(log_dir) / filename
    root = logging.getLogger()
    _drop_own_handlers(root)
    root.setLevel(level)

    formatter = logging.Formatter(LOG_FORMAT, datefmt=LOG_DATEFMT)

    try:
        log_path.parent.mkdir(parents=True, exist_ok=True)
        file_handler = logging.handlers.RotatingFileHandler(
            log_path,
            maxBytes=LOG_MAX_BYTES,
            backupCount=LOG_BACKUPS,
            encoding="utf-8",
            delay=False,
        )
        file_handler.setFormatter(formatter)
        file_handler.setLevel(level)
        setattr(file_handler, _HANDLER_MARK, True)
        root.addHandler(file_handler)
    except OSError:
        logging.getLogger(__name__).warning(
            "No se pudo abrir el archivo de log %s; se sigue solo por consola",
            log_path,
            exc_info=True,
        )

    if console and sys.stderr is not None:
        stream_handler = logging.StreamHandler(stream=sys.stderr)
        stream_handler.setFormatter(formatter)
        stream_handler.setLevel(level)
        setattr(stream_handler, _HANDLER_MARK, True)
        root.addHandler(stream_handler)

    _log_file = log_path
    logging.getLogger(__name__).info("Logging configurado: %s (nivel=%s)", log_path, level)
    return log_path


def get_logger(name: str) -> logging.Logger:
    """Devuelve (creando si hace falta) el logger con `name`."""
    return logging.getLogger(name)


def set_level(level: int) -> None:
    """Cambia el nivel de los handlers de archivo/consola del host."""
    root = logging.getLogger()
    root.setLevel(level)
    for handler in root.handlers:
        if getattr(handler, _HANDLER_MARK, False):
            handler.setLevel(level)


def log_file() -> Path | None:
    """Ruta del archivo de log configurado (o None si aún no se configuró)."""
    return _log_file
