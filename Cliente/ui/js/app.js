// app.js — arranque, router de pantallas y objecto compartido `ctx`.
// Es el único módulo que conoce a todos los demás.

import { api, ApiError } from './api.js';
import { realtime } from './realtime.js';

/* ────────────────────────────────────────────── estado global ── */

const BOOT = { config: null, startedAt: performance.now(), screen: null };

const store = {
  user: null,
  station: null,
  server: '',
  kioskActive: false,
  serverReachable: false,
  idleSec: 0,
  // Pantalla de entrada elegida desde el admin ("dashboard" | "menu").
  startScreen: 'dashboard',
};

const listeners = {
  user: new Set(),
  screen: new Set(),
  connectivity: new Set(),
};

function emit(map, payload) {
  for (const fn of map) { try { fn(payload); } catch (e) { console.error('[ctx]', e); } }
}

/* ──────────────────────────────────────────────── utilidades UI ── */

function toast(msg, kind = 'info', ttl = 4200) {
  const host = document.getElementById('toast-host');
  if (!host) return;
  const el = document.createElement('div');
  el.className = `toast toast--${kind}`;
  el.textContent = String(msg);
  host.appendChild(el);
  setTimeout(() => {
    el.classList.add('dying');
    setTimeout(() => el.remove(), 200);
  }, ttl);
}

function confirmDialog({ title = '¿Confirmar?', text = '', ok = 'Aceptar', cancel = 'Cancelar' } = {}) {
  return new Promise((resolve) => {
    const host = document.getElementById('overlay-host');
    const wrap = document.createElement('div');
    wrap.className = 'overlay';
    wrap.innerHTML = `
      <div class="dialog" role="dialog" aria-modal="true">
        <div class="dialog__head"><div class="dialog__title"></div></div>
        <div class="dialog__body"><p class="dialog__text dim"></p></div>
        <div class="dialog__foot">
          <button class="btn" data-act="cancel"></button>
          <button class="btn btn--primary" data-act="ok"></button>
        </div>
      </div>`;
    // texto por textContent: nunca innerHTML con datos
    wrap.querySelector('.dialog__title').textContent = title;
    wrap.querySelector('.dialog__text').textContent = text;
    wrap.querySelector('[data-act="cancel"]').textContent = cancel;
    wrap.querySelector('[data-act="ok"]').textContent = ok;
    host.appendChild(wrap);

    const done = (value) => {
      wrap.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(value);
    };
    const onKey = (ev) => {
      if (ev.key === 'Escape') { ev.preventDefault(); done(false); }
      if (ev.key === 'Enter') { ev.preventDefault(); done(true); }
    };
    wrap.querySelector('[data-act="ok"]').addEventListener('click', () => done(true));
    wrap.querySelector('[data-act="cancel"]').addEventListener('click', () => done(false));
    wrap.addEventListener('click', (ev) => { if (ev.target === wrap) done(false); });
    document.addEventListener('keydown', onKey, true);
    wrap.querySelector('[data-act="ok"]').focus();
  });
}

/* ──────────────────────────────────────────── router de pantallas ── */

const mountedCss = new Set();
let screenToken = 0;
let currentCleanup = null;

function loadCss(id) {
  if (mountedCss.has(id)) return;
  mountedCss.add(id);
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = `css/${id}.css`;
  document.head.appendChild(link);
}

/** Manda una línea al host.log (ayuda a diagnosticar sin abrir la consola). */
function logToHost(message) {
  try {
    void api.native('/native/log', { message: String(message).slice(0, 400) }).catch(() => {});
  } catch { /* el log nunca debe romper la UI */ }
}

async function mountScreen(id, params = {}) {
  if (id === BOOT.screen && !params.force) return;
  const myToken = ++screenToken;
  const previousScreen = BOOT.screen;
  logToHost(`pantalla ${previousScreen || '(inicio)'} -> ${id}`);
  // Pantalla de carga configurable: solo al entrar a la sesión desde el bloqueo
  // (login/desbloqueo), antes de mostrar dashboard o menú.
  const sessionLoading = previousScreen === 'lockscreen' && id === 'panel' && clientLoading.enabled;
  if (sessionLoading) showLoadingScreen();
  const root = document.getElementById('screen-root');
  if (currentCleanup) {
    try { currentCleanup(); } catch (e) { console.error('[cleanup]', e); }
    currentCleanup = null;
  }
  root.innerHTML = '';
  document.documentElement.dataset.screen = id;
  BOOT.screen = id;
  emit(listeners.screen, { id, params });

  let html = '';
  try {
    const resp = await fetch(`screens/${id}.html`, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`No se pudo cargar screens/${id}.html (${resp.status})`);
    html = await resp.text();
  } catch (err) {
    console.error('[router]', err);
    toast(`No se pudo abrir la pantalla "${id}"`, 'err');
    if (sessionLoading) hideLoadingScreen();
    return;
  }
  if (myToken !== screenToken) return; // cambió de pantalla mientras cargaba

  root.innerHTML = html;
  loadCss(id);

  let mod;
  try {
    mod = await import(`./${id}.js`);
  } catch (err) {
    console.error('[router] import', err);
    toast(`Error cargando ${id}.js`, 'err');
    if (sessionLoading) hideLoadingScreen();
    return;
  }
  if (myToken !== screenToken) return;

  try {
    const cleanup = await mod.mount(root, ctx);
    if (typeof cleanup === 'function') currentCleanup = cleanup;
  } catch (err) {
    console.error('[router] mount', err);
    toast(`Error al iniciar la pantalla "${id}": ${err.message}`, 'err');
  }

  // Avisa al arranque nativo (RanchGeekBoot.exe) que ya hay una pantalla
  // pintada: así el fundido descubre contenido real y no un pantallazo.
  if (!BOOT.uiReadySent && (id === 'lockscreen' || id === 'panel')) {
    BOOT.uiReadySent = true;
    setTimeout(() => {
      try { ctx.api.native('/native/ui-ready', {}).catch(() => {}); } catch (e) { /* sin host */ }
    }, 250);
  }

  // Pantalla de arranque configurable: si el admin eligió "menu", al entrar a
  // la sesión (login o sesión restaurada) se abre el menú de juegos encima del
  // panel. Al cerrarlo se vuelve al panel (el menú vive en un iframe).
  // No aplica al volver de "pause" ni con ?screen= forzado en modo dev.
  if (myToken !== screenToken) return;
  if (id === 'panel' && startScreen === 'menu'
    && previousScreen !== 'pause'
    && !(ctx.isDev() && forcedScreen)) {
    setTimeout(() => {
      if (BOOT.screen !== 'panel') return;
      window.dispatchEvent(new CustomEvent('rg-start-menu'));
    }, 120);
  }

  // Duración 0: la pantalla de carga se oculta cuando el destino está montado.
  if (sessionLoading && clientLoading.durationMs <= 0) {
    if (id === 'panel' && startScreen === 'menu'
      && previousScreen !== 'pause'
      && !(ctx.isDev() && forcedScreen)) {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        hideLoadingScreen();
      };
      window.addEventListener('rg-menu-ready', finish, { once: true });
      setTimeout(finish, 1_500); // fallback si el menú no avisa
    } else {
      requestAnimationFrame(() => requestAnimationFrame(() => hideLoadingScreen()));
    }
  }
}

/* ──────────────────────────────────────────── estado de sesión ── */

const session = {
  user: null,
  station: null,
  server: '',

  async get() {
    try {
      const r = await api.native('/native/session', undefined, 'GET');
      return r && r.data ? r.data : null;
    } catch { return null; }
  },
  async set(data) {
    try { await api.native('/native/session', { data }); } catch (e) { console.warn('[session]', e); }
  },
  async clear() {
    try { await api.native('/native/session', undefined, 'DELETE'); } catch (e) { console.warn('[session]', e); }
    this.setUser(null);
  },
  setUser(user) {
    this.user = user || null;
    store.user = this.user;
    emit(listeners.user, this.user);
  },
  onUserChange(fn) { listeners.user.add(fn); return () => listeners.user.delete(fn); },
};

/* ──────────────────────────────────── comandos nativos del host ── */

const native = {
  config: () => api.native('/native/config', undefined, 'GET'),
  status: () => api.native('/native/status', undefined, 'GET'),
  kiosk: (enabled) => api.native('/native/kiosk', { enabled: !!enabled }),
  capture: (action, opts = {}) => api.native('/native/capture', { action, ...opts }),
  hardware: () => api.native('/native/hardware', undefined, 'GET'),
  printJob: (payload) => api.native('/native/print-job', payload),
  window: (action, value) => api.native('/native/window', { action, value }),
  windowMode: () => api.native('/native/window/mode', undefined, 'GET'),
  cover: (enabled) => api.native('/native/window/cover', { enabled }),
  updateClient: (data) => api.native('/native/update-client', data),
  launch: (target) => api.native('/native/launch', { target }),
  async idleSeconds() {
    try { const s = await native.status(); return s.idle_s ?? 0; } catch { return 0; }
  },
  session: {
    get: () => session.get(),
    set: (data) => session.set(data),
    clear: () => session.clear(),
  },
};

/* ─────────────────────────────────────────────────────── ctx ── */

export const ctx = {
  api,
  realtime,
  native,
  session,
  config: null,
  boot: BOOT,
  get stationName() { return (BOOT.config && BOOT.config.station && BOOT.config.station.name) || 'PC'; },
  ui: {
    screen: (id, params) => mountScreen(id, params),
    toast,
    confirm: confirmDialog,
  },
  log: (message) => logToHost(message),
  // dev y demo se comportan igual: sin bloqueos de navegador y con ?screen= habilitado
  isDev() { return !BOOT.config || BOOT.config.app_mode !== 'kiosk'; },
  isDemo() { return Boolean(BOOT.config && BOOT.config.demo); },
  connected() { return realtime.connected && store.serverReachable; },
};

/* ─────────────────────────────────────── endurecimiento del kiosco ── */

async function videoPoster(url) {
  // Devuelve un PNG con el primer cuadro visible del video.
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.muted = true;
    video.crossOrigin = 'anonymous';
    video.preload = 'auto';
    const done = (result) => {
      try { video.removeAttribute('src'); video.load(); } catch (e) { /* noop */ }
      resolve(result);
    };
    const timer = window.setTimeout(() => done(null), 8060);
    video.addEventListener('loadeddata', () => {
      try { video.currentTime = Math.min(0.6, (video.duration || 1) / 2); } catch (e) { /* noop */ }
    });
    video.addEventListener('seeked', () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth || 1280;
        canvas.height = video.videoHeight || 720;
        canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => { window.clearTimeout(timer); done(blob); }, 'image/png');
      } catch (err) {
        window.clearTimeout(timer);
        done(null);
      }
    });
    video.addEventListener('error', () => { window.clearTimeout(timer); done(null); });
    video.src = url;
  });
}

async function syncBootMedia(cfg) {
  try {
    applyBootConfig(clientLoading);
    if (!clientBoot.enabled) {
      // Pantalla de inicio desactivada: se borra el archivo guardado en el host.
      try {
        await fetch('/native/boot-media', {
          method: 'DELETE',
          headers: { 'X-Host-Token': (api && typeof api.token === 'string' ? api.token : '') },
        });
      } catch (err) { /* sin host */ }
      return;
    }
    const media = String(clientBoot.url || '').trim();
    if (!media) return;
    // Sin atajo por localStorage: si el archivo se borró del disco hay que
    // volver a descargarlo (antes se quedaba sin medios para siempre).
    // La ruta /static/... vive en el SERVIDOR, no en el host local (127.0.0.1).
    let absolute = resolveMediaUrl(media);
    if (!/^https?:/i.test(absolute)) {
      // La config no trae la URL del servidor: se la pedimos al host.
      try {
        const info = await ctx.api.native('/native/server-url', undefined, 'GET');
        const base = String((info && info.url) || '').replace(/\/+$/, '');
        if (base) absolute = base + (media.startsWith('/') ? media : '/' + media);
      } catch (err) { /* sin host */ }
    }
    // Descarga por el HOST: evita CORS y funciona antes de que exista la UI.
    if (!/^video\//i.test(String(media).trim())) {
      try {
        const saved = await ctx.api.native('/native/boot-fetch', { url: absolute });
        if (saved && saved.ok) {
          try { window.localStorage.setItem('rg_boot_media', media); } catch (e) { /* privado */ }
          return;
        }
      } catch (err) { /* se intenta por fetch */ }
    }

    const resp = await fetch(absolute, { cache: 'no-store' });
    if (!resp.ok) return;
    const blob = await resp.blob();
    if (blob.size > 25 * 1024 * 1024) return;
    // Video: la cubierta nativa no reproduce MP4, así que se guarda el primer
    // cuadro como imagen (póster) y eso es lo que se ve al arrancar.
    if (/^video\//i.test(blob.type || '') || /\.(mp4|webm)$/i.test(media)) {
      try {
        const poster = await videoPoster(absolute);
        if (poster) {
          await fetch('/native/boot-poster', {
            method: 'POST',
            headers: {
              'Content-Type': 'image/png',
              'X-Host-Token': (api && typeof api.token === 'string' ? api.token : ''),
            },
            body: poster,
          });
          try { window.localStorage.setItem('rg_boot_media', media); } catch (e) { /* privado */ }
          return;
        }
      } catch (err) { /* sin póster */ }
    }

    const sent = await fetch('/native/boot-media', {
      method: 'POST',
      headers: { 'Content-Type': blob.type || 'image/gif' },
      body: blob,
    });
    if (sent.ok) {
      try { window.localStorage.setItem('rg_boot_media', media); } catch (e) { /* privado */ }
      console.info('[boot] pantalla de inicio sincronizada desde el administrador');
    }
  } catch (err) {
    console.warn('[boot] no se pudo sincronizar la pantalla de inicio', err);
  }
}

function installKioskLockdown() {
  // Bloquea atajos de navegador. El host además bloquea a nivel Win32 (hook de teclado).
  document.addEventListener('keydown', (ev) => {
    const k = ev.key;
    const ctrl = ev.ctrlKey || ev.metaKey;
    const block =
      (k === 'F5') || (k === 'F7') || (k === 'F12') ||
      (ctrl && (k === 'r' || k === 'R')) ||
      (ctrl && (k === 'p' || k === 'P')) ||
      (ctrl && (k === 's' || k === 'S')) ||
      (ctrl && (k === 'o' || k === 'O')) ||
      (ctrl && (k === 'u' || k === 'U')) ||
      (ctrl && ev.shiftKey && (k === 'i' || k === 'I' || k === 'j' || k === 'J' || k === 'c' || k === 'C')) ||
      (ev.altKey && k === 'ArrowLeft') ||
      (ev.altKey && k === 'ArrowRight') ||
      (k === 'BrowserBack');
    if (block) { ev.preventDefault(); ev.stopPropagation(); }
  }, true);

  document.addEventListener('contextmenu', (ev) => { ev.preventDefault(); }, true);
  document.addEventListener('dragstart', (ev) => { ev.preventDefault(); }, true);
  document.addEventListener('drop', (ev) => { ev.preventDefault(); }, true);
  document.addEventListener('selectstart', (ev) => {
    const t = ev.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    ev.preventDefault();
  }, true);

  // Nada de navegar fuera de la app (un arrastre de archivo o un enlace no rompe el kiosco)
  window.addEventListener('beforeunload', (ev) => {
    if (ctx.isDev()) return;
    if (window.__rgAllowUnload) return;
    ev.preventDefault();
    ev.returnValue = '';
  });
}

/* ─────────────────────────────────────── detección de inactividad ── */

let idleTimer = null;
let idleFlag = false;
let forcedScreen = null;   // ?screen=panel|pause|lockscreen (solo en modo dev)
let startScreen = 'dashboard'; // "dashboard" | "menu" (config client_start_screen)

/**
 * Preferencia de pantalla inicial del cliente.
 * `client_start_screen === "menu"` → abrir el menú de juegos al entrar a la
 * sesión; cualquier otro valor (o ausente) → dashboard de siempre.
 */
function resolveStartScreen(config) {
  const raw = config && typeof config === 'object' ? config.client_start_screen : '';
  const value = String(raw === undefined || raw === null ? '' : raw).trim().toLowerCase();
  return value === 'menu' ? 'menu' : 'dashboard';
}

/* ── pantalla de carga configurable (GIF) después del login ─────────────── */

let clientLoading = { enabled: false, gifUrl: '', message: 'Cargando…', durationMs: 0, bootMs: 0 };
let clientBoot = { enabled: false, url: '', fit: 'cover', ms: 0, message: '' };
let startupSplashShown = false;
let loadingEl = null;
let loadingHideTimer = 0;
let loadingSafetyTimer = 0;

function truthyConfig(value) {
  if (value === true) return true;
  if (value === false || value === undefined || value === null) return false;
  const text = String(value).trim().toLowerCase();
  return text === '1' || text === 'true' || text === 'yes' || text === 'si' || text === 'sí' || text === 'on';
}

/**
 * Claves que escribe el admin:
 * `client_loading_enabled` (1/0), `client_loading_gif_url`,
 * `client_loading_message` y `client_loading_duration_ms`
 * (0 = ocultar cuando el destino esté montado; tope de seguridad 8 s).
 */
function resolveLoadingConfig(config) {
  const raw = config && typeof config === 'object' ? config : {};
  const gifUrl = String(raw.client_loading_gif_url === undefined || raw.client_loading_gif_url === null
    ? '' : raw.client_loading_gif_url).trim();
  const message = String(raw.client_loading_message === undefined || raw.client_loading_message === null
    ? '' : raw.client_loading_message).trim();
  let durationMs = Number(raw.client_loading_duration_ms);
  if (!Number.isFinite(durationMs) || durationMs < 0) durationMs = 0;
  durationMs = Math.min(8_000, Math.round(durationMs));
  let bootMs = Number(raw.client_boot_duration_ms);
  if (!Number.isFinite(bootMs) || bootMs < 0) bootMs = durationMs;
  bootMs = Math.min(600000, Math.max(0, Math.trunc(bootMs)));

  return {
    _boot: {
      enabled: truthyConfig(raw.client_boot_enabled !== undefined ? raw.client_boot_enabled : raw.client_loading_enabled),
      url: String(raw.client_boot_media_url || raw.client_loading_gif_url || '').trim(),
      fit: String(raw.client_boot_fit || 'cover').trim() === 'contain' ? 'contain' : 'cover',
      ms: bootMs,
      message: String(raw.client_boot_message !== undefined ? raw.client_boot_message : (raw.client_loading_message || '')).trim(),
    },
    bootMs,
    enabled: truthyConfig(raw.client_loading_enabled),
    gifUrl,
    message,
    durationMs,
  };
}

function showLoadingScreen() {
  if (!clientLoading.enabled) return;
  hideLoadingScreen(true);

  const overlay = document.createElement('div');
  overlay.className = 'app-loading';
  overlay.id = 'app-loading';
  overlay.setAttribute('role', 'status');
  overlay.setAttribute('aria-live', 'polite');

  const box = document.createElement('div');
  box.className = 'app-loading__box';

  const media = document.createElement('div');
  media.className = 'app-loading__media';
  const spinner = document.createElement('div');
  spinner.className = 'app-loading__spinner';
  spinner.setAttribute('aria-hidden', 'true');
  const img = document.createElement('img');
  img.className = 'app-loading__gif';
  img.alt = '';
  img.hidden = true;
  media.appendChild(spinner);
  media.appendChild(img);

  const message = document.createElement('p');
  message.className = 'app-loading__message';
  message.textContent = clientLoading.message || 'Preparando tu sesión…';

  box.appendChild(media);
  box.appendChild(message);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
  loadingEl = overlay;
  document.documentElement.dataset.loading = '1';

  if (clientLoading.gifUrl) {
    img.addEventListener('load', () => {
      img.hidden = false;
      spinner.hidden = true;
    }, { once: true });
    img.addEventListener('error', () => {
      img.hidden = true;
      spinner.hidden = false;
    }, { once: true });
    img.src = clientLoading.gifUrl;
  }

  requestAnimationFrame(() => {
    if (loadingEl) loadingEl.classList.add('app-loading--visible');
  });
  // Tope de seguridad: nunca dejar la pantalla de carga más de 8 s.
  loadingSafetyTimer = setTimeout(() => hideLoadingScreen(), 8_000);
  if (clientLoading.durationMs > 0) {
    loadingHideTimer = setTimeout(() => hideLoadingScreen(), clientLoading.durationMs);
  }
}

function hideLoadingScreen(immediate = false) {
  clearTimeout(loadingHideTimer);
  clearTimeout(loadingSafetyTimer);
  loadingHideTimer = 0;
  loadingSafetyTimer = 0;
  const el = loadingEl;
  loadingEl = null;
  delete document.documentElement.dataset.loading;
  if (!el) return;
  if (immediate) {
    el.remove();
    return;
  }
  el.classList.add('app-loading--hiding');
  const remove = () => { try { el.remove(); } catch { /* ya estaba */ } };
  el.addEventListener('transitionend', remove, { once: true });
  setTimeout(remove, 500);
}

function startIdleWatch() {
  const tick = async () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (document.hidden) return;      // si está minimizado no hace falta
    let sec = 0;
    try { sec = await native.idleSeconds(); } catch { sec = 0; }
    store.idleSec = sec;
    const idle = sec >= 30;           // 30 s sin input → modo reposo
    if (idle !== idleFlag) {
      idleFlag = idle;
      document.documentElement.dataset.idle = idle ? '1' : '0';
      window.dispatchEvent(new CustomEvent('idle-change', { detail: { idle } }));
    }
    idleTimer = setTimeout(tick, 15_000);
  };
  tick();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
}

/* ──────────────────────────────────────────────── arranque ── */

function readToken() {
  const url = new URL(location.href);
  const t = url.searchParams.get('t');
  forcedScreen = url.searchParams.get('screen');
  if (t) {
    try { sessionStorage.setItem('host_token', t); } catch { /* modo privado */ }
    url.searchParams.delete('t');
    history.replaceState(null, '', url.pathname + (url.search ? url.search : ''));
    return t;
  }
  try { return sessionStorage.getItem('host_token') || ''; } catch { return ''; }
}

/** Sincroniza el marco nativo DWM con el tema CSS aplicado. */
function syncNativeFrameColors(attempt = 0) {  const bridge = window.pywebview && window.pywebview.api;
  if (!bridge || typeof bridge.set_frame_colors !== 'function') {
    if (attempt < 20) setTimeout(() => syncNativeFrameColors(attempt + 1), 150);
    return;
  }
  const cs = getComputedStyle(document.documentElement);
  const bg = (cs.getPropertyValue('--bg') || '').trim() || '#0b0d12';
  const text = (cs.getPropertyValue('--fg') || '').trim() || '#e5e7eb';
  const accent = (cs.getPropertyValue('--accent') || '').trim() || '';
  try {
    const result = bridge.set_frame_colors({ bg, text, accent });
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch { /* el marco no debe romper la UI */ }
}

function applyClientVisualTheme(rawConfig) {
  const config = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  const rawMenu = config.client_menu_json;
  let menu = rawMenu;
  if (typeof rawMenu === 'string') {
    try { menu = JSON.parse(rawMenu); } catch { menu = null; }
  }
  if (!menu || typeof menu !== 'object') menu = {};
  const theme = menu.theme && typeof menu.theme === 'object' ? menu.theme : {};
  const accent0 = String(config.client_theme_accent || menu.accentColor || theme.accent || '').trim();
  const accent2 = String(config.client_theme_secondary || menu.secondaryColor || theme.accent2 || '').trim();
  const background = String(config.client_theme_bg || menu.backgroundColor || theme.background || '').trim();
  const accent = /^#[0-9a-f]{6}$/i.test(accent0) ? accent0 : '';
  if (!accent) return;
  const root = document.documentElement.style;
  const rgb = [1, 3, 5].map((i) => parseInt(accent.slice(i, i + 2), 16));
  const luminance = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  const rgba = (alpha) => `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
  root.setProperty('--accent', accent);
  if (/^#[0-9a-f]{6}$/i.test(accent2)) root.setProperty('--accent-2', accent2);
  root.setProperty('--accent-fg', luminance > 0.62 ? '#111827' : '#ffffff');
  root.setProperty('--accent-weak', rgba(0.14));
  root.setProperty('--accent-weak-2', rgba(0.28));
  root.setProperty('--glow', `0 0 0 1px ${rgba(0.28)}, 0 8px 28px ${rgba(0.16)}`);
  if (/^#[0-9a-f]{6}$/i.test(background)) root.setProperty('--bg', background);
}

function forceStartupWindow() { /* marcador */ }


function resolveMediaUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (/^(https?:|data:|blob:)/i.test(raw)) return raw;
  // Ruta relativa (/static/...): se resuelve contra el servidor, no contra el host local.
  let server = '';
  try { server = String((BOOT.config && (BOOT.config.server || BOOT.config.server_url)) || '').replace(/\/+$/, ''); } catch (e) { server = ''; }
  if (!server) {
    try { server = String((ctx && ctx.config && ctx.config.server) || '').replace(/\/+$/, ''); } catch (e) { /* sin server */ }
  }
  if (!server) return raw;
  return raw.startsWith('/') ? server + raw : server + '/' + raw;
}

function applyBootConfig(loading) {
  try {
    const boot = (loading && loading._boot) || {};
    clientBoot = {
      enabled: Boolean(boot.enabled),
      url: resolveMediaUrl(boot.url),
      fit: boot.fit === 'contain' ? 'contain' : 'cover',
      ms: Math.max(0, Number(boot.ms) || 0),
      message: String(boot.message === undefined || boot.message === null ? '' : boot.message),
    };
    const root = document.getElementById('boot');
    if (root) {
      root.classList.toggle('boot--contain', clientBoot.fit === 'contain');
      root.classList.toggle('boot--cover', clientBoot.fit !== 'contain');
      const msgEl = document.getElementById('boot-msg');
      if (msgEl) msgEl.textContent = clientBoot.message || '';
    }
  } catch (err) { console.warn('[boot] config', err); }
}

function applyBootBranding(cfg, loading) {
  try {
    const wrap = document.querySelector('.boot__logo-wrap');
    const img = document.getElementById('boot-logo');
    const mark = document.getElementById('boot-mark');
    const msg = document.getElementById('boot-msg');
    const data = cfg && typeof cfg === 'object' ? cfg : {};
    applyBootConfig(loading);
    // Prioridad: archivo de la PANTALLA DE INICIO (solo si está activa),
    // luego el logo del local.
    const bootMedia = clientBoot.enabled ? clientBoot.url : '';
    const source = String(
      bootMedia
      || data.client_logo_url
      || data.menu_logo_url
      || data.brand_logo_url
      || '',
    ).trim();
    if (!source) return;
    try {
      const bootEl = document.getElementById('boot');
      if (bootEl) bootEl.classList.add('boot--media');
    } catch (e) { /* sin boot */ }

    const isVideo = /\.(mp4|webm|ogv|ogg)(\?|#|$)/i.test(source);
    // Si el archivo no carga, la pantalla de inicio se retira en 2 s (nunca queda negro).
    const failSafe = () => { try { document.getElementById('boot')?.classList.add('done'); } catch (e) { /* sin boot */ } };
    if (isVideo && wrap) {
      const video = document.createElement('video');
      video.className = 'boot__logo boot__video';
      video.src = source;
      video.autoplay = true;
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.setAttribute('muted', '');
      video.addEventListener('loadeddata', () => {
        video.classList.add('is-ready');
        if (mark) mark.hidden = true;
        if (img) img.hidden = true;
      }, { once: true });
      video.addEventListener('error', () => {
        video.remove();
        if (mark) mark.hidden = false;
        setTimeout(failSafe, 1500);
      }, { once: true });
      wrap.appendChild(video);
      try { video.play().catch(() => {}); } catch (err) { /* autoplay bloqueado */ }
    } else if (img) {
      img.addEventListener('load', () => {
        img.hidden = false;
        if (mark) mark.hidden = true;
      }, { once: true });
      img.addEventListener('error', () => {
        img.hidden = true;
        if (mark) mark.hidden = false;
        setTimeout(failSafe, 1500);
      }, { once: true });
      img.src = source;
    }
    if (msg) msg.textContent = clientBoot.message || '';
  } catch (err) {
    console.warn('[boot] branding', err);
  }
}

function startStartupSplash() {
  if (startupSplashShown) return;
  startupSplashShown = true;
  try {
    // Aún sin config: se muestra con lo que haya y se actualiza al cargarla.
    showLoadingScreen();
  } catch (err) { console.warn('[boot] splash', err); }
}

function stopStartupSplash(minMs) {
  const wait = Math.max(0, Number(minMs) || 0);
  window.setTimeout(() => { try { hideLoadingScreen(); } catch (e) { /* sin splash */ } }, wait);
}

async function boot() {
  const bootEl = document.getElementById('boot');
  const bootMsg = document.getElementById('boot-msg');

  const token = readToken();
  api.init(token);

  // 1-2. Arranque rápido: la configuración del host es local (rápida); el
  // servidor y la configuración del cliente se consultan en paralelo y NO
  // bloquean el bloqueo más de 400 ms.
  const cfgPromise = native.config().catch((err) => {
    console.error('[boot] /native/config', err);
    return { station: { id: 0, name: 'PC' }, server: '', app_mode: 'dev', version: '?' };
  });
  const healthPromise = api.get('/health', undefined, { timeoutMs: 900 }).then(() => true).catch(() => false);
  const clientCfgPromise = api.get('/config/', undefined, { timeoutMs: 2500 }).catch(() => null);

  const applyClientConfig = (clientCfg) => {
    if (!clientCfg) {
      startScreen = 'dashboard';
      return;
    }
    try {
      const lang = (clientCfg && clientCfg.ui_language) || (window.RG_I18N && RG_I18N.stored()) || 'es';
      if (window.RG_I18N) RG_I18N.set(lang);
    } catch (_i18nErr) { /* sin idioma configurado */ }
    applyClientVisualTheme(clientCfg);
    startScreen = resolveStartScreen(clientCfg);
    clientLoading = resolveLoadingConfig(clientCfg);
    applyBootBranding(clientCfg, clientLoading);
    // Si la cubierta nativa ya mostró el GIF/video, se evita repetirlo acá.
    try {
      ctx.api.native('/native/cover-state', undefined, 'GET').then((info) => {
        if (info && (info.media_shown || info.from_stub)) {
          clientBoot = { ...clientBoot, enabled: false, url: '', ms: 0 };
          clientLoading = { ...clientLoading, bootMs: 0, durationMs: 0 };
        }
      }).catch(() => { /* sin host */ });
    } catch (err) { /* sin host */ }
    void syncBootMedia(clientCfg);
  };

  BOOT.config = await cfgPromise;
  ctx.config = BOOT.config;
  document.documentElement.dataset.mode = ctx.isDev() ? 'dev' : 'kiosk';

  // Configuración visual: como mucho 400 ms; si tarda, se aplica después.
  const quickCfg = await Promise.race([
    clientCfgPromise,
    new Promise((resolve) => { window.setTimeout(() => resolve(null), 400); }),
  ]);
  if (quickCfg) {
    applyClientConfig(quickCfg);
  } else {
    clientCfgPromise.then((cfg) => { try { applyClientConfig(cfg); } catch (_e) { /* opcional */ } });
  }

  void healthPromise.then((ok) => {
    store.serverReachable = Boolean(ok);
    if (!ok) {
      if (bootEl) bootEl.dataset.offline = '1';
      if (bootMsg) bootMsg.textContent = 'Servidor no disponible — reintentando…';
    }
  });



  // 3. Tiempo real
  realtime.onState((s) => {
    if (s === 'open') { store.serverReachable = true; emit(listeners.connectivity, true); }
    if (s === 'closed') emit(listeners.connectivity, false);
  });
  realtime.on('client_update', async (msg) => {
    const data = (msg && msg.data) || msg || {};
    if (!data || !data.url) return;
    toast('Actualización recibida. Instalando…', 'info');
    try {
      await native.updateClient(data);
    } catch (err) {
      console.error('[update]', err);
      toast('No se pudo iniciar la actualización del cliente', 'err');
    }
  });
  realtime.on('client_power', async (msg) => {
    const data = (msg && msg.data) || msg || {};
    const action = String(data.action || '').toLowerCase();
    if (!action) return;
    try {
      const res = await ctx.api.native('/native/power', { action, confirm: true, remote: true, delay_s: Number(data.delay_s) || 0 });
      if (res && res.ok) {
        toast(action === 'restart' ? 'Reiniciando el equipo…' : 'Apagando el equipo…', 'info');
      } else {
        toast((res && res.error) || 'El equipo no permite esa acción', 'err');
      }
    } catch (err) {
      console.error('[power]', err);
      toast('No se pudo ejecutar la acción de energía', 'err');
    }
  });

  realtime.on('client_command', async (msg) => {
    const data = (msg && msg.data) || msg || {};
    const action = String(data.action || '').toLowerCase();
    if (!action) return;
    if (action === 'sync_config') {
      // El administrador cambió algo (publicidad, textos, cuadros): se descarta
      // la caché del host y se recarga la interfaz con todo lo nuevo.
      let ok = false;
      try {
        const res = await ctx.api.native('/native/refresh-config', {});
        ok = Boolean(res && res.ok);
      } catch (err) {
        ok = false;
      }
      try {
        await ctx.api.post(`/stations/${(BOOT.config && BOOT.config.station && BOOT.config.station.id) || 0}/cmd-result`, {
          action, ok, output: ok ? 'configuración recargada' : 'no se pudo refrescar', data: {},
        });
      } catch (err) { /* sin resultado */ }
      try { toast(ok ? 'Configuración actualizada' : 'No se pudo actualizar la configuración', ok ? 'ok' : 'err'); } catch (e) { /* sin toast */ }
      if (ok) {
        window.__rgAllowUnload = true;
        setTimeout(() => { window.location.reload(); }, 600);
      }
      return;
    }
    let result = { ok: false, error: 'sin host' };
    try {
      result = await ctx.api.native('/native/cmd', { action, payload: data.payload || {} });
    } catch (err) {
      result = { ok: false, error: String(err && err.message ? err.message : err) };
    }
    try {
      await ctx.api.post(`/stations/${(BOOT.config && BOOT.config.station && BOOT.config.station.id) || 0}/cmd-result`, {
        action,
        ok: Boolean(result && result.ok),
        output: (result && (result.output || result.error)) || '',
        data: result || {},
      });
    } catch (err) { console.warn('[cmd] resultado', err); }
    if (action === 'apps' || action === 'exec' || action === 'batch' || action === 'file') {
      try { toast(`Comando recibido: ${action}`, 'info'); } catch (e) { /* sin toast */ }
    }
  });

  realtime.start(token);

  session.station = BOOT.config.station || null;
  session.server = BOOT.config.server || '';
  store.station = session.station;
  store.server = session.server;

  // 4. Endurecimiento (solo fuera de dev)
  if (!ctx.isDev()) installKioskLockdown();

  // 5. Pantalla inicial:
  //    a) ?screen=... solo en modo dev (nunca en kiosco: sería saltarse el bloqueo)
  //    b) si el journal tiene una sesión activa, se restaura el panel
  //    c) si no, la lockscreen
  let initial = 'lockscreen';
  if (ctx.isDev() && forcedScreen) {
    initial = forcedScreen;
  } else {
    const journal = await session.get();
    const adminSession = Boolean(journal && journal.mode === 'admin');
    if (adminSession) {
      // Un reinicio no debe volver a entrar como administrador: el equipo
      // tiene que quedar en el bloqueo (crítico cuando el cliente es el shell).
      try { await session.clear(); } catch (e) { /* sin journal */ }
      initial = 'lockscreen';
      console.info('[app] sesión de administrador descartada al arrancar');
    } else if (journal && journal.user && journal.active) {
      session.setUser(journal.user);
      initial = 'panel';
      console.info('[app] sesión local restaurada para', journal.user.full_name || journal.user.username);
    }
  }
  // Tiempo mínimo de la pantalla de arranque (configurable en el admin).
  const bootMinMs = Math.max(0, Number(clientBoot.ms || clientLoading.bootMs || clientLoading.durationMs) || 0);
  // Si hay archivo configurado, nunca desaparecer antes de 1.5 s (que se alcance a ver).
  const bootForceMin = clientBoot.url ? 1500 : 0;
  const bootStarted = performance.now();
  // La ventana arranca siempre completa: si quedó en mini barra/compacto de
  // una sesión anterior, no habría forma de volver sin escritorio (shell).
  await mountScreen(initial);
  // El modo de ventana se ajusta después de mostrar la pantalla: no retrasa el
  // bloqueo (es una llamada al host, pero ya no está en el camino crítico).
  try {
    if (!ctx.isDev()) void api.native('/native/window/mode', { mode: 'normal' });
  } catch (e) { /* sin host */ }
  if (Math.max(bootMinMs, bootForceMin) > 0) {
    const remaining = Math.max(bootMinMs, bootForceMin) - (performance.now() - bootStarted);
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
  }
  syncNativeFrameColors();
  const nativeBridge = window.pywebview && window.pywebview.api;
  if (nativeBridge && typeof nativeBridge.frontend_ready === 'function') {
    try { nativeBridge.frontend_ready(); } catch { /* opcional */ }
  }

  // 6. Primer plano
  if (bootEl) {
    bootEl.classList.add('done');
    setTimeout(() => bootEl.remove(), 500);
  }
  startIdleWatch();
  if (!store.serverReachable) void retryServerBootstrap();
  console.info('[app] listo en', Math.round(performance.now() - BOOT.startedAt), 'ms');
}

window.addEventListener('error', (ev) => {
  console.error('[window.error]', ev.error || ev.message);
});
window.addEventListener('unhandledrejection', (ev) => {
  const reason = ev.reason;
  if (reason instanceof ApiError && reason.isOffline) {
    store.serverReachable = false;
    return; // la UI ya muestra "sin conexión"; no hace falta un toast por cada intento
  }
  console.error('[unhandledrejection]', reason);
});

window.__APP__ = {
  ctx,
  store,
  mountScreen,
  logToHost,
  getStartScreen: () => startScreen,
  getLoadingConfig: () => ({ ...clientLoading }),
}; // ayuda para depurar en modo dev

let serverRetryStarted = false;
async function retryServerBootstrap() {
  if (serverRetryStarted) return;
  serverRetryStarted = true;
  try {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      try {
        await api.get('/health', undefined, { timeoutMs: 1500 });
        store.serverReachable = true;
        const cfg = await api.get('/config/', undefined, { timeoutMs: 2000 });
        applyClientVisualTheme(cfg);
        startScreen = resolveStartScreen(cfg);
        clientLoading = resolveLoadingConfig(cfg);
        BOOT.startScreen = startScreen;
        store.startScreen = startScreen;
        emit(listeners.connectivity, true);
        console.info('[boot] servidor detectado; configuración aplicada');
        return;
      } catch {
        // El resolver del host sigue buscando; se reintenta sin bloquear la UI.
      }
    }
  } finally {
    serverRetryStarted = false;
  }
}

boot();

