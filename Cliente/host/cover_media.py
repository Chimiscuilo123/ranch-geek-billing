"""Medios de la cubierta de arranque (imagen o GIF animado).

Lee el archivo que el administrador configuró como "Pantalla de inicio" y que
el host guarda en ``<app>\\Boot\\startup.gif``. Usa Pillow para decodificar los
frames (incluido el GIF animado) y GDI (``StretchDIBits``) para pintarlos, así
la cubierta no depende de GDI+/COM.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path

log = logging.getLogger("host.cover_media")

_IMAGE_EXTS = (".gif", ".png", ".jpg", ".jpeg", ".webp", ".bmp")
_MAX_FRAMES = 400


def boot_dir() -> Path:
    """Carpeta Boot junto a la instalación (igual que el host)."""
    import sys

    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent.parent / "Boot"
    return Path(__file__).resolve().parents[2] / "Boot"


def media_file() -> Path | None:
    """Archivo de la pantalla de inicio, si existe y está habilitado."""
    folder = boot_dir()
    if not folder.is_dir():
        return None
    if (folder / "splash.off").is_file():
        return None
    preferred = folder / "startup.gif"
    if preferred.is_file() and preferred.stat().st_size > 0:
        return preferred
    for ext in _IMAGE_EXTS:
        candidate = folder / f"startup{ext}"
        if candidate.is_file() and candidate.stat().st_size > 0:
            return candidate
    for candidate in folder.iterdir():
        if candidate.suffix.lower() in _IMAGE_EXTS and candidate.is_file():
            return candidate
    # Sin pantalla de inicio configurada: se usa la imagen de marca (nunca negro).
    brand = folder / "brand.png"
    if brand.is_file() and brand.stat().st_size > 0:
        return brand
    return None


class _BITMAPINFOHEADER(__import__("ctypes").Structure):
    _fields_ = [
        ("biSize", __import__("ctypes").c_uint32),
        ("biWidth", __import__("ctypes").c_int32),
        ("biHeight", __import__("ctypes").c_int32),
        ("biPlanes", __import__("ctypes").c_uint16),
        ("biBitCount", __import__("ctypes").c_uint16),
        ("biCompression", __import__("ctypes").c_uint32),
        ("biSizeImage", __import__("ctypes").c_uint32),
        ("biXPelsPerMeter", __import__("ctypes").c_int32),
        ("biYPelsPerMeter", __import__("ctypes").c_int32),
        ("biClrUsed", __import__("ctypes").c_uint32),
        ("biClrImportant", __import__("ctypes").c_uint32),
    ]


class _BITMAPINFO(__import__("ctypes").Structure):
    _fields_ = [
        ("bmiHeader", _BITMAPINFOHEADER),
        ("bmiColors", __import__("ctypes").c_uint32 * 3),
    ]


class CoverMedia:
    """Frames RGB ya decodificados, listos para StretchDIBits."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.frames: list[bytes] = []
        self.delays: list[int] = []
        self.width = 0
        self.height = 0
        self._load()

    def _load(self) -> None:
        try:
            from PIL import Image, ImageSequence
        except Exception:  # noqa: BLE001 - sin Pillow no hay medios
            log.debug("Pillow no disponible para la cubierta", exc_info=True)
            return
        try:
            with Image.open(self.path) as image:
                self.width, self.height = image.size
                for index, frame in enumerate(ImageSequence.Iterator(image)):
                    if index >= _MAX_FRAMES:
                        break
                    rgb = frame.convert("RGB")
                    # StretchDIBits con BI_RGB espera BGR: si se manda RGB los
                    # colores se invierten (azul -> naranja).
                    r, g, b = rgb.split()
                    from PIL import Image as _Image
                    self.frames.append(_Image.merge("RGB", (b, g, r)).tobytes())
                    delay = int(frame.info.get("duration") or 0)
                    self.delays.append(max(30, min(2000, delay)) if delay else 100)
                    if not getattr(image, "is_animated", False):
                        break
            if not self.frames:
                return
            if not self.delays:
                self.delays = [100]
            log.info(
                "Cubierta: %s frames de %sx%s",
                len(self.frames), self.width, self.height,
            )
        except Exception:  # noqa: BLE001
            log.warning("No se pudo leer el medio de la cubierta", exc_info=True)
            self.frames = []

    @property
    def ok(self) -> bool:
        return bool(self.frames) and self.width > 0 and self.height > 0

    def frame_at(self, elapsed_ms: int) -> int:
        if len(self.frames) <= 1:
            return 0
        total = sum(self.delays) or 1
        position = elapsed_ms % total
        acc = 0
        for index, delay in enumerate(self.delays):
            acc += delay
            if position < acc:
                return index
        return len(self.frames) - 1

    def draw(self, user32, gdi32, hdc, screen_w: int, screen_h: int, elapsed_ms: int) -> bool:
        """Dibuja el frame actual cubriendo la pantalla (sin deformar)."""
        import ctypes
        from ctypes import wintypes

        if not self.ok:
            return False
        frame = self.frames[self.frame_at(elapsed_ms)]
        scale = max(screen_w / self.width, screen_h / self.height)
        draw_w = max(1, min(screen_w, int(self.width * scale)))
        draw_h = max(1, min(screen_h, int(self.height * scale)))
        x = (screen_w - draw_w) // 2
        y = (screen_h - draw_h) // 2

        # Fondo negro por si la imagen no cubre exactamente la pantalla.
        brush = gdi32.CreateSolidBrush(0x00000000)
        rc = wintypes.RECT(0, 0, screen_w, screen_h)
        user32.FillRect(hdc, ctypes.byref(rc), brush)
        gdi32.DeleteObject(brush)

        bmi = _BITMAPINFO()
        bmi.bmiHeader.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
        bmi.bmiHeader.biWidth = self.width
        bmi.bmiHeader.biHeight = -self.height  # top-down
        bmi.bmiHeader.biPlanes = 1
        bmi.bmiHeader.biBitCount = 24
        bmi.bmiHeader.biCompression = 0  # BI_RGB

        buf = (ctypes.c_char * len(frame)).from_buffer_copy(frame)
        gdi32.SetStretchBltMode(hdc, 4)  # HALFTONE
        gdi32.StretchDIBits(
            hdc,
            x, y, draw_w, draw_h,
            0, 0, self.width, self.height,
            ctypes.byref(buf),
            ctypes.byref(bmi),
            0,           # DIB_RGB_COLORS
            0x00CC0020,  # SRCCOPY
        )
        return True
