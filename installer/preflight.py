"""Preflight de Ranch-Geek: se ejecuta antes de compilar el instalador.

Bloquea la compilación si algo está roto. Comprueba, en este orden:

1. Sintaxis de todo el Python (incluye los entrypoints de PyInstaller).
2. Importación real de los módulos críticos del cliente y del servidor.
3. Invariantes del kiosco (bloqueo al frente, dashboard al fondo, métodos).
4. Sintaxis de todos los JS con ``node --check``.
5. Rutas críticas presentes en la app FastAPI.
6. Base de datos SQLite legible.

Salida: código 0 si todo está bien; 1 con la lista de fallos.
"""

from __future__ import annotations

import ast
import json
import pathlib
import shutil
import sqlite3
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
VENV_PY = ROOT / "Server" / ".venv" / "Scripts" / "python.exe"
PY = str(VENV_PY) if VENV_PY.is_file() else sys.executable

failures: list[str] = []
checks = 0


def ok() -> None:
    global checks
    checks += 1


def fail(message: str) -> None:
    failures.append(message)


def py_files() -> list[pathlib.Path]:
    out: list[pathlib.Path] = []
    for base in ("Server", "Cliente", "Administrador", "installer/entries"):
        for path in (ROOT / base).rglob("*.py"):
            parts = set(path.parts)
            if ".venv" in parts or "__pycache__" in parts or "build" in parts:
                continue
            out.append(path)
    return out


def check_python_syntax() -> None:
    for path in py_files():
        try:
            ast.parse(path.read_text(encoding="utf-8-sig"))
        except SyntaxError as exc:
            fail(f"sintaxis Python: {path.relative_to(ROOT)}:{exc.lineno} {exc.msg}")
        except OSError as exc:
            fail(f"no se pudo leer {path.relative_to(ROOT)}: {exc}")
        else:
            ok()


def run_python(code: str, timeout: int = 90) -> tuple[int, str]:
    proc = subprocess.run(
        [PY, "-c", code],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    return proc.returncode, (proc.stdout or "") + (proc.stderr or "")


def check_imports() -> None:
    client_code = """
import sys, pathlib
sys.path.insert(0, str(pathlib.Path('Cliente').resolve()))
import host.server, host.kiosk, host.games, host.commands, host.discovery
print('cliente ok')
"""
    code, out = run_python(client_code)
    if code == 0 and "cliente ok" in out:
        ok()
    else:
        fail("import del cliente falló:\n" + out.strip()[-1500:])

    server_code = """
import sys, pathlib
sys.path.insert(0, str(pathlib.Path('.').resolve()))
sys.path.insert(0, str(pathlib.Path('Server').resolve()))
import importlib
app_main = importlib.import_module('backend.main')
paths = set(app_main.app.openapi()['paths'].keys())
critical = [
    '/api/stations/',
    '/api/stations/{station_id}/heartbeat',
    '/api/stations/{station_id}/update-client',
    '/api/updates/package/status',
    '/api/game-accounts',
]
missing = [p for p in critical if p not in paths]
if missing:
    print('faltan rutas:', missing)
    raise SystemExit(1)
print('servidor ok', len(paths))
"""
    code, out = run_python(server_code)
    if code == 0 and "servidor ok" in out:
        ok()
    else:
        fail("import/rutas del servidor fallaron:\n" + out.strip()[-1500:])

    ws_source = (ROOT / "Server" / "backend" / "routes" / "ws.py").read_text(encoding="utf-8")
    for endpoint in ('@router.websocket("/ws/admin")', '/ws/client/{station_id}', '/ws/station/{station_id}'):
        if endpoint not in ws_source:
            fail(f"websocket del servidor: falta {endpoint}")
        else:
            ok()


def check_kiosk() -> None:
    source = (ROOT / "Cliente" / "host" / "kiosk.py").read_text(encoding="utf-8")
    required = (
        "def _apply_window_flags",
        "def set_fullscreen",
        "def set_cover",
        "def _apply_registry",
        "def _restore_registry",
        "def _apply_no_drives",
        "def _restore_no_drives",
        "def _start_hook_thread",
        "def _stop_hook_thread",
        "def _hook_loop",
        "def _hook_proc_fn",
        "def _is_blocked",
    )
    for name in required:
        if name not in source:
            fail(f"kiosco: falta {name}")
        else:
            ok()

    if "_monitor_rect(hwnd) if cover else _monitor_work_rect(hwnd)" not in source:
        fail("kiosco: set_fullscreen ya no distingue pantalla completa de área de trabajo")
    else:
        ok()
    if "if cover:" not in source or "_win_set_topmost(int(hwnd), True)" not in source:
        fail("kiosco: el bloqueo (cover) no queda al frente")
    else:
        ok()
    if "elif always_behind:" not in source or "_win_set_bottom(int(hwnd))" not in source:
        fail("kiosco: el dashboard ya no se manda al fondo")
    else:
        ok()

    smoke = """
import sys, pathlib
sys.path.insert(0, str(pathlib.Path('Cliente').resolve()))
from host.kiosk import KioskGuard
k = KioskGuard(enable_registry=False)
k.apply({'always_behind': True})
k.set_cover(True); k.set_cover(False); k.set_cover(None)
k.set_fullscreen(None, True); k.set_fullscreen(None, False)
print('kiosco ok')
"""
    code, out = run_python(smoke, timeout=45)
    if code == 0 and "kiosco ok" in out:
        ok()
    else:
        fail("kiosco: prueba de humo falló:\n" + out.strip()[-1200:])


def check_js() -> None:
    node = shutil.which("node")
    if not node:
        fail("node no está disponible: no se pudo validar el JavaScript")
        return
    for base in ("Administrador/ui", "Cliente/ui"):
        for path in (ROOT / base).rglob("*.js"):
            if "lang" in path.parts or "vendor" in path.parts:
                continue
            proc = subprocess.run(
                [node, "--check", str(path)], capture_output=True, text=True, timeout=60
            )
            if proc.returncode != 0:
                fail(f"JS inválido: {path.relative_to(ROOT)}\n{(proc.stderr or '').strip()[:800]}")
            else:
                ok()


def check_database() -> None:
    db = ROOT / "Server" / "cybercafe.db"
    if not db.is_file():
        fail("no existe Server/cybercafe.db")
        return
    try:
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        try:
            tables = {
                row[0]
                for row in con.execute("SELECT name FROM sqlite_master WHERE type='table'")
            }
        finally:
            con.close()
    except sqlite3.Error as exc:
        fail(f"base de datos ilegible: {exc}")
        return
    for table in ("stations", "clients", "sessions"):
        if table not in tables:
            fail(f"base de datos: falta la tabla {table}")
        else:
            ok()


def main() -> int:
    print("== Preflight Ranch-Geek ==")
    check_python_syntax()
    print(f"  python: {checks} archivos con sintaxis válida")
    check_imports()
    check_kiosk()
    check_js()
    check_database()

    if failures:
        print(f"\nFALLÓ el preflight ({len(failures)} problema(s)):")
        for item in failures:
            print("  -", item)
        return 1

    print(f"\nOK: {checks} comprobaciones pasaron.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
