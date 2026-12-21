import socket, struct
def rx(s, n):
    b = b''
    while len(b) < n:
        c = s.recv(n - len(b))
        if not c: raise ConnectionError('cerrado')
        b += c
    return b
s = socket.create_connection(('127.0.0.1', 5901), timeout=10)
print('banner', rx(s,12))
s.sendall(b'RFB 003.008\n'); print('sec', rx(s,2)); s.sendall(b'\x01'); print('secres', rx(s,4)); s.sendall(b'\x01')
head = rx(s,24); w,h = struct.unpack('>HH', head[:4]); n = struct.unpack('>I', head[20:24])[0]
print('init', w, h, rx(s,n))
s.sendall(struct.pack('>BBH', 2, 0, 1) + struct.pack('>i', 0))
s.sendall(struct.pack('>BBHHHH', 3, 0, 0, 0, w, h))
s.settimeout(20)
hdr = rx(s,4); print('hdr', hdr.hex())
typ,pad,rects = struct.unpack('>BBH', hdr)
x,y,rw,rh,enc = struct.unpack('>HHHHi', rx(s,12)); print('rect', x,y,rw,rh,enc)
rem = rw*rh*4; got=0; first=None
while got < rem:
    c = s.recv(min(1<<20, rem-got))
    if not c: break
    if first is None: first = c[:8]
    got += len(c)
print('payload', got, rem, 'first', first.hex() if first else None)
s.close()
