/* Cliente RFB 3.8 mínimo sobre WebSocket (solo encoding Raw). */

const canvas = document.getElementById('view');
const ctx = canvas.getContext('2d', { alpha: false });
const statusEl = document.getElementById('status');
const statsEl = document.getElementById('stats');

const state = {
  ws: null,
  width: 0,
  height: 0,
  name: '',
  frames: 0,
  bytes: 0,
  clipboard: '', 
  startedAt: 0,
  lastFrameAt: 0,
  fps: 0,
  pointer: { x: 0, y: 0, mask: 0 },
};

class Reader {
  constructor() {
    this.buf = new Uint8Array(0);
    this.off = 0;
  }
  push(chunk) {
    const merged = new Uint8Array(this.buf.length - this.off + chunk.length);
    merged.set(this.buf.subarray(this.off), 0);
    merged.set(chunk, this.buf.length - this.off);
    this.buf = merged;
    this.off = 0;
  }
  need(n) { return this.buf.length - this.off >= n; }
  u8() { return this.buf[this.off++]; }
  u16() { const v = (this.buf[this.off] << 8) | this.buf[this.off + 1]; this.off += 2; return v; }
  u32() { const b = this.buf, o = this.off; this.off += 4; return (b[o] << 24 | b[o + 1] << 16 | b[o + 2] << 8 | b[o + 3]) >>> 0; }
  i32() { return this.u32() | 0; }
  take(n) { const out = this.buf.subarray(this.off, this.off + n); this.off += n; return out; }
  string(n) { return new TextDecoder().decode(this.take(n)); }
}

const reader = new Reader();
let handshake = 'version';
let encodingSent = false;

function send(bytes) {
  if (state.ws && state.ws.readyState === 1) state.ws.send(bytes);
}

function sendPixelFormatDefault() { /* el servidor fija el formato: RGBX little-endian */ }

function requestFrame(incremental) {
  const msg = new Uint8Array(10);
  msg[0] = 3;
  msg[1] = incremental ? 1 : 0;
  const view = new DataView(msg.buffer);
  view.setUint16(2, 0);
  view.setUint16(4, 0);
  view.setUint16(6, state.width);
  view.setUint16(8, state.height);
  send(msg);
}

function connect(url) {
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  state.ws = ws;
  state.startedAt = performance.now();
  ws.onopen = () => { statusEl.textContent = 'conectado · esperando handshake'; };
  ws.onclose = () => { statusEl.textContent = 'desconectado'; };
  ws.onerror = () => { statusEl.textContent = 'error de conexión'; };
  ws.onmessage = (ev) => {
    const bytes = new Uint8Array(ev.data);
    state.last = Array.from(bytes.slice(0, 24));
    state.messages = (state.messages || 0) + 1;
    reader.push(bytes);
    state.bytes += ev.data.byteLength;
    pump();
  };
}

function pump() {
  try {
    while (true) {
      if (handshake === 'version') {
        if (!reader.need(12)) return;
        const s = reader.string(12);
        const ver = s.replace(/[^0-9.]/g, '');
        if (!ver.startsWith('003.')) throw new Error('versión RFB no soportada: ' + s);
        send(new TextEncoder().encode('RFB 003.008\n'));
        handshake = 'security-types';
        continue;
      }
      if (handshake === 'security-types') {
        if (!reader.need(1)) return;
        const count = reader.u8();
        if (!reader.need(count)) return;
        const types = [...reader.take(count)];
        if (!types.includes(1)) throw new Error('el servidor no ofrece seguridad None');
        send(new Uint8Array([1]));
        handshake = 'security-result';
        continue;
      }
      if (handshake === 'security-result') {
        if (!reader.need(4)) return;
        const ok = reader.u32();
        if (ok !== 0) throw new Error('seguridad rechazada');
        send(new Uint8Array([1])); // ClientInit shared
        handshake = 'server-init';
        continue;
      }
      if (handshake === 'server-init') {
        if (!reader.need(24)) return;
        state.width = reader.u16();
        state.height = reader.u16();
        const pf = [...reader.take(16)];
        if (pf[0] !== 32 || pf[3] !== 1) throw new Error('formato de píxel no soportado');
        const nameLen = reader.u32();
        if (!reader.need(nameLen)) return;
        state.name = reader.string(nameLen);
        canvas.width = state.width;
        canvas.height = state.height;
        statusEl.textContent = `${state.name} · ${state.width}×${state.height}`;
        handshake = 'ready';
        continue;
      }
      if (handshake === 'ready') {
        if (!encodingSent) {
          const msg = new Uint8Array(4 + 4 * 2);
          msg[0] = 2; // SetEncodings
          new DataView(msg.buffer).setUint16(2, 2);
          const dv = new DataView(msg.buffer);
          dv.setInt32(4, 0);      // Raw
          dv.setInt32(8, -223);   // DesktopSize (ignorado por ahora)
          send(msg);
          encodingSent = true;
          requestFrame(false);
          continue;
        }
        if (!reader.need(4)) return;
        const msgStart = reader.off;
        const type = reader.u8();
        if (type === 0) {
          reader.u8();
          const rects = reader.u16();
          let painted = false;
          for (let i = 0; i < rects; i += 1) {
            if (!reader.need(12)) return;
            const rectStart = reader.off;
            const x = reader.u16(), y = reader.u16(), w = reader.u16(), h = reader.u16();
            const enc = reader.i32();
            state.trace = state.trace || [];
            if (state.trace.length < 5) state.trace.push({ type, rects, x, y, w, h, enc, off: reader.off });
            if (enc !== 0) throw new Error('encoding no soportado: ' + enc);
            if (!reader.need(w * h * 4)) {
              // aun no llegó el frame completo: volver al inicio del mensaje
              reader.off = msgStart;
              return;
            }
            const data = reader.take(w * h * 4);
            const img = ctx.createImageData(w, h);
            const dst = img.data;
            for (let p = 0, q = 0; p < w * h; p += 1, q += 4) {
              dst[q] = data[q];
              dst[q + 1] = data[q + 1];
              dst[q + 2] = data[q + 2];
              dst[q + 3] = 255;
            }
            ctx.putImageData(img, x, y);
            painted = true;
          }
          if (painted) {
            state.frames += 1;
            state.lastFrameAt = performance.now();
            if (state.startedAt) {
              const secs = (performance.now() - state.startedAt) / 1000;
              state.fps = Math.round((state.frames / Math.max(0.5, secs)) * 10) / 10;
            }
            statsEl.textContent = `frames=${state.frames} fps≈${state.fps} kb=${Math.round(state.bytes / 1024)}`;
            requestFrame(true);
          }
          continue;
        }
        if (type === 3) {
          if (!reader.need(7)) { reader.off = msgStart; return; }
          reader.take(3);
          const len = reader.u32();
          if (!reader.need(len)) { reader.off = msgStart; return; }
          const text = new TextDecoder().decode(reader.take(len));
          state.clipboard = text;
          document.getElementById('clip').textContent = 'portapapeles: ' + (text ? text.slice(0, 40) : '—');
          continue;
        }
        throw new Error('mensaje RFB inesperado: ' + type);
      }
    }
  } catch (err) {
    statusEl.textContent = 'error: ' + err.message;
    throw err;
  }
}

// ── entrada ──────────────────────────────────────────────────────────────

function sendPointer(mask, x, y) {
  const msg = new Uint8Array(6);
  msg[0] = 5;
  msg[1] = mask & 0xff;
  new DataView(msg.buffer).setUint16(2, Math.max(0, Math.min(state.width - 1, x | 0)));
  new DataView(msg.buffer).setUint16(4, Math.max(0, Math.min(state.height - 1, y | 0)));
  state.pointer = { mask, x, y };
  send(msg);
}

const KEYMAP = {
  Backspace: 0xFF08, Tab: 0xFF09, Enter: 0xFF0D, Escape: 0xFF1B,
  Left: 0xFF51, Up: 0xFF52, Right: 0xFF53, Down: 0xFF54,
  Home: 0xFF50, End: 0xFF57, PageUp: 0xFF55, PageDown: 0xFF56,
  Delete: 0xFFFF, Insert: 0xFF63, Shift: 0xFFE1, Control: 0xFFE3, Alt: 0xFFE9,
  ' ': 0x20,
};

function keysym(e) {
  if (KEYMAP[e.key]) return KEYMAP[e.key];
  if (e.key.length === 1) return e.key.toUpperCase().charCodeAt(0) === e.key.charCodeAt(0) ? e.key.charCodeAt(0) : e.key.charCodeAt(0);
  return 0;
}

function sendKeyCombo(keysyms) {
  const list = (keysyms || []).filter((k) => Number.isFinite(k) && k > 0);
  for (const k of list) sendKey(true, k);
  for (const k of list.slice().reverse()) sendKey(false, k);
  return list.length;
}

function sendKey(down, key) {
  if (!key) return;
  const msg = new Uint8Array(8);
  msg[0] = 4;
  msg[1] = down ? 1 : 0;
  new DataView(msg.buffer).setUint32(4, key >>> 0);
  send(msg);
}

canvas.addEventListener('pointermove', (e) => {
  const r = canvas.getBoundingClientRect();
  const x = ((e.clientX - r.left) * state.width) / r.width;
  const y = ((e.clientY - r.top) * state.height) / r.height;
  sendPointer(state.pointer.mask, x, y);
});
canvas.addEventListener('pointerdown', (e) => {
  canvas.focus();
  const bit = e.button === 0 ? 1 : e.button === 1 ? 2 : 4;
  state.pointer.mask |= bit;
  sendPointer(state.pointer.mask, state.pointer.x, state.pointer.y);
  e.preventDefault();
});
canvas.addEventListener('pointerup', (e) => {
  const bit = e.button === 0 ? 1 : e.button === 1 ? 2 : 4;
  state.pointer.mask &= ~bit;
  sendPointer(state.pointer.mask, state.pointer.x, state.pointer.y);
  e.preventDefault();
});
canvas.addEventListener('wheel', (e) => {
  const up = e.deltaY < 0 ? 8 : 16;  // botones 4/5
  sendPointer(state.pointer.mask | up, state.pointer.x, state.pointer.y);
  sendPointer(state.pointer.mask & ~up, state.pointer.x, state.pointer.y);
  e.preventDefault();
}, { passive: false });
canvas.addEventListener('keydown', (e) => { sendKey(true, keysym(e)); e.preventDefault(); });
canvas.addEventListener('keyup', (e) => { sendKey(false, keysym(e)); e.preventDefault(); });

// ── portapapeles remoto (copiar/pegar estilo escritorio) ─────────────────

function sendClipboard(text) {
  const payload = new TextEncoder().encode(text || '');
  const msg = new Uint8Array(8 + payload.length);
  msg[0] = 6; // ClientCutText
  new DataView(msg.buffer).setUint32(4, payload.length);
  msg.set(payload, 8);
  send(msg);
}

async function getLocalClipboard() {
  try {
    return await navigator.clipboard.readText();
  } catch {
    return '';
  }
}

async function pasteLocalToRemote() {
  const text = await getLocalClipboard();
  if (text) sendClipboard(text);
  sendKey(true, 0xFFE3);   // Ctrl
  sendKey(true, 0x76);     // v
  sendKey(false, 0x76);
  sendKey(false, 0xFFE3);
  return text;
}

async function copyRemoteToLocal() {
  try {
    await navigator.clipboard.writeText(state.clipboard || '');
    return true;
  } catch {
    return false;
  }
}

document.getElementById('btn-paste').addEventListener('click', () => { void pasteLocalToRemote(); });
document.getElementById('btn-copy').addEventListener('click', () => { void copyRemoteToLocal(); });

canvas.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key.toLowerCase() === 'v') {
    e.preventDefault();
    void pasteLocalToRemote();
    return;
  }
  if (e.ctrlKey && e.key.toLowerCase() === 'c') {
    e.preventDefault();
    sendKey(true, 0xFFE3);
    sendKey(true, 0x63);
    sendKey(false, 0x63);
    sendKey(false, 0xFFE3);
    return;
  }
}, true);

// API para pruebas automatizadas
window.__rfb = {
  state,
  connect,
  sendClipboard,
  sendKeyCombo,
  pasteLocalToRemote,
  copyRemoteToLocal,
  testInput() {
    sendPointer(1, 120, 90);
    sendPointer(0, 120, 90);
    sendKey(true, 0x34);   // '4'
    sendKey(false, 0x34);
    return true;
  },
};

// Modo embebido: ocultar la barra propia y reportar estado al panel padre.
const params = new URLSearchParams(location.search);
if (params.get('embed') === '1') {
  const bar = document.getElementById('bar');
  if (bar) bar.style.display = 'none';
}
setInterval(() => {
  try {
    window.parent.postMessage({
      type: 'rfb-state',
      frames: state.frames,
      fps: state.fps,
      width: state.width,
      height: state.height,
      clipboard: state.clipboard,
    }, '*');
  } catch (e) { /* sin padre */ }
}, 500);

connect(`ws://${location.hostname}:5902/`);
