"""Sandbox: ventana oscura con esquinas redondeadas DWM (estilo Win11).

Muestra dos "ventanas" (mini barra y compacto) sin barra de título, aplica
DWMWA_WINDOW_CORNER_PREFERENCE=DWMWCP_ROUND y un borde sutil, y guarda una
captura real del escritorio para revisar el resultado.
"""

from __future__ import annotations

import ctypes
import tkinter as tk
from ctypes import wintypes
from pathlib import Path

import PIL.ImageGrab

OUT = Path(__file__).resolve().parents[2] / "docs" / "capturas" / "rounded-windows.png"

DWMWA_WINDOW_CORNER_PREFERENCE = 33
DWMWA_BORDER_COLOR = 34
DWMWCP_ROUND = 2
DWM_WINDOW_CORNER_PREFERENCE = 33


def dwm_round(hwnd: int, color: int = 0x00555555) -> None:
    dwm = ctypes.windll.dwmapi
    pref = ctypes.c_int(DWMWCP_ROUND)
    dwm.DwmSetWindowAttribute(
        wintypes.HWND(hwnd), DWM_WINDOW_CORNER_PREFERENCE,
        ctypes.byref(pref), ctypes.sizeof(pref),
    )
    border = ctypes.c_uint(color)
    dwm.DwmSetWindowAttribute(
        wintypes.HWND(hwnd), DWMWA_BORDER_COLOR, ctypes.byref(border), ctypes.sizeof(border)
    )


def make_window(root: tk.Tk, title: str, w: int, h: int, x: int, y: int, body: str) -> tk.Toplevel:
    win = tk.Toplevel(root)
    win.title(title)
    win.overrideredirect(True)
    win.geometry(f"{w}x{h}+{x}+{y}")
    win.configure(bg="#0b0d12")
    label = tk.Label(
        win, text=body, bg="#0b0d12", fg="#e5e7eb",
        font=("Segoe UI", 11), justify="left", anchor="w", padx=16, pady=12,
    )
    label.pack(fill="both", expand=True)
    win.update_idletasks()
    hwnd = int(win.winfo_id())
    root_hwnd = ctypes.windll.user32.GetParent(hwnd)
    dwm_round(root_hwnd if root_hwnd else hwnd)
    win.attributes("-topmost", True)
    return win


def main() -> int:
    root = tk.Tk()
    root.withdraw()
    mini = make_window(
        root, "mini", 340, 84, 120, 120,
        "00:42:10  ·  PÚBLICO  ·  $3.50\n"
        "DESKTOP-3EKVKSJ  ·  Disponible        [Abrir menú]",
    )
    compact = make_window(
        root, "compact", 620, 360, 120, 240,
        "DESKTOP-3EKVKSJ\n\nPÚBLICO\n\n00:42:10 restantes\n\n$3.50\n\n"
        "El menú queda detrás del juego en modo compacto.",
    )
    root.update()
    root.after(900, lambda: (root.update(), capture(mini, compact)))
    root.after(1600, root.destroy)
    root.mainloop()
    return 0


def capture(mini: tk.Toplevel, compact: tk.Toplevel) -> None:
    mini.update_idletasks()
    compact.update_idletasks()
    x1 = 60
    y1 = 80
    x2 = 820
    y2 = 680
    img = PIL.ImageGrab.grab(bbox=(x1, y1, x2, y2), all_screens=True)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    img.save(OUT)
    print("captura:", OUT)


if __name__ == "__main__":
    raise SystemExit(main())
