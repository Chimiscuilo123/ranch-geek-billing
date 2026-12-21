"""Verifica el redondeo DWM con los helpers reales del host (kiosk.py).

Crea una ventana WS_POPUP (como el compacto del cliente), le aplica
_dwm_set_corners(2) + _dwm_extend_frame(False) y guarda una captura.
"""

from __future__ import annotations

import ctypes
import sys
import tkinter as tk
from pathlib import Path

import PIL.ImageGrab

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "Cliente"))

from host import kiosk  # noqa: E402

OUT = ROOT / "docs" / "capturas" / "rounded-windows-kiosk.png"


def main() -> int:
    root = tk.Tk()
    root.withdraw()
    win = tk.Toplevel(root)
    win.overrideredirect(True)
    win.geometry("620x360+120+160")
    win.configure(bg="#0b0d12")
    tk.Label(
        win, text="Compacto · prueba de esquinas DWM\n\n00:42:10\n$3.50",
        bg="#0b0d12", fg="#e5e7eb", font=("Segoe UI", 12),
        justify="left", padx=20, pady=16,
    ).pack(fill="both", expand=True)
    win.update_idletasks()

    hwnd = int(win.winfo_id())
    top = ctypes.windll.user32.GetParent(hwnd) or hwnd
    kiosk._dwm_extend_frame(top, False)
    kiosk._dwm_set_corners(top, 2)
    win.attributes("-topmost", True)
    win.update()

    def shot() -> None:
        win.update()
        img = PIL.ImageGrab.grab(bbox=(60, 100, 820, 620), all_screens=True)
        OUT.parent.mkdir(parents=True, exist_ok=True)
        img.save(OUT)
        print("captura:", OUT)

    root.after(900, shot)
    root.after(1600, root.destroy)
    root.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
