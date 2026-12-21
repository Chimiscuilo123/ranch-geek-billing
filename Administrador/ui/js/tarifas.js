// tarifas.js — pantalla de Tarifas del admin web (CONTRATO §3/§4).
//
// Reglas duras que respeta este módulo:
//   • export const id + export async function mount(root, ctx, params) → cleanup().
//   • Cero innerHTML con datos del servidor: todo texto dinámico va por textContent.
//   • Dinero con ctx.fmt.money (con fallback local si ctx.fmt no está disponible).
//   • Borrados con ctx.ui.confirm, botones deshabilitados mientras hay red en vuelo.
//   • Cada pestaña se degrada sola: si su endpoint falla muestra "No disponible".
//
// Endpoints (verificados contra el backend real):
//   GET|POST /tariffs/groups           PUT|DELETE /tariffs/groups/{id}
//   GET|POST /tariffs/rates            PUT|DELETE /tariffs/rates/{id}
//   GET|POST /tariffs/packs            PUT|DELETE /tariffs/packs/{id}
//   GET|POST /tariffs/bonuses          PUT|DELETE /tariffs/bonuses/{id}
//   GET|POST /tariffs/tiers            PUT|DELETE /tariffs/tiers/{tier}
//   GET /tariffs/station-assignments   POST /tariffs/station-assign
//   POST /tariffs/simulate

import { mountCodigos } from './codigos.js';

export const id = 'tarifas';

const TABS = ['grupos', 'tarifas', 'paquetes', 'bonus', 'niveles', 'simulador', 'botones', 'codigos'];
const QUICK_TIME_PRESETS = [15, 30, 45, 60, 90, 120, 180];
const QUICK_AMOUNT_PRESETS = [1, 2, 5, 10, 20, 50, 100];
const QUICK_TIME_DEFAULTS = [15, 30, 45, 60, 90, 120, 180];
const QUICK_AMOUNT_DEFAULTS = [1, 2, 5, 10, 20, 50, 100];
const QUICK_TIME_KEY = 'quick_time_buttons_json';
const QUICK_AMOUNT_KEY = 'quick_amount_buttons_json';

const DAY_LABELS = ['Todos', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const TIER_FALLBACK = ['bronze', 'silver', 'gold', 'platinum', 'diamond'];

const TABLE_SELECTORS = {
  grupos: '#tar-groups-table',
  tarifas: '#tar-rates-table',
  paquetes: '#tar-packs-table',
  bonus: '#tar-bonuses-table',
  niveles: '#tar-tiers-table',
  assign: '#tar-assign-table',
};

const NOTE_SELECTORS = {
  grupos: '#tar-groups-note',
  tarifas: '#tar-rates-note',
  paquetes: '#tar-packs-note',
  niveles: '#tar-tiers-note',
  assign: '#tar-assign-note',
};

/* ──────────────────────────────────────────────────────── utilidades puras ── */

function toNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toStr(value) {
  if (value === undefined || value === null) return '';
  return String(value);
}

function firstOf(obj, keys, fallback = undefined) {
  if (!obj || typeof obj !== 'object') return fallback;
  for (const key of keys) {
    const value = obj[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return fallback;
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const round4 = (n) => Math.round((Number(n) || 0) * 10000) / 10000;
function clampInt(value, min, max, fallback = 0) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** Lee una clave de /config/ venga como valor directo o como { value }. */
function configValueOf(config, key) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return undefined;
  const raw = config[key];
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && Object.prototype.hasOwnProperty.call(raw, 'value')) {
    return raw.value;
  }
  return raw;
}

/**
 * Misma fórmula del backend:
 * billable = max(0, minutos - tolerancia)
 * bloque > 0 → bloques = ceil(billable / bloque); precioBloque = tarifaHora * bloque / 60; total = bloques * precioBloque
 * bloque = 0 → total = tarifaHora * billable / 60
 */
function billingPreviewTotal(hourlyRate, minutes, tolerance, blockMinutes) {
  const hourly = Math.max(0, toNum(hourlyRate, 0));
  const totalMinutes = Math.max(0, toNum(minutes, 0));
  const toleranceMinutes = Math.max(0, toNum(tolerance, 0));
  const block = Math.max(0, Math.floor(toNum(blockMinutes, 0)));
  const billable = Math.max(0, totalMinutes - toleranceMinutes);
  if (billable <= 0) return 0;
  if (!block) return round2((hourly * billable) / 60);
  const blocks = Math.ceil(billable / block);
  const pricePerBlock = (hourly * block) / 60;
  return round2(blocks * pricePerBlock);
}

const nf0 = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('es-MX', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const num0 = (n) => nf0.format(Math.round(toNum(n)));
const num1 = (n) => nf1.format(toNum(n));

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

function isHexColor(value) {
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(toStr(value).trim());
}

/** Color por defecto tomado de tokens.css: nunca se escribe un literal de color. */
function accentFromTokens() {
  try {
    const value = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    return isHexColor(value) ? value : '';
  } catch (_err) {
    return '';
  }
}

function capitalize(value) {
  const text = toStr(value).trim();
  if (!text) return '';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** ctx.fmt con respaldo local: la pantalla no depende de que app.js exponga todo. */
function makeFmt(ctx) {
  const source = (ctx && ctx.fmt) || {};
  const local = {
    money(n) { return `$${nf2.format(round2(toNum(n)))}`; },
    int(n) { return num0(n); },
    date(value) {
      if (!value) return '—';
      const d = new Date(value);
      if (!Number.isFinite(d.getTime())) return '—';
      const pad = (x) => String(x).padStart(2, '0');
      return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
    },
    time(value) {
      if (!value) return '—';
      const d = new Date(value);
      if (!Number.isFinite(d.getTime())) return '—';
      const pad = (x) => String(x).padStart(2, '0');
      return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    },
    datetime(value) {
      if (!value) return '—';
      return `${local.date(value)} ${local.time(value)}`;
    },
    duration(seconds) {
      const total = Math.max(0, Math.floor(toNum(seconds)));
      const pad = (x) => String(x).padStart(2, '0');
      return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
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
          /* se usa el fallback local */
        }
      }
      return local[key](value);
    };
  }
  return out;
}

/* ─────────────────────────────────────────────────────────── montar pantalla ── */

export async function mount(root, ctx, params = {}) {
  void params;
  void initPointsCard(ctx, root);
  const fmt = makeFmt(ctx);
  const money = (n) => fmt.money(n);
  const int = (n) => fmt.int(n);

  const state = {
    disposed: false,
    seq: 0,
    tab: 'grupos',
    groups: [],
    groupsLoaded: false,
    groupsError: null,
    tiers: [],
    tiersLoaded: false,
    tiersError: null,
    stations: null,
    stationsPromise: null,
    simRates: [],
    filter: { ratesGroup: '', packsGroup: '' },
    selection: { groups: null, rates: null, packs: null, bonus: null, tiers: null },
    quick: { loaded: false, loading: false, time: [], amounts: [] },
    loaded: {},
    billing: {
      loaded: false,
      loading: false,
      tolerance: 0,
      block: 0,
      fallbackRate: 0,
      fallbackEngine: 'hourly',
      fallbackRefs: [{ minutes: 30, price: 15 }, { minutes: 60, price: 20 }],
      fallbackRules: [{ type: 'hasta', minutes: 30, amount: 2 }, { type: 'hasta', minutes: 60, amount: 3.5 }],
      fallbackAfterLast: 'last_rate',
      fallbackMinCharge: 0,
      fallbackRoundMode: 'none',
      fallbackRoundStep: 0.25,
      rate: null,
      rateName: '',
      error: null,
      rulesLoaded: false,
      rulesEngine: 'hourly',
      rules: [],
      cycle: 0,
      minimum: 0,
    },
    dialog: null,
  };

  const refs = {
    refresh: root.querySelector('#tar-refresh'),
    tabs: root.querySelector('#tar-tabs'),
    groupsBody: root.querySelector('#tar-groups-body'),
    rateFilter: root.querySelector('#tar-rate-filter'),
    ratesBody: root.querySelector('#tar-rates-body'),
    packFilter: root.querySelector('#tar-pack-filter'),
    packsBody: root.querySelector('#tar-packs-body'),
    bonusesBody: root.querySelector('#tar-bonuses-body'),
    tiersBody: root.querySelector('#tar-tiers-body'),
    assignStation: root.querySelector('#tar-assign-station'),
    assignGroup: root.querySelector('#tar-assign-group'),
    assignBtn: root.querySelector('#tar-assign-btn'),
    assignBody: root.querySelector('#tar-assign-body'),
    simForm: root.querySelector('#tar-sim-form'),
    quickTimeList: root.querySelector('#tar-quick-time-list'),
    quickAmountList: root.querySelector('#tar-quick-amount-list'),
    quickTimeAdd: root.querySelector('#tar-quick-time-add'),
    quickAmountAdd: root.querySelector('#tar-quick-amount-add'),
    quickReset: root.querySelector('#tar-quick-reset'),
    quickSave: root.querySelector('#tar-quick-save'),
    quickStatus: root.querySelector('#tar-quick-status'),
    simGroup: root.querySelector('#tar-sim-group'),
    simTariff: root.querySelector('#tar-sim-tariff'),
    simDate: root.querySelector('#tar-sim-date'),
    simHour: root.querySelector('#tar-sim-hour'),
    simQuick: root.querySelector('#tar-sim-quick'),
    simMinutes: root.querySelector('#tar-sim-minutes'),
    simMember: root.querySelector('#tar-sim-member'),
    simTierField: root.querySelector('#tar-sim-tier-field'),
    simTier: root.querySelector('#tar-sim-tier'),
    simRun: root.querySelector('#tar-sim-run'),
    simResult: root.querySelector('#tar-sim-result'),
    billingNote: root.querySelector('#tar-billing-note'),
    billingFallback: root.querySelector('#tar-fallback-rate'),
    billingFallbackPerMin: root.querySelector('#tar-fallback-permin'),
    billingFallbackEngine: root.querySelector('#tar-fallback-engine'),
    billingFallbackRefs: root.querySelector('#tar-fallback-refs'),
    billingFallbackRefsBody: root.querySelector('#tar-fallback-refs-body'),
    billingFallbackRefsAdd: root.querySelector('#tar-fallback-refs-add'),
    billingFallbackRules: root.querySelector('#tar-fallback-rules'),
    billingFallbackRulesBody: root.querySelector('#tar-fallback-rules-body'),
    billingFallbackRulesAdd: root.querySelector('#tar-fallback-rules-add'),
    billingFallbackAfterLast: root.querySelector('#tar-fallback-after-last'),
    billingFallbackTestMinutes: root.querySelector('#tar-fallback-test-minutes'),
    billingFallbackTest: root.querySelector('#tar-fallback-test'),
    billingFallbackTestResult: root.querySelector('#tar-fallback-test-result'),
    billingFallbackMin: root.querySelector('#tar-fallback-min'),
    billingFallbackRoundMode: root.querySelector('#tar-fallback-round-mode'),
    billingFallbackRoundStep: root.querySelector('#tar-fallback-round-step'),
    billingFallbackRoundCustom: root.querySelector('#tar-fallback-round-custom'),
    billingFallbackRoundCustomField: root.querySelector('#tar-fallback-round-custom-field'),
    billingTolerance: root.querySelector('#tar-tolerance'),
    billingBlockSelect: root.querySelector('#tar-block-select'),
    billingCustomField: root.querySelector('#tar-block-custom-field'),
    billingCustom: root.querySelector('#tar-block-custom'),
    billingSave: root.querySelector('#tar-billing-save'),
    billingError: root.querySelector('#tar-billing-error'),
    billingPreviewNote: root.querySelector('#tar-billing-preview-note'),
    billingPreviewBody: root.querySelector('#tar-billing-preview-body'),
    billingPreviewFoot: root.querySelector('#tar-billing-preview-foot'),
    rulesSection: root.querySelector('#tar-rules'),
    rulesNote: root.querySelector('#tar-rules-note'),
    rulesEngine: root.querySelector('#tar-engine-select'),
    rulesEditor: root.querySelector('#tar-rules-editor'),
    rulesBody: root.querySelector('#tar-rules-body'),
    rulesAdd: root.querySelector('#tar-rules-add'),
    rulesCycle: root.querySelector('#tar-rules-cycle'),
    rulesMinimum: root.querySelector('#tar-rules-minimum'),
    rulesToleranceNote: root.querySelector('#tar-rules-tolerance-note'),
    rulesTestMinutes: root.querySelector('#tar-rules-test-minutes'),
    rulesTest: root.querySelector('#tar-rules-test'),
    rulesTestResult: root.querySelector('#tar-rules-test-result'),
    rulesError: root.querySelector('#tar-rules-error'),
    rulesSave: root.querySelector('#tar-rules-save'),
    rulesTplEach: root.querySelector('#tar-rules-tpl-each'),
    rulesTplTiers: root.querySelector('#tar-rules-tpl-tiers'),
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
    } catch (_err) { /* sin host de toasts */ }
    // eslint-disable-next-line no-console
    if (kind === 'err') console.warn('[tarifas]', message);
  }

  function isDemo() {
    try {
      return !!(ctx && typeof ctx.isDemo === 'function' && ctx.isDemo());
    } catch (_err) {
      return false;
    }
  }

  function demoNote() {
    return isDemo() ? ' Modo demo: el cambio no se persiste.' : '';
  }

  function setBusy(button, busy, busyLabel = 'Guardando…') {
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

  async function askConfirm({ title, text, ok = 'Eliminar' }) {
    try {
      if (ctx && ctx.ui && typeof ctx.ui.confirm === 'function') {
        return !!(await ctx.ui.confirm({ title, text, ok, cancel: 'Cancelar' }));
      }
    } catch (_err) {
      return false;
    }
    return false;
  }

  async function withBusy(button, fn) {
    if (!button || button.disabled) return undefined;
    setBusy(button, true);
    try {
      return await fn();
    } finally {
      if (button.isConnected) setBusy(button, false);
    }
  }

  function panelOf(key) {
    let found = null;
    panels.forEach((panel) => {
      if (panel.getAttribute('data-panel') === key) found = panel;
    });
    return found;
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
    const table = root.querySelector(selector);
    return table ? table.closest('.tar-tablewrap') : null;
  }

  function setNote(key, text) {
    const selector = NOTE_SELECTORS[key];
    if (!selector) return;
    const node = root.querySelector(selector);
    if (node) node.textContent = toStr(text);
  }

  function clearSectionState(key) {
    const unavail = unavailOf(key);
    if (unavail) unavail.hidden = true;
    const empty = emptyOf(key);
    if (empty) empty.hidden = true;
    const wrap = tableWrapOf(key);
    if (wrap) wrap.hidden = false;
  }

  function showUnavailable(key, err) {
    const wrap = tableWrapOf(key);
    if (wrap) {
      const tbody = wrap.querySelector('tbody');
      clearNode(tbody);
      wrap.hidden = true;
    }
    const empty = emptyOf(key);
    if (empty) empty.hidden = true;
    const unavail = unavailOf(key);
    if (unavail) {
      const detail = unavail.querySelector('.tar-unavail__detail');
      if (detail) detail.textContent = errorText(err);
      unavail.hidden = false;
    }
    setNote(key, '');
    if (key === 'assign') syncAssignAvailability();
  }

  function showEmpty(key) {
    const wrap = tableWrapOf(key);
    if (wrap) wrap.hidden = true;
    const unavail = unavailOf(key);
    if (unavail) unavail.hidden = true;
    const empty = emptyOf(key);
    if (empty) empty.hidden = false;
    if (key === 'assign') syncAssignAvailability();
  }

  function cell(text, className) {
    return el('td', className || '', toStr(text));
  }

  function rowAction(label, action, data, extraClass) {
    const button = el('button', `btn btn--sm ${extraClass || ''}`.trim(), label);
    button.type = 'button';
    button.setAttribute('data-action', action);
    for (const [key, value] of Object.entries(data || {})) {
      if (value !== undefined && value !== null) button.setAttribute(`data-${key}`, String(value));
    }
    return button;
  }

  function actionsCell(buttons) {
    const td = document.createElement('td');
    td.className = 'tar-actions-col';
    const wrap = el('div', 'tar-row-actions');
    for (const button of buttons) wrap.appendChild(button);
    td.appendChild(wrap);
    return td;
  }

  function activeBadge(isActive) {
    const cellNode = document.createElement('td');
    cellNode.appendChild(el('span', `tar-badge ${isActive ? 'tar-badge--ok' : 'tar-badge--off'}`, isActive ? 'Activo' : 'Inactivo'));
    return cellNode;
  }

  function swatch(color) {
    const node = el('span', 'tar-swatch');
    if (isHexColor(color)) node.style.backgroundColor = toStr(color).trim();
    return node;
  }

  /* ── datos compartidos: grupos y niveles ───────────────────────────────── */

  function normalizeGroup(raw) {
    return {
      id: toNum(firstOf(raw, ['id', 'group_id'], 0)),
      name: toStr(firstOf(raw, ['name', 'group_name'])) || 'Sin nombre',
      description: toStr(firstOf(raw, ['description'], '')),
      color: toStr(firstOf(raw, ['color'], '')),
      icon: toStr(firstOf(raw, ['icon'], '')),
      isActive: firstOf(raw, ['is_active', 'active'], true) !== false,
      tariffCount: firstOf(raw, ['tariff_count'], null),
      stationCount: firstOf(raw, ['station_count', 'stations'], null),
    };
  }

  function normalizeTier(raw) {
    const slug = toStr(firstOf(raw, ['tier', 'slug'], '')).toLowerCase();
    return {
      tier: slug,
      label: toStr(firstOf(raw, ['label', 'name'], '')) || capitalize(slug),
      color: toStr(firstOf(raw, ['color'], '')),
      icon: toStr(firstOf(raw, ['icon'], '')),
      minPoints: toNum(firstOf(raw, ['min_points'], 0)),
      discountPercent: toNum(firstOf(raw, ['discount_percent'], 0)),
      multiplier: toNum(firstOf(raw, ['points_multiplier', 'multiplier'], 1)),
      pointsPerAmount: firstOf(raw, ['points_per_amount'], null),
      canRedeem: !!firstOf(raw, ['can_redeem_products'], false),
    };
  }

  async function fetchGroups(force = false) {
    if (state.groupsLoaded && !force) return state.groups;
    try {
      const data = await ctx.api.get('/tariffs/groups');
      state.groups = (Array.isArray(data) ? data : []).map(normalizeGroup);
      state.groupsError = null;
    } catch (err) {
      state.groups = [];
      state.groupsError = err;
    }
    state.groupsLoaded = true;
    return state.groups;
  }

  async function fetchTiers(force = false) {
    if (state.tiersLoaded && !force) return state.tiers;
    try {
      const data = await ctx.api.get('/tariffs/tiers');
      state.tiers = (Array.isArray(data) ? data : []).map(normalizeTier);
      state.tiersError = null;
    } catch (err) {
      state.tiers = [];
      state.tiersError = err;
    }
    state.tiersLoaded = true;
    return state.tiers;
  }

  function groupName(groupId) {
    const id = toNum(groupId, 0);
    const found = state.groups.find((group) => group.id === id);
    return found ? found.name : (id ? `Grupo #${id}` : 'Todos');
  }

  function stationNameById(stationId) {
    const id = toNum(stationId, 0);
    if (!id) return '';
    if (state.stations instanceof Map && state.stations.has(id)) return state.stations.get(id);
    return `PC #${id}`;
  }

  function tierOptions(includeAll) {
    const labels = new Map();
    for (const tier of state.tiers) labels.set(tier.tier, tier.label);
    if (labels.size === 0) {
      for (const slug of TIER_FALLBACK) labels.set(slug, capitalize(slug));
    }
    const options = [];
    if (includeAll) options.push({ value: '', label: 'Todos los niveles' });
    for (const [slug, label] of labels) options.push({ value: slug, label });
    return options;
  }

  function groupOptions(allLabel) {
    const options = [];
    if (allLabel !== undefined) options.push({ value: '', label: allLabel });
    for (const group of state.groups) {
      const prefix = group.icon ? `${group.icon} ` : '';
      options.push({ value: String(group.id), label: `${prefix}${group.name}` });
    }
    return options;
  }

  function setSelectOptions(select, options, selected) {
    if (!select) return;
    clearNode(select);
    if (options.length === 0) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'Sin opciones';
      select.appendChild(option);
      select.disabled = true;
      return;
    }
    select.disabled = false;
    for (const item of options) {
      const option = document.createElement('option');
      option.value = toStr(item.value);
      option.textContent = toStr(item.label);
      if (item.disabled) option.disabled = true;
      select.appendChild(option);
    }
    const wanted = selected === undefined || selected === null ? '' : toStr(selected);
    const has = Array.from(select.options).some((option) => option.value === wanted);
    select.value = has ? wanted : (select.options[0] ? select.options[0].value : '');
  }

  function syncGroupSelectors() {
    const noGroups = state.groups.length === 0;
    if (refs.rateFilter) {
      setSelectOptions(refs.rateFilter, groupOptions('Todos los grupos'), state.filter.ratesGroup);
      if (noGroups) refs.rateFilter.disabled = true;
    }
    if (refs.packFilter) {
      setSelectOptions(refs.packFilter, groupOptions('Todos los grupos'), state.filter.packsGroup);
      if (noGroups) refs.packFilter.disabled = true;
    }
    if (refs.simGroup) {
      const selected = refs.simGroup.value;
      setSelectOptions(refs.simGroup, noGroups ? [] : groupOptions(), selected);
      if (refs.simRun) refs.simRun.disabled = noGroups;
    }
    if (refs.assignGroup) {
      setSelectOptions(refs.assignGroup, groupOptions(), refs.assignGroup.value);
    }
  }

  function syncAssignAvailability() {
    const hasGroups = state.groups.length > 0;
    const hasStations = !!(refs.assignStation && refs.assignStation.options.length > 0 && refs.assignStation.value !== '');
    if (refs.assignBtn) {
      refs.assignBtn.disabled = !(hasGroups && hasStations);
    }
  }

  function normalizeStation(row) {
    return {
      id: toNum(firstOf(row, ['id', 'station_id'], 0)),
      name: toStr(firstOf(row, ['name', 'station_name'])) || `PC ${toNum(firstOf(row, ['id'], 0))}`,
    };
  }

  async function ensureStations(seq) {
    if (state.stations) return state.stations;
    if (state.stationsPromise) return state.stationsPromise;
    state.stationsPromise = (async () => {
      const list = [];
      try {
        if (ctx && ctx.store && typeof ctx.store.get === 'function') {
          const snapshot = ctx.store.get();
          if (snapshot && Array.isArray(snapshot.stations)) list.push(...snapshot.stations);
        }
      } catch (_err) { /* store opcional */ }
      if (list.length === 0) {
        try {
          const data = await ctx.api.get('/stations/');
          if (Array.isArray(data)) list.push(...data);
        } catch (_err) { /* sin estaciones: el formulario queda deshabilitado */ }
      }
      const map = new Map();
      for (const row of list) {
        const station = normalizeStation(row);
        if (station.id) map.set(station.id, station.name);
      }
      return map;
    })();
    try {
      const map = await state.stationsPromise;
      if (!state.disposed && seq === state.seq) state.stations = map;
      return map;
    } finally {
      state.stationsPromise = null;
    }
  }

  /* ── widgets de formulario ─────────────────────────────────────────────── */

  function textInput(options = {}) {
    const input = el('input', 'input tar-input');
    input.type = options.type || 'text';
    input.value = toStr(options.value);
    if (options.placeholder) input.placeholder = options.placeholder;
    if (options.maxlength) input.maxLength = options.maxlength;
    if (options.min !== undefined) input.min = String(options.min);
    if (options.max !== undefined) input.max = String(options.max);
    if (options.step !== undefined) input.step = String(options.step);
    if (options.inputmode) input.inputMode = options.inputmode;
    return input;
  }

  function numberInput(options = {}) {
    return textInput({ ...options, type: 'number', inputmode: options.inputmode || 'decimal' });
  }

  function textareaInput(options = {}) {
    const input = el('textarea', 'input tar-input tar-textarea');
    input.value = toStr(options.value);
    if (options.placeholder) input.placeholder = options.placeholder;
    if (options.maxlength) input.maxLength = options.maxlength;
    return input;
  }

  function selectInput(options, selected) {
    const select = el('select', 'input tar-input');
    clearNode(select);
    for (const item of options || []) {
      const option = document.createElement('option');
      option.value = toStr(item.value);
      option.textContent = toStr(item.label);
      if (item.disabled) option.disabled = true;
      select.appendChild(option);
    }
    if (selected !== undefined && selected !== null) {
      const wanted = toStr(selected);
      if (Array.from(select.options).some((option) => option.value === wanted)) select.value = wanted;
    }
    return select;
  }

  function colorPicker(value) {
    const input = el('input', 'input tar-input tar-input--color');
    input.type = 'color';
    const initial = isHexColor(value) ? toStr(value).trim() : accentFromTokens();
    if (initial) input.value = initial;
    return input;
  }

  function checkbox(labelText, checked) {
    const wrap = el('label', 'tar-check');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = !!checked;
    wrap.append(input, el('span', '', labelText));
    return { wrap, input };
  }

  function field(grid, label, input, hint, wide = false) {
    const wrap = el('label', `field tar-field${wide ? ' tar-field-wide' : ''}`);
    wrap.append(el('span', 'tar-field__label', label), input);
    if (hint) wrap.appendChild(el('span', 'tar-field__hint', hint));
    grid.appendChild(wrap);
    return input;
  }

  function intOrThrow(input, label) {
    const raw = toStr(input && input.value).trim();
    if (!raw) return 0;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) throw new Error(`${label}: valor inválido.`);
    return Math.round(value);
  }

  function floatOrThrow(input, label, fallback = 0) {
    const raw = toStr(input && input.value).trim();
    if (!raw) return fallback;
    const value = Number(raw.replace(',', '.'));
    if (!Number.isFinite(value) || value < 0) throw new Error(`${label}: valor inválido.`);
    return round2(value);
  }

  /* ── diálogo reutilizable (usa .overlay/.dialog de base.css) ────────────── */

  function openFormDialog({ title, subtitle, submitLabel = 'Guardar', build, onSubmit }) {
    if (state.dialog) {
      try { state.dialog.close(false); } catch (_err) { /* ya cerrado */ }
    }

    const overlay = el('div', 'overlay tar-overlay');
    const dialog = el('div', 'dialog tar-dlg');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');

    const head = el('div', 'dialog__head tar-dlg__head');
    const titles = el('div', 'tar-dlg__titles');
    const titleNode = el('div', 'dialog__title', title);
    titles.appendChild(titleNode);
    if (subtitle) titles.appendChild(el('p', 'tar-dlg__subtitle', subtitle));
    const closeBtn = el('button', 'btn btn--ghost tar-dlg__close', '✕');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Cerrar');
    head.append(titles, closeBtn);

    const body = el('div', 'dialog__body tar-dlg__body');
    const errorNode = el('p', 'tar-dlg__error');
    errorNode.setAttribute('role', 'alert');

    const foot = el('div', 'dialog__foot');
    const cancelBtn = el('button', 'btn', 'Cancelar');
    cancelBtn.type = 'button';
    const okBtn = el('button', 'btn btn--primary', submitLabel);
    okBtn.type = 'button';
    foot.append(cancelBtn, okBtn);

    body.appendChild(errorNode);
    dialog.append(head, body, foot);
    overlay.appendChild(dialog);

    let closed = false;
    let busy = false;

    let collect = () => null;
    try {
      const built = build(body, { close: (ok) => close(ok) });
      if (typeof built === 'function') collect = built;
    } catch (err) {
      errorNode.textContent = err && err.message ? err.message : 'No se pudo construir el formulario.';
    }

    function close(ok) {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      if (state.dialog && state.dialog.close === close) state.dialog = null;
      // El valor de retorno no lo usa el flujo: el refresco lo hace onSubmit.
      void ok;
    }

    function onKey(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!busy) close(false);
      }
    }

    async function submit() {
      if (busy) return;
      errorNode.textContent = '';
      let payload;
      try {
        payload = collect();
      } catch (err) {
        errorNode.textContent = err && err.message ? err.message : 'Datos inválidos.';
        return;
      }
      busy = true;
      setBusy(okBtn, true, 'Guardando…');
      cancelBtn.disabled = true;
      try {
        await onSubmit(payload);
        close(true);
      } catch (err) {
        errorNode.textContent = errorText(err);
      } finally {
        if (!closed) {
          busy = false;
          setBusy(okBtn, false);
          cancelBtn.disabled = false;
        }
      }
    }

    okBtn.addEventListener('click', submit);
    cancelBtn.addEventListener('click', () => { if (!busy) close(false); });
    closeBtn.addEventListener('click', () => { if (!busy) close(false); });
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay && !busy) close(false);
    });
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        const tag = event.target && event.target.tagName ? event.target.tagName : '';
        if (tag === 'TEXTAREA' || tag === 'BUTTON') return;
        event.preventDefault();
        submit();
      }
    });
    document.addEventListener('keydown', onKey, true);

    root.appendChild(overlay);
    state.dialog = { close };
    const firstInput = body.querySelector('input:not([type="checkbox"]), select, textarea');
    if (firstInput) {
      try { firstInput.focus(); } catch (_err) { /* focus best-effort */ }
    }
    return { close, overlay };
  }

  /* ── pestaña Grupos ────────────────────────────────────────────────────── */

  const SELECTION_KIND = { grupos: 'groups', tarifas: 'rates', paquetes: 'packs', bonus: 'bonus', niveles: 'tiers' };

  function syncSelectionUI() {
    for (const button of root.querySelectorAll('[data-toolbar]')) {
      const kind = SELECTION_KIND[button.getAttribute('data-toolbar')];
      button.disabled = !kind || state.selection[kind] === null || state.selection[kind] === undefined;
    }
    for (const row of root.querySelectorAll('[data-select-kind]')) {
      const kind = row.getAttribute('data-select-kind');
      const id = row.getAttribute('data-select-id');
      const selected = state.selection[kind];
      row.classList.toggle('is-selected', selected !== null && selected !== undefined && String(selected) === String(id));
    }
  }

  function attachSelection(tr, kind, id, edit) {
    tr.dataset.selectKind = kind;
    tr.dataset.selectId = String(id);
    tr.tabIndex = 0;
    tr.addEventListener('click', (event) => {
      if (event.target instanceof Element && event.target.closest('button')) return;
      state.selection[kind] = id;
      syncSelectionUI();
    });
    tr.addEventListener('dblclick', () => {
      if (typeof edit === 'function') edit();
    });
    tr.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        state.selection[kind] = id;
        syncSelectionUI();
      }
    });
  }

  function renderGroups() {
    const body = refs.groupsBody;
    if (!body) return;
    clearNode(body);

    for (const group of state.groups) {
      const tr = document.createElement('tr');

      const nameCell = document.createElement('td');
      nameCell.className = 'tar-cell-strong';
      nameCell.appendChild(swatch(group.color));
      nameCell.appendChild(document.createTextNode(group.name));

      const iconCell = document.createElement('td');
      iconCell.appendChild(el('span', 'tar-icon', group.icon || '—'));

      tr.append(
        nameCell,
        iconCell,
        cell(group.description || '—', group.description ? '' : 'tar-cell-muted'),
        cell(group.tariffCount === null ? '—' : int(group.tariffCount), 'tar-num'),
        cell(group.stationCount === null ? '—' : int(group.stationCount), 'tar-num'),
        activeBadge(group.isActive),
        actionsCell([
          rowAction('Editar', 'edit-group', { id: group.id }),
          rowAction('Eliminar', 'del-group', { id: group.id }, 'btn--danger'),
        ]),
      );
      attachSelection(tr, 'groups', group.id, () => openGroupDialog(group));
      body.appendChild(tr);
    }

    syncSelectionUI();
    if (state.groups.length === 0) showEmpty('grupos');
    else clearSectionState('grupos');
  }

  async function loadGroupsTab(seq) {
    state.selection.groups = null;
    clearSectionState('grupos');
    setNote('grupos', 'Cargando…');
    await fetchGroups(false);
    if (state.disposed || seq !== state.seq) return;
    if (state.groupsError && state.groups.length === 0) {
      showUnavailable('grupos', state.groupsError);
      syncGroupSelectors();
    } else {
      state.loaded.grupos = true;
      renderGroups();
      syncGroupSelectors();
      if (state.groups.length) setNote('grupos', `${int(state.groups.length)} grupo(s)`);
    }
    await loadAssignments(seq);
  }

  function openGroupDialog(group) {
    const isEdit = !!group;
    const initial = group || { name: '', description: '', color: accentFromTokens(), icon: '', isActive: true };

    openFormDialog({
      title: isEdit ? 'Editar grupo' : 'Nuevo grupo',
      subtitle: isEdit
        ? `Grupo #${initial.id} · ${initial.name}`
        : 'Los grupos agrupan estaciones que comparten tarifa base.',
      submitLabel: isEdit ? 'Guardar cambios' : 'Crear grupo',
      build(body) {
        const grid = el('div', 'tar-form-grid');
        const nameInput = field(grid, 'Nombre', textInput({
          value: initial.name,
          placeholder: 'Ej. Gaming',
          maxlength: 50,
        }));
        const iconInput = field(grid, 'Icono', textInput({
          value: initial.icon,
          placeholder: 'Ej. 🎮',
          maxlength: 10,
        }), 'Se muestra en el mapa de estaciones.');
        const colorInput = field(grid, 'Color', colorPicker(initial.color), 'Color de referencia visual.');
        const descInput = field(grid, 'Descripción', textareaInput({
          value: initial.description,
          placeholder: 'Descripción opcional',
          maxlength: 200,
        }), '', true);
        let activeInput = null;
        if (isEdit) {
          const check = checkbox('Grupo activo', initial.isActive);
          activeInput = check.input;
          const wide = el('div', 'tar-field tar-field-wide');
          wide.appendChild(check.wrap);
          grid.appendChild(wide);
        }
        body.appendChild(grid);

        return () => {
          const name = toStr(nameInput.value).trim();
          if (!name) throw new Error('El nombre del grupo es obligatorio.');
          if (name.length > 50) throw new Error('El nombre no puede superar 50 caracteres.');
          const color = toStr(colorInput.value).trim();
          if (color && !isHexColor(color)) throw new Error('Color inválido.');
          return {
            name,
            description: toStr(descInput.value).trim(),
            color,
            icon: toStr(iconInput.value).trim(),
            is_active: isEdit ? !!activeInput.checked : true,
          };
        };
      },
      async onSubmit(payload) {
        const body = isEdit
          ? { name: payload.name, description: payload.description, color: payload.color, icon: payload.icon, is_active: payload.is_active }
          : { name: payload.name, description: payload.description, color: payload.color, icon: payload.icon };
        if (isEdit) await ctx.api.put(`/tariffs/groups/${initial.id}`, body);
        else await ctx.api.post('/tariffs/groups', body);
        toast((isEdit ? 'Grupo actualizado.' : 'Grupo creado.') + demoNote(), 'ok');
        await reloadCurrent();
      },
    });
  }

  async function deleteGroup(group) {
    const ok = await askConfirm({
      title: `Eliminar grupo “${group.name}”`,
      text: 'Las tarifas y estaciones que apuntaban a este grupo quedarán sin grupo. Esta acción no se puede deshacer.',
      ok: 'Eliminar grupo',
    });
    if (!ok) return;
    try {
      await ctx.api.del(`/tariffs/groups/${group.id}`);
      toast('Grupo eliminado.' + demoNote(), 'ok');
      await reloadCurrent();
    } catch (err) {
      toast(`No se pudo eliminar: ${errorText(err)}`, 'err');
    }
  }

  /* ── asignación de estaciones ──────────────────────────────────────────── */

  async function loadAssignments(seq) {
    clearSectionState('assign');
    setNote('assign', 'Cargando…');
    let rows = [];
    let stationsMap = new Map();
    try {
      const data = await ctx.api.get('/stations/');
      if (state.disposed || seq !== state.seq) return;
      rows = (Array.isArray(data) ? data : []).map((row) => {
        const stationId = toNum(firstOf(row, ['id', 'station_id'], 0));
        const name = toStr(firstOf(row, ['name', 'station_name'])) || `PC ${stationId}`;
        if (stationId) stationsMap.set(stationId, name);
        return {
          stationId,
          name,
          groupId: toNum(firstOf(row, ['group_id'], 0)),
          groupName: toStr(firstOf(row, ['group_name'])),
        };
      }).filter((row) => row.stationId);
      state.stations = stationsMap;
    } catch (_err) {
      try {
        const data = await ctx.api.get('/tariffs/station-assignments');
        if (state.disposed || seq !== state.seq) return;
        rows = (Array.isArray(data) ? data : []).map((row) => {
          const stationId = toNum(firstOf(row, ['station_id', 'id'], 0));
          const name = toStr(firstOf(row, ['station_name', 'name'])) || `PC ${stationId}`;
          if (stationId) stationsMap.set(stationId, name);
          return {
            stationId,
            name,
            groupId: toNum(firstOf(row, ['group_id'], 0)),
            groupName: toStr(firstOf(row, ['group_name'])),
          };
        }).filter((row) => row.stationId);
        state.stations = stationsMap;
      } catch (err) {
        if (state.disposed || seq !== state.seq) return;
        showUnavailable('assign', err);
        setNote('assign', 'No disponible');
        syncAssignAvailability();
        return;
      }
    }

    if (refs.assignStation) {
      const options = Array.from(stationsMap.entries()).map(([id, name]) => ({ value: String(id), label: name }));
      setSelectOptions(refs.assignStation, options, refs.assignStation.value);
    }
    if (refs.assignGroup) {
      setSelectOptions(refs.assignGroup, groupOptions(), refs.assignGroup.value);
    }

    const body = refs.assignBody;
    if (body) {
      clearNode(body);
      for (const row of rows) {
        const groupLabel = row.groupId ? groupName(row.groupId) : (row.groupName || 'Sin grupo');
        const tr = document.createElement('tr');
        tr.append(
          cell(row.name, 'tar-cell-strong'),
          cell(groupLabel),
        );
        body.appendChild(tr);
      }
    }
    if (rows.length === 0) showEmpty('assign');
    else clearSectionState('assign');
    setNote('assign', rows.length ? `${int(rows.length)} estación(es) desde /stations/` : 'Cada PC pertenece a un solo grupo.');
    syncAssignAvailability();
  }

  async function doAssign() {
    const stationId = toNum(refs.assignStation && refs.assignStation.value, 0);
    const groupId = toNum(refs.assignGroup && refs.assignGroup.value, 0);
    if (!stationId || !groupId) {
      toast('Elegí una estación y un grupo.', 'info');
      return;
    }
    await withBusy(refs.assignBtn, async () => {
      try {
        await ctx.api.put(`/stations/${encodeURIComponent(String(stationId))}`, { group_id: groupId });
      } catch (err) {
        try {
          await ctx.api.post('/tariffs/station-assign', { station_id: stationId, group_id: groupId });
        } catch (_fallback) {
          toast(`No se pudo cambiar el grupo: ${errorText(err)}`, 'err');
          return;
        }
      }
      state.stations = null;
      toast('Grupo de la estación actualizado.' + demoNote(), 'ok');
      await loadAssignments(state.seq);
    });
  }

  /* ── pestaña Tarifas ───────────────────────────────────────────────────── */

  const ENGINE_LABELS = { continuous: 'Continua', rules: 'Reglas', hourly: 'Por hora' };
  const ROUND_LABELS = { none: 'Sin redondeo', up: 'Hacia arriba', down: 'Hacia abajo', nearest: 'Más cercano' };
  const AFTER_LAST_LABELS = { repeat: 'Repetir esquema', last_rate: 'Seguir con el último precio', final_rule: 'Regla final', stop: 'No cobrar más' };

  function parseJsonValue(raw) {
    if (raw && typeof raw === 'object') return raw;
    if (typeof raw !== 'string' || !raw.trim()) return null;
    try { return JSON.parse(raw); } catch (_err) { return null; }
  }

  function normalizeEngine(raw) {
    const value = toStr(raw).trim().toLowerCase();
    return ['continuous', 'rules', 'hourly'].includes(value) ? value : 'hourly';
  }

  function normalizeRate(raw) {
    const priceHour = toNum(firstOf(raw, ['price_per_hour', 'rate_per_hour', 'price'], 0));
    const priceMinute = toNum(firstOf(raw, ['price_per_minute'], 0));
    const mode = priceMinute > 0 && Math.abs(priceMinute * 60 - priceHour) > 0.01 ? 'minute' : 'hour';
    const pricing = parseJsonValue(firstOf(raw, ['pricing', 'pricing_json'], null)) || {};
    const refs = Array.isArray(pricing.refs)
      ? pricing.refs.map((item) => ({ minutes: Math.max(0, toNum(item && item.minutes, 0)), price: Math.max(0, toNum(item && item.price, 0)) })).filter((item) => item.minutes > 0)
      : [];
    const rules = Array.isArray(pricing.rules)
      ? pricing.rules.map((item) => ({
        type: toStr(item && item.type).toLowerCase() === 'cada' ? 'cada' : 'hasta',
        minutes: Math.max(0, toNum(item && item.minutes, 0)),
        amount: Math.max(0, toNum(item && item.amount, 0)),
      })).filter((item) => item.minutes > 0)
      : [];
    const scheduleRaw = parseJsonValue(firstOf(raw, ['schedule', 'schedule_json'], null)) || {};
    const tiersRaw = parseJsonValue(firstOf(raw, ['client_tiers', 'client_tiers_json'], null));
    return {
      id: toNum(firstOf(raw, ['id'], 0)),
      groupId: toNum(firstOf(raw, ['group_id'], 0)),
      stationId: toNum(firstOf(raw, ['station_id'], 0)),
      name: toStr(firstOf(raw, ['name', 'title'])) || 'Sin nombre',
      description: toStr(firstOf(raw, ['description'], '')),
      priceHour,
      priceMinute,
      mode,
      engine: normalizeEngine(firstOf(raw, ['engine', 'pricing_engine'], 'hourly')),
      minimumMinutes: toNum(firstOf(raw, ['minimum_minutes'], 0)),
      minimumCharge: toNum(firstOf(raw, ['minimum_charge', 'min_charge'], 0)),
      toleranceMinutes: toNum(firstOf(raw, ['tolerance_minutes'], 0)),
      roundToMinutes: Math.max(1, toNum(firstOf(raw, ['round_to_minutes'], 1))),
      roundMode: ROUND_LABELS[toStr(firstOf(raw, ['round_mode'], 'none'))] ? toStr(firstOf(raw, ['round_mode'], 'none')) : 'none',
      roundStep: toNum(firstOf(raw, ['round_step'], 0.01), 0.01),
      priority: toNum(firstOf(raw, ['priority'], 0)),
      dayOfWeek: firstOf(raw, ['day_of_week'], null),
      startHour: firstOf(raw, ['start_hour'], null),
      endHour: firstOf(raw, ['end_hour'], null),
      clientTier: toStr(firstOf(raw, ['client_tier'], '')),
      isActive: firstOf(raw, ['is_active', 'active'], true) !== false,
      pricing: { refs, rules, afterLast: ['repeat', 'last_rate', 'final_rule', 'stop'].includes(toStr(pricing.after_last)) ? toStr(pricing.after_last) : 'repeat' },
      schedule: {
        periods: Array.isArray(scheduleRaw.periods) ? scheduleRaw.periods.map((period) => ({
          days: Array.isArray(period && period.days) ? period.days.map((day) => toNum(day, 0)).filter((day) => day >= 0 && day <= 6) : [],
          start: toStr(period && period.start) || '00:00',
          end: toStr(period && period.end) || '23:59',
        })) : [],
      },
      clientTiers: Array.isArray(tiersRaw) ? tiersRaw.map((tier) => toStr(tier)).filter(Boolean) : [],
    };
  }

  function formatHourRange(rate) {
    if (rate.startHour === null || rate.endHour === null) return 'Todo el día';
    return `${String(rate.startHour).padStart(2, '0')}:00–${String(rate.endHour).padStart(2, '0')}:00`;
  }

  function formatDay(rate) {
    const day = rate.dayOfWeek;
    if (day === null || day === undefined) return 'Todos';
    const index = toNum(day, 0) + 1;
    return DAY_LABELS[index] || 'Todos';
  }

  function rateAppliesNow(rate) {
    if (!rate || !rate.isActive) return false;
    const now = new Date();
    if (rate.dayOfWeek !== null && rate.dayOfWeek !== undefined) {
      const jsDay = (now.getDay() + 6) % 7;
      if (Number(rate.dayOfWeek) !== jsDay) return false;
    }
    if (rate.startHour === null || rate.startHour === undefined
      || rate.endHour === null || rate.endHour === undefined) return true;
    const hour = now.getHours();
    const start = Number(rate.startHour);
    const end = Number(rate.endHour);
    if (start === end) return true;
    return start < end ? (hour >= start && hour < end) : (hour >= start || hour < end);
  }

  /* ── tolerancia y cobro por fracción ──────────────────────────────────── */

  function standardPreviewRate(rows) {
    const active = rows.filter((rate) => rate.isActive);
    const candidates = active.length ? active : rows;
    return candidates.find((rate) => /est[aá]ndar|standard/i.test(rate.name))
      || candidates.find((rate) => /est[aá]ndar|standard/i.test(groupName(rate.groupId)))
      || candidates[0]
      || null;
  }

  function billingRateHourly(rate) {
    if (!rate) return null;
    if (rate.priceHour > 0) return rate.priceHour;
    if (rate.priceMinute > 0) return rate.priceMinute * 60;
    return 0;
  }

  function syncBillingCustomVisibility() {
    const custom = !!(refs.billingBlockSelect && refs.billingBlockSelect.value === 'custom');
    if (refs.billingCustomField) refs.billingCustomField.hidden = !custom;
  }

  function readBillingBlock() {
    if (!refs.billingBlockSelect) return 0;
    if (refs.billingBlockSelect.value === 'custom') {
      return clampInt(refs.billingCustom ? refs.billingCustom.value : 0, 1, 120, 1);
    }
    return clampInt(refs.billingBlockSelect.value, 0, 120, 0);
  }

  function readBillingTolerance() {
    if (!refs.billingTolerance) return 0;
    const raw = toStr(refs.billingTolerance.value).trim();
    return raw === '' ? 0 : clampInt(raw, 0, 60, 0);
  }

  function parseFallbackRules(raw) {
    let value = raw;
    if (typeof value === 'string' && value.trim()) {
      try { value = JSON.parse(value); } catch (_err) { value = null; }
    }
    if (!Array.isArray(value)) return [];
    return value.map((item) => ({
      type: item && String(item.type).toLowerCase() === 'cada' ? 'cada' : 'hasta',
      minutes: Math.max(0, toNum(item && item.minutes, 0)),
      amount: Math.max(0, toNum(item && item.amount, 0)),
    })).filter((item) => item.minutes > 0);
  }

  function parseFallbackRefs(raw) {
    let value = raw;
    if (typeof value === 'string' && value.trim()) {
      try { value = JSON.parse(value); } catch (_err) { value = null; }
    }
    if (!Array.isArray(value)) return [];
    return value.map((item) => ({
      minutes: Math.max(0, toNum(item && item.minutes, 0)),
      price: Math.max(0, toNum(item && item.price, 0)),
    })).filter((item) => item.minutes > 0);
  }

  function fallbackRefsForPreview() {
    const rows = state.billing.fallbackRefs
      .map((item) => ({ minutes: Math.max(0, toNum(item.minutes, 0)), price: Math.max(0, toNum(item.price, 0)) }))
      .filter((item) => item.minutes > 0)
      .sort((a, b) => a.minutes - b.minutes);
    return rows;
  }

  function continuousFallbackTotal(refs, minutes, tolerance, block) {
    if (!refs.length) return null;
    let billable = Math.max(0, toNum(minutes, 0) - Math.max(0, toNum(tolerance, 0)));
    if (billable <= 0) return 0;
    const step = Math.max(0, Math.floor(toNum(block, 0)));
    if (step > 0) billable = Math.ceil(billable / step) * step;
    if (billable <= refs[0].minutes) {
      return billable <= 0 ? 0 : (refs[0].price * billable) / refs[0].minutes;
    }
    for (let index = 1; index < refs.length; index += 1) {
      const previous = refs[index - 1];
      const current = refs[index];
      if (billable <= current.minutes) {
        const span = current.minutes - previous.minutes;
        if (span <= 0) return current.price;
        return previous.price + ((billable - previous.minutes) * (current.price - previous.price)) / span;
      }
    }
    const last = refs[refs.length - 1];
    if (!last.minutes) return last.price;
    return last.price + ((billable - last.minutes) * (last.price / last.minutes));
  }

  function renderFallbackRefs() {
    if (!refs.billingFallbackRefsBody) return;
    clearNode(refs.billingFallbackRefsBody);
    state.billing.fallbackRefs.forEach((item, index) => {
      const tr = document.createElement('tr');
      const minutes = numberInput({ value: String(item.minutes), min: 1, step: 1 });
      minutes.setAttribute('aria-label', `Minutos de referencia ${index + 1}`);
      minutes.addEventListener('input', () => {
        item.minutes = Math.max(1, toNum(minutes.value, 1));
        paintBillingPreview();
      });
      const price = numberInput({ value: String(item.price), min: 0, step: 0.01 });
      price.setAttribute('aria-label', `Precio de referencia ${index + 1}`);
      price.addEventListener('input', () => {
        item.price = Math.max(0, toNum(price.value, 0));
        paintBillingPreview();
      });
      const perMin = item.minutes > 0 ? round4(item.price / item.minutes) : 0;
      const tdMin = document.createElement('td');
      tdMin.appendChild(minutes);
      const tdPrice = document.createElement('td');
      tdPrice.appendChild(price);
      const tdPer = document.createElement('td');
      tdPer.className = 'tar-num';
      tdPer.textContent = money(perMin);
      const tdDel = document.createElement('td');
      const del = el('button', 'btn btn--ghost btn--sm', 'Quitar');
      del.type = 'button';
      del.addEventListener('click', () => {
        if (state.billing.fallbackRefs.length <= 1) {
          setBillingError('Dejá al menos una referencia.');
          return;
        }
        state.billing.fallbackRefs.splice(index, 1);
        renderFallbackRefs();
        paintBillingPreview();
      });
      tdDel.appendChild(del);
      tr.append(tdMin, tdPrice, tdPer, tdDel);
      refs.billingFallbackRefsBody.appendChild(tr);
    });
  }

  function renderFallbackRules() {
    if (!refs.billingFallbackRulesBody) return;
    clearNode(refs.billingFallbackRulesBody);
    state.billing.fallbackRules.forEach((rule, index) => {
      const tr = document.createElement('tr');
      const type = selectInput([{ value: 'hasta', label: 'HASTA' }, { value: 'cada', label: 'CADA' }], rule.type);
      type.addEventListener('change', () => { rule.type = type.value === 'cada' ? 'cada' : 'hasta'; paintBillingPreview(); });
      const minutes = numberInput({ value: String(rule.minutes), min: 1, step: 1 });
      minutes.setAttribute('aria-label', `Tiempo de la regla ${index + 1}`);
      minutes.addEventListener('input', () => { rule.minutes = Math.max(1, toNum(minutes.value, 1)); paintBillingPreview(); });
      const amount = numberInput({ value: String(rule.amount), min: 0, step: 0.01 });
      amount.setAttribute('aria-label', `Importe de la regla ${index + 1}`);
      amount.addEventListener('input', () => { rule.amount = Math.max(0, toNum(amount.value, 0)); paintBillingPreview(); });
      const tdType = document.createElement('td');
      tdType.appendChild(type);
      const tdMin = document.createElement('td');
      tdMin.appendChild(minutes);
      const tdAmount = document.createElement('td');
      tdAmount.appendChild(amount);
      const tdDel = document.createElement('td');
      const del = el('button', 'btn btn--ghost btn--sm', 'Quitar');
      del.type = 'button';
      del.addEventListener('click', () => {
        if (state.billing.fallbackRules.length <= 1) { setBillingError('Dejá al menos una regla.'); return; }
        state.billing.fallbackRules.splice(index, 1);
        renderFallbackRules();
        paintBillingPreview();
      });
      tdDel.appendChild(del);
      tr.append(tdType, tdMin, tdAmount, tdDel);
      refs.billingFallbackRulesBody.appendChild(tr);
    });
  }

  function rulesFallbackTotal(rules, afterLast, minutes, tolerance, block) {
    if (!rules.length) return null;
    let billable = Math.max(0, toNum(minutes, 0) - Math.max(0, toNum(tolerance, 0)));
    if (billable <= 0) return 0;
    const step = Math.max(0, Math.floor(toNum(block, 0)));
    if (step > 0) billable = Math.ceil(billable / step) * step;
    const each = rules.find((rule) => rule.type === 'cada');
    if (each) return Math.ceil(billable / Math.max(1, each.minutes)) * each.amount;
    const tiers = rules.filter((rule) => rule.type === 'hasta').sort((a, b) => a.minutes - b.minutes);
    if (!tiers.length) return null;
    for (const tier of tiers) if (billable <= tier.minutes) return tier.amount;
    const last = tiers[tiers.length - 1];
    if (afterLast === 'stop') return last.amount;
    if (afterLast === 'last_rate') return last.amount + ((billable - last.minutes) * (last.amount / Math.max(1, last.minutes)));
    const blockMinutes = last.minutes;
    const extra = Math.ceil((billable - blockMinutes) / Math.max(1, blockMinutes));
    return last.amount + extra * last.amount;
  }

  function syncFallbackMode() {
    if (!refs.billingFallbackEngine) return;
    const raw = refs.billingFallbackEngine.value;
    const engine = ['continuous', 'rules'].includes(raw) ? raw : 'hourly';
    state.billing.fallbackEngine = engine;
    if (refs.billingFallbackRefs) refs.billingFallbackRefs.hidden = engine !== 'continuous';
    if (refs.billingFallbackRules) refs.billingFallbackRules.hidden = engine !== 'rules';
    if (refs.billingFallback) {
      const field = refs.billingFallback.closest('.tar-field');
      if (field) field.hidden = engine !== 'hourly';
    }
    paintBillingPreview();
  }

  function applyGlobalCharges(amount, minCharge, roundMode, roundStep) {
    const before = round2(Math.max(0, toNum(amount, 0)));
    const minimum = Math.max(0, toNum(minCharge, 0));
    let after = Math.max(before, minimum);
    const minimumApplied = minimum > before + 0.0001;
    const mode = ['up', 'down', 'nearest'].includes(roundMode) ? roundMode : 'none';
    const step = Math.max(0, toNum(roundStep, 0));
    let rounded = after;
    if (mode !== 'none' && step > 0) {
      if (mode === 'up') rounded = Math.ceil(after / step) * step;
      else if (mode === 'down') rounded = Math.floor(after / step) * step;
      else rounded = Math.round(after / step) * step;
      rounded = round2(rounded);
    }
    return { before, after: round2(after), rounded: round2(rounded), minimumApplied, roundingApplied: Math.abs(rounded - after) > 0.0001 };
  }

  function syncFallbackRoundingUI() {
    const mode = refs.billingFallbackRoundMode ? refs.billingFallbackRoundMode.value : 'none';
    const custom = refs.billingFallbackRoundStep && refs.billingFallbackRoundStep.value === 'custom';
    if (refs.billingFallbackRoundStep) refs.billingFallbackRoundStep.disabled = mode === 'none';
    if (refs.billingFallbackRoundCustomField) refs.billingFallbackRoundCustomField.hidden = !custom || mode === 'none';
    if (refs.billingFallbackRoundCustom) refs.billingFallbackRoundCustom.disabled = mode === 'none';
  }

  function paintBillingPreview() {

    if (!refs.billingPreviewBody) return;
    syncBillingCustomVisibility();
    const tolerance = readBillingTolerance();
    const block = readBillingBlock();
    const mode = state.billing.fallbackEngine;
    const rulesMode = mode === 'rules';
    const continuous = mode === 'continuous';
    const refsList = fallbackRefsForPreview();
    const rulesList = state.billing.fallbackRules.map((rule) => ({ ...rule }));
    const fallback = Math.max(0, toNum(refs.billingFallback ? refs.billingFallback.value : 0, 0));
    const rate = state.billing.rate;
    const hourly = fallback > 0 ? fallback : billingRateHourly(rate);
    const perMinute = hourly === null ? 0 : hourly / 60;
    const blockLabel = block ? `bloque de ${block} min` : 'minuto corrido';
    if (refs.billingFallbackPerMin) {
      refs.billingFallbackPerMin.textContent = rulesMode
        ? 'Cobro global por reglas HASTA/CADA.'
        : continuous
          ? 'Cobro global continuo por referencias.'
          : (fallback > 0 ? `= ${money(fallback / 60)}/min` : '= $0.00/min');
    }
    if (refs.billingPreviewNote) {
      if (rulesMode) {
        refs.billingPreviewNote.textContent = rulesList.length
          ? `Vista previa con reglas globales: ${rulesList.map((rule) => `${rule.type.toUpperCase()} ${rule.minutes} = ${money(rule.amount)}`).join(' · ')} · tolerancia ${tolerance} min · ${blockLabel}`
          : 'Vista previa con reglas globales: agregá al menos una regla.';
      } else if (continuous) {
        refs.billingPreviewNote.textContent = refsList.length
          ? `Vista previa con referencias globales: ${refsList.map((item) => `${item.minutes} min = ${money(item.price)}`).join(' · ')} · tolerancia ${tolerance} min · ${blockLabel}`
          : 'Vista previa con referencias globales: agregá al menos una referencia.';
      } else {
        refs.billingPreviewNote.textContent = hourly !== null
          ? `Ejemplo con la ${fallback > 0 ? 'tarifa global' : 'tarifa del grupo'}: ${money(hourly)} por hora (${money(perMinute)} por minuto) · tolerancia ${tolerance} min · ${blockLabel}`
          : `Ejemplo con la tarifa del grupo: sin tarifa cargada · tolerancia ${tolerance} min · ${blockLabel}`;
      }
    }
    clearNode(refs.billingPreviewBody);
    const minCharge = Math.max(0, toNum(refs.billingFallbackMin ? refs.billingFallbackMin.value : 0, 0));
    const roundMode = refs.billingFallbackRoundMode ? refs.billingFallbackRoundMode.value : 'none';
    const roundStep = refs.billingFallbackRoundStep && refs.billingFallbackRoundStep.value === 'custom'
      ? Math.max(0.01, toNum(refs.billingFallbackRoundCustom ? refs.billingFallbackRoundCustom.value : 0.25, 0.25))
      : Math.max(0.01, toNum(refs.billingFallbackRoundStep ? refs.billingFallbackRoundStep.value : 0.25, 0.25));
    const rows = rulesMode ? [10, 30, 60, 90] : (continuous ? [10, 30, 60, 31] : [10, 30, 60]);
    for (const minutes of rows) {
      const tr = document.createElement('tr');
      const timeTd = cell(minutes === 31 && continuous ? '31 min (ejemplo)' : `${minutes} min`);
      const totalTd = document.createElement('td');
      totalTd.className = 'tar-num';
      let amount = null;
      let detail = '';
      if (rulesMode) {
        amount = rulesFallbackTotal(rulesList, state.billing.fallbackAfterLast, minutes, tolerance, block);
        detail = 'según reglas globales';
      } else if (continuous) {
        amount = continuousFallbackTotal(refsList, minutes, tolerance, block);
        detail = refsList.length ? `referencias ${refsList[0].minutes}/${refsList[0].price}` : 'sin referencias';
      } else if (hourly !== null) {
        amount = billingPreviewTotal(hourly, minutes, tolerance, block);
        detail = block ? 'con fracción' : `${money(perMinute)} × ${Math.max(0, minutes - tolerance)} min`;
      }
      if (amount === null) {
        totalTd.textContent = '—';
      } else {
        const charges = applyGlobalCharges(amount, minCharge, roundMode, roundStep);
        totalTd.appendChild(el('span', 'tar-billing__total', money(charges.rounded)));
        const parts = [`antes ${money(charges.before)}`];
        if (charges.minimumApplied) parts.push(`mínimo ${money(minCharge)} aplicado`);
        if (charges.roundingApplied) parts.push(`redondeo ${money(charges.after)} → ${money(charges.rounded)}`);
        if (detail) parts.push(detail);
        totalTd.appendChild(el('span', 'tar-billing__calc', parts.join(' · ')));
      }
      tr.append(timeTd, totalTd);
      refs.billingPreviewBody.appendChild(tr);
    }
    if (refs.billingPreviewFoot) {
      const parts = rulesMode
        ? ['La vista se calcula con las reglas globales; el servidor usa el mismo esquema al cobrar. Tolerancia y fracción se aplican antes.']
        : continuous
          ? ['La vista se calcula con las referencias globales; el servidor usa el mismo esquema al cobrar. Tolerancia y fracción se aplican antes.']
          : ['El cobro real de cada PC con tarifa se calcula con su tarifa y su motor; esto es el cobro global.'];
      if ((minCharge > 0 || roundMode !== 'none') && parts.length) {
        const roundLabels = { up: 'hacia arriba', down: 'hacia abajo', nearest: 'a la fracción más cercana' };
        parts.push(`Carga mínima ${money(minCharge)} · redondeo ${roundMode === 'none' ? 'sin redondeo' : `${roundLabels[roundMode] || roundMode} ${money(roundStep)}`}.`);
      }
      if (!rulesMode && !continuous && hourly !== null && (tolerance > 0 || block > 0)) {
        const sample = billingPreviewTotal(hourly, 10, tolerance, block);
        parts.push(`Ejemplo: con tolerancia ${tolerance} min y ${block ? `bloque de ${block} min` : 'minuto corrido'}, a los 10 min se cobra ${money(sample)}.`);
      }
      if (continuous && refsList.length) {
        const sample = continuousFallbackTotal(refsList, 31, tolerance, block);
        if (sample !== null) parts.push(`Ejemplo: 31 min = ${money(round2(sample))} con estas referencias.`);
      }
      if (rulesMode && rulesList.length) {
        const sample = rulesFallbackTotal(rulesList, state.billing.fallbackAfterLast, 40, tolerance, block);
        if (sample !== null) parts.push(`Ejemplo: 40 min = ${money(round2(sample))} con estas reglas.`);
      }
      refs.billingPreviewFoot.textContent = parts.join(' ');
    }
    updateRulesToleranceNote();
  }

  function applyBillingValues(tolerance, block) {
    state.billing.tolerance = tolerance;
    state.billing.block = block;
    if (refs.billingTolerance) refs.billingTolerance.value = String(tolerance);
    if (refs.billingBlockSelect) {
      if ([0, 15, 30, 60].includes(block)) {
        refs.billingBlockSelect.value = String(block);
      } else {
        refs.billingBlockSelect.value = 'custom';
        if (refs.billingCustom) refs.billingCustom.value = String(block || 10);
      }
    }
    paintBillingPreview();
  }

  async function loadBillingConfig(force = false) {
    if (state.disposed || state.billing.loading) return;
    if (state.billing.loaded && !force) return;
    state.billing.loading = true;
    if (refs.billingNote) refs.billingNote.textContent = 'Cargando…';
    if (refs.billingError) refs.billingError.textContent = '';
    let config = null;
    let configError = null;
    let rates = [];
    try {
      config = await ctx.api.get('/config/');
    } catch (err) {
      configError = err;
    }
    try {
      const data = await ctx.api.get('/tariffs/rates');
      rates = (Array.isArray(data) ? data : []).map(normalizeRate);
    } catch (_err) {
      rates = [];
    }
    if (state.disposed) return;
    let tolerance = 0;
    let block = 0;
    const toleranceRaw = configValueOf(config, 'tolerance_minutes');
    const blockRaw = configValueOf(config, 'billing_block_minutes');
    if (toleranceRaw !== undefined && toleranceRaw !== null && toStr(toleranceRaw).trim() !== '') {
      tolerance = clampInt(toleranceRaw, 0, 60, 0);
    }
    if (blockRaw !== undefined && blockRaw !== null && toStr(blockRaw).trim() !== '') {
      block = clampInt(blockRaw, 0, 120, 0);
    }
    state.billing.loaded = true;
    state.billing.loading = false;
    state.billing.error = configError || null;
    state.billing.rate = standardPreviewRate(rates);
    state.billing.rateName = state.billing.rate ? state.billing.rate.name : '';
    const fallbackRaw = configValueOf(config, 'fallback_rate_per_hour');
    state.billing.fallbackRate = Math.max(0, toNum(fallbackRaw, 0));
    if (refs.billingFallback) refs.billingFallback.value = String(round2(state.billing.fallbackRate));
    const fallbackEngineRaw = toStr(configValueOf(config, 'fallback_engine')).trim().toLowerCase();
    state.billing.fallbackEngine = ['continuous', 'rules'].includes(fallbackEngineRaw) ? fallbackEngineRaw : 'hourly';
    const parsedRefs = parseFallbackRefs(configValueOf(config, 'fallback_refs_json'));
    if (parsedRefs.length) state.billing.fallbackRefs = parsedRefs;
    const parsedRules = parseFallbackRules(configValueOf(config, 'fallback_rules_json'));
    if (parsedRules.length) state.billing.fallbackRules = parsedRules;
    const afterLastRaw = toStr(configValueOf(config, 'fallback_after_last')).trim();
    state.billing.fallbackAfterLast = ['repeat', 'last_rate', 'final_rule', 'stop'].includes(afterLastRaw) ? afterLastRaw : 'last_rate';
    state.billing.fallbackMinCharge = Math.max(0, toNum(configValueOf(config, 'fallback_min_charge'), 0));
    const roundModeRaw = toStr(configValueOf(config, 'fallback_round_mode')).trim().toLowerCase();
    state.billing.fallbackRoundMode = ['up', 'down', 'nearest'].includes(roundModeRaw) ? roundModeRaw : 'none';
    const roundStepRaw = Math.max(0.01, toNum(configValueOf(config, 'fallback_round_step'), 0.25));
    state.billing.fallbackRoundStep = round2(roundStepRaw);
    if (refs.billingFallbackMin) refs.billingFallbackMin.value = String(round2(state.billing.fallbackMinCharge));
    if (refs.billingFallbackRoundMode) refs.billingFallbackRoundMode.value = state.billing.fallbackRoundMode;
    if (refs.billingFallbackRoundStep) {
      const standard = ['0.01', '0.05', '0.10', '0.25', '0.50', '1.00'];
      if (standard.includes(String(state.billing.fallbackRoundStep))) {
        refs.billingFallbackRoundStep.value = String(state.billing.fallbackRoundStep);
        if (refs.billingFallbackRoundCustom) refs.billingFallbackRoundCustom.value = String(state.billing.fallbackRoundStep);
      } else {
        refs.billingFallbackRoundStep.value = 'custom';
        if (refs.billingFallbackRoundCustom) refs.billingFallbackRoundCustom.value = String(state.billing.fallbackRoundStep);
      }
    }
    if (refs.billingFallbackEngine) refs.billingFallbackEngine.value = state.billing.fallbackEngine;
    if (refs.billingFallbackAfterLast) refs.billingFallbackAfterLast.value = state.billing.fallbackAfterLast;
    renderFallbackRefs();
    renderFallbackRules();
    syncFallbackRoundingUI();
    applyBillingValues(tolerance, block);
    syncFallbackMode();

    // El motor se elige por tarifa; esta tarjeta es solo el respaldo por hora.
    state.billing.rulesEngine = 'hourly';
    state.billing.rules = parseRulesConfig(configValueOf(config, 'billing_rules_json'));
    state.billing.cycle = clampInt(configValueOf(config, 'billing_cycle_minutes'), 0, 1440, 0);
    state.billing.minimum = round2(Math.max(0, toNum(configValueOf(config, 'billing_minimum_charge'), 0)));
    if (refs.rulesEngine) refs.rulesEngine.value = state.billing.rulesEngine;
    if (refs.rulesCycle) refs.rulesCycle.value = String(state.billing.cycle);
    if (refs.rulesMinimum) refs.rulesMinimum.value = String(state.billing.minimum);
    syncRulesEditor();
    renderRulesTable();

    if (refs.billingNote) {
      if (configError) {
        refs.billingNote.textContent = 'No se pudo leer la configuración; se muestran valores en 0.';
      } else if (toleranceRaw === undefined || blockRaw === undefined) {
        refs.billingNote.textContent = 'Sin valores configurados todavía: 0 min de tolerancia y cobro por minuto.';
      } else {
        refs.billingNote.textContent = 'Configuración cargada.';
      }
    }
    if (configError && refs.billingError) refs.billingError.textContent = errorText(configError);
  }

  function setBillingError(message) {
    if (refs.billingError) refs.billingError.textContent = toStr(message);
  }

  async function testFallbackRules() {
    if (!refs.billingFallbackTest || refs.billingFallbackTest.disabled) return;
    const minutes = Math.max(0, Math.round(toNum(refs.billingFallbackTestMinutes ? refs.billingFallbackTestMinutes.value : 0, 0)));
    const rules = state.billing.fallbackRules.map((rule) => ({
      type: rule.type === 'cada' ? 'cada' : 'hasta',
      minutes: Math.round(toNum(rule.minutes, 0)),
      amount: round2(toNum(rule.amount, 0)),
    }));
    setBusy(refs.billingFallbackTest, true, 'Probando…');
    if (refs.billingFallbackTestResult) refs.billingFallbackTestResult.textContent = 'Consultando al servidor…';
    try {
      const response = await ctx.api.post('/tariffs/simulate', {
        minutes,
        engine: 'rules',
        pricing: { rules, after_last: state.billing.fallbackAfterLast || 'last_rate' },
        min_charge: Math.max(0, toNum(refs.billingFallbackMin ? refs.billingFallbackMin.value : 0, 0)),
        tolerance_minutes: readBillingTolerance(),
        round_mode: refs.billingFallbackRoundMode ? refs.billingFallbackRoundMode.value : 'none',
        round_step: refs.billingFallbackRoundStep && refs.billingFallbackRoundStep.value === 'custom'
          ? Math.max(0.01, toNum(refs.billingFallbackRoundCustom ? refs.billingFallbackRoundCustom.value : 0.25, 0.25))
          : Math.max(0, toNum(refs.billingFallbackRoundStep ? refs.billingFallbackRoundStep.value : 0, 0)),
        at: new Date().toISOString(),
      });
      const total = response && (response.total !== undefined ? response.total : response.amount);
      if (refs.billingFallbackTestResult) {
        const parts = [];
        if (total !== undefined) parts.push(`Costo: ${money(total)}`);
        if (response && response.rule_used) parts.push(`Tramo: ${response.rule_used}`);
        if (response && response.engine) parts.push(`Motor: ${response.engine}`);
        refs.billingFallbackTestResult.textContent = parts.length ? parts.join(' · ') : 'El servidor no devolvió un resultado reconocible.';
      }
    } catch (err) {
      if (refs.billingFallbackTestResult) refs.billingFallbackTestResult.textContent = `Simulador no disponible: ${errorText(err)}`;
    } finally {
      if (refs.billingFallbackTest && refs.billingFallbackTest.isConnected) setBusy(refs.billingFallbackTest, false);
    }
  }

  async function saveBillingConfig() {

    if (!refs.billingSave || refs.billingSave.disabled) return;
    const toleranceRaw = refs.billingTolerance ? toStr(refs.billingTolerance.value).trim() : '';
    const toleranceNumber = toleranceRaw === '' ? 0 : Number(toleranceRaw);
    if (toleranceRaw !== '' && (!Number.isInteger(toleranceNumber) || toleranceNumber < 0 || toleranceNumber > 60)) {
      setBillingError('La tolerancia debe ser un número entero entre 0 y 60 minutos.');
      if (refs.billingTolerance) refs.billingTolerance.focus();
      return;
    }
    let block = 0;
    if (refs.billingBlockSelect && refs.billingBlockSelect.value === 'custom') {
      const customRaw = refs.billingCustom ? toStr(refs.billingCustom.value).trim() : '';
      const custom = Number(customRaw);
      if (customRaw === '' || !Number.isInteger(custom) || custom < 1 || custom > 120) {
        setBillingError('El bloque personalizado debe ser un entero entre 1 y 120 minutos.');
        if (refs.billingCustom) refs.billingCustom.focus();
        return;
      }
      block = custom;
    } else {
      block = refs.billingBlockSelect ? clampInt(refs.billingBlockSelect.value, 0, 60, 0) : 0;
    }
    const fallbackRaw = refs.billingFallback ? toStr(refs.billingFallback.value).trim() : '0';
    const fallbackNumber = fallbackRaw === '' ? 0 : Number(fallbackRaw.replace(',', '.'));
    if (!Number.isFinite(fallbackNumber) || fallbackNumber < 0) {
      setBillingError('La tarifa global debe ser un número mayor o igual a 0.');
      if (refs.billingFallback) refs.billingFallback.focus();
      return;
    }
    const rawEngine = refs.billingFallbackEngine ? refs.billingFallbackEngine.value : 'hourly';
    const fallbackEngine = ['continuous', 'rules'].includes(rawEngine) ? rawEngine : 'hourly';
    let fallbackRefs = [];
    let fallbackRules = [];
    if (fallbackEngine === 'continuous') {
      fallbackRefs = state.billing.fallbackRefs
        .map((item) => ({ minutes: Math.round(toNum(item.minutes, 0)), price: round2(toNum(item.price, 0)) }))
        .filter((item) => item.minutes > 0);
      if (!fallbackRefs.length) {
        setBillingError('Agregá al menos una referencia para el motor continuo.');
        return;
      }
      for (let index = 0; index < fallbackRefs.length; index += 1) {
        if (fallbackRefs[index].minutes <= 0 || fallbackRefs[index].price < 0) {
          setBillingError('Las referencias necesitan minutos mayores a 0 y precio mayor o igual a 0.');
          return;
        }
        if (index > 0 && fallbackRefs[index].minutes === fallbackRefs[index - 1].minutes) {
          setBillingError('No puede haber dos referencias con los mismos minutos.');
          return;
        }
        if (index > 0 && fallbackRefs[index].minutes < fallbackRefs[index - 1].minutes) {
          setBillingError('Las referencias deben estar en orden ascendente por minutos.');
          return;
        }
      }
    }
    if (fallbackEngine === 'rules') {
      fallbackRules = state.billing.fallbackRules.map((rule) => ({
        type: rule.type === 'cada' ? 'cada' : 'hasta',
        minutes: Math.round(toNum(rule.minutes, 0)),
        amount: round2(toNum(rule.amount, 0)),
      })).filter((rule) => rule.minutes > 0);
      if (!fallbackRules.length) {
        setBillingError('Agregá al menos una regla para el cobro global por reglas.');
        return;
      }
      let previousHasta = 0;
      let cadaCount = 0;
      for (const rule of fallbackRules) {
        if (!Number.isInteger(rule.minutes) || rule.minutes <= 0 || rule.amount < 0) {
          setBillingError('Cada regla necesita minutos mayores a 0 e importe mayor o igual a 0.');
          return;
        }
        if (rule.type === 'cada') cadaCount += 1;
        else {
          if (rule.minutes <= previousHasta) {
            setBillingError('Las reglas HASTA deben estar en orden ascendente y sin minutos repetidos.');
            return;
          }
          previousHasta = rule.minutes;
        }
      }
      if (cadaCount > 1) {
        setBillingError('Solo puede haber una regla CADA o ninguna.');
        return;
      }
    }
    const minChargeRaw = refs.billingFallbackMin ? toStr(refs.billingFallbackMin.value).trim() : '0';
    const minCharge = minChargeRaw === '' ? 0 : Number(minChargeRaw.replace(',', '.'));
    if (!Number.isFinite(minCharge) || minCharge < 0) {
      setBillingError('La carga mínima debe ser un número mayor o igual a 0.');
      if (refs.billingFallbackMin) refs.billingFallbackMin.focus();
      return;
    }
    const roundMode = refs.billingFallbackRoundMode ? refs.billingFallbackRoundMode.value : 'none';
    const roundStepRaw = refs.billingFallbackRoundStep && refs.billingFallbackRoundStep.value === 'custom'
      ? toStr(refs.billingFallbackRoundCustom ? refs.billingFallbackRoundCustom.value : '')
      : toStr(refs.billingFallbackRoundStep ? refs.billingFallbackRoundStep.value : '0.25');
    const roundStep = roundMode === 'none' ? 0 : Number(roundStepRaw.replace(',', '.'));
    if (roundMode !== 'none' && (!Number.isFinite(roundStep) || roundStep <= 0)) {
      setBillingError('El incremento de redondeo debe ser mayor a 0.');
      return;
    }
    setBillingError('');
    setBusy(refs.billingSave, true, 'Guardando…');
    const engine = 'hourly';
    const items = {
      billing_engine: engine,
      fallback_engine: fallbackEngine,
      fallback_refs_json: JSON.stringify(fallbackRefs),
      fallback_rules_json: JSON.stringify(fallbackRules),
      fallback_after_last: state.billing.fallbackAfterLast || 'last_rate',
      fallback_rate_per_hour: String(round2(fallbackNumber)),
      fallback_min_charge: String(round2(minCharge)),
      fallback_round_mode: ['up', 'down', 'nearest'].includes(roundMode) ? roundMode : 'none',
      fallback_round_step: String(round2(roundMode === 'none' ? 0 : roundStep)),
      tolerance_minutes: String(toleranceRaw === '' ? 0 : toleranceNumber),
      billing_block_minutes: String(block),
    };
    let savedLocally = false;
    try {
      try {
        await ctx.api.post('/config/bulk', { items });
      } catch (err) {
        if (isDemo()) savedLocally = true;
        else throw err;
      }
      state.billing.tolerance = Number(items.tolerance_minutes);
      state.billing.block = block;
      state.billing.fallbackRate = round2(fallbackNumber);
      state.billing.fallbackEngine = fallbackEngine;
      state.billing.fallbackRefs = fallbackRefs;
      state.billing.fallbackRules = fallbackRules;
      state.billing.fallbackMinCharge = round2(minCharge);
      state.billing.fallbackRoundMode = items.fallback_round_mode;
      state.billing.fallbackRoundStep = round2(roundMode === 'none' ? 0 : roundStep);
      state.billing.rulesEngine = engine;
      state.billing.error = null;
      applyBillingValues(state.billing.tolerance, state.billing.block);
      syncFallbackMode();
      syncRulesEditor();
      if (refs.billingNote) {
        refs.billingNote.textContent = fallbackEngine === 'continuous'
          ? `Guardado: cobro global continuo (${fallbackRefs.length} referencia${fallbackRefs.length === 1 ? '' : 's'}) · tolerancia ${items.tolerance_minutes} min · ${block ? `bloque de ${block} min` : 'minuto corrido'}.`
          : fallbackEngine === 'rules'
            ? `Guardado: cobro global por reglas (${fallbackRules.length}) · tolerancia ${items.tolerance_minutes} min · ${block ? `bloque de ${block} min` : 'minuto corrido'}.`
            : `Guardado: tarifa global ${money(fallbackNumber)}/h · tolerancia ${items.tolerance_minutes} min · ${block ? `bloque de ${block} min` : 'minuto corrido'}.`;
      }
      toast(savedLocally
        ? 'Cobro guardado localmente (demo).'
        : 'Motor de cobro, tolerancia y fracción guardados.', 'ok');
    } catch (err) {
      const message = errorText(err);
      setBillingError(message);
      toast(`No se pudo guardar: ${message}`, 'err');
    } finally {
      if (refs.billingSave && refs.billingSave.isConnected) setBusy(refs.billingSave, false);
    }
  }

  /* ── motor de cobro por reglas ────────────────────────────────────────── */

  function sanitizeRules(list) {
    if (!Array.isArray(list)) return [];
    return list
      .map((item) => ({
        type: item && String(item.type).toLowerCase() === 'cada' ? 'cada' : 'hasta',
        minutes: Math.max(0, parseInt(item && item.minutes, 10) || 0),
        amount: round2(Math.max(0, toNum(item && item.amount, 0))),
      }))
      .filter((rule) => rule.minutes > 0);
  }

  function parseRulesConfig(raw) {
    if (Array.isArray(raw)) return sanitizeRules(raw);
    if (typeof raw === 'string' && raw.trim()) {
      try {
        return sanitizeRules(JSON.parse(raw));
      } catch (_err) {
        return [];
      }
    }
    return [];
  }

  function updateRulesToleranceNote() {
    if (!refs.rulesToleranceNote) return;
    const tolerance = readBillingTolerance();
    refs.rulesToleranceNote.textContent = `Tolerancia: ${tolerance} min (se usa la de arriba).`;
  }

  function syncRulesEditor() {
    // El motor por reglas se configura dentro de cada tarifa.
    state.billing.rulesEngine = 'hourly';
    if (refs.rulesEditor) refs.rulesEditor.hidden = true;
    if (refs.rulesSection) refs.rulesSection.hidden = true;
    updateRulesToleranceNote();
  }

  function setRulesError(message) {
    if (refs.rulesError) refs.rulesError.textContent = toStr(message);
  }

  function renderRulesTable() {
    if (!refs.rulesBody) return;
    clearNode(refs.rulesBody);
    if (state.billing.rules.length === 0) {
      const tr = document.createElement('tr');
      const td = el('td', 'tar-rules__empty', 'Sin reglas. Agregá una o usá una plantilla rápida.');
      td.colSpan = 4;
      tr.appendChild(td);
      refs.rulesBody.appendChild(tr);
      return;
    }
    state.billing.rules.forEach((rule, index) => {
      const tr = document.createElement('tr');

      const typeSelect = el('select', 'input tar-input tar-rules__type');
      for (const [value, label] of [['cada', 'Cada'], ['hasta', 'Hasta']]) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        typeSelect.appendChild(option);
      }
      typeSelect.value = rule.type;
      typeSelect.addEventListener('change', () => {
        rule.type = typeSelect.value === 'cada' ? 'cada' : 'hasta';
        if (state.billing.rules.filter((item) => item.type === 'cada').length > 1) {
          setRulesError('Solo puede haber una regla de tipo «Cada».');
        } else {
          setRulesError('');
        }
      });

      const minutesInput = el('input', 'input tar-input tar-rules__input');
      minutesInput.type = 'number';
      minutesInput.min = '1';
      minutesInput.step = '1';
      minutesInput.value = String(rule.minutes);
      minutesInput.setAttribute('aria-label', `Minutos de la regla ${index + 1}`);
      minutesInput.addEventListener('input', () => {
        rule.minutes = Math.max(0, parseInt(minutesInput.value, 10) || 0);
      });

      const amountInput = el('input', 'input tar-input tar-rules__input');
      amountInput.type = 'number';
      amountInput.min = '0';
      amountInput.step = '0.01';
      amountInput.value = String(rule.amount);
      amountInput.setAttribute('aria-label', `Importe de la regla ${index + 1}`);
      amountInput.addEventListener('input', () => {
        rule.amount = Math.max(0, toNum(amountInput.value, 0));
      });

      const remove = el('button', 'btn btn--ghost btn--sm tar-rules__del', '🗑');
      remove.type = 'button';
      remove.title = 'Eliminar regla';
      remove.setAttribute('aria-label', `Eliminar regla ${index + 1}`);
      remove.addEventListener('click', () => {
        state.billing.rules.splice(index, 1);
        setRulesError('');
        renderRulesTable();
      });

      const typeTd = document.createElement('td');
      typeTd.appendChild(typeSelect);
      const minTd = document.createElement('td');
      minTd.className = 'tar-num';
      minTd.appendChild(minutesInput);
      const amountTd = document.createElement('td');
      amountTd.className = 'tar-num';
      amountTd.appendChild(amountInput);
      const actionTd = document.createElement('td');
      actionTd.className = 'tar-actions-col';
      actionTd.appendChild(remove);
      tr.append(typeTd, minTd, amountTd, actionTd);
      refs.rulesBody.appendChild(tr);
    });
  }

  function addRule() {
    const hasEach = state.billing.rules.some((rule) => rule.type === 'cada');
    state.billing.rules.push({ type: hasEach ? 'hasta' : 'cada', minutes: 30, amount: 1 });
    setRulesError('');
    renderRulesTable();
  }

  function applyTemplate(kind) {
    if (kind === 'each') {
      state.billing.rules = [{ type: 'cada', minutes: 30, amount: 1 }];
      if (refs.rulesCycle) refs.rulesCycle.value = '0';
      if (refs.rulesMinimum) refs.rulesMinimum.value = '0';
    } else {
      state.billing.rules = [
        { type: 'hasta', minutes: 30, amount: 1.5 },
        { type: 'hasta', minutes: 60, amount: 2.5 },
      ];
      if (refs.rulesCycle) refs.rulesCycle.value = '60';
      if (refs.rulesMinimum) refs.rulesMinimum.value = '0';
    }
    if (refs.rulesEngine) refs.rulesEngine.value = 'rules';
    syncRulesEditor();
    setRulesError('');
    renderRulesTable();
  }

  function localRulesCost(minutes) {
    const tolerance = readBillingTolerance();
    const billable = Math.max(0, toNum(minutes, 0) - tolerance);
    const cycle = Math.max(0, parseInt(refs.rulesCycle ? refs.rulesCycle.value : 0, 10) || 0);
    const minimum = Math.max(0, toNum(refs.rulesMinimum ? refs.rulesMinimum.value : 0, 0));
    if (billable <= 0) {
      return { total: 0, detail: `Dentro de la tolerancia (${tolerance} min).`, local: true };
    }
    const each = state.billing.rules.find((rule) => rule.type === 'cada');
    const tiers = state.billing.rules
      .filter((rule) => rule.type === 'hasta')
      .sort((a, b) => a.minutes - b.minutes);
    let total = 0;
    const parts = [];

    if (each && each.minutes > 0) {
      const blocks = Math.ceil(billable / each.minutes);
      total = blocks * each.amount;
      parts.push(`${blocks} bloque${blocks === 1 ? '' : 's'} × ${money(each.amount)}`);
    } else if (tiers.length > 0) {
      const amountFor = (value) => {
        const found = tiers.find((tier) => value <= tier.minutes);
        return found ? found.amount : tiers[tiers.length - 1].amount;
      };
      if (cycle > 0) {
        const cycles = Math.floor(billable / cycle);
        const residual = billable % cycle;
        if (cycles > 0) {
          total += cycles * amountFor(cycle);
          parts.push(`${cycles} ciclo${cycles === 1 ? '' : 's'} × ${money(amountFor(cycle))}`);
        }
        if (residual > 0) {
          const amount = amountFor(residual);
          total += amount;
          parts.push(`tramo ${residual} min (${money(amount)})`);
        }
      } else {
        const amount = amountFor(billable);
        total = amount;
        parts.push(`tramo ${billable} min (${money(amount)})`);
      }
    } else {
      return { total: 0, detail: 'Sin reglas cargadas.', local: true };
    }

    if (minimum > 0 && total > 0 && total < minimum) {
      parts.push(`mínimo ${money(minimum)}`);
      total = minimum;
    }
    return { total: round2(total), detail: parts.join(' + '), local: true };
  }

  function paintRulesResult(total, detail, local) {
    if (!refs.rulesTestResult) return;
    clearNode(refs.rulesTestResult);
    refs.rulesTestResult.appendChild(el('strong', '', `Costo: ${money(total)}`));
    const extra = el('span', '', ` ${detail}${local ? ' · calculado localmente' : ''}`);
    refs.rulesTestResult.appendChild(extra);
  }

  async function testRulesCost() {
    if (!refs.rulesTest || refs.rulesTest.disabled) return;
    const minutes = parseInt(refs.rulesTestMinutes ? refs.rulesTestMinutes.value : '0', 10);
    if (!Number.isInteger(minutes) || minutes < 0) {
      setRulesError('Ingresá los minutos a probar como entero mayor o igual a 0.');
      if (refs.rulesTestMinutes) refs.rulesTestMinutes.focus();
      return;
    }
    setRulesError('');
    setBusy(refs.rulesTest, true, 'Probando…');
    let result = null;
    try {
      const payload = {
        minutes,
        billing_engine: 'rules',
        rules: state.billing.rules.map((rule) => ({ ...rule })),
        cycle_minutes: Math.max(0, parseInt(refs.rulesCycle ? refs.rulesCycle.value : 0, 10) || 0),
        minimum_charge: Math.max(0, toNum(refs.rulesMinimum ? refs.rulesMinimum.value : 0, 0)),
        tolerance_minutes: readBillingTolerance(),
      };
      const response = await ctx.api.post('/tariffs/simulate', payload);
      if (response && typeof response === 'object') {
        const total = Number(response.total !== undefined ? response.total : response.cost);
        const marker = response.billing_engine || response.engine || response.rules_breakdown
          || response.breakdown_detail || response.rule_detail;
        if (Number.isFinite(total) && marker) {
          result = {
            total: round2(total),
            detail: toStr(firstOf(response, ['detail', 'explanation', 'breakdown_detail'], 'Calculado por el servidor.')),
            local: false,
          };
        }
      }
    } catch (_err) {
      result = null;
    }
    const finalResult = result || localRulesCost(minutes);
    paintRulesResult(finalResult.total, finalResult.detail, finalResult.local !== false);
    if (refs.rulesTest && refs.rulesTest.isConnected) setBusy(refs.rulesTest, false);
  }

  function readRulesForm() {
    const engine = refs.rulesEngine && refs.rulesEngine.value === 'rules' ? 'rules' : 'hourly';
    const cycleRaw = refs.rulesCycle ? toStr(refs.rulesCycle.value).trim() : '0';
    const cycle = cycleRaw === '' ? 0 : Number(cycleRaw);
    if (!Number.isInteger(cycle) || cycle < 0 || cycle > 1440) {
      return { error: 'El ciclo repetible debe ser un entero entre 0 y 1440 minutos.' };
    }
    const minimumRaw = refs.rulesMinimum ? toStr(refs.rulesMinimum.value).trim() : '0';
    const minimum = minimumRaw === '' ? 0 : Number(minimumRaw);
    if (!Number.isFinite(minimum) || minimum < 0) {
      return { error: 'El cobro mínimo debe ser un número mayor o igual a 0.' };
    }
    const rules = state.billing.rules.map((rule) => ({
      type: rule.type === 'cada' ? 'cada' : 'hasta',
      minutes: Number(rule.minutes),
      amount: round2(Number(rule.amount)),
    }));
    for (const rule of rules) {
      if (!Number.isInteger(rule.minutes) || rule.minutes <= 0) {
        return { error: 'Cada regla necesita minutos enteros mayores a 0.' };
      }
      if (!Number.isFinite(rule.amount) || rule.amount < 0) {
        return { error: 'Cada regla necesita un importe mayor o igual a 0.' };
      }
    }
    if (rules.filter((rule) => rule.type === 'cada').length > 1) {
      return { error: 'Solo puede haber una regla de tipo «Cada».' };
    }
    const hastaMinutes = rules.filter((rule) => rule.type === 'hasta').map((rule) => rule.minutes);
    for (let index = 1; index < hastaMinutes.length; index += 1) {
      if (hastaMinutes[index] < hastaMinutes[index - 1]) {
        return { error: 'Las reglas «Hasta» deben estar ordenadas por minutos.' };
      }
    }
    if (engine === 'rules' && rules.length === 0) {
      return { error: 'Agregá al menos una regla o usá una plantilla para el motor por reglas.' };
    }
    return { engine, cycle, minimum, rules };
  }

  async function saveRules() {
    if (!refs.rulesSave || refs.rulesSave.disabled) return;
    const form = readRulesForm();
    if (form.error) {
      setRulesError(form.error);
      return;
    }
    setRulesError('');
    setBusy(refs.rulesSave, true, 'Guardando…');
    const items = {
      billing_engine: form.engine,
      billing_rules_json: JSON.stringify(form.rules),
      billing_cycle_minutes: String(form.cycle),
      billing_minimum_charge: String(round2(form.minimum)),
    };
    let savedLocally = false;
    try {
      try {
        await ctx.api.post('/config/bulk', { items });
      } catch (err) {
        if (isDemo()) savedLocally = true;
        else throw err;
      }
      state.billing.rulesEngine = form.engine;
      state.billing.rules = form.rules;
      state.billing.cycle = form.cycle;
      state.billing.minimum = round2(form.minimum);
      if (refs.rulesNote) {
        refs.rulesNote.textContent = form.engine === 'rules'
          ? `Reglas guardadas (${form.rules.length}).`
          : 'Motor por hora guardado.';
      }
      toast(savedLocally
        ? 'Reglas guardadas localmente (demo).'
        : 'Motor de cobro por reglas guardado.', 'ok');
    } catch (err) {
      const message = errorText(err);
      setRulesError(message);
      toast(`No se pudo guardar: ${message}`, 'err');
    } finally {
      if (refs.rulesSave && refs.rulesSave.isConnected) setBusy(refs.rulesSave, false);
    }
  }

  async function loadRatesTab(seq) {
    state.selection.rates = null;
    clearSectionState('tarifas');
    setNote('tarifas', 'Cargando…');
    if (!state.billing.loaded) loadBillingConfig(false);
    await fetchGroups(false);
    if (state.disposed || seq !== state.seq) return;
    await fetchTiers(false);
    if (state.disposed || seq !== state.seq) return;
    await ensureStations(seq);
    if (state.disposed || seq !== state.seq) return;
    syncGroupSelectors();
    try {
      const groupFilter = refs.rateFilter ? refs.rateFilter.value : '';
      const data = await ctx.api.get('/tariffs/rates', groupFilter ? { group_id: groupFilter } : undefined);
      if (state.disposed || seq !== state.seq) return;
      const rows = (Array.isArray(data) ? data : []).map(normalizeRate);
      const body = refs.ratesBody;
      clearNode(body);
      for (const rate of rows) {
        const tr = document.createElement('tr');
        tr.append(
          cell(rate.name, 'tar-cell-strong'),
          cell(groupName(rate.groupId)),
          cell(ENGINE_LABELS[rate.engine] || ENGINE_LABELS.hourly),
          (() => {
            const wrap = document.createElement('div');
            wrap.className = 'tar-rate-schedule';
            wrap.appendChild(el('span', 'tar-mono', `${formatDay(rate)} · ${formatHourRange(rate)}`));
            if (rateAppliesNow(rate)) {
              const badge = document.createElement('span');
              badge.className = 'badge badge--ok';
              badge.textContent = 'Vigente ahora';
              wrap.appendChild(badge);
            }
            return wrap;
          })(),
          (() => {
            const wrap = document.createElement('div');
            wrap.className = 'tar-rate-status';
            wrap.appendChild(activeBadge(rate.isActive));
            if (rate.stationId) {
              const special = document.createElement('span');
              special.className = 'badge badge--warn';
              special.textContent = 'Especial de PC';
              wrap.appendChild(special);
            }
            return wrap;
          })(),
          cell(rate.stationId ? `PC: ${stationNameById(rate.stationId)}` : '—', rate.stationId ? 'tar-cell-strong' : 'tar-cell-muted'),
          cell(int(rate.priority), 'tar-num'),
          cell(money(rate.minimumCharge), 'tar-num'),
          cell(`${int(rate.toleranceMinutes)} min`, 'tar-num'),
          actionsCell([
            rowAction('Editar', 'edit-rate', { id: rate.id }),
            rowAction('Duplicar', 'duplicate-rate', { id: rate.id }),
            rowAction(rate.isActive ? 'Desactivar' : 'Activar', 'toggle-rate', { id: rate.id }),
            rowAction('Eliminar', 'del-rate', { id: rate.id }, 'btn--danger'),
          ]),
        );
        attachSelection(tr, 'rates', rate.id, () => openRateDialog(rate));
        body.appendChild(tr);
      }
      syncSelectionUI();
      if (rows.length === 0) {
        showEmpty('tarifas');
        setNote('tarifas', '');
      } else {
        clearSectionState('tarifas');
        state.loaded.tarifas = true;
        setNote('tarifas', `${int(rows.length)} tarifa(s)`);
      }
    } catch (err) {
      if (state.disposed || seq !== state.seq) return;
      showUnavailable('tarifas', err);
    }
  }

  function openRateDialog(rate) {
    if (state.groups.length === 0) {
      toast('Primero creá un grupo en la pestaña Grupos.', 'info');
      selectTab('grupos');
      return;
    }
    const isEdit = !!rate;
    const initial = rate || {
      id: 0,
      groupId: toNum(refs.rateFilter ? refs.rateFilter.value : '', 0) || (state.groups[0] ? state.groups[0].id : 0),
      name: '',
      description: '',
      priceHour: 0,
      priceMinute: 0,
      mode: 'hour',
      engine: 'continuous',
      minimumMinutes: 0,
      minimumCharge: 0.5,
      toleranceMinutes: 0,
      roundToMinutes: 1,
      roundMode: 'up',
      roundStep: 0.25,
      priority: 0,
      dayOfWeek: null,
      startHour: null,
      endHour: null,
      clientTier: '',
      isActive: true,
      pricing: { refs: [{ minutes: 30, price: 15 }, { minutes: 60, price: 20 }], rules: [{ type: 'hasta', minutes: 30, amount: 2 }, { type: 'hasta', minutes: 60, amount: 3.5 }], afterLast: 'last_rate' },
      schedule: { periods: [] },
      clientTiers: [],
    };

    const refsData = (initial.pricing.refs && initial.pricing.refs.length)
      ? initial.pricing.refs.map((item) => ({ minutes: Math.max(1, toNum(item.minutes, 1)), price: Math.max(0, toNum(item.price, 0)) }))
      : [{ minutes: 30, price: 15 }, { minutes: 60, price: 20 }];
    const rulesData = (initial.pricing.rules || []).map((item) => ({
      type: item.type === 'cada' ? 'cada' : 'hasta',
      minutes: Math.max(1, toNum(item.minutes, 1)),
      amount: Math.max(0, toNum(item.amount, 0)),
    }));
    const selectedStations = new Set();

    openFormDialog({
      title: isEdit ? 'Editar tarifa' : 'Nueva tarifa',
      subtitle: 'Motor de cobro, referencias o reglas, horarios y tipos de cliente.',
      submitLabel: isEdit ? 'Guardar cambios' : 'Crear tarifa',
      build(body) {
        const grid = el('div', 'tar-form-grid');
        const groupSelect = field(grid, 'Grupo', selectInput(groupOptions(), String(initial.groupId)));
        const nameInput = field(grid, 'Nombre *', textInput({ value: initial.name, placeholder: 'Ej. Gaming tarde', maxlength: 100 }));
        const descriptionInput = field(grid, 'Descripción', textareaInput({ value: initial.description, placeholder: 'Opcional', maxlength: 300 }), '', true);
        const engineSelect = field(grid, 'Motor de cobro', selectInput([
          { value: 'continuous', label: 'Continua (referencias)' },
          { value: 'rules', label: 'Reglas (HASTA / CADA)' },
          { value: 'hourly', label: 'Por hora (legado)' },
        ], initial.engine));
        const activeCheck = checkbox('Tarifa activa', initial.isActive);
        const activeWrap = el('div', 'tar-field tar-field-wide');
        activeWrap.appendChild(activeCheck.wrap);
        grid.appendChild(activeWrap);
        const priorityInput = field(grid, 'Prioridad', numberInput({ value: String(initial.priority || 0), min: 0, step: 1 }), 'Mayor prioridad gana.');
        const minChargeInput = field(grid, 'Carga mínima', numberInput({ value: String(initial.minimumCharge || 0), min: 0, step: 0.01 }));
        const toleranceInput = field(grid, 'Tolerancia (min)', numberInput({ value: String(initial.toleranceMinutes || 0), min: 0, step: 1 }));
        const roundModeSelect = field(grid, 'Redondeo', selectInput([
          { value: 'none', label: 'Sin redondeo' },
          { value: 'up', label: 'Hacia arriba' },
          { value: 'down', label: 'Hacia abajo' },
          { value: 'nearest', label: 'Más cercano' },
        ], initial.roundMode));
        const roundStepInput = field(grid, 'Incremento de redondeo', selectInput([
          { value: '0.01', label: '0.01' }, { value: '0.05', label: '0.05' },
          { value: '0.10', label: '0.10' }, { value: '0.25', label: '0.25' },
          { value: '0.50', label: '0.50' }, { value: '1.00', label: '1.00' },
          { value: 'custom', label: 'Personalizado' },
        ], String(initial.roundStep || 0.25)));
        const roundCustomInput = field(grid, 'Incremento personalizado', numberInput({ value: String(initial.roundStep || 0.25), min: 0.01, step: 0.01 }));
        roundCustomInput.closest('.tar-field').hidden = true;
        const legacyPriceInput = field(grid, 'Precio por hora (legado)', numberInput({ value: formatPrice(initial.priceHour), min: 0, step: 0.01 }));
        const minMinutesInput = field(grid, 'Mínimo de minutos (legado)', numberInput({ value: String(initial.minimumMinutes || 0), min: 0, step: 1 }));
        const roundMinutesInput = field(grid, 'Redondeo en minutos (legado)', numberInput({ value: String(initial.roundToMinutes || 1), min: 1, step: 1 }));

        // Editor de referencias / reglas
        const pricingWrap = el('div', 'tar-field-wide');
        const refsWrap = el('div', 'tar-editor');
        const refsHost = el('div', 'tar-tablewrap');
        const refsTable = el('table', 'adm-table tar-table');
        refsTable.createTHead().appendChild(el('tr', '', ''));
        const refsHead = refsTable.tHead.firstChild;
        for (const label of ['Minutos', 'Precio', '$/min', '']) {
          const th = document.createElement('th');
          th.scope = 'col';
          th.textContent = label;
          if (label === 'Minutos' || label === 'Precio' || label === '$/min') th.className = 'tar-num';
          refsHead.appendChild(th);
        }
        const refsBody = document.createElement('tbody');
        refsTable.appendChild(refsBody);
        refsHost.appendChild(refsTable);
        const refsAdd = el('button', 'btn btn--sm', '+ Agregar referencia');
        refsAdd.type = 'button';
        refsWrap.append(refsHost, refsAdd);

        function renderRefs() {
          clearNode(refsBody);
          refsData.forEach((item, index) => {
            const tr = document.createElement('tr');
            const min = numberInput({ value: String(item.minutes), min: 1, step: 1 });
            min.setAttribute('aria-label', `Minutos referencia ${index + 1}`);
            min.addEventListener('input', () => { item.minutes = Math.max(1, toNum(min.value, 1)); renderRefs(); });
            const price = numberInput({ value: String(item.price), min: 0, step: 0.01 });
            price.setAttribute('aria-label', `Precio referencia ${index + 1}`);
            price.addEventListener('input', () => { item.price = Math.max(0, toNum(price.value, 0)); renderRefs(); });
            const perMin = item.minutes > 0 ? round4(item.price / item.minutes) : 0;
            const del = el('button', 'btn btn--ghost btn--sm', 'Quitar');
            del.type = 'button';
            del.addEventListener('click', () => {
              if (refsData.length <= 1) { toast('Dejá al menos una referencia.', 'info'); return; }
              refsData.splice(index, 1);
              renderRefs();
            });
            const cells = [document.createElement('td'), document.createElement('td'), document.createElement('td'), document.createElement('td')];
            cells[0].appendChild(min);
            cells[1].appendChild(price);
            cells[2].textContent = money(perMin);
            cells[2].className = 'tar-num';
            cells[3].appendChild(del);
            tr.append(...cells);
            refsBody.appendChild(tr);
          });
        }
        refsAdd.addEventListener('click', () => {
          const last = refsData[refsData.length - 1] || { minutes: 30, price: 15 };
          refsData.push({ minutes: last.minutes + 30, price: last.price });
          renderRefs();
        });
        renderRefs();

        const rulesWrap = el('div', 'tar-editor');
        const rulesHost = el('div', 'tar-tablewrap');
        const rulesTable = el('table', 'adm-table tar-table');
        rulesTable.createTHead();
        const rulesHead = rulesTable.tHead;
        const rulesHeadRow = document.createElement('tr');
        for (const label of ['Tipo', 'Tiempo (min)', 'Importe', '']) {
          const th = document.createElement('th');
          th.scope = 'col';
          th.textContent = label;
          rulesHeadRow.appendChild(th);
        }
        rulesHead.appendChild(rulesHeadRow);
        const rulesBody = document.createElement('tbody');
        rulesTable.appendChild(rulesBody);
        rulesHost.appendChild(rulesTable);
        const rulesAdd = el('button', 'btn btn--sm', '+ Agregar regla');
        rulesAdd.type = 'button';
        const afterLastSelect = selectInput([
          { value: 'repeat', label: 'Repetir esquema' },
          { value: 'last_rate', label: 'Seguir con el último precio' },
          { value: 'final_rule', label: 'Regla final' },
          { value: 'stop', label: 'No cobrar más' },
        ], initial.pricing.afterLast || 'repeat');
        const afterLastField = el('label', 'field tar-field', '');
        afterLastField.append(el('span', 'tar-field__label', 'Después de la última regla'), afterLastSelect);
        rulesWrap.append(rulesHost, rulesAdd, afterLastField);

        function renderRules() {
          clearNode(rulesBody);
          rulesData.forEach((item, index) => {
            const tr = document.createElement('tr');
            const type = selectInput([{ value: 'hasta', label: 'HASTA' }, { value: 'cada', label: 'CADA' }], item.type);
            type.addEventListener('change', () => { item.type = type.value === 'cada' ? 'cada' : 'hasta'; });
            const minutes = numberInput({ value: String(item.minutes), min: 1, step: 1 });
            minutes.addEventListener('input', () => { item.minutes = Math.max(1, toNum(minutes.value, 1)); });
            const amount = numberInput({ value: String(item.amount), min: 0, step: 0.01 });
            amount.addEventListener('input', () => { item.amount = Math.max(0, toNum(amount.value, 0)); });
            const del = el('button', 'btn btn--ghost btn--sm', 'Quitar');
            del.type = 'button';
            del.addEventListener('click', () => { rulesData.splice(index, 1); renderRules(); });
            const tdType = document.createElement('td');
            tdType.appendChild(type);
            const tdMin = document.createElement('td');
            tdMin.appendChild(minutes);
            const tdAmount = document.createElement('td');
            tdAmount.appendChild(amount);
            const tdDel = document.createElement('td');
            tdDel.appendChild(del);
            tr.append(tdType, tdMin, tdAmount, tdDel);
            rulesBody.appendChild(tr);
          });
        }
        rulesAdd.addEventListener('click', () => {
          const last = rulesData[rulesData.length - 1];
          rulesData.push({ type: 'hasta', minutes: last ? last.minutes + 30 : 30, amount: last ? round2(last.amount + 1) : 2 });
          renderRules();
        });
        renderRules();
        pricingWrap.append(refsWrap, rulesWrap);

        // Horarios
        const scheduleWrap = el('div', 'tar-field-wide');
        scheduleWrap.appendChild(el('div', 'tar-field__label', 'Horarios'));
        const dayWrap = el('div', 'tar-check-grid');
        const dayChecks = DAY_LABELS.slice(1).map((label, index) => {
          const check = checkbox(label, false);
          dayWrap.appendChild(check.wrap);
          return { input: check.input, day: index };
        });
        const startInput = textInput({ value: '00:00', placeholder: 'HH:MM', maxlength: 5 });
        const endInput = textInput({ value: '23:59', placeholder: 'HH:MM', maxlength: 5 });
        const scheduleTimes = el('div', 'tar-form-grid');
        scheduleTimes.append(
          (() => { const l = el('label', 'field tar-field'); l.append(el('span', 'tar-field__label', 'Hora inicio'), startInput); return l; })(),
          (() => { const l = el('label', 'field tar-field'); l.append(el('span', 'tar-field__label', 'Hora fin'), endInput); return l; })(),
        );
        const periodsWrap = el('div', 'tar-periods');
        const periods = (initial.schedule.periods || []).map((period) => ({ ...period }));
        function renderPeriods() {
          clearNode(periodsWrap);
          periods.forEach((period, index) => {
            const chip = el('span', 'tar-period', `${period.days.map((day) => DAY_LABELS[day + 1]).join(', ') || 'Todos'} · ${period.start}–${period.end}`);
            const del = el('button', 'btn btn--ghost btn--sm', '✕');
            del.type = 'button';
            del.title = 'Quitar horario';
            del.addEventListener('click', () => { periods.splice(index, 1); renderPeriods(); });
            chip.appendChild(del);
            periodsWrap.appendChild(chip);
          });
        }
        const addPeriod = el('button', 'btn btn--sm', '+ Agregar horario');
        addPeriod.type = 'button';
        addPeriod.addEventListener('click', () => {
          const days = dayChecks.filter((check) => check.input.checked).map((check) => check.day);
          periods.push({ days: days.length ? days : [0, 1, 2, 3, 4, 5, 6], start: startInput.value || '00:00', end: endInput.value || '23:59' });
          renderPeriods();
        });
        renderPeriods();
        scheduleWrap.append(dayWrap, scheduleTimes, addPeriod, periodsWrap);

        // Tipos de cliente
        const tiersWrap = el('div', 'tar-field-wide');
        tiersWrap.appendChild(el('div', 'tar-field__label', 'Tipos de cliente'));
        const tierChecks = el('div', 'tar-check-grid');
        const tierControls = new Map();
        for (const option of tierOptions(false)) {
          const check = checkbox(option.label, initial.clientTiers.includes(option.value));
          tierControls.set(option.value, check.input);
          tierChecks.appendChild(check.wrap);
        }
        const standardCheck = checkbox('Estándar', initial.clientTiers.includes('standard'));
        const memberCheck = checkbox('Miembro', initial.clientTiers.includes('member'));
        tierControls.set('standard', standardCheck.input);
        tierControls.set('member', memberCheck.input);
        tierChecks.append(standardCheck.wrap, memberCheck.wrap);
        tiersWrap.appendChild(tierChecks);

        // Asignación a PCs
        const assignWrap = el('div', 'tar-field-wide');
        assignWrap.appendChild(el('div', 'tar-field__label', 'Asignación especial a PCs'));
        const stationWrap = el('div', 'tar-check-grid');
        const stations = state.stations instanceof Map
          ? [...state.stations.entries()].map(([id, name]) => ({ id, name }))
          : (Array.isArray(state.stations) ? state.stations : []);
        if (!stations.length) {
          stationWrap.appendChild(el('span', 'tar-field__hint', 'No hay PCs cargadas todavía. Podés asignar desde la pestaña Grupos.'));
        } else {
          for (const station of stations.slice(0, 80)) {
            const check = checkbox(station.name || `PC ${station.id}`, false);
            check.input.addEventListener('change', () => {
              if (check.input.checked) selectedStations.add(station.id);
              else selectedStations.delete(station.id);
            });
            stationWrap.appendChild(check.wrap);
          }
        }
        assignWrap.appendChild(stationWrap);

        // Probador
        const testerWrap = el('div', 'tar-field-wide');
        testerWrap.appendChild(el('div', 'tar-field__label', 'Probador'));
        const testMinutes = numberInput({ value: '31', min: 0, step: 1 });
        const testTier = selectInput([{ value: '', label: 'Sin nivel específico' }, ...tierOptions(false)], initial.clientTier || '');
        const testBtn = el('button', 'btn btn--primary btn--sm', 'Probar');
        testBtn.type = 'button';
        const quickWrap = el('div', 'tar-toolbar');
        for (const minutes of [1, 5, 15, 30, 45, 60, 90, 120]) {
          const quick = el('button', 'btn btn--ghost btn--sm', `${minutes} min`);
          quick.type = 'button';
          quick.addEventListener('click', () => { testMinutes.value = String(minutes); runTest(); });
          quickWrap.appendChild(quick);
        }
        const testResult = el('div', 'tar-test-result');
        const testRow = el('div', 'tar-toolbar');
        testRow.append(testMinutes, testTier, testBtn);
        testerWrap.append(testRow, quickWrap, testResult);

        body.append(grid, pricingWrap, testerWrap, scheduleWrap, tiersWrap, assignWrap);

        function collectConfig() {
          const roundStepRaw = roundStepInput.value === 'custom'
            ? Math.max(0.01, toNum(roundCustomInput.value, 0.25))
            : toNum(roundStepInput.value, 0.25);
          return {
            engine: engineSelect.value,
            pricing: {
              refs: refsData.map((item) => ({ minutes: item.minutes, price: round2(item.price) })),
              rules: rulesData.map((item) => ({ type: item.type, minutes: item.minutes, amount: round2(item.amount) })),
              after_last: afterLastSelect.value,
            },
            schedule: { periods: periods.map((period) => ({ days: period.days, start: period.start, end: period.end })) },
            client_tiers: [...tierControls.entries()].filter(([, input]) => input.checked).map(([key]) => key),
            min_charge: round2(toNum(minChargeInput.value, 0)),
            tolerance_minutes: Math.max(0, Math.round(toNum(toleranceInput.value, 0))),
            round_mode: roundModeSelect.value,
            round_step: round2(roundStepRaw),
            priority: Math.max(0, Math.round(toNum(priorityInput.value, 0))),
          };
        }

        async function runTest() {
          const minutes = Math.max(0, Math.round(toNum(testMinutes.value, 0)));
          const config = collectConfig();
          testResult.textContent = 'Consultando al servidor…';
          try {
            const testDate = new Date();
            const at = `${testDate.toISOString().slice(0, 10)}T${String(testDate.getHours()).padStart(2, '0')}:00:00`;
            const response = await ctx.api.post('/tariffs/simulate', {
              minutes,
              engine: config.engine,
              pricing: config.pricing,
              min_charge: config.min_charge,
              tolerance_minutes: config.tolerance_minutes,
              round_mode: config.round_mode,
              round_step: config.round_step,
              client_tier: testTier.value || 'standard',
              at,
            });
            if (response && typeof response === 'object') {
              const lines = [];
              if (response.total !== undefined) lines.push(`Costo: ${money(response.total)}`);
              if (response.engine) lines.push(`Motor: ${response.engine}`);
              if (response.billable_minutes !== undefined) lines.push(`Facturable: ${response.billable_minutes} min`);
              if (response.free_minutes !== undefined) lines.push(`Gratis: ${response.free_minutes} min`);
              if (response.amount_before_rounding !== undefined || response.before_rounding !== undefined) {
                lines.push(`Antes de redondeo: ${money(response.amount_before_rounding !== undefined ? response.amount_before_rounding : response.before_rounding)}`);
              }
              if (response.minimum_charge !== undefined) {
                lines.push(`Carga mínima: ${money(response.minimum_charge)}${response.minimum_applied ? ' (aplicada)' : ''}`);
              }
              if (response.rounding_applied !== undefined) lines.push(`Redondeo: ${money(response.rounding_applied)}`);
              if (response.rule_used) lines.push(`Tramo: ${response.rule_used}`);
              if (Array.isArray(response.breakdown)) {
                const parts = response.breakdown.map((part) => {
                  if (typeof part === 'string') return part;
                  if (part && typeof part === 'object') {
                    const label = toStr(firstOf(part, ['label', 'concept', 'description', 'rule'], ''));
                    const amount = firstOf(part, ['amount', 'value', 'price'], null);
                    return [label, amount !== null ? money(amount) : ''].filter(Boolean).join(' ');
                  }
                  return '';
                }).filter(Boolean);
                if (parts.length) lines.push(parts.join(' · '));
              }
              testResult.textContent = lines.length ? lines.join(' · ') : JSON.stringify(response);
            } else {
              testResult.textContent = 'El servidor no devolvió un resultado.';
            }
          } catch (err) {
            testResult.textContent = `Simulador no disponible: ${errorText(err)}`;
          }
        }
        testBtn.addEventListener('click', () => { void runTest(); });
        const syncEngine = () => {
          const engine = engineSelect.value;
          refsWrap.hidden = engine !== 'continuous';
          rulesWrap.hidden = engine !== 'rules';
          legacyPriceInput.closest('.tar-field').hidden = engine !== 'hourly';
          minMinutesInput.closest('.tar-field').hidden = engine !== 'hourly';
          roundMinutesInput.closest('.tar-field').hidden = engine !== 'hourly';
          const custom = roundStepInput.value === 'custom';
          roundCustomInput.closest('.tar-field').hidden = !custom;
        };
        engineSelect.addEventListener('change', () => {
          syncEngine();
          if (engineSelect.value === 'rules') {
            setTimeout(() => {
              try { rulesWrap.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_err) { /* sin scroll */ }
            }, 30);
          }
        });
        roundStepInput.addEventListener('change', syncEngine);
        syncEngine();
        if (isEdit) groupSelect.disabled = false;

        return () => {
          const name = toStr(nameInput.value).trim();
          if (!name) throw new Error('El nombre de la tarifa es obligatorio.');
          const groupId = toNum(groupSelect.value, 0);
          if (!groupId) throw new Error('Elegí un grupo.');
          const config = collectConfig();
          if (config.engine === 'continuous') {
            if (!refsData.length) throw new Error('Agregá al menos una referencia de precio.');
            const sorted = [...refsData].sort((a, b) => a.minutes - b.minutes);
            for (let index = 0; index < sorted.length; index += 1) {
              if (sorted[index].minutes <= 0) throw new Error('Los minutos de las referencias deben ser mayores a 0.');
              if (index > 0 && sorted[index].minutes === sorted[index - 1].minutes) throw new Error('No puede haber referencias con los mismos minutos.');
              if (sorted[index].price < 0) throw new Error('Los precios no pueden ser negativos.');
            }
            config.pricing.refs = sorted;
          } else if (config.engine === 'rules') {
            if (!rulesData.length) throw new Error('Agregá al menos una regla.');
            let previousHasta = 0;
            let cadaCount = 0;
            for (const rule of rulesData) {
              if (!Number.isInteger(rule.minutes) || rule.minutes <= 0) throw new Error('Cada regla necesita minutos mayores a 0.');
              if (!Number.isFinite(rule.amount) || rule.amount < 0) throw new Error('Cada regla necesita un importe válido.');
              if (rule.type === 'cada') {
                cadaCount += 1;
              } else {
                if (rule.minutes <= previousHasta) throw new Error('Las reglas HASTA deben estar en orden ascendente y sin minutos repetidos.');
                previousHasta = rule.minutes;
              }
            }
            if (cadaCount > 1) throw new Error('Solo puede haber una regla CADA o ninguna.');
          } else if (!Number.isFinite(toNum(legacyPriceInput.value, NaN))) {
            throw new Error('Precio por hora inválido.');
          }
          const startHour = initial.startHour === null || initial.startHour === undefined ? null : Number(initial.startHour);
          const endHour = initial.endHour === null || initial.endHour === undefined ? null : Number(initial.endHour);
          return {
            group_id: groupId,
            name,
            description: toStr(descriptionInput.value).trim(),
            engine: config.engine,
            active: !!activeCheck.input.checked,
            priority: config.priority,
            min_charge: config.min_charge,
            tolerance_minutes: config.tolerance_minutes,
            round_mode: config.round_mode,
            round_step: config.round_step,
            pricing: config.pricing,
            pricing_json: JSON.stringify(config.pricing),
            schedule: config.schedule,
            schedule_json: JSON.stringify(config.schedule),
            client_tiers: config.client_tiers,
            client_tiers_json: JSON.stringify(config.client_tiers),
            price_per_hour: round2(toNum(legacyPriceInput.value, 0)),
            price_per_minute: round4(toNum(legacyPriceInput.value, 0) / 60),
            minimum_charge: config.min_charge,
            minimum_minutes: Math.max(0, Math.round(toNum(minMinutesInput.value, 0))),
            round_to_minutes: Math.max(1, Math.round(toNum(roundMinutesInput.value, 1))),
            day_of_week: initial.dayOfWeek === null || initial.dayOfWeek === undefined ? null : Number(initial.dayOfWeek),
            start_hour: startHour,
            end_hour: endHour,
            client_tier: initial.clientTier || null,
            is_active: !!activeCheck.input.checked,
          };
        };
      },
      async onSubmit(payload) {
        let saved = null;
        if (isEdit) {
          const update = { ...payload };
          delete update.group_id;
          saved = await ctx.api.put(`/tariffs/rates/${initial.id}`, update);
        } else {
          saved = await ctx.api.post('/tariffs/rates', payload);
        }
        const rateId = toNum(firstOf(saved, ['id'], initial.id), initial.id);
        for (const stationId of selectedStations) {
          try {
            await ctx.api.post('/tariffs/station-assign', { station_id: stationId, tariff_id: rateId, priority: payload.priority });
          } catch (_err) {
            // El backend puede no soportar asignación directa todavía.
          }
        }
        if (rateId) {
          try {
            await ctx.api.post('/tariffs/group-assign', { group_id: payload.group_id, tariff_id: rateId, priority: payload.priority });
          } catch (_err) {
            // Asignación por grupo opcional.
          }
        }
        toast((isEdit ? 'Tarifa actualizada.' : 'Tarifa creada.') + demoNote(), 'ok');
        await reloadCurrent();
      },
    });
  }

  function formatPrice(value) {
    const n = toNum(value, 0);
    return n ? String(round2(n)) : '';
  }

  async function duplicateRate(rate) {
    try {
      await ctx.api.post(`/tariffs/rates/${rate.id}/duplicate`, {});
      toast('Tarifa duplicada.' + demoNote(), 'ok');
      await reloadCurrent();
    } catch (_err) {
      try {
        await ctx.api.post('/tariffs/rates', { duplicate_from_id: rate.id });
        toast('Tarifa duplicada.' + demoNote(), 'ok');
        await reloadCurrent();
      } catch (err) {
        toast(`No se pudo duplicar: ${errorText(err)}`, 'err');
      }
    }
  }

  async function toggleRate(rate) {
    const active = !rate.isActive;
    try {
      await ctx.api.put(`/tariffs/rates/${rate.id}`, { is_active: active, active });
      toast(active ? 'Tarifa activada.' : 'Tarifa desactivada.', 'ok');
      await reloadCurrent();
    } catch (err) {
      toast(`No se pudo cambiar el estado: ${errorText(err)}`, 'err');
    }
  }

  async function deleteRate(rate) {
    const ok = await askConfirm({
      title: `Eliminar tarifa “${rate.name}”`,
      text: 'Las sesiones en curso conservan la tarifa que capturaron al iniciar. Esta acción no se puede deshacer.',
      ok: 'Eliminar tarifa',
    });
    if (!ok) return;
    try {
      await ctx.api.del(`/tariffs/rates/${rate.id}`);
      toast('Tarifa eliminada.' + demoNote(), 'ok');
      await reloadCurrent();
    } catch (err) {
      toast(`No se pudo eliminar: ${errorText(err)}`, 'err');
    }
  }

  /* ── pestaña Paquetes ──────────────────────────────────────────────────── */

  function normalizePack(raw) {
    const hoursRaw = firstOf(raw, ['hours'], null);
    const minutesRaw = firstOf(raw, ['minutes'], null);
    const hours = hoursRaw !== null ? toNum(hoursRaw) : toNum(minutesRaw) / 60;
    return {
      id: toNum(firstOf(raw, ['id'], 0)),
      groupId: firstOf(raw, ['group_id'], null) === null ? null : toNum(firstOf(raw, ['group_id'], 0)),
      name: toStr(firstOf(raw, ['name'])) || 'Sin nombre',
      hours,
      price: toNum(firstOf(raw, ['price'], 0)),
      bonusMinutes: toNum(firstOf(raw, ['bonus_minutes'], 0)),
      bonusBalance: toNum(firstOf(raw, ['bonus_balance'], 0)),
      discountPercent: toNum(firstOf(raw, ['discount_percent'], 0)),
      isActive: firstOf(raw, ['is_active', 'active'], true) !== false,
    };
  }

  async function loadPacksTab(seq) {
    state.selection.packs = null;
    clearSectionState('paquetes');
    setNote('paquetes', 'Cargando…');
    await fetchGroups(false);
    if (state.disposed || seq !== state.seq) return;
    syncGroupSelectors();
    try {
      const groupFilter = refs.packFilter ? refs.packFilter.value : '';
      const data = await ctx.api.get('/tariffs/packs', groupFilter ? { group_id: groupFilter } : undefined);
      if (state.disposed || seq !== state.seq) return;
      const rows = (Array.isArray(data) ? data : []).map(normalizePack);
      const body = refs.packsBody;
      clearNode(body);
      for (const pack of rows) {
        const tr = document.createElement('tr');
        tr.append(
          cell(pack.groupId ? groupName(pack.groupId) : 'Todos'),
          cell(pack.name, 'tar-cell-strong'),
          cell(`${num1(pack.hours)} h`, 'tar-num'),
          cell(money(pack.price), 'tar-num'),
          cell(int(pack.bonusMinutes), 'tar-num'),
          cell(`${num1(pack.discountPercent)} %`, 'tar-num'),
          activeBadge(pack.isActive),
          actionsCell([
            rowAction('Editar', 'edit-pack', { id: pack.id }),
            rowAction('Eliminar', 'del-pack', { id: pack.id }, 'btn--danger'),
          ]),
        );
        attachSelection(tr, 'packs', pack.id, () => openPackDialog(pack));
        body.appendChild(tr);
      }
      syncSelectionUI();
      if (rows.length === 0) {
        showEmpty('paquetes');
        setNote('paquetes', '');
      } else {
        clearSectionState('paquetes');
        state.loaded.paquetes = true;
        setNote('paquetes', `${int(rows.length)} paquete(s)`);
      }
    } catch (err) {
      if (state.disposed || seq !== state.seq) return;
      showUnavailable('paquetes', err);
    }
  }

  function openPackDialog(pack) {
    const isEdit = !!pack;
    const initial = pack || {
      id: 0,
      groupId: null,
      name: '',
      hours: 0,
      price: 0,
      bonusMinutes: 0,
      bonusBalance: 0,
      discountPercent: 0,
      isActive: true,
    };

    openFormDialog({
      title: isEdit ? 'Editar paquete' : 'Nuevo paquete',
      subtitle: 'Los paquetes venden bloques de tiempo a precio fijo.',
      submitLabel: isEdit ? 'Guardar cambios' : 'Crear paquete',
      build(body) {
        const grid = el('div', 'tar-form-grid');
        const groupSelect = field(grid, 'Grupo', selectInput(groupOptions('Todos los grupos'), initial.groupId === null ? '' : String(initial.groupId)), 'Sin grupo = aplica a todos.');
        const nameInput = field(grid, 'Nombre', textInput({ value: initial.name, placeholder: 'Ej. Pack 5 horas', maxlength: 100 }));
        const hoursInput = field(grid, 'Horas', numberInput({ value: formatPrice(initial.hours), min: 0.25, step: 0.25 }));
        const priceInput = field(grid, 'Precio', numberInput({ value: formatPrice(initial.price), min: 0, step: 0.01 }));
        const bonusMinutesInput = field(grid, 'Bonus (minutos)', numberInput({ value: String(initial.bonusMinutes || 0), min: 0, step: 1 }));
        const bonusBalanceInput = field(grid, 'Bonus (saldo)', numberInput({ value: formatPrice(initial.bonusBalance), min: 0, step: 0.01 }));
        const discountInput = field(grid, 'Descuento (%)', numberInput({ value: formatPrice(initial.discountPercent), min: 0, max: 100, step: 0.01 }));
        const activeCheck = checkbox('Paquete activo', initial.isActive);
        const wide = el('div', 'tar-field tar-field-wide');
        wide.appendChild(activeCheck.wrap);
        grid.appendChild(wide);
        body.appendChild(grid);

        return () => {
          const name = toStr(nameInput.value).trim();
          if (!name) throw new Error('El nombre del paquete es obligatorio.');
          const hours = Number(toStr(hoursInput.value).replace(',', '.'));
          if (!Number.isFinite(hours) || hours <= 0) throw new Error('Las horas deben ser mayores a 0.');
          const price = Number(toStr(priceInput.value).replace(',', '.'));
          if (!Number.isFinite(price) || price < 0) throw new Error('Precio inválido.');
          const discount = Number(toStr(discountInput.value).replace(',', '.'));
          if (Number.isFinite(discount) && (discount < 0 || discount > 100)) throw new Error('El descuento debe estar entre 0 y 100.');
          const groupRaw = toStr(groupSelect.value);
          return {
            group_id: groupRaw === '' ? null : Number(groupRaw),
            name,
            description: '',
            minutes: Math.max(1, Math.round(hours * 60)),
            price: round2(price),
            bonus_minutes: intOrThrow(bonusMinutesInput, 'Bonus de minutos'),
            bonus_balance: floatOrThrow(bonusBalanceInput, 'Bonus de saldo'),
            discount_percent: Number.isFinite(discount) ? round2(discount) : 0,
            is_active: !!activeCheck.input.checked,
          };
        };
      },
      async onSubmit(payload) {
        if (isEdit) {
          const update = { ...payload };
          delete update.description;
          await ctx.api.put(`/tariffs/packs/${initial.id}`, update);
        } else {
          await ctx.api.post('/tariffs/packs', payload);
        }
        toast((isEdit ? 'Paquete actualizado.' : 'Paquete creado.') + demoNote(), 'ok');
        await reloadCurrent();
      },
    });
  }

  async function deletePack(pack) {
    const ok = await askConfirm({
      title: `Eliminar paquete “${pack.name}”`,
      text: 'Dejará de estar disponible para vender. Esta acción no se puede deshacer.',
      ok: 'Eliminar paquete',
    });
    if (!ok) return;
    try {
      await ctx.api.del(`/tariffs/packs/${pack.id}`);
      toast('Paquete eliminado.' + demoNote(), 'ok');
      await reloadCurrent();
    } catch (err) {
      toast(`No se pudo eliminar: ${errorText(err)}`, 'err');
    }
  }

  /* ── pestaña Bonus ─────────────────────────────────────────────────────── */

  function normalizeBonus(raw) {
    return {
      id: toNum(firstOf(raw, ['id'], 0)),
      groupId: firstOf(raw, ['group_id'], null) === null ? null : toNum(firstOf(raw, ['group_id'], 0)),
      name: toStr(firstOf(raw, ['name'])) || 'Sin nombre',
      triggerMinutes: firstOf(raw, ['trigger_minutes'], null),
      minAmount: firstOf(raw, ['min_amount'], null),
      bonusMinutes: toNum(firstOf(raw, ['bonus_minutes'], 0)),
      bonusPercent: toNum(firstOf(raw, ['bonus_percent'], 0)),
      bonusAmount: toNum(firstOf(raw, ['bonus_amount'], 0)),
      isActive: firstOf(raw, ['is_active', 'active'], true) !== false,
    };
  }

  function bonusDetail(bonus) {
    const parts = [];
    if (bonus.bonusMinutes > 0) parts.push(`+${int(bonus.bonusMinutes)} min`);
    if (bonus.bonusPercent > 0) parts.push(`+${num1(bonus.bonusPercent)} %`);
    if (bonus.bonusAmount > 0) parts.push(`+${money(bonus.bonusAmount)}`);
    return parts.length ? parts.join(' · ') : '—';
  }

  function bonusMinimum(bonus) {
    if (bonus.minAmount !== null && bonus.minAmount !== undefined) return money(bonus.minAmount);
    if (bonus.triggerMinutes !== null && bonus.triggerMinutes !== undefined) return `${int(bonus.triggerMinutes)} min`;
    return '—';
  }

  async function loadBonusesTab(seq) {
    state.selection.bonus = null;
    clearSectionState('bonus');
    setNote('bonus', 'Cargando…');
    await fetchGroups(false);
    if (state.disposed || seq !== state.seq) return;
    try {
      const data = await ctx.api.get('/tariffs/bonuses');
      if (state.disposed || seq !== state.seq) return;
      const rows = (Array.isArray(data) ? data : []).map(normalizeBonus);
      const body = refs.bonusesBody;
      clearNode(body);
      for (const bonus of rows) {
        const tr = document.createElement('tr');
        tr.append(
          cell(bonus.groupId ? groupName(bonus.groupId) : 'Todos'),
          cell(bonus.name, 'tar-cell-strong'),
          cell(bonusMinimum(bonus), 'tar-num'),
          cell(bonusDetail(bonus), 'tar-num'),
          activeBadge(bonus.isActive),
          actionsCell([
            rowAction('Editar', 'edit-bonus', { id: bonus.id }),
            rowAction('Eliminar', 'del-bonus', { id: bonus.id }, 'btn--danger'),
          ]),
        );
        attachSelection(tr, 'bonus', bonus.id, () => openBonusDialog(bonus));
        body.appendChild(tr);
      }
      syncSelectionUI();
      if (rows.length === 0) {
        showEmpty('bonus');
      } else {
        clearSectionState('bonus');
        state.loaded.bonus = true;
        setNote('bonus', `${int(rows.length)} regla(s)`);
      }
    } catch (err) {
      if (state.disposed || seq !== state.seq) return;
      showUnavailable('bonus', err);
    }
  }

  function openBonusDialog(bonus) {
    const isEdit = !!bonus;
    const initial = bonus || {
      id: 0,
      groupId: null,
      name: '',
      triggerMinutes: 0,
      bonusMinutes: 0,
      bonusPercent: 0,
      isActive: true,
    };

    openFormDialog({
      title: isEdit ? 'Editar bonus' : 'Nuevo bonus',
      subtitle: 'Se aplica al superar el consumo mínimo: suma minutos y/o un porcentaje.',
      submitLabel: isEdit ? 'Guardar cambios' : 'Crear bonus',
      build(body) {
        const grid = el('div', 'tar-form-grid');
        const groupSelect = field(grid, 'Grupo', selectInput(groupOptions('Todos los grupos'), initial.groupId === null ? '' : String(initial.groupId)), 'Sin grupo = aplica a todos.');
        const nameInput = field(grid, 'Nombre', textInput({ value: initial.name, placeholder: 'Ej. Recarga 500', maxlength: 100 }));
        const triggerInput = field(grid, 'Consumo mínimo (min)', numberInput({
          value: String(toNum(initial.triggerMinutes, 0)), min: 0, step: 1,
        }), 'Minutos de consumo a partir de los cuales aplica.');
        const bonusMinutesInput = field(grid, 'Bonus en minutos', numberInput({
          value: String(initial.bonusMinutes || 0), min: 0, step: 1,
        }));
        const bonusPercentInput = field(grid, 'Bonus en porcentaje', numberInput({
          value: formatPrice(initial.bonusPercent), min: 0, max: 100, step: 0.01,
        }), 'Porcentaje del tiempo consumido.');
        const activeCheck = checkbox('Bonus activo', initial.isActive);
        const wide = el('div', 'tar-field tar-field-wide');
        wide.appendChild(activeCheck.wrap);
        grid.appendChild(wide);
        if (isEdit) groupSelect.disabled = true;
        body.appendChild(grid);

        return () => {
          const name = toStr(nameInput.value).trim();
          if (!name) throw new Error('El nombre del bonus es obligatorio.');
          const percent = Number(toStr(bonusPercentInput.value).replace(',', '.'));
          if (Number.isFinite(percent) && (percent < 0 || percent > 100)) throw new Error('El porcentaje debe estar entre 0 y 100.');
          const payload = {
            name,
            trigger_minutes: intOrThrow(triggerInput, 'Consumo mínimo'),
            bonus_minutes: intOrThrow(bonusMinutesInput, 'Bonus en minutos'),
            bonus_percent: Number.isFinite(percent) ? round2(percent) : 0,
            is_active: !!activeCheck.input.checked,
          };
          const groupRaw = toStr(groupSelect.value);
          if (!isEdit) payload.group_id = groupRaw === '' ? null : Number(groupRaw);
          return payload;
        };
      },
      async onSubmit(payload) {
        if (isEdit) await ctx.api.put(`/tariffs/bonuses/${initial.id}`, payload);
        else await ctx.api.post('/tariffs/bonuses', payload);
        toast((isEdit ? 'Bonus actualizado.' : 'Bonus creado.') + demoNote(), 'ok');
        await reloadCurrent();
      },
    });
  }

  async function deleteBonus(bonus) {
    const ok = await askConfirm({
      title: `Eliminar bonus “${bonus.name}”`,
      text: 'Dejará de aplicarse en las próximas ventas. Esta acción no se puede deshacer.',
      ok: 'Eliminar bonus',
    });
    if (!ok) return;
    try {
      await ctx.api.del(`/tariffs/bonuses/${bonus.id}`);
      toast('Bonus eliminado.' + demoNote(), 'ok');
      await reloadCurrent();
    } catch (err) {
      toast(`No se pudo eliminar: ${errorText(err)}`, 'err');
    }
  }

  /* ── pestaña Niveles ───────────────────────────────────────────────────── */

  async function loadTiersTab(seq) {
    state.selection.tiers = null;
    clearSectionState('niveles');
    setNote('niveles', 'Cargando…');
    await fetchTiers(true);
    if (state.disposed || seq !== state.seq) return;
    const body = refs.tiersBody;
    clearNode(body);

    for (const tier of state.tiers) {
      const tr = document.createElement('tr');

      const nameCell = document.createElement('td');
      nameCell.className = 'tar-cell-strong';
      nameCell.append(el('span', 'tar-icon', tier.icon || '🎖'), document.createTextNode(' '), document.createTextNode(tier.label));
      const slug = el('div', 'tar-cell-muted', tier.tier);
      nameCell.appendChild(slug);

      const colorCell = document.createElement('td');
      const colorWrap = el('span', 'tar-color-cell');
      colorWrap.append(swatch(tier.color), el('span', 'tar-mono', tier.color || '—'));
      colorCell.appendChild(colorWrap);

      tr.append(
        nameCell,
        cell(int(tier.minPoints), 'tar-num'),
        cell(`${num1(tier.discountPercent)} %`, 'tar-num'),
        cell(`x${num1(tier.multiplier)}`, 'tar-num'),
        cell(tier.pointsPerAmount === null ? '—' : num1(tier.pointsPerAmount), 'tar-num'),
        colorCell,
        cell(tier.icon || '—'),
        cell(tier.canRedeem ? 'Sí' : 'No'),
        actionsCell([
          rowAction('Editar', 'edit-tier', { tier: tier.tier }),
          rowAction('Eliminar', 'del-tier', { tier: tier.tier }, 'btn--danger'),
        ]),
      );
      attachSelection(tr, 'tiers', tier.tier, () => openTierDialog(tier));
      body.appendChild(tr);
    }

    syncSelectionUI();
    if (state.tiers.length === 0) {
      showEmpty('niveles');
      setNote('niveles', '');
    } else {
      clearSectionState('niveles');
      state.loaded.niveles = true;
      setNote('niveles', `${int(state.tiers.length)} nivel(es)`);
    }
  }

  function openTierDialog(tier) {
    const isEdit = !!tier;
    const initial = tier || {
      tier: '',
      label: '',
      color: accentFromTokens(),
      icon: '',
      minPoints: 0,
      discountPercent: 0,
      multiplier: 1,
      pointsPerAmount: 100,
      canRedeem: false,
    };

    openFormDialog({
      title: isEdit ? 'Editar nivel' : 'Nuevo nivel',
      subtitle: isEdit
        ? `Nivel “${initial.tier}”`
        : 'Los niveles se asignan automáticamente según los puntos del cliente.',
      submitLabel: isEdit ? 'Guardar cambios' : 'Crear nivel',
      build(body) {
        const grid = el('div', 'tar-form-grid');
        const slugInput = field(grid, 'Identificador (slug)', textInput({
          value: initial.tier,
          placeholder: 'Ej. vip',
          maxlength: 20,
        }), 'Minúsculas, números y guion bajo. No se puede cambiar al editar.');
        const labelInput = field(grid, 'Nombre visible', textInput({
          value: initial.label,
          placeholder: 'Ej. VIP',
          maxlength: 50,
        }));
        const minPointsInput = field(grid, 'Puntos mínimos', numberInput({ value: String(initial.minPoints || 0), min: 0, step: 1 }));
        const discountInput = field(grid, 'Descuento (%)', numberInput({ value: formatPrice(initial.discountPercent), min: 0, max: 100, step: 0.01 }));
        const multiplierInput = field(grid, 'Multiplicador de puntos', numberInput({ value: formatPrice(initial.multiplier), min: 0, step: 0.1 }));
        const perAmountInput = field(grid, 'Puntos por monto', numberInput({ value: formatPrice(initial.pointsPerAmount), min: 0, step: 1 }), 'Cada $X de consumo suma 1 punto.');
        const colorInput = field(grid, 'Color', colorPicker(initial.color));
        const iconInput = field(grid, 'Icono', textInput({ value: initial.icon, placeholder: 'Ej. 👑', maxlength: 10 }));
        const redeemCheck = checkbox('Puede canjear productos con puntos', initial.canRedeem);
        const wide = el('div', 'tar-field tar-field-wide');
        wide.appendChild(redeemCheck.wrap);
        grid.appendChild(wide);
        if (isEdit) slugInput.disabled = true;
        body.appendChild(grid);

        return () => {
          const slug = toStr(slugInput.value).trim().toLowerCase();
          if (!isEdit) {
            if (!slug) throw new Error('El identificador del nivel es obligatorio.');
            if (!/^[a-z0-9_]{1,20}$/.test(slug)) throw new Error('Identificador inválido: usá minúsculas, números o guion bajo (máx. 20).');
          }
          const color = toStr(colorInput.value).trim();
          if (color && !isHexColor(color)) throw new Error('Color inválido.');
          return {
            tier: isEdit ? initial.tier : slug,
            label: toStr(labelInput.value).trim(),
            color,
            icon: toStr(iconInput.value).trim(),
            min_points: intOrThrow(minPointsInput, 'Puntos mínimos'),
            discount_percent: floatOrThrow(discountInput, 'Descuento'),
            points_multiplier: Number(toStr(multiplierInput.value).replace(',', '.')) || 1,
            points_per_amount: floatOrThrow(perAmountInput, 'Puntos por monto', 100),
            can_redeem_products: !!redeemCheck.input.checked,
          };
        };
      },
      async onSubmit(payload) {
        if (isEdit) {
          const update = { ...payload };
          delete update.tier;
          await ctx.api.put(`/tariffs/tiers/${encodeURIComponent(initial.tier)}`, update);
        } else {
          await ctx.api.post('/tariffs/tiers', payload);
        }
        state.tiersLoaded = false;
        toast((isEdit ? 'Nivel actualizado.' : 'Nivel creado.') + demoNote(), 'ok');
        await reloadCurrent();
      },
    });
  }

  async function deleteTier(tier) {
    const ok = await askConfirm({
      title: `Eliminar nivel “${tier.label}”`,
      text: 'Los clientes que tengan este nivel quedarán con un nivel sin configuración hasta que los reasignes. Esta acción no se puede deshacer.',
      ok: 'Eliminar nivel',
    });
    if (!ok) return;
    try {
      await ctx.api.del(`/tariffs/tiers/${encodeURIComponent(tier.tier)}`);
      state.tiersLoaded = false;
      toast('Nivel eliminado.' + demoNote(), 'ok');
      await reloadCurrent();
    } catch (err) {
      toast(`No se pudo eliminar: ${errorText(err)}`, 'err');
    }
  }

  /* ── pestaña Simulador ─────────────────────────────────────────────────── */

  function simMessage(text, kind) {
    const result = refs.simResult;
    if (!result) return;
    clearNode(result);
    result.appendChild(el('p', kind === 'err' ? 'tar-sim-error' : 'tar-note', text));
  }

  function renderSimulation(data, request) {
    const result = refs.simResult;
    if (!result) return;
    clearNode(result);

    if (!data || typeof data !== 'object') {
      simMessage('El servidor no devolvió datos para la simulación.', 'err');
      return;
    }
    if (data.error) {
      simMessage(toStr(data.error), 'err');
      return;
    }

    const rows = [];
    const push = (label, value) => {
      if (value === undefined || value === null || value === '') return;
      rows.push({ label, value: toStr(value) });
    };
    const engines = { continuous: 'Continua', rules: 'Reglas', hourly: 'Por hora' };
    push('Motor', engines[firstOf(data, ['engine', 'billing_engine'], '')] || firstOf(data, ['engine', 'billing_engine'], ''));
    push('Tarifa', firstOf(data, ['tariff_id'], request.tariffId || '—'));
    push('Tipo de cliente', request.tier || 'standard');
    push('Tiempo transcurrido', `${num1(firstOf(data, ['minutes'], request.minutes))} min`);
    push('Tiempo gratis', `${num1(firstOf(data, ['free_minutes'], 0))} min`);
    push('Tiempo facturable', `${num1(firstOf(data, ['billable_minutes'], 0))} min`);
    push('Precio antes de redondeo', money(firstOf(data, ['amount_before_rounding', 'before_rounding'], 0)));
    push('Carga mínima', money(firstOf(data, ['minimum_charge'], 0)));
    push('Mínimo aplicado', firstOf(data, ['minimum_applied'], false) ? 'Sí' : 'No');
    push('Redondeo', `${firstOf(data, ['rounding_mode', 'round_mode'], 'none')} · ${money(firstOf(data, ['rounding_step', 'round_step'], 0))}`);
    push('Redondeo aplicado', money(firstOf(data, ['rounding_applied'], 0)));
    push('Tramo / regla usada', firstOf(data, ['rule_used'], '—'));

    const amountStr = firstOf(data, ['amount_str'], null);
    const finalAmount = firstOf(data, ['amount', 'total', 'recommended_cost'], null);

    result.appendChild(el('h3', 'tar-sim-title', 'Resultado de la simulación'));
    const list = el('div', 'tar-sim-rows');
    for (const row of rows) {
      const line = el('div', 'tar-sim-row');
      line.append(el('span', 'tar-sim-row__label', row.label), el('span', 'tar-sim-row__value', row.value));
      list.appendChild(line);
    }
    const totalLine = el('div', 'tar-sim-row tar-sim-row--total');
    totalLine.append(
      el('span', 'tar-sim-row__label', 'Importe final'),
      el('span', 'tar-sim-row__value', amountStr !== null ? `${amountStr}${finalAmount !== null ? ` (${money(finalAmount)})` : ''}` : (finalAmount !== null ? money(finalAmount) : '—')),
    );
    list.appendChild(totalLine);
    result.appendChild(list);

    const breakdown = Array.isArray(data.breakdown) ? data.breakdown : (Array.isArray(data.detail) ? data.detail : []);
    if (breakdown.length) {
      const toggle = el('button', 'btn btn--sm', 'Ver desglose');
      toggle.type = 'button';
      const detail = el('div', 'tar-sim-breakdown');
      detail.hidden = true;
      for (const item of breakdown) {
        const line = el('div', 'tar-sim-row');
        if (typeof item === 'string') {
          line.append(el('span', 'tar-sim-row__label', 'Desglose'), el('span', 'tar-sim-row__value', item));
        } else if (item && typeof item === 'object') {
          const label = toStr(firstOf(item, ['label', 'concept', 'description', 'rule', 'kind'])) || 'Desglose';
          const amount = firstOf(item, ['amount', 'value', 'price'], null);
          line.append(el('span', 'tar-sim-row__label', label), el('span', 'tar-sim-row__value', amount !== null ? money(amount) : ''));
        }
        detail.appendChild(line);
      }
      toggle.addEventListener('click', () => {
        detail.hidden = !detail.hidden;
        toggle.textContent = detail.hidden ? 'Ver desglose' : 'Ocultar desglose';
      });
      result.appendChild(toggle);
      result.appendChild(detail);
    }

    result.appendChild(el('p', 'tar-note', 'Mismo motor que las sesiones reales. Datos devueltos por el servidor.'));
  }

  async function loadSimuladorTab(seq) {
    await fetchGroups(false);
    if (state.disposed || seq !== state.seq) return;
    await fetchTiers(false);
    if (state.disposed || seq !== state.seq) return;
    try {
      const data = await ctx.api.get('/tariffs/rates');
      state.simRates = (Array.isArray(data) ? data : []).map(normalizeRate);
    } catch (_err) {
      state.simRates = [];
    }
    syncGroupSelectors();
    syncSimTariffOptions();
    if (refs.simTier) {
      const tierChoices = [{ value: 'standard', label: 'Estándar' }, ...tierOptions(false)];
      setSelectOptions(refs.simTier, tierChoices, refs.simTier.value || 'standard');
    }
    if (refs.simTierField) refs.simTierField.hidden = false;
    if (refs.simDate && !toStr(refs.simDate.value)) {
      refs.simDate.value = new Date().toISOString().slice(0, 10);
    }
    state.loaded.simulador = true;
    if (state.groups.length === 0) {
      simMessage('No disponible: no se pudieron cargar los grupos de tarifas.', 'err');
    }
  }

  function syncSimTariffOptions() {
    if (!refs.simTariff) return;
    const groupId = toNum(refs.simGroup && refs.simGroup.value, 0);
    const rows = (state.simRates || []).filter((rate) => !groupId || rate.groupId === groupId);
    clearNode(refs.simTariff);
    refs.simTariff.appendChild(el('option', '', 'Automática (por grupo)'));
    refs.simTariff.firstChild.value = '';
    for (const rate of rows) {
      const option = el('option', '', `${rate.name} · ${ENGINE_LABELS[rate.engine] || rate.engine}`);
      option.value = String(rate.id);
      refs.simTariff.appendChild(option);
    }
    refs.simTariff.value = '';
  }

  async function runSimulation() {
    const groupId = toNum(refs.simGroup && refs.simGroup.value, 0);
    const tariffId = toNum(refs.simTariff && refs.simTariff.value, 0);
    const minutesRaw = refs.simMinutes ? toStr(refs.simMinutes.value).trim() : '';
    const minutes = Number(minutesRaw);
    if (!Number.isFinite(minutes) || minutes <= 0) {
      simMessage('La duración exacta debe ser mayor a 0 minutos.', 'err');
      if (refs.simMinutes) refs.simMinutes.focus();
      return;
    }
    if (!groupId && !tariffId) {
      simMessage('Elegí un grupo o una tarifa para simular.', 'info');
      return;
    }
    const date = toStr(refs.simDate && refs.simDate.value).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      simMessage('Elegí una fecha válida para la simulación.', 'err');
      if (refs.simDate) refs.simDate.focus();
      return;
    }
    const hour = Number(toStr(refs.simHour && refs.simHour.value).trim());
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
      simMessage('La hora de inicio debe ser un entero entre 0 y 23.', 'err');
      if (refs.simHour) refs.simHour.focus();
      return;
    }
    const tier = toStr(refs.simTier && refs.simTier.value) || 'standard';
    const selected = (state.simRates || []).find((rate) => rate.id === tariffId);
    const payload = {
      group_id: groupId || undefined,
      tariff_id: tariffId || undefined,
      minutes,
      client_tier: tier,
      at: `${date}T${String(hour).padStart(2, '0')}:${String(Math.round((minutes % 1) * 60)).padStart(2, '0')}:00`,
    };
    if (selected) {
      payload.engine = selected.engine;
      payload.pricing = {
        refs: (selected.pricing && selected.pricing.refs) || [],
        rules: (selected.pricing && selected.pricing.rules) || [],
        after_last: (selected.pricing && selected.pricing.afterLast) || 'last_rate',
      };
      payload.refs = payload.pricing.refs;
      payload.rules = payload.pricing.rules;
      payload.after_last = payload.pricing.after_last;
      payload.min_charge = selected.minimumCharge;
      payload.tolerance_minutes = selected.toleranceMinutes;
      payload.round_mode = selected.roundMode;
      payload.round_step = selected.roundStep;
      payload.rate_per_hour = selected.priceHour;
    }
    if (!refs.simRun) return;
    setBusy(refs.simRun, true, 'Calculando…');
    simMessage('Calculando con el servidor…', 'info');
    try {
      const data = await ctx.api.post('/tariffs/simulate', payload);
      if (state.disposed) return;
      renderSimulation(data, { groupId, tariffId, minutes, tier });
    } catch (err) {
      if (state.disposed) return;
      simMessage(`El servidor de simulación no respondió: ${errorText(err)}`, 'err');
    } finally {
      if (!state.disposed) setBusy(refs.simRun, false);
    }
  }

  /* ── pestaña Botones de acceso rápido ─────────────────────────────────── */

  function quickParseList(raw, defaults, kind) {
    if (raw === undefined || raw === null || String(raw).trim() === '') return defaults.slice();
    let parsed = raw;
    if (typeof parsed === 'string') {
      try { parsed = JSON.parse(parsed); } catch (_err) { return defaults.slice(); }
    }
    if (!Array.isArray(parsed)) return defaults.slice();
    const values = [];
    for (const entry of parsed) {
      const value = entry && typeof entry === 'object'
        ? (kind === 'time' ? entry.minutes : (entry.amount !== undefined ? entry.amount : entry.value))
        : entry;
      const number = toNum(value, NaN);
      if (!Number.isFinite(number) || number <= 0) continue;
      values.push(kind === 'time' ? Math.round(number) : round2(number));
    }
    return values.length ? values : defaults.slice();
  }

  function quickStatus(text) {
    if (refs.quickStatus) refs.quickStatus.textContent = text;
  }

  function quickRow(kind, value, index) {
    const values = kind === 'time' ? state.quick.time : state.quick.amounts;
    const presets = kind === 'time' ? QUICK_TIME_PRESETS : QUICK_AMOUNT_PRESETS;
    const row = document.createElement('div');
    row.className = 'tar-quick-row';

    const select = document.createElement('select');
    select.className = 'input tar-quick-row__preset';
    select.setAttribute('aria-label', kind === 'time' ? 'Preset de minutos' : 'Preset de importe');
    for (const preset of presets) {
      const option = document.createElement('option');
      option.value = String(preset);
      option.textContent = kind === 'time' ? `${preset} min` : `$${preset}`;
      select.appendChild(option);
    }
    const custom = document.createElement('option');
    custom.value = 'custom';
    custom.textContent = 'Personalizado';
    select.appendChild(custom);
    select.value = presets.includes(value) ? String(value) : 'custom';

    const input = document.createElement('input');
    input.className = 'input tar-quick-row__value';
    input.type = 'number';
    input.min = '1';
    input.step = kind === 'time' ? '1' : '0.01';
    input.value = String(value);
    input.setAttribute('aria-label', kind === 'time' ? 'Minutos del botón' : 'Importe del botón');

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn btn--sm btn--danger tar-quick-row__remove';
    remove.textContent = 'Quitar';
    remove.title = 'Quitar este botón';

    input.addEventListener('input', () => {
      const number = toNum(input.value, 0);
      values[index] = kind === 'time' ? Math.max(0, Math.round(number)) : Math.max(0, round2(number));
      select.value = presets.includes(values[index]) ? String(values[index]) : 'custom';
      quickStatus('Sin guardar');
    });
    select.addEventListener('change', () => {
      if (select.value === 'custom') {
        input.focus();
        input.select();
        return;
      }
      const number = toNum(select.value, 0);
      values[index] = kind === 'time' ? Math.round(number) : round2(number);
      input.value = String(values[index]);
      quickStatus('Sin guardar');
    });
    remove.addEventListener('click', () => {
      values.splice(index, 1);
      renderQuickButtons();
      quickStatus('Sin guardar');
    });

    row.append(select, input, remove);
    return row;
  }

  function renderQuickButtons() {
    if (refs.quickTimeList) {
      clearNode(refs.quickTimeList);
      if (!state.quick.time.length) {
        refs.quickTimeList.appendChild(el('p', 'tar-quick-empty', 'Sin botones de tiempo. Agregá al menos uno.'));
      } else {
        state.quick.time.forEach((value, index) => refs.quickTimeList.appendChild(quickRow('time', value, index)));
      }
    }
    if (refs.quickAmountList) {
      clearNode(refs.quickAmountList);
      if (!state.quick.amounts.length) {
        refs.quickAmountList.appendChild(el('p', 'tar-quick-empty', 'Sin botones de importe.'));
      } else {
        state.quick.amounts.forEach((value, index) => refs.quickAmountList.appendChild(quickRow('amount', value, index)));
      }
    }
  }

  async function loadQuickButtons(force = false) {
    if (state.disposed || state.quick.loading) return;
    if (state.quick.loaded && !force) return;
    state.quick.loading = true;
    quickStatus('Cargando…');
    try {
      const config = await ctx.api.get('/config/');
      if (state.disposed) return;
      state.quick.time = quickParseList(configValueOf(config, QUICK_TIME_KEY), QUICK_TIME_DEFAULTS, 'time');
      state.quick.amounts = quickParseList(configValueOf(config, QUICK_AMOUNT_KEY), QUICK_AMOUNT_DEFAULTS, 'amount');
      state.quick.loaded = true;
      renderQuickButtons();
      quickStatus('');
    } catch (err) {
      if (state.disposed) return;
      state.quick.time = QUICK_TIME_DEFAULTS.slice();
      state.quick.amounts = QUICK_AMOUNT_DEFAULTS.slice();
      state.quick.loaded = true;
      renderQuickButtons();
      quickStatus(`No se pudo leer la configuración: ${errorText(err)}. Se muestran los defaults.`);
    } finally {
      state.quick.loading = false;
    }
  }

  async function saveQuickButtons() {
    if (!refs.quickSave) return;
    const time = state.quick.time.filter((value) => Number.isFinite(Number(value)) && Number(value) > 0).map((value) => Math.round(Number(value)));
    const amounts = state.quick.amounts.filter((value) => Number.isFinite(Number(value)) && Number(value) > 0).map((value) => round2(Number(value)));
    if (!time.length) {
      quickStatus('Agregá al menos un botón de tiempo.');
      return;
    }
    setBusy(refs.quickSave, true, 'Guardando…');
    quickStatus('Guardando…');
    try {
      await ctx.api.post('/config/bulk', {
        items: {
          [QUICK_TIME_KEY]: JSON.stringify(time),
          [QUICK_AMOUNT_KEY]: JSON.stringify(amounts),
        },
      });
      state.quick.time = time;
      state.quick.amounts = amounts;
      state.quick.loaded = true;
      renderQuickButtons();
      quickStatus('Guardado');
      toast('Botones de acceso rápido guardados.', 'ok');
    } catch (err) {
      quickStatus(`No se pudo guardar: ${errorText(err)}`);
    } finally {
      if (refs.quickSave && refs.quickSave.isConnected) setBusy(refs.quickSave, false);
    }
  }

  /* ── pestañas / recarga ────────────────────────────────────────────────── */

  function loadTab(tab, seq) {
    switch (tab) {
      case 'grupos': return loadGroupsTab(seq);
      case 'tarifas': return loadRatesTab(seq);
      case 'paquetes': return loadPacksTab(seq);
      case 'bonus': return loadBonusesTab(seq);
      case 'niveles': return loadTiersTab(seq);
      case 'simulador': return loadSimuladorTab(seq);
      case 'botones': return loadQuickButtons();
      default: return Promise.resolve();
    }
  }

  let codigosMounted = false;
  function mountCodigosIfNeeded() {
    if (codigosMounted) return;
    const host = root.querySelector('#cod-root');
    if (!host) return;
    codigosMounted = true;
    mountCodigos(host, ctx);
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
    if (tab === 'codigos') mountCodigosIfNeeded();
    panels.forEach((panel) => {
      panel.hidden = panel.getAttribute('data-panel') !== tab;
    });
    if (!state.loaded[tab]) loadTab(tab, state.seq);
    syncSelectionUI();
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

  /** Tras un CRUD: refresca grupos compartidos y vuelve a pintar la pestaña activa. */
  async function reloadCurrent() {
    if (state.disposed) return;
    await fetchGroups(true);
    if (state.disposed) return;
    syncGroupSelectors();
    state.loaded[state.tab] = false;
    await loadTab(state.tab, state.seq);
  }

  async function refreshAll() {
    if (state.disposed) return;
    state.seq += 1;
    const seq = state.seq;
    state.loaded = {};
    state.tiersLoaded = false;
    state.billing.loaded = false;
    setBusy(refs.refresh, true, 'Actualizando…');
    try {
      await fetchGroups(true);
      if (state.disposed || seq !== state.seq) return;
      syncGroupSelectors();
      await loadTab(state.tab, seq);
    } finally {
      if (!state.disposed) setBusy(refs.refresh, false);
    }
  }

  /* ── acciones de fila ──────────────────────────────────────────────────── */

  async function withRateFromApi(id, handler) {
    try {
      const data = await ctx.api.get('/tariffs/rates');
      const rows = (Array.isArray(data) ? data : []).map(normalizeRate);
      const found = rows.find((rate) => rate.id === id);
      if (!found) throw new Error('La tarifa ya no existe.');
      handler(found);
    } catch (err) {
      toast(`No se pudo abrir la tarifa: ${errorText(err)}`, 'err');
    }
  }

  async function withPackFromApi(id, handler) {
    try {
      const data = await ctx.api.get('/tariffs/packs');
      const rows = (Array.isArray(data) ? data : []).map(normalizePack);
      const found = rows.find((pack) => pack.id === id);
      if (!found) throw new Error('El paquete ya no existe.');
      handler(found);
    } catch (err) {
      toast(`No se pudo abrir el paquete: ${errorText(err)}`, 'err');
    }
  }

  async function withBonusFromApi(id, handler) {
    try {
      const data = await ctx.api.get('/tariffs/bonuses');
      const rows = (Array.isArray(data) ? data : []).map(normalizeBonus);
      const found = rows.find((bonus) => bonus.id === id);
      if (!found) throw new Error('El bonus ya no existe.');
      handler(found);
    } catch (err) {
      toast(`No se pudo abrir el bonus: ${errorText(err)}`, 'err');
    }
  }

  function findGroup(id) {
    return state.groups.find((group) => group.id === id) || null;
  }

  function findTier(slug) {
    return state.tiers.find((tier) => tier.tier === toStr(slug)) || null;
  }

  async function onRootClick(event) {
    const target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
    if (!target || target.disabled) return;
    const action = target.getAttribute('data-action');
    const id = toNum(target.getAttribute('data-id'), 0);
    const tierSlug = target.getAttribute('data-tier');

    if (action === 'refresh-tab') { await withBusy(target, () => reloadCurrent()); return; }
    if (action === 'edit-selected-group') {
      const group = findGroup(state.selection.groups);
      if (group) openGroupDialog(group);
      return;
    }
    if (action === 'delete-selected-group') {
      const group = findGroup(state.selection.groups);
      if (group) await withBusy(target, () => deleteGroup(group));
      return;
    }
    if (action === 'edit-selected-rate') {
      await withRateFromApi(state.selection.rates, (rate) => openRateDialog(rate));
      return;
    }
    if (action === 'duplicate-selected-rate') {
      await withRateFromApi(state.selection.rates, (rate) => withBusy(target, () => duplicateRate(rate)));
      return;
    }
    if (action === 'toggle-selected-rate') {
      await withRateFromApi(state.selection.rates, (rate) => withBusy(target, () => toggleRate(rate)));
      return;
    }
    if (action === 'delete-selected-rate') {
      await withRateFromApi(state.selection.rates, (rate) => withBusy(target, () => deleteRate(rate)));
      return;
    }
    if (action === 'edit-selected-pack') {
      await withPackFromApi(state.selection.packs, (pack) => openPackDialog(pack));
      return;
    }
    if (action === 'delete-selected-pack') {
      await withPackFromApi(state.selection.packs, (pack) => withBusy(target, () => deletePack(pack)));
      return;
    }
    if (action === 'edit-selected-bonus') {
      await withBonusFromApi(state.selection.bonus, (bonus) => openBonusDialog(bonus));
      return;
    }
    if (action === 'delete-selected-bonus') {
      await withBonusFromApi(state.selection.bonus, (bonus) => withBusy(target, () => deleteBonus(bonus)));
      return;
    }
    if (action === 'edit-selected-tier') {
      const tier = findTier(state.selection.tiers);
      if (tier) openTierDialog(tier);
      return;
    }
    if (action === 'delete-selected-tier') {
      const tier = findTier(state.selection.tiers);
      if (tier) await withBusy(target, () => deleteTier(tier));
      return;
    }
    if (action === 'new-group') { openGroupDialog(null); return; }
    if (action === 'edit-group') {
      const group = findGroup(id);
      if (group) openGroupDialog(group);
      return;
    }
    if (action === 'del-group') {
      const group = findGroup(id);
      if (group) await withBusy(target, () => deleteGroup(group));
      return;
    }
    if (action === 'new-rate') { openRateDialog(null); return; }
    if (action === 'edit-rate') { await withRateFromApi(id, (rate) => openRateDialog(rate)); return; }
    if (action === 'duplicate-rate') { await withRateFromApi(id, (rate) => withBusy(target, () => duplicateRate(rate))); return; }
    if (action === 'toggle-rate') { await withRateFromApi(id, (rate) => withBusy(target, () => toggleRate(rate))); return; }
    if (action === 'del-rate') {
      await withRateFromApi(id, (rate) => withBusy(target, () => deleteRate(rate)));
      return;
    }
    if (action === 'new-pack') { openPackDialog(null); return; }
    if (action === 'edit-pack') { await withPackFromApi(id, (pack) => openPackDialog(pack)); return; }
    if (action === 'del-pack') {
      await withPackFromApi(id, (pack) => withBusy(target, () => deletePack(pack)));
      return;
    }
    if (action === 'new-bonus') { openBonusDialog(null); return; }
    if (action === 'edit-bonus') { await withBonusFromApi(id, (bonus) => openBonusDialog(bonus)); return; }
    if (action === 'del-bonus') {
      await withBonusFromApi(id, (bonus) => withBusy(target, () => deleteBonus(bonus)));
      return;
    }
    if (action === 'new-tier') { openTierDialog(null); return; }
    if (action === 'edit-tier') {
      const tier = findTier(tierSlug);
      if (tier) openTierDialog(tier);
      return;
    }
    if (action === 'del-tier') {
      const tier = findTier(tierSlug);
      if (tier) await withBusy(target, () => deleteTier(tier));
    }
  }

  /* ── wiring ────────────────────────────────────────────────────────────── */

  const onQuickTimeAdd = () => {
    state.quick.time.push(30);
    renderQuickButtons();
    quickStatus('Sin guardar');
  };
  const onQuickAmountAdd = () => {
    state.quick.amounts.push(5);
    renderQuickButtons();
    quickStatus('Sin guardar');
  };
  const onQuickReset = () => {
    state.quick.time = QUICK_TIME_DEFAULTS.slice();
    state.quick.amounts = QUICK_AMOUNT_DEFAULTS.slice();
    state.quick.loaded = true;
    renderQuickButtons();
    quickStatus('Defaults cargados. Guardá para aplicarlos.');
  };
  const onQuickSave = () => { void saveQuickButtons(); };
  refs.quickTimeAdd?.addEventListener('click', onQuickTimeAdd);
  refs.quickAmountAdd?.addEventListener('click', onQuickAmountAdd);
  refs.quickReset?.addEventListener('click', onQuickReset);
  refs.quickSave?.addEventListener('click', onQuickSave);

  if (refs.refresh) {
    refs.refresh.addEventListener('click', () => {
      if (refs.refresh.disabled) return;
      refreshAll();
    });
  }

  if (refs.tabs) {
    refs.tabs.addEventListener('click', (event) => {
      const button = event.target && event.target.closest ? event.target.closest('[data-tab]') : null;
      if (button) selectTab(button.getAttribute('data-tab'));
    });
    refs.tabs.addEventListener('keydown', onTabsKeydown);
  }

  if (refs.rateFilter) {
    refs.rateFilter.addEventListener('change', () => {
      state.filter.ratesGroup = refs.rateFilter.value;
      state.loaded.tarifas = false;
      loadRatesTab(state.seq);
    });
  }

  if (refs.packFilter) {
    refs.packFilter.addEventListener('change', () => {
      state.filter.packsGroup = refs.packFilter.value;
      state.loaded.paquetes = false;
      loadPacksTab(state.seq);
    });
  }

  if (refs.assignBtn) {
    refs.assignBtn.addEventListener('click', () => { doAssign(); });
  }
  if (refs.assignStation) {
    refs.assignStation.addEventListener('change', syncAssignAvailability);
  }
  if (refs.assignGroup) {
    refs.assignGroup.addEventListener('change', syncAssignAvailability);
  }

  const simQuickHandlers = [];
  if (refs.simQuick && !refs.simQuick.dataset.built) {
    refs.simQuick.dataset.built = '1';
    for (const minutes of [1, 5, 15, 30, 45, 60, 90, 120]) {
      const button = el('button', 'btn btn--ghost btn--sm', `${minutes} min`);
      button.type = 'button';
      const handler = () => {
        if (refs.simMinutes) refs.simMinutes.value = String(minutes);
        if (refs.simForm) refs.simForm.requestSubmit();
      };
      button.addEventListener('click', handler);
      simQuickHandlers.push({ button, handler });
      refs.simQuick.appendChild(button);
    }
  }
  const onSimGroupChange = () => syncSimTariffOptions();
  if (refs.simGroup) refs.simGroup.addEventListener('change', onSimGroupChange);
  if (refs.simForm) {
    refs.simForm.addEventListener('submit', (event) => {
      event.preventDefault();
      runSimulation();
    });
  }

  const onBillingInput = () => paintBillingPreview();
  const onBillingSave = () => { saveBillingConfig(); };
  const onFallbackEngineChange = () => syncFallbackMode();
  const onFallbackRoundChange = () => { syncFallbackRoundingUI(); paintBillingPreview(); };
  const onFallbackMinInput = () => paintBillingPreview();
  const onFallbackRulesAdd = () => {
    const last = state.billing.fallbackRules[state.billing.fallbackRules.length - 1] || { type: 'hasta', minutes: 30, amount: 2 };
    state.billing.fallbackRules.push({ type: 'hasta', minutes: last.minutes + 30, amount: round2(last.amount + 1) });
    renderFallbackRules();
    paintBillingPreview();
  };
  const onFallbackAfterLastChange = () => {
    if (refs.billingFallbackAfterLast) state.billing.fallbackAfterLast = refs.billingFallbackAfterLast.value;
    paintBillingPreview();
  };
  const onFallbackRulesTest = () => { testFallbackRules(); };
  const onFallbackRefsAdd = () => {
    const last = state.billing.fallbackRefs[state.billing.fallbackRefs.length - 1] || { minutes: 30, price: 15 };
    state.billing.fallbackRefs.push({ minutes: last.minutes + 30, price: last.price });
    renderFallbackRefs();
    paintBillingPreview();
  };
  if (refs.billingFallbackEngine) refs.billingFallbackEngine.addEventListener('change', onFallbackEngineChange);
  if (refs.billingFallbackMin) refs.billingFallbackMin.addEventListener('input', onFallbackMinInput);
  if (refs.billingFallbackRoundMode) refs.billingFallbackRoundMode.addEventListener('change', onFallbackRoundChange);
  if (refs.billingFallbackRoundStep) refs.billingFallbackRoundStep.addEventListener('change', onFallbackRoundChange);
  if (refs.billingFallbackRoundCustom) refs.billingFallbackRoundCustom.addEventListener('input', onFallbackMinInput);
  if (refs.billingFallbackRefsAdd) refs.billingFallbackRefsAdd.addEventListener('click', onFallbackRefsAdd);
  if (refs.billingFallbackRulesAdd) refs.billingFallbackRulesAdd.addEventListener('click', onFallbackRulesAdd);
  if (refs.billingFallbackAfterLast) refs.billingFallbackAfterLast.addEventListener('change', onFallbackAfterLastChange);
  if (refs.billingFallbackTest) refs.billingFallbackTest.addEventListener('click', onFallbackRulesTest);
  if (refs.billingFallback) refs.billingFallback.addEventListener('input', onBillingInput);
  if (refs.billingTolerance) refs.billingTolerance.addEventListener('input', onBillingInput);
  if (refs.billingBlockSelect) refs.billingBlockSelect.addEventListener('change', onBillingInput);
  if (refs.billingCustom) refs.billingCustom.addEventListener('input', onBillingInput);
  if (refs.billingSave) refs.billingSave.addEventListener('click', onBillingSave);
  syncBillingCustomVisibility();

  const onRulesEngineChange = () => syncRulesEditor();
  const onRulesAdd = () => addRule();
  const onRulesTest = () => { testRulesCost(); };
  const onRulesSave = () => { saveRules(); };
  const onRulesTplEach = () => applyTemplate('each');
  const onRulesTplTiers = () => applyTemplate('tiers');
  if (refs.rulesEngine) refs.rulesEngine.addEventListener('change', onRulesEngineChange);
  if (refs.rulesAdd) refs.rulesAdd.addEventListener('click', onRulesAdd);
  if (refs.rulesTest) refs.rulesTest.addEventListener('click', onRulesTest);
  if (refs.rulesSave) refs.rulesSave.addEventListener('click', onRulesSave);
  if (refs.rulesTplEach) refs.rulesTplEach.addEventListener('click', onRulesTplEach);
  if (refs.rulesTplTiers) refs.rulesTplTiers.addEventListener('click', onRulesTplTiers);
  renderRulesTable();
  syncRulesEditor();

  root.addEventListener('click', onRootClick);

  try {
    await refreshAll();
  } catch (err) {
    simMessage(`No se pudieron cargar las tarifas: ${errorText(err)}`, 'err');
  }

  /* ── cleanup: cierra diálogo, quita listeners y corta estado ───────────── */

  return function cleanup() {
    state.disposed = true;
    root.removeEventListener('click', onRootClick);
    if (refs.simGroup) refs.simGroup.removeEventListener('change', onSimGroupChange);
    for (const item of simQuickHandlers) item.button.removeEventListener('click', item.handler);
    refs.quickTimeAdd?.removeEventListener('click', onQuickTimeAdd);
    refs.quickAmountAdd?.removeEventListener('click', onQuickAmountAdd);
    refs.quickReset?.removeEventListener('click', onQuickReset);
    refs.quickSave?.removeEventListener('click', onQuickSave);
    if (refs.billingFallbackEngine) refs.billingFallbackEngine.removeEventListener('change', onFallbackEngineChange);
    if (refs.billingFallbackMin) refs.billingFallbackMin.removeEventListener('input', onFallbackMinInput);
    if (refs.billingFallbackRoundMode) refs.billingFallbackRoundMode.removeEventListener('change', onFallbackRoundChange);
    if (refs.billingFallbackRoundStep) refs.billingFallbackRoundStep.removeEventListener('change', onFallbackRoundChange);
    if (refs.billingFallbackRoundCustom) refs.billingFallbackRoundCustom.removeEventListener('input', onFallbackMinInput);
    if (refs.billingFallbackRefsAdd) refs.billingFallbackRefsAdd.removeEventListener('click', onFallbackRefsAdd);
    if (refs.billingFallbackRulesAdd) refs.billingFallbackRulesAdd.removeEventListener('click', onFallbackRulesAdd);
    if (refs.billingFallbackAfterLast) refs.billingFallbackAfterLast.removeEventListener('change', onFallbackAfterLastChange);
    if (refs.billingFallbackTest) refs.billingFallbackTest.removeEventListener('click', onFallbackRulesTest);
    if (refs.billingFallback) refs.billingFallback.removeEventListener('input', onBillingInput);
    if (refs.billingTolerance) refs.billingTolerance.removeEventListener('input', onBillingInput);
    if (refs.billingBlockSelect) refs.billingBlockSelect.removeEventListener('change', onBillingInput);
    if (refs.billingCustom) refs.billingCustom.removeEventListener('input', onBillingInput);
    if (refs.billingSave) refs.billingSave.removeEventListener('click', onBillingSave);
    if (refs.rulesEngine) refs.rulesEngine.removeEventListener('change', onRulesEngineChange);
    if (refs.rulesAdd) refs.rulesAdd.removeEventListener('click', onRulesAdd);
    if (refs.rulesTest) refs.rulesTest.removeEventListener('click', onRulesTest);
    if (refs.rulesSave) refs.rulesSave.removeEventListener('click', onRulesSave);
    if (refs.rulesTplEach) refs.rulesTplEach.removeEventListener('click', onRulesTplEach);
    if (refs.rulesTplTiers) refs.rulesTplTiers.removeEventListener('click', onRulesTplTiers);
    if (state.dialog) {
      try { state.dialog.close(false); } catch (_err) { /* ya cerrado */ }
      state.dialog = null;
    }
    state.groups = [];
    state.tiers = [];
    state.stations = null;
    state.stationsPromise = null;
    state.loaded = {};
  };
}

async function initPointsCard(ctx, root) {
  const valueInput = root.querySelector('#tar-points-value');
  const saveBtn = root.querySelector('#tar-points-save');
  const status = root.querySelector('#tar-points-status');
  if (!valueInput || !saveBtn) return;

  try {
    const cfg = await ctx.api.get('/config/');
    valueInput.value = String(cfg.points_value ?? '0.50');
    const sym = cfg.currency_symbol || '$';
    if (status) status.textContent = `Ahora: 1 punto = ${sym}${valueInput.value}`;
  } catch (err) {
    if (status) status.textContent = 'No se pudo leer la configuración.';
  }

  const goNiveles = root.querySelector('#tar-points-go-niveles');
  if (goNiveles) {
    goNiveles.addEventListener('click', () => {
      const tab = root.querySelector('[data-tab="niveles"]');
      if (tab) tab.click();
    });
  }

  saveBtn.addEventListener('click', async () => {
    const value = Number(valueInput.value);
    if (!Number.isFinite(value) || value < 0) {
      if (status) status.textContent = 'Valor del punto inválido.';
      return;
    }
    saveBtn.disabled = true;
    try {
      await ctx.api.post('/config/bulk', { items: { points_value: value.toFixed(2) } });
      if (status) status.textContent = `Guardado: 1 punto = ${value.toFixed(2)}. La ganancia se configura en Niveles.`;
    } catch (err) {
      if (status) status.textContent = `No se pudo guardar: ${err.message}`;
    } finally {
      saveBtn.disabled = false;
    }
  });
}
