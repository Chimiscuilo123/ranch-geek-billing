"""Inyección de mouse/teclado para el control remoto (pynput).

Recibe los comandos que normaliza `MonitorClient` y los ejecuta sobre el
escritorio real. Incluye tres protecciones:

1. **Coordenadas acotadas**: se mapean desde el frame comprimido del stream al
   tamaño real de pantalla y se recortan a los límites del escritorio.
2. **Combinaciones peligrosas bloqueadas**: Win+L (bloquea la estación) y
   Ctrl+Alt+Supr (no inyectable, pero se descarta explícitamente) nunca se
   ejecutan; se lleva registro de teclas apretadas para detectarlas.
3. **Liberación limpia**: al desactivar/cerrar se sueltan todas las teclas y
   botones apretados para no dejar el escritorio "pegado".

Sin pynput instalado el host sigue arrancando: `available` es False y cada
comando devuelve False (se avisa una sola vez en el log).
"""

from __future__ import annotations

import ctypes
import logging
import platform
import threading
from typing import Any

__all__ = ["InputExecutor"]

_IS_WINDOWS = platform.system() == "Windows"
_LOG = logging.getLogger("host.input_ctl")

# Combinaciones que el control remoto nunca debe disparar.
_BANNED_COMBOS: tuple[frozenset[str], ...] = (
    frozenset({"win", "l"}),          # bloquear la estación
    frozenset({"ctrl", "alt", "delete"}),  # SAS: no inyectable y no deseable
)

# Alias normalizados de teclas especiales del protocolo.
_KEY_ALIASES = {
    "control": "ctrl",
    "ctrl_l": "ctrl",
    "ctrl_r": "ctrl",
    "shift_l": "shift",
    "shift_r": "shift",
    "alt_l": "alt",
    "alt_r": "alt",
    "alt_gr": "alt",
    "cmd": "win",
    "cmd_l": "win",
    "cmd_r": "win",
    "super": "win",
    "win_l": "win",
    "win_r": "win",
    "esc": "escape",
    "return": "enter",
    "del": "delete",
    "pgup": "page_up",
    "pgdn": "page_down",
    "spacebar": "space",
}

# Nombres canónicos de teclas especiales (los que expone pynput.Key).
_SPECIAL_KEYS = frozenset(
    {
        "alt",
        "backspace",
        "caps_lock",
        "ctrl",
        "delete",
        "down",
        "end",
        "enter",
        "escape",
        "f1",
        "f2",
        "f3",
        "f4",
        "f5",
        "f6",
        "f7",
        "f8",
        "f9",
        "f10",
        "f11",
        "f12",
        "home",
        "insert",
        "left",
        "page_down",
        "page_up",
        "right",
        "shift",
        "space",
        "tab",
        "up",
        "win",
    }
)

_BUTTON_NAMES = ("left", "right", "middle")


class InputExecutor:
    """Ejecutor de comandos de control remoto sobre el escritorio local."""

    def __init__(self, *, screen_size: tuple[int, int] | None = None, enabled: bool = True) -> None:
        self._lock = threading.RLock()
        self._enabled = bool(enabled)
        self._screen_size = screen_size
        self._mouse: Any = None
        self._keyboard: Any = None
        self._button_map: dict[str, Any] = {}
        self._key_map: dict[str, Any] = {}
        self._pressed_keys: set[str] = set()
        self._pressed_buttons: set[str] = set()
        self._import_failed = False

    # ── propiedades ────────────────────────────────────────────────────────

    @property
    def available(self) -> bool:
        """True si pynput se pudo cargar y hay controladores listos."""
        return self._ensure_backend()

    @property
    def enabled(self) -> bool:
        """Estado del interruptor de inyección (lo maneja el modo control)."""
        return self._enabled

    @enabled.setter
    def enabled(self, value: bool) -> None:
        self._enabled = bool(value)
        if not self._enabled:
            self.release_all()

    # ── backend pynput (import perezoso) ───────────────────────────────────

    def _ensure_backend(self) -> bool:
        """Carga pynput la primera vez. Devuelve False y avisa una vez si falta."""
        if self._mouse is not None and self._keyboard is not None:
            return True
        if self._import_failed:
            return False
        try:
            from pynput.keyboard import Controller as KeyboardController
            from pynput.keyboard import Key
            from pynput.mouse import Button
            from pynput.mouse import Controller as MouseController
        except Exception:  # noqa: BLE001 - dependencia opcional
            self._import_failed = True
            _LOG.warning(
                "pynput no disponible: el control remoto queda deshabilitado "
                "(instalá 'pynput' para habilitarlo)"
            )
            return False
        with self._lock:
            self._mouse = MouseController()
            self._keyboard = KeyboardController()
            self._button_map = {
                "left": Button.left,
                "right": Button.right,
                "middle": Button.middle,
            }
            self._key_map = {
                "alt": Key.alt,
                "backspace": Key.backspace,
                "caps_lock": Key.caps_lock,
                "ctrl": Key.ctrl,
                "delete": Key.delete,
                "down": Key.down,
                "end": Key.end,
                "enter": Key.enter,
                "escape": Key.esc,
                "f1": Key.f1,
                "f2": Key.f2,
                "f3": Key.f3,
                "f4": Key.f4,
                "f5": Key.f5,
                "f6": Key.f6,
                "f7": Key.f7,
                "f8": Key.f8,
                "f9": Key.f9,
                "f10": Key.f10,
                "f11": Key.f11,
                "f12": Key.f12,
                "home": Key.home,
                "insert": Key.insert,
                "left": Key.left,
                "page_down": Key.page_down,
                "page_up": Key.page_up,
                "right": Key.right,
                "shift": Key.shift,
                "space": Key.space,
                "tab": Key.tab,
                "up": Key.up,
                "win": Key.cmd,
            }
        _LOG.info("Control remoto habilitado (pynput cargado)")
        return True

    # ── dispatch ───────────────────────────────────────────────────────────

    def handle(self, command: dict[str, Any]) -> bool:
        """Ejecuta un comando normalizado por `MonitorClient`. Devuelve éxito.

        Tipos aceptados: mouse_move, mouse_down, mouse_up, mouse_click,
        scroll, key, key_down, key_up, text, release_all.
        """
        if not isinstance(command, dict):
            return False
        command_type = str(command.get("type", ""))
        if command_type == "release_all":
            self.release_all()
            return True
        if not self._enabled or not self._ensure_backend():
            return False

        try:
            if command_type == "mouse_move":
                return self.move(command.get("x", 0), command.get("y", 0), command)
            if command_type == "mouse_down":
                return self.mouse_down(command.get("x", 0), command.get("y", 0), command.get("button", "left"), command)
            if command_type == "mouse_up":
                return self.mouse_up(command.get("x", 0), command.get("y", 0), command.get("button", "left"), command)
            if command_type == "mouse_click":
                return self.click(
                    command.get("x", 0),
                    command.get("y", 0),
                    button=command.get("button", "left"),
                    double=bool(command.get("double", False)),
                    stream=command,
                )
            if command_type == "scroll":
                return self.scroll(
                    command.get("x", 0),
                    command.get("y", 0),
                    command.get("scroll_y", 0),
                    command,
                )
            if command_type == "key":
                return self.key_press(command.get("key", ""))
            if command_type == "key_down":
                return self.key_down(command.get("key", ""))
            if command_type == "key_up":
                return self.key_up(command.get("key", ""))
            if command_type == "text":
                return self.type_text(command.get("text", ""))
        except Exception:  # noqa: BLE001 - un fallo de inyección no debe tumbar el monitor
            _LOG.warning("Fallo ejecutando el comando %s", command_type, exc_info=True)
            return False

        _LOG.debug("Comando de control remoto no soportado: %s", command_type)
        return False

    # ── mouse ──────────────────────────────────────────────────────────────

    def move(self, x: int, y: int, stream: dict[str, Any] | None = None) -> bool:
        """Mueve el cursor a (x, y) del escritorio, acotado a la pantalla."""
        if not self._enabled or not self._ensure_backend():
            return False
        screen_x, screen_y = self._point(x, y, stream)
        try:
            with self._lock:
                self._mouse.position = (screen_x, screen_y)
            return True
        except Exception:  # noqa: BLE001
            _LOG.warning("No se pudo mover el mouse", exc_info=True)
            return False

    def click(
        self,
        x: int,
        y: int,
        button: str = "left",
        double: bool = False,
        stream: dict[str, Any] | None = None,
    ) -> bool:
        """Clic (simple o doble) en (x, y)."""
        if not self._enabled or not self._ensure_backend():
            return False
        screen_x, screen_y = self._point(x, y, stream)
        button_name = self._normalize_button(button)
        try:
            with self._lock:
                self._mouse.position = (screen_x, screen_y)
                self._mouse.click(self._button_map[button_name], 2 if double else 1)
            return True
        except Exception:  # noqa: BLE001
            _LOG.warning("No se pudo hacer clic con el mouse", exc_info=True)
            return False

    def mouse_down(
        self, x: int, y: int, button: str = "left", stream: dict[str, Any] | None = None
    ) -> bool:
        """Presiona un botón del mouse (para arrastrar)."""
        if not self._enabled or not self._ensure_backend():
            return False
        screen_x, screen_y = self._point(x, y, stream)
        button_name = self._normalize_button(button)
        try:
            with self._lock:
                self._mouse.position = (screen_x, screen_y)
                self._mouse.press(self._button_map[button_name])
                self._pressed_buttons.add(button_name)
            return True
        except Exception:  # noqa: BLE001
            _LOG.warning("No se pudo presionar el botón del mouse", exc_info=True)
            return False

    def mouse_up(
        self, x: int, y: int, button: str = "left", stream: dict[str, Any] | None = None
    ) -> bool:
        """Suelta un botón del mouse."""
        if not self._enabled or not self._ensure_backend():
            return False
        screen_x, screen_y = self._point(x, y, stream)
        button_name = self._normalize_button(button)
        try:
            with self._lock:
                self._mouse.position = (screen_x, screen_y)
                self._mouse.release(self._button_map[button_name])
                self._pressed_buttons.discard(button_name)
            return True
        except Exception:  # noqa: BLE001
            _LOG.warning("No se pudo soltar el botón del mouse", exc_info=True)
            return False

    def scroll(self, x: int, y: int, scroll_y: int, stream: dict[str, Any] | None = None) -> bool:
        """Rueda del mouse en (x, y)."""
        if not self._enabled or not self._ensure_backend():
            return False
        screen_x, screen_y = self._point(x, y, stream)
        try:
            amount = int(scroll_y)
        except (TypeError, ValueError):
            return False
        try:
            with self._lock:
                self._mouse.position = (screen_x, screen_y)
                self._mouse.scroll(0, amount)
            return True
        except Exception:  # noqa: BLE001
            _LOG.warning("No se pudo hacer scroll", exc_info=True)
            return False

    # ── teclado ────────────────────────────────────────────────────────────

    def key_press(self, key: str) -> bool:
        """Presiona y suelta una tecla (o un carácter)."""
        key_name = self._normalize_key(key)
        if not key_name or self._would_be_dangerous(key_name):
            return False
        if not self.key_down(key_name):
            return False
        return self.key_up(key_name)

    def key_down(self, key: str) -> bool:
        """Mantiene una tecla apretada (respetando combinaciones bloqueadas)."""
        if not self._enabled or not self._ensure_backend():
            return False
        key_name = self._normalize_key(key)
        if not key_name or self._would_be_dangerous(key_name):
            if key_name:
                _LOG.warning("Comando de teclado bloqueado por seguridad: %s", key_name)
            return False
        try:
            with self._lock:
                if key_name in self._pressed_keys:
                    return True
                target = self._key_target(key_name)
                self._keyboard.press(target)
                self._pressed_keys.add(key_name)
            return True
        except Exception:  # noqa: BLE001
            _LOG.warning("No se pudo presionar la tecla %s", key_name, exc_info=True)
            return False

    def key_up(self, key: str) -> bool:
        """Suelta una tecla."""
        if not self._enabled or not self._ensure_backend():
            return False
        key_name = self._normalize_key(key)
        if not key_name:
            return False
        try:
            with self._lock:
                target = self._key_target(key_name)
                self._keyboard.release(target)
                self._pressed_keys.discard(key_name)
            return True
        except Exception:  # noqa: BLE001
            _LOG.warning("No se pudo soltar la tecla %s", key_name, exc_info=True)
            return False

    def type_text(self, text: str) -> bool:
        """Escribe texto plano (acotado para no inundar el escritorio)."""
        if not self._enabled or not self._ensure_backend():
            return False
        if not isinstance(text, str) or not text:
            return False
        safe_text = text[:2048]
        try:
            with self._lock:
                self._keyboard.type(safe_text)
            return True
        except Exception:  # noqa: BLE001
            _LOG.warning("No se pudo escribir el texto remoto", exc_info=True)
            return False

    # ── estado y limpieza ──────────────────────────────────────────────────

    def release_all(self) -> None:
        """Suelta todas las teclas y botones que quedaron apretados."""
        with self._lock:
            keyboard = self._keyboard
            mouse = self._mouse
            pressed_keys = list(self._pressed_keys)
            pressed_buttons = list(self._pressed_buttons)
            self._pressed_keys.clear()
            self._pressed_buttons.clear()
        for key_name in pressed_keys:
            if keyboard is None:
                break
            try:
                keyboard.release(self._key_target(key_name))
            except Exception:  # noqa: BLE001
                _LOG.debug("No se pudo soltar la tecla %s", key_name, exc_info=True)
        for button_name in pressed_buttons:
            if mouse is None:
                break
            try:
                mouse.release(self._button_map.get(button_name))
            except Exception:  # noqa: BLE001
                _LOG.debug("No se pudo soltar el botón %s", button_name, exc_info=True)

    def close(self) -> None:
        """Libera todo y deshabilita la inyección."""
        self._enabled = False
        self.release_all()
        with self._lock:
            self._mouse = None
            self._keyboard = None
            self._button_map = {}
            self._key_map = {}

    # ── coordenadas ────────────────────────────────────────────────────────

    def map_stream_point(
        self, x: int, y: int, stream_width: int, stream_height: int
    ) -> tuple[int, int]:
        """Convierte (x, y) del frame comprimido a coordenadas del escritorio.

        El stream del monitor reduce el ancho para ahorrar CPU/red; el cursor
        real vive en la resolución completa, así que hay que escalar.
        """
        desktop_width, desktop_height = self.get_screen_size()
        source_width = max(1, int(stream_width or desktop_width))
        source_height = max(1, int(stream_height or desktop_height))
        mapped_x = round(int(x) * (desktop_width - 1) / max(1, source_width - 1))
        mapped_y = round(int(y) * (desktop_height - 1) / max(1, source_height - 1))
        return (
            max(0, min(mapped_x, desktop_width - 1)),
            max(0, min(mapped_y, desktop_height - 1)),
        )

    def get_screen_size(self) -> tuple[int, int]:
        """Resolución del escritorio (con caché y fallback 1920x1080)."""
        if self._screen_size is not None:
            return self._screen_size
        width, height = 1920, 1080
        if _IS_WINDOWS:
            try:
                width = int(ctypes.windll.user32.GetSystemMetrics(0)) or 1920
                height = int(ctypes.windll.user32.GetSystemMetrics(1)) or 1080
            except Exception:  # noqa: BLE001
                _LOG.warning("No se pudo leer la resolución de pantalla", exc_info=True)
        self._screen_size = (width, height)
        return self._screen_size

    def _point(self, x: Any, y: Any, stream: dict[str, Any] | None) -> tuple[int, int]:
        """Valida y acota un punto del stream a la pantalla real."""
        try:
            raw_x = int(x)
            raw_y = int(y)
        except (TypeError, ValueError):
            raw_x, raw_y = 0, 0
        stream_width = 0
        stream_height = 0
        if isinstance(stream, dict):
            stream_width = int(stream.get("stream_width") or 0)
            stream_height = int(stream.get("stream_height") or 0)
        if stream_width > 1 and stream_height > 1:
            return self.map_stream_point(raw_x, raw_y, stream_width, stream_height)
        screen_width, screen_height = self.get_screen_size()
        return (
            max(0, min(raw_x, screen_width - 1)),
            max(0, min(raw_y, screen_height - 1)),
        )

    # ── seguridad y normalización ──────────────────────────────────────────

    def _would_be_dangerous(self, key_name: str) -> bool:
        """True si apretar `key_name` completa una combinación prohibida."""
        with self._lock:
            combo = set(self._pressed_keys)
        combo.add(key_name)
        return any(banned <= combo for banned in _BANNED_COMBOS)

    def _key_target(self, key_name: str) -> Any:
        """Objeto que espera pynput para una tecla (Key.* o el carácter)."""
        if key_name in self._key_map:
            return self._key_map[key_name]
        if len(key_name) == 1:
            return key_name
        return self._key_map["space"]

    def _normalize_key(self, key: Any) -> str:
        """Normaliza el nombre de tecla del protocolo ('Ctrl_L' → 'ctrl')."""
        if not isinstance(key, str):
            return ""
        normalized = key.strip().lower()
        if not normalized:
            return ""
        normalized = _KEY_ALIASES.get(normalized, normalized)
        if len(normalized) == 1:
            return normalized
        if normalized in _SPECIAL_KEYS:
            return normalized
        _LOG.debug("Tecla no reconocida: %r", key)
        return ""

    @staticmethod
    def _normalize_button(button: Any) -> str:
        """Normaliza el botón del mouse; desconocido → 'left'."""
        name = str(button or "left").strip().lower()
        return name if name in _BUTTON_NAMES else "left"
