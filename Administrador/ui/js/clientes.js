// ============================================================================
// clientes.js — pantalla Clientes del admin web (UI-CLIENTES).
//
// Decisiones de diseño (contrato §4/§5/§6/§7):
//   • Una sola carga autoritativa: GET /clients/?active_only=false y todo el
//     filtrado/KPIs se calcula en cliente sobre ese array. El servidor es la
//     fuente de verdad; el WS solo AVISA (client_updated) y se vuelve a pedir.
//   • Búsqueda con debounce de 200 ms y paginación de 100 filas por página
//     (nunca se montan más de 100 <tr> a la vez; contrato §7).
//   • Dinero SIEMPRE con ctx.fmt.money; puntos con ctx.fmt.int; fechas con
//     ctx.fmt.date. Nunca se formatea a mano.
//   • El front impide montos <= 0 (hallazgo R-18/R-19: el backend no valida
//     negativos en add-balance). Descontar saldo envía el monto ya negado.
//   • Todo texto dinámico se escribe con textContent; no se usa innerHTML.
//   • Cada acción de red deshabilita los botones del modal en vuelo y se
//     rehabilita en finally (evita doble recarga / doble transferencia).
//   • cleanup() deja el módulo sin timers, listeners ni suscripciones WS.
// ============================================================================

export const id = 'clientes';

const PAGE_SIZE = 100;
const SEARCH_DEBOUNCE_MS = 200;
const RELOAD_DEBOUNCE_MS = 400;
const EXPIRING_DAYS = 30;
const MAX_PIN = 8;
const MAX_USERNAME = 50;
const MAX_FULLNAME = 100;
const MAX_EMAIL = 100;
const MAX_PHONE = 20;

const TIER_FALLBACK = [
  { value: 'bronze', label: 'Bronce' },
  { value: 'silver', label: 'Plata' },
  { value: 'gold', label: 'Oro' },
  { value: 'platinum', label: 'Platino' },
  { value: 'diamond', label: 'Diamante' },
];

const PAYMENT_METHODS = [
  { value: 'cash', label: 'Efectivo' },
  { value: 'card', label: 'Tarjeta' },
  { value: 'transfer', label: 'Transferencia' },
];

/* ─────────────────────────────────────────────────────────── utilidades ── */

const toNum = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const toStr = (value) => (value === undefined || value === null ? '' : String(value));

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const pad2 = (n) => String(Math.max(0, Math.floor(n))).padStart(2, '0');

// Cierres de los modales locales abiertos por esta pantalla: cleanup() los cierra
// para no dejar overlays huérfanos al navegar a otra pantalla.
const modalClosers = new Set();

/** Crea un nodo. Nunca usa innerHTML: así los datos del servidor no pueden inyectar marcado. */
function el(tag, options = {}, children = []) {
  const node = document.createElement(tag);
  if (options.class) node.className = options.class;
  if (options.text !== undefined) node.textContent = toStr(options.text);
  if (options.attrs) {
    for (const [key, value] of Object.entries(options.attrs)) {
      if (value !== undefined && value !== null && value !== false) {
        node.setAttribute(key, String(value));
      }
    }
  }
  if (options.on) {
    for (const [type, handler] of Object.entries(options.on)) {
      if (typeof handler === 'function') node.addEventListener(type, handler);
    }
  }
  for (const child of children) {
    if (child) node.appendChild(child);
  }
  return node;
}

/** Parsea fechas ISO del backend; devuelve ms o null. */
function parseTime(value) {
  const raw = toStr(value).trim();
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

/** "2026-11-09" local → ISO UTC (para mandar el datetime que espera el backend). */
function dateInputToIso(value) {
  const raw = toStr(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const d = new Date(`${raw}T00:00:00`);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

/** ISO del backend → "YYYY-MM-DD" local (valor de <input type="date">). */
function isoToDateInput(value) {
  const ms = parseTime(value);
  if (ms === null) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** ISO del backend → "YYYY-MM-DDTHH:mm" local (valor de <input type="datetime-local">). */
function isoToDateTimeInput(value) {
  const ms = parseTime(value);
  if (ms === null) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** "YYYY-MM-DDTHH:mm" local → ISO UTC; null si está vacío o es inválido. */
function dateTimeInputToIso(value) {
  const raw = toStr(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function addCalendarUnits(base, amount, unit) {
  const source = new Date(base.getTime());
  const n = Math.trunc(amount);
  if (!Number.isFinite(n) || n <= 0) return source;
  if (unit === 'days') source.setDate(source.getDate() + n);
  else if (unit === 'weeks') source.setDate(source.getDate() + n * 7);
  else if (unit === 'months') {
    const day = source.getDate();
    source.setDate(1);
    source.setMonth(source.getMonth() + n);
    const lastDay = new Date(source.getFullYear(), source.getMonth() + 1, 0).getDate();
    source.setDate(Math.min(day, lastDay));
  } else if (unit === 'years') {
    const day = source.getDate();
    const month = source.getMonth();
    source.setDate(1);
    source.setFullYear(source.getFullYear() + n);
    source.setMonth(month);
    const lastDay = new Date(source.getFullYear(), month + 1, 0).getDate();
    source.setDate(Math.min(day, lastDay));
  }
  return source;
}

/** Formateadores con respaldo local: si app.js todavía no expone ctx.fmt, igual funciona. */
function makeFmt(ctx) {
  const provided = (ctx && ctx.fmt) || {};
  const moneyFb = (n) => {
    try {
      return `$${new Intl.NumberFormat('es-MX', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(round2(n))}`;
    } catch {
      return `$${round2(n).toFixed(2)}`;
    }
  };
  const intFb = (n) => {
    try {
      return new Intl.NumberFormat('es-MX').format(Math.trunc(toNum(n, 0)));
    } catch {
      return String(Math.trunc(toNum(n, 0)));
    }
  };
  const dateFb = (iso) => {
    const ms = parseTime(iso);
    if (ms === null) return '—';
    const d = new Date(ms);
    return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
  };
  const datetimeFb = (iso) => {
    const ms = parseTime(iso);
    if (ms === null) return '—';
    const d = new Date(ms);
    return `${dateFb(iso)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  };

  const wrap = (fn, fallback) => (value) => {
    if (typeof fn !== 'function') return fallback(value);
    try {
      const out = fn(value);
      return out === undefined || out === null ? fallback(value) : out;
    } catch {
      return fallback(value);
    }
  };

  return {
    money: wrap(provided.money, moneyFb),
    int: wrap(provided.int, intFb),
    date: wrap(provided.date, dateFb),
    datetime: wrap(provided.datetime, datetimeFb),
  };
}

/** Mensaje legible de un error (ApiError del host o Error común). */
function errMsg(err) {
  if (!err) return 'Error desconocido';
  if (typeof err.detail === 'string' && err.detail.trim()) return err.detail;
  if (err.isOffline) return 'Sin conexión con el servidor';
  if (typeof err.message === 'string' && err.message.trim()) return err.message;
  return 'No se pudo completar la operación';
}

function toast(ctx, message, kind = 'ok') {
  try {
    if (ctx && ctx.ui && typeof ctx.ui.toast === 'function') {
      ctx.ui.toast(message, kind);
    }
  } catch {
    /* el toast es cosmético: nunca debe romper la pantalla */
  }
}

function isDemo(ctx) {
  try {
    return typeof ctx.isDemo === 'function' ? Boolean(ctx.isDemo()) : false;
  } catch {
    return false;
  }
}

/** true si el usuario puede la sección; si app.js no expone auth.has se asume sí. */
function can(ctx, section) {
  try {
    if (ctx && ctx.auth && typeof ctx.auth.has === 'function') return Boolean(ctx.auth.has(section));
  } catch {
    return true;
  }
  return true;
}

/** Deshabilita los botones del pie del diálogo mientras hay una operación en vuelo. */
function modalBusy(bodyEl, busy) {
  try {
    const dialog = bodyEl && bodyEl.closest ? bodyEl.closest('.dialog') : null;
    if (!dialog) return;
    dialog.querySelectorAll('.dialog__foot .btn').forEach((btn) => {
      btn.disabled = Boolean(busy);
    });
  } catch {
    /* sin DOM esperado: se ignora */
  }
}

/** Implementación local del modal, con el MISMO contrato que ctx.ui.modal. */
function localModal({ title, subtitle, width, build, actions = [] }) {
  const host = document.getElementById('overlay-host') || document.body;
  const previousFocus = document.activeElement;

  const overlay = el('div', { class: 'overlay' });
  const dialog = el('div', {
    class: 'dialog',
    attrs: { role: 'dialog', 'aria-modal': 'true' },
  });
  if (width) dialog.style.width = String(width);

  const head = el('div', { class: 'dialog__head' });
  head.appendChild(el('div', { class: 'dialog__title', text: title || '' }));
  const closeBtn = el('button', {
    class: 'btn btn--ghost btn--sm',
    text: '✕',
    attrs: { type: 'button', 'aria-label': 'Cerrar' },
  });
  closeBtn.style.marginLeft = 'auto';
  head.appendChild(closeBtn);
  dialog.appendChild(head);

  const body = el('div', { class: 'dialog__body scroll' });
  if (subtitle) body.appendChild(el('p', { class: 'adm-hint', text: subtitle }));
  dialog.appendChild(body);

  const foot = el('div', { class: 'dialog__foot' });
  dialog.appendChild(foot);

  const close = () => {
    overlay.remove();
    modalClosers.delete(close);
    document.removeEventListener('keydown', onKey, true);
    if (previousFocus && typeof previousFocus.focus === 'function') {
      try { previousFocus.focus(); } catch { /* el nodo pudo desaparecer */ }
    }
  };
  modalClosers.add(close);
  closeBtn.addEventListener('click', close);

  const onKey = (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      close();
    }
  };

  actions.forEach((action) => {
    const kind = action.kind ? `btn--${action.kind}` : '';
    const btn = el('button', {
      class: `btn ${kind}`.trim(),
      text: action.label || 'Aceptar',
      attrs: { type: 'button' },
      on: {
        click: () => {
          try {
            const result = action.onClick ? action.onClick(close) : undefined;
            if (result === false) return; // el handler decidió no cerrar
            if (result && typeof result.catch === 'function') result.catch(() => {});
          } catch (err) {
            console.error('[clientes] modal action', err);
          }
        },
      },
    });
    foot.appendChild(btn);
  });

  overlay.appendChild(dialog);
  host.appendChild(overlay);
  document.addEventListener('keydown', onKey, true);
  overlay.addEventListener('click', (ev) => { if (ev.target === overlay) close(); });

  try {
    build(body, close);
  } catch (err) {
    console.error('[clientes] modal build', err);
  }

  return body;
}

function openModal(ctx, options) {
  try {
    if (ctx && ctx.ui && typeof ctx.ui.modal === 'function') {
      const ref = ctx.ui.modal(options);
      // app.js devuelve { close, body, foot }; se acepta también un nodo directo.
      if (ref && ref.body) {
        // Se registra el cierre para que cleanup() no deje overlays huérfanos.
        if (typeof ref.close === 'function') modalClosers.add(ref.close);
        return ref.body;
      }
      if (ref && ref.nodeType === 1) return ref;
    }
  } catch (err) {
    console.error('[clientes] ctx.ui.modal falló, se usa el modal local', err);
  }
  return localModal(options);
}

/** Enter en un campo del formulario dispara la acción primaria del modal. */
function attachEnterSubmit(bodyEl) {
  if (!bodyEl) return;
  bodyEl.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return;
    const tag = (ev.target && ev.target.tagName) || '';
    if (tag === 'TEXTAREA' || tag === 'BUTTON') return;
    ev.preventDefault();
    const dialog = bodyEl.closest ? bodyEl.closest('.dialog') : null;
    const primary = dialog ? dialog.querySelector('.dialog__foot .btn--primary') : null;
    if (primary && !primary.disabled) primary.click();
  });
}

/* ─────────────────────────────────────────── normalización de clientes ── */

function normalizeClient(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const tier = toStr(c.tier || c.membership_tier || 'bronze').toLowerCase() || 'bronze';
  return {
    id: toNum(c.id, 0),
    username: toStr(c.username),
    fullName: toStr(c.full_name !== undefined ? c.full_name : c.fullName || c.name),
    email: toStr(c.email),
    phone: toStr(c.phone),
    // El PIN nunca se recibe del servidor; se gestiona con acciones puntuales.
    // TODO(backend: has_pin): usar `has_pin` cuando el response lo incluya.
    hasPin: typeof c.has_pin === 'boolean' ? c.has_pin : null,
    // La contraseña tampoco se recibe; TODO(backend: has_password).
    hasPassword: typeof c.has_password === 'boolean' ? c.has_password : null,
    avatarPath: toStr(c.avatar_path || c.avatarPath || c.avatar_url),
    balance: round2(toNum(c.balance, 0)),
    points: Math.trunc(toNum(c.points, 0)),
    totalSpent: round2(toNum(c.total_spent, 0)),
    tier,
    isActive: c.is_active !== false && c.active !== false,
    membershipExpiresAt: toStr(c.membership_expires_at || c.membershipExpiresAt || ''),
    createdAt: toStr(c.created_at || c.createdAt || ''),
  };
}

function normalizeTiers(raw) {
  const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.items) ? raw.items : []);
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const obj = item && typeof item === 'object' ? item : {};
    const value = toStr(obj.tier || obj.slug || obj.key || obj.value).toLowerCase();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    const label = toStr(obj.label || obj.name || obj.display_name) || value;
    out.push({ value, label });
  }
  return out.length ? out : TIER_FALLBACK.slice();
}

/* ───────────────────────────────────────────────────── montar pantalla ── */

export async function mount(root, ctx, params) {
  void params;

  const refs = {
    refresh: root.querySelector('#cli-refresh'),
    newBtn: root.querySelector('#cli-new'),
    search: root.querySelector('#cli-search'),
    filterAll: root.querySelector('#cli-filter-all'),
    filterActive: root.querySelector('#cli-filter-active'),
    filterInactive: root.querySelector('#cli-filter-inactive'),
    count: root.querySelector('#cli-count'),
    table: root.querySelector('.cli-table'),
    tbody: root.querySelector('#cli-tbody'),
    empty: root.querySelector('#cli-empty'),
    emptyText: root.querySelector('#cli-empty-text'),
    error: root.querySelector('#cli-error'),
    errorText: root.querySelector('#cli-error-text'),
    retry: root.querySelector('#cli-retry'),
    loading: root.querySelector('#cli-loading'),
    footInfo: root.querySelector('#cli-foot-info'),
    prev: root.querySelector('#cli-prev'),
    next: root.querySelector('#cli-next'),
    page: root.querySelector('#cli-page'),
    kpiTotal: root.querySelector('#cli-kpi-total'),
    kpiTotalHint: root.querySelector('#cli-kpi-total-hint'),
    kpiBalance: root.querySelector('#cli-kpi-balance'),
    kpiPoints: root.querySelector('#cli-kpi-points'),
    kpiExpiring: root.querySelector('#cli-kpi-expiring'),
    pinBulk: root.querySelector('#cli-pin-bulk'),
    passBulk: root.querySelector('#cli-pass-bulk'),
  };

  const state = {
    clients: [],
    filtered: [],
    tiers: TIER_FALLBACK.slice(),
    search: '',
    filter: 'all',
    page: 0,
    loading: false,
    error: '',
    busyAction: false,
    pinKnown: new Map(),
    passwordKnown: new Map(),
    disposed: false,
    fmt: makeFmt(ctx),
    unsubs: [],
    listeners: [],
    timers: [],
    searchTimer: 0,
    reloadTimer: 0,
  };

  const canManage = can(ctx, 'clientes');
  const canMoney = can(ctx, 'agregar_saldo');

  /* ── helpers de ciclo de vida ─────────────────────────────────────────── */

  function on(elem, type, handler, options) {
    if (!elem) return;
    elem.addEventListener(type, handler, options);
    state.listeners.push(() => elem.removeEventListener(type, handler, options));
  }

  function setText(node, value) {
    if (node) node.textContent = value === undefined || value === null ? '' : String(value);
  }

  function setHidden(node, hidden) {
    if (node) node.classList.toggle('hidden', Boolean(hidden));
    if (node) node.hidden = Boolean(hidden);
  }

  function later(fn, ms) {
    const timer = setTimeout(() => {
      state.timers = state.timers.filter((t) => t !== timer);
      fn();
    }, ms);
    state.timers.push(timer);
    return timer;
  }

  /* ── carga de datos ───────────────────────────────────────────────────── */

  async function loadTiers() {
    try {
      const data = await ctx.api.get('/tariffs/tiers');
      state.tiers = normalizeTiers(data);
    } catch {
      state.tiers = TIER_FALLBACK.slice(); // si falla, el selector igual funciona
    }
  }

  function extractClients(payload) {
    if (Array.isArray(payload)) return payload;
    if (payload && typeof payload === 'object') {
      if (Array.isArray(payload.clients)) return payload.clients;
      if (Array.isArray(payload.items)) return payload.items;
      if (Array.isArray(payload.data)) return payload.data;
    }
    return [];
  }

  /**
   * Prefiere el store compartido (cachea y deduplica con el resto de pantallas);
   * si no está disponible o falla, pide la lista completa directamente.
   */
  async function fetchClients() {
    const store = ctx && ctx.store;
    if (store && typeof store.refreshClients === 'function') {
      try {
        await store.refreshClients(true);
        if (Array.isArray(store.clients) && store.clients.length) return store.clients;
      } catch {
        /* cae al fetch directo para no depender del store */
      }
    }
    return ctx.api.get('/clients/', { active_only: false });
  }

  async function loadClients({ silent = false } = {}) {
    if (state.loading) return;
    state.loading = true;
    state.error = '';
    if (refs.refresh) refs.refresh.disabled = true;
    if (!silent) renderState();
    try {
      const data = await fetchClients();
      if (state.disposed) return;
      state.clients = extractClients(data).map(normalizeClient);
      state.page = 0;
      applyFilter();
    } catch (err) {
      if (state.disposed) return;
      state.error = errMsg(err);
      state.clients = [];
      state.filtered = [];
      renderKpis();
      renderState();
      if (refs.count) setText(refs.count, '—');
      if (refs.footInfo) setText(refs.footInfo, '—');
      if (refs.page) setText(refs.page, '1 / 1');
      if (refs.prev) refs.prev.disabled = true;
      if (refs.next) refs.next.disabled = true;
      if (refs.retry) refs.retry.disabled = false;
      toast(ctx, `No se pudieron cargar los clientes: ${state.error}`, 'err');
    } finally {
      state.loading = false;
      if (!state.disposed) {
        if (refs.refresh) refs.refresh.disabled = false;
        renderState();
        refreshCredBulk();
      }
    }
  }

  /* ── filtrado / KPIs ──────────────────────────────────────────────────── */

  function matchesSearch(client, term) {
    if (!term) return true;
    const haystack = [client.fullName, client.username, client.email, client.phone]
      .join(' ')
      .toLowerCase();
    return haystack.includes(term);
  }

  function applyFilter() {
    const term = state.search.trim().toLowerCase();
    const active = state.filter;
    state.filtered = state.clients
      .filter((client) => {
        if (active === 'active' && !client.isActive) return false;
        if (active === 'inactive' && client.isActive) return false;
        return matchesSearch(client, term);
      })
      .sort((a, b) => {
        const nameA = (a.fullName || a.username || '').toLowerCase();
        const nameB = (b.fullName || b.username || '').toLowerCase();
        return nameA.localeCompare(nameB, 'es');
      });
    state.page = 0;
    renderKpis();
    renderTable();
    renderState();
    renderPager();
  }

  function renderKpis() {
    const fmt = state.fmt;
    let balance = 0;
    let points = 0;
    let expiring = 0;
    let activeCount = 0;
    const now = Date.now();
    const windowMs = EXPIRING_DAYS * 24 * 60 * 60 * 1000;

    for (const client of state.clients) {
      balance += client.balance;
      points += client.points;
      if (client.isActive) activeCount += 1;
      const expires = parseTime(client.membershipExpiresAt);
      if (client.isActive && expires !== null && expires > now && expires - now <= windowMs) {
        expiring += 1;
      }
    }

    setText(refs.kpiTotal, fmt.int(state.clients.length));
    setText(
      refs.kpiTotalHint,
      state.clients.length
        ? `${fmt.int(activeCount)} activos · ${fmt.int(state.clients.length - activeCount)} inactivos`
        : 'Sin clientes registrados',
    );
    setText(refs.kpiBalance, fmt.money(balance));
    setText(refs.kpiPoints, fmt.int(points));
    setText(refs.kpiExpiring, fmt.int(expiring));
  }

  /* ── tabla ────────────────────────────────────────────────────────────── */

  function tierLabel(slug) {
    const found = state.tiers.find((t) => t.value === slug);
    return found ? found.label : slug;
  }

  function expiryCell(client) {
    const ms = parseTime(client.membershipExpiresAt);
    if (ms === null) {
      return el('span', { class: 'muted', text: 'Sin caducidad' });
    }
    const days = Math.ceil((ms - Date.now()) / (24 * 60 * 60 * 1000));
    if (days < 0) {
      return el('span', {
        class: 'badge badge--err',
        text: 'Vencido',
        attrs: { title: `Venció el ${state.fmt.date(client.membershipExpiresAt)}` },
      });
    }
    const label = `Vence ${state.fmt.date(client.membershipExpiresAt)}`;
    if (days <= EXPIRING_DAYS) {
      return el('span', { class: 'cli-expiry--soon', text: label });
    }
    return el('span', { class: 'mono', text: label });
  }

  function rowButton(label, extraClass, handler) {
    return el('button', {
      class: `btn btn--sm ${extraClass}`.trim(),
      text: label,
      attrs: { type: 'button' },
      on: { click: handler },
    });
  }

  /* ── credenciales del cliente: contraseña y PIN ───────────────────────── */
  // El backend NUNCA devuelve la contraseña ni el PIN; sólo estado
  // (`has_password` / `has_pin`). TODO(backend: has_password / has_pin): si el
  // response trae los booleanos, ésa es la fuente de verdad; mientras tanto se
  // recuerda en esta sesión lo que la UI fijó/quitó (state.pinKnown /
  // state.passwordKnown) y para el resto se muestra "—" (nunca inventamos).

  const CREDENTIAL_ORDER = ['password', 'pin'];

  const CREDENTIAL_KINDS = {
    pin: {
      key: 'pin',
      field: 'pin',
      label: 'PIN',
      badgeOn: 'Con PIN',
      badgeOff: 'Sin PIN',
      column: 'PIN',
      inputType: 'text',
      inputMode: 'numeric',
      maxLength: MAX_PIN,
      min: 4,
      max: 8,
      serverFlag: (client) => client.hasPin,
      filterInput: (input) => { input.value = input.value.replace(/\D+/g, '').slice(0, MAX_PIN); },
      validate: (value) => /^\d{4,8}$/.test(value),
      invalidMsg: 'El PIN debe tener entre 4 y 8 dígitos.',
      placeholder: '4 a 8 dígitos',
      confirmLabel: 'Repetir PIN *',
      hint: 'Sólo números, entre 4 y 8 dígitos.',
      suggestLabel: 'Generar PIN aleatorio',
      generatedLabel: 'PIN generado:',
      copyLabel: 'Copiar PIN',
      copyToast: 'PIN copiado al portapapeles.',
      mismatchMsg: 'Los PINs no coinciden.',
      emptyMessage: 'No hay clientes activos sin PIN conocido.',
      introText: (count) => `Se va a generar un PIN nuevo para ${count} cliente${count === 1 ? '' : 's'} activo${count === 1 ? '' : 's'} sin PIN conocido.`,
      failureToast: (okCount, failCount) => `${okCount} PIN${okCount === 1 ? '' : 's'} generado${okCount === 1 ? '' : 's'}, ${failCount} con error.`,
      generate: () => String(1000 + Math.floor(Math.random() * 9000)),
      note: 'Por seguridad el servidor no devuelve el PIN: no se puede consultar ni mostrar el actual. Sólo podés fijar uno nuevo o quitarlo.',
      removeTitle: 'Quitar PIN',
      removeText: (username) => `¿Quitar el PIN de @${username}? Ese cliente no va a poder iniciar sesión con PIN hasta que le asignes uno nuevo.`,
      removeOk: 'Quitar PIN',
      removeHint: 'Quitar el PIN no borra al cliente: sólo deja de poder iniciar sesión con PIN.',
      title: (username) => `PIN de @${username}`,
      toastSet: 'PIN actualizado.',
      toastRemove: 'PIN quitado.',
      errorSet: 'No se pudo guardar el PIN',
      errorRemove: 'No se pudo quitar el PIN',
      bulkTitle: 'Generar PINs faltantes',
      bulkSubtitle: 'Clientes activos sin PIN conocido.',
      bulkNoun: 'PIN',
      bulkVerb: (count) => `PIN${count === 1 ? '' : 's'}`,
      bulkWarning: (count) => `El servidor no informa has_pin para ${count} de ellos: se tratan como "sin PIN" y se les va a asignar uno nuevo.`,
      resultTitle: (count) => `PINs generados (${count})`,
      doneMessage: (count) => `${count} PIN${count === 1 ? '' : 's'} generado${count === 1 ? '' : 's'}.`,
      printTitle: 'PINs generados',
      printColumn: 'PIN',
      showToggle: false,
    },
    password: {
      key: 'password',
      field: 'password',
      label: 'Contraseña',
      badgeOn: 'Con contraseña',
      badgeOff: 'Sin contraseña',
      column: 'Contraseña',
      inputType: 'password',
      inputMode: 'text',
      maxLength: 64,
      min: 6,
      max: 64,
      serverFlag: (client) => client.hasPassword,
      filterInput: null,
      validate: (value) => typeof value === 'string' && value.length >= 6 && value.length <= 64,
      invalidMsg: 'La contraseña debe tener al menos 6 caracteres (máximo 64).',
      placeholder: 'Mínimo 6 caracteres',
      confirmLabel: 'Repetir contraseña *',
      hint: 'Al menos 6 caracteres. Se guarda hasheada en el servidor.',
      suggestLabel: 'Sugerir contraseña',
      generatedLabel: 'Contraseña sugerida:',
      copyLabel: 'Copiar contraseña',
      copyToast: 'Contraseña copiada al portapapeles.',
      mismatchMsg: 'Las contraseñas no coinciden.',
      emptyMessage: 'No hay clientes activos sin contraseña conocida.',
      introText: (count) => `Se va a generar una contraseña nueva para ${count} cliente${count === 1 ? '' : 's'} activo${count === 1 ? '' : 's'} sin contraseña conocida.`,
      failureToast: (okCount, failCount) => `${okCount} contraseña${okCount === 1 ? '' : 's'} generada${okCount === 1 ? '' : 's'}, ${failCount} con error.`,
      generate: () => randomPassword(10),
      note: 'Por seguridad el servidor no devuelve la contraseña: no se puede consultar ni mostrar la actual. Sólo podés fijar una nueva o quitarla.',
      removeTitle: 'Quitar contraseña',
      removeText: (username) => `¿Quitar la contraseña de @${username}? Ese cliente no va a poder iniciar sesión con usuario y contraseña hasta que le asignes una nueva.`,
      removeOk: 'Quitar contraseña',
      removeHint: 'Quitar la contraseña no borra al cliente: sólo deja de poder iniciar sesión con ella.',
      title: (username) => `Contraseña de @${username}`,
      toastSet: 'Contraseña actualizada.',
      toastRemove: 'Contraseña quitada.',
      errorSet: 'No se pudo guardar la contraseña',
      errorRemove: 'No se pudo quitar la contraseña',
      bulkTitle: 'Generar contraseñas faltantes',
      bulkSubtitle: 'Clientes activos sin contraseña conocida.',
      bulkNoun: 'contraseña',
      bulkVerb: (count) => `contraseña${count === 1 ? '' : 's'}`,
      bulkWarning: (count) => `El servidor no informa has_password para ${count} de ellos: se tratan como "sin contraseña" y se les va a asignar una nueva.`,
      resultTitle: (count) => `Contraseñas generadas (${count})`,
      doneMessage: (count) => `${count} contraseña${count === 1 ? '' : 's'} generada${count === 1 ? '' : 's'}.`,
      printTitle: 'Contraseñas generadas',
      printColumn: 'Contraseña',
      showToggle: true,
    },
  };

  function credentialKind(key) {
    return CREDENTIAL_KINDS[key] || CREDENTIAL_KINDS.pin;
  }

  function credentialKnownMap(key) {
    return key === 'password' ? state.passwordKnown : state.pinKnown;
  }

  function credentialStateOf(client, key) {
    if (!client) return null;
    const map = credentialKnownMap(key);
    if (map.has(client.id)) return map.get(client.id);
    const flag = credentialKind(key).serverFlag(client);
    return typeof flag === 'boolean' ? flag : null;
  }

  function setCredentialKnown(clientId, key, value) {
    credentialKnownMap(key).set(clientId, value);
    const client = state.clients.find((item) => item.id === clientId);
    if (client) {
      if (key === 'password') client.hasPassword = value;
      else client.hasPin = value;
    }
  }

  function credentialBadge(client, key) {
    const kind = credentialKind(key);
    const value = credentialStateOf(client, key);
    if (value === true) {
      return el('span', { class: 'badge badge--ok cli-cred-badge', text: kind.badgeOn });
    }
    if (value === false) {
      return el('span', { class: 'badge badge--warn cli-cred-badge', text: kind.badgeOff });
    }
    return el('span', {
      class: 'muted cli-cred-unknown',
      text: '—',
      attrs: {
        title: `El servidor no informa has_${key}. Usá la acción ${kind.label} para fijarla.`,
      },
    });
  }

  function credentialRow(client, key) {
    const kind = credentialKind(key);
    return el('div', { class: 'cli-cred' }, [
      el('span', { class: 'cli-cred__label', text: kind.label }),
      credentialBadge(client, key),
    ]);
  }

  function credentialsCell(client) {
    const cell = el('td', { class: 'cli-cred-cell' });
    for (const key of CREDENTIAL_ORDER) cell.appendChild(credentialRow(client, key));
    return cell;
  }

  function randomPassword(length = 10) {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    let out = '';
    for (let index = 0; index < length; index += 1) {
      out += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    return out;
  }

  async function copyToClipboard(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch { /* sigue el fallback */ }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
      area.remove();
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  function credentialCandidates(key) {
    return state.clients.filter((client) => client.isActive && credentialStateOf(client, key) !== true);
  }

  function refreshCredBulk() {
    const disabled = !canManage || state.busyAction || state.loading;
    for (const button of [refs.passBulk, refs.pinBulk]) {
      if (!button) continue;
      button.disabled = disabled;
    }
    if (refs.passBulk) {
      refs.passBulk.title = canManage
        ? 'Genera una contraseña nueva para los clientes activos que no tengan contraseña conocida'
        : 'Sin permiso para administrar clientes';
    }
    if (refs.pinBulk) {
      refs.pinBulk.title = canManage
        ? 'Genera un PIN nuevo para los clientes activos que no tengan PIN conocido'
        : 'Sin permiso para administrar clientes';
    }
  }

  // Alias con los nombres previos de la gestión de PIN.
  function refreshPinBulk() {
    refreshCredBulk();
  }

  async function saveClientCredential(client, key, value) {
    const kind = credentialKind(key);
    const payload = {};
    payload[kind.field] = value;
    await ctx.api.put(`/clients/${client.id}`, payload);
    setCredentialKnown(client.id, key, true);
    renderTable();
    refreshCredBulk();
  }

  async function removeClientCredential(client, key) {
    if (!canManage || state.busyAction) return;
    const kind = credentialKind(key);
    const ok = await ctx.ui.confirm({
      title: kind.removeTitle,
      text: kind.removeText(client.username),
      ok: kind.removeOk,
      cancel: 'Cancelar',
    });
    if (!ok) return;
    state.busyAction = true;
    try {
      const payload = {};
      payload[kind.field] = null;
      await ctx.api.put(`/clients/${client.id}`, payload);
      setCredentialKnown(client.id, key, false);
      toast(ctx, kind.toastRemove);
      if (isDemo(ctx)) toast(ctx, 'Modo demo: los cambios no se persisten.', 'info');
    } catch (err) {
      toast(ctx, `${kind.errorRemove}: ${errMsg(err)}`, 'err');
    } finally {
      state.busyAction = false;
      renderTable();
      refreshCredBulk();
    }
  }

  function openCredentialDialog(client, key) {
    if (!canManage) {
      toast(ctx, 'Tu usuario no tiene permiso para administrar clientes.', 'err');
      return;
    }
    const kind = credentialKind(key);
    let seq = 0;
    const nextId = () => `cli-cred-${++seq}-${Date.now() % 1000}`;
    let bodyEl = null;
    let closeDialog = null;
    let inputsVisible = false;

    const body = el('div', { class: 'cli-cred-form' });
    const errorEl = el('div', { class: 'cli-form__error', attrs: { role: 'alert' } });
    errorEl.hidden = true;
    const generatedBox = el('div', { class: 'cli-cred-generated' });
    generatedBox.hidden = true;
    const generatedValue = el('div', { class: 'cli-cred-code mono', text: '' });

    const makeSecretInput = (id, placeholder) => {
      const input = el('input', {
        class: 'input mono cli-cred-input',
        attrs: {
          id,
          type: kind.inputType,
          inputmode: kind.inputMode,
          autocomplete: 'new-password',
          spellcheck: 'false',
          autocapitalize: 'off',
          maxlength: String(kind.maxLength),
          placeholder,
        },
      });
      input.addEventListener('input', () => {
        if (kind.filterInput) kind.filterInput(input);
        errorEl.hidden = true;
        generatedBox.hidden = true;
      });
      return input;
    };

    const secretInput = makeSecretInput(nextId(), kind.placeholder);
    const confirmInput = makeSecretInput(nextId(), `Repetir ${kind.label.toLowerCase()}`);
    const field = (labelText, control, hint) => el('div', { class: 'field' }, [
      el('label', { text: labelText, attrs: { for: control.id } }),
      control,
      hint ? el('span', { class: 'muted cli-cred-hint', text: hint }) : null,
    ]);

    const statusRow = el('div', { class: 'cli-cred-status' }, [
      el('span', { class: 'muted', text: `Estado de ${kind.label.toLowerCase()}:` }),
      credentialBadge(client, key),
    ]);
    const note = el('p', { class: 'muted cli-cred-note', text: kind.note });

    const suggestBtn = el('button', { class: 'btn', text: kind.suggestLabel, attrs: { type: 'button' } });
    const copyBtn = el('button', { class: 'btn btn--sm', text: kind.copyLabel, attrs: { type: 'button' } });
    suggestBtn.addEventListener('click', () => {
      const secret = kind.generate();
      secretInput.value = secret;
      confirmInput.value = secret;
      generatedValue.textContent = secret;
      generatedBox.hidden = false;
      errorEl.hidden = true;
      try { secretInput.focus(); } catch { /* noop */ }
    });
    copyBtn.addEventListener('click', async () => {
      const ok = await copyToClipboard(secretInput.value || generatedValue.textContent);
      toast(ctx, ok ? kind.copyToast : 'No se pudo copiar; anotá el valor manualmente.', ok ? 'ok' : 'err');
    });
    generatedBox.append(
      el('span', { class: 'muted', text: kind.generatedLabel }),
      generatedValue,
      copyBtn,
      el('span', { class: 'muted cli-cred-hint', text: 'Se muestra una sola vez. Copialo ahora y entregáselo al cliente.' }),
    );

    const removeBtn = el('button', { class: 'btn btn--danger', text: kind.removeTitle, attrs: { type: 'button' } });
    removeBtn.addEventListener('click', () => {
      if (typeof closeDialog === 'function') closeDialog();
      setTimeout(() => { void removeClientCredential(client, key); }, 0);
    });

    const fields = el('div', { class: 'cli-cred-fields' }, [
      field(`${kind.label} *`, secretInput, kind.hint),
      field(kind.confirmLabel, confirmInput),
    ]);

    let toggleBtn = null;
    if (kind.showToggle) {
      toggleBtn = el('button', { class: 'btn btn--sm', text: 'Mostrar', attrs: { type: 'button' } });
      toggleBtn.addEventListener('click', () => {
        inputsVisible = !inputsVisible;
        const type = inputsVisible ? 'text' : 'password';
        secretInput.setAttribute('type', type);
        confirmInput.setAttribute('type', type);
        toggleBtn.textContent = inputsVisible ? 'Ocultar' : 'Mostrar';
      });
    }

    body.append(
      statusRow,
      note,
      toggleBtn ? el('div', { class: 'cli-cred-toggle' }, [toggleBtn]) : '',
      fields,
      suggestBtn,
      generatedBox,
      el('div', { class: 'cli-cred-remove' }, [
        removeBtn,
        el('span', { class: 'muted cli-cred-hint', text: kind.removeHint }),
      ]),
      errorEl,
    );

    openModal(ctx, {
      title: kind.title(client.username),
      subtitle: client.fullName || client.username,
      width: 'min(600px, calc(100vw - 48px))',
      build(elBody, close) {
        bodyEl = elBody;
        closeDialog = close;
        elBody.appendChild(body);
        attachEnterSubmit(elBody);
        try { secretInput.focus(); } catch { /* noop */ }
      },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close(false) },
        {
          label: `Guardar ${kind.label}`,
          kind: 'primary',
          onClick: async (close) => {
            const secret = secretInput.value;
            const confirmSecret = confirmInput.value;
            if (!kind.validate(secret)) {
              setText(errorEl, kind.invalidMsg);
              errorEl.hidden = false;
              try { secretInput.focus(); } catch { /* noop */ }
              return;
            }
            if (secret !== confirmSecret) {
              setText(errorEl, kind.mismatchMsg);
              errorEl.hidden = false;
              try { confirmInput.focus(); } catch { /* noop */ }
              return;
            }
            errorEl.hidden = true;
            modalBusy(bodyEl, true);
            try {
              await saveClientCredential(client, key, secret);
              toast(ctx, kind.toastSet);
              if (isDemo(ctx)) toast(ctx, 'Modo demo: los cambios no se persisten.', 'info');
              close(true);
            } catch (err) {
              setText(errorEl, `${kind.errorSet}: ${errMsg(err)}`);
              errorEl.hidden = false;
              toast(ctx, `${kind.errorSet}: ${errMsg(err)}`, 'err');
            } finally {
              modalBusy(bodyEl, false);
            }
          },
        },
      ],
    });
  }

  function openBulkCredentialDialog(key) {
    if (!canManage || state.busyAction) return;
    const kind = credentialKind(key);
    const candidates = credentialCandidates(key);
    if (!candidates.length) {
      toast(ctx, kind.emptyMessage, 'info');
      return;
    }
    const unknown = candidates.filter((client) => credentialStateOf(client, key) === null).length;
    const results = [];
    const failures = [];
    let running = false;
    let finished = false;
    let bodyEl = null;
    let bulkPrimary = null;
    let printTimer = 0;

    const intro = el('div', { class: 'cli-cred-bulk-intro' });
    intro.appendChild(el('p', { text: kind.introText(candidates.length) }));
    if (unknown) {
      intro.appendChild(el('p', { class: 'cli-cred-warning', text: kind.bulkWarning(unknown) }));
    }
    intro.appendChild(el('p', {
      class: 'muted cli-cred-note',
      text: 'Se muestran una sola vez al final; no cierres este diálogo durante el proceso.',
    }));

    const list = el('div', { class: 'cli-cred-bulk-list' });
    for (const client of candidates) {
      list.appendChild(el('div', { class: 'cli-cred-bulk-row' }, [
        el('span', { class: 'mono', text: `@${client.username}` }),
        el('span', { class: 'muted', text: client.fullName || '' }),
        credentialBadge(client, key),
      ]));
    }

    const progress = el('div', { class: 'cli-cred-progress' });
    progress.hidden = true;
    const progressText = el('span', { class: 'muted', text: 'Generando…' });
    const bar = el('div', { class: 'cli-cred-progress__bar' });
    const fill = el('div', { class: 'cli-cred-progress__fill' });
    bar.appendChild(fill);
    progress.append(progressText, bar);

    const resultsBox = el('div', { class: 'cli-cred-results' });
    resultsBox.hidden = true;
    const bulkBody = el('div', { class: 'cli-cred-bulk' }, [intro, list, progress, resultsBox]);

    function setProgress(done, total) {
      setText(progressText, `Generando ${kind.bulkNoun}s… ${done} / ${total}`);
      const pct = total ? Math.round((done / total) * 100) : 0;
      fill.style.width = `${pct}%`;
    }

    function buildResultTable() {
      const table = el('table', { class: 'cli-cred-table' });
      const thead = el('thead');
      thead.appendChild(el('tr', {}, [
        el('th', { text: 'Cliente' }),
        el('th', { text: 'Usuario' }),
        el('th', { class: 'cli-cred-table__secret', text: kind.printColumn }),
      ]));
      const tbody = el('tbody');
  tbody.dataset.i18nSkip = '1';
      for (const item of results) {
        tbody.appendChild(el('tr', {}, [
          el('td', { text: item.client.fullName || item.client.username }),
          el('td', { class: 'mono', text: `@${item.client.username}` }),
          el('td', { class: 'cli-cred-table__secret mono', text: item.secret }),
        ]));
      }
      table.append(thead, tbody);
      return table;
    }

    function buildCopyText() {
      const lines = [`Cliente\tUsuario\t${kind.printColumn}`];
      for (const item of results) {
        lines.push(`${item.client.fullName || item.client.username}\t${item.client.username}\t${item.secret}`);
      }
      return lines.join('\n');
    }

    function printResults() {
      const container = el('div', { class: 'cli-cred-print' });
      container.appendChild(el('h1', { text: kind.printTitle }));
      container.appendChild(el('p', {
        text: `${new Date().toLocaleString('es-MX')} · ${results.length} cliente${results.length === 1 ? '' : 's'}`,
      }));
      container.appendChild(buildResultTable());
      container.appendChild(el('p', {
        class: 'cli-cred-hint',
        text: 'Estos datos no se vuelven a mostrar. Entregalos a cada cliente.',
      }));
      document.body.appendChild(container);
      const remove = () => {
        try { container.remove(); } catch { /* ya quitado */ }
      };
      try {
        if (typeof window !== 'undefined' && typeof window.print === 'function') {
          window.addEventListener('afterprint', remove, { once: true });
          window.print();
        } else {
          remove();
        }
      } catch {
        remove();
      }
      printTimer = later(remove, 6000);
    }

    function showResults() {
      progress.hidden = true;
      resultsBox.hidden = false;
      resultsBox.textContent = '';
      resultsBox.appendChild(el('h3', { class: 'cli-cred-results__title', text: kind.resultTitle(results.length) }));
      resultsBox.appendChild(el('p', {
        class: 'cli-cred-warning',
        text: 'Se muestran una sola vez. Copiá o imprimí esta tabla antes de cerrar.',
      }));
      if (results.length) resultsBox.appendChild(buildResultTable());
      if (failures.length) {
        resultsBox.appendChild(el('h4', {
          class: 'cli-cred-results__title',
          text: `No se pudieron generar (${failures.length})`,
        }));
        const failList = el('div', { class: 'cli-cred-bulk-list' });
        for (const item of failures) {
          failList.appendChild(el('div', { class: 'cli-cred-bulk-row' }, [
            el('span', { class: 'mono', text: `@${item.client.username}` }),
            el('span', { class: 'muted', text: item.error }),
          ]));
        }
        resultsBox.appendChild(failList);
      }
      const buttonsRow = el('div', { class: 'cli-cred-result-actions' });
      const copyBtn = el('button', { class: 'btn btn--sm', text: 'Copiar tabla', attrs: { type: 'button' } });
      copyBtn.disabled = !results.length;
      copyBtn.addEventListener('click', async () => {
        const ok = await copyToClipboard(buildCopyText());
        toast(ctx, ok ? 'Tabla copiada al portapapeles.' : 'No se pudo copiar la tabla.', ok ? 'ok' : 'err');
      });
      const printBtn = el('button', { class: 'btn btn--sm', text: 'Imprimir', attrs: { type: 'button' } });
      printBtn.disabled = !results.length;
      printBtn.addEventListener('click', () => {
        try { printResults(); } catch (err) { console.error('[clientes] imprimir credenciales', err); }
      });
      buttonsRow.append(copyBtn, printBtn);
      resultsBox.appendChild(buttonsRow);
      if (failures.length) {
        toast(ctx, kind.failureToast(results.length, failures.length), 'err');
      } else {
        toast(ctx, kind.doneMessage(results.length));
      }
      if (isDemo(ctx)) toast(ctx, 'Modo demo: los cambios no se persisten.', 'info');
    }

    async function run() {
      if (running) return;
      running = true;
      intro.hidden = true;
      list.hidden = true;
      progress.hidden = false;
      resultsBox.hidden = true;
      setProgress(0, candidates.length);
      if (bulkPrimary) bulkPrimary.disabled = true;
      const used = new Set();
      for (let index = 0; index < candidates.length; index += 1) {
        if (state.disposed) break;
        if (bodyEl && typeof bodyEl.isConnected === 'boolean' && !bodyEl.isConnected) break;
        const client = candidates[index];
        let secret = kind.generate();
        let attempts = 0;
        while (used.has(secret) && attempts < 20) {
          secret = kind.generate();
          attempts += 1;
        }
        used.add(secret);
        try {
          const payload = {};
          payload[kind.field] = secret;
          await ctx.api.put(`/clients/${client.id}`, payload);
          results.push({ client, secret });
          setCredentialKnown(client.id, key, true);
        } catch (err) {
          failures.push({ client, error: errMsg(err) });
        }
        setProgress(index + 1, candidates.length);
      }
      running = false;
      finished = true;
      if (state.disposed) return;
      if (bodyEl && typeof bodyEl.isConnected === 'boolean' && !bodyEl.isConnected) return;
      renderTable();
      refreshCredBulk();
      showResults();
      if (bulkPrimary) {
        bulkPrimary.disabled = false;
        setText(bulkPrimary, 'Cerrar');
      }
    }

    openModal(ctx, {
      title: kind.bulkTitle,
      subtitle: kind.bulkSubtitle,
      width: 'min(760px, calc(100vw - 48px))',
      build(elBody) {
        bodyEl = elBody;
        elBody.appendChild(bulkBody);
      },
      actions: [
        {
          label: 'Cancelar',
          kind: 'ghost',
          onClick: (close) => {
            if (running) return false;
            close(false);
            return false;
          },
        },
        {
          label: `Generar ${candidates.length} ${kind.bulkVerb(candidates.length)}`,
          kind: 'primary',
          onClick: (close) => {
            if (running) return false;
            if (finished) { close(false); return false; }
            void run();
            return false;
          },
        },
      ],
    });

    const dialog = bodyEl && bodyEl.closest ? bodyEl.closest('.dialog') : null;
    bulkPrimary = dialog ? dialog.querySelector('.dialog__foot .btn--primary') : null;
    void printTimer;
  }

  // Aliases con los nombres usados por la UI de PIN previa.
  function openPinDialog(client) {
    openCredentialDialog(client, 'pin');
  }

  function openBulkPinDialog() {
    openBulkCredentialDialog('pin');
  }

  function openPasswordDialog(client) {
    openCredentialDialog(client, 'password');
  }

  function openBulkPasswordDialog() {
    openBulkCredentialDialog('password');
  }


  function buildRow(client) {
    const tr = el('tr', { class: client.isActive ? '' : 'cli-row--off' });

    tr.appendChild(el('td', { class: 'cli-name' }, [
      el('div', { text: client.fullName || client.username || `Cliente ${client.id}` }),
      client.fullName ? el('div', { class: 'cli-username mono', text: `@${client.username}` }) : null,
    ]));
    tr.appendChild(el('td', { class: 'mono cli-username', text: `@${client.username || '—'}` }));
    tr.appendChild(el('td', {}, [
      el('span', { class: 'badge cli-tier', text: tierLabel(client.tier) }),
    ]));
    tr.appendChild(el('td', { class: 'cli-money mono', text: state.fmt.money(client.balance) }));
    tr.appendChild(el('td', { class: 'cli-money mono', text: state.fmt.int(client.points) }));
    tr.appendChild(el('td', {}, [
      client.isActive
        ? el('span', { class: 'badge badge--ok', text: 'Activo' })
        : el('span', { class: 'badge badge--err', text: 'Inactivo' }),
    ]));
    tr.appendChild(credentialsCell(client));
    tr.appendChild(el('td', {}, [expiryCell(client)]));

    const actions = el('td', { class: 'cli-actions' });
    const pinBtn = rowButton('PIN', '', () => openPinDialog(client));
    pinBtn.disabled = !canManage;
    pinBtn.title = canManage ? 'Gestionar PIN del cliente' : 'Sin permiso para administrar clientes';
    actions.appendChild(pinBtn);
    const passBtn = rowButton('Contraseña', '', () => openPasswordDialog(client));
    passBtn.disabled = !canManage;
    passBtn.title = canManage ? 'Gestionar contraseña del cliente' : 'Sin permiso para administrar clientes';
    actions.appendChild(passBtn);
    const toggleBtn = rowButton(
      client.isActive ? 'Desactivar' : 'Activar',
      client.isActive ? 'btn--danger' : '',
      () => void toggleClientActive(client),
    );
    toggleBtn.disabled = !canManage;
    toggleBtn.title = canManage
      ? (client.isActive ? 'Desactivar el acceso del cliente' : 'Volver a activar el cliente')
      : 'Sin permiso para administrar clientes';
    actions.appendChild(toggleBtn);
    actions.appendChild(rowButton(
      'Recargar',
      canMoney ? '' : 'hidden',
      () => openAmount(client, 'in'),
    ));
    actions.appendChild(rowButton('Historial', '', () => openHistory(client)));
    actions.appendChild(rowButton('⋯', '', () => openActions(client)));
    tr.appendChild(actions);

    return tr;
  }

  function renderTable() {
    const tbody = refs.tbody;
    if (!tbody) return;
    tbody.textContent = '';

    const total = state.filtered.length;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (state.page >= pages) state.page = pages - 1;
    const start = state.page * PAGE_SIZE;
    const slice = state.filtered.slice(start, start + PAGE_SIZE);

    const fragment = document.createDocumentFragment();
    for (const client of slice) fragment.appendChild(buildRow(client));
    tbody.appendChild(fragment);

    if (refs.count) {
      setText(
        refs.count,
        state.clients.length
          ? `${state.fmt.int(state.filtered.length)} de ${state.fmt.int(state.clients.length)} clientes`
          : '—',
      );
    }

    if (refs.footInfo) {
      if (!total) {
        setText(refs.footInfo, 'Sin resultados');
      } else {
        setText(
          refs.footInfo,
          `Mostrando ${state.fmt.int(start + 1)}–${state.fmt.int(Math.min(start + PAGE_SIZE, total))} de ${state.fmt.int(total)}`,
        );
      }
    }
    if (refs.page) setText(refs.page, `${state.fmt.int(state.page + 1)} / ${state.fmt.int(pages)}`);
    refreshPinBulk();
  }

  function renderPager() {
    const total = state.filtered.length;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (refs.prev) refs.prev.disabled = state.page <= 0;
    if (refs.next) refs.next.disabled = state.page >= pages - 1;
  }

  function renderState() {
    const hasRows = state.filtered.length > 0;
    const searching = Boolean(state.search.trim()) || state.filter !== 'all';

    if (refs.table) refs.table.hidden = !hasRows || state.loading || Boolean(state.error);
    setHidden(refs.loading, !state.loading);
    setHidden(refs.error, !state.error);
    setHidden(refs.empty, Boolean(state.loading) || Boolean(state.error) || hasRows);

    if (refs.errorText && state.error) setText(refs.errorText, state.error);
    if (refs.emptyText) {
      setText(
        refs.emptyText,
        searching
          ? 'Ningún cliente coincide con la búsqueda o el filtro aplicado.'
          : 'Todavía no hay clientes registrados. Usá "Nuevo cliente" para dar de alta el primero.',
      );
    }
  }

  function readImageAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
      reader.readAsDataURL(file);
    });
  }

  async function uploadClientAvatar(clientId, file) {
    if (isDemo(ctx)) return readImageAsDataUrl(file);
    const form = new FormData();
    form.append('file', file, file.name || 'avatar.png');
    const token = ctx && ctx.api && typeof ctx.api.token === 'string' ? ctx.api.token : '';
    const response = await fetch(`/api/clients/${clientId}/avatar`, {
      method: 'POST',
      headers: { 'X-Host-Token': token, Accept: 'application/json' },
      body: form,
    });
    let data = {};
    try { data = await response.json(); } catch (_err) { data = {}; }
    if (!response.ok) {
      throw new Error((data && data.detail) || `No se pudo subir la foto (HTTP ${response.status}).`);
    }
    return toStr(data.avatar_path || data.path || data.url || '');
  }

  async function loadClientAvatarInto(img, client) {
    if (!img || !client || !client.avatarPath) return;
    const path = client.avatarPath;
    if (/^(data:|https?:|\/)/i.test(path)) {
      img.src = path;
      return;
    }
    try {
      const token = ctx && ctx.api && typeof ctx.api.token === 'string' ? ctx.api.token : '';
      const response = await fetch(`/api/clients/${client.id}/avatar`, {
        headers: { 'X-Host-Token': token, Accept: 'image/*' },
      });
      if (!response.ok) return;
      const blob = await response.blob();
      img.src = URL.createObjectURL(blob);
    } catch (_err) { /* sin foto visible */ }
  }

  /* ── modal: crear / editar cliente ────────────────────────────────────── */

  function openClientForm(client = null) {
    const editing = Boolean(client && client.id);
    let bodyEl = null;
    let seq = 0;
    let pendingAvatarFile = null;
    let pendingAvatarData = '';
    let removeAvatar = false;
    const nextId = () => `cli-f-${++seq}-${Date.now() % 1000}`;

    const form = el('div', { class: 'cli-form' });
    const errorEl = el('div', { class: 'cli-form__error', attrs: { role: 'alert' } });

    const makeText = (id, value, maxLength, placeholder, type = 'text') => el('input', {
      class: 'input',
      attrs: {
        id,
        type,
        maxlength: maxLength,
        placeholder,
        autocomplete: 'off',
        spellcheck: 'false',
      },
      on: {},
    });

    const usernameId = nextId();
    const usernameInput = makeText(usernameId, client ? client.username : '', MAX_USERNAME, 'ej. juanperez');
    if (client) usernameInput.value = client.username;

    const fullNameId = nextId();
    const fullNameInput = makeText(fullNameId, '', MAX_FULLNAME, 'Nombre y apellido');
    if (client) fullNameInput.value = client.fullName;

    const emailId = nextId();
    const emailInput = makeText(emailId, '', MAX_EMAIL, 'correo@dominio.com', 'email');
    if (client) emailInput.value = client.email;

    const phoneId = nextId();
    const phoneInput = makeText(phoneId, '', MAX_PHONE, 'Teléfono (opcional)', 'tel');
    if (client) phoneInput.value = client.phone;

    const passwordId = nextId();
    const passwordInput = makeText(passwordId, '', 80, editing ? 'Nueva contraseña (opcional)' : 'Mínimo 4 caracteres (opcional)', 'password');
    passwordInput.setAttribute('autocomplete', 'new-password');
    const passwordWrap = el('div', { class: 'cli-secret' }, [passwordInput]);
    const passwordToggle = el('button', { class: 'btn btn--sm cli-secret__toggle', text: 'Mostrar', attrs: { type: 'button' } });
    passwordToggle.addEventListener('click', () => {
      const visible = passwordInput.type === 'text';
      passwordInput.type = visible ? 'password' : 'text';
      passwordToggle.textContent = visible ? 'Mostrar' : 'Ocultar';
    });
    passwordWrap.appendChild(passwordToggle);
    const hasPassword = editing && client.hasPassword === true;
    let passwordChangeBtn = null;
    if (hasPassword) {
      passwordInput.disabled = true;
      passwordInput.placeholder = '•••• (definida)';
      passwordToggle.hidden = true;
      passwordChangeBtn = el('button', { class: 'btn btn--sm cli-secret__change', text: 'Cambiar contraseña', attrs: { type: 'button' } });
      passwordChangeBtn.addEventListener('click', () => {
        passwordInput.disabled = false;
        passwordInput.placeholder = 'Nueva contraseña';
        passwordInput.value = '';
        passwordToggle.hidden = false;
        passwordChangeBtn.hidden = true;
        try { passwordInput.focus(); } catch { /* noop */ }
      });
      passwordWrap.appendChild(passwordChangeBtn);
    }

    const pinId = nextId();
    const pinInput = makeText(pinId, '', MAX_PIN, editing ? '•••• (definida)' : '4 a 8 dígitos (opcional)');
    pinInput.setAttribute('inputmode', 'numeric');
    const pinWrap = el('div', { class: 'cli-secret' }, [pinInput]);
    const hasPin = editing && client.hasPin === true;
    let pinChangeBtn = null;
    if (hasPin) {
      pinInput.disabled = true;
      pinChangeBtn = el('button', { class: 'btn btn--sm cli-secret__change', text: 'Cambiar PIN', attrs: { type: 'button' } });
      pinChangeBtn.addEventListener('click', () => {
        pinInput.disabled = false;
        pinInput.placeholder = 'Nuevo PIN (4 a 8 dígitos)';
        pinInput.value = '';
        pinChangeBtn.hidden = true;
        try { pinInput.focus(); } catch { /* noop */ }
      });
      pinWrap.appendChild(pinChangeBtn);
    }

    const activeId = nextId();
    const activeInput = el('input', { attrs: { id: activeId, type: 'checkbox' } });
    activeInput.checked = client ? client.isActive !== false : true;
    const activeText = el('span', { class: 'cli-switch__text', text: activeInput.checked ? 'Cliente activo' : 'Cliente inactivo' });
    const activeSwitch = el('label', { class: 'cli-switch', attrs: { for: activeId } }, [
      activeInput,
      el('span', { class: 'cli-switch__track' }),
      activeText,
    ]);
    activeInput.addEventListener('change', () => {
      activeText.textContent = activeInput.checked ? 'Cliente activo' : 'Cliente inactivo';
    });

    const tierId = nextId();
    const tierSelect = el('select', { class: 'input', attrs: { id: tierId } });
    for (const tier of state.tiers) {
      const option = el('option', { text: tier.label, attrs: { value: tier.value } });
      if (client && client.tier === tier.value) option.selected = true;
      tierSelect.appendChild(option);
    }
    if (client && !state.tiers.some((t) => t.value === client.tier)) {
      tierSelect.appendChild(el('option', { text: client.tier, attrs: { value: client.tier } }));
      tierSelect.value = client.tier;
    }

    const expiryEnabledId = nextId();
    const expiryEnabledInput = el('input', { attrs: { id: expiryEnabledId, type: 'checkbox' } });
    expiryEnabledInput.checked = editing && parseTime(client.membershipExpiresAt) !== null;
    const expiryToggle = el('label', { class: 'cli-expiry__toggle', attrs: { for: expiryEnabledId } }, [
      expiryEnabledInput,
      el('span', { text: 'Con caducidad (membresía temporal)' }),
    ]);

    const expiryId = nextId();
    const expiryInput = el('input', { class: 'input', attrs: { id: expiryId, type: 'datetime-local' } });
    if (expiryEnabledInput.checked) expiryInput.value = isoToDateTimeInput(client.membershipExpiresAt);

    const calcAmount = el('input', {
      class: 'input cli-expiry__calc-amount',
      attrs: { type: 'number', min: '1', step: '1', value: '1' },
    });
    const calcUnit = el('select', { class: 'input cli-expiry__calc-unit' });
    for (const [value, label] of [['days', 'Días'], ['weeks', 'Semanas'], ['months', 'Meses'], ['years', 'Años']]) {
      calcUnit.appendChild(el('option', { text: label, attrs: { value } }));
    }
    const calcApply = el('button', { class: 'btn btn--sm', text: 'Aplicar', attrs: { type: 'button' } });
    const expiryStatus = el('p', { class: 'cli-expiry__status', text: '' });
    /* foto de perfil */
    let avatarPath = client ? client.avatarPath : '';
    const photoImg = el('img', { class: 'cli-photo__img', attrs: { alt: 'Foto de perfil' } });
    const photoEmpty = el('div', { class: 'cli-photo__empty', text: 'Sin foto' });
    const photoPreview = el('div', { class: 'cli-photo__preview' }, [photoEmpty, photoImg]);
    const photoStatus = el('p', { class: 'cli-photo__status', text: avatarPath ? 'Foto cargada.' : 'Sin foto de perfil.' });
    const photoFile = el('input', { attrs: { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: 'hidden' } });
    const photoChoose = el('button', { class: 'btn btn--sm', text: 'Buscar foto', attrs: { type: 'button' } });
    const photoUpload = el('button', { class: 'btn btn--sm', text: 'Subir foto', attrs: { type: 'button' } });
    const photoRemove = el('button', { class: 'btn btn--sm btn--ghost', text: 'Quitar foto', attrs: { type: 'button' } });
    const photoActions = el('div', { class: 'cli-photo__actions' }, [photoChoose, photoUpload, photoRemove, photoFile]);

    function renderPhoto() {
      const data = pendingAvatarData || (/^(data:|https?:|\/)/i.test(avatarPath) ? avatarPath : '');
      if (data) {
        photoImg.src = data;
        photoImg.hidden = false;
        photoEmpty.hidden = true;
      } else if (avatarPath && editing) {
        photoImg.hidden = false;
        photoEmpty.hidden = true;
        void loadClientAvatarInto(photoImg, { id: client.id, avatarPath });
      } else {
        photoImg.hidden = true;
        photoImg.removeAttribute('src');
        photoEmpty.hidden = false;
      }
    }

    async function pickPhotoFile(file) {
      if (!file) return;
      if (!/^image\/(png|jpe?g|webp|gif)$/i.test(file.type || '')) {
        photoStatus.textContent = 'Formato no permitido. Usá PNG, JPG, WEBP o GIF.';
        return;
      }
      if (file.size > 4 * 1024 * 1024) {
        photoStatus.textContent = 'La foto supera el máximo de 4 MB.';
        return;
      }
      try {
        pendingAvatarData = await readImageAsDataUrl(file);
        pendingAvatarFile = file;
        removeAvatar = false;
        photoStatus.textContent = 'Foto lista para guardar.';
        renderPhoto();
      } catch (err) {
        photoStatus.textContent = err && err.message ? err.message : 'No se pudo leer la foto.';
      }
    }
    const openPhotoPicker = () => { try { photoFile.click(); } catch { /* noop */ } };
    photoChoose.addEventListener('click', openPhotoPicker);
    photoUpload.addEventListener('click', openPhotoPicker);
    photoFile.addEventListener('change', () => {
      const file = photoFile.files && photoFile.files[0] ? photoFile.files[0] : null;
      photoFile.value = '';
      if (file) void pickPhotoFile(file);
    });
    photoRemove.addEventListener('click', () => {
      pendingAvatarFile = null;
      pendingAvatarData = '';
      avatarPath = '';
      removeAvatar = true;
      photoImg.hidden = true;
      photoImg.removeAttribute('src');
      photoEmpty.hidden = false;
      photoStatus.textContent = 'Foto quitada. Guardá los cambios para aplicarlo.';
    });
    const photoSection = el('section', { class: 'cli-photo' }, [
      el('div', { class: 'cli-photo__head' }, [
        el('h3', { class: 'cli-photo__title', text: 'Foto de perfil' }),
        el('span', { class: 'cli-form__hint', text: 'Opcional. PNG, JPG, WEBP o GIF; máximo 4 MB.' }),
      ]),
      el('div', { class: 'cli-photo__body' }, [photoPreview, el('div', { class: 'cli-photo__side' }, [photoActions, photoStatus])]),
    ]);

    const field = (labelText, control, hint) => el('div', { class: 'field' }, [
      el('label', { text: labelText, attrs: { for: control.id } }),
      control,
      hint ? el('span', { class: 'cli-form__hint', text: hint }) : null,
    ]);
    const expiryBlock = el('div', { class: 'cli-expiry__block' }, [
      el('div', { class: 'cli-form__row' }, [
        field('Fecha de caducidad', expiryInput, 'Fecha y hora en que deja de estar vigente la membresía.'),
        el('div', { class: 'field' }, [
          el('span', { class: 'cli-expiry__label', text: 'Calcular desde ahora' }),
          el('div', { class: 'cli-expiry__calc' }, [calcAmount, calcUnit, calcApply]),
          expiryStatus,
        ]),
      ]),
    ]);

    function setExpiryVisible(visible) {
      expiryBlock.hidden = !visible;
      if (visible && !expiryInput.value) {
        const base = new Date();
        base.setDate(base.getDate() + 30);
        expiryInput.value = isoToDateTimeInput(base.toISOString());
      }
    }
    expiryEnabledInput.addEventListener('change', () => {
      setExpiryVisible(expiryEnabledInput.checked);
      expiryStatus.textContent = '';
    });
    calcApply.addEventListener('click', () => {
      const amount = Number(calcAmount.value);
      if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(amount)) {
        expiryStatus.textContent = 'Ingresá una cantidad entera mayor a 0.';
        calcAmount.focus();
        return;
      }
      const now = new Date();
      const next = addCalendarUnits(now, amount, calcUnit.value);
      expiryInput.value = isoToDateTimeInput(next.toISOString());
      expiryStatus.textContent = `Fecha calculada desde ahora: ${next.toLocaleString('es-MX')}.`;
    });


    const row1 = el('div', { class: 'cli-form__row' }, [
      field('Usuario *', usernameInput, 'Sin espacios. Letras, números, punto, guion y guion bajo.'),
      field('Nivel (tier)', tierSelect),
    ]);
    const row2 = el('div', { class: 'cli-form__row' }, [
      field('Nombre completo', fullNameInput),
      field('Email', emailInput),
    ]);
    const row3 = el('div', { class: 'cli-form__row' }, [
      field('Teléfono', phoneInput),
      field('Contraseña', passwordWrap, 'Con esto el cliente inicia sesión en el bloqueo (usuario + contraseña). Mínimo 4 caracteres.'),
    ]);
    const row4 = el('div', { class: 'cli-form__row cli-form__row--single' }, [
      field('PIN de acceso', pinWrap, 'PIN corto para acceso rápido (4-8 dígitos). Es distinto de la contraseña.'),
    ]);
    const row5 = el('div', { class: 'cli-form__row cli-form__row--single' }, [
      field('Estado del cliente', activeSwitch, 'Los clientes inactivos no pueden iniciar sesión.'),
    ]);

    if (editing) {
      form.appendChild(el('div', { class: 'cli-client-brief' }, [
        el('div', {}, [
          el('div', { class: 'cli-client-brief__name', text: client.fullName || client.username }),
          el('div', {
            class: 'cli-client-brief__meta mono',
            text: `@${client.username} · saldo ${state.fmt.money(client.balance)} · ${state.fmt.int(client.points)} pts`,
          }),
        ]),
      ]));
    }
    form.appendChild(photoSection);
    form.appendChild(row1);
    form.appendChild(row2);
    form.appendChild(row3);
    form.appendChild(row4);
    form.appendChild(row5);
    form.appendChild(expiryToggle);
    form.appendChild(expiryBlock);
    form.appendChild(errorEl);
    setExpiryVisible(expiryEnabledInput.checked);

    openModal(ctx, {
      title: editing ? 'Editar cliente' : 'Nuevo cliente',
      subtitle: editing ? 'Los cambios se guardan con PUT /clients/{id}.' : 'El cliente se crea con POST /clients/.',
      width: 'min(720px, calc(100vw - 48px))',
      build(body) {
        bodyEl = body;
        body.appendChild(form);
        attachEnterSubmit(body);
        renderPhoto();
        try { usernameInput.focus(); } catch { /* noop */ }
      },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close(false) },
        {
          label: editing ? 'Guardar cambios' : 'Crear cliente',
          kind: 'primary',
          onClick: async (close) => {
            const username = usernameInput.value.trim();
            const fullName = fullNameInput.value.trim();
            const email = emailInput.value.trim();
            const phone = phoneInput.value.trim();
            const password = passwordInput.disabled ? '' : passwordInput.value.trim();
            const pin = pinInput.disabled ? '' : pinInput.value.trim();
            const tier = tierSelect.value;
            const expiryOn = expiryEnabledInput.checked;
            const expiresIso = expiryOn ? dateTimeInputToIso(expiryInput.value) : null;
            if (expiryOn) {
              if (!expiresIso) {
                setText(errorEl, 'Indicá una fecha y hora de caducidad válidas.');
                return;
              }
              if (new Date(expiresIso).getTime() <= Date.now()) {
                setText(errorEl, 'La fecha de caducidad debe ser futura.');
                return;
              }
            }
            const isActive = activeInput.checked;

            const duplicate = state.clients.some((item) => item.username.toLowerCase() === username.toLowerCase()
              && (!editing || item.id !== client.id));
            if (duplicate) {
              setText(errorEl, 'Ese usuario ya está en uso.');
              return;
            }
            const problem = validateClientPayload({ username, fullName, email, phone, password, pin });
            if (problem) {
              setText(errorEl, problem);
              return;
            }
            if (!tier) {
              setText(errorEl, 'Seleccioná un nivel.');
              return;
            }
            setText(errorEl, '');

            const payload = {
              username,
              full_name: fullName || null,
              email: email || null,
              phone: phone || null,
              tier,
              is_active: isActive,
              membership_expires_at: expiresIso,
            };
            if (password) payload.password = password;
            if (pin) payload.pin = pin;
            if (removeAvatar) payload.avatar_path = null;
            else if (avatarPath && !pendingAvatarFile) payload.avatar_path = avatarPath;

            modalBusy(bodyEl, true);
            try {
              const saved = editing
                ? await ctx.api.put(`/clients/${client.id}`, payload)
                : await ctx.api.post('/clients/', payload);
              const clientId = editing ? client.id : toNum(saved && (saved.id || (saved.client && saved.client.id)), 0);
              if (pendingAvatarFile && clientId) {
                try {
                  const uploaded = await uploadClientAvatar(clientId, pendingAvatarFile);
                  const path = uploaded || (isDemo(ctx) ? pendingAvatarData : '');
                  avatarPath = path;
                  if (path) await ctx.api.put(`/clients/${clientId}`, { avatar_path: path });
                } catch (err) {
                  if (isDemo(ctx)) {
                    avatarPath = pendingAvatarData;
                    try { await ctx.api.put(`/clients/${clientId}`, { avatar_path: avatarPath }); } catch { /* sin foto */ }
                    toast(ctx, 'Endpoint de foto no disponible: se guarda una vista previa local en demo.', 'info');
                  } else {
                    toast(ctx, `No se pudo subir la foto: ${errMsg(err)}`, 'err');
                  }
                }
              }
              if (!editing && clientId && isActive === false) {
                try { await ctx.api.put(`/clients/${clientId}`, { is_active: false }); } catch { /* queda activo */ }
              }
              toast(ctx, editing ? 'Cambios guardados.' : 'Cliente creado.');
              if (isDemo(ctx)) toast(ctx, 'Modo demo: los cambios no se persisten.', 'info');
              close(true);
              await loadClients({ silent: true });
            } catch (err) {
              setText(errorEl, errMsg(err));
            } finally {
              modalBusy(bodyEl, false);
            }
          },
        },
      ],
    });
  }

  async function toggleClientActive(client) {
    if (!canManage || state.busyAction) return;
    const next = !client.isActive;
    if (!next) {
      const ok = await ctx.ui.confirm({
        title: `Desactivar a ${client.fullName || client.username}`,
        text: 'El cliente no va a poder iniciar sesión hasta que lo actives de nuevo. ¿Continuar?',
        ok: 'Desactivar',
      });
      if (!ok) return;
    }
    state.busyAction = true;
    try {
      await ctx.api.put(`/clients/${client.id}`, { is_active: next });
      client.isActive = next;
      toast(ctx, next ? 'Cliente activado.' : 'Cliente desactivado.');
      renderTable();
    } catch (err) {
      toast(ctx, `No se pudo cambiar el estado: ${errMsg(err)}`, 'err');
    } finally {
      state.busyAction = false;
    }
  }

  function validateClientPayload({ username, fullName, email, phone, password, pin }) {
    if (!username) return 'El usuario es obligatorio.';
    if (username.length > MAX_USERNAME) return `El usuario no puede superar ${MAX_USERNAME} caracteres.`;
    if (/\s/.test(username)) return 'El usuario no puede tener espacios.';
    if (!/^[A-Za-z0-9._-]+$/.test(username)) return 'Usuario: solo letras, números, punto, guion y guion bajo.';
    if (fullName.length > MAX_FULLNAME) return `El nombre no puede superar ${MAX_FULLNAME} caracteres.`;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'El email no tiene un formato válido.';
    if (email.length > MAX_EMAIL) return `El email no puede superar ${MAX_EMAIL} caracteres.`;
    if (phone.length > MAX_PHONE) return `El teléfono no puede superar ${MAX_PHONE} caracteres.`;
    if (pin && !/^\d{4,8}$/.test(pin)) return 'El PIN debe tener entre 4 y 8 dígitos.';
    if (password && password.length < 4) return 'La contraseña debe tener al menos 4 caracteres.';
    return '';
  }

  /* ── modal: recargar / descontar saldo ────────────────────────────────── */

  function openAmount(client, mode) {
    const isOut = mode === 'out';
    let bodyEl = null;
    let seq = 0;
    let submitButton = null;
    const nextId = () => `cli-a-${++seq}-${Date.now() % 1000}`;

    const amountId = nextId();
    const amountInput = el('input', {
      class: 'input',
      attrs: {
        id: amountId,
        type: 'number',
        min: '0.01',
        step: '0.01',
        inputmode: 'decimal',
        placeholder: '0.00',
      },
    });

    const methodId = nextId();
    const methodSelect = el('select', { class: 'input', attrs: { id: methodId } });
    for (const method of PAYMENT_METHODS) {
      methodSelect.appendChild(el('option', { text: method.label, attrs: { value: method.value } }));
    }

    const preview = el('div', { class: 'cli-form__total' });
    preview.appendChild(el('span', { class: 'muted', text: 'Saldo resultante' }));
    const previewValue = el('strong', { class: 'mono', text: state.fmt.money(client.balance) });
    preview.appendChild(previewValue);

    const errorEl = el('div', { class: 'cli-form__error', attrs: { role: 'alert' } });

    const hint = isOut
      ? 'Se registra como movimiento negativo. No puede superar el saldo actual del cliente.'
      : 'Se registra como movimiento positivo (efectivo, tarjeta o transferencia).';

    const form = el('div', { class: 'cli-form' }, [
      el('div', { class: 'cli-client-brief' }, [
        el('div', {}, [
          el('div', { class: 'cli-client-brief__name', text: client.fullName || client.username }),
          el('div', {
            class: 'cli-client-brief__meta mono',
            text: `@${client.username} · saldo ${state.fmt.money(client.balance)} · ${state.fmt.int(client.points)} pts`,
          }),
        ]),
      ]),
      el('div', { class: 'cli-form__row' }, [
        el('div', { class: 'field' }, [
          el('label', { text: 'Monto *', attrs: { for: amountId } }),
          amountInput,
        ]),
        el('div', { class: 'field' }, [
          el('label', { text: 'Método', attrs: { for: methodId } }),
          methodSelect,
        ]),
      ]),
      el('p', { class: 'cli-form__hint', text: hint }),
      preview,
      errorEl,
    ]);

    const signedAmount = () => {
      const value = Math.abs(toNum(amountInput.value, 0));
      return isOut ? -value : value;
    };

    const paintPreview = () => {
      const signed = signedAmount();
      previewValue.textContent = state.fmt.money(round2(client.balance + signed));
      previewValue.classList.toggle('cli-expiry--past', signed < 0 && client.balance + signed < 0);
    };

    amountInput.addEventListener('input', paintPreview);

    openModal(ctx, {
      title: isOut ? 'Descontar saldo' : 'Recargar saldo',
      subtitle: isOut ? 'POST /clients/{id}/add-balance con monto negativo.' : 'POST /clients/{id}/add-balance.',
      width: 'min(560px, calc(100vw - 48px))',
      build(body) {
        bodyEl = body;
        body.appendChild(form);
        attachEnterSubmit(body);
        const dialog = body.closest ? body.closest('.dialog') : null;
        submitButton = dialog ? dialog.querySelector('.dialog__foot .btn--primary') : null;
        try { amountInput.focus(); } catch { /* noop */ }
      },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close(false) },
        {
          label: isOut ? 'Descontar' : 'Recargar',
          kind: 'primary',
          onClick: async (close) => {
            const magnitude = Math.abs(toNum(amountInput.value, 0));
            if (!Number.isFinite(magnitude) || magnitude <= 0) {
              setText(errorEl, 'El monto debe ser mayor a cero.');
              return;
            }
            if (round2(magnitude) !== magnitude) {
              setText(errorEl, 'El monto admite como máximo dos decimales.');
              return;
            }
            if (isOut && magnitude > client.balance) {
              setText(errorEl, 'El monto a descontar no puede superar el saldo actual.');
              return;
            }
            setText(errorEl, '');

            const amount = round2(isOut ? -magnitude : magnitude);
            modalBusy(bodyEl, true);
            if (submitButton) submitButton.textContent = 'Procesando…';
            try {
              const result = await ctx.api.post(`/clients/${client.id}/add-balance`, undefined, {
                amount,
                method: methodSelect.value,
              });
              const newBalance = result && result.balance !== undefined
                ? toNum(result.balance, client.balance + amount)
                : client.balance + amount;
              toast(ctx, `Saldo actualizado: ${state.fmt.money(newBalance)}.`);
              if (isDemo(ctx)) toast(ctx, 'Modo demo: los cambios no se persisten.', 'info');
              close(true);
              await loadClients({ silent: true });
            } catch (err) {
              setText(errorEl, errMsg(err));
            } finally {
              modalBusy(bodyEl, false);
              if (submitButton) submitButton.textContent = isOut ? 'Descontar' : 'Recargar';
            }
          },
        },
      ],
    });
  }

  /* ── modal: puntos ────────────────────────────────────────────────────── */

  function openPoints(client) {
    let bodyEl = null;
    let mode = 'add'; // 'add' | 'redeem'
    let seq = 0;
    const nextId = () => `cli-p-${++seq}-${Date.now() % 1000}`;

    const pointsId = nextId();
    const pointsInput = el('input', {
      class: 'input',
      attrs: {
        id: pointsId,
        type: 'number',
        min: '1',
        step: '1',
        inputmode: 'numeric',
        placeholder: '0',
      },
    });

    const segAdd = el('button', {
      class: 'cli-seg__btn cli-seg__btn--active',
      text: 'Agregar',
      attrs: { type: 'button', 'aria-pressed': 'true' },
    });
    const segRedeem = el('button', {
      class: 'cli-seg__btn',
      text: 'Canjear',
      attrs: { type: 'button', 'aria-pressed': 'false' },
    });
    const seg = el('div', { class: 'cli-seg' }, [segAdd, segRedeem]);

    const hint = el('p', { class: 'cli-form__hint' });
    const errorEl = el('div', { class: 'cli-form__error', attrs: { role: 'alert' } });
    const preview = el('div', { class: 'cli-form__total' });
    preview.appendChild(el('span', { class: 'muted', text: 'Puntos resultantes' }));
    const previewValue = el('strong', { class: 'mono', text: state.fmt.int(client.points) });
    preview.appendChild(previewValue);

    const paint = () => {
      const qty = Math.max(0, Math.trunc(toNum(pointsInput.value, 0)));
      previewValue.textContent = state.fmt.int(mode === 'add' ? client.points + qty : client.points - qty);
      hint.textContent = mode === 'add'
        ? 'Suma puntos a la cuenta (no toca el saldo).'
        : `Canjea puntos por saldo según la configuración (points_value). Disponibles: ${state.fmt.int(client.points)}.`;
    };

    const selectMode = (next) => {
      mode = next;
      segAdd.classList.toggle('cli-seg__btn--active', mode === 'add');
      segRedeem.classList.toggle('cli-seg__btn--active', mode === 'redeem');
      segAdd.setAttribute('aria-pressed', String(mode === 'add'));
      segRedeem.setAttribute('aria-pressed', String(mode === 'redeem'));
      setText(errorEl, '');
      paint();
    };

    segAdd.addEventListener('click', () => selectMode('add'));
    segRedeem.addEventListener('click', () => selectMode('redeem'));
    pointsInput.addEventListener('input', paint);

    const form = el('div', { class: 'cli-form' }, [
      el('div', { class: 'cli-client-brief' }, [
        el('div', {}, [
          el('div', { class: 'cli-client-brief__name', text: client.fullName || client.username }),
          el('div', {
            class: 'cli-client-brief__meta mono',
            text: `@${client.username} · ${state.fmt.money(client.balance)} · ${state.fmt.int(client.points)} pts`,
          }),
        ]),
      ]),
      seg,
      el('div', { class: 'cli-form__row cli-form__row--single' }, [
        el('div', { class: 'field' }, [
          el('label', { text: 'Puntos *', attrs: { for: pointsId } }),
          pointsInput,
        ]),
      ]),
      hint,
      preview,
      errorEl,
    ]);
    paint();

    openModal(ctx, {
      title: 'Puntos del cliente',
      subtitle: 'POST /clients/{id}/add-points o /redeem-points.',
      width: 'min(540px, calc(100vw - 48px))',
      build(body) {
        bodyEl = body;
        body.appendChild(form);
        attachEnterSubmit(body);
        try { pointsInput.focus(); } catch { /* noop */ }
      },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close(false) },
        {
          label: 'Aplicar',
          kind: 'primary',
          onClick: async (close) => {
            const qty = Math.trunc(toNum(pointsInput.value, 0));
            if (!Number.isFinite(qty) || qty <= 0) {
              setText(errorEl, 'Los puntos deben ser un número entero mayor a cero.');
              return;
            }
            if (mode === 'redeem' && qty > client.points) {
              setText(errorEl, 'No hay puntos suficientes para canjear.');
              return;
            }
            setText(errorEl, '');
            modalBusy(bodyEl, true);
            try {
              const path = mode === 'add'
                ? `/clients/${client.id}/add-points`
                : `/clients/${client.id}/redeem-points`;
              const result = await ctx.api.post(path, undefined, { points: qty });
              const message = result && typeof result.message === 'string' && result.message.trim()
                ? result.message
                : mode === 'add' ? 'Puntos agregados.' : 'Puntos canjeados.';
              toast(ctx, message);
              if (isDemo(ctx)) toast(ctx, 'Modo demo: los cambios no se persisten.', 'info');
              close(true);
              await loadClients({ silent: true });
            } catch (err) {
              setText(errorEl, errMsg(err));
            } finally {
              modalBusy(bodyEl, false);
            }
          },
        },
      ],
    });
  }

  /* ── modal: transferencia ─────────────────────────────────────────────── */

  function openTransfer(client) {
    let bodyEl = null;
    let kind = 'balance'; // 'balance' | 'points'
    let seq = 0;
    const nextId = () => `cli-t-${++seq}-${Date.now() % 1000}`;

    const targetId = nextId();
    const targetInput = el('input', {
      class: 'input',
      attrs: { id: targetId, type: 'text', maxlength: MAX_USERNAME, placeholder: 'usuario destino', autocomplete: 'off' },
    });

    const amountId = nextId();
    const amountInput = el('input', {
      class: 'input',
      attrs: { id: amountId, type: 'number', min: '0.01', step: '0.01', inputmode: 'decimal', placeholder: '0.00' },
    });

    const segBalance = el('button', {
      class: 'cli-seg__btn cli-seg__btn--active',
      text: 'Saldo',
      attrs: { type: 'button', 'aria-pressed': 'true' },
    });
    const segPoints = el('button', {
      class: 'cli-seg__btn',
      text: 'Puntos',
      attrs: { type: 'button', 'aria-pressed': 'false' },
    });
    const seg = el('div', { class: 'cli-seg' }, [segBalance, segPoints]);

    const hint = el('p', { class: 'cli-form__hint' });
    const errorEl = el('div', { class: 'cli-form__error', attrs: { role: 'alert' } });

    const selectKind = (next) => {
      kind = next;
      segBalance.classList.toggle('cli-seg__btn--active', kind === 'balance');
      segPoints.classList.toggle('cli-seg__btn--active', kind === 'points');
      segBalance.setAttribute('aria-pressed', String(kind === 'balance'));
      segPoints.setAttribute('aria-pressed', String(kind === 'points'));
      if (kind === 'points') {
        amountInput.setAttribute('step', '1');
        amountInput.setAttribute('min', '1');
      } else {
        amountInput.setAttribute('step', '0.01');
        amountInput.setAttribute('min', '0.01');
      }
      hint.textContent = kind === 'balance'
        ? `Saldo disponible para transferir: ${state.fmt.money(client.balance)}.`
        : `Puntos disponibles para transferir: ${state.fmt.int(client.points)}.`;
      setText(errorEl, '');
    };
    segBalance.addEventListener('click', () => selectKind('balance'));
    segPoints.addEventListener('click', () => selectKind('points'));

    const form = el('div', { class: 'cli-form' }, [
      el('div', { class: 'cli-client-brief' }, [
        el('div', {}, [
          el('div', { class: 'cli-client-brief__name', text: client.fullName || client.username }),
          el('div', {
            class: 'cli-client-brief__meta mono',
            text: `Origen: @${client.username} · ${state.fmt.money(client.balance)} · ${state.fmt.int(client.points)} pts`,
          }),
        ]),
      ]),
      seg,
      el('div', { class: 'cli-form__row' }, [
        el('div', { class: 'field' }, [
          el('label', { text: 'Usuario destino *', attrs: { for: targetId } }),
          targetInput,
        ]),
        el('div', { class: 'field' }, [
          el('label', { text: 'Cantidad *', attrs: { for: amountId } }),
          amountInput,
        ]),
      ]),
      hint,
      errorEl,
    ]);
    selectKind('balance');

    openModal(ctx, {
      title: 'Transferir saldo o puntos',
      subtitle: 'POST /clients/{id}/transfer {target_username, transfer_type, amount}.',
      width: 'min(560px, calc(100vw - 48px))',
      build(body) {
        bodyEl = body;
        body.appendChild(form);
        attachEnterSubmit(body);
        try { targetInput.focus(); } catch { /* noop */ }
      },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close(false) },
        {
          label: 'Transferir',
          kind: 'primary',
          onClick: async (close) => {
            const target = targetInput.value.trim();
            const amount = Math.abs(toNum(amountInput.value, 0));
            if (!target) {
              setText(errorEl, 'Indicá el usuario destino.');
              return;
            }
            if (target.toLowerCase() === client.username.toLowerCase()) {
              setText(errorEl, 'No podés transferirte a vos mismo.');
              return;
            }
            if (!Number.isFinite(amount) || amount <= 0) {
              setText(errorEl, 'La cantidad debe ser mayor a cero.');
              return;
            }
            if (kind === 'balance') {
              if (round2(amount) !== amount) {
                setText(errorEl, 'El monto admite como máximo dos decimales.');
                return;
              }
              if (amount > client.balance) {
                setText(errorEl, 'El monto supera el saldo disponible.');
                return;
              }
            } else {
              if (Math.trunc(amount) !== amount) {
                setText(errorEl, 'Los puntos deben ser un número entero.');
                return;
              }
              if (amount > client.points) {
                setText(errorEl, 'La cantidad supera los puntos disponibles.');
                return;
              }
            }
            setText(errorEl, '');
            modalBusy(bodyEl, true);
            try {
              const result = await ctx.api.post(`/clients/${client.id}/transfer`, {
                target_username: target,
                transfer_type: kind,
                amount: kind === 'points' ? Math.trunc(amount) : round2(amount),
              });
              const message = result && typeof result.message === 'string' && result.message.trim()
                ? result.message
                : 'Transferencia completada.';
              toast(ctx, message);
              if (isDemo(ctx)) toast(ctx, 'Modo demo: los cambios no se persisten.', 'info');
              close(true);
              await loadClients({ silent: true });
            } catch (err) {
              setText(errorEl, errMsg(err));
            } finally {
              modalBusy(bodyEl, false);
            }
          },
        },
      ],
    });
  }

  /* ── modal: historial ─────────────────────────────────────────────────── */

  /**
   * Acepta las tres formas conocidas del backend/mock:
   *  1) array plano {timestamp, comment, amount, terminal_name, subtotal}
   *  2) {sessions:[...], transactions:[...]} (mock del host)
   *  3) filas de sesión crudas {started_at, ended_at, total_cost, station_id}
   */
  function normalizeHistoryRow(item) {
    const row = item && typeof item === 'object' ? item : {};
    const timestamp = toStr(row.timestamp || row.started_at || row.created_at || row.date || '');
    const station = toStr(row.terminal_name || row.station_name || '');
    const isSession = row.started_at !== undefined || row.ended_at !== undefined
      || row.total_seconds !== undefined || row.kind === 'session_start' || row.kind === 'session_end';
    if (isSession) {
      const seconds = Math.max(0, Math.trunc(toNum(row.total_seconds, 0)));
      const duration = seconds > 0
        ? `${Math.floor(seconds / 3600)}h ${pad2(Math.floor((seconds % 3600) / 60))}m`
        : '';
      const ended = toStr(row.ended_at);
      const cost = round2(toNum(row.total_cost, 0));
      const base = station || (row.station_id !== undefined ? `PC ${toNum(row.station_id, 0)}` : 'PC');
      return {
        timestamp,
        comment: ended ? `Sesión finalizada${duration ? ` · ${duration}` : ''}` : `Sesión iniciada · ${base}`,
        amount: ended ? round2(-cost) : 0,
        subtotal: row.subtotal === undefined ? null : round2(toNum(row.subtotal, 0)),
        terminal: base,
      };
    }
    return {
      timestamp,
      comment: toStr(row.comment || row.description || row.type || row.detail || ''),
      amount: round2(toNum(row.amount, 0)),
      subtotal: row.subtotal === undefined ? null : round2(toNum(row.subtotal, 0)),
      terminal: station,
    };
  }

  function normalizeHistory(payload) {
    let list = [];
    if (Array.isArray(payload)) {
      list = payload;
    } else if (payload && typeof payload === 'object') {
      if (Array.isArray(payload.sessions) || Array.isArray(payload.transactions)) {
        list = [
          ...(Array.isArray(payload.sessions) ? payload.sessions : []),
          ...(Array.isArray(payload.transactions) ? payload.transactions : []),
        ];
      } else if (Array.isArray(payload.history)) {
        list = payload.history;
      } else if (Array.isArray(payload.items)) {
        list = payload.items;
      }
    }
    const rows = list.map(normalizeHistoryRow);
    rows.sort((a, b) => {
      const ta = parseTime(a.timestamp);
      const tb = parseTime(b.timestamp);
      return (tb === null ? 0 : tb) - (ta === null ? 0 : ta);
    });
    return rows;
  }

  function openHistory(client) {
    const body = el('div', { class: 'cli-form' });
    const brief = el('div', { class: 'cli-client-brief' }, [
      el('div', {}, [
        el('div', { class: 'cli-client-brief__name', text: client.fullName || client.username }),
        el('div', {
          class: 'cli-client-brief__meta mono',
          text: `@${client.username} · ${state.fmt.money(client.balance)} · ${state.fmt.int(client.points)} pts`,
        }),
      ]),
      el('div', { class: 'cli-client-brief__wallet' }, [
        el('span', { class: 'badge', text: `Total gastado ${state.fmt.money(client.totalSpent)}` }),
      ]),
    ]);
    const status = el('p', { class: 'cli-form__hint', text: 'Cargando historial…' });
    const wrap = el('div', { class: 'cli-hist-wrap', hidden: true });
    body.appendChild(brief);
    body.appendChild(status);
    body.appendChild(wrap);

    const paint = (rows) => {
      wrap.textContent = '';
      if (!rows.length) {
        wrap.appendChild(el('div', { class: 'cli-hist-empty', text: 'Sin movimientos registrados para este cliente.' }));
        wrap.hidden = false;
        setText(status, '');
        return;
      }
      const table = el('table', { class: 'cli-hist' });
      const thead = el('thead');
      const headRow = el('tr');
      for (const label of ['Fecha', 'Concepto', 'Estación', 'Monto', 'Saldo']) {
        headRow.appendChild(el('th', { text: label, attrs: { scope: 'col' } }));
      }
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = el('tbody');
      for (const row of rows) {
        const tr = el('tr');
        tr.appendChild(el('td', { class: 'mono', text: row.timestamp ? state.fmt.datetime(row.timestamp) : '—' }));
        tr.appendChild(el('td', { class: 'cli-hist__comment', text: row.comment || '—' }));
        tr.appendChild(el('td', { class: 'muted', text: row.terminal || '—' }));
        const amountClass = row.amount > 0 ? 'cli-hist__amount--in' : row.amount < 0 ? 'cli-hist__amount--out' : 'muted';
        tr.appendChild(el('td', {
          class: `cli-money mono ${amountClass}`.trim(),
          text: row.amount === 0 ? '—' : state.fmt.money(row.amount),
        }));
        tr.appendChild(el('td', {
          class: 'cli-money mono muted',
          text: row.subtotal === null ? '—' : state.fmt.money(row.subtotal),
        }));
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      wrap.hidden = false;
      setText(status, '');
    };

    openModal(ctx, {
      title: 'Historial del cliente',
      subtitle: 'GET /clients/{id}/history.',
      width: 'min(820px, calc(100vw - 48px))',
      build(elBody) {
        elBody.appendChild(body);
        void (async () => {
          try {
            const data = await ctx.api.get(`/clients/${client.id}/history`);
            if (state.disposed) return;
            paint(normalizeHistory(data));
          } catch (err) {
            if (state.disposed) return;
            setText(status, `No se pudo cargar el historial: ${errMsg(err)}`);
          }
        })();
      },
      actions: [{ label: 'Cerrar', kind: 'primary', onClick: (close) => close(false) }],
    });
  }

  /* ── modal: beneficios ────────────────────────────────────────────────── */

  function renderBenefits(body, data, client) {
    const benefits = data && typeof data === 'object' ? data : {};
    const promotions = Array.isArray(benefits.promotions) ? benefits.promotions : [];
    const rewards = Array.isArray(benefits.rewards) ? benefits.rewards : [];
    const tierConfig = benefits.tier_config && typeof benefits.tier_config === 'object'
      ? benefits.tier_config
      : null;
    const points = Math.trunc(toNum(benefits.points !== undefined ? benefits.points : client.points, 0));
    const balance = round2(toNum(benefits.balance !== undefined ? benefits.balance : client.balance, 0));
    const tierLabelText = toStr(benefits.tier_label).trim()
      || tierLabel(toStr(benefits.tier || '').toLowerCase());
    const multiplier = toNum(
      benefits.multiplier !== undefined
        ? benefits.multiplier
        : (tierConfig ? tierConfig.points_multiplier : 0),
      0,
    );

    body.appendChild(el('div', { class: 'cli-client-brief' }, [
      el('div', {}, [
        el('div', { class: 'cli-client-brief__name', text: client.fullName || client.username }),
        el('div', {
          class: 'cli-client-brief__meta mono',
          text: `Nivel ${tierLabelText || '—'} · ${state.fmt.money(balance)} · ${state.fmt.int(points)} pts`,
        }),
      ]),
    ]));

    const details = el('dl', { class: 'cli-detail-grid' });
    const detail = (label, value) => el('div', { class: 'cli-detail' }, [
      el('dt', { text: label }),
      el('dd', { text: value }),
    ]);
    details.appendChild(detail('Descuento del nivel', `${toNum(tierConfig && tierConfig.discount_percent, 0)}%`));
    if (multiplier > 0) details.appendChild(detail('Multiplicador de puntos', `×${multiplier}`));
    if (tierConfig) {
      details.appendChild(detail('Canje de productos', tierConfig.can_redeem_products ? 'Sí' : 'No'));
    }
    if (benefits.next_tier) {
      details.appendChild(detail(
        'Siguiente nivel',
        benefits.points_to_next !== undefined && Number.isFinite(toNum(benefits.points_to_next, NaN))
          ? `${benefits.next_tier} · faltan ${state.fmt.int(toNum(benefits.points_to_next, 0))} pts`
          : toStr(benefits.next_tier),
      ));
    }
    details.appendChild(detail('Promociones activas', state.fmt.int(promotions.length)));
    body.appendChild(details);

    const groups = el('div', { class: 'cli-benefits' });

    const promoGroup = el('div', { class: 'cli-benefit-group' }, [
      el('h4', { text: 'Promociones disponibles' }),
    ]);
    if (!promotions.length) {
      promoGroup.appendChild(el('div', { class: 'cli-benefits-empty', text: 'Sin promociones disponibles para este nivel.' }));
    } else {
      for (const promo of promotions) {
        const obj = promo && typeof promo === 'object' ? promo : {};
        const meta = [];
        if (toNum(obj.discount_percent, 0) > 0) meta.push(`${toNum(obj.discount_percent, 0)}% desc.`);
        if (toStr(obj.promo_type).toLowerCase() === 'discount' && toNum(obj.value, 0) > 0) {
          meta.push(`${toNum(obj.value, 0)}% desc.`);
        }
        if (toNum(obj.bonus_minutes, 0) > 0) meta.push(`+${toNum(obj.bonus_minutes, 0)} min`);
        if (toNum(obj.bonus_balance, 0) > 0) meta.push(`+${state.fmt.money(toNum(obj.bonus_balance, 0))}`);
        if (!meta.length && toStr(obj.description).trim()) meta.push(toStr(obj.description).trim());
        promoGroup.appendChild(el('div', { class: 'cli-benefit' }, [
          el('div', { class: 'cli-benefit__main' }, [
            el('div', { class: 'cli-benefit__title', text: toStr(obj.title || obj.name || 'Promoción') }),
            el('div', { class: 'cli-benefit__meta', text: meta.length ? meta.join(' · ') : 'Beneficio general' }),
          ]),
          el('div', { class: 'cli-benefit__side' }, [
            el('span', { class: 'badge', text: toStr(obj.min_tier ? `Desde ${obj.min_tier}` : 'Todos') }),
          ]),
        ]));
      }
    }
    groups.appendChild(promoGroup);

    const rewardGroup = el('div', { class: 'cli-benefit-group' }, [
      el('h4', { text: 'Premios canjeables' }),
    ]);
    if (!rewards.length) {
      rewardGroup.appendChild(el('div', { class: 'cli-benefits-empty', text: 'Sin premios configurados.' }));
    } else {
      for (const reward of rewards) {
        const obj = reward && typeof reward === 'object' ? reward : {};
        const affordable = obj.can_afford !== false && points >= toNum(obj.points_cost, 0);
        rewardGroup.appendChild(el('div', { class: 'cli-benefit' }, [
          el('div', { class: 'cli-benefit__main' }, [
            el('div', { class: 'cli-benefit__title', text: toStr(obj.name || 'Premio') }),
            el('div', {
              class: 'cli-benefit__meta',
              text: `${state.fmt.int(toNum(obj.points_cost, 0))} pts${obj.stock !== undefined && obj.stock !== null ? ` · stock ${state.fmt.int(toNum(obj.stock, 0))}` : ''}`,
            }),
          ]),
          el('div', { class: 'cli-benefit__side' }, [
            affordable
              ? el('span', { class: 'badge badge--ok', text: 'Canjeable' })
              : el('span', { class: 'badge', text: 'Faltan puntos' }),
          ]),
        ]));
      }
    }
    groups.appendChild(rewardGroup);
    body.appendChild(groups);
  }

  function openBenefits(client) {
    const body = el('div', { class: 'cli-form' });
    const status = el('p', { class: 'cli-form__hint', text: 'Cargando beneficios…' });
    body.appendChild(status);

    openModal(ctx, {
      title: 'Beneficios del cliente',
      subtitle: 'GET /clients/{id}/benefits.',
      width: 'min(720px, calc(100vw - 48px))',
      build(elBody) {
        elBody.appendChild(body);
        void (async () => {
          try {
            const data = await ctx.api.get(`/clients/${client.id}/benefits`);
            if (state.disposed) return;
            body.textContent = '';
            renderBenefits(body, data, client);
          } catch (err) {
            if (state.disposed) return;
            setText(status, `No se pudieron cargar los beneficios: ${errMsg(err)}`);
          }
        })();
      },
      actions: [{ label: 'Cerrar', kind: 'primary', onClick: (close) => close(false) }],
    });
  }

  /* ── modal: acciones por fila ─────────────────────────────────────────── */

  function openActions(client) {
    const body = el('div', { class: 'cli-form' });
    body.appendChild(el('div', { class: 'cli-client-brief' }, [
      el('div', {}, [
        el('div', { class: 'cli-client-brief__name', text: client.fullName || client.username }),
        el('div', {
          class: 'cli-client-brief__meta mono',
          text: `@${client.username} · ${state.fmt.money(client.balance)} · ${state.fmt.int(client.points)} pts · ${client.isActive ? 'activo' : 'inactivo'}`,
        }),
      ]),
    ]));

    const credStatus = el('div', { class: 'cli-cred-status cli-cred-status--detail' });
    for (const credKey of CREDENTIAL_ORDER) credStatus.appendChild(credentialRow(client, credKey));
    if (!canManage) credStatus.appendChild(el('span', { class: 'muted', text: 'Sin permiso para gestionarlas.' }));
    body.appendChild(credStatus);

    const list = el('div', { class: 'cli-act-list' });
    let closeActions = null;

    // Cada acción cierra este modal y abre el siguiente en el próximo tick,
    // para no dejar dos overlays montados a la vez.
    const action = (label, kind, handler) => el('button', {
      class: `btn ${kind || ''} cli-act-btn`.trim(),
      text: label,
      attrs: { type: 'button' },
      on: {
        click: () => {
          if (typeof closeActions === 'function') closeActions();
          setTimeout(() => {
            try { handler(); } catch (err) { console.error('[clientes] acción', err); }
          }, 0);
        },
      },
    });

    if (canMoney) {
      list.appendChild(action('Recargar saldo', '', () => openAmount(client, 'in')));
      list.appendChild(action('Descontar saldo', '', () => openAmount(client, 'out')));
      list.appendChild(action('Agregar puntos', '', () => openPoints(client)));
      list.appendChild(action('Transferir saldo o puntos', '', () => openTransfer(client)));
      list.appendChild(el('div', { class: 'cli-act-sep' }));
    }
    list.appendChild(action('Ver historial', '', () => openHistory(client)));
    list.appendChild(action('Ver beneficios', '', () => openBenefits(client)));
    if (canManage) {
      list.appendChild(action('Gestionar PIN', '', () => openCredentialDialog(client, 'pin')));
      list.appendChild(action('Gestionar contraseña', '', () => openCredentialDialog(client, 'password')));
      list.appendChild(el('div', { class: 'cli-act-sep' }));
      list.appendChild(action('Editar cliente', '', () => openClientForm(client)));
      list.appendChild(el('div', { class: 'cli-act-sep' }));
      if (client.isActive) {
        list.appendChild(action('Desactivar cliente', 'btn--danger', () => { void deactivateClient(client); }));
      } else {
        list.appendChild(action('Reactivar cliente', 'btn--primary', () => { void reactivateClient(client); }));
      }
    }
    body.appendChild(list);

    openModal(ctx, {
      title: 'Acciones del cliente',
      subtitle: 'Elegí una operación.',
      width: 'min(460px, calc(100vw - 48px))',
      build(elBody, close) {
        closeActions = close;
        elBody.appendChild(body);
      },
      actions: [{ label: 'Cerrar', kind: 'ghost', onClick: (close) => close(false) }],
    });
  }

  /* ── activar / desactivar ─────────────────────────────────────────────── */

  async function deactivateClient(client) {
    if (state.busyAction) return;
    const ok = await ctx.ui.confirm({
      title: 'Desactivar cliente',
      text: `¿Desactivar a @${client.username}? Es una baja lógica: no podrá iniciar sesión, pero su saldo e historial se conservan.`,
      ok: 'Desactivar',
      cancel: 'Cancelar',
    });
    if (!ok) return;
    state.busyAction = true;
    try {
      await ctx.api.del(`/clients/${client.id}`);
      toast(ctx, 'Cliente desactivado.');
      if (isDemo(ctx)) toast(ctx, 'Modo demo: los cambios no se persisten.', 'info');
      await loadClients({ silent: true });
    } catch (err) {
      toast(ctx, errMsg(err), 'err');
    } finally {
      state.busyAction = false;
    }
  }

  async function reactivateClient(client) {
    if (state.busyAction) return;
    const ok = await ctx.ui.confirm({
      title: 'Reactivar cliente',
      text: `¿Reactivar a @${client.username}? Se vuelve a dar de alta la misma cuenta (el backend reactiva la baja lógica al crear con el mismo usuario).`,
      ok: 'Reactivar',
      cancel: 'Cancelar',
    });
    if (!ok) return;
    state.busyAction = true;
    try {
      await ctx.api.post('/clients/', {
        username: client.username,
        full_name: client.fullName || null,
        email: client.email || null,
        phone: client.phone || null,
        // No se reenvía el PIN: el admin nunca lo recibe del servidor.
        tier: client.tier,
        membership_expires_at: client.membershipExpiresAt || null,
      });
      toast(ctx, 'Cliente reactivado.');
      if (isDemo(ctx)) toast(ctx, 'Modo demo: los cambios no se persisten.', 'info');
      await loadClients({ silent: true });
    } catch (err) {
      toast(ctx, errMsg(err), 'err');
    } finally {
      state.busyAction = false;
    }
  }

  /* ── filtros y paginación ─────────────────────────────────────────────── */

  function setFilter(filter) {
    state.filter = filter;
    const buttons = [
      [refs.filterAll, 'all'],
      [refs.filterActive, 'active'],
      [refs.filterInactive, 'inactive'],
    ];
    for (const [button, value] of buttons) {
      if (!button) continue;
      const active = value === filter;
      button.classList.toggle('cli-seg__btn--active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    applyFilter();
  }

  function goPage(delta) {
    const pages = Math.max(1, Math.ceil(state.filtered.length / PAGE_SIZE));
    const next = Math.min(pages - 1, Math.max(0, state.page + delta));
    if (next === state.page) return;
    state.page = next;
    renderTable();
    renderPager();
    const scroll = refs.table && refs.table.closest ? refs.table.closest('.cli-scroll') : null;
    if (scroll) scroll.scrollTop = 0;
  }

  /* ── cableado de eventos ──────────────────────────────────────────────── */

  on(refs.search, 'input', () => {
    state.search = refs.search.value;
    clearTimeout(state.searchTimer);
    state.searchTimer = later(() => { applyFilter(); }, SEARCH_DEBOUNCE_MS);
  });

  on(refs.filterAll, 'click', () => setFilter('all'));
  on(refs.filterActive, 'click', () => setFilter('active'));
  on(refs.filterInactive, 'click', () => setFilter('inactive'));
  on(refs.prev, 'click', () => goPage(-1));
  on(refs.next, 'click', () => goPage(1));
  on(refs.retry, 'click', () => { void loadClients(); });
  on(refs.pinBulk, 'click', () => { void openBulkPinDialog(); });
  on(refs.passBulk, 'click', () => { void openBulkPasswordDialog(); });
  on(refs.refresh, 'click', () => { void loadClients(); });
  on(refs.newBtn, 'click', () => {
    if (!canManage) {
      toast(ctx, 'Tu usuario no tiene permiso para administrar clientes.', 'err');
      return;
    }
    openClientForm(null);
  });

  if (!canManage && refs.newBtn) {
    refs.newBtn.disabled = true;
    refs.newBtn.title = 'Sin permiso para administrar clientes';
  }

  /* ── tiempo real: el WS solo avisa, se vuelve a pedir por HTTP ────────── */

  if (ctx.realtime && typeof ctx.realtime.on === 'function') {
    const off = ctx.realtime.on('client_updated', () => {
      clearTimeout(state.reloadTimer);
      state.reloadTimer = later(() => { void loadClients({ silent: true }); }, RELOAD_DEBOUNCE_MS);
    });
    if (typeof off === 'function') state.unsubs.push(off);
  }

  /* ── arranque ─────────────────────────────────────────────────────────── */

  // loadClients() pinta el estado de carga antes de la primera petición.
  void loadTiers();
  await loadClients();

  /* ── limpieza ─────────────────────────────────────────────────────────── */

  return function cleanup() {
    state.disposed = true;
    for (const timer of state.timers) clearTimeout(timer);
    state.timers = [];
    clearTimeout(state.searchTimer);
    clearTimeout(state.reloadTimer);
    for (const remove of state.listeners) {
      try { remove(); } catch { /* el nodo pudo desaparecer */ }
    }
    state.listeners = [];
    for (const off of state.unsubs) {
      try { off(); } catch { /* noop */ }
    }
    state.unsubs = [];
    for (const close of [...modalClosers]) {
      try { close(); } catch { /* el overlay ya no estaba */ }
    }
    modalClosers.clear();
    try {
      document.querySelectorAll('.cli-cred-print').forEach((node) => node.remove());
    } catch { /* noop */ }
  };
}
