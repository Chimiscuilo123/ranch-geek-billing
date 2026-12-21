// lockscreen.js — pantalla de bloqueo del cliente WebView2.
// Contrato: docs/CONTRATO.md §3 (módulo de pantalla) y §4 (ctx).
//
// Modelo de acceso (aclaración del dueño):
//   • UN solo formulario de usuario + contraseña. El sistema detecta quién es:
//       1. POST /users/login {username,password} → staff/admin.
//       2. Si falla, POST /clients/login {username,password} → cliente.
//       3. Si ambos fallan → mensaje genérico (no se revela cuál falló).
//   • Invitado sin cuenta: POST /stations/{id}/start {minutes} si la config lo permite.
//   • PIN: sólo como respaldo legacy opcional (config `show_pinpad`).
//
// Se conserva todo lo anterior: reloj, fondo de partículas, conexión WS+health,
// promociones, kiosco administrativo (/native/kiosk, /native/power), cleanup.
//
// Todo dato del servidor se pinta con textContent: nunca innerHTML.
// Las contraseñas y PINs no se registran en consola ni se persisten.

export const id = 'lockscreen';

/* ═══════════════════════════════ constantes ══════════════════════════════ */

const PIN_RE = /^\d{4,8}$/;
const PIN_MAX = 8;
const FRAME_INTERVAL_MS = 1000 / 22;      // ~22 fps para el fondo animado
const HEALTH_BASE_MS = 1000;              // primer reintento de /health
const HEALTH_MAX_MS = 30_000;             // techo del backoff
const CONFIG_TIMEOUT_MS = 2500;           // no bloquear el arranque sin servidor
const LOGIN_TIMEOUT_MS = 25_000;          // tope para un intento de acceso
const SETUP_RETRY_MS = 15_000;            // reintento del panel de conexión
const SETUP_CALL_TIMEOUT_MS = 15_000;     // tope por llamada nativa del panel
const SERVER_HOST_KEY = 'cliente_web:server_host';
const STATION_NAME_KEY = 'cliente_web:station_name';

const VIEW_TITLES = {
  account: 'Ingresá con tu cuenta',
  guest: 'Acceso de invitado',
  pin: 'Acceso con PIN',
};

const VIEW_SUBS = {
  account: 'Usá tu usuario y contraseña. El sistema detecta si sos cliente o personal del cyber.',
  guest: 'Sin cuenta. La sesión la cobra el operador en el mostrador.',
  pin: 'Acceso heredado con el PIN de tu cuenta.',
};

const MSG = {
  credentials: 'Usuario o contraseña incorrectos.',
  offline: 'Sin conexión con el servidor. Avisá al operador.',
  timeout: 'El servidor tardó demasiado. Intentá de nuevo.',
  stationMissing: 'La estación no está registrada en el servidor.',
  startFailed: 'No se pudo abrir la sesión. Avisá al operador.',
  noPassword: 'Esta cuenta no tiene contraseña configurada.',
};

// Defaults si la clave `lockscreen_login_json` no existe o falla el fetch.
const LOGIN_DEFAULTS = Object.freeze({
  client: true,
  admin: true,
  guest: false,
  guest_minutes: 30,
  client_title: VIEW_TITLES.account,
  admin_title: 'Acceso de administrador',
  guest_title: VIEW_TITLES.guest,
  show_pinpad: false,
});

const DATE_FORMAT = new Intl.DateTimeFormat('es-MX', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

/* ═══════════════════════════ helpers de formato ══════════════════════════ */

function pad2(value) {
  return value < 10 ? `0${value}` : String(value);
}

function formatClock(date) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function formatDateES(date) {
  const text = DATE_FORMAT.format(date);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Símbolo de moneda de la configuración del host (fallback: $). */
function currencySymbol(ctx) {
  try {
    const config = ctx && ctx.config;
    const symbol = config && config.currency_symbol;
    if (typeof symbol === 'string' && symbol.trim() !== '') return symbol.trim();
  } catch {
    /* configuración ausente o congelada: se sigue con el fallback */
  }
  return '$';
}

function formatMoney(value, symbol) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return symbol + number.toLocaleString('es-MX', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** Resuelve con `fallback` si la promesa tarda más de `ms` (arranque defensivo). */
function withTimeout(promise, ms, fallback) {
  return new Promise((resolve) => {
    let done = false;
    const timer = window.setTimeout(() => {
      if (done) return;
      done = true;
      resolve(fallback);
    }, ms);
    Promise.resolve(promise).then(
      (value) => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/** Rechaza con `{timeout:true}` si el intento de acceso pasa de `timeoutMs`. */
function withLoginTimeout(promise, timeoutMs) {
  return new Promise((resolve, reject) => {
    const wait = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : LOGIN_TIMEOUT_MS;
    let done = false;
    const timer = window.setTimeout(() => {
      if (done) return;
      done = true;
      const error = new Error('Tiempo de espera agotado');
      error.status = 0;
      error.timeout = true;
      reject(error);
    }, wait);
    Promise.resolve(promise).then(
      (value) => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function parseJson(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'object') return value;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/* ═══════════════════ fondo animado (canvas 2D, bajo consumo) ═════════════ */

/**
 * Campo de partículas suaves sobre un canvas a pantalla completa.
 * No dibuja más rápido que FRAME_INTERVAL_MS y se detiene por completo cuando
 * la pestaña está oculta, cuando <html data-idle="1"> o si el usuario prefiere
 * menos movimiento (en ese caso deja un único fotograma estático).
 * Los colores salen de tokens.css: cero colores literales en JS.
 */
function createParticleField(canvas, host) {
  const g = canvas && typeof canvas.getContext === 'function'
    ? canvas.getContext('2d', { alpha: true })
    : null;
  if (!g || !host) return { sync() {}, destroy() {} };

  const media = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

  const rootStyle = window.getComputedStyle(document.documentElement);
  const palette = ['--accent', '--info', '--fg-muted']
    .map((name) => rootStyle.getPropertyValue(name).trim())
    .filter((color) => color !== '');
  if (palette.length === 0) return { sync() {}, destroy() {} };

  let width = 1;
  let height = 1;
  let dpr = 1;
  let particles = [];
  let rafId = 0;
  let running = false;
  let lastDraw = 0;
  let resizeTimer = 0;
  let destroyed = false;

  function prefersReduced() {
    return !!media && media.matches;
  }

  function isIdle() {
    return document.documentElement.dataset.idle === '1';
  }

  function spawn() {
    const count = Math.min(90, Math.max(26, Math.round((width * height) / 22_000)));
    particles = [];
    for (let i = 0; i < count; i += 1) {
      particles.push({
        x: Math.random() * width,
        y: Math.random() * height,
        radius: 0.7 + Math.random() * 1.9,
        vx: (Math.random() - 0.5) * 0.18,
        vy: (Math.random() - 0.5) * 0.18 - 0.03,
        alpha: 0.16 + Math.random() * 0.42,
        color: palette[i % palette.length],
      });
    }
  }

  function step() {
    for (const particle of particles) {
      particle.x += particle.vx;
      particle.y += particle.vy;
      if (particle.x < -12) particle.x = width + 12;
      else if (particle.x > width + 12) particle.x = -12;
      if (particle.y < -12) particle.y = height + 12;
      else if (particle.y > height + 12) particle.y = -12;
    }
  }

  function draw() {
    g.clearRect(0, 0, width, height);
    for (const particle of particles) {
      g.globalAlpha = particle.alpha;
      g.fillStyle = particle.color;
      g.beginPath();
      g.arc(particle.x, particle.y, particle.radius, 0, Math.PI * 2);
      g.fill();
    }
    g.globalAlpha = 1;
  }

  function frame(timestamp) {
    rafId = 0;
    if (destroyed || !running) return;
    if (timestamp - lastDraw >= FRAME_INTERVAL_MS) {
      lastDraw = timestamp;
      step();
      draw();
    }
    rafId = window.requestAnimationFrame(frame);
  }

  function start() {
    if (destroyed || running || prefersReduced()) return;
    running = true;
    lastDraw = 0;
    if (!rafId) rafId = window.requestAnimationFrame(frame);
  }

  function stop() {
    running = false;
    lastDraw = 0;
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function resize() {
    const rect = host.getBoundingClientRect();
    width = Math.max(1, Math.round(rect.width || window.innerWidth || 1));
    height = Math.max(1, Math.round(rect.height || window.innerHeight || 1));
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    spawn();
    if (!running) draw(); // fotograma estático (también en modo reducido)
  }

  function sync() {
    if (destroyed) return;
    if (prefersReduced() || isIdle() || document.hidden) {
      stop();
      if (prefersReduced()) draw();
      return;
    }
    start();
  }

  function onResize() {
    if (destroyed) return;
    if (resizeTimer) window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      resizeTimer = 0;
      resize();
      sync();
    }, 120);
  }

  function onMotionChange() {
    sync();
  }

  window.addEventListener('resize', onResize, { passive: true });
  if (media) {
    if (typeof media.addEventListener === 'function') media.addEventListener('change', onMotionChange);
    else if (typeof media.addListener === 'function') media.addListener(onMotionChange);
  }

  resize();
  sync();

  return {
    sync,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stop();
      if (resizeTimer) window.clearTimeout(resizeTimer);
      window.removeEventListener('resize', onResize);
      if (media) {
        if (typeof media.removeEventListener === 'function') media.removeEventListener('change', onMotionChange);
        else if (typeof media.removeListener === 'function') media.removeListener(onMotionChange);
      }
      particles = [];
      g.clearRect(0, 0, width, height);
    },
  };
}

/* ══════════════════════ normalización de la configuración ════════════════ */

function normalizeLoginConfig(raw) {
  const data = parseJson(raw);
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;

  const bool = (value, fallback) => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      const text = value.trim().toLowerCase();
      if (text === 'true') return true;
      if (text === 'false') return false;
    }
    return fallback;
  };
  const integer = (value, fallback, min, max) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(min, Math.min(max, Math.round(number)));
  };
  const text = (value, fallback) => {
    if (typeof value !== 'string') return fallback;
    const clean = value.trim();
    return clean ? clean.slice(0, 80) : fallback;
  };

  const config = {
    client: bool(data.client, LOGIN_DEFAULTS.client),
    admin: bool(data.admin, LOGIN_DEFAULTS.admin),
    guest: bool(data.guest, LOGIN_DEFAULTS.guest),
    guest_minutes: integer(data.guest_minutes, LOGIN_DEFAULTS.guest_minutes, 5, 240),
    client_title: text(data.client_title, LOGIN_DEFAULTS.client_title),
    admin_title: text(data.admin_title, LOGIN_DEFAULTS.admin_title),
    guest_title: text(data.guest_title, LOGIN_DEFAULTS.guest_title),
    show_pinpad: bool(data.show_pinpad, LOGIN_DEFAULTS.show_pinpad),
    topups_show: bool(data.lockscreen_topups_show, true),
    topups_amounts: bool(data.lockscreen_topups_amounts, true),
  };

  // El acceso con cuenta necesita al menos uno de los dos backends habilitado.
  // (guest es independiente: si todo está apagado, se muestra "acceso restringido").
  return config;
}

/* ══════════════════════════════════ mount ════════════════════════════════ */

/* ── fondo del cliente (imagen o video configurado en el admin) ──────────── */

/** Quita el origin de URLs absolutas para usar los proxies same-origin del host. */
function normalizeClientMediaUrl(raw) {
  let text = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!text) return '';
  if (/^(data:|blob:)/i.test(text)) return text;
  if (/^https?:\/\//i.test(text) || /^\/\//.test(text)) {
    let path = text.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/\/[^/]+/, '');
    if (path.charAt(0) !== '/') path = '/' + path;
    text = path;
  }
  if (text.charAt(0) === '/') return text;
  return '/' + text.replace(/^\/+/, '');
}

/**
 * Aplica `client_bg_type`/`client_bg_url`/`client_bg_scope` como capa fija
 * detrás de la pantalla de bloqueo. Devuelve cleanup(). Si la imagen/video
 * falla, la capa se retira y queda el fondo actual (canvas + veil).
 */
function setupClientBackground(config, screenKind, root) {
  const noop = () => {};
  const cfg = config && typeof config === 'object' ? config : {};
  const type = String(cfg.client_bg_type === undefined || cfg.client_bg_type === null ? '' : cfg.client_bg_type)
    .trim().toLowerCase();
  const url = String(cfg.client_bg_url === undefined || cfg.client_bg_url === null ? '' : cfg.client_bg_url).trim();
  const scope = String(cfg.client_bg_scope === undefined || cfg.client_bg_scope === null ? '' : cfg.client_bg_scope)
    .trim().toLowerCase() || 'both';
  const kind = screenKind === 'panel' ? 'panel' : 'lockscreen';
  const bodyCls = kind === 'panel' ? 'pn-client-bg' : 'ls-client-bg';
  if (!root || !url || (type !== 'image' && type !== 'video')) return noop;
  if (!(scope === 'both' || scope === kind)) return noop;

  const rootCls = kind === 'panel' ? 'pn-has-client-bg' : 'ls-has-client-bg';
  // mount(root) recibe #screen-root: la clase va en la sección .ls-screen.
  const screenEl = (root.matches && root.matches('.ls-screen'))
    ? root
    : (root.querySelector ? root.querySelector('.ls-screen') : null);
  const host = screenEl || root;
  const old = host.querySelector(`.${bodyCls}`);
  if (old) {
    old.remove();
    host.classList.remove(rootCls);
  }

  const layer = document.createElement('div');
  layer.className = bodyCls;
  layer.setAttribute('aria-hidden', 'true');
  host.insertBefore(layer, host.firstChild);

  const reduced = Boolean(window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const safeUrl = normalizeClientMediaUrl(url).replace(/["'\n\r]/g, '');
  let video = null;
  let probe = null;
  let disposed = false;

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    host.classList.remove(rootCls);
    if (probe) {
      probe.onload = null;
      probe.onerror = null;
      probe.src = '';
      probe = null;
    }
    if (video) {
      try { video.pause(); } catch (err) { /* ya estaba */ }
      video.removeAttribute('src');
      try { video.load(); } catch (err) { /* nada */ }
      video = null;
    }
    layer.remove();
  };

  if (type === 'image') {
    probe = new Image();
    probe.onload = () => {
      if (disposed) return;
      layer.style.backgroundImage = `url("${safeUrl}")`;
      layer.classList.add(`${bodyCls}--ready`);
      host.classList.add(rootCls);
    };
    probe.onerror = () => cleanup();
    probe.src = safeUrl;
  } else {
    video = document.createElement('video');
    video.className = `${bodyCls}__video`;
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.setAttribute('aria-hidden', 'true');
    video.addEventListener('error', () => cleanup(), { once: true });
    video.addEventListener('loadeddata', () => {
      if (!disposed) {
        layer.classList.add(`${bodyCls}--ready`);
        host.classList.add(rootCls);
      }
    }, { once: true });
    video.src = safeUrl;
    layer.appendChild(video);
    if (!reduced) {
      video.autoplay = true;
      const promise = video.play();
      if (promise && typeof promise.catch === 'function') promise.catch(() => { /* autoplay bloqueado */ });
    } else {
      try { video.pause(); } catch (err) { /* nada */ }
    }
  }
  return cleanup;
}


function openRedeemDialog(ctx, getStation, onDone) {
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;z-index:10099;background:rgba(3,6,14,.78);display:flex;align-items:center;justify-content:center;padding:24px';
  const card = document.createElement('div');
  card.style.cssText = 'width:min(420px,94vw);background:#0b1020;border:1px solid #263048;border-radius:16px;padding:20px;color:#e8edf7;font-size:14px';
  card.innerHTML = [
    '<h3 style="margin:0 0 6px;font-size:17px">Canjear código</h3>',
    '<p style="margin:0 0 14px;color:#9db0d0;font-size:12px">Ingresá el código del cupón. La contraseña solo si el cupón la tiene.</p>',
    '<label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:#9db0d0">Código',
    '<input id="cv-code" class="input" placeholder="RGXXXXX" autocomplete="off"></label>',
    '<label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:#9db0d0;margin-top:10px">Contraseña (opcional)',
    '<input id="cv-pass" class="input" type="password" autocomplete="off"></label>',
    '<p id="cv-msg" style="min-height:18px;margin:10px 0 0;color:#ffb4b4;font-size:12px"></p>',
    '<div style="display:flex;gap:8px;margin-top:14px">',
    '<button id="cv-ok" class="btn btn--primary" type="button">Canjear</button>',
    '<button id="cv-close" class="btn" type="button">Cerrar</button></div>',
  ].join('');
  overlay.appendChild(card);
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.addEventListener('click', (ev) => { if (ev.target === overlay) close(); });
  card.querySelector('#cv-close').addEventListener('click', close);

  card.querySelector('#cv-ok').addEventListener('click', async () => {
    const msg = card.querySelector('#cv-msg');
    const code = (card.querySelector('#cv-code').value || '').trim().toUpperCase();
    const password = (card.querySelector('#cv-pass').value || '').trim();
    if (!code) { msg.textContent = 'Escribí el código.'; return; }
    msg.style.color = '#9db0d0';
    msg.textContent = 'Validando…';
    try {
      const data = await ctx.api.post('/codes/redeem', {
        code,
        password: password || null,
        redeem_as: 'time',
      });
      const minutes = Number(data && (data.remaining_minutes || data.minutes)) || 0;
      if (!minutes) {
        msg.style.color = '#fbbf24';
        msg.textContent = 'Este código es de saldo: pedile al operador que lo acredite en tu cuenta.';
        return;
      }
      const station = typeof getStation === 'function' ? getStation() : null;
      if (station) {
        await ctx.api.post(`/stations/${station}/start`, { minutes, free: false });
      }
      msg.style.color = '#7ee0a6';
      msg.textContent = `Se acreditaron ${minutes} minutos. Iniciando sesión…`;
      setTimeout(() => { close(); if (typeof onDone === 'function') onDone(); }, 900);
    } catch (err) {
      msg.style.color = '#ffb4b4';
      msg.textContent = (err && err.detail) || (err && err.message) || 'No se pudo canjear el código.';
    }
  });
}

export async function mount(root, ctx) {
  // Al volver al bloqueo no debe quedar el chat encima.
  try {
    document.querySelectorAll('.cst-overlay, .rgc-overlay, .pn-chat, .overlay.pn-chat').forEach((node) => node.remove());
    const stuckMenu = document.getElementById('pn-options');
    if (stuckMenu && stuckMenu.parentNode === document.body) stuckMenu.remove();
    if (window.RGSupportChat && typeof window.RGSupportChat.close === 'function') {
      try { window.RGSupportChat.close(); } catch (err) { /* sin chat */ }
    }
  } catch (err) { /* sin overlays */ }

  const $ = (selector) => root.querySelector(selector);

  const refs = {
    screen: $('#screen-lockscreen'),
    bg: $('#ls-bg'),
    station: $('#ls-station-name'),
    clock: $('#ls-clock-time'),
    date: $('#ls-clock-date'),
    clockHint: $('#ls-clock-hint'),
    idleTitle: $('#ls-idle-title'),
    idleWelcome: $('#ls-idle-welcome'),
    idlePrompt: $('#ls-idle-prompt'),
    idleFooter: $('#ls-idle-footer'),
    adminHint: $('#ls-admin-hint'),
    connBadge: $('#ls-conn-badge'),
    connDot: $('#ls-conn-dot'),
    connText: $('#ls-conn-text'),
    devExit: $('#ls-dev-exit'),
    card: $('#ls-card'),
    title: $('#ls-card-title'),
    sub: $('#ls-card-sub'),

    accountForm: $('#ls-account-form'),
    username: $('#ls-username'),
    password: $('#ls-password'),
    passToggle: $('#ls-pass-toggle'),
    accountSubmit: $('#ls-account-btn'),
    accountError: $('#ls-account-error'),

    restricted: $('#ls-restricted'),
    guestLink: $('#ls-guest-link'),
    pinLink: $('#ls-pin-link'),

    guestPanel: $('#ls-panel-guest'),
    guestBtn: $('#ls-guest-btn'),
    guestBack: $('#ls-guest-back'),
    guestError: $('#ls-guest-error'),
    guestMinutes: $('#ls-guest-minutes'),

    pinPanel: $('#ls-panel-pin'),
    pin: $('#ls-pin'),
    pinSubmit: $('#ls-login-btn'),
    pinError: $('#ls-login-error'),
    pinBack: $('#ls-pin-back'),

    setupPanel: $('#ls-setup-panel'),
    setupText: $('#ls-setup-text'),
    setupRetry: $('#ls-setup-retry'),
    setupForm: $('#ls-setup-form'),
    serverHost: $('#ls-server-host'),
    setupName: $('#ls-setup-name'),
    setupStatus: $('#ls-setup-status'),
    setupError: $('#ls-setup-error'),
    setupTest: $('#ls-setup-test'),
    setupSave: $('#ls-setup-save'),
    setupChips: $('#ls-setup-chips'),
    setupChipsList: $('#ls-setup-chips-list'),
    setupClose: $('#ls-setup-close'),
    setupWarning: $('#ls-setup-warning'),
    setupOpen: $('#ls-setup-open'),

    offlineNote: $('#ls-offline-note'),
    support: $('#ls-support-btn'),

    foot: $('#ls-foot'),
    promos: $('#ls-promos'),
    promosList: $('#ls-promos-list'),
    topups: $('#ls-topups'),
    topupsList: $('#ls-topups-list'),

    adminBar: $('#ls-adminbar'),
    adminBarUser: $('#ls-adminbar-user'),
    adminExit: $('#ls-admin-exit'),
    adminReboot: $('#ls-admin-reboot'),
    adminLock: $('#ls-admin-lock'),
  };

  // La pantalla de bloqueo siempre debe tapar la barra de tareas, aunque el
  // dashboard tenga configurado lo contrario. Además vuelve a ventana normal:
  // el modo compacto/mini es del panel y no debe quedar pegado al bloqueo.
  try { await ctx.native.cover(true); } catch { /* host viejo o sin kiosco */ }
  try {
    await ctx.api.native('/native/window/mode', { mode: 'normal' });
  } catch { /* host viejo: sin endpoint de modo */ }
  // El bloqueo pinta fondo propio: se desactiva el fondo transparente del
  // dashboard compacto/mini.
  try { document.documentElement.dataset.windowMode = 'normal'; } catch { /* opcional */ }
  try { ctx.log('bloqueo: montado (modo normal, cobertura de barra)'); } catch { /* opcional */ }

  const state = {
    disposed: false,
    busyMode: '',
    connection: 'checking',
    online: false,
    login: { ...LOGIN_DEFAULTS },
    topups: { show: true, amounts: true },
    loginSource: 'pending',
    view: 'account',          // account | guest | pin
    accountEnabled: true,     // client || admin
    guestEnabled: false,
    pinEnabled: true,         // client && show_pinpad
    adminUser: null,
    adminSession: null,
    healthBusy: false,
    healthTimer: 0,
    healthAttempt: 0,
    clockTimer: 0,
    idleEnabled: false,
    idleActive: false,
    idleTimer: 0,
    idleTimeoutMs: 120000,
    listeners: [],
    offs: [],
    configRetryStarted: false,

    // panel de conexión / registro de la PC
    serverInfo: null,
    serverApiAvailable: null,   // null=sin consultar, true, false
    setupRequired: false,
    panelOpen: false,
    setupRetrying: false,
    setupRetryTimer: 0,
    station: null,
  };

  const money = currencySymbol(ctx);

  function flagEnabled(value) {
    return value === true || String(value).trim().toLowerCase() === 'true' || String(value) === '1';
  }

  function idleEnabledFrom(raw) {
    const sources = [raw, ctx && ctx.config];
    for (const source of sources) {
      if (source && typeof source === 'object' && flagEnabled(source.client_idle_screen)) return true;
    }
    return false;
  }

  function clearIdleTimer() {
    if (state.idleTimer) {
      window.clearTimeout(state.idleTimer);
      state.idleTimer = 0;
    }
  }

  function enterIdle() {
    if (!state.idleEnabled || state.disposed) return;
    if (state.adminUser || state.panelOpen || state.setupRequired) return;
    state.idleActive = true;
    clearIdleTimer();
    if (refs.screen) refs.screen.classList.add('is-idle');
    if (refs.idlePrompt) refs.idlePrompt.classList.remove('hidden');
    if (refs.card) {
      refs.card.inert = true;
      refs.card.setAttribute('aria-hidden', 'true');
    }
    renderLockscreenBg('idle');
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
  }

  function exitIdle() {
    state.idleActive = false;
    if (refs.screen) refs.screen.classList.remove('is-idle');
    if (refs.idlePrompt) refs.idlePrompt.classList.add('hidden');
    if (refs.card) {
      try { refs.card.inert = false; } catch { /* navegador viejo */ }
      refs.card.removeAttribute('aria-hidden');
    }
    renderLockscreenBg('login');
  }

  function scheduleIdleTimer() {
    clearIdleTimer();
    if (!state.idleEnabled || state.idleActive || state.disposed) return;
    if (state.adminUser || state.panelOpen || state.setupRequired || state.busyMode) return;
    state.idleTimer = window.setTimeout(() => {
      state.idleTimer = 0;
      enterIdle();
    }, state.idleTimeoutMs);
  }

  function revealLogin() {
    if (!state.idleActive) return;
    exitIdle();
    scheduleIdleTimer();
    try { focusForView(state.view); } catch { /* aún sin montar */ }
  }

  function applyIdleTextStyle(source) {
    let raw = source && source.lockscreen_idle_style_json;
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw); } catch { raw = null; }
    }
    const styles = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const targets = {
      title: refs.idleTitle,
      welcome: refs.idleWelcome,
      prompt: refs.idlePrompt,
      footer: refs.idleFooter,
      clock: refs.clock,
      date: refs.date,
    };
    for (const [key, node] of Object.entries(targets)) {
      if (!node) continue;
      const item = styles[key] && typeof styles[key] === 'object' ? styles[key] : {};
      const font = String(item.font || '').trim();
      const size = Number(item.size);
      const color = String(item.color || '').trim();
      const weight = String(item.weight || '').trim();
      const effect = String(item.effect || '').trim();
      node.style.fontFamily = font && font !== 'inherit' ? `"${font}", sans-serif` : '';
      node.style.fontSize = Number.isFinite(size) && size >= 8 && size <= 240 ? `${size}px` : '';
      node.style.color = /^#[0-9a-f]{6}$/i.test(color) ? color : '';
      node.style.fontWeight = weight || '';
      node.classList.remove('ls-effect-neon', 'ls-effect-shadow', 'ls-effect-outline');
      if (effect === 'neon' || effect === 'shadow' || effect === 'outline') {
        node.classList.add(`ls-effect-${effect}`);
      }
    }
  }

  function applyIdleConfig(raw) {
    state.idleEnabled = idleEnabledFrom(raw);
    const source = {
      ...((ctx && ctx.config && typeof ctx.config === 'object') ? ctx.config : {}),
      ...((raw && typeof raw === 'object') ? raw : {}),
    };
    const seconds = Number(source.client_idle_timeout_seconds);
    state.idleTimeoutMs = Number.isFinite(seconds)
      ? Math.max(30, Math.min(600, Math.trunc(seconds))) * 1000
      : 120000;
    applyIdleTextStyle(source);
    if (refs.idleTitle) {
      refs.idleTitle.textContent = String(source.lockscreen_title || '').trim() || 'Cyber café';
    }
    const welcome = String(source.lockscreen_welcome || '').trim();
    if (refs.idleWelcome) {
      refs.idleWelcome.textContent = welcome;
      refs.idleWelcome.classList.toggle('hidden', !welcome);
    }
    const footer = String(source.lockscreen_footer || '').trim();
    if (refs.idleFooter) {
      refs.idleFooter.textContent = footer;
      refs.idleFooter.classList.toggle('hidden', !footer);
    }
    if (!state.idleEnabled || state.adminUser || state.panelOpen || state.setupRequired) {
      exitIdle();
      clearIdleTimer();
      return;
    }
    enterIdle();
  }

  /* ── utilidades de montaje ── */

  const listen = (target, type, handler, options) => {
    if (!target) return;
    target.addEventListener(type, handler, options);
    state.listeners.push(() => target.removeEventListener(type, handler, options));
  };

  function stationId() {
    const local = state.station && state.station.id;
    if (local !== undefined && local !== null && Number(local) > 0) return Number(local);
    try {
      const value = ctx && ctx.config && ctx.config.station && ctx.config.station.id;
      if (value === undefined || value === null) return null;
      return Number(value) > 0 ? Number(value) : null;
    } catch {
      return null;
    }
  }

  function isDemoMode() {
    try {
      return typeof ctx.isDemo === 'function' && ctx.isDemo();
    } catch {
      return false;
    }
  }

  function isOfflineError(err) {
    if (!err) return true;
    if (err.isOffline) return true;
    const status = typeof err.status === 'number' ? err.status : 0;
    return status === 0 || status === 502 || status === 503;
  }

  function isTimeoutError(err) {
    if (!err) return false;
    return err.timeout === true || /tiempo de espera|timed? ?out/i.test(String(err.message || ''));
  }

  function errorDetail(err) {
    if (!err) return '';
    if (typeof err.detail === 'string') return err.detail.trim();
    if (typeof err.message === 'string') return err.message.trim();
    return '';
  }

  function isNoPasswordError(err) {
    const detail = errorDetail(err).toLowerCase();
    return detail.includes('no tiene contrase')
      || detail.includes('sin contrase')
      || detail.includes('no password')
      || detail.includes('sin clave');
  }

  function pinIsValid(pin) {
    return PIN_RE.test(pin);
  }

  /* ─────────────────────────────── 1. reloj ── */

  function tickClock() {
    const now = new Date();
    if (refs.clock) refs.clock.textContent = formatClock(now);
    if (refs.date) refs.date.textContent = formatDateES(now);
  }

  tickClock();
  state.clockTimer = window.setInterval(tickClock, 1000); // el ÚNICO interval del módulo

  /* ── Si el operador abre la sesión desde el admin, saltar al panel ──
     El admin inicia la sesión en el servidor; el lockscreen se entera por
     WS (session_started/updated) y, si eso falla, con un sondeo cada 5 s. */
  async function checkExternalSession() {
    if (state.disposed) return;
    // Este sondeo solo tiene sentido MIENTRAS el bloqueo está en pantalla. Si
    // el panel ya se montó, seguir disparando `screen('panel')` remontaba el
    // dashboard cada 5 s (y con él se perdía el modo compacto/mini).
    if (document.documentElement.dataset.screen !== 'lockscreen') return;
    const id = stationId();
    if (id === null) return;
    try {
      const est = await ctx.api.get(`/stations/${id}`);
      if (state.disposed) return;
      if (document.documentElement.dataset.screen !== 'lockscreen') return;
      const estado = String((est && est.status) || '').toLowerCase();
      const haySesion = Boolean(est && (est.session_id
        || estado === 'in_use' || estado === 'paused'
        || estado === 'pending_payment'));
      if (haySesion) {
        try { ctx.log('bloqueo: sesión externa detectada -> panel'); } catch { /* opcional */ }
        ctx.ui.screen('panel');
      }
    } catch {
      /* sin servidor: se reintenta en el próximo tick */
    }
  }

  function startExternalSessionWatch() {
    if (state.disposed) return;
    if (document.documentElement.dataset.screen !== 'lockscreen') return;
    state.sessionWatchTimer = window.setTimeout(() => {
      startExternalSessionWatch();
      void checkExternalSession();
    }, 5000);
  }

  if (!isDemoMode()) {
    void checkExternalSession();
    startExternalSessionWatch();
    try {
      if (ctx.realtime && typeof ctx.realtime.on === 'function') {
        const off = ctx.realtime.on('session_started', () => { void checkExternalSession(); });
        if (typeof off === 'function') state.offs.push(off);
        const off2 = ctx.realtime.on('session_updated', () => { void checkExternalSession(); });
        if (typeof off2 === 'function') state.offs.push(off2);
      }
    } catch { /* sin realtime */ }
  }

  /* ─────────────────────── 2. estación y conexión ── */

  const CONNECTION = {
    checking: { text: 'Conectando…', badge: 'badge ls-badge', dot: 'dot' },
    online: { text: 'Servidor conectado', badge: 'badge badge--ok ls-badge', dot: 'dot dot--ok' },
    offline: { text: 'Sin servidor', badge: 'badge badge--err ls-badge', dot: 'dot dot--err' },
  };

  function setConnection(name) {
    const view = CONNECTION[name] || CONNECTION.checking;
    state.connection = name;
    state.online = name === 'online';
    if (refs.connBadge) refs.connBadge.className = view.badge;
    if (refs.connDot) refs.connDot.className = view.dot;
    if (refs.connText && refs.connText.textContent !== view.text) {
      refs.connText.textContent = view.text;
    }
    if (refs.offlineNote) {
      refs.offlineNote.classList.toggle('hidden', name !== 'offline' || state.panelOpen);
    }
    if (name === 'online' && state.loginSource === 'default') void refreshLoginConfig();
    syncForms();
  }

  function scheduleHealth(delay) {
    if (state.disposed || state.healthTimer) return;
    const wait = typeof delay === 'number'
      ? delay
      : Math.min(HEALTH_MAX_MS, HEALTH_BASE_MS * 2 ** Math.min(state.healthAttempt, 5));
    state.healthAttempt = Math.min(state.healthAttempt + 1, 6);
    state.healthTimer = window.setTimeout(() => {
      state.healthTimer = 0;
      void checkHealth();
    }, wait);
  }

  async function checkHealth() {
    if (state.disposed || state.healthBusy) return;
    state.healthBusy = true;
    try {
      await ctx.api.get('/health');
      if (state.disposed) return;
      state.healthAttempt = 0;
      setConnection('online');
    } catch {
      if (state.disposed) return;
      setConnection('offline');
      scheduleHealth();
    } finally {
      state.healthBusy = false;
    }
  }

  function onRealtimeState(name) {
    if (state.disposed) return;
    if (name === 'open') {
      state.healthAttempt = 0;
      setConnection('online');
    } else if (name === 'closed') {
      setConnection('offline');
      scheduleHealth(1500);
    }
  }

  const initialStationName = (() => {
    try {
      const name = ctx && ctx.stationName;
      if (typeof name === 'string' && name.trim() !== '') return name.trim();
    } catch {
      /* el host puede no haber entregado config: se usa el fallback */
    }
    return 'PC';
  })();

  if (refs.station) refs.station.textContent = initialStationName;

  setConnection(ctx && ctx.realtime && ctx.realtime.connected ? 'online' : 'checking');
  void checkHealth();

  try {
    if (ctx.realtime && typeof ctx.realtime.onState === 'function') {
      const offState = ctx.realtime.onState(onRealtimeState);
      if (typeof offState === 'function') state.offs.push(offState);
    }
    if (ctx.realtime && typeof ctx.realtime.on === 'function') {
      // Estos eventos los maneja el panel; en la lockscreen no hay nada que hacer.
      const offEnded = ctx.realtime.on('session_ended', () => {});
      if (typeof offEnded === 'function') state.offs.push(offEnded);
      const offPaused = ctx.realtime.on('pause_requested', () => {});
      if (typeof offPaused === 'function') state.offs.push(offPaused);
    }
  } catch (err) {
    console.warn('[lockscreen] no se pudo enganchar el WebSocket', err);
  }

  /* ────────────────────── 3. fondo animado / pausa ── */

  const background = createParticleField(refs.bg, refs.screen || root);

  function onIdleChange() {
    // app.js ya actualizó <html data-idle="1"|"0"> antes de disparar el evento.
    background.sync();
  }

  listen(window, 'idle-change', onIdleChange);

  function onVisibilityChange() {
    if (state.disposed) return;
    background.sync();
    if (!document.hidden) {
      tickClock();
      if (!state.online) void checkHealth();
    }
  }

  listen(document, 'visibilitychange', onVisibilityChange);

  /* ─────────────── 4. configuración de acceso (modos) ── */

  // Fondo configurado desde el admin (imagen/video); se aplica al montar y al
  // refrescar la config remota.
  let clientBgCleanup = () => {};
  let idleBgConfig = null;
  let loginBgConfig = null;

  /** Fondo dedicado (reposo/login) con caída al fondo general del cliente. */
  function pickLockscreenBg(config, prefix) {
    const cfg = config && typeof config === 'object' ? config : {};
    const rawType = cfg[`${prefix}_type`];
    const rawUrl = cfg[`${prefix}_url`];
    const hasType = rawType !== undefined && rawType !== null && String(rawType).trim() !== '';
    const type = String(rawType || '').trim().toLowerCase();
    const url = String(rawUrl || '').trim();
    if (hasType) {
      if (type === 'none' || !url || (type !== 'image' && type !== 'video')) return null;
      return { ...cfg, client_bg_type: type, client_bg_url: url, client_bg_scope: 'lockscreen' };
    }
    const generalType = String(cfg.client_bg_type || '').trim().toLowerCase();
    const generalUrl = String(cfg.client_bg_url || '').trim();
    const scope = String(cfg.client_bg_scope || 'both').trim().toLowerCase();
    if (!generalUrl || (generalType !== 'image' && generalType !== 'video')) return null;
    if (scope !== 'both' && scope !== 'lockscreen') return null;
    return { ...cfg, client_bg_type: generalType, client_bg_url: generalUrl, client_bg_scope: 'lockscreen' };
  }

  function renderLockscreenBg(kind) {
    try { clientBgCleanup(); } catch (err) { /* ya limpiado */ }
    const config = kind === 'idle' ? idleBgConfig : loginBgConfig;
    clientBgCleanup = config ? setupClientBackground(config, 'lockscreen', root) : () => {};
  }

  /** Config del backend para el fondo (imagen/video); no bloquea el arranque. */
  async function loadClientBgConfig() {
    const hostConfig = ctx && ctx.config && typeof ctx.config === 'object' ? ctx.config : null;
    try {
      const remote = await withTimeout(ctx.api.get('/config/'), CONFIG_TIMEOUT_MS, null);
      if (remote && typeof remote === 'object') {
        return hostConfig ? { ...hostConfig, ...remote } : remote;
      }
      return hostConfig;
    } catch (err) {
      console.warn('[lockscreen] no se pudo leer la config del fondo', err);
      return hostConfig;
    }
  }

  function applyClientBg(config) {
    idleBgConfig = pickLockscreenBg(config, 'client_idle_bg');
    loginBgConfig = pickLockscreenBg(config, 'client_login_bg');
    renderLockscreenBg(state.idleActive ? 'idle' : 'login');
  }

  async function loadLoginConfig() {
    // 1) Si el host ya entrega la clave en /native/config, se usa directo.
    try {
      const hostConfig = ctx && ctx.config;
      const rawHost = hostConfig
        ? (hostConfig.lockscreen_login_json !== undefined
          ? hostConfig.lockscreen_login_json
          : hostConfig.lockscreen_login)
        : null;
      if (rawHost !== null && rawHost !== undefined) {
        const parsed = normalizeLoginConfig(rawHost);
        if (parsed) {
          return {
            config: parsed,
            source: 'host',
            raw: hostConfig,
            topups: {
              show: bool(hostConfig && hostConfig.lockscreen_topups_show, true),
              amounts: bool(hostConfig && hostConfig.lockscreen_topups_amounts, true),
            },
          };
        }
      }
    } catch {
      /* sin config del host: se intenta el backend */
    }

    // 2) Backend: GET /api/config/ devuelve las claves como strings.
    try {
      const remote = await withTimeout(ctx.api.get('/config/'), CONFIG_TIMEOUT_MS, null);
      if (remote && typeof remote === 'object') {
        const parsed = normalizeLoginConfig(remote.lockscreen_login_json);
        const topups = {
          show: bool(remote.lockscreen_topups_show, true),
          amounts: bool(remote.lockscreen_topups_amounts, true),
        };
        if (parsed) return { config: parsed, source: 'remote', raw: remote, topups };
        return { config: { ...LOGIN_DEFAULTS }, source: 'default', raw: remote };
      }
    } catch (err) {
      console.warn('[lockscreen] no se pudo leer la config de acceso', err);
    }

    // 3) Sin clave o sin servidor: defaults tolerantes.
    return { config: { ...LOGIN_DEFAULTS }, source: 'default', raw: null };
  }

  async function refreshLoginConfig() {
    if (state.disposed || state.configRetryStarted) return;
    state.configRetryStarted = true;
    const loaded = await loadLoginConfig();
    if (state.disposed) return;
    const bgConfig = await loadClientBgConfig();
    if (state.disposed) return;
    applyClientBg(bgConfig || loaded.raw);
    if (loaded.source === 'default') return;

    if (loaded.topups) state.topups = loaded.topups;
    const before = JSON.stringify(state.login);
    state.login = loaded.config;
    state.loginSource = loaded.source;
    if (JSON.stringify(loaded.config) !== before) applyAccessConfig();
    applyIdleConfig(loaded.raw);
  }

  /* ───────────── 4.b panel de conexión / registro de la PC ── */

  function readStore(key) {
    try {
      return localStorage.getItem(key) || '';
    } catch {
      return '';
    }
  }

  function writeStore(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* sin localStorage: sólo no se recuerda */
    }
  }

  function stripProtocol(url) {
    return String(url || '')
      .replace(/^https?:\/\//i, '')
      .replace(/\/+$/, '')
      .trim();
  }

  function validStationId(value) {
    const id = Number(value);
    return Number.isFinite(id) && id > 0 ? id : null;
  }

  function normalizeStation(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = validStationId(raw.id);
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    return {
      id,
      name: name || (id ? `PC-${id}` : ''),
    };
  }

  function normalizeServerInfo(raw) {
    const stationRaw = raw && raw.station && typeof raw.station === 'object' ? raw.station : null;
    const station = stationRaw ? normalizeStation(stationRaw) : null;
    const detected = Array.isArray(raw && raw.detected)
      ? raw.detected
        .map((item) => {
          if (typeof item === 'string') {
            const url = item.trim();
            return url ? { url, name: '' } : null;
          }
          if (!item || typeof item !== 'object') return null;
          const url = typeof item.url === 'string' ? item.url.trim() : '';
          if (!url) return null;
          return {
            url,
            name: typeof item.name === 'string' ? item.name.trim() : '',
          };
        })
        .filter(Boolean)
        .slice(0, 8)
      : [];
    const registered = typeof (raw && raw.registered) === 'boolean'
      ? raw.registered
      : !!(station && station.id);
    return {
      loaded: true,
      serverUrl: typeof (raw && raw.server_url) === 'string' ? raw.server_url.trim() : '',
      online: !!(raw && raw.online === true),
      station,
      registered,
      configSource: typeof (raw && raw.config_source) === 'string' ? raw.config_source.trim() : '',
      error: typeof (raw && raw.error) === 'string' ? raw.error.trim() : '',
      detected,
    };
  }

  function applyStation(station) {
    const id = validStationId(station && station.id);
    if (!id) return null;
    const name = (typeof station.name === 'string' && station.name.trim()) || `PC-${id}`;
    const clean = { id, name };
    state.station = clean;
    try {
      if (ctx && ctx.config) {
        if (!ctx.config.station || typeof ctx.config.station !== 'object') ctx.config.station = {};
        ctx.config.station.id = id;
        ctx.config.station.name = name;
      }
      if (ctx && ctx.session) ctx.session.station = ctx.config.station;
    } catch {
      /* config del host congelada: la pantalla ya usa state.station */
    }
    if (refs.station) refs.station.textContent = name;
    return clean;
  }

  function applyServerInfo(info) {
    if (!info || typeof info !== 'object') return;
    state.serverInfo = info;
    state.serverApiAvailable = true;
    if (info.serverUrl) {
      try {
        if (ctx && ctx.config) ctx.config.server = info.serverUrl;
        if (ctx && ctx.session) ctx.session.server = info.serverUrl;
      } catch {
        /* config congelada */
      }
    }
    if (info.registered && info.station && validStationId(info.station.id)) {
      applyStation(info.station);
    }
  }

  async function loadServerInfo() {
    if (!ctx || !ctx.api || typeof ctx.api.native !== 'function') {
      state.serverApiAvailable = false;
      return null;
    }
    try {
      const raw = await withTimeout(
        ctx.api.native('/native/server', undefined, 'GET'),
        CONFIG_TIMEOUT_MS,
        undefined,
      );
      if (raw === undefined || !raw || typeof raw !== 'object') return null;
      const info = normalizeServerInfo(raw);
      state.serverInfo = info;
      state.serverApiAvailable = true;
      return info;
    } catch (err) {
      const status = err && typeof err.status === 'number' ? err.status : 0;
      if (status === 404 || status === 405 || status === 501) {
        state.serverApiAvailable = false;
      } else if (status === 503) {
        // El endpoint existe pero el host no pudo consultar el estado ahora:
        // se deja abrir el panel y el reintento de 15 s se encarga.
        state.serverApiAvailable = true;
      }
      console.warn('[lockscreen] no se pudo leer /native/server', err);
      return null;
    }
  }

  async function callNative(path, body) {
    if (!ctx || !ctx.api || typeof ctx.api.native !== 'function') {
      const error = new Error('El host local no permite esta operación');
      error.status = 501;
      throw error;
    }
    const result = await withTimeout(
      ctx.api.native(path, body),
      SETUP_CALL_TIMEOUT_MS,
      undefined,
    );
    if (result === undefined) {
      const error = new Error('El host local tardó demasiado en responder');
      error.status = 0;
      error.timeout = true;
      throw error;
    }
    return result;
  }

  function resultSetupError(result, fallback) {
    const error = new Error(fallback);
    error.status = 503;
    if (result && typeof result.error === 'string' && result.error.trim() !== '') {
      error.detail = result.error.trim();
    }
    return error;
  }

  function nativeSetupError(err) {
    if (isTimeoutError(err)) return 'El host local tardó demasiado en responder.';
    const status = err && typeof err.status === 'number' ? err.status : -1;
    if (status === 404 || status === 405 || status === 501) {
      state.serverApiAvailable = false;
      return 'Esta versión del host no permite configurar la conexión.';
    }
    if (status === 0) return 'El host local no responde.';
    if (status === 502 || status === 503) {
      return errorDetail(err) || 'El servidor no responde. Revisá la dirección.';
    }
    if (status === 400 || status === 422) {
      return errorDetail(err) || 'Revisá la dirección del servidor y el nombre de la PC.';
    }
    return errorDetail(err) || 'No se pudo completar la configuración.';
  }

  function buildServerUrl() {
    const raw = refs.serverHost ? refs.serverHost.value.trim() : '';
    if (!raw) return '';
    if (/^https?:\/\//i.test(raw)) return raw;
    return `http://${raw}`;
  }

  function prefillSetupForm(force) {
    const info = state.serverInfo;
    const storedServer = readStore(SERVER_HOST_KEY);
    let configServer = '';
    try {
      configServer = (ctx && ctx.config && ctx.config.server) || '';
    } catch {
      configServer = '';
    }
    const serverHost = stripProtocol(
      (info && info.serverUrl) || storedServer || configServer || '',
    );
    if (refs.serverHost && (force || !refs.serverHost.value)) {
      refs.serverHost.value = serverHost;
    }
    if (refs.setupName && (force || !refs.setupName.value)) {
      const infoName = info && info.station && info.station.name ? info.station.name : '';
      let configName = '';
      try {
        configName = ctx && ctx.stationName ? ctx.stationName : '';
      } catch {
        configName = '';
      }
      const fallback = readStore(STATION_NAME_KEY) || configName || '';
      refs.setupName.value = infoName || (fallback === 'PC' ? '' : fallback);
    }
  }

  function setSetupStatus(text, kind) {
    if (!refs.setupStatus) return;
    refs.setupStatus.textContent = text || '';
    refs.setupStatus.classList.toggle('hidden', !text);
    refs.setupStatus.classList.toggle('is-error', kind === 'error');
  }

  function showSetupError(message) {
    if (!refs.setupError) return;
    refs.setupError.textContent = message || '';
  }

  function clearSetupError() {
    showSetupError('');
  }

  function updateSetupCopy() {
    if (!refs.setupText) return;
    const info = state.serverInfo;
    if (state.setupRetrying) {
      refs.setupText.textContent = 'No hay conexión con el servidor. Reintentando cada 15 segundos…';
    } else if (state.setupRequired) {
      if (info && info.online === false) {
        refs.setupText.textContent = 'No hay conexión con el servidor. Revisá la dirección y probá de nuevo.';
      } else {
        refs.setupText.textContent = 'Esta PC todavía no está registrada en el sistema. Completá el servidor y el nombre.';
      }
    } else {
      refs.setupText.textContent = 'Esta PC ya está registrada. Podés cambiar el servidor o el nombre.';
    }
    if (refs.setupRetry) refs.setupRetry.classList.toggle('hidden', !state.setupRetrying);
    if (refs.setupClose) refs.setupClose.classList.toggle('hidden', state.setupRequired);
  }

  function renderDetectedChips() {
    if (!refs.setupChipsList) return;
    const list = state.serverInfo && Array.isArray(state.serverInfo.detected)
      ? state.serverInfo.detected
      : [];
    refs.setupChipsList.replaceChildren();
    if (list.length === 0) {
      if (refs.setupChips) refs.setupChips.classList.add('hidden');
      return;
    }
    const fragment = document.createDocumentFragment();
    for (const item of list) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'btn btn--sm ls-setup__chip';
      chip.textContent = item.name || stripProtocol(item.url);
      chip.title = item.url;
      const url = item.url;
      chip.addEventListener('click', () => {
        if (state.disposed || state.busyMode) return;
        if (refs.serverHost) refs.serverHost.value = stripProtocol(url);
        clearSetupError();
        setSetupStatus('');
        focusElement(refs.serverHost);
      });
      fragment.append(chip);
    }
    refs.setupChipsList.replaceChildren(fragment);
    if (refs.setupChips) refs.setupChips.classList.remove('hidden');
  }

  function refreshSetupUi() {
    prefillSetupForm(false);
    renderDetectedChips();
    updateSetupCopy();
  }

  function computeSetupRequired() {
    if (state.serverApiAvailable === true) {
      const info = state.serverInfo;
      if (!info) return true;
      return !info.online || !info.registered || stationId() === null;
    }
    return stationId() === null;
  }

  function stopSetupRetry() {
    if (state.setupRetryTimer) {
      window.clearTimeout(state.setupRetryTimer);
      state.setupRetryTimer = 0;
    }
    if (state.sessionWatchTimer) {
      window.clearTimeout(state.sessionWatchTimer);
      state.sessionWatchTimer = 0;
    }
    state.setupRetrying = false;
    updateSetupCopy();
  }

  function scheduleSetupRetry() {
    if (state.disposed || !state.panelOpen || state.serverApiAvailable !== true) return;
    if (state.setupRetryTimer) return;
    state.setupRetrying = true;
    updateSetupCopy();
    state.setupRetryTimer = window.setTimeout(() => {
      state.setupRetryTimer = 0;
      void retrySetup();
    }, SETUP_RETRY_MS);
  }

  function startSetupRetryIfNeeded() {
    if (!state.panelOpen) return;
    const info = state.serverInfo;
    if (!info || info.online !== true) scheduleSetupRetry();
    else stopSetupRetry();
  }

  async function retrySetup() {
    if (state.disposed || !state.panelOpen) {
      stopSetupRetry();
      return;
    }
    if (state.busyMode) {
      // Hay una acción en curso (probar/guardar): se reprograma sin interferir.
      state.setupRetryTimer = window.setTimeout(() => {
        state.setupRetryTimer = 0;
        void retrySetup();
      }, SETUP_RETRY_MS);
      return;
    }
    const info = await loadServerInfo();
    if (state.disposed || !state.panelOpen) return;
    if (!info) {
      scheduleSetupRetry();
      return;
    }
    applyServerInfo(info);
    refreshSetupUi();
    if (info.online) {
      if (info.registered && stationId() !== null) {
        state.setupRequired = false;
        stopSetupRetry();
        closeSetupPanel({ focus: true });
        ctx.ui.toast(`Conexión restablecida. PC registrada como #${stationId()}.`, 'ok');
        return;
      }
      // El servidor responde pero falta registrar: se detiene el reintento.
      stopSetupRetry();
      updateSetupCopy();
      return;
    }
    scheduleSetupRetry();
  }

  function openSetupPanel() {
    if (state.disposed || state.adminUser) return;
    if (state.serverApiAvailable !== true) {
      ctx.ui.toast('Esta versión del host no permite configurar la conexión.', 'info');
      return;
    }
    state.panelOpen = true;
    prefillSetupForm(true);
    clearSetupError();
    setSetupStatus('');
    refreshSetupUi();
    setView(state.view, { force: true, focus: false });
    startSetupRetryIfNeeded();
    window.setTimeout(() => {
      if (!state.disposed && state.panelOpen) focusElement(refs.serverHost);
    }, 0);
  }

  function closeSetupPanel(options) {
    const opts = options || {};
    if (!state.panelOpen) return;
    state.panelOpen = false;
    stopSetupRetry();
    clearSetupError();
    setSetupStatus('');
    setView(state.view, { force: true, focus: opts.focus !== false });
  }

  async function onSetupTest() {
    if (state.disposed || state.busyMode || state.adminUser) return;
    const url = buildServerUrl();
    if (!url) {
      showSetupError('Escribí la dirección del servidor.');
      focusElement(refs.serverHost);
      return;
    }
    clearSetupError();
    setSetupStatus('Probando conexión…');
    setBusy('setup-test', true);
    try {
      const result = await callNative('/native/connection/test', { url });
      if (state.disposed) return;
      if (!result || result.ok === false) {
        throw resultSetupError(result, 'El servidor no responde. Revisá la dirección.');
      }
      const ms = Number(result.latency_ms);
      setSetupStatus(
        Number.isFinite(ms) && ms >= 0
          ? `Responde en ${Math.round(ms)} ms`
          : 'Conexión correcta',
      );
      stopSetupRetry();
    } catch (err) {
      if (state.disposed) return;
      setSetupStatus('');
      showSetupError(nativeSetupError(err));
    } finally {
      if (!state.disposed) setBusy('setup-test', false);
    }
  }

  async function onSetupSave(event) {
    if (event) event.preventDefault();
    if (state.disposed || state.busyMode || state.adminUser) return;

    const url = buildServerUrl();
    const name = refs.setupName ? refs.setupName.value.trim() : '';
    if (!url) {
      showSetupError('Escribí la dirección del servidor.');
      focusElement(refs.serverHost);
      return;
    }
    if (!name) {
      showSetupError('Escribí un nombre para esta PC (por ejemplo PC-04).');
      focusElement(refs.setupName);
      return;
    }
    if (name.length > 40) {
      showSetupError('El nombre de la PC no puede superar los 40 caracteres.');
      focusElement(refs.setupName);
      return;
    }

    clearSetupError();
    setSetupStatus('Guardando servidor…');
    setBusy('setup-save', true);

    try {
      const serverResult = await callNative('/native/server', { url });
      if (state.disposed) return;
      if (!serverResult || serverResult.ok === false) {
        throw resultSetupError(serverResult, 'No se pudo guardar el servidor.');
      }
      if (serverResult.online === false) {
        throw resultSetupError(serverResult, 'El servidor no responde. Revisá la dirección.');
      }

      setSetupStatus('Registrando la PC…');
      const registerResult = await callNative('/native/station/register', { name });
      if (state.disposed) return;
      if (!registerResult || registerResult.ok === false) {
        throw resultSetupError(registerResult, 'No se pudo registrar la PC en el servidor.');
      }

      let station = normalizeStation(registerResult.station);
      const info = await loadServerInfo();
      if (state.disposed) return;
      if (info) {
        applyServerInfo(info);
        if (!station && info.station) station = normalizeStation(info.station);
      }
      if (!station || !station.id) {
        const error = new Error('El servidor no devolvió la estación registrada.');
        error.status = 503;
        throw error;
      }

      applyStation(station);
      state.setupRequired = false;
      state.serverInfo = {
        loaded: true,
        serverUrl: serverResult.server_url || url,
        online: true,
        station,
        registered: true,
        configSource: '',
        error: '',
        detected: (state.serverInfo && state.serverInfo.detected) || [],
      };
      state.serverApiAvailable = true;
      writeStore(SERVER_HOST_KEY, stripProtocol(serverResult.server_url || url));
      writeStore(STATION_NAME_KEY, station.name || name);
      stopSetupRetry();
      clearSetupError();
      setSetupStatus('');
      state.panelOpen = false;
      setView(state.view, { force: true, focus: true });
      ctx.ui.toast(`PC registrada como #${station.id}`, 'ok');
    } catch (err) {
      if (state.disposed) return;
      setSetupStatus('');
      showSetupError(nativeSetupError(err));
      if (isTimeoutError(err) || isOfflineError(err)
        || (err && (err.status === 502 || err.status === 503))) {
        scheduleSetupRetry();
      }
    } finally {
      if (!state.disposed) setBusy('setup-save', false);
    }
  }

  /* ────────────────── 5. vistas del formulario único ── */


  function errorNode(view) {
    if (view === 'account') return refs.accountError;
    if (view === 'guest') return refs.guestError;
    return refs.pinError;
  }

  function clearError(view) {
    const node = errorNode(view);
    if (!node) return;
    node.textContent = '';
    node.classList.remove('is-info');
  }

  function clearErrors() {
    clearError('account');
    clearError('guest');
    clearError('pin');
  }

  function showError(view, message, options) {
    const opts = options || {};
    const node = errorNode(view);
    if (node) {
      node.textContent = message || '';
      node.classList.toggle('is-info', !!opts.info);
    }
    if (opts.shake) shakeCard();
  }

  function shakeCard() {
    if (!refs.card) return;
    refs.card.classList.remove('ls-shake');
    void refs.card.offsetWidth; // reinicia la animación antes de volver a aplicarla
    refs.card.classList.add('ls-shake');
  }

  function onShakeEnd(event) {
    if (refs.card && event.target === refs.card) refs.card.classList.remove('ls-shake');
  }

  listen(refs.card, 'animationend', onShakeEnd);

  function togglePanel(node, visible) {
    if (!node) return;
    node.classList.toggle('hidden', !visible);
  }

  function accountTitle() {
    const configured = state.login.client_title;
    // Si una config vieja todavía dice "PIN", se usa el texto nuevo del modelo.
    if (typeof configured === 'string') {
      const text = configured.trim();
      if (text && !/\bpin\b/i.test(text)) return text.slice(0, 80);
    }
    return VIEW_TITLES.account;
  }

  function titleForView(view) {
    if (view === 'guest') {
      const configured = state.login.guest_title;
      if (typeof configured === 'string' && configured.trim()) return configured.trim().slice(0, 80);
      return VIEW_TITLES.guest;
    }
    if (view === 'pin') return VIEW_TITLES.pin;
    return accountTitle();
  }

  function subForView(view) {
    return VIEW_SUBS[view] || VIEW_SUBS.account;
  }

  function focusElement(element) {
    if (!element || element.disabled) return;
    try {
      element.focus({ preventScroll: true });
    } catch {
      element.focus();
    }
  }

  function focusForView(view) {
    if (view === 'guest') {
      focusElement(refs.guestBtn);
      return;
    }
    if (view === 'pin') {
      focusElement(refs.pin);
      return;
    }
    const typedUsername = refs.username && refs.username.value.trim();
    focusElement(typedUsername ? refs.password : refs.username);
  }

  function defaultView() {
    if (state.accountEnabled) return 'account';
    if (state.guestEnabled) return 'guest';
    return 'account';
  }

  function setView(view, options) {
    const opts = options || {};
    if (state.disposed || state.adminUser) return;
    if (state.busyMode && !opts.force) return;

    let next = view;
    if (next === 'guest' && !state.guestEnabled) next = 'account';
    if (next === 'pin' && !state.pinEnabled) next = 'account';
    state.view = next;

    const loginVisible = !state.panelOpen;

    togglePanel(refs.accountForm, loginVisible && next === 'account' && state.accountEnabled);
    togglePanel(refs.guestPanel, loginVisible && next === 'guest');
    togglePanel(refs.pinPanel, loginVisible && next === 'pin');
    togglePanel(refs.setupPanel, state.panelOpen);

    if (refs.card) refs.card.classList.toggle('ls-card--setup', state.panelOpen);

    if (refs.restricted) {
      // Si el ingreso con cuenta está deshabilitado se avisa siempre (aunque
      // el acceso de invitado siga disponible).
      refs.restricted.classList.toggle('hidden', state.panelOpen || state.accountEnabled);
    }
    if (refs.setupWarning) {
      refs.setupWarning.classList.toggle(
        'hidden',
        !(state.setupRequired && state.serverApiAvailable !== true && !state.panelOpen),
      );
    }
    if (refs.offlineNote) {
      refs.offlineNote.classList.toggle(
        'hidden',
        state.panelOpen || state.connection !== 'offline',
      );
    }
    if (refs.guestLink) {
      refs.guestLink.classList.toggle(
        'hidden',
        !(loginVisible && next === 'account' && state.accountEnabled && state.guestEnabled),
      );
    }
    if (refs.pinLink) {
      refs.pinLink.classList.toggle(
        'hidden',
        !(loginVisible && next === 'account' && state.accountEnabled && state.pinEnabled),
      );
    }
    if (refs.guestBack) {
      refs.guestBack.classList.toggle('hidden', !(loginVisible && next === 'guest' && state.accountEnabled));
    }
    if (refs.pinBack) {
      refs.pinBack.classList.toggle('hidden', !(loginVisible && next === 'pin' && state.accountEnabled));
    }

    if (refs.title) {
      refs.title.textContent = state.panelOpen ? 'Configurar esta PC' : titleForView(next);
    }
    if (refs.sub) {
      refs.sub.textContent = state.panelOpen
        ? 'Conectá esta PC con el servidor de facturación para registrarla.'
        : subForView(next);
    }
    if (refs.clockHint) {
      refs.clockHint.textContent = state.panelOpen
        ? 'Configurá la conexión de esta PC para poder iniciar sesión.'
        : (next === 'guest'
          ? 'Ingresá como invitado para comenzar la sesión.'
          : 'Ingresá con tu cuenta para comenzar la sesión.');
    }

    clearErrors();
    syncForms();

    if (opts.focus !== false && !state.panelOpen) {
      window.setTimeout(() => {
        if (!state.disposed && !state.adminUser) focusForView(next);
      }, 0);
    }
  }

  function showDefaultView(options) {
    const opts = options || {};
    setView(defaultView(), {
      focus: opts.focus !== false,
      force: opts.force === true,
    });
  }

  function applyAccessConfig() {
    const config = state.login;
    state.accountEnabled = !!(config.client || config.admin);
    state.guestEnabled = !!config.guest;
    state.pinEnabled = !!config.client && config.show_pinpad !== false;

    if (refs.guestMinutes) refs.guestMinutes.textContent = String(config.guest_minutes);

    const allowed = state.view === 'account'
      ? state.accountEnabled
      : (state.view === 'guest' ? state.guestEnabled : state.pinEnabled);
    const next = allowed ? state.view : defaultView();
    setView(next, { focus: false, force: true });
  }

  function syncForms() {
    const offline = state.connection === 'offline';
    const busy = !!state.busyMode;
    const accountReady = !!(
      (refs.username && refs.username.value.trim())
      || (refs.password && refs.password.value)
    );
    const pinReady = !!(refs.pin && refs.pin.value.length > 0);

    if (refs.accountSubmit) {
      refs.accountSubmit.disabled = busy || offline || !state.accountEnabled || !accountReady;
      refs.accountSubmit.textContent = state.busyMode === 'account' ? 'Verificando…' : 'Ingresar';
      refs.accountSubmit.setAttribute('aria-busy', state.busyMode === 'account' ? 'true' : 'false');
    }
    if (refs.pinSubmit) {
      refs.pinSubmit.disabled = busy || offline || !pinReady || !state.pinEnabled;
      refs.pinSubmit.textContent = state.busyMode === 'pin' ? 'Verificando…' : 'Ingresar con PIN';
      refs.pinSubmit.setAttribute('aria-busy', state.busyMode === 'pin' ? 'true' : 'false');
    }
    if (refs.guestBtn) {
      refs.guestBtn.disabled = busy || offline || !state.guestEnabled;
      refs.guestBtn.textContent = state.busyMode === 'guest'
        ? 'Iniciando sesión…'
        : `Entrar como invitado · ${state.login.guest_minutes} min`;
      refs.guestBtn.setAttribute('aria-busy', state.busyMode === 'guest' ? 'true' : 'false');
    }

    for (const link of [refs.guestLink, refs.pinLink, refs.guestBack, refs.pinBack]) {
      if (link) link.disabled = busy;
    }
    for (const button of [refs.adminExit, refs.adminReboot, refs.adminLock]) {
      if (button) button.disabled = busy;
    }

    const setupAvailable = state.serverApiAvailable === true;
    if (refs.setupTest) {
      refs.setupTest.disabled = busy || !setupAvailable;
      refs.setupTest.textContent = state.busyMode === 'setup-test' ? 'Probando…' : 'Probar conexión';
      refs.setupTest.setAttribute('aria-busy', state.busyMode === 'setup-test' ? 'true' : 'false');
    }
    if (refs.setupSave) {
      refs.setupSave.disabled = busy || !setupAvailable;
      refs.setupSave.textContent = state.busyMode === 'setup-save'
        ? 'Guardando…'
        : 'Guardar y registrar';
      refs.setupSave.setAttribute('aria-busy', state.busyMode === 'setup-save' ? 'true' : 'false');
    }
    if (refs.setupClose) refs.setupClose.disabled = busy;
    if (refs.setupOpen) {
      refs.setupOpen.disabled = busy || !setupAvailable || state.panelOpen;
      refs.setupOpen.title = setupAvailable
        ? 'Cambiar el servidor o registrar esta PC'
        : 'Esta versión del host no permite configurar la conexión';
    }
  }

  function setBusy(mode, busy) {
    if (busy) state.busyMode = mode;
    else if (state.busyMode === mode) state.busyMode = '';
    syncForms();
  }

  /* Presupuesto de 25 s para TODO el intento de acceso (igual que el cliente Qt). */
  let loginDeadline = 0;

  function beginLoginBudget() {
    loginDeadline = Date.now() + LOGIN_TIMEOUT_MS;
  }

  function loginTimeoutMs() {
    if (!loginDeadline) return LOGIN_TIMEOUT_MS;
    return Math.max(500, loginDeadline - Date.now());
  }

  function endLoginBudget() {
    loginDeadline = 0;
  }

  function onIdlePointer(event) {
    if (state.idleActive) {
      event.preventDefault();
      revealLogin();
      return;
    }
    scheduleIdleTimer();
  }

  function onIdleKey(event) {
    if (state.idleActive) {
      event.preventDefault();
      event.stopPropagation();
      revealLogin();
      return;
    }
    scheduleIdleTimer();
  }

  function onEscape(event) {
    if (event.key !== 'Escape' || state.adminUser) return;
    if (state.panelOpen) {
      if (state.busyMode || state.setupRequired) return;
      closeSetupPanel({ focus: true });
      event.preventDefault();
      return;
    }
    if (state.view === 'account') {
      if (refs.password && refs.password.value) refs.password.value = '';
      else if (refs.username) refs.username.value = '';
    } else if (state.view === 'pin') {
      if (refs.pin) refs.pin.value = '';
    } else if (state.view === 'guest' && state.accountEnabled) {
      showDefaultView({ focus: true, force: true });
      event.preventDefault();
      return;
    }
    clearError(state.view);
    syncForms();
    focusForView(state.view);
    event.preventDefault();
  }

  listen(refs.screen, 'keydown', onEscape);
  listen(refs.screen, 'pointerdown', onIdlePointer, true);
  listen(refs.screen, 'keydown', onIdleKey, true);

  /* ─────────────────── 6. contraseña mostrar/ocultar ── */

  function setPasswordVisible(visible) {
    if (!refs.password) return;
    refs.password.type = visible ? 'text' : 'password';
    if (refs.passToggle) {
      refs.passToggle.textContent = visible ? 'Ocultar' : 'Mostrar';
      refs.passToggle.setAttribute('aria-pressed', visible ? 'true' : 'false');
      refs.passToggle.setAttribute(
        'aria-label',
        visible ? 'Ocultar la contraseña' : 'Mostrar la contraseña',
      );
    }
  }

  function resetPasswordVisibility() {
    setPasswordVisible(false);
  }

  /* ─────────────────── 7. estado de sesión del cliente ── */

  function sanitizeClient(client) {
    if (!client || typeof client !== 'object') return client;
    const copy = { ...client };
    delete copy.pin;
    delete copy.password;
    return copy;
  }

  function applyUser(client) {
    try {
      if (ctx.session && typeof ctx.session.setUser === 'function') {
        ctx.session.setUser(client ? sanitizeClient(client) : null);
      }
    } catch (err) {
      console.warn('[lockscreen] session.setUser', err);
    }
  }

  /** Usuario de sesión para el journal cuando se entra como administrador. */
  function adminSessionUser(user, snapshot) {
    const s = snapshot && typeof snapshot === 'object' ? snapshot : {};
    const staff = user && typeof user === 'object' ? user : {};
    const username = String(staff.username || s.client_name || s.username || 'admin').trim();
    const fullName = String(
      staff.full_name || staff.name || s.client_full_name || s.client_name || username,
    ).trim();
    return {
      ...s,
      client_id: s.client_id || s.id || staff.client_id || staff.id || null,
      session_id: s.session_id || s.id || null,
      username,
      full_name: fullName,
      name: fullName,
      balance: Number(s.client_balance != null ? s.client_balance : (s.balance || 0)) || 0,
      points: Number(s.client_points != null ? s.client_points : (s.points || 0)) || 0,
      tier: s.client_tier || s.tier || 'bronze',
      avatar_path: s.client_avatar_path || s.avatar_path || '',
      is_admin: true,
      role: s.role || 'admin',
    };
  }

  try {
    const sid = stationId();
    if (sid) window.localStorage.setItem('rg_station_id', String(sid));
  } catch (e) { /* sin estación */ }

  async function rememberSession(client, mode) {
    try {
      if (ctx.session && typeof ctx.session.set === 'function') {
        // Forma del journal: { user, station_id, started_at, active, mode }
        await ctx.session.set({
          user: sanitizeClient(client),
          station_id: stationId(),
          started_at: new Date().toISOString(),
          active: true,
          mode: mode || 'client',
        });
      }
    } catch (err) {
      console.warn('[lockscreen] no se pudo guardar la sesión local', err);
    }
  }

  async function clearSession() {
    try {
      if (ctx.session && typeof ctx.session.clear === 'function') await ctx.session.clear();
    } catch (err) {
      console.warn('[lockscreen] session.clear', err);
    }
    applyUser(null);
  }

  /**
   * El cliente logueado + el snapshot de sesión que devuelve start-client.
   * El panel espera un objeto con client_id/session_id/started_at/elapsed para
   * no tener que esperar la primera resincronización.
   */
  function mergeClientSession(client, opened) {
    if (!opened || typeof opened !== 'object') return client;
    const merged = { ...opened, ...client };
    if (merged.session_id === undefined || merged.session_id === null) {
      if (opened.id !== undefined && opened.id !== null) merged.session_id = opened.id;
    }
    return merged;
  }

  function startSessionError(err) {
    if (isTimeoutError(err)) return MSG.timeout;
    if (isOfflineError(err)) return MSG.offline;
    const status = err && typeof err.status === 'number' ? err.status : -1;
    if (status === 400 && typeof err.detail === 'string' && err.detail.trim() !== '') return err.detail.trim();
    if (status === 404) return MSG.stationMissing;
    return MSG.startFailed;
  }

  async function openClientSession(client) {
    const sid = stationId();
    if (sid === null) {
      console.warn('[lockscreen] falta config.station.id: se entra al panel sin abrir sesión en el servidor');
      return null;
    }
    // El backend acepta {client_id} en el body (y sigue aceptando el query param).
    return withLoginTimeout(ctx.api.post(
      `/stations/${encodeURIComponent(String(sid))}/start-client`,
      { client_id: client.id },
      { client_id: client.id },
    ), loginTimeoutMs());
  }

  /* ─────────────── 8. autenticación: staff primero, cliente después ── */

  function normalizeStaffUser(payload) {
    if (!payload || typeof payload !== 'object') return null;
    const candidate = payload.user && typeof payload.user === 'object'
      ? payload.user
      : payload;
    if (!candidate || typeof candidate !== 'object') return null;
    const username = typeof candidate.username === 'string' ? candidate.username.trim() : '';
    if (!username && candidate.id === undefined) return null;
    return candidate;
  }

  function normalizeClientLogin(payload) {
    if (!payload || typeof payload !== 'object') return null;
    const candidate = (payload.client && typeof payload.client === 'object')
      ? payload.client
      : ((payload.user && typeof payload.user === 'object') ? payload.user : payload);
    if (!candidate || typeof candidate !== 'object') return null;
    if (candidate.id !== undefined && candidate.id !== null) return candidate;
    if (candidate.client_id !== undefined && candidate.client_id !== null) {
      return { ...candidate, id: candidate.client_id };
    }
    return null;
  }

  function looksLikePin(value) {
    return /^\d{4,10}$/.test(value) && value !== '0000';
  }

  /** Intenta como staff. Devuelve null si las credenciales no son de staff. */
  async function attemptStaffLogin(username, password) {
    try {
      const payload = await withLoginTimeout(
        ctx.api.post('/users/login', { username, password }),
        loginTimeoutMs(),
      );
      return normalizeStaffUser(payload);
    } catch (err) {
      if (isTimeoutError(err) || isOfflineError(err)) throw err;
      return null; // rechazo de credenciales: se sigue con el login de cliente
    }
  }

  /** Intenta como cliente. Propaga el error original si ambas vías fallan. */
  async function attemptClientLogin(username, password) {
    try {
      const payload = await withLoginTimeout(
        ctx.api.post('/clients/login', { username, password }),
        loginTimeoutMs(),
      );
      const client = normalizeClientLogin(payload);
      if (!client) {
        const error = new Error('Respuesta inesperada del servidor');
        error.status = 500;
        throw error;
      }
      return client;
    } catch (err) {
      if (isTimeoutError(err) || isOfflineError(err) || isNoPasswordError(err)) throw err;

      // Compatibilidad SOLO en demo: el host demo viejo aún valida PIN en
      // /clients/login. Si la contraseña parece un PIN, se reintenta así para
      // poder recorrer los tres accesos sin servidor. En producción no se hace.
      if (isDemoMode() && looksLikePin(password)) {
        try {
          return await loginWithPin(password);
        } catch {
          /* se conserva el error original */
        }
      }
      throw err;
    }
  }

  /* ─────────────────────── 9. login de cliente por PIN (legacy) ── */

  /**
   * Login legacy por PIN. Endpoint: POST /clients/login {pin, station_id}.
   * Fallback documentado para servidores viejos (404): GET /clients/?active_only=true
   * y comparación local del PIN. Ningún error revela si el PIN/cliente existe.
   */
  async function loginWithPin(pin) {
    const payload = { pin };
    const sid = stationId();
    if (sid !== null) payload.station_id = sid;

    try {
      const result = await withLoginTimeout(ctx.api.post('/clients/login', payload), loginTimeoutMs());
      if (!result || result.id === undefined || result.id === null) {
        throw new Error('Respuesta inesperada del servidor');
      }
      return result;
    } catch (err) {
      if (err && err.status === 404) {
        console.warn('[lockscreen] /clients/login no existe en este servidor (404); '
          + 'se usa el fallback GET /clients/?active_only=true');
        return loginPinFallback(pin);
      }
      throw err;
    }
  }

  async function loginPinFallback(pin) {
    const list = await withLoginTimeout(ctx.api.get('/clients/', { active_only: true }), loginTimeoutMs());
    const rows = Array.isArray(list)
      ? list
      : (list && Array.isArray(list.items) ? list.items : []);

    for (const client of rows) {
      if (!client || client.is_active === false) continue;
      const rawPin = client.pin === undefined || client.pin === null ? '' : String(client.pin);
      if (rawPin !== pin) continue;
      return client;
    }

    const error = new Error('PIN incorrecto');
    error.status = 401;
    throw error;
  }

  function pinErrorInfo(err) {
    if (isTimeoutError(err)) return { message: MSG.timeout, clearPin: false, offline: false };
    if (isOfflineError(err)) return { message: MSG.offline, clearPin: false, offline: true };
    const status = err && typeof err.status === 'number' ? err.status : -1;
    if (status === 400 || status === 401 || status === 403 || status === 422) {
      return { message: 'PIN incorrecto. Verificá los dígitos e intentá de nuevo.', clearPin: true, offline: false };
    }
    return { message: 'No pudimos iniciar sesión. Intentá de nuevo en unos segundos.', clearPin: false, offline: false };
  }

  async function onPinSubmit(event) {
    if (event) event.preventDefault();
    if (state.disposed || state.busyMode || state.adminUser) return;
    if (state.view !== 'pin' || !state.pinEnabled) return;

    const pin = refs.pin ? refs.pin.value.trim() : '';
    if (!pinIsValid(pin)) {
      showError('pin', 'El PIN debe tener entre 4 y 8 dígitos.', { shake: true });
      if (refs.pin) refs.pin.focus();
      return;
    }

    clearError('pin');
    setBusy('pin', true);
    beginLoginBudget();

    let signedIn = null;
    try {
      signedIn = await loginWithPin(pin);
      if (state.disposed) return;

      applyUser(signedIn);
      const opened = await openClientSession(signedIn);
      if (state.disposed) return;

      const snapshot = mergeClientSession(signedIn, opened);
      applyUser(snapshot);
      await rememberSession(snapshot, 'client');
      if (state.disposed) return;

      ctx.ui.screen('panel');
    } catch (err) {
      if (state.disposed) return;
      console.warn('[lockscreen] no se pudo iniciar sesión con PIN', err);

      if (signedIn) {
        // El PIN era válido pero la estación no pudo abrir la sesión.
        await clearSession();
        if (state.disposed) return;
        showError('pin', startSessionError(err), { shake: true });
      } else {
        const info = pinErrorInfo(err);
        if (info.offline) setConnection('offline');
        showError('pin', info.message, { shake: true });
        if (refs.pin) {
          if (info.clearPin) refs.pin.value = '';
          refs.pin.focus();
        }
      }
    } finally {
      endLoginBudget();
      if (!state.disposed) setBusy('pin', false);
    }
  }

  function onPinInput() {
    if (!refs.pin) return;
    const digits = refs.pin.value.replace(/[^0-9]/g, '').slice(0, PIN_MAX);
    if (digits !== refs.pin.value) refs.pin.value = digits;
    if (refs.pinError && refs.pinError.textContent !== '') clearError('pin');
    syncForms();
  }

  /* ────────────────────── 10. login único usuario + contraseña ── */

  async function onAccountSubmit(event) {
    if (event) event.preventDefault();
    if (state.disposed || state.busyMode || state.adminUser) return;
    if (state.view !== 'account' || !state.accountEnabled) return;

    const username = refs.username ? refs.username.value.trim() : '';
    const password = refs.password ? refs.password.value : '';
    if (!username) {
      showError('account', 'Ingresá tu usuario.', { shake: true });
      focusElement(refs.username);
      return;
    }
    if (!password) {
      showError('account', 'Ingresá tu contraseña.', { shake: true });
      focusElement(refs.password);
      return;
    }

    clearError('account');
    setBusy('account', true);
    beginLoginBudget();

    let stage = 'staff-auth';
    let signedClient = null;
    try {
      // 1) staff / administrador
      const staff = await attemptStaffLogin(username, password);
      if (state.disposed) return;

      if (staff) {
        stage = 'staff-session';
        const adminSession = await openAdminSession(staff, username);
        if (state.disposed) return;
        await enterAdminMode(staff, adminSession);
        return;
      }

      // 2) cliente
      stage = 'client-auth';
      signedClient = await attemptClientLogin(username, password);
      if (state.disposed) return;

      applyUser(signedClient);
      stage = 'client-session';
      const opened = await openClientSession(signedClient);
      if (state.disposed) return;

      const snapshot = mergeClientSession(signedClient, opened);
      applyUser(snapshot);
      await rememberSession(snapshot, 'client');
      if (state.disposed) return;

      ctx.ui.screen('panel');
    } catch (err) {
      if (state.disposed) return;
      // Credenciales rechazadas por ambos caminos: siempre el mismo mensaje.
      console.warn('[lockscreen] acceso rechazado', err);

      if (stage === 'staff-session') {
        showError('account', adminStartError(err), { shake: true });
      } else if (stage === 'client-session') {
        await clearSession();
        if (state.disposed) return;
        showError('account', startSessionError(err), { shake: true });
      } else if (isTimeoutError(err)) {
        showError('account', MSG.timeout, { shake: true });
      } else if (isOfflineError(err)) {
        setConnection('offline');
        showError('account', MSG.offline, { shake: true });
      } else if (stage === 'client-auth' && isNoPasswordError(err)) {
        // El backend lo pide explícito: mostrarlo tal cual.
        showError('account', errorDetail(err) || MSG.noPassword, { shake: true });
        if (refs.password) {
          refs.password.value = '';
          focusElement(refs.password);
        }
      } else {
        showError('account', MSG.credentials, { shake: true });
        if (refs.password) {
          refs.password.value = '';
          focusElement(refs.password);
        }
      }
    } finally {
      endLoginBudget();
      if (!state.disposed) setBusy('account', false);
    }
  }

  function onUsernameInput() {
    if (refs.accountError && refs.accountError.textContent !== '') clearError('account');
    syncForms();
  }

  function onPasswordInput() {
    if (refs.accountError && refs.accountError.textContent !== '') clearError('account');
    syncForms();
  }

  /* ─────────────────────── 11. modo administrador / kiosco ── */

  function adminDisplayName(user) {
    if (!user) return '';
    const full = typeof user.full_name === 'string' ? user.full_name.trim() : '';
    const username = typeof user.username === 'string' ? user.username.trim() : '';
    return full || username || 'Administrador';
  }

  function adminStartError(err) {
    if (isTimeoutError(err)) return MSG.timeout;
    if (isOfflineError(err)) return MSG.offline;
    const status = err && typeof err.status === 'number' ? err.status : -1;
    if (status === 400 && typeof err.detail === 'string' && err.detail.trim() !== '') return err.detail.trim();
    if (status === 403 && typeof err.detail === 'string' && err.detail.trim() !== '') return err.detail.trim();
    if (status === 404) return MSG.stationMissing;
    return 'No se pudo abrir la sesión administrativa. Avisá al operador.';
  }

  async function openAdminSession(user, typedUsername) {
    const sid = stationId();
    if (sid === null) {
      console.warn('[lockscreen] falta config.station.id: sesión administrativa sólo local');
      return null;
    }
    const name = (user && typeof user.username === 'string' && user.username.trim())
      ? user.username.trim()
      : typedUsername;
    // start-admin recibe el usuario por query param.
    return withLoginTimeout(ctx.api.post(
      `/stations/${encodeURIComponent(String(sid))}/start-admin`,
      null,
      { username: name },
    ), loginTimeoutMs());
  }

  function isDemoKioskError(err) {
    if (isDemoMode()) return true;
    if (!err) return false;
    if (err.status === 409) return true;
    const detail = String(err.detail || err.message || '').toLowerCase();
    return detail.includes('demo');
  }

  async function disableKiosk(extra) {
    const payload = { enabled: false };
    if (extra && typeof extra === 'object') Object.assign(payload, extra);
    try {
      if (ctx.api && typeof ctx.api.native === 'function') {
        await ctx.api.native('/native/kiosk', payload);
      } else {
        await ctx.native.kiosk(false);
      }
      return { ok: true, demo: false };
    } catch (err) {
      if (isDemoKioskError(err)) return { ok: true, demo: true };
      console.warn('[lockscreen] no se pudo liberar el kiosco', err);
      return { ok: false, demo: false, error: err };
    }
  }

  async function enableKiosk() {
    try {
      await ctx.native.kiosk(true);
      return { ok: true, demo: false };
    } catch (err) {
      if (isDemoKioskError(err)) return { ok: false, demo: true };
      console.warn('[lockscreen] no se pudo reactivar el kiosco', err);
      return { ok: false, demo: false, error: err };
    }
  }

  async function enterAdminMode(user, session) {
    if (state.disposed) return;
    state.adminUser = user;
    state.adminSession = session || null;
    state.busyMode = '';
    exitIdle();
    clearIdleTimer();

    // Guardar la sesión administrativa en el journal local: así el panel y el
    // menú de juegos reconocen al administrador. Sin esto el menú pedía
    // "iniciar sesión" porque no había usuario de sesión guardado.
    await rememberSession(adminSessionUser(user, session), 'admin');
    if (state.disposed) return;

    if (refs.password) refs.password.value = '';
    resetPasswordVisibility();
    clearErrors();

    if (refs.screen) refs.screen.classList.add('ls-admin-active');
    if (refs.adminBar) refs.adminBar.classList.remove('hidden');
    if (refs.adminHint) refs.adminHint.classList.remove('hidden');
    if (refs.adminBarUser) refs.adminBarUser.textContent = adminDisplayName(user);
    syncForms();

    // Liberar el kiosco: en demo el host responde 409 y se tolera.
    const result = await disableKiosk({ exit: false });
    if (state.disposed) return;

    try {
      await ctx.native.window('always_on_top', false);
    } catch {
      /* el host puede no exponer la acción: no es bloqueante */
    }

    if (result.demo) {
      ctx.ui.toast('Modo demo: el equipo ya está desbloqueado.', 'info');
    } else if (!result.ok) {
      ctx.ui.toast('Sesión administrativa iniciada, pero no se pudo liberar el kiosco.', 'warn');
    } else {
      ctx.ui.toast(`Sesión administrativa: ${adminDisplayName(user)}`, 'ok');
    }

    syncForms();
    focusElement(refs.adminLock);
  }

  async function onAdminLock() {
    if (state.disposed || state.busyMode || !state.adminUser) return;
    setBusy('admin-lock', true);
    try {
      const result = await enableKiosk();
      if (state.disposed) return;
      if (!result.ok && !result.demo) {
        ctx.ui.toast('No se pudo reactivar el kiosco. Probá de nuevo.', 'err');
        return;
      }

      // Restaurar el marco de ventana del kiosco (si el host lo expone).
      // No forzar always-on-top: la configuración del kiosco decide si va
      // delante o detrás de las demás ventanas.
      state.adminUser = null;
      state.adminSession = null;
      // La sesión administrativa termina: el journal queda limpio para que el
      // menú/panel no sigan mostrando al administrador como jugador.
      await clearSession();
      if (state.disposed) return;
      if (refs.screen) refs.screen.classList.remove('ls-admin-active');
      if (refs.adminBar) refs.adminBar.classList.add('hidden');
      if (refs.adminHint) refs.adminHint.classList.add('hidden');
      if (refs.adminBarUser) refs.adminBarUser.textContent = '—';
      if (refs.username) refs.username.value = '';
      if (refs.password) refs.password.value = '';
      resetPasswordVisibility();

      showDefaultView({ focus: true, force: true });
      applyIdleConfig();

      if (result.demo) ctx.ui.toast('Modo demo: el kiosco no se activa en la demo.', 'info');
      else ctx.ui.toast('Bloqueo del equipo restaurado.', 'ok');
    } finally {
      if (!state.disposed) setBusy('admin-lock', false);
    }
  }

  async function onAdminExit() {
    if (state.disposed || state.busyMode || !state.adminUser) return;
    setBusy('admin-exit', true);
    try {
      const result = await disableKiosk({ exit: true });
      if (state.disposed) return;
      await clearSession();
      if (state.disposed) return;

      let minimized = false;
      try {
        await ctx.native.window('minimize');
        minimized = true;
      } catch {
        /* sin acción de ventana: se avisa igual */
      }

      if (result.demo) {
        ctx.ui.toast('Modo demo: el equipo no está bloqueado. Ventana minimizada.', 'info');
      } else if (!result.ok) {
        ctx.ui.toast('No se pudo liberar el kiosco; probá otra vez.', 'err');
      } else if (minimized) {
        ctx.ui.toast('Kiosco liberado. Ventana minimizada para acceder a Windows.', 'ok');
      } else {
        ctx.ui.toast('Kiosco liberado. Usá la barra de tareas para acceder a Windows.', 'ok');
      }
    } finally {
      if (!state.disposed) setBusy('admin-exit', false);
    }
  }

  function isUnsupportedNativeError(err) {
    const status = err && typeof err.status === 'number' ? err.status : 0;
    return status === 400 || status === 404 || status === 405 || status === 501;
  }

  async function requestRestart() {
    const attempts = [
      // Ruta que expone el host nuevo: /native/power {action:'restart'}.
      () => ctx.api.native('/native/power', { action: 'restart', confirm: true }),
      // Compatibilidad con hosts intermedios.
      () => ctx.api.native('/native/system', { action: 'restart', confirm: true }),
      () => ctx.native.window('restart'),
    ];
    let hadError = false;
    for (const attempt of attempts) {
      try {
        await attempt();
        return { ok: true, unsupported: false };
      } catch (err) {
        if (isUnsupportedNativeError(err)) continue;
        hadError = true;
        console.warn('[lockscreen] el intento de reinicio falló', err);
      }
    }
    return { ok: false, unsupported: !hadError };
  }

  async function onAdminReboot() {
    if (state.disposed || state.busyMode || !state.adminUser) return;
    const confirmed = await ctx.ui.confirm({
      title: 'Reiniciar el equipo',
      text: 'Se reiniciará Windows. Guardá tu trabajo antes de continuar.',
      ok: 'Reiniciar',
      cancel: 'Cancelar',
    });
    if (!confirmed || state.disposed) return;

    setBusy('admin-reboot', true);
    try {
      const result = await requestRestart();
      if (state.disposed) return;
      if (result.ok) ctx.ui.toast('Reiniciando el equipo…', 'ok');
      else if (result.unsupported) ctx.ui.toast('Este equipo no permite reiniciar desde el cliente.', 'err');
      else ctx.ui.toast('No se pudo reiniciar el equipo. Avisá al operador.', 'err');
    } finally {
      if (!state.disposed) setBusy('admin-reboot', false);
    }
  }

  /* ───────────────────────── 12. modo invitado ── */

  function guestErrorInfo(err) {
    if (isTimeoutError(err)) return MSG.timeout;
    if (isOfflineError(err)) return MSG.offline;
    const status = err && typeof err.status === 'number' ? err.status : -1;
    if (status === 400 && typeof err.detail === 'string' && err.detail.trim() !== '') return err.detail.trim();
    if (status === 404) return MSG.stationMissing;
    return 'No se pudo iniciar la sesión de invitado. Avisá al operador.';
  }

  function buildGuestUser(session, sid, minutes) {
    const snapshot = session && typeof session === 'object' ? session : {};
    const startedAt = typeof snapshot.started_at === 'string' && snapshot.started_at
      ? snapshot.started_at
      : new Date().toISOString();
    const sessionId = snapshot.session_id !== undefined && snapshot.session_id !== null
      ? snapshot.session_id
      : (snapshot.id !== undefined && snapshot.id !== null ? snapshot.id : null);
    return {
      ...snapshot,
      id: snapshot.client_id !== undefined && snapshot.client_id !== null ? snapshot.client_id : null,
      username: 'invitado',
      full_name: 'Invitado',
      client_name: snapshot.client_name || 'Invitado',
      client_full_name: snapshot.client_full_name || 'Invitado',
      client_tier: 'guest',
      client_tier_label: 'Invitado',
      tier: 'guest',
      is_guest: true,
      session_id: sessionId,
      station_id: snapshot.station_id !== undefined && snapshot.station_id !== null
        ? snapshot.station_id
        : sid,
      started_at: startedAt,
      minutes_limit: snapshot.minutes_limit !== undefined && snapshot.minutes_limit !== null
        ? snapshot.minutes_limit
        : minutes,
    };
  }

  async function rememberGuestSession(guestUser, session) {
    try {
      if (ctx.session && typeof ctx.session.set === 'function') {
        await ctx.session.set({
          user: sanitizeClient(guestUser),
          station_id: guestUser.station_id,
          started_at: guestUser.started_at,
          active: true,
          mode: 'guest',
          session: session || null,
        });
      }
    } catch (err) {
      console.warn('[lockscreen] no se pudo guardar la sesión de invitado', err);
    }
  }

  async function onGuestStart() {
    if (state.disposed || state.busyMode || state.adminUser) return;
    if (state.view !== 'guest' || !state.guestEnabled) return;

    const sid = stationId();
    if (sid === null) {
      showError('guest', 'La estación no está configurada en este equipo.', { shake: true });
      return;
    }
    const minutes = state.login.guest_minutes;

    clearError('guest');
    setBusy('guest', true);
    beginLoginBudget();
    try {
      const session = await withLoginTimeout(ctx.api.post(
        `/stations/${encodeURIComponent(String(sid))}/start`,
        { minutes, minutes_limit: minutes },
      ), loginTimeoutMs());
      if (state.disposed) return;

      const guestUser = buildGuestUser(session, sid, minutes);
      applyUser(guestUser);
      await rememberGuestSession(guestUser, session);
      if (state.disposed) return;

      ctx.ui.screen('panel');
    } catch (err) {
      if (state.disposed) return;
      console.warn('[lockscreen] no se pudo iniciar como invitado', err);
      if (isOfflineError(err)) setConnection('offline');
      showError('guest', guestErrorInfo(err), { shake: true });
    } finally {
      endLoginBudget();
      if (!state.disposed) setBusy('guest', false);
    }
  }

  /* ───────────────────── 13. soporte y salida de kiosco ── */

  async function onSupport() {
    if (state.disposed || state.adminUser) return;
    try {
      await ctx.ui.confirm({
        title: 'Soporte',
        text: 'El operador del mostrador puede tomar el control de este equipo para '
          + 'ayudarte con cualquier problema. Avisá al personal y ellos se encargan.',
        ok: 'Entendido',
        cancel: 'Cerrar',
      });
    } catch (err) {
      console.warn('[lockscreen] no se pudo abrir el diálogo de soporte', err);
    }
  }

  async function onDevExit() {
    if (state.disposed) return;
    if (isDemoMode()) {
      ctx.ui.toast('Modo demo: el equipo no está bloqueado.', 'info');
      return;
    }
    try {
      const confirmed = await ctx.ui.confirm({
        title: 'Salir del modo kiosco',
        text: 'Se desactivará el bloqueo de la estación. Esta acción está pensada '
          + 'solo para desarrollo y soporte técnico.',
        ok: 'Salir',
        cancel: 'Cancelar',
      });
      if (!confirmed || state.disposed) return;
      await ctx.native.kiosk(false);
      if (state.disposed) return;
      ctx.ui.toast('Modo kiosco desactivado', 'ok');
    } catch (err) {
      console.error('[lockscreen] no se pudo desactivar el kiosco', err);
      if (!state.disposed) ctx.ui.toast('No se pudo desactivar el modo kiosco', 'err');
    }
  }

  /* ─────────── 14. tira inferior: promociones + top de recargas ── */

  function describePromo(promo) {
    if (!promo) return '';
    const bits = [];
    if (promo.description) bits.push(String(promo.description));
    const discount = Number(promo.discount_percent);
    if (Number.isFinite(discount) && discount > 0) bits.push(`${discount}% de descuento`);
    const minutes = Number(promo.bonus_minutes);
    if (Number.isFinite(minutes) && minutes > 0) bits.push(`+${minutes} min de regalo`);
    const balance = Number(promo.bonus_balance);
    if (Number.isFinite(balance) && balance > 0) bits.push(`+${formatMoney(balance, money)} de saldo`);
    return bits.join(' · ') || 'Beneficio activo';
  }

  function renderPromos(list) {
    if (!refs.promosList || !Array.isArray(list) || list.length === 0) return false;
    const fragment = document.createDocumentFragment();
    for (const promo of list.slice(0, 4)) {
      const item = document.createElement('div');
      item.className = 'ls-promo';

      const icon = document.createElement('span');
      icon.className = 'ls-promo__icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = promo && promo.icon ? String(promo.icon) : '★';

      const text = document.createElement('div');
      text.className = 'ls-promo__text';

      const title = document.createElement('div');
      title.className = 'ls-promo__title';
      title.textContent = promo && promo.title ? String(promo.title) : 'Promoción';

      const desc = document.createElement('div');
      desc.className = 'ls-promo__desc';
      desc.textContent = describePromo(promo);

      text.append(title, desc);
      item.append(icon, text);
      fragment.append(item);
    }
    refs.promosList.replaceChildren(fragment);
    return true;
  }

  function renderTopups(list) {
    if (!refs.topupsList || !Array.isArray(list) || list.length === 0) return false;
    const fragment = document.createDocumentFragment();
    for (const row of list.slice(0, 5)) {
      const item = document.createElement('li');
      item.className = 'ls-topup';

      const rank = document.createElement('span');
      rank.className = 'ls-topup__rank';
      rank.textContent = `#${Number(row && row.rank) || 0}`;

      const name = document.createElement('span');
      name.className = 'ls-topup__name';
      const label = row && (row.username || row.full_name);
      name.textContent = label ? String(label) : 'Anónimo';

      item.append(rank, name);

      const showAmounts = !state.topups || state.topups.amounts !== false;
      if (showAmounts) {
        const total = document.createElement('span');
        total.className = 'ls-topup__total mono';
        total.textContent = formatMoney(row && row.total, money);
        item.append(total);
      }
      fragment.append(item);
    }
    refs.topupsList.replaceChildren(fragment);
    return true;
  }

  async function loadStrip() {
    try {
      const [promosResult, topupsResult] = await Promise.allSettled([
        ctx.api.get('/promotions/active'),
        ctx.api.get('/lockscreen/topups', { limit: 5 }),
      ]);
      if (state.disposed) return;

      const promos = promosResult.status === 'fulfilled' ? promosResult.value : null;
      const topups = topupsResult.status === 'fulfilled' ? topupsResult.value : null;
      if (promosResult.status === 'rejected') {
        console.warn('[lockscreen] promociones no disponibles', promosResult.reason);
      }
      if (topupsResult.status === 'rejected') {
        console.warn('[lockscreen] ranking de recargas no disponible', topupsResult.reason);
      }

      const hasPromos = renderPromos(promos);
      const showTopups = !state.topups || state.topups.show !== false;
      const hasTopups = showTopups ? renderTopups(topups) : false;

      if (refs.promos) refs.promos.classList.toggle('hidden', !hasPromos);
      if (refs.topups) refs.topups.classList.toggle('hidden', !hasTopups);
      if (refs.foot) refs.foot.classList.toggle('hidden', !hasPromos && !hasTopups);
    } catch (err) {
      console.warn('[lockscreen] la tira inferior no se pudo mostrar', err);
      if (refs.foot) refs.foot.classList.add('hidden');
    }
  }

  /* ───────────────────────────── 15. listeners ── */

  listen(refs.accountForm, 'submit', onAccountSubmit);
  listen(refs.username, 'input', onUsernameInput);
  listen(refs.password, 'input', onPasswordInput);
  listen(refs.passToggle, 'click', () => {
    if (!refs.password) return;
    setPasswordVisible(refs.password.type === 'password');
  });

  listen(refs.pinPanel, 'submit', onPinSubmit);
  listen(refs.pin, 'input', onPinInput);

  listen(refs.guestLink, 'click', () => {
    if (state.busyMode || state.adminUser) return;
    setView('guest', { focus: true });
  });
  listen(refs.pinLink, 'click', () => {
    if (state.busyMode || state.adminUser) return;
    setView('pin', { focus: true });
  });

  const codeLink = root.querySelector('#ls-code-link');
  if (codeLink) {
    listen(codeLink, 'click', () => {
      if (state.busyMode || state.adminUser) return;
      openRedeemDialog(ctx, stationId, () => { showDefaultView({ focus: true, force: true }); });
    });
  }
  listen(refs.guestBack, 'click', () => {
    if (state.busyMode || state.adminUser) return;
    showDefaultView({ focus: true, force: true });
  });
  listen(refs.pinBack, 'click', () => {
    if (state.busyMode || state.adminUser) return;
    showDefaultView({ focus: true, force: true });
  });
  listen(refs.guestBtn, 'click', onGuestStart);

  listen(refs.setupOpen, 'click', () => {
    if (state.busyMode || state.adminUser) return;
    openSetupPanel();
  });
  listen(refs.setupForm, 'submit', onSetupSave);
  listen(refs.setupTest, 'click', onSetupTest);
  listen(refs.setupClose, 'click', () => {
    if (state.busyMode || state.adminUser || state.setupRequired) return;
    closeSetupPanel({ focus: true });
  });
  listen(refs.serverHost, 'input', () => {
    clearSetupError();
    setSetupStatus('');
  });
  listen(refs.setupName, 'input', () => clearSetupError());

  listen(refs.adminExit, 'click', onAdminExit);
  listen(refs.adminReboot, 'click', onAdminReboot);
  listen(refs.adminLock, 'click', onAdminLock);
  listen(refs.support, 'click', onSupport);
  listen(refs.devExit, 'click', onDevExit);

  if (refs.devExit) {
    let dev = false;
    try {
      dev = typeof ctx.isDev === 'function' && ctx.isDev();
    } catch {
      dev = false;
    }
    if (dev) refs.devExit.hidden = false;
  }

  void loadStrip();

  /* ────────────────────────── 16. arranque ── */

  const [loaded, serverInfo, bgConfig] = await Promise.all([
    loadLoginConfig(),
    loadServerInfo(),
    loadClientBgConfig(),
  ]);
  if (!state.disposed) {
    state.login = loaded.config;
    state.loginSource = loaded.source;
    // Fondo del cliente (imagen/video) configurado desde el admin.
    applyClientBg(bgConfig || loaded.raw);
    if (serverInfo) applyServerInfo(serverInfo);

    state.setupRequired = computeSetupRequired();
    state.panelOpen = state.setupRequired && state.serverApiAvailable === true;
    if (state.panelOpen) {
      prefillSetupForm(true);
      refreshSetupUi();
    }

    applyAccessConfig();
    applyIdleConfig(loaded.raw);

    if (state.panelOpen) {
      startSetupRetryIfNeeded();
      window.setTimeout(() => {
        if (!state.disposed && state.panelOpen) focusElement(refs.serverHost);
      }, 0);
    }

    // Si arrancamos sin servidor y luego vuelve, se reintenta la config una vez.
    if (state.online && state.loginSource === 'default') void refreshLoginConfig();

    if (!state.panelOpen && !state.idleActive) focusForView(state.view);
  }

  /* ───────────────────────────────── cleanup ── */

  return function cleanup() {
    if (state.disposed) return;
    state.disposed = true;

    if (state.clockTimer) {
      window.clearInterval(state.clockTimer);
      state.clockTimer = 0;
    }
    clearIdleTimer();
    if (state.healthTimer) {
      window.clearTimeout(state.healthTimer);
      state.healthTimer = 0;
    }
    if (state.setupRetryTimer) {
      window.clearTimeout(state.setupRetryTimer);
      state.setupRetryTimer = 0;
    }
    if (state.sessionWatchTimer) {
      window.clearTimeout(state.sessionWatchTimer);
      state.sessionWatchTimer = 0;
    }

    for (const off of state.offs) {
      try {
        off();
      } catch (err) {
        console.warn('[lockscreen] cleanup', err);
      }
    }
    state.offs.length = 0;

    for (const remove of state.listeners) {
      try {
        remove();
      } catch (err) {
        console.warn('[lockscreen] cleanup', err);
      }
    }
    state.listeners.length = 0;

    background.destroy();
    try { clientBgCleanup(); } catch (err) { /* ya limpiado */ }
  };
}
