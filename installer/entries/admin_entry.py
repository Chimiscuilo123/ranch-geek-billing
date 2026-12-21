"""Punto de entrada congelado del ADMINISTRADOR Ranch-Geek (pywebview + UI).

Fija ``RANCHGEEK_HOME`` a la carpeta del .exe para que `ui/`, `config/`,
`logs/` y el almacenamiento de WebView2 se resuelvan fuera de ``_internal``.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path


def _application_dir() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[2] / "Administrador"


def _bootstrap() -> Path:
    home = _application_dir()
    os.environ["RANCHGEEK_HOME"] = str(home)
    try:
        os.chdir(home)
    except OSError:
        pass
    if not getattr(sys, "frozen", False) and str(home) not in sys.path:
        sys.path.insert(0, str(home))
    return home


_bootstrap()

from host.main import main  # noqa: E402  (importar después de fijar rutas)


if __name__ == "__main__":
    raise SystemExit(main())
