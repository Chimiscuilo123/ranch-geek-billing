import ctypes, time, sys, pathlib
sys.path.insert(0, r'tools\rfb')
import rfb_server as rfb
u = ctypes.windll.user32
class POINT(ctypes.Structure):
    _fields_ = [('x', ctypes.c_long), ('y', ctypes.c_long)]
orig = POINT(); u.GetCursorPos(ctypes.byref(orig))
target = (500, 400)
try:
    rfb.mouse_event(0, *target)
    time.sleep(0.3)
    cur = POINT(); u.GetCursorPos(ctypes.byref(cur))
    ok = abs(cur.x - target[0]) <= 2 and abs(cur.y - target[1]) <= 2
    print('move', target, '->', (cur.x, cur.y), 'OK' if ok else 'FAIL')
finally:
    rfb.mouse_event(0, orig.x, orig.y)
    time.sleep(0.2)
    back = POINT(); u.GetCursorPos(ctypes.byref(back))
    print('restaurado', (back.x, back.y), 'OK' if abs(back.x-orig.x)<=2 and abs(back.y-orig.y)<=2 else 'FAIL')
