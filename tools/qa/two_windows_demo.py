"""Sandbox: dos ventanas WebView2 independientes (principal + compacto/mini).

Mide el tiempo de transición mostrar/ocultar y el costo de RAM, sin tocar el
cliente instalado. Uso:
    python tools/qa/two_windows_demo.py
"""

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path

import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "Cliente"))
from host.window import _load_webview  # noqa: E402

webview = _load_webview()
UI = Path(__file__).with_name("two_windows_demo.html")


def main() -> int:
    log = Path("tools/qa/two_windows_demo.log")
    lines: list[str] = []

    def note(message: str) -> None:
        lines.append(f"{time.strftime('%H:%M:%S')} {message}")
        log.write_text("\n".join(lines), encoding="utf-8")
        print(message, flush=True)

    main_win = webview.create_window(
        "main", UI.as_uri(), width=1200, height=800, resizable=True,
    )
    aux = webview.create_window(
        "aux", UI.as_uri() + "?mode=compact", width=420, height=700,
        frameless=True, resizable=False, hidden=True, on_top=False,
    )

    def run() -> None:
        time.sleep(3)
        note("arranque listo")
        for mode, size in (("compact", (420, 700)), ("mini", (340, 96)), ("normal", None)):
            t0 = time.perf_counter()
            if mode == "normal":
                aux.hide()
                main_win.show()
                main_win.maximize()
            else:
                main_win.hide()
                aux.resize(*size)
                aux.show()
                aux.evaluate_js(f"window.setMode && window.setMode('{mode}')")
            # Espera a que la ventana esté visible (máx. 1 s).
            deadline = time.perf_counter() + 1.0
            while time.perf_counter() < deadline:
                if mode == "normal" and main_win.events.shown.wait(0.01):
                    break
                time.sleep(0.01)
            note(f"modo {mode}: {int((time.perf_counter() - t0) * 1000)} ms")
            time.sleep(1.2)
        note("fin")
        webview.destroy_window(aux)
        webview.destroy_window(main_win)

    threading.Thread(target=run, daemon=True).start()
    webview.start(debug=False)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
