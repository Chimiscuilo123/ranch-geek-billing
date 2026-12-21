"""Ventana de prueba tipo kiosko: registra clics para validar la inyección."""

from __future__ import annotations

import json
import pathlib
import tkinter as tk

LOG = pathlib.Path(__file__).with_name("target_clicks.jsonl")
LOG.write_text("", encoding="utf-8")

root = tk.Tk()
root.title("RanchGeek Kiosk Test")
root.geometry("900x600+120+120")
root.configure(bg="#0b0f14")

title = tk.Label(root, text="KIOSK TEST", font=("Segoe UI", 42, "bold"), fg="#e8eef7", bg="#0b0f14")
title.pack(pady=(60, 10))
sub = tk.Label(root, text="Ventana aislada de prueba de control remoto", font=("Segoe UI", 14), fg="#93a4bd", bg="#0b0f14")
sub.pack()
count = tk.Label(root, text="clics: 0", font=("Segoe UI", 22, "bold"), fg="#4ade80", bg="#0b0f14")
count.pack(pady=(30, 6))
last = tk.Label(root, text="último: —", font=("Consolas", 14), fg="#f59e0b", bg="#0b0f14")
last.pack()
key = tk.Label(root, text="tecla: —", font=("Consolas", 14), fg="#60a5fa", bg="#0b0f14")
key.pack(pady=(6, 0))

state = {"clicks": 0}


def log_event(payload: dict) -> None:
    with LOG.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(payload, ensure_ascii=False) + "\n")


def on_click(ev):
    state["clicks"] += 1
    count.config(text=f"clics: {state['clicks']}")
    last.config(text=f"último: x={ev.x_root} y={ev.y_root}")
    log_event({"type": "click", "x": ev.x_root, "y": ev.y_root, "button": ev.num})


def on_key(ev):
    key.config(text=f"tecla: {ev.keysym} ({ev.keycode})")
    log_event({"type": "key", "keysym": ev.keysym, "keycode": ev.keycode})


root.bind("<Button-1>", on_click)
root.bind("<Button-3>", on_click)
root.bind("<Key>", on_key)
root.after(300, lambda: (root.lift(), root.focus_force()))
root.mainloop()
