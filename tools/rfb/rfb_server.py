"""Servidor RFB (VNC) mínimo para el cliente — prototipo aislado.

Solo escucha en 127.0.0.1 y envía frames RAW (32bpp RGBX).
La inyección de entrada se puede simular con --dry-run para pruebas aisladas.

Uso:
    python tools/rfb/rfb_server.py --port 5901 --fps 8 [--dry-run] [--events events.jsonl]
"""

from __future__ import annotations

import argparse
import ctypes
import json
import pathlib
import socket
import struct
import threading
import time

from PIL import Image, ImageGrab

W, H = 0, 0
LATEST_LOCK = threading.Lock()
LATEST: bytes | None = None
LATEST_SIZE = (0, 0)
EVENTS_PATH: pathlib.Path | None = None
DRY_RUN = False
FPS = 8
MAX_WIDTH = 1280
WINDOW_TITLE = ""
STOP = threading.Event()
CLIENTS: list[socket.socket] = []
CLIENTS_LOCK = threading.Lock()
CONN_SIZE: dict[socket.socket, tuple[int, int]] = {}
LAST_CLIP = ""


def log_event(payload: dict) -> None:
    if EVENTS_PATH is None:
        return
    try:
        with EVENTS_PATH.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(payload, ensure_ascii=False) + "\n")
    except OSError:
        pass


# ── captura ────────────────────────────────────────────────────────────────


class RECT(ctypes.Structure):
    _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long), ("right", ctypes.c_long), ("bottom", ctypes.c_long)]


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [("biSize", ctypes.c_uint32), ("biWidth", ctypes.c_int32), ("biHeight", ctypes.c_int32),
                ("biPlanes", ctypes.c_uint16), ("biBitCount", ctypes.c_uint16), ("biCompression", ctypes.c_uint32),
                ("biSizeImage", ctypes.c_uint32), ("biXPelsPerMeter", ctypes.c_int32), ("biYPelsPerMeter", ctypes.c_int32),
                ("biClrUsed", ctypes.c_uint32), ("biClrImportant", ctypes.c_uint32)]


class BITMAPINFO(ctypes.Structure):
    _fields_ = [("bmiHeader", BITMAPINFOHEADER), ("bmiColors", ctypes.c_uint32 * 3)]


def find_window(title: str):
    return ctypes.windll.user32.FindWindowW(None, title) or 0


def capture_window(hwnd: int) -> Image.Image | None:
    """Captura solo el área cliente de la ventana (sin bordes ni barra de título)."""
    user32, gdi32 = ctypes.windll.user32, ctypes.windll.gdi32
    try:
        crect = RECT()
        user32.GetClientRect(hwnd, ctypes.byref(crect))
        cw, ch = crect.right - crect.left, crect.bottom - crect.top
        if cw > 0 and ch > 0:
            hdc = user32.GetDC(hwnd)
            mdc = gdi32.CreateCompatibleDC(hdc)
            bmp = gdi32.CreateCompatibleBitmap(hdc, cw, ch)
            old = gdi32.SelectObject(mdc, bmp)
            ok = user32.PrintWindow(hwnd, mdc, 1)  # PW_CLIENTONLY
            bi = BITMAPINFO()
            bi.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
            bi.bmiHeader.biWidth = cw
            bi.bmiHeader.biHeight = -ch
            bi.bmiHeader.biPlanes = 1
            bi.bmiHeader.biBitCount = 32
            buf = ctypes.create_string_buffer(cw * ch * 4)
            gdi32.GetDIBits(mdc, bmp, 0, ch, buf, ctypes.byref(bi), 0)
            gdi32.SelectObject(mdc, old)
            gdi32.DeleteObject(bmp)
            gdi32.DeleteDC(mdc)
            user32.ReleaseDC(hwnd, hdc)
            if ok:
                try:
                    return Image.frombuffer("RGB", (cw, ch), buf, "raw", "BGRX", 0, 1).copy()
                except Exception:  # noqa: BLE001
                    pass
    except Exception:  # noqa: BLE001
        pass

    # Respaldo: ventana completa
    rect = RECT()
    if not user32.GetWindowRect(hwnd, ctypes.byref(rect)):
        return None
    w, h = rect.right - rect.left, rect.bottom - rect.top
    if w <= 0 or h <= 0:
        return None
    hdc = user32.GetWindowDC(hwnd)
    mdc = gdi32.CreateCompatibleDC(hdc)
    bmp = gdi32.CreateCompatibleBitmap(hdc, w, h)
    old = gdi32.SelectObject(mdc, bmp)
    user32.PrintWindow(hwnd, mdc, 2)
    bi = BITMAPINFO()
    bi.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
    bi.bmiHeader.biWidth = w
    bi.bmiHeader.biHeight = -h
    bi.bmiHeader.biPlanes = 1
    bi.bmiHeader.biBitCount = 32
    buf = ctypes.create_string_buffer(w * h * 4)
    gdi32.GetDIBits(mdc, bmp, 0, h, buf, ctypes.byref(bi), 0)
    gdi32.SelectObject(mdc, old)
    gdi32.DeleteObject(bmp)
    gdi32.DeleteDC(mdc)
    user32.ReleaseDC(hwnd, hdc)
    try:
        return Image.frombuffer("RGB", (w, h), buf, "raw", "BGRX", 0, 1).copy()
    except Exception:  # noqa: BLE001
        return None


def capture_loop() -> None:
    global LATEST, LATEST_SIZE
    while not STOP.is_set():
        try:
            img = None
            if WINDOW_TITLE:
                hwnd = find_window(WINDOW_TITLE)
                if hwnd:
                    img = capture_window(hwnd)
            if img is None and not WINDOW_TITLE:
                img = ImageGrab.grab(all_screens=False)
            if img is None:
                time.sleep(0.15)
                continue
            if img.mode != "RGB":
                img = img.convert("RGB")
            if MAX_WIDTH and img.width > MAX_WIDTH:
                nh = max(2, int(img.height * MAX_WIDTH / img.width))
                img = img.resize((MAX_WIDTH, nh), ImageGrab.Image.Resampling.BILINEAR if hasattr(ImageGrab, "Image") else 1)
            rgba = img.convert("RGBA").tobytes()
            with LATEST_LOCK:
                LATEST = rgba
                LATEST_SIZE = img.size
        except Exception:  # noqa: BLE001
            time.sleep(0.2)
        time.sleep(1.0 / max(1, FPS))


# ── entrada (SendInput) ────────────────────────────────────────────────────

ULONG_PTR = ctypes.c_ulonglong if ctypes.sizeof(ctypes.c_void_p) == 8 else ctypes.c_ulong


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [("dx", ctypes.c_long), ("dy", ctypes.c_long), ("mouseData", ctypes.c_ulong),
                ("dwFlags", ctypes.c_ulong), ("time", ctypes.c_ulong), ("dwExtraInfo", ULONG_PTR)]


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [("wVk", ctypes.c_ushort), ("wScan", ctypes.c_ushort), ("dwFlags", ctypes.c_ulong),
                ("time", ctypes.c_ulong), ("dwExtraInfo", ULONG_PTR)]


class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [("uMsg", ctypes.c_ulong), ("wParamL", ctypes.c_ushort), ("wParamH", ctypes.c_ushort)]


class INPUT(ctypes.Structure):
    class _U(ctypes.Union):
        _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]

    _anonymous_ = ("u",)
    _fields_ = [("type", ctypes.c_ulong), ("u", _U)]


MOUSEEVENTF = dict(MOVE=0x0001, ABSOLUTE=0x8000, LEFTDOWN=0x0002, LEFTUP=0x0004,
                   RIGHTDOWN=0x0008, RIGHTUP=0x0010, MIDDLEDOWN=0x0020, MIDDLEUP=0x0040,
                   WHEEL=0x0800)
KEYEVENTF_KEYUP = 0x0002

VK_MAP = {
    0xFF08: 0x08, 0xFF09: 0x09, 0xFF0D: 0x0D, 0xFF1B: 0x1B, 0xFF51: 0x25, 0xFF52: 0x26,
    0xFF53: 0x27, 0xFF54: 0x28, 0xFF50: 0x24, 0xFF57: 0x23, 0xFF55: 0x21, 0xFF56: 0x22,
    0xFFFF: 0x2E, 0xFF63: 0x2D, 0xFF61: 0x2C, 0xFFBE: 0x70, 0xFFBF: 0x71, 0xFFC0: 0x72,
    0xFFC1: 0x73, 0xFFC2: 0x74, 0xFFC3: 0x75, 0xFFC4: 0x76, 0xFFC5: 0x77, 0xFFC6: 0x78,
    0xFFC7: 0x79, 0xFFC8: 0x7A, 0xFFC9: 0x7B, 0xFFE1: 0xA0, 0xFFE2: 0xA1, 0xFFE3: 0xA2,
    0xFFE4: 0xA3, 0xFFE5: 0xA4, 0xFFE7: 0x5B, 0xFFE8: 0x5C, 0xFFE9: 0x5D, 0xFFEA: 0x5E,
}


def send_input(INPUTs: list[INPUT]) -> None:
    arr = (INPUT * len(INPUTs))(*INPUTs)
    ctypes.windll.user32.SendInput(len(INPUTs), arr, ctypes.sizeof(INPUT))


def mouse_event(mask: int, x: int, y: int, wheel: int = 0) -> None:
    sw, sh = (ctypes.windll.user32.GetSystemMetrics(0), ctypes.windll.user32.GetSystemMetrics(1))
    with LATEST_LOCK:
        lw, lh = LATEST_SIZE
    if lw and lh:
        x = int(x * sw / lw)
        y = int(y * sh / lh)
    dx = int(max(0, min(65535, x * 65535 / max(1, sw - 1))))
    dy = int(max(0, min(65535, y * 65535 / max(1, sh - 1))))
    flags = MOUSEEVENTF["MOVE"] | MOUSEEVENTF["ABSOLUTE"]
    for bit, down, up in ((1, "LEFTDOWN", "LEFTUP"), (2, "MIDDLEDOWN", "MIDDLEUP"), (4, "RIGHTDOWN", "RIGHTUP")):
        if mask & bit:
            flags |= MOUSEEVENTF[down]
    data = wheel
    if wheel:
        flags |= MOUSEEVENTF["WHEEL"]
    mi = MOUSEINPUT(dx, dy, data & 0xFFFFFFFF, flags, 0, 0)
    send_input([INPUT(type=0, mi=mi)])
    if mask & 7:
        release = 0
        for bit, down, up in ((1, "LEFTDOWN", "LEFTUP"), (2, "MIDDLEDOWN", "MIDDLEUP"), (4, "RIGHTDOWN", "RIGHTUP")):
            if mask & bit:
                release |= MOUSEEVENTF[up]
        mi = MOUSEINPUT(dx, dy, 0, MOUSEEVENTF["MOVE"] | MOUSEEVENTF["ABSOLUTE"] | release, 0, 0)
        send_input([INPUT(type=0, mi=mi)])


def key_event(keysym: int, down: bool) -> None:
    vk = VK_MAP.get(keysym)
    if vk is None and 32 <= keysym <= 126:
        vk = ctypes.windll.user32.VkKeyScanW(chr(keysym)) & 0xFF
    if not vk:
        return
    flags = 0 if down else KEYEVENTF_KEYUP
    ki = KEYBDINPUT(vk, 0, flags, 0, 0)
    send_input([INPUT(type=1, ki=ki)])


# ── portapapeles ───────────────────────────────────────────────────────────

CF_UNICODETEXT = 13
GMEM_MOVEABLE = 0x0002


def _clip_protos():
    u = ctypes.windll.user32
    k = ctypes.windll.kernel32
    u.OpenClipboard.argtypes = [ctypes.c_void_p]
    u.OpenClipboard.restype = ctypes.c_int
    u.GetClipboardData.argtypes = [ctypes.c_uint]
    u.GetClipboardData.restype = ctypes.c_void_p
    u.SetClipboardData.argtypes = [ctypes.c_uint, ctypes.c_void_p]
    u.SetClipboardData.restype = ctypes.c_void_p
    k.GlobalAlloc.argtypes = [ctypes.c_uint, ctypes.c_size_t]
    k.GlobalAlloc.restype = ctypes.c_void_p
    k.GlobalLock.argtypes = [ctypes.c_void_p]
    k.GlobalLock.restype = ctypes.c_void_p
    k.GlobalUnlock.argtypes = [ctypes.c_void_p]


def get_clipboard_text() -> str:
    _clip_protos()
    u = ctypes.windll.user32
    if not u.OpenClipboard(None):
        return ""
    try:
        h = u.GetClipboardData(CF_UNICODETEXT)
        if not h:
            return ""
        ptr = ctypes.windll.kernel32.GlobalLock(h)
        if not ptr:
            return ""
        try:
            return ctypes.wstring_at(ptr)
        finally:
            ctypes.windll.kernel32.GlobalUnlock(h)
    finally:
        u.CloseClipboard()


def set_clipboard_text(text: str) -> bool:
    _clip_protos()
    u = ctypes.windll.user32
    k = ctypes.windll.kernel32
    data = text.encode("utf-16-le") + b"\x00\x00"
    if not u.OpenClipboard(None):
        return False
    try:
        u.EmptyClipboard()
        h = k.GlobalAlloc(GMEM_MOVEABLE, len(data))
        if not h:
            return False
        ptr = k.GlobalLock(h)
        ctypes.memmove(ptr, data, len(data))
        k.GlobalUnlock(h)
        return bool(u.SetClipboardData(CF_UNICODETEXT, h))
    finally:
        u.CloseClipboard()


def broadcast_clip(text: str) -> None:
    payload = text.encode("utf-8")
    msg = struct.pack(">BxxxI", 3, len(payload)) + payload
    with CLIENTS_LOCK:
        for conn in list(CLIENTS):
            try:
                conn.sendall(msg)
            except OSError:
                pass


def clipboard_loop() -> None:
    global LAST_CLIP
    while not STOP.is_set():
        try:
            text = get_clipboard_text()
        except Exception:  # noqa: BLE001
            text = ""
        if text != LAST_CLIP:
            LAST_CLIP = text
            if text:
                broadcast_clip(text)
        time.sleep(1.0)


# ── RFB ────────────────────────────────────────────────────────────────────


def recv_exact(conn: socket.socket, n: int) -> bytes:
    buf = b""
    while len(buf) < n:
        chunk = conn.recv(n - len(buf))
        if not chunk:
            raise ConnectionError("cerrado")
        buf += chunk
    return buf


def server_init(conn: socket.socket) -> None:
    w, h = LATEST_SIZE
    pf = struct.pack(">BBBBHHHBBB", 32, 24, 0, 1, 255, 255, 255, 0, 8, 16) + b"\x00\x00\x00"
    name = b"RanchGeek-RFB"
    conn.sendall(struct.pack(">HH", w, h) + pf + struct.pack(">I", len(name)) + name)


def send_raw(conn: socket.socket, x: int, y: int, w: int, h: int) -> bool:
    with LATEST_LOCK:
        data = LATEST
        sw, sh = LATEST_SIZE
    if not data or not sw:
        return False
    frozen = CONN_SIZE.get(conn)
    if frozen and (sw, sh) != frozen:
        return False  # cambió el tamaño de captura: mantener el frame congelado
    x = max(0, min(x, sw - 1))
    y = max(0, min(y, sh - 1))
    w = min(w, sw - x)
    h = min(h, sh - y)
    stride = sw * 4
    rows = [data[(y + row) * stride + x * 4: (y + row) * stride + (x + w) * 4] for row in range(h)]
    payload = b"".join(rows)
    conn.sendall(struct.pack(">BBH", 0, 0, 1) + struct.pack(">HHHHi", x, y, w, h, 0) + payload)
    return True


def handle_client(conn: socket.socket, addr) -> None:
    conn.settimeout(30)
    try:
        conn.sendall(b"RFB 003.008\n")
        recv_exact(conn, 12)
        conn.sendall(bytes([1, 1]))          # seguridad: None
        recv_exact(conn, 1)
        conn.sendall(struct.pack(">I", 0))   # SecurityResult OK
        recv_exact(conn, 1)                  # ClientInit
        with LATEST_LOCK:
            CONN_SIZE[conn] = LATEST_SIZE
        server_init(conn)
        with CLIENTS_LOCK:
            CLIENTS.append(conn)
        try:
            cur = get_clipboard_text()
            if cur:
                payload = cur.encode("utf-8")
                conn.sendall(struct.pack(">BxxxI", 3, len(payload)) + payload)
        except OSError:
            pass
        last = 0.0
        while not STOP.is_set():
            mtype = recv_exact(conn, 1)[0]
            if mtype == 0:  # SetPixelFormat
                recv_exact(conn, 19)
            elif mtype == 2:  # SetEncodings: padding(1) + count(2)
                head = recv_exact(conn, 3)
                n = struct.unpack(">H", head[1:3])[0]
                recv_exact(conn, 4 * n)
            elif mtype == 3:  # FramebufferUpdateRequest
                inc, x, y, w, h = struct.unpack(">BHHHH", recv_exact(conn, 9))
                now = time.time()
                if now - last < 1.0 / max(1, FPS):
                    time.sleep(max(0, 1.0 / FPS - (now - last)))
                send_raw(conn, x, y, w, h)
                last = time.time()
            elif mtype == 4:  # KeyEvent: down(1) + pad(2) + key(4)
                data = recv_exact(conn, 7)
                down = data[0]
                key = struct.unpack(">I", data[3:7])[0]
                if DRY_RUN:
                    log_event({"type": "key", "down": down, "key": key})
                else:
                    key_event(key, bool(down))
            elif mtype == 5:  # PointerEvent
                mask, x, y = struct.unpack(">BHH", recv_exact(conn, 5))
                if DRY_RUN:
                    log_event({"type": "pointer", "mask": mask, "x": x, "y": y})
                else:
                    mouse_event(mask, x, y)
            elif mtype == 6:  # ClientCutText
                head = recv_exact(conn, 7)
                length = struct.unpack(">I", head[3:7])[0]
                payload = recv_exact(conn, length)
                text = payload.decode("utf-8", "replace")
                if DRY_RUN:
                    log_event({"type": "clipboard", "text": text})
                else:
                    set_clipboard_text(text)
            else:
                break
    except (ConnectionError, socket.timeout, OSError):
        pass
    finally:
        CONN_SIZE.pop(conn, None)
        with CLIENTS_LOCK:
            if conn in CLIENTS:
                CLIENTS.remove(conn)
        try:
            conn.close()
        except OSError:
            pass


def main() -> int:
    global EVENTS_PATH, DRY_RUN, FPS
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=5901)
    ap.add_argument("--fps", type=int, default=8)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--events", default="")
    ap.add_argument("--max-width", type=int, default=1280)
    ap.add_argument("--window-title", default="")
    args = ap.parse_args()
    FPS = max(1, min(20, args.fps))
    global MAX_WIDTH, WINDOW_TITLE
    MAX_WIDTH = max(320, min(3840, args.max_width))
    WINDOW_TITLE = str(args.window_title or "").strip()
    DRY_RUN = args.dry_run
    if args.events:
        EVENTS_PATH = pathlib.Path(args.events)
        EVENTS_PATH.write_text("", encoding="utf-8")

    threading.Thread(target=capture_loop, daemon=True).start()
    threading.Thread(target=clipboard_loop, daemon=True).start()
    time.sleep(0.6)
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", args.port))
    srv.listen(4)
    print(f"RFB escuchando 127.0.0.1:{args.port} fps={FPS} dry_run={DRY_RUN} screen={LATEST_SIZE}", flush=True)
    try:
        while True:
            conn, addr = srv.accept()
            threading.Thread(target=handle_client, args=(conn, addr), daemon=True).start()
    except KeyboardInterrupt:
        STOP.set()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
