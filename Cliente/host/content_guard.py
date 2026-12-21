"""Guard de contenido del cliente: programas prohibidos, palabras y archivos.

Se ejecuta en un hilo aparte (Win32) y aplica la configuración que el admin
guarda en `client_runtime_options_json`:

- `prohibited_programs`: reglas por título/EXE con acciones Cerrar/Advertir.
- `program_termination`: modo y procesos a terminar.
- `file_protection`: rutas protegidas; limpia el portapapeles si se intenta
  pegar/copiar un archivo de esas carpetas.

No toca procesos del propio producto ni procesos críticos de Windows.
"""

from __future__ import annotations

import ctypes
import logging
import os
import platform
import re
import threading
import time
from pathlib import Path
from typing import Any

log = logging.getLogger("host.content_guard")

_IS_WINDOWS = platform.system() == "Windows"
_POLL_SECONDS = 1.2
_PROCESS_TERMINATE = 0x0001
_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
_CF_HDROP = 15

_SYSTEM_EXES = {
    "system", "registry", "smss.exe", "csrss.exe", "wininit.exe", "services.exe",
    "lsass.exe", "winlogon.exe", "dwm.exe", "explorer.exe", "svchost.exe",
    "fontdrvhost.exe", "sihost.exe", "taskhostw.exe", "ctfmon.exe",
    "runtimebroker.exe", "searchhost.exe", "startmenuexperiencehost.exe",
    "shellexperiencehost.exe", "textinputhost.exe", "securityhealthsystray.exe",
}


def _wildcard(pattern: str) -> re.Pattern[str]:
    text = str(pattern or "%").strip()
    if not text:
        text = "%"
    regex = re.escape(text).replace(r"\%", ".*").replace("%", ".*").replace(r"\?", ".").replace("?", ".")
    return re.compile(f"^{regex}$", re.IGNORECASE)


def _normalize_path(value: str) -> str:
    text = str(value or "").strip().strip('"')
    if not text:
        return ""
    try:
        return str(Path(text).expanduser().resolve()).rstrip("\\/").lower()
    except OSError:
        return text.rstrip("\\/").lower()


def _path_is_protected(path: str, roots: list[str]) -> bool:
    candidate = _normalize_path(path)
    if not candidate:
        return False
    for root in roots:
        if not root:
            continue
        if candidate == root or candidate.startswith(root + "\\") or candidate.startswith(root + "/"):
            return True
    return False


if _IS_WINDOWS:
    from ctypes import wintypes

    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _shell32 = ctypes.WinDLL("shell32", use_last_error=True)
    _ENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, ctypes.c_void_p, wintypes.LPARAM)
    _user32.EnumWindows.argtypes = (_ENUMPROC, wintypes.LPARAM)
    _user32.EnumWindows.restype = wintypes.BOOL
    _user32.IsWindowVisible.argtypes = (ctypes.c_void_p,)
    _user32.IsWindowVisible.restype = wintypes.BOOL
    _user32.GetWindowTextLengthW.argtypes = (ctypes.c_void_p,)
    _user32.GetWindowTextLengthW.restype = ctypes.c_int
    _user32.GetWindowTextW.argtypes = (ctypes.c_void_p, wintypes.LPWSTR, ctypes.c_int)
    _user32.GetWindowTextW.restype = ctypes.c_int
    _user32.GetWindowThreadProcessId.argtypes = (ctypes.c_void_p, ctypes.POINTER(wintypes.DWORD))
    _user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    _user32.MessageBoxW.argtypes = (ctypes.c_void_p, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.UINT)
    _user32.MessageBoxW.restype = ctypes.c_int
    _user32.OpenClipboard.argtypes = (ctypes.c_void_p,)
    _user32.OpenClipboard.restype = wintypes.BOOL
    _user32.CloseClipboard.argtypes = ()
    _user32.CloseClipboard.restype = wintypes.BOOL
    _user32.GetClipboardData.argtypes = (wintypes.UINT,)
    _user32.GetClipboardData.restype = ctypes.c_void_p
    _user32.EmptyClipboard.argtypes = ()
    _user32.EmptyClipboard.restype = wintypes.BOOL
    _shell32.DragQueryFileW.argtypes = (ctypes.c_void_p, wintypes.UINT, wintypes.LPWSTR, wintypes.UINT)
    _shell32.DragQueryFileW.restype = wintypes.UINT
    _kernel32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    _kernel32.OpenProcess.restype = ctypes.c_void_p
    _kernel32.TerminateProcess.argtypes = (ctypes.c_void_p, wintypes.UINT)
    _kernel32.TerminateProcess.restype = wintypes.BOOL
    _kernel32.CloseHandle.argtypes = (ctypes.c_void_p,)
    _kernel32.CloseHandle.restype = wintypes.BOOL
    _kernel32.QueryFullProcessImageNameW.argtypes = (
        ctypes.c_void_p, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)
    )
    _kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL


def _window_text(hwnd: int) -> str:
    length = int(_user32.GetWindowTextLengthW(ctypes.c_void_p(hwnd)) or 0)
    if length <= 0 or length > 4096:
        return ""
    buffer = ctypes.create_unicode_buffer(length + 1)
    _user32.GetWindowTextW(ctypes.c_void_p(hwnd), buffer, length + 1)
    return str(buffer.value or "").strip()


def _window_pid(hwnd: int) -> int:
    pid = wintypes.DWORD()
    _user32.GetWindowThreadProcessId(ctypes.c_void_p(hwnd), ctypes.byref(pid))
    return int(pid.value)


def _process_exe(pid: int) -> str:
    handle = _kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not handle:
        return ""
    try:
        size = wintypes.DWORD(32768)
        buffer = ctypes.create_unicode_buffer(size.value)
        if not _kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
            return ""
        return os.path.basename(buffer.value or "")
    finally:
        _kernel32.CloseHandle(handle)


def _terminate_pid(pid: int) -> bool:
    handle = _kernel32.OpenProcess(_PROCESS_TERMINATE, False, int(pid))
    if not handle:
        return False
    try:
        return bool(_kernel32.TerminateProcess(handle, 1))
    finally:
        _kernel32.CloseHandle(handle)


def _visible_windows() -> list[tuple[int, str, int, str]]:
    rows: list[tuple[int, str, int, str]] = []

    @_ENUMPROC
    def callback(hwnd, _lparam):
        if not _user32.IsWindowVisible(ctypes.c_void_p(hwnd)):
            return True
        title = _window_text(int(hwnd))
        if not title:
            return True
        pid = _window_pid(int(hwnd))
        exe = _process_exe(pid)
        rows.append((int(hwnd), title, pid, exe))
        return True

    _user32.EnumWindows(callback, 0)
    return rows


class ContentGuard:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._active = False
        self._settings: dict[str, Any] = {}
        self._notified: set[str] = set()
        self._last_clipboard = 0.0
        self._own_pid = os.getpid()

    # ── API ────────────────────────────────────────────────────────────────
    def start(self) -> None:
        if not _IS_WINDOWS or self._thread is not None:
            return
        self._thread = threading.Thread(target=self._loop, name="ContentGuard", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        thread = self._thread
        self._thread = None
        if thread is not None:
            thread.join(timeout=2.0)

    def set_active(self, active: bool) -> None:
        with self._lock:
            self._active = bool(active)
            if not self._active:
                self._notified.clear()

    def update(self, settings: dict[str, Any] | None) -> None:
        with self._lock:
            self._settings = dict(settings or {})

    # ── loop ───────────────────────────────────────────────────────────────
    def _loop(self) -> None:
        while not self._stop.wait(_POLL_SECONDS):
            try:
                with self._lock:
                    if not self._active:
                        continue
                    settings = dict(self._settings)
                self._scan(settings)
            except Exception:  # noqa: BLE001 - el guard nunca debe tumbar el cliente
                log.exception("ContentGuard: error al escanear ventanas")

    def _scan(self, settings: dict[str, Any]) -> None:
        policies = settings.get("prohibited_programs") or {}
        termination = settings.get("program_termination") or {}
        file_policy = settings.get("file_protection") or {}

        rules = policies.get("rules") if isinstance(policies, dict) else []
        rules = [r for r in (rules or []) if isinstance(r, dict)]
        rule_enabled = bool(policies.get("enabled")) if isinstance(policies, dict) else False

        process_mode = str(termination.get("mode") or "Automático")
        terminate_list = {
            str(item).strip().lower()
            for item in (termination.get("processes") or [])
            if str(item).strip()
        }

        file_enabled = bool(file_policy.get("enabled")) if isinstance(file_policy, dict) else False
        protected_paths = [
            _normalize_path(str(path)) for path in (file_policy.get("paths") or [])
        ] if file_enabled else []

        if not (rule_enabled or protected_paths):
            return

        for _hwnd, title, pid, exe in _visible_windows():
            if pid <= 0 or pid == self._own_pid:
                continue
            exe_l = exe.lower()
            if exe_l in _SYSTEM_EXES or exe_l.startswith("ranchgeek"):
                continue
            if rule_enabled:
                for rule in rules:
                    if not self._rule_matches(rule, title, exe_l):
                        continue
                    if self._should_terminate(rule, process_mode, exe_l, terminate_list):
                        log.warning("ContentGuard: cerrando %s (%s) por regla", exe, title)
                        _terminate_pid(pid)
                    elif str(rule.get("action") or "").lower() == "advertir":
                        key = f"rule:{pid}:{title}"
                        if key not in self._notified:
                            self._notified.add(key)
                            _user32.MessageBoxW(
                                None,
                                f"El programa «{title}» está restringido en este equipo.",
                                "Ranch-Geek",
                                0x00000040,
                            )
                    break

        if protected_paths:
            self._check_clipboard(protected_paths)

    @staticmethod
    def _rule_matches(rule: dict[str, Any], title: str, exe: str) -> bool:
        title_pattern = _wildcard(str(rule.get("window_title") or "%"))
        exe_pattern = _wildcard(str(rule.get("exe_name") or "%"))
        return bool(title_pattern.match(title) and exe_pattern.match(exe))

    @staticmethod
    def _should_terminate(
        rule: dict[str, Any], mode: str, exe: str, terminate_list: set[str]
    ) -> bool:
        if mode.lower() == "desactivado":
            return False
        action = str(rule.get("action") or "Ignorar").strip().lower()
        if action not in {"cerrar", "bloquear"}:
            return False
        if mode == "Usuario definido":
            return exe in terminate_list
        return True

    def _check_clipboard(self, protected: list[str]) -> None:
        now = time.monotonic()
        if now - self._last_clipboard < 1.5:
            return
        self._last_clipboard = now
        if not _user32.OpenClipboard(None):
            return
        try:
            handle = _user32.GetClipboardData(_CF_HDROP)
            if not handle:
                return
            count = int(_shell32.DragQueryFileW(ctypes.c_void_p(handle), 0xFFFFFFFF, None, 0))
            blocked = False
            for index in range(min(count, 64)):
                length = int(_shell32.DragQueryFileW(ctypes.c_void_p(handle), index, None, 0))
                if length <= 0:
                    continue
                buffer = ctypes.create_unicode_buffer(length + 1)
                _shell32.DragQueryFileW(ctypes.c_void_p(handle), index, buffer, length + 1)
                if _path_is_protected(buffer.value, protected):
                    blocked = True
                    break
            if blocked:
                _user32.EmptyClipboard()
                log.warning("ContentGuard: portapapeles bloqueado por ruta protegida")
        finally:
            _user32.CloseClipboard()
