// app.js — arranque, router, autenticación y `ctx` del administrador.

import { api, ApiError } from './api.js';
import { realtime } from './realtime.js';
import { openCashClose } from './cash_close.js';

/* ─────────────────────────────────────────── menú ── */

const PAGES = [
  { id: 'estaciones',    label: 'Estaciones',    icon: '▦',  perm: 'estaciones' },
  { id: 'ventas',        label: 'Ventas',        icon: '🛒', perm: 'caja' },
  { id: 'clientes',      label: 'Clientes',      icon: '👤', perm: 'clientes' },
  { id: 'apartados',     label: 'Apartados',     icon: '📅', perm: 'estaciones' },
  { id: 'reportes',      label: 'Reportes',      icon: '📊', perm: 'reportes' },
  { id: 'promociones',   label: 'Promociones',   icon: '🏷',  perm: 'configuracion' },
  { id: 'tarifas',       label: 'Tarifas',       icon: '🏷️', perm: 'configuracion' },
      { id: 'juegos',        label: 'Juegos',        icon: '🎮', perm: 'configuracion' },
      { id: 'notificaciones',label: 'Notificaciones',icon: '💬', perm: null },
  { id: 'config',        label: 'Configuración', icon: '⚙️', perm: 'configuracion' },
];

const BOOT = { config: null, startedAt: performance.now(), screen: null, adminConfig: null };
const CASHIER_PAGES = new Set(['estaciones', 'ventas', 'clientes', 'reportes', 'notificaciones']);
const ADMIN_START_VIEWS = { cards: 'cards', lista: 'list', list: 'list', compacto: 'compact', compact: 'compact', mapa: 'map' };

function isCashierSession() {
  const user = auth.user;
  return Boolean(user && !user.is_master && String(user.role || '').toUpperCase() === 'CASHIER');
}

function pageAllowed(id) {
  if (id === 'login') return true;
  if (!auth.user) return id === 'login';
  if (auth.isMaster || String(auth.user.role || '').toUpperCase() === 'ADMIN') return true;
  if (isCashierSession()) return CASHIER_PAGES.has(id);
  const page = PAGES.find((item) => item.id === id);
  return Boolean(page && auth.has(page.perm));
}

function configuredStartScreen() {
  const cfg = BOOT.adminConfig;
  if (!cfg || typeof cfg !== 'object') return '';
  const start = String(cfg.admin_start_screen || '').trim();
  if (start === 'ventas' && pageAllowed('ventas')) return 'ventas';
  if (start === 'estaciones' && pageAllowed('estaciones')) {
    const raw = String(cfg.admin_start_view || 'cards').trim().toLowerCase();
    const view = ADMIN_START_VIEWS[raw] || 'cards';
    try {
      if (!sessionStorage.getItem('adm.estaciones.view.manual')) sessionStorage.setItem('adm.estaciones.view', view);
    } catch { /* privado */ }
    return 'estaciones';
  }
  return '';
}
const SESSION_KEY = 'adm_user';
// La sesión del administrador se conserva al cerrar y volver a abrir el panel
// desde la bandeja. No es una sesión eterna: se descarta después de 12 horas.
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/* ─────────────────────────────────────────── estado ── */

const auth = {
  user: null,
  permissions: new Set(),
  get isMaster() { return Boolean(this.user && this.user.is_master); },
  has(section) {
    if (!section) return true;
    if (this.isMaster) return true;
    return this.permissions.has(section);
  },
  setUser(user) {
    this.user = user || null;
    this.permissions = new Set((user && user.permissions) || []);
    try { api.setUser(user ? user.id : null); } catch { /* api sin setUser */ }
    try {
      if (user && user.id) localStorage.setItem('adm_user_id', String(user.id));
      else localStorage.removeItem('adm_user_id');
    } catch { /* privado */ }
    if (user) {
      try {
        localStorage.setItem(SESSION_KEY, JSON.stringify({ user, at: Date.now() }));
      } catch { /* privado */ }
    } else {
      try { localStorage.removeItem(SESSION_KEY); } catch { /* privado */ }
    }
    renderUserBox();
  },
  async login(username, password) {
    const user = await api.post('/users/login', { username, password });
    this.setUser(user);
    // showShell() vuelve a construir el menú con el usuario ya autenticado.
    // Antes sólo se llamaba buildSidebar(); si la shell se había pintado antes
    // del login (o el boot aún estaba en curso), el menú quedaba vacío hasta
    // reabrir el administrador.
    try { showShell(); } catch (e) { console.error('[auth]', e); }
    // Turno: al entrar, si no hay caja abierta se pide el efectivo inicial.
    setTimeout(() => {
      import('./shift_open.js')
        .then((mod) => mod.maybeOpenShift(ctx))
        .catch((err) => console.error('[shift] no se pudo abrir el turno', err));
    }, 600);
    return user;
  },
  logout() {
    this.setUser(null);
    try { sessionStorage.removeItem('adm_screen'); } catch { /* privado */ }
    try { localStorage.removeItem('adm_screen'); } catch { /* privado */ }
    const overlays = document.getElementById('overlay-host');
    if (overlays) overlays.innerHTML = '';
    // La pantalla de login vive dentro de #adm-shell: hay que mostrarla antes
    // de montarla. Ocultar la shell dejaba el login cargado pero invisible y
    // el administrador parecía trabado.
    showShell();
    void mountScreen('login');
  },
};

function restoreSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const user = parsed && parsed.user ? parsed.user : parsed;
    const savedAt = Number(parsed && parsed.at || 0);
    if (savedAt > 0 && Date.now() - savedAt > SESSION_TTL_MS) {
      localStorage.removeItem(SESSION_KEY);
      return null;
    }
    return user && user.username ? user : null;
  } catch {
    try { localStorage.removeItem(SESSION_KEY); } catch { /* privado */ }
    return null;
  }
}

/* ──────────────────────────────── utilidades de UI ── */

function toast(msg, kind = 'info', ttl = 4200) {
  const host = document.getElementById('toast-host');
  if (!host) return;
  const el = document.createElement('div');
  el.className = `toast toast--${kind}`;
  el.textContent = String(msg);
  host.appendChild(el);
  setTimeout(() => { el.classList.add('dying'); setTimeout(() => el.remove(), 200); }, ttl);
}

function confirmDialog({ title = '¿Confirmar?', text = '', ok = 'Aceptar', cancel = 'Cancelar' } = {}) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'overlay';
    wrap.innerHTML = `
      <div class="dialog" role="dialog" aria-modal="true">
        <div class="dialog__head"><div class="dialog__title"></div></div>
        <div class="dialog__body"><p class="dim"></p></div>
        <div class="dialog__foot">
          <button type="button" class="btn" data-act="cancel"></button>
          <button type="button" class="btn btn--primary" data-act="ok"></button>
        </div>
      </div>`;
    wrap.querySelector('.dialog__title').textContent = title;
    wrap.querySelector('.dialog__body p').textContent = text;
    wrap.querySelector('[data-act="cancel"]').textContent = cancel;
    wrap.querySelector('[data-act="ok"]').textContent = ok;
    document.getElementById('overlay-host').appendChild(wrap);

    const done = (v) => {
      wrap.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(v);
    };
    const onKey = (ev) => {
      if (ev.key === 'Escape') { ev.preventDefault(); done(false); }
      if (ev.key === 'Enter') { ev.preventDefault(); done(true); }
    };
    wrap.querySelector('[data-act="ok"]').addEventListener('click', () => done(true));
    wrap.querySelector('[data-act="cancel"]').addEventListener('click', () => done(false));
    document.addEventListener('keydown', onKey, true);
    wrap.querySelector('[data-act="ok"]').focus();
  });
}

/**
 * Pide un texto con el mismo look del admin. Enter acepta, Esc cancela.
 */
function promptText({ title = 'Ingresar texto', label = '', value = '', placeholder = '', ok = 'Aceptar', cancel = 'Cancelar' } = {}) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'overlay';
    const dialog = document.createElement('div');
    dialog.className = 'dialog';
    dialog.style.width = 'min(480px, calc(100vw - 32px))';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');

    const head = document.createElement('div');
    head.className = 'dialog__head';
    const heading = document.createElement('div');
    heading.className = 'dialog__title';
    heading.textContent = title;
    head.appendChild(heading);

    const body = document.createElement('div');
    body.className = 'dialog__body';
    const field = document.createElement('label');
    field.className = 'field';
    const caption = document.createElement('span');
    caption.textContent = label || 'Nombre';
    const input = document.createElement('input');
    input.className = 'input';
    input.type = 'text';
    input.maxLength = 120;
    input.value = value || '';
    input.placeholder = placeholder || '';
    field.append(caption, input);
    body.appendChild(field);

    const foot = document.createElement('div');
    foot.className = 'dialog__foot';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn';
    cancelBtn.textContent = cancel;
    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'btn btn--primary';
    okBtn.textContent = ok;
    foot.append(cancelBtn, okBtn);
    dialog.append(head, body, foot);
    wrap.appendChild(dialog);
    document.getElementById('overlay-host').appendChild(wrap);

    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      wrap.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(result);
    };
    const accept = () => finish(input.value.trim());
    const onKey = (ev) => {
      if (ev.key === 'Escape') { ev.preventDefault(); finish(null); }
      else if (ev.key === 'Enter') { ev.preventDefault(); accept(); }
    };
    cancelBtn.addEventListener('click', () => finish(null));
    okBtn.addEventListener('click', accept);
    input.addEventListener('keydown', onKey);
    document.addEventListener('keydown', onKey, true);
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}

/**
 * Modal reutilizable.
 * build(body, close) pinta el contenido; actions son botones del pie.
 */
function modal({ title = '', subtitle = '', width = '', build, actions = [], onClose } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'overlay';
  const dialog = document.createElement('div');
  dialog.className = 'dialog';
  if (width) dialog.style.width = width;

  const head = document.createElement('div');
  head.className = 'dialog__head';
  const t = document.createElement('div');
  t.className = 'dialog__title';
  t.textContent = title;
  head.appendChild(t);
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'btn btn--ghost btn--sm';
  closeBtn.style.marginLeft = 'auto';
  closeBtn.textContent = '✕';
  closeBtn.setAttribute('aria-label', 'Cerrar');
  head.appendChild(closeBtn);

  const body = document.createElement('div');
  body.className = 'dialog__body scroll';
  if (subtitle) {
    const s = document.createElement('p');
    s.className = 'adm-hint';
    s.textContent = subtitle;
    body.appendChild(s);
  }
  const foot = document.createElement('div');
  foot.className = 'dialog__foot';

  dialog.append(head, body, foot);
  wrap.appendChild(dialog);
  document.getElementById('overlay-host').appendChild(wrap);

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    wrap.remove();
    document.removeEventListener('keydown', onKey, true);
    if (typeof close.cleanup === 'function') close.cleanup();
    if (typeof onClose === 'function') {
      try { onClose(); } catch (err) { console.error('[modal] onClose', err); }
    }
  };
  const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); close(); } };
  document.addEventListener('keydown', onKey, true);
  closeBtn.addEventListener('click', close);
  // El fondo NO cierra el diálogo: solo se cierra con sus botones (o Esc).
  // Así un clic fuera no descarta formularios a medio completar.

  for (const a of actions) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn ${a.kind === 'primary' ? 'btn--primary' : a.kind === 'danger' ? 'btn--danger' : ''}`.trim();
    b.textContent = a.label;
    b.addEventListener('click', async () => {
      b.disabled = true;
      try { await a.onClick(close); } catch (err) { toast(err.message || 'Error', 'err'); }
      finally { if (document.body.contains(b)) b.disabled = false; }
    });
    foot.appendChild(b);
  }

  try { build(body, close); } catch (err) { console.error('[modal]', err); }

  const first = body.querySelector('input, select, textarea, button');
  if (first) setTimeout(() => first.focus(), 30);
  return { close, body, foot };
}

/* ───────────────────────────────────── formato ── */

let CURRENCY = 'MXN';
const fmt = {
  setCurrency(code) {
    if (code && /^[A-Z]{3}$/.test(String(code))) CURRENCY = String(code);
  },
  money(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return '—';
    try {
      return new Intl.NumberFormat('es-MX', { style: 'currency', currency: CURRENCY }).format(v);
    } catch {
      return `$${v.toFixed(2)}`;
    }
  },
  int(n) {
    const v = Number(n);
    return Number.isFinite(v) ? new Intl.NumberFormat('es-MX').format(v) : '—';
  },
  date(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('es-MX');
  },
  time(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—'
      : d.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
  },
  datetime(iso) {
    if (!iso) return '—';
    return `${fmt.date(iso)} ${fmt.time(iso)}`;
  },
  duration(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const p = (x) => String(x).padStart(2, '0');
    return h > 0 ? `${p(h)}:${p(m)}:${p(r)}` : `${p(m)}:${p(r)}`;
  },
};

/* ─────────────────────────────────────── store ── */

const store = {
  stations: [],
  clients: [],
  _subs: new Map(),
  _inflight: { stations: null, clients: null },
  _lastAt: { stations: 0, clients: 0 },

  on(event, fn) {
    if (!this._subs.has(event)) this._subs.set(event, new Set());
    this._subs.get(event).add(fn);
    return () => this._subs.get(event).delete(fn);
  },
  emit(event, payload) {
    const set = this._subs.get(event);
    if (set) for (const fn of set) { try { fn(payload); } catch (e) { console.error('[store]', e); } }
  },
  get() { return { stations: this.stations, clients: this.clients }; },

  async refreshStations(force = false) {
    const now = Date.now();
    if (!force && this._inflight.stations) return this._inflight.stations;
    if (!force && now - this._lastAt.stations < 800) return this.stations;
    this._inflight.stations = (async () => {
      try {
        const data = await api.get('/stations/');
        this.stations = Array.isArray(data) ? data : [];
        this._lastAt.stations = Date.now();
        this.emit('stations', this.stations);
        return this.stations;
      } catch (err) {
        this.emit('stations:error', err);
        throw err;
      } finally {
        this._inflight.stations = null;
      }
    })();
    return this._inflight.stations;
  },

  async refreshClients(force = false) {
    const now = Date.now();
    if (!force && this._inflight.clients) return this._inflight.clients;
    if (!force && now - this._lastAt.clients < 800 && this.clients.length) return this.clients;
    this._inflight.clients = (async () => {
      try {
        const data = await api.get('/clients/', { active_only: false });
        this.clients = Array.isArray(data) ? data : [];
        this._lastAt.clients = Date.now();
        this.emit('clients', this.clients);
        return this.clients;
      } catch (err) {
        this.emit('clients:error', err);
        throw err;
      } finally {
        this._inflight.clients = null;
      }
    })();
    return this._inflight.clients;
  },
};

/* ────────────────────────────────────── router ── */

const mountedCss = new Set();
let screenToken = 0;
let currentCleanup = null;
let currentScreen = null;
let forcedScreen = null;   // ?screen=... (solo demo/dev)

function loadCss(id) {
  if (mountedCss.has(id)) return;
  mountedCss.add(id);
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = `css/${id}.css`;
  document.head.appendChild(link);
}

const SIDEBAR_KEY = 'admin_sidebar_collapsed';

function readSidebarCollapsed() {
  try { return localStorage.getItem(SIDEBAR_KEY) === '1'; } catch { return false; }
}

function setSidebarCollapsed(collapsed, persist = true) {
  const shell = document.getElementById('adm-shell');
  if (shell) shell.classList.toggle('is-sidebar-collapsed', Boolean(collapsed));
  const sidebar = document.getElementById('adm-sidebar');
  if (sidebar) sidebar.title = collapsed ? 'Doble clic en un área vacía para desplegar' : 'Doble clic en un área vacía para plegar';
  if (persist) {
    try { localStorage.setItem(SIDEBAR_KEY, collapsed ? '1' : '0'); } catch { /* privado */ }
  }
}

function setupSidebarDblclick() {
  const sidebar = document.getElementById('adm-sidebar');
  if (!sidebar || sidebar.dataset.dblclickBound === '1') return;
  sidebar.dataset.dblclickBound = '1';
  sidebar.addEventListener('dblclick', (ev) => {
    const target = ev.target;
    if (!target || target.closest('button, a, input, select, textarea, .adm-nav__item, .adm-brand, .adm-user, #adm-logout, .adm-version')) return;
    ev.preventDefault();
    ev.stopPropagation();
    const shell = document.getElementById('adm-shell');
    setSidebarCollapsed(!(shell && shell.classList.contains('is-sidebar-collapsed')));
  });
  const initial = window.innerWidth <= 760 ? true : readSidebarCollapsed();
  setSidebarCollapsed(initial, false);
}

function applyUiLanguage(code) {
  try {
    if (!window.RG_I18N) return;
    RG_I18N.set(code || RG_I18N.stored() || 'es');
  } catch (_e) { /* sin idioma */ }
}

async function mountScreen(id, params = {}) {
  if (id !== 'login' && auth.user && !pageAllowed(id)) {
    toast('Acceso restringido: tu rol no permite entrar a esa sección.', 'warn');
    const fallback = firstAllowedScreen();
    if (fallback && fallback !== id && fallback !== 'login') return mountScreen(fallback, {});
    return;
  }
  const myToken = ++screenToken;
  const root = document.getElementById('screen-root');
  // Reconstruir el menú en cada pantalla autenticada: si el login ocurrió
  // mientras el boot todavía pintaba la shell, esto garantiza los iconos.
  if (auth.user) {
    try { buildSidebar(); } catch (e) { console.warn('[router] sidebar', e); }
  }
  if (currentCleanup) {
    try { currentCleanup(); } catch (e) { console.error('[cleanup]', e); }
    currentCleanup = null;
  }
  root.innerHTML = '';
  currentScreen = id;
  BOOT.screen = id;
  document.documentElement.dataset.screen = id;
  if (id === 'estaciones') setSidebarCollapsed(true);

  const page = PAGES.find((p) => p.id === id);
  const titleEl = document.getElementById('adm-title');
  const iconEl = document.getElementById('adm-title-icon');
  if (titleEl) titleEl.textContent = page ? page.label : (id === 'login' ? 'Ingresar' : id);
  if (iconEl) iconEl.textContent = page ? page.icon : (id === 'login' ? '🔑' : '▦');

  for (const el of document.querySelectorAll('.adm-nav__item')) {
    if (el.dataset.page === id) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  }
  try { localStorage.setItem('adm_screen', id); } catch { /* privado */ }

  let html = '';
  try {
    const resp = await fetch(`screens/${id}.html`, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`No se pudo cargar screens/${id}.html (${resp.status})`);
    html = await resp.text();
  } catch (err) {
    console.error('[router]', err);
    root.innerHTML = '<div class="adm-empty"><span class="adm-empty__icon">⚠️</span><span>No se pudo cargar la pantalla</span></div>';
    return;
  }
  if (myToken !== screenToken) return;

  root.innerHTML = html;
  loadCss(id);

  let mod;
  try {
    mod = await import(`./${id}.js`);
  } catch (err) {
    console.error('[router] import', err);
    toast(`Error cargando ${id}.js`, 'err');
    return;
  }
  if (myToken !== screenToken) return;

  try {
    const cleanup = await mod.mount(root, ctx, params);
    if (typeof cleanup === 'function') currentCleanup = cleanup;
  } catch (err) {
    console.error('[router] mount', err);
    toast(`Error al iniciar "${id}": ${err.message}`, 'err');
  }
}

/* ───────────────────────────────── contexto ── */

const ctx = {
  api,
  realtime,
  auth,
  store,
  fmt,
  config: null,
  boot: BOOT,
  isDemo() { return Boolean(BOOT.config && BOOT.config.demo); },
  ui: { screen: (id, p) => mountScreen(id, p), toast, confirm: confirmDialog, modal, promptText },
  promptText,
  navigate: (id) => mountScreen(id),
  home: () => pickInitialScreen(),
  loadAdminPreferences,
  updateAdminConfig,
  refreshChrome: () => { buildSidebar(); renderUserBox(); },
  nav: { pages: PAGES },
};

/* ────────────────────────────────── chrome ── */

function reloadPanel() {
  // Cache-buster: la UI se sirve con no-store, pero WebView2 a veces conserva
  // el documento en memoria. Un parámetro extra fuerza a pedirlo de nuevo.
  try {
    const url = new URL(location.href);
    url.searchParams.set('r', String(Date.now()));
    location.replace(url.toString());
  } catch {
    location.reload();
  }
}

function setupReloadShortcuts() {
  const btn = document.getElementById('adm-reload');
  if (btn && btn.dataset.wired !== '1') {
    btn.dataset.wired = '1';
    btn.addEventListener('click', reloadPanel);
  }
  if (window.__reloadWired === '1') return;
  window.__reloadWired = '1';
  window.addEventListener('keydown', (ev) => {
    const key = String(ev.key || '').toLowerCase();
    const reloadKey = ev.key === 'F5'
      || ((ev.ctrlKey || ev.metaKey) && key === 'r')
      || ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && key === 'r');
    if (!reloadKey) return;
    ev.preventDefault();
    reloadPanel();
  }, true);
}

function openMyProfile() {
  import('./profile.js')
    .then((mod) => mod.openProfile(ctx))
    .catch((err) => {
      console.error('[perfil] no se pudo abrir', err);
      toast('No se pudo abrir el perfil.', 'err');
    });
}

function setupProfileEntry() {
  const btn = document.getElementById('adm-profile');
  if (btn && btn.dataset.wired !== '1') {
    btn.dataset.wired = '1';
    btn.addEventListener('click', openMyProfile);
  }
  const userBox = document.getElementById('adm-user');
  if (userBox && userBox.dataset.wired !== '1') {
    userBox.dataset.wired = '1';
    userBox.style.cursor = 'pointer';
    userBox.title = 'Editar mi perfil';
    userBox.addEventListener('click', openMyProfile);
  }
}

function setupMobileNav() {
  const shell = document.getElementById('adm-shell');
  const toggle = document.getElementById('adm-nav-toggle');
  const overlay = document.getElementById('adm-nav-overlay');
  const sidebar = document.getElementById('adm-sidebar');
  if (!shell || !toggle || toggle.dataset.wired === '1') return;
  toggle.dataset.wired = '1';

  const setOpen = (open) => {
    shell.classList.toggle('is-nav-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    if (overlay) overlay.hidden = !open;
  };

  toggle.addEventListener('click', () => setOpen(!shell.classList.contains('is-nav-open')));
  if (overlay) overlay.addEventListener('click', () => setOpen(false));
  if (sidebar) {
    sidebar.addEventListener('click', (ev) => {
      if (ev.target.closest('button, a')) setOpen(false);
    });
  }
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') setOpen(false);
  });
  window.addEventListener('resize', () => {
    if (window.innerWidth > 900) setOpen(false);
  });
}

function hideShell() {
  const shell = document.getElementById('adm-shell');
  if (shell) shell.hidden = true;
}

function showShell() {
  const shell = document.getElementById('adm-shell');
  if (shell) shell.hidden = false;
  buildSidebar();
  renderUserBox();
  setupMobileNav();
  setupProfileEntry();
  setupReloadShortcuts();
}

function buildSidebar() {
  const nav = document.getElementById('adm-nav');
  if (!nav) return;
  nav.innerHTML = '';
  const visible = PAGES.filter((p) => pageAllowed(p.id));
  for (const p of visible) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'adm-nav__item';
    b.dataset.page = p.id;
    const ic = document.createElement('span');
    ic.className = 'adm-nav__icon';
    ic.textContent = p.icon;
    ic.setAttribute('aria-hidden', 'true');
    const lb = document.createElement('span');
    lb.className = 'adm-nav__label';
    lb.textContent = p.label;
    b.append(ic, lb);
    b.addEventListener('click', () => mountScreen(p.id));
    nav.appendChild(b);
  }
}

function renderUserBox() {
  const avatarBox = document.getElementById('adm-user-avatar');
  if (avatarBox) {
    let stored = '';
    try { stored = localStorage.getItem('adm_avatar_url') || ''; } catch { stored = ''; }
    if (stored) {
      const img = document.createElement('img');
      img.alt = '';
      img.src = stored;
      img.onerror = () => { avatarBox.classList.remove('adm-user__avatar--image'); };
      avatarBox.replaceChildren(img);
      avatarBox.classList.add('adm-user__avatar--image');
    }
  }
  const u = auth.user;
  const name = document.getElementById('adm-user-name');
  const role = document.getElementById('adm-user-role');
  const av = document.getElementById('adm-user-avatar');
  if (!name) return;
  if (!u) { name.textContent = '—'; role.textContent = '—'; av.textContent = '?'; return; }
  name.textContent = u.full_name || u.username || 'Usuario';
  role.textContent = u.is_master ? 'Administrador maestro' : (u.role === 'CASHIER' ? 'Cajero' : String(u.role || ''));
  av.textContent = String(u.full_name || u.username || '?').trim().slice(0, 2).toUpperCase();
  renderCashRegisterBox();
}

function renderCashRegisterBox() {
  const box = document.getElementById('adm-cash-register');
  if (!box) return;
  const cfg = { ...(BOOT.adminConfig || {}) };
  const native = BOOT.config || {};
  if (native.cash_register_mode) {
    cfg.cash_register_mode = native.cash_register_mode;
    cfg.cash_register_name = native.cash_register_name;
    cfg.cash_register_sector = native.cash_register_sector;
    if (native.server) cfg.server_url = native.server;
  }
  const mode = String(cfg.cash_register_mode || 'server');
  const name = String(cfg.cash_register_name || '').trim();
  const sector = String(cfg.cash_register_sector || '').trim();
  const server = String(cfg.server_url || cfg.admin_start_server_url || '').trim();
  if (mode === 'cash' || mode === 'client') {
    box.textContent = `Caja: ${name || 'CAJA'}${sector ? ` · ${sector}` : ''} — Servidor: ${server || 'sin configurar'}`;
  } else {
    box.textContent = `Caja: ${name || 'Servidor local'}${sector ? ` · ${sector}` : ''} — Servidor: local`;
  }
}

function startClock() {
  const el = document.getElementById('adm-clock');
  const tick = () => {
    if (el) el.textContent = new Date().toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
  };
  tick();
  const id = setInterval(tick, 1000);
  window.addEventListener('beforeunload', () => clearInterval(id));
}

function setConnection(state, label) {
  const dot = document.getElementById('adm-conn-dot');
  const txt = document.getElementById('adm-conn-text');
  if (dot) {
    dot.className = 'dot';
    if (state === 'ok') dot.classList.add('dot--ok');
    else if (state === 'warn') dot.classList.add('dot--warn');
    else if (state === 'err') dot.classList.add('dot--err');
  }
  if (txt) txt.textContent = label;
}

/* ───────────────────── conexión con el servidor (configurable) ──────────
   El host expone GET/POST /native/server y POST /native/connection/test.
   Si el admin no encuentra el servidor, desde acá se puede fijar la IP. */
async function openServerConfig(prefijo = '') {
  let estado = { server_url: '', online: false };
  try {
    estado = await api.native('/native/server', undefined, 'GET');
  } catch (err) {
    toast('Este host no permite configurar la conexión (versión vieja).', 'err');
    return;
  }
  const actual = String(estado.server_url || '').replace(/^https?:\/\//, '');
  const input = document.createElement('input');
  input.className = 'input';
  input.type = 'text';
  input.placeholder = '192.168.0.93:8060';
  input.value = prefijo || actual;
  input.style.width = '100%';
  const etiqueta = document.createElement('label');
  etiqueta.className = 'field';
  const etiquetaTxt = document.createElement('span');
  etiquetaTxt.textContent = 'Dirección del servidor (IP o nombre, con puerto)';
  etiqueta.append(etiquetaTxt, input);
  const resultado = document.createElement('p');
  resultado.className = 'adm-hint';
  resultado.textContent = estado.online
    ? `Conectado a ${actual || '(auto)'}.`
    : 'Sin conexión con el servidor de facturación.';

  const dialog = modal({
    title: 'Conexión con el servidor',
    subtitle: 'Abrí este panel cuando la app no encuentre el servidor o cambie de red.',
    width: '520px',
    build: (body) => {
      body.append(etiqueta, resultado);
    },
    actions: [
      {
        label: 'Probar',
        onClick: async () => {
          const url = input.value.trim();
          if (!url) { resultado.textContent = 'Escribí una dirección.'; return; }
          resultado.textContent = 'Probando…';
          try {
            const r = await api.native('/native/connection/test', { url }, 'POST');
            estado = { ...estado, online: Boolean(r.ok) };
            resultado.textContent = r.ok
              ? `Responde correctamente (${r.latency_ms} ms).`
              : `No responde${r.error ? `: ${r.error}` : '.'}`;
          } catch (err) {
            resultado.textContent = `No responde: ${err.message || 'error'}`;
          }
        },
      },
      {
        label: 'Guardar y reconectar',
        kind: 'primary',
        onClick: async (close) => {
          const url = input.value.trim();
          if (!url) { resultado.textContent = 'Escribí una dirección.'; return; }
          resultado.textContent = 'Guardando…';
          try {
            const r = await api.native('/native/server', { url }, 'POST');
            if (r.ok && r.online) {
              toast('Servidor configurado. Reconectando…', 'ok');
              close();
              setTimeout(() => location.reload(), 700);
            } else {
              resultado.textContent = r.error || 'Guardado, pero el servidor no responde todavía.';
            }
          } catch (err) {
            resultado.textContent = `No se pudo guardar: ${err.message || 'error'}`;
          }
        },
      },
    ],
  });
  setTimeout(() => input.focus(), 60);
  return dialog;
}
function startConnectivity() {
  const badge = document.getElementById('adm-conn');
  if (badge && !badge.dataset.configurable) {
    badge.dataset.configurable = '1';
    badge.style.cursor = 'pointer';
    badge.title = 'Configurar la conexión con el servidor';
    badge.addEventListener('click', () => { openServerConfig().catch(() => {}); });
  }
  if (ctx.isDemo()) {
    // En demo no hay servidor: no tiene sentido alarmar al usuario.
    setConnection('warn', 'Modo demo local');
    return;
  }
  realtime.onState((s) => {
    if (s === 'open') setConnection('ok', 'Tiempo real');
    else if (s === 'connecting') setConnection('warn', 'Conectando…');
    else setConnection('err', 'Sin tiempo real');
  });
  realtime.on('*', (msg) => {
    if (ctx.isDemo()) return;
    if (msg.type === 'station_inactivity') {
      const data = msg.data || {};
      const name = data.station_name || `PC ${data.station_id || ''}`;
      toast(`${name}: ${data.message || 'sin movimiento'}`, 'warn', 12000);
      clearTimeout(startConnectivity._t);
      startConnectivity._t = setTimeout(() => { store.refreshStations(true).catch(() => {}); }, 250);
      return;
    }
    if (['station_updated', 'station_online', 'station_offline', 'station_locked',
         'station_unlocked', 'session_started', 'session_updated', 'session_ended',
         'session_paused', 'session_resumed'].includes(msg.type)) {
      clearTimeout(startConnectivity._t);
      startConnectivity._t = setTimeout(() => { store.refreshStations(true).catch(() => {}); }, 250);
    }
  });
  // ── Aviso: otro servidor Ranch-Geek en la red ────────────────────────────
  let dupBanner = null;
  const hideDupBanner = () => {
    if (dupBanner) { dupBanner.remove(); dupBanner = null; }
  };
  const showDupBanner = (others) => {
    if (!others || !others.length) { hideDupBanner(); return; }
    const urls = others.map((item) => item.url).join(', ');
    if (dupBanner) {
      const body = dupBanner.querySelector('[data-dup-text]');
      if (body) body.textContent = `Hay ${others.length} servidor(es) Ranch-Geek más en la red: ${urls}. Las PCs pueden conectarse a ellos y dejar de aparecer acá.`;
      return;
    }
    dupBanner = document.createElement('div');
    dupBanner.id = 'rg-server-duplicate-banner';
    dupBanner.style.cssText = 'position:fixed;left:50%;top:10px;transform:translateX(-50%);z-index:2147483000;'
      + 'max-width:min(760px,94vw);display:flex;gap:10px;align-items:flex-start;'
      + 'background:#3b1d0b;border:1px solid #b45309;color:#ffe4c4;border-radius:12px;'
      + 'padding:12px 14px;font:13px/1.45 "Segoe UI",Arial,sans-serif;box-shadow:0 12px 30px rgba(0,0,0,.45)';
    const text = document.createElement('div');
    text.setAttribute('data-dup-text', '1');
    text.textContent = `Hay ${others.length} servidor(es) Ranch-Geek más en la red: ${urls}. Las PCs pueden conectarse a ellos y dejar de aparecer acá.`;
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'Entendido';
    close.style.cssText = 'all:unset;cursor:pointer;padding:4px 10px;border-radius:8px;background:#b45309;color:#fff;font-weight:600;white-space:nowrap';
    close.addEventListener('click', hideDupBanner);
    dupBanner.append(text, close);
    document.body.appendChild(dupBanner);
  };
  const checkDuplicateServers = async () => {
    try {
      const info = await api.get('/diagnostics/servers', undefined, { timeoutMs: 4000 });
      showDupBanner((info && info.others) || []);
    } catch (err) { /* servidor viejo: sin diagnóstico */ }
  };
  checkDuplicateServers();
  const dupTimer = setInterval(checkDuplicateServers, 60000);
  window.addEventListener('beforeunload', () => clearInterval(dupTimer));

  // vigilar el servidor cada 20 s
  const check = async () => {
    try {
      await api.get('/health', undefined, { timeoutMs: 3500 });
      if (realtime.connected) setConnection('ok', 'Tiempo real');
      else setConnection('warn', 'Servidor OK · sin tiempo real');
    } catch {
      setConnection('err', 'Servidor no disponible');
    }
  };
  check();
  const id = setInterval(check, 20000);
  window.addEventListener('beforeunload', () => clearInterval(id));
}

/* ───────────────────────────────── arranque ── */

function readToken() {
  const url = new URL(location.href);
  const t = url.searchParams.get('t');
  forcedScreen = url.searchParams.get('screen');
  if (t) {
    try { sessionStorage.setItem('host_token', t); } catch { /* privado */ }
    url.searchParams.delete('t');
    history.replaceState(null, '', url.pathname + (url.search ? url.search : ''));
    return t;
  }
  try { return sessionStorage.getItem('host_token') || ''; } catch { return ''; }
}

/** Página inicial: ?screen= en demo/dev, si no la última visitada permitida. */
function pickInitialScreen() {
  const isKioskLocked = BOOT.config && BOOT.config.app_mode === 'prod';
  if (!isKioskLocked && forcedScreen && (forcedScreen === 'login' || PAGES.some((p) => p.id === forcedScreen))) {
    return forcedScreen;
  }
  const configured = configuredStartScreen();
  if (configured) return configured;
  return firstAllowedScreen();
}

function firstAllowedScreen() {
  try {
    const last = localStorage.getItem('adm_screen');
    if (last && last !== 'login') {
      const page = PAGES.find((p) => p.id === last);
      if (page && pageAllowed(page.id)) return last;
    }
  } catch { /* privado */ }
  const configured = configuredStartScreen();
  if (configured) return configured;
  const page = PAGES.find((p) => pageAllowed(p.id));
  return page ? page.id : 'login';
}

function applyAdminTheme(preset, accent, accent2, background) {
  const root = document.documentElement;
  const valid = ['classic', 'anox', 'cyberpunk', 'midnight', 'volcanic', 'aurora', 'royal', 'arctic', 'sakura', 'toxic'];
  const selected = valid.includes(String(preset || '').toLowerCase()) ? String(preset).toLowerCase() : '';
  if (selected) root.dataset.adminTheme = selected;
  else delete root.dataset.adminTheme;
  const accentValue = /^#[0-9a-f]{6}$/i.test(String(accent || '').trim()) ? String(accent).trim() : '';
  const secondaryValue = /^#[0-9a-f]{6}$/i.test(String(accent2 || '').trim()) ? String(accent2).trim() : '';
  const bgValue = /^#[0-9a-f]{6}$/i.test(String(background || '').trim()) ? String(background).trim() : '';
  if (bgValue) {
    const rgb = bgValue.replace('#', '');
    const r = parseInt(rgb.slice(0, 2), 16);
    const g = parseInt(rgb.slice(2, 4), 16);
    const b = parseInt(rgb.slice(4, 6), 16);
    const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    const lightBg = luminance > 0.55;
    const lift = lightBg ? '#000000' : '#ffffff';
    root.style.setProperty('--bg', bgValue);
    root.style.setProperty('--bg-elev', `color-mix(in srgb, ${bgValue} 90%, ${lift} 10%)`);
    root.style.setProperty('--bg-card', `color-mix(in srgb, ${bgValue} 84%, ${lift} 16%)`);
    root.style.setProperty('--bg-input', `color-mix(in srgb, ${bgValue} 78%, ${lift} 22%)`);
    root.style.setProperty('--bg-hover', `color-mix(in srgb, ${bgValue} 70%, ${lift} 30%)`);
    root.style.setProperty('--fg', lightBg ? '#111827' : '#eef2f9');
    root.style.setProperty('--fg-dim', lightBg ? '#374151' : '#b6c0d2');
    root.style.setProperty('--fg-muted', lightBg ? '#6b7280' : '#7d879b');
    root.style.setProperty('--border', lightBg ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.09)');
    root.style.setProperty('--border-strong', lightBg ? 'rgba(15, 23, 42, 0.24)' : 'rgba(255, 255, 255, 0.2)');
  }
  if (accentValue) {
    const rgb = accentValue.replace('#', '');
    const r = parseInt(rgb.slice(0, 2), 16);
    const g = parseInt(rgb.slice(2, 4), 16);
    const b = parseInt(rgb.slice(4, 6), 16);
    const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    root.style.setProperty('--accent', accentValue);
    root.style.setProperty('--accent-fg', luminance > 0.62 ? '#111827' : '#ffffff');
    root.style.setProperty('--accent-weak', `rgba(${r}, ${g}, ${b}, 0.15)`);
    root.style.setProperty('--accent-weak-2', `rgba(${r}, ${g}, ${b}, 0.3)`);
  }
  if (secondaryValue) root.style.setProperty('--accent-2', secondaryValue);
}

function applyBranding(cfg) {
  if (!cfg || typeof cfg !== 'object') return;
  const name = String(cfg.business_name || cfg.client_brand_name || cfg.shop_name || '').trim();
  if (!name) return;
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase();

  // Pantalla de ingreso
  const login = document.getElementById('screen-login');
  if (login) {
    const title = login.querySelector('.adm-login__brand h1');
    const mark = login.querySelector('.adm-login__mark');
    if (title) title.textContent = name;
    if (mark && initials) mark.textContent = initials;
    const hint = login.querySelector('.adm-login__brand .adm-hint');
    if (hint && cfg.branch_name) hint.textContent = `Panel de administración · ${cfg.branch_name}`;
  }

  // Barra lateral (marca y monograma)
  const sideMark = document.querySelector('.adm-sidebar .adm-brand__mark');
  const sideName = document.querySelector('.adm-sidebar .adm-brand__text strong');
  if (sideMark && initials) sideMark.textContent = initials;
  if (sideName) sideName.textContent = name;

  // Título de la ventana/documento
  document.title = `${name} · Administración`;
}

async function loadAdminPreferences() {
  let cfg = null;
  for (let attempt = 0; attempt < 2 && !cfg; attempt += 1) {
    if (attempt) await bootSleep(350);
    try {
      cfg = await api.get('/config/', undefined, { timeoutMs: 3500 });
    } catch { cfg = null; }
  }
  if (cfg && typeof cfg === 'object') {
    BOOT.adminConfig = cfg;
    applyAdminTheme(cfg.admin_theme_preset || '', cfg.admin_theme_accent || '', cfg.admin_theme_secondary || '', cfg.admin_theme_bg || '');
    applyBranding(cfg);
  } else {
    applyAdminTheme('', '', '', '');
  }
  renderCashRegisterBox();
  return BOOT.adminConfig;
}
const loadAdminTheme = loadAdminPreferences;

function updateAdminConfig(items) {
  BOOT.adminConfig = { ...(BOOT.adminConfig || {}), ...(items || {}) };
  applyBranding(BOOT.adminConfig);
  renderCashRegisterBox();
}

const bootSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function applyBootConfig(cfg) {
  BOOT.config = cfg && typeof cfg === 'object' ? cfg : { server: '', version: '?', app_mode: 'prod', demo: false, host: '' };
  ctx.config = BOOT.config;
  document.documentElement.dataset.mode = BOOT.config.app_mode || 'prod';
  const ver = document.getElementById('adm-version');
  if (ver) ver.textContent = `v${BOOT.config.version || ''}`.trim();
  const badge = document.getElementById('adm-mode-badge');
  if (badge) {
    if (BOOT.config.demo) {
      badge.textContent = 'MODO DEMO · datos de ejemplo';
      badge.className = 'badge badge--warn';
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
  }
}

async function fetchBootConfig() {
  const delays = [0, 450, 1000];
  let lastError = null;
  for (let attempt = 0; attempt < delays.length; attempt += 1) {
    if (delays[attempt]) await bootSleep(delays[attempt]);
    try {
      if (attempt > 0) setConnection('warn', `Reintentando… (${attempt + 1}/${delays.length})`);
      const cfg = await api.native('/native/config', undefined, 'GET', { timeoutMs: 2500 });
      if (cfg && typeof cfg === 'object') return cfg;
      lastError = new Error('Respuesta de configuración vacía');
    } catch (err) {
      lastError = err;
      setConnection('warn', attempt === 0 ? 'Servidor iniciando…' : `Reintentando… (${attempt + 1}/${delays.length})`);
    }
  }
  throw lastError || new Error('No se pudo cargar la configuración del host');
}

let bootConfigRunning = false;
async function bootConfigLoop() {
  if (bootConfigRunning) return;
  bootConfigRunning = true;
  console.time('boot.config');
  try {
    const cfg = await fetchBootConfig();
    applyBootConfig(cfg);
    startConnectivity();
    const authUser = auth.user;
    await loadAdminPreferences();
    if (!authUser && ctx.isDemo()) {
      if (bootFirstMount) await bootFirstMount.catch(() => {});
      try {
        await auth.login('admin', 'demo');
        toast('Modo demo: sesión iniciada como administrador', 'info');
        await mountScreen(pickInitialScreen(), initialParamsForBoot);
      } catch { /* login sigue disponible */ }
    }
    console.timeEnd('boot.config');
  } catch (err) {
    console.timeEnd('boot.config');
    setConnection('warn', 'Servidor iniciando…');
    // La UI ya está usable (login); seguimos reintentando en segundo plano.
    setTimeout(() => { bootConfigRunning = false; void bootConfigLoop(); }, 6000);
    return;
  }
  bootConfigRunning = false;
}

let initialParamsForBoot = {};
let bootFirstMount = null;

async function boot() {
  try { applyUiLanguage(RG_I18N.stored() || 'es'); } catch (_e) { /* sin idioma */ }
  console.time('boot');
  console.time('boot.shell');
  const bootEl = document.getElementById('boot');
  const bootMsg = document.getElementById('boot-msg');
  if (bootMsg) bootMsg.textContent = 'Preparando el administrador…';
  const token = readToken();
  api.init(token);
  applyBootConfig({ server: '', version: '?', app_mode: 'prod', demo: false, host: '' });

  startClock();
  realtime.start(token);
  showShell();
  setupSidebarDblclick();

  try {
    const sp = new URL(location.href).searchParams;
    const sid = sp.get('station_id');
    if (sid) initialParamsForBoot.station_id = Number(sid);
    const tab = sp.get('tab');
    if (tab) initialParamsForBoot.tab = tab;
  } catch { initialParamsForBoot = {}; }

  let initialMount;
  console.time('boot.login-visible');
  const savedUser = restoreSession();
  if (savedUser) {
    auth.setUser(savedUser);
    initialMount = mountScreen(pickInitialScreen(), initialParamsForBoot);
  } else {
    initialMount = mountScreen('login');
  }
  bootFirstMount = initialMount;
  // El splash nunca debe tapar la UI mientras una llamada está pendiente.
  setTimeout(() => {
    if (bootEl && bootEl.isConnected) {
      bootEl.classList.add('done');
      setTimeout(() => bootEl.remove(), 350);
    }
    console.timeEnd('boot.login-visible');
  }, 90);
  console.timeEnd('boot.shell');

  void initialMount.catch(() => {});
  console.timeEnd('boot');
  void bootConfigLoop();
  void initialMount;
}

document.getElementById('adm-logout').addEventListener('click', async () => {
  if (!auth.user) { auth.logout(); return; }
  const behavior = (ctx.config && ctx.config.admin_behavior) || {};
  if (behavior.logout_action === 'close') {
    auth.logout();
    return;
  }
  const closed = await requestCashClose('logout');
  if (closed) auth.logout();
});

let cashCloseBusy = false;
async function requestCashClose(reason) {
  if (!auth.user) return true;
  if (cashCloseBusy) return false;
  cashCloseBusy = true;
  try {
    return await openCashClose(ctx, { reason });
  } finally {
    cashCloseBusy = false;
  }
}

let adminClosePending = false;
window.__ADMIN_REQUEST_CLOSE__ = async () => {
  if (adminClosePending) return;
  adminClosePending = true;
  try {
    const ok = await requestCashClose('close');
    if (!ok) return;
    const bridge = window.pywebview && window.pywebview.api;
    if (bridge && typeof bridge.close_window === 'function') {
      await bridge.close_window();
    } else {
      window.close();
    }
  } finally {
    adminClosePending = false;
  }
};

window.addEventListener('unhandledrejection', (ev) => {
  const r = ev.reason;
  if (r instanceof ApiError && r.isOffline) return;
  console.error('[unhandledrejection]', r);
});
window.__ADMIN__ = { ctx, store, mountScreen };

boot();
