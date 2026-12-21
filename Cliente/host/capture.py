"""Captura de pantalla en hilo propio, bajo demanda, con salida JPEG.

Se usa para el monitoreo remoto (administrador mirando la estación). Reglas:
- Mientras nadie pide frames (ventana de demanda vencida) el hilo duerme: una
  PC de cyber café no gasta CPU capturando al pedo.
- Solo se guarda el último frame: nunca se acumula latencia.
- Backend preferido: mss + OpenCV (rápido). Si no están, mss + Pillow, y si
  tampoco, Pillow `ImageGrab`. Sin ninguno de los dos el host sigue vivo y
  `start()` devuelve False.
"""

from __future__ import annotations

import io
import logging
import threading
import time
from typing import Any

__all__ = ["ScreenCapture"]

_LOG = logging.getLogger("host.capture")

# Modos de backend en orden de preferencia.
_MODE_MSS_CV2 = "mss+cv2"
_MODE_MSS_PIL = "mss+pillow"
_MODE_PIL = "pillow"
_MODE_NONE = "none"

_CREATE_NO_WINDOW = 0x08000000


class ScreenCapture:
    """Capturador JPEG con hilo daemon, cadencia configurable y demanda explícita."""

    def __init__(
        self,
        fps: float = 3.0,
        quality: int = 55,
        max_width: int = 1024,
        *,
        draw_cursor: bool = False,
    ) -> None:
        self._fps = self._clamp_fps(fps)
        self._quality = self._clamp_quality(quality)
        self._max_width = self._clamp_width(max_width)
        self._draw_cursor = bool(draw_cursor)

        self._stop = threading.Event()
        self._wake = threading.Event()
        self._thread: threading.Thread | None = None
        self._cond = threading.Condition()
        self._frame: bytes | None = None
        self._frame_size: tuple[int, int] = (0, 0)
        self._frame_seq = 0
        self._frame_at = 0.0
        self._demand_until = 0.0
        self._mode = ""
        self._last_error_log = 0.0

    # ── propiedades ────────────────────────────────────────────────────────

    @property
    def is_running(self) -> bool:
        """True si el hilo de captura está vivo."""
        thread = self._thread
        return thread is not None and thread.is_alive()

    @property
    def backend(self) -> str:
        """Backend detectado ('mss+cv2', 'mss+pillow', 'pillow' o 'none')."""
        return self._mode or "desconocido"

    @property
    def frame_size(self) -> tuple[int, int]:
        """(ancho, alto) del último frame capturado."""
        with self._cond:
            return self._frame_size

    # ── configuración ──────────────────────────────────────────────────────

    def configure(
        self,
        *,
        fps: float | None = None,
        quality: int | None = None,
        max_width: int | None = None,
        draw_cursor: bool | None = None,
    ) -> None:
        """Ajusta la captura en caliente (el hilo toma los valores nuevos)."""
        if fps is not None:
            self._fps = self._clamp_fps(fps)
        if quality is not None:
            self._quality = self._clamp_quality(quality)
        if max_width is not None:
            self._max_width = self._clamp_width(max_width)
        if draw_cursor is not None:
            self._draw_cursor = bool(draw_cursor)

    # ── ciclo de vida ──────────────────────────────────────────────────────

    def start(self) -> bool:
        """Arranca el hilo de captura. False si no hay backend disponible."""
        if self.is_running:
            return True
        self._stop.clear()
        self._mode = self._probe_backend()
        if self._mode == _MODE_NONE:
            _LOG.warning(
                "Sin backend de captura: instalá 'mss' y 'opencv-python' (o 'Pillow') "
                "para habilitar el monitoreo remoto"
            )
            return False
        self._thread = threading.Thread(
            target=self._capture_loop, name="ScreenCapture", daemon=True
        )
        self._thread.start()
        _LOG.info("Captura iniciada (backend=%s, fps=%.1f)", self._mode, self._fps)
        return True

    def stop(self, timeout: float = 3.0) -> None:
        """Detiene el hilo de captura y libera el backend. Idempotente."""
        self._stop.set()
        self._wake.set()
        with self._cond:
            self._cond.notify_all()
        thread = self._thread
        self._thread = None
        if thread is not None and thread.is_alive():
            thread.join(timeout=timeout)
            if thread.is_alive():
                _LOG.warning("El hilo de captura no terminó en %.1fs", timeout)
        with self._cond:
            self._frame = None
            self._frame_size = (0, 0)
        _LOG.info("Captura detenida")

    # ── consumo de frames ──────────────────────────────────────────────────

    def grab_jpeg(self, max_age_s: float | None = None) -> bytes | None:
        """Devuelve el último JPEG sin bloquear.

        Args:
            max_age_s: si se indica, descarta el frame cuando tiene más antigüedad
                (evita mostrar imágenes viejas en el visor remoto).
        """
        self._request_frames()
        with self._cond:
            frame = self._frame
            frame_at = self._frame_at
        if frame is None:
            return None
        if max_age_s is not None and (time.monotonic() - frame_at) > float(max_age_s):
            return None
        return frame


    # ── internos ───────────────────────────────────────────────────────────

    def _request_frames(self) -> None:
        """Marca demanda: mientras alguien pida frames, el hilo captura a fps."""
        window = max(2.0, 3.0 / self._fps)
        self._demand_until = time.monotonic() + window
        self._wake.set()

    def _capture_loop(self) -> None:
        """Bucle de captura: respeta fps, duerme si no hay demanda."""
        mss_instance: Any = None
        try:
            if self._mode.startswith("mss"):
                import mss as mss_module

                mss_instance = mss_module.mss()
            while not self._stop.is_set():
                now = time.monotonic()
                if now >= self._demand_until:
                    # Sin consumidores: dormir hasta que alguien pida frames.
                    self._wake.wait(timeout=0.5)
                    self._wake.clear()
                    continue
                started = time.monotonic()
                try:
                    frame = self._capture_once(mss_instance)
                except Exception:  # noqa: BLE001 - el hilo no puede morir en silencio
                    self._log_throttled("Fallo capturando pantalla", exc_info=True)
                    frame = None
                if frame is not None:
                    jpeg, width, height = frame
                    with self._cond:
                        self._frame = jpeg
                        self._frame_size = (width, height)
                        self._frame_seq += 1
                        self._frame_at = time.monotonic()
                        self._cond.notify_all()
                # Cadencia: esperar lo que falte del período, interrumpible.
                elapsed = time.monotonic() - started
                remaining = (1.0 / self._fps) - elapsed
                if remaining > 0:
                    self._stop.wait(remaining)
        except Exception:  # noqa: BLE001
            _LOG.exception("El hilo de captura terminó por un error inesperado")
        finally:
            if mss_instance is not None:
                try:
                    mss_instance.close()
                except Exception:  # noqa: BLE001
                    _LOG.debug("No se pudo cerrar el backend mss", exc_info=True)
        _LOG.debug("Hilo de captura finalizado")

    def _capture_once(self, mss_instance: Any) -> tuple[bytes, int, int] | None:
        """Captura un frame según el backend activo y lo codifica a JPEG."""
        if self._mode == _MODE_MSS_CV2:
            return self._grab_mss_cv2(mss_instance)
        if self._mode == _MODE_MSS_PIL:
            return self._grab_mss_pillow(mss_instance)
        if self._mode == _MODE_PIL:
            return self._grab_pillow()
        return None

    def _grab_mss_cv2(self, mss_instance: Any) -> tuple[bytes, int, int] | None:
        """Camino rápido: mss → numpy → OpenCV → JPEG."""
        import cv2
        import numpy as np

        monitor = mss_instance.monitors[1]
        shot = mss_instance.grab(monitor)
        width, height = int(shot.width), int(shot.height)
        image = cv2.cvtColor(np.array(shot), cv2.COLOR_BGRA2BGR)
        if self._draw_cursor:
            image = self._draw_cursor_cv2(image, monitor, width, height)
        if self._max_width and width > self._max_width:
            ratio = self._max_width / float(width)
            width = self._max_width
            height = max(1, round(height * ratio))
            image = cv2.resize(image, (width, height), interpolation=cv2.INTER_AREA)
        ok, encoded = cv2.imencode(
            ".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, self._quality]
        )
        if not ok:
            return None
        return encoded.tobytes(), width, height

    def _grab_mss_pillow(self, mss_instance: Any) -> tuple[bytes, int, int] | None:
        """mss + Pillow (sin OpenCV/numpy): mss entrega .rgb ya empaquetado."""
        from PIL import Image

        monitor = mss_instance.monitors[1]
        shot = mss_instance.grab(monitor)
        width, height = int(shot.width), int(shot.height)
        image = Image.frombytes("RGB", (width, height), shot.rgb)
        return self._encode_pillow(image)

    def _grab_pillow(self) -> tuple[bytes, int, int] | None:
        """Fallback puro Pillow (ImageGrab usa GDI por debajo en Windows)."""
        from PIL import ImageGrab

        image = ImageGrab.grab()
        return self._encode_pillow(image)

    def _encode_pillow(self, image: Any) -> tuple[bytes, int, int] | None:
        """Redimensiona si hace falta y devuelve el JPEG como bytes."""
        from PIL import Image

        width, height = image.size
        if self._max_width and width > self._max_width:
            ratio = self._max_width / float(width)
            width = self._max_width
            height = max(1, round(height * ratio))
            image = image.resize((width, height), Image.Resampling.LANCZOS)
        buffer = io.BytesIO()
        image.convert("RGB").save(buffer, format="JPEG", quality=self._quality)
        return buffer.getvalue(), width, height

    @staticmethod
    def _draw_cursor_cv2(image: Any, monitor: dict[str, int], width: int, height: int) -> Any:
        """Dibuja una flecha blanca en la posición real del cursor (solo cv2)."""
        try:
            import ctypes

            class _Point(ctypes.Structure):
                _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]

            point = _Point()
            if not ctypes.windll.user32.GetCursorPos(ctypes.byref(point)):
                return image
            import numpy as np

            x = int(point.x) - int(monitor["left"])
            y = int(point.y) - int(monitor["top"])
            if 0 <= x < width and 0 <= y < height:
                points = np.array(
                    [
                        [x, y],
                        [x + 12, y + 12],
                        [x + 7, y + 12],
                        [x + 10, y + 19],
                        [x + 7, y + 20],
                        [x + 4, y + 13],
                        [x, y + 17],
                    ],
                    dtype=np.int32,
                )
                import cv2

                cv2.fillPoly(image, [points], (255, 255, 255))
                cv2.polylines(image, [points], True, (0, 0, 0), 1, cv2.LINE_AA)
        except Exception:  # noqa: BLE001 - dibujar el cursor es cosmético
            _LOG.debug("No se pudo dibujar el cursor", exc_info=True)
        return image

    @staticmethod
    def _probe_backend() -> str:
        """Detecta el mejor backend instalado sin capturar todavía."""
        try:
            import mss  # noqa: F401
        except Exception:  # noqa: BLE001
            mss = None  # type: ignore[assignment]

        has_cv2 = False
        if mss is not None:
            try:
                import cv2  # noqa: F401
                import numpy  # noqa: F401

                has_cv2 = True
            except Exception:  # noqa: BLE001
                has_cv2 = False
        has_pil = False
        try:
            from PIL import Image  # noqa: F401

            has_pil = True
        except Exception:  # noqa: BLE001
            has_pil = False

        if mss is not None and has_cv2:
            return _MODE_MSS_CV2
        if mss is not None and has_pil:
            return _MODE_MSS_PIL
        if has_pil:
            return _MODE_PIL
        return _MODE_NONE

    def _log_throttled(self, message: str, *, exc_info: bool = False) -> None:
        """Evita llenar el log si la captura falla frame a frame."""
        now = time.monotonic()
        if now - self._last_error_log >= 10.0:
            self._last_error_log = now
            _LOG.error(message, exc_info=exc_info)

    # ── validaciones ───────────────────────────────────────────────────────

    @staticmethod
    def _clamp_fps(value: float) -> float:
        try:
            return min(30.0, max(0.5, float(value)))
        except (TypeError, ValueError):
            return 3.0

    @staticmethod
    def _clamp_quality(value: int) -> int:
        try:
            return min(95, max(10, int(value)))
        except (TypeError, ValueError):
            return 55

    @staticmethod
    def _clamp_width(value: int) -> int:
        try:
            return min(3840, max(320, int(value)))
        except (TypeError, ValueError):
            return 1024
