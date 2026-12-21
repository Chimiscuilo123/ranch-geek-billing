"""Punto de entrada congelado del CLIENTE Ranch-Geek (kiosco + WebView2 + menú).

Fija ``RANCHGEEK_HOME`` a la carpeta del .exe: ahí quedan `ui/`, `config/`,
`logs/`, `remote_monitor/` y el estado local (journal, impresión, juegos).
"""

from __future__ import annotations

import os
import sys
from pathlib import Path


def _application_dir() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[2] / "Cliente"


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

# La cubierta se crea antes de importar FastAPI/uvicorn/pywebview: así el
# escritorio de Windows nunca queda a la vista mientras arranca la UI.
# Solo la crea la instancia PRINCIPAL: las instancias de más (vigilante,
# Userinit, Run) salen enseguida y no deben pintar nada.
def _primary_instance() -> bool:
    try:
        import ctypes

        SYNCHRONIZE = 0x00100000
        handle = ctypes.windll.kernel32.OpenMutexW(SYNCHRONIZE, False,
                                                  "Local\\RanchGeekClientWebView2")
        if handle:
            ctypes.windll.kernel32.CloseHandle(handle)
            return False
        return True
    except Exception:  # noqa: BLE001
        return True


_cover = None
# Si lo lanzó RanchGeekBoot.exe, la pantalla de inicio ya está puesta.
_from_stub = bool(os.environ.get("RANCHGEEK_BOOT_STUB"))
try:
    if not _from_stub and _primary_instance():
        from host.cover import show_cover  # noqa: E402

        _cover = show_cover()
except Exception:  # noqa: BLE001 - sin cubierta el cliente arranca igual
    _cover = None

from host.main import main  # noqa: E402  (importar después de fijar rutas)


if __name__ == "__main__":
    raise SystemExit(main())
