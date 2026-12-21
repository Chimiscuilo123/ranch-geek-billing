"""Diario local de sesión: recupera el acceso ya otorgado si el servidor cae.

El servidor sigue siendo la fuente de verdad del tiempo, la tarifa y el saldo.
Este archivo solo guarda el estado mínimo que permite que una estación no
pierda la sesión en curso durante un corte de red. La escritura es atómica
(tmp + `os.replace`) para que un corte de luz no deje un JSON a medias, y
ningún método relanza excepciones: el host debe arrancar aunque el disco falle.
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
from pathlib import Path
from typing import Any

__all__ = ["SessionJournal", "default_journal_path", "SESSION_FILENAME"]

SESSION_FILENAME = "session.json"
_APP_DIR = "RanchGeekBilling"
_LOG = logging.getLogger("host.journal")


def default_journal_path() -> Path:
    """Ruta por defecto: %LOCALAPPDATA%\\RanchGeekBilling\\sessions\\session.json."""
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
    root = Path(base) if base else Path.home()
    return root / _APP_DIR / "sessions" / SESSION_FILENAME


class SessionJournal:
    """Guarda una única instantánea de sesión por PC (dict JSON arbitrario)."""

    def __init__(self, path: str | Path | None = None) -> None:
        self.path: Path = Path(path) if path is not None else default_journal_path()

    # ── API pública ────────────────────────────────────────────────────────

    def save(self, data: dict[str, Any]) -> bool:
        """Escribe `data` de forma atómica. Devuelve True si quedó en disco.

        Nunca lanza: si el JSON no es serializable o el disco falla, registra
        el error y devuelve False.
        """
        if not isinstance(data, dict):
            _LOG.error("SessionJournal.save esperaba dict, recibió %s", type(data).__name__)
            return False

        temp_path: Path | None = None
        try:
            payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(
                "w", encoding="utf-8", dir=self.path.parent, delete=False
            ) as handle:
                temp_path = Path(handle.name)
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp_path, self.path)
            return True
        except Exception:  # noqa: BLE001 - contrato: save() nunca debe lanzar
            _LOG.error("No se pudo guardar el diario de sesión en %s", self.path, exc_info=True)
            return False
        finally:
            if temp_path is not None and temp_path.exists():
                try:
                    temp_path.unlink()
                except OSError:
                    _LOG.debug("No se pudo borrar el temporal %s", temp_path, exc_info=True)

    def load(self) -> dict[str, Any] | None:
        """Lee el diario. Devuelve None si no existe, está roto o no es un dict."""
        try:
            raw = self.path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return None
        except OSError:
            _LOG.error("No se pudo leer el diario de sesión %s", self.path, exc_info=True)
            return None
        try:
            data = json.loads(raw)
        except ValueError:
            _LOG.warning("Diario de sesión corrupto en %s; se ignora", self.path, exc_info=True)
            return None
        if not isinstance(data, dict):
            _LOG.warning("Diario de sesión con formato inesperado en %s; se ignora", self.path)
            return None
        return data

    def clear(self) -> None:
        """Borra el diario (cierre de sesión / logout). No lanza."""
        try:
            self.path.unlink(missing_ok=True)
        except OSError:
            _LOG.error("No se pudo borrar el diario de sesión %s", self.path, exc_info=True)

    def exists(self) -> bool:
        """True si hay un diario en disco (sin validar su contenido)."""
        try:
            return self.path.is_file()
        except OSError:
            return False
