// reportes.js — pantalla de Reportes del admin web (CONTRATO §3/§4).
//
// Reglas duras que respeta este módulo:
//   • export const id + export async function mount(root, ctx, params) → cleanup().
//   • Cero innerHTML con datos del servidor: todo texto dinámico va por textContent.
//   • Dinero/fechas delegados a ctx.fmt (con fallback local por si falta).
//   • Cada pestaña se degrada sola: si un endpoint da 404/500 muestra "No disponible"
//     y las demás secciones siguen funcionando.
//   • CSV de la tabla visible armado 100 % en el navegador con Blob + BOM UTF-8.
//
// Endpoints (verificados contra el backend real y el mock del demo):
//   GET /dashboard/metrics
//   GET /dashboard/report/summary?start=&end=
//   GET /dashboard/session-history?limit=&offset=
//   GET /dashboard/report/member-sessions?start=&end=&client_id=
//   GET /dashboard/report/transactions?start=&end=
//   GET /dashboard/revenue-report?start=&end=
//   GET /dashboard/report/revenue-by-group?start=&end=
//   GET /dashboard/report/hourly?target_date=
//   GET /dashboard/report/top-clients?start=&end=&limit=
//   GET /config/  → sales_history_json (string JSON, se parsea con try/catch)
//   GET /dashboard/cash-closes?limit=
//   GET /dashboard/report/station-usage?start=&end=
//   GET /users/ (sólo para resolver el nombre del operador en los cierres)

export const id = 'reportes';

const TABS = ['sesiones', 'miembros', 'cafeteria', 'ingresos', 'grupos', 'horas', 'top', 'ventas', 'cierres', 'pcs'];
const TOP_LIMIT = 10;
const HOURS = 24;
const SEARCH_DEBOUNCE_MS = 220;

const STATUS_LABELS = {
  active: { label: 'En uso', kind: 'info' },
  paused: { label: 'Pausada', kind: 'warn' },
  pending_payment: { label: 'Pendiente de pago', kind: 'warn' },
  completed: { label: 'Cobrada', kind: 'ok' },
  cancelled: { label: 'Cancelada', kind: 'err' },
};

const STATION_TYPE_LABELS = {
  gaming: 'Gaming',
  standard: 'Estándar',
  vip: 'VIP',
  vr: 'VR',
  smart_tv: 'Smart TV',
  console: 'Consola',
};

const SALE_STATUS_KIND = {
  Cobrada: 'ok',
  Pendiente: 'warn',
  Devuelta: 'err',
};

const DEFAULT_EMPTY = {
  sesiones: 'Sin sesiones registradas todavía.',
  miembros: 'Sin sesiones de miembros en el período.',
  cafeteria: 'Sin movimientos de cafetería en el período.',
  ingresos: 'Sin ingresos en el período.',
  grupos: 'Sin ingresos por grupo en el período.',
  horas: 'Sin actividad por hora para el día elegido.',
  top: 'Sin clientes con consumo en el período.',
  ventas: 'Sin ventas del POS en el período.',
  cierres: 'Sin cierres de caja registrados.',
  pcs: 'Sin uso de PCs en el período.',
};

const TABLE_SELECTORS = {
  sesiones: '#rep-sessions-table',
  miembros: '#rep-members-table',
  cafeteria: '#rep-caf-table',
  ingresos: '#rep-revenue-table',
  grupos: '#rep-group-table',
  top: '#rep-top-table',
  ventas: '#rep-ventas-table',
  cierres: '#rep-cierres-table',
  pcs: '#rep-pcs-table',
};

const BODY_SELECTORS = {
  sesiones: '#rep-sessions-body',
  miembros: '#rep-members-body',
  cafeteria: '#rep-caf-body',
  ingresos: '#rep-revenue-body',
  grupos: '#rep-group-body',
  top: '#rep-top-body',
  ventas: '#rep-ventas-body',
  cierres: '#rep-cierres-body',
  pcs: '#rep-pcs-body',
};

const FOOT_SELECTORS = {
  miembros: '#rep-members-foot',
  cafeteria: '#rep-caf-foot',
  ingresos: '#rep-revenue-foot',
  grupos: '#rep-group-foot',
  ventas: '#rep-ventas-foot',
  cierres: '#rep-cierres-foot',
  pcs: '#rep-pcs-foot',
};

const NOTE_SELECTORS = {
  sesiones: '#rep-sessions-note',
  miembros: '#rep-members-note',
  cafeteria: '#rep-caf-note',
  ingresos: '#rep-revenue-note',
  grupos: '#rep-group-note',
  horas: '#rep-hours-note',
  top: '#rep-top-note',
  ventas: '#rep-ventas-note',
  cierres: '#rep-cierres-note',
  pcs: '#rep-pcs-note',
};

/* ──────────────────────────────────────────────────────── utilidades puras ── */

const pad2 = (n) => String(Math.max(0, Math.floor(Number(n) || 0))).padStart(2, '0');

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function toNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toStr(value) {
  if (value === undefined || value === null) return '';
  return String(value);
}

/** Primer valor definido y no vacío de una lista de claves (tolera backend real y mock). */
function firstOf(obj, keys, fallback = undefined) {
  if (!obj || typeof obj !== 'object') return fallback;
  for (const key of keys) {
    const value = obj[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return fallback;
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function toDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
}

const nf0 = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('es-MX', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function num0(n) { return nf0.format(Math.round(toNum(n))); }
function num1(n) { return nf1.format(toNum(n)); }

function capitalizeKey(value) {
  const text = toStr(value).trim();
  if (!text) return '—';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** ctx.fmt con respaldo local: nunca rompe si app.js todavía no expone un formateador. */
function makeFmt(ctx) {
  const source = (ctx && ctx.fmt) || {};

  const local = {
    money(n) {
      return `$${nf2.format(round2(toNum(n)))}`;
    },
    int(n) {
      return num0(n);
    },
    date(value) {
      const d = toDate(value);
      return d ? `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}` : '—';
    },
    time(value) {
      const d = toDate(value);
      return d ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}` : '—';
    },
    datetime(value) {
      const d = toDate(value);
      if (!d) return '—';
      return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    },
    duration(seconds) {
      const total = Math.max(0, Math.floor(toNum(seconds)));
      const h = Math.floor(total / 3600);
      const m = Math.floor((total % 3600) / 60);
      const s = total % 60;
      return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
    },
  };

  const out = {};
  for (const key of Object.keys(local)) {
    out[key] = (value) => {
      const fn = source[key];
      if (typeof fn === 'function') {
        try {
          const formatted = fn(value);
          if (formatted !== undefined && formatted !== null && formatted !== '') return formatted;
        } catch (_err) {
          /* el fallback local cubre el error del formateador compartido */
        }
      }
      return local[key](value);
    };
  }
  return out;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function clearNode(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

function csvCell(value) {
  if (value === undefined || value === null) return '""';
  const text = String(value).replace(/"/g, '""');
  return `"${text}"`;
}

/** Descarga un CSV 100 % cliente: Blob + BOM para que Excel respete los acentos. */
function downloadCsv(filename, headers, rows) {
  const lines = [];
  lines.push((headers || []).map(csvCell).join(','));
  for (const row of rows || []) lines.push((row || []).map(csvCell).join(','));
  const csv = '\uFEFF' + lines.join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function normalizeMethod(value) {
  const raw = toStr(value).trim();
  const key = raw.toLowerCase();
  if (!key) return '—';
  if (key.includes('efect') || key === 'cash') return 'Efectivo';
  if (key.includes('tarj') || key === 'card') return 'Tarjeta';
  if (key.includes('transf') || key === 'transfer') return 'Transferencia';
  if (key.includes('moned') || key === 'wallet') return 'Monedero';
  return capitalizeKey(raw);
}

function normalizeSaleStatus(value) {
  const key = toStr(value).trim().toLowerCase();
  if (!key) return 'Cobrada';
  if (key.includes('devu') || key.includes('refund') || key.includes('cancel')) return 'Devuelta';
  if (key.includes('pend') || key.includes('pending')) return 'Pendiente';
  if (key.includes('cobr') || key.includes('complet') || key.includes('paid') || key.includes('pagad')) return 'Cobrada';
  return capitalizeKey(key);
}

/** sales_history_json es un STRING dentro de /config/: parsear siempre con try/catch. */
function parseSalesHistory(raw) {
  if (Array.isArray(raw)) return raw.filter((item) => item && typeof item === 'object');
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && typeof item === 'object');
  } catch (_err) {
    return [];
  }
}

/* ─────────────────────────────────────────────────────────── montar pantalla ── */

export async function mount(root, ctx, params = {}) {
  void params;
  const fmt = makeFmt(ctx);
  const money = (n) => fmt.money(n);
  const int = (n) => fmt.int(n);
  const q = (selector) => root.querySelector(selector);

  const state = {
    disposed: false,
    seq: 0,
    kpiSeq: 0,
    from: todayISO(),
    to: todayISO(),
    stationId: '',
    clientId: '',
    limit: 100,
    tab: 'sesiones',
    cache: {},
    exports: {},
    lookups: null,
    lookupPromise: null,
    users: null,
    usersPromise: null,
    sessions: { offset: 0, hasNext: false },
    data: { miembros: null, cafeteria: null, ventas: null },
    search: { miembros: '', ventas: '' },
    cafMethod: '',
    saleStatus: '',
    searchTimer: null,
  };

  const refs = {
    from: q('#rep-from'),
    to: q('#rep-to'),
    station: q('#rep-station'),
    member: q('#rep-member'),
    limit: q('#rep-limit'),
    refresh: q('#rep-refresh'),
    exportBtn: q('#rep-export'),
    period: q('#rep-period'),
    kpis: q('#rep-kpis'),
    tabs: q('#rep-tabs'),
    prev: q('#rep-prev'),
    next: q('#rep-next'),
    pageLabel: q('#rep-page-label'),
    sessionsHint: q('#rep-sessions-hint'),
    membersSearch: q('#rep-members-search'),
    cafMethod: q('#rep-caf-method'),
    ventasStatus: q('#rep-ventas-status'),
    ventasSearch: q('#rep-ventas-search'),
  };

  const panels = root.querySelectorAll('[data-panel]');
  const unavails = root.querySelectorAll('[data-unavail]');
  const empties = root.querySelectorAll('[data-empty]');

  /* ── utilidades de estado / UI ─────────────────────────────────────────── */

  function toast(message, kind = 'info') {
    try {
      if (ctx && ctx.ui && typeof ctx.ui.toast === 'function') {
        ctx.ui.toast(message, kind);
        return;
      }
    } catch (_err) { /* sin host de toasts: no es fatal */ }
    // eslint-disable-next-line no-console
    if (kind === 'err') console.warn('[reportes]', message);
  }

  function setBusy(button, busy, busyLabel = 'Cargando…') {
    if (!button) return;
    if (busy) {
      if (!button.dataset.idleLabel) button.dataset.idleLabel = button.textContent || '';
      button.disabled = true;
      button.textContent = busyLabel;
    } else {
      button.disabled = false;
      if (button.dataset.idleLabel) {
        button.textContent = button.dataset.idleLabel;
        delete button.dataset.idleLabel;
      }
    }
  }

  function errorText(err) {
    if (!err) return 'Error desconocido';
    const detail = toStr(err.detail || err.message || '').trim();
    const status = err.status ? ` (HTTP ${err.status})` : '';
    return `${detail || 'Error de red'}${status}`;
  }

  function unavailOf(key) {
    let found = null;
    unavails.forEach((box) => {
      if (box.getAttribute('data-unavail') === key) found = box;
    });
    return found;
  }

  function emptyOf(key) {
    let found = null;
    empties.forEach((box) => {
      if (box.getAttribute('data-empty') === key) found = box;
    });
    return found;
  }

  function tableWrapOf(key) {
    const selector = TABLE_SELECTORS[key];
    if (!selector) return null;
    const table = q(selector);
    return table ? table.closest('.rep-tablewrap') : null;
  }

  function bodyOf(key) {
    const selector = BODY_SELECTORS[key];
    return selector ? q(selector) : null;
  }

  function setNote(key, text) {
    const selector = NOTE_SELECTORS[key];
    if (!selector) return;
    const node = q(selector);
    if (node) node.textContent = toStr(text);
  }

  function setEmptyText(key, text) {
    const node = emptyOf(key);
    if (node) node.textContent = toStr(text);
  }

  function clearSectionState(key) {
    const unavail = unavailOf(key);
    if (unavail) unavail.hidden = true;
    const empty = emptyOf(key);
    if (empty) empty.hidden = true;
    const wrap = tableWrapOf(key);
    if (wrap) wrap.hidden = false;
    if (key === 'horas' && refs.hoursWrap) refs.hoursWrap.hidden = false;
  }

  function showUnavailable(key, err) {
    const body = bodyOf(key);
    if (body) clearNode(body);
    const wrap = tableWrapOf(key);
    if (wrap) wrap.hidden = true;
    const empty = emptyOf(key);
    if (empty) empty.hidden = true;
    const unavail = unavailOf(key);
    if (unavail) {
      const detail = unavail.querySelector('.rep-unavail__detail');
      if (detail) detail.textContent = errorText(err);
      unavail.hidden = false;
    }
    if (key === 'horas' && refs.hoursWrap) refs.hoursWrap.hidden = true;
    renderFoot(key, null);
    setNote(key, '');
    clearExport(key);
  }

  function showEmpty(key) {
    const wrap = tableWrapOf(key);
    if (wrap) wrap.hidden = true;
    const unavail = unavailOf(key);
    if (unavail) unavail.hidden = true;
    const empty = emptyOf(key);
    if (empty) empty.hidden = false;
    if (key === 'horas' && refs.hoursWrap) refs.hoursWrap.hidden = true;
    renderFoot(key, null);
    clearExport(key);
  }

  function cell(text, className) {
    return el('td', className || '', toStr(text));
  }

  function badge(text, kind) {
    return el('span', `rep-badge${kind ? ` rep-badge--${kind}` : ''}`, text);
  }

  function renderFoot(key, cells) {
    const selector = FOOT_SELECTORS[key];
    if (!selector) return;
    const foot = q(selector);
    if (!foot) return;
    clearNode(foot);
    if (!cells || cells.length === 0) {
      foot.hidden = true;
      return;
    }
    const tr = document.createElement('tr');
    for (const item of cells) tr.appendChild(cell(item.text, item.className || ''));
    foot.appendChild(tr);
    foot.hidden = false;
  }

  function syncExportButton() {
    const current = state.exports[state.tab];
    if (refs.exportBtn) refs.exportBtn.disabled = !(current && current.rows && current.rows.length > 0);
  }

  function setExport(tab, headers, rows) {
    state.exports[tab] = { name: tab, headers, rows };
    if (state.tab === tab) syncExportButton();
  }

  function clearExport(tab) {
    delete state.exports[tab];
    if (state.tab === tab) syncExportButton();
  }

  function statusInfo(status) {
    const key = toStr(status).toLowerCase();
    if (STATUS_LABELS[key]) return STATUS_LABELS[key];
    return { label: key ? key.replace(/_/g, ' ') : '—', kind: '' };
  }

  /* ── período ───────────────────────────────────────────────────────────── */

  function readPeriod() {
    let from = toStr(refs.from && refs.from.value).trim();
    let to = toStr(refs.to && refs.to.value).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) from = todayISO();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(to)) to = from;
    if (from > to) {
      const swap = from;
      from = to;
      to = swap;
    }
    state.from = from;
    state.to = to;
    if (refs.from) refs.from.value = from;
    if (refs.to) refs.to.value = to;
  }

  function periodDays() {
    const start = Date.parse(`${state.from}T00:00:00`);
    const end = Date.parse(`${state.to}T00:00:00`);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return 1;
    return Math.max(1, Math.round((end - start) / 86400000) + 1);
  }

  function updatePeriodLabel() {
    if (!refs.period) return;
    if (state.from === state.to) {
      refs.period.textContent = `Día: ${fmt.date(`${state.from}T00:00:00`)}`;
      return;
    }
    refs.period.textContent =
      `Del ${fmt.date(`${state.from}T00:00:00`)} al ${fmt.date(`${state.to}T00:00:00`)} · ${int(periodDays())} día(s)`;
  }

  /* ── filtros: estación / miembro / cantidad ────────────────────────────── */

  function fillSelect(select, options, selected) {
    if (!select) return;
    clearNode(select);
    for (const item of options) {
      const option = document.createElement('option');
      option.value = toStr(item.value);
      option.textContent = toStr(item.label);
      select.appendChild(option);
    }
    const wanted = toStr(selected);
    if (Array.from(select.options).some((option) => option.value === wanted)) select.value = wanted;
  }

  function selectedStationName() {
    if (!state.stationId) return '';
    const id = toNum(state.stationId, 0);
    const found = state.lookups ? state.lookups.stations.find((station) => station.id === id) : null;
    return found ? found.name : `PC ${id}`;
  }

  function selectedClient() {
    if (!state.clientId || !state.lookups) return null;
    const id = toNum(state.clientId, 0);
    return state.lookups.clients.find((client) => client.id === id) || null;
  }

  function selectedClientName() {
    const client = selectedClient();
    return client ? client.name : '';
  }

  function filtersSuffix(parts) {
    const labels = [];
    if (parts.includes('station') && state.stationId) labels.push(`estación ${selectedStationName()}`);
    if (parts.includes('member') && state.clientId && selectedClientName()) labels.push(`miembro ${selectedClientName()}`);
    return labels.length ? ` · Filtro: ${labels.join(' · ')}` : '';
  }

  function matchesStationId(row) {
    if (!state.stationId) return true;
    const id = toNum(firstOf(row, ['station_id', 'stationId', 'id'], -1));
    return id === toNum(state.stationId);
  }

  function matchesClientId(row) {
    if (!state.clientId) return true;
    const id = toNum(firstOf(row, ['client_id', 'clientId'], -1));
    return id === toNum(state.clientId);
  }

  function matchesClientName(text) {
    if (!state.clientId) return true;
    const client = selectedClient();
    if (!client) return true;
    const haystack = toStr(text).toLowerCase();
    if (!haystack) return false;
    const full = toStr(client.name).toLowerCase();
    const user = toStr(client.username).toLowerCase();
    return (full && haystack.includes(full)) || (user && haystack.includes(user));
  }

  function matchesStationName(text) {
    if (!state.stationId) return true;
    const name = selectedStationName().toLowerCase();
    if (!name) return true;
    return toStr(text).toLowerCase().includes(name);
  }

  async function ensureLookups(seq) {
    if (state.lookups) return state.lookups;
    if (state.lookupPromise) return state.lookupPromise;

    state.lookupPromise = (async () => {
      let stationsRaw = [];
      let clientsRaw = [];

      try {
        if (ctx && ctx.store && typeof ctx.store.get === 'function') {
          const snapshot = ctx.store.get();
          if (snapshot && Array.isArray(snapshot.stations)) stationsRaw = snapshot.stations;
          if (snapshot && Array.isArray(snapshot.clients)) clientsRaw = snapshot.clients;
        }
      } catch (_err) { /* store opcional */ }

      if (!stationsRaw.length) {
        try {
          const list = await ctx.api.get('/stations/');
          if (Array.isArray(list)) stationsRaw = list;
        } catch (_err) { /* sin nombres de estación */ }
      }
      if (state.disposed || seq !== state.seq) return null;

      if (!clientsRaw.length) {
        try {
          const list = await ctx.api.get('/clients/', { active_only: 'true' });
          if (Array.isArray(list)) clientsRaw = list;
        } catch (_err) { /* sin nombres de cliente */ }
      }

      const stations = stationsRaw
        .map((row) => ({
          id: toNum(firstOf(row, ['id'], 0)),
          name: toStr(firstOf(row, ['name', 'station_name'])) || `PC ${toNum(firstOf(row, ['id'], 0))}`,
        }))
        .filter((station) => station.id > 0);

      const clients = clientsRaw
        .map((row) => {
          const id = toNum(firstOf(row, ['id'], 0));
          return {
            id,
            name: toStr(firstOf(row, ['full_name', 'username'])) || `Cliente ${id}`,
            username: toStr(firstOf(row, ['username'], '')),
            isActive: firstOf(row, ['is_active', 'active'], true) !== false,
          };
        })
        .filter((client) => client.id > 0);

      return {
        stations,
        clients,
        stationMap: new Map(stations.map((station) => [station.id, station.name])),
        clientMap: new Map(clients.map((client) => [client.id, client.name])),
      };
    })();

    try {
      const lookups = await state.lookupPromise;
      if (!state.disposed && lookups) state.lookups = lookups;
      return lookups || { stations: [], clients: [], stationMap: new Map(), clientMap: new Map() };
    } finally {
      state.lookupPromise = null;
    }
  }

  async function loadFilterOptions(seq) {
    const lookups = await ensureLookups(seq);
    if (state.disposed || seq !== state.seq || !lookups) return;
    fillSelect(
      refs.station,
      [{ value: '', label: 'Todas las estaciones' }, ...lookups.stations.map((station) => ({ value: String(station.id), label: station.name }))],
      state.stationId,
    );
    fillSelect(
      refs.member,
      [
        { value: '', label: 'Todos los miembros' },
        ...lookups.clients
          .filter((client) => client.isActive)
          .map((client) => ({
            value: String(client.id),
            label: client.username ? `${client.name} (${client.username})` : client.name,
          })),
      ],
      state.clientId,
    );
  }

  async function ensureUsers(seq) {
    if (state.users) return state.users;
    if (state.usersPromise) return state.usersPromise;
    state.usersPromise = (async () => {
      const map = new Map();
      try {
        const data = await ctx.api.get('/users/');
        for (const row of Array.isArray(data) ? data : []) {
          const id = toNum(firstOf(row, ['id'], 0));
          if (!id) continue;
          map.set(id, toStr(firstOf(row, ['full_name', 'username'])) || `Usuario ${id}`);
        }
      } catch (_err) { /* sin nombres de operador: se muestra "Operador #id" */ }
      return map;
    })();
    try {
      const map = await state.usersPromise;
      if (!state.disposed && seq === state.seq) state.users = map;
      return map;
    } finally {
      state.usersPromise = null;
    }
  }

  /* ── KPIs ──────────────────────────────────────────────────────────────── */

  function kpiCard(label, value, hint, variant) {
    const card = el('div', `rep-kpi${variant ? ` rep-kpi--${variant}` : ''}`);
    card.append(
      el('span', 'rep-kpi__label', label),
      el('span', 'rep-kpi__value', value),
      el('span', 'rep-kpi__hint', hint || ''),
    );
    return card;
  }

  function renderKpis(metrics, summary, metricsError, summaryError) {
    if (!refs.kpis) return;
    clearNode(refs.kpis);
    const m = metrics && typeof metrics === 'object' ? metrics : {};
    const s = summary && typeof summary === 'object' ? summary : {};

    const inUse = firstOf(m, ['stations_in_use', 'occupied_stations', 'in_use'], 0);
    const totalStations = firstOf(m, ['total_stations'], 0);
    const todaySessions = firstOf(m, ['today_sessions', 'total_sessions_today'], 0);
    const activeClients = firstOf(m, ['active_clients', 'total_clients'], 0);
    const periodRevenue = firstOf(s, ['total_revenue', 'revenue'], 0);
    const periodSessions = firstOf(s, ['total_sessions', 'sessions'], 0);
    const avgMinutes = firstOf(s, ['avg_session_minutes', 'avg_minutes'], null);
    const hoursSold = firstOf(s, ['total_hours_sold', 'hours_sold', 'hours'], null);

    if (metricsError) {
      refs.kpis.append(
        kpiCard('Ingresos de hoy', '—', 'No disponible', 'muted'),
        kpiCard('Sesiones de hoy', '—', 'No disponible', 'muted'),
        kpiCard('Estaciones en uso', '—', 'No disponible', 'muted'),
        kpiCard('Clientes activos', '—', 'No disponible', 'muted'),
      );
    } else {
      refs.kpis.append(
        kpiCard('Ingresos de hoy', money(firstOf(m, ['today_revenue', 'total_revenue'], 0)), 'Caja acumulada del día', 'accent'),
        kpiCard('Sesiones de hoy', int(todaySessions), 'Sesiones iniciadas hoy'),
        kpiCard('Estaciones en uso', `${int(inUse)}/${int(totalStations)}`, 'Ocupadas sobre el total'),
        kpiCard('Clientes activos', int(activeClients), 'Cuentas con sesión activa'),
      );
    }

    if (summaryError) {
      refs.kpis.append(
        kpiCard('Ingresos del período', '—', 'No disponible', 'muted'),
        kpiCard('Sesiones del período', '—', 'No disponible', 'muted'),
        kpiCard('Promedio por sesión', '—', 'No disponible', 'muted'),
        kpiCard('Horas vendidas', '—', 'No disponible', 'muted'),
      );
    } else {
      refs.kpis.append(
        kpiCard('Ingresos del período', money(periodRevenue), `Del ${fmt.date(`${state.from}T00:00:00`)} al ${fmt.date(`${state.to}T00:00:00`)}`, 'accent'),
        kpiCard('Sesiones del período', int(periodSessions), `${int(periodDays())} día(s) en el rango`),
        kpiCard('Promedio por sesión', avgMinutes === null ? '—' : `${num1(avgMinutes)} min`, 'Duración media'),
        kpiCard('Horas vendidas', hoursSold === null ? '—' : `${num1(hoursSold)} h`, 'Tiempo facturado'),
      );
    }
  }

  async function loadKpis(kpiSeq) {
    let metrics = null;
    let summary = null;
    let metricsError = null;
    let summaryError = null;

    await Promise.all([
      ctx.api.get('/dashboard/metrics')
        .then((data) => { metrics = data; })
        .catch((err) => { metricsError = err; }),
      ctx.api.get('/dashboard/report/summary', { start: state.from, end: state.to })
        .then((data) => { summary = data; })
        .catch((err) => { summaryError = err; }),
    ]);

    if (state.disposed || kpiSeq !== state.kpiSeq) return;
    renderKpis(metrics, summary, metricsError, summaryError);
  }

  /* ── 1) Sesiones ───────────────────────────────────────────────────────── */

  function updatePager(shownCount, pageRows, totalShown) {
    if (!refs.pageLabel) return;
    const page = Math.floor(state.sessions.offset / state.limit) + 1;
    refs.pageLabel.textContent = `Página ${int(page)}`;
    if (refs.prev) refs.prev.disabled = state.sessions.offset <= 0;
    if (refs.next) refs.next.disabled = !state.sessions.hasNext;
    if (refs.sessionsHint) {
      refs.sessionsHint.hidden = false;
      refs.sessionsHint.textContent = pageRows
        ? `${int(shownCount)} de ${int(pageRows)} sesiones visibles en esta página · ${int(totalShown)} mostradas en total`
        : 'Sin sesiones que mostrar.';
    }
  }

  function renderSessions(rawRows, lookups) {
    const body = bodyOf('sesiones');
    if (!body) return;
    clearNode(body);
    let rows = rawRows;
    if (state.stationId) rows = rows.filter((row) => matchesStationId(row));
    if (state.clientId) rows = rows.filter((row) => matchesClientId(row));

    const exportRows = [];
    for (const row of rows) {
      const stationId = toNum(firstOf(row, ['station_id', 'stationId'], 0));
      const clientId = toNum(firstOf(row, ['client_id', 'clientId'], 0));
      const clientName =
        toStr(firstOf(row, ['client_full_name', 'client_name', 'clientName'])) ||
        (lookups && lookups.clientMap.get(clientId)) ||
        (clientId ? `Cliente #${clientId}` : '—');
      const stationName =
        toStr(firstOf(row, ['station_name', 'stationName'])) ||
        (lookups && lookups.stationMap.get(stationId)) ||
        (stationId ? `PC ${stationId}` : '—');
      const startedAt = firstOf(row, ['started_at', 'startedAt'], null);
      const endedAt = firstOf(row, ['ended_at', 'endedAt'], null);
      const seconds = toNum(firstOf(row, ['total_seconds', 'duration_seconds', 'elapsed_seconds'], 0));
      const cost = toNum(firstOf(row, ['total_cost', 'cost', 'amount'], 0));
      const status = statusInfo(firstOf(row, ['status', 'session_status'], ''));

      const tr = document.createElement('tr');
      const startText = startedAt ? fmt.datetime(startedAt) : '—';
      const endText = endedAt ? fmt.datetime(endedAt) : 'En curso';
      const durationText = fmt.duration(seconds);
      const costText = money(cost);
      const statusCell = document.createElement('td');
      statusCell.appendChild(badge(status.label, status.kind));

      tr.append(
        cell(startText, 'rep-mono'),
        cell(endText, endedAt ? 'rep-mono' : 'rep-cell-muted'),
        cell(clientName, 'rep-cell-strong'),
        cell(stationName),
        cell(durationText, 'rep-num'),
        cell(costText, 'rep-num'),
        statusCell,
      );
      body.appendChild(tr);
      exportRows.push([startText, endText, clientName, stationName, durationText, costText, status.label]);
    }

    setNote('sesiones', `Historial del servidor (no filtra por fecha)${filtersSuffix(['station', 'member'])}.`);
    if (rows.length === 0) {
      setEmptyText('sesiones', rawRows.length ? 'Ninguna sesión de esta página coincide con el filtro.' : DEFAULT_EMPTY.sesiones);
      showEmpty('sesiones');
      updatePager(0, rawRows.length, state.sessions.offset);
      return;
    }

    setExport('sesiones', ['Inicio', 'Fin', 'Cliente', 'PC', 'Duración', 'Costo', 'Estado'], exportRows);
    updatePager(rows.length, rawRows.length, state.sessions.offset + rawRows.length);
  }

  async function loadSessions(seq) {
    clearSectionState('sesiones');
    setNote('sesiones', 'Cargando…');
    if (refs.prev) refs.prev.disabled = true;
    if (refs.next) refs.next.disabled = true;

    try {
      const data = await ctx.api.get('/dashboard/session-history', {
        limit: state.limit,
        offset: state.sessions.offset,
      });
      if (state.disposed || seq !== state.seq) return;
      const rows = Array.isArray(data) ? data : [];
      const lookups = await ensureLookups(seq);
      if (state.disposed || seq !== state.seq) return;
      state.sessions.hasNext = rows.length >= state.limit;
      state.cache.sesiones = true;
      renderSessions(rows, lookups);
    } catch (err) {
      if (state.disposed || seq !== state.seq) return;
      state.sessions.hasNext = false;
      showUnavailable('sesiones', err);
      updatePager(0, 0, state.sessions.offset);
      if (refs.sessionsHint) refs.sessionsHint.hidden = true;
    }
  }

  /* ── 2) Miembros (sesiones agregadas por cliente) ──────────────────────── */

  function aggregateMembers(sessionRows, lookups) {
    const map = new Map();
    for (const row of sessionRows) {
      const clientId = toNum(firstOf(row, ['client_id', 'clientId'], 0));
      const rowUsername = toStr(firstOf(row, ['username'], ''));
      const rowFullName = toStr(firstOf(row, ['full_name', 'fullName', 'client_full_name', 'client_name']));
      const match = clientId && lookups ? lookups.clients.find((client) => client.id === clientId) : null;
      const key = clientId || rowUsername || 'anon';
      let entry = map.get(key);
      if (!entry) {
        entry = {
          clientId: clientId || null,
          name: rowFullName || (match ? match.name : '') || (clientId ? `Cliente #${clientId}` : 'Sin miembro'),
          username: rowUsername || (match ? match.username : ''),
          sessions: 0,
          seconds: 0,
          revenue: 0,
        };
        map.set(key, entry);
      }
      entry.sessions += 1;
      entry.seconds += toNum(firstOf(row, ['total_seconds', 'elapsed_seconds', 'duration_seconds'], 0));
      entry.revenue += toNum(firstOf(row, ['total_cost', 'cost', 'amount'], 0));
      if (!entry.username && rowUsername) entry.username = rowUsername;
      if (!entry.name && rowFullName) entry.name = rowFullName;
    }
    return Array.from(map.values()).sort((a, b) => b.revenue - a.revenue);
  }

  function renderMembers() {
    const data = state.data.miembros;
    const body = bodyOf('miembros');
    if (!body || !data) return;
    clearNode(body);
    const search = state.search.miembros.trim().toLowerCase();
    let rows = data.members;
    if (search) {
      rows = rows.filter((row) => `${row.name} ${row.username}`.toLowerCase().includes(search));
    }
    const visible = rows.slice(0, state.limit);
    const totalSessions = visible.reduce((acc, row) => acc + row.sessions, 0);
    const totalMinutes = visible.reduce((acc, row) => acc + row.seconds, 0) / 60;
    const totalRevenue = visible.reduce((acc, row) => acc + row.revenue, 0);

    const exportRows = [];
    for (const row of visible) {
      const minutes = row.seconds / 60;
      const tr = document.createElement('tr');
      tr.append(
        cell(row.name, 'rep-cell-strong'),
        cell(row.username ? `@${row.username}` : '—', row.username ? 'rep-mono' : 'rep-cell-muted'),
        cell(int(row.sessions), 'rep-num'),
        cell(num1(minutes), 'rep-num'),
        cell(money(row.revenue), 'rep-num'),
      );
      body.appendChild(tr);
      exportRows.push([row.name, row.username || '', int(row.sessions), num1(minutes), money(row.revenue)]);
    }

    renderFoot('miembros', visible.length ? [
      { text: `Total (${int(visible.length)})`, className: 'rep-cell-strong' },
      { text: '' },
      { text: int(totalSessions), className: 'rep-num' },
      { text: num1(totalMinutes), className: 'rep-num' },
      { text: money(totalRevenue), className: 'rep-num' },
    ] : null);

    setNote(
      'miembros',
      `${int(visible.length)} miembro(s) · ${int(totalSessions)} sesiones` +
      `${rows.length > visible.length ? ` · mostrando ${int(visible.length)} de ${int(rows.length)}` : ''}` +
      `${filtersSuffix(['member'])}${search ? ` · búsqueda “${state.search.miembros}”` : ''}`,
    );

    if (visible.length === 0) {
      setEmptyText('miembros', data.sessionCount ? 'Ningún miembro coincide con la búsqueda.' : DEFAULT_EMPTY.miembros);
      showEmpty('miembros');
      return;
    }
    setExport('miembros', ['Cliente', 'Usuario', 'Sesiones', 'Minutos', 'Ingreso'], exportRows);
  }

  async function loadMembers(seq) {
    clearSectionState('miembros');
    setNote('miembros', 'Cargando…');
    try {
      const params = { start: state.from, end: state.to };
      if (state.clientId) params.client_id = state.clientId;
      const data = await ctx.api.get('/dashboard/report/member-sessions', params);
      if (state.disposed || seq !== state.seq) return;
      const rows = Array.isArray(data) ? data : [];
      const lookups = await ensureLookups(seq);
      if (state.disposed || seq !== state.seq) return;
      let filtered = rows;
      if (state.clientId) filtered = rows.filter((row) => matchesClientId(row));
      state.data.miembros = { members: aggregateMembers(filtered, lookups), sessionCount: filtered.length };
      state.cache.miembros = true;
      renderMembers();
    } catch (err) {
      if (state.disposed || seq !== state.seq) return;
      state.data.miembros = null;
      showUnavailable('miembros', err);
    }
  }

  /* ── 3) Cafetería (movimientos / transacciones) ────────────────────────── */

  function normalizeTxn(row) {
    return {
      clientId: firstOf(row, ['client_id', 'clientId'], null),
      stationId: firstOf(row, ['station_id', 'stationId'], null),
      client: toStr(firstOf(row, ['client_username', 'client_fullname', 'client_name'])) || '—',
      concept: toStr(firstOf(row, ['description', 'concept', 'detail'])) || '—',
      method: normalizeMethod(firstOf(row, ['payment_method', 'method'], '')),
      amount: toNum(firstOf(row, ['amount', 'total'], 0)),
      createdAt: firstOf(row, ['created_at', 'createdAt', 'date'], ''),
    };
  }

  function renderCafeteria() {
    const data = state.data.cafeteria;
    const body = bodyOf('cafeteria');
    if (!body || !data) return;
    clearNode(body);

    const hasClient = data.rows.some((row) => row.clientId !== null && row.clientId !== undefined);
    const hasStation = data.rows.some((row) => row.stationId !== null && row.stationId !== undefined);
    let rows = data.rows;
    if (state.cafMethod) rows = rows.filter((row) => row.method === state.cafMethod);
    if (state.clientId && hasClient) rows = rows.filter((row) => toNum(row.clientId, -1) === toNum(state.clientId));
    if (state.stationId && hasStation) rows = rows.filter((row) => toNum(row.stationId, -1) === toNum(state.stationId));

    const visible = rows.slice(0, state.limit);
    let income = 0;
    let expense = 0;
    const exportRows = [];

    for (const row of visible) {
      if (row.amount < 0) expense += Math.abs(row.amount);
      else income += row.amount;
      const whenText = row.createdAt ? fmt.datetime(row.createdAt) : '—';
      const amountText = money(row.amount);
      const methodCell = document.createElement('td');
      methodCell.appendChild(el('span', 'rep-method', row.method));
      const tr = document.createElement('tr');
      tr.append(
        cell(whenText, 'rep-mono rep-cell-nowrap'),
        cell(row.client, 'rep-cell-strong'),
        cell(row.concept, 'rep-cell-desc'),
        methodCell,
        cell(amountText, 'rep-num'),
      );
      body.appendChild(tr);
      exportRows.push([whenText, row.client, row.concept, row.method, amountText]);
    }

    const net = income - expense;
    renderFoot('cafeteria', visible.length ? [
      { text: `Total (${int(visible.length)})`, className: 'rep-cell-strong' },
      { text: '' },
      { text: '' },
      { text: '' },
      { text: money(net), className: 'rep-num' },
    ] : null);

    const baseNote =
      `Ingresos ${money(income)} · Egresos ${money(expense)} · Neto ${money(net)}` +
      `${rows.length > visible.length ? ` · mostrando ${int(visible.length)} de ${int(rows.length)}` : ''}` +
      `${filtersSuffix(['station', 'member'])}${state.cafMethod ? ` · método ${state.cafMethod}` : ''}`;
    const clientNote = state.clientId && !hasClient ? ' · el origen no informa cliente por movimiento' : '';
    const stationNote = state.stationId && !hasStation ? ' · el origen no informa estación por movimiento' : '';
    setNote('cafeteria', `${baseNote}${clientNote}${stationNote}`);

    if (visible.length === 0) {
      setEmptyText(
        'cafeteria',
        data.rows.length ? 'Ningún movimiento coincide con los filtros.' : DEFAULT_EMPTY.cafeteria,
      );
      showEmpty('cafeteria');
      return;
    }
    setExport('cafeteria', ['Fecha / hora', 'Cliente', 'Concepto', 'Método', 'Monto'], exportRows);
  }

  async function loadCafeteria(seq) {
    clearSectionState('cafeteria');
    setNote('cafeteria', 'Cargando…');
    try {
      const data = await ctx.api.get('/dashboard/report/transactions', { start: state.from, end: state.to });
      if (state.disposed || seq !== state.seq) return;
      const rows = (Array.isArray(data) ? data : []).map(normalizeTxn);
      state.data.cafeteria = { rows };
      state.cache.cafeteria = true;
      renderCafeteria();
    } catch (err) {
      if (state.disposed || seq !== state.seq) return;
      state.data.cafeteria = null;
      showUnavailable('cafeteria', err);
    }
  }

  /* ── 4) Ingresos por día ───────────────────────────────────────────────── */

  async function loadRevenue(seq) {
    clearSectionState('ingresos');
    setNote('ingresos', 'Cargando…');
    try {
      const data = await ctx.api.get('/dashboard/revenue-report', { start: state.from, end: state.to });
      if (state.disposed || seq !== state.seq) return;
      const rows = Array.isArray(data) ? data : [];
      const body = bodyOf('ingresos');
      clearNode(body);

      let totalRevenue = 0;
      let totalCount = 0;
      const exportRows = [];

      for (const row of rows) {
        const dateValue = firstOf(row, ['date', 'day'], '');
        const revenue = toNum(firstOf(row, ['revenue', 'total', 'amount'], 0));
        const count = toNum(firstOf(row, ['transactions', 'sessions', 'count'], 0));
        totalRevenue += revenue;
        totalCount += count;
        const dateText = dateValue ? fmt.date(`${toStr(dateValue).slice(0, 10)}T00:00:00`) : '—';
        const tr = document.createElement('tr');
        tr.append(
          cell(dateText, 'rep-mono'),
          cell(money(revenue), 'rep-num'),
          cell(int(count), 'rep-num'),
        );
        body.appendChild(tr);
        exportRows.push([dateText, money(revenue), int(count)]);
      }

      renderFoot('ingresos', rows.length ? [
        { text: 'Total', className: 'rep-cell-strong' },
        { text: money(totalRevenue), className: 'rep-num' },
        { text: int(totalCount), className: 'rep-num' },
      ] : null);

      if (rows.length === 0) {
        setNote('ingresos', '');
        showEmpty('ingresos');
        return;
      }
      state.cache.ingresos = true;
      setNote('ingresos', `${int(rows.length)} día(s) con movimiento`);
      setExport('ingresos', ['Fecha', 'Ingresos', 'Movimientos'], exportRows);
    } catch (err) {
      if (state.disposed || seq !== state.seq) return;
      renderFoot('ingresos', null);
      showUnavailable('ingresos', err);
    }
  }

  /* ── 5) Ingresos por grupo ─────────────────────────────────────────────── */

  async function loadGroupsReport(seq) {
    clearSectionState('grupos');
    setNote('grupos', 'Cargando…');
    try {
      const data = await ctx.api.get('/dashboard/report/revenue-by-group', { start: state.from, end: state.to });
      if (state.disposed || seq !== state.seq) return;
      const rows = Array.isArray(data) ? data : [];
      const body = bodyOf('grupos');
      clearNode(body);

      let totalRevenue = 0;
      let totalSessions = 0;
      const exportRows = [];

      for (const row of rows) {
        const name = toStr(firstOf(row, ['group_name', 'name', 'group'], '—'));
        const revenue = toNum(firstOf(row, ['revenue', 'total'], 0));
        const sessions = toNum(firstOf(row, ['sessions', 'count'], 0));
        const stations = firstOf(row, ['stations', 'station_count'], null);
        const avgMinutes = firstOf(row, ['avg_minutes', 'avgMinutes'], null);
        totalRevenue += revenue;
        totalSessions += sessions;

        const avgText = avgMinutes === null ? '—' : `${num1(avgMinutes)} min`;
        const tr = document.createElement('tr');
        tr.append(
          cell(name, 'rep-cell-strong'),
          cell(money(revenue), 'rep-num'),
          cell(int(sessions), 'rep-num'),
          cell(stations === null ? '—' : int(stations), 'rep-num'),
          cell(avgText, 'rep-num'),
        );
        body.appendChild(tr);
        exportRows.push([name, money(revenue), int(sessions), stations === null ? '' : int(stations), avgText]);
      }

      renderFoot('grupos', rows.length ? [
        { text: 'Total', className: 'rep-cell-strong' },
        { text: money(totalRevenue), className: 'rep-num' },
        { text: int(totalSessions), className: 'rep-num' },
        { text: '' },
        { text: '' },
      ] : null);

      if (rows.length === 0) {
        setNote('grupos', '');
        showEmpty('grupos');
        return;
      }
      state.cache.grupos = true;
      setNote('grupos', `${int(rows.length)} grupo(s)`);
      setExport('grupos', ['Grupo', 'Ingresos', 'Sesiones', 'Estaciones', 'Promedio'], exportRows);
    } catch (err) {
      if (state.disposed || seq !== state.seq) return;
      renderFoot('grupos', null);
      showUnavailable('grupos', err);
    }
  }

  /* ── 6) Uso por hora (barras horizontales con CSS) ─────────────────────── */

  function renderBars(hours) {
    const wrap = refs.hoursWrap;
    if (!wrap) return;
    clearNode(wrap);
    const max = hours.reduce((acc, row) => Math.max(acc, row.sessions), 0);
    const peak = max > 0 ? hours.find((row) => row.sessions === max) : null;

    for (const row of hours) {
      const barRow = el('div', 'rep-bar-row');
      if (row.sessions === 0) barRow.classList.add('is-empty');
      if (peak && row.sessions === peak.sessions && peak.sessions > 0) barRow.classList.add('is-peak');

      const label = el('span', 'rep-bar-label mono', `${pad2(row.hour)} h`);
      const track = el('div', 'rep-bar-track');
      const fill = el('div', 'rep-bar-fill');
      const pct = max > 0 ? Math.max(row.sessions > 0 ? 3 : 0, Math.round((row.sessions / max) * 100)) : 0;
      fill.style.width = `${Math.min(100, pct)}%`;
      track.appendChild(fill);

      const value = el('span', 'rep-bar-value', `${int(row.sessions)} sesiones · ${money(row.revenue)}`);

      barRow.append(label, track, value);
      wrap.appendChild(barRow);
    }
  }

  async function loadHourly(seq) {
    clearSectionState('horas');
    setNote('horas', 'Cargando…');
    try {
      const data = await ctx.api.get('/dashboard/report/hourly', { target_date: state.from });
      if (state.disposed || seq !== state.seq) return;
      const rows = Array.isArray(data) ? data : [];
      const byHour = new Map();
      for (const row of rows) {
        const hour = Math.max(0, Math.min(HOURS - 1, Math.floor(toNum(firstOf(row, ['hour', 'h'], 0)))));
        byHour.set(hour, {
          sessions: toNum(firstOf(row, ['sessions', 'count'], 0)),
          revenue: toNum(firstOf(row, ['revenue', 'total'], 0)),
        });
      }
      const hours = [];
      for (let hour = 0; hour < HOURS; hour += 1) {
        const found = byHour.get(hour) || { sessions: 0, revenue: 0 };
        hours.push({ hour, sessions: found.sessions, revenue: found.revenue });
      }
      const totalSessions = hours.reduce((acc, row) => acc + row.sessions, 0);
      const totalRevenue = hours.reduce((acc, row) => acc + row.revenue, 0);

      renderBars(hours);
      const dayText = fmt.date(`${state.from}T00:00:00`);

      if (totalSessions === 0 && totalRevenue === 0) {
        setNote('horas', '');
        showEmpty('horas');
        return;
      }

      state.cache.horas = true;
      setNote('horas', `Día ${dayText} · ${int(totalSessions)} sesiones · ${money(totalRevenue)}`);
      setExport(
        'horas',
        ['Hora', 'Sesiones', 'Ingresos'],
        hours.map((row) => [`${pad2(row.hour)}:00`, int(row.sessions), money(row.revenue)]),
      );
    } catch (err) {
      if (state.disposed || seq !== state.seq) return;
      showUnavailable('horas', err);
    }
  }

  /* ── 7) Top clientes ───────────────────────────────────────────────────── */

  async function loadTopClients(seq) {
    clearSectionState('top');
    setNote('top', 'Cargando…');
    try {
      const data = await ctx.api.get('/dashboard/report/top-clients', {
        start: state.from,
        end: state.to,
        limit: TOP_LIMIT,
      });
      if (state.disposed || seq !== state.seq) return;
      const rows = Array.isArray(data) ? data : [];
      const body = bodyOf('top');
      clearNode(body);
      const exportRows = [];

      const visible = state.clientId ? rows.filter((row) => matchesClientId(row)) : rows;
      visible.forEach((row, index) => {
        const name =
          toStr(firstOf(row, ['full_name', 'client_name', 'clientName'])) ||
          toStr(firstOf(row, ['username'], '')) ||
          `Cliente #${toNum(firstOf(row, ['client_id', 'id'], 0))}`;
        const tier = toStr(firstOf(row, ['tier', 'client_tier'], '')).toLowerCase();
        const revenue = toNum(firstOf(row, ['period_spent', 'revenue', 'total'], 0));
        const sessions = toNum(firstOf(row, ['sessions', 'count'], 0));
        const hoursRaw = firstOf(row, ['total_hours', 'hours'], null);
        const secondsRaw = firstOf(row, ['total_seconds'], null);
        const hours = hoursRaw !== null
          ? `${num1(hoursRaw)} h`
          : (secondsRaw !== null ? `${num1(toNum(secondsRaw) / 3600)} h` : '—');

        const tr = document.createElement('tr');
        const tierCell = document.createElement('td');
        if (tier) tierCell.appendChild(badge(tier, ''));
        else tierCell.textContent = '—';

        tr.append(
          cell(int(index + 1), 'rep-num rep-cell-muted'),
          cell(name, 'rep-cell-strong'),
          tierCell,
          cell(money(revenue), 'rep-num'),
          cell(int(sessions), 'rep-num'),
          cell(hours, 'rep-num'),
        );
        body.appendChild(tr);
        exportRows.push([int(index + 1), name, tier || '—', money(revenue), int(sessions), hours]);
      });

      if (visible.length === 0) {
        setNote('top', '');
        setEmptyText('top', rows.length ? 'El miembro filtrado no aparece en el top del período.' : DEFAULT_EMPTY.top);
        showEmpty('top');
        return;
      }
      state.cache.top = true;
      setNote('top', `Top ${int(visible.length)} del período${filtersSuffix(['member'])}`);
      setExport('top', ['#', 'Cliente', 'Nivel', 'Ingresos', 'Sesiones', 'Horas'], exportRows);
    } catch (err) {
      if (state.disposed || seq !== state.seq) return;
      showUnavailable('top', err);
    }
  }

  /* ── 8) Ventas (POS: sales_history_json, respaldo transacciones) ───────── */

  function ticketDateISO(ticket) {
    const raw = toStr(firstOf(ticket, ['created_at', 'createdAt', 'sale_date', 'saleDate', 'date'], ''));
    const match = raw.match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : '';
  }

  function ticketItems(ticket) {
    const count = firstOf(ticket, ['item_count', 'items_count'], null);
    if (count !== null) return toNum(count);
    const items = firstOf(ticket, ['items'], null);
    if (Array.isArray(items)) {
      return items.reduce((acc, item) => acc + toNum(firstOf(item, ['qty', 'quantity'], 1), 1), 0);
    }
    return null;
  }

  function normalizeTicket(ticket) {
    return {
      folio: toStr(firstOf(ticket, ['folio', 'ticket_no', 'ticketNo', 'id'], '')) || '—',
      dateISO: ticketDateISO(ticket),
      rawDate: firstOf(ticket, ['created_at', 'createdAt'], ''),
      saleDate: toStr(firstOf(ticket, ['sale_date', 'saleDate'], '')),
      timeLabel: toStr(firstOf(ticket, ['time_label', 'timeLabel'], '')),
      client: toStr(firstOf(ticket, ['client_name', 'client', 'client_username', 'client_fullname'], '')) || '—',
      pc: toStr(firstOf(ticket, ['pc_name', 'station_name', 'pc'], '')) || '—',
      items: ticketItems(ticket),
      total: toNum(firstOf(ticket, ['total', 'amount'], 0)),
      method: normalizeMethod(firstOf(ticket, ['payment_method', 'method'], '')),
      status: normalizeSaleStatus(firstOf(ticket, ['status', 'estado'], 'Cobrada')),
    };
  }

  function ticketDateTimeText(ticket) {
    if (ticket.rawDate) {
      const parsed = fmt.datetime(ticket.rawDate);
      if (parsed !== '—') return parsed;
    }
    if (ticket.saleDate && ticket.timeLabel) {
      return `${fmt.date(`${ticket.saleDate}T00:00:00`)} ${ticket.timeLabel}`;
    }
    if (ticket.saleDate) return fmt.date(`${ticket.saleDate}T00:00:00`);
    return '—';
  }

  function ticketSortValue(ticket) {
    const parsed = Date.parse(ticket.rawDate || ticket.dateISO || '');
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function transactionsToTickets(rows) {
    return rows.map((row) => {
      const normalized = normalizeTxn(row);
      const dateISO = toStr(firstOf(row, ['created_at', 'date'], '')).slice(0, 10);
      return {
        folio: '—',
        dateISO,
        rawDate: firstOf(row, ['created_at', 'date'], ''),
        saleDate: dateISO,
        client: normalized.client,
        pc: '—',
        items: null,
        total: normalized.amount,
        method: normalized.method,
        status: normalized.amount < 0 ? 'Devuelta' : 'Cobrada',
        concept: normalized.concept,
      };
    });
  }

  function renderSales() {
    const data = state.data.ventas;
    const body = bodyOf('ventas');
    if (!body || !data) return;
    clearNode(body);

    let rows = data.rows;
    if (state.saleStatus) rows = rows.filter((row) => row.status === state.saleStatus);
    if (state.stationId) rows = rows.filter((row) => matchesStationName(row.pc));
    if (state.clientId) rows = rows.filter((row) => matchesClientName(row.client));
    const search = state.search.ventas.trim().toLowerCase();
    if (search) {
      rows = rows.filter((row) => `${row.folio} ${row.client} ${row.pc}`.toLowerCase().includes(search));
    }
    const visible = rows.slice(0, state.limit);
    const totalVisible = visible.reduce((acc, row) => acc + row.total, 0);
    const exportRows = [];

    for (const row of visible) {
      const whenText = ticketDateTimeText(row);
      const statusKind = SALE_STATUS_KIND[row.status] || '';
      const statusCell = document.createElement('td');
      statusCell.appendChild(badge(row.status, statusKind));
      const methodCell = document.createElement('td');
      methodCell.appendChild(el('span', 'rep-method', row.method));

      const tr = document.createElement('tr');
      tr.append(
        cell(row.folio, 'rep-mono rep-cell-nowrap'),
        cell(whenText, 'rep-mono rep-cell-nowrap'),
        cell(row.client, 'rep-cell-strong'),
        cell(row.pc),
        cell(row.items === null ? '—' : int(row.items), 'rep-num'),
        cell(money(row.total), 'rep-num'),
        methodCell,
        statusCell,
      );
      body.appendChild(tr);
      exportRows.push([
        row.folio, whenText, row.client, row.pc,
        row.items === null ? '' : int(row.items), money(row.total), row.method, row.status,
      ]);
    }

    renderFoot('ventas', visible.length ? [
      { text: `Total visible (${int(visible.length)})`, className: 'rep-cell-strong' },
      { text: '' },
      { text: '' },
      { text: '' },
      { text: '' },
      { text: money(totalVisible), className: 'rep-num' },
      { text: '' },
      { text: '' },
    ] : null);

    const sourceNote = data.source === 'transactions' ? 'origen: transacciones (respaldo)' : 'origen: sales_history_json';
    setNote(
      'ventas',
      `Total del rango ${money(data.rangeTotal)} (${int(data.rangeCount)} venta(s)) · ${
        state.saleStatus ? `estado ${state.saleStatus}` : 'todos los estados'
      }${search ? ` · búsqueda “${state.search.ventas}”` : ''}${
        rows.length > visible.length ? ` · mostrando ${int(visible.length)} de ${int(rows.length)}` : ''
      }${filtersSuffix(['station', 'member'])} · ${sourceNote}`,
    );

    if (visible.length === 0) {
      setEmptyText(
        'ventas',
        data.rows.length ? 'Ninguna venta coincide con los filtros.' : DEFAULT_EMPTY.ventas,
      );
      showEmpty('ventas');
      return;
    }
    setExport('ventas', ['Folio', 'Fecha / hora', 'Cliente', 'PC', 'Ítems', 'Total', 'Método', 'Estado'], exportRows);
  }

  async function loadSales(seq) {
    clearSectionState('ventas');
    setNote('ventas', 'Cargando…');
    let configError = null;
    let tickets = [];
    let source = 'config';

    try {
      const config = await ctx.api.get('/config/');
      if (state.disposed || seq !== state.seq) return;
      const raw = config && typeof config === 'object' ? firstOf(config, ['sales_history_json'], '') : '';
      tickets = parseSalesHistory(raw);
    } catch (err) {
      configError = err;
    }
    if (state.disposed || seq !== state.seq) return;

    if (tickets.length === 0) {
      try {
        const fallback = await ctx.api.get('/dashboard/report/transactions', { start: state.from, end: state.to });
        if (state.disposed || seq !== state.seq) return;
        const fallbackRows = (Array.isArray(fallback) ? fallback : []).map(normalizeTxn);
        tickets = transactionsToTickets(fallbackRows);
        source = 'transactions';
      } catch (err) {
        if (state.disposed || seq !== state.seq) return;
        showUnavailable('ventas', configError || err);
        return;
      }
    }

    const normalized = tickets.map(normalizeTicket);
    const rangeRows = normalized.filter((ticket) => (
      !ticket.dateISO || (ticket.dateISO >= state.from && ticket.dateISO <= state.to)
    ));
    rangeRows.sort((a, b) => ticketSortValue(b) - ticketSortValue(a));

    state.data.ventas = {
      rows: rangeRows,
      rangeTotal: rangeRows.reduce((acc, ticket) => acc + ticket.total, 0),
      rangeCount: rangeRows.length,
      source,
    };
    state.cache.ventas = true;
    renderSales();
  }

  /* ── 9) Cierres de caja ────────────────────────────────────────────────── */

  function normalizeClose(row) {
    return {
      id: toNum(firstOf(row, ['id'], 0)),
      at: firstOf(row, ['created_at', 'closed_at', 'date'], ''),
      operatorId: firstOf(row, ['operator_id'], null),
      operatorName: toStr(firstOf(row, ['operator_name', 'operator', 'cashier'], '')),
      cash: toNum(firstOf(row, ['total_cash'], 0)),
      card: toNum(firstOf(row, ['total_card'], 0)),
      transfer: firstOf(row, ['total_transfer', 'transfer'], null),
      expenses: toNum(firstOf(row, ['total_expenses'], 0)),
      notes: toStr(firstOf(row, ['notes'], '')),
    };
  }

  async function loadCashCloses(seq) {
    clearSectionState('cierres');
    setNote('cierres', 'Cargando…');
    try {
      const data = await ctx.api.get('/dashboard/cash-closes', { limit: state.limit });
      if (state.disposed || seq !== state.seq) return;
      const rows = (Array.isArray(data) ? data : []).map(normalizeClose);
      const users = await ensureUsers(seq);
      if (state.disposed || seq !== state.seq) return;
      const body = bodyOf('cierres');
      clearNode(body);

      let totalCash = 0;
      let totalCard = 0;
      let totalTransfer = 0;
      let totalAll = 0;
      const exportRows = [];

      for (const row of rows) {
        const operator =
          row.operatorName ||
          (row.operatorId !== null ? (users.get(toNum(row.operatorId, 0)) || `Operador #${toNum(row.operatorId, 0)}`) : '—');
        const transferText = row.transfer === null ? '—' : money(row.transfer);
        const total = row.cash + row.card + (row.transfer === null ? 0 : toNum(row.transfer));
        totalCash += row.cash;
        totalCard += row.card;
        if (row.transfer !== null) totalTransfer += toNum(row.transfer);
        totalAll += total;

        const atText = row.at ? fmt.datetime(row.at) : '—';
        const tr = document.createElement('tr');
        tr.append(
          cell(atText, 'rep-mono rep-cell-nowrap'),
          cell(operator, 'rep-cell-strong'),
          cell(money(row.cash), 'rep-num'),
          cell(money(row.card), 'rep-num'),
          cell(transferText, 'rep-num'),
          cell(money(total), 'rep-num'),
          cell(row.notes || '—', 'rep-cell-desc'),
        );
        body.appendChild(tr);
        exportRows.push([atText, operator, money(row.cash), money(row.card), transferText, money(total), row.notes || '']);
      }

      renderFoot('cierres', rows.length ? [
        { text: `Total (${int(rows.length)})`, className: 'rep-cell-strong' },
        { text: '' },
        { text: money(totalCash), className: 'rep-num' },
        { text: money(totalCard), className: 'rep-num' },
        { text: money(totalTransfer), className: 'rep-num' },
        { text: money(totalAll), className: 'rep-num' },
        { text: '' },
      ] : null);

      if (rows.length === 0) {
        setNote('cierres', '');
        showEmpty('cierres');
        return;
      }
      state.cache.cierres = true;
      setNote('cierres', `${int(rows.length)} cierre(s) · total vendido ${money(totalAll)}`);
      setExport('cierres', ['Fecha / hora', 'Operador', 'Efectivo', 'Tarjeta', 'Transferencia', 'Total', 'Notas'], exportRows);
    } catch (err) {
      if (state.disposed || seq !== state.seq) return;
      renderFoot('cierres', null);
      showUnavailable('cierres', err);
    }
  }

  /* ── 10) Uso de PCs ────────────────────────────────────────────────────── */

  async function loadPcs(seq) {
    clearSectionState('pcs');
    setNote('pcs', 'Cargando…');
    try {
      const data = await ctx.api.get('/dashboard/report/station-usage', { start: state.from, end: state.to });
      if (state.disposed || seq !== state.seq) return;
      let rows = (Array.isArray(data) ? data : []).map((row) => {
        const sessions = toNum(firstOf(row, ['sessions', 'count'], 0));
        const hoursValue = firstOf(row, ['total_hours', 'hours'], null);
        const hours = hoursValue === null ? null : toNum(hoursValue);
        return {
          stationId: toNum(firstOf(row, ['station_id', 'id'], 0)),
          stationName:
            toStr(firstOf(row, ['station_name', 'name'])) ||
            `PC ${toNum(firstOf(row, ['station_id', 'id'], 0))}`,
          type: toStr(firstOf(row, ['station_type', 'type'], '')).toLowerCase(),
          sessions,
          hours,
          avgMinutes: hours !== null && sessions > 0 ? (hours * 60) / sessions : null,
          revenue: toNum(firstOf(row, ['revenue', 'total'], 0)),
        };
      });
      if (state.stationId) rows = rows.filter((row) => row.stationId === toNum(state.stationId));

      const body = bodyOf('pcs');
      clearNode(body);
      let totalSessions = 0;
      let totalHours = 0;
      let totalRevenue = 0;
      const exportRows = [];

      for (const row of rows) {
        const typeLabel = STATION_TYPE_LABELS[row.type] || (row.type || '—');
        const hoursText = row.hours === null ? '—' : `${num1(row.hours)} h`;
        const avgText = row.avgMinutes === null ? '—' : `${num1(row.avgMinutes)} min`;
        totalSessions += row.sessions;
        totalHours += row.hours === null ? 0 : row.hours;
        totalRevenue += row.revenue;

        const tr = document.createElement('tr');
        tr.append(
          cell(row.stationName, 'rep-cell-strong'),
          cell(typeLabel),
          cell(int(row.sessions), 'rep-num'),
          cell(hoursText, 'rep-num'),
          cell(avgText, 'rep-num'),
          cell(money(row.revenue), 'rep-num'),
        );
        body.appendChild(tr);
        exportRows.push([row.stationName, typeLabel, int(row.sessions), hoursText, avgText, money(row.revenue)]);
      }

      renderFoot('pcs', rows.length ? [
        { text: `Total (${int(rows.length)})`, className: 'rep-cell-strong' },
        { text: '' },
        { text: int(totalSessions), className: 'rep-num' },
        { text: `${num1(totalHours)} h`, className: 'rep-num' },
        { text: '' },
        { text: money(totalRevenue), className: 'rep-num' },
      ] : null);

      if (rows.length === 0) {
        setNote('pcs', '');
        setEmptyText('pcs', state.stationId ? 'La estación filtrada no tiene uso en el período.' : DEFAULT_EMPTY.pcs);
        showEmpty('pcs');
        return;
      }
      state.cache.pcs = true;
      setNote('pcs', `${int(rows.length)} PC(s)${filtersSuffix(['station'])}`);
      setExport('pcs', ['Estación', 'Tipo', 'Sesiones', 'Horas', 'Prom. min/sesión', 'Ingresos'], exportRows);
    } catch (err) {
      if (state.disposed || seq !== state.seq) return;
      renderFoot('pcs', null);
      showUnavailable('pcs', err);
    }
  }

  /* ── pestañas ──────────────────────────────────────────────────────────── */

  function loadTab(tab, seq) {
    switch (tab) {
      case 'sesiones': return loadSessions(seq);
      case 'miembros': return loadMembers(seq);
      case 'cafeteria': return loadCafeteria(seq);
      case 'ingresos': return loadRevenue(seq);
      case 'grupos': return loadGroupsReport(seq);
      case 'horas': return loadHourly(seq);
      case 'top': return loadTopClients(seq);
      case 'ventas': return loadSales(seq);
      case 'cierres': return loadCashCloses(seq);
      case 'pcs': return loadPcs(seq);
      default: return Promise.resolve();
    }
  }

  function selectTab(tab) {
    if (!TABS.includes(tab)) return;
    state.tab = tab;
    for (const button of refs.tabs.querySelectorAll('[data-tab]')) {
      const on = button.getAttribute('data-tab') === tab;
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-selected', on ? 'true' : 'false');
      button.tabIndex = on ? 0 : -1;
    }
    panels.forEach((panel) => {
      panel.hidden = panel.getAttribute('data-panel') !== tab;
    });
    syncExportButton();
    if (!state.cache[tab]) loadTab(tab, state.seq);
  }

  function onTabsKeydown(event) {
    const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const buttons = Array.from(refs.tabs.querySelectorAll('[data-tab]'));
    const current = buttons.findIndex((button) => button.getAttribute('data-tab') === state.tab);
    let next = current;
    if (event.key === 'ArrowRight') next = (current + 1) % buttons.length;
    if (event.key === 'ArrowLeft') next = (current - 1 + buttons.length) % buttons.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = buttons.length - 1;
    const target = buttons[next];
    if (!target) return;
    target.focus();
    selectTab(target.getAttribute('data-tab'));
  }

  /* ── exportación CSV de la tabla visible ───────────────────────────────── */

  function exportActive() {
    const current = state.exports[state.tab];
    if (!current || !current.rows || current.rows.length === 0) {
      toast('No hay filas para exportar en esta sección.', 'info');
      return;
    }
    try {
      downloadCsv(`reportes-${current.name}-${state.from}_${state.to}.csv`, current.headers, current.rows);
      toast('CSV exportado.', 'ok');
    } catch (_err) {
      toast('No se pudo exportar el CSV.', 'err');
    }
  }

  /* ── filtros: cambios ──────────────────────────────────────────────────── */

  function invalidateData() {
    state.seq += 1;
    state.cache = {};
    state.exports = {};
    state.data = { miembros: null, cafeteria: null, ventas: null };
    state.sessions = { offset: 0, hasNext: false };
    syncExportButton();
  }

  async function reloadActiveTab() {
    const seq = state.seq;
    await loadTab(state.tab, seq);
  }

  function onStationFilterChange() {
    state.stationId = refs.station ? refs.station.value : '';
    invalidateData();
    reloadActiveTab();
  }

  function onMemberFilterChange() {
    state.clientId = refs.member ? refs.member.value : '';
    invalidateData();
    reloadActiveTab();
  }

  function onLimitChange() {
    state.limit = Math.max(1, toNum(refs.limit && refs.limit.value, 100));
    invalidateData();
    reloadActiveTab();
  }

  function onCafMethodChange() {
    state.cafMethod = refs.cafMethod ? refs.cafMethod.value : '';
    if (state.data.cafeteria) renderCafeteria();
  }

  function onSaleStatusChange() {
    state.saleStatus = refs.ventasStatus ? refs.ventasStatus.value : '';
    if (state.data.ventas) renderSales();
  }

  function onSearchInput(kind) {
    const input = kind === 'miembros' ? refs.membersSearch : refs.ventasSearch;
    if (!input) return;
    const value = input.value;
    if (state.searchTimer) clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => {
      state.search[kind] = value;
      if (kind === 'miembros') {
        if (state.data.miembros) renderMembers();
      } else if (state.data.ventas) {
        renderSales();
      }
    }, SEARCH_DEBOUNCE_MS);
  }

  /* ── carga general ─────────────────────────────────────────────────────── */

  async function refreshAll() {
    if (state.disposed) return;
    readPeriod();
    state.seq += 1;
    state.kpiSeq += 1;
    const seq = state.seq;
    const kpiSeq = state.kpiSeq;
    state.cache = {};
    state.exports = {};
    state.data = { miembros: null, cafeteria: null, ventas: null };
    state.sessions = { offset: 0, hasNext: false };
    syncExportButton();
    updatePeriodLabel();
    setBusy(refs.refresh, true);
    if (refs.prev) refs.prev.disabled = true;
    if (refs.next) refs.next.disabled = true;
    try {
      await Promise.all([loadKpis(kpiSeq), loadTab(state.tab, seq)]);
      if (!state.disposed && seq === state.seq) await loadFilterOptions(seq);
    } finally {
      if (!state.disposed) setBusy(refs.refresh, false);
    }
  }

  /* ── wiring ────────────────────────────────────────────────────────────── */

  refs.hoursWrap = q('#rep-hours');

  if (refs.from) refs.from.value = state.from;
  if (refs.to) refs.to.value = state.to;
  if (refs.limit) refs.limit.value = String(state.limit);
  updatePeriodLabel();

  if (refs.refresh) {
    refs.refresh.addEventListener('click', () => {
      if (refs.refresh.disabled) return;
      refreshAll();
    });
  }

  if (refs.exportBtn) {
    refs.exportBtn.addEventListener('click', exportActive);
  }

  if (refs.tabs) {
    refs.tabs.addEventListener('click', (event) => {
      const button = event.target && event.target.closest ? event.target.closest('[data-tab]') : null;
      if (button) selectTab(button.getAttribute('data-tab'));
    });
    refs.tabs.addEventListener('keydown', onTabsKeydown);
  }

  if (refs.station) refs.station.addEventListener('change', onStationFilterChange);
  if (refs.member) refs.member.addEventListener('change', onMemberFilterChange);
  if (refs.limit) refs.limit.addEventListener('change', onLimitChange);
  if (refs.cafMethod) refs.cafMethod.addEventListener('change', onCafMethodChange);
  if (refs.ventasStatus) refs.ventasStatus.addEventListener('change', onSaleStatusChange);
  if (refs.membersSearch) refs.membersSearch.addEventListener('input', () => onSearchInput('miembros'));
  if (refs.ventasSearch) refs.ventasSearch.addEventListener('input', () => onSearchInput('ventas'));

  if (refs.prev) {
    refs.prev.addEventListener('click', () => {
      if (state.sessions.offset <= 0) return;
      state.sessions.offset = Math.max(0, state.sessions.offset - state.limit);
      state.cache.sesiones = false;
      loadSessions(state.seq);
    });
  }

  if (refs.next) {
    refs.next.addEventListener('click', () => {
      if (!state.sessions.hasNext) return;
      state.sessions.offset += state.limit;
      state.cache.sesiones = false;
      loadSessions(state.seq);
    });
  }

  try {
    await refreshAll();
  } catch (err) {
    toast(`No se pudieron cargar los reportes: ${errorText(err)}`, 'err');
  }

  /* ── deep link: ?tab=ventas abre directo esa pestaña ────────────────── */

  try {
    const wanted = new URL(location.href).searchParams.get('tab');
    if (wanted && TABS.includes(wanted) && wanted !== state.tab) {
      selectTab(wanted);
    }
  } catch { /* sin URL válida: se queda en la primera pestaña */ }

  /* ── cleanup: sin intervalos ni listeners globales; se corta todo ──────── */

  return function cleanup() {
    state.disposed = true;
    if (state.searchTimer) {
      clearTimeout(state.searchTimer);
      state.searchTimer = null;
    }
    state.lookups = null;
    state.lookupPromise = null;
    state.users = null;
    state.usersPromise = null;
    state.cache = {};
    state.exports = {};
    state.data = { miembros: null, cafeteria: null, ventas: null };
  };
}
