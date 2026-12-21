// games.js — pantalla/menú de JUEGOS del cliente (overlay, prefijo gm-).
//
// Contrato (host-nativo lo implementa en paralelo):
//   GET  /native/games/catalog → {ok, source, games:[...], menu:{...}, exe_root}
//   POST /native/games/launch  {id} → {ok, game, pid, launched_at} | {ok:false,error}
//   POST /native/games/stop    {id} → {ok}
//   GET  /native/games/running → {ok, running:[{id,pid,title,started_at}]}
//
// Si el host no expone el módulo (404/405) o el catálogo viene vacío, se degrada
// al lanzador anterior: lee `tools_json` / `games_json` / `launch_targets_json`
// de la config y usa POST /native/launch (tools.js queda intacto como respaldo).
//
// Datos del cliente: `opts.getSnapshot()` (cliente/saldo/puntos) y
// `opts.live()` (tiempo/costo calculados en local por el panel, sin red).
// Polling: /native/games/running solo cada 15 s (y una confirmación tras lanzar).
// Todo texto dinámico con textContent; sin innerHTML.

/* ─────────────────────────────────────────────────────────── constantes ── */

const RUNNING_POLL_MS = 15_000;
const CONFIRM_LAUNCH_MS = 1_500;
const SEARCH_DEBOUNCE_MS = 120;
const HISTORY_MAX = 40;

const FALLBACK_APPS = [
  { name: 'Steam', target: 'steam', icon: '🎮' },
  { name: 'Discord', target: 'discord', icon: '💬' },
  { name: 'Navegador', target: 'browser', icon: '🌐' },
  { name: 'Calculadora', target: 'calculator', icon: '🧮' },
];

const THEME_CLASSES = { default: 'gm-theme--default', midnight: 'gm-theme--midnight', neon: 'gm-theme--neon', retro: 'gm-theme--retro', minimal: 'gm-theme--minimal' };
const TICKER_CLASSES = { slow: 'gm-ticker--slow', normal: 'gm-ticker--normal', fast: 'gm-ticker--fast' };
const RATE_LABELS = { hour_standard: 'Estándar', hour_gaming: 'Gaming', hour_vip: 'VIP', hour_vr: 'VR' };
const COLUMNS_CLAMP = [2, 6];

/* ─────────────────────────────────────────────────────────── utilidades ── */

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function toNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toStr(value) {
  return value === undefined || value === null ? '' : String(value);
}

function firstOf(obj, keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const key of keys) {
    const value = obj[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

function parseArray(raw) {
  if (Array.isArray(raw)) return raw;
  const text = toStr(raw).trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function unwrap(response, key) {
  if (key && response && typeof response === 'object' &&
    response[key] && typeof response[key] === 'object') {
    return response[key];
  }
  return response;
}

function clampInt(value, min, max) {
  const n = Math.floor(toNum(value, min));
  return Math.min(max, Math.max(min, n));
}

function pad2(n) {
  return String(Math.max(0, Math.floor(Number(n) || 0))).padStart(2, '0');
}

function fmtClock(totalSeconds) {
  const total = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  return `${pad2(Math.floor(total / 3600))}:${pad2(Math.floor((total % 3600) / 60))}:${pad2(total % 60)}`;
}

function makeMoneyFormatter(config) {
  const nf = new Intl.NumberFormat('es-MX', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const symbol = toStr(config && config.currency_symbol).trim() || '$';
  return (n) => `${symbol}${nf.format(Math.round((Number(n) || 0) * 100) / 100)}`;
}

const clockFmt = new Intl.DateTimeFormat('es-MX', { hour: '2-digit', minute: '2-digit' });
const timeOnlyFmt = new Intl.DateTimeFormat('es-MX', { hour: '2-digit', minute: '2-digit' });
const intFmt = new Intl.NumberFormat('es-MX');

function formatTime(raw) {
  const text = toStr(raw).trim();
  if (!text) return '';
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return text;
  try { return timeOnlyFmt.format(new Date(ms)); } catch { return text; }
}

function isMissingModule(err) {
  const status = err && err.status;
  // 404/405 = ruta inexistente; 501 = host sin lanzador (respuesta real del host).
  return status === 404 || status === 405 || status === 501;
}

function isHostDown(err) {
  const status = err && err.status;
  return !status || status === 502 || status === 503;
}

function errorDetail(err) {
  return toStr(err && (err.detail || err.message)).trim();
}

/**
 * URL de portada utilizable por el WebView.
 * - data:/blob: y mismo origen: tal cual.
 * - URL absoluta a otro origen con ruta proxy del host (/media, /static…): se
 *   deja el pathname (mismo origen ⇒ lo sirve el host y la CSP lo permite).
 * - Ruta local de Windows (C:\…): '' ⇒ se muestra la inicial del título.
 */
function assetUrl(raw) {
  const url = toStr(raw).trim();
  if (!url) return '';
  if (/^[a-z]:[\\/]/i.test(url) || /^\\\\/.test(url)) return '';
  if (/^(data:|blob:)/i.test(url)) return url;
  if (/^https?:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      if (parsed.origin === location.origin) return url;
      const proxied = parsed.pathname + parsed.search;
      if (/^\/(media|static|avatars|assets|uploads)\//i.test(proxied)) return proxied;
      return '';
    } catch {
      return '';
    }
  }
  return url;
}

/* ─────────────────────────────────────────────────────────── estado ── */

let overlayEl = null;
let keyHandler = null;
let ctxRef = null;
let snap = {};
let getSnapshot = null;
let liveFn = null;
let menu = {};
let games = [];
let catalogLoaded = false;
let moduleAvailable = true;
let running = new Map();      // String(id) → {id, pid, title, started_at}
let selectedId = null;
let searchText = '';
let activeCategory = 'todos'; // todos | fav | dia | trend | <categoría>
let busyIds = new Set();
let fallbackApps = [];
let tickerText = '';
let appliedThemeClass = '';
let disposed = true;
let money = makeMoneyFormatter({});
let cfgBackend = {};

const refs = {};
const cards = new Map();      // String(id) → {el, badge, fav}
let listeners = [];
let clockTimer = 0;
let runningTimer = 0;
let searchTimer = 0;
let confirmTimer = 0;

/* ─────────────────────────────────────────────────────────── helpers DOM ── */

function setText(elem, value) {
  if (elem) elem.textContent = value === undefined || value === null ? '' : String(value);
}

function toggle(elem, visible) {
  if (!elem) return;
  elem.hidden = !visible;
  elem.classList.toggle('hidden', !visible);
}

function on(elem, type, fn, options) {
  if (!elem) return;
  elem.addEventListener(type, fn, options);
  listeners.push(() => elem.removeEventListener(type, fn, options));
}

function apiNative(path, body, method) {
  return ctxRef.api.native(path, body, method || 'POST');
}

/* ───────────────────────────────────────────────────── normalización ── */

function normalizeGames(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const title = toStr(firstOf(raw, ['title', 'name'])).trim();
    if (!title) continue;
    const id = firstOf(raw, ['id', 'game_id', 'key']);
    if (id === undefined || id === null) continue;
    let categories = firstOf(raw, ['categories']);
    if (typeof categories === 'string') {
      try {
        const parsed = JSON.parse(categories);
        categories = Array.isArray(parsed) ? parsed : categories.split(',');
      } catch {
        categories = categories.split(',');
      }
    }
    if (!Array.isArray(categories)) categories = [];
    const genre = toStr(firstOf(raw, ['genre', 'genero'])).trim();
    if (genre && !categories.includes(genre)) categories.unshift(genre);

    out.push({
      id: String(id),
      title,
      exePath: toStr(firstOf(raw, ['exePath', 'exe_path', 'path'])).trim(),
      args: toStr(firstOf(raw, ['arguments', 'args'])).trim(),
      workingDir: toStr(firstOf(raw, ['workingDir', 'working_dir'])).trim(),
      runAsAdmin: Boolean(firstOf(raw, ['runAsAdmin', 'run_as_admin'])),
      isWebUrl: Boolean(firstOf(raw, ['isWebUrl', 'is_web_url'])) || Boolean(firstOf(raw, ['webUrl', 'web_url'])),
      webUrl: toStr(firstOf(raw, ['webUrl', 'web_url'])).trim(),
      categories: categories.map((c) => toStr(c).trim()).filter(Boolean),
      genre: genre || categories.map((c) => toStr(c).trim()).filter(Boolean)[0] || '',
      developer: toStr(firstOf(raw, ['developer', 'dev'])).trim(),
      publisher: toStr(firstOf(raw, ['publisher'])).trim(),
      releaseDate: toStr(firstOf(raw, ['releaseDate', 'release_date'])).trim(),
      description: toStr(firstOf(raw, ['description', 'desc'])).trim(),
      iconUrl: toStr(firstOf(raw, ['iconUrl', 'icon_url'])).trim(),
      posterUrl: toStr(firstOf(raw, ['posterUrl', 'poster_url', 'coverUrl', 'cover_url'])).trim(),
      bannerUrl: toStr(firstOf(raw, ['bannerUrl', 'banner_url'])).trim(),
      displayOrder: toNum(firstOf(raw, ['displayOrder', 'display_order', 'order']), 999),
      isFavorite: Boolean(firstOf(raw, ['isFavorite', 'is_favorite', 'favorite'])),
      isGameOfDay: Boolean(firstOf(raw, ['isGameOfDay', 'is_game_of_day'])),
      isTrending: Boolean(firstOf(raw, ['isTrending', 'is_trending', 'trending'])),
      enabled: firstOf(raw, ['enabled']) !== false,
      // Campos extra que agrega el host al servir el catálogo:
      available: firstOf(raw, ['available']) !== false,
      resolveError: toStr(firstOf(raw, ['resolve_error', 'resolveError'])).trim(),
      launchKind: toStr(firstOf(raw, ['launch_kind', 'launchKind'])).trim(),
    });
  }
  out.sort((a, b) => {
    if (a.displayOrder !== b.displayOrder) return a.displayOrder - b.displayOrder;
    return a.title.localeCompare(b.title, 'es');
  });
  return out;
}

function normalizeMenu(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const themeRaw = toStr(firstOf(obj, ['themePreset', 'theme'])).trim().toLowerCase();
  // Preset libre pero saneado: solo letras/números/guiones (clase CSS segura).
  const theme = /^[a-z0-9-]{1,24}$/.test(themeRaw) ? themeRaw : 'default';
  return {
    shopName: toStr(firstOf(obj, ['shopName', 'shop_name', 'name'])).trim(),
    tagline: toStr(firstOf(obj, ['tagline', 'slogan'])).trim(),
    logoUrl: toStr(firstOf(obj, ['logoUrl', 'logo_url', 'logo'])).trim(),
    themePreset: theme,
    columns: clampInt(firstOf(obj, ['columns', 'gridColumns']), COLUMNS_CLAMP[0], COLUMNS_CLAMP[1]),
    tickerSpeed: toNum(firstOf(obj, ['tickerSpeed', 'ticker_speed']), 50),
    showClock: firstOf(obj, ['showClock', 'show_clock']) !== false,
    showBalance: firstOf(obj, ['showBalance', 'show_balance']) !== false,
    showRates: firstOf(obj, ['showRates', 'show_rates']) === true,
    rates: obj.rates && typeof obj.rates === 'object' ? obj.rates : null,
    language: toStr(firstOf(obj, ['language', 'lang'])).trim() || 'es',
  };
}

function normalizeRunning(list) {
  const out = new Map();
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = firstOf(item, ['id', 'game_id']);
    if (id === undefined || id === null) continue;
    out.set(String(id), {
      id: String(id),
      pid: firstOf(item, ['pid']),
      title: toStr(firstOf(item, ['title', 'name'])).trim(),
      startedAt: toStr(firstOf(item, ['started_at', 'startedAt', 'launched_at'])).trim(),
    });
  }
  return out;
}

function normalizeApps(raw) {
  const out = [];
  for (const entry of raw) {
    if (entry === undefined || entry === null) continue;
    if (typeof entry === 'string') {
      const target = entry.trim();
      if (target) out.push({ name: target, target, icon: '▸' });
      continue;
    }
    if (typeof entry !== 'object') continue;
    const target = toStr(firstOf(entry, ['target', 'command', 'exe', 'path', 'id'])).trim();
    if (!target) continue;
    const name = toStr(firstOf(entry, ['name', 'label', 'title'])).trim() || target;
    out.push({ name, target, icon: toStr(firstOf(entry, ['icon', 'emoji'])).trim() || '▸' });
  }
  return out;
}

function fallbackAppsFromConfig() {
  for (const key of ['tools_json', 'games_json', 'launch_targets_json']) {
    const raw = cfgBackend && cfgBackend[key];
    if (!raw) continue;
    const apps = normalizeApps(parseArray(raw));
    if (apps.length) return apps.slice(0, HISTORY_MAX);
  }
  return FALLBACK_APPS.slice();
}

/* ───────────────────────────────────────────────────── datos de sesión ── */

function currentSnapshot() {
  if (typeof getSnapshot === 'function') {
    try {
      const fresh = getSnapshot();
      if (fresh && typeof fresh === 'object') return fresh;
    } catch { /* se usa el snapshot fijo */ }
  }
  return snap || {};
}

function liveInfo() {
  if (typeof liveFn === 'function') {
    try {
      const view = liveFn();
      if (view && typeof view === 'object') return view;
    } catch { /* se calcula con el snapshot */ }
  }
  const s = currentSnapshot();
  const elapsed = Math.max(0, Math.floor(toNum(firstOf(s, ['elapsedSeconds', 'elapsed_seconds']), 0)));
  const limit = toNum(firstOf(s, ['minutesLimit', 'minutes_limit']), 0);
  const remainingSec = limit > 0 ? Math.max(0, limit * 60 - elapsed) : null;
  return { elapsed, remainingSec, expired: remainingSec !== null && remainingSec <= 0 };
}

function clientName() {
  const s = currentSnapshot();
  return toStr(firstOf(s, ['fullName', 'full_name', 'clientName', 'client_name'])) || 'Cliente';
}

/* ─────────────────────────────────────────────── construcción del DOM ── */

function build() {
  const host = document.getElementById('overlay-host');
  if (!host) return false;

  overlayEl = make('div', 'overlay');
  overlayEl.setAttribute('role', 'presentation');

  const dialog = make('div', 'dialog gm-games');
  refs.dialog = dialog;
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'gm-title');

  /* ── cabecera: marca + datos del cliente ── */
  const head = make('header', 'gm-head');
  const brand = make('div', 'gm-brand');
  refs.logo = make('span', 'gm-logo');
  refs.logoText = make('span', 'gm-logo-text', 'G');
  refs.logoImg = make('img', 'gm-logo-img');
  refs.logoImg.alt = '';
  refs.logoImg.hidden = true;
  refs.logoImg.addEventListener('error', () => {
    if (!refs.logoImg) return;
    refs.logoImg.hidden = true;
    if (refs.logoText) refs.logoText.hidden = false;
  });
  refs.logo.appendChild(refs.logoText);
  refs.logo.appendChild(refs.logoImg);
  const brandText = make('div', 'gm-brand-text');
  refs.shop = make('h2', 'gm-shop', 'Juegos');
  refs.shop.id = 'gm-title';
  refs.tagline = make('p', 'gm-tagline', '');
  brandText.appendChild(refs.shop);
  brandText.appendChild(refs.tagline);
  brand.appendChild(refs.logo);
  brand.appendChild(brandText);

  const stats = make('div', 'gm-stats');
  refs.clientStat = makeStat('Cliente', clientName());
  refs.timeStat = makeStat('Tiempo restante', '—');
  refs.balanceStat = makeStat('Saldo', money(0));
  refs.pointsStat = makeStat('Puntos', '0');
  refs.rateStat = makeStat('Tarifa', '—');
  stats.appendChild(refs.clientStat.root);
  stats.appendChild(refs.timeStat.root);
  stats.appendChild(refs.balanceStat.root);
  stats.appendChild(refs.pointsStat.root);
  stats.appendChild(refs.rateStat.root);

  refs.clock = make('span', 'gm-clock mono', '');
  refs.clock.title = 'Hora del equipo';

  refs.closeBtn = make('button', 'btn btn--ghost btn--sm pn-dlg-close gm-close', '✕');
  refs.closeBtn.type = 'button';
  refs.closeBtn.setAttribute('aria-label', 'Cerrar juegos');
  refs.closeBtn.addEventListener('click', () => close());

  head.appendChild(brand);
  stats.appendChild(refs.clock);
  head.appendChild(stats);
  head.appendChild(refs.closeBtn);

  /* ── cuerpo ── */
  const body = make('div', 'gm-body');

  const toolbar = make('div', 'gm-toolbar');
  refs.search = make('input', 'input gm-search');
  refs.search.type = 'search';
  refs.search.placeholder = 'Buscar juego, género o estudio…';
  refs.search.setAttribute('aria-label', 'Buscar juegos');
  refs.search.setAttribute('autocomplete', 'off');
  refs.search.addEventListener('input', () => {
    searchText = refs.search.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { if (!disposed) renderGrid(); }, SEARCH_DEBOUNCE_MS);
  });
  refs.chips = make('div', 'gm-chips');
  refs.chips.setAttribute('role', 'group');
  refs.chips.setAttribute('aria-label', 'Filtros de juegos');
  toolbar.appendChild(refs.search);
  toolbar.appendChild(refs.chips);
  body.appendChild(toolbar);

  const layout = make('div', 'gm-layout');
  refs.layout = layout;
  const gridWrap = make('div', 'gm-grid-wrap');
  refs.grid = make('div', 'gm-grid');
  refs.grid.setAttribute('role', 'group');
  refs.grid.setAttribute('aria-label', 'Catálogo de juegos');
  gridWrap.appendChild(refs.grid);
  refs.empty = make('div', 'gm-empty hidden', '');
  gridWrap.appendChild(refs.empty);

  refs.detail = make('aside', 'gm-detail');
  refs.detail.setAttribute('aria-label', 'Detalle del juego');
  refs.detail.hidden = true;
  refs.detail.classList.add('hidden');

  layout.appendChild(gridWrap);
  layout.appendChild(refs.detail);
  body.appendChild(layout);

  /* ── respaldo: lanzador anterior ── */
  refs.fallback = make('div', 'gm-fallback hidden');
  refs.fallbackNotice = make('p', 'gm-notice', '');
  refs.apps = make('div', 'gm-apps');
  refs.fallback.appendChild(refs.fallbackNotice);
  refs.fallback.appendChild(refs.apps);
  body.appendChild(refs.fallback);

  /* ── pie ── */
  refs.footer = make('footer', 'gm-foot');
  refs.ticker = make('div', 'gm-ticker');
  const track = make('div', 'gm-ticker-track');
  refs.tickerA = make('span', 'gm-ticker-text', '');
  refs.tickerB = make('span', 'gm-ticker-text', '');
  track.appendChild(refs.tickerA);
  track.appendChild(refs.tickerB);
  refs.ticker.appendChild(track);
  refs.footNote = make('p', 'gm-foot-note', 'Los juegos se abren con tu sesión activa.');
  refs.footer.appendChild(refs.ticker);
  refs.footer.appendChild(refs.footNote);
  body.appendChild(refs.footer);

  /* ── pie del diálogo ── */
  const dialogFoot = make('div', 'dialog__foot');
  refs.refreshBtn = make('button', 'btn btn--sm', 'Actualizar');
  refs.refreshBtn.type = 'button';
  refs.refreshBtn.addEventListener('click', () => { void reloadCatalog(); });
  refs.doneBtn = make('button', 'btn', 'Cerrar');
  refs.doneBtn.type = 'button';
  refs.doneBtn.addEventListener('click', () => close());
  dialogFoot.appendChild(refs.refreshBtn);
  dialogFoot.appendChild(refs.doneBtn);

  dialog.appendChild(head);
  dialog.appendChild(body);
  dialog.appendChild(dialogFoot);
  overlayEl.appendChild(dialog);

  overlayEl.addEventListener('click', (ev) => {
    if (ev.target === overlayEl) close();
  });

  keyHandler = (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      close();
      return;
    }
    if (ev.target === refs.search && ev.key === 'ArrowDown') {
      const first = refs.grid ? refs.grid.querySelector('.gm-card') : null;
      if (first) {
        ev.preventDefault();
        first.focus();
      }
      return;
    }
    const target = ev.target;
    if (!target || !target.classList || !target.classList.contains('gm-card')) return;
    const deltas = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 };
    if (!(ev.key in deltas)) return;
    ev.preventDefault();
    moveCardFocus(target, ev.key);
  };
  document.addEventListener('keydown', keyHandler, true);

  host.appendChild(overlayEl);
  return true;
}

function makeStat(label, value) {
  const root = make('div', 'gm-stat');
  const labelEl = make('span', 'gm-stat-label', label);
  const valueEl = make('span', 'gm-stat-value mono', value);
  root.appendChild(labelEl);
  root.appendChild(valueEl);
  return { root, labelEl, valueEl };
}

/* ─────────────────────────────────────────────── navegación por teclado ── */

function gridColumns() {
  if (!refs.grid) return menu.columns || 4;
  try {
    const template = window.getComputedStyle(refs.grid).gridTemplateColumns;
    const tracks = template ? template.split(' ').filter(Boolean) : [];
    if (tracks.length) return tracks.length;
  } catch { /* fallback abajo */ }
  return menu.columns || 4;
}

function moveCardFocus(card, key) {
  const all = [...refs.grid.querySelectorAll('.gm-card')];
  const index = all.indexOf(card);
  if (index < 0) return;
  const cols = Math.max(1, gridColumns());
  let next = index;
  if (key === 'ArrowLeft') next = index - 1;
  else if (key === 'ArrowRight') next = index + 1;
  else if (key === 'ArrowUp') next = index - cols;
  else if (key === 'ArrowDown') next = index + cols;
  if (next < 0 || next >= all.length) return;
  all[next].focus();
}

/* ─────────────────────────────────────────────────────── carga de datos ── */

async function fetchConfigOnce() {
  try {
    const response = await ctxRef.api.get('/config/');
    if (response && typeof response === 'object') cfgBackend = response;
  } catch { /* sin config: se usan defaults */ }
}

async function loadCatalog(firstLoad) {
  if (disposed) return;
  if (firstLoad) fetchConfigOnce();
  try {
    const raw = await apiNative('/native/games/catalog', undefined, 'GET');
    if (disposed) return;
    const data = unwrap(raw, 'catalog');
    if (!data || typeof data !== 'object') throw new Error('el host no devolvió un catálogo válido');
    const list = Array.isArray(data.games) ? data.games : (Array.isArray(data) ? data : []);
    games = normalizeGames(list).filter((game) => game.enabled);
    menu = normalizeMenu(data.menu);
    catalogLoaded = true;
    moduleAvailable = true;
    applyMenuToChrome();
    renderChips();
    renderGrid();
    renderDetail();
    if (!games.length) {
      showFallback('El catálogo de juegos está vacío. Podés abrir tus aplicaciones desde acá.');
    } else {
      hideFallback();
      // El host puede avisar (catálogo de caché, juegos no instalados, etc.).
      const warnings = Array.isArray(data.warnings) ? data.warnings.filter((w) => toStr(w).trim()) : [];
      setText(refs.footNote, warnings.length
        ? warnings[0]
        : 'Los juegos se abren con tu sesión activa.');
      startRunningPoll();
      void refreshRunning();
    }
  } catch (err) {
    if (disposed) return;
    if (isMissingModule(err)) {
      degrade('Este equipo no tiene el módulo de juegos. Se muestra el lanzador de aplicaciones.');
    } else if (isHostDown(err)) {
      degrade('No se pudo hablar con el host del equipo. Se muestra el lanzador de aplicaciones.');
    } else {
      degrade(`No se pudo cargar el catálogo (${errorDetail(err) || 'error del host'}). Se muestra el lanzador de aplicaciones.`);
    }
  }
}

async function reloadCatalog() {
  if (disposed || !moduleAvailable) {
    if (!moduleAvailable) {
      await fetchConfigOnce();
      renderFallbackApps();
    }
    return;
  }
  refs.refreshBtn && (refs.refreshBtn.disabled = true);
  setText(refs.footNote, 'Actualizando catálogo…');
  await loadCatalog(false);
  if (!disposed) {
    if (refs.refreshBtn) refs.refreshBtn.disabled = false;
    setText(refs.footNote, moduleAvailable
      ? 'Los juegos se abren con tu sesión activa.'
      : 'Lanzador de aplicaciones (sin módulo de juegos).');
  }
}

function applyMenuToChrome() {
  const shop = menu.shopName || toStr(cfgBackend && cfgBackend.business_name) || 'Juegos';
  setText(refs.shop, shop);
  setText(refs.logoText, shop.trim().charAt(0).toUpperCase() || 'G');

  // Logo del local (si el admin cargó una URL que la CSP permita).
  const logoUrl = assetUrl(menu.logoUrl);
  if (refs.logoImg) {
    if (logoUrl) {
      refs.logoImg.src = logoUrl;
      refs.logoImg.hidden = false;
      if (refs.logoText) refs.logoText.hidden = true;
    } else {
      refs.logoImg.hidden = true;
      refs.logoImg.removeAttribute('src');
      if (refs.logoText) refs.logoText.hidden = false;
    }
  }

  setText(refs.tagline, menu.tagline);
  toggle(refs.tagline, Boolean(menu.tagline));

  // tema / columnas / ticker
  if (appliedThemeClass) refs.dialog.classList.remove(appliedThemeClass);
  appliedThemeClass = `gm-theme--${menu.themePreset || 'default'}`;
  refs.dialog.classList.add(appliedThemeClass);

  for (let n = COLUMNS_CLAMP[0]; n <= COLUMNS_CLAMP[1]; n += 1) {
    refs.grid.classList.remove(`gm-cols-${n}`);
  }
  refs.grid.classList.add(`gm-cols-${menu.columns}`);

  toggle(refs.clock, menu.showClock);
  toggle(refs.balanceStat.root, menu.showBalance);
  toggle(refs.rateStat.root, menu.showRates);

  renderTicker();
  renderStats();
}

function ratesText() {
  if (!menu.showRates || !menu.rates) return '';
  const parts = [];
  for (const [key, value] of Object.entries(menu.rates)) {
    const amount = toNum(value, NaN);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const label = RATE_LABELS[key] || toStr(key).replace(/_/g, ' ');
    parts.push(`${label} ${money(amount)}/h`);
  }
  return parts.length ? `Tarifas: ${parts.join(' · ')}` : '';
}

function renderTicker() {
  const parts = [];
  if (menu.tagline) parts.push(menu.tagline);
  const day = games.find((game) => game.isGameOfDay);
  if (day) parts.push(`Juego del día: ${day.title}`);
  const trending = games.filter((game) => game.isTrending).slice(0, 3).map((game) => game.title);
  if (trending.length) parts.push(`Tendencias: ${trending.join(' · ')}`);
  const rates = ratesText();
  if (rates) parts.push(rates);
  const text = parts.join('   ·   ');
  tickerText = text;
  setText(refs.tickerA, text);
  setText(refs.tickerB, text);
  toggle(refs.ticker, Boolean(text));
  for (const cls of Object.values(TICKER_CLASSES)) refs.ticker.classList.remove(cls);
  const speed = toNum(menu.tickerSpeed, 50);
  refs.ticker.classList.add(speed >= 70 ? TICKER_CLASSES.fast : speed <= 30 ? TICKER_CLASSES.slow : TICKER_CLASSES.normal);
}

/* ───────────────────────────────────────────────────────── cabecera ── */

function renderStats() {
  const s = currentSnapshot();
  const info = liveInfo();
  setText(refs.clientStat.valueEl, clientName());

  const remaining = info.remainingSec;
  if (remaining === null || remaining === undefined) {
    setText(refs.timeStat.valueEl, 'Ilimitada');
  } else {
    setText(refs.timeStat.valueEl, fmtClock(remaining));
  }
  refs.timeStat.root.classList.toggle('gm-stat--warn', remaining !== null && remaining !== undefined && remaining > 0 && remaining <= 300);
  refs.timeStat.root.classList.toggle('gm-stat--err', Boolean(info.expired));

  setText(refs.balanceStat.valueEl, money(toNum(firstOf(s, ['balance']), 0)));
  setText(refs.pointsStat.valueEl, intFmt.format(
    Math.round(toNum(firstOf(s, ['points', 'client_points']), 0))));
  const rate = toNum(firstOf(s, ['ratePerHour', 'rate_per_hour']), 0);
  setText(refs.rateStat.valueEl, rate > 0 ? `${money(rate)}/h` : '—');
  setText(refs.clock, clockFmt.format(new Date()));
  toggle(refs.clock, menu.showClock);
}

/* ────────────────────────────────────────────────────── filtros/chips ── */

const BASE_CHIPS = [
  ['todos', 'Todos'],
  ['fav', '★ Favoritos'],
  ['dia', 'Juego del día'],
  ['trend', 'Tendencias'],
];

function allCategories() {
  const seen = new Set();
  const out = [];
  for (const game of games) {
    for (const category of game.categories) {
      const key = category.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(category);
    }
  }
  return out;
}

function renderChips() {
  if (!refs.chips) return;
  refs.chips.textContent = '';
  const chips = BASE_CHIPS.slice();
  for (const category of allCategories()) chips.push([`cat:${category}`, category]);

  for (const [value, label] of chips) {
    const chip = make('button', 'gm-chip' + (activeCategory === value ? ' is-on' : ''), label);
    chip.type = 'button';
    chip.addEventListener('click', () => {
      activeCategory = activeCategory === value ? 'todos' : value;
      renderChips();
      renderGrid();
    });
    refs.chips.appendChild(chip);
  }
}

function filteredGames() {
  const query = searchText.toLowerCase();
  return games.filter((game) => {
    if (activeCategory === 'fav' && !game.isFavorite) return false;
    if (activeCategory === 'dia' && !game.isGameOfDay) return false;
    if (activeCategory === 'trend' && !game.isTrending) return false;
    if (activeCategory.startsWith('cat:')) {
      const wanted = activeCategory.slice(4).toLowerCase();
      if (!game.categories.some((category) => category.toLowerCase() === wanted)) return false;
    }
    if (!query) return true;
    const haystack = `${game.title} ${game.genre} ${game.developer} ${game.categories.join(' ')}`.toLowerCase();
    return haystack.includes(query);
  });
}

/* ────────────────────────────────────────────────────────── grilla ── */

function renderGrid() {
  if (!refs.grid) return;
  refs.grid.textContent = '';
  cards.clear();
  if (!catalogLoaded) {
    setText(refs.empty, 'Cargando catálogo…');
    toggle(refs.empty, true);
    return;
  }

  const list = filteredGames();
  if (!list.length) {
    setText(refs.empty, games.length
      ? 'No hay juegos que coincidan con el filtro.'
      : 'No hay juegos disponibles.');
    toggle(refs.empty, true);
  } else {
    toggle(refs.empty, false);
  }

  for (const game of list) {
    const card = make('button', 'gm-card');
    card.type = 'button';
    card.dataset.id = game.id;
    card.setAttribute('aria-label', `${game.title}${game.genre ? `, ${game.genre}` : ''}`);

    const poster = make('div', 'gm-poster');
    const fallback = make('span', 'gm-poster-fallback', game.title.trim().charAt(0).toUpperCase() || '?');
    poster.appendChild(fallback);
    const img = make('img', 'gm-poster-img');
    img.alt = '';
    img.loading = 'lazy';
    poster.appendChild(img);
    attachPoster(img, game);

    const shine = make('span', 'gm-poster-shine');
    shine.setAttribute('aria-hidden', 'true');
    poster.appendChild(shine);

    const badges = make('span', 'gm-badges');
    const playingBadge = make('span', 'gm-badge gm-badge--playing', 'Jugando');
    toggle(playingBadge, running.has(game.id));
    badges.appendChild(playingBadge);
    if (game.available === false) badges.appendChild(make('span', 'gm-badge', 'Sin instalar'));
    if (game.isGameOfDay) badges.appendChild(make('span', 'gm-badge gm-badge--day', 'Juego del día'));
    if (game.isTrending) badges.appendChild(make('span', 'gm-badge gm-badge--trend', 'Tendencia'));
    poster.appendChild(badges);

    if (game.isFavorite) {
      poster.appendChild(make('span', 'gm-fav', '★'));
    }

    const body = make('div', 'gm-card-body');
    body.appendChild(make('span', 'gm-card-title', game.title));
    body.appendChild(make('span', 'gm-card-genre', game.genre || game.categories[0] || 'Juego'));

    card.appendChild(poster);
    card.appendChild(body);
    card.addEventListener('click', () => selectGame(game.id));
    card.addEventListener('dblclick', () => { void launchGame(game); });

    if (selectedId === game.id) card.classList.add('is-selected');
    if (running.has(game.id)) card.classList.add('is-playing');
    cards.set(game.id, { el: card, badge: playingBadge });
    refs.grid.appendChild(card);
  }
}

function attachPoster(img, game) {
  const chain = [assetUrl(game.posterUrl), assetUrl(game.iconUrl)].filter(Boolean);
  let index = 0;
  let settled = false;
  const step = () => {
    if (index >= chain.length) {
      img.hidden = true;
      img.classList.add('is-missing');
      return;
    }
    img.src = chain[index++];
  };
  img.addEventListener('error', () => { if (!settled) step(); });
  img.addEventListener('load', () => { settled = true; });
  if (chain.length) step();
  else img.hidden = true;
}

function selectGame(id) {
  selectedId = String(id);
  for (const [cardId, entry] of cards) {
    entry.el.classList.toggle('is-selected', cardId === selectedId);
  }
  renderDetail();
}

function selectedGame() {
  if (!selectedId) return null;
  return games.find((game) => game.id === selectedId) || null;
}

/* ────────────────────────────────────────────────────────── detalle ── */

function renderDetail() {
  if (!refs.detail) return;
  refs.detail.textContent = '';
  refs.actionBtn = null;
  refs.detailStatus = null;
  const game = selectedGame();

  if (!game) {
    toggle(refs.detail, false);
    if (refs.layout) refs.layout.classList.add('is-full');
    return;
  }
  toggle(refs.detail, true);
  if (refs.layout) refs.layout.classList.remove('is-full');

  const head = make('div', 'gm-detail-head');
  const poster = make('div', 'gm-detail-poster');
  const fallback = make('span', 'gm-detail-initial', game.title.trim().charAt(0).toUpperCase() || '?');
  poster.appendChild(fallback);
  const img = make('img', 'gm-poster-img');
  img.alt = '';
  attachPoster(img, game);
  poster.appendChild(img);
  head.appendChild(poster);

  const headText = make('div', 'gm-detail-headtext');
  headText.appendChild(make('h3', 'gm-detail-title', game.title));
  const sub = [];
  if (game.genre) sub.push(game.genre);
  if (game.releaseDate) sub.push(game.releaseDate.slice(0, 4));
  headText.appendChild(make('p', 'gm-detail-sub', sub.join(' · ')));
  const tagRow = make('div', 'gm-detail-tags');
  if (game.isFavorite) tagRow.appendChild(make('span', 'gm-badge gm-badge--fav', '★ Favorito'));
  if (game.isGameOfDay) tagRow.appendChild(make('span', 'gm-badge gm-badge--day', 'Juego del día'));
  if (game.isTrending) tagRow.appendChild(make('span', 'gm-badge gm-badge--trend', 'Tendencia'));
  if (tagRow.children.length) headText.appendChild(tagRow);
  head.appendChild(headText);
  refs.detail.appendChild(head);

  if (game.description) {
    refs.detail.appendChild(make('p', 'gm-detail-desc', game.description));
  }

  const meta = make('div', 'gm-detail-meta');
  appendMeta(meta, 'Desarrollador', game.developer);
  appendMeta(meta, 'Distribuidor', game.publisher);
  appendMeta(meta, 'Lanzamiento', game.releaseDate);
  appendMeta(meta, 'Género', game.genre);
  if (game.categories.length) appendMeta(meta, 'Categorías', game.categories.join(', '));
  if (game.isWebUrl) appendMeta(meta, 'Tipo', 'Juego web (se abre en el navegador)');
  if (game.available === false) {
    appendMeta(meta, 'Estado', game.resolveError || 'No se encontró el ejecutable en este equipo.');
  }
  refs.detail.appendChild(meta);

  const status = make('p', 'gm-detail-status', '');
  refs.detailStatus = status;
  refs.detail.appendChild(status);

  const actions = make('div', 'gm-detail-actions');
  refs.actionBtn = make('button', 'btn btn--primary btn--lg gm-play', 'Jugar');
  refs.actionBtn.type = 'button';
  refs.actionBtn.addEventListener('click', () => {
    const game2 = selectedGame();
    if (!game2) return;
    if (running.has(game2.id)) void stopGame(game2);
    else void launchGame(game2);
  });
  actions.appendChild(refs.actionBtn);
  refs.detail.appendChild(actions);

  updateDetailState();
}

function appendMeta(parent, label, value) {
  if (!value) return;
  const row = make('div', 'gm-detail-row');
  row.appendChild(make('span', 'gm-detail-label', label));
  row.appendChild(make('span', 'gm-detail-value', value));
  parent.appendChild(row);
}

function updateDetailState() {
  const game = selectedGame();
  if (!game || !refs.actionBtn) return;
  const isRunning = running.has(game.id);
  const isBusy = busyIds.has(game.id);
  const unavailable = game.available === false;
  const run = running.get(game.id);

  refs.actionBtn.disabled = isBusy || !moduleAvailable || unavailable;
  refs.actionBtn.className = 'btn btn--lg gm-play ' + (isRunning ? 'btn--danger' : 'btn--primary');
  setText(refs.actionBtn, isBusy ? 'Lanzando…' : isRunning ? 'Cerrar juego' : 'Jugar');

  if (!refs.detailStatus) return;
  if (isBusy) {
    setText(refs.detailStatus, 'Lanzando el juego…');
    refs.detailStatus.className = 'gm-detail-status gm-detail-status--busy';
  } else if (isRunning) {
    const since = run && run.startedAt ? ` desde ${formatTime(run.startedAt)}` : '';
    setText(refs.detailStatus, `Jugando${since}.`);
    refs.detailStatus.className = 'gm-detail-status gm-detail-status--playing';
  } else if (unavailable) {
    setText(refs.detailStatus, game.resolveError || 'No se encontró el ejecutable en este equipo. Avisá al operador.');
    refs.detailStatus.className = 'gm-detail-status gm-detail-status--err';
  } else if (!moduleAvailable) {
    setText(refs.detailStatus, 'Sin módulo de juegos: usá el lanzador de aplicaciones.');
    refs.detailStatus.className = 'gm-detail-status';
  } else {
    setText(refs.detailStatus, '');
    refs.detailStatus.className = 'gm-detail-status';
  }
}

/* ───────────────────────────────────────────────────────── lanzar/parar ── */

function launchErrorMessage(err, game) {
  const detail = errorDetail(err);
  const lower = detail.toLowerCase();
  // El host ya manda mensajes claros ("No se encontró el ejecutable: …").
  if (/no se encontr[oó] el ejecutable|no se pudo iniciar|requiere permisos|no est[áa] instalado|navegador/i.test(lower)) {
    return detail;
  }
  if (game && game.isWebUrl) {
    return 'Este juego requiere un navegador. Avisá al operador si no se abre.';
  }
  if (/ejecutable|executable|no existe|no encontrad|not found|file not|missing/i.test(lower)) {
    const path = game && game.exePath ? `: ${game.exePath}` : '';
    return `No se encontró el ejecutable${path}.`;
  }
  return detail || 'No se pudo lanzar el juego.';
}

async function launchGame(game) {
  if (disposed || !game || busyIds.has(game.id) || !moduleAvailable) return;
  if (game.available === false) {
    const message = game.resolveError || 'No se encontró el ejecutable en este equipo. Avisá al operador.';
    setText(refs.footNote, message);
    ctxRef.ui.toast(message, 'err');
    if (refs.detailStatus && selectedId === game.id) {
      setText(refs.detailStatus, message);
      refs.detailStatus.className = 'gm-detail-status gm-detail-status--err';
    }
    return;
  }
  busyIds.add(game.id);
  updateCardState(game.id);
  updateDetailState();
  try {
    const raw = await apiNative('/native/games/launch', { id: game.id });
    if (disposed) return;
    const result = unwrap(raw, 'result');
    if (result && result.ok === false) {
      throw new Error(toStr(result.error) || 'el host rechazó el lanzamiento');
    }
    running.set(game.id, {
      id: game.id,
      pid: result && result.pid,
      title: game.title,
      startedAt: toStr(result && (result.launched_at || result.launchedAt)) || new Date().toISOString(),
    });
    updateCardState(game.id);
    updateDetailState();
    ctxRef.ui.toast(`Lanzando ${game.title}…`, 'ok');
    setText(refs.footNote, `Lanzando ${game.title}… el juego se abre en unos segundos.`);
    scheduleConfirmRunning();
  } catch (err) {
    if (disposed) return;
    if (isMissingModule(err)) {
      degrade('Este equipo no tiene el módulo de juegos. Se muestra el lanzador de aplicaciones.');
      return;
    }
    const message = launchErrorMessage(err, game);
    setText(refs.footNote, message);
    ctxRef.ui.toast(message, 'err');
    if (refs.detailStatus && selectedId === game.id) {
      setText(refs.detailStatus, message);
      refs.detailStatus.className = 'gm-detail-status gm-detail-status--err';
    }
  } finally {
    busyIds.delete(game.id);
    if (!disposed) {
      updateCardState(game.id);
      updateDetailState();
      setText(refs.footNote, moduleAvailable
        ? 'Los juegos se abren con tu sesión activa.'
        : 'Lanzador de aplicaciones (sin módulo de juegos).');
    }
  }
}

async function stopGame(game) {
  if (disposed || !game || busyIds.has(game.id) || !moduleAvailable) return;
  busyIds.add(game.id);
  updateDetailState();
  try {
    const raw = await apiNative('/native/games/stop', { id: game.id });
    if (disposed) return;
    const result = unwrap(raw, 'result');
    if (result && result.ok === false) {
      throw new Error(toStr(result.error) || 'el host no pudo cerrar el juego');
    }
    running.delete(game.id);
    updateCardState(game.id);
    updateDetailState();
    ctxRef.ui.toast(`Se cerró ${game.title}.`, 'info');
    void refreshRunning();
  } catch (err) {
    if (disposed) return;
    if (isMissingModule(err)) {
      degrade('Este equipo no tiene el módulo de juegos. Se muestra el lanzador de aplicaciones.');
      return;
    }
    const message = errorDetail(err) || 'No se pudo cerrar el juego.';
    ctxRef.ui.toast(message, 'err');
    setText(refs.footNote, message);
  } finally {
    busyIds.delete(game.id);
    if (!disposed) {
      updateCardState(game.id);
      updateDetailState();
    }
  }
}

function updateCardState(id) {
  const entry = cards.get(id);
  if (!entry) return;
  const isRunning = running.has(id);
  const isBusy = busyIds.has(id);
  entry.el.classList.toggle('is-playing', isRunning);
  toggle(entry.badge, isRunning);
  if (isBusy) entry.el.classList.add('is-busy');
  else entry.el.classList.remove('is-busy');
}

function updateRunningUI() {
  for (const id of cards.keys()) updateCardState(id);
  updateDetailState();
}

/* ───────────────────────────────────────────────────── running polling ── */

function startRunningPoll() {
  stopRunningPoll();
  runningTimer = setInterval(() => { void refreshRunning(); }, RUNNING_POLL_MS);
}

function stopRunningPoll() {
  if (runningTimer) {
    clearInterval(runningTimer);
    runningTimer = 0;
  }
  if (confirmTimer) {
    clearTimeout(confirmTimer);
    confirmTimer = 0;
  }
}

function scheduleConfirmRunning() {
  clearTimeout(confirmTimer);
  confirmTimer = setTimeout(() => { void refreshRunning(); }, CONFIRM_LAUNCH_MS);
}

async function refreshRunning() {
  if (disposed || !moduleAvailable) return;
  try {
    const raw = await apiNative('/native/games/running', undefined, 'GET');
    if (disposed) return;
    const data = unwrap(raw, 'running');
    const arr = Array.isArray(data)
      ? data
      : (data && Array.isArray(data.running) ? data.running : []);
    running = normalizeRunning(arr);
    updateRunningUI();
  } catch (err) {
    if (disposed) return;
    if (isMissingModule(err)) {
      degrade('Este equipo no tiene el módulo de juegos. Se muestra el lanzador de aplicaciones.');
    }
    // Otros errores: se mantiene el estado actual (el WS/panel no se ve afectado).
  }
}

/* ─────────────────────────────────────────────────── modo respaldo ── */

function degrade(message) {
  if (disposed) return;
  moduleAvailable = false;
  catalogLoaded = true;
  stopRunningPoll();
  showFallback(message || 'Este equipo no tiene el módulo de juegos. Se muestra el lanzador de aplicaciones.');
  if (refs.footNote) {
    setText(refs.footNote, 'Lanzador de aplicaciones (sin módulo de juegos).');
  }
}

function showFallback(message) {
  if (!refs.fallback) return;
  toggle(refs.fallback, true);
  if (refs.grid) refs.grid.hidden = true;
  if (refs.empty) toggle(refs.empty, false);
  if (refs.chips) refs.chips.hidden = true;
  toggle(refs.search, false);
  if (refs.layout) {
    toggle(refs.layout, false);
    refs.layout.classList.add('is-full');
  }
  if (refs.detail) {
    toggle(refs.detail, false);
    refs.actionBtn = null;
    refs.detailStatus = null;
  }
  setText(refs.fallbackNotice, message || '');
  renderFallbackApps();
}

function hideFallback() {
  if (!refs.fallback) return;
  toggle(refs.fallback, false);
  toggle(refs.layout, true);
  toggle(refs.search, true);
  if (refs.grid) refs.grid.hidden = false;
  if (refs.chips) refs.chips.hidden = false;
  if (refs.layout) refs.layout.classList.remove('is-full');
}

function renderFallbackApps() {
  if (!refs.apps) return;
  refs.apps.textContent = '';
  const apps = fallbackApps.length ? fallbackApps : fallbackAppsFromConfig();
  fallbackApps = apps;
  for (const app of apps) {
    const button = make('button', 'gm-app');
    button.type = 'button';
    button.setAttribute('aria-label', `Abrir ${app.name}`);
    button.appendChild(make('span', 'gm-app-ico', app.icon || '▸'));
    const meta = make('span', 'gm-app-meta');
    meta.appendChild(make('span', 'gm-app-name', app.name));
    meta.appendChild(make('span', 'gm-app-target', app.target));
    button.appendChild(meta);
    button.addEventListener('click', () => { void launchFallbackApp(app, button); });
    refs.apps.appendChild(button);
  }
}

async function launchFallbackApp(app, button) {
  if (disposed || busyIds.has('app')) return;
  if (!app || !app.target) return;
  busyIds.add('app');
  if (button) button.disabled = true;
  setText(refs.footNote, `Abriendo ${app.name}…`);
  try {
    const response = await apiNative('/native/launch', { target: app.target });
    if (disposed) return;
    if (response && response.ok === false) {
      throw new Error(toStr(response.error) || 'el host rechazó la solicitud');
    }
    ctxRef.ui.toast(`Abriendo ${app.name}…`, 'ok');
    setText(refs.footNote, `Se abrió ${app.name}.`);
  } catch (err) {
    if (disposed) return;
    const message = `No se pudo abrir ${app.name}${errorDetail(err) ? `: ${errorDetail(err)}` : '.'}`;
    setText(refs.footNote, message);
    ctxRef.ui.toast(message, 'err');
  } finally {
    busyIds.delete('app');
    if (!disposed && button) button.disabled = false;
  }
}

/* ──────────────────────────────────────────────────────────── API ── */

export function isOpen() {
  return Boolean(overlayEl);
}

export function open(ctx, opts = {}) {
  if (overlayEl) {
    if (refs.search) refs.search.focus();
    return;
  }

  ctxRef = ctx;
  snap = (opts && opts.snapshot) || {};
  getSnapshot = typeof (opts && opts.getSnapshot) === 'function' ? opts.getSnapshot : null;
  liveFn = typeof (opts && opts.live) === 'function' ? opts.live : null;
  cfgBackend = (opts && opts.config) || {};
  money = typeof (opts && opts.money) === 'function'
    ? opts.money
    : makeMoneyFormatter(cfgBackend);

  disposed = false;
  menu = normalizeMenu(null);
  games = [];
  catalogLoaded = false;
  moduleAvailable = true;
  running = new Map();
  selectedId = null;
  searchText = '';
  activeCategory = 'todos';
  busyIds = new Set();
  fallbackApps = [];
  tickerText = '';
  cards.clear();
  listeners = [];
  clockTimer = 0;
  runningTimer = 0;
  searchTimer = 0;
  confirmTimer = 0;

  if (!build()) return null;

  if (refs.search) refs.search.value = '';
  applyMenuToChrome();
  renderChips();
  setText(refs.empty, 'Cargando catálogo…');
  toggle(refs.empty, true);
  hideFallback();
  toggle(refs.detail, false);

  // Foco inicial en buscador; las flechas bajan a la grilla.
  setTimeout(() => {
    if (!disposed && refs.search) refs.search.focus();
  }, 60);

  // Reloj/datos locales cada segundo (sin red) y catálogo por HTTP una vez.
  clockTimer = setInterval(() => {
    if (!disposed) renderStats();
  }, 1000);

  void loadCatalog(true);
  return true;
}

export function close() {
  if (!overlayEl) return;
  disposed = true;
  stopRunningPoll();
  clearInterval(clockTimer);
  clearTimeout(searchTimer);
  clockTimer = 0;
  searchTimer = 0;

  if (keyHandler) {
    document.removeEventListener('keydown', keyHandler, true);
    keyHandler = null;
  }
  for (const remove of listeners) {
    try { remove(); } catch { /* nodo destruido */ }
  }
  listeners = [];

  try { overlayEl.remove(); } catch { /* ya removido */ }
  overlayEl = null;

  for (const key of Object.keys(refs)) delete refs[key];
  cards.clear();
  running = new Map();
  games = [];
  fallbackApps = [];
  busyIds = new Set();
  ctxRef = null;
  getSnapshot = null;
  liveFn = null;
  snap = {};
  cfgBackend = {};
  selectedId = null;
  tickerText = '';
}
