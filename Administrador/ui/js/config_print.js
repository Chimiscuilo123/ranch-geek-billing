// ============================================================================
// config_print.js — pestaña Configuración → Impresión del admin web.
//
// La monta config.js:  import('./config_print.js').then(mod => mod.mount(host, ctx))
// y usa el retorno como cleanup(). Por eso `mount` es SÍNCRONA: pinta el shell,
// dispara la carga en segundo plano y devuelve el cleanup inmediatamente.
//
// Claves de configuración (todas JSON-string; se guardan con JSON.stringify):
//   print_general   {enabled, analyze_color_intensity, count_grayscale_as_color,
//                    skip_blank_pages, analysis_precision, rounding_mode,
//                    minimum_charge, operator_approval}
//   print_advanced  {min_color_percent, high_coverage_threshold,
//                    high_coverage_surcharge, duplex_surcharge,
//                    special_paper_surcharge, exclude_blank_pages, sheet_rules[]}
//   print_printers  [{name, internal_name, type, active, default}]
//   print_tariffs   {<internal_name>: {black: [regla...], color: [regla...]}}
//                    regla = {name, max_percent, price, paper_type, size, active}
//   print_history   [{user, pc, document, printer, pages, cost, date, operator, status}]
//                    (solo lectura)
//
// Semántica de tarifas (shared/print_system.py::select_tariff): dentro de cada
// modo (black/color) se toman solo las reglas activas, se ordenan por
// max_percent ascendente y se usa la primera regla cuyo max_percent cubra la
// cobertura de la página; si ninguna cubre, se usa la de mayor max_percent.
// Sobre el precio se suman los recargos de alta cobertura / duplex / papel
// especial y al final se aplica minimum_charge.
//
// Reglas de UI: solo tokens CSS, prefijo cfg-pr-, sin innerHTML con datos,
// dinero con ctx.fmt.money, confirmación antes de eliminar, guardado con UN
// solo POST /config/bulk y únicamente las claves cambiadas.
// ============================================================================

const DEFAULT_GENERAL = {
  enabled: true,
  analyze_color_intensity: true,
  count_grayscale_as_color: false,
  skip_blank_pages: true,
  analysis_precision: 'Alta',
  rounding_mode: '0.50',
  minimum_charge: 2.0,
  operator_approval: true,
};

const DEFAULT_ADVANCED = {
  min_color_percent: 18,
  high_coverage_threshold: 72,
  high_coverage_surcharge: 2.5,
  duplex_surcharge: 1.0,
  special_paper_surcharge: 3.0,
  exclude_blank_pages: true,
  sheet_rules: [
    { size: 'A4', paper_type: 'Bond 75g', multiplier: 1.0 },
    { size: 'Carta', paper_type: 'Bond 75g', multiplier: 1.0 },
    { size: 'Oficio', paper_type: 'Bond 90g', multiplier: 1.35 },
    { size: 'A3', paper_type: 'Couché', multiplier: 1.8 },
  ],
};

const DEFAULT_PRINTERS = [
  {
    name: 'HP LaserJet Pro M404',
    internal_name: 'printer_hplj_m404',
    type: 'Láser monocromática',
    active: true,
    default: true,
  },
  {
    name: 'Epson EcoTank L6270',
    internal_name: 'printer_eps_l6270',
    type: 'Inyección color',
    active: true,
    default: false,
  },
  {
    name: 'Brother HL-L8360CDW',
    internal_name: 'printer_brother_color',
    type: 'Láser color',
    active: false,
    default: false,
  },
];

const DEFAULT_TARIFFS = {
  printer_hplj_m404: {
    black: [
      { name: 'B/N Baja cobertura', max_percent: 20, price: 2.5, paper_type: 'Bond 75g', size: 'A4', active: true },
      { name: 'B/N Media cobertura', max_percent: 55, price: 3.5, paper_type: 'Bond 75g', size: 'Carta', active: true },
      { name: 'B/N Alta cobertura', max_percent: 100, price: 5.0, paper_type: 'Bond 90g', size: 'Oficio', active: true },
    ],
    color: [
      { name: 'Color soporte', max_percent: 30, price: 5.5, paper_type: 'Bond 75g', size: 'A4', active: true },
      { name: 'Color foto ligera', max_percent: 65, price: 7.0, paper_type: 'Bond 90g', size: 'Carta', active: true },
      { name: 'Color cobertura alta', max_percent: 100, price: 9.5, paper_type: 'Couché', size: 'A4', active: true },
    ],
  },
  printer_eps_l6270: {
    black: [
      { name: 'Eco B/N', max_percent: 40, price: 2.0, paper_type: 'Bond 75g', size: 'Carta', active: true },
      { name: 'B/N precisión', max_percent: 100, price: 3.2, paper_type: 'Bond 90g', size: 'Oficio', active: true },
    ],
    color: [
      { name: 'Color estándar', max_percent: 45, price: 4.8, paper_type: 'Bond 75g', size: 'A4', active: true },
      { name: 'Color intenso', max_percent: 100, price: 6.8, paper_type: 'Fotográfico', size: 'A4', active: true },
    ],
  },
};

const DEFAULT_HISTORY = [
  {
    user: 'gamer01', pc: 'PC-03', document: 'reglamento_torneo.pdf',
    printer: 'HP LaserJet Pro M404', pages: 4, cost: 14.0,
    date: '2026-03-20 19:42', operator: 'Caja 1', status: 'Aprobada',
  },
  {
    user: 'lucia', pc: 'PC-08', document: 'tarea_historia.docx',
    printer: 'Epson EcoTank L6270', pages: 7, cost: 31.6,
    date: '2026-03-20 18:15', operator: 'Admin', status: 'Impresa',
  },
  {
    user: 'invitado', pc: 'PC-01', document: 'curriculum.pdf',
    printer: 'HP LaserJet Pro M404', pages: 2, cost: 7.0,
    date: '2026-03-20 16:58', operator: 'Caja 2', status: 'Pendiente',
  },
];

const TABS = [
  { key: 'general', label: 'General' },
  { key: 'advanced', label: 'Avanzado' },
  { key: 'printers', label: 'Impresoras' },
  { key: 'tariffs', label: 'Tarifas' },
  { key: 'history', label: 'Historial' },
];

const PRECISION_OPTIONS = ['Alta', 'Media', 'Baja'];
const ROUNDING_OPTIONS = ['0.10', '0.25', '0.50', '1.00'];
const MODES = [
  { key: 'black', label: 'B/N', hint: 'Tarifas para impresión en negro.' },
  { key: 'color', label: 'Color', hint: 'Tarifas para impresión a color.' },
];

const STYLE_HREF = 'css/config_print.css';

/* ─────────────────────────────────────────────────────────── utilidades ── */

const toStr = (value) => (value === undefined || value === null ? '' : String(value));

const toNum = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const clone = (value) => JSON.parse(JSON.stringify(value));

/** Crea un nodo. Nunca innerHTML: así los datos del servidor no inyectan HTML. */
function el(tag, options = {}, children = []) {
  const node = document.createElement(tag);
  if (options.class) node.className = options.class;
  if (options.text !== undefined) node.textContent = toStr(options.text);
  if (options.hidden === true) node.hidden = true;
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

/** Inyecta la hoja de estilos del módulo una sola vez (config.js no la carga). */
function ensureStylesheet() {
  try {
    if (!document || !document.head) return;
    if (document.querySelector(`link[data-module="config_print"]`)) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = STYLE_HREF;
    link.dataset.module = 'config_print';
    document.head.appendChild(link);
  } catch (err) {
    console.warn('[config_print] no se pudo inyectar el CSS', err);
  }
}

function parseJson(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return clone(fallback);
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return clone(fallback);
  }
}

/** Normaliza un objeto de configuración: defaults + valores del server. */
function parseObjectWithDefaults(raw, defaults) {
  const parsed = parseJson(raw, null);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return clone(defaults);
  return { ...clone(defaults), ...parsed };
}

function slugify(value) {
  return toStr(value)
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
}

function normalizeRule(raw) {
  const rule = raw && typeof raw === 'object' ? raw : {};
  return {
    name: toStr(rule.name).trim() || 'Regla',
    max_percent: clamp(round2(toNum(rule.max_percent, 100)), 0, 100),
    price: round2(Math.max(0, toNum(rule.price, 0))),
    paper_type: toStr(rule.paper_type).trim() || 'Bond 75g',
    size: toStr(rule.size).trim() || 'A4',
    active: rule.active !== false,
  };
}

function normalizeRules(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((rule) => rule && typeof rule === 'object').map(normalizeRule);
}

function normalizePrinters(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  const seen = new Set();
  let hasDefault = false;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const name = toStr(item.name).trim();
    let internal = toStr(item.internal_name).trim();
    if (!name) continue;
    if (!internal) internal = slugify(name);
    const key = internal.toLowerCase();
    if (!internal || seen.has(key)) continue;
    seen.add(key);
    let isDefault = Boolean(item.default);
    if (isDefault && hasDefault) isDefault = false;
    if (isDefault) hasDefault = true;
    out.push({
      name,
      internal_name: internal,
      type: toStr(item.type).trim() || 'Genérica',
      active: item.active !== false,
      default: isDefault,
    });
  }
  if (!out.length) {
    const fallback = clone(DEFAULT_PRINTERS);
    for (let i = 1; i < fallback.length; i += 1) fallback[i].default = false;
    return fallback;
  }
  return out;
}

function normalizeTariffs(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const [key, value] of Object.entries(source)) {
    if (!key) continue;
    const modes = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    out[String(key)] = {
      black: normalizeRules(modes.black),
      color: normalizeRules(modes.color),
    };
  }
  return out;
}

function normalizeHistory(raw) {
  const list = Array.isArray(raw) ? raw : [];
  return list
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      user: toStr(item.user),
      pc: toStr(item.pc),
      document: toStr(item.document),
      printer: toStr(item.printer),
      pages: Math.max(0, Math.trunc(toNum(item.pages, 0))),
      cost: round2(toNum(item.cost, 0)),
      date: toStr(item.date),
      operator: toStr(item.operator),
      status: toStr(item.status),
    }));
}

/* Convierte un trabajo de la tabla `print_jobs` (backend) a la fila del historial. */
function jobToHistoryRow(job) {
  const STATUS_LABEL = {
    printed: 'Impresa',
    pending: 'Pendiente',
    failed: 'Falló',
    cancelled: 'Cancelada',
  };
  const raw = toStr(job && job.status).toLowerCase();
  return {
    user: toStr(job && job.client_name) || 'Mostrador',
    pc: toStr(job && job.station_name),
    document: toStr(job && job.filename),
    printer: toStr(job && job.printer),
    pages: Math.max(0, Math.trunc(toNum(job && job.pages, 0))),
    cost: round2(toNum(job && job.total, 0)),
    date: toStr(job && job.created_at),
    operator: toStr(job && job.approved_by) || '—',
    status: STATUS_LABEL[raw] || (job && job.status) || '',
  };
}

function normalizeAdvanced(raw) {  const merged = parseObjectWithDefaults(raw, DEFAULT_ADVANCED);
  const rules = Array.isArray(merged.sheet_rules) ? merged.sheet_rules : [];
  return {
    min_color_percent: clamp(round2(toNum(merged.min_color_percent, 18)), 0, 100),
    high_coverage_threshold: clamp(round2(toNum(merged.high_coverage_threshold, 72)), 0, 100),
    high_coverage_surcharge: round2(Math.max(0, toNum(merged.high_coverage_surcharge, 0))),
    duplex_surcharge: round2(Math.max(0, toNum(merged.duplex_surcharge, 0))),
    special_paper_surcharge: round2(Math.max(0, toNum(merged.special_paper_surcharge, 0))),
    exclude_blank_pages: merged.exclude_blank_pages !== false,
    sheet_rules: rules
      .filter((rule) => rule && typeof rule === 'object')
      .map((rule) => ({
        size: toStr(rule.size).trim() || 'A4',
        paper_type: toStr(rule.paper_type).trim() || 'Bond 75g',
        multiplier: round2(Math.max(0.01, toNum(rule.multiplier, 1))),
      })),
  };
}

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
  const wrap = (fn, fallback) => (value) => {
    if (typeof fn !== 'function') return fallback(value);
    try {
      const out = fn(value);
      return out === undefined || out === null ? fallback(value) : out;
    } catch {
      return fallback(value);
    }
  };
  return { money: wrap(provided.money, moneyFb) };
}

function errMsg(err) {
  if (!err) return 'Error desconocido';
  if (typeof err.detail === 'string' && err.detail.trim()) return err.detail;
  if (err.isOffline) return 'Sin conexión con el servidor';
  if (typeof err.message === 'string' && err.message.trim()) return err.message;
  return 'No se pudo completar la operación';
}

function toast(ctx, message, kind = 'info') {
  try {
    if (ctx && ctx.ui && typeof ctx.ui.toast === 'function') {
      ctx.ui.toast(String(message), kind);
      return;
    }
    if (ctx && typeof ctx.toast === 'function') {
      ctx.toast(String(message), kind);
      return;
    }
  } catch (err) {
    console.warn('[config_print] toast', err);
  }
  // Fallback mínimo: nunca romper por un aviso.
  try {
    let host = document.getElementById('toast-host');
    if (!host) {
      host = el('div', { attrs: { id: 'toast-host' } });
      document.body.appendChild(host);
    }
    const node = el('div', { class: `toast toast--${kind}`, text: String(message) });
    host.appendChild(node);
    setTimeout(() => {
      node.classList.add('dying');
      setTimeout(() => node.remove(), 220);
    }, 4200);
  } catch {
    /* sin DOM: se descarta */
  }
}

async function askConfirm(ctx, options) {
  const opts = options || {};
  try {
    if (ctx && ctx.ui && typeof ctx.ui.confirm === 'function') {
      return (await ctx.ui.confirm(opts)) !== false;
    }
    if (ctx && typeof ctx.confirm === 'function') {
      return (await ctx.confirm(opts)) !== false;
    }
  } catch (err) {
    console.warn('[config_print] confirm', err);
  }
  return true;
}

function modalBusy(bodyEl, busy) {
  try {
    const dialog = bodyEl && bodyEl.closest ? bodyEl.closest('.dialog') : null;
    if (!dialog) return;
    dialog.querySelectorAll('.dialog__foot .btn').forEach((btn) => {
      btn.disabled = Boolean(busy);
    });
  } catch {
    /* noop */
  }
}

/** Modal local con el mismo contrato que ctx.ui.modal ({close, body, foot}). */
function localModal({ title, subtitle, width, build, actions = [] }, closers) {
  const host = document.getElementById('overlay-host') || document.body;
  const previousFocus = document.activeElement;

  const overlay = el('div', { class: 'overlay' });
  const dialog = el('div', { class: 'dialog', attrs: { role: 'dialog', 'aria-modal': 'true' } });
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
    closers.delete(close);
    document.removeEventListener('keydown', onKey, true);
    if (previousFocus && typeof previousFocus.focus === 'function') {
      try { previousFocus.focus(); } catch { /* nodo eliminado */ }
    }
  };
  closers.add(close);
  closeBtn.addEventListener('click', close);

  const onKey = (ev) => {
    if (ev.key === 'Escape') { ev.preventDefault(); close(); }
  };

  actions.forEach((action) => {
    const kind = action.kind ? `btn--${action.kind}` : '';
    foot.appendChild(el('button', {
      class: `btn ${kind}`.trim(),
      text: action.label || 'Aceptar',
      attrs: { type: 'button' },
      on: {
        click: () => {
          try {
            const result = action.onClick ? action.onClick(close) : undefined;
            if (result === false) return;
            if (result && typeof result.catch === 'function') result.catch(() => {});
          } catch (err) {
            console.error('[config_print] modal action', err);
          }
        },
      },
    }));
  });

  overlay.appendChild(dialog);
  host.appendChild(overlay);
  document.addEventListener('keydown', onKey, true);
  overlay.addEventListener('click', (ev) => { if (ev.target === overlay) close(); });

  try { build(body, close); } catch (err) { console.error('[config_print] modal build', err); }
  return { close, body, foot };
}

function openModal(ctx, options, closers) {
  try {
    if (ctx && ctx.ui && typeof ctx.ui.modal === 'function') {
      const ref = ctx.ui.modal(options);
      if (ref && ref.body) {
        if (typeof ref.close === 'function') closers.add(ref.close);
        return ref.body;
      }
      if (ref && ref.nodeType === 1) return ref;
    }
  } catch (err) {
    console.error('[config_print] ctx.ui.modal falló, se usa el modal local', err);
  }
  return localModal(options, closers).body;
}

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

/* ───────────────────────────────────────────────────── montar módulo ── */

export function mount(root, ctx) {
  if (!root) return function cleanup() {};
  ensureStylesheet();

  const canEdit = (() => {
    try {
      const auth = ctx && ctx.auth;
      if (!auth) return true;
      if (auth.isMaster) return true;
      if (typeof auth.has === 'function') return Boolean(auth.has('configuracion'));
      return true;
    } catch {
      return true;
    }
  })();

  const state = {
    alive: true,
    loading: true,
    saving: false,
    error: '',
    saveError: '',
    canEdit,
    activeTab: 'general',
    selectedPrinter: '',
    historySearch: '',
    data: {
      general: clone(DEFAULT_GENERAL),
      advanced: clone(DEFAULT_ADVANCED),
      printers: clone(DEFAULT_PRINTERS),
      tariffs: normalizeTariffs(DEFAULT_TARIFFS),
      history: clone(DEFAULT_HISTORY),
    },
    snap: {},
    fmt: makeFmt(ctx),
    listeners: [],
    timers: [],
    dialogClosers: new Set(),
  };

  /* ── helpers de ciclo de vida ── */

  function on(elem, type, handler, options) {
    if (!elem) return;
    elem.addEventListener(type, handler, options);
    state.listeners.push(() => elem.removeEventListener(type, handler, options));
  }

  function later(fn, ms) {
    const timer = setTimeout(() => {
      state.timers = state.timers.filter((t) => t !== timer);
      if (state.alive) fn();
    }, ms);
    state.timers.push(timer);
    return timer;
  }

  function setText(node, value) {
    if (node) node.textContent = value === undefined || value === null ? '' : String(value);
  }

  function setHidden(node, hidden) {
    if (!node) return;
    node.hidden = Boolean(hidden);
    node.classList.toggle('hidden', Boolean(hidden));
  }

  function snapshotOf(data) {
    return JSON.stringify({
      general: data.general,
      advanced: data.advanced,
      printers: data.printers,
      tariffs: data.tariffs,
    });
  }

  function isDirty() {
    return snapshotOf(state.data) !== state.snap.serialized;
  }

  /* ── shell ────────────────────────────────────────────────────────────── */

  const wrap = el('div', { class: 'cfg-pr' });

  const statusChip = el('span', {
    class: 'cfg-status cfg-pr-status',
    text: canEdit ? 'Cargando…' : 'Solo lectura',
    attrs: { 'data-state': canEdit ? 'saving' : 'clean', role: 'status', id: 'cfg-pr-status' },
  });

  const reloadBtn = el('button', {
    class: 'btn btn--sm',
    text: 'Recargar',
    attrs: { type: 'button', id: 'cfg-pr-reload', title: 'Volver a leer la configuración del servidor' },
  });

  const saveBtn = el('button', {
    class: 'btn btn--primary',
    text: 'Guardar cambios',
    attrs: { type: 'button', id: 'cfg-pr-save' },
  });

  const errorBanner = el('div', { class: 'cfg-error cfg-pr-error', attrs: { role: 'alert', id: 'cfg-pr-error' }, hidden: true });
  const errorText = el('p', { class: 'cfg-error__text' });
  const errorRetry = el('button', { class: 'btn btn--sm', text: 'Reintentar', attrs: { type: 'button', id: 'cfg-pr-error-retry' } });
  errorBanner.appendChild(errorText);
  errorBanner.appendChild(errorRetry);

  const tabsBar = el('div', { class: 'cfg-pr-tabs', attrs: { role: 'tablist', 'aria-label': 'Secciones de impresión', id: 'cfg-pr-tabs' } });
  const tabButtons = new Map();
  for (const tab of TABS) {
    const btn = el('button', {
      class: 'cfg-pr-tab',
      text: tab.label,
      attrs: {
        type: 'button',
        role: 'tab',
        id: `cfg-pr-tab-${tab.key}`,
        'aria-selected': 'false',
        'aria-controls': `cfg-pr-panel-${tab.key}`,
        'data-print-tab': tab.key,
      },
      on: { click: () => activateTab(tab.key) },
    });
    tabButtons.set(tab.key, btn);
    tabsBar.appendChild(btn);
  }

  const panelsHost = el('div', { class: 'cfg-pr-panels', attrs: { id: 'cfg-pr-panels' } });
  const panels = new Map();
  for (const tab of TABS) {
    const panel = el('section', {
      class: 'cfg-pr-panel',
      attrs: {
        role: 'tabpanel',
        id: `cfg-pr-panel-${tab.key}`,
        'aria-labelledby': `cfg-pr-tab-${tab.key}`,
        'data-print-panel': tab.key,
      },
      hidden: true,
    });
    panels.set(tab.key, panel);
    panelsHost.appendChild(panel);
  }

  const savebar = el('div', { class: 'cfg-savebar cfg-pr-savebar', attrs: { id: 'cfg-pr-savebar' } }, [
    el('span', { class: 'cfg-hint cfg-pr-hint', text: 'Solo se envían las claves que cambiaron.' }),
    el('div', { class: 'spacer' }),
    statusChip,
    reloadBtn,
    saveBtn,
  ]);

  wrap.appendChild(el('header', { class: 'cfg-pr-head' }, [
    el('div', { class: 'cfg-pr-head__text' }, [
      el('h3', { text: 'Impresión' }),
      el('p', {
        class: 'cfg-hint',
        text: 'Análisis de cobertura, recargos, impresoras, tarifas por tramo e historial de trabajos.',
      }),
    ]),
  ]));
  wrap.appendChild(errorBanner);
  wrap.appendChild(tabsBar);
  wrap.appendChild(panelsHost);
  wrap.appendChild(savebar);

  root.textContent = '';
  root.appendChild(wrap);

  /* ── estado visual ── */

  function setStatus(text, dataState) {
    setText(statusChip, text);
    statusChip.setAttribute('data-state', dataState || 'clean');
  }

  function refreshStatus() {
    if (state.loading) {
      setStatus('Cargando…', 'saving');
    } else if (state.error) {
      setStatus('Error al cargar', 'error');
    } else if (state.saveError) {
      setStatus('Error al guardar', 'error');
    } else if (!state.canEdit) {
      setStatus('Solo lectura (sin permiso)', 'clean');
    } else if (state.saving) {
      setStatus('Guardando…', 'saving');
    } else if (isDirty()) {
      setStatus('Cambios sin guardar', 'dirty');
    } else {
      setStatus('Sin cambios', 'clean');
    }
    const disabled = !state.canEdit || state.saving || state.loading || Boolean(state.error) || !isDirty();
    saveBtn.disabled = disabled;
    setText(saveBtn, state.saving ? 'Guardando…' : 'Guardar cambios');
    reloadBtn.disabled = state.loading || state.saving;
  }

  function applyReadonly(scope) {
    if (!scope) return;
    // Se consulta por etiqueta (no por selector con comas) para ser robusto.
    for (const tag of ['input', 'select', 'textarea', 'button']) {
      scope.querySelectorAll(tag).forEach((control) => {
        if (control.dataset && control.dataset.printTabJump === '1') return;
        control.disabled = true;
      });
    }
  }

  /* ── carga ────────────────────────────────────────────────────────────── */

  async function load() {
    state.loading = true;
    state.error = '';
    state.saveError = '';
    refreshStatus();
    setHidden(errorBanner, true);
    try {
      const config = await ctx.api.get('/config/');
      if (!state.alive) return;
      const cfg = config && typeof config === 'object' ? config : {};
      state.data = {
        general: parseObjectWithDefaults(cfg.print_general, DEFAULT_GENERAL),
        advanced: normalizeAdvanced(cfg.print_advanced),
        printers: normalizePrinters(parseJson(cfg.print_printers, DEFAULT_PRINTERS)),
        tariffs: normalizeTariffs(parseJson(cfg.print_tariffs, DEFAULT_TARIFFS)),
        history: normalizeHistory(parseJson(cfg.print_history, DEFAULT_HISTORY)),
      };
      // Historial REAL: la tabla print_jobs del backend (trabajos reportados por
      // el cliente) tiene prioridad sobre la clave legacy `print_history`.
      try {
        const rawJobs = await ctx.api.get('/print/jobs?limit=100');
        const jobs = Array.isArray(rawJobs)
          ? rawJobs
          : (rawJobs && Array.isArray(rawJobs.jobs) ? rawJobs.jobs : []);
        if (jobs.length) state.data.history = normalizeHistory(jobs.map(jobToHistoryRow));
      } catch (err) {
        // server sin el router /print (versión anterior): se usa la clave de config
        console.info('[cfg-print] historial legacy (print_history)');
      }
      // Tipos/precisión válidos (por si el server trae algo raro).
      if (!PRECISION_OPTIONS.includes(state.data.general.analysis_precision)) {
        state.data.general.analysis_precision = DEFAULT_GENERAL.analysis_precision;
      }
      if (!ROUNDING_OPTIONS.includes(String(state.data.general.rounding_mode))) {
        state.data.general.rounding_mode = DEFAULT_GENERAL.rounding_mode;
      }
      state.data.general.minimum_charge = round2(Math.max(0, toNum(state.data.general.minimum_charge, 0)));
      ensureDefaultPrinter();
      if (!state.selectedPrinter || !state.data.printers.some((p) => p.internal_name === state.selectedPrinter)) {
        state.selectedPrinter = state.data.printers[0] ? state.data.printers[0].internal_name : '';
      }
      state.loading = false;
      state.error = '';
      state.snap = { serialized: snapshotOf(state.data) };
      renderAll();
    } catch (err) {
      if (!state.alive) return;
      state.loading = false;
      state.error = errMsg(err);
      setText(errorText, `No se pudo cargar la configuración de impresión: ${state.error}`);
      setHidden(errorBanner, false);
      renderAll();
      toast(ctx, `No se pudo cargar Impresión: ${state.error}`, 'err');
    } finally {
      if (state.alive) refreshStatus();
    }
  }

  function ensureDefaultPrinter() {
    const printers = state.data.printers;
    if (!printers.length) return;
    const defaults = printers.filter((p) => p.default);
    if (defaults.length === 1) return;
    if (defaults.length > 1) {
      printers.forEach((p, index) => { p.default = index === printers.indexOf(defaults[0]); });
      return;
    }
    printers.forEach((p, index) => { p.default = index === 0; });
  }

  /* ── render: sub-pestañas ─────────────────────────────────────────────── */

  function activateTab(key, focus = false) {
    if (!panels.has(key)) return;
    state.activeTab = key;
    for (const [tabKey, btn] of tabButtons.entries()) {
      const active = tabKey === key;
      btn.classList.toggle('cfg-pr-tab--active', active);
      btn.setAttribute('aria-selected', String(active));
      btn.tabIndex = active ? 0 : -1;
      if (active && focus) {
        try { btn.focus(); } catch { /* noop */ }
      }
    }
    for (const [panelKey, panel] of panels.entries()) setHidden(panel, panelKey !== key);
    renderTab(key);
  }

  function renderTab(key) {
    const panel = panels.get(key);
    if (!panel) return;
    if (state.loading) {
      panel.textContent = '';
      panel.appendChild(el('div', { class: 'cfg-loading cfg-pr-loading' }, [
        el('span', { class: 'cfg-pr-spinner', attrs: { 'aria-hidden': 'true' } }),
        el('span', { text: 'Cargando configuración de impresión…' }),
      ]));
      return;
    }
    if (state.error) {
      panel.textContent = '';
      panel.appendChild(emptyState('No se pudo cargar la configuración', state.error));
      return;
    }
    if (key === 'general') renderGeneral(panel);
    else if (key === 'advanced') renderAdvanced(panel);
    else if (key === 'printers') renderPrinters(panel);
    else if (key === 'tariffs') renderTariffs(panel);
    else if (key === 'history') renderHistory(panel);
    if (!state.canEdit) applyReadonly(panel);
  }

  function renderAll() {
    if (state.loading || state.error) {
      for (const key of TABS.map((tab) => tab.key)) renderTab(key);
      refreshStatus();
      return;
    }
    // Las demás pestañas se renderizan al activarse; se limpian para no mostrar datos viejos.
    for (const [key, panel] of panels.entries()) {
      if (key !== state.activeTab) panel.textContent = '';
    }
    activateTab(state.activeTab);
    refreshStatus();
  }

  /* ── controles genéricos ──────────────────────────────────────────────── */

  function fieldWrap(labelText, control, hint) {
    const id = control.getAttribute('id') || '';
    const wrapEl = el('div', { class: 'field cfg-pr-field' }, [
      el('label', { text: labelText, attrs: id ? { for: id } : {} }),
      control,
      hint ? el('span', { class: 'cfg-pr-hint', text: hint }) : null,
    ]);
    return wrapEl;
  }

  let fieldSeq = 0;
  function nextId(prefix) {
    fieldSeq += 1;
    return `cfg-pr-${prefix}-${fieldSeq}`;
  }

  function checkControl(checked, onChange) {
    const input = el('input', { class: 'cfg-pr-check', attrs: { type: 'checkbox' } });
    input.checked = Boolean(checked);
    input.addEventListener('change', () => {
      onChange(Boolean(input.checked));
      refreshStatus();
    });
    return input;
  }

  function checkField(label, hint, checked, onChange) {
    const input = checkControl(checked, onChange);
    const id = nextId('chk');
    input.id = id;
    return el('div', { class: 'cfg-pr-switch' }, [
      el('label', { class: 'cfg-pr-switch__label', attrs: { for: id } }, [
        input,
        el('span', { text: label }),
      ]),
      hint ? el('span', { class: 'cfg-pr-hint', text: hint }) : null,
    ]);
  }

  function selectControl(options, value, onChange) {
    const select = el('select', { class: 'input cfg-select cfg-pr-input' });
    const id = nextId('sel');
    select.id = id;
    for (const option of options) {
      const opt = el('option', { text: option, attrs: { value: option } });
      if (String(option) === String(value)) opt.selected = true;
      select.appendChild(opt);
    }
    select.value = String(value);
    select.addEventListener('change', () => {
      onChange(select.value);
      refreshStatus();
    });
    select.dataset.id = id;
    return select;
  }

  function numberControl(value, { min = 0, max = 100, step = 1, decimals = 2 } = {}, onChange) {
    const input = el('input', {
      class: 'input cfg-pr-input',
      attrs: { type: 'number', min: String(min), max: String(max), step: String(step), inputmode: 'decimal' },
    });
    input.id = nextId('num');
    input.value = String(round2(value));
    input.addEventListener('change', () => {
      const parsed = toNum(input.value, min);
      const normalized = round2(clamp(parsed, min, max));
      input.value = String(normalized);
      onChange(normalized);
      refreshStatus();
    });
    void decimals;
    return input;
  }

  function textControl(value, { placeholder = '', maxLength = 120 } = {}, onChange) {
    const input = el('input', {
      class: 'input cfg-pr-input',
      attrs: { type: 'text', maxlength: String(maxLength), placeholder, autocomplete: 'off' },
    });
    input.id = nextId('txt');
    input.value = toStr(value);
    input.addEventListener('input', () => {
      onChange(input.value);
      refreshStatus();
    });
    return input;
  }

  function card(headTitle, headText) {
    const cardEl = el('section', { class: 'card cfg-card cfg-pr-card' });
    if (headTitle) {
      cardEl.appendChild(el('div', { class: 'cfg-card__head' }, [
        el('h3', { text: headTitle }),
        headText ? el('p', { text: headText }) : null,
      ]));
    }
    return cardEl;
  }

  function emptyState(title, text) {
    return el('div', { class: 'cfg-empty cfg-pr-empty' }, [
      el('p', { class: 'cfg-empty__title', text: title }),
      el('p', { class: 'cfg-empty__text', text: text || '' }),
    ]);
  }

  /* ── render: General ──────────────────────────────────────────────────── */

  function renderGeneral(panel) {
    panel.textContent = '';
    const general = state.data.general;

    const cardEl = card('Reglas generales', 'Cómo se analiza cada página y cómo se redondea el cobro.');
    const fields = el('div', { class: 'cfg-fields cfg-pr-fields' });

    fields.appendChild(checkField(
      'Impresión habilitada',
      'Si está apagada, el servicio de impresión no acepta trabajos.',
      Boolean(general.enabled),
      (value) => { general.enabled = value; },
    ));
    fields.appendChild(checkField(
      'Analizar intensidad de color',
      'Mide la cobertura real por página para elegir el tramo de tarifa.',
      Boolean(general.analyze_color_intensity),
      (value) => { general.analyze_color_intensity = value; },
    ));
    fields.appendChild(checkField(
      'Contar escala de grises como color',
      'Un documento gris con algo de color se cobra como color.',
      Boolean(general.count_grayscale_as_color),
      (value) => { general.count_grayscale_as_color = value; },
    ));
    fields.appendChild(checkField(
      'Omitir páginas en blanco',
      'Las páginas con 99 % o más de blanco no se cobran.',
      Boolean(general.skip_blank_pages),
      (value) => { general.skip_blank_pages = value; },
    ));
    fields.appendChild(checkField(
      'Aprobación del operador',
      'El operador confirma el trabajo antes de imprimir.',
      Boolean(general.operator_approval),
      (value) => { general.operator_approval = value; },
    ));

    fields.appendChild(fieldWrap(
      'Precisión del análisis',
      selectControl(PRECISION_OPTIONS, general.analysis_precision, (value) => {
        general.analysis_precision = value;
      }),
      'Más precisión = análisis más lento, pero con cobro más justo.',
    ));

    fields.appendChild(fieldWrap(
      'Redondeo del cobro',
      selectControl(ROUNDING_OPTIONS, general.rounding_mode, (value) => {
        general.rounding_mode = value;
      }),
      'Múltiplo al que se redondea el total del trabajo.',
    ));

    fields.appendChild(fieldWrap(
      'Cargo mínimo',
      numberControl(general.minimum_charge, { min: 0, max: 10099, step: '0.01' }, (value) => {
        general.minimum_charge = value;
      }),
      `Ningún trabajo se cobra por debajo de este monto (ahora ${state.fmt.money(general.minimum_charge)}).`,
    ));

    cardEl.appendChild(fields);
    panel.appendChild(cardEl);
  }

  /* ── render: Avanzado ─────────────────────────────────────────────────── */

  function renderAdvanced(panel) {
    panel.textContent = '';
    const advanced = state.data.advanced;

    const cardEl = card('Recargos y cobertura', 'Umbrales de color y recargos que se suman al precio por página.');
    const fields = el('div', { class: 'cfg-fields cfg-pr-fields' });

    fields.appendChild(fieldWrap(
      'Umbral mínimo de color (%)',
      numberControl(advanced.min_color_percent, { min: 0, max: 100, step: 1 }, (value) => {
        advanced.min_color_percent = value;
      }),
      'Por encima de este porcentaje de cobertura de color, la página se cobra como color.',
    ));
    fields.appendChild(fieldWrap(
      'Umbral de alta cobertura (%)',
      numberControl(advanced.high_coverage_threshold, { min: 0, max: 100, step: 1 }, (value) => {
        advanced.high_coverage_threshold = value;
      }),
      'Al superarlo se aplica el recargo de alta cobertura.',
    ));
    fields.appendChild(fieldWrap(
      'Recargo por alta cobertura',
      numberControl(advanced.high_coverage_surcharge, { min: 0, max: 10099, step: '0.01' }, (value) => {
        advanced.high_coverage_surcharge = value;
      }),
      `Se suma al precio de la página (${state.fmt.money(advanced.high_coverage_surcharge)}).`,
    ));
    fields.appendChild(fieldWrap(
      'Recargo por doble faz',
      numberControl(advanced.duplex_surcharge, { min: 0, max: 10099, step: '0.01' }, (value) => {
        advanced.duplex_surcharge = value;
      }),
      `Por página impresa a doble faz (${state.fmt.money(advanced.duplex_surcharge)}).`,
    ));
    fields.appendChild(fieldWrap(
      'Recargo por papel especial',
      numberControl(advanced.special_paper_surcharge, { min: 0, max: 10099, step: '0.01' }, (value) => {
        advanced.special_paper_surcharge = value;
      }),
      `Fotográfico, couché u otros (${state.fmt.money(advanced.special_paper_surcharge)}).`,
    ));
    fields.appendChild(checkField(
      'Excluir páginas en blanco',
      'Si la página no tiene contenido, no se incluye en el cálculo.',
      Boolean(advanced.exclude_blank_pages),
      (value) => { advanced.exclude_blank_pages = value; },
    ));

    cardEl.appendChild(fields);
    panel.appendChild(cardEl);

    // ── Reglas por hoja (multiplicador por tamaño/papel) ──
    const sheetCard = card('Reglas por hoja', 'Multiplicador que se aplica según tamaño y tipo de papel.');
    const tableWrap = el('div', { class: 'cfg-table-wrap cfg-pr-table-wrap' });
    const table = el('table', { class: 'cfg-pr-table' });
    table.appendChild(el('thead', {}, [
      el('tr', {}, [
        el('th', { text: 'Tamaño' }),
        el('th', { text: 'Tipo de papel' }),
        el('th', { class: 'cfg-pr-col-num', text: 'Multiplicador' }),
        el('th', { class: 'cfg-pr-col-act', text: '' }),
      ]),
    ]));
    const tbody = el('tbody');
    const rules = advanced.sheet_rules;

    if (!rules.length) {
      const emptyRow = el('tr');
      const cell = el('td', { class: 'cfg-pr-td-empty', attrs: { colspan: '4' } });
      cell.appendChild(el('span', { class: 'cfg-hint', text: 'Sin reglas por hoja. Se aplica el multiplicador 1.0.' }));
      emptyRow.appendChild(cell);
      tbody.appendChild(emptyRow);
    }

    rules.forEach((rule, index) => {
      const tr = el('tr');
      const sizeInput = textControl(rule.size, { placeholder: 'A4', maxLength: 32 }, (value) => {
        rule.size = value;
      });
      const paperInput = textControl(rule.paper_type, { placeholder: 'Bond 75g', maxLength: 48 }, (value) => {
        rule.paper_type = value;
      });
      const multInput = numberControl(rule.multiplier, { min: 0.01, max: 99, step: '0.01' }, (value) => {
        rule.multiplier = value;
      });
      multInput.classList.add('cfg-pr-input--num');

      tr.appendChild(el('td', {}, [sizeInput]));
      tr.appendChild(el('td', {}, [paperInput]));
      tr.appendChild(el('td', { class: 'cfg-pr-col-num' }, [multInput]));
      const actCell = el('td', { class: 'cfg-pr-col-act' });
      actCell.appendChild(el('button', {
        class: 'btn btn--sm btn--danger',
        text: '✕',
        attrs: { type: 'button', 'aria-label': `Eliminar regla ${rule.size} ${rule.paper_type}`, title: 'Eliminar regla' },
        on: {
          click: async () => {
            const ok = await askConfirm(ctx, {
              title: 'Eliminar regla de hoja',
              text: `¿Eliminar la regla ${rule.size} · ${rule.paper_type} (×${rule.multiplier})?`,
              ok: 'Eliminar',
              cancel: 'Cancelar',
            });
            if (!ok) return;
            rules.splice(index, 1);
            renderAdvanced(panel);
            refreshStatus();
          },
        },
      }));
      tr.appendChild(actCell);
      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    tableWrap.appendChild(table);
    sheetCard.appendChild(tableWrap);

    const actions = el('div', { class: 'cfg-pr-actions' });
    actions.appendChild(el('button', {
      class: 'btn btn--sm',
      text: '+ Agregar regla',
      attrs: { type: 'button' },
      on: {
        click: () => {
          advanced.sheet_rules.push({ size: 'A4', paper_type: 'Bond 75g', multiplier: 1 });
          renderAdvanced(panel);
          refreshStatus();
        },
      },
    }));
    sheetCard.appendChild(actions);
    panel.appendChild(sheetCard);
  }

  /* ── render: Impresoras ───────────────────────────────────────────────── */

  function printerByKey(key) {
    return state.data.printers.find((printer) => printer.internal_name === key) || null;
  }

  function renderPrinters(panel) {
    panel.textContent = '';
    const cardEl = card('Impresoras', 'Las impresoras activas reciben trabajos; la predeterminada se usa por defecto.');

    const toolbar = el('div', { class: 'cfg-pr-toolbar' });
    toolbar.appendChild(el('span', {
      class: 'cfg-hint',
      text: `${state.data.printers.length} impresora${state.data.printers.length === 1 ? '' : 's'} configurada${state.data.printers.length === 1 ? '' : 's'}.`,
    }));
    toolbar.appendChild(el('div', { class: 'spacer' }));
    const addBtn = el('button', {
      class: 'btn btn--sm btn--primary',
      text: '+ Agregar impresora',
      attrs: { type: 'button' },
      on: { click: () => openPrinterDialog(null) },
    });
    toolbar.appendChild(addBtn);
    cardEl.appendChild(toolbar);

    if (!state.data.printers.length) {
      cardEl.appendChild(emptyState('Sin impresoras configuradas', 'Agregá al menos una impresora para poder definir tarifas.'));
      panel.appendChild(cardEl);
      return;
    }

    const tableWrap = el('div', { class: 'cfg-table-wrap cfg-pr-table-wrap' });
    const table = el('table', { class: 'cfg-pr-table' });
    table.appendChild(el('thead', {}, [
      el('tr', {}, [
        el('th', { text: 'Nombre' }),
        el('th', { text: 'Identificador' }),
        el('th', { text: 'Tipo' }),
        el('th', { class: 'cfg-pr-col-check', text: 'Activa' }),
        el('th', { class: 'cfg-pr-col-check', text: 'Predeterminada' }),
        el('th', { class: 'cfg-pr-col-actions', text: 'Acciones' }),
      ]),
    ]));
    const tbody = el('tbody');
    for (const printer of state.data.printers) {
      const tr = el('tr');
      tr.appendChild(el('td', {}, [
        el('span', { class: 'cfg-pr-name', text: printer.name }),
      ]));
      tr.appendChild(el('td', {}, [
        el('span', { class: 'mono cfg-pr-internal', text: printer.internal_name }),
      ]));
      tr.appendChild(el('td', { class: 'muted', text: printer.type || '—' }));

      const activeCell = el('td', { class: 'cfg-pr-col-check' });
      const activeInput = el('input', { attrs: { type: 'checkbox', 'aria-label': `Activar ${printer.name}` } });
      activeInput.checked = Boolean(printer.active);
      activeInput.addEventListener('change', () => {
        printer.active = Boolean(activeInput.checked);
        refreshStatus();
      });
      activeCell.appendChild(activeInput);
      tr.appendChild(activeCell);

      const defaultCell = el('td', { class: 'cfg-pr-col-check' });
      const defaultInput = el('input', { attrs: { type: 'radio', name: 'cfg-pr-default-printer', 'aria-label': `Predeterminada ${printer.name}` } });
      defaultInput.checked = Boolean(printer.default);
      defaultInput.addEventListener('change', () => {
        if (!defaultInput.checked) return;
        state.data.printers.forEach((other) => { other.default = other === printer; });
        renderPrinters(panel);
        refreshStatus();
      });
      defaultCell.appendChild(defaultInput);
      tr.appendChild(defaultCell);

      const actions = el('td', { class: 'cfg-pr-col-actions' });
      actions.appendChild(el('div', { class: 'cfg-row-actions' }, [
        el('button', {
          class: 'btn btn--sm',
          text: 'Editar',
          attrs: { type: 'button' },
          on: { click: () => openPrinterDialog(printer) },
        }),
        el('button', {
          class: 'btn btn--sm btn--danger',
          text: 'Eliminar',
          attrs: { type: 'button' },
          on: { click: () => deletePrinter(printer) },
        }),
      ]));
      tr.appendChild(actions);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    tableWrap.appendChild(table);
    cardEl.appendChild(tableWrap);

    const tariffKeys = Object.keys(state.data.tariffs);
    const orphan = tariffKeys.filter((key) => !printerByKey(key));
    if (orphan.length) {
      cardEl.appendChild(el('p', {
        class: 'cfg-hint',
        text: `Hay ${orphan.length} juego(s) de tarifas de impresoras que ya no existen (${orphan.join(', ')}). Se conservan hasta que los borres manualmente en el servidor.`,
      }));
    }

    panel.appendChild(cardEl);
  }

  function openPrinterDialog(printer) {
    const editing = Boolean(printer);
    let bodyEl = null;
    const errorEl = el('div', { class: 'cfg-error cfg-pr-form-error', attrs: { role: 'alert' }, hidden: true });
    const values = {
      name: editing ? printer.name : '',
      internal_name: editing ? printer.internal_name : '',
      type: editing ? printer.type : '',
      active: editing ? Boolean(printer.active) : true,
      default: editing ? Boolean(printer.default) : state.data.printers.length === 0,
    };

    const nameInput = textControl(values.name, { placeholder: 'ej. HP LaserJet Pro M404', maxLength: 80 }, (value) => {
      values.name = value;
      if (!editing && !nameTouched) {
        values.internal_name = slugify(value);
        internalInput.value = values.internal_name;
      }
    });
    nameInput.id = nextId('printer-name');

    let nameTouched = false;
    const internalInput = textControl(values.internal_name, { placeholder: 'printer_hplj_m404', maxLength: 60 }, (value) => {
      values.internal_name = value;
    });
    internalInput.id = nextId('printer-internal');
    internalInput.addEventListener('input', () => { nameTouched = true; });

    const typeInput = textControl(values.type, { placeholder: 'ej. Láser monocromática', maxLength: 60 }, (value) => {
      values.type = value;
    });
    typeInput.id = nextId('printer-type');

    const activeField = el('div', { class: 'cfg-pr-switch' }, [
      el('label', { class: 'cfg-pr-switch__label' }, [
        checkControl(values.active, (value) => { values.active = value; }),
        el('span', { text: 'Impresora activa' }),
      ]),
    ]);
    const defaultField = el('div', { class: 'cfg-pr-switch' }, [
      el('label', { class: 'cfg-pr-switch__label' }, [
        checkControl(values.default, (value) => { values.default = value; }),
        el('span', { text: 'Predeterminada' }),
      ]),
    ]);

    const form = el('div', { class: 'cfg-form cfg-pr-form' }, [
      el('div', { class: 'cfg-form__row' }, [
        fieldWrap('Nombre *', nameInput, 'Nombre visible para el operador.'),
        fieldWrap('Identificador *', internalInput, 'Clave interna usada por las tarifas. Se guarda como string JSON.'),
      ]),
      el('div', { class: 'cfg-form__row' }, [
        fieldWrap('Tipo', typeInput, 'Tecnología o descripción breve.'),
        el('div', { class: 'cfg-pr-switches' }, [activeField, defaultField]),
      ]),
      errorEl,
      el('p', {
        class: 'cfg-hint',
        text: editing
          ? 'Si cambiás el identificador, sus tarifas se migran automáticamente a la nueva clave al guardar.'
          : 'El identificador debe ser único y sin espacios (se sugiere el nombre en minúsculas).',
      }),
    ]);

    const submit = async (close) => {
      const name = values.name.trim();
      const internal = values.internal_name.trim();
      const type = values.type.trim() || 'Genérica';
      if (!name) {
        setText(errorEl, 'El nombre es obligatorio.');
        setHidden(errorEl, false);
        nameInput.focus();
        return;
      }
      if (!internal) {
        setText(errorEl, 'El identificador interno es obligatorio.');
        setHidden(errorEl, false);
        internalInput.focus();
        return;
      }
      if (!/^[A-Za-z0-9_.-]+$/.test(internal)) {
        setText(errorEl, 'El identificador solo admite letras, números, punto, guion y guion bajo.');
        setHidden(errorEl, false);
        internalInput.focus();
        return;
      }
      const duplicateName = state.data.printers.some((other) => other !== printer
        && other.name.trim().toLowerCase() === name.toLowerCase());
      const duplicateKey = state.data.printers.some((other) => other !== printer
        && other.internal_name.toLowerCase() === internal.toLowerCase());
      if (duplicateName) {
        setText(errorEl, 'Ya existe una impresora con ese nombre.');
        setHidden(errorEl, false);
        nameInput.focus();
        return;
      }
      if (duplicateKey) {
        setText(errorEl, 'Ya existe una impresora con ese identificador.');
        setHidden(errorEl, false);
        internalInput.focus();
        return;
      }
      setHidden(errorEl, true);

      if (editing) {
        const oldKey = printer.internal_name;
        if (oldKey !== internal) {
          if (Object.prototype.hasOwnProperty.call(state.data.tariffs, oldKey)) {
            state.data.tariffs[internal] = state.data.tariffs[oldKey];
            delete state.data.tariffs[oldKey];
          }
          if (state.selectedPrinter === oldKey) state.selectedPrinter = internal;
        }
        printer.name = name;
        printer.internal_name = internal;
        printer.type = type;
        printer.active = Boolean(values.active);
        if (values.default) {
          state.data.printers.forEach((other) => { other.default = other === printer; });
        } else {
          printer.default = false;
        }
      } else {
        const newPrinter = {
          name,
          internal_name: internal,
          type,
          active: Boolean(values.active),
          default: Boolean(values.default),
        };
        if (newPrinter.default) {
          state.data.printers.forEach((other) => { other.default = false; });
        }
        state.data.printers.push(newPrinter);
      }
      ensureDefaultPrinter();
      renderPrinters(panels.get('printers'));
      renderTariffs(panels.get('tariffs'));
      refreshStatus();
      close(true);
      toast(ctx, editing ? 'Impresora actualizada.' : 'Impresora agregada.');
    };

    openModal(ctx, {
      title: editing ? 'Editar impresora' : 'Agregar impresora',
      subtitle: 'Los cambios se guardan con el botón Guardar cambios.',
      width: 'min(680px, calc(100vw - 48px))',
      build(body) {
        bodyEl = body;
        body.appendChild(form);
        attachEnterSubmit(body);
        try { nameInput.focus(); } catch { /* noop */ }
      },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close(false) },
        {
          label: editing ? 'Guardar impresora' : 'Agregar impresora',
          kind: 'primary',
          onClick: (close) => submit(close),
        },
      ],
    }, state.dialogClosers);
  }

  async function deletePrinter(printer) {
    const { printers, tariffs } = state.data;
    const count = Object.keys(tariffs).length;
    const ok = await askConfirm(ctx, {
      title: `Eliminar ${printer.name}`,
      text: `Se quita la impresora de la configuración y, si tiene tarifas, también se eliminan sus reglas${count ? '' : ''}. Esta acción no se deshace hasta guardar.`,
      ok: 'Eliminar impresora',
      cancel: 'Cancelar',
    });
    if (!ok) return;
    state.data.printers = printers.filter((item) => item !== printer);
    if (Object.prototype.hasOwnProperty.call(state.data.tariffs, printer.internal_name)) {
      delete state.data.tariffs[printer.internal_name];
    }
    if (state.selectedPrinter === printer.internal_name) {
      state.selectedPrinter = state.data.printers[0] ? state.data.printers[0].internal_name : '';
    }
    ensureDefaultPrinter();
    renderPrinters(panels.get('printers'));
    renderTariffs(panels.get('tariffs'));
    refreshStatus();
    toast(ctx, 'Impresora eliminada.', 'info');
  }

  /* ── render: Tarifas ──────────────────────────────────────────────────── */

  function rulesFor(printerKey, mode) {
    const entry = state.data.tariffs[printerKey];
    if (!entry) return [];
    if (!Array.isArray(entry[mode])) entry[mode] = [];
    return entry[mode];
  }

  function ensureTariffEntry(printerKey) {
    if (!state.data.tariffs[printerKey]) {
      state.data.tariffs[printerKey] = { black: [], color: [] };
    }
    const entry = state.data.tariffs[printerKey];
    if (!Array.isArray(entry.black)) entry.black = [];
    if (!Array.isArray(entry.color)) entry.color = [];
    return entry;
  }

  function sortedRules(printerKey, mode) {
    return rulesFor(printerKey, mode)
      .map((rule, index) => ({ rule, index }))
      .sort((a, b) => toNum(a.rule.max_percent, 0) - toNum(b.rule.max_percent, 0));
  }

  function renderTariffs(panel) {
    panel.textContent = '';
    const cardEl = card('Tarifas de impresión', 'Cada regla cubre un tramo de cobertura de la página, de menor a mayor.');

    const toolbar = el('div', { class: 'cfg-pr-toolbar cfg-pr-toolbar--wrap' });
    const printerSelect = el('select', { class: 'input cfg-select cfg-pr-input cfg-pr-printer-select' });
    printerSelect.id = nextId('tariff-printer');
    for (const printer of state.data.printers) {
      const opt = el('option', { text: `${printer.name} (${printer.internal_name})`, attrs: { value: printer.internal_name } });
      if (printer.internal_name === state.selectedPrinter) opt.selected = true;
      printerSelect.appendChild(opt);
    }
    printerSelect.value = state.selectedPrinter || (state.data.printers[0] ? state.data.printers[0].internal_name : '');
    state.selectedPrinter = printerSelect.value;
    printerSelect.addEventListener('change', () => {
      state.selectedPrinter = printerSelect.value;
      renderTariffs(panel);
    });

    toolbar.appendChild(fieldWrap('Impresora', printerSelect));
    cardEl.appendChild(toolbar);

    cardEl.appendChild(el('p', {
      class: 'cfg-hint cfg-pr-hint--box',
      text: 'Semántica por tramo: se toman las reglas activas y se ordenan por cobertura máxima ascendente; se usa la primera cuyo tope cubra la cobertura de la página. Si ninguna cubre, se aplica la última. Al precio se le suman los recargos de Avanzado y luego se respeta el cargo mínimo.',
    }));

    if (!state.data.printers.length) {
      cardEl.appendChild(emptyState('Sin impresoras', 'Agregá una impresora en la sub-pestaña Impresoras para definir sus tarifas.'));
      panel.appendChild(cardEl);
      return;
    }

    for (const mode of MODES) {
      const section = el('section', { class: 'cfg-pr-mode' });
      const head = el('header', { class: 'cfg-pr-mode__head' }, [
        el('div', {}, [
          el('h4', { text: `Tarifas ${mode.label}` }),
          el('p', { class: 'cfg-hint', text: mode.hint }),
        ]),
        el('div', { class: 'spacer' }),
      ]);
      const rules = rulesFor(state.selectedPrinter, mode.key);
      head.appendChild(el('button', {
        class: 'btn btn--sm',
        text: `+ Agregar regla ${mode.label}`,
        attrs: { type: 'button' },
        on: { click: () => openTariffDialog(mode.key, null) },
      }));
      section.appendChild(head);

      if (!rules.length) {
        section.appendChild(emptyState(
          `Sin tarifas ${mode.label}`,
          'Agregá al menos una regla para que este modo tenga precio.',
        ));
      } else {
        const tableWrap = el('div', { class: 'cfg-table-wrap cfg-pr-table-wrap' });
        const table = el('table', { class: 'cfg-pr-table' });
        table.appendChild(el('thead', {}, [
          el('tr', {}, [
            el('th', { text: 'Regla' }),
            el('th', { class: 'cfg-pr-col-num', text: 'Hasta cobertura' }),
            el('th', { class: 'cfg-pr-col-money', text: 'Precio' }),
            el('th', { text: 'Papel' }),
            el('th', { text: 'Tamaño' }),
            el('th', { class: 'cfg-pr-col-check', text: 'Activa' }),
            el('th', { class: 'cfg-pr-col-actions', text: 'Acciones' }),
          ]),
        ]));
        const tbody = el('tbody');
        for (const { rule } of sortedRules(state.selectedPrinter, mode.key)) {
          const tr = el('tr', { class: rule.active ? '' : 'cfg-pr-row--off' });
          tr.appendChild(el('td', {}, [el('span', { class: 'cfg-pr-name', text: rule.name })]));
          tr.appendChild(el('td', { class: 'cfg-pr-col-num mono', text: `${rule.max_percent}%` }));
          tr.appendChild(el('td', { class: 'cfg-pr-col-money mono', text: state.fmt.money(rule.price) }));
          tr.appendChild(el('td', { class: 'muted', text: rule.paper_type || '—' }));
          tr.appendChild(el('td', { class: 'muted', text: rule.size || '—' }));
          const activeCell = el('td', { class: 'cfg-pr-col-check' });
          const activeInput = el('input', { attrs: { type: 'checkbox', 'aria-label': `Activar regla ${rule.name}` } });
          activeInput.checked = Boolean(rule.active);
          activeInput.addEventListener('change', () => {
            rule.active = Boolean(activeInput.checked);
            refreshStatus();
            tr.classList.toggle('cfg-pr-row--off', !rule.active);
          });
          activeCell.appendChild(activeInput);
          tr.appendChild(activeCell);

          const actions = el('td', { class: 'cfg-pr-col-actions' });
          actions.appendChild(el('div', { class: 'cfg-row-actions' }, [
            el('button', {
              class: 'btn btn--sm',
              text: 'Editar',
              attrs: { type: 'button' },
              on: { click: () => openTariffDialog(mode.key, rule) },
            }),
            el('button', {
              class: 'btn btn--sm btn--danger',
              text: 'Eliminar',
              attrs: { type: 'button' },
              on: { click: () => deleteTariffRule(mode.key, rule) },
            }),
          ]));
          tr.appendChild(actions);
          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        tableWrap.appendChild(table);
        section.appendChild(tableWrap);
      }
      cardEl.appendChild(section);
    }

    panel.appendChild(cardEl);
  }

  function openTariffDialog(mode, rule) {
    const editing = Boolean(rule);
    const modeLabel = mode === 'black' ? 'B/N' : 'Color';
    let values = editing
      ? {
        name: rule.name,
        max_percent: rule.max_percent,
        price: rule.price,
        paper_type: rule.paper_type,
        size: rule.size,
        active: Boolean(rule.active),
      }
      : {
        name: mode === 'black' ? 'Nueva regla B/N' : 'Nueva regla Color',
        max_percent: 100,
        price: 0,
        paper_type: 'Bond 75g',
        size: 'A4',
        active: true,
      };

    const errorEl = el('div', { class: 'cfg-error cfg-pr-form-error', attrs: { role: 'alert' }, hidden: true });
    const priceHint = el('p', { class: 'cfg-hint' });

    const nameInput = textControl(values.name, { placeholder: 'ej. B/N Baja cobertura', maxLength: 80 }, (value) => {
      values.name = value;
    });
    const maxInput = numberControl(values.max_percent, { min: 1, max: 100, step: 1 }, (value) => {
      values.max_percent = value;
    });
    const priceInput = numberControl(values.price, { min: 0, max: 10099, step: '0.01' }, (value) => {
      values.price = value;
      setText(priceHint, `Precio por página: ${state.fmt.money(value)}`);
    });
    setText(priceHint, `Precio por página: ${state.fmt.money(values.price)}`);
    const paperInput = textControl(values.paper_type, { placeholder: 'Bond 75g', maxLength: 48 }, (value) => {
      values.paper_type = value;
    });
    const sizeInput = textControl(values.size, { placeholder: 'A4', maxLength: 32 }, (value) => {
      values.size = value;
    });
    const activeSwitch = el('div', { class: 'cfg-pr-switch' }, [
      el('label', { class: 'cfg-pr-switch__label' }, [
        checkControl(values.active, (value) => { values.active = value; }),
        el('span', { text: 'Regla activa' }),
      ]),
    ]);

    const form = el('div', { class: 'cfg-form cfg-pr-form' }, [
      el('div', { class: 'cfg-form__row' }, [
        fieldWrap('Nombre de la regla *', nameInput, 'Se muestra en el desglose del trabajo.'),
        fieldWrap('Hasta cobertura (%) *', maxInput, 'La regla aplica si la cobertura de la página es menor o igual a este tope.'),
      ]),
      el('div', { class: 'cfg-form__row' }, [
        fieldWrap('Precio por página *', priceInput, 'Se suma a los recargos de Avanzado.'),
        el('div', { class: 'cfg-pr-switches' }, [activeSwitch]),
      ]),
      el('div', { class: 'cfg-form__row' }, [
        fieldWrap('Tipo de papel', paperInput),
        fieldWrap('Tamaño', sizeInput),
      ]),
      priceHint,
      errorEl,
    ]);

    openModal(ctx, {
      title: editing ? `Editar regla ${modeLabel}` : `Agregar regla ${modeLabel}`,
      subtitle: `Impresora: ${printerByKey(state.selectedPrinter) ? printerByKey(state.selectedPrinter).name : state.selectedPrinter}`,
      width: 'min(680px, calc(100vw - 48px))',
      build(body) {
        body.appendChild(form);
        attachEnterSubmit(body);
        try { nameInput.focus(); } catch { /* noop */ }
      },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close(false) },
        {
          label: editing ? 'Guardar regla' : 'Agregar regla',
          kind: 'primary',
          onClick: (close) => {
            const name = values.name.trim();
            if (!name) {
              setText(errorEl, 'El nombre de la regla es obligatorio.');
              setHidden(errorEl, false);
              nameInput.focus();
              return;
            }
            if (!Number.isFinite(values.max_percent) || values.max_percent <= 0) {
              setText(errorEl, 'La cobertura máxima debe ser mayor a 0.');
              setHidden(errorEl, false);
              maxInput.focus();
              return;
            }
            if (!Number.isFinite(values.price) || values.price < 0) {
              setText(errorEl, 'El precio no puede ser negativo.');
              setHidden(errorEl, false);
              priceInput.focus();
              return;
            }
            const paper = values.paper_type.trim();
            const size = values.size.trim();
            if (!paper || !size) {
              setText(errorEl, 'Tipo de papel y tamaño son obligatorios.');
              setHidden(errorEl, false);
              return;
            }
            setHidden(errorEl, true);
            const entry = ensureTariffEntry(state.selectedPrinter);
            const target = {
              name,
              max_percent: clamp(round2(values.max_percent), 1, 100),
              price: round2(Math.max(0, values.price)),
              paper_type: paper,
              size,
              active: Boolean(values.active),
            };
            if (editing) Object.assign(rule, target);
            else entry[mode].push(target);
            renderTariffs(panels.get('tariffs'));
            refreshStatus();
            close(true);
            toast(ctx, editing ? 'Regla actualizada.' : 'Regla agregada.');
          },
        },
      ],
    }, state.dialogClosers);
  }

  async function deleteTariffRule(mode, rule) {
    const modeLabel = mode === 'black' ? 'B/N' : 'Color';
    const ok = await askConfirm(ctx, {
      title: `Eliminar regla ${modeLabel}`,
      text: `¿Eliminar la regla "${rule.name}" (hasta ${rule.max_percent}%, ${state.fmt.money(rule.price)})?`,
      ok: 'Eliminar regla',
      cancel: 'Cancelar',
    });
    if (!ok) return;
    const rules = rulesFor(state.selectedPrinter, mode);
    const index = rules.indexOf(rule);
    if (index >= 0) rules.splice(index, 1);
    renderTariffs(panels.get('tariffs'));
    refreshStatus();
    toast(ctx, 'Regla eliminada.', 'info');
  }

  /* ── render: Historial ────────────────────────────────────────────────── */

  function renderHistory(panel) {
    panel.textContent = '';
    const cardEl = card('Historial de impresión', 'Trabajos registrados por el servidor. Es solo lectura.');

    const toolbar = el('div', { class: 'cfg-pr-toolbar' });
    const search = el('input', {
      class: 'input cfg-search cfg-pr-search',
      attrs: { type: 'search', placeholder: 'Buscar por usuario, PC, documento, operador…', autocomplete: 'off' },
    });
    search.value = state.historySearch;
    search.addEventListener('input', () => {
      state.historySearch = search.value;
      renderHistoryRows(tbody, info);
    });
    toolbar.appendChild(search);
    toolbar.appendChild(el('div', { class: 'spacer' }));
    const info = el('span', { class: 'cfg-hint' });
    toolbar.appendChild(info);
    cardEl.appendChild(toolbar);

    const tableWrap = el('div', { class: 'cfg-table-wrap cfg-pr-table-wrap cfg-pr-table-wrap--tall' });
    const table = el('table', { class: 'cfg-pr-table cfg-pr-table--history' });
    table.appendChild(el('thead', {}, [
      el('tr', {}, [
        el('th', { text: 'Usuario' }),
        el('th', { text: 'PC' }),
        el('th', { text: 'Documento' }),
        el('th', { text: 'Impresora' }),
        el('th', { class: 'cfg-pr-col-num', text: 'Págs.' }),
        el('th', { class: 'cfg-pr-col-money', text: 'Costo' }),
        el('th', { text: 'Fecha' }),
        el('th', { text: 'Operador' }),
        el('th', { text: 'Estado' }),
      ]),
    ]));
    const tbody = el('tbody');
    table.appendChild(tbody);
    tableWrap.appendChild(table);

    const empty = emptyState('Sin registros de impresión', 'Cuando los clientes impriman, los trabajos van a aparecer acá.');
    cardEl.appendChild(tableWrap);
    cardEl.appendChild(empty);
    panel.appendChild(cardEl);

    renderHistoryRows(tbody, info, empty);
    setHidden(empty, state.data.history.length > 0);
  }

  function renderHistoryRows(tbody, info, emptyNode) {
    if (!tbody) return;
    tbody.textContent = '';
    const term = state.historySearch.trim().toLowerCase();
    const rows = state.data.history.filter((row) => {
      if (!term) return true;
      return [row.user, row.pc, row.document, row.printer, row.date, row.operator, row.status]
        .join(' ')
        .toLowerCase()
        .includes(term);
    });
    setText(info, `${rows.length} de ${state.data.history.length} trabajo${state.data.history.length === 1 ? '' : 's'}`);
    if (emptyNode) setHidden(emptyNode, rows.length > 0);
    for (const row of rows) {
      const tr = el('tr');
      tr.appendChild(el('td', { text: row.user || '—' }));
      tr.appendChild(el('td', { class: 'mono', text: row.pc || '—' }));
      tr.appendChild(el('td', { class: 'cfg-pr-doc', text: row.document || '—' }));
      tr.appendChild(el('td', { class: 'muted', text: row.printer || '—' }));
      tr.appendChild(el('td', { class: 'cfg-pr-col-num mono', text: String(row.pages) }));
      tr.appendChild(el('td', { class: 'cfg-pr-col-money mono', text: state.fmt.money(row.cost) }));
      tr.appendChild(el('td', { class: 'mono muted', text: row.date || '—' }));
      tr.appendChild(el('td', { text: row.operator || '—' }));
      const statusCell = el('td');
      statusCell.appendChild(el('span', {
        class: `badge cfg-pr-status-badge ${statusClass(row.status)}`.trim(),
        text: row.status || '—',
      }));
      tr.appendChild(statusCell);
      tbody.appendChild(tr);
    }
    if (!rows.length) {
      const tr = el('tr');
      const cell = el('td', { class: 'cfg-pr-td-empty', attrs: { colspan: '9' } });
      cell.appendChild(el('span', {
        class: 'cfg-hint',
        text: term ? 'Ningún trabajo coincide con la búsqueda.' : 'Sin registros de impresión.',
      }));
      tr.appendChild(cell);
      tbody.appendChild(tr);
    }
  }

  function statusClass(status) {
    const value = toStr(status).toLowerCase();
    if (value.includes('aprob') || value.includes('impres')) return 'badge--ok';
    if (value.includes('pend')) return 'badge--warn';
    if (value.includes('error') || value.includes('rechaz') || value.includes('cancel')) return 'badge--err';
    return '';
  }

  /* ── guardado ─────────────────────────────────────────────────────────── */

  function validateForSave() {
    const { general, advanced, printers, tariffs } = state.data;
    if (!PRECISION_OPTIONS.includes(general.analysis_precision)) {
      return 'La precisión del análisis no es válida.';
    }
    if (!ROUNDING_OPTIONS.includes(String(general.rounding_mode))) {
      return 'El modo de redondeo no es válido.';
    }
    if (!Number.isFinite(general.minimum_charge) || general.minimum_charge < 0) {
      return 'El cargo mínimo no puede ser negativo.';
    }
    if (!Number.isFinite(advanced.min_color_percent) || advanced.min_color_percent < 0 || advanced.min_color_percent > 100) {
      return 'El umbral mínimo de color debe estar entre 0 y 100 %.';
    }
    if (!Number.isFinite(advanced.high_coverage_threshold)
      || advanced.high_coverage_threshold < 0 || advanced.high_coverage_threshold > 100) {
      return 'El umbral de alta cobertura debe estar entre 0 y 100 %.';
    }
    for (const rule of advanced.sheet_rules) {
      if (!String(rule.size || '').trim() || !String(rule.paper_type || '').trim()) {
        return 'Cada regla por hoja necesita tamaño y tipo de papel.';
      }
      if (!Number.isFinite(rule.multiplier) || rule.multiplier <= 0) {
        return 'El multiplicador de las reglas por hoja debe ser mayor a 0.';
      }
    }
    const names = new Set();
    const keys = new Set();
    for (const printer of printers) {
      const name = String(printer.name || '').trim();
      const key = String(printer.internal_name || '').trim();
      if (!name || !key) return 'Todas las impresoras necesitan nombre e identificador.';
      if (names.has(name.toLowerCase())) return `El nombre de impresora "${name}" está repetido.`;
      if (keys.has(key.toLowerCase())) return `El identificador de impresora "${key}" está repetido.`;
      names.add(name.toLowerCase());
      keys.add(key.toLowerCase());
    }
    for (const [printerKey, entry] of Object.entries(tariffs)) {
      if (!entry || typeof entry !== 'object') return `Las tarifas de "${printerKey}" tienen un formato inválido.`;
      for (const mode of ['black', 'color']) {
        const rules = Array.isArray(entry[mode]) ? entry[mode] : [];
        for (const rule of rules) {
          if (!String(rule.name || '').trim()) return 'Cada regla de tarifa necesita un nombre.';
          if (!Number.isFinite(rule.max_percent) || rule.max_percent <= 0 || rule.max_percent > 100) {
            return 'La cobertura máxima de cada regla debe estar entre 1 y 100 %.';
          }
          if (!Number.isFinite(rule.price) || rule.price < 0) {
            return 'El precio de cada regla no puede ser negativo.';
          }
        }
      }
    }
    return '';
  }

  async function save() {
    if (!state.canEdit || state.saving || state.loading || state.error) return;
    if (!isDirty()) {
      refreshStatus();
      toast(ctx, 'No hay cambios para guardar.', 'info');
      return;
    }
    state.saveError = '';
    const problem = validateForSave();
    if (problem) {
      setStatus('Revisá los valores', 'error');
      toast(ctx, problem, 'err');
      return;
    }

    const items = {};
    const current = {
      general: JSON.stringify(state.data.general),
      advanced: JSON.stringify(state.data.advanced),
      printers: JSON.stringify(state.data.printers),
      tariffs: JSON.stringify(state.data.tariffs),
    };
    const previous = JSON.parse(state.snap.serialized);
    if (current.general !== JSON.stringify(previous.general)) items.print_general = current.general;
    if (current.advanced !== JSON.stringify(previous.advanced)) items.print_advanced = current.advanced;
    if (current.printers !== JSON.stringify(previous.printers)) items.print_printers = current.printers;
    if (current.tariffs !== JSON.stringify(previous.tariffs)) items.print_tariffs = current.tariffs;

    if (!Object.keys(items).length) {
      refreshStatus();
      return;
    }

    state.saving = true;
    setStatus('Guardando…', 'saving');
    refreshStatus();
    try {
      await ctx.api.post('/config/bulk', { items });
      if (!state.alive) return;
      state.snap = { serialized: snapshotOf(state.data) };
      setStatus('Guardado', 'saved');
      toast(ctx, 'Configuración de impresión guardada.');
      later(() => {
        if (!state.alive) return;
        refreshStatus();
      }, 1600);
    } catch (err) {
      if (!state.alive) return;
      state.saveError = errMsg(err);
      setStatus('Error al guardar', 'error');
      toast(ctx, `No se pudo guardar: ${errMsg(err)}`, 'err');
    } finally {
      state.saving = false;
      if (state.alive) refreshStatus();
    }
  }

  async function reload() {
    if (state.saving || state.loading) return;
    if (isDirty()) {
      const ok = await askConfirm(ctx, {
        title: 'Descartar cambios',
        text: 'Hay cambios sin guardar. ¿Volver a leer la configuración del servidor y descartarlos?',
        ok: 'Descartar y recargar',
        cancel: 'Cancelar',
      });
      if (!ok) return;
    }
    await load();
  }

  /* ── cableado ─────────────────────────────────────────────────────────── */

  on(saveBtn, 'click', () => { void save(); });
  on(reloadBtn, 'click', () => { void reload(); });
  on(errorRetry, 'click', () => { void load(); });

  tabsBar.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft' && ev.key !== 'Home' && ev.key !== 'End') return;
    ev.preventDefault();
    const keys = TABS.map((tab) => tab.key);
    const current = keys.indexOf(state.activeTab);
    let next = current;
    if (ev.key === 'ArrowRight') next = (current + 1) % keys.length;
    if (ev.key === 'ArrowLeft') next = (current - 1 + keys.length) % keys.length;
    if (ev.key === 'Home') next = 0;
    if (ev.key === 'End') next = keys.length - 1;
    activateTab(keys[next], true);
  });

  // Estado inicial: pestaña General activa y carga en segundo plano.
  for (const [key, btn] of tabButtons.entries()) {
    btn.classList.toggle('cfg-pr-tab--active', key === state.activeTab);
    btn.setAttribute('aria-selected', String(key === state.activeTab));
    btn.tabIndex = key === state.activeTab ? 0 : -1;
  }
  setHidden(panels.get(state.activeTab), false);
  refreshStatus();
  renderTab(state.activeTab);
  void load();

  return function cleanup() {
    state.alive = false;
    for (const timer of state.timers) clearTimeout(timer);
    state.timers = [];
    for (const remove of state.listeners) {
      try { remove(); } catch { /* nodo eliminado */ }
    }
    state.listeners = [];
    for (const close of [...state.dialogClosers]) {
      try { close(); } catch { /* overlay ya cerrado */ }
    }
    state.dialogClosers.clear();
  };
}
