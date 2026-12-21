// realtime.js — WebSocket con reconexión, heartbeat y suscripción por tipo.
// El WS solo AVISA que algo cambió; los datos siempre se piden por HTTP.

const HEARTBEAT_MS = 20_000;
const MAX_BACKOFF_MS = 30_000;

export class Realtime {
  constructor() {
    this._ws = null;
    this._handlers = new Map();   // type -> Set<fn>
    this._any = new Set();        // handlers para todos los mensajes
    this._attempt = 0;
    this._stopped = true;
    this._hb = null;
    this._retry = null;
    this._token = '';
    this.state = 'closed';
    this._onState = new Set();
  }

  get connected() { return this.state === 'open'; }

  on(type, fn) {
    if (type === '*') { this._any.add(fn); return () => this._any.delete(fn); }
    if (!this._handlers.has(type)) this._handlers.set(type, new Set());
    this._handlers.get(type).add(fn);
    return () => this._handlers.get(type)?.delete(fn);
  }

  onState(fn) {
    this._onState.add(fn);
    // Reportar el estado actual: el WebSocket puede haber abierto ANTES de que
    // la pantalla registre su handler (el badge quedaba en "Conectando…").
    try { fn(this.state); } catch { /* no romper por un handler */ }
    return () => this._onState.delete(fn);
  }

  start(token) {
    this._token = token || '';
    this._stopped = false;
    this._open();
  }

  stop() {
    this._stopped = true;
    clearTimeout(this._retry);
    clearInterval(this._hb);
    if (this._ws) {
      try { this._ws.close(); } catch { /* ya cerrado */ }
      this._ws = null;
    }
    this._setState('closed');
  }

  send(obj) {
    if (!this.connected) return false;
    try {
      this._ws.send(JSON.stringify(obj));
      return true;
    } catch { return false; }
  }

  _setState(s) {
    if (this.state === s) return;
    this.state = s;
    for (const fn of this._onState) { try { fn(s); } catch { /* no romper por un handler */ } }
  }

  _url() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}/ws?t=${encodeURIComponent(this._token)}`;
  }

  _open() {
    if (this._stopped) return;
    if (this._ws && (this._ws.readyState === WebSocket.OPEN || this._ws.readyState === WebSocket.CONNECTING)) return;
    this._setState('connecting');
    let ws;
    try {
      ws = new WebSocket(this._url());
    } catch {
      this._scheduleRetry();
      return;
    }
    this._ws = ws;

    ws.onopen = () => {
      this._attempt = 0;
      this._setState('open');
      clearInterval(this._hb);
      this._hb = setInterval(() => {
        if (this.connected) this.send({ type: 'ping' });
      }, HEARTBEAT_MS);
    };

    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'pong' || msg.type === 'ping') return;

      const set = this._handlers.get(msg.type);
      if (set) for (const fn of set) { try { fn(msg); } catch (e) { console.error('[realtime]', e); } }
      for (const fn of this._any) { try { fn(msg); } catch (e) { console.error('[realtime]', e); } }
    };

    ws.onclose = () => {
      clearInterval(this._hb);
      this._ws = null;
      this._setState('closed');
      this._scheduleRetry();
    };

    ws.onerror = () => { /* onclose se encarga */ };
  }

  _scheduleRetry() {
    if (this._stopped) return;
    const delay = Math.min(MAX_BACKOFF_MS, 1000 * (2 ** this._attempt));
    this._attempt = Math.min(this._attempt + 1, 5);
    clearTimeout(this._retry);
    this._retry = setTimeout(() => this._open(), delay);
  }
}

export const realtime = new Realtime();
