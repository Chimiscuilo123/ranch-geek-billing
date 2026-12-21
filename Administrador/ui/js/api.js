// api.js — cliente HTTP de la UI.
// Habla con el host LOCAL (mismo origen), que hace de proxy hacia el servidor real.
// Ventajas: sin CORS, un solo token, un solo lugar donde manejar errores.

let TOKEN = '';
let USER_ID = '';
const BASE = '/api';

export class ApiError extends Error {
  constructor(status, detail, path) {
    super(detail || `Error ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
    this.path = path;
  }
  get isOffline() { return this.status === 0 || this.status === 502 || this.status === 503; }
}

function headers(extra = {}) {
  const h = { 'X-Host-Token': TOKEN, Accept: 'application/json', ...extra };
  if (USER_ID) h['X-User-Id'] = USER_ID;
  return h;
}

async function parseError(resp, path) {
  let detail = `Error ${resp.status}`;
  try {
    const data = await resp.json();
    if (data && (data.detail || data.error)) {
      detail = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail);
    }
  } catch { /* respuesta no JSON: se deja el mensaje genérico */ }
  return new ApiError(resp.status, detail, path);
}

async function request(method, path, { body, params, raw = false, timeoutMs = 15000 } = {}) {
  let url = BASE + path;
  if (params && Object.keys(params).length) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    }
    const s = qs.toString();
    if (s) url += (url.includes('?') ? '&' : '?') + s;
  }

  const init = { method, headers: headers(), cache: 'no-store' };
  if (body !== undefined && method !== 'GET') {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  // Dos intentos para GET: el primer arranque del servidor (o un pico) ya no
  // muestra "Tiempo de espera agotado" en la cara del usuario.
  const attempts = method === 'GET' ? 2 : 1;
  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : 0;
    let resp = null;
    try {
      resp = await fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      const aborted = err && err.name === 'AbortError';
      lastError = new ApiError(0, aborted ? 'Tiempo de espera agotado' : 'Sin conexión con el servidor', path);
      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, 350));
        continue;
      }
      throw lastError;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!resp.ok) throw await parseError(resp, path);
    if (raw) return resp;
    if (resp.status === 204) return null;
    const text = await resp.text();
    return text ? JSON.parse(text) : null;
  }

  throw lastError || new ApiError(0, 'Sin conexión con el servidor', path);
}

export const api = {
  init(token) { TOKEN = token || ''; },
  setUser(id) { USER_ID = id === null || id === undefined || id === '' ? '' : String(id); },
  get token() { return TOKEN; },

  get:  (path, params, opts = {}) => request('GET', path, { params, ...opts }),
  post: (path, body, params, opts = {}) => request('POST', path, { body, params, ...opts }),
  put:  (path, body, opts = {}) => request('PUT', path, { body, ...opts }),
  del:  (path, opts = {}) => request('DELETE', path, opts),
  raw:  (path, params) => request('GET', path, { params, raw: true }),

  /** Llamada a un endpoint nativo del host (/native/*). */
  async native(path, body, method = 'POST', options = {}) {
    const opts = { method, headers: headers() };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    let resp;
    const controller = new AbortController();
    const timer = options.timeoutMs > 0 ? setTimeout(() => controller.abort(), options.timeoutMs) : 0;
    opts.signal = controller.signal;
    try {
      resp = await fetch(path, opts);
    } catch (err) {
      if (err && err.name === 'AbortError') throw new ApiError(0, 'Tiempo de espera agotado', path);
      throw new ApiError(0, 'El host local no responde', path);
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!resp.ok) throw await parseError(resp, path);
    if (resp.status === 204) return null;
    const text = await resp.text();
    return text ? JSON.parse(text) : null;
  },
};
