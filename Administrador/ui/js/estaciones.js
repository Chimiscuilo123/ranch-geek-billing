// ============================================================================

// estaciones.js — Gestión de Estaciones del admin web (tablero operativo)
//
// Contrato §3:  export const id = 'estaciones'
//               export async function mount(root, ctx, params) → cleanup()
//
// Pantalla equivalente al "Gestión de Estaciones" del admin Qt:
//   · 3 vistas (tarjetas / lista / compacto) persistidas en sessionStorage.
//   · Panel de detalle con solapas General / Pedido / Historia.
//   · Barra de acciones completa (17 acciones) contextual a la PC elegida.
//   · Buscador de clientes en la cabecera (saldo/puntos) para iniciar sesión.
//   · Presets de tiempo/monto desde GET /config/ (station_presets_json) con
//     fallback fijo; tarifas desde GET /tariffs/rates.
//
// Reglas: solo tokens CSS; sin innerHTML con datos del servidor; reloj local
// sin red por tick; WS con debounce 250 ms; polling 15 s solo si el WS cayó;
// cleanup() completo; tolerante a endpoints/formatos faltantes.
// ============================================================================

import { mountHardwareViews } from './estaciones_hardware.js';

import { mountNotify } from './estaciones_notify.js';

export const id = 'estaciones';

const FILTERS_KEY = 'adm.estaciones.filters';
const VIEW_KEY = 'adm.estaciones.view';
const PICKED_CLIENT_KEY = 'adm.estaciones.client';

const WS_EVENTS = [
  'station_updated',
  'station_online',
  'station_offline',
  'station_locked',
  'station_unlocked',
  'session_started',
  'session_updated',
  'session_ended',
  'session_paused',
  'session_resumed',
  'client_updated',
];

const TICK_MS = 1000;
const DEBOUNCE_MS = 250;
const POLL_MS = 15000;
const SESSIONS_TTL_MS = 4000;
const CONFIG_TTL_MS = 8060;
const TARIFFS_TTL_MS = 60000;
const GROUPS_TTL_MS = 120000;
const LOGS_TTL_MS = 20000;

const MIN_START_MINUTES = 1;
const MAX_START_MINUTES = 1440;
const MAX_ADD_MINUTES = 600;

const PAYMENT_METHODS = ['Efectivo', 'Tarjeta', 'Transferencia', 'Saldo'];

// Regla contable del POS: "Saldo" = débito de balance (method=wallet), SIN
// movimiento de caja. Efectivo/tarjeta/transferencia sí entran a caja.
const PAYMENT_OPTIONS = [
  { code: 'cash', label: 'Efectivo' },
  { code: 'card', label: 'Tarjeta' },
  { code: 'transfer', label: 'Transferencia' },
  { code: 'wallet', label: 'Saldo' },
];

const STATION_TYPES = [
  { value: 'gaming', label: 'Gaming' },
  { value: 'standard', label: 'Estándar' },
  { value: 'vip', label: 'VIP' },
  { value: 'vr', label: 'VR' },
  { value: 'smart_tv', label: 'Smart TV' },
  { value: 'console', label: 'Consola' },
];
const STATION_NAME_RE = /^[A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ ._-]+$/;

function isValidIPv4Value(value) {
  const text = str(value).trim();
  if (!text) return false;
  const parts = text.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

function normalizeMacValue(value) {
  const raw = str(value).trim();
  if (!raw) return '';
  const hex = raw.replace(/[-:.\s]/g, '');
  if (!/^[0-9A-Fa-f]{12}$/.test(hex)) return null;
  return hex.toUpperCase().match(/.{2}/g).join(':');
}

const STATUS = {
  available:   { label: 'Disponible',    tone: 'ok' },
  in_use:      { label: 'En uso',        tone: 'accent' },
  paused:      { label: 'En pausa',      tone: 'warn' },
  locked:      { label: 'Bloqueada',     tone: 'muted' },
  offline:     { label: 'Apagada',       tone: 'err' },
  maintenance: { label: 'Mantenimiento', tone: 'dark' },
  reserved:    { label: 'Reservada',     tone: 'info' },
};

const STATUS_ORDER = ['available', 'in_use', 'paused', 'locked', 'maintenance', 'offline'];

const CHIP_DEFS = [
  { key: 'all', label: 'Todas' },
  { key: 'available', label: 'Libres' },
  { key: 'in_use', label: 'En uso' },
  { key: 'paused', label: 'En pausa' },
  { key: 'locked', label: 'Bloqueadas' },
  { key: 'maintenance', label: 'Mantenimiento' },
  { key: 'offline', label: 'Apagadas' },
  { key: 'vip', label: 'VIP' },
  { key: 'alert', label: 'Alerta' },
  { key: 'reserved', label: 'Reservadas' },
];

const FILTER_KEYS = new Set(CHIP_DEFS.map((chip) => chip.key));

const TYPE_LABEL = {
  gaming: 'Gaming',
  standard: 'Estándar',
  vip: 'VIP',
  vr: 'VR',
  smart_tv: 'Smart TV',
  console: 'Consola',
};

const TIER_LABEL = {
  bronze: 'Bronce',
  silver: 'Plata',
  gold: 'Oro',
  platinum: 'Platino',
  vip: 'VIP',
};

const ORDER_STATUS = {
  pending: { label: 'Pendiente', tone: 'warn' },
  preparing: { label: 'En preparación', tone: 'info' },
  ready: { label: 'Listo', tone: 'ok' },
  delivered: { label: 'Entregado', tone: 'ok' },
  paid: { label: 'Pagado', tone: 'ok' },
  cancelled: { label: 'Cancelado', tone: 'err' },
  canceled: { label: 'Cancelado', tone: 'err' },
};

const EVENT_META = {
  session_start: ['▶', 'Sesión iniciada'],
  free_start: ['🎮', 'Sesión gratuita'],
  admin_start: ['🔑', 'Sesión administrativa'],
  session_end: ['⏹', 'Sesión finalizada'],
  session_cancelled: ['✖', 'Sesión anulada'],
  lock: ['🔒', 'Estación bloqueada'],
  unlock: ['🔓', 'Estación desbloqueada'],
  shutdown: ['⏻', 'Estación apagada'],
  reboot: ['↺', 'Estación reiniciada'],
  wol: ['⚡', 'Wake on LAN'],
  swap: ['⇄', 'Terminal intercambiada'],
  rate_change: ['$', 'Tarifa cambiada'],
  start: ['▶', 'Sesión iniciada'],
  session: ['⏱', 'Sesión'],
  pause: ['⏸', 'Sesión pausada'],
  resume: ['▶', 'Sesión reanudada'],
  end: ['⏹', 'Sesión finalizada'],
  hardware: ['🖥', 'Reporte de hardware'],
};

const FALLBACK_TIME_PRESETS = [15, 30, 45, 60, 90, 120, 180];
const FALLBACK_MONEY_PRESETS = [1, 2, 5, 10, 20, 50, 100];
const QUICK_TIME_KEY = 'quick_time_buttons_json';
const QUICK_AMOUNT_KEY = 'quick_amount_buttons_json';

// Prioridad de la barra de acciones: 1 = más importante. Cuando no entra todo,
// se colapsan primero las de número MÁS ALTO; el orden visual no cambia.
const ACTION_PRIORITY = {
  charge: 1,
  start: 2,
  resume: 3,
  cancel: 4,
  addTime: 5,
  cafeteria: 6,
  pause: 7,
  guest: 8,
  client: 9,
  admin: 10,
  updateClient: 11,
  swap: 12,
  shutdown: 13,
  reboot: 14,
  wol: 15,
  openAccount: 15.1,
  closeAccount: 15.2,
  freeAccounts: 15.3,
  edit: 16,
  shutdownIdle: 17,
  delete: 18,
};

function actionPriority(def) {
  if (def && Number.isFinite(Number(def.priority))) return Number(def.priority);
  const value = def && ACTION_PRIORITY[def.key];
  return typeof value === 'number' ? value : 99;
}

/* ── utilidades puras ────────────────────────────────────────────────────── */

function num(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function round2(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.round(numeric * 100) / 100 : 0;
}

function str(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function hhmmss(totalSeconds) {
  const seconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  return `${pad2(Math.floor(seconds / 3600))}:${pad2(Math.floor((seconds % 3600) / 60))}:${pad2(seconds % 60)}`;
}

function fallbackTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fallbackDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function toArray(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    for (const key of ['items', 'list', 'data', 'stations', 'orders', 'products', 'logs', 'sessions', 'presets', 'rates', 'clients']) {
      if (Array.isArray(value[key])) return value[key];
    }
  }
  return [];
}

function parseJsonish(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'object') return value;
  if (typeof value !== 'string') return fallback;
  const text = value.trim();
  if (!text) return fallback;
  try {
    return JSON.parse(text);
  } catch (_) {
    return fallback;
  }
}

function safeHexColor(value) {
  const text = str(value);
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(text) ? text : '';
}

function errorText(err) {
  if (!err) return 'No se pudo completar la acción.';
  if (typeof err === 'string') return err;
  const detail = err.detail !== undefined ? err.detail : (err.message !== undefined ? err.message : err.error);
  if (typeof detail === 'string' && detail.trim()) return detail;
  if (detail && typeof detail === 'object') {
    try { return JSON.stringify(detail); } catch (_) { /* sin detalle */ }
  }
  return 'No se pudo completar la acción.';
}

/** Crea un nodo con atributos seguros (nunca innerHTML). */
function h(tag, attrs, ...children) {
  const node = document.createElement(tag);
  if (attrs && typeof attrs === 'object') {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') {
        node.className = String(value);
      } else if (key === 'text') {
        node.textContent = String(value);
      } else if (key === 'dataset') {
        for (const [dataKey, dataValue] of Object.entries(value)) {
          if (dataValue !== null && dataValue !== undefined) node.dataset[dataKey] = String(dataValue);
        }
      } else if (key === 'style' && typeof value === 'object') {
        for (const [prop, propValue] of Object.entries(value)) {
          try { node.style.setProperty(prop, String(propValue)); } catch (_) { /* propiedad inválida */ }
        }
      } else if (key === 'on' && typeof value === 'object') {
        for (const [evt, handler] of Object.entries(value)) {
          if (typeof handler === 'function') node.addEventListener(evt, handler);
        }
      } else {
        node.setAttribute(key, value === true ? '' : String(value));
      }
    }
  }
  appendChildren(node, children);
  return node;
}

function appendChildren(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false || child === '') continue;
    node.appendChild(
      typeof child === 'string' || typeof child === 'number'
        ? document.createTextNode(String(child))
        : child,
    );
  }
}

/* ── helpers de datos (tolerantes a campos faltantes) ────────────────────── */

function statusOf(station) {
  const raw = str(station && station.status).toLowerCase();
  const online = Boolean(station && (station.client_connected === true || station.is_online === true));
  // No mostrar "apagada" si la PC está reportando conexión: evita la tarjeta
  // con punto verde y estado offline al mismo tiempo.
  if (raw === 'offline' && online) return 'available';
  if (STATUS[raw]) return raw;
  if (station && station.is_online === false) return 'offline';
  return 'available';
}

function statusLabel(station) {
  return (STATUS[statusOf(station)] || STATUS.available).label;
}

function statusTone(station) {
  return (STATUS[statusOf(station)] || STATUS.available).tone;
}

function hasSession(status) {
  return status === 'in_use' || status === 'paused';
}

function isOnline(station) {
  if (station && station.client_connected === true) return true;
  if (station && typeof station.is_online === 'boolean') return station.is_online;
  return statusOf(station) !== 'offline';
}

function isVip(station) {
  const type = str(station && station.station_type).toLowerCase();
  const group = str(station && station.group_name).toLowerCase();
  return type === 'vip' || group.includes('vip');
}

function isReserved(station) {
  if (!station) return false;
  if (station.reserved === true || station.is_reserved === true) return true;
  return str(station.status).toLowerCase() === 'reserved';
}

function alertReasonsOf(station) {
  const reasons = [];
  if (station && station.is_online === false) reasons.push('Sin conexión');
  const cpu = num(station && station.cpu_usage);
  const ram = num(station && station.ram_usage);
  if (cpu !== null && cpu >= 90) reasons.push('CPU alta');
  if (ram !== null && ram >= 90) reasons.push('RAM alta');
  return reasons;
}

function stationName(station) {
  const name = str(station && station.name);
  if (name) return name;
  const rawId = station && station.id;
  return rawId === null || rawId === undefined ? 'Estación' : `Estación ${rawId}`;
}

function stationTypeLabel(station) {
  const type = str(station && station.station_type).toLowerCase();
  return TYPE_LABEL[type] || (type ? type : '');
}

function sessionUser(station) {
  return str(station && station.client_username) || str(station && station.current_user);
}

function sessionIdOf(station) {
  const raw = station && station.session_id;
  return raw === null || raw === undefined || raw === '' ? null : raw;
}

function groupKeyOf(station) {
  const rawId = station && station.group_id;
  if (rawId !== null && rawId !== undefined && rawId !== '') return `id:${rawId}`;
  const name = str(station && station.group_name);
  return name ? `name:${name}` : '';
}

function groupNameOf(station) {
  const name = str(station && station.group_name);
  if (name) return name;
  const rawId = station && station.group_id;
  return rawId !== null && rawId !== undefined && rawId !== '' ? `Grupo ${rawId}` : '';
}

function groupToneOf(station) {
  const key = groupKeyOf(station);
  if (!key) return -1;
  let hash = 7;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) % 997;
  return hash % 6;
}

function readFilters() {
  const base = { text: '', status: 'all', group: 'all' };
  try {
    const raw = sessionStorage.getItem(FILTERS_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return base;
    const status = String(parsed.status || 'all');
    return {
      text: typeof parsed.text === 'string' ? parsed.text : '',
      status: FILTER_KEYS.has(status) ? status : 'all',
      group: parsed.group !== null && parsed.group !== undefined ? String(parsed.group) : 'all',
    };
  } catch (_) {
    return base;
  }
}

function readView() {
  try {
    const raw = sessionStorage.getItem(VIEW_KEY);
    return raw === 'list' || raw === 'compact' || raw === 'cards' || raw === 'map' ? raw : 'cards';
  } catch (_) {
    return 'cards';
  }
}

function readMapGridVisible() {
  try {
    const raw = localStorage.getItem('adm.estaciones.grid');
    if (raw === '0') return false;
    if (raw === '1') return true;
  } catch { /* privado */ }
  return true;
}

function saveMapGridVisible(visible) {
  try { localStorage.setItem('adm.estaciones.grid', visible ? '1' : '0'); } catch { /* privado */ }
}

function readMapView() {  try {
    const raw = sessionStorage.getItem('adm.estaciones.mapview');
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object') return null;
    const scale = Number(parsed.scale);
    if (!Number.isFinite(scale) || scale <= 0) return null;
    return {
      scale,
      offsetX: Number(parsed.offsetX) || 0,
      offsetY: Number(parsed.offsetY) || 0,
      mapWidth: Number(parsed.mapWidth) || null,
      mapHeight: Number(parsed.mapHeight) || null,
      viewportWidth: Number(parsed.viewportWidth) || null,
      viewportHeight: Number(parsed.viewportHeight) || null,
    };
  } catch (_) {
    return null;
  }
}

function readPickedClient() {
  try {
    const raw = sessionStorage.getItem(PICKED_CLIENT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed.id === null || parsed.id === undefined ? null : parsed;
  } catch (_) {
    return null;
  }
}

/* ════════════════════════════════════════════════════════════════════════
   MOUNT
   ════════════════════════════════════════════════════════════════════════ */

export async function mount(root, ctx = {}, params = {}) {
  const q = (selector) => root.querySelector(selector);

  const els = {
    screen: q('#screen-estaciones'),
    refresh: q('#est-refresh'),
    newStation: q('#est-new-station'),
  updateClientTop: q('#est-update-client'),
    clientWrap: q('#est-client-search-wrap'),
    clientInput: q('#est-client-search'),
    clientResults: q('#est-client-results'),
    picked: q('#est-picked'),
    kpiBusy: q('#est-kpi-busy'),
    kpiBusyHint: q('#est-kpi-busy-hint'),
    kpiFree: q('#est-kpi-free'),
    kpiFreeHint: q('#est-kpi-free-hint'),
    kpiMaint: q('#est-kpi-maint'),
    kpiMaintHint: q('#est-kpi-maint-hint'),
    kpiMoney: q('#est-kpi-money'),
    kpiMoneyHint: q('#est-kpi-money-hint'),
    search: q('#est-search'),
    chips: q('#est-chips'),
    group: q('#est-group'),
    view: q('#est-view'),
    apartados: q('#est-apartados'),
    actions: q('#est-actions'),
    batchbar: q('#est-batchbar'),
    batchCount: q('#est-batch-count'),
    batchActions: q('#est-batch-actions'),
    batchEdit: q('#est-batch-edit'),
    batchMore: q('#est-batch-more'),
    loading: q('#est-loading'),
    empty: q('#est-empty'),
    emptyTitle: q('#est-empty-title'),
    emptyText: q('#est-empty-text'),
    emptyRetry: q('#est-empty-retry'),
    grid: q('#est-grid'),
    map: q('#est-map'),
    board: q('.est-board'),
    list: q('#est-list'),
    detail: q('#est-detail'),
  };

  if (!els.grid) return () => { /* sin markup: nada que limpiar */ };

  const api = ctx.api || {};
  const fmt = ctx.fmt || {};

  const state = {
    stations: [],
    loaded: false,
    loading: false,
    pendingReload: false,
    error: null,
    filters: readFilters(),
    view: readView(),
    map: null,
    mapEditing: false,
    mapWallDashed: true,
    mapSelectedId: null,
    mapSelectedZone: null,
    mapSelectedIcon: null,
    mapSelectedWall: null,
    mapTool: null,
    mapIconType: 'bath',
    mapCustomIconId: null,
    mapCustomIcons: null,
    mapHistory: [],
    mapHistoryIndex: -1,
    mapHistoryLimit: 40,
    mapWallMode: 'line',
    mapFurnitureMenu: null,
    mapLayersOpen: true,
    mapLayerExpanded: {},
    mapActiveLayer: 'stations',
    mapPanelTab: 'properties',
    mapGridVisible: readMapGridVisible(),
    mapGridDensity: 32,
    mapHighlightCell: true,
    mapCellPoint: null,
    mapSnapMode: 'cell',
    mapMultiSelection: [],
    mapZoneColor: '#22c55e',
    mapZoneFill: '#22c55e',
    mapEscapeBound: false,
    mapCellSelection: [],
    mapPcQueueOpen: false,
    mapPcQueuePrefLoaded: false,
    mapPendingStationId: null,
    mapDetailOpen: false,
    mapLastNodeClick: null,
    mapLastNodeDown: null,
    mapNodeDblBound: false,
    mapActiveGhost: null,
    mapGhostCleanupBound: false,
    suppressMapClick: false,
    mapSnapEnabled: true,
    mapExpanded: false,
    mapResizeObserver: null,
    mapManualZoomAt: 0,
    mapAltCycleKey: null,
    mapView: readMapView(),
    mapFitted: false,
    mapDirty: false,
    selectedId: params && params.station_id !== null && params.station_id !== undefined
      ? String(params.station_id)
      : null,
    selectedIds: new Set(),
    lastSelectedId: null,
    marquee: null,
    suppressNextClick: false,
    spaceDown: false,
    detailTab: 'general',
    detailSig: null,
    detailLiveRefs: null,
    startForm: defaultStartForm(),
    quickPrices: { key: null, loading: false, error: null, values: new Map() },
    effectiveTariffs: new Map(),
    pickedClient: readPickedClient(),
    clients: [],
    clientsLoaded: false,
    clientsLoading: false,
    clientsPromise: null,
    clientsError: null,
    clientQuery: '',
    clientResultsOpen: false,
    config: null,
    configAt: 0,
    configPromise: null,
    configError: null,
    tariffs: [],
    tariffsAt: 0,
    tariffsPromise: null,
    tariffsError: null,
    groups: [],
    groupsAt: 0,
    groupsPromise: null,
    logs: new Map(),
    live: new Map(),
    chips: new Map(),
    menu: null,
    dialog: null,
    selection: null,
    overflowMenu: null,
    overflowAnchor: null,
    overflowOpen: false,
    resizeObserver: null,
    overlays: new Set(),
    closers: new Set(),
  };

  const timers = { tick: null, poll: null, debounce: null, search: null, selection: null };
  const unsubs = [];
  let sessionsCache = { at: 0, list: null };
  let groupSignature = null;
  let disposed = false;

  function defaultStartForm() {
    return {
      mode: 'limited',
      minutes: null,
      money: null,
      tariffId: null,
      prepaid: false,
      payment: 'Efectivo',
    };
  }

  /* ── texto / formato (siempre que se pueda vía ctx.fmt) ────────────────── */

  function setText(el, value) {
    if (!el) return;
    const text = value === null || value === undefined ? '' : String(value);
    if (el.textContent !== text) el.textContent = text;
  }

  function money(value) {
    const n = num(value);
    if (n === null) return '—';
    try {
      if (typeof fmt.money === 'function') {
        const out = fmt.money(n);
        if (typeof out === 'string' && out) return out;
      }
    } catch (_) { /* usa fallback */ }
    return `$${n.toFixed(2)}`;
  }

  function intTxt(value) {
    const n = num(value);
    if (n === null) return '—';
    try {
      if (typeof fmt.int === 'function') {
        const out = fmt.int(n);
        if (typeof out === 'string' && out) return out;
      }
    } catch (_) { /* usa fallback */ }
    return String(n);
  }

  function duration(seconds) {
    const s = Math.max(0, Math.floor(num(seconds) || 0));
    try {
      if (typeof fmt.duration === 'function') {
        const out = fmt.duration(s);
        if (typeof out === 'string' && out) return out;
      }
    } catch (_) { /* usa fallback */ }
    return hhmmss(s);
  }

  function timeOf(iso) {
    if (!iso) return '—';
    try {
      if (typeof fmt.time === 'function') {
        const out = fmt.time(iso);
        if (typeof out === 'string' && out) return out;
      }
    } catch (_) { /* usa fallback */ }
    return fallbackTime(iso);
  }

  function dateTimeOf(iso) {
    if (!iso) return '—';
    try {
      if (typeof fmt.datetime === 'function') {
        const out = fmt.datetime(iso);
        if (typeof out === 'string' && out) return out;
      }
    } catch (_) { /* usa fallback */ }
    return fallbackDateTime(iso);
  }

  /* ── UI: toast / confirm / modal ───────────────────────────────────────── */

  function toast(message, kind = 'info') {
    const text = message === null || message === undefined ? '' : String(message);
    try {
      if (ctx.ui && typeof ctx.ui.toast === 'function') {
        ctx.ui.toast(text, kind);
        return;
      }
    } catch (_) { /* usa fallback */ }
    let host = document.getElementById('toast-host');
    if (!host) {
      host = h('div', { id: 'toast-host' });
      document.body.appendChild(host);
    }
    const node = h('div', {
      class: `toast toast--${kind === 'err' ? 'err' : kind === 'ok' ? 'ok' : 'info'}`,
      text,
    });
    host.appendChild(node);
    setTimeout(() => {
      node.classList.add('dying');
      setTimeout(() => node.remove(), 220);
    }, 3600);
  }

  async function askConfirm(options) {
    const opts = options || {};
    try {
      if (ctx.ui && typeof ctx.ui.confirm === 'function') {
        return Boolean(await ctx.ui.confirm(opts));
      }
    } catch (err) {
      console.warn('[estaciones] confirm falló:', err);
    }
    return false;
  }

  /* ── mover la sesión de una PC a otra (arrastrar y soltar) ─────────────── */
  function stationHasSession(station) {
    const status = statusOf(station);
    return status === 'in_use' || status === 'paused';
  }

  function canMoveSession(source, target) {
    if (!source || !target) return false;
    if (String(source.id) === String(target.id)) return false;
    if (!stationHasSession(source)) return false;
    // El destino solo tiene que estar SIN sesión: puede estar apagada,
    // en mantenimiento o libre (antes exigía "disponible" y no dejaba mover).
    return !stationHasSession(target);
  }

  async function confirmMoveSession(source, target) {
    if (!canMoveSession(source, target)) {
      if (!stationHasSession(source)) ctx.ui.toast('La PC de origen no tiene sesión activa.', 'info');
      else if (stationHasSession(target)) ctx.ui.toast('La PC de destino ya tiene una sesión.', 'info');
      return;
    }
    const ok = await askConfirm({
      title: 'Mover sesión',
      message: `¿Mover la sesión de ${stationName(source)} a ${stationName(target)}?`,
      confirmText: 'Mover',
    });
    if (!ok) return;
    try {
      await ctx.api.post('/stations/move-session', {
        from_station_id: Number(source.id),
        to_station_id: Number(target.id),
      });
      ctx.ui.toast(`Sesión movida a ${stationName(target)}.`, 'ok');
      await load({ force: true });
    } catch (err) {
      ctx.ui.toast((err && err.detail) || 'No se pudo mover la sesión.', 'err');
    }
  }

  async function askPromptText(options) {
    try {
      if (ctx.ui && typeof ctx.ui.promptText === 'function') return await ctx.ui.promptText(options);
      if (typeof ctx.promptText === 'function') return await ctx.promptText(options);
    } catch (err) {
      console.warn('[estaciones] promptText falló:', err);
    }
    return null;
  }

  function kindClass(kind) {
    if (kind === 'primary') return ' btn--primary';
    if (kind === 'danger') return ' btn--danger';
    if (kind === 'ghost') return ' btn--ghost';
    return '';
  }

  function wrapClose(closeFn, spec) {
    let called = false;
    function wrappedClose() {
      if (called) return;
      called = true;
      state.closers.delete(wrappedClose);
      if (typeof closeFn === 'function') {
        try { closeFn(); } catch (err) { console.warn('[estaciones] close:', err); }
      }
      if (spec && typeof spec.onClose === 'function') {
        try { spec.onClose(); } catch (err) { console.warn('[estaciones] onClose:', err); }
      }
    }
    if (typeof closeFn === 'function') state.closers.add(wrappedClose);
    return wrappedClose;
  }

  function openModal(spec) {
    if (ctx.ui && typeof ctx.ui.modal === 'function') {
      try {
        return ctx.ui.modal({
          title: spec.title || '',
          subtitle: spec.subtitle || '',
          width: spec.width || '',
          actions: (spec.actions || []).map((action) => ({
            label: action.label,
            kind: action.kind || 'ghost',
            onClick: (close) => {
              if (typeof action.onClick === 'function') action.onClick(close);
              else close();
            },
          })),
          build: (bodyEl, close) => {
            spec.build(bodyEl, wrapClose(close, spec));
          },
        });
      } catch (err) {
        console.warn('[estaciones] ui.modal falló, se usa el fallback:', err);
      }
    }
    return fallbackModal(spec);
  }

  function fallbackModal(spec) {
    const overlay = h('div', { class: 'overlay' });
    const dialog = h('div', { class: 'dialog' });
    if (spec.width) dialog.style.width = spec.width;
    const bodyEl = h('div', { class: 'dialog__body scroll' });
    const foot = h('div', { class: 'dialog__foot' });
    let closed = false;

    function close() {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      state.overlays.delete(overlay);
      if (typeof spec.onClose === 'function') {
        try { spec.onClose(); } catch (err) { console.warn('[estaciones] onClose:', err); }
      }
    }

    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        close();
      }
    };

    const head = h('div', { class: 'dialog__head' },
      h('div', { class: 'dialog__title', text: spec.title || '' }),
      h('button', {
        class: 'btn btn--ghost btn--sm',
        type: 'button',
        text: '✕',
        'aria-label': 'Cerrar',
        style: { marginLeft: 'auto' },
        on: { click: close },
      }),
    );

    if (spec.subtitle) bodyEl.appendChild(h('p', { class: 'adm-hint', text: spec.subtitle }));

    dialog.append(head, bodyEl, foot);
    overlay.appendChild(dialog);
    overlay.addEventListener('click', (ev) => { if (ev.target === overlay) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    state.overlays.add(overlay);

    const actions = Array.isArray(spec.actions) ? spec.actions : [];
    for (const action of actions) {
      const btn = h('button', { class: `btn${kindClass(action.kind)}`, type: 'button', text: action.label });
      btn.addEventListener('click', () => {
        if (typeof action.onClick === 'function') action.onClick(close);
        else close();
      });
      foot.appendChild(btn);
    }
    if (!actions.length) foot.style.display = 'none';

    try {
      spec.build(bodyEl, close);
    } catch (err) {
      console.error('[estaciones] modal body:', err);
    }
    const first = bodyEl.querySelector('input, button, select, textarea');
    if (first) setTimeout(() => { try { first.focus(); } catch (_) { /* sin foco */ } }, 30);

    return { body: bodyEl, foot, close };
  }

  function setNote(el, text, mode = 'info') {
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('is-err', mode === 'err');
    el.classList.toggle('is-ok', mode === 'ok');
  }

  async function withBusy(btn, task) {
    if (btn && btn.disabled) return undefined;
    if (btn) btn.disabled = true;
    try {
      return await task();
    } catch (err) {
      toast(errorText(err), 'err');
      return undefined;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /* ── permisos ──────────────────────────────────────────────────────────── */

  function can(permission) {
    if (!permission) return true;
    const auth = ctx.auth;
    if (!auth) return true;
    try {
      if (typeof auth.has === 'function') return Boolean(auth.has(permission));
      if (auth.permissions && typeof auth.permissions.has === 'function') return auth.permissions.has(permission);
      if (Array.isArray(auth.permissions)) return auth.permissions.includes(permission);
      if (auth.isMaster) return true;
    } catch (_) { /* permisos desconocidos: no bloquear */ }
    return true;
  }

  function hasAnySub(prefix) {
    const perms = ctx.auth && ctx.auth.permissions;
    if (!perms) return false;
    const list = perms instanceof Set ? [...perms] : (Array.isArray(perms) ? perms : []);
    return list.some((perm) => String(perm).startsWith(`${prefix}_`));
  }

  function canSub(sub, parent) {
    // Compatibilidad: un usuario viejo con sólo el permiso madre sigue
    // pudiendo hacer las subacciones hasta que se le configuren subpermisos.
    return can(sub) || (can(parent) && !hasAnySub(parent));
  }

  /* ── live: base de tiempo local por estación (sin red por tick) ────────── */

  function sessionSeconds(station, now) {
    const elapsed = num(station && station.session_elapsed_seconds);
    if (elapsed !== null) return Math.max(0, elapsed);
    const started = station && station.started_at ? Date.parse(station.started_at) : NaN;
    if (Number.isFinite(started)) return Math.max(0, (now - started) / 1000);
    return 0;
  }

  function liveSeconds(live) {
    if (!live) return 0;
    if (live.frozen) return live.base;
    return live.base + (Date.now() - live.at) / 1000;
  }

  function stationLimitSec(station) {
    if (!station) return 0;
    const minutes = num(station.session_minutes_limit);
    const moneyLimit = num(station.session_money_limit);
    const rate = num(station.rate_per_hour);
    let limit = minutes !== null && minutes > 0 ? minutes * 60 : 0;
    if (moneyLimit !== null && moneyLimit > 0 && rate !== null && rate > 0) {
      const moneySec = (moneyLimit / rate) * 3600;
      limit = limit > 0 ? Math.min(limit, moneySec) : moneySec;
    }
    return limit;
  }

  function liveClockText(seconds, limitSec) {
    if (limitSec > 0) return duration(Math.max(0, limitSec - seconds));
    return duration(seconds);
  }

  function liveCost(live) {
    if (!live) return null;
    const station = live.station || {};
    if (live.rate === null) return num(station.session_total_cost);
    return (live.rate * liveSeconds(live)) / 3600;
  }

  function currentLive(station) {
    return state.live.get(String(station && station.id)) || null;
  }

  function estimateOf(station) {
    const live = currentLive(station);
    if (live) return liveCost(live);
    return num(station && station.session_total_cost);
  }

  function buildLive() {
    const now = Date.now();
    state.live.clear();
    for (const station of state.stations) {
      const status = statusOf(station);
      if (!hasSession(status)) continue;
      const minutesLimit = num(station.session_minutes_limit);
      state.live.set(String(station.id), {
        station,
        base: sessionSeconds(station, now),
        at: now,
        frozen: status === 'paused',
        rate: num(station.rate_per_hour),
        limitSec: stationLimitSec(station),
        timerEl: null,
        costEl: null,
        rowTimerEl: null,
        rowCostEl: null,
        detailTimerEl: null,
        detailCostEl: null,
        dialogTimerEl: null,
        dialogTotalEl: null,
        progressEl: null,
        progressBox: null,
      });
    }
    attachDialogLive();
    attachDetailLive();
  }

  function attachDialogLive() {
    const dialog = state.dialog;
    if (!dialog) return;
    if (dialog.timerEl && dialog.timerEl.isConnected === false) {
      state.dialog = null;
      return;
    }
    const live = state.live.get(String(dialog.stationId));
    dialog.live = live || null;
    if (live) {
      live.dialogTimerEl = dialog.timerEl;
      live.dialogTotalEl = dialog.totalEl;
    }
  }

  function attachDetailLive() {
    const refs = state.detailLiveRefs;
    if (!refs) return;
    if (refs.timerEl && refs.timerEl.isConnected === false) {
      state.detailLiveRefs = null;
      return;
    }
    const live = state.live.get(String(state.selectedId));
    if (live) {
      live.detailTimerEl = refs.timerEl;
      live.detailCostEl = refs.costEl;
    }
  }

  function tick() {
    const now = Date.now();
    updateMapLive();
    for (const live of state.live.values()) {
      const seconds = live.frozen ? live.base : live.base + (now - live.at) / 1000;
      const text = liveClockText(seconds, live.limitSec);
      setText(live.timerEl, text);
      setText(live.rowTimerEl, text);
      setText(live.detailTimerEl, text);
      setText(live.dialogTimerEl, text);

      const cost = live.rate === null
        ? num(live.station && live.station.session_total_cost)
        : (live.rate * seconds) / 3600;
      const costText = cost === null ? '—' : money(cost);
      if (live.costEl) setText(live.costEl, costText);
      setText(live.rowCostEl, costText);
      setText(live.detailCostEl, costText);
      setText(live.dialogTotalEl, costText);

      if (live.progressEl && live.limitSec > 0) {
        const pct = Math.min(100, Math.round((seconds / live.limitSec) * 100));
        live.progressEl.style.width = `${pct}%`;
        if (live.progressBox) live.progressBox.setAttribute('aria-valuenow', String(pct));
      }
    }
  }

  function startTick() {
    stopTick();
    timers.tick = setInterval(tick, TICK_MS);
  }

  function stopTick() {
    if (timers.tick) {
      clearInterval(timers.tick);
      timers.tick = null;
    }
  }

  /* ── carga del tablero ─────────────────────────────────────────────────── */

  async function fetchStations(force) {
    if (typeof api.get !== 'function') throw new Error('La API del administrador no está disponible.');
    const store = ctx.store;
    if (store && typeof store.refreshStations === 'function') {
      try {
        const data = await store.refreshStations(Boolean(force));
        if (Array.isArray(data)) return data;
      } catch (_) { /* se intenta directo por HTTP */ }
    }
    const res = await api.get('/stations/');
    return toArray(res);
  }

  async function load(options = {}) {
    if (state.loading) {
      state.pendingReload = true;
      return;
    }
    state.loading = true;
    if (!state.loaded && els.loading) els.loading.hidden = false;
    if (els.refresh) els.refresh.disabled = true;
    try {
      const list = await fetchStations(options.force === true);
      state.stations = list.filter((item) => item && typeof item === 'object');
      if (state.view === 'map') {
        // El mapa vive en la config: se asegura de tenerla antes de dibujar.
        try { await loadConfig(options.force === true); } catch (_e) { /* se reintenta */ }
      }
      state.error = null;
        sessionsCache = { at: 0, list: null };
    } catch (err) {
      state.error = errorText(err);
    } finally {
      state.loading = false;
      state.loaded = true;
      if (disposed) return;
      if (els.refresh) els.refresh.disabled = false;
      render();
      if (state.pendingReload) {
        state.pendingReload = false;
        load();
      }
    }
  }

  /* ── configuración del servidor ────────────────────────────────────────── */

  function loadConfig(force = false) {
    if (state.configPromise) return state.configPromise;
    if (!force && state.config && Date.now() - state.configAt < CONFIG_TTL_MS) {
      return Promise.resolve(state.config);
    }
    state.configPromise = (async () => {
      try {
        const res = await api.get('/config/');
        state.config = res && typeof res === 'object' ? res : {};
        state.configError = null;
        if (!state.mapEditing) state.map = null;
      } catch (err) {
        state.configError = errorText(err);
        if (!state.config) state.config = {};
      } finally {
        state.configAt = Date.now();
        state.configPromise = null;
      }
      return state.config;
    })();
    return state.configPromise;
  }

  function invalidateConfig() {
    state.configAt = 0;
  }

  function configRaw(key) {
    const cfg = state.config;
    if (!cfg || typeof cfg !== 'object') return undefined;
    const value = cfg[key];
    if (value && typeof value === 'object' && !Array.isArray(value) && 'value' in value) return value.value;
    return value;
  }

  function configList(key) {
    const parsed = parseJsonish(configRaw(key), null);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
      for (const inner of ['items', 'list', 'data', 'orders', 'products', 'presets']) {
        if (Array.isArray(parsed[inner])) return parsed[inner];
      }
    }
    return [];
  }

  /* ── tarifas y grupos ──────────────────────────────────────────────────── */

  function normalizeTariff(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const rate = num(raw.rate_per_hour) !== null ? num(raw.rate_per_hour) : num(raw.price_per_hour);
    if (rate === null) return null;
    if (raw.active === false || raw.is_active === false) return null;
    return {
      id: raw.id,
      name: str(raw.name) || `Tarifa ${raw.id}`,
      rate,
      group_id: raw.group_id,
      engine: str(raw.engine) || 'hourly',
      stationId: raw.station_id === null || raw.station_id === undefined ? null : num(raw.station_id),
    };
  }

  function loadTariffs(force = false) {
    if (state.tariffsPromise) return state.tariffsPromise;
    if (!force && state.tariffs.length && Date.now() - state.tariffsAt < TARIFFS_TTL_MS) {
      return Promise.resolve(state.tariffs);
    }
    state.tariffsPromise = (async () => {
      try {
        const res = await api.get('/tariffs/rates');
        state.tariffs = toArray(res).map(normalizeTariff).filter(Boolean);
        state.tariffsError = null;
      } catch (err) {
        state.tariffsError = errorText(err);
      } finally {
        state.tariffsAt = Date.now();
        state.tariffsPromise = null;
      }
      return state.tariffs;
    })();
    return state.tariffsPromise;
  }

  function loadGroups(force = false) {
    if (state.groupsPromise) return state.groupsPromise;
    if (!force && state.groups.length && Date.now() - state.groupsAt < GROUPS_TTL_MS) {
      return Promise.resolve(state.groups);
    }
    state.groupsPromise = (async () => {
      try {
        const res = await api.get('/tariffs/groups');
        state.groups = toArray(res)
          .map((group) => (group && typeof group === 'object'
            ? { id: group.id, name: str(group.name) || `Grupo ${group.id}` }
            : null))
          .filter(Boolean);
      } catch (_) {
        state.groups = [];
      } finally {
        state.groupsAt = Date.now();
        state.groupsPromise = null;
      }
      return state.groups;
    })();
    return state.groupsPromise;
  }

  /* ── clientes (buscador de cabecera) ───────────────────────────────────── */

  function clientDisplayName(client) {
    return str(client && client.full_name) || str(client && client.username) || 'Cliente';
  }

  function clientMetaText(client) {
    const parts = [];
    const tier = TIER_LABEL[str(client && client.tier).toLowerCase()];
    if (tier) parts.push(tier);
    const balance = num(client && client.balance);
    if (balance !== null) parts.push(`Saldo ${money(balance)}`);
    const points = num(client && client.points);
    if (points !== null) parts.push(`${intTxt(points)} pts`);
    return parts.join(' · ');
  }

  function loadClients(force = false) {
    if (state.clientsPromise) return state.clientsPromise;
    state.clientsLoading = true;
    state.clientsPromise = (async () => {
      try {
        if (ctx.store && typeof ctx.store.refreshClients === 'function') {
          const list = await ctx.store.refreshClients(Boolean(force));
          state.clients = Array.isArray(list) ? list : toArray(ctx.store.clients);
        } else {
          const res = await api.get('/clients/', { active_only: true });
          state.clients = toArray(res);
        }
        state.clientsLoaded = true;
        state.clientsError = null;
        syncPickedClient();
      } catch (err) {
        state.clientsError = errorText(err);
      } finally {
        state.clientsLoading = false;
        state.clientsPromise = null;
      }
      return state.clients;
    })();
    return state.clientsPromise;
  }

  /* ── cliente elegido: persistencia, búsqueda y regla contable ──────────── */

  function savePickedClient() {
    try {
      if (state.pickedClient) sessionStorage.setItem(PICKED_CLIENT_KEY, JSON.stringify(state.pickedClient));
      else sessionStorage.removeItem(PICKED_CLIENT_KEY);
    } catch (_) { /* privado */ }
  }

  function setPickedClient(client) {
    state.pickedClient = client && typeof client === 'object' ? client : null;
    savePickedClient();
    renderPickedClient();
    renderSelection();
  }

  function clearPickedClient() {
    setPickedClient(null);
    if (els.clientInput) {
      try { els.clientInput.focus(); } catch (_) { /* sin foco */ }
    }
  }

  function findClientById(id) {
    if (id === null || id === undefined || id === '') return null;
    const key = String(id);
    return state.clients.find((client) => String(client.id) === key) || null;
  }

  function findClientByName(name) {
    const key = str(name).toLowerCase();
    if (!key) return null;
    return state.clients.find((client) => str(client.username).toLowerCase() === key)
      || state.clients.find((client) => str(client.full_name).toLowerCase() === key)
      || null;
  }

  function syncPickedClient() {
    if (!state.pickedClient) return;
    const fresh = findClientById(state.pickedClient.id)
      || findClientByName(state.pickedClient.username)
      || findClientByName(state.pickedClient.full_name);
    if (fresh) {
      state.pickedClient = Object.assign({}, state.pickedClient, fresh);
      savePickedClient();
    }
    renderPickedClient();
  }

  function balanceOf(client) {
    const balance = num(client && client.balance);
    return balance === null ? 0 : balance;
  }

  function resolveStationClient(station) {
    const name = sessionUser(station);
    return name ? findClientByName(name) : null;
  }

  /**
   * Cliente por defecto de un diálogo: el de la sesión si existe; si la sesión
   * no tiene cliente, el pickedClient de la cabecera.
   */
  function dialogClientInfo(station) {
    const sessionName = sessionUser(station);
    const sessionClient = resolveStationClient(station);
    if (sessionClient) return { client: sessionClient, fromSession: true, name: clientDisplayName(sessionClient) };
    if (sessionName) return { client: null, fromSession: true, name: sessionName };
    if (state.pickedClient) return { client: state.pickedClient, fromSession: false, name: clientDisplayName(state.pickedClient) };
    return { client: null, fromSession: false, name: 'Sin cliente' };
  }

  function applyBalanceDelta(clientId, delta) {
    if (clientId === null || clientId === undefined) return;
    const key = String(clientId);
    const update = (client) => {
      if (!client || String(client.id) !== key) return;
      const balance = num(client.balance);
      if (balance !== null) client.balance = Math.round((balance + delta) * 100) / 100;
    };
    state.clients.forEach(update);
    if (Array.isArray(ctx.store && ctx.store.clients)) ctx.store.clients.forEach(update);
    if (state.pickedClient && String(state.pickedClient.id) === key) {
      update(state.pickedClient);
      savePickedClient();
      renderPickedClient();
    }
  }

  /** Actualiza balance/puntos de un cliente en todos los caches locales + chip. */
  function applyClientSnapshot(clientId, snapshot) {
    if (clientId === null || clientId === undefined) return;
    const key = String(clientId);
    const update = (client) => {
      if (!client || String(client.id) !== key) return;
      if (snapshot && num(snapshot.balance) !== null) client.balance = num(snapshot.balance);
      if (snapshot && num(snapshot.points) !== null) client.points = num(snapshot.points);
    };
    state.clients.forEach(update);
    if (Array.isArray(ctx.store && ctx.store.clients)) ctx.store.clients.forEach(update);
    if (state.pickedClient && String(state.pickedClient.id) === key) {
      update(state.pickedClient);
      savePickedClient();
      renderPickedClient();
    }
  }

  /**
   * Tras una operación de saldo/puntos: refresca ctx.store y deja los valores
   * resultantes visibles incluso en modo demo (donde el POST no persiste).
   */
  async function refreshClientsAfterOperation(clientId, before, after) {
    try {
      await loadClients(true);
    } catch (_) { /* sin red: se conserva lo optimista */ }
    if (disposed) return;
    const key = String(clientId);
    const update = (client) => {
      if (!client || String(client.id) !== key) return;
      // Los valores ya los confirmó la respuesta del backend; en modo demo el
      // POST no persiste, así que se reaplican para que la UI sea coherente.
      if (after && num(after.balance) !== null) client.balance = num(after.balance);
      if (after && num(after.points) !== null) client.points = num(after.points);
    };
    state.clients.forEach(update);
    if (Array.isArray(ctx.store && ctx.store.clients)) ctx.store.clients.forEach(update);
    if (state.pickedClient && String(state.pickedClient.id) === key) {
      update(state.pickedClient);
      savePickedClient();
    }
    renderPickedClient();
  }

  function operatorId() {
    return num(ctx.auth && ctx.auth.user && ctx.auth.user.id);
  }

  /** Movimiento de caja SOLO para efectivo/tarjeta/transferencia. */
  async function registerCashMovement(amount, description, methodCode) {
    return api.post('/dashboard/cash-movement', {
      amount: Math.round(Number(amount) * 100) / 100,
      description,
      payment_method: methodCode,
      operator_id: operatorId(),
    });
  }

  /**
   * Cobro con saldo: débito de balance, SIN movimiento de caja (igual que el POS).
   * Si se registrara también en caja, el importe se contaría dos veces.
   */
  async function debitClientWallet(client, amount) {
    if (!client || client.id === null || client.id === undefined) {
      throw new Error('No hay cliente registrado para cobrar con saldo.');
    }
    await api.post(`/clients/${encodeURIComponent(String(client.id))}/add-balance`, undefined, {
      amount: -Math.abs(Number(amount) || 0),
      method: 'wallet',
    });
    applyBalanceDelta(client.id, -Math.abs(Number(amount) || 0));
  }

  /* ── historial de la estación ──────────────────────────────────────────── */

  function logsFor(stationId) {
    return state.logs.get(String(stationId)) || null;
  }

  async function loadLogs(stationId, force = false) {
    const key = String(stationId);
    const current = logsFor(key);
    if (current && current.loading) return;
    if (!force && current && Date.now() - current.at < LOGS_TTL_MS) return;
    state.logs.set(key, { loading: true, error: null, list: current ? current.list : [], at: current ? current.at : 0 });
    try {
      const res = await api.get(`/stations/${encodeURIComponent(key)}/logs`);
      state.logs.set(key, { loading: false, error: null, list: toArray(res), at: Date.now() });
    } catch (err) {
      const friendly = err && err.status === 404
        ? 'El servidor no expone el historial de estaciones.'
        : errorText(err);
      state.logs.set(key, { loading: false, error: friendly, list: current ? current.list : [], at: Date.now() });
    }
    if (disposed) return;
    if (state.selectedId === key && state.detailTab === 'history') renderDetail(true);
  }

  /* ── presets de tiempo / monto ─────────────────────────────────────────── */

  function normalizePresetEntry(entry, kind) {
    if (entry === null || entry === undefined) return null;
    if (typeof entry === 'number' || (typeof entry === 'string' && num(entry) !== null)) {
      const value = num(entry);
      if (value === null || value <= 0) return null;
      if (kind === 'time') return { minutes: Math.round(value), label: `${Math.round(value)} min`, price: null };
      return { amount: value, label: '', price: null };
    }
    if (typeof entry !== 'object') return null;
    const minutes = num(entry.minutes !== undefined ? entry.minutes : entry.minutes_limit);
    if (minutes !== null && minutes > 0) {
      return {
        minutes: Math.round(minutes),
        label: str(entry.label) || `${Math.round(minutes)} min`,
        price: num(entry.price) !== null ? num(entry.price) : num(entry.amount),
      };
    }
    const amount = num(entry.amount) !== null
      ? num(entry.amount)
      : (num(entry.money) !== null ? num(entry.money) : num(entry.price));
    if (amount !== null && amount > 0) {
      return { amount, label: str(entry.label), price: amount };
    }
    return null;
  }

  function presetConfig() {
    const quickTimeRaw = configRaw(QUICK_TIME_KEY);
    const quickAmountRaw = configRaw(QUICK_AMOUNT_KEY);
    if (quickTimeRaw !== undefined || quickAmountRaw !== undefined) {
      const build = (raw, kind) => {
        const parsed = parseJsonish(raw, null);
        if (!Array.isArray(parsed)) return [];
        const out = [];
        for (const entry of parsed) {
          const preset = normalizePresetEntry(entry, kind);
          if (preset) out.push(preset);
        }
        return out;
      };
      const hasTime = quickTimeRaw !== undefined && quickTimeRaw !== null;
      const hasAmount = quickAmountRaw !== undefined && quickAmountRaw !== null;
      const quickTime = build(quickTimeRaw, 'time');
      const quickMoney = build(quickAmountRaw, 'money');
      if (!hasTime) {
        quickTime.push(...FALLBACK_TIME_PRESETS.map((minutes) => ({ minutes, label: `${minutes} min`, price: null })));
      }
      if (!hasAmount) {
        quickMoney.push(...FALLBACK_MONEY_PRESETS.map((amount) => ({ amount, label: '', price: null })));
      }
      if (quickTime.length || quickMoney.length) return { time: quickTime, money: quickMoney };
    }
    const raw = parseJsonish(configRaw('station_presets_json'), null);
    if (raw === null) return null;
    const time = [];
    const money = [];
    const pushTime = (entry) => {
      const preset = normalizePresetEntry(entry, 'time');
      if (preset) time.push(preset);
    };
    const pushMoney = (entry) => {
      const preset = normalizePresetEntry(entry, 'money');
      if (preset) money.push(preset);
    };
    if (Array.isArray(raw)) {
      for (const entry of raw) {
        if (typeof entry === 'number' || (typeof entry === 'string' && num(entry) !== null)) {
          pushTime(entry);
          continue;
        }
        const minutes = entry && typeof entry === 'object'
          ? num(entry.minutes !== undefined ? entry.minutes : entry.minutes_limit)
          : null;
        if (minutes !== null && minutes > 0) pushTime(entry);
        else pushMoney(entry);
      }
    } else if (raw && typeof raw === 'object') {
      const timeList = raw.time || raw.time_presets || raw.times;
      const moneyList = raw.money || raw.money_presets || raw.amounts;
      if (Array.isArray(timeList)) timeList.forEach(pushTime);
      if (Array.isArray(moneyList)) moneyList.forEach(pushMoney);
      if (!time.length && !money.length && (raw.minutes !== undefined || raw.amount !== undefined)) {
        const preset = normalizePresetEntry(raw, raw.minutes !== undefined ? 'time' : 'money');
        if (preset) (preset.minutes ? time : money).push(preset);
      }
    }
    if (!time.length && !money.length) return null;
    return { time, money };
  }

  function timePresets() {
    const cfg = presetConfig();
    if (cfg) return cfg.time;
    return FALLBACK_TIME_PRESETS.map((minutes) => ({ minutes, label: `${minutes} min`, price: null }));
  }

  function moneyPresets() {
    const cfg = presetConfig();
    if (cfg) return cfg.money;
    return FALLBACK_MONEY_PRESETS.map((amount) => ({ amount, label: '', price: null }));
  }

  function quickPriceKey(station, tariffId) {
    return `${station && station.id !== undefined ? station.id : ''}|${tariffId === null || tariffId === undefined ? '' : tariffId}`;
  }

  function quickPriceEntry(minutes) {
    return state.quickPrices.values.get(Number(minutes)) || null;
  }

  function quickPriceText(minutes) {
    const entry = quickPriceEntry(minutes);
    if (entry && entry.amountStr) return entry.amountStr;
    if (entry && entry.amount !== null && entry.amount !== undefined) return money(entry.amount);
    if (state.quickPrices.loading) return '…';
    return 'sin precio';
  }

  async function loadQuickPrices(station, tariffId) {
    if (!station || state.disposed) return;
    const key = quickPriceKey(station, tariffId);
    if (state.quickPrices.loading && state.quickPrices.key === key) return;
    const times = timePresets();
    if (!times.length) return;
    state.quickPrices = { key, loading: true, error: null, values: new Map() };
    const errors = [];
    const results = await Promise.all(times.map(async (preset) => {
      try {
        const payload = {
          station_id: Number(station.id),
          minutes: preset.minutes,
          at: new Date().toISOString(),
        };
        if (tariffId !== null && tariffId !== undefined && tariffId !== '') payload.tariff_id = Number(tariffId);
        const data = await api.post('/tariffs/simulate', payload);
        if (!data || typeof data !== 'object' || (data.amount === undefined && !data.amount_str)) {
          errors.push(`sin importe para ${preset.minutes} min`);
          return null;
        }
        return {
          minutes: preset.minutes,
          amount: num(data.amount),
          amountStr: str(data.amount_str),
          rule: str(data.rule_used),
          tariffId: num(data.tariff_id),
          tariffName: str(data.tariff_name),
          source: str(data.source),
        };
      } catch (err) {
        errors.push(errorText(err));
        return null;
      }
    }));
    if (state.disposed) return;
    const values = new Map();
    for (const item of results) if (item) values.set(Number(item.minutes), item);
    const effective = results.find((item) => item && item.tariffName);
    if (effective) {
      state.effectiveTariffs.set(String(station.id), {
        tariffId: effective.tariffId,
        tariffName: effective.tariffName,
        source: effective.source,
      });
    }
    state.quickPrices = { key, loading: false, error: errors.length ? errors[0] : null, values };
    if (state.selectedId === String(station.id)) renderDetail(true);
  }

  function effectiveRate(station, form) {
    const tariffId = form && form.tariffId;
    if (tariffId !== null && tariffId !== undefined) {
      const found = state.tariffs.find((tariff) => String(tariff.id) === String(tariffId));
      if (found) return found.rate;
    }
    return num(station && station.rate_per_hour);
  }

  /* ── render general ────────────────────────────────────────────────────── */

  function render() {
    renderKpis();
    renderChips();
    renderGroupOptions();
    buildLive();
    renderBoard();
    renderSelection();
    renderDetail(false);
  }

  const hwViews = mountHardwareViews(root, ctx, () => state.stations);
  try {
    mountNotify(root, ctx, (screen, params) => {
      try { ctx.ui.screen(screen, params || {}); } catch (err) { console.warn('[estaciones] navegar', err); }
    });
  } catch (err) { console.warn('[estaciones] avisos', err); }

  function selectedStation() {
    if (!state.selectedId) return null;
    return state.stations.find((station) => String(station.id) === state.selectedId) || null;
  }

  function countByStatus() {
    const counts = {
      available: 0, in_use: 0, paused: 0, locked: 0, maintenance: 0, offline: 0, reserved: 0,
    };
    for (const station of state.stations) {
      const status = statusOf(station);
      counts[status] = (counts[status] || 0) + 1;
    }
    return counts;
  }

  function renderKpis() {
    const counts = countByStatus();
    const total = state.stations.length;
    const busy = counts.in_use + counts.paused;

    setText(els.kpiBusy, intTxt(busy));
    setText(els.kpiBusyHint, `${counts.in_use} en uso · ${counts.paused} en pausa · de ${total}`);
    setText(els.kpiFree, intTxt(counts.available));
    setText(els.kpiFreeHint, total ? `${Math.round((counts.available / total) * 100)}% del total` : 'sin estaciones');
    setText(els.kpiMaint, intTxt(counts.maintenance));
    setText(els.kpiMaintHint, `${counts.offline} fuera de línea`);

    let earned = 0;
    let hasEarned = false;
    for (const station of state.stations) {
      const value = num(station.total_earned_today);
      if (value !== null) {
        earned += value;
        hasEarned = true;
      }
    }
    setText(els.kpiMoney, hasEarned ? money(earned) : '—');
    setText(els.kpiMoneyHint, hasEarned ? 'suma del día por estación' : 'el servidor no informa el acumulado');
  }

  /* ── filtros: chips de estado y derivados ──────────────────────────────── */

  function countForChip(key) {
    if (key === 'all') return state.stations.length;
    if (key === 'vip') return state.stations.filter(isVip).length;
    if (key === 'alert') return state.stations.filter((station) => alertReasonsOf(station).length > 0).length;
    if (key === 'reserved') return state.stations.filter(isReserved).length;
    return state.stations.filter((station) => statusOf(station) === key).length;
  }

  function buildChips() {
    if (!els.chips) return;
    els.chips.textContent = '';
    state.chips.clear();
    for (const chip of CHIP_DEFS) {
      const btn = h('button', {
        class: 'adm-chip est-chip',
        type: 'button',
        'data-key': chip.key,
        'aria-pressed': 'false',
        title: chip.key === 'all' ? 'Mostrar todas las estaciones' : `Filtrar: ${chip.label}`,
      },
      h('span', { text: chip.label }),
      h('span', { class: 'est-chip__n', text: '0' }));
      btn.addEventListener('click', () => {
        state.filters.status = chip.key;
        saveFilters();
        renderChips();
        renderBoard();
      });
      state.chips.set(chip.key, btn);
      els.chips.appendChild(btn);
    }
  }

  function renderChips() {
    for (const [key, btn] of state.chips.entries()) {
      btn.setAttribute('aria-pressed', state.filters.status === key ? 'true' : 'false');
      const counter = btn.querySelector('.est-chip__n');
      if (counter) setText(counter, String(countForChip(key)));
    }
  }

  function renderGroupOptions() {
    if (!els.group) return;
    const groups = new Map();
    for (const station of state.stations) {
      const key = groupKeyOf(station);
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, groupNameOf(station) || 'Sin nombre');
    }
    const entries = Array.from(groups.entries())
      .sort((a, b) => a[1].localeCompare(b[1], 'es', { numeric: true }));
    const signature = entries.map(([key, name]) => `${key}=${name}`).join('|');
    if (signature !== groupSignature) {
      groupSignature = signature;
      els.group.textContent = '';
      els.group.appendChild(h('option', { value: 'all', text: 'Todos los grupos' }));
      for (const [key, name] of entries) {
        els.group.appendChild(h('option', { value: key, text: name }));
      }
    }
    const wanted = state.filters.group;
    const exists = wanted === 'all' || entries.some(([key]) => key === wanted);
    const value = exists ? wanted : 'all';
    if (value !== state.filters.group) {
      state.filters.group = value;
      saveFilters();
    }
    if (els.group.value !== value) els.group.value = value;
  }

  function matchesStatusFilter(station) {
    const filter = state.filters.status;
    if (filter === 'all') return true;
    if (filter === 'vip') return isVip(station);
    if (filter === 'alert') return alertReasonsOf(station).length > 0;
    if (filter === 'reserved') return isReserved(station);
    return statusOf(station) === filter;
  }

  function filteredStations() {
    const query = state.filters.text.trim().toLowerCase();
    return state.stations
      .filter((station) => {
        if (!matchesStatusFilter(station)) return false;
        if (state.filters.group !== 'all' && groupKeyOf(station) !== state.filters.group) return false;
        if (!query) return true;
        const haystack = [
          stationName(station),
          station.current_user,
          station.client_username,
          station.ip_address,
          station.mac_address,
          groupNameOf(station),
          stationTypeLabel(station),
          ...alertReasonsOf(station),
        ].map((value) => (value === null || value === undefined ? '' : String(value).toLowerCase())).join(' ');
        return haystack.includes(query);
      })
      .sort((a, b) => {
        const byGroup = (groupNameOf(a) || '').localeCompare(groupNameOf(b) || '', 'es', { numeric: true });
        if (byGroup !== 0) return byGroup;
        return stationName(a).localeCompare(stationName(b), 'es', { numeric: true });
      });
  }

  /* ── piezas visuales compartidas ───────────────────────────────────────── */

  function statusBadge(station) {
    return h('span', {
      class: `badge est-badge est-badge--${statusTone(station)}`,
      text: statusLabel(station),
    });
  }

  function groupChip(station) {
    const name = groupNameOf(station);
    if (!name) return null;
    const tone = groupToneOf(station);
    const chip = h('span', {
      class: `est-group${tone >= 0 ? ` est-group--${tone}` : ''}`,
      text: name,
      title: `Grupo: ${name}`,
    });
    const serverColor = safeHexColor(station && station.group_color);
    if (serverColor) {
      try { chip.style.setProperty('--est-tone', serverColor); } catch (_) { /* sin color */ }
    }
    return chip;
  }

  function onlineDot(station) {
    const online = isOnline(station);
    return h('span', {
      class: `dot ${online ? 'dot--ok' : 'dot--err'}`.trim(),
      title: online ? 'En línea' : 'Sin conexión',
      'aria-hidden': 'true',
    });
  }

  function flagBadges(station) {
    const badges = [];
    if (isVip(station)) {
      badges.push(h('span', { class: 'badge est-badge est-badge--warn', text: 'VIP', title: 'Estación VIP' }));
    }
    const alertReasons = alertReasonsOf(station);
    if (alertReasons.length && statusOf(station) !== 'offline') {
      badges.push(h('span', {
        class: 'badge est-badge est-badge--err',
        text: 'Alerta',
        title: `Requiere atención: ${alertReasons.join(' · ')}`,
      }));
    }
    if (isReserved(station)) {
      badges.push(h('span', { class: 'badge est-badge est-badge--info', text: 'Reservada', title: 'Estación reservada' }));
    }
    return badges;
  }

  function idleWho(status) {
    if (status === 'locked') return 'Bloqueada por el operador';
    if (status === 'maintenance') return 'Fuera de servicio';
    if (status === 'offline') return 'Apagada o sin conexión';
    if (status === 'reserved') return 'Reservada';
    return 'Libre — sin sesión';
  }

  function idleHint(status) {
    if (status === 'offline') return 'Sin conexión';
    if (status === 'maintenance') return 'En mantenimiento';
    return 'Sin acciones rápidas';
  }

  /* ── tablero: vistas tarjetas / lista / compacto ───────────────────────── */

  function renderBoard() {
    const list = filteredStations();
    const isList = state.view === 'list';
    const isMap = state.view === 'map';
    const page = document.getElementById('screen-estaciones');
    if (page) page.classList.toggle('est-page--map', isMap);
    if (!isMap && state.mapDetailOpen) { state.mapDetailOpen = false; syncMapDetailClass(); }
    if (page) page.classList.toggle('est-page--map-editing', isMap && Boolean(state.mapEditing));
    if (els.map) els.map.hidden = !isMap;
    if (els.grid) {
      els.grid.classList.toggle('hidden', isList || isMap);
      els.grid.classList.toggle('est-grid--compact', state.view === 'compact');
    }
    if (els.list) {
      els.list.hidden = !isList;
      els.list.classList.toggle('hidden', !isList);
    }
    if (isMap) {
      if (els.grid) els.grid.textContent = '';
      if (els.list) els.list.textContent = '';
      renderEmptyState(list);
      renderMap(list);
      highlightSelection();
      return;
    }
    if (isList) renderTable(list);
    else renderGrid(list);
    renderEmptyState(list, isList);
    highlightSelection();
  }

  function renderEmptyState(list) {
    if (!els.empty) return;
    const showLoading = !state.loaded;
    if (els.loading) els.loading.hidden = !showLoading;
    if (showLoading) {
      els.empty.hidden = true;
      return;
    }
    const show = list.length === 0;
    els.empty.hidden = !show;
    if (!show) return;

    let title = 'Sin estaciones';
    let text = 'Todavía no hay estaciones registradas. Podés agregarlas desde Configuración.';
    let showRetry = false;
    if (state.error) {
      title = 'No se pudo cargar el tablero';
      text = state.error;
      showRetry = true;
    } else if (state.stations.length > 0) {
      title = 'Sin resultados';
      text = 'Ninguna estación coincide con la búsqueda o los filtros activos.';
    }
    setText(els.emptyTitle, title);
    setText(els.emptyText, text);
    if (els.emptyRetry) els.emptyRetry.hidden = !showRetry;
  }

  function renderGrid(list) {
    if (!els.grid) return;
    els.grid.textContent = '';
    const fragment = document.createDocumentFragment();
    for (const station of list) {
      fragment.appendChild(renderCard(station, state.view === 'compact'));
    }
    els.grid.appendChild(fragment);
    els.grid.setAttribute('aria-busy', 'false');
  }

  function renderCard(station, compact) {
    const status = statusOf(station);
    const idKey = String(station.id);
    const live = state.live.get(idKey) || null;
    const selected = state.selectedIds.has(idKey)
      || (state.selectedIds.size === 0 && state.selectedId === idKey);
    const name = stationName(station);
    const defs = actionDefs(station);


    const article = h('article', {
      class: `card est-card${compact ? ' est-card--compact' : ''}${selected ? ' is-selected' : ''}`,
      role: 'listitem',
      tabindex: '0',
      'data-id': idKey,
      'data-status': status,
      'aria-pressed': selected ? 'true' : 'false',
      'aria-label': `${name} — ${statusLabel(station)}`,
    });
    article.addEventListener('click', (ev) => onCardClick(station, ev));
    article.addEventListener('keydown', (ev) => {
      if (ev.target !== article) return;
      if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Spacebar') {
        ev.preventDefault();
        selectStation(station);
      }
    });

    // ── arrastrar una PC sobre otra mueve la sesión (más ágil) ────────────
    article.draggable = true;
    article.addEventListener('dragstart', (ev) => {
      state.dragStationId = idKey;
      state.suppressMapClick = true;
      try { ev.dataTransfer.setData('text/plain', idKey); ev.dataTransfer.effectAllowed = 'move'; } catch (_e) { /* noop */ }
      article.classList.add('is-drag-source');
    });
    article.addEventListener('dragend', () => {
      state.dragStationId = null;
      article.classList.remove('is-drag-source');
      document.querySelectorAll('.is-drop-target').forEach((n) => n.classList.remove('is-drop-target'));
    });
    article.addEventListener('dragover', (ev) => {
      const sourceId = state.dragStationId;
      if (!sourceId || sourceId === idKey) return;
      const source = state.stations.find((s) => String(s.id) === sourceId);
      if (!source || !canMoveSession(source, station)) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
      article.classList.add('is-drop-target');
    });
    article.addEventListener('dragleave', () => article.classList.remove('is-drop-target'));
    article.addEventListener('drop', async (ev) => {
      ev.preventDefault();
      article.classList.remove('is-drop-target');
      const sourceId = state.dragStationId;
      state.dragStationId = null;
      if (!sourceId || sourceId === idKey) return;
      const source = state.stations.find((s) => String(s.id) === sourceId);
      if (!source) return;
      await confirmMoveSession(source, station);
    });

    const menuBtn = h('button', {
      class: 'btn btn--ghost btn--sm est-menu-btn',
      type: 'button',
      text: '⋯',
      title: 'Acciones · Click derecho para más acciones',
      'aria-label': `Acciones para ${name}`,
      'aria-haspopup': 'menu',
    });
    menuBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      openStationMenu(station, menuBtn);
    });

    const cafPendingCount = pendingCafeteriaOrders(station).length;
    const cafBadge = cafPendingCount > 0
      ? h('button', {
        class: 'est-card__cafbadge',
        type: 'button',
        text: `☕ ${cafPendingCount}`,
        title: `${cafPendingCount} pedido(s) de cafetería pendiente(s) · clic para ver`,
        'aria-label': `${cafPendingCount} pedidos de cafetería pendientes en ${name}`,
      })
      : null;
    if (cafBadge) {
      cafBadge.addEventListener('click', (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        openCafeteriaPendingDialog(station);
      });
    }
    const title = h('div', { class: 'est-card__title' },
      h('div', { class: 'est-card__namerow' },
        h('span', { class: 'est-card__name', text: name, title: name }),
        onlineDot(station),
        cafBadge,
      ),
    );

    const sub = h('div', { class: 'est-card__sub' });
    const group = groupChip(station);
    if (group) sub.appendChild(group);
    const typeLabel = stationTypeLabel(station);
    if (!compact && typeLabel) sub.appendChild(h('span', { class: 'est-tag', text: typeLabel }));
    if (!compact && !hasSession(status) && str(station.ip_address)) {
      sub.appendChild(h('span', { class: 'est-tag mono', text: str(station.ip_address) }));
    }
    for (const flag of flagBadges(station)) sub.appendChild(flag);
    title.appendChild(sub);

    const top = h('div', { class: 'est-card__top' },
      title,
      h('div', { class: 'est-card__topright' }, statusBadge(station), menuBtn),
    );

    const whoText = hasSession(status) ? (sessionUser(station) || 'Sesión sin cliente') : idleWho(status);
    const body = h('div', { class: 'est-card__body' },
      h('div', { class: 'est-card__who' }, h('span', { class: 'est-card__user', text: whoText, title: whoText })),
    );

    const timerEl = h('div', {
      class: `est-card__timer mono${live ? '' : ' is-idle'}`,
      text: live ? liveClockText(liveSeconds(live), live.limitSec) : '—',
      title: 'Tiempo transcurrido de la sesión',
    });
    body.appendChild(timerEl);

    const rate = num(station.rate_per_hour);
    const meta = h('div', { class: 'est-card__meta' },
      h('span', { class: 'est-card__rate', text: rate === null ? 'Sin tarifa' : `${money(rate)} / h` }),
    );
    let costEl = null;
    if (live) {
      costEl = h('span', { class: 'est-card__cost mono', text: money(liveCost(live)) });
      meta.appendChild(costEl);
    } else if (num(station.session_total_cost) !== null) {
      meta.appendChild(h('span', { class: 'est-card__cost mono', text: money(station.session_total_cost) }));
    }
    body.appendChild(meta);

    if (!compact && live && live.limitSec > 0) {
      const pct = Math.min(100, Math.round((liveSeconds(live) / live.limitSec) * 100));
      const fill = h('i');
      fill.style.width = `${pct}%`;
      const bar = h('div', {
        class: 'est-progress',
        role: 'progressbar',
        'aria-valuemin': '0',
        'aria-valuemax': '100',
        'aria-valuenow': String(pct),
        title: `Límite: ${Math.round(live.limitSec / 60)} min`,
      }, fill);
      live.progressEl = fill;
      live.progressBox = bar;
      body.appendChild(bar);
    }

    if (live) {
      live.timerEl = timerEl;
      live.costEl = costEl;
    }

    article.append(top, body);

    if (!compact) {
      const foot = h('div', { class: 'est-card__foot' });
      const primary = defs.find((def) => def.kind === 'primary' && !def.disabled);
      if (primary) {
        foot.appendChild(actionButton(primary));
      } else {
        foot.appendChild(h('span', { class: 'est-card__hint', text: idleHint(status) }));
      }
      const detailBtn = h('button', {
        class: 'btn btn--ghost btn--sm est-card__detail',
        type: 'button',
        text: 'Detalle',
        title: `Ver detalle de ${name}`,
      });
      detailBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        selectStation(station);
      });
      foot.appendChild(detailBtn);
      article.appendChild(foot);
    } else {
      const detailCompact = h('button', {
        class: 'btn btn--ghost btn--sm est-card__detail',
        type: 'button',
        text: 'Detalle',
      });
      detailCompact.addEventListener('click', (ev) => {
        ev.stopPropagation();
        selectStation(station);
      });
      article.appendChild(h('div', { class: 'est-card__foot' }, detailCompact));
    }
    return article;
  }

  function renderTable(list) {
    if (!els.list) return;
    els.list.textContent = '';
    const scroll = h('div', { class: 'est-listcard__scroll' });
    const table = h('table', { class: 'adm-table est-table' });
    const thead = h('thead', null,
      h('tr', null,
        h('th', { scope: 'col', text: 'PC' }),
        h('th', { scope: 'col', text: 'Estado' }),
        h('th', { scope: 'col', text: 'Cliente / usuario' }),
        h('th', { scope: 'col', text: 'Tiempo' }),
        h('th', { scope: 'col', text: 'Costo' }),
        h('th', { scope: 'col', text: 'Acciones' }),
      ),
    );
    const tbody = h('tbody');
    for (const station of list) tbody.appendChild(renderTableRow(station));
    table.append(thead, tbody);
    scroll.appendChild(table);
    els.list.appendChild(h('div', { class: 'card est-listcard' }, scroll));
  }

  function renderTableRow(station) {
    const status = statusOf(station);
    const idKey = String(station.id);
    const live = state.live.get(idKey) || null;
    const selected = state.selectedId === idKey;
    const defs = actionDefs(station);
    const tr = h('tr', {
      class: selected ? 'is-selected' : '',
      tabindex: '0',
      'data-id': idKey,
      'aria-selected': selected ? 'true' : 'false',
    });
    tr.addEventListener('click', () => selectStation(station));
    tr.addEventListener('keydown', (ev) => {
      if (ev.target !== tr) return;
      if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Spacebar') {
        ev.preventDefault();
        selectStation(station);
      }
    });

    const nameCell = h('td', null,
      h('div', { class: 'est-cellname' },
        h('strong', { text: stationName(station) }),
        h('small', { text: [groupNameOf(station), stationTypeLabel(station)].filter(Boolean).join(' · ') || '—' }),
      ),
    );

    const flags = flagBadges(station);
    const stateCell = h('td', null,
      h('div', { class: 'est-cellstate' }, statusBadge(station),
        h('span', {
          class: `dot ${isOnline(station) ? 'dot--ok' : 'dot--err'}`.trim(),
          title: isOnline(station) ? 'En línea' : 'Sin conexión',
          'aria-hidden': 'true',
        })),
      flags.length ? h('div', { class: 'est-cellflags' }, ...flags) : null,
    );

    const clientCell = h('td', { class: 'est-cellclient', text: hasSession(status) ? (sessionUser(station) || 'Sin cliente') : '—' });

    const timerEl = h('span', { class: 'mono', text: live ? duration(liveSeconds(live)) : '—' });
    const costEl = h('span', { class: 'mono', text: live ? money(liveCost(live)) : (num(station.session_total_cost) !== null ? money(station.session_total_cost) : '—') });
    if (live) {
      live.rowTimerEl = timerEl;
      live.rowCostEl = costEl;
    }

    const acts = h('div', { class: 'est-cellacts' });
    const primary = defs.find((def) => def.kind === 'primary' && !def.disabled);
    if (primary) acts.appendChild(actionButton(primary));
    const menuBtn = h('button', {
      class: 'btn btn--ghost btn--sm est-menu-btn',
      type: 'button',
      text: '⋯',
      title: 'Acciones · Click derecho para más acciones',
      'aria-label': `Acciones para ${stationName(station)}`,
      'aria-haspopup': 'menu',
    });
    menuBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      openStationMenu(station, menuBtn);
    });
    acts.appendChild(menuBtn);

    tr.append(
      nameCell,
      stateCell,
      clientCell,
      h('td', { class: 'est-celltimer' }, timerEl),
      h('td', { class: 'est-cellcost' }, costEl),
      h('td', { class: 'est-cellacts-td' }, acts),
    );
    return tr;
  }

  /* ── modo mapa: plano con posiciones, zoom/pan y editor ───────────────── */

  function mapClamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function mapNumber(value, fallback) {
    const parsed = num(value);
    return parsed === null ? fallback : parsed;
  }

  function mapBackgroundUrl(value) {
    const text = str(value).trim();
    if (!text) return '';
    if (/^(data:|blob:|https?:\/\/|\/)/i.test(text)) return text;
    if (/^static\//i.test(text)) return `/${text}`;
    return `/static/products/${text.replace(/^products\//i, '')}`;
  }

  function normalizeMapData(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const width = mapClamp(mapNumber(source.width, 1600), 480, 6000);
    const height = mapClamp(mapNumber(source.height, 1000), 320, 4000);
    const stations = [];
    for (const item of toArray(source.stations)) {
      if (!item || typeof item !== 'object') continue;
      const stationId = item.station_id === null || item.station_id === undefined ? null : String(item.station_id);
      if (!stationId) continue;
      stations.push({
        station_id: stationId,
        x: mapClamp(mapNumber(item.x, 0.5), 0, 1),
        y: mapClamp(mapNumber(item.y, 0.5), 0, 1),
        rotation: mapClamp(mapNumber(item.rotation, 0), -180, 180),
        scale: mapClamp(mapNumber(item.scale, 1), 0.5, 2.5),
        flipX: Boolean(item.flipX),
        flipY: Boolean(item.flipY),
        zone: str(item.zone),
      });
    }
    const zones = [];
    for (const item of toArray(source.zones)) {
      if (!item || typeof item !== 'object') continue;
      zones.push({
        id: str(item.id) || `zone-${zones.length + 1}`,
        label: str(item.label) || 'Zona',
        x: mapClamp(mapNumber(item.x, 0.1), 0, 1),
        y: mapClamp(mapNumber(item.y, 0.1), 0, 1),
        w: mapClamp(mapNumber(item.w, 0.25), 0.02, 1),
        h: mapClamp(mapNumber(item.h, 0.2), 0.02, 1),
        color: str(item.color),
        fill: str(item.fill),
        openings: (Array.isArray(item.openings) ? item.openings : [])
          .filter((opening) => opening && ['top', 'right', 'bottom', 'left'].includes(opening.side))
          .map((opening) => ({
            side: opening.side,
            start: mapClamp(mapNumber(opening.start, 0), 0, 1),
            size: mapClamp(mapNumber(opening.size, 0), 0, 1),
          }))
          .filter((opening) => opening.size > 0.002),
      });
    }
    const walls = [];
    for (const item of toArray(source.walls)) {
      if (!item || typeof item !== 'object') continue;
      walls.push({
        type: item.type === 'rect' ? 'rect' : 'line',
        x1: mapClamp(mapNumber(item.x1, 0.1), 0, 1),
        y1: mapClamp(mapNumber(item.y1, 0.1), 0, 1),
        x2: mapClamp(mapNumber(item.x2, 0.9), 0, 1),
        y2: mapClamp(mapNumber(item.y2, 0.9), 0, 1),
        width: mapClamp(mapNumber(item.width, 2), 1, 12),
        dashed: item.dashed === undefined ? true : Boolean(item.dashed),
      });
    }
    const icons = [];
    const allowedIcons = new Set(['bath', 'sofa', 'exit', 'cash', 'arrow', 'stairs', 'wifi', 'table', 'plant', 'basin', 'chair', 'reception', 'bar', 'window', 'elevator', 'tv', 'aircon', 'extinguisher', 'foosball', 'pool', 'billiard', 'arcade', 'tv_big', 'whiteboard', 'counter_l', 'gamer_chair', 'desktop_pc', 'server_rack', 'custom']);
    for (const item of toArray(source.icons)) {
      if (!item || typeof item !== 'object') continue;
      const type = str(item.type);
      if (!allowedIcons.has(type)) continue;
      const iconData = {
        type,
        x: mapClamp(mapNumber(item.x, 0.5), 0, 1),
        y: mapClamp(mapNumber(item.y, 0.5), 0, 1),
        size: mapClamp(mapNumber(item.size, 30), 16, 120),
        rotation: mapClamp(mapNumber(item.rotation, 0), -360, 360),
        flipX: Boolean(item.flipX),
        flipY: Boolean(item.flipY),
      };
      if (type === 'custom') {
        iconData.icon_url = str(item.icon_url || item.url);
        iconData.icon_id = str(item.icon_id || item.id);
        iconData.name = str(item.name || item.label).slice(0, 80);
        if (!iconData.icon_url && !iconData.icon_id) continue;
      }
      icons.push(iconData);
    }
    const layerDefaults = [
      ['zones', 'Zonas', 0], ['walls', 'Paredes', 1], ['icons', 'Muebles', 2], ['stations', 'PCs', 3],
    ];
    const rawLayers = toArray(source.layers);
    const layers = layerDefaults.map(([id, label, z]) => {
      const found = rawLayers.find((item) => item && typeof item === 'object' && item.id === id) || {};
      return {
        id,
        label,
        visible: found.visible === undefined ? true : Boolean(found.visible),
        locked: Boolean(found.locked),
        z: mapClamp(mapNumber(found.z, z), 0, 999),
      };
    });
    const arrows = [];
    for (const item of toArray(source.arrows)) {
      if (!item || typeof item !== 'object') continue;
      arrows.push({
        x1: mapClamp(mapNumber(item.x1, 0.2), 0, 1),
        y1: mapClamp(mapNumber(item.y1, 0.2), 0, 1),
        x2: mapClamp(mapNumber(item.x2, 0.8), 0, 1),
        y2: mapClamp(mapNumber(item.y2, 0.8), 0, 1),
      });
    }
    const wallCells = [];
    for (const item of toArray(source.wall_cells)) {
      if (!Array.isArray(item) || item.length < 2) continue;
      const col = Math.trunc(mapNumber(item[0], -1));
      const row = Math.trunc(mapNumber(item[1], -1));
      if (col < 0 || row < 0 || col > 200 || row > 200) continue;
      if (!wallCells.some(([c, r]) => c === col && r === row)) wallCells.push([col, row]);
    }
    return {
      style: source.style === 'schematic' ? 'schematic' : 'image',
      background_url: str(source.background_url || source.background || source.image_url),
      width,
      height,
      stations,
      zones,
      walls,
      icons,
      arrows,
      wall_cells: wallCells,
      layers,
    };
  }

  const MAP_ICON_EMOJI = { bath: '🚻', sofa: '🛋️', exit: '🚪', cash: '🧾', arrow: '➜' };
  const MAP_FURNITURE = [
    ['bath', 'Baño'], ['basin', 'Lavamanos'], ['table', 'Mesa'], ['chair', 'Silla'],
    ['sofa', 'Sillón'], ['reception', 'Recepción'], ['bar', 'Barra'], ['cash', 'Caja'],
    ['exit', 'Puerta'], ['window', 'Ventana'], ['stairs', 'Escaleras'], ['elevator', 'Ascensor'],
    ['plant', 'Planta'], ['wifi', 'WiFi'], ['tv', 'TV'], ['aircon', 'Aire / ventilador'],
    ['extinguisher', 'Extintor'], ['arrow', 'Flecha'],
    ['foosball', 'Futbolito'], ['billiard', 'Mesa de billar'], ['arcade', 'Máquina arcade'],
    ['tv_big', 'TV grande'], ['whiteboard', 'Pizarra'], ['counter_l', 'Mostrador L'],
    ['gamer_chair', 'Silla gamer'], ['desktop_pc', 'PC de escritorio'], ['server_rack', 'Servidor / rack'],
  ];
  function mapFurnitureLabel(type) {
    const found = MAP_FURNITURE.find(([key]) => key === type);
    return found ? found[1] : type;
  }

  const DEMO_CUSTOM_ICONS_KEY = 'adm.demo.custom_icons';
  const CUSTOM_ICONS_CONFIG_KEY = 'station_map_custom_icons_json';
  const CUSTOM_ICON_MAX_BYTES = 2 * 1024 * 1024;

  function normalizeCustomIcon(raw, index) {
    if (!raw || typeof raw !== 'object') return null;
    const url = str(raw.url || raw.icon_url);
    if (!/^(https?:\/\/|data:image\/|\/)/i.test(url)) return null;
    const id = str(raw.id || raw.icon_id) || `custom-${index}-${Date.now().toString(36)}`;
    const name = (str(raw.name || raw.label) || 'Ícono propio').slice(0, 80);
    const serverName = str(raw.server_name || raw.serverName) || '';
    return { id, name, url, ...(serverName ? { server_name: serverName } : {}) };
  }

  function customIconList() {
    if (Array.isArray(state.mapCustomIcons)) return state.mapCustomIcons;
    let parsed = [];
    try {
      parsed = parseJsonish(configRaw(CUSTOM_ICONS_CONFIG_KEY), []);
      if (!Array.isArray(parsed) || !parsed.length) parsed = parseJsonish(configRaw('client_map_custom_icons_json'), []);
    } catch (_) { parsed = []; }
    if (!Array.isArray(parsed)) parsed = [];
    if (ctx.isDemo && ctx.isDemo()) {
      try {
        const local = parseJsonish(localStorage.getItem(DEMO_CUSTOM_ICONS_KEY), []);
        if (Array.isArray(local) && local.length) parsed = local;
      } catch (_) { /* privado */ }
    }
    state.mapCustomIcons = parsed.map(normalizeCustomIcon).filter(Boolean);
    return state.mapCustomIcons;
  }

  function saveCustomIconCache(list) {
    state.mapCustomIcons = list.map(normalizeCustomIcon).filter(Boolean);
    try { localStorage.setItem(DEMO_CUSTOM_ICONS_KEY, JSON.stringify(state.mapCustomIcons)); } catch (_) { /* privado */ }
  }

  async function persistCustomIcons(list) {
    saveCustomIconCache(list);
    if (ctx.isDemo && ctx.isDemo()) return true;
    try {
      await api.post('/config/bulk', { items: { [CUSTOM_ICONS_CONFIG_KEY]: JSON.stringify(state.mapCustomIcons) } });
      invalidateConfig();
      return true;
    } catch (err) {
      toast(`No se pudo sincronizar "Mis íconos": ${errorText(err)}`, 'warn');
      return false;
    }
  }

  function customIconById(id) {
    if (!id) return null;
    return customIconList().find((item) => item.id === id) || null;
  }

  function resolveCustomIcon(icon) {
    if (!icon || icon.type !== 'custom') return null;
    if (icon.icon_url) return { id: icon.icon_id || '', name: icon.name || 'Ícono propio', url: icon.icon_url };
    return customIconById(icon.icon_id);
  }

  function customIconDisplayName(iconOrId) {
    const icon = typeof iconOrId === 'string' ? customIconById(iconOrId) : resolveCustomIcon(iconOrId);
    return icon && icon.name ? icon.name : 'Ícono propio';
  }

  function mapIconDisplayName(icon) {
    if (!icon) return 'Mueble';
    return icon.type === 'custom' ? (icon.name || customIconDisplayName(icon)) : mapFurnitureLabel(icon.type);
  }

  function mapToolLabel() {
    const tool = state.mapTool;
    if (!tool) return '';
    if (tool === 'icon') return `Colocar ${state.mapIconType === 'custom' ? customIconDisplayName(state.mapCustomIconId) : mapFurnitureLabel(state.mapIconType || 'bath')}`;
    if (tool === 'selectCells') return 'Seleccionando celdas — arrastrá para formar un área';
    if (tool === 'zone') return 'Crear zona';
    if (tool === 'station') return 'Colocar PC';
    if (tool === 'erase-wall') return 'Borrar pared';
    if (tool === 'erase-icon') return 'Borrar mueble';
    if (tool === 'wall') return state.mapWallMode === 'rect' ? 'Pared rectángulo' : 'Pared línea';
    if (tool === 'door') return 'Puerta';
    return tool;
  }

  function mapContrastColor(value) {
    const fallback = '#0b0f14';
    const text = String(value || '').replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(text)) return '#f8fafc';
    const r = parseInt(text.slice(0, 2), 16);
    const g = parseInt(text.slice(2, 4), 16);
    const b = parseInt(text.slice(4, 6), 16);
    const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    return luminance > 0.62 ? fallback : '#f8fafc';
  }

  function mapLayer(map, id) {
    const found = (map.layers || []).find((layer) => layer.id === id);
    return found || { id, label: id, visible: true, locked: false, z: 0 };
  }

  function applyLayerElement(el, layer) {
    if (!el || !layer) return;
    el.style.zIndex = String(Math.round(layer.z));
    el.style.display = layer.visible ? '' : 'none';
    el.classList.toggle('is-layer-locked', Boolean(layer.locked));
  }

  function clearMapSelection() {
    state.mapSelectedWall = null;
    state.mapSelectedZone = null;
    state.mapSelectedIcon = null;
    state.mapSelectedId = null;
    state.selectedIds.clear();
    state.selectedId = null;
  }

  function closeFurnitureMenu() {
    if (state.mapFurnitureMenu) {
      state.mapFurnitureMenu.remove();
      state.mapFurnitureMenu = null;
    }
  }

  function zoneBorderSvg(zone) {
    const border = svgNode('svg', {
      viewBox: '0 0 100 100',
      preserveAspectRatio: 'none',
      class: 'est-map__zoneborder',
      'aria-hidden': 'true',
    });
    const openings = Array.isArray(zone.openings) ? zone.openings : [];
    const sides = [
      ['top', 0, 'h'], ['bottom', 100, 'h'], ['left', 0, 'v'], ['right', 100, 'v'],
    ];
    for (const [side, fixed, orientation] of sides) {
      const gaps = openings
        .filter((opening) => opening.side === side)
        .map((opening) => ({ start: mapClamp(opening.start, 0, 1), end: mapClamp(opening.start + opening.size, 0, 1) }))
        .filter((gap) => gap.end > gap.start)
        .sort((a, b) => a.start - b.start);
      const merged = [];
      for (const gap of gaps) {
        const last = merged[merged.length - 1];
        if (last && gap.start <= last.end + 0.0001) last.end = Math.max(last.end, gap.end);
        else merged.push({ ...gap });
      }
      let cursor = 0;
      const segments = [];
      for (const gap of merged) {
        if (gap.start > cursor + 0.0001) segments.push([cursor, gap.start]);
        cursor = Math.max(cursor, gap.end);
      }
      if (cursor < 1 - 0.0001) segments.push([cursor, 1]);
      for (const [start, end] of segments) {
        const line = svgNode('line', {
          class: 'est-map__zoneedge',
          x1: orientation === 'h' ? start * 100 : fixed,
          y1: orientation === 'h' ? fixed : start * 100,
          x2: orientation === 'h' ? end * 100 : fixed,
          y2: orientation === 'h' ? fixed : end * 100,
          'vector-effect': 'non-scaling-stroke',
        });
        border.appendChild(line);
      }
    }
    return border;
  }

  function addZoneOpenings(cut) {
    const map = mapData();
    const zonesLayer = mapLayer(map, 'zones');
    if (!zonesLayer.visible || zonesLayer.locked) return false;
    let changed = false;
    for (const zone of map.zones) {
      zone.openings = Array.isArray(zone.openings) ? zone.openings : [];
      const pushOpening = (side, start, end) => {
        if (end - start <= 0.005) return;
        zone.openings.push({ side, start: mapClamp(start, 0, 1), size: mapClamp(end - start, 0, 1) });
        changed = true;
      };
      if (cut.top <= zone.y + 0.0001 && cut.bottom >= zone.y - 0.0001) {
        const start = (Math.max(cut.left, zone.x) - zone.x) / zone.w;
        const end = (Math.min(cut.right, zone.x + zone.w) - zone.x) / zone.w;
        if (end > 0 && start < 1) pushOpening('top', Math.max(0, start), Math.min(1, end));
      }
      if (cut.top <= zone.y + zone.h + 0.0001 && cut.bottom >= zone.y + zone.h - 0.0001) {
        const start = (Math.max(cut.left, zone.x) - zone.x) / zone.w;
        const end = (Math.min(cut.right, zone.x + zone.w) - zone.x) / zone.w;
        if (end > 0 && start < 1) pushOpening('bottom', Math.max(0, start), Math.min(1, end));
      }
      if (cut.left <= zone.x + 0.0001 && cut.right >= zone.x - 0.0001) {
        const start = (Math.max(cut.top, zone.y) - zone.y) / zone.h;
        const end = (Math.min(cut.bottom, zone.y + zone.h) - zone.y) / zone.h;
        if (end > 0 && start < 1) pushOpening('left', Math.max(0, start), Math.min(1, end));
      }
      if (cut.left <= zone.x + zone.w + 0.0001 && cut.right >= zone.x + zone.w - 0.0001) {
        const start = (Math.max(cut.top, zone.y) - zone.y) / zone.h;
        const end = (Math.min(cut.bottom, zone.y + zone.h) - zone.y) / zone.h;
        if (end > 0 && start < 1) pushOpening('right', Math.max(0, start), Math.min(1, end));
      }
    }
    return changed;
  }

  function mapPcSvg(number) {
    const svg = svgNode('svg', {
      viewBox: '0 0 64 62',
      class: 'est-map-node__pcsvg',
      'aria-hidden': 'true',
    });
    // El texto se adapta al tamaño del icono: si el nombre es largo se achica.
    const labelText = String(number);
    const labelLen = [...labelText].length;
    const labelSize = labelLen <= 3 ? 17 : labelLen <= 5 ? 12 : 9;
    const labelShown = labelLen <= 5 ? labelText : [...labelText].slice(0, 5).join('') + '…';
    const labelAttrs = {
      class: 'est-map-node__pcnum',
      x: '32', y: '25', 'text-anchor': 'middle', 'dominant-baseline': 'middle',
      'font-size': String(labelSize), 'font-weight': '800', 'font-family': 'var(--font-mono)',
    };
    if (labelLen > 3) {
      labelAttrs.textLength = labelLen <= 5 ? '34' : '38';
      labelAttrs.lengthAdjust = 'spacingAndGlyphs';
    }
    svg.append(
      svgNode('rect', { class: 'est-map-node__pcshell', x: '5', y: '3', width: '54', height: '36', rx: '5' }),
      svgNode('rect', { class: 'est-map-node__pcscreen', x: '9', y: '7', width: '46', height: '25', rx: '3' }),
    svgNode('text', labelAttrs),
      svgNode('path', { class: 'est-map-node__pcstand', d: 'M27 39h10l3 10H24z' }),
      svgNode('rect', { class: 'est-map-node__pcdesk', x: '7', y: '50', width: '50', height: '3', rx: '1.5' }),
    );
    svg.querySelector('text').textContent = labelShown;
    return svg;
  }

  function mapIconTransform(icon) {
    const sx = icon.flipX ? -1 : 1;
    const sy = icon.flipY ? -1 : 1;
    return `translate(-50%, -50%) rotate(${icon.rotation || 0}deg) scaleX(${sx}) scaleY(${sy})`;
  }

  function mapPcTransform(entry) {
    const sx = entry.flipX ? -1 : 1;
    const sy = entry.flipY ? -1 : 1;
    return `translate(-50%, -50%) rotate(${entry.rotation || 0}deg) scale(${entry.scale || 1}) scaleX(${sx}) scaleY(${sy})`;
  }

  function mapIconSvg(type, size) {
    const px = mapClamp(mapNumber(size, 28), 18, 56);
    const svg = svgNode('svg', {
      viewBox: '0 0 24 24',
      width: px,
      height: px,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2.2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    if (type === 'foosball' || type === 'billiard' || type === 'pool') svg.setAttribute('stroke-width', '1.6');
    const paths = {
      bath: [
        ['rect', { x: '6', y: '3', width: '12', height: '6', rx: '1.5' }],
        ['path', { d: 'M6 9h12v4a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5z' }],
        ['path', { d: 'M9 21h6M9.5 13h5' }],
      ],
      basin: [
        ['path', { d: 'M4 11h16v3a6 6 0 0 1-6 6h-4a6 6 0 0 1-6-6z' }],
        ['path', { d: 'M8 11V6a2 2 0 0 1 4 0v5M16 8h3' }],
      ],
      soc: [
        ['path', { d: 'M5 14V9a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v5' }],
        ['path', { d: 'M3 14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2M5 16v4M19 16v4' }],
      ],
      sofa: [
        ['path', { d: 'M5 14V9a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v5' }],
        ['path', { d: 'M3 14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2M5 16v4M19 16v4' }],
      ],
      chair: [
        ['path', { d: 'M8 3h8v10H8zM6 13h12v4H6zM8 17v4M16 17v4' }],
      ],
      reception: [
        ['path', { d: 'M3 8h18v4H3zM5 12v8M19 12v8M9 8V5h6v3' }],
      ],
      bar: [
        ['path', { d: 'M4 7h16v4H4zM7 11v9M17 11v9M9 15h6' }],
      ],
      cash: [
        ['path', { d: 'M6 3h12v18l-3-2-3 2-3-2-3 2z' }],
        ['path', { d: 'M9 8h6M9 12h6M9 16h4' }],
      ],
      exit: [
        ['path', { d: 'M4 3h9v18H4zM13 12h8M17 8l4 4-4 4' }],
      ],
      window: [
        ['rect', { x: '4', y: '4', width: '16', height: '16', rx: '2' }],
        ['path', { d: 'M12 4v16M4 12h16' }],
      ],
      stairs: [
        ['path', { d: 'M4 20h4v-4h4v-4h4V8h4V4' }],
        ['path', { d: 'M4 20v-4M8 16v-4M12 12V8M16 8V4' }],
      ],
      elevator: [
        ['rect', { x: '5', y: '3', width: '14', height: '18', rx: '2' }],
        ['path', { d: 'M12 3v18M9 9l3-3 3 3M9 15l3 3 3-3' }],
      ],
      plant: [
        ['path', { d: 'M7 20h10M8 20v-5h8v5M12 15V9' }],
        ['path', { d: 'M12 10C8 10 7 7 7 5c3 0 5 1 5 5M12 12c4 0 5-3 5-5-3 0-5 1-5 5' }],
      ],
      wifi: [
        ['path', { d: 'M2.5 8.5a15 15 0 0 1 19 0M5.5 12a10 10 0 0 1 13 0M8.7 15.5a5 5 0 0 1 6.6 0' }],
        ['circle', { cx: '12', cy: '19', r: '1.2', fill: 'currentColor', stroke: 'none' }],
      ],
      table: [
        ['path', { d: 'M3 8h18M5 8v11M19 8v11M5 13h14' }],
        ['path', { d: 'M9 8V5h6v3' }],
      ],
      tv: [
        ['rect', { x: '3', y: '4', width: '18', height: '12', rx: '2' }],
        ['path', { d: 'M9 21h6M12 16v5' }],
      ],
      aircon: [
        ['rect', { x: '3', y: '5', width: '18', height: '8', rx: '2' }],
        ['path', { d: 'M6 9h12M8 17c0-2 2-2 2-4M12 17c0-2 2-2 2-4M16 17c0-2 2-2 2-4' }],
      ],
      extinguisher: [
        ['path', { d: 'M9 8h6v12H9zM12 8V5h5V3M7 12h2M15 12h2' }],
      ],
      foosball: [
        ['rect', { x: '2', y: '7', width: '20', height: '10', rx: '1.5', class: 'est-map__iconfelt' }],
        ['path', { d: 'M12 7v10' }],
        ['circle', { cx: '12', cy: '12', r: '2', 'stroke-width': '1.5' }],
        ['path', { d: 'M2 10.5H0.8v3H2M22 10.5h1.2v3H22' }],
        ['path', { d: 'M5 7v10M8 7v10M11 7v10M13 7v10M16 7v10M19 7v10' }],
        ['path', { d: 'M5 7V4.5h1.4M8 17v2.5h1.4M11 7V4.5h1.4M13 17v2.5h1.4M16 7V4.5h1.4M19 17v2.5h1.4', 'stroke-width': '1.6' }],
        ['circle', { cx: '5', cy: '9.5', r: '0.65', fill: 'currentColor', stroke: 'none' }],
        ['circle', { cx: '5', cy: '14.5', r: '0.65', fill: 'currentColor', stroke: 'none' }],
        ['circle', { cx: '8', cy: '11', r: '0.65', fill: 'currentColor', stroke: 'none' }],
        ['circle', { cx: '11', cy: '9.5', r: '0.65', fill: 'currentColor', stroke: 'none' }],
        ['circle', { cx: '11', cy: '14.5', r: '0.65', fill: 'currentColor', stroke: 'none' }],
        ['circle', { cx: '13', cy: '11', r: '0.65', fill: 'currentColor', stroke: 'none' }],
        ['circle', { cx: '16', cy: '9.5', r: '0.65', fill: 'currentColor', stroke: 'none' }],
        ['circle', { cx: '16', cy: '14.5', r: '0.65', fill: 'currentColor', stroke: 'none' }],
        ['circle', { cx: '19', cy: '11', r: '0.65', fill: 'currentColor', stroke: 'none' }],
      ],
      billiard: [
        ['rect', { x: '2', y: '5.5', width: '20', height: '13', rx: '1.8', class: 'est-map__iconfelt' }],
        ['path', { d: 'M7 5.5v13', 'stroke-width': '1.2', 'stroke-dasharray': '1.5 1.5' }],
        ['path', { d: 'M4.5 16.5L20 7', 'stroke-width': '1.4' }],
        ['path', { d: 'M19.1 7.5l1.1-.25-.3 1.05', 'stroke-width': '1.2' }],
        ['circle', { cx: '3.2', cy: '6.7', r: '0.9', class: 'est-map__iconpocket' }],
        ['circle', { cx: '20.8', cy: '6.7', r: '0.9', class: 'est-map__iconpocket' }],
        ['circle', { cx: '3.2', cy: '17.3', r: '0.9', class: 'est-map__iconpocket' }],
        ['circle', { cx: '20.8', cy: '17.3', r: '0.9', class: 'est-map__iconpocket' }],
        ['circle', { cx: '12', cy: '6.2', r: '0.9', class: 'est-map__iconpocket' }],
        ['circle', { cx: '12', cy: '17.8', r: '0.9', class: 'est-map__iconpocket' }],
        ['circle', { cx: '14.5', cy: '10.5', r: '1', class: 'est-map__iconball-white', 'stroke-width': '1.1' }],
        ['circle', { cx: '16.3', cy: '13.2', r: '1', class: 'est-map__iconball' }],
        ['circle', { cx: '13.2', cy: '13.7', r: '1', class: 'est-map__iconball' }],
      ],
      arcade: [
        ['path', { d: 'M7 3h10v18H7z' }],
        ['rect', { x: '9', y: '6', width: '6', height: '5', rx: '1' }],
        ['path', { d: 'M10 14h1M13 14h1M9 18h6' }],
      ],
      tv_big: [
        ['rect', { x: '2', y: '4', width: '20', height: '13', rx: '2' }],
        ['path', { d: 'M8 21h8M12 17v4' }],
      ],
      whiteboard: [
        ['rect', { x: '3', y: '4', width: '18', height: '13', rx: '1.5' }],
        ['path', { d: 'M5 18h14M7 8h6M7 11h8' }],
      ],
      counter_l: [
        ['path', { d: 'M4 5h6v10h10v4H4zM6 8h2M16 12h2' }],
      ],
      gamer_chair: [
        ['path', { d: 'M8 4h8v10H8zM6 7v6M18 7v6M6 14h12v4H6zM9 18v3M15 18v3' }],
      ],
      desktop_pc: [
        ['rect', { x: '3', y: '5', width: '13', height: '10', rx: '1.5' }],
        ['path', { d: 'M7 19h5M9 15v4M18 5h3v15h-3zM19 8h1M19 11h1' }],
      ],
      server_rack: [
        ['rect', { x: '7', y: '2', width: '10', height: '20', rx: '1.5' }],
        ['path', { d: 'M9 6h6M9 10h6M9 14h6M9 18h6M10 4h1M10 20h1' }],
      ],
      arrow: [
        ['path', { d: 'M3 12h16M13 6l6 6-6 6' }],
      ],
    };
    paths.pool = paths.billiard;
    for (const [tag, attrs] of paths[type] || paths.arrow) svg.appendChild(svgNode(tag, attrs));
    return svg;
  }

  function mapIconElement(type, size, icon) {
    const px = mapClamp(mapNumber(size, 30), 18, 56);
    if (type === 'custom') {
      const custom = icon && (icon.icon_url || icon.url)
        ? { url: icon.icon_url || icon.url, name: icon.name || 'Ícono propio' }
        : customIconById(icon && icon.icon_id);
      if (!custom || !custom.url) {
        return h('span', { class: 'est-map__custommissing', 'aria-hidden': 'true', text: '?' });
      }
      const img = h('img', {
        class: 'est-map__customicon',
        src: custom.url,
        alt: '',
        draggable: 'false',
      });
      img.style.width = `${px}px`;
      img.style.height = `${px}px`;
      return img;
    }
    return mapIconSvg(type, size);
  }

  function svgNode(tag, attrs, children) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value !== undefined && value !== null) node.setAttribute(key, String(value));
    }
    for (const child of children || []) node.appendChild(child);
    return node;
  }

  function pointerDistance(a, b) {
    return Math.hypot(Number(b.clientX || 0) - Number(a.clientX || 0), Number(b.clientY || 0) - Number(a.clientY || 0));
  }

  function mapPoint(ev, canvas) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: mapClamp((ev.clientX - rect.left) / rect.width, 0, 1),
      y: mapClamp((ev.clientY - rect.top) / rect.height, 0, 1),
    };
  }

  function wallSegmentsOf(map) {
    const segments = [];
    for (const wall of map.walls || []) {
      if (wall.type === 'rect') {
        segments.push(
          { x1: wall.x1, y1: wall.y1, x2: wall.x2, y2: wall.y1 },
          { x1: wall.x2, y1: wall.y1, x2: wall.x2, y2: wall.y2 },
          { x1: wall.x2, y1: wall.y2, x2: wall.x1, y2: wall.y2 },
          { x1: wall.x1, y1: wall.y2, x2: wall.x1, y2: wall.y1 },
        );
      } else {
        segments.push({ x1: wall.x1, y1: wall.y1, x2: wall.x2, y2: wall.y2 });
      }
    }
    return segments;
  }

  function clearMapDragGhosts() {
    document.querySelectorAll('.est-map__dragghost, .est-ghost, .est-shape-ghost, .drag-ghost, .est-map__dragghost-guide').forEach((node) => node.remove());
    document.querySelectorAll('.is-drag-origin').forEach((node) => node.classList.remove('is-drag-origin'));
    state.mapActiveGhost = null;
  }

  function bindMapGhostCleanup() {
    if (state.mapGhostCleanupBound) return;
    state.mapGhostCleanupBound = true;
    window.addEventListener('blur', clearMapDragGhosts, true);
    document.addEventListener('pointercancel', clearMapDragGhosts, true);
    window.addEventListener('lostpointercapture', clearMapDragGhosts, true);
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') clearMapDragGhosts();
    }, true);
  }

  function createDragGhost(sourceEl, viewport, canvas, map) {
    if (!sourceEl || !viewport || !canvas) return null;
    const rect = sourceEl.getBoundingClientRect();
    clearMapDragGhosts();
    const ghost = sourceEl.cloneNode(true);
    ghost.classList.add('est-map__dragghost', 'est-ghost', 'drag-ghost');
    ghost.style.position = 'fixed';
    ghost.style.width = `${rect.width}px`;
    ghost.style.height = `${rect.height}px`;
    ghost.style.margin = '0';
    ghost.style.pointerEvents = 'none';
    document.body.appendChild(ghost);
    sourceEl.classList.add('is-drag-origin');
    const vGuide = document.createElement('div');
    vGuide.className = 'est-map__alignguide est-map__dragghost-guide est-map__alignguide--v';
    vGuide.hidden = true;
    vGuide.style.position = 'fixed';
    vGuide.style.top = '0';
    vGuide.style.bottom = '0';
    const hGuide = document.createElement('div');
    hGuide.className = 'est-map__alignguide est-map__dragghost-guide est-map__alignguide--h';
    hGuide.hidden = true;
    hGuide.style.position = 'fixed';
    hGuide.style.left = '0';
    hGuide.style.right = '0';
    document.body.append(vGuide, hGuide);
    const update = (clientX, clientY, point) => {
      ghost.style.left = `${clientX}px`;
      ghost.style.top = `${clientY}px`;
      const canvasRect = canvas.getBoundingClientRect();
      const viewRect = viewport.getBoundingClientRect();
      const centerX = canvasRect.left + canvasRect.width / 2 - viewRect.left;
      const centerY = canvasRect.top + canvasRect.height / 2 - viewRect.top;
      vGuide.style.top = `${viewRect.top}px`;
      vGuide.style.height = `${viewRect.height}px`;
      vGuide.style.bottom = 'auto';
      hGuide.style.left = `${viewRect.left}px`;
      hGuide.style.width = `${viewRect.width}px`;
      hGuide.style.right = 'auto';
      const centerTol = 8 / mapScreenScale(map);
      const nearCenterX = point && Math.abs(point.x - 0.5) <= centerTol / map.width;
      const nearCenterY = point && Math.abs(point.y - 0.5) <= centerTol / map.height;
      vGuide.hidden = !nearCenterX;
      vGuide.style.left = `${viewRect.left + centerX}px`;
      hGuide.hidden = !nearCenterY;
      hGuide.style.top = `${viewRect.top + centerY}px`;
    };
    const end = () => {
      ghost.remove();
      sourceEl.classList.remove('is-drag-origin');
      vGuide.remove();
      hGuide.remove();
      if (state.mapActiveGhost && state.mapActiveGhost.ghost === ghost) state.mapActiveGhost = null;
    };
    const controller = { ghost, update, end };
    state.mapActiveGhost = controller;
    return controller;
  }

  function mapScreenScale(map) {
    const canvas = document.querySelector('.est-map__canvas');
    if (!canvas || !map.width) return 1;
    return canvas.getBoundingClientRect().width / map.width || 1;
  }

  function nearestWallSnap(point, map, tolerancePx = 12) {
    if (!state.mapSnapEnabled) return null;
    const wallsLayer = mapLayer(map, 'walls');
    if (!wallsLayer.visible) return null;
    let best = null;
    const toleranceMap = tolerancePx / mapScreenScale(map);
    for (const segment of wallSegmentsOf(map)) {
      const dx = segment.x2 - segment.x1;
      const dy = segment.y2 - segment.y1;
      const lengthSq = dx * dx + dy * dy;
      if (lengthSq < 1e-12) continue;
      const t = mapClamp(((point.x - segment.x1) * dx + (point.y - segment.y1) * dy) / lengthSq, 0, 1);
      const x = segment.x1 + dx * t;
      const y = segment.y1 + dy * t;
      const distance = Math.hypot((point.x - x) * map.width, (point.y - y) * map.height);
      if (distance <= toleranceMap && (!best || distance < best.distance)) {
        best = { x, y, distance, segment };
      }
    }
    return best;
  }

  function paintSnapGuide(snap, map) {
    const svg = document.querySelector('.est-map__schematic');
    if (!svg) return;
    let guide = svg.querySelector('.est-map__snapguide');
    if (!guide) {
      guide = svgNode('g', { class: 'est-map__snapguide', 'aria-hidden': 'true' });
      svg.appendChild(guide);
    }
    guide.textContent = '';
    if (!snap) return;
    guide.append(
      svgNode('line', {
        x1: snap.segment.x1 * map.width, y1: snap.segment.y1 * map.height,
        x2: snap.segment.x2 * map.width, y2: snap.segment.y2 * map.height,
        class: 'est-map__snapwall', 'vector-effect': 'non-scaling-stroke',
      }),
      svgNode('circle', {
        cx: snap.x * map.width, cy: snap.y * map.height, r: 6,
        class: 'est-map__snappoint', 'vector-effect': 'non-scaling-stroke',
      }),
    );
  }

  function clearSnapGuide() {
    document.querySelectorAll('.est-map__snapguide').forEach((node) => node.remove());
  }

  function inflateCut(cut, map) {
    const canvas = document.querySelector('.est-map__canvas');
    const width = canvas ? canvas.getBoundingClientRect().width : map.width;
    const height = canvas ? canvas.getBoundingClientRect().height : map.height;
    const padX = 12 / (width || map.width);
    const padY = 12 / (height || map.height);
    return {
      left: mapClamp(cut.left - padX, 0, 1),
      right: mapClamp(cut.right + padX, 0, 1),
      top: mapClamp(cut.top - padY, 0, 1),
      bottom: mapClamp(cut.bottom + padY, 0, 1),
    };
  }

  function doorPreviewSegments(cut, map) {
    const out = [];
    const wallsLayer = mapLayer(map, 'walls');
    const zonesLayer = mapLayer(map, 'zones');
    for (const segment of wallSegmentsOf(map)) {
      const hit = clipSegmentToRect(segment, cut);
      if (!hit) continue;
      const t0 = mapClamp(hit.t0, 0, 1);
      const t1 = mapClamp(hit.t1, 0, 1);
      if (t1 - t0 < 0.0005) continue;
      out.push({
        x1: segment.x1 + (segment.x2 - segment.x1) * t0,
        y1: segment.y1 + (segment.y2 - segment.y1) * t0,
        x2: segment.x1 + (segment.x2 - segment.x1) * t1,
        y2: segment.y1 + (segment.y2 - segment.y1) * t1,
      });
    }
    if (!wallsLayer.visible || wallsLayer.locked) out.length = 0;
    if (!zonesLayer.visible || zonesLayer.locked) return out;
    for (const zone of map.zones || []) {
      const push = (x1, y1, x2, y2) => out.push({ x1, y1, x2, y2 });
      if (cut.top <= zone.y + 0.0001 && cut.bottom >= zone.y - 0.0001) {
        const start = Math.max(cut.left, zone.x);
        const end = Math.min(cut.right, zone.x + zone.w);
        if (end > start) push(start, zone.y, end, zone.y);
      }
      if (cut.top <= zone.y + zone.h + 0.0001 && cut.bottom >= zone.y + zone.h - 0.0001) {
        const start = Math.max(cut.left, zone.x);
        const end = Math.min(cut.right, zone.x + zone.w);
        if (end > start) push(start, zone.y + zone.h, end, zone.y + zone.h);
      }
      if (cut.left <= zone.x + 0.0001 && cut.right >= zone.x - 0.0001) {
        const start = Math.max(cut.top, zone.y);
        const end = Math.min(cut.bottom, zone.y + zone.h);
        if (end > start) push(zone.x, start, zone.x, end);
      }
      if (cut.left <= zone.x + zone.w + 0.0001 && cut.right >= zone.x + zone.w - 0.0001) {
        const start = Math.max(cut.top, zone.y);
        const end = Math.min(cut.bottom, zone.y + zone.h);
        if (end > start) push(zone.x + zone.w, start, zone.x + zone.w, end);
      }
    }
    return out;
  }

  function paintDoorPreview(svg, cut, map) {
    let group = svg.querySelector('.est-map__doorcutpreview');
    if (!group) {
      group = svgNode('g', { class: 'est-map__doorcutpreview', 'aria-hidden': 'true' });
      svg.appendChild(group);
    }
    group.textContent = '';
    for (const segment of doorPreviewSegments(cut, map)) {
      group.appendChild(svgNode('line', {
        x1: segment.x1 * map.width, y1: segment.y1 * map.height,
        x2: segment.x2 * map.width, y2: segment.y2 * map.height,
        class: 'est-map__doorcutline', 'vector-effect': 'non-scaling-stroke',
      }));
    }
    return group;
  }

  function snapElementToGrid(point, map) {
    const mode = state.mapSnapMode || 'cell';
    if (!state.mapSnapEnabled || mode === 'free' || mode === 'wall') return point;
    const step = state.mapGridDensity || 32;
    const width = map.width;
    const height = map.height;
    if (mode === 'cell') {
      const col = Math.floor((point.x * width) / step);
      const row = Math.floor((point.y * height) / step);
      return {
        x: mapClamp((col * step + step / 2) / width, 0, 1),
        y: mapClamp((row * step + step / 2) / height, 0, 1),
      };
    }
    const stepX = step / width;
    const stepY = step / height;
    return {
      x: mapClamp(Math.round(point.x / stepX) * stepX, 0, 1),
      y: mapClamp(Math.round(point.y / stepY) * stepY, 0, 1),
    };
  }

  function snapElementCenter(point, map) {
    if (!state.mapSnapEnabled) return point;
    const tolerance = 8 / mapScreenScale(map);
    const out = { x: point.x, y: point.y };
    if (Math.abs(out.x - 0.5) * map.width <= tolerance) out.x = 0.5;
    if (Math.abs(out.y - 0.5) * map.height <= tolerance) out.y = 0.5;
    return out;
  }

  function snapMapPoint(point, map) {
    if (!state.mapSnapEnabled) return point;
    const snapX = 12 / map.width;
    const snapY = 12 / map.height;
    return {
      x: mapClamp(Math.round(point.x / snapX) * snapX, 0, 1),
      y: mapClamp(Math.round(point.y / snapY) * snapY, 0, 1),
    };
  }

  function cloneMapData(map) {
    try { return JSON.parse(JSON.stringify(map || {})); } catch (_) { return normalizeMapData({}); }
  }

  function ensureMapHistory() {
    if (!Array.isArray(state.mapHistory)) state.mapHistory = [];
    if (state.mapHistoryIndex >= 0 && state.mapHistory[state.mapHistoryIndex]) return;
    state.mapHistory = [{ label: 'Estado inicial', data: cloneMapData(mapData()) }];
    state.mapHistoryIndex = 0;
  }

  function updateMapHistoryButtons() {
    const undo = els.map && els.map.querySelector('.est-map__undo');
    const redo = els.map && els.map.querySelector('.est-map__redo');
    if (undo) undo.disabled = state.mapHistoryIndex <= 0;
    if (redo) redo.disabled = state.mapHistoryIndex < 0 || state.mapHistoryIndex >= state.mapHistory.length - 1;
  }

  function commitMapHistory(label) {
    ensureMapHistory();
    const map = cloneMapData(mapData());
    const current = state.mapHistory[state.mapHistoryIndex];
    if (current && JSON.stringify(current.data) === JSON.stringify(map)) return;
    state.mapHistory = state.mapHistory.slice(0, state.mapHistoryIndex + 1);
    state.mapHistory.push({ label: label || 'Edición del mapa', data: map });
    while (state.mapHistory.length > state.mapHistoryLimit) state.mapHistory.shift();
    state.mapHistoryIndex = state.mapHistory.length - 1;
    state.mapDirty = true;
    updateMapHistoryButtons();
  }

  function restoreMapHistory(index, prefix, actionLabel) {
    const entry = state.mapHistory[index];
    if (!entry) return;
    state.mapHistoryIndex = index;
    state.map = normalizeMapData(cloneMapData(entry.data));
    state.mapSelectedId = null;
    state.mapSelectedZone = null;
    state.mapSelectedIcon = null;
    state.mapSelectedWall = null;
    state.mapMultiSelection = [];
    state.mapDirty = true;
    renderMap();
    toast(`${prefix}: ${actionLabel || entry.label}`, 'info');
  }

  function undoMap() {
    ensureMapHistory();
    if (state.mapHistoryIndex <= 0) return;
    const actionLabel = state.mapHistory[state.mapHistoryIndex].label;
    restoreMapHistory(state.mapHistoryIndex - 1, 'Deshacer', actionLabel);
  }

  function redoMap() {
    ensureMapHistory();
    if (state.mapHistoryIndex >= state.mapHistory.length - 1) return;
    const actionLabel = state.mapHistory[state.mapHistoryIndex + 1].label;
    restoreMapHistory(state.mapHistoryIndex + 1, 'Rehacer', actionLabel);
  }

  function deleteSelectedMapItem() {
    const map = mapData();
    let changed = false;
    let label = 'Borrar seleccionado';
    if (state.mapSelectedZone) {
      map.zones = map.zones.filter((zone) => zone.id !== state.mapSelectedZone);
      state.mapSelectedZone = null;
      changed = true;
      label = 'Borrar zona';
    } else if (state.mapSelectedIcon !== null && state.mapSelectedIcon !== undefined) {
      map.icons.splice(state.mapSelectedIcon, 1);
      state.mapSelectedIcon = null;
      changed = true;
      label = 'Borrar icono';
    } else if (state.mapSelectedWall !== null && state.mapSelectedWall !== undefined) {
      map.walls.splice(state.mapSelectedWall, 1);
      state.mapSelectedWall = null;
      changed = true;
      label = 'Borrar pared';
    } else if (state.mapSelectedId) {
      removeMapStationPosition(state.mapSelectedId);
      changed = true;
      label = 'Quitar PC del mapa';
    }
    if (changed) {
      commitMapHistory(label);
      state.mapDirty = true;
      renderMap();
    }
    return changed;
  }

  function clipSegmentToRect(wall, rect) {
    const dx = wall.x2 - wall.x1;
    const dy = wall.y2 - wall.y1;
    let t0 = 0;
    let t1 = 1;
    const checks = [
      [-dx, wall.x1 - rect.left],
      [dx, rect.right - wall.x1],
      [-dy, wall.y1 - rect.top],
      [dy, rect.bottom - wall.y1],
    ];
    for (const [p, q] of checks) {
      if (Math.abs(p) < 1e-9) {
        if (q < 0) return null;
      } else {
        const r = q / p;
        if (p < 0) t0 = Math.max(t0, r);
        else t1 = Math.min(t1, r);
        if (t0 > t1) return null;
      }
    }
    return { t0, t1 };
  }

  function wallSegmentsAfterDoor(wall, cut) {
    const pieces = [];
    const sourceWalls = wall.type === 'rect'
      ? [
        { type: 'line', x1: wall.x1, y1: wall.y1, x2: wall.x2, y2: wall.y1, width: wall.width },
        { type: 'line', x1: wall.x2, y1: wall.y1, x2: wall.x2, y2: wall.y2, width: wall.width },
        { type: 'line', x1: wall.x2, y1: wall.y2, x2: wall.x1, y2: wall.y2, width: wall.width },
        { type: 'line', x1: wall.x1, y1: wall.y2, x2: wall.x1, y2: wall.y1, width: wall.width },
      ]
      : [{ type: 'line', x1: wall.x1, y1: wall.y1, x2: wall.x2, y2: wall.y2, width: wall.width }];
    let anyHit = false;
    for (const segment of sourceWalls) {
      const hit = clipSegmentToRect(segment, cut);
      if (!hit) { pieces.push(segment); continue; }
      anyHit = true;
      if (hit.t0 > 0) {
        pieces.push({
          type: 'line',
          x1: segment.x1,
          y1: segment.y1,
          x2: segment.x1 + (segment.x2 - segment.x1) * hit.t0,
          y2: segment.y1 + (segment.y2 - segment.y1) * hit.t0,
          width: segment.width,
        });
      }
      if (hit.t1 < 1) {
        pieces.push({
          type: 'line',
          x1: segment.x1 + (segment.x2 - segment.x1) * hit.t1,
          y1: segment.y1 + (segment.y2 - segment.y1) * hit.t1,
          x2: segment.x2,
          y2: segment.y2,
          width: segment.width,
        });
      }
    }
    if (wall.type === 'rect' && !anyHit) return [wall];
    return pieces;
  }

  function openDoorHole(cut) {
    const map = mapData();
    const wallsLayer = mapLayer(map, 'walls');
    let next = map.walls;
    if (wallsLayer.visible && !wallsLayer.locked) {
      next = [];
      for (const wall of map.walls) next.push(...wallSegmentsAfterDoor(wall, cut));
    }
    const wallChanged = next.length !== map.walls.length
      || JSON.stringify(next) !== JSON.stringify(map.walls);
    map.walls = next;
    const zoneChanged = addZoneOpenings(cut);
    state.mapSelectedWall = null;
    state.mapDirty = true;
    if (wallChanged || zoneChanged) {
      commitMapHistory('Abrir puerta');
      renderMap();
    } else {
      renderMap();
    }
  }

  async function saveMapStyle(style) {
    const map = mapData();
    if (map.style === style) return;
    map.style = style;
    writeDemoMapBackup(map);
    try {
      await api.post('/config/bulk', { items: { station_map_json: JSON.stringify(map) } });
      invalidateConfig();
      await loadConfig(true);
      if (state.mapEditing) state.map = map;
      state.mapView = null;
      toast(`Estilo de mapa: ${style === 'schematic' ? 'Esquemático' : 'Imagen de fondo'}.`, 'ok');
    } catch (err) {
      if (ctx.isDemo && ctx.isDemo()) {
        state.config = { ...(state.config || {}), station_map_json: JSON.stringify(map) };
        state.map = map;
        toast('No se pudo guardar en el servidor demo; el cambio quedó respaldado localmente.', 'warn');
      } else {
        toast(errorText(err), 'err');
        return;
      }
    }
    renderMap();
  }

  function createBlankMapBoard() {
    const map = mapData();
    map.style = 'schematic';
    map.width = 1600;
    map.height = 900;
    map.background_url = '';
    state.mapView = null;
    state.mapDirty = true;
    state.mapTool = null;
    renderMap();
    toast('Plano en blanco creado. Ya podés dibujar paredes, zonas e iconos.', 'ok');
  }

  const DEMO_MAP_BACKUP = 'adm.demo.station_map_json';

  function readDemoMapBackup() {
    try {
      const raw = localStorage.getItem(DEMO_MAP_BACKUP);
      return raw ? parseJsonish(raw, null) : null;
    } catch (_) { return null; }
  }

  function writeDemoMapBackup(map) {
    try { localStorage.setItem(DEMO_MAP_BACKUP, JSON.stringify(map)); } catch (_) { /* privado */ }
  }

  function mapData() {
    if (state.map) return state.map;
    const hasConfig = Boolean(state.config && typeof state.config === 'object'
      && Object.keys(state.config).length);
    let raw = parseJsonish(configRaw('station_map_json'), {});
    if (ctx.isDemo && ctx.isDemo()) {
      const backup = readDemoMapBackup();
      if (backup && typeof backup === 'object') raw = backup;
    }
    const normalized = normalizeMapData(raw);
    // No cachear un mapa vacío si la configuración todavía no llegó: era la
    // causa de que el plano saliera "sin imagen" al volver de otra pantalla.
    if (hasConfig || (ctx.isDemo && ctx.isDemo())) {
      state.map = normalized;
    } else {
      void loadConfig(true)
        .then(() => {
          if (disposed || state.view !== 'map') return;
          state.map = null;
          renderMap();
        })
        .catch(() => { /* se reintenta en el próximo render */ });
    }
    return normalized;
  }

  function mapEntryFor(map, stationId) {
    return map.stations.find((entry) => String(entry.station_id) === String(stationId)) || null;
  }

  function mapStationById(map, stationId) {
    return state.stations.find((station) => String(station.id) === String(stationId)) || null;
  }

  function saveMapCamera() {
    try {
      sessionStorage.setItem('adm.estaciones.mapview', JSON.stringify(state.mapView || {}));
    } catch (_) { /* privado */ }
  }

  function applyMapCamera(canvas, label) {
    if (!canvas || !state.mapView) return;
    canvas.style.transform = `translate(${state.mapView.offsetX}px, ${state.mapView.offsetY}px) scale(${state.mapView.scale})`;
    if (label) label.textContent = `${Math.round(state.mapView.scale * 100)}%`;
  }

  function fitMapCamera(viewport, map, canvas, label) {
    if (!viewport || !map) return;
    const vw = viewport.clientWidth || 800;
    const vh = viewport.clientHeight || 480;
    const scale = mapClamp(Math.min((vw - 32) / map.width, (vh - 32) / map.height), 0.18, 2.5);
    state.mapView = {
      scale,
      offsetX: Math.max(16, (vw - map.width * scale) / 2),
      offsetY: Math.max(16, (vh - map.height * scale) / 2),
      mapWidth: map.width,
      mapHeight: map.height,
      viewportWidth: vw,
      viewportHeight: vh,
    };
    state.mapFitted = true;
    saveMapCamera();
    applyMapCamera(canvas, label);
  }

  function mapStatusLabel(status) {
    if (status === 'in_use') return 'Ocupada';
    if (status === 'paused') return 'En pausa';
    if (status === 'maintenance') return 'Mantenimiento';
    if (status === 'locked') return 'Bloqueada';
    if (status === 'offline') return 'Apagada';
    return 'Libre';
  }

  function mapNodeTitle(station, live) {
    const parts = [stationName(station), mapStatusLabel(statusOf(station))];
    if (hasSession(statusOf(station))) parts.push(sessionUser(station) || 'Sin cliente');
    if (live) parts.push(`Tiempo ${duration(liveSeconds(live))}`);
    const rate = num(station.rate_per_hour);
    if (rate !== null) parts.push(`${money(rate)}/h`);
    return parts.join(' · ');
  }

  function updateMapLive() {
    if (!state.mapLiveRefs || !state.mapLiveRefs.size) return;
    const now = Date.now();
    for (const [id, refs] of state.mapLiveRefs.entries()) {
      if (!refs || !refs.timerEl || refs.timerEl.isConnected === false) {
        state.mapLiveRefs.delete(id);
        continue;
      }
      const live = state.live.get(id);
      if (!live) continue;
      const seconds = live.frozen ? live.base : live.base + (now - live.at) / 1000;
      setText(refs.timerEl, duration(seconds));
      if (refs.costEl) {
        const cost = live.rate === null ? num(live.station && live.station.session_total_cost) : (live.rate * seconds) / 3600;
        setText(refs.costEl, cost === null ? '—' : money(cost));
      }
    }
  }

  function addMapStationPosition(stationId, x, y) {
    const map = mapData();
    let entry = mapEntryFor(map, stationId);
    if (!entry) {
      entry = { station_id: String(stationId), x: 0.5, y: 0.5, rotation: 0, scale: 1, zone: '' };
      map.stations.push(entry);
    }
    entry.x = mapClamp(x, 0.02, 0.98);
    entry.y = mapClamp(y, 0.03, 0.97);
    state.mapSelectedId = String(stationId);
    state.mapDirty = true;
    return entry;
  }

  function removeMapStationPosition(stationId) {
    const map = mapData();
    const before = map.stations.length;
    map.stations = map.stations.filter((entry) => String(entry.station_id) !== String(stationId));
    if (map.stations.length !== before) {
      state.mapSelectedId = null;
      state.mapDirty = true;
    }
  }

  function autoDistributeMap() {
    const map = mapData();
    const stations = state.stations.slice();
    if (!stations.length) return;
    const columns = Math.max(1, Math.ceil(Math.sqrt(stations.length)));
    const rows = Math.max(1, Math.ceil(stations.length / columns));
    map.stations = stations.map((station, index) => {
      const column = index % columns;
      const row = Math.floor(index / columns);
      return {
        station_id: String(station.id),
        x: (column + 0.5) / columns,
        y: (row + 0.5) / rows,
        rotation: 0,
        scale: 1,
        zone: '',
      };
    });
    state.mapDirty = true;
    state.mapSelectedId = null;
  }

  function mapZoom(delta, viewport, canvas, label, clientX, clientY) {
    if (!state.mapView) return;
    const rect = viewport.getBoundingClientRect();
    const oldScale = state.mapView.scale;
    const nextScale = mapClamp(oldScale * delta, 0.18, 2.0);
    const px = clientX === undefined ? rect.width / 2 : clientX - rect.left;
    const py = clientY === undefined ? rect.height / 2 : clientY - rect.top;
    state.mapView.offsetX = px - ((px - state.mapView.offsetX) * nextScale) / oldScale;
    state.mapView.offsetY = py - ((py - state.mapView.offsetY) * nextScale) / oldScale;
    state.mapView.scale = nextScale;
    state.mapManualZoomAt = Date.now();
    applyMapCamera(canvas, label);
    saveMapCamera();
  }

  async function readImageAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('No se pudo leer la imagen.'));
      reader.readAsDataURL(file);
    });
  }

  async function uploadMapBackground(file) {
    if (!file) return '';
    if (!/^image\/(png|jpe?g|webp|avif|gif)$/i.test(file.type || '')) {
      throw new Error('Formato no permitido. Usá PNG, JPG, WEBP o AVIF.');
    }
    if (file.size > 8 * 1024 * 1024) throw new Error('La imagen supera el máximo de 8 MB.');
    if (ctx.isDemo && ctx.isDemo()) {
      return readImageAsDataUrl(file);
    }
    const form = new FormData();
    form.append('file', file, file.name);
    const response = await fetch('/api/config/product-image/upload', {
      method: 'POST',
      headers: { 'X-Host-Token': api.token || '', Accept: 'application/json' },
      body: form,
    });
    let data = {};
    try { data = await response.json(); } catch (_) { data = {}; }
    if (!response.ok) throw new Error((data && data.detail) || `No se pudo subir la imagen (HTTP ${response.status}).`);
    return mapBackgroundUrl(data.image_url || data.url || data.image_path || '');
  }

  async function saveStationMap() {
    const map = mapData();
    map.width = mapClamp(mapNumber(map.width, 1600), 480, 6000);
    map.height = mapClamp(mapNumber(map.height, 1000), 320, 4000);
    const payload = JSON.stringify(map);
    writeDemoMapBackup(map);
    let serverOk = true;
    try {
      await api.post('/config/bulk', { items: { station_map_json: payload } });
      invalidateConfig();
    } catch (err) {
      if (ctx.isDemo && ctx.isDemo()) {
        serverOk = false;
        state.config = { ...(state.config || {}), station_map_json: payload };
        toast('No se pudo guardar en el servidor demo; se conservó una copia local del mapa.', 'warn');
      } else {
        throw err;
      }
    }
    state.mapDirty = false;
    state.mapEditing = false;
    state.mapSelectedId = null;
    if (serverOk) {
      await loadConfig(true);
      state.map = null;
    } else {
      state.map = map;
    }
    toast(serverOk ? 'Mapa guardado.' : 'Mapa guardado localmente en este navegador.', serverOk ? 'ok' : 'warn');
    renderBoard();
  }

  function renderMapEditorToolbar(map, viewport, canvas) {
    const schematic = map.style === 'schematic';
    const fileInput = h('input', {
      type: 'file',
      accept: 'image/png,image/jpeg,image/webp,image/avif,image/gif',
      hidden: true,
    });
    const urlInput = h('input', {
      class: 'input est-map__url',
      type: 'text',
      placeholder: 'URL del fondo del plano',
      value: (map.background_url || '').startsWith('data:') ? 'Imagen cargada (data URL)' : (map.background_url || ''),
      'aria-label': 'URL del fondo del plano',
    });
    const widthInput = h('input', {
      class: 'input est-map__size',
      type: 'number', min: '480', max: '6000', step: '10',
      value: String(map.width),
      'aria-label': 'Ancho del plano',
    });
    const heightInput = h('input', {
      class: 'input est-map__size',
      type: 'number', min: '320', max: '4000', step: '10',
      value: String(map.height),
      'aria-label': 'Alto del plano',
    });
    const uploadBtn = h('button', { class: 'btn btn--sm', type: 'button', text: 'Subir imagen del plano' });
    const wallBtn = h('button', {
      class: `btn btn--sm${state.mapTool === 'wall' ? ' btn--primary is-active' : ''}`,
      type: 'button',
      text: 'Dibujar pared',
      title: 'Trazá una línea punteada en el plano (snap 12 px)',
      'aria-pressed': state.mapTool === 'wall' ? 'true' : 'false',
    });
    const wallModeSelect = h('select', { class: 'input est-map__wallmode', 'aria-label': 'Modo de pared' },
      h('option', { value: 'line', text: 'Línea' }),
      h('option', { value: 'rect', text: 'Rectángulo' }),
    );
    wallModeSelect.value = state.mapWallMode === 'rect' ? 'rect' : 'line';
    wallModeSelect.addEventListener('change', () => {
      state.mapWallMode = wallModeSelect.value === 'rect' ? 'rect' : 'line';
    });
    const wallModeField = h('label', { class: 'est-map__field est-map__wallmodefield' }, h('span', { text: 'Pared' }), wallModeSelect);
    const wallDashBtn = h('button', {
      class: `btn btn--sm${state.mapWallDashed ? ' btn--primary is-active' : ''}`,
      type: 'button',
      text: state.mapWallDashed ? 'Línea punteada' : 'Línea completa',
      title: 'Cambia el estilo de la próxima pared y de la pared seleccionada',
      'aria-pressed': state.mapWallDashed ? 'true' : 'false',
    });
    wallDashBtn.dataset.mapWallDash = '1';
    wallDashBtn.addEventListener('click', () => {
      state.mapWallDashed = !state.mapWallDashed;
      const map = mapData();
      if (state.mapSelectedWall !== null && map.walls[state.mapSelectedWall]) {
        map.walls[state.mapSelectedWall].dashed = state.mapWallDashed;
      }
      renderMap();
    });
    const doorBtn = h('button', {
      class: `btn btn--sm${state.mapTool === 'door' ? ' btn--primary is-active' : ''}`,
      type: 'button',
      text: 'Puerta / Borrar sección',
      title: 'Arrastrá un rectángulo sobre una pared para abrir un hueco',
      'aria-pressed': state.mapTool === 'door' ? 'true' : 'false',
    });
    const furnitureBtn = h('button', {
      class: `btn btn--sm est-map__furniturebtn${state.mapTool === 'icon' ? ' btn--primary is-active' : ''}`,
      type: 'button',
      text: 'Muebles ▾',
      title: 'Elegir un mueble para colocar en el plano',
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
    });
    const placingChip = state.mapTool === 'icon'
      ? h('button', {
        class: 'est-map__placing',
        type: 'button',
        text: `Colocando: ${state.mapIconType === 'custom' ? customIconDisplayName(state.mapCustomIconId) : mapFurnitureLabel(state.mapIconType)} ✕`,
        title: 'Cancelar colocación',
      })
      : null;
    if (placingChip) {
      placingChip.addEventListener('click', () => {
        state.mapTool = null;
        renderMap();
      });
    }

    function customIconFileError(file) {
      if (!file) return 'Elegí un archivo de imagen.';
      if (file.size > CUSTOM_ICON_MAX_BYTES) return 'El ícono supera el máximo de 2 MB.';
      const name = String(file.name || '');
      const ext = (name.split('.').pop() || '').toLowerCase();
      const mime = String(file.type || '').toLowerCase();
      const allowedExt = ['png', 'jpg', 'jpeg', 'webp', 'svg'];
      const allowedMime = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
      if (!allowedExt.includes(ext) || (mime && !allowedMime.includes(mime))) {
        return 'Formato no permitido. Usá PNG, JPG, WEBP o SVG.';
      }
      if (!file.size) return 'El archivo está vacío.';
      return '';
    }

    async function uploadCustomIconFile(file) {
      const problem = customIconFileError(file);
      if (problem) throw new Error(problem);
      let url = '';
      const baseName = String(file.name || 'Ícono').replace(/\.[^.]+$/, '').trim().slice(0, 60) || 'Ícono propio';
      let serverName = baseName;
      if (ctx.isDemo && ctx.isDemo()) {
        url = await readImageAsDataUrl(file);
      } else {
        const postIcon = async (endpoint, includeKind) => {
          const form = new FormData();
          form.append('file', file, file.name);
          form.append('name', baseName);
          if (includeKind) form.append('kind', 'icon');
          const response = await fetch(endpoint, {
            method: 'POST',
            headers: { 'X-Host-Token': api.token || '', Accept: 'application/json' },
            body: form,
          });
          let data = {};
          try { data = await response.json(); } catch (_) { data = {}; }
          return { response, data };
        };
        let attempt = await postIcon('/api/config/icons/upload', false);
        if (attempt.response.status === 404 || attempt.response.status === 405) {
          attempt = await postIcon('/api/config/media/upload', true);
        }
        const { response, data } = attempt;
        if (response.status === 404 || response.status === 405) {
          throw new Error('El servidor no tiene /api/config/icons/upload ni /api/config/media/upload. Podés agregar el ícono con una URL manual.');
        }
        if (!response.ok) throw new Error((data && data.detail) || `No se pudo subir el ícono (HTTP ${response.status}).`);
        url = mapBackgroundUrl(data.icon_url || data.url || data.path || data.file_url || '');
        if (!url) throw new Error('El servidor no devolvió la URL del ícono.');
        serverName = str(data.name).trim() || baseName;
      }
      const displayName = (serverName.replace(/\.[^.]+$/, '').trim() || baseName).slice(0, 60);
      const custom = { id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, name: displayName, url, server_name: serverName };
      const next = customIconList().concat(custom);
      await persistCustomIcons(next);
      return custom;
    }

    async function addCustomIconUrl(rawUrl) {
      const url = mapBackgroundUrl(String(rawUrl || '').trim());
      if (!/^(data:image\/|https?:\/\/|\/)/i.test(url)) {
        throw new Error('La URL debe ser de imagen (http/https) o una ruta del servidor.');
      }
      const base = (() => {
        try { return decodeURIComponent(new URL(url, location.href).pathname.split('/').pop() || ''); } catch (_) { return ''; }
      })();
      const name = (base.replace(/\.[^.]+$/, '').trim() || 'Ícono propio').slice(0, 60);
      const custom = { id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, name, url, server_name: name };
      await persistCustomIcons(customIconList().concat(custom));
      return custom;
    }

    async function deleteCustomIcon(custom, ev, repaint) {
      if (ev) { ev.preventDefault(); ev.stopPropagation(); }
      const next = customIconList().filter((item) => item.id !== custom.id);
      await persistCustomIcons(next);
      if (state.mapCustomIconId === custom.id) {
        state.mapCustomIconId = null;
        if (state.mapIconType === 'custom') state.mapIconType = 'bath';
      }
      try {
        if (!(ctx.isDemo && ctx.isDemo())) await api.del(`/config/icons/${encodeURIComponent(custom.server_name || custom.name)}`);
      } catch (err) {
        toast(`El ícono se quitó de la lista, pero el servidor no confirmó el borrado: ${errorText(err)}`, 'warn');
      }
      toast(`Ícono "${custom.name}" eliminado de Mis íconos.`, 'ok');
      if (typeof repaint === 'function') repaint();
    }

    function chooseCustomIcon(custom) {
      if (!custom) return;
      if (map.style !== 'schematic') {
        map.style = 'schematic';
        mapChanged();
      }
      state.mapTool = 'icon';
      state.mapIconType = 'custom';
      state.mapCustomIconId = custom.id;
      closeFurnitureMenu();
      renderMap();
    }

    function openFurnitureMenu(anchor) {
      if (state.mapFurnitureMenu) {
        closeFurnitureMenu();
        furnitureBtn.setAttribute('aria-expanded', 'false');
        return;
      }
      const menu = h('div', { class: 'est-map__furniture', role: 'menu', 'aria-label': 'Muebles del plano' });
      const search = h('input', {
        class: 'input est-map__furnituresearch',
        type: 'search',
        placeholder: 'Buscar mueble…',
        autocomplete: 'off',
        'aria-label': 'Buscar mueble',
      });
      const list = h('div', { class: 'est-map__furniturelist' });
      const uploadBtn = h('button', {
        class: 'btn btn--sm est-map__customupload', type: 'button', text: 'Subir ícono',
        title: 'PNG, JPG, WEBP o SVG de hasta 2 MB',
      });
      const fileInput = h('input', {
        class: 'est-map__fileinput', type: 'file',
        accept: 'image/png,image/jpeg,image/webp,image/svg+xml,.png,.jpg,.jpeg,.webp,.svg',
        'aria-label': 'Subir ícono propio',
      });
      fileInput.style.display = 'none';
      const urlBtn = h('button', { class: 'btn btn--sm est-map__customurlbtn', type: 'button', text: 'Desde URL' });
      const urlInput = h('input', {
        class: 'input est-map__customurlinput', type: 'url', placeholder: 'https://… o /ruta/icono.png',
        'aria-label': 'URL del ícono',
      });
      const urlAdd = h('button', { class: 'btn btn--sm btn--primary', type: 'button', text: 'Agregar' });
      const urlCancel = h('button', { class: 'btn btn--sm', type: 'button', text: 'Cancelar' });
      const urlRow = h('div', { class: 'est-map__customurlrow', hidden: true }, [
        h('div', { class: 'est-map__customurlhint', text: 'Si el servidor todavía no permite subir archivos, pegá la URL pública del ícono.' }),
        urlInput,
        h('div', { class: 'est-map__customurlactions' }, [urlAdd, urlCancel]),
      ]);
      const customRows = h('div', { class: 'est-map__customlist' });
      const customSection = h('div', { class: 'est-map__customsection' }, [
        h('div', { class: 'est-map__customhead' }, [
          h('strong', { class: 'est-map__customtitle', text: 'Mis íconos' }),
          uploadBtn,
        ]),
        fileInput,
        urlBtn,
        urlRow,
        customRows,
      ]);
      const paint = () => {
        const term = search.value.trim().toLowerCase();
        list.textContent = '';
        for (const [type, label] of MAP_FURNITURE) {
          if (term && !label.toLowerCase().includes(term)) continue;
          const item = h('button', {
            class: 'est-map__furnitureitem', type: 'button', role: 'menuitem',
          });
          item.appendChild(mapIconSvg(type, 26));
          item.appendChild(h('span', { text: label }));
          item.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (map.style !== 'schematic') {
              map.style = 'schematic';
              mapChanged();
            }
            state.mapTool = 'icon';
            state.mapIconType = type;
            state.mapCustomIconId = null;
            closeFurnitureMenu();
            renderMap();
          });
          list.appendChild(item);
        }
        if (!list.children.length) list.appendChild(h('span', { class: 'est-map__furnitureempty', text: 'Sin muebles' }));
        customRows.textContent = '';
        const customs = customIconList().filter((custom) => !term || custom.name.toLowerCase().includes(term));
        for (const custom of customs) {
          const pick = h('button', {
            class: 'est-map__furnitureitem est-map__custompick', type: 'button', role: 'menuitem',
            title: `Colocar ${custom.name}`,
          }, [
            mapIconElement('custom', 26, { type: 'custom', icon_id: custom.id, icon_url: custom.url, name: custom.name }),
            h('span', { class: 'est-map__customname', text: custom.name }),
          ]);
          pick.addEventListener('click', (ev) => {
            ev.stopPropagation();
            chooseCustomIcon(custom);
          });
          const remove = h('button', {
            class: 'est-map__customdelete', type: 'button', text: '×',
            title: `Eliminar ${custom.name}`,
          });
          remove.addEventListener('click', (ev) => deleteCustomIcon(custom, ev, paint));
          customRows.appendChild(h('div', { class: 'est-map__customrow' }, [pick, remove]));
        }
        if (!customs.length) {
          customRows.appendChild(h('span', { class: 'est-map__furnitureempty', text: term ? 'Sin íconos propios que coincidan' : 'Todavía no subiste íconos propios' }));
        }
      };
      uploadBtn.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        fileInput.value = '';
        if (!file) return;
        uploadBtn.disabled = true;
        uploadBtn.textContent = 'Subiendo…';
        try {
          const custom = await uploadCustomIconFile(file);
          toast(`Ícono "${custom.name}" agregado a Mis íconos.`, 'ok');
          paint();
        } catch (err) {
          toast(errorText(err), 'err');
          urlRow.hidden = false;
          urlInput.focus();
        } finally {
          uploadBtn.disabled = false;
          uploadBtn.textContent = 'Subir ícono';
        }
      });
      urlBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        urlRow.hidden = !urlRow.hidden;
        if (!urlRow.hidden) urlInput.focus();
      });
      urlCancel.addEventListener('click', () => { urlRow.hidden = true; });
      urlAdd.addEventListener('click', async () => {
        const raw = urlInput.value.trim();
        if (!raw) { toast('Pegá la URL del ícono o elegí un archivo.', 'warn'); return; }
        urlAdd.disabled = true;
        try {
          const custom = await addCustomIconUrl(raw);
          toast(`Ícono "${custom.name}" agregado desde URL.`, 'ok');
          urlInput.value = '';
          urlRow.hidden = true;
          paint();
        } catch (err) {
          toast(errorText(err), 'err');
        } finally {
          urlAdd.disabled = false;
        }
      });
      search.addEventListener('input', paint);
      menu.append(search, list, customSection);
      document.body.appendChild(menu);
      paint();
      const rect = anchor.getBoundingClientRect();
      const width = menu.offsetWidth || 240;
      let left = Math.min(rect.left, window.innerWidth - width - 8);
      left = Math.max(8, left);
      let top = rect.bottom + 6;
      if (top + menu.offsetHeight > window.innerHeight - 8) top = Math.max(8, rect.top - menu.offsetHeight - 6);
      menu.style.left = `${Math.round(left)}px`;
      menu.style.top = `${Math.round(top)}px`;
      state.mapFurnitureMenu = menu;
      furnitureBtn.setAttribute('aria-expanded', 'true');
      paint();
      setTimeout(() => { try { search.focus(); } catch (_) { /* sin foco */ } }, 30);
    }

    furnitureBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openFurnitureMenu(furnitureBtn);
    });
    const autoBtn = h('button', { class: 'btn btn--sm', type: 'button', text: 'Auto-distribuir' });
    const undoBtn = h('button', { class: 'btn btn--sm est-map__undo', type: 'button', text: '↶ Deshacer', title: 'Deshacer (Ctrl+Z)', disabled: state.mapHistoryIndex <= 0 });
    const redoBtn = h('button', { class: 'btn btn--sm est-map__redo', type: 'button', text: '↷ Rehacer', title: 'Rehacer (Ctrl+Y / Ctrl+Shift+Z)', disabled: state.mapHistoryIndex < 0 || state.mapHistoryIndex >= (state.mapHistory || []).length - 1 });
    const zoneBtn = h('button', { class: 'btn btn--sm', type: 'button', text: 'Agregar zona' });
    const deleteBtn = h('button', { class: 'btn btn--sm btn--danger', type: 'button', text: 'Borrar seleccionado' });
    const rotateLeft = h('button', { class: 'btn btn--sm', type: 'button', text: '↺ 15°' });
    const rotateRight = h('button', { class: 'btn btn--sm', type: 'button', text: '↻ 15°' });
    const scaleDown = h('button', { class: 'btn btn--sm', type: 'button', text: 'Escala −' });
    const scaleUp = h('button', { class: 'btn btn--sm', type: 'button', text: 'Escala +' });
    const saveBtn = h('button', { class: 'btn btn--sm btn--primary est-map__save', type: 'button', text: 'Guardar mapa' });
    const cancelBtn = h('button', { class: 'btn btn--sm', type: 'button', text: 'Cancelar' });

    function mapChanged() {
      state.mapDirty = true;
      saveBtn.textContent = 'Guardar mapa *';
    }

    function refreshBackground() {
      if (urlInput.value.startsWith('Imagen cargada')) return;
      map.background_url = urlInput.value.trim();
      mapChanged();
      const bg = viewport.querySelector('.est-map__bg');
      if (bg) {
        const url = mapBackgroundUrl(map.background_url);
        bg.style.backgroundImage = url ? `url("${url.replace(/"/g, '%22')}")` : '';
        bg.classList.toggle('is-empty', !url);
      }
    }

    uploadBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0] ? fileInput.files[0] : null;
      fileInput.value = '';
      if (!file) return;
      try {
        uploadBtn.disabled = true;
        uploadBtn.textContent = 'Subiendo…';
        const url = await uploadMapBackground(file);
        if (!url) throw new Error('No se obtuvo la URL de la imagen.');
        map.background_url = url;
        urlInput.value = url.startsWith('data:') ? 'Imagen cargada (data URL)' : url;
        mapChanged();
        renderMap();
      } catch (err) {
        toast(errorText(err), 'err');
      } finally {
        uploadBtn.disabled = false;
        uploadBtn.textContent = 'Subir imagen del plano';
      }
    });
    urlInput.addEventListener('focus', () => {
      if (urlInput.value.startsWith('Imagen cargada')) urlInput.value = map.background_url || '';
    });
    urlInput.addEventListener('change', () => { refreshBackground(); renderMap(); });
    widthInput.addEventListener('change', () => { map.width = mapClamp(mapNumber(widthInput.value, 1600), 480, 6000); mapChanged(); state.mapView = null; renderMap(); });
    heightInput.addEventListener('change', () => { map.height = mapClamp(mapNumber(heightInput.value, 1000), 320, 4000); mapChanged(); state.mapView = null; renderMap(); });
    wallBtn.addEventListener('click', () => {
      if (map.style !== 'schematic') {
        map.style = 'schematic';
        mapChanged();
      }
      state.mapTool = state.mapTool === 'wall' ? null : 'wall';
      renderMap();
    });
    doorBtn.addEventListener('click', () => {
      if (map.style !== 'schematic') {
        map.style = 'schematic';
        mapChanged();
      }
      state.mapTool = state.mapTool === 'door' ? null : 'door';
      renderMap();
    });
    autoBtn.addEventListener('click', () => { autoDistributeMap(); commitMapHistory('Auto-distribuir'); renderMap(); });
    undoBtn.addEventListener('click', () => undoMap());
    redoBtn.addEventListener('click', () => redoMap());
    zoneBtn.addEventListener('click', () => {
      state.mapTool = state.mapTool === 'zone' ? null : 'zone';
      renderMap();
    });
    deleteBtn.addEventListener('click', () => { deleteSelectedMapItem(); });
    function editSelectedStation(change) {
      const entry = state.mapSelectedId ? mapEntryFor(map, state.mapSelectedId) : null;
      if (!entry) return;
      change(entry);
      mapChanged();
      commitMapHistory('Editar PC');
      renderMap();
    }
    rotateLeft.addEventListener('click', () => editSelectedStation((entry) => { entry.rotation = mapClamp((entry.rotation || 0) - 15, -180, 180); }));
    rotateRight.addEventListener('click', () => editSelectedStation((entry) => { entry.rotation = mapClamp((entry.rotation || 0) + 15, -180, 180); }));
    scaleDown.addEventListener('click', () => editSelectedStation((entry) => { entry.scale = mapClamp((entry.scale || 1) - 0.1, 0.5, 2.5); }));
    scaleUp.addEventListener('click', () => editSelectedStation((entry) => { entry.scale = mapClamp((entry.scale || 1) + 0.1, 0.5, 2.5); }));
    saveBtn.addEventListener('click', async () => {
      try {
        saveBtn.disabled = true;
        await saveStationMap();
      } catch (err) {
        toast(errorText(err), 'err');
      } finally {
        if (saveBtn.isConnected) saveBtn.disabled = false;
      }
    });
    cancelBtn.addEventListener('click', () => {
      state.mapEditing = false;
      state.mapSelectedId = null;
      state.mapSelectedZone = null;
      state.mapSelectedIcon = null;
      state.mapSelectedWall = null;
      state.mapTool = null;
      state.mapDirty = false;
      state.map = null;
      renderMap();
    });

    return h('div', { class: 'est-map__editor' },
      h('div', { class: 'est-map__editrow' },
        uploadBtn, fileInput, urlInput,
        h('label', { class: 'est-map__field' }, h('span', { text: 'Ancho' }), widthInput),
        h('label', { class: 'est-map__field' }, h('span', { text: 'Alto' }), heightInput),
      ),
      h('div', { class: 'est-map__editrow' },
        wallModeField, wallDashBtn, wallBtn, doorBtn, furnitureBtn, placingChip, zoneBtn, deleteBtn, autoBtn, undoBtn, redoBtn,
        rotateLeft, rotateRight, scaleDown, scaleUp,
        h('span', { class: 'spacer' }), cancelBtn, saveBtn,
      ),
    );
  }

  function mapLayerEntries(map, layerId) {
    if (layerId === 'zones') {
      return map.zones.map((zone) => ({ key: zone.id, label: `Zona ${zone.label}`, selected: state.mapSelectedZone === zone.id }));
    }
    if (layerId === 'walls') {
      return map.walls.map((wall, index) => ({
        key: index,
        label: `Pared ${index + 1}${wall.type === 'rect' ? ' (rect.)' : ''}`,
        selected: state.mapSelectedWall === index,
      }));
    }
    if (layerId === 'icons') {
      const counts = new Map();
      return map.icons.map((icon, index) => {
        const occurrence = (counts.get(icon.type) || 0) + 1;
        counts.set(icon.type, occurrence);
        return {
          key: index,
          label: `${mapFurnitureLabel(icon.type)} #${occurrence}`,
          selected: state.mapSelectedIcon === index,
        };
      });
    }
    return map.stations.map((entry) => {
      const station = mapStationById(map, entry.station_id);
      return {
        key: String(entry.station_id),
        label: station ? stationName(station) : `PC-${entry.station_id}`,
        selected: state.mapSelectedId === String(entry.station_id)
          || state.selectedIds.has(String(entry.station_id)),
      };
    });
  }

  function mapSelectedDescriptor(map) {
    if (state.mapSelectedZone) {
      const zone = map.zones.find((item) => item.id === state.mapSelectedZone);
      if (zone) return { label: `Zona ${zone.label}`, layer: 'Zonas' };
    }
    if (state.mapSelectedWall !== null && state.mapSelectedWall !== undefined && map.walls[state.mapSelectedWall]) {
      return { label: `Pared ${state.mapSelectedWall + 1}`, layer: 'Paredes' };
    }
    if (state.mapSelectedIcon !== null && state.mapSelectedIcon !== undefined && map.icons[state.mapSelectedIcon]) {
      const icon = map.icons[state.mapSelectedIcon];
      const occurrence = map.icons.slice(0, state.mapSelectedIcon + 1).filter((item) => item.type === icon.type).length;
      return { label: `${mapFurnitureLabel(icon.type)} #${occurrence}`, layer: 'Muebles' };
    }
    if (state.mapSelectedId) {
      const station = mapStationById(map, state.mapSelectedId);
      if (station) return { label: stationName(station), layer: 'PCs' };
    }
    const normalSelected = state.selectedIds.size === 1
      ? [...state.selectedIds][0]
      : state.selectedId;
    if (normalSelected) {
      const station = mapStationById(map, normalSelected);
      if (station) return { label: stationName(station), layer: 'PCs' };
    }
    return null;
  }

  function selectMapLayerElement(map, layerId, key) {
    const layer = mapLayer(map, layerId);
    if (!layer.visible || layer.locked) return;
    clearMapSelection();
    state.mapActiveLayer = layerId;
    if (layerId === 'zones' && map.zones.some((zone) => zone.id === key)) state.mapSelectedZone = key;
    if (layerId === 'walls' && map.walls[Number(key)]) state.mapSelectedWall = Number(key);
    if (layerId === 'icons' && map.icons[Number(key)]) state.mapSelectedIcon = Number(key);
    if (layerId === 'stations') {
      state.mapSelectedId = String(key);
      state.selectedId = String(key);
      state.selectedIds.add(String(key));
    }
    renderMap();
  }

  function selectedMapElementInfo(map) {
    const selectedIconEl = document.querySelector('.est-map__iconitem.is-selected');
    const selectedZoneEl = document.querySelector('.est-map__zone.is-selected');
    const selectedWallEl = document.querySelector('.est-map__wall.is-selected');
    const selectedNodeEl = document.querySelector('.est-map-node.is-selected');
    if (state.mapSelectedZone) {
      const zone = map.zones.find((item) => item.id === state.mapSelectedZone);
      if (zone && selectedZoneEl && mapLayer(map, 'zones').visible && !mapLayer(map, 'zones').locked) {
        return { kind: 'zone', item: zone, el: selectedZoneEl };
      }
      return null;
    }
    if (state.mapSelectedWall !== null && state.mapSelectedWall !== undefined) {
      const wall = map.walls[state.mapSelectedWall];
      if (wall && selectedWallEl && mapLayer(map, 'walls').visible && !mapLayer(map, 'walls').locked) {
        return { kind: 'wall', item: wall, el: selectedWallEl, index: state.mapSelectedWall };
      }
      return null;
    }
    if (state.mapSelectedIcon !== null && state.mapSelectedIcon !== undefined) {
      const icon = map.icons[state.mapSelectedIcon];
      if (icon && selectedIconEl && mapLayer(map, 'icons').visible && !mapLayer(map, 'icons').locked) {
        return { kind: 'icon', item: icon, el: selectedIconEl, index: state.mapSelectedIcon };
      }
      return null;
    }
    if (state.mapSelectedId) {
      const entry = map.stations.find((item) => String(item.station_id) === String(state.mapSelectedId));
      if (entry && selectedNodeEl && mapLayer(map, 'stations').visible && !mapLayer(map, 'stations').locked) {
        return { kind: 'station', item: entry, el: selectedNodeEl, id: String(entry.station_id) };
      }
    }
    return null;
  }

  function mapMultiKey(kind, item, index) {
    if (kind === 'station') return `station:${String(item.station_id)}`;
    if (kind === 'zone') return `zone:${String(item.id)}`;
    if (kind === 'icon') return `icon:${index}`;
    if (kind === 'wall') return `wall:${index}`;
    return '';
  }

  function mapMultiResolve(map) {
    const out = [];
    for (const key of state.mapMultiSelection || []) {
      const [kind, raw] = String(key).split(':');
      if (kind === 'station') {
        const index = map.stations.findIndex((item) => String(item.station_id) === raw);
        if (index >= 0) out.push({ kind, item: map.stations[index], index, key });
      } else if (kind === 'zone') {
        const index = map.zones.findIndex((item) => String(item.id) === raw);
        if (index >= 0) out.push({ kind, item: map.zones[index], index, key });
      } else if (kind === 'icon') {
        const index = Number(raw);
        if (map.icons[index]) out.push({ kind, item: map.icons[index], index, key });
      } else if (kind === 'wall') {
        const index = Number(raw);
        if (map.walls[index]) out.push({ kind, item: map.walls[index], index, key });
      }
    }
    return out;
  }

  function mapMultiHas(kind, item, index) {
    const key = mapMultiKey(kind, item, index);
    return Boolean(key && (state.mapMultiSelection || []).includes(key));
  }

  function clearMapMultiSelection() {
    state.mapMultiSelection = [];
  }

  function toggleMapMultiSelection(map, kind, item, index) {
    const key = mapMultiKey(kind, item, index);
    if (!key) return;
    if (!Array.isArray(state.mapMultiSelection)) state.mapMultiSelection = [];
    const current = state.mapMultiSelection.indexOf(key);
    if (current >= 0) state.mapMultiSelection.splice(current, 1);
    else state.mapMultiSelection.push(key);
    state.mapSelectedZone = null;
    state.mapSelectedIcon = null;
    state.mapSelectedWall = null;
    state.mapSelectedId = null;
    if (state.mapMultiSelection.length === 0) clearMapSelection();
  }

  function mapEntryBounds(kind, item) {
    if (kind === 'zone') return { left: item.x, top: item.y, right: item.x + item.w, bottom: item.y + item.h };
    if (kind === 'wall') {
      return {
        left: Math.min(item.x1, item.x2), right: Math.max(item.x1, item.x2),
        top: Math.min(item.y1, item.y2), bottom: Math.max(item.y1, item.y2),
      };
    }
    const map = mapData();
    const size = (item.size || 38) / 1;
    const w = size / map.width;
    const h = size / map.height;
    return { left: item.x - w / 2, top: item.y - h / 2, right: item.x + w / 2, bottom: item.y + h / 2 };
  }

  function shiftMapEntry(kind, item, dx, dy) {
    if (kind === 'zone' || kind === 'station' || kind === 'icon') { item.x += dx; item.y += dy; }
    else if (kind === 'wall') { item.x1 += dx; item.x2 += dx; item.y1 += dy; item.y2 += dy; }
  }

  function alignMapEntries(entries, mode) {
    if (entries.length < 2) return;
    const items = entries.map((entry) => ({ entry, bounds: mapEntryBounds(entry.kind, entry.item) }));
    let target = 0;
    if (mode === 'left') target = Math.min(...items.map((x) => x.bounds.left));
    if (mode === 'right') target = Math.max(...items.map((x) => x.bounds.right));
    if (mode === 'center') target = items.reduce((sum, x) => sum + (x.bounds.left + x.bounds.right) / 2, 0) / items.length;
    if (mode === 'top') target = Math.min(...items.map((x) => x.bounds.top));
    if (mode === 'bottom') target = Math.max(...items.map((x) => x.bounds.bottom));
    if (mode === 'middle') target = items.reduce((sum, x) => sum + (x.bounds.top + x.bounds.bottom) / 2, 0) / items.length;
    for (const entry of items) {
      const b = entry.bounds;
      if (mode === 'left') shiftMapEntry(entry.entry.kind, entry.entry.item, target - b.left, 0);
      if (mode === 'right') shiftMapEntry(entry.entry.kind, entry.entry.item, target - b.right, 0);
      if (mode === 'center') shiftMapEntry(entry.entry.kind, entry.entry.item, target - (b.left + b.right) / 2, 0);
      if (mode === 'top') shiftMapEntry(entry.entry.kind, entry.entry.item, 0, target - b.top);
      if (mode === 'bottom') shiftMapEntry(entry.entry.kind, entry.entry.item, 0, target - b.bottom);
      if (mode === 'middle') shiftMapEntry(entry.entry.kind, entry.entry.item, 0, target - (b.top + b.bottom) / 2);
    }
  }

  function distributeMapEntries(entries, axis) {
    if (entries.length < 3) return;
    const sorted = entries.map((entry) => {
      const b = mapEntryBounds(entry.kind, entry.item);
      return { entry, center: axis === 'h' ? (b.left + b.right) / 2 : (b.top + b.bottom) / 2 };
    }).sort((a, b) => a.center - b.center);
    const first = sorted[0].center;
    const last = sorted[sorted.length - 1].center;
    for (let i = 1; i < sorted.length - 1; i += 1) {
      const target = first + ((last - first) * i) / (sorted.length - 1);
      const delta = target - sorted[i].center;
      if (axis === 'h') shiftMapEntry(sorted[i].entry.kind, sorted[i].entry.item, delta, 0);
      else shiftMapEntry(sorted[i].entry.kind, sorted[i].entry.item, 0, delta);
    }
  }

  function snapMapEntriesToGrid(entries) {
    const map = mapData();
    const size = state.mapGridDensity || 32;
    for (const entry of entries) {
      const b = mapEntryBounds(entry.kind, entry.item);
      const cx = (b.left + b.right) / 2;
      const cy = (b.top + b.bottom) / 2;
      const tx = (Math.floor((cx * map.width) / size) * size + size / 2) / map.width;
      const ty = (Math.floor((cy * map.height) / size) * size + size / 2) / map.height;
      shiftMapEntry(entry.kind, entry.item, tx - cx, ty - cy);
    }
  }

  function centerMapEntries(entries, axis) {
    for (const entry of entries) {
      const b = mapEntryBounds(entry.kind, entry.item);
      if (axis === 'h') shiftMapEntry(entry.kind, entry.item, 0.5 - (b.left + b.right) / 2, 0);
      else shiftMapEntry(entry.kind, entry.item, 0, 0.5 - (b.top + b.bottom) / 2);
    }
  }

  function drawAlignmentGuides(map, lines) {
    const canvas = document.querySelector('.est-map__canvas');
    if (!canvas || !lines || !lines.length) return;
    for (const line of lines) {
      const guide = h('span', { class: `est-map__alignguide est-map__alignguide--${line.axis}`, 'aria-hidden': 'true' });
      if (line.axis === 'v') {
        guide.style.left = `${line.at * map.width}px`;
        guide.style.top = '0';
        guide.style.height = `${map.height}px`;
      } else {
        guide.style.top = `${line.at * map.height}px`;
        guide.style.left = '0';
        guide.style.width = `${map.width}px`;
      }
      canvas.appendChild(guide);
    }
    setTimeout(() => { document.querySelectorAll('.est-map__alignguide').forEach((el) => el.remove()); }, 1400);
  }

  function startSelectedMapDrag(ev, map, canvas, viewport) {
    if (ev.button !== 0 || ev.altKey) return false;
    if (ev.target.closest('.est-map__iconcontrols, .est-map__iconrotate, .est-map__zonehandle, .est-map__zonedel, .est-map__wallhandle, .est-map__layers')) return false;
    const info = selectedMapElementInfo(map);
    if (!info) return false;
    const rect = info.el.getBoundingClientRect();
    const pad = info.kind === 'wall' && info.item.type !== 'rect' ? 10 : 4;
    if (ev.clientX < rect.left - pad || ev.clientX > rect.right + pad
      || ev.clientY < rect.top - pad || ev.clientY > rect.bottom + pad) return false;
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
    ev.__mapSelectedDrag = true;
    try { viewport.setPointerCapture(ev.pointerId); } catch (_) { /* noop */ }
    const downAt = { clientX: ev.clientX, clientY: ev.clientY };
    const start = mapPoint(ev, canvas);
    const item = info.item;
    const origin = JSON.parse(JSON.stringify(item));
    let moved = false;
    const move = (moveEv) => {
      if (!moved && pointerDistance(downAt, moveEv) < 4) return;
      const point = mapPoint(moveEv, canvas);
      const dx = point.x - start.x;
      const dy = point.y - start.y;
      if (info.kind === 'icon' || info.kind === 'station') {
        const gridPoint = snapElementCenter(snapElementToGrid({
          x: mapClamp(origin.x + dx, info.kind === 'station' ? 0.02 : 0.01, info.kind === 'station' ? 0.98 : 0.99),
          y: mapClamp(origin.y + dy, info.kind === 'station' ? 0.03 : 0.01, info.kind === 'station' ? 0.97 : 0.99),
        }, map), map);
        let x = gridPoint.x;
        let y = gridPoint.y;
        const snap = state.mapSnapMode === 'wall' ? nearestWallSnap({ x, y }, map) : null;
        if (snap) { x = snap.x; y = snap.y; }
        item.x = x;
        item.y = y;
        state.mapCellPoint = { x, y };
        info.el.style.left = `${x * 100}%`;
        info.el.style.top = `${y * 100}%`;
        const controls = document.querySelector('.est-map__iconcontrols');
        if (controls) { controls.style.left = `${x * 100}%`; controls.style.top = `${y * 100}%`; }
        paintSnapGuide(snap, map);
      } else if (info.kind === 'zone') {
        item.x = mapClamp(origin.x + dx, 0, 1 - item.w);
        item.y = mapClamp(origin.y + dy, 0, 1 - item.h);
        state.mapCellPoint = { x: item.x, y: item.y };
        info.el.style.left = `${item.x * 100}%`;
        info.el.style.top = `${item.y * 100}%`;
      } else if (info.kind === 'wall') {
        if (info.item.type === 'rect') {
          const minX = Math.min(origin.x1, origin.x2);
          const maxX = Math.max(origin.x1, origin.x2);
          const minY = Math.min(origin.y1, origin.y2);
          const maxY = Math.max(origin.y1, origin.y2);
          const ddx = mapClamp(dx, -minX, 1 - maxX);
          const ddy = mapClamp(dy, -minY, 1 - maxY);
          item.x1 = origin.x1 + ddx;
          item.y1 = origin.y1 + ddy;
          item.x2 = origin.x2 + ddx;
          item.y2 = origin.y2 + ddy;
          info.el.setAttribute('x', String(Math.min(item.x1, item.x2) * map.width));
          info.el.setAttribute('y', String(Math.min(item.y1, item.y2) * map.height));
          info.el.setAttribute('width', String(Math.abs(item.x2 - item.x1) * map.width));
          info.el.setAttribute('height', String(Math.abs(item.y2 - item.y1) * map.height));
        } else {
          const ddx = mapClamp(dx, -Math.min(origin.x1, origin.x2), 1 - Math.max(origin.x1, origin.x2));
          const ddy = mapClamp(dy, -Math.min(origin.y1, origin.y2), 1 - Math.max(origin.y1, origin.y2));
          item.x1 = origin.x1 + ddx;
          item.y1 = origin.y1 + ddy;
          item.x2 = origin.x2 + ddx;
          item.y2 = origin.y2 + ddy;
          info.el.setAttribute('x1', String(item.x1 * map.width));
          info.el.setAttribute('y1', String(item.y1 * map.height));
          info.el.setAttribute('x2', String(item.x2 * map.width));
          info.el.setAttribute('y2', String(item.y2 * map.height));
        }
        layoutHandles(info.el);
        state.mapCellPoint = { x: (item.x1 + item.x2) / 2, y: (item.y1 + item.y2) / 2 };
      }
      if (info.kind === 'zone' || info.kind === 'icon' || info.kind === 'station') layoutHandles(info.el);
      state.mapDirty = true;
      moved = true;
    };
    const up = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      try { viewport.releasePointerCapture(ev.pointerId); } catch (_) { /* noop */ }
      state.mapCellPoint = null;
      clearSnapGuide();
      if (moved) commitMapHistory(info.kind === 'zone' ? 'Mover zona'
        : info.kind === 'wall' ? 'Mover pared'
          : info.kind === 'icon' ? 'Mover icono' : 'Mover PC');
      renderMap();
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    return true;
  }

  function nudgeSelectedMapElement(dx, dy, big, map) {
    const info = selectedMapElementInfo(map);
    if (!info) return false;
    const item = info.item;
    if (info.kind === 'icon' || info.kind === 'station') {
      item.x = mapClamp(item.x + dx, 0.005, 0.995);
      item.y = mapClamp(item.y + dy, 0.005, 0.995);
    } else if (info.kind === 'zone') {
      item.x = mapClamp(item.x + dx, 0, 1 - item.w);
      item.y = mapClamp(item.y + dy, 0, 1 - item.h);
    } else if (info.kind === 'wall') {
      if (item.type === 'rect') {
        const minX = Math.min(item.x1, item.x2);
        const maxX = Math.max(item.x1, item.x2);
        const minY = Math.min(item.y1, item.y2);
        const maxY = Math.max(item.y1, item.y2);
        const ddx = mapClamp(dx, -minX, 1 - maxX);
        const ddy = mapClamp(dy, -minY, 1 - maxY);
        item.x1 += ddx; item.x2 += ddx; item.y1 += ddy; item.y2 += ddy;
      } else {
        const ddx = mapClamp(dx, -Math.min(item.x1, item.x2), 1 - Math.max(item.x1, item.x2));
        const ddy = mapClamp(dy, -Math.min(item.y1, item.y2), 1 - Math.max(item.y1, item.y2));
        item.x1 += ddx; item.x2 += ddx; item.y1 += ddy; item.y2 += ddy;
      }
    }
    state.mapDirty = true;
    commitMapHistory(info.kind === 'zone' ? 'Mover zona'
      : info.kind === 'wall' ? 'Mover pared'
        : info.kind === 'icon' ? 'Mover icono' : 'Mover PC');
    renderMap();
    return true;
  }

  function selectedMapElementKey() {
    if (state.mapSelectedZone) return `zones:${state.mapSelectedZone}`;
    if (state.mapSelectedWall !== null && state.mapSelectedWall !== undefined) return `walls:${state.mapSelectedWall}`;
    if (state.mapSelectedIcon !== null && state.mapSelectedIcon !== undefined) return `icons:${state.mapSelectedIcon}`;
    if (state.mapSelectedId) return `stations:${state.mapSelectedId}`;
    return '';
  }

  function elementLayerId(el) {
    if (!el) return '';
    if (el.closest('.est-map-node')) return 'stations';
    if (el.closest('.est-map__iconitem')) return 'icons';
    if (el.closest('.est-map__zone')) return 'zones';
    if (el.closest('.est-map__wall')) return 'walls';
    return '';
  }

  function mapHitCandidates(clientX, clientY, map) {
    const byLayer = new Map((map.layers || []).map((layer) => [layer.id, layer]));
    const found = new Map();
    const add = (layerId, key) => {
      const layer = byLayer.get(layerId);
      if (!layer || !layer.visible || layer.locked) return;
      found.set(`${layerId}:${key}`, { layerId, key, z: layer.z });
    };
    for (const el of document.elementsFromPoint(clientX, clientY)) {
      const node = el.closest('.est-map-node');
      if (node && node.dataset.mapStation) { add('stations', node.dataset.mapStation); continue; }
      const icon = el.closest('.est-map__iconitem');
      if (icon && icon.dataset.iconIndex !== undefined) { add('icons', Number(icon.dataset.iconIndex)); continue; }
      const zone = el.closest('.est-map__zone');
      if (zone && zone.dataset.zoneId) { add('zones', zone.dataset.zoneId); continue; }
      const wall = el.closest('.est-map__wall');
      if (wall && wall.dataset.wallIndex !== undefined) { add('walls', Number(wall.dataset.wallIndex)); }
    }
    return [...found.values()].sort((a, b) => b.z - a.z);
  }

  function renderMapLayersPanel(map) {
    const panel = h('aside', { class: 'est-map__layers', 'aria-label': 'Capas del mapa' });
    const head = h('button', { class: 'est-map__layershead', type: 'button' });
    head.append(
      h('span', { class: 'est-map__layerstitle', text: 'Capas' }),
      h('span', { class: 'est-map__layersarrow', text: state.mapLayersOpen ? '▾' : '▸' }),
    );
    head.addEventListener('click', () => {
      state.mapLayersOpen = !state.mapLayersOpen;
      renderMap();
    });
    panel.appendChild(head);

    if (state.mapLayersOpen) {
      const sorted = [...map.layers].sort((a, b) => b.z - a.z);
      for (const layer of sorted) {
        const entries = mapLayerEntries(map, layer.id);
        const active = state.mapActiveLayer === layer.id;
        const row = h('div', {
          class: `est-map__layerrow${active ? ' is-active' : ''}${layer.visible ? '' : ' is-hidden'}${layer.locked ? ' is-locked' : ''}`,
        });
        const expand = h('button', {
          class: 'est-map__layerexpand', type: 'button',
          text: state.mapLayerExpanded[layer.id] ? '▾' : '▸',
          title: 'Mostrar elementos',
        });
        expand.addEventListener('click', (ev) => {
          ev.stopPropagation();
          state.mapLayerExpanded[layer.id] = !state.mapLayerExpanded[layer.id];
          renderMap();
        });
        const name = h('button', {
          class: 'est-map__layername', type: 'button',
          text: layer.label,
          title: `Activar capa ${layer.label}`,
        });
        name.addEventListener('click', () => {
          state.mapActiveLayer = layer.id;
          renderMap();
        });
        const count = h('span', { class: 'est-map__layercount', text: String(entries.length) });
        const eye = h('button', {
          class: `est-map__layerbtn${layer.visible ? ' is-on' : ''}`, type: 'button',
          text: layer.visible ? '👁' : '⊘', title: layer.visible ? 'Ocultar capa' : 'Mostrar capa',
          'aria-pressed': layer.visible ? 'true' : 'false',
        });
        eye.addEventListener('click', (ev) => {
          ev.stopPropagation();
          layer.visible = !layer.visible;
          if (!layer.visible) {
            if (layer.id === 'zones') state.mapSelectedZone = null;
            if (layer.id === 'walls') state.mapSelectedWall = null;
            if (layer.id === 'icons') state.mapSelectedIcon = null;
            if (layer.id === 'stations') { state.mapSelectedId = null; state.selectedIds.clear(); }
          }
          state.mapDirty = true;
          commitMapHistory(layer.visible ? 'Mostrar capa' : 'Ocultar capa');
          renderMap();
        });
        const lock = h('button', {
          class: `est-map__layerbtn${layer.locked ? ' is-on' : ''}`, type: 'button',
          text: layer.locked ? '🔒' : '🔓', title: layer.locked ? 'Desbloquear capa' : 'Bloquear capa',
          'aria-pressed': layer.locked ? 'true' : 'false',
        });
        lock.addEventListener('click', (ev) => {
          ev.stopPropagation();
          layer.locked = !layer.locked;
          if (layer.locked) {
            if (layer.id === 'zones') state.mapSelectedZone = null;
            if (layer.id === 'walls') state.mapSelectedWall = null;
            if (layer.id === 'icons') state.mapSelectedIcon = null;
            if (layer.id === 'stations') { state.mapSelectedId = null; state.selectedIds.clear(); }
          }
          state.mapDirty = true;
          commitMapHistory(layer.locked ? 'Bloquear capa' : 'Desbloquear capa');
          renderMap();
        });
        const up = h('button', { class: 'est-map__layermove', type: 'button', text: '▲', title: 'Subir capa (más arriba)' });
        const down = h('button', { class: 'est-map__layermove', type: 'button', text: '▼', title: 'Bajar capa' });
        const moveLayer = (dir) => {
          const ascending = [...map.layers].sort((a, b) => a.z - b.z);
          const index = ascending.findIndex((item) => item.id === layer.id);
          const target = ascending[index + dir];
          if (!target) return;
          const oldZ = layer.z;
          layer.z = target.z;
          target.z = oldZ;
          state.mapDirty = true;
          commitMapHistory('Reordenar capas');
          renderMap();
        };
        up.addEventListener('click', (ev) => { ev.stopPropagation(); moveLayer(1); });
        down.addEventListener('click', (ev) => { ev.stopPropagation(); moveLayer(-1); });
        row.append(expand, name, count, eye, lock, up, down);
        panel.appendChild(row);

        if (state.mapLayerExpanded[layer.id]) {
          const list = h('div', { class: 'est-map__layerlist' });
          for (const entry of entries) {
            const item = h('button', {
              class: `est-map__layeritem${entry.selected ? ' is-selected' : ''}`,
              type: 'button',
              text: entry.label,
              disabled: !layer.visible || layer.locked,
              title: !layer.visible ? 'Capa oculta' : layer.locked ? 'Capa bloqueada' : 'Seleccionar elemento',
            });
            item.addEventListener('click', (ev) => {
              ev.stopPropagation();
              selectMapLayerElement(map, layer.id, entry.key);
            });
            list.appendChild(item);
          }
          if (!entries.length) list.appendChild(h('span', { class: 'est-map__layerempty', text: 'Sin elementos' }));
          panel.appendChild(list);
        }
      }

      const selected = mapSelectedDescriptor(map);
      panel.appendChild(h('div', {
        class: 'est-map__layersselected',
        text: selected ? `Seleccionado: ${selected.label} — ${selected.layer}` : 'Seleccionado: —',
      }));
    }
    return panel;
  }

  function mapPanelStation(map) {
    if (state.mapSelectedId) {
      const found = mapStationById(map, state.mapSelectedId);
      if (found) return found;
    }
    if (state.selectedIds.size === 1) {
      return mapStationById(map, [...state.selectedIds][0]);
    }
    if (state.selectedId) return mapStationById(map, state.selectedId);
    return null;
  }

  function mapPanelElement(map) {
    if (state.mapSelectedZone) {
      const zone = map.zones.find((item) => item.id === state.mapSelectedZone);
      if (zone) return { kind: 'zone', item: zone, layer: 'Zonas' };
    }
    if (state.mapSelectedWall !== null && state.mapSelectedWall !== undefined && map.walls[state.mapSelectedWall]) {
      return { kind: 'wall', item: map.walls[state.mapSelectedWall], layer: 'Paredes' };
    }
    if (state.mapSelectedIcon !== null && state.mapSelectedIcon !== undefined && map.icons[state.mapSelectedIcon]) {
      return { kind: 'icon', item: map.icons[state.mapSelectedIcon], layer: 'Muebles' };
    }
    if (state.mapSelectedId) {
      const entry = map.stations.find((item) => String(item.station_id) === String(state.mapSelectedId));
      if (entry) return { kind: 'station', item: entry, layer: 'PCs' };
    }
    return null;
  }

  function renderMapPropertiesPanel(map, editingMode = false) {
    if (!editingMode) return null;
    const station = mapPanelStation(map);
    const element = !station ? mapPanelElement(map) : null;
    if (!editingMode && !station) return null;
    const panel = h('aside', {
      class: `est-map__props${editingMode ? ' is-docked-editing' : ' is-docked-view'}`,
      'aria-label': editingMode ? 'Herramientas y capas del mapa' : 'Propiedades de la estación',
    });
    const body = h('div', { class: 'est-map__propsbody' });
    let footer = null;

    function commitField(labelText, mutate) {
      mutate();
      state.mapDirty = true;
      commitMapHistory(labelText);
      renderMap();
    }

    function numberField(labelText, value, onCommit, opts = {}) {
      const input = h('input', {
        class: 'input est-map__propinput', type: 'number',
        value: String(Math.round(value * 100) / 100), step: opts.step || '1',
        min: opts.min !== undefined ? String(opts.min) : undefined,
        max: opts.max !== undefined ? String(opts.max) : undefined,
      });
      input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); } });
      input.addEventListener('change', () => {
        const raw = mapNumber(input.value, null);
        if (raw === null) { input.value = String(value); return; }
        onCommit(mapClamp(raw, opts.min !== undefined ? opts.min : 0, opts.max !== undefined ? opts.max : 1));
      });
      return h('label', { class: 'est-map__propfield' }, h('span', { text: labelText }), input);
    }

    function textField(labelText, value, onCommit) {
      const input = h('input', { class: 'input est-map__propinput', type: 'text', value: value || '' });
      input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); } });
      input.addEventListener('change', () => onCommit(input.value));
      return h('label', { class: 'est-map__propfield' }, h('span', { text: labelText }), input);
    }

    function infoRow(labelText, value) {
      return h('div', { class: 'est-map__propinfo' }, [
        h('span', { text: labelText }),
        h('strong', { text: value === undefined || value === null || value === '' ? '—' : String(value) }),
      ]);
    }

    function actionButtons(targetStation) {
      const defs = actionDefs(targetStation).slice();
      defs.push({ key: 'detail', label: 'Detalle', kind: 'primary', disabled: false, run: () => selectStation(targetStation) });
      const wrap = h('div', { class: 'est-map__propactions' });
      for (const def of defs) {
        const btn = h('button', {
          class: `btn btn--sm est-map__propaction${def.disabled ? '' : ' is-usable'}${def.kind === 'danger' ? ' btn--danger' : ''}${def.kind === 'primary' ? ' btn--primary' : ''}`,
          type: 'button', text: def.label, disabled: Boolean(def.disabled), title: def.title || def.label,
        });
        btn.addEventListener('click', () => { void runDef(def, btn); });
        wrap.appendChild(btn);
      }
      return wrap;
    }

    function selectedKindItem() {
      return mapPanelElement(map);
    }

    function boundsOf(kind, item) {
      if (kind === 'zone') return { left: item.x, right: item.x + item.w, top: item.y, bottom: item.y + item.h };
      if (kind === 'wall') {
        return {
          left: Math.min(item.x1, item.x2), right: Math.max(item.x1, item.x2),
          top: Math.min(item.y1, item.y2), bottom: Math.max(item.y1, item.y2),
        };
      }
      const size = (item.size || 30);
      const w = size / map.width;
      const hh = size / map.height;
      return { left: item.x - w / 2, right: item.x + w / 2, top: item.y - hh / 2, bottom: item.y + hh / 2 };
    }

    function shiftItem(kind, item, dx, dy) {
      if (kind === 'zone') { item.x += dx; item.y += dy; }
      else if (kind === 'icon') { item.x += dx; item.y += dy; }
      else if (kind === 'wall') { item.x1 += dx; item.x2 += dx; item.y1 += dy; item.y2 += dy; }
    }

    function alignSelected(direction) {
      const info = selectedKindItem();
      if (!info) return;
      const bounds = boundsOf(info.kind, info.item);
      let dx = 0;
      let dy = 0;
      if (direction === 'left') dx = -bounds.left;
      if (direction === 'right') dx = 1 - bounds.right;
      if (direction === 'center') dx = 0.5 - (bounds.left + bounds.right) / 2;
      if (direction === 'top') dy = -bounds.top;
      if (direction === 'bottom') dy = 1 - bounds.bottom;
      if (direction === 'middle') dy = 0.5 - (bounds.top + bounds.bottom) / 2;
      commitField('Alinear elemento', () => shiftItem(info.kind, info.item, dx, dy));
    }

    function distributeSelected(axis) {
      const info = selectedKindItem();
      if (!info) return;
      const layerId = info.kind === 'zone' ? 'zones' : info.kind === 'wall' ? 'walls' : 'icons';
      const items = layerId === 'zones' ? map.zones : layerId === 'walls' ? map.walls : map.icons;
      if (!items || items.length < 2) { toast('Necesitás al menos dos elementos en la capa para distribuir.', 'info'); return; }
      const kind = layerId === 'zones' ? 'zone' : layerId === 'walls' ? 'wall' : 'icon';
      const entries = items.map((item) => {
        const b = boundsOf(kind, item);
        return { item, center: axis === 'h' ? (b.left + b.right) / 2 : (b.top + b.bottom) / 2 };
      }).sort((a, b) => a.center - b.center);
      const first = entries[0].center;
      const last = entries[entries.length - 1].center;
      commitField(axis === 'h' ? 'Distribuir horizontal' : 'Distribuir vertical', () => {
        entries.forEach((entry, index) => {
          if (index === 0 || index === entries.length - 1) return;
          const target = first + ((last - first) * index) / (entries.length - 1);
          const delta = target - entry.center;
          if (axis === 'h') shiftItem(kind, entry.item, delta, 0);
          else shiftItem(kind, entry.item, 0, delta);
        });
      });
    }

    function duplicateSelected() {
      const info = selectedKindItem();
      if (!info) return;
      const clone = JSON.parse(JSON.stringify(info.item));
      if (info.kind === 'icon') {
        clone.x = mapClamp(clone.x + 0.02, 0.01, 0.99);
        clone.y = mapClamp(clone.y + 0.02, 0.01, 0.99);
        map.icons.push(clone);
        state.mapSelectedIcon = map.icons.length - 1;
      } else if (info.kind === 'wall') {
        if (clone.type === 'rect') {
          clone.x1 = mapClamp(clone.x1 + 0.02, 0, 1); clone.x2 = mapClamp(clone.x2 + 0.02, 0, 1);
          clone.y1 = mapClamp(clone.y1 + 0.02, 0, 1); clone.y2 = mapClamp(clone.y2 + 0.02, 0, 1);
        } else {
          clone.x1 = mapClamp(clone.x1 + 0.02, 0, 1); clone.x2 = mapClamp(clone.x2 + 0.02, 0, 1);
          clone.y1 = mapClamp(clone.y1 + 0.02, 0, 1); clone.y2 = mapClamp(clone.y2 + 0.02, 0, 1);
        }
        map.walls.push(clone);
        state.mapSelectedWall = map.walls.length - 1;
      } else {
        clone.id = `zone-${Date.now().toString(36)}`;
        clone.x = mapClamp(clone.x + 0.02, 0, 1 - clone.w);
        clone.y = mapClamp(clone.y + 0.02, 0, 1 - clone.h);
        map.zones.push(clone);
        state.mapSelectedZone = clone.id;
        state.mapSelectedId = null;
      }
      state.mapDirty = true;
      commitMapHistory('Duplicar elemento');
      renderMap();
    }

    function arrangeSelected(toFront) {
      const info = selectedKindItem();
      if (!info) return;
      let list = null;
      if (info.kind === 'icon') list = map.icons;
      else if (info.kind === 'zone') list = map.zones;
      else if (info.kind === 'wall') list = map.walls;
      if (!list) return;
      const index = list.indexOf(info.item);
      if (index < 0) return;
      list.splice(index, 1);
      if (toFront) list.push(info.item); else list.unshift(info.item);
      if (info.kind === 'icon') state.mapSelectedIcon = list.indexOf(info.item);
      if (info.kind === 'wall') state.mapSelectedWall = list.indexOf(info.item);
      state.mapDirty = true;
      commitMapHistory(toFront ? 'Traer al frente' : 'Enviar al fondo');
      renderMap();
    }

    function toggleSelectedLayer(what) {
      const info = selectedKindItem();
      if (!info) return;
      const layerId = info.kind === 'zone' ? 'zones' : info.kind === 'wall' ? 'walls' : 'icons';
      const layer = mapLayer(map, layerId);
      layer[what] = !layer[what];
      if (what === 'locked' && layer.locked) clearMapSelection();
      if (what === 'visible' && !layer.visible) clearMapSelection();
      state.mapDirty = true;
      commitMapHistory(what === 'locked' ? (layer.locked ? 'Bloquear capa' : 'Desbloquear capa') : (layer.visible ? 'Mostrar capa' : 'Ocultar capa'));
      renderMap();
    }

    function toolButton(label, handler, active = false, title = '', disabled = false) {
      const btn = h('button', {
        class: `btn btn--sm est-map__toolbtn${active ? ' btn--primary is-active' : ''}`,
        type: 'button', text: label, title: title || label, disabled,
      });
      btn.addEventListener('click', handler);
      return btn;
    }

    if (editingMode) {
      panel.appendChild(h('div', { class: 'est-map__propshead est-map__propshead--editor' }, [
        h('strong', { class: 'est-map__propsname', text: 'Edición del mapa' }),
        h('span', { class: 'badge badge--warn', text: 'MODO EDICIÓN' }),
      ]));
      body.appendChild(renderMapPcQueue(map));
      const transformTarget = mapPanelElement(map);
      const transformButtons = [];
      const trButton = (label, title, handler, active = false) => {
        const btn = h('button', { class: `btn btn--sm est-map__toolbtn${active ? ' btn--primary is-active' : ''}`, type: 'button', text: label, title });
        btn.addEventListener('click', handler);
        return btn;
      };
      let transformSection = null;
      if (transformTarget && transformTarget.kind === 'station') {
        const entry = transformTarget.item;
        const rotateBy = (delta) => {
          entry.rotation = mapClamp((entry.rotation || 0) + delta, -180, 180);
          state.mapDirty = true;
          commitMapHistory('Rotar PC');
          renderMap();
        };
        transformSection = h('div', { class: 'est-map__propsection est-map__transformpanel' }, [
          h('div', { class: 'est-map__propsubtitle', text: `Transformar PC · ${stationName(mapStationById(map, entry.station_id) || { id: entry.station_id, name: entry.station_id })}` }),
          h('div', { class: 'est-map__transformgrid' }, [
            trButton(`${Math.round(entry.rotation || 0)}°`, 'Restablecer rotación a 0°', () => { entry.rotation = 0; state.mapDirty = true; commitMapHistory('Restablecer rotación'); renderMap(); }),
            trButton('↺ 15°', 'Rotar −15° (Ctrl: −1°)', (ev) => rotateBy(ev.ctrlKey || ev.metaKey ? -1 : -15)),
            trButton('↻ 15°', 'Rotar +15° (Ctrl: +1°)', (ev) => rotateBy(ev.ctrlKey || ev.metaKey ? 1 : 15)),
            trButton('+90°', 'Rotar +90°', () => rotateBy(90)),
            trButton('⟲ Reset', 'Restablecer transformación', () => {
              entry.rotation = 0;
              entry.scale = 1;
              entry.flipX = false;
              entry.flipY = false;
              state.mapDirty = true;
              commitMapHistory('Restablecer transformación de PC');
              renderMap();
            }),
          ]),
          h('button', { class: 'btn btn--sm btn--danger est-map__propdelete', type: 'button', text: 'Quitar PC del mapa' }),
        ]);
        const removeBtn = transformSection.querySelector('.btn--danger');
        removeBtn.title = 'Quita esta PC del mapa; vuelve a la lista de PCs sin ubicar';
        removeBtn.addEventListener('click', () => {
          map.stations = map.stations.filter((item) => String(item.station_id) !== String(entry.station_id));
          state.mapSelectedId = null;
          state.mapSelectedZone = null;
          state.mapSelectedIcon = null;
          state.mapSelectedWall = null;
          state.mapDirty = true;
          commitMapHistory('Quitar PC del mapa');
          renderMap();
        });
      } else if (transformTarget && transformTarget.kind === 'icon') {
        const icon = transformTarget.item;
        const apply = (label, mutate) => {
          mutate();
          icon.size = mapClamp(icon.size || 30, 16, 120);
          icon.rotation = mapClamp(icon.rotation || 0, -360, 360);
          state.mapDirty = true;
          commitMapHistory(label);
          renderMap();
        };
        const customMeta = icon.type === 'custom'
          ? h('div', { class: 'est-map__customprops' }, [
            mapIconElement('custom', 48, icon),
            h('div', { class: 'est-map__custompropsinfo' }, [
              h('strong', { text: mapIconDisplayName(icon) }),
              h('span', { class: 'muted', text: 'Ícono propio' }),
            ]),
          ])
          : null;
        transformSection = h('div', { class: 'est-map__propsection est-map__transformpanel' }, [
          h('div', { class: 'est-map__propsubtitle', text: `Transformar mueble · ${mapIconDisplayName(icon)}` }),
          ...(customMeta ? [customMeta] : []),
          h('div', { class: 'est-map__transformgrid' }, [
            trButton('↺ 15°', 'Rotar −15° (Ctrl: −1°)', (ev) => apply('Rotar mueble', () => { icon.rotation = (icon.rotation || 0) - (ev.ctrlKey || ev.metaKey ? 1 : 15); })),
            trButton('↻ 15°', 'Rotar +15° (Ctrl: +1°)', (ev) => apply('Rotar mueble', () => { icon.rotation = (icon.rotation || 0) + (ev.ctrlKey || ev.metaKey ? 1 : 15); })),
            trButton('⇋ Flip H', 'Espejar horizontalmente', () => apply('Flip horizontal de mueble', () => { icon.flipX = !icon.flipX; }), Boolean(icon.flipX)),
            trButton('⇅ Flip V', 'Espejar verticalmente', () => apply('Flip vertical de mueble', () => { icon.flipY = !icon.flipY; }), Boolean(icon.flipY)),
            trButton('− Tamaño', `Reducir tamaño (${icon.size || 30}px)`, () => apply('Escalar mueble', () => { icon.size = (icon.size || 30) - 4; })),
            trButton('+ Tamaño', `Aumentar tamaño (${icon.size || 30}px)`, () => apply('Escalar mueble', () => { icon.size = (icon.size || 30) + 4; })),
            trButton('⟲ Reset', 'Restablecer transformación', () => apply('Restablecer transformación de mueble', () => { icon.rotation = 0; icon.size = 30; icon.flipX = false; icon.flipY = false; })),
          ]),
        ]);
      }
      if (transformSection) body.appendChild(transformSection);

      const tools = h('div', { class: 'est-map__propsection' });
      tools.appendChild(h('div', { class: 'est-map__propsubtitle', text: 'Herramientas' }));
      const toolGrid = h('div', { class: 'est-map__toolgrid' });
      const setWall = (mode) => {
        if (map.style !== 'schematic') { map.style = 'schematic'; state.mapDirty = true; }
        state.mapWallMode = mode;
        state.mapTool = 'wall';
        renderMap();
      };
      toolGrid.append(
        toolButton('Seleccionar', () => { state.mapTool = null; renderMap(); }, !state.mapTool),
        toolButton('Zona', () => { state.mapTool = state.mapTool === 'zone' ? null : 'zone'; renderMap(); }, state.mapTool === 'zone'),
        toolButton('Pared línea', () => setWall('line'), state.mapTool === 'wall' && state.mapWallMode !== 'rect'),
        toolButton('Pared rect.', () => setWall('rect'), state.mapTool === 'wall' && state.mapWallMode === 'rect'),
        toolButton('Seleccionar celdas', () => { state.mapTool = state.mapTool === 'selectCells' ? null : 'selectCells'; renderMap(); }, state.mapTool === 'selectCells'),
        toolButton('Borrar pared', () => { state.mapTool = state.mapTool === 'erase-wall' ? null : 'erase-wall'; renderMap(); }, state.mapTool === 'erase-wall'),
        toolButton('Puerta', () => { state.mapTool = state.mapTool === 'door' ? null : 'door'; renderMap(); }, state.mapTool === 'door'),
        toolButton('Borrar mueble', () => { state.mapTool = state.mapTool === 'erase-icon' ? null : 'erase-icon'; renderMap(); }, state.mapTool === 'erase-icon'),
        toolButton('Muebles', () => document.querySelector('.est-map__furniturebtn')?.click(), state.mapTool === 'icon'),
        toolButton('PCs', () => {
          state.mapTool = state.mapTool === 'station' ? null : 'station';
          state.mapActiveLayer = 'stations';
          renderMap();
        }, state.mapTool === 'station'),
      );
      tools.appendChild(toolGrid);
      const quick = h('div', { class: 'est-map__toolgrid est-map__toolgrid--quick' });
      quick.append(
        toolButton('Tamaño', () => [...document.querySelectorAll('.est-map__controls button')].find((b) => b.textContent === 'Tamaño')?.click()),
        toolButton('Grilla', () => { state.mapGridVisible = !state.mapGridVisible; saveMapGridVisible(state.mapGridVisible); renderMap(); }, state.mapGridVisible),
        toolButton('Resaltar celda', () => { state.mapHighlightCell = !state.mapHighlightCell; renderMap(); }, state.mapHighlightCell),
        toolButton('Snap', () => { state.mapSnapEnabled = !state.mapSnapEnabled; renderMap(); }, state.mapSnapEnabled),
        toolButton('↶ Deshacer', () => undoMap(), state.mapHistoryIndex > 0),
        toolButton('↷ Rehacer', () => redoMap(), state.mapHistoryIndex >= 0 && state.mapHistoryIndex < (state.mapHistory || []).length - 1),
      );
      tools.appendChild(quick);
      const styleSelect = h('select', { class: 'input est-map__styleselect', 'aria-label': 'Estilo del mapa' },
        h('option', { value: 'image', text: 'Imagen de fondo' }),
        h('option', { value: 'schematic', text: 'Esquemático' }),
      );
      styleSelect.value = map.style === 'schematic' ? 'schematic' : 'image';
      styleSelect.addEventListener('change', () => {
        map.style = styleSelect.value === 'schematic' ? 'schematic' : 'image';
        state.mapDirty = true;
        state.mapView = null;
        commitMapHistory('Cambiar estilo del mapa');
        renderMap();
      });
      const density = h('select', { class: 'input est-map__griddensity', 'aria-label': 'Densidad de la grilla' },
        h('option', { value: '24', text: 'Grilla chica' }),
        h('option', { value: '32', text: 'Grilla mediana' }),
        h('option', { value: '40', text: 'Grilla grande' }),
      );
      density.value = String(state.mapGridDensity || 32);
      density.addEventListener('change', () => {
        state.mapGridDensity = Number(density.value) || 32;
        renderMap();
      });
      const snapMode = h('select', { class: 'input est-map__snapmode', 'aria-label': 'Modo de snap' },
        h('option', { value: 'cell', text: 'Snap: Celda' }),
        h('option', { value: 'line', text: 'Snap: Línea' }),
        h('option', { value: 'wall', text: 'Snap: Pared' }),
        h('option', { value: 'free', text: 'Snap: Libre' }),
      );
      snapMode.value = state.mapSnapMode || 'cell';
      snapMode.addEventListener('change', () => {
        state.mapSnapMode = snapMode.value;
        renderMap();
      });
      tools.appendChild(h('div', { class: 'est-map__stylecontrolrow' }, [
        h('label', { class: 'est-map__propfield' }, h('span', { text: 'Estilo' }), styleSelect),
        h('label', { class: 'est-map__propfield' }, h('span', { text: 'Densidad de grilla' }), density),
        h('label', { class: 'est-map__propfield' }, h('span', { text: 'Snap' }), snapMode),
      ]));

      const activeZone = state.mapSelectedZone ? map.zones.find((zone) => zone.id === state.mapSelectedZone) : null;
      const zoneColorValue = activeZone && activeZone.color ? activeZone.color : state.mapZoneColor;
      const zoneFillValue = activeZone && activeZone.fill ? activeZone.fill : (activeZone && activeZone.color ? activeZone.color : state.mapZoneFill);
      const applyZoneColor = (field, value) => {
        if (!/^#[0-9a-f]{6}$/i.test(value || '')) return;
        if (activeZone) {
          activeZone[field] = value;
          state.mapZoneColor = activeZone.color || state.mapZoneColor;
          state.mapZoneFill = activeZone.fill || activeZone.color || state.mapZoneFill;
          state.mapDirty = true;
          commitMapHistory('Color de zona');
        } else {
          if (field === 'color') state.mapZoneColor = value;
          else state.mapZoneFill = value;
        }
        renderMap();
      };
      const zonePalette = h('div', { class: 'est-map__zonecolors' });
      for (const [color, label] of [
        ['#22c55e', 'Acento'], ['#16a34a', 'Verde'], ['#3b82f6', 'Azul'], ['#f59e0b', 'Ámbar'],
        ['#a855f7', 'Violeta'], ['#ef4444', 'Rojo'], ['#94a3b8', 'Gris'],
      ]) {
        const swatch = h('button', {
          class: 'est-map__zoneswatch', type: 'button', title: label, 'aria-label': `Color de zona ${label}`,
          style: { background: color },
        });
        swatch.addEventListener('click', () => {
          if (activeZone) {
            activeZone.color = color;
            activeZone.fill = color;
            state.mapZoneColor = color;
            state.mapZoneFill = color;
            state.mapDirty = true;
            commitMapHistory('Color de zona');
            renderMap();
          } else {
            state.mapZoneColor = color;
            state.mapZoneFill = color;
            renderMap();
          }
        });
        zonePalette.appendChild(swatch);
      }
      const colorInput = h('input', { class: 'est-map__zonecolorinput', type: 'color', value: /^#[0-9a-f]{6}$/i.test(zoneColorValue) ? zoneColorValue : '#22c55e', 'aria-label': 'Color de borde de zona' });
      const fillInput = h('input', { class: 'est-map__zonecolorinput', type: 'color', value: /^#[0-9a-f]{6}$/i.test(zoneFillValue) ? zoneFillValue : '#22c55e', 'aria-label': 'Color de relleno de zona' });
      colorInput.addEventListener('change', () => applyZoneColor('color', colorInput.value));
      fillInput.addEventListener('change', () => applyZoneColor('fill', fillInput.value));
      tools.appendChild(h('div', { class: 'est-map__zonepalette' }, [
        h('div', { class: 'est-map__propsubtitle', text: activeZone ? `Color de zona · ${activeZone.label}` : 'Color para nuevas zonas' }),
        zonePalette,
        h('div', { class: 'est-map__zonecustom' }, [
          h('label', { class: 'est-map__propfield' }, h('span', { text: 'Borde' }), colorInput),
          h('label', { class: 'est-map__propfield' }, h('span', { text: 'Relleno' }), fillInput),
        ]),
      ]));

      if (state.mapCellSelection.length) {
        const size = state.mapGridDensity || 32;
        const selected = new Set(state.mapCellSelection);
        const cells = state.mapCellSelection.map((key) => String(key).split(',').map(Number));
        const minC = Math.min(...cells.map(([c]) => c));
        const maxC = Math.max(...cells.map(([c]) => c));
        const minR = Math.min(...cells.map(([, r]) => r));
        const maxR = Math.max(...cells.map(([, r]) => r));
        const selectedCell = (c, r) => selected.has(`${c},${r}`);
        const clearCells = () => { state.mapCellSelection = []; renderMap(); };
        const addWall = (x1, y1, x2, y2) => {
          const exists = map.walls.some((wall) => wall.type === 'line'
            && Math.abs(wall.x1 - x1) < 0.0001 && Math.abs(wall.y1 - y1) < 0.0001
            && Math.abs(wall.x2 - x2) < 0.0001 && Math.abs(wall.y2 - y2) < 0.0001);
          if (!exists) map.walls.push({ type: 'line', x1, y1, x2, y2, width: 2, dashed: state.mapWallDashed !== false });
        };
        const context = h('div', { class: 'est-map__cellactions' }, [
          h('div', { class: 'est-map__cellactionshead' }, [
            h('strong', { text: `${state.mapCellSelection.length} celdas seleccionadas` }),
            h('span', { class: 'muted', text: `${maxC - minC + 1} × ${maxR - minR + 1}` }),
          ]),
          h('div', { class: 'est-map__cellactiongrid' }, [
            h('button', {
              class: 'btn btn--sm est-map__cellaction', type: 'button',
              text: 'Crear zona desde selección',
              title: 'Crea una zona que encierra las celdas seleccionadas con el color elegido',
            }),
            h('button', {
              class: 'btn btn--sm est-map__cellaction', type: 'button',
              text: 'Crear paredes desde selección',
              title: 'Genera paredes-linea en el perímetro del área seleccionada',
            }),
            h('button', {
              class: 'btn btn--sm est-map__cellaction btn--danger', type: 'button',
              text: 'Borrar paredes de la selección',
              title: 'Elimina paredes-linea y celdas-muro dentro de la selección',
            }),
            h('button', {
              class: 'btn btn--sm est-map__cellaction', type: 'button',
              text: 'Limpiar selección',
              title: 'Vacía la selección temporal de celdas',
            }),
          ]),
        ]);
        const buttons = context.querySelectorAll('.est-map__cellaction');
        buttons[0].addEventListener('click', () => {
          const color = state.mapZoneColor || '#22c55e';
          const fill = state.mapZoneFill || color;
          map.zones.push({
            id: `zone-${Date.now().toString(36)}-cells`,
            label: `ZONA ${map.zones.length + 1}`,
            x: (minC * size) / map.width,
            y: (minR * size) / map.height,
            w: ((maxC - minC + 1) * size) / map.width,
            h: ((maxR - minR + 1) * size) / map.height,
            color, fill,
            openings: [],
          });
          state.mapSelectedZone = map.zones[map.zones.length - 1].id;
          state.mapSelectedIcon = null;
          state.mapSelectedWall = null;
          state.mapSelectedId = null;
          state.mapCellSelection = [];
          state.mapDirty = true;
          commitMapHistory('Zona desde celdas');
          renderMap();
        });
        buttons[1].addEventListener('click', () => {
          for (let r = minR; r <= maxR; r += 1) {
            let start = null;
            for (let c = minC; c <= maxC + 1; c += 1) {
              const on = c <= maxC && selectedCell(c, r) && !selectedCell(c, r - 1);
              if (on && start === null) start = c;
              if (!on && start !== null) {
                addWall((start * size) / map.width, (r * size) / map.height, (c * size) / map.width, (r * size) / map.height);
                start = null;
              }
            }
          }
          for (let r = minR; r <= maxR; r += 1) {
            let start = null;
            for (let c = minC; c <= maxC + 1; c += 1) {
              const on = c <= maxC && selectedCell(c, r) && !selectedCell(c, r + 1);
              if (on && start === null) start = c;
              if (!on && start !== null) {
                addWall((start * size) / map.width, ((r + 1) * size) / map.height, (c * size) / map.width, ((r + 1) * size) / map.height);
                start = null;
              }
            }
          }
          for (let c = minC; c <= maxC; c += 1) {
            let start = null;
            for (let r = minR; r <= maxR + 1; r += 1) {
              const on = r <= maxR && selectedCell(c, r) && !selectedCell(c - 1, r);
              if (on && start === null) start = r;
              if (!on && start !== null) {
                addWall((c * size) / map.width, (start * size) / map.height, (c * size) / map.width, (r * size) / map.height);
                start = null;
              }
            }
          }
          for (let c = minC; c <= maxC; c += 1) {
            let start = null;
            for (let r = minR; r <= maxR + 1; r += 1) {
              const on = r <= maxR && selectedCell(c, r) && !selectedCell(c + 1, r);
              if (on && start === null) start = r;
              if (!on && start !== null) {
                addWall(((c + 1) * size) / map.width, (start * size) / map.height, ((c + 1) * size) / map.width, (r * size) / map.height);
                start = null;
              }
            }
          }
          state.mapCellSelection = [];
          state.mapDirty = true;
          commitMapHistory('Paredes desde celdas');
          renderMap();
        });
        buttons[2].addEventListener('click', () => {
          const inside = (c, r) => c >= minC && c <= maxC && r >= minR && r <= maxR;
          const edgeKey = (x1, y1, x2, y2) => {
            const ax = Math.round(x1 * map.width);
            const ay = Math.round(y1 * map.height);
            const bx = Math.round(x2 * map.width);
            const by = Math.round(y2 * map.height);
            return `${Math.min(ax, bx)},${Math.min(ay, by)},${Math.max(ax, bx)},${Math.max(ay, by)}`;
          };
          const edges = new Set();
          for (const [c, r] of cells) {
            const x = c * size;
            const y = r * size;
            edges.add(edgeKey(x, y, x + size, y));
            edges.add(edgeKey(x, y + size, x + size, y + size));
            edges.add(edgeKey(x, y, x, y + size));
            edges.add(edgeKey(x + size, y, x + size, y + size));
          }
          map.wall_cells = (map.wall_cells || []).filter(([c, r]) => !inside(c, r));
          map.walls = map.walls.filter((wall) => {
            const midX = (wall.x1 + wall.x2) / 2;
            const midY = (wall.y1 + wall.y2) / 2;
            const cx = (midX * map.width) / size;
            const cy = (midY * map.height) / size;
            const cols = [Math.floor(cx), Math.floor(cx - 0.000001)];
            const rows = [Math.floor(cy), Math.floor(cy - 0.000001)];
            const touches = cols.some((c) => rows.some((r) => inside(c, r)));
            return !touches;
          });
          state.mapCellSelection = [];
          state.mapDirty = true;
          commitMapHistory('Borrar paredes de celdas');
          renderMap();
        });
        buttons[3].addEventListener('click', clearCells);
        body.appendChild(context);
      }
      body.appendChild(tools);

      const info = mapPanelElement(map);
      const multi = mapMultiResolve(map);
      const elementsSection = h('div', { class: 'est-map__propsection' });
      const multiActive = multi.length >= 2;
      elementsSection.appendChild(h('div', { class: 'est-map__propsubtitle', text: multiActive ? `${multi.length} seleccionados` : 'Elemento seleccionado' }));
      function afterMultiChange(label, lines) {
        state.mapDirty = true;
        commitMapHistory(label);
        renderMap();
        if (lines && lines.length) setTimeout(() => drawAlignmentGuides(map, lines), 30);
      }
      if (multiActive) {
        const alignGrid = h('div', { class: 'est-map__aligngrid' });
        for (const [label, dir] of [['⇤ Izq', 'left'], ['↔ Centro', 'center'], ['⇥ Der', 'right'], ['⤒ Arriba', 'top'], ['↕ Medio', 'middle'], ['⤓ Abajo', 'bottom']]) {
          alignGrid.appendChild(toolButton(label, () => {
            alignMapEntries(multi, dir);
            const b = mapEntryBounds(multi[0].kind, multi[0].item);
            const axis = ['left', 'center', 'right'].includes(dir) ? 'v' : 'h';
            const at = dir === 'left' ? b.left : dir === 'right' ? b.right : dir === 'center' ? (b.left + b.right) / 2 : dir === 'top' ? b.top : dir === 'bottom' ? b.bottom : (b.top + b.bottom) / 2;
            afterMultiChange('Alinear elementos', [{ axis, at }]);
          }));
        }
        alignGrid.appendChild(toolButton('Distribuir H', () => { distributeMapEntries(multi, 'h'); afterMultiChange('Distribuir horizontal'); }, false, '', multi.length < 3));
        alignGrid.appendChild(toolButton('Distribuir V', () => { distributeMapEntries(multi, 'v'); afterMultiChange('Distribuir vertical'); }, false, '', multi.length < 3));
        elementsSection.append(
          alignGrid,
          h('div', { class: 'est-map__toolgrid est-map__toolgrid--quick' }, [
            toolButton('Alinear a grilla', () => { snapMapEntriesToGrid(multi); afterMultiChange('Alinear a grilla'); }),
            toolButton('Centrar H', () => { centerMapEntries(multi, 'h'); afterMultiChange('Centrar horizontal', [{ axis: 'v', at: 0.5 }]); }),
            toolButton('Centrar V', () => { centerMapEntries(multi, 'v'); afterMultiChange('Centrar vertical', [{ axis: 'h', at: 0.5 }]); }),
            toolButton('Eliminar seleccionados', () => {
              const zones = new Set(multi.filter((e) => e.kind === 'zone').map((e) => e.item.id));
              const walls = new Set(multi.filter((e) => e.kind === 'wall').map((e) => e.index));
              const icons = new Set(multi.filter((e) => e.kind === 'icon').map((e) => e.index));
              map.zones = map.zones.filter((z) => !zones.has(z.id));
              map.walls = map.walls.filter((_, i) => !walls.has(i));
              map.icons = map.icons.filter((_, i) => !icons.has(i));
              clearMapMultiSelection();
              afterMultiChange('Eliminar seleccionados');
            }),
          ]),
        );
        elementsSection.appendChild(h('p', { class: 'est-map__prophint', text: `${multi.length} elementos seleccionados. Ctrl+clic agrega o quita; Ctrl+Z deshace.` }));
      } else if (info) {
        const alignGrid = h('div', { class: 'est-map__aligngrid' });
        for (const [label, dir] of [['⇤', 'left'], ['↔', 'center'], ['⇥', 'right'], ['⤒', 'top'], ['↕', 'middle'], ['⤓', 'bottom']]) {
          alignGrid.appendChild(toolButton(label, () => alignSelected(dir), false));
        }
        alignGrid.appendChild(toolButton('Distribuir H', () => distributeSelected('h')));
        alignGrid.appendChild(toolButton('Distribuir V', () => distributeSelected('v')));
        const selectedLayerId = info.kind === 'zone' ? 'zones' : info.kind === 'wall' ? 'walls' : 'icons';
        const selectedLayer = mapLayer(map, selectedLayerId);
        elementsSection.append(
          alignGrid,
          h('div', { class: 'est-map__toolgrid est-map__toolgrid--quick' }, [
            toolButton('Duplicar', () => duplicateSelected()),
            toolButton('Al frente', () => arrangeSelected(true)),
            toolButton('Al fondo', () => arrangeSelected(false)),
            toolButton(selectedLayer.locked ? 'Desbloquear capa' : 'Bloquear capa', () => toggleSelectedLayer('locked')),
            toolButton(selectedLayer.visible ? 'Ocultar capa' : 'Mostrar capa', () => toggleSelectedLayer('visible')),
          ]),
        );
        const del = h('button', { class: 'btn btn--sm btn--danger est-map__propdelete', type: 'button', text: 'Eliminar seleccionado' });
        del.addEventListener('click', () => deleteSelectedMapItem());
        elementsSection.appendChild(del);
      } else {
        elementsSection.appendChild(h('p', { class: 'est-map__prophint', text: 'Seleccioná una zona, pared o mueble para alinear, duplicar u ordenar. Ctrl+clic suma elementos.' }));
      }
      body.appendChild(elementsSection);

      const layersSection = h('div', { class: 'est-map__propsection est-map__propsection--layers' });
      layersSection.appendChild(h('div', { class: 'est-map__propsubtitle', text: 'Capas' }));
      const layers = renderMapLayersPanel(map);
      layers.classList.add('est-map__layers--embedded');
      layersSection.appendChild(layers);
      body.appendChild(layersSection);

      const save = h('button', { class: 'btn btn--sm btn--primary', type: 'button', text: 'Guardar mapa' });
      save.addEventListener('click', async () => {
        try { save.disabled = true; await saveStationMap(); }
        catch (err) { toast(errorText(err), 'err'); }
        finally { if (save.isConnected) save.disabled = false; }
      });
      const cancel = h('button', { class: 'btn btn--sm', type: 'button', text: 'Cancelar' });
      cancel.addEventListener('click', () => {
        state.mapEditing = false;
        state.mapSelectedId = null;
        state.mapSelectedZone = null;
        state.mapSelectedIcon = null;
        state.mapSelectedWall = null;
        state.mapMultiSelection = [];
        state.mapTool = null;
        state.mapDirty = false;
        state.map = null;
        renderMap();
      });
      footer = h('div', { class: 'est-map__propsfoot' }, [
        h('span', { class: 'est-map__propsfootinfo', text: state.mapDirty ? 'Cambios sin guardar' : 'Sin cambios' }),
        save, cancel,
      ]);
    } else if (station) {
      const live = state.live.get(String(station.id)) || null;
      const cafPending = pendingCafeteriaOrders(station).length;
      const status = statusOf(station);
      const rate = num(station.rate_per_hour);
      const tabs = h('div', { class: 'est-map__propstabs', role: 'tablist' });
      const tab = state.mapPanelTab === 'actions' ? 'actions' : 'properties';
      for (const [key, label] of [['properties', 'Propiedades'], ['actions', 'Acciones']]) {
        const btn = h('button', {
          class: `est-map__propstab${tab === key ? ' is-active' : ''}`,
          type: 'button', role: 'tab', text: label,
          'aria-selected': tab === key ? 'true' : 'false',
        });
        btn.addEventListener('click', () => { state.mapPanelTab = key; renderMap(); });
        tabs.appendChild(btn);
      }
      panel.appendChild(tabs);
      const head = h('div', { class: 'est-map__propshead' }, [
        h('strong', { class: 'est-map__propsname', text: stationName(station) }), statusBadge(station),
      ]);
      body.appendChild(head);
      if (tab === 'actions') {
        body.appendChild(h('p', { class: 'est-map__prophint', text: 'Acciones de la estación seleccionada.' }));
        body.appendChild(actionButtons(station));
      } else {
        body.appendChild(h('div', { class: 'est-map__propinfo-list' }, [
          infoRow('Tipo', stationTypeLabel(station)),
          infoRow('Grupo', groupNameOf(station) || '—'),
          infoRow('Tarifa', stationBillingText(station)),
          infoRow('Tarifa / h', rate === null ? '—' : `${money(rate)} / h`),
          infoRow('Estado', mapStatusLabel(status)),
          infoRow('Cliente', sessionUser(station) || '—'),
          infoRow('Tiempo', live ? duration(liveSeconds(live)) : '—'),
          infoRow('Costo', live ? money(liveCost(live)) : '—'),
          infoRow('Cafetería', cafPending ? `${cafPending} pendiente(s)` : 'Sin pedidos'),
        ]));
        body.appendChild(h('div', { class: 'est-map__propquick' }, [
          h('div', { class: 'est-map__propsubtitle', text: 'Acciones rápidas' }),
          actionButtons(station),
        ]));
      }
    } else if (element) {
      // En vista normal solo mostramos PCs; los elementos se editan en modo edición.
      return null;
    }
    panel.appendChild(body);
    if (footer) panel.appendChild(footer);
    return panel;
  }

  function layoutHandles(el) {
    if (!el) return;
    if (el.classList && el.classList.contains('est-map__zone')) {
      for (const handle of el.querySelectorAll('.est-map__zonehandle')) {
        const dir = handle.dataset.dir || '';
        const x = dir.includes('w') ? 0 : dir.includes('e') ? 100 : 50;
        const y = dir.includes('n') ? 0 : dir.includes('s') ? 100 : 50;
        handle.style.left = `${x}%`;
        handle.style.top = `${y}%`;
      }
    }
    if (typeof el.__mapLayoutHandles === 'function') el.__mapLayoutHandles();
    if (el.classList && el.classList.contains('est-map__iconitem')) {
      const controls = document.querySelector('.est-map__iconcontrols');
      if (controls) {
        controls.style.left = el.style.left;
        controls.style.top = el.style.top;
      }
    }
  }


  /** Reparte las PCs en filas por grupo cuando el plano todavía no tiene posiciones. */
  function autoLayoutMapStations(map) {
    const stations = Array.isArray(state.stations) ? state.stations : [];
    if (!stations.length) return;
    const groups = [];
    for (const station of stations) {
      const key = station.group_id === null || station.group_id === undefined ? 'none' : String(station.group_id);
      let group = groups.find((item) => item.key === key);
      if (!group) {
        group = { key, name: station.group_name || '', items: [] };
        groups.push(group);
      }
      group.items.push(station);
    }
    groups.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const rows = Math.max(1, groups.length);
    const rowHeight = 0.82 / rows;
    const entries = [];
    groups.forEach((group, rowIndex) => {
      const y = 0.12 + rowHeight * (rowIndex + 0.5);
      const total = group.items.length;
      group.items.forEach((station, index) => {
        const x = total === 1 ? 0.5 : 0.1 + (0.8 * index) / (total - 1);
        entries.push({
          station_id: String(station.id),
          x,
          y,
          rotation: 0,
          scale: 1,
          flipX: false,
          flipY: false,
          zone: '',
        });
      });
    });
    map.stations = entries;
  }

  function renderMap(filteredList) {
    if (!els.map) return;
    clearMapDragGhosts();
    bindMapGhostCleanup();
    if (!state.mapEscapeBound) {
      state.mapEscapeBound = true;
      document.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Escape' || state.view !== 'map') return;
        if (isTypingTarget(ev.target)) return;
        if (state.mapDetailOpen && !state.mapEditing) {
          ev.preventDefault();
          closeMapDetail();
          return;
        }
        if (!state.mapEditing) return;
        if (state.mapCellSelection.length) {
          ev.preventDefault();
          state.mapCellSelection = [];
          renderMap();
          return;
        }
        if (state.mapMultiSelection.length || state.mapSelectedZone || state.mapSelectedIcon
          || (state.mapSelectedWall !== null && state.mapSelectedWall !== undefined) || state.mapSelectedId) {
          ev.preventDefault();
          clearMapMultiSelection();
          state.mapSelectedZone = null;
          state.mapSelectedIcon = null;
          state.mapSelectedWall = null;
          state.mapSelectedId = null;
          renderMap();
          return;
        }
        if (!state.mapTool) return;
        ev.preventDefault();
        state.mapTool = null;
        renderMap();
      }, true);
    }
    const map = mapData();
    if (!map.stations.length) autoLayoutMapStations(map);
    const schematic = map.style === 'schematic';
    const visibleIds = new Set((filteredList || filteredStations()).map((station) => String(station.id)));
    const editing = Boolean(state.mapEditing);
    // Guardar el scroll del visor: al reconstruir el mapa se iba al principio.
    {
      const prevViewport = els.map.querySelector('#est-map-viewport');
      if (prevViewport) {
        const keepLeft = prevViewport.scrollLeft;
        const keepTop = prevViewport.scrollTop;
        requestAnimationFrame(() => {
          const vp = els.map && els.map.querySelector('#est-map-viewport');
          if (vp) { vp.scrollLeft = keepLeft; vp.scrollTop = keepTop; }
        });
      }
    }
    els.map.textContent = '';
    closeFurnitureMenu();
    els.map.classList.toggle('est-map--schematic', schematic);
    els.map.classList.toggle('est-map--no-grid', !state.mapGridVisible);
    els.map.classList.toggle('est-map--wall-tool', editing && state.mapTool === 'wall');
    els.map.classList.toggle('est-map--icon-tool', editing && state.mapTool === 'icon');
    state.mapLiveRefs = new Map();

    const title = h('div', { class: 'est-map__title' },
      h('h3', null, schematic ? 'Mapa esquemático' : 'Mapa de estaciones'),
      h('span', { class: 'muted', text: `${map.stations.length} ubicada(s) · ${state.stations.length} PC(s)` }),
    );
    const fitBtn = h('button', { class: 'btn btn--sm', type: 'button', text: 'Ajustar' });
    const zoomOut = h('button', { class: 'btn btn--sm', type: 'button', text: '−', 'aria-label': 'Alejar mapa' });
    const zoomIn = h('button', { class: 'btn btn--sm', type: 'button', text: '+', 'aria-label': 'Acercar mapa' });
    const zoomLabel = h('span', { class: 'est-map__zoom mono', text: '100%' });
    const hundredBtn = h('button', { class: 'btn btn--sm', type: 'button', text: '100%', title: 'Zoom al 100%' });
    const gridBtn = h('button', { class: `btn btn--sm${state.mapGridVisible ? ' btn--primary is-active' : ''}`, type: 'button', text: 'Grilla', title: 'Mostrar u ocultar la grilla', 'aria-pressed': state.mapGridVisible ? 'true' : 'false' });
    const sizeBtn = h('button', { class: 'btn btn--sm', type: 'button', text: 'Tamaño', title: 'Tamaño del lienzo' });
    const expandBtn = h('button', { class: `btn btn--sm${state.mapExpanded ? ' btn--primary is-active' : ''}`, type: 'button', text: state.mapExpanded ? 'Contraer' : 'Ampliar', title: 'Ocultar propiedades y ampliar el canvas' });
    const editBadge = h('span', { class: 'est-map__editbadge', text: 'MODO EDICIÓN', hidden: !editing });
    const editBtn = h('button', { class: `btn btn--sm${editing ? ' btn--primary' : ''}`, type: 'button', text: editing ? 'Salir del editor' : 'Editar mapa' });
    const toolChip = editing && state.mapTool
      ? h('button', { class: 'est-map__toolchip', type: 'button', text: state.mapTool === 'selectCells' ? mapToolLabel() : `Herramienta: ${mapToolLabel()} (Esc para salir)`, title: 'Volver a Seleccionar' })
      : null;
    if (toolChip) toolChip.addEventListener('click', () => { state.mapTool = null; renderMap(); });
    // La grilla y el tamaño del lienzo son herramientas de edición: en la
    // vista final no se muestran (el plano debe verse limpio).
    const controls = [editBadge, toolChip, fitBtn, zoomOut, zoomLabel, zoomIn, hundredBtn];
    if (editing) controls.push(gridBtn, sizeBtn);
    controls.push(expandBtn, editBtn);
    const bar = h('div', { class: 'est-map__bar' },
      title,
      h('div', { class: 'est-map__controls' }, ...controls),
    );

    function applyMapSize(width, height) {
      if (state.mapEditing) ensureMapHistory();
      map.width = mapClamp(mapNumber(width, 1600), 480, 6000);
      map.height = mapClamp(mapNumber(height, 1000), 320, 4000);
      state.mapDirty = true;
      state.mapView = null;
      if (state.mapEditing) commitMapHistory('Cambiar tamaño del lienzo');
      renderMap();
    }

    function openMapSizeDialog() {
      openModal({
        title: 'Tamaño del lienzo',
        subtitle: 'Elegí un preset, ajustá al área visible o definí un tamaño personalizado.',
        width: 'min(560px, calc(100vw - 48px))',
        build(body, close) {
          const presets = h('div', { class: 'est-map__sizes' });
          for (const [label, w, hgt] of [
            ['1280 × 720', 1280, 720],
            ['1600 × 900', 1600, 900],
            ['1920 × 1080', 1920, 1080],
            ['2560 × 1440', 2560, 1440],
          ]) {
            const btn = h('button', { class: 'btn btn--sm', type: 'button', text: label });
            btn.addEventListener('click', () => { applyMapSize(w, hgt); close(); });
            presets.appendChild(btn);
          }
          const area = h('button', { class: 'btn btn--sm', type: 'button', text: 'Ajustar al área' });
          area.addEventListener('click', () => {
            applyMapSize(Math.max(900, viewport.clientWidth || 900), Math.max(520, viewport.clientHeight || 520));
            close();
          });
          const customW = h('input', { class: 'input', type: 'number', value: String(map.width), min: '480', max: '6000', step: '10' });
          const customH = h('input', { class: 'input', type: 'number', value: String(map.height), min: '320', max: '4000', step: '10' });
          const apply = h('button', { class: 'btn btn--sm btn--primary', type: 'button', text: 'Aplicar personalizado' });
          apply.addEventListener('click', () => {
            applyMapSize(customW.value, customH.value);
            close();
          });
          body.append(
            h('div', { class: 'est-map__sizecard' }, [
              h('strong', { text: 'Presets' }), presets,
              h('div', { class: 'est-map__sizeactions' }, [area]),
            ]),
            h('div', { class: 'est-map__sizecard' }, [
              h('strong', { text: 'Personalizado' }),
              h('div', { class: 'est-map__sizerow' }, [
                h('label', { class: 'est-map__propfield' }, h('span', { text: 'Ancho' }), customW),
                h('label', { class: 'est-map__propfield' }, h('span', { text: 'Alto' }), customH),
              ]),
              apply,
            ]),
          );
        },
        actions: [{ label: 'Cancelar', kind: 'ghost', onClick: (close) => close() }],
      });
    }
    sizeBtn.addEventListener('click', openMapSizeDialog);
    expandBtn.addEventListener('click', () => {
      state.mapExpanded = !state.mapExpanded;
      renderMap();
    });

    const viewport = h('div', { class: 'est-map__viewport', id: 'est-map-viewport', tabindex: '0' });
    if (!state.mapNodeDblBound) {
      state.mapNodeDblBound = true;
      document.addEventListener('pointerdown', (ev) => {
        if (state.view !== 'map' || state.mapEditing || ev.button !== 0) return;
        const node = ev.target.closest && ev.target.closest('.est-map-node');
        if (!node) return;
        const id = node.getAttribute('data-map-station');
        if (!id) return;
        const now = Date.now();
        const last = state.mapLastNodeDown;
        if (last && last.id === id && now - last.at < 450) {
          state.mapLastNodeDown = null;
          state.suppressMapClick = true;
          ev.preventDefault();
          ev.stopPropagation();
          ev.stopImmediatePropagation();
          const station = state.stations.find((item) => String(item.id) === String(id));
          if (station) openMapDetail(station);
        } else {
          state.mapLastNodeDown = { id, at: now };
        }
      }, true);
      document.addEventListener('click', (ev) => {
        if (state.view !== 'map' || state.mapEditing || ev.detail < 2) return;
        const node = ev.target.closest && ev.target.closest('.est-map-node');
        if (!node) return;
        const id = node.getAttribute('data-map-station');
        if (!id) return;
        const station = state.stations.find((item) => String(item.id) === String(id));
        if (!station) return;
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        state.suppressMapClick = true;
        openMapDetail(station);
      }, true);
      document.addEventListener('dblclick', (ev) => {
        if (state.view !== 'map' || state.mapEditing) return;
        const node = ev.target.closest && ev.target.closest('.est-map-node');
        if (!node) return;
        const id = node.getAttribute('data-map-station');
        const station = state.stations.find((item) => String(item.id) === String(id));
        if (!station) return;
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        state.suppressMapClick = true;
        openMapDetail(station);
      }, true);
    }
    const showGrid = Boolean(state.mapGridVisible && editing);
    const canvas = h('div', { class: `est-map__canvas${schematic ? ' is-schematic' : ''}${showGrid ? ' is-grid' : ''}` });
    canvas.style.width = `${map.width}px`;
    canvas.style.height = `${map.height}px`;




    const bg = h('div', { class: 'est-map__bg' });
    if (!schematic) {
      const bgUrl = mapBackgroundUrl(map.background_url);
      if (bgUrl) {
        bg.style.backgroundImage = `url("${bgUrl.replace(/"/g, '%22')}")`;
      } else {
        bg.classList.add('is-empty');
        bg.classList.toggle('is-grid', showGrid);
        if (!editing) {
          const blankBtn = h('button', { class: 'btn btn--sm btn--primary', type: 'button', text: 'Crear plano en blanco' });
          blankBtn.addEventListener('click', () => createBlankMapBoard());
          bg.appendChild(h('div', { class: 'est-map__bghint' },
            h('strong', { text: 'Sin imagen de plano' }),
            h('span', { text: 'Podés pegar una URL, subir una imagen o empezar con un tablero en blanco.' }),
            blankBtn));
        }
      }
      canvas.appendChild(bg);
    }
    if (showGrid) {
      const gridLayer = h('div', { class: 'est-map__grid', 'aria-hidden': 'true' });
      gridLayer.style.setProperty('--grid-size', `${state.mapGridDensity}px`);
      canvas.appendChild(gridLayer);
    }
    const cellOverlay = h('div', { class: 'est-map__cellhighlight', 'aria-hidden': 'true', hidden: true },
      h('span', { class: 'est-map__cell-guide est-map__cell-guide--row', 'aria-hidden': 'true' }),
      h('span', { class: 'est-map__cell-guide est-map__cell-guide--col', 'aria-hidden': 'true' }));
    canvas.appendChild(cellOverlay);
    const wallCellsLayer = h('div', { class: 'est-map__wallcells', 'aria-hidden': 'true' });
    canvas.appendChild(wallCellsLayer);
    function repaintWallCells() {
      wallCellsLayer.textContent = '';
      const size = state.mapGridDensity || 32;
      for (const pair of (map.wall_cells || [])) {
        if (!Array.isArray(pair) || pair.length < 2) continue;
        const [col, row] = pair;
        const cell = h('span', { class: 'est-map__wallcell', 'aria-hidden': 'true' });
        cell.style.left = `${col * size}px`;
        cell.style.top = `${row * size}px`;
        cell.style.width = `${size}px`;
        cell.style.height = `${size}px`;
        wallCellsLayer.appendChild(cell);
      }
      wallCellsLayer.hidden = !(map.wall_cells || []).length;
    }
    wallCellsLayer.hidden = !(map.wall_cells || []).length;
    repaintWallCells();
    const cellSelectionLayer = h('div', { class: 'est-map__cellselection', 'aria-hidden': 'true' });
    canvas.appendChild(cellSelectionLayer);
    function repaintCellSelection() {
      cellSelectionLayer.textContent = '';
      const size = state.mapGridDensity || 32;
      for (const key of state.mapCellSelection) {
        const [col, row] = String(key).split(',').map(Number);
        if (!Number.isFinite(col) || !Number.isFinite(row)) continue;
        const cell = h('span', { class: 'est-map__cellselectionitem', 'aria-hidden': 'true' });
        cell.style.left = `${col * size}px`;
        cell.style.top = `${row * size}px`;
        cell.style.width = `${size}px`;
        cell.style.height = `${size}px`;
        cellSelectionLayer.appendChild(cell);
      }
      cellSelectionLayer.hidden = !state.mapCellSelection.length;
    }
    repaintCellSelection();
    viewport.addEventListener('pointerdown', (ev) => {
      if (!editing || ev.button !== 0 || state.mapTool !== 'selectCells') return;
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
      const size = state.mapGridDensity || 32;
      const startPoint = mapPoint(ev, canvas);
      const startCell = { c: Math.floor((startPoint.x * map.width) / size), r: Math.floor((startPoint.y * map.height) / size) };
      const base = new Set(state.mapCellSelection);
      const additive = ev.shiftKey;
      const subtractive = ev.ctrlKey || ev.metaKey;
      if (!additive && !subtractive) base.clear();
      let current = startCell;
      const apply = () => {
        const minC = Math.min(startCell.c, current.c);
        const maxC = Math.max(startCell.c, current.c);
        const minR = Math.min(startCell.r, current.r);
        const maxR = Math.max(startCell.r, current.r);
        const next = new Set(base);
        for (let c = minC; c <= maxC; c += 1) {
          for (let r = minR; r <= maxR; r += 1) {
            if (c < 0 || r < 0 || c * size >= map.width || r * size >= map.height) continue;
            const key = `${c},${r}`;
            if (subtractive) next.delete(key); else next.add(key);
          }
        }
        state.mapCellSelection = [...next];
        repaintCellSelection();
      };
      apply();
      const move = (moveEv) => {
        const point = mapPoint(moveEv, canvas);
        current = { c: Math.floor((point.x * map.width) / size), r: Math.floor((point.y * map.height) / size) };
        apply();
      };
      const up = () => {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        renderMap();
      };
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', up, true);
    }, true);

    viewport.addEventListener('pointerdown', (ev) => {
      if (!editing || ev.button !== 0 || state.mapTool !== 'zone') return;
      const layer = mapLayer(map, 'zones');
      if (!layer.visible || layer.locked) return;
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
      const color = state.mapZoneColor || '#22c55e';
      const fill = state.mapZoneFill || color;
      const preview = h('div', { class: 'est-map__zonepreview', 'aria-hidden': 'true' },
        h('span', { class: 'est-map__zonelabel', text: 'NUEVA ZONA' }));
      preview.style.setProperty('--zone-color', color);
      preview.style.setProperty('--zone-fill', fill);
      preview.style.setProperty('--zone-label-color', mapContrastColor(color));
      canvas.appendChild(preview);
      const start = mapPoint(ev, canvas);
      let current = start;
      let moved = false;
      const paint = () => {
        let x = start.x;
        let y = start.y;
        let w = 0.2;
        let h = 0.14;
        if (moved) {
          x = Math.min(start.x, current.x);
          y = Math.min(start.y, current.y);
          w = Math.max(0.04, Math.abs(current.x - start.x));
          h = Math.max(0.03, Math.abs(current.y - start.y));
        } else {
          x = mapClamp(start.x - w / 2, 0, 1 - w);
          y = mapClamp(start.y - h / 2, 0, 1 - h);
        }
        preview.style.left = `${x * 100}%`;
        preview.style.top = `${y * 100}%`;
        preview.style.width = `${w * 100}%`;
        preview.style.height = `${h * 100}%`;
        return { x, y, w, h };
      };
      paint();
      const move = (moveEv) => {
        current = mapPoint(moveEv, canvas);
        moved = Math.hypot(current.x - start.x, current.y - start.y) > 0.006;
        paint();
      };
      const up = () => {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        const bounds = paint();
        preview.remove();
        map.zones.push({
          id: `zone-${Date.now().toString(36)}-${map.zones.length}`,
          label: `ZONA ${map.zones.length + 1}`,
          x: bounds.x,
          y: bounds.y,
          w: mapClamp(bounds.w, 0.02, 1 - bounds.x),
          h: mapClamp(bounds.h, 0.02, 1 - bounds.y),
          color,
          fill,
          openings: [],
        });
        state.mapSelectedZone = null;
        state.mapSelectedIcon = null;
        state.mapSelectedWall = null;
        state.mapSelectedId = null;
        state.mapDirty = true;
        commitMapHistory('Crear zona');
        renderMap();
      };
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', up, true);
    }, true);

    function hideCellOverlay() {
      cellOverlay.hidden = true;
    }
    function showCellAtPoint(point) {
      if (!editing || !state.mapGridVisible || !state.mapHighlightCell || !point) {
        hideCellOverlay();
        return;
      }
      const size = state.mapGridDensity || 32;
      const maxCol = Math.max(0, Math.ceil(map.width / size) - 1);
      const maxRow = Math.max(0, Math.ceil(map.height / size) - 1);
      const col = mapClamp(Math.floor((point.x * map.width) / size), 0, maxCol);
      const row = mapClamp(Math.floor((point.y * map.height) / size), 0, maxRow);
      const left = col * size;
      const top = row * size;
      cellOverlay.style.left = `${left}px`;
      cellOverlay.style.top = `${top}px`;
      cellOverlay.style.width = `${size}px`;
      cellOverlay.style.height = `${size}px`;
      cellOverlay.style.setProperty('--cell-x', `${left}px`);
      cellOverlay.style.setProperty('--cell-y', `${top}px`);
      cellOverlay.style.setProperty('--canvas-w', `${map.width}px`);
      cellOverlay.style.setProperty('--canvas-h', `${map.height}px`);
      cellOverlay.hidden = false;
    }
    function scheduleCellAtPointer(ev) {
      if (!editing) { hideCellOverlay(); return; }
      if (state.mapCellPoint) {
        showCellAtPoint(state.mapCellPoint);
        return;
      }
      const point = mapPoint(ev, canvas);
      showCellAtPoint(point);
    }

    // SVG de paredes, contorno y flechas en el modo esquemático.
    const svg = svgNode('svg', {
      viewBox: `0 0 ${map.width} ${map.height}`,
      preserveAspectRatio: 'none',
      class: 'est-map__schematic',
      'aria-hidden': 'true',
    });
    applyLayerElement(svg, mapLayer(map, 'walls'));
    const defs = svgNode('defs');
    const marker = svgNode('marker', {
      id: 'est-map-arrow',
      viewBox: '0 0 10 10',
      refX: '8', refY: '5',
      markerWidth: '6', markerHeight: '6', orient: 'auto-start-reverse',
    });
    marker.appendChild(svgNode('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: 'var(--accent)' }));
    defs.appendChild(marker);
    svg.appendChild(defs);
    for (let index = 0; index < map.walls.length; index += 1) {
      const wall = map.walls[index];
      const multiWall = editing && mapMultiHas('wall', wall, index);
      const selectedWall = editing && (state.mapSelectedWall === index || multiWall);
      if (wall.type === 'rect') {
        const handleNodes = [];
        const updateRect = () => {
          const left = Math.min(wall.x1, wall.x2);
          const right = Math.max(wall.x1, wall.x2);
          const top = Math.min(wall.y1, wall.y2);
          const bottom = Math.max(wall.y1, wall.y2);
          rect.setAttribute('x', String(left * map.width));
          rect.setAttribute('y', String(top * map.height));
          rect.setAttribute('width', String((right - left) * map.width));
          rect.setAttribute('height', String((bottom - top) * map.height));
          for (const item of handleNodes) {
            const x = item.dir.includes('w') ? left : item.dir.includes('e') ? right : (left + right) / 2;
            const y = item.dir.includes('n') ? top : item.dir.includes('s') ? bottom : (top + bottom) / 2;
            item.node.setAttribute('cx', String(x * map.width));
            item.node.setAttribute('cy', String(y * map.height));
          }
        };
        const rectAttrs = {
          class: `est-map__wall est-map__wall--rect${selectedWall ? ' is-selected' : ''}`,
          'data-wall-index': String(index),
          fill: 'transparent',
          stroke: 'currentColor',
          'stroke-width': wall.width || 2,
          'vector-effect': 'non-scaling-stroke',
        };
        if (wall.dashed !== false) rectAttrs['stroke-dasharray'] = '8 6';
        const rect = svgNode('rect', rectAttrs);
        updateRect();
        if (editing) {
          rect.style.pointerEvents = 'all';
          rect.addEventListener('pointerdown', (ev) => {
            if (ev.button !== 0) return;
            ev.preventDefault();
            ev.stopPropagation();
            if (ev.ctrlKey || ev.metaKey) {
              toggleMapMultiSelection(map, 'wall', wall, index);
              renderMap();
              return;
            }
            clearMapMultiSelection();
            try { ev.currentTarget.setPointerCapture(ev.pointerId); } catch (_) { /* noop */ }
            const start = mapPoint(ev, canvas);
            const origin = { x1: wall.x1, y1: wall.y1, x2: wall.x2, y2: wall.y2 };
            let moved = false;
            const move = (moveEv) => {
              const point = mapPoint(moveEv, canvas);
              const dx = point.x - start.x;
              const dy = point.y - start.y;
              wall.x1 = mapClamp(origin.x1 + dx, 0, 1);
              wall.y1 = mapClamp(origin.y1 + dy, 0, 1);
              wall.x2 = mapClamp(origin.x2 + dx, 0, 1);
              wall.y2 = mapClamp(origin.y2 + dy, 0, 1);
              state.mapDirty = true;
              moved = true;
              updateRect();
            };
            const up = () => {
              window.removeEventListener('pointermove', move, true);
              window.removeEventListener('pointerup', up, true);
              try { ev.currentTarget.releasePointerCapture(ev.pointerId); } catch (_) { /* noop */ }
              state.mapSelectedWall = index;
              state.mapSelectedZone = null;
              state.mapSelectedIcon = null;
              state.mapSelectedId = null;
              if (moved) commitMapHistory('Mover pared');
              renderMap();
            };
            window.addEventListener('pointermove', move, true);
            window.addEventListener('pointerup', up, true);
          });
        }
        svg.appendChild(rect);
        if (editing && selectedWall) {
          for (const dir of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
            const left = Math.min(wall.x1, wall.x2);
            const right = Math.max(wall.x1, wall.x2);
            const top = Math.min(wall.y1, wall.y2);
            const bottom = Math.max(wall.y1, wall.y2);
            const cx = dir.includes('w') ? left : dir.includes('e') ? right : (left + right) / 2;
            const cy = dir.includes('n') ? top : dir.includes('s') ? bottom : (top + bottom) / 2;
            const handle = svgNode('circle', {
              cx: cx * map.width, cy: cy * map.height, r: 8,
              class: `est-map__wallhandle est-map__wallhandle--${dir}`,
              fill: 'var(--accent)', stroke: 'var(--bg-base)', 'stroke-width': 2,
              'vector-effect': 'non-scaling-stroke',
            });
            handle.style.pointerEvents = 'all';
            handle.addEventListener('pointerdown', (ev) => {
              if (ev.button !== 0) return;
              ev.preventDefault();
              ev.stopPropagation();
              try { ev.currentTarget.setPointerCapture(ev.pointerId); } catch (_) { /* noop */ }
              const start = mapPoint(ev, canvas);
              const origin = {
                left: Math.min(wall.x1, wall.x2), right: Math.max(wall.x1, wall.x2),
                top: Math.min(wall.y1, wall.y2), bottom: Math.max(wall.y1, wall.y2),
              };
              let moved = false;
              const move = (moveEv) => {
                const point = mapPoint(moveEv, canvas);
                const dx = point.x - start.x;
                const dy = point.y - start.y;
                let left = origin.left;
                let right = origin.right;
                let top = origin.top;
                let bottom = origin.bottom;
                if (dir.includes('w')) left = mapClamp(origin.left + dx, 0, right - 0.02);
                if (dir.includes('e')) right = mapClamp(origin.right + dx, left + 0.02, 1);
                if (dir.includes('n')) top = mapClamp(origin.top + dy, 0, bottom - 0.02);
                if (dir.includes('s')) bottom = mapClamp(origin.bottom + dy, top + 0.02, 1);
                wall.x1 = left;
                wall.y1 = top;
                wall.x2 = right;
                wall.y2 = bottom;
                state.mapDirty = true;
                moved = true;
                updateRect();
              };
              const up = () => {
                window.removeEventListener('pointermove', move, true);
                window.removeEventListener('pointerup', up, true);
                try { ev.currentTarget.releasePointerCapture(ev.pointerId); } catch (_) { /* noop */ }
                if (moved) commitMapHistory('Redimensionar pared');
                renderMap();
              };
              window.addEventListener('pointermove', move, true);
              window.addEventListener('pointerup', up, true);
            });
            handleNodes.push({ dir, node: handle });
            svg.appendChild(handle);
          }
        }
        rect.__mapLayoutHandles = () => updateRect();
        continue;
      }
      const line = svgNode('line', {
        x1: wall.x1 * map.width, y1: wall.y1 * map.height,
        x2: wall.x2 * map.width, y2: wall.y2 * map.height,
        class: `est-map__wall${selectedWall ? ' is-selected' : ''}`,
        'data-wall-index': String(index),
        stroke: 'currentColor',
        'stroke-width': wall.width || 2,
        ...(wall.dashed !== false ? { 'stroke-dasharray': '8 6' } : {}),
        'vector-effect': 'non-scaling-stroke',
      });
      let handleStart = null;
      let handleEnd = null;
      const updateWallLine = () => {
        line.setAttribute('x1', String(wall.x1 * map.width));
        line.setAttribute('y1', String(wall.y1 * map.height));
        line.setAttribute('x2', String(wall.x2 * map.width));
        line.setAttribute('y2', String(wall.y2 * map.height));
        if (handleStart) {
          handleStart.setAttribute('cx', String(wall.x1 * map.width));
          handleStart.setAttribute('cy', String(wall.y1 * map.height));
        }
        if (handleEnd) {
          handleEnd.setAttribute('cx', String(wall.x2 * map.width));
          handleEnd.setAttribute('cy', String(wall.y2 * map.height));
        }
      };
      if (editing) {
        line.style.pointerEvents = 'stroke';
        line.addEventListener('pointerdown', (ev) => {
          if (ev.button !== 0) return;
          ev.preventDefault();
          ev.stopPropagation();
          if (ev.ctrlKey || ev.metaKey) {
            toggleMapMultiSelection(map, 'wall', wall, index);
            renderMap();
            return;
          }
          clearMapMultiSelection();
          const start = mapPoint(ev, canvas);
          const origin = { x1: wall.x1, y1: wall.y1, x2: wall.x2, y2: wall.y2 };
          let moved = false;
          const move = (moveEv) => {
            const point = mapPoint(moveEv, canvas);
            const dx = point.x - start.x;
            const dy = point.y - start.y;
            wall.x1 = mapClamp(origin.x1 + dx, 0, 1);
            wall.y1 = mapClamp(origin.y1 + dy, 0, 1);
            wall.x2 = mapClamp(origin.x2 + dx, 0, 1);
            wall.y2 = mapClamp(origin.y2 + dy, 0, 1);
            state.mapSelectedWall = index;
            state.mapDirty = true;
            moved = true;
            updateWallLine();
          };
          const up = () => {
            window.removeEventListener('pointermove', move, true);
            window.removeEventListener('pointerup', up, true);
            state.mapSelectedWall = index;
            state.mapSelectedZone = null;
            state.mapSelectedIcon = null;
            state.mapSelectedId = null;
            if (moved) commitMapHistory('Mover pared');
            renderMap();
          };
          window.addEventListener('pointermove', move, true);
          window.addEventListener('pointerup', up, true);
        });
        line.addEventListener('dblclick', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const source = map.walls[index];
          if (!source) return;
          map.walls.splice(index, 1,
            { x1: source.x1, y1: source.y1, x2: (source.x1 + source.x2) / 2, y2: (source.y1 + source.y2) / 2, width: source.width || 2 },
            { x1: (source.x1 + source.x2) / 2, y1: (source.y1 + source.y2) / 2, x2: source.x2, y2: source.y2, width: source.width || 2 });
          state.mapSelectedWall = null;
          state.mapDirty = true;
          commitMapHistory('Dividir pared');
          renderMap();
        });
      }
      svg.appendChild(line);

      if (editing && selectedWall) {
        const makeHandle = (pointKey) => {
          const point = pointKey === 'start' ? { x: wall.x1, y: wall.y1 } : { x: wall.x2, y: wall.y2 };
          const handle = svgNode('circle', {
            cx: point.x * map.width,
            cy: point.y * map.height,
            r: 8,
            class: 'est-map__wallhandle',
            fill: 'var(--accent)',
            stroke: 'var(--bg-base)',
            'stroke-width': 2,
            'vector-effect': 'non-scaling-stroke',
          });
          handle.style.pointerEvents = 'all';
          handle.addEventListener('pointerdown', (ev) => {
            if (ev.button !== 0) return;
            ev.preventDefault();
            ev.stopPropagation();
            const start = mapPoint(ev, canvas);
            const origin = pointKey === 'start'
              ? { x: wall.x1, y: wall.y1 }
              : { x: wall.x2, y: wall.y2 };
            let moved = false;
            const move = (moveEv) => {
              const pointNow = mapPoint(moveEv, canvas);
              if (pointKey === 'start') {
                wall.x1 = mapClamp(origin.x + (pointNow.x - start.x), 0, 1);
                wall.y1 = mapClamp(origin.y + (pointNow.y - start.y), 0, 1);
              } else {
                wall.x2 = mapClamp(origin.x + (pointNow.x - start.x), 0, 1);
                wall.y2 = mapClamp(origin.y + (pointNow.y - start.y), 0, 1);
              }
              state.mapDirty = true;
              moved = true;
              updateWallLine();
            };
            const up = () => {
              window.removeEventListener('pointermove', move, true);
              window.removeEventListener('pointerup', up, true);
              if (moved) commitMapHistory('Mover extremo pared');
              renderMap();
            };
            window.addEventListener('pointermove', move, true);
            window.addEventListener('pointerup', up, true);
          });
          return handle;
        };
        handleStart = makeHandle('start');
        handleEnd = makeHandle('end');
        svg.append(handleStart, handleEnd);
      }
      line.__mapLayoutHandles = () => updateWallLine();
    }
    for (const arrow of map.arrows) {
      svg.appendChild(svgNode('line', {
        x1: arrow.x1 * map.width, y1: arrow.y1 * map.height,
        x2: arrow.x2 * map.width, y2: arrow.y2 * map.height,
        class: 'est-map__arrow',
        stroke: 'currentColor',
        'stroke-width': 2,
        'marker-end': 'url(#est-map-arrow)',
        'vector-effect': 'non-scaling-stroke',
      }));
    }
    const zonesLayer = h('div', { class: 'est-map__zones' });
    applyLayerElement(zonesLayer, mapLayer(map, 'zones'));
    for (const zone of map.zones) {
      const multiZone = editing && mapMultiHas('zone', zone);
      const selectedZone = editing && (state.mapSelectedZone === zone.id || multiZone);
      const zoneEl = h('div', {
        class: `est-map__zone${schematic ? ' is-schematic' : ''}${selectedZone ? ' is-selected' : ''}${multiZone ? ' is-multi-selected' : ''}`,
        'data-zone-id': zone.id,
        style: {
          left: `${zone.x * 100}%`,
          top: `${zone.y * 100}%`,
          width: `${zone.w * 100}%`,
          height: `${zone.h * 100}%`,
        },
      });
      if (zone.color) zoneEl.style.setProperty('--zone-color', zone.color);
      if (zone.fill) zoneEl.style.setProperty('--zone-fill', zone.fill);
      zoneEl.style.setProperty('--zone-label-color', mapContrastColor(zone.color || zone.fill || '#22c55e'));
      zoneEl.appendChild(zoneBorderSvg(zone));
      const label = h('span', { class: 'est-map__zonelabel', text: zone.label, title: editing ? 'Doble clic para renombrar' : '' });
      zoneEl.appendChild(label);
      if (editing) {
        const del = h('button', {
          class: 'est-map__zonedel', type: 'button', text: '×', title: 'Quitar zona',
        });
        del.addEventListener('click', (ev) => {
          ev.stopPropagation();
          map.zones = map.zones.filter((item) => item.id !== zone.id);
          state.mapSelectedZone = null;
          state.mapDirty = true;
          commitMapHistory('Borrar zona');
          renderMap();
        });
        zoneEl.appendChild(del);
        if (selectedZone) {
          for (const dir of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
            zoneEl.appendChild(h('span', {
              class: `est-map__zonehandle est-map__zonehandle--${dir}`,
              'aria-hidden': 'true',
              'data-dir': dir,
            }));
          }
        }
        zoneEl.addEventListener('pointerdown', (ev) => {
          if (ev.button !== 0 || ev.target.closest('.est-map__zonedel')) return;
          ev.preventDefault();
          ev.stopPropagation();
          if (ev.ctrlKey || ev.metaKey) {
            toggleMapMultiSelection(map, 'zone', zone, map.zones.indexOf(zone));
            renderMap();
            return;
          }
          clearMapMultiSelection();
          try { ev.currentTarget.setPointerCapture(ev.pointerId); } catch (_) { /* noop */ }
          state.mapSelectedZone = zone.id;
          state.mapSelectedIcon = null;
          state.mapSelectedWall = null;
          state.mapSelectedId = null;
          const resize = ev.target.closest('.est-map__zonehandle');
          const dir = resize ? resize.dataset.dir || '' : '';
          const start = mapPoint(ev, canvas);
          const origin = {
            x: zone.x, y: zone.y, w: zone.w, h: zone.h,
            left: zone.x, top: zone.y, right: zone.x + zone.w, bottom: zone.y + zone.h,
          };
          let moved = false;
          const move = (moveEv) => {
            const point = mapPoint(moveEv, canvas);
            const dx = point.x - start.x;
            const dy = point.y - start.y;
            if (resize) {
              let left = origin.left;
              let right = origin.right;
              let top = origin.top;
              let bottom = origin.bottom;
              if (dir.includes('w')) left = mapClamp(origin.left + dx, 0, right - 0.02);
              if (dir.includes('e')) right = mapClamp(origin.right + dx, left + 0.02, 1);
              if (dir.includes('n')) top = mapClamp(origin.top + dy, 0, bottom - 0.02);
              if (dir.includes('s')) bottom = mapClamp(origin.bottom + dy, top + 0.02, 1);
              zone.x = left;
              zone.y = top;
              zone.w = right - left;
              zone.h = bottom - top;
            } else {
              zone.x = mapClamp(origin.x + dx, 0, 1 - zone.w);
              zone.y = mapClamp(origin.y + dy, 0, 1 - zone.h);
            }
            zoneEl.style.left = `${zone.x * 100}%`;
            zoneEl.style.top = `${zone.y * 100}%`;
            zoneEl.style.width = `${zone.w * 100}%`;
            zoneEl.style.height = `${zone.h * 100}%`;
            layoutHandles(zoneEl);
            state.mapDirty = true;
            moved = true;
          };
          const up = () => {
            window.removeEventListener('pointermove', move, true);
            window.removeEventListener('pointerup', up, true);
            try { ev.currentTarget.releasePointerCapture(ev.pointerId); } catch (_) { /* noop */ }
            if (moved) commitMapHistory(resize ? 'Redimensionar zona' : 'Mover zona');
            renderMap();
          };
          window.addEventListener('pointermove', move, true);
          window.addEventListener('pointerup', up, true);
        });
        zoneEl.addEventListener('dblclick', async (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const next = await askPromptText({
            title: 'Renombrar zona',
            label: 'Etiqueta de la zona',
            value: zone.label,
            placeholder: 'Ej. VIP, DUO, STANDARD',
            ok: 'Guardar',
            cancel: 'Cancelar',
          });
          if (next === null || !next.trim()) return;
          zone.label = next.trim().toUpperCase();
          state.mapDirty = true;
          commitMapHistory('Renombrar zona');
          renderMap();
        });
      }
      zonesLayer.appendChild(zoneEl);
    }
    canvas.appendChild(zonesLayer);
    if (schematic) canvas.appendChild(svg);

    // Iconos esquemáticos dibujados como elementos arrastrables.
    const iconsLayer = h('div', { class: 'est-map__icons' });
    applyLayerElement(iconsLayer, mapLayer(map, 'icons'));
    if (schematic) {
      map.icons.forEach((icon, index) => {
        const selectedIcon = editing && state.mapSelectedIcon === index;
        const multiIcon = editing && mapMultiHas('icon', icon, index);
        const iconEl = h('button', {
          class: `est-map__iconitem${editing ? ' is-editing' : ''}${selectedIcon || multiIcon ? ' is-selected' : ''}${multiIcon ? ' is-multi-selected' : ''}`,
          type: 'button',
          'data-icon-index': String(index),
          title: mapIconDisplayName(icon),
          style: {
            left: `${icon.x * 100}%`,
            top: `${icon.y * 100}%`,
            transform: mapIconTransform(icon),
          },
        });
        iconEl.appendChild(mapIconElement(icon.type, icon.size || 30, icon));
        iconEl.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (!editing) return;
          state.mapSelectedIcon = index;
          state.mapSelectedZone = null;
          state.mapSelectedWall = null;
          state.mapSelectedId = null;
          renderMap();
        });
        iconEl.addEventListener('pointerdown', (ev) => {
          if (!editing || ev.button !== 0) return;
          ev.preventDefault();
          ev.stopPropagation();
          if (ev.ctrlKey || ev.metaKey) {
            toggleMapMultiSelection(map, 'icon', icon, index);
            renderMap();
            return;
          }
          clearMapMultiSelection();
          state.mapSelectedIcon = index;
          let moved = false;
          const downAt = { clientX: ev.clientX, clientY: ev.clientY };
          const move = (moveEv) => {
            if (!moved && pointerDistance(downAt, moveEv) < 4) return;
            const point = snapElementCenter(snapElementToGrid(mapPoint(moveEv, canvas), map), map);
            const wallSnap = state.mapSnapMode === 'wall' ? nearestWallSnap(point, map) : null;
            icon.x = mapClamp(wallSnap ? wallSnap.x : point.x, 0.01, 0.99);
            icon.y = mapClamp(wallSnap ? wallSnap.y : point.y, 0.01, 0.99);
            iconEl.style.left = `${icon.x * 100}%`;
            iconEl.style.top = `${icon.y * 100}%`;
            state.mapCellPoint = { x: icon.x, y: icon.y };
            paintSnapGuide(wallSnap, map);
            state.mapDirty = true;
            moved = true;
          };
          const up = () => {
            window.removeEventListener('pointermove', move, true);
            window.removeEventListener('pointerup', up, true);
            state.mapCellPoint = null;
            clearSnapGuide();
            if (moved) commitMapHistory('Mover icono');
            renderMap();
          };
          window.addEventListener('pointermove', move, true);
          window.addEventListener('pointerup', up, true);
        });
        iconsLayer.appendChild(iconEl);

        if (editing && selectedIcon) {
          const controls = h('div', {
            class: 'est-map__iconcontrols',
            style: {
              left: `${icon.x * 100}%`,
              top: `${icon.y * 100}%`,
            },
          });
          const rotateHandle = h('button', {
            class: 'est-map__iconrotate',
            type: 'button',
            text: '↻',
            title: `Arrastrar para rotar · ${Math.round(icon.rotation || 0)}°`,
          });
          const rotateLeft = h('button', { class: 'est-map__iconctrl', type: 'button', text: '↺', title: 'Rotar −15° (Ctrl: −1°)' });
          const rotateRight = h('button', { class: 'est-map__iconctrl', type: 'button', text: '↻', title: 'Rotar +15° (Ctrl: +1°)' });
          const sizeDown = h('button', { class: 'est-map__iconctrl', type: 'button', text: '−', title: `Tamaño ${icon.size || 30}px` });
          const sizeUp = h('button', { class: 'est-map__iconctrl', type: 'button', text: '+', title: `Tamaño ${icon.size || 30}px` });
          const flipH = h('button', { class: `est-map__iconctrl${icon.flipX ? ' is-active' : ''}`, type: 'button', text: '⇋', title: 'Espejar horizontalmente (Flip H)' });
          const flipV = h('button', { class: `est-map__iconctrl${icon.flipY ? ' is-active' : ''}`, type: 'button', text: '⇅', title: 'Espejar verticalmente (Flip V)' });
          const resetIcon = h('button', { class: 'est-map__iconctrl', type: 'button', text: '⟲', title: 'Restablecer transformación' });
          const rotateBy = (delta) => {
            icon.rotation = mapClamp((icon.rotation || 0) + delta, -360, 360);
            state.mapDirty = true;
            commitMapHistory('Rotar icono');
            renderMap();
          };
          rotateLeft.addEventListener('click', (ev) => { ev.stopPropagation(); rotateBy(ev.ctrlKey || ev.metaKey ? -1 : -15); });
          rotateRight.addEventListener('click', (ev) => { ev.stopPropagation(); rotateBy(ev.ctrlKey || ev.metaKey ? 1 : 15); });
          const resizeBy = (delta) => {
            icon.size = mapClamp((icon.size || 30) + delta, 16, 120);
            state.mapDirty = true;
            commitMapHistory('Escalar icono');
            renderMap();
          };
          sizeDown.addEventListener('click', (ev) => { ev.stopPropagation(); resizeBy(-4); });
          sizeUp.addEventListener('click', (ev) => { ev.stopPropagation(); resizeBy(4); });
          const toggleFlip = (axis) => {
            icon[axis] = !icon[axis];
            state.mapDirty = true;
            commitMapHistory(axis === 'flipX' ? 'Flip horizontal de mueble' : 'Flip vertical de mueble');
            renderMap();
          };
          flipH.addEventListener('click', (ev) => { ev.stopPropagation(); toggleFlip('flipX'); });
          flipV.addEventListener('click', (ev) => { ev.stopPropagation(); toggleFlip('flipY'); });
          resetIcon.addEventListener('click', (ev) => {
            ev.stopPropagation();
            icon.rotation = 0;
            icon.size = 30;
            icon.flipX = false;
            icon.flipY = false;
            state.mapDirty = true;
            commitMapHistory('Restablecer transformación de mueble');
            renderMap();
          });
          rotateHandle.addEventListener('pointerdown', (ev) => {
            if (ev.button !== 0) return;
            ev.preventDefault();
            ev.stopPropagation();
            const canvasRect = canvas.getBoundingClientRect();
            const cx = canvasRect.left + icon.x * canvasRect.width;
            const cy = canvasRect.top + icon.y * canvasRect.height;
            const move = (moveEv) => {
              const angle = Math.atan2(moveEv.clientY - cy, moveEv.clientX - cx) * 180 / Math.PI + 90;
              icon.rotation = mapClamp(angle, -360, 360);
              iconEl.style.transform = mapIconTransform(icon);
              rotateHandle.title = `Rotación ${Math.round(icon.rotation)}°`;
              state.mapDirty = true;
            };
            const up = () => {
              window.removeEventListener('pointermove', move, true);
              window.removeEventListener('pointerup', up, true);
              commitMapHistory('Rotar icono');
              renderMap();
            };
            window.addEventListener('pointermove', move, true);
            window.addEventListener('pointerup', up, true);
          });
          controls.append(rotateHandle);
          iconsLayer.appendChild(controls);
        }
      });
    }
    canvas.appendChild(iconsLayer);

    const nodesLayer = h('div', { class: 'est-map__nodes' });
    applyLayerElement(nodesLayer, mapLayer(map, 'stations'));
    for (const entry of map.stations) {
      const station = mapStationById(map, entry.station_id);
      if (!station) continue;
      const status = statusOf(station);
      const live = state.live.get(String(station.id)) || null;
      const multiSelected = editing && mapMultiHas('station', entry);
      const selected = state.selectedIds.has(String(station.id))
        || (state.selectedIds.size === 0 && state.selectedId === String(station.id))
        || (editing && state.mapSelectedId === String(station.id))
        || multiSelected;
      const cafPending = pendingCafeteriaOrders(station).length;
      const node = h('button', {
        class: `est-map-node est-map-node--schematic est-map-node--${status}${selected ? ' is-selected' : ''}${multiSelected ? ' is-multi-selected' : ''}${visibleIds.has(String(station.id)) ? '' : ' is-dimmed'}${editing ? ' is-editing' : ''}`,
        type: 'button',
        'data-map-station': String(station.id),
        title: mapNodeTitle(station, live),
        style: {
          left: `${entry.x * 100}%`,
          top: `${entry.y * 100}%`,
          transform: mapPcTransform(entry),
        },
      });
      const rawName = stationName(station);
      const number = rawName.replace(/^[^0-9]*/i, '').replace(/\D/g, '') || rawName;
      const pcSvg = mapPcSvg(number);
      const pcNumberText = pcSvg.querySelector('text');
      if (pcNumberText) pcNumberText.setAttribute('transform', `rotate(${-(entry.rotation || 0)} 32 25)`);
      node.appendChild(pcSvg);
      if (cafPending) node.appendChild(h('span', { class: 'est-map-node__caf', text: `☕ ${cafPending}` }));
      node.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (state.suppressMapClick) { state.suppressMapClick = false; return; }
        if (editing) {
          state.mapSelectedId = String(station.id);
          state.mapSelectedZone = null;
          state.mapSelectedIcon = null;
          state.mapSelectedWall = null;
          renderMap();
          return;
        }
        const now = Date.now();
        const last = state.mapLastNodeClick;
        if (last && last.id === String(station.id) && now - last.at < 450) {
          state.mapLastNodeClick = null;
          openMapDetail(station);
          return;
        }
        state.mapLastNodeClick = { id: String(station.id), at: now };
        if (ev.ctrlKey || ev.metaKey || ev.shiftKey) {
          onCardClick(station, ev);
          return;
        }
        openMapDetail(station);
      });
      if (!editing) {
        // Arrastrar una PC sobre otra mueve la sesión (mismo mecanismo que las tarjetas).
        node.draggable = true;
        node.addEventListener('dragstart', (ev) => {
          state.dragStationId = String(station.id);
          try { ev.dataTransfer.setData('text/plain', String(station.id)); ev.dataTransfer.effectAllowed = 'move'; } catch (_e) { /* noop */ }
          node.classList.add('is-drag-source');
        });
        node.addEventListener('dragend', () => {
          state.dragStationId = null;
          node.classList.remove('is-drag-source');
          document.querySelectorAll('.is-drop-target').forEach((n) => n.classList.remove('is-drop-target'));
        });
        node.addEventListener('dragover', (ev) => {
          const sourceId = state.dragStationId;
          if (!sourceId || sourceId === String(station.id)) return;
          const source = state.stations.find((s) => String(s.id) === sourceId);
          if (!source || !canMoveSession(source, station)) return;
          ev.preventDefault();
          try { ev.dataTransfer.dropEffect = 'move'; } catch (_e) { /* noop */ }
          node.classList.add('is-drop-target');
        });
        node.addEventListener('dragleave', () => node.classList.remove('is-drop-target'));
        node.addEventListener('drop', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          node.classList.remove('is-drop-target');
          const sourceId = state.dragStationId;
          state.dragStationId = null;
          if (!sourceId || sourceId === String(station.id)) return;
          const source = state.stations.find((s) => String(s.id) === sourceId);
          if (source) void confirmMoveSession(source, station);
        });
      }
      node.addEventListener('dblclick', (ev) => {
        if (editing) return;
        ev.preventDefault();
        ev.stopPropagation();
        openMapDetail(station);
      });
      node.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const id = String(station.id);
        const alreadySelected = state.selectedIds.has(id)
          || (state.selectedIds.size === 0 && state.selectedId === id);
        if (!alreadySelected) selectStation(station);
        const multi = state.selectedIds.size > 1 && state.selectedIds.has(id);
        const baseDefs = multi ? multiActionDefs(selectedStations()) : actionDefs(station);
        const detailDef = {
          key: 'detail',
          label: 'Detalle',
          kind: 'ghost',
          title: 'Abrir el detalle de la estación',
          disabled: false,
          run: () => openMapDetail(station),
        };
        openStationMenu(station, null, baseDefs.concat([detailDef]), { x: ev.clientX, y: ev.clientY });
      });
      node.addEventListener('pointerdown', (ev) => {
        if (!editing || ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.ctrlKey || ev.metaKey) {
          toggleMapMultiSelection(map, 'station', entry);
          renderMap();
          return;
        }
        clearMapMultiSelection();
        const rect = canvas.getBoundingClientRect();
        state.mapSelectedId = String(station.id);
        state.mapSelectedZone = null;
        state.mapSelectedIcon = null;
        state.mapSelectedWall = null;
        let moved = false;
        const downAt = { clientX: ev.clientX, clientY: ev.clientY };
        const move = (moveEv) => {
          if (!moved && pointerDistance(downAt, moveEv) < 4) return;
          const raw = snapElementCenter(snapElementToGrid({
            x: mapClamp((moveEv.clientX - rect.left) / rect.width, 0, 1),
            y: mapClamp((moveEv.clientY - rect.top) / rect.height, 0, 1),
          }, map), map);
          const wallSnap = state.mapSnapMode === 'wall' ? nearestWallSnap(raw, map) : null;
          entry.x = mapClamp(wallSnap ? wallSnap.x : raw.x, 0.02, 0.98);
          entry.y = mapClamp(wallSnap ? wallSnap.y : raw.y, 0.03, 0.97);
          node.style.left = `${entry.x * 100}%`;
          node.style.top = `${entry.y * 100}%`;
          layoutHandles(node);
          state.mapCellPoint = { x: entry.x, y: entry.y };
          paintSnapGuide(wallSnap, map);
          state.mapDirty = true;
          moved = true;
        };
        const up = () => {
          window.removeEventListener('pointermove', move, true);
          window.removeEventListener('pointerup', up, true);
          state.mapCellPoint = null;
          clearSnapGuide();
          if (moved) commitMapHistory('Mover PC');
          renderMap();
        };
        window.addEventListener('pointermove', move, true);
        window.addEventListener('pointerup', up, true);
      });
      nodesLayer.appendChild(node);
    }
    canvas.appendChild(nodesLayer);
    viewport.appendChild(canvas);

    // Las herramientas de icono/pared se atienden en captura para que
    // ninguna ficha, zona o icono consuma el pointerdown.
    viewport.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || !editing) return;
      if (ev.shiftKey && !state.mapTool) {
        ev.preventDefault();
        ev.stopPropagation();
        const start = mapPoint(ev, canvas);
        const marquee = h('div', { class: 'est-map__marquee', 'aria-hidden': 'true' });
        canvas.appendChild(marquee);
        let moved = false;
        const move = (moveEv) => {
          const point = mapPoint(moveEv, canvas);
          const left = Math.min(start.x, point.x);
          const top = Math.min(start.y, point.y);
          const right = Math.max(start.x, point.x);
          const bottom = Math.max(start.y, point.y);
          marquee.style.left = `${left * 100}%`;
          marquee.style.top = `${top * 100}%`;
          marquee.style.width = `${(right - left) * 100}%`;
          marquee.style.height = `${(bottom - top) * 100}%`;
          moved = Math.abs(point.x - start.x) > 0.005 || Math.abs(point.y - start.y) > 0.005;
        };
        const up = (upEv) => {
          window.removeEventListener('pointermove', move, true);
          window.removeEventListener('pointerup', up, true);
          marquee.remove();
          if (!moved) { renderMap(); return; }
          const end = mapPoint(upEv, canvas);
          const left = Math.min(start.x, end.x);
          const top = Math.min(start.y, end.y);
          const right = Math.max(start.x, end.x);
          const bottom = Math.max(start.y, end.y);
          const keys = [];
          for (const entry of map.stations) {
            if (entry.x >= left && entry.x <= right && entry.y >= top && entry.y <= bottom) keys.push(`station:${entry.station_id}`);
          }
          for (const icon of map.icons) {
            if (icon.x >= left && icon.x <= right && icon.y >= top && icon.y <= bottom) keys.push(`icon:${map.icons.indexOf(icon)}`);
          }
          for (const zone of map.zones) {
            if (zone.x + zone.w >= left && zone.x <= right && zone.y + zone.h >= top && zone.y <= bottom) keys.push(`zone:${zone.id}`);
          }
          map.walls.forEach((wall, index) => {
            const b = mapEntryBounds('wall', wall);
            if (b.right >= left && b.left <= right && b.bottom >= top && b.top <= bottom) keys.push(`wall:${index}`);
          });
          state.mapMultiSelection = keys;
          state.mapSelectedZone = null;
          state.mapSelectedIcon = null;
          state.mapSelectedWall = null;
          state.mapSelectedId = null;
          renderMap();
        };
        window.addEventListener('pointermove', move, true);
        window.addEventListener('pointerup', up, true);
        return;
      }
      if (!schematic) return;
      if (state.mapTool === 'icon') {
        ev.preventDefault();
        ev.stopPropagation();
        const rawPoint = snapElementToGrid(mapPoint(ev, canvas), map);
        const wallSnap = state.mapSnapMode === 'wall' ? nearestWallSnap(rawPoint, map) : null;
        const point = wallSnap ? { x: wallSnap.x, y: wallSnap.y } : rawPoint;
        const placed = { type: state.mapIconType || 'bath', x: point.x, y: point.y, size: 30, rotation: 0 };
        if (placed.type === 'custom') {
          const custom = customIconById(state.mapCustomIconId);
          if (!custom) {
            state.mapTool = null;
            toast('Ese ícono propio ya no está disponible. Elegí otro.', 'warn');
            renderMap();
            return;
          }
          placed.icon_id = custom.id;
          placed.icon_url = custom.url;
          placed.name = custom.name;
        }
        map.icons.push(placed);
        state.mapSelectedIcon = map.icons.length - 1;
        state.mapSelectedId = null;
        state.mapSelectedZone = null;
        state.mapSelectedWall = null;
        state.mapCellPoint = null;
        state.mapDirty = true;
        commitMapHistory('Agregar icono');
        renderMap();
        if (wallSnap) {
          paintSnapGuide(wallSnap, map);
          setTimeout(clearSnapGuide, 900);
        }
        return;
      }
      if (state.mapTool === 'wall') {
        ev.preventDefault();
        ev.stopPropagation();
        const start = snapMapPoint(mapPoint(ev, canvas), map);
        const rectMode = state.mapWallMode === 'rect';
        const preview = rectMode
          ? svgNode('rect', {
            x: start.x * map.width, y: start.y * map.height, width: 0, height: 0,
            class: 'est-map__wall est-map__wall--rect is-preview',
            fill: 'none', stroke: 'currentColor', 'stroke-width': 2,
            'stroke-dasharray': '8 6', 'vector-effect': 'non-scaling-stroke',
          })
          : svgNode('line', {
            x1: start.x * map.width, y1: start.y * map.height,
            x2: start.x * map.width, y2: start.y * map.height,
            class: 'est-map__wall is-preview',
            stroke: 'currentColor', 'stroke-width': 2, 'stroke-dasharray': '8 6',
            'vector-effect': 'non-scaling-stroke',
          });
        svg.appendChild(preview);
        const move = (moveEv) => {
          const point = snapMapPoint(mapPoint(moveEv, canvas), map);
          if (rectMode) {
            preview.setAttribute('x', String(Math.min(start.x, point.x) * map.width));
            preview.setAttribute('y', String(Math.min(start.y, point.y) * map.height));
            preview.setAttribute('width', String(Math.abs(point.x - start.x) * map.width));
            preview.setAttribute('height', String(Math.abs(point.y - start.y) * map.height));
          } else {
            preview.setAttribute('x2', String(point.x * map.width));
            preview.setAttribute('y2', String(point.y * map.height));
          }
        };
        const up = (upEv) => {
          window.removeEventListener('pointermove', move, true);
          window.removeEventListener('pointerup', up, true);
          const end = snapMapPoint(mapPoint(upEv, canvas), map);
          preview.remove();
          if (Math.abs(end.x - start.x) > 0.01 || Math.abs(end.y - start.y) > 0.01) {
            if (rectMode && Math.abs(end.x - start.x) > 0.01 && Math.abs(end.y - start.y) > 0.01) {
              map.walls.push({ type: 'rect', x1: start.x, y1: start.y, x2: end.x, y2: end.y, width: 2, dashed: state.mapWallDashed !== false });
              commitMapHistory('Dibujar rectángulo');
            } else {
              map.walls.push({ type: 'line', x1: start.x, y1: start.y, x2: end.x, y2: end.y, width: 2 });
              commitMapHistory('Dibujar pared');
            }
            state.mapDirty = true;
          }
          renderMap();
        };
        window.addEventListener('pointermove', move, true);
        window.addEventListener('pointerup', up, true);
        return;
      }
      if (state.mapTool === 'door') {
        ev.preventDefault();
        ev.stopPropagation();
        const start = snapMapPoint(mapPoint(ev, canvas), map);
        const preview = svgNode('rect', {
          x: start.x * map.width, y: start.y * map.height, width: 0, height: 0,
          class: 'est-map__doorpreview',
          fill: 'transparent',
          stroke: 'var(--err)',
          'stroke-width': 1.5,
          'stroke-dasharray': '5 4',
          'vector-effect': 'non-scaling-stroke',
        });
        svg.appendChild(preview);
        const move = (moveEv) => {
          const point = snapMapPoint(mapPoint(moveEv, canvas), map);
          preview.setAttribute('x', String(Math.min(start.x, point.x) * map.width));
          preview.setAttribute('y', String(Math.min(start.y, point.y) * map.height));
          preview.setAttribute('width', String(Math.abs(point.x - start.x) * map.width));
          preview.setAttribute('height', String(Math.abs(point.y - start.y) * map.height));
          paintDoorPreview(svg, inflateCut({
            left: Math.min(start.x, point.x), top: Math.min(start.y, point.y),
            right: Math.max(start.x, point.x), bottom: Math.max(start.y, point.y),
          }, map), map);
        };
        const up = (upEv) => {
          window.removeEventListener('pointermove', move, true);
          window.removeEventListener('pointerup', up, true);
          const end = snapMapPoint(mapPoint(upEv, canvas), map);
          preview.remove();
          svg.querySelector('.est-map__doorcutpreview')?.remove();
          const rawCut = {
            left: Math.min(start.x, end.x),
            top: Math.min(start.y, end.y),
            right: Math.max(start.x, end.x),
            bottom: Math.max(start.y, end.y),
          };
          if (rawCut.right - rawCut.left > 0.005 || rawCut.bottom - rawCut.top > 0.005) {
            openDoorHole(inflateCut(rawCut, map));
          } else {
            renderMap();
          }
        };
        window.addEventListener('pointermove', move, true);
        window.addEventListener('pointerup', up, true);
        return;
      }
    }, true);

    // Si hay una selección explícita, su bbox tiene prioridad de arrastre.
    viewport.addEventListener('pointerdown', (ev) => {
      if (!editing || state.mapTool) return;
      startSelectedMapDrag(ev, map, canvas, viewport);
    }, true);

    // La capa activa tiene prioridad al hacer clic en el canvas.
    viewport.addEventListener('pointerdown', (ev) => {
      if (ev.__mapSelectedDrag) return;

      if (!editing || state.mapTool || ev.altKey || ev.button !== 0) return;
      if (ev.target.closest('.est-map__wallhandle, .est-map__zonehandle, .est-map__iconcontrols, .est-map__iconrotate, .est-map__zonedel')) return;
      const active = state.mapActiveLayer;
      if (!active) return;
      const targetLayer = elementLayerId(ev.target);
      if (targetLayer === active) return;
      const candidates = mapHitCandidates(ev.clientX, ev.clientY, map).filter((entry) => entry.layerId === active);
      if (!candidates.length) return;
      ev.preventDefault();
      ev.stopPropagation();
      selectMapLayerElement(map, candidates[0].layerId, candidates[0].key);
    }, true);

    // Alt+clic cicla entre elementos superpuestos, respetando capas visibles/desbloqueadas.
    viewport.addEventListener('pointerdown', (ev) => {
      if (ev.__mapSelectedDrag) return;
      if (!editing || state.mapTool || !ev.altKey || ev.button !== 0) return;
      if (ev.target.closest('.est-map__layerhandle')) return;
      const candidates = mapHitCandidates(ev.clientX, ev.clientY, map);
      if (!candidates.length) return;
      ev.preventDefault();
      ev.stopPropagation();
      const current = selectedMapElementKey();
      const currentIndex = candidates.findIndex((entry) => `${entry.layerId}:${entry.key}` === current);
      const next = candidates[(currentIndex + 1) % candidates.length];
      selectMapLayerElement(map, next.layerId, next.key);
    }, true);

    // Pan con arrastre del fondo (solo dentro del editor para evitar movimientos accidentales).
    viewport.addEventListener('pointerdown', (ev) => {
      if (!editing || ev.button !== 0) return;
      if (ev.target.closest('.est-map-node, .est-map__zone, .est-map__iconitem, button, input')) return;
      if (!state.mapView) return;
      ev.preventDefault();
      const start = { x: ev.clientX, y: ev.clientY, ox: state.mapView.offsetX, oy: state.mapView.offsetY };
      const move = (moveEv) => {
        state.mapView.offsetX = start.ox + (moveEv.clientX - start.x);
        state.mapView.offsetY = start.oy + (moveEv.clientY - start.y);
        applyMapCamera(canvas, zoomLabel);
      };
      const up = () => {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        saveMapCamera();
      };
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', up, true);
    });
    let cellRaf = 0;
    let cellRafEvent = null;
    viewport.addEventListener('pointermove', (ev) => {
      const point = mapPoint(ev, canvas);
      statusCoords.textContent = `Cursor: ${Math.round(point.x * map.width)}, ${Math.round(point.y * map.height)}`;
      cellRafEvent = ev;
      if (cellRaf) return;
      cellRaf = requestAnimationFrame(() => {
        cellRaf = 0;
        if (!viewport.isConnected) return;
        scheduleCellAtPointer(cellRafEvent || ev);
      });
    });
    viewport.addEventListener('pointerleave', () => {
      statusCoords.textContent = 'Cursor: —';
      state.mapCellPoint = null;
      hideCellOverlay();
    });
    viewport.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      mapZoom(ev.deltaY < 0 ? 1.12 : 0.89, viewport, canvas, zoomLabel, ev.clientX, ev.clientY);
      updateMapStatus();
    }, { passive: false });
    viewport.addEventListener('click', (ev) => {
      // El clic que cierra un marco de selección no debe borrarla.
      if (state.suppressMapClear) { state.suppressMapClear = false; return; }
      if (ev.target === viewport || ev.target === canvas || ev.target === bg || ev.target.closest('.est-map__bg')) {
        if (!editing) clearSelection();
      }
    });

    fitBtn.addEventListener('click', () => { fitMapCamera(viewport, map, canvas, zoomLabel); updateMapStatus(); });
    zoomOut.addEventListener('click', () => { mapZoom(0.85, viewport, canvas, zoomLabel); updateMapStatus(); });
    zoomIn.addEventListener('click', () => { mapZoom(1.18, viewport, canvas, zoomLabel); updateMapStatus(); });
    hundredBtn.addEventListener('click', () => {
      if (!state.mapView) state.mapView = { scale: 1, offsetX: 0, offsetY: 0 };
      mapZoom(1 / (state.mapView.scale || 1), viewport, canvas, zoomLabel);
      updateMapStatus();
    });
    gridBtn.addEventListener('click', () => {
      state.mapGridVisible = !state.mapGridVisible;
      saveMapGridVisible(state.mapGridVisible);
      renderMap();
    });
    editBtn.addEventListener('click', () => {
      state.mapEditing = !state.mapEditing;
      if (state.mapEditing) closeMapDetail();
      state.mapView = null;
      state.mapSelectedId = null;
      state.mapSelectedZone = null;
      state.mapSelectedIcon = null;
      state.mapSelectedWall = null;
      state.mapTool = null;
      if (state.mapEditing) ensureMapHistory();
      if (state.mapEditing && !map.background_url && map.style !== 'schematic') {
        map.style = 'schematic';
        state.mapDirty = true;
      }
      renderMap();
    });

    const editor = editing ? renderMapEditorToolbar(map, viewport, canvas) : null;
    const legend = h('div', { class: 'est-map__legend' },
      ...['available', 'in_use', 'paused', 'maintenance', 'offline'].map((status) =>
        h('span', { class: `est-map__legenditem est-map__legenditem--${status}` },
          h('i', { 'aria-hidden': 'true' }), mapStatusLabel(status))));
    const hint = h('span', { class: 'est-map__hint', text: editing
      ? (state.mapTool === 'wall'
        ? (state.mapWallMode === 'rect'
          ? 'Modo rectángulo: arrastrá para crear cuatro paredes unidas.'
          : 'Modo línea: arrastrá desde el punto inicial al final sobre el plano.')
        : (state.mapTool === 'door'
          ? 'Modo puerta: arrastrá un rectángulo sobre una pared para borrar esa sección.'
          : (state.mapTool === 'icon'
            ? 'Colocando mueble: hacé clic en el plano para insertarlo.'
            : 'Arrastrá PCs, zonas e iconos · doble clic en una zona para renombrarla · “Guardar mapa” persiste todo · Seleccionar celdas: elegí un área y creá zona o paredes.')))
      : 'Rueda para zoom · arrastrá el fondo para mover · doble clic en una PC libre para iniciar.' });

    if (editor) els.map.appendChild(editor);
    const statusCoords = h('span', { class: 'est-map__statusbar-item est-map__statusbar-item--coords', text: 'Cursor: —' });
    const statusZoom = h('span', { class: 'est-map__statusbar-item est-map__statusbar-item--zoom', text: 'Zoom: 100%' });
    const statusSelection = h('span', { class: 'est-map__statusbar-item est-map__statusbar-item--selection', text: 'Seleccionado: —' });
    const statusbar = h('div', { class: 'est-map__statusbar' }, statusCoords, statusZoom, statusSelection);
    const sidePanel = renderMapPropertiesPanel(map, editing);
    const mapRow = h('div', { class: 'est-map__maprow' }, viewport, sidePanel || null);
    els.map.append(bar, mapRow, h('div', { class: 'est-map__footer' }, legend, hint), statusbar);
    els.map.classList.toggle('is-map-editing', editing);
    els.map.classList.toggle('is-map-expanded', Boolean(state.mapExpanded));
    const mapScreenPage = document.getElementById('screen-estaciones');
    if (mapScreenPage && state.view === 'map') mapScreenPage.classList.toggle('est-page--map-editing', Boolean(editing));
    syncMapDetailClass();
    function updateMapStatus() {
      const zoom = Math.round(((state.mapView && state.mapView.scale) || 1) * 100);
      statusZoom.textContent = `Zoom: ${zoom}%`;
      const selected = mapSelectedDescriptor(map);
      statusSelection.textContent = selected ? `Seleccionado: ${selected.label} — ${selected.layer}` : 'Seleccionado: —';
    }
    updateMapStatus();

    viewport.addEventListener('dragover', (ev) => {
      if (!editing) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
      viewport.classList.add('is-dragover');
    });
    viewport.addEventListener('dragleave', () => viewport.classList.remove('is-dragover'));
    viewport.addEventListener('drop', (ev) => {
      if (!editing) return;
      ev.preventDefault();
      viewport.classList.remove('is-dragover');
      const iconType = ev.dataTransfer ? ev.dataTransfer.getData('application/x-est-map-icon') : '';
      if (iconType) {
        if (map.style !== 'schematic') {
          map.style = 'schematic';
          state.mapDirty = true;
        }
        const point = mapPoint(ev, canvas);
        map.icons.push({ type: iconType, x: point.x, y: point.y, size: 30 });
        state.mapSelectedIcon = map.icons.length - 1;
        state.mapTool = null;
        state.mapDragIcon = null;
        state.mapDirty = true;
        renderMap();
        return;
      }
      const stationId = ev.dataTransfer ? ev.dataTransfer.getData('text/plain') : '';
      if (!stationId) return;
      const point = mapPoint(ev, canvas);
      addMapStationPosition(stationId, point.x, point.y);
      renderMap();
    });
    const mapConfigured = state.config && Object.prototype.hasOwnProperty.call(state.config, 'station_map_json');
    const viewportWidth = viewport.clientWidth;
    const viewportHeight = viewport.clientHeight;
    const viewportChanged = !state.mapView
      || state.mapView.viewportWidth !== viewportWidth
      || state.mapView.viewportHeight !== viewportHeight;
    if (!state.mapView || viewportChanged ||
        (mapConfigured && (state.mapView.mapWidth !== map.width || state.mapView.mapHeight !== map.height))) {
      state.mapView = null;
      requestAnimationFrame(() => { fitMapCamera(viewport, map, canvas, zoomLabel); updateMapStatus(); });
    } else {
      applyMapCamera(canvas, zoomLabel);
    }
    updateMapStatus();
    if (state.mapEditing && state.mapDirty) {
      const save = els.map.querySelector('.est-map__editor .est-map__save');
      if (save) save.textContent = 'Guardar mapa *';
    }
    updateMapHistoryButtons();
    if (state.mapResizeObserver && typeof state.mapResizeObserver.disconnect === 'function') {
      try { state.mapResizeObserver.disconnect(); } catch (_) { /* noop */ }
    }
    state.mapResizeObserver = null;
    if (typeof ResizeObserver === 'function') {
      let observedWidth = viewport.clientWidth;
      let observedHeight = viewport.clientHeight;
      state.mapResizeObserver = new ResizeObserver(() => {
        if (!viewport.isConnected) return;
        const width = viewport.clientWidth;
        const height = viewport.clientHeight;
        const changed = Math.abs(width - observedWidth) > 32 || Math.abs(height - observedHeight) > 32;
        if (!changed) return;
        observedWidth = width;
        observedHeight = height;
        requestAnimationFrame(() => {
          if (!viewport.isConnected) return;
          // Al cambiar el tamaño de la ventana/panel, recentrar siempre. Antes
          // se conservaban offsets viejos y el mapa quedaba pegado a un borde.
          fitMapCamera(viewport, map, canvas, zoomLabel);
          updateMapStatus();
        });
      });
      state.mapResizeObserver.observe(viewport);
    }
  }

function renderMapPcQueue(map) {
    if (!state.mapPcQueuePrefLoaded) {
      state.mapPcQueuePrefLoaded = true;
      try { state.mapPcQueueOpen = localStorage.getItem('adm.map.pc_queue_open') === '1'; } catch (_) { /* privado */ }
    }
    const unplaced = state.stations.filter((station) => !map.stations.some((entry) => String(entry.station_id) === String(station.id)));
    const section = h('div', { class: 'est-map__pcqueue' });
    const header = h('button', {
      class: 'est-map__pcqueuehead', type: 'button',
      text: `PCs sin ubicar (${unplaced.length}) ${state.mapPcQueueOpen ? '▴' : '▾'}`,
      title: state.mapPcQueueOpen ? 'Colapsar la lista de PCs sin ubicar' : 'Expandir la lista de PCs sin ubicar',
      'aria-expanded': state.mapPcQueueOpen ? 'true' : 'false',
    });
    header.addEventListener('click', () => {
      state.mapPcQueueOpen = !state.mapPcQueueOpen;
      try { localStorage.setItem('adm.map.pc_queue_open', state.mapPcQueueOpen ? '1' : '0'); } catch (_) { /* privado */ }
      renderMap();
    });
    section.appendChild(header);
    if (!state.mapPcQueueOpen) return section;

    const findFreePoint = (index = 0) => {
      const cols = Math.max(2, Math.floor(map.width / 170));
      const rows = Math.max(2, Math.floor(map.height / 150));
      const total = cols * rows;
      const seed = (unplaced.length + index) % total;
      for (let step = 0; step < total; step += 1) {
        const slot = (seed + step) % total;
        const col = slot % cols;
        const row = Math.floor(slot / cols);
        const x = (col + 0.5) / cols;
        const y = (row + 0.5) / rows;
        if (!map.stations.some((entry) => Math.abs(entry.x - x) < 0.04 && Math.abs(entry.y - y) < 0.04)) return { x, y };
      }
      return { x: 0.5, y: 0.5 };
    };
    const placeQueued = (station) => {
      if (map.stations.some((entry) => String(entry.station_id) === String(station.id))) return;
      const point = findFreePoint();
      map.stations.push({ station_id: String(station.id), x: point.x, y: point.y, rotation: 0, scale: 1 });
      state.mapSelectedId = String(station.id);
      state.mapSelectedZone = null;
      state.mapSelectedIcon = null;
      state.mapSelectedWall = null;
      state.mapDirty = true;
      commitMapHistory('Ubicar PC');
      renderMap();
    };
    const search = h('input', { class: 'input est-map__pcqueuesearch', type: 'search', placeholder: 'Buscar PC por nombre o número…' });
    const list = h('div', { class: 'est-map__pcqueuelist' });
    const paint = () => {
      list.textContent = '';
      const term = search.value.trim().toLowerCase();
      const filtered = unplaced.filter((station) => !term || stationName(station).toLowerCase().includes(term));
      if (!filtered.length) {
        list.appendChild(h('span', { class: 'est-map__pcqueueempty', text: unplaced.length ? 'Sin coincidencias' : 'Todas las PCs están en el mapa' }));
        return;
      }
      for (const station of filtered) {
        const item = h('button', {
          class: 'est-map__pcqueueitem', type: 'button', draggable: 'true',
          title: `Ubicar ${stationName(station)} en el mapa`,
        }, h('span', { class: 'dot dot--ok', 'aria-hidden': 'true' }), h('span', { text: stationName(station) }));
        item.addEventListener('dragstart', (ev) => {
          ev.dataTransfer.setData('text/plain', String(station.id));
          ev.dataTransfer.effectAllowed = 'move';
        });
        item.addEventListener('click', () => placeQueued(station));
        list.appendChild(item);
      }
    };
    search.addEventListener('input', paint);
    paint();
    const allBtn = h('button', { class: 'btn btn--sm est-map__pcqueueall', type: 'button', text: 'Colocar todas', title: 'Ubicar todas las PCs pendientes automáticamente' });
    allBtn.disabled = !unplaced.length;
    allBtn.addEventListener('click', () => {
      if (!unplaced.length) return;
      const copy = unplaced.slice();
      const cols = Math.max(2, Math.floor(map.width / 170));
      const rows = Math.max(2, Math.floor(map.height / 150));
      copy.forEach((station, index) => {
        const slot = index % (cols * rows);
        const col = slot % cols;
        const row = Math.floor(slot / cols);
        map.stations.push({ station_id: String(station.id), x: (col + 0.5) / cols, y: (row + 0.5) / rows, rotation: 0, scale: 1 });
      });
      state.mapDirty = true;
      commitMapHistory('Ubicar todas las PCs');
      renderMap();
    });
    section.append(search, list, h('div', { class: 'est-map__pcqueuefoot' }, allBtn));
    return section;
  }

  function renderMapPalette(map) {
    const list = h('div', { class: 'est-map__palette' },
      h('span', { class: 'est-map__palettetitle', text: 'PC para ubicar' }));
    for (const station of state.stations) {
      const placed = Boolean(mapEntryFor(map, station.id));
      const item = h('div', {
        class: `est-map__paletteitem${placed ? ' is-placed' : ''}`,
        draggable: 'true',
        'data-map-palette': String(station.id),
        title: placed ? 'Ya está en el mapa; arrastrá para moverla' : 'Arrastrá esta PC al plano',
      },
      h('span', { class: 'dot dot--ok', 'aria-hidden': 'true' }),
      h('span', { text: stationName(station) }),
      placed ? h('span', { class: 'est-map__placed', text: '✓' }) : null);
      item.addEventListener('dragstart', (ev) => {
        ev.dataTransfer.setData('text/plain', String(station.id));
        ev.dataTransfer.effectAllowed = 'move';
      });
      list.appendChild(item);
    }
    return list;
  }

  /* ── barra de acciones de la estación seleccionada ─────────────────────── */

  function multiActionDefs(stations) {
    const defs = actionDefs(stations[0]);
    const canManage = can('estaciones');
    const some = (predicate) => stations.some((station) => predicate(statusOf(station), station));
    const batch = {
      pause: {
        label: 'Suspender / Mantenimiento',
        enabled: some((status) => status !== 'locked' && status !== 'maintenance' && status !== 'offline'),
        title: 'Suspender / poner en mantenimiento la selección',
        run: () => runBatchAction('suspend'),
      },
      resume: {
        label: 'Reanudar',
        enabled: some((status) => status === 'locked' || status === 'maintenance'),
        title: 'Reanudar la selección',
        run: () => runBatchAction('resume'),
      },
      cancel: {
        label: 'Cerrar sesión',
        enabled: some((status) => hasSession(status)),
        title: 'Cerrar sesión / detener la selección',
        run: () => runBatchAction('stop'),
      },
    };
    const visibleInBatch = new Set(['edit', 'shutdown', 'reboot', 'pause', 'resume', 'cancel', 'delete']);
    let batchPriority = 1;
    for (const def of defs) {
      def.disabled = true;
      def.priority = visibleInBatch.has(def.key) ? batchPriority++ : 80;
      def.title = 'No aplica a una selección múltiple';
      if (def.key === 'edit') {
        def.label = 'Editar en lote';
        def.disabled = !canManage;
        def.title = 'Editar los datos comunes de la selección';
        def.run = () => openBatchEdit();
      } else if (def.key === 'shutdown') {
        def.disabled = !canManage || !some((status) => status !== 'offline');
        def.title = 'Apagar todas las PCs seleccionadas que estén encendidas';
        def.run = () => runBatchAction('shutdown');
      } else if (def.key === 'reboot') {
        def.disabled = !canManage || !some((status) => status !== 'offline');
        def.title = 'Reiniciar las PCs seleccionadas';
        def.run = () => runBatchAction('reboot');
      } else if (def.key === 'update') {
        def.disabled = !canManage || !some((status, station) => isOnline(station));
        def.title = 'Enviar la última versión a las PCs seleccionadas';
        def.run = () => runBatchAction('update');
      } else if (def.key === 'delete') {
        def.disabled = !canManage;
        def.title = 'Eliminar las estaciones seleccionadas';
        def.run = () => runBatchAction('delete');
      } else if (batch[def.key]) {
        if (batch[def.key].label) def.label = batch[def.key].label;
        def.disabled = !canManage || !batch[def.key].enabled;
        def.title = batch[def.key].title;
        def.run = batch[def.key].run;
      }
    }
    return defs;
  }

  function renderSelection() {
    closeOverflowMenu();
    state.selection = null;
    if (state.marquee) return;
    if (!els.actions) return;
    const multi = state.selectedIds.size > 1;
    const stations = multi ? selectedStations() : [];
    const singleSelected = state.selectedIds.size === 1
      ? state.stations.find((item) => state.selectedIds.has(String(item.id))) || null
      : null;
    const station = multi ? stations[0] : (singleSelected || selectedStation());
    if (!station) {
      els.actions.hidden = true;
      els.actions.textContent = '';
      els.actions.classList.remove('est-selection--batch', 'is-open');
      state.overflowMenu = null;
      state.overflowAnchor = null;
      return;
    }
    els.actions.hidden = false;
    els.actions.textContent = '';
    els.actions.classList.toggle('est-selection--batch', multi);
    els.actions.classList.remove('is-open');

    const info = h('div', { class: 'est-selection__info' });
    if (multi) {
      info.appendChild(h('span', { class: 'est-selection__label', text: 'Selección' }));
      info.appendChild(h('strong', {
        class: 'est-selection__name',
        text: `${stations.length} seleccionada${stations.length === 1 ? '' : 's'}`,
      }));
    } else {
      info.appendChild(h('span', { class: 'est-selection__label', text: 'Seleccionada' }));
      info.appendChild(h('strong', { class: 'est-selection__name', text: stationName(station) }));
      info.appendChild(statusBadge(station));
      for (const flag of flagBadges(station)) info.appendChild(flag);
    }
    els.actions.appendChild(info);
    els.actions.appendChild(h('span', { class: 'est-selection__sep', 'aria-hidden': 'true' }));

    const buttons = h('div', { class: 'est-selection__buttons' });
    const defs = multi ? multiActionDefs(stations) : actionDefs(station);
    const actionButtons = [];
    // Separadores visuales entre grupos de acciones.
    const GROUP_STARTS = new Set(['shutdown', 'openAccount', 'files', 'edit']);
    for (const def of defs) {
      if (GROUP_STARTS.has(def.key) && buttons.childElementCount > 0) {
        const sep = h('span', { class: 'est-selection__groupsep', 'aria-hidden': 'true' });
        sep.dataset.decor = '1';
        buttons.appendChild(sep);
      }
      const btn = actionButton(def);
      actionButtons.push(btn);
      buttons.appendChild(btn);
    }

    const moreBtn = h('button', {
      class: 'btn btn--sm est-action est-selection__more',
      type: 'button',
      text: 'Más acciones ▾',
      title: 'Acciones que no entran en la fila',
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      hidden: true,
    });
    moreBtn.disabled = true;
    moreBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      toggleOverflowMenu();
    });
    buttons.appendChild(moreBtn);
    els.actions.appendChild(buttons);

    const menuContainer = h('div', {
      class: 'est-menu est-selection__menu',
      role: 'menu',
      'aria-label': 'Más acciones',
      hidden: true,
    });
    menuContainer.addEventListener('click', () => closeOverflowMenu(), true);
    els.actions.appendChild(menuContainer);

    state.selection = { station, defs, actionButtons, moreBtn, buttons, menuContainer };
    state.overflowMenu = menuContainer;
    state.overflowAnchor = moreBtn;
    scheduleSelectionRecalc(true);
  }

  /* ── barra de acciones: prioridad + overflow medido ────────────────────── */

  function selectionMeasurementSupported() {
    return typeof ResizeObserver !== 'undefined'
      && typeof window !== 'undefined'
      && typeof window.getComputedStyle === 'function'
      && els.actions
      && typeof els.actions.getBoundingClientRect === 'function';
  }

  function scheduleSelectionRecalc(immediate = false) {
    if (disposed) return;
    if (timers.selection) clearTimeout(timers.selection);
    timers.selection = setTimeout(() => {
      timers.selection = null;
      recalcSelectionOverflow();
    }, immediate ? 0 : 80);
  }

  function recalcSelectionOverflow() {
    if (disposed) return;
    const current = state.selection;
    if (!current) return;
    closeOverflowMenu();

    // Restaurar todos los botones inline (en su orden visual) antes de medir.
    for (const btn of current.actionButtons) {
      if (btn.parentNode !== current.buttons) current.buttons.insertBefore(btn, current.moreBtn);
    }
    current.menuContainer.textContent = '';
    current.moreBtn.hidden = false;
    current.moreBtn.disabled = false;

    if (!selectionMeasurementSupported()) {
      // Entorno sin medición (tests/WebView antiguo): todos inline, sin menú.
      current.moreBtn.hidden = true;
      current.moreBtn.disabled = true;
      return;
    }

    const bar = els.actions;
    const barStyle = window.getComputedStyle(bar);
    const paddingLeft = parseFloat(barStyle.paddingLeft) || 0;
    const paddingRight = parseFloat(barStyle.paddingRight) || 0;
    const barGap = parseFloat(barStyle.columnGap || barStyle.gap) || 0;
    const innerWidth = bar.clientWidth - paddingLeft - paddingRight;
    if (!(innerWidth > 0)) {
      current.moreBtn.hidden = true;
      current.moreBtn.disabled = true;
      return;
    }

    const info = bar.querySelector('.est-selection__info');
    const sep = bar.querySelector('.est-selection__sep');
    const infoWidth = info ? info.getBoundingClientRect().width : 0;
    const sepWidth = sep ? sep.getBoundingClientRect().width : 0;
    const base = infoWidth + sepWidth + barGap * 2;

    const buttonsStyle = window.getComputedStyle(current.buttons);
    const buttonGap = parseFloat(buttonsStyle.columnGap || buttonsStyle.gap) || 0;
    const widths = current.actionButtons.map((btn) => btn.getBoundingClientRect().width);
    const moreWidth = current.moreBtn.getBoundingClientRect().width || current.moreBtn.offsetWidth || 0;

    const items = current.actionButtons.map((btn, index) => ({
      btn,
      width: widths[index] || 0,
      priority: actionPriority(current.defs[index]),
    }));
    const totalWithGaps = (list) => list.reduce((sum, item) => sum + item.width, 0)
      + buttonGap * Math.max(0, list.length - 1);

    if (base + totalWithGaps(items) <= innerWidth) {
      current.moreBtn.hidden = true;
      current.moreBtn.disabled = true;
      current.moreBtn.setAttribute('aria-expanded', 'false');
      return;
    }

    const available = innerWidth - base - moreWidth - buttonGap;
    const toOverflow = [];

    if (!(available > 0)) {
      toOverflow.push(...items);
    } else {
      const chosen = items.slice();
      while (chosen.length && totalWithGaps(chosen) > available + 0.5) {
        let worstIndex = 0;
        for (let index = 1; index < chosen.length; index += 1) {
          if (chosen[index].priority > chosen[worstIndex].priority) worstIndex = index;
        }
        const [removed] = chosen.splice(worstIndex, 1);
        toOverflow.push(removed);
      }
    }

    // El menú conserva el orden por prioridad (más importante primero).
    toOverflow.sort((a, b) => a.priority - b.priority);
    for (const item of toOverflow) current.menuContainer.appendChild(item.btn);

    const hasOverflow = toOverflow.length > 0;
    current.moreBtn.hidden = !hasOverflow;
    current.moreBtn.disabled = !hasOverflow;
    current.moreBtn.setAttribute('aria-expanded', 'false');
  }

  function toggleOverflowMenu() {
    const current = state.selection;
    if (!current || current.moreBtn.hidden || current.moreBtn.disabled) return;
    if (state.overflowOpen) closeOverflowMenu();
    else openOverflowMenu();
  }

  function openOverflowMenu() {
    const current = state.selection;
    if (!current || !current.menuContainer.children.length) return;
    closeMenu();
    closeClientResults();
    current.menuContainer.hidden = false;
    current.menuContainer.style.visibility = 'hidden';
    positionMenu(current.menuContainer, current.moreBtn);
    current.menuContainer.style.visibility = '';
    state.overflowOpen = true;
    current.moreBtn.setAttribute('aria-expanded', 'true');
  }

  function closeOverflowMenu() {
    const current = state.selection;
    if (current && current.menuContainer) {
      current.menuContainer.hidden = true;
      current.menuContainer.style.visibility = '';
      current.moreBtn.setAttribute('aria-expanded', 'false');
    }
    state.overflowOpen = false;
  }

  /* ── selección ─────────────────────────────────────────────────────────── */

  function syncMapDetailClass() {
    const page = document.getElementById('screen-estaciones');
    if (!page) return;
    page.classList.toggle('est-page--map-detail-open', Boolean(state.view === 'map' && state.mapDetailOpen));
  }

  function renderMapDetailFallback(station, message) {
    if (!els.detail) return;
    els.detail.hidden = false;
    els.detail.textContent = '';
    const close = h('button', { class: 'btn btn--ghost btn--sm est-detail__close', type: 'button', text: '✕', 'aria-label': 'Cerrar detalle' });
    close.addEventListener('click', () => closeMapDetail());
    const retry = h('button', { class: 'btn btn--sm', type: 'button', text: 'Reintentar' });
    retry.addEventListener('click', async () => {
      try {
        await load();
        openMapDetail(station);
      } catch (err) {
        renderMapDetailFallback(station, errorText(err));
      }
    });
    els.detail.append(
      h('div', { class: 'est-detail__head' },
        h('div', { class: 'est-detail__headtext' }, h('h3', { class: 'est-detail__name', text: stationName(station) })),
        close),
      h('p', { class: 'est-note', text: message || 'Cargando detalle de la sesión…' }),
      retry,
    );
  }

  function openMapDetail(station) {
    if (!station) return;
    clearMapDragGhosts();
    state.mapDetailOpen = true;
    syncMapDetailClass();
    if (els.detail) els.detail.hidden = false;
    let failed = null;
    try {
      selectStation(station);
      renderDetail(true);
    } catch (err) {
      failed = err;
    }
    if (!els.detail) return;
    if (failed || !els.detail.textContent.trim()) {
      renderMapDetailFallback(station, failed ? errorText(failed) : 'No se pudo cargar el detalle. Probá reintentar.');
    }
  }

  function closeMapDetail() {
    clearMapDragGhosts();
    state.mapDetailOpen = false;
    syncMapDetailClass();
    if (els.detail) {
      els.detail.hidden = true;
      els.detail.textContent = '';
    }
    state.detailSig = null;
  }

  function selectStation(station, options = {}) {
    const nextId = station ? String(station.id) : null;
    const changed = state.selectedId !== nextId;
    state.selectedId = nextId;
    if (!options.keepSelection) {
      state.selectedIds = new Set(nextId ? [nextId] : []);
      state.lastSelectedId = nextId;
    }
    if (changed) {
      state.startForm = defaultStartForm();
      state.quickPrices = { key: null, loading: false, error: null, values: new Map() };
      state.effectiveTariffs = new Map();
      state.detailSig = null;
      state.detailLiveRefs = null;
    }
    if (options.tab) state.detailTab = options.tab;
    closeMenu();
    highlightSelection();
    renderSelection();
    renderDetail(true);
    if (nextId && state.detailTab === 'history') loadLogs(nextId);
  }

  function highlightSelection() {
    document.querySelectorAll('.est-map-node').forEach((node) => {
      const id = node.getAttribute('data-map-station');
      const on = id && (state.selectedIds.has(id) || (state.selectedIds.size === 0 && state.selectedId === id));
      node.classList.toggle('is-selected', Boolean(on));
    });
    if (els.grid) {
      for (const card of Array.from(els.grid.children)) {
        const id = card.getAttribute('data-id');
        const on = state.selectedIds.has(id)
          || (state.selectedIds.size === 0 && id === state.selectedId);
        card.classList.toggle('is-selected', on);
        card.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
    if (els.map) {
      for (const node of Array.from(els.map.querySelectorAll('.est-map-node'))) {
        const id = node.getAttribute('data-map-station');
        const on = state.selectedIds.has(id) || (state.selectedIds.size === 0 && id === state.selectedId);
        node.classList.toggle('is-selected', on);
      }
    }
    if (els.list) {
      for (const row of Array.from(els.list.querySelectorAll('tbody tr'))) {
        const id = row.getAttribute('data-id');
        const on = state.selectedIds.has(id)
          || (state.selectedIds.size === 0 && id === state.selectedId);
        row.classList.toggle('is-selected', on);
        row.setAttribute('aria-selected', on ? 'true' : 'false');
      }
    }
    syncBatchBar();
  }

  function selectedStations() {
    if (!state.selectedIds.size) return [];
    return state.stations.filter((station) => state.selectedIds.has(String(station.id)));
  }

  function syncBatchBar() {
    if (!els.actions) return;
    const multi = state.selectedIds.size > 1;
    els.actions.classList.toggle('est-selection--batch', multi);
    if (!multi) els.actions.classList.remove('is-open');
  }

  function clearSelection() {
    if (state.view === 'map' && state.mapDetailOpen) closeMapDetail();
    if (state.marquee && state.marquee.el) state.marquee.el.remove();
    state.marquee = null;
    state.selectedIds.clear();
    state.selectedId = null;
    state.lastSelectedId = null;
    state.detailSig = null;
    state.detailLiveRefs = null;
    highlightSelection();
    renderSelection();
    renderDetail(true);
    if (state.view === 'map' && !state.mapEditing) renderMap();
  }

  function onCardClick(station, ev) {
    if (state.suppressClick) {
      state.suppressClick = false;
      return;
    }
    if (ev) {
      ev.preventDefault();
      ev.stopPropagation();
    }
    const id = String(station.id);
    const visible = filteredStations();
    if (ev && ev.shiftKey && state.lastSelectedId) {
      const anchor = visible.findIndex((item) => String(item.id) === String(state.lastSelectedId));
      const current = visible.findIndex((item) => String(item.id) === id);
      if (anchor !== -1 && current !== -1) {
        const from = Math.min(anchor, current);
        const to = Math.max(anchor, current);
        for (let index = from; index <= to; index += 1) state.selectedIds.add(String(visible[index].id));
        selectStation(station, { keepSelection: true });
        return;
      }
    }
    if (ev && (ev.ctrlKey || ev.metaKey)) {
      if (state.selectedIds.has(id)) {
        state.selectedIds.delete(id);
        if (state.selectedId === id) {
          const next = selectedStations()[0] || null;
          if (next) selectStation(next, { keepSelection: true });
          else clearSelection();
          return;
        }
        highlightSelection();
        renderSelection();
        renderDetail(state.selectedId !== null);
        return;
      }
      state.selectedIds.add(id);
      state.lastSelectedId = id;
      selectStation(station, { keepSelection: true });
      return;
    }
    state.selectedIds = new Set([id]);
    state.lastSelectedId = id;
    selectStation(station);
  }

  function marqueeRect(a, b) {
    return {
      left: Math.min(a.x, b.x),
      top: Math.min(a.y, b.y),
      right: Math.max(a.x, b.x),
      bottom: Math.max(a.y, b.y),
    };
  }

  function intersects(a, b) {
    return !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom);
  }

  function cancelMarquee() {
    const marquee = state.marquee;
    if (!marquee) return;
    window.removeEventListener('pointermove', onMarqueePointerMove, true);
    window.removeEventListener('pointerup', onMarqueePointerUp, true);
    window.removeEventListener('pointercancel', onMarqueePointerCancel, true);
    try {
      if (els.grid && els.grid.hasPointerCapture && els.grid.hasPointerCapture(marquee.pointerId)) {
        els.grid.releasePointerCapture(marquee.pointerId);
      }
    } catch (_) { /* sin captura */ }
    marquee.el.remove();
    document.body.style.userSelect = marquee.previousUserSelect;
    document.body.classList.remove('est-selecting');
    if (els.grid) els.grid.classList.remove('is-selecting');
    state.selectedIds = new Set(marquee.originalSelection || []);
    state.marquee = null;
    highlightSelection();
    renderSelection();
  }

  function updateMarqueeGeometry(ev) {
    const marquee = state.marquee;
    if (!marquee || !els.grid) return;
    const gridRect = els.grid.getBoundingClientRect();
    const left = Math.min(marquee.startX, ev.clientX) - gridRect.left + els.grid.scrollLeft;
    const top = Math.min(marquee.startY, ev.clientY) - gridRect.top + els.grid.scrollTop;
    const width = Math.abs(ev.clientX - marquee.startX);
    const height = Math.abs(ev.clientY - marquee.startY);
    marquee.el.style.left = `${left}px`;
    marquee.el.style.top = `${top}px`;
    marquee.el.style.width = `${width}px`;
    marquee.el.style.height = `${height}px`;
  }

  function onGridPointerDown(ev) {
    if (ev.button !== 0 || state.view === 'list' || state.view === 'map' || !els.grid) return;
    if (ev.pointerType === 'touch') return;
    const target = ev.target;
    const insideCard = target && target.closest ? target.closest('.est-card') : null;
    const insideInteractive = target && target.closest
      ? target.closest('button, a, input, select, textarea, label')
      : null;
    const startOverCard = Boolean(insideCard) && !insideInteractive;
    const modifier = ev.altKey || state.spaceDown;
    if (insideCard && !modifier) return;
    if (!insideCard && insideInteractive) return;
    if (state.marquee) return;

    ev.preventDefault();
    ev.stopPropagation();
    const overlay = document.createElement('div');
    overlay.className = 'est-marquee';
    els.grid.appendChild(overlay);
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';
    document.body.classList.add('est-selecting');
    els.grid.classList.add('is-selecting');
    try { els.grid.setPointerCapture(ev.pointerId); } catch (_) { /* sin captura */ }

    state.marquee = {
      pointerId: ev.pointerId,
      startX: ev.clientX,
      startY: ev.clientY,
      base: (ev.ctrlKey || ev.metaKey) ? new Set(state.selectedIds) : new Set(),
      originalSelection: new Set(state.selectedIds),
      el: overlay,
      moved: false,
      startOverCard,
      previousUserSelect,
    };
    updateMarqueeGeometry(ev);
    window.addEventListener('pointermove', onMarqueePointerMove, true);
    window.addEventListener('pointerup', onMarqueePointerUp, true);
    window.addEventListener('pointercancel', onMarqueePointerCancel, true);
  }

  function onMarqueePointerMove(ev) {
    const marquee = state.marquee;
    if (!marquee || !els.grid) return;
    if (ev.pointerId !== undefined && ev.pointerId !== marquee.pointerId) return;
    const distance = Math.abs(ev.clientX - marquee.startX) + Math.abs(ev.clientY - marquee.startY);
    if (!marquee.moved && distance < 3) return;
    marquee.moved = true;
    if (ev.cancelable) ev.preventDefault();
    updateMarqueeGeometry(ev);
    const dragRect = {
      left: Math.min(marquee.startX, ev.clientX),
      top: Math.min(marquee.startY, ev.clientY),
      right: Math.max(marquee.startX, ev.clientX),
      bottom: Math.max(marquee.startY, ev.clientY),
    };
    const next = new Set(marquee.base);
    for (const card of Array.from(els.grid.querySelectorAll('.est-card'))) {
      const box = card.getBoundingClientRect();
      if (intersects(dragRect, { left: box.left, top: box.top, right: box.right, bottom: box.bottom })) {
        next.add(card.getAttribute('data-id'));
      }
    }
    state.selectedIds = next;
    highlightSelection();
    renderSelection();
  }

  function finishMarquee(select) {
    const marquee = state.marquee;
    if (!marquee) return;
    window.removeEventListener('pointermove', onMarqueePointerMove, true);
    window.removeEventListener('pointerup', onMarqueePointerUp, true);
    window.removeEventListener('pointercancel', onMarqueePointerCancel, true);
    try {
      if (els.grid && els.grid.hasPointerCapture && els.grid.hasPointerCapture(marquee.pointerId)) {
        els.grid.releasePointerCapture(marquee.pointerId);
      }
    } catch (_) { /* sin captura */ }
    marquee.el.remove();
    document.body.style.userSelect = marquee.previousUserSelect;
    document.body.classList.remove('est-selecting');
    if (els.grid) els.grid.classList.remove('is-selecting');
    state.marquee = null;
    if (marquee.moved) {
      if (select) {
        state.suppressNextClick = true;
        state.selectedId = null;
        state.detailSig = null;
        state.detailLiveRefs = null;
      } else {
        state.selectedIds = new Set(marquee.originalSelection || []);
      }
    }
    highlightSelection();
    renderSelection();
    if (select) renderDetail(true);
  }

  function onMarqueePointerUp(ev) {
    const marquee = state.marquee;
    if (!marquee) return;
    if (ev.pointerId !== undefined && ev.pointerId !== marquee.pointerId) return;
    finishMarquee(true);
  }

  function onMarqueePointerCancel(ev) {
    const marquee = state.marquee;
    if (!marquee) return;
    if (ev.pointerId !== undefined && ev.pointerId !== marquee.pointerId) return;
    finishMarquee(false);
  }

  function onSuppressClick(ev) {
    if (!state.suppressNextClick) return;
    state.suppressNextClick = false;
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
  }

  function onMarqueeBlur() {
    if (state.marquee) finishMarquee(false);
  }

  function onGridClick(ev) {
    if (!els.grid || state.marquee) return;
    const target = ev.target;
    if (target && target.closest && target.closest('.est-card')) return;
    if (target && target.closest && target.closest('button, a, input, select, textarea')) return;
    if (state.suppressClick) {
      state.suppressClick = false;
      return;
    }
    clearSelection();
  }

  function isTypingTarget(target) {
    if (!target || !target.tagName) return false;
    const tag = String(target.tagName).toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target.isContentEditable);
  }

  function visibleStationIds() {
    return filteredStations().map((station) => String(station.id));
  }

  function selectAllVisible() {
    const ids = visibleStationIds();
    state.selectedIds = new Set(ids);
    if (!ids.length) {
      clearSelection();
      return;
    }
    state.lastSelectedId = ids[ids.length - 1];
    if (!state.selectedId || !state.selectedIds.has(String(state.selectedId))) {
      state.selectedId = ids[0];
    }
    const station = state.stations.find((item) => String(item.id) === String(state.selectedId)) || null;
    highlightSelection();
    renderSelection();
    syncBatchBar();
    renderDetail(station);
  }

  function onDocumentKeydown(ev) {
    if (ev.defaultPrevented) return;
    if (isTypingTarget(ev.target)) return;
    if (document.querySelector('.dialog')) return;
    if (ev.key === 'Escape') {
      if (state.view === 'map' && state.mapEditing && state.mapTool) {
        ev.preventDefault();
        state.mapTool = null;
        renderMap();
        return;
      }
      if (state.marquee) {
        cancelMarquee();
        return;
      }
      if (state.selectedIds.size || state.selectedId) {
        ev.preventDefault();
        clearSelection();
      }
      return;
    }
    if ((ev.ctrlKey || ev.metaKey) && String(ev.key).toLowerCase() === 'a') {
      ev.preventDefault();
      selectAllVisible();
    }
  }

  function toggleBatchMenu(force) {
    if (!els.batchbar) return;
    const open = force === undefined ? !els.batchbar.classList.contains('is-open') : Boolean(force);
    els.batchbar.classList.toggle('is-open', open);
    if (els.batchMore) els.batchMore.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function batchSummaryText(label, results) {
    const ok = results.filter((item) => item.ok).length;
    const fail = results.length - ok;
    return `${label}: ${ok} ok · ${fail} con error`;
  }

  async function runBatchAction(action) {
    const stations = selectedStations();
    if (!stations.length) return;
    if (!can('estaciones')) {
      toast('Requiere permiso: estaciones', 'err');
      return;
    }
    const labelMap = {
      shutdown: 'Apagar',
      reboot: 'Reiniciar',
      suspend: 'Suspender / Mantenimiento',
      resume: 'Reanudar',
      stop: 'Cerrar sesión',
      delete: 'Eliminar',
      update: 'Actualizar cliente',
    };
    if (action === 'delete') {
      const ok = await askConfirm({
        title: 'Eliminar estaciones',
        text: `Vas a eliminar ${stations.length} estación${stations.length === 1 ? '' : 'es'}. Esta acción no se puede deshacer.`,
        ok: 'Eliminar',
      });
      if (!ok) return;
    }
    const results = await Promise.all(stations.map(async (station) => {
      try {
        if (action === 'shutdown') {
          await api.post(`/stations/${encodeURIComponent(String(station.id))}/shutdown`);
        } else if (action === 'suspend') {
          await api.post(`/stations/${encodeURIComponent(String(station.id))}/lock`);
        } else if (action === 'resume') {
          await api.post(`/stations/${encodeURIComponent(String(station.id))}/unlock`);
        } else if (action === 'stop') {
          const sid = sessionIdOf(station);
          if (sid === null) throw new Error('Sin sesión activa');
          await api.post(`/stations/sessions/${encodeURIComponent(String(sid))}/cancel`);
        } else if (action === 'delete') {
          await api.del(`/stations/${encodeURIComponent(String(station.id))}`);
        } else if (action === 'reboot') {
          await api.post(`/stations/${encodeURIComponent(String(station.id))}/reboot`);
        } else if (action === 'update') {
          await api.post(`/stations/${encodeURIComponent(String(station.id))}/update-client`);
        } else {
          throw new Error('Acción no soportada');
        }
        return { station, ok: true };
      } catch (err) {
        return { station, ok: false, error: errorText(err) };
      }
    }));
    const summary = batchSummaryText(labelMap[action] || 'Acción', results);
    const failed = results.filter((item) => !item.ok);
    toast(summary, failed.length ? 'err' : 'ok');
    if (failed.length) console.warn('[estaciones] errores en lote', failed);
    await load();
    clearSelection();
  }

  async function openBatchEdit() {
    const stations = selectedStations();
    if (!stations.length) return;
    if (!can('estaciones')) {
      toast('Requiere permiso: estaciones', 'err');
      return;
    }
    try { await loadGroups(); } catch (_) { /* sin grupos */ }
    const typeSelect = h('select', { class: 'input', id: 'est-batch-type' });
    typeSelect.appendChild(h('option', { value: '', text: 'Sin cambios' }));
    for (const type of STATION_TYPES) typeSelect.appendChild(h('option', { value: type.value, text: type.label }));
    const groupSelect = h('select', { class: 'input', id: 'est-batch-group' });
    groupSelect.appendChild(h('option', { value: 'same', text: 'Sin cambios' }));
    groupSelect.appendChild(h('option', { value: '', text: 'Sin grupo' }));
    for (const group of state.groups) groupSelect.appendChild(h('option', { value: String(group.id), text: group.name }));
    const nameInput = h('input', {
      class: 'input', id: 'est-batch-name', type: 'text', maxlength: '18', placeholder: 'Opcional: prefijo o nombre base',
      autocomplete: 'off', spellcheck: 'false',
    });
    const statusSelect = h('select', { class: 'input', id: 'est-batch-status' });
    for (const [value, label] of [['same', 'Sin cambios'], ['available', 'Disponible'], ['maintenance', 'Mantenimiento'], ['offline', 'Apagada']]) {
      statusSelect.appendChild(h('option', { value, text: label }));
    }
    const activeSelect = h('select', { class: 'input', id: 'est-batch-active' });
    for (const [value, label] of [['same', 'Sin cambios'], ['active', 'Activar'], ['inactive', 'Desactivar']]) {
      activeSelect.appendChild(h('option', { value, text: label }));
    }
    const note = h('p', { class: 'est-note', role: 'alert' });
    const form = h('div', { class: 'est-stationform' },
      stationFormField('Tipo', typeSelect),
      stationFormField('Grupo', groupSelect),
      stationFormField('Nombre base / prefijo', nameInput),
      stationFormField('Estado', statusSelect),
      stationFormField('Activar / desactivar', activeSelect),
      h('p', { class: 'est-note', text: `Se aplicará a ${stations.length} estación${stations.length === 1 ? '' : 'es'}. Si usás prefijo con varias PCs se numera automáticamente.` }),
      note,
    );
    openModal({
      title: 'Editar estaciones en lote',
      subtitle: `${stations.length} estación${stations.length === 1 ? '' : 'es'} seleccionada${stations.length === 1 ? '' : 's'}`,
      width: 'min(540px, calc(100vw - 48px))',
      build(body) {
        body.appendChild(form);
        setTimeout(() => { try { nameInput.focus(); } catch (_) { /* sin foco */ } }, 30);
      },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close() },
        {
          label: `Aplicar a ${stations.length}`,
          kind: 'primary',
          onClick: async (close) => {
            const prefix = nameInput.value.trim();
            const type = typeSelect.value;
            const group = groupSelect.value;
            const status = statusSelect.value;
            const active = activeSelect.value;
            note.textContent = '';
            const results = await Promise.all(stations.map(async (station, index) => {
              try {
                const nextName = prefix
                  ? (stations.length > 1 ? `${prefix} ${index + 1}` : prefix).slice(0, 24)
                  : station.name;
                if (!nextName || nextName.length < 2) throw new Error('Nombre inválido');
                const payload = {
                  name: nextName,
                  station_type: type || station.station_type,
                  ip_address: station.ip_address || null,
                  mac_address: station.mac_address || null,
                  rate_per_hour: num(station.rate_per_hour) || 0,
                  group_id: group === 'same'
                    ? (station.group_id === undefined ? null : station.group_id)
                    : (group === '' ? null : Number(group)),
                };
                await api.put(`/stations/${encodeURIComponent(String(station.id))}`, payload);
                if (active === 'active') await api.post(`/stations/${encodeURIComponent(String(station.id))}/unlock`);
                else if (active === 'inactive') await api.post(`/stations/${encodeURIComponent(String(station.id))}/shutdown`);
                if (status === 'available') await api.post(`/stations/${encodeURIComponent(String(station.id))}/unlock`);
                else if (status === 'maintenance') await api.post(`/stations/${encodeURIComponent(String(station.id))}/lock`);
                else if (status === 'offline') await api.post(`/stations/${encodeURIComponent(String(station.id))}/shutdown`);
                return { station, ok: true };
              } catch (err) {
                return { station, ok: false, error: errorText(err) };
              }
            }));
            const failed = results.filter((item) => !item.ok);
            toast(batchSummaryText('Edición en lote', results), failed.length ? 'err' : 'ok');
            close();
            await load();
            clearSelection();
          },
        },
      ],
    });
  }

  function selectAndFocusGeneral(station) {
    selectStation(station, { tab: 'general' });
  }

  /* ── panel de detalle ──────────────────────────────────────────────────── */

  function appendRow(container, label, value) {
    container.appendChild(h('div', { class: 'est-row' },
      h('span', { class: 'est-row__label', text: label }),
      h('span', { class: 'est-row__value', text: value === null || value === undefined || value === '' ? '—' : String(value) }),
    ));
  }

  function appendRowNode(container, label, node) {
    container.appendChild(h('div', { class: 'est-row' },
      h('span', { class: 'est-row__label', text: label }),
      h('span', { class: 'est-row__value' }, node),
    ));
  }

  function detailSignature(station) {
    if (!station) return '';
    return [
      station.id,
      statusOf(station),
      sessionIdOf(station) === null ? '' : sessionIdOf(station),
      num(station.session_minutes_limit) === null ? '' : num(station.session_minutes_limit),
      num(station.session_money_limit) === null ? '' : num(station.session_money_limit),
      num(station.rate_per_hour) === null ? '' : num(station.rate_per_hour),
      str(station.started_at),
      stationName(station),
      groupKeyOf(station),
      stationTypeLabel(station),
      isOnline(station) ? '1' : '0',
      isVip(station) ? '1' : '0',
      isReserved(station) ? '1' : '0',
      alertReasonsOf(station).join(','),
      state.detailTab,
      state.pickedClient ? clientDisplayName(state.pickedClient) : '',
      state.tariffs.length,
      state.configAt,
    ].join('|');
  }

  function renderDetail(force = false) {
    if (!els.detail) return;
    const station = selectedStation();
    if (!station) {
      els.detail.hidden = true;
      els.detail.textContent = '';
      state.detailSig = null;
      state.detailLiveRefs = null;
      return;
    }
    els.detail.hidden = false;
    const signature = detailSignature(station);
    if (!force && signature === state.detailSig) {
      attachDetailLive();
      return;
    }
    state.detailSig = signature;
    els.detail.textContent = '';
    els.detail.appendChild(detailHeader(station));

    const tabs = h('div', { class: 'est-tabs', role: 'tablist', 'aria-label': 'Detalle de la estación' });
    for (const [key, label] of [['general', 'General'], ['order', 'Pedido'], ['history', 'Historia']]) {
      const btn = h('button', {
        class: 'est-tab',
        type: 'button',
        role: 'tab',
        'data-tab': key,
        'aria-selected': state.detailTab === key ? 'true' : 'false',
        text: label,
      });
      btn.addEventListener('click', () => {
        state.detailTab = key;
        if (key === 'history') loadLogs(station.id);
        renderDetail(true);
      });
      tabs.appendChild(btn);
    }
    els.detail.appendChild(tabs);

    const content = h('div', { class: 'est-detail__content', role: 'tabpanel' });
    els.detail.appendChild(content);
    if (state.detailTab === 'order') renderOrderTab(station, content);
    else if (state.detailTab === 'history') renderHistoryTab(station, content);
    else renderGeneralTab(station, content);
  }

  function detailHeader(station) {
    const tags = h('div', { class: 'est-detail__tags' }, statusBadge(station));
    const group = groupChip(station);
    if (group) tags.appendChild(group);
    if (stationTypeLabel(station)) tags.appendChild(h('span', { class: 'est-tag', text: stationTypeLabel(station) }));
    for (const flag of flagBadges(station)) tags.appendChild(flag);

    const closeBtn = h('button', {
      class: 'btn btn--ghost btn--sm est-detail__close',
      type: 'button',
      text: '✕',
      'aria-label': 'Cerrar detalle',
      title: 'Cerrar detalle',
    });
    closeBtn.addEventListener('click', () => {
      if (state.view === 'map') closeMapDetail();
      else selectStation(null);
    });

    return h('div', { class: 'est-detail__head' },
      h('div', { class: 'est-detail__headtext' },
        h('h3', { class: 'est-detail__name', text: stationName(station) }),
        tags,
      ),
      closeBtn,
    );
  }

  function renderGeneralTab(station, container) {
    if (hasSession(statusOf(station))) renderSessionPanel(station, container);
    else renderStartPanel(station, container);
  }

  /* ── General (sin sesión): iniciar ─────────────────────────────────────── */

  function updateStartForm(patch) {
    state.startForm = Object.assign({}, state.startForm, patch);
    renderDetail(true);
  }

  function renderStartPanel(station, container) {
    container.appendChild(tariffStatusNode(station));
    const form = state.startForm;
    const rate = effectiveRate(station, form);
    const moneyTimeLabel = (amount) => {
      const hourly = Number(rate) || 0;
      if (hourly <= 0 || !amount) return 'monto';
      const minutes = (Number(amount) / hourly) * 60;
      if (minutes >= 60) {
        const hh = Math.floor(minutes / 60);
        const mm = Math.round(minutes % 60);
        return `≈ ${hh} h${mm ? ` ${mm} min` : ''}`;
      }
      return `≈ ${Math.max(1, Math.round(minutes))} min`;
    };
    const sessionStatus = statusOf(station);

    const modeOpen = h('button', {
      class: 'est-mode__btn',
      type: 'button',
      'aria-pressed': form.mode === 'open' ? 'true' : 'false',
      text: 'Tiempo abierto',
    });
    const modeLimited = h('button', {
      class: 'est-mode__btn',
      type: 'button',
      'aria-pressed': form.mode === 'limited' ? 'true' : 'false',
      text: 'Limitado',
    });
    modeOpen.addEventListener('click', () => updateStartForm({ mode: 'open', minutes: null, money: null }));
    modeLimited.addEventListener('click', () => updateStartForm({ mode: 'limited' }));
    container.appendChild(h('div', { class: 'est-mode' }, modeOpen, modeLimited));

    if (form.mode === 'open') {
      container.appendChild(h('p', {
        class: 'est-note',
        text: 'La sesión queda abierta hasta que la cierres. Se cobra por tiempo transcurrido.',
      }));
    } else {
      const times = timePresets();
      if (times.length) {
        const priceKey = quickPriceKey(station, form.tariffId);
        if (priceKey !== state.quickPrices.key && !state.quickPrices.loading) {
          void loadQuickPrices(station, form.tariffId);
        }
        container.appendChild(h('div', { class: 'est-sectionlabel', text: 'Tiempo limitado' }));
        const timeGrid = h('div', { class: 'est-presets est-presets--time' });
        for (const preset of times) {
          const btn = h('button', {
            class: `btn est-preset${form.minutes === preset.minutes ? ' is-selected' : ''}`,
            type: 'button',
            'aria-pressed': form.minutes === preset.minutes ? 'true' : 'false',
          },
          h('span', { class: 'est-preset__min', text: preset.label }),
          h('span', { class: 'est-preset__price', text: quickPriceText(preset.minutes) }),
          );
          btn.addEventListener('click', () => updateStartForm({ mode: 'limited', minutes: preset.minutes, money: null }));
          timeGrid.appendChild(btn);
        }
        container.appendChild(timeGrid);
        if (state.quickPrices.key === priceKey && state.quickPrices.error) {
          container.appendChild(h('p', {
            class: 'est-note',
            text: `No se pudo obtener el precio del servidor: ${state.quickPrices.error}. El botón inicia la sesión limitada sin precio mostrado.`,
          }));
        }
      }

      const amounts = moneyPresets();
      if (amounts.length) {
        container.appendChild(h('div', { class: 'est-sectionlabel', text: 'Monto' }));
        const moneyGrid = h('div', { class: 'est-presets est-presets--money' });
        for (const preset of amounts) {
          const label = preset.label || money(preset.amount);
          const btn = h('button', {
            class: `btn est-preset${form.money === preset.amount ? ' is-selected' : ''}`,
            type: 'button',
            'aria-pressed': form.money === preset.amount ? 'true' : 'false',
          },
          h('span', { class: 'est-preset__min', text: label }),
          h('span', { class: 'est-preset__price', text: moneyTimeLabel(preset.amount) }),
          );
          btn.addEventListener('click', () => updateStartForm({ mode: 'limited', money: preset.amount, minutes: null }));
          moneyGrid.appendChild(btn);
        }
        container.appendChild(moneyGrid);
      }

      if (!times.length && !amounts.length) {
        container.appendChild(h('p', {
          class: 'est-note',
          text: 'No hay presets configurados. Pasá a "Tiempo abierto" para iniciar la sesión.',
        }));
      }
    }

    const prepaid = h('input', { type: 'checkbox', id: 'est-prepaid' });
    prepaid.checked = Boolean(form.prepaid);
    prepaid.addEventListener('change', () => { form.prepaid = Boolean(prepaid.checked); });
    container.appendChild(h('label', { class: 'est-check', for: 'est-prepaid' },
      prepaid,
      h('span', { text: 'Pagado por adelantado' }),
    ));

    const payment = h('select', { class: 'input', 'aria-label': 'Método de pago' });
    for (const method of PAYMENT_METHODS) {
      payment.appendChild(h('option', { value: method, text: method, selected: method === form.payment ? 'selected' : null }));
    }
    payment.value = form.payment;
    payment.addEventListener('change', () => { form.payment = payment.value; });
    container.appendChild(h('div', { class: 'est-field' }, h('label', { text: 'Método de pago' }), payment));

    if (state.tariffs.length) {
      const tariff = h('select', { class: 'input', 'aria-label': 'Tarifa' });
      tariff.appendChild(h('option', { value: '', text: rate === null ? 'Tarifa de la estación' : `Tarifa de la estación — ${money(rate)}/h` }));
      for (const item of state.tariffs) {
        tariff.appendChild(h('option', { value: String(item.id), text: `${item.name} — ${money(item.rate)}/h` }));
      }
      tariff.value = form.tariffId === null || form.tariffId === undefined ? '' : String(form.tariffId);
      tariff.addEventListener('change', () => {
        updateStartForm({ tariffId: tariff.value === '' ? null : tariff.value });
      });
      container.appendChild(h('div', { class: 'est-field' }, h('label', { text: 'Tarifa' }), tariff));
    } else {
      container.appendChild(h('p', { class: 'est-note', text: `Tarifa de la estación: ${rate === null ? 'sin definir' : `${money(rate)}/h`}.` }));
    }

    const note = h('p', { class: 'est-note', role: 'status' });
    const startBtn = h('button', {
      class: 'btn btn--primary est-startbtn',
      type: 'button',
      text: sessionStatus === 'offline' ? 'Iniciar de todos modos' : 'Iniciar',
      title: 'Iniciar sesión con la configuración elegida',
    });
    if (!canSub('estaciones_iniciar', 'estaciones')) {
      startBtn.disabled = true;
      startBtn.title = 'Requiere permiso: estaciones_iniciar';
    }
    startBtn.addEventListener('click', async () => {
      if (startBtn.disabled) return;
      const current = state.startForm;
      if (current.mode === 'limited' && current.minutes === null && current.money === null) {
        setNote(note, 'Elegí un preset de tiempo o de monto, o pasá a "Tiempo abierto".', 'err');
        return;
      }
      startBtn.disabled = true;
      setNote(note, 'Iniciando sesión…');
      try {
        await startSession(station, {
          free: false,
          minutes: current.mode === 'limited' ? (current.minutes || 0) : 0,
          money: current.mode === 'limited' ? (current.money || 0) : 0,
          tariffId: current.tariffId,
          prepaid: current.prepaid,
          payment: current.payment,
        });
        state.startForm = defaultStartForm();
      } catch (err) {
        setNote(note, errorText(err), 'err');
        toast(errorText(err), 'err');
      } finally {
        startBtn.disabled = false;
      }
    });
    container.append(note, startBtn);

    if (sessionStatus === 'locked' || sessionStatus === 'maintenance' || sessionStatus === 'offline') {
      container.appendChild(h('p', {
        class: 'est-note',
        text: `${statusLabel(station)}: el backend puede rechazar el inicio si la estación no está operativa.`,
      }));
    }
  }

  /* ── General (con sesión): desglose y cobro ────────────────────────────── */

  function renderSessionPanel(station, container) {
    container.appendChild(tariffStatusNode(station));
    const status = statusOf(station);
    const live = currentLive(station);
    const rate = num(station.rate_per_hour);

    const timerEl = h('span', { class: 'est-billing__sub mono', text: live ? liveClockText(liveSeconds(live), stationLimitSec(station)) : '—' });
    const costEl = h('div', { class: 'est-billing__total mono', text: money(live ? liveCost(live) : num(station.session_total_cost)) });
    state.detailLiveRefs = live ? { timerEl, costEl } : null;
    if (live) {
      live.detailTimerEl = timerEl;
      live.detailCostEl = costEl;
    }

    container.appendChild(h('div', { class: 'est-billing' },
      h('span', { class: 'est-billing__label', text: 'Total estimado' }),
      costEl,
      timerEl,
      h('span', { class: 'est-billing__sub', text: 'El cobro final lo calcula el servidor.' }),
    ));

    const rows = h('div', { class: 'est-detail__rows' });
    appendRow(rows, 'Cliente', sessionUser(station) || 'Sin cliente');
    appendRow(rows, 'Inicio', dateTimeOf(station.started_at));
    appendRow(rows, 'Duración', live ? duration(liveSeconds(live)) : '—');
    appendRow(rows, 'Tarifa', rate === null ? '—' : `${money(rate)} / h`);
    if (num(station.session_total_cost) !== null) appendRow(rows, 'Total servidor', money(station.session_total_cost));
    const minutesLimit = num(station.session_minutes_limit);
    if (minutesLimit !== null && minutesLimit > 0) appendRow(rows, 'Límite tiempo', `${intTxt(minutesLimit)} min`);
    const moneyLimit = num(station.session_money_limit);
    if (moneyLimit !== null && moneyLimit > 0) appendRow(rows, 'Límite dinero', money(moneyLimit));
    container.appendChild(rows);

    // ── modo de cobro: tiempo abierto ↔ limitado, agregar tiempo/dinero ─────
    const modeBox = h('div', { class: 'est-field' });
    const modeNote = h('p', { class: 'est-note', role: 'status' });
    const limited = (num(station.session_minutes_limit) || 0) > 0;
    modeBox.appendChild(h('label', {
      text: limited
        ? `Cobro limitado · ${intTxt(num(station.session_minutes_limit) || 0)} min`
        : 'Cobro por tiempo abierto (sin límite)',
    }));

    const timePresetsCfg = () => timePresets();
    const moneyPresetsCfg = () => moneyPresets();

    // Con tiempo abierto no tiene sentido sumar minutos/dinero: solo se convierte.
    if (limited) {
      const timePresetsBox = h('div', { class: 'est-inline' });
      for (const preset of timePresetsCfg()) {
        const mins = Number(preset.minutes) || 0;
        if (mins <= 0) continue;
        const label = preset.label || `${mins} min`;
        const b = h('button', { class: 'btn btn--sm', type: 'button', text: `+${label}` });
        b.title = `Agregar ${label} a la sesión`;
        b.addEventListener('click', () => runBusy(b, async () => {
          const sid = await resolveSessionId(station);
          if (sid === null) throw new Error('No se encontró la sesión activa.');
          await api.post(`/stations/${encodeURIComponent(String(station.id))}/session/extend`, {
            minutes_add: mins, money_add: 0,
          });
          setNote(modeNote, `+${mins} min agregados.`, 'ok');
          toast(`+${mins} min en ${stationName(station)}`, 'ok');
          await load(true);
        }));
        timePresetsBox.appendChild(b);
      }
      modeBox.appendChild(timePresetsBox);

      const moneyPresetsBox = h('div', { class: 'est-inline' });
      for (const preset of moneyPresetsCfg()) {
        const amount = Number(preset.amount) || 0;
        if (amount <= 0) continue;
        const label = preset.label || money(amount);
        const b = h('button', { class: 'btn btn--sm', type: 'button', text: `+${label}` });
        b.title = `Agregar ${label} de consumo permitido`;
        b.addEventListener('click', () => runBusy(b, async () => {
          const sid = await resolveSessionId(station);
          if (sid === null) throw new Error('No se encontró la sesión activa.');
          await api.post(`/stations/${encodeURIComponent(String(station.id))}/session/extend`, {
            minutes_add: 0, money_add: amount,
          });
          setNote(modeNote, `+$${amount} de consumo permitido.`, 'ok');
          toast(`+$${amount} en ${stationName(station)}`, 'ok');
          await load(true);
        }));
        moneyPresetsBox.appendChild(b);
      }
      modeBox.appendChild(moneyPresetsBox);
    }

    const convertRow = h('div', { class: 'est-inline' });
    if (limited) {
      const openBtn = h('button', { class: 'btn', type: 'button', text: 'Pasar a tiempo abierto' });
      openBtn.addEventListener('click', () => runBusy(openBtn, async () => {
        const sid = await resolveSessionId(station);
        if (sid === null) throw new Error('No se encontró la sesión activa.');
        await api.post(`/stations/sessions/${encodeURIComponent(String(sid))}/convert`, { mode: 'open' });
        setNote(modeNote, 'Ahora la sesión es por tiempo abierto.', 'ok');
        toast('Sesión sin límite de tiempo', 'ok');
        await load(true);
      }));
      convertRow.appendChild(openBtn);
    } else {
      const convertBtn = h('button', { class: 'btn btn--primary', type: 'button', text: 'Pasar a limitado…' });
      convertBtn.addEventListener('click', () => {
        const timeOptions = timePresets();
        const moneyOptions = typeof moneyPresets === 'function' ? moneyPresets() : [];
        let kind = 'time';
        let value = (timeOptions[0] && (timeOptions[0].minutes || timeOptions[0].amount)) || 30;
        openModal({
          title: 'Límite de la sesión',
          width: 'min(560px, 94vw)',
          actions: [
            { label: 'Cancelar', kind: 'ghost' },
            {
              label: 'Aplicar límite',
              kind: 'primary',
              onClick: async (close) => {
                const amount = Math.round(Number(value) || 0);
                if (kind === 'time' && amount < 1) { toast('Indicá al menos 1 minuto.', 'err'); return; }
                if (kind === 'money' && amount < 1) { toast('Indicá un monto mayor a 0.', 'err'); return; }
                close();
                try {
                  const sid = await resolveSessionId(station);
                  if (sid === null) throw new Error('No se encontró la sesión activa.');
                  const body = kind === 'time'
                    ? { mode: 'limited', minutes: amount }
                    : { mode: 'limited', minutes: 0, money_limit: amount };
                  await api.post(`/stations/sessions/${encodeURIComponent(String(sid))}/convert`, body);
                  toast(kind === 'time'
                    ? `${stationName(station)} pasa a ${amount} min`
                    : `${stationName(station)} con límite de ${money(amount)}`, 'ok');
                  await load(true);
                } catch (err) {
                  toast(errorText(err), 'err');
                  throw err;
                }
              },
            },
          ],
          build: (el) => {
            el.appendChild(h('p', {
              class: 'est-note',
              text: 'Elegí un límite por tiempo o por consumo. Se cuenta desde ahora.',
            }));

            const tabs = h('div', {
              class: 'est-inline',
              style: { display: 'flex', gap: '8px', 'margin-bottom': '14px' },
            });
            const timeTab = h('button', { class: 'btn btn--sm', type: 'button', text: 'Tiempo' });
            const moneyTab = h('button', { class: 'btn btn--sm', type: 'button', text: 'Dinero' });
            tabs.append(timeTab, moneyTab);
            el.appendChild(tabs);

            const grid = h('div', {
              style: {
                display: 'grid',
                'grid-template-columns': 'repeat(3, minmax(0, 1fr))',
                gap: '10px',
              },
            });
            el.appendChild(grid);

            const customLabel = h('label', { text: 'Otro tiempo (min)' });
            const input = h('input', { class: 'input', type: 'number', min: '1', step: '1', value: '30' });
            input.style.maxWidth = '160px';
            el.appendChild(h('div', {
              class: 'est-field',
              style: { 'margin-top': '16px' },
            }, customLabel, input));

            const presets = () => (kind === 'time' ? timeOptions : moneyOptions);

            function paint() {
              timeTab.classList.toggle('btn--primary', kind === 'time');
              moneyTab.classList.toggle('btn--primary', kind === 'money');
              customLabel.textContent = kind === 'time' ? 'Otro tiempo (min)' : 'Otro monto';
              input.placeholder = kind === 'time' ? 'Minutos' : 'Monto';
              grid.replaceChildren();
              for (const preset of presets()) {
                const raw = kind === 'time' ? preset.minutes : preset.amount;
                const selected = Number(value) === Number(raw);
                const text = preset.label || (kind === 'time' ? `${raw} min` : money(raw));
                const b = h('button', {
                  class: 'btn',
                  type: 'button',
                  text,
                  style: {
                    height: '44px',
                    justifyContent: 'center',
                    borderColor: selected ? 'rgba(59,130,246,.8)' : '',
                    background: selected ? 'rgba(59,130,246,.18)' : '',
                  },
                });
                b.addEventListener('click', () => { value = Number(raw); input.value = String(raw); paint(); });
                grid.appendChild(b);
              }
            }

            timeTab.addEventListener('click', () => {
              kind = 'time';
              value = (timeOptions[0] && timeOptions[0].minutes) || 30;
              input.value = String(value);
              paint();
            });
            moneyTab.addEventListener('click', () => {
              kind = 'money';
              value = (moneyOptions[0] && moneyOptions[0].amount) || 20;
              input.value = String(value);
              paint();
            });
            input.addEventListener('input', () => { value = Number(input.value) || 0; paint(); });
            paint();
          },
        });
      });
      convertRow.appendChild(convertBtn);
    }

    modeBox.append(convertRow, modeNote);
    container.appendChild(modeBox);

    if (state.tariffs.length) {
      const applyNote = h('p', { class: 'est-note', role: 'status' });
      const select = h('select', { class: 'input', 'aria-label': 'Cambiar tarifa de la sesión' });
      select.appendChild(h('option', { value: '', text: 'Tarifa actual' }));
      for (const item of state.tariffs) {
        const rateLabel = num(item.rate) > 0 ? `${money(item.rate)}/h` : 'tarifa por reglas';
        select.appendChild(h('option', { value: String(item.id), text: `${item.name} — ${rateLabel}` }));
      }
      const applyBtn = h('button', { class: 'btn btn--sm', type: 'button', text: 'Aplicar' });
      applyBtn.addEventListener('click', async () => {
        const tariffId = select.value;
        if (!tariffId) {
          setNote(applyNote, 'Elegí una tarifa para aplicar.', 'err');
          return;
        }
        applyBtn.disabled = true;
        setNote(applyNote, 'Cambiando tarifa…');
        try {
          await applySessionTariff(station, tariffId);
          setNote(applyNote, 'Tarifa actualizada.', 'ok');
        } catch (err) {
          setNote(applyNote, errorText(err), 'err');
          toast(errorText(err), 'err');
        } finally {
          applyBtn.disabled = false;
        }
      });
      container.appendChild(h('div', { class: 'est-field' },
        h('label', { text: 'Cambiar tarifa' }),
        h('div', { class: 'est-inline' }, select, applyBtn),
        applyNote,
      ));
    }

    const actions = h('div', { class: 'est-detail__actions-col' });
    const chargeBtn = h('button', { class: 'btn btn--primary', type: 'button', text: 'Cobrar y cerrar' });
    chargeBtn.addEventListener('click', () => openChargeDialog(station));
    actions.appendChild(chargeBtn);

    if (status === 'in_use') {
      const pauseBtn = h('button', { class: 'btn', type: 'button', text: 'Pausar sesión' });
      pauseBtn.addEventListener('click', () => runBusy(pauseBtn, () => doSessionAction(station, 'pause', `Sesión pausada en ${stationName(station)}`)));
      actions.appendChild(pauseBtn);
    }
    if (status === 'paused') {
      const resumeBtn = h('button', { class: 'btn', type: 'button', text: 'Continuar sesión' });
      resumeBtn.addEventListener('click', () => runBusy(resumeBtn, () => doSessionAction(station, 'resume', `Sesión reanudada en ${stationName(station)}`)));
      actions.appendChild(resumeBtn);
    }

    const addTimeBtn = h('button', { class: 'btn', type: 'button', text: '+ Tiempo de compensación' });
    addTimeBtn.addEventListener('click', () => openAddTimeDialog(station));
    actions.appendChild(addTimeBtn);

    const cancelBtn = h('button', { class: 'btn btn--danger', type: 'button', text: 'Finalizar sin cobrar' });
    cancelBtn.addEventListener('click', () => runBusy(cancelBtn, () => doCancelSession(station)));
    actions.appendChild(cancelBtn);

    container.appendChild(actions);
  }

  async function runBusy(btn, task) {
    if (btn && btn.disabled) return;
    if (btn) btn.disabled = true;
    try {
      await task();
    } catch (err) {
      toast(errorText(err), 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /* ── solapa Pedido ─────────────────────────────────────────────────────── */

  function ordersForStation(station) {
    const name = stationName(station).toLowerCase();
    if (!name) return [];
    return configList('cafeteria_orders_json')
      .filter((order) => {
        if (!order || typeof order !== 'object') return false;
        const field = str(order.station_name || order.pc_name || order.station).toLowerCase();
        if (!field) return false;
        return field === name || field.includes(name) || name.includes(field);
      })
      .sort((a, b) => {
        const ta = Date.parse(a.created_at || '') || 0;
        const tb = Date.parse(b.created_at || '') || 0;
        return tb - ta;
      });
  }

  function normalizeOrderItems(order) {
    return toArray(order && order.items).map((item) => ({
      name: str(item && item.name) || 'Producto',
      qty: num(item && item.qty) !== null ? num(item.qty) : (num(item && item.quantity) !== null ? num(item.quantity) : 1),
      price: num(item && item.price) !== null ? num(item.price) : 0,
    }));
  }

  function orderTotal(order) {
    const total = num(order && order.total);
    if (total !== null) return total;
    return normalizeOrderItems(order).reduce((sum, item) => sum + item.qty * item.price, 0);
  }

  function renderOrderTab(station, container) {
    const actions = h('div', { class: 'est-tabactions' });
    const refreshBtn = h('button', { class: 'btn btn--sm', type: 'button', text: '↻ Actualizar' });
    refreshBtn.addEventListener('click', async () => {
      refreshBtn.disabled = true;
      invalidateConfig();
      try {
        await loadConfig(true);
        if (!disposed) renderDetail(true);
      } finally {
        refreshBtn.disabled = false;
      }
    });
    const newBtn = h('button', { class: 'btn btn--sm btn--primary', type: 'button', text: '+ Nuevo pedido' });
    newBtn.addEventListener('click', () => openCafeteriaDialog(station));
    actions.append(refreshBtn, newBtn);
    container.appendChild(actions);

    if (!state.config) {
      if (!state.configPromise && !state.configError) {
        loadConfig().then(() => {
          if (!disposed && state.detailTab === 'order' && state.selectedId === String(station.id)) renderDetail(true);
        });
      }
      container.appendChild(h('div', { class: 'est-tabmsg' }, 'Cargando pedidos…'));
      return;
    }
    if (state.configError) {
      container.appendChild(h('div', { class: 'est-tabmsg is-err' },
        `No se pudo leer la configuración: ${state.configError}`));
      return;
    }

    const orders = ordersForStation(station);
    if (!orders.length) {
      container.appendChild(h('div', { class: 'est-tabmsg' }, 'Sin pedidos de cafetería para esta PC.'));
      return;
    }
    const list = h('div', { class: 'est-orders' });
    for (const order of orders.slice(0, 60)) list.appendChild(renderOrderCard(order));
    container.appendChild(list);
    if (orders.length > 60) {
      container.appendChild(h('p', { class: 'est-note', text: `Mostrando 60 de ${orders.length} pedidos.` }));
    }
  }

  function renderOrderCard(order) {
    const statusKey = str(order.status).toLowerCase() || 'pending';
    const meta = ORDER_STATUS[statusKey] || { label: statusKey, tone: 'muted' };
    const items = normalizeOrderItems(order);
    const total = orderTotal(order);
    const head = h('div', { class: 'est-order__head' },
      h('span', { class: `badge est-badge est-badge--${meta.tone}`, text: meta.label }),
      h('span', { class: 'est-order__time', text: timeOf(order.created_at) }),
      h('span', { class: 'est-order__client', text: str(order.client_name) || 'Público general' }),
    );
    const itemsWrap = h('div', { class: 'est-order__items' });
    if (!items.length) itemsWrap.appendChild(h('div', { class: 'est-order__item' }, h('span', { text: 'Sin detalle de productos' })));
    for (const item of items) {
      itemsWrap.appendChild(h('div', { class: 'est-order__item' },
        h('span', { text: `${item.qty}× ${item.name}` }),
        h('span', { class: 'mono', text: money(item.qty * item.price) }),
      ));
    }
    return h('div', { class: 'est-order' },
      head,
      itemsWrap,
      h('div', { class: 'est-order__total' },
        h('span', { text: 'Total' }),
        h('span', { class: 'mono', text: money(total) }),
      ),
    );
  }

  /* ── solapa Historia ───────────────────────────────────────────────────── */

  function renderHistoryTab(station, container) {
    const id = String(station.id);
    let entry = logsFor(id);
    if (!entry) {
      loadLogs(id);
      entry = logsFor(id);
    }

    const actions = h('div', { class: 'est-tabactions' });
    const refreshBtn = h('button', { class: 'btn btn--sm', type: 'button', text: '↻ Actualizar' });
    refreshBtn.addEventListener('click', async () => {
      refreshBtn.disabled = true;
      try {
        await loadLogs(id, true);
      } finally {
        refreshBtn.disabled = false;
      }
    });
    actions.appendChild(refreshBtn);
    container.appendChild(actions);

    if (!entry || entry.loading) {
      container.appendChild(h('div', { class: 'est-tabmsg' }, 'Cargando historial…'));
      return;
    }
    if (entry.error) {
      container.appendChild(h('div', { class: 'est-tabmsg is-err' }, entry.error));
      return;
    }
    if (!entry.list.length) {
      container.appendChild(h('div', { class: 'est-tabmsg' }, 'Sin actividad registrada para esta estación.'));
      return;
    }

    const list = h('div', { class: 'est-hist' });
    for (const log of entry.list.slice(0, 100)) {
      if (!log || typeof log !== 'object') continue;
      // Backend real: event_type/description/timestamp. Mock demo: action/detail/created_at.
      const type = str(log.event_type) || str(log.action);
      const description = str(log.description) || str(log.detail);
      const timestamp = log.timestamp || log.created_at || null;
      const operatorName = str(log.operator_name) || str(log.operator);
      const clientName = str(log.client_name);
      const meta = EVENT_META[type] || ['•', type || 'Evento'];
      const metaParts = [];
      if (operatorName) metaParts.push(`por ${operatorName}`);
      if (clientName && clientName !== operatorName) metaParts.push(`usuario: ${clientName}`);
      metaParts.push(dateTimeOf(timestamp));
      list.appendChild(h('div', { class: 'est-hist__row' },
        h('span', { class: 'est-hist__icon', text: meta[0], title: meta[1] }),
        h('div', { class: 'est-hist__body' },
          h('span', { class: 'est-hist__desc', text: description || meta[1] }),
          metaParts.length ? h('span', { class: 'est-hist__meta', text: metaParts.join(' · ') }) : null,
        ),
        h('span', { class: 'est-hist__time', text: timeOf(timestamp) || '—', title: dateTimeOf(timestamp) }),
      ));
    }
    container.appendChild(list);
  }

  /* ── acciones: definición completa (17) ────────────────────────────────── */

  function idleShutdownTargets() {
    return state.stations.filter((station) => {
      const status = statusOf(station);
      return status === 'available' || status === 'locked';
    });
  }

  function otherStations(station) {
    return state.stations.filter((item) => item && String(item.id) !== String(station.id));
  }

  function actionDefs(station) {
    const status = statusOf(station);
    const inSession = hasSession(status);
    const idleTargets = idleShutdownTargets();
    const others = otherStations(station);
    const defs = [];

    const add = (key, label, kind, permission, enabled, reason, run) => {
      const allowed = can(permission);
      defs.push({
        key,
        label,
        kind,
        run,
        disabled: !allowed || !enabled,
        title: !allowed ? `Requiere permiso: ${permission}` : (enabled ? label : (reason || label)),
      });
    };

    add('start', 'Iniciar', 'primary', 'estaciones', !inSession,
      'La PC ya tiene una sesión activa', () => selectAndFocusGeneral(station));
    add('guest', 'Invitado', 'ghost', 'tiempo_gratis', !inSession,
      'La PC ya tiene una sesión activa', () => doStartGuest(station));
    add('client', 'Usuario', 'ghost', 'estaciones', !inSession,
      'La PC ya tiene una sesión activa', () => doStartUser(station));
    add('admin', 'Administrador', 'ghost', 'estaciones', !inSession,
      'La PC ya tiene una sesión activa', () => openAdminStartDialog(station));
    add('pause', 'Pausar', 'ghost', 'estaciones', status === 'in_use',
      'Solo se pausan sesiones activas', () => doSessionAction(station, 'pause', `Sesión pausada en ${stationName(station)}`));
    add('resume', 'Continuar', 'primary', 'estaciones', status === 'paused',
      'Solo se continúan sesiones pausadas', () => doSessionAction(station, 'resume', `Sesión reanudada en ${stationName(station)}`));
    add('charge', 'Cobrar', 'primary', 'cobrar', inSession,
      'No hay sesión activa', () => openChargeDialog(station));
    add('cancel', 'Finalizar sin cobrar', 'danger', 'cobrar', inSession,
      'No hay sesión activa', () => doCancelSession(station));
    add('addTime', '+Tiempo', 'ghost', 'estaciones', inSession,
      'No hay sesión activa', () => openAddTimeDialog(station));
    add('cafeteria', 'Cafetería', 'ghost', 'estaciones', true, '', () => openCafeteriaDialog(station));
    add('swap', 'Transferir terminal', 'ghost', 'estaciones', others.length > 0,
      'Se necesita otra estación registrada', () => openSwapDialog(station));
    add('shutdown', 'Apagar', 'danger', 'estaciones', status !== 'offline',
      'La PC ya está apagada', () => doShutdown(station));

    add('shutdownIdle', 'Apagar inactivas', 'ghost', 'estaciones', idleTargets.length > 0,
      'No hay PCs disponibles o bloqueadas', () => doShutdownInactive());
    add('reboot', 'Reiniciar', 'ghost', 'estaciones', isOnline(station),
      'La PC está apagada o sin conexión', () => doReboot(station));
    add('wol', 'Encender', 'ghost', 'estaciones', Boolean(str(station.mac_address)),
      'Encender la PC por red (Wake on LAN)', () => doWol(station));
    add('openAccount', 'Abrir cuenta', 'ghost', 'estaciones', true,
      'Asignar una cuenta de juego libre a esta PC', () => openStationAccount(station));
    add('closeAccount', 'Cerrar cuenta', 'ghost', 'estaciones', true,
      'Liberar las cuentas de juego abiertas en esta PC', () => closeStationAccount(station));
    add('freeAccounts', 'Cuentas libres', 'ghost', 'estaciones', true,
      'Ver qué cuentas tienen licencia libre', () => showFreeAccounts());
    add('files', 'Transferir archivos', 'ghost', 'estaciones', isOnline(station),
      'La PC está apagada o sin conexión', () => openCmdDialog(station, 'files'));
    add('volume', 'Volumen', 'ghost', 'estaciones', isOnline(station),
      'La PC está apagada o sin conexión', () => openCmdDialog(station, 'volume'));
    add('batch', 'Ejecutar lote', 'ghost', 'estaciones', isOnline(station),
      'La PC está apagada o sin conexión', () => openCmdDialog(station, 'batch'));
    add('task', 'Nueva tarea', 'ghost', 'estaciones', isOnline(station),
      'La PC está apagada o sin conexión', () => openCmdDialog(station, 'task'));
    add('apps', 'Aplicaciones', 'ghost', 'estaciones', isOnline(station),
      'La PC está apagada o sin conexión', () => openCmdDialog(station, 'apps'));
    if (state.view === 'map') {
      add('detail', 'Detalle', 'ghost', 'estaciones', true, '', () => openMapDetail(station));
      defs[defs.length - 1].priority = 4;
    }
    add('edit', 'Editar', 'ghost', 'estaciones', true, '', () => openEditDialog(station));
    add('delete', 'Eliminar', 'danger', 'estaciones', true, '', () => doDelete(station));
    return defs;
  }

  /* ── Comandos remotos (archivos, volumen, lote, tarea y apps) ──────────── */
  async function sendStationCommand(station, action, payload) {
    try {
      await api.post(`/stations/${stationPath(station)}/cmd`, { action, payload: payload || {} });
      return true;
    } catch (err) {
      toast(err && err.detail ? err.detail : 'No se pudo enviar el comando', 'err');
      return false;
    }
  }

  function field(label, input) {
    const wrap = h('label', { class: 'field' });
    wrap.appendChild(h('span', { class: 'field__label', text: label }));
    wrap.appendChild(input);
    return wrap;
  }

  /* ── Administrador de transferencia de archivos (local ↔ PC cliente) ────── */
  function openFileManager(station) {
    const name = stationName(station);
    const log = h('div', { class: 'fm-log' });
    const local = { path: '', pane: null };
    const remote = { path: '', pane: null };
    let off = null;
    const waiting = new Map();

    const logLine = (text) => {
      const line = h('div', { class: 'fm-log__line', text: `${new Date().toLocaleTimeString()} · ${text}` });
      log.appendChild(line);
      log.scrollTop = log.scrollHeight;
    };

    function remoteCommand(action, payload, timeoutMs = 15000) {
      return new Promise((resolve) => {
        const key = `${action}:${(payload && payload.path) || ''}`;
        const timer = setTimeout(() => { waiting.delete(key); resolve({ ok: false, error: 'Sin respuesta de la PC' }); }, timeoutMs);
        waiting.set(key, (result) => { clearTimeout(timer); waiting.delete(key); resolve(result); });
        void sendStationCommand(station, action, payload);
      });
    }

    function paneEl(title) {
      const box = h('div', { class: 'fm-pane' });
      box.appendChild(h('div', { class: 'fm-pane__title', text: title }));
      const pathRow = h('div', { class: 'fm-pane__path' });
      const up = h('button', { type: 'button', class: 'btn btn--sm', text: '↑', title: 'Subir un nivel' });
      const pathInput = h('input', { class: 'input fm-pane__input' });
      const refresh = h('button', { type: 'button', class: 'btn btn--sm', text: '⟳', title: 'Actualizar' });
      pathRow.appendChild(up);
      pathRow.appendChild(pathInput);
      pathRow.appendChild(refresh);
      const quick = h('div', { class: 'fm-quick' }, [
        h('button', { type: 'button', class: 'btn btn--sm', text: '🏠 Inicio', 'data-quick': 'home' }),
        h('button', { type: 'button', class: 'btn btn--sm', text: '🖥 Escritorio', 'data-quick': 'desktop' }),
        h('button', { type: 'button', class: 'btn btn--sm', text: '⬇ Descargas', 'data-quick': 'downloads' }),
        h('button', { type: 'button', class: 'btn btn--sm', text: '📄 Documentos', 'data-quick': 'documents' }),
      ]);
      const list = h('div', { class: 'fm-list' });
      box.appendChild(pathRow);
      box.appendChild(quick);
      box.appendChild(list);
      return { box, pathInput, list, up, refresh, quick };
    }

    function renderEntries(ui, data, onOpen) {
      ui.list.innerHTML = '';
      ui.pathInput.value = data.path || '';
      if (!data.entries || !data.entries.length) {
        ui.list.appendChild(h('div', { class: 'fm-empty', text: 'Carpeta vacía' }));
        return;
      }
      for (const entry of data.entries) {
        const row = h('button', { type: 'button', class: 'fm-item' + (entry.is_dir ? ' fm-item--dir' : '') });
        row.appendChild(h('span', { class: 'fm-item__name', text: `${entry.is_dir ? '📁' : '📄'} ${entry.name}` }));
        if (!entry.is_dir) row.appendChild(h('span', { class: 'fm-item__size muted', text: `${Math.max(1, Math.round(entry.size / 1024))} KB` }));
        row.addEventListener('click', () => {
          ui.list.querySelectorAll('.fm-item.is-selected').forEach((el) => el.classList.remove('is-selected'));
          row.classList.add('is-selected');
          if (entry.is_dir) onOpen(entry);
        });
        row.addEventListener('dblclick', () => onOpen(entry));
        row.dataset.name = entry.name;
        row.dataset.dir = entry.is_dir ? '1' : '0';
        ui.list.appendChild(row);
      }
    }

    async function loadLocal(path) {
      try {
        const data = await api.get('/fs/local', path ? { path } : undefined);
        local.path = data.path || '';
        renderEntries(local.pane, data, (entry) => {
          if (entry.is_dir) { void loadLocal(`${data.path}\\${entry.name}`); return; }
          local.pane.list.querySelectorAll('.fm-item.is-selected').forEach((el) => el.classList.remove('is-selected'));
          local.pane.list.querySelectorAll('.fm-item').forEach((el) => {
            if (el.dataset.name === entry.name) el.classList.add('is-selected');
          });
        });
      } catch (err) {
        logLine(`Local: ${err && err.detail ? err.detail : err}`);
      }
    }

    async function loadRemote(path) {
      const target = String(path === undefined || path === null ? (remote.path || '') : path);
      const result = await remoteCommand('fs_list', { path: target });
      if (!result || !result.ok) { logLine(`PC: ${(result && result.error) || 'sin respuesta'}`); return; }
      remote.path = result.path || '';
      renderEntries(remote.pane, result, (entry) => {
        if (entry.is_dir) { void loadRemote(`${result.path}\\${entry.name}`); return; }
        remote.pane.list.querySelectorAll('.fm-item.is-selected').forEach((el) => el.classList.remove('is-selected'));
        remote.pane.list.querySelectorAll('.fm-item').forEach((el) => {
          if (el.dataset.name === entry.name) el.classList.add('is-selected');
        });
      });
    }

    function selected(pane) {
      return pane.list.querySelector('.fm-item.is-selected');
    }

    const body = h('div', { class: 'fm' });
    const leftPane = paneEl(`Local (esta PC)`);
    const rightPane = paneEl(`Remoto (${name})`);
    local.pane = leftPane;
    remote.pane = rightPane;

    const toRemote = h('button', { type: 'button', class: 'btn btn--sm btn--primary', text: '→ Enviar a la PC' });
    const toLocal = h('button', { type: 'button', class: 'btn btn--sm', text: '← Traer a esta PC' });
    const middle = h('div', { class: 'fm-actions' }, [toRemote, toLocal]);

    body.appendChild(leftPane.box);
    body.appendChild(middle);
    body.appendChild(rightPane.box);
    body.appendChild(log);

    toRemote.addEventListener('click', async () => {
      const row = selected(leftPane);
      if (!row || row.dataset.dir === '1') { logLine('Elegí un archivo de la izquierda.'); return; }
      logLine(`Enviando ${row.dataset.name}…`);
      try {
        const data = await api.get('/fs/local/file', { path: `${local.path}\\${row.dataset.name}` });
        const result = await remoteCommand('fs_upload', {
          path: remote.path, name: row.dataset.name, content_b64: data.content_b64,
        });
        if (result && result.ok) { logLine(`Enviado: ${row.dataset.name}`); await loadRemote(remote.path); }
        else logLine(`Error: ${(result && result.error) || 'sin respuesta'}`);
      } catch (err) {
        logLine(`Error local: ${err && err.detail ? err.detail : err}`);
      }
    });

    toLocal.addEventListener('click', async () => {
      const row = selected(rightPane);
      if (!row || row.dataset.dir === '1') { logLine('Elegí un archivo de la derecha.'); return; }
      logLine(`Trayendo ${row.dataset.name}…`);
      const result = await remoteCommand('fs_download', { path: `${remote.path}\\${row.dataset.name}` });
      if (!result || !result.ok) { logLine(`Error: ${(result && result.error) || 'sin respuesta'}`); return; }
      try {
        const binary = atob(result.content_b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        const resp = await fetch('/api/fs/local/file?path=' + encodeURIComponent(local.path), {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(result.name || row.dataset.name) },
          body: bytes,
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        logLine(`Guardado: ${result.name || row.dataset.name}`);
        await loadLocal(local.path);
      } catch (err) {
        logLine(`Error al guardar: ${err.message || err}`);
      }
    });

    for (const btn of leftPane.quick.children) {
      btn.addEventListener('click', () => void loadLocal(btn.dataset.quick));
    }
    for (const btn of rightPane.quick.children) {
      btn.addEventListener('click', () => void loadRemote(btn.dataset.quick));
    }
    leftPane.up.addEventListener('click', () => { void loadLocal(`${local.path}\\..`); });
    leftPane.refresh.addEventListener('click', () => { void loadLocal(leftPane.pathInput.value); });
    rightPane.up.addEventListener('click', () => { void loadRemote(`${remote.path}\\..`); });
    rightPane.refresh.addEventListener('click', () => { void loadRemote(rightPane.pathInput.value); });

    try {
      off = ctx.realtime.on('client_command_result', (msg) => {
        const data = (msg && msg.data) || msg || {};
        if (Number(data.station_id) !== Number(station.id)) return;
        const action = String(data.action || '');
        if (!action.startsWith('fs_')) return;
        const payload = (data.data && data.data.payload) || {};
        const key = `${action}:${payload.path || ''}`;
        const resolver = waiting.get(key) || [...waiting.values()][0];
        if (resolver) resolver(data.data || {});
      });
    } catch (err) { console.warn('[fm] ws', err); }

    openModal({
      title: 'Administrador de transferencia de archivo',
      subtitle: `Esta PC ↔ ${name}`,
      width: 'min(1080px, 96vw)',
      build: (bodyEl) => { bodyEl.appendChild(body); },
      onClose: () => { if (off) off(); },
    });

    logLine('Conectando…');
    void loadLocal('desktop');
    void loadRemote('desktop');
    logLine('Listo.');
  }

  /* ── Ejecutar lote: editor + selección de varias PCs ───────────────────── */
  function openBatchRunner(station) {
    const area = h('textarea', { class: 'input batch-editor', spellcheck: 'false' });
    area.placeholder = '@echo off\nREM Escribí el lote o cargalo desde un archivo…';
    area.value = '@echo off\r\n';

    const list = h('div', { class: 'batch-pcs' });
    const checks = [];
    const stations = (state.stations || []).slice().sort((a, b) => stationName(a).localeCompare(stationName(b)));
    for (const item of stations) {
      const box = h('input', { type: 'checkbox' });
      box.value = String(item.id);
      box.disabled = !isOnline(item);
      if (String(item.id) === String(station.id)) box.checked = true;
      box.dataset.online = isOnline(item) ? '1' : '0';
      checks.push(box);
      const label = h('label', { class: 'batch-pcs__row' + (isOnline(item) ? '' : ' is-offline') });
      label.appendChild(box);
      label.appendChild(h('span', { text: stationName(item) + (isOnline(item) ? '' : ' (apagada)') }));
      list.appendChild(label);
    }
    if (!stations.length) list.appendChild(h('div', { class: 'fm-empty', text: 'No hay estaciones' }));

    const status = h('p', { class: 'muted', text: 'Se ejecuta como .bat en cada PC seleccionada (máx. 60 s).' });
    const fileInput = h('input', { type: 'file', accept: '.bat,.cmd,.txt' });
    fileInput.style.display = 'none';

    const loadBtn = h('button', { type: 'button', class: 'btn btn--sm', text: 'Cargar desde archivo…' });
    loadBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      area.value = await file.text();
      status.textContent = `Cargado: ${file.name}`;
      fileInput.value = '';
    });

    const allBtn = h('button', { type: 'button', class: 'btn btn--sm', text: 'Seleccionar todo' });
    allBtn.addEventListener('click', () => {
      const online = checks.filter((box) => box.dataset.online === '1');
      const allChecked = online.every((box) => box.checked);
      for (const box of online) box.checked = !allChecked;
    });

    const runBtn = h('button', { type: 'button', class: 'btn btn--sm btn--primary', text: 'Ejecutar en seleccionadas' });

    const wrap = h('div', { class: 'batch' }, [
      h('div', { class: 'batch__editor' }, [h('div', { class: 'batch__title', text: 'Archivo de lote de MS-DOS' }), area]),
      h('div', { class: 'batch__side' }, [
        h('div', { class: 'batch__title', text: 'Ordenadores' }),
        list,
        h('div', { class: 'batch__side-foot' }, [allBtn]),
      ]),
    ]);

    openModal({
      title: 'Ejecutar el archivo de lote…',
      width: 'min(1000px, 96vw)',
      build: (body) => {
        body.appendChild(wrap);
        body.appendChild(status);
        body.appendChild(fileInput);
        const row = h('div', { class: 'est-modal-row est-modal-row--start' }, [loadBtn, runBtn]);
        body.appendChild(row);
      },
    });

    runBtn.addEventListener('click', async () => {
      if (!area.value.trim()) { status.textContent = 'Escribí o cargá el lote.'; return; }
      const targets = checks.filter((box) => box.checked && box.dataset.online === '1');
      if (!targets.length) { status.textContent = 'Elegí al menos una PC encendida.'; return; }
      status.textContent = `Enviando a ${targets.length} PC(s)…`;
      let ok = 0;
      for (const box of targets) {
        const target = stations.find((item) => String(item.id) === box.value);
        if (!target) continue;
        const sent = await sendStationCommand(target, 'batch', {
          content: area.value, name: `rg_${Date.now()}`, kind: 'bat',
        });
        if (sent) ok += 1;
      }
      status.textContent = `Enviado a ${ok} de ${targets.length} PC(s).`;
      toast(`Lote enviado a ${ok} PC(s)`, ok ? 'ok' : 'err');
    });
  }

  /* ── Nueva tarea: ejecutar con historial de lo ya hecho ─────────────────── */
  const TASK_HISTORY_KEY = 'adm.estaciones.taskHistory';
  const TASK_HISTORY_MAX = 20;

  function readTaskHistory() {
    try {
      const raw = window.localStorage.getItem(TASK_HISTORY_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (err) { return []; }
  }

  function writeTaskHistory(list) {
    try {
      window.localStorage.setItem(TASK_HISTORY_KEY, JSON.stringify(list.slice(0, TASK_HISTORY_MAX)));
    } catch (err) { /* privado */ }
  }

  function rememberTask(target, args) {
    const key = `${target}||${args}`;
    const list = readTaskHistory().filter((item) => `${item.target}||${item.args}` !== key);
    list.unshift({ target, args, at: Date.now() });
    writeTaskHistory(list);
    return list;
  }

  function openTaskRunner(station) {
    const name = stationName(station);
    const pathInput = h('input', { class: 'input' });
    pathInput.placeholder = '\\servidor\compartido\programa.exe  (o ruta local)';
    const argsInput = h('input', { class: 'input' });
    argsInput.placeholder = 'Argumentos (opcional)';
    const status = h('p', { class: 'muted', text: 'Admite rutas de red (UNC). Doble clic en el historial para repetir.' });
    const history = h('div', { class: 'task-history' });

    const runTask = async (target, args) => {
      const command = args ? `"${target}" ${args}` : `"${target}"`;
      const ok = await sendStationCommand(station, 'exec', { command, timeout_s: 60 });
      if (ok) {
        rememberTask(target, args);
        renderHistory();
        status.textContent = 'Tarea enviada.';
      } else {
        status.textContent = 'No se pudo enviar.';
      }
      return ok;
    };

    const renderHistory = () => {
      history.innerHTML = '';
      const list = readTaskHistory();
      if (!list.length) {
        history.appendChild(h('div', { class: 'fm-empty', text: 'Sin ejecuciones previas.' }));
        return;
      }
      for (const item of list) {
        const row = h('button', { type: 'button', class: 'task-history__row', title: `${item.target}${item.args ? ' ' + item.args : ''}` });
        row.appendChild(h('span', { class: 'task-history__name', text: item.target }));
        if (item.args) row.appendChild(h('span', { class: 'muted task-history__args', text: item.args }));
        const when = item.at ? new Date(item.at) : null;
        if (when && !Number.isNaN(when.getTime())) {
          row.appendChild(h('span', { class: 'muted task-history__when', text: when.toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) }));
        }
        row.addEventListener('dblclick', () => {
          pathInput.value = item.target;
          argsInput.value = item.args || '';
          void runTask(item.target, item.args || '');
        });
        row.addEventListener('click', () => {
          pathInput.value = item.target;
          argsInput.value = item.args || '';
        });
        history.appendChild(row);
      }
    };

    openModal({
      title: `Nueva tarea en ${name}`,
      width: 'min(680px, 96vw)',
      build: (body) => {
        body.appendChild(field('Ejecutable o comando', pathInput));
        body.appendChild(field('Argumentos', argsInput));
        body.appendChild(h('div', { class: 'batch__title', text: 'Historial (doble clic para repetir)' }));
        body.appendChild(history);
        body.appendChild(status);
      },
      actions: [{
        label: 'Ejecutar', kind: 'primary',
        onClick: async () => {
          const target = pathInput.value.trim();
          if (!target) { status.textContent = 'Indicá qué ejecutar.'; return; }
          await runTask(target, argsInput.value.trim());
        },
      }],
    });

    renderHistory();
  }

  function openCmdDialog(station, kind) {
    const name = stationName(station);

    if (kind === 'files') {
      openFileManager(station);
      return;
    }

    if (kind === 'volume') {
      const slider = h('input', { type: 'range', min: '0', max: '100', value: '50', class: 'input' });
      const status = h('p', { class: 'muted', text: '' });
      const deviceSelect = h('select', { class: 'input' });
      deviceSelect.appendChild(h('option', { value: '', text: 'Cargando dispositivos…' }));
      let off = null;

      const send = async (payload) => {
        const ok = await sendStationCommand(station, 'volume', payload);
        status.textContent = ok ? 'Comando enviado.' : 'No se pudo enviar.';
      };

      const request = (action, payload) => new Promise((resolve) => {
        const timer = setTimeout(() => { if (off) off(); off = null; resolve({ ok: false }); }, 12000);
        try {
          off = ctx.realtime.on('client_command_result', (msg) => {
            const data = (msg && msg.data) || msg || {};
            if (Number(data.station_id) !== Number(station.id)) return;
            if (String(data.action || '') !== action) return;
            clearTimeout(timer);
            if (off) off();
            off = null;
            resolve(data.data || {});
          });
        } catch (err) { /* sin ws */ }
        void sendStationCommand(station, action, payload);
      });

      openModal({
        title: `Volumen de ${name}`,
        width: 'min(560px, 94vw)',
        build: (body) => {
          body.appendChild(field('Dispositivo de audio', deviceSelect));
          const useBtn = h('button', {
            type: 'button', class: 'btn btn--sm', text: 'Usar este dispositivo',
            onclick: async () => {
              const chosen = deviceSelect.value;
              if (!chosen) { status.textContent = 'Elegí un dispositivo.'; return; }
              status.textContent = 'Cambiando dispositivo…';
              const result = await request('audio_set', { name: chosen });
              status.textContent = result && result.ok
                ? `Dispositivo cambiado a ${chosen}.`
                : ((result && result.error) || 'No se pudo cambiar (la PC necesita AudioDeviceCmdlets).');
            },
          });
          body.appendChild(h('div', { class: 'est-modal-row est-modal-row--start' }, [useBtn]));
          body.appendChild(field('Nivel', slider));
          const row = h('div', { class: 'est-modal-row' }, [
            h('button', { type: 'button', class: 'btn btn--sm btn--primary', text: 'Fijar', onclick: () => void send({ action: 'set', level: Number(slider.value) }) }),
            h('button', { type: 'button', class: 'btn btn--sm', text: 'Subir', onclick: () => void send({ action: 'up' }) }),
            h('button', { type: 'button', class: 'btn btn--sm', text: 'Bajar', onclick: () => void send({ action: 'down' }) }),
            h('button', { type: 'button', class: 'btn btn--sm', text: 'Silenciar', onclick: () => void send({ action: 'mute' }) }),
          ]);
          body.appendChild(row);
          body.appendChild(status);
        },
        onClose: () => { if (off) off(); },
      });

      void request('audio_list', {}).then((result) => {
        const devices = (result && result.devices) || [];
        deviceSelect.innerHTML = '';
        if (!devices.length) {
          deviceSelect.appendChild(h('option', { value: '', text: 'Sin dispositivos de reproducción' }));
          return;
        }
        for (const device of devices) {
          deviceSelect.appendChild(h('option', { value: device.name, text: device.name }));
        }
      });
      return;
    }

    if (kind === 'batch') {
      openBatchRunner(station);
      return;
    }

    if (kind === 'task') {
      openTaskRunner(station);
      return;
    }

    if (kind === 'apps') {
      openSystemInfo(station);
    }
  }

  /* ── Información del sistema de la PC (pestañas) ────────────────────────── */
  function openSystemInfo(station) {
    const name = stationName(station);
    const tabs = [
      { id: 'system', label: 'Sistema' },
      { id: 'apps', label: 'Aplicaciones' },
      { id: 'installed', label: 'Programas instalados' },
      { id: 'net', label: 'Adaptador de red' },
    ];
    let current = 'apps';
    let rows = [];
    let off = null;
    const table = h('div', { class: 'sys-table' });
    const status = h('p', { class: 'muted', text: 'Consultando la PC…' });
    const tabBar = h('div', { class: 'sys-tabs' });

    const request = (action, payload) => new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (off) off();
        off = null;
        resolve({ ok: false, error: 'Sin respuesta de la PC' });
      }, 15000);
      try {
        off = ctx.realtime.on('client_command_result', (msg) => {
          const data = (msg && msg.data) || msg || {};
          if (Number(data.station_id) !== Number(station.id)) return;
          if (String(data.action || '') !== action) return;
          clearTimeout(timer);
          if (off) off();
          off = null;
          resolve(data.data || {});
        });
      } catch (err) { /* sin ws */ }
      void sendStationCommand(station, action, payload || {});
    });

    const render = () => {
      table.innerHTML = '';
      if (!rows.length) {
        table.appendChild(h('div', { class: 'fm-empty', text: 'Sin datos.' }));
        return;
      }
      if (current === 'system') {
        for (const [key, value] of Object.entries(rows[0] || {})) {
          table.appendChild(h('div', { class: 'sys-table__row' }, [
            h('span', { class: 'sys-table__key', text: key }),
            h('span', { text: String(value) }),
          ]));
        }
        return;
      }
      if (current === 'net') {
        for (const row of rows) {
          table.appendChild(h('div', { class: 'sys-table__row' }, [
            h('span', { class: 'sys-table__key', text: row.adapter || '' }),
            h('span', { text: `${row.ip || ''}   ${row.mac || ''}   ${row.gateway || ''}` }),
          ]));
        }
        return;
      }
      const head = h('div', { class: 'sys-table__row sys-table__row--head' });
      const cols = current === 'installed' ? ['Programa', 'Versión', 'Editor'] : ['PID', 'Nombre', 'Memoria'];
      for (const col of cols) head.appendChild(h('span', { text: col }));
      table.appendChild(head);
      for (const row of rows) {
        const line = h('button', { type: 'button', class: 'sys-table__row sys-table__row--item' });
        if (current === 'installed') {
          line.appendChild(h('span', { text: row.name }));
          line.appendChild(h('span', { text: row.version || '' }));
          line.appendChild(h('span', { text: row.publisher || '' }));
        } else {
          line.appendChild(h('span', { text: String(row.pid) }));
          line.appendChild(h('span', { text: row.name }));
          line.appendChild(h('span', { text: `${row.memory_mb || 0} MB` }));
          line.dataset.pid = String(row.pid || '');
          line.addEventListener('click', () => {
            table.querySelectorAll('.is-selected').forEach((el) => el.classList.remove('is-selected'));
            line.classList.add('is-selected');
          });
        }
        table.appendChild(line);
      }
    };

    const load = async (kind) => {
      current = kind;
      for (const btn of tabBar.children) btn.classList.toggle('is-active', btn.dataset.tab === kind);
      status.textContent = 'Consultando la PC…';
      const result = await request(kind === 'apps' ? 'apps' : kind, {});
      if (kind === 'system') {
        rows = result && result.hostname ? [{
          Equipo: result.hostname,
          Sistema: result.os,
          CPU: result.cpu,
          Arquitectura: result.arch,
          'CPU %': result.cpu_percent,
          'RAM %': result.ram_percent,
          'RAM total (GB)': result.ram_total_gb,
          Procesos: result.processes,
          'Encendido (h)': result.uptime_s ? Math.round(result.uptime_s / 3600) : '',
        }] : [];
      } else if (kind === 'apps') {
        rows = (result && result.apps) || [];
      } else {
        rows = (result && result.items) || [];
      }
      status.textContent = rows.length ? `${rows.length} registro(s).` : 'Sin datos.';
      render();
    };

    for (const tab of tabs) {
      const btn = h('button', { type: 'button', class: 'sys-tabs__btn', text: tab.label });
      btn.dataset.tab = tab.id;
      btn.addEventListener('click', () => void load(tab.id));
      tabBar.appendChild(btn);
    }

    const killSelected = h('button', { type: 'button', class: 'btn btn--sm', text: 'Terminar seleccionado' });
    killSelected.addEventListener('click', async () => {
      const selected = table.querySelector('.sys-table__row--item.is-selected');
      if (!selected || !selected.dataset.pid) { status.textContent = 'Elegí un proceso.'; return; }
      const result = await request('kill', { pid: Number(selected.dataset.pid) });
      status.textContent = result && result.ok ? 'Proceso terminado.' : 'No se pudo terminar.';
      void load('apps');
    });

    const killAll = h('button', { type: 'button', class: 'btn btn--sm', text: 'Terminar todo' });
    killAll.addEventListener('click', async () => {
      const pids = rows.map((row) => row.pid).filter(Boolean);
      if (!pids.length) return;
      const ok = await askConfirm({
        title: 'Terminar procesos',
        text: `Se cerrarán ${pids.length} procesos en ${name}. No se puede deshacer.`,
        confirmText: 'Terminar todo',
      });
      if (!ok) return;
      await sendStationCommand(station, 'kill', { pids });
      status.textContent = 'Orden enviada.';
      void load('apps');
    });

    const refresh = h('button', { type: 'button', class: 'btn btn--sm', text: 'Refrescar' });
    refresh.addEventListener('click', () => void load(current));

    openModal({
      title: `Información del sistema [${name}]`,
      width: 'min(980px, 96vw)',
      build: (body) => {
        body.appendChild(tabBar);
        body.appendChild(table);
        body.appendChild(status);
        body.appendChild(h('div', { class: 'est-modal-row est-modal-row--start' }, [killSelected, killAll, refresh]));
      },
      onClose: () => { if (off) off(); },
    });

    void load('apps');
  }

  function actionButton(def) {
    const btn = h('button', {
      class: `btn btn--sm est-action${kindClass(def.kind)}`,
      type: 'button',
      text: def.label,
      title: def.title || def.label,
      'data-action': def.key,
      'data-priority': String(actionPriority(def)),
    });
    if (def.disabled) {
      btn.disabled = true;
      btn.classList.add('is-disabled');
    } else {
      btn.classList.add('is-usable');
    }
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      if (btn.disabled) return;
      runDef(def, btn);
    });
    return btn;
  }

  async function runDef(def, btn) {
    if (!def) return;
    if (btn) btn.disabled = true;
    try {
      if (typeof def.run === 'function') await def.run();
    } catch (err) {
      toast(errorText(err), 'err');
    } finally {
      if (btn) btn.disabled = Boolean(def.disabled);
    }
  }

  /* ── helpers de sesión / estación ──────────────────────────────────────── */

  function stationPath(station) {
    const rawId = station && station.id;
    if (rawId === null || rawId === undefined || rawId === '') {
      throw new Error('La estación no tiene identificador.');
    }
    return encodeURIComponent(String(rawId));
  }

  async function getActiveSessions(force) {
    const now = Date.now();
    if (!force && sessionsCache.list && now - sessionsCache.at < SESSIONS_TTL_MS) {
      return sessionsCache.list;
    }
    const res = await api.get('/dashboard/active-sessions');
    sessionsCache = { at: Date.now(), list: toArray(res) };
    return sessionsCache.list;
  }

  async function resolveSessionId(station) {
    const direct = sessionIdOf(station);
    if (direct !== null) return direct;
    let list = [];
    try {
      list = await getActiveSessions(true);
    } catch (_) {
      list = [];
    }
    const found = list.find((row) => row && String(row.station_id) === String(station.id));
    if (!found) return null;
    const raw = found.session_id !== undefined ? found.session_id : found.id;
    return raw === null || raw === undefined ? null : raw;
  }

  async function startSession(station, options = {}) {
    const path = stationPath(station);
    const minutes = options.free ? 0 : (num(options.minutes) || 0);
    const payload = {
      minutes,
      free: Boolean(options.free),
      prepaid: Boolean(options.prepaid),
      payment_method: options.payment || 'Efectivo',
      minutes_limit: minutes,
      money_limit: options.free ? 0 : (num(options.money) || 0),
    };
    if (options.tariffId !== null && options.tariffId !== undefined && options.tariffId !== '') {
      payload.tariff_id = options.tariffId;
    }
    await api.post(`/stations/${path}/start`, payload);
    toast(options.free
      ? `Sesión de invitado iniciada en ${stationName(station)}`
      : `Sesión iniciada en ${stationName(station)}`, 'ok');
    await load();
  }

  async function startWithClient(station, client) {
    const clientId = client && client.id;
    if (clientId === null || clientId === undefined) throw new Error('El cliente no tiene identificador.');
    await api.post(`/stations/${stationPath(station)}/start-client`, null, { client_id: clientId });
    toast(`Sesión iniciada para ${clientDisplayName(client)} en ${stationName(station)}`, 'ok');
    setPickedClient(client);
    await load();
  }

  async function doStartGuest(station) {
    await startSession(station, { free: true, payment: 'Efectivo', prepaid: false });
  }

  async function doStartUser(station) {
    if (state.pickedClient) {
      await startWithClient(station, state.pickedClient);
      return;
    }
    openClientPickerDialog(station);
  }

  async function doSessionAction(station, action, okMessage) {
    const sessionId = await resolveSessionId(station);
    if (sessionId === null) throw new Error(`No se encontró la sesión activa de ${stationName(station)}.`);
    await api.post(`/stations/sessions/${encodeURIComponent(String(sessionId))}/${action}`);
    toast(okMessage, 'ok');
    await load();
  }

  async function doCancelSession(station) {
    const ok = await askConfirm({
      title: 'Finalizar sin cobrar',
      text: `La sesión de ${stationName(station)} se cerrará sin cobro ni movimiento de caja.`,
      ok: 'Finalizar sin cobrar',
      cancel: 'Cancelar',
    });
    if (!ok) return;
    const sessionId = await resolveSessionId(station);
    if (sessionId === null) throw new Error(`No se encontró la sesión activa de ${stationName(station)}.`);
    await api.post(`/stations/sessions/${encodeURIComponent(String(sessionId))}/cancel`);
    toast(`Sesión finalizada sin cobro en ${stationName(station)}`, 'ok');
    await load();
  }

  async function doShutdown(station) {
    const ok = await askConfirm({
      title: 'Apagar PC',
      text: `Se enviará la orden de apagado a ${stationName(station)}. Si tiene una sesión activa se interrumpirá.`,
      ok: 'Apagar',
      cancel: 'Cancelar',
    });
    if (!ok) return;
    await api.post(`/stations/${stationPath(station)}/shutdown`);
    toast(`Orden de apagado enviada a ${stationName(station)}`, 'ok');
    await load();
  }

  function onUpdateClientTop() {
    // Con varias PCs seleccionadas, el botón superior actualiza todas.
    if (state.selectedIds.size > 1) {
      const many = selectedStations();
      if (!many.length) { toast('Seleccioná una PC en la lista para actualizarla.', 'info'); return; }
      void (async () => {
        const ok = await askConfirm({
          title: 'Actualizar cliente',
          text: `Se enviará la actualización a ${many.length} PCs seleccionadas. Cada una se cerrará, instalará el paquete y volverá a abrirse.`,
          ok: 'Actualizar',
          cancel: 'Cancelar',
        });
        if (!ok) return;
        const results = await Promise.all(many.map(async (item) => {
          try {
            await api.post(`/stations/${encodeURIComponent(String(item.id))}/update-client`);
            return { station: item, ok: true };
          } catch (err) {
            return { station: item, ok: false, error: errorText(err) };
          }
        }));
        const failed = results.filter((r) => !r.ok);
        toast(`Actualización enviada a ${results.length - failed.length} de ${results.length} PCs`, failed.length ? 'err' : 'ok');
        clearSelection();
      })();
      return;
    }
    const station = selectedStation();
    if (!station) {
      toast('Seleccioná una PC en la lista para actualizarla.', 'info');
      return;
    }
    // No se exige el semáforo: el servidor comprueba la conexión real y
    // responde si el cliente no está conectado.
    void doUpdateClient(station);
  }

  async function doReboot(station) {
    const ok = await askConfirm({
      title: 'Reiniciar PC',
      text: `Se reiniciará ${stationName(station)}. Guardá el trabajo abierto antes de continuar.`,
      ok: 'Reiniciar',
      cancel: 'Cancelar',
    });
    if (!ok) return;
    try {
      await api.post(`/stations/${stationPath(station)}/reboot`);
      toast(`Reinicio enviado a ${stationName(station)}`, 'ok');
    } catch (err) {
      toast(err && err.detail ? err.detail : 'No se pudo reiniciar la PC', 'err');
    }
  }

  async function doUpdateClient(station) {
    // Se muestra qué paquete hay (fecha/tamaño) y se permite forzar un retroceso.
    let pkg = null;
    try {
      pkg = await api.get('/updates/package/status');
    } catch (err) {
      pkg = null;
    }
    const when = pkg && pkg.updated_at
      ? new Date(Number(pkg.updated_at) * 1000).toLocaleString()
      : 'sin fecha';
    const size = pkg && pkg.size ? `${(Number(pkg.size) / (1024 * 1024)).toFixed(1)} MB` : '—';

    const forceBox = document.createElement('input');
    forceBox.type = 'checkbox';
    const forceRow = document.createElement('label');
    forceRow.style.cssText = 'display:flex;gap:8px;align-items:flex-start;margin-top:10px;font-size:12px;line-height:1.4';
    const forceText = document.createElement('span');
    forceText.textContent = 'Forzar instalación aunque el paquete sea más viejo que el cliente (permite bajar de versión).';
    forceRow.append(forceBox, forceText);

    const runUpdate = async (close) => {
      const force = Boolean(forceBox.checked);
      try { if (typeof close === 'function') close(); } catch { /* ya cerrado */ }
      try {
        await api.post(`/stations/${stationPath(station)}/update-client${force ? '?force=true' : ''}`);
        toast(force
          ? `Actualización forzada enviada a ${stationName(station)}`
          : `Actualización enviada a ${stationName(station)}`, 'ok');
      } catch (err) {
        const detail = String((err && (err.detail || err.message)) || '');
        toast(detail || 'No se pudo enviar la actualización', 'err');
        if (/paquete de actualizaci/i.test(detail)) {
          await offerUpdatePackage(station);
        }
      }
    };

    const runConfig = async (close) => {
      try { if (typeof close === 'function') close(); } catch { /* ya cerrado */ }
      try {
        await api.post(`/stations/${stationPath(station)}/cmd`, { action: 'sync_config', payload: {} });
        toast(`Configuración enviada a ${stationName(station)}`, 'ok');
      } catch (err) {
        toast(String((err && (err.detail || err.message)) || 'No se pudo enviar la configuración'), 'err');
      }
    };

    openModal({
      title: 'Actualizar cliente',
      width: 'min(560px, 94vw)',
      actions: [
        { label: 'Cancelar', kind: 'ghost' },
        { label: 'Enviar configuración', kind: 'ghost', onClick: runConfig },
        { label: 'Actualizar versión', kind: 'primary', onClick: runUpdate },
      ],
      build: (el, close) => {
        const p1 = document.createElement('p');
        p1.style.cssText = 'font-size:13px;line-height:1.5;margin:0 0 8px';
        p1.textContent = `Se enviará la orden de actualización a ${stationName(station)}. El cliente se cerrará, instalará el paquete y volverá a abrirse.`;
        el.appendChild(p1);

        const box = document.createElement('div');
        box.style.cssText = 'border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:10px 12px;font-size:12px;line-height:1.6';
        const line1 = document.createElement('div');
        line1.textContent = `Paquete: ${pkg && pkg.file ? pkg.file : 'no encontrado'}`;
        const line2 = document.createElement('div');
        line2.textContent = `Fecha del paquete: ${when}`;
        const line3 = document.createElement('div');
        line3.textContent = `Tamaño: ${size}`;
        box.append(line1, line2, line3);
        el.appendChild(box);

        const note = document.createElement('p');
        note.style.cssText = 'font-size:12px;color:#9aa7bd;margin:8px 0 0';
        note.textContent = 'Las dos acciones son independientes: la configuración no reinstala nada y la versión no toca tus ajustes.';
        el.appendChild(note);
        el.appendChild(forceRow);

      },
    });
  }

  /**
   * Si falta el instalador en Servidor\updates, se lo pide al operador:
   * elige el .exe, se sube al servidor en la carpeta correcta y se reintenta.
   */
  async function offerUpdatePackage(station) {
    const pick = await askConfirm({
      title: 'Falta el instalador',
      text: 'No hay paquete de actualización en Servidor\\updates. ¿Querés elegir el instalador ahora? Se copiará a esa carpeta automáticamente.',
      ok: 'Elegir instalador',
      cancel: 'Cancelar',
    });
    if (!pick) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.exe';
    input.style.display = 'none';
    document.body.appendChild(input);
    await new Promise((resolve) => {
      input.addEventListener('change', resolve, { once: true });
      input.click();
    });
    const file = input.files && input.files[0];
    input.remove();
    if (!file) return;
    if (!/\.exe$/i.test(file.name)) {
      toast('Elegí el instalador (.exe)', 'err');
      return;
    }
    if (file.size < 1024 * 1024) {
      toast('El archivo parece incompleto (menos de 1 MB)', 'err');
      return;
    }
    toast('Copiando el instalador al servidor…', 'info');
    try {
      const resp = await fetch('/api/updates/package', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name),
          'X-Host-Token': api.token || '',
        },
        body: file,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data || data.ok === false) {
        throw new Error((data && data.detail) || `Error ${resp.status}`);
      }
      toast('Instalador copiado. Enviando la actualización…', 'ok');
      try {
        await api.post(`/stations/${stationPath(station)}/update-client`);
        toast(`Actualización enviada a ${stationName(station)}`, 'ok');
      } catch (err2) {
        toast((err2 && (err2.detail || err2.message)) || 'No se pudo enviar la actualización', 'err');
      }
    } catch (err) {
      toast(`No se pudo copiar el instalador: ${err.message || err}`, 'err');
    }
  }

  async function doShutdownInactive() {
    const targets = idleShutdownTargets();
    if (!targets.length) {
      toast('No hay PCs disponibles o bloqueadas para apagar.', 'info');
      return;
    }
    const names = targets.map(stationName);
    const preview = names.slice(0, 8).join(', ') + (names.length > 8 ? ` y ${names.length - 8} más` : '');
    const ok = await askConfirm({
      title: 'Apagar inactivas',
      text: `Se enviará la orden de apagado a ${targets.length} PCs: ${preview}.`,
      ok: 'Apagar todas',
      cancel: 'Cancelar',
    });
    if (!ok) return;

    const results = [];
    for (const station of targets) {
      try {
        await api.post(`/stations/${stationPath(station)}/shutdown`);
        results.push({ name: stationName(station), ok: true });
      } catch (err) {
        results.push({ name: stationName(station), ok: false, error: errorText(err) });
      }
    }
    const okCount = results.filter((result) => result.ok).length;
    toast(`Apagado enviado a ${okCount} de ${results.length} PCs`, okCount === results.length ? 'ok' : 'err');
    await load();
    showShutdownSummary(results);
  }

  function showShutdownSummary(results) {
    const okCount = results.filter((result) => result.ok).length;
    openModal({
      title: 'Resumen de apagado',
      subtitle: `${okCount} de ${results.length} PCs aceptaron la orden`,
      width: 'min(540px, calc(100vw - 48px))',
      build(body) {
        const list = h('div', { class: 'est-hist' });
        for (const result of results) {
          const meta = result.ok ? ['⏻', 'Orden enviada'] : ['✖', result.error || 'Error'];
          list.appendChild(h('div', { class: 'est-hist__row' },
            h('span', { class: 'est-hist__icon', text: meta[0] }),
            h('div', { class: 'est-hist__body' },
              h('span', { class: 'est-hist__desc', text: result.name }),
              h('span', { class: 'est-hist__meta', text: meta[1] }),
            ),
          ));
        }
        body.appendChild(list);
      },
      actions: [{ label: 'Cerrar', kind: 'ghost', onClick: (close) => close() }],
    });
  }

  async function doWol(station) {
    const mac = str(station.mac_address);
    if (!mac) throw new Error('La estación no tiene MAC configurada.');
    if (!(ctx.api && typeof ctx.api.native === 'function')) {
      throw new Error('El host local no expone /native/wol.');
    }
    await ctx.api.native('/native/wol', { mac });
    toast(`Wake on LAN enviado a ${stationName(station)}`, 'ok');
  }

  async function doDelete(station) {
    const ok = await askConfirm({
      title: 'Eliminar estación',
      text: `${stationName(station)} se eliminará de forma permanente. Esta acción no se puede deshacer.`,
      ok: 'Eliminar',
      cancel: 'Cancelar',
    });
    if (!ok) return;
    if (typeof api.del !== 'function') throw new Error('La API no soporta eliminaciones.');
    await api.del(`/stations/${stationPath(station)}`);
    toast(`Estación eliminada: ${stationName(station)}`, 'ok');
    state.selectedId = null;
    state.detailSig = null;
    await load();
  }

  /* ── tarifa de la sesión ───────────────────────────────────────────────── */

  async function applySessionTariff(station, tariffId) {
    const sessionId = await resolveSessionId(station);
    if (sessionId === null) throw new Error(`No se encontró la sesión activa de ${stationName(station)}.`);
    const path = `/stations/sessions/${encodeURIComponent(String(sessionId))}/change-rate`;
    const tariff = state.tariffs.find((item) => String(item.id) === String(tariffId));
    if (tariff && tariff.id !== null && tariff.id !== undefined) {
      try {
        await api.post(path, { tariff_id: tariff.id });
        toast('Tarifa actualizada en ' + stationName(station), 'ok');
        await load();
        return;
      } catch (_) { /* backend que acepta rate_per_hour */ }
    }
    const rate = tariff ? tariff.rate : num(tariffId);
    if (rate === null) throw new Error('No se pudo determinar la tarifa seleccionada.');
    await api.post(path, { rate_per_hour: rate });
    toast('Tarifa actualizada en ' + stationName(station), 'ok');
    await load();
  }

  async function changeSessionRate(sessionId, rateValue) {
    const path = `/stations/sessions/${encodeURIComponent(String(sessionId))}/change-rate`;
    try {
      return await api.post(path, { rate_per_hour: rateValue });
    } catch (firstError) {
      let tariffs = [];
      try {
        const res = await api.get('/tariffs/rates');
        if (Array.isArray(res)) tariffs = res;
      } catch (_) {
        tariffs = [];
      }
      const usable = tariffs
        .map((item) => {
          if (!item || typeof item !== 'object') return null;
          const price = num(item.rate_per_hour) !== null ? num(item.rate_per_hour) : num(item.price_per_hour);
          if (price === null) return null;
          if (item.active === false || item.is_active === false) return null;
          return { id: item.id, price };
        })
        .filter(Boolean);
      if (!usable.length) throw firstError;
      usable.sort((a, b) => Math.abs(a.price - rateValue) - Math.abs(b.price - rateValue));
      return api.post(path, { tariff_id: usable[0].id });
    }
  }

  /* ── diálogo: iniciar como administrador ───────────────────────────────── */

  function openAdminStartDialog(station) {
    let path = '';
    try {
      path = stationPath(station);
    } catch (err) {
      toast(errorText(err), 'err');
      return;
    }
    let busy = false;
    let closeDialog = () => {};

    openModal({
      title: 'Iniciar como administrador',
      subtitle: stationName(station),
      width: 'min(520px, calc(100vw - 48px))',
      build(body, close) {
        closeDialog = close;
        const defaultUser = str(ctx.auth && ctx.auth.user && ctx.auth.user.username);
        const userInput = h('input', {
          class: 'input',
          type: 'text',
          value: defaultUser,
          placeholder: 'usuario del personal',
          autocomplete: 'off',
          'aria-label': 'Usuario administrador',
        });
        const allowMulti = h('input', { type: 'checkbox', id: 'est-allow-multi' });
        const note = h('p', { class: 'est-note', role: 'status' });
        const submit = h('button', {
          class: 'btn btn--primary btn--block',
          type: 'button',
          text: 'Iniciar sesión de administrador',
        });
        submit.addEventListener('click', async () => {
          if (busy) return;
          const username = userInput.value.trim();
          if (!username) {
            setNote(note, 'Ingresá el usuario del personal.', 'err');
            try { userInput.focus(); } catch (_) { /* sin foco */ }
            return;
          }
          busy = true;
          submit.disabled = true;
          setNote(note, 'Iniciando sesión…');
          try {
            await api.post(`/stations/${path}/start-admin`, null, {
              username,
              allow_multi: Boolean(allowMulti.checked),
            });
            toast(`Sesión administrativa iniciada en ${stationName(station)}`, 'ok');
            closeDialog();
            await load();
          } catch (err) {
            setNote(note, errorText(err), 'err');
            toast(errorText(err), 'err');
          } finally {
            busy = false;
            submit.disabled = false;
          }
        });
        userInput.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            submit.click();
          }
        });
        body.append(
          h('div', { class: 'est-field' }, h('label', { text: 'Usuario del personal' }), userInput),
          h('label', { class: 'est-check', for: 'est-allow-multi' },
            allowMulti,
            h('span', { text: 'Permitir varias sesiones abiertas con este usuario' }),
          ),
          note,
          submit,
        );
      },
      actions: [{ label: 'Cancelar', kind: 'ghost', onClick: (close) => close() }],
    });
  }

  /* ── diálogo: agregar tiempo (con cobro opcional al saldo) ─────────────── */

  async function openAddTimeDialog(station) {
    if (!state.clientsLoaded) {
      try { await loadClients(); } catch (_) { /* sin clientes */ }
    }
    if (disposed) return;

    const initial = dialogClientInfo(station);
    let client = initial.client;
    const clientFromSession = Boolean(initial.fromSession && initial.client);
    const sessionDisplayName = initial.name;
    let rate = num(station.rate_per_hour);
    if (rate === null) {
      try {
        const list = await getActiveSessions(true);
        const row = list.find((item) => item && String(item.station_id) === String(station.id));
        rate = num(row && row.rate_per_hour);
      } catch (_) {
        rate = null;
      }
    }
    let sid = null;
    let busy = false;
    let chargeWallet = false;
    let closeDialog = () => {};

    openModal({
      title: 'Agregar tiempo',
      subtitle: `${stationName(station)} · tiempo extra`,
      width: 'min(560px, calc(100vw - 48px))',
      build(body, close) {
        closeDialog = close;

        const clientBox = h('div', { class: 'est-clientbox' });
        const amountEl = h('span', { class: 'est-timeamount__value mono' });
        const minutesInput = h('input', {
          class: 'input',
          type: 'number',
          min: '1',
          max: String(MAX_ADD_MINUTES),
          step: '5',
          value: '15',
          'aria-label': 'Minutos a agregar',
        });
        const presets = h('div', { class: 'est-presets est-presets--money' });
        const payCheck = h('input', { type: 'checkbox', id: 'est-addtime-wallet' });
        const payRow = h('label', { class: 'est-check', for: 'est-addtime-wallet' },
          payCheck,
          h('span', { text: 'Cobrar el tiempo extra al saldo del cliente' }),
        );
        const payHint = h('p', { class: 'est-note' });
        const note = h('p', { class: 'est-note', role: 'status' });
        const submit = h('button', { class: 'btn btn--primary btn--block', type: 'button', text: 'Agregar tiempo' });

        function amountFor(value) {
          const mins = num(value);
          if (rate === null || mins === null) return null;
          return (rate * mins) / 60;
        }

        async function changeClient() {
          const picked = await pickClient({
            title: 'Cliente para el tiempo extra',
            subtitle: stationName(station),
          });
          if (picked === undefined) return;
          setPickedClient(picked);
          client = picked;
          paintClient();
          recalc();
        }

        function paintClient() {
          clientBox.textContent = '';
          const main = h('div', { class: 'est-clientbox__main' });
          if (client) {
            main.append(
              h('span', { class: 'est-clientbox__name', text: clientDisplayName(client) }),
              h('span', { class: 'est-clientbox__meta', text: clientMetaText(client) || 'Sin saldo ni puntos' }),
            );
            clientBox.appendChild(main);
            if (!clientFromSession) {
              const change = h('button', { class: 'btn btn--sm', type: 'button', text: 'Cambiar' });
              change.addEventListener('click', changeClient);
              clientBox.appendChild(change);
            }
          } else {
            main.append(
              h('span', { class: 'est-clientbox__name', text: sessionDisplayName || 'Sin cliente' }),
              h('span', {
                class: 'est-clientbox__meta',
                text: clientFromSession
                  ? 'Cliente de la sesión sin cuenta asociada'
                  : 'Sin cliente / Público general',
              }),
            );
            clientBox.appendChild(main);
            if (!clientFromSession) {
              const pick = h('button', { class: 'btn btn--sm', type: 'button', text: 'Elegir cliente' });
              pick.addEventListener('click', changeClient);
              clientBox.appendChild(pick);
            }
          }
        }

        function recalc() {
          const minutes = num(minutesInput.value) || 0;
          const amount = amountFor(minutes);
          setText(amountEl, amount === null ? '—' : money(amount));
          const hasAccount = Boolean(client && client.id !== null && client.id !== undefined);
          const enough = hasAccount && amount !== null && balanceOf(client) >= amount;
          if (!hasAccount) {
            payCheck.checked = false;
            chargeWallet = false;
            payCheck.disabled = true;
            if (clientFromSession) {
              setNote(payHint, 'El cliente de la sesión no tiene cuenta asociada para debitar saldo.', 'err');
            } else if (amount === null) {
              setNote(payHint, 'La estación no tiene tarifa definida; no se puede calcular el importe.', 'err');
            } else {
              setNote(payHint, 'Elegí un cliente para poder cobrar con saldo.', '');
            }
            return;
          }
          if (!enough) {
            payCheck.checked = false;
            chargeWallet = false;
            payCheck.disabled = true;
            setNote(payHint, `Saldo insuficiente: disponible ${money(balanceOf(client))} de ${money(amount)}.`, 'err');
            return;
          }
          payCheck.disabled = false;
          chargeWallet = Boolean(payCheck.checked);
          setNote(payHint, `Saldo disponible: ${money(balanceOf(client))}.`);
        }

        payCheck.addEventListener('change', () => {
          chargeWallet = Boolean(payCheck.checked) && !payCheck.disabled;
        });
        minutesInput.addEventListener('input', recalc);
        for (const presetMinutes of [15, 30, 45, 60, 90]) {
          const btn = h('button', { class: 'btn est-preset', type: 'button' },
            h('span', { class: 'est-preset__min', text: `${presetMinutes} min` }));
          btn.addEventListener('click', () => {
            minutesInput.value = String(presetMinutes);
            recalc();
          });
          presets.appendChild(btn);
        }

        submit.addEventListener('click', async () => {
          if (busy) return;
          const minutes = num(minutesInput.value);
          if (minutes === null || minutes < 1 || minutes > MAX_ADD_MINUTES) {
            setNote(note, `Ingresá entre 1 y ${MAX_ADD_MINUTES} minutos.`, 'err');
            return;
          }
          const amount = amountFor(minutes);
          if (chargeWallet) {
            if (!client || client.id === null || client.id === undefined) {
              setNote(note, 'No hay cliente registrado para cobrar con saldo.', 'err');
              return;
            }
            if (amount === null || balanceOf(client) < amount) {
              setNote(note, 'Saldo insuficiente para cobrar el tiempo extra.', 'err');
              return;
            }
          }
          busy = true;
          submit.disabled = true;
          setNote(note, chargeWallet ? 'Agregando tiempo y debitando saldo…' : 'Agregando tiempo…');
          let timeAdded = false;
          try {
            if (sid === null) {
              sid = await resolveSessionId(station);
              if (sid === null) throw new Error('No se encontró la sesión activa.');
            }
            await api.post(`/stations/sessions/${encodeURIComponent(String(sid))}/add-time`, {
              minutes: Math.round(minutes),
            });
            timeAdded = true;
            if (chargeWallet && client && amount !== null) {
              try {
                await debitClientWallet(client, amount);
              } catch (debitErr) {
                setNote(note, `Tiempo agregado, pero no se pudo debitar el saldo: ${errorText(debitErr)}`, 'err');
                toast('Tiempo agregado. No se pudo debitar el saldo.', 'err');
                await load();
                return;
              }
            }
            toast(
              chargeWallet
                ? `${Math.round(minutes)} min agregados · ${money(amount)} debitados del saldo`
                : `${Math.round(minutes)} min agregados en ${stationName(station)}`,
              'ok',
            );
            closeDialog();
            await load();
            if (chargeWallet) loadClients(true).catch(() => {});
          } catch (err) {
            const message = timeAdded
              ? `El tiempo se agregó pero hubo un error: ${errorText(err)}`
              : errorText(err);
            setNote(note, message, 'err');
            toast(message, 'err');
          } finally {
            busy = false;
            submit.disabled = false;
          }
        });

        paintClient();
        recalc();
        body.append(
          h('div', { class: 'est-sectionlabel', text: 'Cliente' }),
          clientBox,
          h('div', { class: 'est-timeamount' },
            h('span', { class: 'est-sectionlabel', text: 'Importe del tiempo extra' }),
            amountEl,
          ),
          h('p', { class: 'est-note', text: 'Calculado con la tarifa de la sesión (tarifa × minutos / 60). El cobro final lo hace el servidor.' }),
          presets,
          h('div', { class: 'est-field' }, h('label', { text: 'Minutos' }), minutesInput),
          payRow,
          payHint,
          note,
          submit,
        );
      },
      actions: [{ label: 'Cancelar', kind: 'ghost', onClick: (close) => close() }],
    });
  }

  /* ── diálogo: elegir cliente (acción Usuario) ──────────────────────────── */

  function isSelectableClient(client) {
    if (!client || client.is_active === false) return false;
    const key = str(client.username).toUpperCase().replace(/\s+/g, '_');
    return !['PUBLICO', 'GENERAL', 'PUBLICO_GENERAL', '__PUBLIC__'].includes(key);
  }

  async function openClientPickerDialog(station) {
    const client = await pickClient({
      title: 'Iniciar sesión con cliente',
      subtitle: stationName(station),
    });
    if (client === undefined) return;   // canceló
    if (client === null) {
      toast('Elegí un cliente para iniciar la sesión.', 'info');
      return;
    }
    try {
      await startWithClient(station, client);
    } catch (err) {
      toast(errorText(err), 'err');
    }
  }

  /* ── diálogo: cobrar y cerrar ──────────────────────────────────────────── */

  async function openChargeDialog(station) {
    let sessionId = sessionIdOf(station);
    let sessionInfo = null;
    if (sessionId === null) {
      try {
        const list = await getActiveSessions(true);
        sessionInfo = list.find((row) => row && String(row.station_id) === String(station.id)) || null;
      } catch (_) { sessionInfo = null; }
    }
    if (sessionId === null && sessionInfo) {
      const raw = sessionInfo.session_id !== undefined ? sessionInfo.session_id : sessionInfo.id;
      sessionId = raw === null || raw === undefined ? null : raw;
    }
    if (!state.clientsLoaded) {
      try { await loadClients(); } catch (_) { /* sin clientes */ }
    }
    if (disposed) return;

    const live = currentLive(station);
    const baseAmount = live ? liveCost(live) : (num(station.session_total_cost) !== null ? num(station.session_total_cost) : estimateOf(station));
    const amount = Math.max(0, round2(baseAmount || 0));
    const client = resolveStationClient(station) || state.pickedClient || null;
    const saldo = client ? num(client.balance) : null;
    const pendingOrders = pendingCafeteriaOrders(station);
    const pendingTotal = round2(pendingOrders.reduce((sum, order) => sum + cafeteriaOrderTotal(order), 0));
    const frozenSeconds = live ? liveSeconds(live) : (num(station.session_elapsed_seconds) || 0);
    let includeOrders = false;
    const receivedInput = h('input', {
      class: 'input', type: 'number', min: '0', step: '0.01',
      placeholder: '¿Con cuánto pagó?', 'aria-label': 'Efectivo recibido',
    });
    const changeEl = h('strong', { class: 'mono', text: money(0) });
    const cashRow = h('label', { class: 'est-cashfield' },
      h('span', { text: 'Efectivo recibido' }), receivedInput,
      h('span', { class: 'est-cashfield__change' }, h('small', { text: 'Cambio' }), changeEl),
    );
    let method = (saldo !== null && saldo >= amount && amount > 0) ? 'wallet' : 'cash';
    let busy = false;

    const chips = new Map();
    const chipRow = h('div', { class: 'est-pay' });
    for (const option of PAYMENT_OPTIONS) {
      const btn = h('button', { class: `btn${option.code === method ? ' is-selected' : ''}`, type: 'button', text: option.label });
      btn.addEventListener('click', () => {
        method = option.code;
        for (const [code, node] of chips) node.classList.toggle('is-selected', code === method);
        syncCash();
      });
      chips.set(option.code, btn);
      chipRow.appendChild(btn);
    }

    const ordersCheck = h('input', { type: 'checkbox', id: 'est-charge-orders' });
    function totalToPay() {
      return round2(amount + (includeOrders ? pendingTotal : 0));
    }
    function syncCash() {
      const cash = method === 'cash';
      cashRow.hidden = !cash;
      if (cash) {
        const received = num(receivedInput.value);
        const change = received === null ? 0 : round2(received - totalToPay());
        changeEl.textContent = money(change);
        changeEl.classList.toggle('is-neg', received !== null && change < 0);
      }
    }
    receivedInput.addEventListener('input', syncCash);
    ordersCheck.addEventListener('change', () => { includeOrders = Boolean(ordersCheck.checked); syncCash(); });

    const errorEl = h('p', { class: 'est-note', role: 'alert' });

    openModal({
      title: 'Cobrar y cerrar',
      subtitle: `${stationName(station)}${sessionUser(station) ? ` · ${sessionUser(station)}` : ''}`,
      width: 'min(520px, calc(100vw - 40px))',
      actions: [
        { label: 'Cancelar', kind: 'ghost' },
        {
          label: 'Cobrar y cerrar',
          kind: 'primary',
          onClick: async (close) => {
            if (busy) return;
            const payAmount = totalToPay();
            const received = method === 'cash' ? num(receivedInput.value) : null;
            if (received !== null && received + 0.001 < payAmount) {
              errorEl.textContent = `Faltan ${money(payAmount - received)} para cubrir el total.`;
              return;
            }
            if (method === 'wallet' && (!client || saldo === null || saldo < payAmount)) {
              errorEl.textContent = 'Saldo insuficiente para cobrar con saldo.';
              return;
            }
            busy = true;
            try {
              let sid = sessionId;
              if (sid === null) sid = await ensureSessionId(station);
              if (payAmount > 0) {
                if (method === 'wallet') {
                  await debitClientWallet(client, payAmount);
                } else {
                  const label = (PAYMENT_OPTIONS.find((o) => o.code === method) || {}).label || method;
                  await registerCashMovement(
                    payAmount,
                    `Cobro sesión ${stationName(station)} · ${duration(live ? liveSeconds(live) : 0)} · ${label}`,
                    method,
                  );
                }
              }
              await api.post(`/stations/sessions/${encodeURIComponent(String(sid))}/end`, {
                payment_method: method,
                operator_id: operatorId(),
                already_charged: true,
              });
              if (includeOrders && pendingOrders.length) {
                try {
                  await settleCafeteriaOrders(pendingOrders, method, { registerCash: false, addHistory: true, saleId: `session-${sid}` });
                } catch (_) { /* pedidos quedan pendientes */ }
              }
              close(true);
              const change = received !== null ? round2(received - payAmount) : null;
              toast(`Cobrado ${money(payAmount)}${change !== null && change > 0 ? ` · Cambio ${money(change)}` : ''} · sesión cerrada en ${stationName(station)}`, 'ok');
              await load();
              if (method === 'wallet') loadClients(true).catch(() => {});
            } catch (err) {
              errorEl.textContent = errorText(err);
              busy = false;
            }
          },
        },
      ],
      build(body) {
        const box = h('div', { class: 'est-quickcharge' });
        const parts = [
          h('div', { class: 'est-quickcharge__total' },
            h('span', { class: 'est-quickcharge__label', text: 'Total a cobrar' }),
            h('strong', { class: 'mono', text: money(amount) }),
          ),
          h('div', { class: 'est-quickcharge__time', text: `Tiempo al abrir: ${duration(frozenSeconds)} · el reloj se detiene al cobrar` }),
          h('div', { class: 'est-quickcharge__client' },
            h('span', { text: client ? clientDisplayName(client) : (sessionUser(station) || 'Público general') }),
            saldo !== null ? h('small', { text: `Saldo ${money(saldo)}` }) : null,
          ),
          h('div', { class: 'est-sectionlabel', text: 'Forma de cobro' }),
          chipRow,
          cashRow,
        ];
        if (pendingOrders.length) {
          parts.push(h('label', { class: 'est-check' }, ordersCheck,
            h('span', { text: `Incluir cafetería pendiente (${money(pendingTotal)})` })));
        }
        parts.push(errorEl);
        box.append(...parts.filter(Boolean));
        box.appendChild(hint);
        syncCash();
        body.appendChild(box);
      },
    });
  }

  /* ── diálogo: pedido de cafetería ──────────────────────────────────────── */

  const CAFETERIA_ICONS = {
    general: '📦', drink: '🥤', bebidas: '🥤', water: '💧', agua: '💧',
    coffee: '☕', cafe: '☕', snack: '🍟', snacks: '🍟', food: '🍽️',
    comida: '🍽️', dessert: '🍩', postres: '🍩', usb: '💾', print: '🖨️',
    headset: '🎧', service: '🛠️', servicios: '🛠️', accessory: '🎮',
    accesorios: '🎮',
  };

  function cafeteriaImageUrl(product) {
    const source = product && typeof product === 'object'
      ? (product.image_url || product.imageUrl || product.imagePath || product.image_path)
      : product;
    const text = str(source).trim();
    if (!text) return null;
    if (/^(data:|blob:|https?:\/\/|\/)/i.test(text)) return text;
    if (/^static\//i.test(text)) return `/${text}`;
    return `/static/products/${text.replace(/^products\//i, '')}`;
  }

  function cafeteriaProductArt(product, className) {
    const wrap = h('span', { class: className });
    wrap.appendChild(h('span', { class: 'product-art__fallback', text: product.icon || '📦' }));
    const url = cafeteriaImageUrl(product);
    if (url) {
      const img = h('img', { class: 'product-art__img', src: url, alt: '', loading: 'lazy' });
      img.addEventListener('error', () => img.remove());
      wrap.appendChild(img);
    }
    return wrap;
  }

  function cafeteriaIcon(raw) {
    const key = str(raw && (raw.icon_key || raw.icon || raw.category)).trim().toLowerCase();
    if (!key) return CAFETERIA_ICONS.general;
    if (CAFETERIA_ICONS[key]) return CAFETERIA_ICONS[key];
    if ([...key].length <= 2) return key;
    return CAFETERIA_ICONS.general;
  }

  function normalizeProduct(raw, index) {
    if (!raw || typeof raw !== 'object') return null;
    const name = str(raw.description || raw.name || raw.title);
    if (!name) return null;
    const rawPrice = raw.sale_price !== undefined && raw.sale_price !== null
      ? raw.sale_price : raw.price;
    const id = raw.id !== undefined && raw.id !== null ? String(raw.id) : `p${index}`;
    const rawStock = num(raw.stock);
    const inventory = raw.inventory_enabled !== false;
    return {
      key: id,
      id,
      name,
      price: round2(num(rawPrice) !== null ? num(rawPrice) : 0),
      category: str(raw.category) || 'Otros',
      icon: cafeteriaIcon(raw),
      imagePath: str(raw.image_path),
      imageUrl: str(raw.image_url),
      inventory,
      stock: rawStock === null ? null : Math.max(0, rawStock),
      waitMinutes: Math.trunc(num(raw.wait_minutes) || 0),
      allowPoints: raw.allow_points === true,
      pointsCost: Math.trunc(num(raw.points_cost) || 0),
      barcode: str(raw.barcode || raw.code),
    };
  }

  function cafeteriaPayLabel(code) {
    if (code === 'wallet') return 'Saldo';
    if (code === 'card') return 'Tarjeta';
    if (code === 'cash') return 'Efectivo';
    return 'Sin cobrar';
  }

  function openCafeteriaReceipt(receipt) {
    const total = num(receipt.total) || 0;
    const items = Array.isArray(receipt.items) ? receipt.items : [];
    openModal({
      title: receipt.pending ? 'Pedido registrado' : 'Venta registrada',
      subtitle: `${stationNameFallback(receipt.stationName)} · ${receipt.clientName || 'Público general'}`,
      width: 'min(620px, calc(100vw - 40px))',
      build(body) {
        const hero = h('div', { class: 'caf-receipt__hero' },
          h('span', { class: 'caf-receipt__eyebrow', text: receipt.pending ? 'PEDIDO' : 'VENTA' }),
          h('strong', { class: 'caf-receipt__number', text: `#${receipt.ticketNo}` }),
          h('span', { class: 'caf-receipt__status', text: receipt.pending ? 'Pendiente de cobro' : 'Cobrada' }),
        );
        const amount = h('div', { class: 'caf-receipt__amount' },
          h('span', { class: 'caf-receipt__amountlabel', text: 'Total' }),
          h('strong', { class: 'caf-receipt__total', text: money(total) }),
        );
        const lines = h('div', { class: 'caf-receipt__lines' });
        for (const item of items) {
          lines.appendChild(h('div', { class: 'caf-receipt__line' },
            h('span', { class: 'caf-receipt__lineqty', text: `${item.qty}×` }),
            h('span', { class: 'caf-receipt__linename', text: item.name }),
            h('span', { class: 'caf-receipt__lineamount mono', text: money(Number(item.subtotal) || Number(item.unit_price || item.price || 0) * Number(item.qty || 0)) }),
          ));
        }
        const meta = h('div', { class: 'caf-receipt__meta' },
          h('div', null, h('span', { class: 'caf-receipt__metak', text: 'Método' }), h('strong', { text: receipt.paymentLabel || 'Sin cobrar' })),
          h('div', null, h('span', { class: 'caf-receipt__metak', text: 'Artículos' }), h('strong', { text: `${receipt.itemCount} ítem${receipt.itemCount === 1 ? '' : 's'}` })),
          h('div', null, h('span', { class: 'caf-receipt__metak', text: 'Cliente' }), h('strong', { text: receipt.clientName || 'Público general' })),
        );
        const foot = h('div', { class: 'caf-receipt__foot' },
          h('span', { class: 'caf-receipt__ok', text: '✓' }),
          h('span', { text: receipt.pending ? 'El pedido quedó guardado y aparecerá en Notificaciones.' : 'La venta quedó registrada en caja y en Reportes.' }),
        );
        body.append(hero, amount, lines, meta, foot);
      },
      actions: [{ label: 'Cerrar', kind: 'ghost', onClick: (close) => close() }],
    });
  }

  function stationNameFallback(name) {
    return name || 'Estación';
  }

  function pendingCafeteriaOrders(station) {
    const list = configList('cafeteria_orders_json');
    const name = station ? stationName(station).toLowerCase() : '';
    return list.filter((order) => {
      if (!order || typeof order !== 'object') return false;
      if (str(order.status) !== 'pending') return false;
      if (!name) return true;
      const field = str(order.station_name || order.pc_name || order.station).toLowerCase();
      return field === name || field.includes(name) || name.includes(field);
    });
  }

  function cafeteriaOrderTotal(order) {
    if (!order || typeof order !== 'object') return 0;
    if (Array.isArray(order.items)) {
      return round2(order.items.reduce((sum, item) => {
        const qty = num(item && item.qty) !== null ? num(item.qty) : 1;
        const price = num(item && (item.price ?? item.unit_price)) !== null ? num(item.price ?? item.unit_price) : 0;
        return sum + qty * price;
      }, 0));
    }
    return round2(num(order.total) || 0);
  }

  async function updateCafeteriaOrder(orderId, patch) {
    await loadConfig(true);
    const orders = configList('cafeteria_orders_json').slice();
    const index = orders.findIndex((item) => String(item && item.id) === String(orderId));
    if (index < 0) throw new Error('El pedido ya no existe.');
    orders[index] = Object.assign({}, orders[index], patch);
    await api.post('/config/bulk', { items: { cafeteria_orders_json: JSON.stringify(orders) } });
    invalidateConfig();
    await loadConfig(true);
    await load();
    return orders[index];
  }

  async function markCafeteriaDelivered(order) {
    const ok = await askConfirm({
      title: 'Marcar pedido entregado',
      text: `¿Confirmás que el pedido #${order.id} de ${order.client_name || 'Público general'} fue entregado? Quedará pendiente de cobro.`,
      ok: 'Marcar entregado',
      cancel: 'Cancelar',
    });
    if (!ok) return;
    await updateCafeteriaOrder(order.id, {
      delivered_at: new Date().toISOString(),
    });
    toast(`Pedido #${order.id} marcado como entregado.`, 'ok');
  }

  async function cancelCafeteriaOrder(order) {
    const ok = await askConfirm({
      title: 'Cancelar pedido',
      text: `¿Cancelar el pedido #${order.id} de ${order.client_name || 'Público general'} por ${money(cafeteriaOrderTotal(order))}?`,
      ok: 'Cancelar pedido',
      cancel: 'Volver',
    });
    if (!ok) return;
    await updateCafeteriaOrder(order.id, {
      status: 'cancelled',
      cancelled_at: new Date().toISOString(),
    });
    toast(`Pedido #${order.id} cancelado.`, 'ok');
  }

  async function settleCafeteriaOrders(orders, method, options = {}) {
    const ids = new Set((orders || []).map((order) => String(order && order.id)));
    if (!ids.size) return { count: 0, total: 0 };
    await loadConfig(true);
    const allOrders = configList('cafeteria_orders_json').slice();
    const rawProducts = configList('sales_products_json').slice();
    const history = configList('sales_history_json').slice();
    const now = new Date().toISOString();
    let count = 0;
    let total = 0;
    let stockChanged = false;
    let historyChanged = false;
    const nextProducts = rawProducts.map((item) => (item && typeof item === 'object' ? Object.assign({}, item) : item));
    const nextHistory = history.slice();
    let maxTicket = history.reduce((max, ticket) => {
      const value = num(ticket && ticket.ticket_no);
      return value !== null && value > max ? value : max;
    }, 1000);

    for (const order of allOrders) {
      if (!ids.has(String(order && order.id))) continue;
      if (str(order.status) !== 'pending') continue;
      const items = Array.isArray(order.items) ? order.items : [];
      order.status = 'paid';
      order.payment_method = method;
      order.paid_at = now;
      order.confirmed_at = now;
      order.sale_id = options.saleId || `CAF-${++maxTicket}`;
      count += 1;
      total = round2(total + cafeteriaOrderTotal(order));
      for (const item of items) {
        const qty = num(item && item.qty) !== null ? num(item.qty) : 1;
        const name = str(item && item.name || item && item.description).toLowerCase();
        const product = nextProducts.find((candidate) => candidate && candidate.inventory_enabled !== false
          && (String(candidate.id) === String(item && item.id) || str(candidate.description || candidate.name).toLowerCase() === name));
        if (!product) continue;
        const stock = num(product.stock);
        if (stock === null) continue;
        product.stock = round2(Math.max(0, stock - qty));
        stockChanged = true;
      }
      if (options.addHistory !== false) {
        const ticketNo = ++maxTicket;
        nextHistory.push({
          ticket_no: ticketNo,
          folio: `CAF-${ticketNo}`,
          cashier: operatorId() ? 'Admin' : 'Cafetería',
          client_name: str(order.client_name) || 'Público general',
          pc_name: str(order.station_name),
          item_count: items.reduce((sum, item) => sum + (num(item && item.qty) || 1), 0),
          total: cafeteriaOrderTotal(order),
          payment_method: cafeteriaPayLabel(method),
          status: 'Cobrada',
          sale_date: now.slice(0, 10),
          created_at: now,
          source: 'cafeteria',
          items,
        });
        historyChanged = true;
      }
    }
    if (!count) return { count: 0, total: 0 };
    const updates = { cafeteria_orders_json: JSON.stringify(allOrders) };
    if (stockChanged) updates.sales_products_json = JSON.stringify(nextProducts);
    if (historyChanged) updates.sales_history_json = JSON.stringify(nextHistory);
    await api.post('/config/bulk', { items: updates });
    invalidateConfig();
    if (options.registerCash !== false && method !== 'wallet' && total > 0) {
      try {
        await registerCashMovement(total, `Cafetería pendientes · ${count} pedido(s)`, method);
      } catch (err) {
        console.warn('[estaciones] no se pudo registrar caja de pedidos pendientes:', err);
      }
    }
    await loadConfig(true);
    await load();
    return { count, total };
  }

  function openCafeteriaPendingPayDialog(order) {
    const client = findClientById(order.client_id);
    let method = client ? 'wallet' : 'cash';
    let busy = false;
    let closeDialog = () => {};
    const total = cafeteriaOrderTotal(order);
    openModal({
      title: `Cobrar pedido #${order.id}`,
      subtitle: `${order.station_name || 'Sin estación'} · ${order.client_name || 'Público general'}`,
      width: 'min(560px, calc(100vw - 40px))',
      build(body, close) {
        closeDialog = close;
        const note = h('p', { class: 'est-note', role: 'status' });
        const payGrid = h('div', { class: 'caf-pay' });
        const submit = h('button', { class: 'btn btn--primary btn--block', type: 'button', text: `Cobrar ${money(total)}` });
        const items = h('div', { class: 'caf-pending-pay__items' });
        for (const item of (order.items || [])) {
          const qty = num(item.qty) !== null ? num(item.qty) : 1;
          const price = num(item.price ?? item.unit_price) || 0;
          items.appendChild(h('div', { class: 'caf-pending-pay__item' },
            h('span', { text: `${qty}× ${item.name || 'Artículo'}` }),
            h('strong', { class: 'mono', text: money(price * qty) })));
        }
        function paintPay() {
          payGrid.textContent = '';
          const methods = client ? ['wallet', 'cash', 'card'] : ['cash', 'card'];
          if (!methods.includes(method)) method = methods[0];
          for (const code of methods) {
            const btn = h('button', {
              class: `caf-pay__btn${method === code ? ' is-active' : ''}`,
              type: 'button',
              disabled: busy,
            }, h('span', { class: 'caf-pay__icon', text: code === 'wallet' ? '💳' : code === 'card' ? '▣' : '💵' }), h('span', { text: cafeteriaPayLabel(code) }));
            btn.addEventListener('click', () => {
              if (busy) return;
              method = code;
              paintPay();
            });
            payGrid.appendChild(btn);
          }
          setNote(note, method === 'wallet' && client
            ? `Saldo disponible: ${money(balanceOf(client))}`
            : (client ? 'Efectivo o tarjeta para esta venta.' : 'Público general: efectivo o tarjeta.'));
        }
        submit.addEventListener('click', async () => {
          if (busy) return;
          if (method === 'wallet') {
            if (!client) {
              setNote(note, 'No hay cliente con cuenta para cobrar al saldo.', 'err');
              return;
            }
            if (balanceOf(client) < total) {
              setNote(note, `Saldo insuficiente: disponible ${money(balanceOf(client))} de ${money(total)}.`, 'err');
              return;
            }
          }
          busy = true;
          submit.disabled = true;
          paintPay();
          setNote(note, 'Cobrando pedido…');
          try {
            if (method === 'wallet') {
              await debitClientWallet(client, total);
            }
            await settleCafeteriaOrders([order], method, { registerCash: method !== 'wallet' });
            closeDialog();
            toast(`Pedido #${order.id} cobrado con ${cafeteriaPayLabel(method)} · ${money(total)}`, 'ok');
          } catch (err) {
            setNote(note, errorText(err), 'err');
            toast(errorText(err), 'err');
          } finally {
            busy = false;
            submit.disabled = false;
            paintPay();
          }
        });
        body.append(
          h('div', { class: 'caf-pending-pay__head' },
            h('span', { class: 'caf-receipt__eyebrow', text: 'PEDIDO PENDIENTE' }),
            h('strong', { class: 'caf-receipt__total', text: money(total) })),
          items,
          h('div', { class: 'caf-pending-pay__client' },
            h('strong', { text: client ? clientDisplayName(client) : 'Público general' }),
            h('span', { class: 'caf-client__meta', text: client ? `Saldo ${money(balanceOf(client))}` : 'Sin cuenta asociada' })),
          h('span', { class: 'caf-sectionlabel', text: 'Forma de pago' }),
          payGrid,
          note,
          submit,
        );
        paintPay();
      },
    });
  }

  async function openCafeteriaPendingDialog(station) {
    await loadConfig(true);
    const pending = pendingCafeteriaOrders(station).slice().sort((a, b) => {
      return (Date.parse(a.created_at || '') || 0) - (Date.parse(b.created_at || '') || 0);
    });
    openModal({
      title: 'Pedidos pendientes',
      subtitle: station ? `Cafetería · ${stationName(station)}` : 'Cafetería · todas las estaciones',
      width: 'min(900px, calc(100vw - 40px))',
      build(body, close) {
        const list = h('div', { class: 'caf-pending-list' });
        if (!pending.length) {
          list.appendChild(h('div', { class: 'caf-grid__empty' },
            h('strong', { text: 'Sin pedidos pendientes' }),
            h('span', { text: 'Los pedidos registrados con “Solo registrar pedido” aparecen acá.' })));
        }
        for (const order of pending) {
          const total = cafeteriaOrderTotal(order);
          const delivered = Boolean(order.delivered_at);
          const itemsText = (order.items || []).map((item) => `${num(item.qty) || 1}× ${item.name || 'Artículo'}`).join(' · ');
          const actions = h('div', { class: 'caf-pending__actions' });
          const pay = h('button', { class: 'btn btn--sm btn--primary', type: 'button', text: 'Cobrar' });
          const deliveredBtn = h('button', { class: 'btn btn--sm', type: 'button', text: delivered ? 'Entregado ✓' : 'Entregado', disabled: delivered });
          const cancel = h('button', { class: 'btn btn--sm btn--danger', type: 'button', text: 'Cancelar' });
          pay.addEventListener('click', () => { close(); openCafeteriaPendingPayDialog(order); });
          deliveredBtn.addEventListener('click', async () => {
            if (deliveredBtn.disabled) return;
            try {
              await markCafeteriaDelivered(order);
              close();
              openCafeteriaPendingDialog(station);
            } catch (err) {
              toast(errorText(err), 'err');
            }
          });
          cancel.addEventListener('click', async () => {
            try {
              await cancelCafeteriaOrder(order);
              close();
              openCafeteriaPendingDialog(station);
            } catch (err) {
              toast(errorText(err), 'err');
            }
          });
          actions.append(pay, deliveredBtn, cancel);
          list.appendChild(h('div', { class: 'caf-pending' },
            h('div', { class: 'caf-pending__head' },
              h('div', null,
                h('strong', { class: 'caf-pending__id', text: `#${order.id}` }),
                h('span', { class: 'caf-pending__station', text: order.station_name || 'Sin estación' })),
              h('div', { class: 'caf-pending__who' },
                h('span', { text: order.client_name || 'Público general' }),
                h('strong', { class: 'mono', text: money(total) })),
              delivered ? h('span', { class: 'badge badge--ok', text: 'Entregado' }) : h('span', { class: 'badge badge--warn', text: 'Pendiente' })),
            h('p', { class: 'caf-pending__items', text: itemsText || 'Sin artículos' }),
            actions));
        }
        body.append(
          h('p', { class: 'est-note', text: 'Cobrar registra la venta, descuenta stock y deja el pedido pagado. Entregado solo marca la entrega; el pedido sigue pendiente de cobro.' }),
          list,
        );
      },
      actions: [{ label: 'Cerrar', kind: 'ghost', onClick: (close) => close() }],
    });
  }

  async function openCafeteriaDialog(station) {
    try { await loadConfig(true); } catch (_) { /* sin config */ }
    if (!state.clientsLoaded) {
      try { await loadClients(); } catch (_) { /* sin clientes */ }
    }
    if (disposed) return;

    const rawProducts = configList('sales_products_json').filter((item) => item && typeof item === 'object');
    const products = rawProducts.map(normalizeProduct).filter(Boolean);
    const productByKey = new Map(products.map((product) => [product.key, product]));
    const existingOrders = configList('cafeteria_orders_json').slice();
    const history = configList('sales_history_json').slice();
    const initial = dialogClientInfo(station);
    let orderClient = initial.client || null;
    const sessionFixed = Boolean(initial.fromSession);
    let sessionDisplayName = initial.name || 'Sin cliente';
    const operator = str(ctx.auth && ctx.auth.user && (ctx.auth.user.full_name || ctx.auth.user.username));
    const quantities = new Map();
    let currentCategory = 'Todos';
    let searchTerm = '';
    let paymentMode = orderClient ? 'wallet' : 'cash';
    let busy = false;
    let closeDialog = () => {};
    let lastFiltered = [];
    const categories = ['Todos', ...Array.from(new Set(products.map((product) => product.category))).sort((a, b) => a.localeCompare(b, 'es'))];
    let nextTicketNo = history.reduce((max, ticket) => {
      const value = num(ticket && ticket.ticket_no);
      return value !== null && value > max ? value : max;
    }, 1000) + 1;

    openModal({
      title: 'Cafetería',
      subtitle: `${stationName(station)} · ${sessionDisplayName}`,
      width: 'min(1080px, calc(100vw - 40px))',
      build(body, close) {
        closeDialog = close;
        body.classList.add('caf-modal-body');
        const note = h('p', { class: 'est-note caf-pos__note', role: 'status' });
        const search = h('input', {
          class: 'input caf-pos__searchinput',
          type: 'search',
          placeholder: 'Buscar producto, código o categoría…',
          autocomplete: 'off',
          'aria-label': 'Buscar producto de cafetería',
        });
        const categoryRow = h('div', { class: 'caf-cats', role: 'tablist', 'aria-label': 'Categorías' });
        const productGrid = h('div', { class: 'caf-grid', id: 'caf-products' });
        const countEl = h('span', { class: 'caf-pos__count', text: '0 ítems' });
        const cartCountEl = h('span', { class: 'caf-pos__count', text: '0 ítems' });
        const cartList = h('div', { class: 'caf-cart__list' });
        const subtotalEl = h('span', { class: 'caf-cart__linevalue mono', text: money(0) });
        const totalEl = h('strong', { class: 'caf-cart__total mono', text: money(0) });
        const clientBox = h('div', { class: 'caf-client' });
        const payGrid = h('div', { class: 'caf-pay' });
        const payNote = h('p', { class: 'caf-cart__hint' });
        const pendingBtn = h('button', { class: 'btn btn--ghost caf-pos__pending', type: 'button', text: 'Solo registrar pedido' });
        const pendingListBtn = h('button', { class: 'btn btn--ghost caf-pos__pendinglist', type: 'button', text: `Pendientes (${pendingCafeteriaOrders().length})` });
        const cancelBtn = h('button', { class: 'btn btn--ghost', type: 'button', text: 'Cancelar' });
        const submitBtn = h('button', { class: 'btn btn--primary caf-pos__submit', type: 'button', text: 'Cobrar' });
        const footer = h('div', { class: 'caf-pos__footer' }, pendingListBtn, pendingBtn, cancelBtn, submitBtn);

        function productAvailable(product) {
          return !product.inventory || product.stock === null || product.stock > 0;
        }

        function cartEntries() {
          const entries = [];
          for (const [key, qty] of quantities.entries()) {
            if (qty > 0 && productByKey.has(key)) entries.push({ product: productByKey.get(key), qty });
          }
          return entries;
        }

        function cartTotal() {
          return round2(cartEntries().reduce((sum, entry) => sum + entry.product.price * entry.qty, 0));
        }

        function cartCount() {
          return cartEntries().reduce((sum, entry) => sum + entry.qty, 0);
        }

        function itemPayload() {
          return cartEntries().map(({ product, qty }) => ({
            name: product.name,
            qty,
            price: product.price,
          }));
        }

        function addProduct(product, amount = 1) {
          if (busy || !product) return;
          if (!productAvailable(product)) {
            setNote(note, `${product.name} está agotado.`, 'err');
            return;
          }
          const current = quantities.get(product.key) || 0;
          const limit = product.inventory && product.stock !== null ? product.stock : 99;
          const next = Math.min(limit, current + amount);
          if (next === current) {
            setNote(note, product.inventory && product.stock !== null
              ? `No hay más stock de ${product.name}.`
              : 'Cantidad máxima alcanzada.', 'err');
            return;
          }
          quantities.set(product.key, next);
          setNote(note, '');
          renderAll();
        }

        function setQty(product, qty) {
          if (busy) return;
          const limit = product.inventory && product.stock !== null ? product.stock : 99;
          const next = Math.max(0, Math.min(limit, qty));
          if (next <= 0) quantities.delete(product.key);
          else quantities.set(product.key, next);
          renderAll();
        }

        function visibleProducts() {
          const term = searchTerm.trim().toLowerCase();
          return products.filter((product) => {
            if (currentCategory !== 'Todos' && product.category !== currentCategory) return false;
            if (!term) return true;
            return `${product.name} ${product.category} ${product.barcode}`.toLowerCase().includes(term);
          });
        }

        function renderCategories() {
          categoryRow.textContent = '';
          for (const category of categories) {
            const btn = h('button', {
              class: `caf-cat${category === currentCategory ? ' is-active' : ''}`,
              type: 'button',
              role: 'tab',
              'aria-selected': category === currentCategory ? 'true' : 'false',
              text: category,
            });
            btn.addEventListener('click', () => {
              if (busy) return;
              currentCategory = category;
              renderCategories();
              renderProducts();
            });
            categoryRow.appendChild(btn);
          }
        }

        function renderProducts() {
          productGrid.textContent = '';
          lastFiltered = visibleProducts();
          if (!lastFiltered.length) {
            productGrid.appendChild(h('div', { class: 'caf-grid__empty' },
              h('strong', { text: 'Sin productos' }),
              h('span', { text: products.length ? 'Probá otra búsqueda o categoría.' : 'Configurá productos en Ventas.' })));
            return;
          }
          for (const product of lastFiltered) {
            const qty = quantities.get(product.key) || 0;
            const soldOut = !productAvailable(product);
            const card = h('button', {
              class: `caf-product${soldOut ? ' is-soldout' : ''}${qty ? ' has-qty' : ''}`,
              type: 'button',
              disabled: soldOut || busy,
              'aria-label': `${product.name}, ${money(product.price)}${soldOut ? ', agotado' : ''}`,
            });
            const art = cafeteriaProductArt(product, 'caf-product__art');
            const stockText = !product.inventory ? 'Servicio' : soldOut ? 'Agotado' : (product.stock !== null ? `Stock ${product.stock}` : 'Disponible');
            card.append(
              art,
              h('span', { class: 'caf-product__name', text: product.name }),
              h('span', { class: 'caf-product__category', text: product.category }),
              h('span', { class: 'caf-product__bottom' },
                h('strong', { class: 'caf-product__price', text: money(product.price) }),
                h('span', { class: `caf-product__stock${soldOut ? ' is-out' : ''}`, text: stockText })),
            );
            if (qty) card.appendChild(h('span', { class: 'caf-product__badge', text: String(qty) }));
            card.addEventListener('click', () => addProduct(product));
            productGrid.appendChild(card);
          }
        }

        function renderClient() {
          clientBox.textContent = '';
          const main = h('div', { class: 'caf-client__main' });
          if (orderClient) {
            main.append(
              h('span', { class: 'caf-client__label', text: sessionFixed ? 'Cliente de la sesión' : 'Cliente' }),
              h('strong', { class: 'caf-client__name', text: clientDisplayName(orderClient) }),
              h('span', { class: 'caf-client__meta', text: `Saldo ${money(balanceOf(orderClient))}` }),
            );
          } else {
            main.append(
              h('span', { class: 'caf-client__label', text: 'Venta a' }),
              h('strong', { class: 'caf-client__name', text: 'Público general' }),
              h('span', { class: 'caf-client__meta', text: sessionFixed ? `Sesión de ${sessionDisplayName}` : 'Sin cliente asociado' }),
            );
          }
          clientBox.appendChild(main);
          if (!sessionFixed) {
            const pick = h('button', { class: 'btn btn--sm', type: 'button', text: orderClient ? 'Cambiar' : 'Elegir cliente' });
            pick.addEventListener('click', async () => {
              if (busy) return;
              const picked = await pickClient({ title: 'Cliente de la compra', subtitle: stationName(station) });
              if (picked === undefined || disposed) return;
              orderClient = picked || null;
              sessionDisplayName = orderClient ? clientDisplayName(orderClient) : 'Público general';
              if (!orderClient && paymentMode === 'wallet') paymentMode = 'cash';
              renderClient();
              renderPay();
              renderAll();
            });
            clientBox.appendChild(pick);
          }
        }

        function renderPay() {
          const methods = [];
          if (orderClient) methods.push('wallet');
          methods.push('cash', 'card');
          if (!methods.includes(paymentMode)) paymentMode = methods[0];
          payGrid.textContent = '';
          for (const method of methods) {
            const btn = h('button', {
              class: `caf-pay__btn${paymentMode === method ? ' is-active' : ''}`,
              type: 'button',
              'aria-pressed': paymentMode === method ? 'true' : 'false',
              disabled: busy,
            },
            h('span', { class: 'caf-pay__icon', text: method === 'wallet' ? '💳' : method === 'card' ? '▣' : '💵' }),
            h('span', { text: cafeteriaPayLabel(method) }));
            btn.addEventListener('click', () => {
              if (busy) return;
              paymentMode = method;
              renderPay();
              renderCart();
            });
            payGrid.appendChild(btn);
          }
          if (paymentMode === 'wallet' && orderClient) {
            payNote.textContent = `Cobrar al saldo: ${money(balanceOf(orderClient))} disponible.`;
          } else if (!orderClient) {
            payNote.textContent = 'Venta a público general: elegí efectivo o tarjeta.';
          } else {
            payNote.textContent = 'El cobro se registra en caja y Reportes.';
          }
        }

        function renderCart() {
          cartList.textContent = '';
          const entries = cartEntries();
          const count = cartCount();
          const total = cartTotal();
          countEl.textContent = `${count} ítem${count === 1 ? '' : 's'}`;
          cartCountEl.textContent = countEl.textContent;
          subtotalEl.textContent = money(total);
          totalEl.textContent = money(total);
          submitBtn.textContent = total > 0 ? `Cobrar ${money(total)}` : 'Cobrar';
          submitBtn.disabled = busy || count === 0;
          pendingBtn.disabled = busy || count === 0;
          if (!entries.length) {
            cartList.appendChild(h('div', { class: 'caf-cart__empty' },
              h('span', { class: 'caf-cart__emptyicon', text: '☕' }),
              h('strong', { text: 'Carrito vacío' }),
              h('span', { text: 'Tocá un producto para agregarlo.' })));
          }
          for (const { product, qty } of entries) {
            const row = h('div', { class: 'caf-cart__item' });
            const thumb = cafeteriaProductArt(product, 'caf-cart__thumb');
            const bodyText = h('div', { class: 'caf-cart__body' },
              h('strong', { class: 'caf-cart__name', text: product.name }),
              h('span', { class: 'caf-cart__unit', text: `${money(product.price)} c/u` }),
            );
            const minus = h('button', { class: 'caf-cart__qtybtn', type: 'button', text: '−', 'aria-label': `Quitar uno de ${product.name}` });
            const plus = h('button', { class: 'caf-cart__qtybtn', type: 'button', text: '+', 'aria-label': `Agregar uno de ${product.name}` });
            const remove = h('button', { class: 'caf-cart__remove', type: 'button', text: '×', 'aria-label': `Quitar ${product.name} del carrito` });
            minus.addEventListener('click', () => setQty(product, qty - 1));
            plus.addEventListener('click', () => {
              const limit = product.inventory && product.stock !== null ? product.stock : 99;
              if (qty >= limit) {
                setNote(note, `No hay más stock de ${product.name}.`, 'err');
                return;
              }
              setQty(product, qty + 1);
            });
            remove.addEventListener('click', () => setQty(product, 0));
            row.append(thumb, bodyText,
              h('div', { class: 'caf-cart__qty' }, minus, h('span', { class: 'caf-cart__qtyval', text: String(qty) }), plus),
              h('strong', { class: 'caf-cart__linetotal mono', text: money(product.price * qty) }),
              remove);
            cartList.appendChild(row);
          }
          renderProducts();
        }

        function renderAll() {
          renderClient();
          renderPay();
          renderCart();
        }

        function selectedPaymentCode() {
          return paymentMode;
        }

        async function submitOrder(pending) {
          if (busy) return;
          const entries = cartEntries();
          if (!entries.length) {
            setNote(note, 'Agregá al menos un producto.', 'err');
            return;
          }
          const total = cartTotal();
          const items = itemPayload();
          if (!pending) {
            if (paymentMode === 'wallet') {
              if (!orderClient || orderClient.id === null || orderClient.id === undefined) {
                setNote(note, 'Elegí un cliente registrado para cobrar al saldo.', 'err');
                return;
              }
              if (balanceOf(orderClient) < total) {
                setNote(note, `Saldo insuficiente: disponible ${money(balanceOf(orderClient))} de ${money(total)}.`, 'err');
                return;
              }
            }
          }
          const clientName = orderClient ? clientDisplayName(orderClient) : 'Público general';
          const ticketNo = nextTicketNo;
          const method = pending ? null : selectedPaymentCode();
          const nowIso = new Date().toISOString();
          const sessionId = sessionIdOf(station);
          const order = {
            id: existingOrders.reduce((max, item) => {
              const id = num(item && item.id);
              return id !== null && id > max ? id : max;
            }, 0) + 1,
            station_name: stationName(station),
            station_id: station.id,
            session_id: sessionId === null || sessionId === undefined ? undefined : sessionId,
            client_id: orderClient && orderClient.id !== null && orderClient.id !== undefined ? orderClient.id : null,
            client_name: clientName,
            items,
            total,
            status: pending ? 'pending' : 'paid',
            payment_method: pending ? 'pending' : method,
            created_by: 'admin',
            created_at: nowIso,
            confirmed_at: pending ? undefined : nowIso,
            paid_at: pending ? undefined : nowIso,
            sale_id: pending ? undefined : ticketNo,
          };
          const nextOrders = existingOrders.concat(order);
          let nextProducts = rawProducts;
          if (!pending) {
            nextProducts = rawProducts.map((raw) => {
              if (!raw || typeof raw !== 'object') return raw;
              const target = items.find((item) => String(item.name) === String(raw.description || raw.name));
              if (!target || raw.inventory_enabled === false) return raw;
              const stock = num(raw.stock);
              if (stock === null) return raw;
              return Object.assign({}, raw, { stock: round2(Math.max(0, stock - target.qty)) });
            });
          }
          let nextHistory = history;
          if (!pending) {
            nextHistory = history.concat([{
              ticket_no: ticketNo,
              folio: `CAF-${ticketNo}`,
              cashier: operator || 'Cafetería',
              client_name: clientName,
              pc_name: stationName(station),
              item_count: cartCount(),
              total,
              payment_method: cafeteriaPayLabel(method),
              status: 'Cobrada',
              sale_date: new Date().toISOString().slice(0, 10),
              created_at: new Date().toISOString(),
              source: 'cafeteria',
              items,
            }]);
          }
          busy = true;
          submitBtn.disabled = true;
          pendingBtn.disabled = true;
          setNote(note, pending ? 'Registrando pedido…' : (method === 'wallet' ? 'Debitando saldo y registrando venta…' : 'Registrando venta…'));
          let walletCharged = false;
          try {
            if (!pending && method === 'wallet') {
              await debitClientWallet(orderClient, total);
              walletCharged = true;
            }
            const updates = {
              cafeteria_orders_json: JSON.stringify(nextOrders),
            };
            if (!pending) {
              updates.sales_products_json = JSON.stringify(nextProducts);
              updates.sales_history_json = JSON.stringify(nextHistory);
            }
            await api.post('/config/bulk', { items: updates });
            invalidateConfig();
            if (!pending && method !== 'wallet') {
              try {
                await registerCashMovement(total, `Cafetería ${stationName(station)} · ${clientName} · Venta #${ticketNo}`, method);
              } catch (cashErr) {
                console.warn('[estaciones] venta de cafetería sin movimiento de caja:', cashErr);
              }
            }
            nextTicketNo += 1;
            closeDialog();
            toast(
              pending
                ? `Pedido #${ticketNo} registrado en ${stationName(station)} · ${money(total)}`
                : `Venta #${ticketNo} cobrada con ${cafeteriaPayLabel(method)} · ${money(total)}`,
              'ok',
            );
            openCafeteriaReceipt({
              pending,
              ticketNo,
              stationName: stationName(station),
              clientName,
              items,
              total,
              itemCount: cartCount(),
              paymentLabel: cafeteriaPayLabel(method),
            });
            if (!disposed) {
              await loadConfig(true);
              await load();
              if (method === 'wallet') loadClients(true).catch(() => {});
              if (state.detailTab === 'order' && state.selectedId === String(station.id)) renderDetail(true);
            }
          } catch (err) {
            const message = walletCharged
              ? `Se debitó el saldo pero no se pudo guardar la venta: ${errorText(err)}`
              : errorText(err);
            setNote(note, message, 'err');
            toast(message, 'err');
          } finally {
            busy = false;
            submitBtn.disabled = cartCount() === 0;
            pendingBtn.disabled = cartCount() === 0;
            renderPay();
            renderCart();
          }
        }

        search.addEventListener('input', () => {
          searchTerm = search.value;
          renderProducts();
        });
        search.addEventListener('keydown', (ev) => {
          if (ev.key !== 'Enter') return;
          ev.preventDefault();
          if (lastFiltered.length) addProduct(lastFiltered[0]);
        });
        pendingListBtn.addEventListener('click', () => { if (busy) return; close(); openCafeteriaPendingDialog(); });
        cancelBtn.addEventListener('click', () => { if (!busy) close(); });
        pendingBtn.addEventListener('click', () => void submitOrder(true));
        submitBtn.addEventListener('click', () => void submitOrder(false));

        const left = h('section', { class: 'caf-pos__left' },
          h('div', { class: 'caf-pos__searchrow' }, search, countEl),
          categoryRow,
          productGrid,
        );
        const clientSection = h('div', { class: 'caf-cart__section' },
          h('span', { class: 'caf-sectionlabel', text: 'Cliente' }), clientBox);
        const cart = h('aside', { class: 'caf-cart' },
          h('div', { class: 'caf-cart__head' },
            h('div', null, h('span', { class: 'caf-sectionlabel', text: 'Pedido' }), h('strong', { class: 'caf-cart__title', text: 'Carrito' })),
            cartCountEl),
          clientSection,
          cartList,
          h('div', { class: 'caf-cart__totals' },
            h('div', { class: 'caf-cart__line' }, h('span', { text: 'Subtotal' }), subtotalEl),
            h('div', { class: 'caf-cart__line caf-cart__line--total' }, h('span', { text: 'Total' }), totalEl)),
          h('div', { class: 'caf-cart__section' },
            h('span', { class: 'caf-sectionlabel', text: 'Forma de pago' }), payGrid, payNote),
          note,
        );
        body.append(h('div', { class: 'caf-pos' }, left, cart), footer);
        renderCategories();
        renderProducts();
        renderAll();
        setTimeout(() => { try { search.focus(); } catch (_) { /* sin foco */ } }, 80);
      },
    });
  }

  /* ── diálogo: transferir terminal ──────────────────────────────────────── */

  function openSwapDialog(station) {
    const others = otherStations(station);
    if (!others.length) {
      toast('No hay otra estación registrada para transferir.', 'info');
      return;
    }
    let chosenId = null;
    let busy = false;

    openModal({
      title: 'Transferir terminal',
      subtitle: `${stationName(station)} ↔ otra PC`,
      width: 'min(560px, calc(100vw - 48px))',
      build(body, close) {
        const note = h('p', { class: 'est-note', role: 'status' });
        const list = h('div', { class: 'est-swap' });
        const buttons = [];
        const confirm = h('button', { class: 'btn btn--primary btn--block', type: 'button', text: 'Intercambiar terminales', disabled: true });

        for (const target of others) {
          const btn = h('button', { class: 'est-swap__item', type: 'button', 'aria-pressed': 'false' },
            h('span', { class: `dot ${isOnline(target) ? 'dot--ok' : 'dot--err'}`.trim(), 'aria-hidden': 'true' }),
            h('span', { class: 'est-product__body' },
              h('span', { class: 'est-product__name', text: stationName(target) }),
              h('span', { class: 'est-product__meta', text: `${statusLabel(target)}${sessionUser(target) ? ` · ${sessionUser(target)}` : ''}` }),
            ),
          );
          btn.addEventListener('click', () => {
            chosenId = String(target.id);
            for (const item of buttons) item.setAttribute('aria-pressed', item === btn ? 'true' : 'false');
            confirm.disabled = false;
          });
          buttons.push(btn);
          list.appendChild(btn);
        }

        confirm.addEventListener('click', async () => {
          if (busy || chosenId === null) return;
          const target = others.find((item) => String(item.id) === chosenId);
          if (!target) return;
          const ok = await askConfirm({
            title: 'Transferir terminal',
            text: `Se intercambiarán las sesiones y estados entre ${stationName(station)} y ${stationName(target)}.`,
            ok: 'Intercambiar',
            cancel: 'Cancelar',
          });
          if (!ok) return;
          busy = true;
          confirm.disabled = true;
          setNote(note, 'Intercambiando terminales…');
          try {
            await api.post('/stations/swap', {
              station_id_a: station.id,
              station_id_b: target.id,
            });
            toast(`Terminales intercambiadas: ${stationName(station)} ↔ ${stationName(target)}`, 'ok');
            close();
            await load();
          } catch (err) {
            setNote(note, errorText(err), 'err');
            toast(errorText(err), 'err');
          } finally {
            busy = false;
            confirm.disabled = false;
          }
        });

        body.append(
          h('p', { class: 'est-note', text: 'Elegí la PC de destino. Se intercambian las sesiones activas y los estados.' }),
          list,
          note,
          confirm,
        );
      },
      actions: [{ label: 'Cancelar', kind: 'ghost', onClick: (close) => close() }],
    });
  }

  /* ── diálogo: editar estación ──────────────────────────────────────────── */

  async function openEditDialog(station) {
    return openStationFormDialog({ station });
  }

  function stationFormField(labelText, control) {
    return h('div', { class: 'est-field' },
      h('label', { for: control.id || '', text: labelText }),
      control,
    );
  }

  function assignedTariffForStation(station) {
    if (!station) return null;
    return state.tariffs.find((tariff) => String(tariff.stationId) === String(station.id)) || null;
  }

  async function clearStationSpecialTariff(stationId) {
    if (!stationId) return;
    await loadTariffs(true);
    const assigned = state.tariffs.filter((tariff) => String(tariff.stationId) === String(stationId));
    for (const tariff of assigned) {
      await api.put(`/tariffs/rates/${encodeURIComponent(String(tariff.id))}`, { station_id: null });
    }
    if (assigned.length) await loadTariffs(true);
  }

  async function applyStationTariff(stationId, tariffId) {
    if (!stationId) return;
    if (tariffId === null || tariffId === undefined || tariffId === '') {
      await clearStationSpecialTariff(stationId);
      for (const tariff of state.tariffs) {
        if (String(tariff.stationId) === String(stationId)) tariff.stationId = null;
      }
      return;
    }
    await api.post('/tariffs/station-assign', {
      station_id: Number(stationId),
      tariff_id: Number(tariffId),
    });
    await loadTariffs(true);
    for (const tariff of state.tariffs) {
      if (String(tariff.id) === String(tariffId)) tariff.stationId = Number(stationId);
      else if (String(tariff.stationId) === String(stationId)) tariff.stationId = null;
    }
  }

  function stationBillingText(station) {
    if (!station) return 'Cobro: sistema de cobro global';
    const assigned = assignedTariffForStation(station);
    const effective = state.effectiveTariffs.get(String(station.id));
    const group = station.group_id !== null && station.group_id !== undefined && station.group_id !== ''
      ? groupNameOf(station)
      : '';
    const name = str(station.tariff_name) || (effective && effective.tariffName) || (assigned && assigned.name) || '';
    const source = str(station.tariff_source) || (effective && effective.source) || (assigned ? 'special' : '');
    if (source === 'special' || assigned) {
      return name ? `Cobro: ${name}${group ? ` (grupo: ${group})` : ''}` : 'Cobro: tarifa especial de la PC';
    }
    if (source === 'group' || group) {
      if (name) return `Cobro: ${name} (grupo: ${group})`;
      return `Cobro: tarifas del grupo “${group}”`;
    }
    if (name) return `Cobro: ${name}`;
    return 'Cobro: sistema de cobro global';
  }

  function tariffStatusNode(station) {
    const wrap = h('div', { class: 'est-tariffstatus' },
      h('span', { class: 'est-tariffstatus__text', text: stationBillingText(station) }),
    );
    const canNavigate = (ctx && typeof ctx.navigate === 'function')
      || (ctx && ctx.ui && typeof ctx.ui.screen === 'function');
    if (canNavigate) {
      const link = h('button', {
        class: 'btn btn--sm btn--ghost est-tariffstatus__change',
        type: 'button',
        text: 'Administrar tarifas',
        title: 'Ir a Tarifas para editar las tarifas del grupo',
      });
      link.addEventListener('click', () => {
        try {
          if (typeof ctx.navigate === 'function') ctx.navigate('tarifas');
          else ctx.ui.screen('tarifas');
        } catch (err) {
          toast(errorText(err), 'err');
        }
      });
      wrap.appendChild(link);
    }
    return wrap;
  }

  function openManualRateDialog(options = {}) {
    const station = options.station || null;
    const initialGroupId = options.groupId === null || options.groupId === undefined ? '' : String(options.groupId);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      let nameInput = null;
      let priceInput = null;
      let groupSelect = null;
      let note = null;
      let closeDialog = null;

      openModal({
        title: 'Nueva tarifa manual',
        subtitle: 'Motor Por hora. Se crea en Tarifas y se asigna a esta estación.',
        width: 'min(520px, calc(100vw - 48px))',
        build(body, close) {
          closeDialog = close;
          nameInput = h('input', {
            class: 'input', type: 'text', maxlength: '80', value: '', autocomplete: 'off',
            placeholder: 'Ej. Tarifa especial PC-05', 'aria-label': 'Nombre de la tarifa',
          });
          priceInput = h('input', {
            class: 'input', type: 'number', min: '0', step: '0.01', value: '',
            placeholder: '120', 'aria-label': 'Precio por hora',
          });
          groupSelect = h('select', { class: 'input', 'aria-label': 'Grupo de la tarifa' });
          groupSelect.appendChild(h('option', { value: '', text: 'Sin grupo' }));
          for (const group of state.groups) {
            groupSelect.appendChild(h('option', {
              value: String(group.id),
              text: group.name,
              selected: String(group.id) === initialGroupId ? 'selected' : null,
            }));
          }
          groupSelect.value = initialGroupId;
          note = h('p', { class: 'est-note', role: 'alert' });
          const form = h('div', { class: 'est-stationform' },
            stationFormField('Nombre', nameInput),
            stationFormField('Precio por hora', priceInput),
            stationFormField('Grupo', groupSelect),
            note,
          );
          body.appendChild(form);
          setTimeout(() => { try { nameInput.focus(); } catch (_) { /* sin foco */ } }, 30);
        },
        actions: [
          { label: 'Cancelar', kind: 'ghost', onClick: (close) => { finish(null); close(); } },
          {
            label: 'Crear y asignar',
            kind: 'primary',
            onClick: async (close) => {
              const name = nameInput.value.trim();
              const price = num(priceInput.value);
              if (name.length < 2) {
                note.textContent = 'El nombre debe tener al menos 2 caracteres.';
                return;
              }
              if (price === null || price <= 0) {
                note.textContent = 'El precio por hora debe ser mayor a cero.';
                return;
              }
              try {
                const payload = {
                  name,
                  description: '',
                  group_id: groupSelect.value === '' ? null : Number(groupSelect.value),
                  engine: 'hourly',
                  active: true,
                  is_active: true,
                  price_per_hour: Math.round(price * 100) / 100,
                  price_per_minute: Math.round((price / 60) * 10000) / 10000,
                  priority: 0,
                  min_charge: 0,
                  minimum_charge: 0,
                  tolerance_minutes: 0,
                  round_mode: 'none',
                  round_step: 0,
                  pricing_json: JSON.stringify({ refs: [], rules: [], after_last: 'last_rate' }),
                  schedule_json: JSON.stringify({}),
                  client_tiers_json: JSON.stringify({}),
                };
                const saved = await api.post('/tariffs/rates', payload);
                const newId = num(saved && saved.id);
                if (station && newId !== null) {
                  try {
                    await api.post('/tariffs/station-assign', { station_id: Number(station.id), tariff_id: newId });
                  } catch (err) {
                    toast(`La tarifa se creó, pero no se pudo asignar: ${errorText(err)}`, 'err');
                  }
                }
                await loadTariffs(true);
                toast(`Tarifa manual creada: ${name}`, 'ok');
                finish(newId);
                close();
              } catch (err) {
                note.textContent = errorText(err);
              }
            },
          },
        ],
        onClose: () => { finish(null); },
      });
    });
  }

  async function openStationFormDialog(options = {}) {
    const station = options.station && typeof options.station === 'object' ? options.station : null;
    const isEdit = Boolean(station);
    try { await loadGroups(); } catch (_) { /* sin grupos */ }
    if (isEdit && station && station.id !== undefined && station.id !== null) {
      try {
        const fresh = await api.get(`/stations/${encodeURIComponent(String(station.id))}`);
        if (fresh && typeof fresh === 'object') Object.assign(station, fresh);
      } catch (_err) { /* se usa el dato ya cargado */ }
    }
    let defaultRate = null;
    try { await loadConfig(); } catch (_) { /* sin config */ }
    defaultRate = num(configRaw('default_rate_per_hour'));
    if (disposed) return;

    let busy = false;
    let cancelButton = null;
    const originalLabel = isEdit ? 'Guardar cambios' : 'Crear estación';
    const busyLabel = isEdit ? 'Guardando…' : 'Creando…';
    const currentGroupId = station && station.group_id !== null && station.group_id !== undefined
      ? String(station.group_id)
      : '';

    const handle = openModal({
      title: isEdit ? 'Editar estación' : 'Nueva estación',
      subtitle: isEdit ? stationName(station) : 'Alta manual sin esperar el check-in de la PC',
      width: 'min(580px, calc(100vw - 48px))',
      build(body, close) {
        const nameInput = h('input', {
          class: 'input',
          id: 'est-stationform-name',
          type: 'text',
          maxlength: '24',
          value: isEdit ? str(station.name) : '',
          placeholder: 'PC-05',
          autocomplete: 'off',
          spellcheck: 'false',
          'aria-label': 'Nombre de la estación',
        });
        const typeSelect = h('select', { class: 'input', id: 'est-stationform-type', 'aria-label': 'Tipo de estación' });
        for (const type of STATION_TYPES) {
          typeSelect.appendChild(h('option', { value: type.value, text: type.label }));
        }
        const currentType = isEdit ? str(station.station_type).toLowerCase() : 'standard';
        typeSelect.value = STATION_TYPES.some((type) => type.value === currentType) ? currentType : 'standard';

        const ipInput = h('input', {
          class: 'input',
          id: 'est-stationform-ip',
          type: 'text',
          value: isEdit ? str(station.ip_address) : '',
          placeholder: '192.168.1.50',
          autocomplete: 'off',
          spellcheck: 'false',
          'aria-label': 'Dirección IP',
        });
        const macInput = h('input', {
          class: 'input',
          id: 'est-stationform-mac',
          type: 'text',
          value: isEdit ? str(station.mac_address) : '',
          placeholder: 'AA:BB:CC:DD:EE:FF',
          autocomplete: 'off',
          spellcheck: 'false',
          'aria-label': 'Dirección MAC',
        });
        macInput.addEventListener('blur', () => {
          const normalized = normalizeMacValue(macInput.value);
          if (normalized) macInput.value = normalized;
        });

        function groupLabelFor(groupId) {
          if (groupId === null || groupId === undefined || groupId === '') return '';
          const group = state.groups.find((item) => String(item.id) === String(groupId));
          return group ? group.name : `Grupo ${groupId}`;
        }
        const billingInfo = h('p', { class: 'est-stationform__hint', text: '' });

        const groupSelect = h('select', { class: 'input', id: 'est-stationform-group', 'aria-label': 'Grupo de la estación' });
        groupSelect.appendChild(h('option', { value: '', text: 'Sin grupo' }));
        for (const group of state.groups) {
          groupSelect.appendChild(h('option', {
            value: String(group.id),
            text: group.name,
            selected: String(group.id) === currentGroupId ? 'selected' : null,
          }));
        }
        if (currentGroupId && !state.groups.some((group) => String(group.id) === currentGroupId)) {
          groupSelect.appendChild(h('option', {
            value: currentGroupId,
            text: groupNameOf(station),
            selected: 'selected',
          }));
        }
        groupSelect.value = currentGroupId;

        const note = h('p', { class: 'est-note', role: 'alert' });
        function updateBillingInfo() {
          const selectedGroupId = groupSelect.value;
          if (!selectedGroupId) {
            billingInfo.textContent = 'Cobro: sistema de cobro global.';
            return;
          }
          const selectedName = groupLabelFor(selectedGroupId);
          if (isEdit && selectedGroupId === currentGroupId) {
            billingInfo.textContent = stationBillingText(station) || `Cobro: tarifas del grupo “${selectedName}”.`;
          } else {
            billingInfo.textContent = `Cobro: se resolverá con las tarifas del grupo “${selectedName}” al guardar.`;
          }
        }
        groupSelect.addEventListener('change', updateBillingInfo);
        updateBillingInfo();
        const labelEl = h('span', { text: originalLabel });
        const spinner = h('span', { class: 'est-spinner est-stationform__spinner', hidden: true, 'aria-hidden': 'true' });
        const submit = h('button', {
          class: 'btn btn--primary btn--block est-stationform__submit',
          type: 'button',
        }, spinner, labelEl);

        const form = h('div', { class: 'est-stationform' });
        form.append(
          stationFormField('Nombre', nameInput),
          stationFormField('Tipo', typeSelect),
          h('div', { class: 'est-stationform__row' },
            stationFormField('IP', ipInput),
            stationFormField('MAC', macInput),
          ),
          stationFormField('Grupo', groupSelect),
          billingInfo,
          note,
          submit,
        );

        function setBusy(active) {
          busy = active;
          submit.disabled = active;
          spinner.hidden = !active;
          labelEl.textContent = active ? busyLabel : originalLabel;
          if (cancelButton) cancelButton.disabled = active;
        }

        function readForm() {
          const name = nameInput.value.trim();
          if (name.length < 2 || name.length > 24) {
            return { field: nameInput, error: 'El nombre debe tener entre 2 y 24 caracteres.' };
          }
          if (!STATION_NAME_RE.test(name)) {
            return { field: nameInput, error: 'El nombre solo puede tener letras, números, espacios, guiones, puntos y guión bajo.' };
          }
          const duplicate = state.stations.some((item) => String(item.id) !== String(station ? station.id : '')
            && str(item.name).trim().toLowerCase() === name.toLowerCase());
          if (duplicate) {
            return { field: nameInput, error: `Ya existe una estación llamada “${name}”.` };
          }
          const ip = ipInput.value.trim();
          if (ip && !isValidIPv4Value(ip)) {
            return { field: ipInput, error: 'La IP no es válida. Usá el formato 192.168.1.50.' };
          }
          const macRaw = macInput.value.trim();
          let mac = '';
          if (macRaw) {
            mac = normalizeMacValue(macRaw);
            if (!mac) {
              return { field: macInput, error: 'La MAC no es válida. Usá el formato AA:BB:CC:DD:EE:FF.' };
            }
          }
          return {
            value: {
              name,
              station_type: typeSelect.value,
              ip_address: ip || null,
              mac_address: mac || null,
              rate_per_hour: isEdit ? (num(station.rate_per_hour) || 0) : 0,
              group_id: groupSelect.value === '' ? null : Number(groupSelect.value),
            },
          };
        }

        async function submitForm() {
          if (busy) return;
          const result = readForm();
          if (result.error) {
            setNote(note, result.error, 'err');
            if (result.field) {
              try { result.field.focus(); } catch (_) { /* sin foco */ }
            }
            return;
          }
          setNote(note, '');
          setBusy(true);
          const payload = Object.assign({}, result.value, {
            group: result.value.group_id,
          });
          try {
            let saved = null;
            if (isEdit) {
              saved = await api.put(`/stations/${encodeURIComponent(String(station.id))}`, payload);
            } else {
              saved = await api.post('/stations/', payload);
            }
            const targetStationId = isEdit ? station.id : num(saved && saved.id);
            state.quickPrices = { key: null, loading: false, error: null, values: new Map() };
            state.effectiveTariffs.delete(String(targetStationId));
            const groupName = payload.group_id === null
              ? null
              : (state.groups.find((group) => String(group.id) === String(payload.group_id)) || {}).name || null;
            const localPatch = {
              name: payload.name,
              station_type: payload.station_type,
              ip_address: payload.ip_address,
              mac_address: payload.mac_address,
              rate_per_hour: payload.rate_per_hour,
              group_id: payload.group_id,
              group_name: groupName,
            };
            if (isEdit) {
              const index = state.stations.findIndex((item) => String(item.id) === String(station.id));
              if (index >= 0) state.stations[index] = Object.assign({}, state.stations[index], localPatch);
            } else if (saved && saved.id !== undefined && saved.id !== null) {
              const created = Object.assign({}, localPatch, {
                id: saved.id,
                status: saved.status || 'available',
                is_online: saved.is_online === true,
                cpu_usage: 0,
                ram_usage: 0,
                session_remaining_seconds: 0,
                total_earned_today: 0,
              }, saved);
              state.stations = state.stations.concat(created);
            }
            toast(isEdit ? `Estación actualizada: ${payload.name}` : `Estación creada: ${payload.name}`, 'ok');
            close();
            await load({ force: true });
            if (disposed) return;
            const index = state.stations.findIndex((item) => String(item.id) === String(isEdit ? station.id : (saved && saved.id)));
            if (index >= 0) {
              state.stations[index] = Object.assign({}, state.stations[index], localPatch);
            } else if (!isEdit && saved && saved.id !== undefined) {
              state.stations.push(Object.assign({}, localPatch, saved));
            }
            render();
          } catch (err) {
            setNote(note, errorText(err), 'err');
          } finally {
            setBusy(false);
          }
        }

        submit.addEventListener('click', submitForm);
        form.addEventListener('keydown', (ev) => {
          if (ev.key !== 'Enter' || ev.shiftKey) return;
          const tag = ev.target && ev.target.tagName ? String(ev.target.tagName).toUpperCase() : '';
          if (tag === 'INPUT' || tag === 'SELECT') {
            ev.preventDefault();
            submitForm();
          }
        });

        body.appendChild(form);
        setTimeout(() => {
          try { nameInput.focus(); } catch (_) { /* sin foco */ }
        }, 30);
      },
      actions: [{ label: 'Cancelar', kind: 'ghost', onClick: (close) => close() }],
    });

    if (handle && handle.foot && typeof handle.foot.querySelector === 'function') {
      const buttons = Array.from(handle.foot.querySelectorAll('button'));
      cancelButton = buttons.find((btn) => /cancelar/i.test(btn.textContent || '')) || null;
    }
  }
  /* ── menú flotante de acciones ─────────────────────────────────────────── */

  function openStationMenu(station, anchor, menuDefs = null, point = null) {
    closeMenu();
    closeOverflowMenu();
    const menu = h('div', {
      class: 'est-menu',
      role: 'menu',
      'aria-label': `Acciones de ${stationName(station)}`,
    });
    menu.appendChild(h('div', { class: 'est-menu__head' },
      h('strong', { class: 'est-menu__name', text: stationName(station) }),
      statusBadge(station),
    ));

    let sawDanger = false;
    const actionList = Array.isArray(menuDefs) ? menuDefs : actionDefs(station);
    for (const def of actionList) {
      if (def.kind === 'danger' && !sawDanger) {
        if (menu.children.length > 1) menu.appendChild(h('div', { class: 'est-menu__sep' }));
        sawDanger = true;
      }
      const item = h('button', {
        class: `est-menu__item${def.kind === 'primary' ? ' est-menu__item--primary' : ''}${def.kind === 'danger' ? ' est-menu__item--danger' : ''}`,
        type: 'button',
        role: 'menuitem',
        'data-action': def.key,
        text: def.label,
        title: def.title || def.label,
      });
      if (def.disabled) item.disabled = true;
      item.addEventListener('click', (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        closeMenu();
        runDef(def, null);
      });
      menu.appendChild(item);
    }

    menu.style.visibility = 'hidden';
    document.body.appendChild(menu);
    state.menu = menu;
    positionMenu(menu, anchor, point);
    menu.style.visibility = '';
  }

  function positionMenu(menu, anchor, point = null) {
    const gap = 6;
    const pad = 8;
    const width = menu.offsetWidth || 240;
    const height = menu.offsetHeight || 240;
    const maxLeft = Math.max(pad, window.innerWidth - width - pad);
    const maxTop = Math.max(pad, window.innerHeight - height - pad);
    let left;
    let top;

    if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
      // Click derecho: nace en el cursor y se voltea/clampa dentro del viewport.
      left = point.x;
      if (left + width > window.innerWidth - pad) left = point.x - width;
      left = Math.max(pad, Math.min(left, maxLeft));
      top = point.y;
      if (top + height > window.innerHeight - pad) top = point.y - height;
      top = Math.max(pad, Math.min(top, maxTop));
    } else {
      const rect = anchor && typeof anchor.getBoundingClientRect === 'function'
        ? anchor.getBoundingClientRect()
        : { left: pad, right: pad + 220, top: pad, bottom: pad + 30 };
      left = rect.right - width;
      if (left < pad) left = pad;
      if (left > maxLeft) left = Math.max(pad, maxLeft);
      top = rect.bottom + gap;
      if (top + height > window.innerHeight - pad) top = Math.max(pad, rect.top - height - gap);
    }

    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  }

  function closeMenu() {
    if (state.menu) {
      state.menu.remove();
      state.menu = null;
    }
  }

  function stationFromNode(node) {
    let current = node;
    while (current && current !== document.body) {
      if (current.getAttribute) {
        const id = current.getAttribute('data-id');
        if (id !== null && id !== undefined && id !== '') {
          const station = state.stations.find((item) => String(item.id) === String(id));
          if (station) return station;
        }
      }
      current = current.parentNode;
    }
    return null;
  }

  function onBoardContextMenu(ev) {
    const station = stationFromNode(ev.target);
    if (!station) {
      // Fondo del tablero: sin menú contextual propio; si había uno, se cierra.
      closeMenu();
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    selectStation(station);
    openStationMenu(station, null, null, { x: ev.clientX, y: ev.clientY });
  }

  function onBoardBackgroundContextMenu(ev) {
    // Padding / zona vacía alrededor de las tarjetas: cierra el menú abierto,
    // nunca abre uno propio y no bloquea el menú contextual del navegador.
    if (stationFromNode(ev.target)) return;
    closeMenu();
  }

  /* ── buscador de clientes de la cabecera ───────────────────────────────── */

  function renderPickedClient() {
    const client = state.pickedClient;
    // Con cliente elegido, el input se reemplaza por el chip (y viceversa).
    if (els.clientWrap) els.clientWrap.classList.toggle('hidden', Boolean(client));
    if (els.clientInput) {
      els.clientInput.value = '';
      state.clientQuery = '';
    }
    if (!els.picked) return;
    if (!client) {
      els.picked.hidden = true;
      els.picked.textContent = '';
      return;
    }
    els.picked.hidden = false;
    els.picked.textContent = '';

    const main = h('button', {
      class: 'est-picked__main',
      type: 'button',
      title: 'Acciones del cliente seleccionado',
      'aria-haspopup': 'menu',
    },
    h('span', { class: 'est-picked__label', text: 'Cliente' }),
    h('span', { class: 'est-picked__name', text: clientDisplayName(client) }),
    h('span', { class: 'est-picked__meta', text: clientMetaText(client) || 'Sin saldo ni puntos' }),
    );
    main.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openClientMenu(client, main);
    });

    const clear = h('button', {
      class: 'est-picked__clear',
      type: 'button',
      text: '✕',
      'aria-label': 'Quitar cliente seleccionado',
      title: 'Quitar cliente',
    });
    clear.addEventListener('click', () => clearPickedClient());

    els.picked.append(main, clear);
  }

  function selectPickedFromSearch(client) {
    setPickedClient(client);
    state.clientQuery = '';
    if (els.clientInput) els.clientInput.value = '';
    closeClientResults();
    const chipMain = els.picked && els.picked.querySelector('.est-picked__main');
    if (chipMain) {
      try { chipMain.focus(); } catch (_) { /* sin foco */ }
    }
    toast(`Cliente seleccionado: ${clientDisplayName(client)}`, 'info');
  }

  /**
   * Buscador de clientes reutilizable: devuelve una Promise con el cliente
   * elegido, `null` para "Sin cliente / Público general" o `undefined` si se
   * cancela. Se usa desde +Tiempo, Cobrar, Cafetería y la acción Usuario.
   */
  function pickClient(options = {}) {
    const opts = options || {};
    const title = str(opts.title) || 'Elegir cliente';
    const subtitle = str(opts.subtitle);
    return new Promise((resolve) => {
      let settled = false;
      let poll = null;
      let closeFn = () => {};

      const finish = (value) => {
        if (settled) return;
        settled = true;
        if (poll) {
          clearInterval(poll);
          poll = null;
        }
        if (typeof opts.onPick === 'function') {
          try { opts.onPick(value); } catch (_) { /* no romper el cierre */ }
        }
        try { closeFn(); } catch (_) { /* ya cerrado */ }
        resolve(value);
      };

      openModal({
        title,
        subtitle,
        width: 'min(620px, calc(100vw - 48px))',
        build(body, close) {
          closeFn = close;
          poll = setInterval(() => {
            if (body.isConnected === false) finish(undefined);
          }, 300);

          const search = h('input', {
            class: 'input',
            type: 'search',
            placeholder: 'Buscar por nombre, usuario, teléfono o email…',
            autocomplete: 'off',
            'aria-label': 'Buscar cliente',
          });
          const list = h('div', { class: 'est-client-list' });
          const note = h('p', { class: 'est-note', role: 'status' });

          function row(client) {
            const wrap = h('div', {
              class: `est-cres est-cres--row${state.pickedClient && String(state.pickedClient.id) === String(client.id) ? ' est-cres--active' : ''}`,
            });
            const pickBtn = h('button', {
              class: 'est-cres__pick',
              type: 'button',
              title: `Elegir ${clientDisplayName(client)}`,
            },
            h('span', { class: 'dot dot--ok', 'aria-hidden': 'true' }),
            h('span', { class: 'est-cres__body' },
              h('span', { class: 'est-cres__name', text: clientDisplayName(client) }),
              h('span', { class: 'est-cres__meta', text: [str(client.username), TIER_LABEL[str(client.tier).toLowerCase()]].filter(Boolean).join(' · ') }),
            ),
            h('span', { class: 'est-cres__right' },
              num(client.balance) === null ? null : h('div', { class: 'mono', text: money(client.balance) }),
              num(client.points) === null ? null : h('div', { text: `${intTxt(client.points)} pts` }),
            ),
            );
            pickBtn.addEventListener('click', () => finish(client));

            const balanceBtn = h('button', {
              class: 'est-cres__action',
              type: 'button',
              text: 'Saldo',
              title: 'Gestionar saldo y puntos',
            });
            if (!can('agregar_saldo')) {
              balanceBtn.disabled = true;
              balanceBtn.title = 'Requiere permiso: agregar_saldo';
            }
            balanceBtn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (balanceBtn.disabled) return;
              openBalanceDialog(client, {
                onUpdated: () => {
                  if (!settled && !disposed) paint();
                },
              });
            });

            wrap.append(pickBtn, balanceBtn);
            return wrap;
          }

          function paint() {
            list.textContent = '';
            setNote(note, '');
            const noneBtn = h('button', { class: 'est-cres est-cres--none', type: 'button' },
              h('span', { class: 'est-cres__body' },
                h('span', { class: 'est-cres__name', text: 'Sin cliente / Público general' }),
                h('span', { class: 'est-cres__meta', text: 'No se imputa a una cuenta' }),
              ),
            );
            noneBtn.addEventListener('click', () => finish(null));
            list.appendChild(noneBtn);

            const pool = state.clients.filter(isSelectableClient);
            const query = search.value.trim().toLowerCase();
            const filtered = query
              ? pool.filter((client) => [client.full_name, client.username, client.email, client.phone, client.pin]
                .map((value) => (value === null || value === undefined ? '' : String(value).toLowerCase()))
                .join(' ').includes(query))
              : pool;
            if (!filtered.length) {
              setNote(note, pool.length ? 'Ningún cliente coincide con la búsqueda.' : 'No hay clientes activos para elegir.');
              return;
            }
            setNote(note, `${filtered.length} ${filtered.length === 1 ? 'cliente' : 'clientes'}`);
            for (const client of filtered.slice(0, 300)) list.appendChild(row(client));
          }

          search.addEventListener('input', paint);
          body.append(search, list, note);

          if (!state.clientsLoaded && !state.clientsError) {
            setNote(note, 'Cargando clientes…');
            loadClients().then(() => {
              if (settled || disposed) return;
              paint();
              try { search.focus(); } catch (_) { /* sin foco */ }
            });
          } else {
            paint();
          }
        },
        actions: [{ label: 'Cancelar', kind: 'ghost', onClick: () => finish(undefined) }],
        onClose: () => {
          if (settled) return;
          settled = true;
          if (poll) {
            clearInterval(poll);
            poll = null;
          }
          resolve(undefined);
        },
      });
    });
  }

  /* ── menú del cliente elegido + gestión de saldo y puntos ─────────────── */

  function openClientMenu(client, anchor) {
    closeMenu();
    if (!client) return;
    const menu = h('div', {
      class: 'est-menu',
      role: 'menu',
      'aria-label': `Cliente ${clientDisplayName(client)}`,
    });
    menu.appendChild(h('div', { class: 'est-menu__head' },
      h('strong', { class: 'est-menu__name', text: clientDisplayName(client) }),
      h('span', { class: 'est-menu__meta', text: clientMetaText(client) || 'Sin saldo ni puntos' }),
    ));

    const manageItem = h('button', {
      class: 'est-menu__item',
      type: 'button',
      role: 'menuitem',
      text: 'Gestionar saldo y puntos',
      title: 'Ajustar saldo o puntos del cliente',
    });
    if (!can('agregar_saldo')) {
      manageItem.disabled = true;
      manageItem.title = 'Requiere permiso: agregar_saldo';
    }
    manageItem.addEventListener('click', (ev) => {
      ev.stopPropagation();
      closeMenu();
      if (manageItem.disabled) return;
      openBalanceDialog(client);
    });

    const clearItem = h('button', {
      class: 'est-menu__item',
      type: 'button',
      role: 'menuitem',
      text: 'Quitar selección',
      title: 'Quitar el cliente seleccionado',
    });
    clearItem.addEventListener('click', (ev) => {
      ev.stopPropagation();
      closeMenu();
      clearPickedClient();
    });

    menu.append(manageItem, h('div', { class: 'est-menu__sep' }), clearItem);
    menu.style.visibility = 'hidden';
    document.body.appendChild(menu);
    state.menu = menu;
    positionMenu(menu, anchor);
    menu.style.visibility = '';
    const firstItem = Array.from(menu.querySelectorAll('button')).find((btn) => !btn.disabled);
    if (firstItem) setTimeout(() => { try { firstItem.focus(); } catch (_) { /* sin foco */ } }, 0);
  }

  function openBalanceDialog(clientInput, options = {}) {
    const opts = options || {};
    if (!clientInput || clientInput.id === null || clientInput.id === undefined) {
      toast('El cliente no tiene identificador.', 'err');
      return Promise.resolve();
    }
    const clientId = clientInput.id;
    let current = Object.assign({}, findClientById(clientId) || clientInput);
    let operation = 'add_balance';
    let method = 'cash';
    let busy = false;
    let closed = false;
    let wasPoints = false;
    let poll = null;
    let bodyEl = null;

    const OPS = [
      { code: 'add_balance', label: 'Agregar saldo' },
      { code: 'remove_balance', label: 'Quitar saldo' },
      { code: 'add_points', label: 'Agregar puntos' },
      { code: 'remove_points', label: 'Quitar puntos' },
    ];
    const METHODS = [
      { code: 'cash', label: 'Efectivo' },
      { code: 'card', label: 'Tarjeta' },
      { code: 'transfer', label: 'Transferencia' },
    ];
    const isPoints = () => operation === 'add_points' || operation === 'remove_points';
    const isRemove = () => operation === 'remove_balance' || operation === 'remove_points';
    const clientPath = () => `/clients/${encodeURIComponent(String(clientId))}`;

    return new Promise((resolve) => {
      const finish = () => {
        if (closed) return;
        closed = true;
        if (poll) {
          clearInterval(poll);
          poll = null;
        }
        if (typeof opts.onClosed === 'function') {
          try { opts.onClosed(); } catch (_) { /* no romper */ }
        }
        resolve();
      };

      openModal({
        title: 'Gestión de Saldo y Puntos',
        subtitle: 'El backend registra la operación; no se crea movimiento de caja.',
        width: 'min(540px, calc(100vw - 48px))',
        onClose: () => finish(),
        build(body, close) {
          bodyEl = body;
          if (poll) clearInterval(poll);
          poll = setInterval(() => {
            if (bodyEl && bodyEl.isConnected === false) finish();
          }, 250);
        const headerEl = h('div', { class: 'est-clientbalance__head' });
        const opSelect = h('select', { class: 'input', 'aria-label': 'Operación' });
        for (const op of OPS) opSelect.appendChild(h('option', { value: op.code, text: op.label }));
        const amountInput = h('input', {
          class: 'input',
          type: 'number',
          step: '0.01',
          min: '0.01',
          value: '50.00',
          'aria-label': 'Cantidad',
        });
        const prefix = h('span', { class: 'est-amountfield__tag', text: '$' });
        const suffix = h('span', { class: 'est-amountfield__tag', text: '' });
        const amountField = h('div', { class: 'est-amountfield' }, prefix, amountInput, suffix);
        const methodSelect = h('select', { class: 'input', 'aria-label': 'Método' });
        for (const item of METHODS) methodSelect.appendChild(h('option', { value: item.code, text: item.label }));
        const methodField = h('div', { class: 'est-field' },
          h('label', { text: 'Método' }),
          methodSelect,
        );
        const previewEl = h('div', { class: 'est-balancepreview' });
        const note = h('p', { class: 'est-note', role: 'status' });
        const applyBtn = h('button', { class: 'btn btn--primary btn--block', type: 'button', text: 'Aplicar' });

        function paintHeader() {
          headerEl.textContent = '';
          const balance = num(current.balance);
          const points = num(current.points);
          headerEl.append(
            h('span', { text: 'Cliente: ' }),
            h('span', { class: 'est-clientbalance__name', text: clientDisplayName(current) }),
            h('span', { class: 'est-clientbalance__sep', text: '|' }),
            h('span', { text: 'Saldo: ' }),
            h('strong', { class: 'mono', text: money(balance) }),
            h('span', { class: 'est-clientbalance__sep', text: '|' }),
            h('span', { text: 'Puntos: ' }),
            h('strong', { class: 'mono', text: points === null ? '0' : intTxt(points) }),
          );
        }

        function compute() {
          const amount = num(amountInput.value);
          const balance = num(current.balance) === null ? 0 : num(current.balance);
          const points = num(current.points) === null ? 0 : Math.trunc(num(current.points));
          if (amount === null || !(amount > 0)) {
            return { ok: false, error: 'La cantidad debe ser mayor a cero.' };
          }
          if (isPoints()) {
            if (Math.round(amount) !== amount) {
              return { ok: false, error: 'Los puntos deben ser un número entero.' };
            }
            const n = Math.round(amount);
            if (isRemove() && n > points) {
              return { ok: false, error: `Solo hay ${intTxt(points)} puntos disponibles.` };
            }
            return { ok: true, kind: 'points', amount: n, before: points, after: points + (isRemove() ? -n : n), method: null };
          }
          const rounded = Math.round(amount * 100) / 100;
          if (rounded <= 0) return { ok: false, error: 'La cantidad debe ser mayor a cero.' };
          if (isRemove() && rounded > balance + 1e-9) {
            return { ok: false, error: `El saldo actual es ${money(balance)}: no se puede quitar más.` };
          }
          return {
            ok: true,
            kind: 'balance',
            amount: rounded,
            before: balance,
            after: balance + (isRemove() ? -rounded : rounded),
            method,
          };
        }

        function paint() {
          paintHeader();
          const result = compute();
          previewEl.textContent = '';
          if (result.ok) {
            previewEl.append(h('span', { text: result.kind === 'balance' ? 'Saldo resultante: ' : 'Puntos resultantes: ' }));
            previewEl.appendChild(h('strong', {
              class: 'mono',
              text: result.kind === 'balance' ? money(result.after) : intTxt(result.after),
            }));
          } else {
            previewEl.appendChild(h('span', {
              text: isPoints() ? 'Puntos resultantes: —' : 'Saldo resultante: —',
            }));
          }
          setNote(note, result.ok
            ? (isPoints() ? 'Los puntos se ajustan en el servidor.' : 'El ajuste de saldo lo registra el backend (sin caja).')
            : result.error, result.ok ? 'info' : 'err');
          applyBtn.disabled = busy || !result.ok;
        }

        function updateMode() {
          const points = isPoints();
          if (points !== wasPoints) {
            wasPoints = points;
            amountInput.value = points ? '100' : '50.00';
          }
          amountInput.step = points ? '1' : '0.01';
          amountInput.min = points ? '1' : '0.01';
          prefix.textContent = points ? '' : '$';
          suffix.textContent = points ? 'pts' : '';
          methodField.hidden = points;
          paint();
        }

        opSelect.addEventListener('change', () => {
          operation = opSelect.value;
          updateMode();
        });
        methodSelect.addEventListener('change', () => {
          method = methodSelect.value;
          paint();
        });
        amountInput.addEventListener('input', paint);
        amountInput.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            if (!applyBtn.disabled) applyBtn.click();
          }
        });

        applyBtn.addEventListener('click', async () => {
          if (busy) return;
          const result = compute();
          if (!result.ok) {
            setNote(note, result.error, 'err');
            return;
          }
          if (isRemove()) {
            const ok = await askConfirm({
              title: isPoints() ? 'Quitar puntos' : 'Quitar saldo',
              text: isPoints()
                ? `¿Quitar ${intTxt(result.amount)} puntos a ${clientDisplayName(current)}? Quedarían ${intTxt(result.after)}.`
                : `¿Quitar ${money(result.amount)} a ${clientDisplayName(current)}? Saldo resultante: ${money(result.after)}.`,
              ok: 'Quitar',
              cancel: 'Cancelar',
            });
            if (!ok) return;
          }
          busy = true;
          paint();
          setNote(note, 'Aplicando…');
          try {
            let res = null;
            if (operation === 'add_balance') {
              res = await api.post(`${clientPath()}/add-balance`, undefined, { amount: result.amount, method });
            } else if (operation === 'remove_balance') {
              res = await api.post(`${clientPath()}/add-balance`, undefined, { amount: -result.amount, method });
            } else if (operation === 'add_points') {
              res = await api.post(`${clientPath()}/add-points`, undefined, { points: result.amount });
            } else {
              res = await api.post(`${clientPath()}/redeem-points`, undefined, { points: result.amount });
            }

            const before = { balance: num(current.balance), points: num(current.points) };
            const updated = Object.assign({}, current);
            if (result.kind === 'balance') {
              updated.balance = res && num(res.balance) !== null ? num(res.balance) : result.after;
            } else {
              updated.points = res && num(res.points) !== null ? num(res.points) : result.after;
            }
            current = updated;
            applyClientSnapshot(clientId, {
              balance: result.kind === 'balance' ? updated.balance : undefined,
              points: result.kind === 'points' ? updated.points : undefined,
            });
            paintHeader();
            paint();
            const message = result.kind === 'balance'
              ? `Saldo actualizado: ${money(updated.balance)}`
              : `Puntos actualizados: ${intTxt(updated.points)}`;
            setNote(note, message, 'ok');
            toast(`${clientDisplayName(current)} · ${message}`, 'ok');
            if (typeof opts.onUpdated === 'function') {
              try { opts.onUpdated(); } catch (_) { /* no romper */ }
            }
            refreshClientsAfterOperation(clientId, before, {
              balance: result.kind === 'balance' ? updated.balance : undefined,
              points: result.kind === 'points' ? updated.points : undefined,
            }).then(() => {
              if (closed || disposed) return;
              const fresh = findClientById(clientId);
              if (fresh) {
                current = Object.assign({}, current, {
                  balance: num(fresh.balance) === null ? current.balance : num(fresh.balance),
                  points: num(fresh.points) === null ? current.points : num(fresh.points),
                });
                paintHeader();
                paint();
              }
              if (typeof opts.onUpdated === 'function') {
                try { opts.onUpdated(); } catch (_) { /* no romper */ }
              }
            }).catch(() => { /* sin red */ });
          } catch (err) {
            setNote(note, errorText(err), 'err');
            toast(errorText(err), 'err');
          } finally {
            busy = false;
            paint();
          }
        });

        opSelect.value = operation;
        methodSelect.value = method;
        body.append(
          headerEl,
          h('div', { class: 'est-field' }, h('label', { text: 'Operación' }), opSelect),
          h('div', { class: 'est-field' }, h('label', { text: 'Cantidad' }), amountField),
          methodField,
          previewEl,
          note,
          applyBtn,
        );
        updateMode();
        },
        actions: [{ label: 'Cancelar', kind: 'ghost', onClick: (close) => close() }],
      });
    });
  }

  function renderClientResults() {
    if (!els.clientResults) return;
    els.clientResults.textContent = '';
    if (state.clientsError) {
      els.clientResults.appendChild(h('div', { class: 'est-cres--empty', text: `No se pudieron cargar los clientes: ${state.clientsError}` }));
      return;
    }
    if (!state.clientsLoaded) {
      els.clientResults.appendChild(h('div', { class: 'est-cres--empty', text: 'Cargando clientes…' }));
      return;
    }
    const pool = state.clients.filter(isSelectableClient);
    const query = state.clientQuery.trim().toLowerCase();
    const filtered = query
      ? pool.filter((client) => [client.full_name, client.username, client.email, client.phone, client.pin]
        .map((value) => (value === null || value === undefined ? '' : String(value).toLowerCase()))
        .join(' ').includes(query))
      : pool;
    if (!filtered.length) {
      els.clientResults.appendChild(h('div', { class: 'est-cres--empty', text: 'Sin clientes que coincidan.' }));
      return;
    }
    for (const client of filtered.slice(0, 8)) {
      const rowEl = h('div', {
        class: `est-cres est-cres--row${state.pickedClient && String(state.pickedClient.id) === String(client.id) ? ' est-cres--active' : ''}`,
      });
      const main = h('button', {
        class: 'est-cres__pick',
        type: 'button',
        role: 'option',
        title: `Gestionar saldo y puntos de ${clientDisplayName(client)}`,
      },
      h('span', { class: `dot ${client.is_active === false ? 'dot--err' : 'dot--ok'}`.trim(), 'aria-hidden': 'true' }),
      h('span', { class: 'est-cres__body' },
        h('span', { class: 'est-cres__name', text: clientDisplayName(client) }),
        h('span', { class: 'est-cres__meta', text: [str(client.username), TIER_LABEL[str(client.tier).toLowerCase()]].filter(Boolean).join(' · ') }),
      ),
      h('span', { class: 'est-cres__right' },
        num(client.balance) === null ? null : h('div', { class: 'mono', text: money(client.balance) }),
        num(client.points) === null ? null : h('div', { text: `${intTxt(client.points)} pts` }),
      ),
      );
      main.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openBalanceFromSearch(client);
      });
      const useInSession = h('button', {
        class: 'est-cres__action',
        type: 'button',
        text: '▶ Sesión',
        title: 'Usar en sesión (selecciona el cliente para Usuario, Cobrar, etc.)',
      });
      useInSession.addEventListener('click', (ev) => {
        ev.stopPropagation();
        selectPickedFromSearch(client);
      });
      rowEl.append(main, useInSession);
      els.clientResults.appendChild(rowEl);
    }
  }

  /**
   * Buscador de cabecera = acceso directo: al elegir un cliente se abre al
   * instante "Gestión de Saldo y Puntos" (sin seleccionarlo ni mostrar chip).
   */
  function openBalanceFromSearch(client) {
    if (!client) return;
    state.clientQuery = '';
    if (els.clientInput) els.clientInput.value = '';
    closeClientResults();
    const promise = openBalanceDialog(client);
    if (promise && typeof promise.then === 'function') {
      promise.then(() => {
        if (disposed) return;
        state.clientQuery = '';
        if (els.clientInput) els.clientInput.value = '';
        closeClientResults();
        if (els.clientInput) {
          try { els.clientInput.focus(); } catch (_) { /* sin foco */ }
        }
      }).catch(() => { /* no romper */ });
    }
  }

  function openClientResults() {
    if (!els.clientResults) return;
    state.clientResultsOpen = true;
    els.clientResults.hidden = false;
    renderClientResults();
    if (!state.clientsLoaded && !state.clientsLoading && !state.clientsPromise && !state.clientsError) {
      loadClients().then(() => {
        if (!disposed && state.clientResultsOpen) renderClientResults();
      });
    }
  }

  function closeClientResults() {
    state.clientResultsOpen = false;
    if (els.clientResults) els.clientResults.hidden = true;
  }

  function onClientInput() {
    state.clientQuery = els.clientInput ? els.clientInput.value : '';
    openClientResults();
  }

  function onClientKeydown(ev) {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      closeClientResults();
      return;
    }
    if (ev.key === 'ArrowDown') {
      const first = els.clientResults && els.clientResults.querySelector('.est-cres__pick');
      if (first) {
        ev.preventDefault();
        first.focus();
      }
      return;
    }
    if (ev.key === 'Enter') {
      const rows = els.clientResults ? els.clientResults.querySelectorAll('.est-cres--row') : [];
      if (rows.length === 1) {
        ev.preventDefault();
        const main = rows[0].querySelector('.est-cres__pick');
        if (main) main.click();
      } else if (rows.length > 1) {
        ev.preventDefault();
        const first = rows[0].querySelector('.est-cres__pick');
        if (first) {
          try { first.focus(); } catch (_) { /* sin foco */ }
        }
      }
    }
  }

  /* ── vistas (tarjetas / lista / compacto) ──────────────────────────────── */

  function saveView() {
    try { sessionStorage.setItem(VIEW_KEY, state.view); } catch (_) { /* privado */ }
  }

  function renderViewButtons() {
    if (!els.view) return;
    for (const btn of Array.from(els.view.querySelectorAll('[data-view]'))) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-view') === state.view ? 'true' : 'false');
    }
  }

  function setView(view) {
    if (view !== 'cards' && view !== 'list' && view !== 'compact' && view !== 'map') return;
    state.view = view;
    saveView();
    renderViewButtons();
    renderBoard();
    closeMenu();
    closeClientResults();
    scheduleSelectionRecalc(false);
  }

  /* ── eventos de filtros ────────────────────────────────────────────────── */

  function saveFilters() {
    try {
      sessionStorage.setItem(FILTERS_KEY, JSON.stringify(state.filters));
    } catch (_) { /* privado */ }
  }

  function onSearchInput() {
    state.filters.text = els.search.value;
    saveFilters();
    if (timers.search) clearTimeout(timers.search);
    timers.search = setTimeout(() => {
      timers.search = null;
      renderBoard();
    }, 120);
  }

  function onGroupChange() {
    state.filters.group = els.group.value;
    saveFilters();
    renderBoard();
  }

  async function onManualRefresh() {
    if (state.loading) return;
    if (els.refresh) els.refresh.disabled = true;
    try {
      await load({ force: true });
    } finally {
      if (els.refresh) els.refresh.disabled = false;
    }
  }

  function onNetworkChange() {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) load({ force: true });
  }

  function onVisibility() {
    if (document.hidden) {
      stopTick();
      stopPoll();
      return;
    }
    startTick();
    tick();
    syncPolling();
    load();
  }

  function onSpaceKeyDown(ev) {
    if (ev.code !== 'Space' && ev.key !== ' ') return;
    if (isTypingTarget(ev.target) || document.querySelector('.dialog')) return;
    state.spaceDown = true;
  }

  function onSpaceKeyUp(ev) {
    if (ev.code === 'Space' || ev.key === ' ') state.spaceDown = false;
  }

  function onKeydown(ev) {
    if (state.view === 'map' && state.mapEditing && !document.querySelector('.dialog') && !isTypingTarget(ev.target)) {
      const key = String(ev.key).toLowerCase();
      if (!state.mapTool && !ev.ctrlKey && !ev.metaKey && !ev.altKey
        && ['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(key)) {
        const map = mapData();
        const stepX = (ev.shiftKey ? 10 : 1) / map.width;
        const stepY = (ev.shiftKey ? 10 : 1) / map.height;
        const dx = key === 'arrowleft' ? -stepX : key === 'arrowright' ? stepX : 0;
        const dy = key === 'arrowup' ? -stepY : key === 'arrowdown' ? stepY : 0;
        if (nudgeSelectedMapElement(dx, dy, ev.shiftKey, map)) {
          ev.preventDefault();
          return;
        }
      }
      if ((ev.ctrlKey || ev.metaKey) && key === 'z') {
        ev.preventDefault();
        if (ev.shiftKey) redoMap(); else undoMap();
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && key === 'y') {
        ev.preventDefault();
        redoMap();
        return;
      }
      if (ev.key === 'Delete' || ev.key === 'Backspace') {
        if (state.mapSelectedZone || state.mapSelectedIcon !== null && state.mapSelectedIcon !== undefined
          || state.mapSelectedWall !== null && state.mapSelectedWall !== undefined || state.mapSelectedId) {
          ev.preventDefault();
          deleteSelectedMapItem();
          return;
        }
      }
    }
    if ((ev.ctrlKey || ev.metaKey) && String(ev.key).toLowerCase() === 'a'
      && !isTypingTarget(ev.target) && !document.querySelector('.dialog')) {
      ev.preventDefault();
      selectAllVisible();
      return;
    }
    if (ev.key !== 'Escape') return;
    let handled = false;
    if (state.menu) {
      closeMenu();
      handled = true;
    }
    if (state.clientResultsOpen) {
      closeClientResults();
      handled = true;
    }
    if (state.overflowOpen) {
      closeOverflowMenu();
      handled = true;
    }
    if (state.marquee) {
      cancelMarquee();
      handled = true;
    }
    if (!handled && (state.selectedIds.size || state.selectedId)) {
      clearSelection();
      handled = true;
    }
    if (handled) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  }

  function onDocPointerDown(ev) {
    if (state.menu && !state.menu.contains(ev.target)) closeMenu();
    if (state.mapFurnitureMenu && !state.mapFurnitureMenu.contains(ev.target)
      && !ev.target.closest('.est-map__furniturebtn')) closeFurnitureMenu();
    if (state.clientResultsOpen && els.clientWrap && !els.clientWrap.contains(ev.target)) {
      closeClientResults();
    }
    if (state.overflowOpen && state.overflowMenu) {
      const inMenu = state.overflowMenu.contains(ev.target);
      const inAnchor = state.overflowAnchor && state.overflowAnchor.contains(ev.target);
      if (!inMenu && !inAnchor) closeOverflowMenu();
    }
  }

  /* ── tiempo real y respaldo por polling ────────────────────────────────── */

  function isWsUp() {
    const realtime = ctx.realtime;
    if (!realtime) return false;
    try {
      if (typeof realtime.connected === 'boolean') return realtime.connected;
      return realtime.state === 'open';
    } catch (_) {
      return false;
    }
  }

  function onRealtimeEvent() {
    scheduleReload();
  }

  function scheduleReload() {
    if (timers.debounce) clearTimeout(timers.debounce);
    timers.debounce = setTimeout(() => {
      timers.debounce = null;
      if (!disposed) load();
    }, DEBOUNCE_MS);
  }

  function subscribeSyncResult() {
    const realtime = ctx.realtime;
    if (!realtime || typeof realtime.on !== 'function') return;
    try {
      realtime.on('client_command_result', (msg) => {
        const data = (msg && (msg.data || msg)) || {};
        if (String(data.action || '').toLowerCase() !== 'sync_config') return;
        toast(data.ok ? 'Configuración aplicada en la PC' : 'La PC no pudo aplicar la configuración', data.ok ? 'ok' : 'err');
      });
    } catch (_) { /* sin realtime */ }
  }

  function subscribeRealtime() {
    const realtime = ctx.realtime;
    if (!realtime) {
      syncPolling();
      return;
    }
    if (typeof realtime.on === 'function') {
      for (const eventType of WS_EVENTS) {
        try {
          const off = realtime.on(eventType, onRealtimeEvent);
          if (typeof off === 'function') unsubs.push(off);
        } catch (_) { /* tipo no soportado */ }
      }
    }
    if (typeof realtime.onState === 'function') {
      try {
        const off = realtime.onState(() => syncPolling());
        if (typeof off === 'function') unsubs.push(off);
      } catch (_) { /* sin onState */ }
    }
    syncPolling();
  }

  function startPoll() {
    if (timers.poll) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    timers.poll = setInterval(() => {
      if (document.hidden || state.loading) return;
      load();
    }, POLL_MS);
  }

  function stopPoll() {
    if (timers.poll) {
      clearInterval(timers.poll);
      timers.poll = null;
    }
  }

  function syncPolling() {
    if (disposed) return;
    if (isWsUp()) stopPoll();
    else startPoll();
  }

  /* ── bind / cleanup / arranque ─────────────────────────────────────────── */

  function onNewStationClick() {
    openStationFormDialog().catch((err) => toast(errorText(err), 'err'));
  }

  function bindDom() {
    buildChips();
    renderViewButtons();
    if (els.search) {
      els.search.value = state.filters.text;
      els.search.addEventListener('input', onSearchInput);
    }
    if (els.group) els.group.addEventListener('change', onGroupChange);
    if (els.refresh) els.refresh.addEventListener('click', onManualRefresh);
    if (els.newStation) {
      els.newStation.hidden = !can('estaciones');
      els.newStation.addEventListener('click', onNewStationClick);
    }
    if (els.updateClientTop) {
      els.updateClientTop.hidden = !can('estaciones');
      els.updateClientTop.addEventListener('click', onUpdateClientTop);
    }

    if (els.emptyRetry) els.emptyRetry.addEventListener('click', onManualRefresh);

    if (els.view) {
        if (els.apartados) {
    els.apartados.addEventListener('click', () => {
      try {
        if (typeof ctx.navigate === 'function') ctx.navigate('apartados');
        else if (ctx.ui && typeof ctx.ui.screen === 'function') ctx.ui.screen('apartados');
      } catch (err) {
        toast(errorText(err), 'err');
      }
    });
  }

for (const btn of Array.from(els.view.querySelectorAll('[data-view]'))) {
        btn.addEventListener('click', () => {
          try { sessionStorage.setItem('adm.estaciones.view.manual', '1'); } catch (_) { /* privado */ }
          setView(btn.getAttribute('data-view'));
        });
      }
    }
    if (els.clientInput) {
      els.clientInput.addEventListener('input', onClientInput);
      els.clientInput.addEventListener('focus', openClientResults);
      els.clientInput.addEventListener('keydown', onClientKeydown);
    }
    renderPickedClient();

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onNetworkChange);
    window.addEventListener('offline', onNetworkChange);
    window.addEventListener('resize', onWindowResize);
    window.addEventListener('scroll', onScrollClose, true);
    document.addEventListener('keydown', onKeydown, true);
    document.addEventListener('keydown', onSpaceKeyDown, true);
    document.addEventListener('keyup', onSpaceKeyUp, true);
    document.addEventListener('pointerdown', onDocPointerDown, true);
    if (els.grid) els.grid.addEventListener('contextmenu', onBoardContextMenu);
    if (els.list) els.list.addEventListener('contextmenu', onBoardContextMenu);
    if (els.board) els.board.addEventListener('contextmenu', onBoardBackgroundContextMenu);
    if (els.grid) {
      els.grid.addEventListener('click', onGridClick);
    }
    if (els.board) els.board.addEventListener('pointerdown', onGridPointerDown, true);
    document.addEventListener('click', onSuppressClick, true);
    window.addEventListener('blur', onMarqueeBlur);
    if (els.batchMore) els.batchMore.addEventListener('click', () => toggleBatchMenu());
    if (els.batchEdit) els.batchEdit.addEventListener('click', () => { void openBatchEdit(); });
    if (els.batchActions) {
      els.batchActions.addEventListener('click', (ev) => {
        const button = ev.target && ev.target.closest ? ev.target.closest('[data-batch-action]') : null;
        if (!button || button.disabled) return;
        toggleBatchMenu(false);
        void runBatchAction(button.getAttribute('data-batch-action'));
      });
    }

    if (typeof ResizeObserver === 'function' && els.actions) {
      try {
        state.resizeObserver = new ResizeObserver(() => scheduleSelectionRecalc(false));
        state.resizeObserver.observe(els.actions);
      } catch (_) {
        state.resizeObserver = null;
      }
    }
  }

  function onWindowResize() {
    closeMenu();
    closeClientResults();
    closeOverflowMenu();
    scheduleSelectionRecalc(false);
  }

  function onScrollClose() {
    closeMenu();
    closeOverflowMenu();
  }

  /* ── selección arrastrando (marco) en el mapa, modo normal ────────────
     Se registra una sola vez por montaje, a nivel documento, para que no
     dependa del re-render del mapa ni del modo edición. */
  if (typeof state.mapMarqueeCleanup === 'function') {
    try { state.mapMarqueeCleanup(); } catch (_e) { /* noop */ }
  }
  {
    const onMapMarqueeDown = (ev) => {
      if (state.view !== 'map' || state.mapEditing || ev.button !== 0) return;
      const vp = document.getElementById('est-map-viewport');
      if (!vp || !vp.contains(ev.target)) return;
      const target = ev.target;
      if (target.closest && target.closest('.est-map-node, .est-map__iconitem, .est-map__zone, .est-map__palette, .est-map__layers, .est-map__controls, button, input, select, textarea, a')) return;
      const canvasEl = vp.querySelector('.est-map__canvas');
      if (!canvasEl) return;
      const startX = ev.clientX;
      const startY = ev.clientY;
      let box = null;
      let active = false;
      const move = (moveEv) => {
        if (!active) {
          if (Math.hypot(moveEv.clientX - startX, moveEv.clientY - startY) < 5) return;
          active = true;
          box = h('div', { class: 'est-map__marquee', 'aria-hidden': 'true' });
          canvasEl.appendChild(box);
        }
        const rect = canvasEl.getBoundingClientRect();
        box.style.left = `${Math.min(startX, moveEv.clientX) - rect.left}px`;
        box.style.top = `${Math.min(startY, moveEv.clientY) - rect.top}px`;
        box.style.width = `${Math.abs(moveEv.clientX - startX)}px`;
        box.style.height = `${Math.abs(moveEv.clientY - startY)}px`;
      };
      const up = (upEv) => {
        document.removeEventListener('pointermove', move, true);
        document.removeEventListener('pointerup', up, true);
        if (box) { try { box.remove(); } catch (_e) { /* noop */ } }
        if (!active) return;
        const area = {
          left: Math.min(startX, upEv.clientX),
          top: Math.min(startY, upEv.clientY),
          right: Math.max(startX, upEv.clientX),
          bottom: Math.max(startY, upEv.clientY),
        };
        const chosen = [];
        vp.querySelectorAll('.est-map-node[data-map-station]').forEach((node) => {
          const r = node.getBoundingClientRect();
          if (r.right < area.left || r.left > area.right || r.bottom < area.top || r.top > area.bottom) return;
          const key = node.getAttribute('data-map-station');
          if (key) chosen.push(String(key));
        });
        if (!chosen.length) {
          try { clearSelection(); } catch (_e) { /* noop */ }
          try { ctx.ui.toast('No hay PCs dentro del marco', 'info'); } catch (_e) { /* sin toast */ }
          return;
        }
        // Usa el mismo camino que Ctrl+clic: deja la selección y el panel al día.
        state.suppressClick = false;
        const fakeEv = { ctrlKey: true, metaKey: false, shiftKey: false, preventDefault() {}, stopPropagation() {} };
        for (const key of chosen) {
          const st = state.stations.find((s) => String(s.id) === key);
          if (st) onCardClick(st, fakeEv);
        }
        if (chosen.length === 1) {
          const only = state.stations.find((s) => String(s.id) === chosen[0]);
          if (only) { try { openMapDetail(only); } catch (_e) { /* noop */ } }
        }
        state.suppressMapClear = true;
        setTimeout(() => { state.suppressMapClear = false; }, 300);
        try {
          ctx.ui.toast(`${chosen.length} PC(s) seleccionadas`, 'ok');
        } catch (_e) { /* sin toast */ }
      };
      document.addEventListener('pointermove', move, true);
      document.addEventListener('pointerup', up, true);
    };
    document.addEventListener('pointerdown', onMapMarqueeDown, true);
    state.mapMarqueeCleanup = () => document.removeEventListener('pointerdown', onMapMarqueeDown, true);
    if (Array.isArray(state.listeners)) state.listeners.push(state.mapMarqueeCleanup);
  }

  function cleanup() {
    disposed = true;
    stopTick();
    stopPoll();
    if (timers.debounce) clearTimeout(timers.debounce);
    if (timers.search) clearTimeout(timers.search);
    if (timers.selection) clearTimeout(timers.selection);
    timers.debounce = null;
    timers.search = null;
    timers.selection = null;

    if (state.resizeObserver && typeof state.resizeObserver.disconnect === 'function') {
      try { state.resizeObserver.disconnect(); } catch (_) { /* ya desconectado */ }
    }
    if (state.mapResizeObserver && typeof state.mapResizeObserver.disconnect === 'function') {
      try { state.mapResizeObserver.disconnect(); } catch (_) { /* ya desconectado */ }
    }
    state.mapResizeObserver = null;
    state.resizeObserver = null;

    for (const unsubscribe of unsubs) {
      try { unsubscribe(); } catch (_) { /* ya liberado */ }
    }
    unsubs.length = 0;

    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('online', onNetworkChange);
    window.removeEventListener('offline', onNetworkChange);
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener('scroll', onScrollClose, true);
    document.removeEventListener('keydown', onKeydown, true);
    document.removeEventListener('keydown', onSpaceKeyDown, true);
    document.removeEventListener('keyup', onSpaceKeyUp, true);
    document.removeEventListener('pointerdown', onDocPointerDown, true);
    if (els.newStation) els.newStation.removeEventListener('click', onNewStationClick);
    if (els.updateClientTop) els.updateClientTop.removeEventListener('click', onUpdateClientTop);
    if (els.grid) {
      els.grid.removeEventListener('contextmenu', onBoardContextMenu);
      els.grid.removeEventListener('click', onGridClick);
    }
    if (els.board) els.board.removeEventListener('pointerdown', onGridPointerDown, true);
    document.removeEventListener('click', onSuppressClick, true);
    window.removeEventListener('blur', onMarqueeBlur);
    if (els.list) els.list.removeEventListener('contextmenu', onBoardContextMenu);
    if (els.board) els.board.removeEventListener('contextmenu', onBoardBackgroundContextMenu);
    window.removeEventListener('pointermove', onMarqueePointerMove, true);
    window.removeEventListener('pointerup', onMarqueePointerUp, true);
    window.removeEventListener('pointercancel', onMarqueePointerCancel, true);
    if (state.marquee && state.marquee.el) {
      try { state.marquee.el.remove(); } catch (_) { /* ya removido */ }
    }
    state.marquee = null;

    closeMenu();
    closeClientResults();
    closeOverflowMenu();

    for (const overlay of Array.from(state.overlays)) {
      try { overlay.remove(); } catch (_) { /* ya removido */ }
    }
    state.overlays.clear();
    for (const closeFn of Array.from(state.closers)) {
      try { closeFn(); } catch (_) { /* modal ya cerrado */ }
    }
    state.closers.clear();

    state.dialog = null;
    state.menu = null;
    state.selection = null;
    state.overflowMenu = null;
    state.overflowAnchor = null;
    state.overflowOpen = false;
    state.selectedId = null;
    state.detailSig = null;
    state.detailLiveRefs = null;
    state.pickedClient = null;
    state.live.clear();
    state.stations = [];
    state.logs.clear();

    if (els.grid) els.grid.textContent = '';
    if (els.list) els.list.textContent = '';
    if (els.chips) els.chips.textContent = '';
    if (els.picked) { els.picked.textContent = ''; els.picked.hidden = true; }
    if (els.clientResults) { els.clientResults.textContent = ''; els.clientResults.hidden = true; }
    if (els.detail) {
      els.detail.textContent = '';
      els.detail.hidden = true;
    }
    if (els.actions) {
      els.actions.textContent = '';
      els.actions.hidden = true;
    }
  }

  bindDom();
  render();
  startTick();
  subscribeRealtime();
  subscribeSyncResult();
  loadTariffs().then(() => {
    if (!disposed && state.selectedId) renderDetail(true);
  });
  loadConfig().then(() => {
    if (!disposed && state.selectedId) renderDetail(true);
  });
  await load({ force: true });

  return cleanup;
}






