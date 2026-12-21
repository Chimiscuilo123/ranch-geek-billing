"""Centralized logging configuration for the backend."""

import logging
import os
import sys
from pathlib import Path


def _app_root() -> Path:
    """Raíz de datos: RANCHGEEK_HOME (modo congelado) o Server/."""
    env_home = os.environ.get("RANCHGEEK_HOME")
    if env_home:
        return Path(env_home).expanduser().resolve()
    return Path(__file__).resolve().parent.parent.parent


LOG_DIR = _app_root() / "logs"
LOG_DIR.mkdir(parents=True, exist_ok=True)

_FORMAT = "%(asctime)s [%(levelname)s] %(name)s: %(message)s"
_DATE_FORMAT = "%Y-%m-%d %H:%M:%S"


def _build_handler(stream) -> logging.StreamHandler:
    h = logging.StreamHandler(stream)
    h.setFormatter(logging.Formatter(_FORMAT, datefmt=_DATE_FORMAT))
    return h


def _build_file_handler(filename: str) -> logging.FileHandler:
    h = logging.FileHandler(LOG_DIR / filename, encoding="utf-8")
    h.setFormatter(logging.Formatter(_FORMAT, datefmt=_DATE_FORMAT))
    return h


def configure_logging(level: int = logging.INFO) -> None:
    """Call once at application startup to configure root + app loggers."""
    root = logging.getLogger()
    if root.handlers:
        return  # already configured

    root.setLevel(level)
    root.addHandler(_build_handler(sys.stdout))
    root.addHandler(_build_file_handler("app.log"))

    # Reduce noise from third-party libraries
    logging.getLogger("uvicorn.access").setLevel(logging.WARNING)
    logging.getLogger("sqlalchemy.engine").setLevel(logging.WARNING)
    logging.getLogger("httpx").setLevel(logging.WARNING)


def get_logger(name: str) -> logging.Logger:
    """Return a named logger. Call configure_logging() first at startup."""
    return logging.getLogger(name)
