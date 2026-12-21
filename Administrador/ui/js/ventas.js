// ============================================================================
// ventas.js — pantalla Ventas / Punto de venta del admin web (UI-VENTAS).
//
// Replica los flujos del POS Qt (administrador/admin/ui/pages/ventas_page.py)
// con la API del contrato web:
//   • Multi-ticket en memoria (folios propios) con persistencia en sessionStorage.
//   • Carga por click, por búsqueda/Enter y por código de barras (exacto).
//   • Cantidad ±, precio unitario editable (> 0), subtotal y quitar.
//   • Cobro: movimiento de caja + historial en sales_history_json (read-modify-
//     write sobre GET /config/ y POST /config/bulk) + descuento de saldo si el
//     método es "Saldo" (POST /clients/{id}/add-balance?amount=-total&method=wallet).
//   • Pendiente, Imprimir último, Ventas del día, Devoluciones, Ingreso/Gasto,
//     Cierre de caja.
//   • Impresión real con window.print() sobre la plantilla #ven-ticket-print.
//
// Reglas (contrato §0): sin innerHTML con datos; dinero SIEMPRE con
// ctx.fmt.money; botones deshabilitados en vuelo; destructivas con
// ctx.ui.confirm; cleanup() cierra listeners, timers, WS e impresión.
//
// Formas de datos reales:
//   sales_products_json: [{id, description|name, sale_price|price, category,
//                          icon_key, barcode, wholesale_price, image_path}]
//   sales_history_json:  [{ticket_no, folio, client_name, pc_name, cashier,
//                          status, payment_method, total, item_count, created_at,
//                          items:[{id, name, qty, unit_price, subtotal, price_mode}]}]
// ============================================================================

export const id = 'ventas';

const STORAGE_KEY = 'adm.ventas.tickets';
const MAX_QTY = 999;
const SEARCH_DEBOUNCE_MS = 160;
const REFRESH_DEBOUNCE_MS = 500;

const PAY_METHODS = [
  { key: 'cash', label: 'Efectivo', icon: '💰' },
  { key: 'card', label: 'Tarjeta', icon: '💳' },
  { key: 'transfer', label: 'Transferencia', icon: '💸' },
  { key: 'wallet', label: 'Saldo', icon: '🪙' },
];

const CASH_METHOD_LABEL = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  transfer: 'Transferencia',
  wallet: 'Saldo',
};

const ICON_EMOJI = {
  general: '📦',
  drink: '🥤',
  bebidas: '🥤',
  water: '💧',
  agua: '💧',
  coffee: '☕',
  cafe: '☕',
  snack: '🍟',
  snacks: '🍟',
  food: '🍽️',
  comida: '🍽️',
  dessert: '🍩',
  postres: '🍩',
  usb: '💾',
  print: '🖨️',
  headset: '🎧',
  service: '🛠️',
  servicios: '🛠️',
  accessory: '🎮',
  accesorios: '🎮',
  other: '📦',
  otros: '📦',
};

const CATEGORY_ORDER = ['Bebidas', 'Snacks', 'Accesorios', 'Servicios', 'Comida', 'Postres', 'Otros'];

// Cierres de modales locales abiertos por esta pantalla (cleanup los cierra).
const modalClosers = new Set();

/* ─────────────────────────────────────────────────────────── utilidades ── */

const toNum = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const toStr = (value) => (value === undefined || value === null ? '' : String(value));

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const pad2 = (n) => String(Math.max(0, Math.floor(n))).padStart(2, '0');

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

function parseTime(value) {
  const raw = toStr(value).trim();
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function todayIso() {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function isoDateLocal(iso) {
  const ms = parseTime(iso);
  if (ms === null) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseJsonArray(raw) {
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

function parseJsonObject(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  const text = toStr(raw).trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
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
  const timeFb = (iso) => {
    const ms = parseTime(iso);
    if (ms === null) return '—';
    const d = new Date(ms);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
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
    time: wrap(provided.time, timeFb),
  };
}

function errMsg(err) {
  if (!err) return 'Error desconocido';
  if (typeof err.detail === 'string' && err.detail.trim()) return err.detail;
  if (err.isOffline) return 'Sin conexión con el servidor';
  if (typeof err.message === 'string' && err.message.trim()) return err.message;
  return 'No se pudo completar la operación';
}

function toast(ctx, message, kind = 'ok') {
  try {
    if (ctx && ctx.ui && typeof ctx.ui.toast === 'function') ctx.ui.toast(message, kind);
  } catch {
    /* cosmético */
  }
}

function isDemo(ctx) {
  try {
    return typeof ctx.isDemo === 'function' ? Boolean(ctx.isDemo()) : false;
  } catch {
    return false;
  }
}

function can(ctx, section) {
  try {
    if (ctx && ctx.auth && typeof ctx.auth.has === 'function') return Boolean(ctx.auth.has(section));
  } catch {
    return true;
  }
  return true;
}

async function askConfirm(ctx, options) {
  try {
    if (ctx && ctx.ui && typeof ctx.ui.confirm === 'function') {
      return Boolean(await ctx.ui.confirm(options));
    }
  } catch (err) {
    console.warn('[ventas] confirm', err);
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

/** Implementación local del modal (mismo contrato que ctx.ui.modal). */
function localModal({ title, subtitle, width, build, actions = [] }) {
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
    modalClosers.delete(close);
    document.removeEventListener('keydown', onKey, true);
    if (previousFocus && typeof previousFocus.focus === 'function') {
      try { previousFocus.focus(); } catch { /* nodo eliminado */ }
    }
  };
  modalClosers.add(close);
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
            console.error('[ventas] modal action', err);
          }
        },
      },
    }));
  });

  overlay.appendChild(dialog);
  host.appendChild(overlay);
  document.addEventListener('keydown', onKey, true);
  overlay.addEventListener('click', (ev) => { if (ev.target === overlay) close(); });

  try { build(body, close); } catch (err) { console.error('[ventas] modal build', err); }
  return body;
}

function openModal(ctx, options) {
  try {
    if (ctx && ctx.ui && typeof ctx.ui.modal === 'function') {
      const ref = ctx.ui.modal(options);
      if (ref && ref.body) {
        if (typeof ref.close === 'function') modalClosers.add(ref.close);
        return ref.body;
      }
      if (ref && ref.nodeType === 1) return ref;
    }
  } catch (err) {
    console.error('[ventas] ctx.ui.modal falló, se usa el modal local', err);
  }
  return localModal(options);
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

/* ─────────────────────────────────────────── normalización de datos ── */

function iconFor(key) {
  const k = toStr(key).trim().toLowerCase();
  if (!k) return ICON_EMOJI.general;
  if (ICON_EMOJI[k]) return ICON_EMOJI[k];
  // si ya viene un emoji corto, se usa tal cual
  if ([...k].length <= 2) return toStr(key);
  return ICON_EMOJI.general;
}


/** Resuelve la foto de un producto; devuelve null si no hay imagen usable. */
function productImageUrl(product) {
  const source = product && typeof product === 'object'
    ? (product.image_url || product.imageUrl || product.imagePath || product.image_path)
    : product;
  const text = toStr(source).trim();
  if (!text) return null;
  if (/^(data:|blob:|https?:\/\/|\/)/i.test(text)) return text;
  if (/^static\//i.test(text)) return `/${text}`;
  return `/static/products/${text.replace(/^products\//i, '')}`;
}

/** Elemento visual de producto: foto con fallback al emoji/icon_key. */
function productArt(product, className) {
  const wrap = el('span', { class: className || 'ven-product__icon' });
  wrap.appendChild(el('span', {
    class: 'product-art__fallback',
    text: product.icon || ICON_EMOJI.general,
  }));
  const url = productImageUrl(product);
  if (url) {
    const img = el('img', {
      class: 'product-art__img',
      attrs: { src: url, alt: '', loading: 'lazy' },
    });
    img.addEventListener('error', () => img.remove());
    wrap.appendChild(img);
  }
  return wrap;
}

function normalizeProducts(payload) {
  const list = Array.isArray(payload) ? payload : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const p = item && typeof item === 'object' ? item : {};
    const name = toStr(
      p.description !== undefined && p.description !== null && toStr(p.description).trim()
        ? p.description
        : (p.name || p.title),
    ).trim();
    if (!name) continue;
    const rawPrice = p.sale_price !== undefined && p.sale_price !== null
      ? p.sale_price
      : (p.price !== undefined ? p.price : p.unit_price);
    const price = round2(toNum(rawPrice, 0));
    const id = p.id !== undefined && p.id !== null ? toStr(p.id) : name.toLowerCase();
    const key = `${id}|${name.toLowerCase()}|${price}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id,
      name,
      price,
      category: toStr(p.category || 'Otros').trim() || 'Otros',
      icon: iconFor(p.icon_key || p.icon || p.category),
      barcode: toStr(p.barcode || p.code || '').trim(),
      wholesale: round2(toNum(p.wholesale_price, price)),
      wholesaleEnabled: toNum(p.wholesale_price, 0) > 0,
      imagePath: toStr(p.image_path || '').trim(),
      imageUrl: toStr(p.image_url || '').trim(),
    });
  }
  return out;
}

function normalizeClients(payload) {
  const list = Array.isArray(payload) ? payload : [];
  return list
    .filter((c) => c && typeof c === 'object')
    .map((c) => ({
      id: toNum(c.id, 0),
      username: toStr(c.username),
      name: toStr(c.full_name || c.username || `Cliente ${c.id}`).trim(),
      balance: round2(toNum(c.balance, 0)),
      points: Math.trunc(toNum(c.points, 0)),
    }))
    .filter((c) => c.id > 0)
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

function normalizeStations(payload) {
  const list = Array.isArray(payload) ? payload : [];
  const names = [];
  for (const s of list) {
    const obj = s && typeof s === 'object' ? s : {};
    const name = toStr(obj.name || obj.station_name || (obj.id !== undefined ? `PC ${obj.id}` : '')).trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

function normalizeHistory(payload) {
  const list = Array.isArray(payload) ? payload : [];
  return list
    .filter((t) => t && typeof t === 'object')
    .map((t) => {
      const items = Array.isArray(t.items)
        ? t.items.filter((i) => i && typeof i === 'object').map((i) => ({
          id: i.id,
          name: toStr(i.name || i.description || 'Artículo'),
          qty: Math.max(1, Math.trunc(toNum(i.qty, 1))),
          unit_price: round2(toNum(i.unit_price !== undefined ? i.unit_price : i.price, 0)),
          subtotal: round2(toNum(i.subtotal, 0)),
          price_mode: toStr(i.price_mode || 'normal'),
        }))
        : [];
      const ticketNo = toNum(t.ticket_no, 0);
      return {
        ticket_no: ticketNo,
        folio: toStr(t.folio || (ticketNo ? `T-${ticketNo}` : '')),
        client_name: toStr(t.client_name || 'Público general'),
        client_id: t.client_id === undefined || t.client_id === null ? null : toNum(t.client_id, 0),
        pc_name: toStr(t.pc_name || 'Sin asignar'),
        cashier: toStr(t.cashier || ''),
        operator_id: t.operator_id === undefined || t.operator_id === null ? null : toNum(t.operator_id, 0),
        status: toStr(t.status || 'Cobrada'),
        payment_method: toStr(t.payment_method || ''),
        payment_method_code: toStr(t.payment_method_code || ''),
        total: round2(toNum(t.total, 0)),
        item_count: Math.max(0, Math.trunc(toNum(t.item_count, items.reduce((a, i) => a + i.qty, 0)))),
        items,
        created_at: toStr(t.created_at || ''),
        sale_date: toStr(t.sale_date || isoDateLocal(t.created_at)),
        date_label: toStr(t.date_label || ''),
        time_label: toStr(t.time_label || ''),
        print_mode: toStr(t.print_mode || ''),
        notes: toStr(t.notes || ''),
      };
    });
}

/* ───────────────────────────────────────────────────── montar pantalla ── */

export async function mount(root, ctx, params) {
  void params;

  const refs = {
    badgesCount: root.querySelector('#ven-badge-count'),
    badgesTotal: root.querySelector('#ven-badge-total'),
    income: root.querySelector('#ven-income'),
    expense: root.querySelector('#ven-expense'),
    closeCash: root.querySelector('#ven-close-cash'),
    pc: root.querySelector('#ven-pc'),
    client: root.querySelector('#ven-client'),
    contextHint: root.querySelector('#ven-context-hint'),
    scan: root.querySelector('#ven-scan'),
    chips: root.querySelector('#ven-ticket-chips'),
    folio: root.querySelector('#ven-current-folio'),
    meta: root.querySelector('#ven-current-meta'),
    count: root.querySelector('#ven-current-count'),
    table: root.querySelector('.ven-table'),
    lines: root.querySelector('#ven-lines'),
    empty: root.querySelector('#ven-empty'),
    total: root.querySelector('#ven-total'),
    switchBtn: root.querySelector('#ven-switch'),
    wholesaleBtn: root.querySelector('#ven-wholesale'),
    pendingBtn: root.querySelector('#ven-pending'),
    deleteBtn: root.querySelector('#ven-delete'),
    printLast: root.querySelector('#ven-print-last'),
    dayBtn: root.querySelector('#ven-day'),
    refundBtn: root.querySelector('#ven-refund'),
    charge: root.querySelector('#ven-charge'),
    productSearch: root.querySelector('#ven-product-search'),
    cats: root.querySelector('#ven-cats'),
    products: root.querySelector('#ven-products'),
    productsEmpty: root.querySelector('#ven-products-empty'),
    productCount: root.querySelector('#ven-product-count'),
    promos: root.querySelector('#ven-promos'),
    promosItems: root.querySelector('#ven-promos-items'),
    printSheet: root.querySelector('#ven-ticket-print'),
    printBusiness: root.querySelector('#ven-print-business'),
    printAddress: root.querySelector('#ven-print-address'),
    printPhone: root.querySelector('#ven-print-phone'),
    printFolio: root.querySelector('#ven-print-folio'),
    printDate: root.querySelector('#ven-print-date'),
    printCashier: root.querySelector('#ven-print-cashier'),
    printClient: root.querySelector('#ven-print-client'),
    printPc: root.querySelector('#ven-print-pc'),
    printItems: root.querySelector('#ven-print-items'),
    printCount: root.querySelector('#ven-print-count'),
    printTotal: root.querySelector('#ven-print-total'),
    printMethod: root.querySelector('#ven-print-method'),
    printFooter: root.querySelector('#ven-print-footer'),
  };

  const state = {
    products: [],
    productsLoaded: false,
    wholesaleMode: false,
    category: 'Todo',
    productQuery: '',
    tickets: new Map(),
    ticketPromos: new Map(),
    currentNo: 0,
    nextTicketNo: 1,
    history: [],
    config: {},
    printerCfg: {},
    clientOptions: [],
    clientsById: new Map(),
    stationNames: [],
    promoData: [],
    rewardData: [],
    busy: false,
    charging: false,
    disposed: false,
    printMoved: false,
    fmt: makeFmt(ctx),
    listeners: [],
    timers: [],
    unsubs: [],
    searchTimer: 0,
    clientsTimer: 0,
    stationsTimer: 0,
  };

  const canPos = can(ctx, 'ventas') || can(ctx, 'caja');
  const currentUserId = (() => {
    try {
      const user = ctx && ctx.auth ? ctx.auth.user : null;
      return user && user.id !== undefined ? toNum(user.id, 0) : 0;
    } catch {
      return 0;
    }
  })();
  const cashierName = (() => {
    try {
      const user = ctx && ctx.auth ? ctx.auth.user : null;
      return toStr((user && (user.full_name || user.username)) || 'Cajero') || 'Cajero';
    } catch {
      return 'Cajero';
    }
  })();
  const cashRegisterName = (() => {
    try {
      const cfg = (ctx && ctx.boot && ctx.boot.adminConfig) || {};
      const native = (ctx && ctx.config) || {};
      return toStr(
        cfg.cash_register_name
        || native.cash_register_name
        || cfg.cash_register_sector
        || native.cash_register_sector
        || 'Caja principal'
      ) || 'Caja principal';
    } catch {
      return 'Caja principal';
    }
  })();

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
    if (!node) return;
    node.classList.toggle('hidden', Boolean(hidden));
    node.hidden = Boolean(hidden);
  }

  function later(fn, ms) {
    const timer = setTimeout(() => {
      state.timers = state.timers.filter((t) => t !== timer);
      fn();
    }, ms);
    state.timers.push(timer);
    return timer;
  }

  /* ── tickets ──────────────────────────────────────────────────────────── */

  function emptyTicket(no) {
    return {
      no,
      items: new Map(),
      pcName: 'Sin asignar',
      clientId: null,
      clientName: 'Público general',
    };
  }

  function currentTicket() {
    let ticket = state.tickets.get(state.currentNo);
    if (!ticket) {
      ticket = emptyTicket(state.currentNo || 1);
      if (!state.currentNo) state.currentNo = ticket.no;
      state.tickets.set(ticket.no, ticket);
    }
    return ticket;
  }

  function ticketSubtotal(ticket) {
    let total = 0;
    for (const item of ticket.items.values()) total += item.price * item.qty;
    return round2(total);
  }

  function ticketPromo(ticket) {
    const promo = state.ticketPromos.get(ticket.no) || null;
    if (!promo) return null;
    if (toNum(promo.min_purchase, 0) > ticketSubtotal(ticket)) return null;
    return promo;
  }

  function ticketTotal(ticket) {
    const subtotal = ticketSubtotal(ticket);
    const promo = ticketPromo(ticket);
    const percent = promo ? Math.min(100, Math.max(0, toNum(promo.discount_percent, 0))) : 0;
    return round2(subtotal * (1 - percent / 100));
  }

  function renderTicketPromo(ticket, total) {
    const box = document.querySelector('.ven-total');
    if (!box) return;
    let wrap = document.getElementById('ven-promo-wrap');
    if (!wrap) {
      wrap = el('div', { class: 'ven-promo' });
      wrap.id = 'ven-promo-wrap';
      box.appendChild(wrap);
    }
    wrap.textContent = '';
    const promos = (state.promoData || []).filter((p) => toNum(p.discount_percent, 0) > 0);
    if (!promos.length) return;
    const label = el('span', { class: 'ven-promo__label', text: 'Promoción' });
    const select = el('select', { class: 'input ven-promo__select', attrs: { 'aria-label': 'Promoción aplicada' } });
    select.appendChild(el('option', { value: '', text: 'Sin promoción' }));
    for (const promo of promos) {
      select.appendChild(el('option', { value: String(promo.id), text: `${promo.title} (−${toNum(promo.discount_percent, 0)}%)` }));
    }
    const active = ticketPromo(ticket);
    if (active) select.value = String(active.id);
    select.addEventListener('change', () => {
      if (!select.value) {
        state.ticketPromos.delete(ticket.no);
      } else {
        const promo = promos.find((p) => String(p.id) === select.value);
        if (promo) state.ticketPromos.set(ticket.no, promo);
      }
      renderCart();
    });
    wrap.append(label, select);
    if (active) {
      const off = round2(ticketSubtotal(ticket) - total);
      wrap.appendChild(el('span', { class: 'ven-promo__off', text: `−${state.fmt.money(off)}` }));
    }
  }

  function ticketCount(ticket) {
    let count = 0;
    for (const item of ticket.items.values()) count += item.qty;
    return count;
  }

  function folioLabel(no) {
    return `T-${no}`;
  }

  function ticketItemsArray(ticket) {
    return [...ticket.items.values()].map((item) => ({
      id: item.id,
      name: item.name,
      qty: item.qty,
      unit_price: round2(item.price),
      subtotal: round2(item.price * item.qty),
      price_mode: item.priceMode || 'normal',
      wholesale_price: item.wholesalePrice || 0,
    }));
  }

  function persistTickets() {
    try {
      const payload = {
        current: state.currentNo,
        next: state.nextTicketNo,
        tickets: [...state.tickets.values()].map((ticket) => ({
          no: ticket.no,
          pcName: ticket.pcName,
          clientId: ticket.clientId,
          clientName: ticket.clientName,
          items: [...ticket.items.values()].map((item) => ({
            id: item.id,
            name: item.name,
            icon: item.icon,
            imagePath: item.imagePath,
            price: item.price,
            normalPrice: item.normalPrice,
            wholesalePrice: item.wholesalePrice,
            qty: item.qty,
            priceMode: item.priceMode,
          })),
        })),
      };
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      /* sessionStorage bloqueado: se sigue en memoria */
    }
  }

  function restoreTickets() {
    let payload = null;
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      payload = raw ? JSON.parse(raw) : null;
    } catch {
      payload = null;
    }
    if (!payload || !Array.isArray(payload.tickets) || !payload.tickets.length) return false;

    const tickets = new Map();
    for (const rawTicket of payload.tickets) {
      const ticketNo = Math.trunc(toNum(rawTicket && rawTicket.no, 0));
      if (ticketNo <= 0) continue;
      const ticket = emptyTicket(ticketNo);
      ticket.pcName = toStr(rawTicket.pcName || 'Sin asignar');
      ticket.clientId = rawTicket.clientId === undefined || rawTicket.clientId === null
        ? null
        : toNum(rawTicket.clientId, 0);
      ticket.clientName = toStr(rawTicket.clientName || 'Público general');
      if (Array.isArray(rawTicket.items)) {
        for (const rawItem of rawTicket.items) {
          const id = toStr(rawItem && rawItem.id);
          const name = toStr(rawItem && rawItem.name).trim();
          if (!id || !name) continue;
          const price = round2(toNum(rawItem.price, 0));
          const qty = Math.min(MAX_QTY, Math.max(1, Math.trunc(toNum(rawItem.qty, 1))));
          ticket.items.set(id, {
            id,
            name,
            icon: toStr(rawItem.icon || ICON_EMOJI.general),
            imagePath: toStr(rawItem.imagePath || rawItem.image_path || ''),
            price,
            normalPrice: round2(toNum(rawItem.normalPrice, price)),
            wholesalePrice: round2(toNum(rawItem.wholesalePrice, 0)),
            qty,
            priceMode: toStr(rawItem.priceMode || 'normal'),
          });
        }
      }
      tickets.set(ticketNo, ticket);
    }
    if (!tickets.size) return false;
    state.tickets = tickets;
    state.nextTicketNo = Math.max(
      Math.trunc(toNum(payload.next, 1)),
      ...[...tickets.keys()].map((no) => no + 1),
    );
    state.currentNo = tickets.has(Math.trunc(toNum(payload.current, 0)))
      ? Math.trunc(toNum(payload.current, 0))
      : [...tickets.keys()].sort((a, b) => a - b)[0];
    return true;
  }

  function createTicketSwitch() {
    const base = currentTicket();
    const ticket = emptyTicket(state.nextTicketNo++);
    ticket.pcName = base.pcName;
    ticket.clientId = base.clientId;
    ticket.clientName = base.clientName;
    state.tickets.set(ticket.no, ticket);
    state.currentNo = ticket.no;
    persistTickets();
    renderAll();
    focusScanner();
  }

  function setCurrentTicket(no) {
    if (!state.tickets.has(no)) return;
    state.tickets.get(no);
    state.currentNo = no;
    persistTickets();
    renderAll();
  }

  function switchTicket() {
    const nos = [...state.tickets.keys()].sort((a, b) => a - b);
    if (nos.length <= 1) {
      createTicketSwitch();
      return;
    }
    const idx = nos.indexOf(state.currentNo);
    const next = nos[(idx + 1) % nos.length];
    setCurrentTicket(next);
  }

  function removeTicket(no) {
    state.tickets.delete(no);
    if (state.currentNo === no) {
      const remaining = [...state.tickets.keys()].sort((a, b) => a - b);
      if (remaining.length) state.currentNo = remaining[0];
      else {
        const fresh = emptyTicket(state.nextTicketNo++);
        state.tickets.set(fresh.no, fresh);
        state.currentNo = fresh.no;
      }
    }
    persistTickets();
    renderAll();
  }

  function finalizeCurrentTicket() {
    const ticket = currentTicket();
    ticket.items.clear();
    ticket.no = state.nextTicketNo++;
    state.currentNo = ticket.no;
    persistTickets();
    renderAll();
  }

  /* ── carrito ──────────────────────────────────────────────────────────── */


  function addProduct(product, qty = 1) {
    if (!product) return;
    const ticket = currentTicket();
    const amount = Math.max(1, Math.trunc(toNum(qty, 1)));
    const existing = ticket.items.get(product.id);
    const wholesalePrice = product.wholesaleEnabled !== false && product.wholesale > 0 ? round2(product.wholesale) : 0;
    if (existing) {
      existing.qty = Math.min(MAX_QTY, existing.qty + amount);
      existing.normalPrice = product.price > 0 ? product.price : existing.normalPrice;
      existing.wholesalePrice = wholesalePrice || existing.wholesalePrice || 0;
      existing.price = existing.priceMode === 'wholesale' && existing.wholesalePrice > 0
        ? existing.wholesalePrice
        : (product.price > 0 ? product.price : existing.price);
      existing.imagePath = product.imagePath || product.image_path || product.imageUrl || existing.imagePath || '';
    } else {
      const item = {
        id: product.id,
        name: product.name,
        icon: product.icon,
        imagePath: product.imagePath || product.image_path || product.imageUrl || '',
        price: product.price,
        normalPrice: product.price,
        wholesalePrice,
        qty: Math.min(MAX_QTY, amount),
        priceMode: 'normal',
      };
      if (state.wholesaleMode && wholesalePrice > 0) {
        item.price = wholesalePrice;
        item.priceMode = 'wholesale';
      }
      ticket.items.set(product.id, item);
    }
    persistTickets();
    renderCart();
    renderChips();
    if (product.price <= 0) {
      toast(ctx, `${product.name} tiene precio $0.00: editá el precio en el ticket antes de cobrar.`, 'info');
    }
  }

  function setItemWholesale(item, enabled) {
    if (!item) return false;
    if (!(item.wholesalePrice > 0)) return false;
    if (enabled) {
      item.normalPrice = item.normalPrice || item.price;
      item.price = item.wholesalePrice;
      item.priceMode = 'wholesale';
    } else {
      item.price = item.normalPrice || item.price;
      item.priceMode = 'normal';
    }
    persistTickets();
    renderCart();
    return true;
  }

  function toggleItemWholesale(item) {
    if (!item) return;
    const next = item.priceMode !== 'wholesale';
    if (!setItemWholesale(item, next)) {
      toast(ctx, `${item.name} no tiene precio de mayoreo configurado.`, 'warn');
    }
  }

  function toggleWholesaleMode() {
    state.wholesaleMode = !state.wholesaleMode;
    const ticket = currentTicket();
    const missing = [];
    for (const item of ticket.items.values()) {
      if (state.wholesaleMode) {
        if (!setItemWholesale(item, true)) missing.push(item.name);
      } else {
        setItemWholesale(item, false);
      }
    }
    if (refs.wholesaleBtn) {
      refs.wholesaleBtn.classList.toggle('is-active', state.wholesaleMode);
      refs.wholesaleBtn.textContent = state.wholesaleMode ? 'Precio mayoreo: ON' : 'Precio mayoreo';
    }
    persistTickets();
    renderCart();
    if (missing.length) toast(ctx, `Sin precio mayoreo: ${missing.join(', ')}.`, 'warn');
    else if (state.wholesaleMode) toast(ctx, 'Precio de mayoreo aplicado al ticket.', 'info');
  }

  function removeProduct(id) {
    const ticket = currentTicket();
    ticket.items.delete(id);
    persistTickets();
    renderCart();
    renderChips();
  }

  function setQty(id, value) {
    const ticket = currentTicket();
    const item = ticket.items.get(id);
    if (!item) return;
    const qty = Math.min(MAX_QTY, Math.max(1, Math.trunc(toNum(value, 1))));
    item.qty = qty;
    persistTickets();
    renderCart();
    renderChips();
  }

  function setPrice(id, value) {
    const ticket = currentTicket();
    const item = ticket.items.get(id);
    if (!item) return;
    const price = round2(toNum(value, item.price));
    if (!Number.isFinite(price) || price <= 0) {
      toast(ctx, 'El precio unitario debe ser mayor a cero.', 'err');
      renderCart();
      return;
    }
    item.price = price;
    item.priceMode = 'manual';
    persistTickets();
    renderCart();
    renderChips();
  }

  function findProduct(query) {
    const q = toStr(query).trim();
    if (!q) return null;
    const lower = q.toLowerCase();
    const exactBarcode = state.products.find((p) => p.barcode && p.barcode.toLowerCase() === lower);
    if (exactBarcode) return exactBarcode;
    const exactName = state.products.find((p) => p.name.toLowerCase() === lower);
    if (exactName) return exactName;
    const byPartial = state.products.filter((p) => p.name.toLowerCase().includes(lower));
    if (byPartial.length === 1) return byPartial[0];
    if (byPartial.length > 1) {
      // múltiples coincidencias: se agrega la primera y se avisa
      toast(ctx, `Varios productos coinciden con “${q}”. Se agregó ${byPartial[0].name}.`, 'info');
      return byPartial[0];
    }
    return null;
  }

  function submitScan() {
    if (!refs.scan) return;
    const query = refs.scan.value.trim();
    if (!query) return;
    const product = findProduct(query);
    if (!product) {
      toast(ctx, `Producto no encontrado: ${query}`, 'err');
      if (refs.scan.select) refs.scan.select();
      return;
    }
    addProduct(product);
    refs.scan.value = '';
    focusScanner();
  }

  function focusScanner() {
    try { if (refs.scan) refs.scan.focus(); } catch { /* noop */ }
  }

  /* ── render: contexto PC / cliente ────────────────────────────────────── */

  function renderPcSelect() {
    if (!refs.pc) return;
    const ticket = currentTicket();
    const current = toStr(refs.pc.value) || ticket.pcName || 'Sin asignar';
    refs.pc.textContent = '';
    refs.pc.appendChild(el('option', { text: 'Sin asignar', attrs: { value: '' } }));
    for (const name of state.stationNames) {
      refs.pc.appendChild(el('option', { text: name, attrs: { value: name } }));
    }
    const wanted = ticket.pcName && ticket.pcName !== 'Sin asignar' ? ticket.pcName : current;
    if (wanted && state.stationNames.includes(wanted)) refs.pc.value = wanted;
    else refs.pc.value = '';
  }

  function renderClientSelect() {
    if (!refs.client) return;
    const ticket = currentTicket();
    refs.client.textContent = '';
    refs.client.appendChild(el('option', { text: 'Público general', attrs: { value: '' } }));
    for (const client of state.clientOptions) {
      const label = `${client.name}${client.username ? ` (@${client.username})` : ''}`;
      refs.client.appendChild(el('option', { text: label, attrs: { value: String(client.id) } }));
    }
    if (ticket.clientId && state.clientsById.has(ticket.clientId)) {
      refs.client.value = String(ticket.clientId);
    } else {
      refs.client.value = '';
    }
  }

  function renderContextHint() {
    if (!refs.contextHint) return;
    const ticket = currentTicket();
    const client = ticket.clientId ? state.clientsById.get(ticket.clientId) : null;
    const clientLabel = client ? client.name : (ticket.clientName || 'Público general');
    const balance = client ? ` · saldo ${state.fmt.money(client.balance)}` : '';
    setText(refs.contextHint, `${ticket.pcName || 'Sin asignar'} · ${clientLabel}${balance}`);
  }

  /* ── render: chips de tickets ─────────────────────────────────────────── */

  function renderChips() {
    if (!refs.chips) return;
    refs.chips.textContent = '';
    const nos = [...state.tickets.keys()].sort((a, b) => a - b);
    for (const no of nos) {
      const ticket = state.tickets.get(no);
      const isCurrent = no === state.currentNo;
      const chip = el('div', {
        class: `ven-chip ${isCurrent ? 'ven-chip--current' : ''}`.trim(),
        attrs: { role: 'tab', 'aria-selected': String(isCurrent) },
      });
      const body = el('button', {
        class: 'ven-chip__body',
        attrs: {
          type: 'button',
          title: isCurrent ? 'Ticket actual' : `Cambiar al ticket ${folioLabel(no)}`,
        },
        on: { click: () => setCurrentTicket(no) },
      }, [
        el('span', { class: 'ven-chip__folio', text: folioLabel(no) }),
        el('span', { class: 'ven-chip__total mono', text: state.fmt.money(ticketTotal(ticket)) }),
      ]);
      chip.appendChild(body);
      const closeBtn = el('button', {
        class: 'ven-chip__close',
        text: '✕',
        attrs: { type: 'button', 'aria-label': `Cerrar ticket ${folioLabel(no)}` },
        on: {
          click: async (event) => {
            if (event && event.stopPropagation) event.stopPropagation();
            await closeTicket(no);
          },
        },
      });
      chip.appendChild(closeBtn);
      refs.chips.appendChild(chip);
    }
  }

  async function closeTicket(no) {
    const ticket = state.tickets.get(no);
    if (!ticket) return;
    const count = ticketCount(ticket);
    if (count > 0) {
      const ok = await askConfirm(ctx, {
        title: `Cerrar ticket ${folioLabel(no)}`,
        text: `El ticket tiene ${count} artículo${count === 1 ? '' : 's'} sin cobrar por ${state.fmt.money(ticketTotal(ticket))}. ¿Descartarlo?`,
        ok: 'Descartar ticket',
        cancel: 'Cancelar',
      });
      if (!ok) return;
    }
    removeTicket(no);
    toast(ctx, `Ticket ${folioLabel(no)} cerrado.`, 'info');
    focusScanner();
  }

  /* ── render: carrito / total / acciones ───────────────────────────────── */

  function renderCart() {
    const ticket = currentTicket();
    const items = [...ticket.items.values()];
    const total = ticketTotal(ticket);
    const count = ticketCount(ticket);

    setText(refs.folio, `#${folioLabel(ticket.no).replace(/^T-/, '')}`);
    setText(refs.meta, `${count} artículo${count === 1 ? '' : 's'} · ${state.fmt.money(total)}`);
    setText(refs.count, `${count} artículo${count === 1 ? '' : 's'}`);
    setText(refs.total, state.fmt.money(total));
    renderTicketPromo(ticket, total);

    if (refs.lines) {
      refs.lines.textContent = '';
      const fragment = document.createDocumentFragment();
      for (const item of items) fragment.appendChild(buildCartRow(item));
      refs.lines.appendChild(fragment);
    }
    setHidden(refs.table, items.length === 0);
    setHidden(refs.empty, items.length > 0);

    if (refs.wholesaleBtn) {
      refs.wholesaleBtn.classList.toggle('is-active', state.wholesaleMode);
      refs.wholesaleBtn.textContent = state.wholesaleMode ? 'Precio mayoreo: ON' : 'Precio mayoreo';
      refs.wholesaleBtn.disabled = state.busy;
    }
    const chargeDisabled = !canPos || state.busy || items.length === 0 || total <= 0;
    if (refs.charge) refs.charge.disabled = chargeDisabled;
    if (refs.switchBtn) refs.switchBtn.disabled = state.busy;
    if (refs.pendingBtn) refs.pendingBtn.disabled = state.busy || items.length === 0;
    if (refs.deleteBtn) refs.deleteBtn.disabled = state.busy;
    if (refs.printLast) refs.printLast.disabled = state.busy;
    if (refs.dayBtn) refs.dayBtn.disabled = state.busy;
    if (refs.refundBtn) refs.refundBtn.disabled = state.busy || !canPos;
    if (refs.income) refs.income.disabled = state.busy || !canPos;
    if (refs.expense) refs.expense.disabled = state.busy || !canPos;
    if (refs.closeCash) refs.closeCash.disabled = state.busy || !canPos;
    renderContextHint();
  }

  function buildCartRow(item) {
    const tr = el('tr');

    const nameCell = el('td');
    nameCell.appendChild(el('div', { class: 'ven-item' }, [
      productArt(item, 'ven-item__icon'),
      el('span', { class: 'ven-item__name', text: item.name }),
      item.wholesalePrice > 0
        ? el('button', {
          class: `ven-wholesale-chip${item.priceMode === 'wholesale' ? ' is-on' : ''}`,
          text: item.priceMode === 'wholesale' ? 'Mayoreo' : 'Normal',
          attrs: { type: 'button', title: 'Alternar precio mayoreo de este artículo' },
          on: { click: () => toggleItemWholesale(item) },
        })
        : null,
    ]));
    tr.appendChild(nameCell);

    const qtyCell = el('td', { class: 'ven-col-qty' });
    const qtyBox = el('div', { class: 'ven-qty' });
    qtyBox.appendChild(el('button', {
      class: 'ven-qty__btn',
      text: '−',
      attrs: { type: 'button', 'aria-label': `Quitar uno de ${item.name}` },
      on: { click: () => setQty(item.id, item.qty - 1) },
    }));
    const qtyInput = el('input', {
      class: 'ven-qty__input',
      attrs: { type: 'number', min: '1', max: String(MAX_QTY), step: '1', value: String(item.qty), 'aria-label': `Cantidad de ${item.name}` },
      on: {
        change: () => setQty(item.id, qtyInput.value),
        keydown: (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); setQty(item.id, qtyInput.value); } },
      },
    });
    qtyBox.appendChild(qtyInput);
    qtyBox.appendChild(el('button', {
      class: 'ven-qty__btn',
      text: '+',
      attrs: { type: 'button', 'aria-label': `Agregar uno de ${item.name}` },
      on: { click: () => setQty(item.id, item.qty + 1) },
    }));
    qtyCell.appendChild(qtyBox);
    tr.appendChild(qtyCell);

    const priceCell = el('td', { class: 'ven-col-money' });
    const priceInput = el('input', {
      class: 'ven-price-input',
      attrs: {
        type: 'number',
        min: '0.01',
        step: '0.01',
        value: round2(item.price).toFixed(2),
        'aria-label': `Precio unitario de ${item.name}`,
      },
      on: {
        change: () => setPrice(item.id, priceInput.value),
        keydown: (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); setPrice(item.id, priceInput.value); } },
      },
    });
    priceCell.appendChild(priceInput);
    tr.appendChild(priceCell);

    tr.appendChild(el('td', { class: 'ven-subtotal mono', text: state.fmt.money(item.price * item.qty) }));

    const actCell = el('td', { class: 'ven-col-act' });
    actCell.appendChild(el('button', {
      class: 'ven-row-del',
      text: '✕',
      attrs: { type: 'button', 'aria-label': `Quitar ${item.name} del ticket`, title: 'Quitar del ticket' },
      on: { click: () => removeProduct(item.id) },
    }));
    tr.appendChild(actCell);

    return tr;
  }

  /* ── render: catálogo de productos ────────────────────────────────────── */

  function categoryNames() {
    const set = new Set();
    for (const product of state.products) set.add(product.category || 'Otros');
    const rest = [...set].filter((c) => !CATEGORY_ORDER.includes(c)).sort((a, b) => a.localeCompare(b, 'es'));
    const ordered = CATEGORY_ORDER.filter((c) => set.has(c)).concat(rest);
    return ['Todo', ...ordered];
  }

  function renderCategories() {
    if (!refs.cats) return;
    const names = categoryNames();
    if (!names.includes(state.category)) state.category = 'Todo';
    refs.cats.textContent = '';
    for (const name of names) {
      const btn = el('button', {
        class: `ven-cat ${name === state.category ? 'ven-cat--active' : ''}`.trim(),
        text: name,
        attrs: { type: 'button', 'aria-pressed': String(name === state.category) },
        on: {
          click: () => {
            state.category = name;
            renderCategories();
            renderProducts();
          },
        },
      });
      refs.cats.appendChild(btn);
    }
  }

  function filteredProducts() {
    const query = state.productQuery.trim().toLowerCase();
    return state.products.filter((product) => {
      if (state.category !== 'Todo' && product.category !== state.category) return false;
      if (!query) return true;
      return product.name.toLowerCase().includes(query)
        || product.barcode.toLowerCase().includes(query)
        || product.category.toLowerCase().includes(query);
    });
  }

  function renderProducts() {
    if (!refs.products) return;
    refs.products.textContent = '';
    const list = filteredProducts();

    setText(refs.productCount, state.productsLoaded
      ? `${state.fmt.int(list.length)} de ${state.fmt.int(state.products.length)}`
      : '—');

    if (!state.productsLoaded) {
      setHidden(refs.productsEmpty, false);
      refs.productsEmpty.textContent = '';
      refs.productsEmpty.appendChild(el('span', { class: 'ven-empty__icon', text: '⏳' }));
      refs.productsEmpty.appendChild(el('p', { text: 'Cargando productos…' }));
      return;
    }

    if (!state.products.length) {
      setHidden(refs.productsEmpty, false);
      refs.productsEmpty.textContent = '';
      refs.productsEmpty.appendChild(el('span', { class: 'ven-empty__icon', text: '📦' }));
      refs.productsEmpty.appendChild(el('p', { text: 'Sin productos configurados.' }));
      refs.productsEmpty.appendChild(el('p', {
        class: 'muted',
        text: 'Cargalos desde Configuración → Ventas (sales_products_json).',
      }));
      return;
    }

    if (!list.length) {
      setHidden(refs.productsEmpty, false);
      refs.productsEmpty.textContent = '';
      refs.productsEmpty.appendChild(el('span', { class: 'ven-empty__icon', text: '⌕' }));
      refs.productsEmpty.appendChild(el('p', { text: 'Ningún producto coincide con la búsqueda.' }));
      return;
    }

    setHidden(refs.productsEmpty, true);
    const fragment = document.createDocumentFragment();
    for (const product of list) {
      const card = el('button', {
        class: 'ven-product',
        attrs: { type: 'button', title: `${product.name} — ${state.fmt.money(product.price)}` },
        on: { click: () => { addProduct(product); focusScanner(); } },
      }, [
        productArt(product, 'ven-product__icon'),
        el('span', { class: 'ven-product__name', text: product.name }),
        el('span', { class: 'ven-product__price mono', text: state.fmt.money(product.price) }),
        el('span', {
          class: 'ven-product__meta',
          text: product.barcode || product.category || '',
        }),
      ]);
      card.dataset.i18nSkip = '1';
      fragment.appendChild(card);
    }
    refs.products.appendChild(fragment);
  }

  /* ── render: promociones ──────────────────────────────────────────────── */

  function renderPromos() {
    if (!refs.promos || !refs.promosItems) return;
    const promos = Array.isArray(state.promoData) ? state.promoData : [];
    const rewards = Array.isArray(state.rewardData) ? state.rewardData : [];
    if (!promos.length && !rewards.length) {
      setHidden(refs.promos, true);
      return;
    }
    setHidden(refs.promos, false);
    refs.promosItems.textContent = '';
    for (const promo of promos) {
      const p = promo && typeof promo === 'object' ? promo : {};
      const parts = [];
      if (toNum(p.discount_percent, 0) > 0) parts.push(`${toNum(p.discount_percent, 0)}% desc.`);
      if (toNum(p.bonus_minutes, 0) > 0) parts.push(`+${toNum(p.bonus_minutes, 0)} min`);
      if (toNum(p.bonus_balance, 0) > 0) parts.push(`+${state.fmt.money(toNum(p.bonus_balance, 0))}`);
      if (!parts.length && toStr(p.description).trim()) parts.push(toStr(p.description).trim().slice(0, 60));
      refs.promosItems.appendChild(el('span', { class: 'ven-promo' }, [
        el('span', { text: '🏷' }),
        el('b', { text: toStr(p.title || p.name || 'Promoción') }),
        parts.length ? el('span', { text: parts.join(' · ') }) : null,
      ]));
    }
    for (const reward of rewards) {
      const r = reward && typeof reward === 'object' ? reward : {};
      refs.promosItems.appendChild(el('span', { class: 'ven-promo ven-promo--reward' }, [
        el('span', { text: '🎁' }),
        el('b', { text: toStr(r.name || 'Premio') }),
        el('span', { text: `${state.fmt.int(toNum(r.points_cost, 0))} pts` }),
      ]));
    }
  }

  /* ── render: medallas del día ─────────────────────────────────────────── */

  function isToday(record) {
    const saleDate = toStr(record.sale_date) || isoDateLocal(record.created_at);
    return saleDate === todayIso();
  }

  function todaySales() {
    return state.history.filter((record) => isToday(record));
  }

  function renderBadges() {
    const today = todaySales();
    const charged = today.filter((record) => (record.status || '').toLowerCase() === 'cobrada');
    const total = charged.reduce((acc, record) => acc + toNum(record.total, 0), 0);
    setText(
      refs.badgesCount,
      `${state.fmt.int(charged.length)} venta${charged.length === 1 ? '' : 's'} hoy`,
    );
    setText(refs.badgesTotal, `${state.fmt.money(total)} total`);
  }

  /* ── render global ────────────────────────────────────────────────────── */

  function renderAll() {
    renderPcSelect();
    renderClientSelect();
    renderContextHint();
    renderChips();
    renderCart();
  }

  /* ── carga de datos ───────────────────────────────────────────────────── */

  async function loadConfig() {
    try {
      const config = await ctx.api.get('/config/');
      if (state.disposed) return;
      state.config = config && typeof config === 'object' ? config : {};
      state.products = normalizeProducts(parseJsonArray(state.config.sales_products_json));
      state.history = normalizeHistory(parseJsonArray(state.config.sales_history_json));
      state.printerCfg = parseJsonObject(state.config.sales_ticket_printer_json);
    } catch (err) {
      if (state.disposed) return;
      state.products = [];
      state.history = [];
      console.warn('[ventas] config', errMsg(err));
    } finally {
      state.productsLoaded = true;
      if (!state.disposed) {
        renderCategories();
        renderProducts();
        renderBadges();
      }
    }
  }

  async function loadClients() {
    try {
      const data = await ctx.api.get('/clients/', { active_only: true });
      if (state.disposed) return;
      state.clientOptions = normalizeClients(data);
      state.clientsById = new Map(state.clientOptions.map((client) => [client.id, client]));
    } catch (err) {
      if (state.disposed) return;
      state.clientOptions = [];
      state.clientsById = new Map();
      console.warn('[ventas] clients', errMsg(err));
    } finally {
      if (!state.disposed) {
        renderClientSelect();
        renderContextHint();
      }
    }
  }

  async function loadStations() {
    try {
      let stations = null;
      if (ctx.store && Array.isArray(ctx.store.stations) && ctx.store.stations.length) {
        stations = ctx.store.stations;
      } else if (ctx.store && typeof ctx.store.refreshStations === 'function') {
        stations = await ctx.store.refreshStations();
      }
      if (!Array.isArray(stations)) {
        const fallback = await ctx.api.get('/stations/');
        stations = Array.isArray(fallback) ? fallback : [];
      }
      if (state.disposed) return;
      state.stationNames = normalizeStations(stations);
    } catch (err) {
      if (state.disposed) return;
      state.stationNames = [];
      console.warn('[ventas] stations', errMsg(err));
    } finally {
      if (!state.disposed) {
        renderPcSelect();
        renderContextHint();
      }
    }
  }

  async function loadPromos() {
    const [promos, rewards] = await Promise.allSettled([
      ctx.api.get('/promotions/active'),
      ctx.api.get('/rewards/active'),
    ]);
    if (state.disposed) return;
    state.promoData = promos.status === 'fulfilled' && Array.isArray(promos.value) ? promos.value : [];
    state.rewardData = rewards.status === 'fulfilled' && Array.isArray(rewards.value) ? rewards.value : [];
    renderPromos();
  }

  /* ── historial: lectura y escritura (read-modify-write) ───────────────── */

  function buildTicketRecord(ticket, extra = {}) {
    const items = ticketItemsArray(ticket);
    const total = ticketTotal(ticket);
    const now = new Date();
    return {
      ticket_no: ticket.no,
      folio: folioLabel(ticket.no),
      client_name: ticket.clientName || 'Público general',
      client_id: ticket.clientId || null,
      pc_name: ticket.pcName || 'Sin asignar',
      cashier: cashierName,
      operator_id: currentUserId || null,
      status: 'Cobrada',
      payment_method: '',
      payment_method_code: '',
      total,
      item_count: ticketCount(ticket),
      items,
      created_at: now.toISOString(),
      sale_date: todayIso(),
      date_label: now.toLocaleString('es-MX', {
        day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
      }),
      time_label: now.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' }),
      print_mode: '',
      ...extra,
    };
  }

  async function readHistoryFresh() {
    const config = await ctx.api.get('/config/');
    return normalizeHistory(parseJsonArray((config || {}).sales_history_json));
  }

  async function writeHistory(list) {
    await ctx.api.post('/config/bulk', {
      items: { sales_history_json: JSON.stringify(list) },
    });
    state.history = list;
  }

  async function appendHistory(record) {
    const fresh = await readHistoryFresh();
    const list = [record, ...fresh];
    await writeHistory(list);
    return list;
  }

  async function markHistoryStatus(ticketNo, status) {
    const fresh = await readHistoryFresh();
    const list = fresh.map((record) => (
      record.ticket_no === ticketNo ? { ...record, status } : record
    ));
    await writeHistory(list);
    return list;
  }

  function saleSummary(record) {
    const parts = (record.items || []).map((item) => `${item.qty}× ${item.name}`);
    const text = parts.join(', ');
    return text.length > 140 ? `${text.slice(0, 137)}…` : text;
  }

  async function registerCashMovement({ amount, description, method }) {
    return ctx.api.post('/dashboard/cash-movement', {
      amount: round2(amount),
      description,
      payment_method: method,
      operator_id: currentUserId || null,
    });
  }

  /* ── cobrar ───────────────────────────────────────────────────────────── */

  function openCheckout() {
    const ticket = currentTicket();
    if (!ticket.items.size) {
      toast(ctx, 'Agregá artículos al ticket antes de cobrar.', 'err');
      focusScanner();
      return;
    }
    const total = ticketTotal(ticket);
    if (total <= 0) {
      toast(ctx, 'El total del ticket debe ser mayor a cero. Revisá los precios.', 'err');
      return;
    }
    const snapshot = {
      ticketNo: ticket.no,
      items: ticketItemsArray(ticket),
      total,
      count: ticketCount(ticket),
      clientId: ticket.clientId,
      clientName: ticket.clientName,
      pcName: ticket.pcName,
    };
    const client = snapshot.clientId ? state.clientsById.get(snapshot.clientId) : null;
    let method = 'cash';
    let bodyEl = null;

    const errorEl = el('div', { class: 'ven-form__error', attrs: { role: 'alert' } });
    const payGrid = el('div', { class: 'ven-pay' });
    const payButtons = new Map();

    const paintPay = () => {
      for (const [key, btn] of payButtons.entries()) {
        btn.classList.toggle('ven-pay__btn--active', key === method);
        btn.setAttribute('aria-pressed', String(key === method));
      }
    };

    for (const option of PAY_METHODS) {
      const disabled = option.key === 'wallet' && !snapshot.clientId;
      const btn = el('button', {
        class: 'ven-pay__btn',
        attrs: {
          type: 'button',
          'aria-pressed': 'false',
          disabled: disabled ? 'disabled' : false,
          title: disabled ? 'Solo disponible con cliente registrado' : option.label,
        },
        on: {
          click: () => {
            if (disabled) return;
            method = option.key;
            paintPay();
            setText(errorEl, '');
          },
        },
      }, [
        el('span', { class: 'ven-pay__icon', text: option.icon }),
        el('span', { text: option.label }),
      ]);
      if (disabled) btn.disabled = true;
      payButtons.set(option.key, btn);
      payGrid.appendChild(btn);
    }

    const summary = el('div', { class: 'ven-summary' });
    const row = (label, value, extraClass = '') => el('div', {
      class: `ven-summary__row ${extraClass}`.trim(),
    }, [
      el('span', { text: label }),
      el('strong', { class: 'mono', text: value }),
    ]);
    summary.appendChild(row('Artículos', state.fmt.int(snapshot.count)));
    summary.appendChild(row('Cliente', snapshot.clientName || 'Público general'));
    summary.appendChild(row('PC', snapshot.pcName || 'Sin asignar'));
    if (client) summary.appendChild(row('Saldo disponible', state.fmt.money(client.balance)));
    summary.appendChild(row('Total a cobrar', state.fmt.money(snapshot.total), 'ven-summary__row--total'));

    const amountBox = el('div', { class: 'ven-amount' }, [
      el('span', { text: 'TOTAL' }),
      el('strong', { class: 'mono', text: state.fmt.money(snapshot.total) }),
    ]);

    const form = el('div', { class: 'ven-form' }, [amountBox, payGrid, summary, errorEl]);
    paintPay();

    const doCharge = async (printMode, close) => {
      if (state.busy || state.charging) return;
      // Validación de saldo ANTES de cualquier petición.
      if (method === 'wallet') {
        if (!snapshot.clientId) {
          setText(errorEl, 'Elegí un cliente registrado para cobrar con saldo.');
          return;
        }
        const current = state.clientsById.get(snapshot.clientId);
        const balance = current ? current.balance : (client ? client.balance : 0);
        if (balance < snapshot.total) {
          setText(errorEl, `Saldo insuficiente: disponible ${state.fmt.money(balance)}.`);
          return;
        }
      }
      setText(errorEl, '');
      state.charging = true;
      setBusy(true);
      modalBusy(bodyEl, true);

      const record = {
        ticket_no: snapshot.ticketNo,
        folio: folioLabel(snapshot.ticketNo),
        client_name: snapshot.clientName || 'Público general',
        client_id: snapshot.clientId || null,
        pc_name: snapshot.pcName || 'Sin asignar',
        cashier: cashierName,
        operator_id: currentUserId || null,
        status: 'Cobrada',
        payment_method: CASH_METHOD_LABEL[method] || 'Efectivo',
        payment_method_code: method,
        total: snapshot.total,
        item_count: snapshot.count,
        items: snapshot.items,
        created_at: new Date().toISOString(),
        sale_date: todayIso(),
        date_label: new Date().toLocaleString('es-MX', {
          day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
        }),
        time_label: new Date().toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' }),
        print_mode: printMode,
      };

      // Punto único de cobro:
      //  • efectivo/tarjeta/transferencia -> movimiento de caja (entra plata).
      //  • saldo -> NO se registra movimiento de caja: la plata ya entró cuando se
      //    recargó el saldo. Si se registraran las dos cosas, la caja contaría el
      //    importe dos veces. El cobro queda como débito de saldo + historial.
      const isWallet = method === 'wallet';
      try {
        if (isWallet) {
          await ctx.api.post(`/clients/${snapshot.clientId}/add-balance`, undefined, {
            amount: -snapshot.total,
            method: 'wallet',
          });
        } else {
          await registerCashMovement({
            amount: snapshot.total,
            description: `Venta POS: ${saleSummary(record)}`,
            method,
          });
        }
      } catch (err) {
        setText(errorEl, `No se pudo registrar el cobro: ${errMsg(err)}`);
        state.charging = false;
        setBusy(false);
        modalBusy(bodyEl, false);
        return;
      }

      // El cobro ya existe: de acá en adelante, ante un fallo se avisa pero se
      // cierra el ticket para no cobrar dos veces.
      try {
        await appendHistory(record);
      } catch (err) {
        toast(ctx, `Cobro registrado. Aviso: ${errMsg(err)}`, 'err');
      }

      renderBadges();
      if (printMode === 'charge_print') printTicket(record);
      close(true);
      finalizeCurrentTicket();
      setBusy(false);
      state.charging = false;
      modalBusy(bodyEl, false);
      const walletNote = method === 'wallet' ? ' con saldo' : '';
      toast(ctx, `Venta ${record.folio} cobrada${walletNote}: ${state.fmt.money(snapshot.total)}.`);
      if (isDemo(ctx)) toast(ctx, 'Modo demo: los cambios no se persisten al reiniciar.', 'info');
      void loadConfig();
      focusScanner();
    };

    openModal(ctx, {
      title: 'Cobrar venta',
      subtitle: `Ticket ${folioLabel(snapshot.ticketNo)} · ${snapshot.count} artículo${snapshot.count === 1 ? '' : 's'}`,
      width: 'min(620px, calc(100vw - 48px))',
      build(body) {
        bodyEl = body;
        body.appendChild(form);
        attachEnterSubmit(body);
      },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close(false) },
        {
          label: 'Cobrar sin imprimir',
          kind: '',
          onClick: (close) => doCharge('charge_no_print', close),
        },
        {
          label: 'Cobrar e imprimir',
          kind: 'primary',
          onClick: (close) => doCharge('charge_print', close),
        },
      ],
    });
  }

  /* ── pendiente / eliminar ─────────────────────────────────────────────── */

  async function savePendingTicket() {
    const ticket = currentTicket();
    if (!ticket.items.size) {
      toast(ctx, 'El ticket está vacío.', 'err');
      return;
    }
    const ok = await askConfirm(ctx, {
      title: 'Guardar ticket pendiente',
      text: `Se guarda el ticket ${folioLabel(ticket.no)} por ${state.fmt.money(ticketTotal(ticket))} como Pendiente. No se registra cobro en caja.`,
      ok: 'Guardar pendiente',
      cancel: 'Cancelar',
    });
    if (!ok) return;
    if (state.busy) return;
    setBusy(true);
    try {
      const record = buildTicketRecord(ticket, {
        status: 'Pendiente',
        payment_method: 'Pendiente',
        payment_method_code: '',
        print_mode: 'pending',
      });
      await appendHistory(record);
      renderBadges();
      finalizeCurrentTicket();
      toast(ctx, `Ticket ${record.folio} guardado como pendiente.`);
      void loadConfig();
      focusScanner();
    } catch (err) {
      toast(ctx, `No se pudo guardar el pendiente: ${errMsg(err)}`, 'err');
    } finally {
      setBusy(false);
    }
  }

  async function deleteCurrentTicket() {
    const ticket = currentTicket();
    if (!ticket.items.size) {
      toast(ctx, 'El ticket está vacío.', 'info');
      return;
    }
    const ok = await askConfirm(ctx, {
      title: `Eliminar ticket ${folioLabel(ticket.no)}`,
      text: `Se descartan ${ticketCount(ticket)} artículo${ticketCount(ticket) === 1 ? '' : 's'} por ${state.fmt.money(ticketTotal(ticket))}. Esta acción no se puede deshacer.`,
      ok: 'Eliminar ticket',
      cancel: 'Cancelar',
    });
    if (!ok) return;
    removeTicket(ticket.no);
    toast(ctx, `Ticket ${folioLabel(ticket.no)} eliminado.`, 'info');
    focusScanner();
  }

  /* ── ventas del día ───────────────────────────────────────────────────── */

  function statusBadge(status) {
    const value = toStr(status || 'Cobrada');
    const lower = value.toLowerCase();
    const kind = lower === 'cobrada' ? 'ok' : lower === 'pendiente' ? 'warn' : lower === 'devuelta' ? 'err' : 'muted';
    return el('span', { class: `ven-status ven-status--${kind}`, text: value });
  }

  function openDaySales() {
    const today = todaySales();
    const charged = today.filter((record) => (record.status || '').toLowerCase() === 'cobrada');
    const total = charged.reduce((acc, record) => acc + toNum(record.total, 0), 0);

    const wrap = el('div', { class: 'ven-form' });
    const summary = el('div', { class: 'ven-summary' });
    summary.appendChild(el('div', { class: 'ven-summary__row' }, [
      el('span', { text: 'Ventas cobradas' }),
      el('strong', { class: 'mono', text: state.fmt.int(charged.length) }),
    ]));
    summary.appendChild(el('div', { class: 'ven-summary__row' }, [
      el('span', { text: 'Pendientes' }),
      el('strong', {
        class: 'mono',
        text: state.fmt.int(today.filter((r) => (r.status || '').toLowerCase() === 'pendiente').length),
      }),
    ]));
    summary.appendChild(el('div', { class: 'ven-summary__row' }, [
      el('span', { text: 'Devueltas' }),
      el('strong', {
        class: 'mono',
        text: state.fmt.int(today.filter((r) => (r.status || '').toLowerCase() === 'devuelta').length),
      }),
    ]));
    summary.appendChild(el('div', { class: 'ven-summary__row ven-summary__row--total' }, [
      el('span', { text: 'Total cobrado hoy' }),
      el('strong', { class: 'mono', text: state.fmt.money(total) }),
    ]));
    wrap.appendChild(summary);

    if (!today.length) {
      wrap.appendChild(el('div', { class: 'ven-form__hint', text: 'Todavía no hay ventas registradas hoy.' }));
      openModal(ctx, {
        title: 'Ventas del día',
        subtitle: `${state.fmt.date(new Date().toISOString())}`,
        width: 'min(560px, calc(100vw - 48px))',
        build(body) { body.appendChild(wrap); },
        actions: [{ label: 'Cerrar', kind: 'primary', onClick: (close) => close(false) }],
      });
      return;
    }

    const tableWrap = el('div', { class: 'ven-mini-wrap' });
    const table = el('table', { class: 'ven-mini-table' });
    table.appendChild(el('thead', {}, [
      el('tr', {}, [
        el('th', { text: 'Folio' }),
        el('th', { text: 'Hora' }),
        el('th', { text: 'Cliente' }),
        el('th', { text: 'PC' }),
        el('th', { class: 'ven-col-money', text: 'Ítems' }),
        el('th', { class: 'ven-col-money', text: 'Total' }),
        el('th', { text: 'Método' }),
        el('th', { text: 'Estado' }),
        el('th', { text: '' }),
      ]),
    ]));
    const tbody = el('tbody');
    for (const record of today) {
      const tr = el('tr');
      tr.appendChild(el('td', { class: 'mono', text: record.folio || folioLabel(record.ticket_no) }));
      tr.appendChild(el('td', {
        class: 'mono',
        text: record.created_at ? state.fmt.time(record.created_at) : (record.time_label || '—'),
      }));
      tr.appendChild(el('td', { text: record.client_name || 'Público general' }));
      tr.appendChild(el('td', { class: 'muted', text: record.pc_name || 'Sin asignar' }));
      tr.appendChild(el('td', { class: 'ven-col-money mono', text: state.fmt.int(record.item_count) }));
      tr.appendChild(el('td', { class: 'ven-col-money mono', text: state.fmt.money(record.total) }));
      tr.appendChild(el('td', { text: record.payment_method || '—' }));
      const statusCell = el('td');
      statusCell.appendChild(statusBadge(record.status));
      tr.appendChild(statusCell);
      const actCell = el('td');
      actCell.appendChild(el('button', {
        class: 'btn btn--sm',
        text: 'Reimprimir',
        attrs: { type: 'button' },
        on: { click: () => printTicket(record) },
      }));
      tr.appendChild(actCell);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    tableWrap.appendChild(table);
    wrap.appendChild(tableWrap);

    openModal(ctx, {
      title: 'Ventas del día',
      subtitle: 'Tickets registrados hoy (folio, hora, cliente, PC, total, método y estado).',
      width: 'min(940px, calc(100vw - 48px))',
      build(body) { body.appendChild(wrap); },
      actions: [{ label: 'Cerrar', kind: 'primary', onClick: (close) => close(false) }],
    });
  }

  /* ── imprimir ─────────────────────────────────────────────────────────── */

  function businessValue(key, fallback) {
    return toStr(state.config[key] || state.printerCfg[key] || fallback || '').trim();
  }

  function fillPrintSheet(record) {
    setText(refs.printBusiness, businessValue('business_name', 'Ranch-Geek'));
    setText(refs.printAddress, businessValue('business_address', ''));
    setText(refs.printPhone, businessValue('business_phone', ''));
    setText(refs.printFolio, record.folio || folioLabel(record.ticket_no));
    setText(refs.printDate, record.date_label || state.fmt.date(record.created_at));
    setText(refs.printCashier, record.cashier || cashierName);
    setText(refs.printClient, record.client_name || 'Público general');
    setText(refs.printPc, record.pc_name || 'Sin asignar');
    setText(refs.printCount, state.fmt.int(record.item_count));
    setText(refs.printTotal, state.fmt.money(record.total));
    setText(refs.printMethod, record.payment_method || '—');
    setText(
      refs.printFooter,
      toStr(state.printerCfg.footer || '¡Gracias por su compra!').trim(),
    );

    if (refs.printItems) {
      refs.printItems.textContent = '';
      const includeUnit = state.printerCfg.include_unit_price !== false;
      for (const item of record.items || []) {
        const row = el('div', { class: 'ven-print__item' });
        row.appendChild(el('div', { class: 'ven-print__item-top' }, [
          el('span', { class: 'ven-print__item-name', text: `${item.qty} x ${item.name}` }),
          el('span', { text: state.fmt.money(item.subtotal) }),
        ]));
        if (includeUnit) {
          row.appendChild(el('div', {
            class: 'ven-print__item-unit',
            text: `${state.fmt.money(item.unit_price)} c/u`,
          }));
        }
        refs.printItems.appendChild(row);
      }
    }
  }

  /**
   * Imprime un ticket. Mueve la plantilla a <body> una sola vez para que la
   * regla `body > *:not(#ven-ticket-print)` de @media print funcione y el
   * resto del shell quede oculto. cleanup() la retira.
   */
  function printTicket(record) {
    if (!record) {
      toast(ctx, 'No hay ticket para imprimir.', 'info');
      return false;
    }
    fillPrintSheet(record);
    if (refs.printSheet && refs.printSheet.parentNode !== document.body) {
      document.body.appendChild(refs.printSheet);
      state.printMoved = true;
    }
    try {
      if (typeof window !== 'undefined' && typeof window.print === 'function') {
        window.print();
        return true;
      }
      toast(ctx, 'Este entorno no permite imprimir.', 'info');
    } catch (err) {
      console.warn('[ventas] print', err);
      toast(ctx, 'No se pudo abrir el diálogo de impresión.', 'err');
    }
    return false;
  }

  function printLast() {
    const today = todaySales().filter((record) => (record.status || '').toLowerCase() !== 'devuelta');
    if (!today.length) {
      toast(ctx, 'Todavía no hay ventas hoy para reimprimir.', 'info');
      return;
    }
    printTicket(today[0]);
  }

  /* ── devoluciones ─────────────────────────────────────────────────────── */

  function openRefunds() {
    const today = todaySales();
    const refundable = today.filter((record) => (record.status || '').toLowerCase() === 'cobrada');

    const wrap = el('div', { class: 'ven-form' });
    if (!refundable.length) {
      wrap.appendChild(el('div', {
        class: 'ven-form__hint',
        text: 'No hay ventas cobradas hoy disponibles para devolver.',
      }));
    } else {
      const tableWrap = el('div', { class: 'ven-mini-wrap' });
      const table = el('table', { class: 'ven-mini-table' });
      table.appendChild(el('thead', {}, [
        el('tr', {}, [
          el('th', { text: 'Folio' }),
          el('th', { text: 'Hora' }),
          el('th', { text: 'Cliente' }),
          el('th', { class: 'ven-col-money', text: 'Total' }),
          el('th', { text: 'Método' }),
          el('th', { text: '' }),
        ]),
      ]));
      const tbody = el('tbody');
      for (const record of refundable) {
        const tr = el('tr');
        tr.appendChild(el('td', { class: 'mono', text: record.folio || folioLabel(record.ticket_no) }));
        tr.appendChild(el('td', {
          class: 'mono',
          text: record.created_at ? state.fmt.time(record.created_at) : (record.time_label || '—'),
        }));
        tr.appendChild(el('td', { text: record.client_name || 'Público general' }));
        tr.appendChild(el('td', { class: 'ven-col-money mono', text: state.fmt.money(record.total) }));
        tr.appendChild(el('td', { text: record.payment_method || '—' }));
        const actCell = el('td');
        actCell.appendChild(el('button', {
          class: 'btn btn--sm btn--danger',
          text: 'Devolver',
          attrs: { type: 'button' },
          on: { click: (event) => refundTicket(record, event) },
        }));
        tr.appendChild(actCell);
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      tableWrap.appendChild(table);
      wrap.appendChild(tableWrap);
    }

    openModal(ctx, {
      title: 'Devoluciones',
      subtitle: 'Elegí una venta de hoy para registrar el egreso y marcarla como Devuelta.',
      width: 'min(800px, calc(100vw - 48px))',
      build(body) { body.appendChild(wrap); },
      actions: [{ label: 'Cerrar', kind: 'ghost', onClick: (close) => close(false) }],
    });
  }

  async function refundTicket(record, event) {
    if (state.busy) return;
    // La devolución sigue el mismo criterio que el cobro:
    //  • venta con saldo  -> se devuelve AL SALDO (no sale plata de la caja).
    //  • venta con caja   -> egreso negativo en la caja.
    const refundMethod = toStr(record.payment_method_code) || 'cash';
    const isWalletRefund = refundMethod === 'wallet' && Boolean(record.client_id);
    const ok = await askConfirm(ctx, {
      title: `Devolución del ticket ${record.folio}`,
      text: isWalletRefund
        ? `Se devuelven ${state.fmt.money(record.total)} al saldo del cliente y la venta queda marcada como Devuelta. Esta acción no se puede deshacer.`
        : `Se registra un egreso de ${state.fmt.money(record.total)} ("Devolución ticket ${record.folio}") y la venta queda marcada como Devuelta. Esta acción no se puede deshacer.`,
      ok: 'Registrar devolución',
      cancel: 'Cancelar',
    });
    if (!ok) return;
    setBusy(true);
    try {
      if (isWalletRefund) {
        await ctx.api.post(`/clients/${record.client_id}/add-balance`, undefined, {
          amount: Math.abs(toNum(record.total, 0)),
          method: 'wallet',
        });
      } else {
        await registerCashMovement({
          amount: -Math.abs(toNum(record.total, 0)),
          description: `Devolución ticket ${record.folio}`,
          method: refundMethod,
        });
      }
      await markHistoryStatus(record.ticket_no, 'Devuelta');
      renderBadges();
      const btn = event && event.target;
      if (btn && btn.closest) {
        const dialog = btn.closest('.dialog');
        const closeBtn = dialog ? dialog.querySelector('.dialog__foot .btn') : null;
        if (closeBtn) closeBtn.click();
      }
      toast(ctx, `Devolución registrada: ${record.folio} · ${state.fmt.money(record.total)}.`);
      if (isDemo(ctx)) toast(ctx, 'Modo demo: los cambios no se persisten al reiniciar.', 'info');
      void loadConfig();
    } catch (err) {
      toast(ctx, `No se pudo registrar la devolución: ${errMsg(err)}`, 'err');
    } finally {
      setBusy(false);
    }
  }

  /* ── ingreso / gasto ──────────────────────────────────────────────────── */

  function openCashMovement(mode) {
    const isIncome = mode === 'income';
    let bodyEl = null;
    let seq = 0;
    const nextId = () => `ven-mv-${++seq}-${Date.now() % 1000}`;

    const amountId = nextId();
    const amountInput = el('input', {
      class: 'input',
      attrs: {
        id: amountId, type: 'number', min: '0.01', step: '0.01',
        inputmode: 'decimal', placeholder: '0.00',
      },
    });
    const descId = nextId();
    const descInput = el('input', {
      class: 'input',
      attrs: {
        id: descId, type: 'text', maxlength: 160, autocomplete: 'off',
        placeholder: isIncome ? 'ej. Fondo de caja, venta mostrador…' : 'ej. Retiro para cambio, insumos…',
      },
    });
    const methodId = nextId();
    const methodSelect = el('select', { class: 'input', attrs: { id: methodId } });
    for (const option of PAY_METHODS.filter((m) => m.key !== 'wallet')) {
      methodSelect.appendChild(el('option', { text: option.label, attrs: { value: option.key } }));
    }

    const errorEl = el('div', { class: 'ven-form__error', attrs: { role: 'alert' } });
    const form = el('div', { class: 'ven-form' }, [
      el('div', { class: 'ven-form__row' }, [
        el('div', { class: 'field' }, [
          el('label', { text: 'Monto *', attrs: { for: amountId } }),
          amountInput,
        ]),
        el('div', { class: 'field' }, [
          el('label', { text: 'Método', attrs: { for: methodId } }),
          methodSelect,
        ]),
      ]),
      el('div', { class: 'field' }, [
        el('label', { text: 'Descripción *', attrs: { for: descId } }),
        descInput,
      ]),
      el('p', {
        class: 'ven-form__hint',
        text: isIncome
          ? 'Se suma al efectivo/tarjeta del día.'
          : 'Se registra como monto negativo (gasto o retiro).',
      }),
      errorEl,
    ]);

    openModal(ctx, {
      title: isIncome ? 'Registrar ingreso' : 'Registrar gasto',
      subtitle: 'POST /dashboard/cash-movement.',
      width: 'min(560px, calc(100vw - 48px))',
      build(body) {
        bodyEl = body;
        body.appendChild(form);
        attachEnterSubmit(body);
        try { amountInput.focus(); } catch { /* noop */ }
      },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close(false) },
        {
          label: isIncome ? 'Registrar ingreso' : 'Registrar gasto',
          kind: 'primary',
          onClick: async (close) => {
            const magnitude = Math.abs(toNum(amountInput.value, 0));
            const description = descInput.value.trim();
            if (!Number.isFinite(magnitude) || magnitude <= 0) {
              setText(errorEl, 'El monto debe ser mayor a cero.');
              return;
            }
            if (round2(magnitude) !== magnitude) {
              setText(errorEl, 'El monto admite como máximo dos decimales.');
              return;
            }
            if (description.length < 2) {
              setText(errorEl, 'Escribí una descripción (mínimo 2 caracteres).');
              return;
            }
            setText(errorEl, '');
            modalBusy(bodyEl, true);
            try {
              await registerCashMovement({
                amount: isIncome ? round2(magnitude) : -round2(magnitude),
                description,
                method: methodSelect.value,
              });
              toast(ctx, `${isIncome ? 'Ingreso' : 'Gasto'} registrado: ${state.fmt.money(magnitude)}.`);
              if (isDemo(ctx)) toast(ctx, 'Modo demo: los cambios no se persisten al reiniciar.', 'info');
              close(true);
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

  /* ── cierre de caja ───────────────────────────────────────────────────── */

  async function openCashClose() {
    let bodyEl = null;
    const today = todaySales();
    const charged = today.filter((record) => (record.status || '').toLowerCase() === 'cobrada');
    const fallbackTotal = charged.reduce((acc, record) => acc + toNum(record.total, 0), 0);
    let shift = null;
    try {
      shift = await ctx.api.get('/dashboard/cash-summary', {
        operator_id: currentUserId || undefined,
        register_name: cashRegisterName,
      });
    } catch (err) {
      shift = null;
    }
    const totalCash = shift ? toNum(shift.total_cash, 0) : fallbackTotal;
    const totalCard = shift ? toNum(shift.total_card, 0) : 0;
    const totalSessions = shift ? toNum(shift.total_sessions, 0) : 0;
    const totalSales = shift ? toNum(shift.total_sales, 0) : fallbackTotal;
    const totalGeneral = shift ? toNum(shift.total_general, 0) : 0;
    const total = shift ? toNum(shift.total, totalCash + totalCard) : totalCash + totalCard;
    const movements = shift ? toNum(shift.movements, charged.length) : charged.length;

    const summary = el('div', { class: 'ven-summary' });
    const row = (label, value, extra = '') => el('div', {
      class: `ven-summary__row ${extra}`.trim(),
    }, [el('span', { text: label }), el('strong', { class: 'mono', text: value })]);
    summary.appendChild(row('Movimientos del turno', state.fmt.int(movements)));
    summary.appendChild(row('Ventas POS', state.fmt.money(totalSales)));
    summary.appendChild(row('Sesiones de cyber', state.fmt.money(totalSessions)));
    summary.appendChild(row('Movimientos generales', state.fmt.money(totalGeneral)));
    summary.appendChild(row('Efectivo', state.fmt.money(totalCash)));
    summary.appendChild(row('Tarjeta', state.fmt.money(totalCard)));
    summary.appendChild(row('Total del turno', state.fmt.money(total), 'ven-summary__row--total'));

    const openingInput = el('input', {
      class: 'input', type: 'number', min: '0', step: '0.01', value: '0',
      attrs: { inputmode: 'decimal', placeholder: '0.00' },
    });
    const countedInput = el('input', {
      class: 'input', type: 'number', min: '0', step: '0.01', value: '',
      attrs: { inputmode: 'decimal', placeholder: 'Efectivo contado en caja' },
    });
    const differenceBox = row('Diferencia (contado − esperado)', state.fmt.money(0));
    const diffEl = differenceBox.lastChild;
    const updateDifference = () => {
      const opening = toNum(openingInput.value, 0);
      const counted = toNum(countedInput.value, 0);
      const expected = round2(opening + totalCash);
      const diff = round2(counted - expected);
      if (diffEl) {
        diffEl.textContent = state.fmt.money(diff);
        diffEl.classList.toggle('ven-summary__diff--bad', Math.abs(diff) > 0.009);
        diffEl.classList.toggle('ven-summary__diff--ok', Math.abs(diff) <= 0.009);
      }
    };
    openingInput.addEventListener('input', updateDifference);
    countedInput.addEventListener('input', updateDifference);

    const notesId = `ven-close-${Date.now() % 1000}`;
    const notes = el('textarea', {
      class: 'ven-note',
      attrs: { id: notesId, maxlength: 500, placeholder: 'Notas del cierre (opcional): billetes contados, diferencias, observaciones…' },
    });
    const errorEl = el('div', { class: 'ven-form__error', attrs: { role: 'alert' } });

    const form = el('div', { class: 'ven-form' }, [
      el('div', { class: 'ven-form__hint', text: 'El turno sigue abierto aunque cierres el sistema. Sólo se cierra al confirmar este corte. Incluye ventas POS, sesiones de cyber y movimientos generales.' }),
      summary,
      el('div', { class: 'ven-close-fields' }, [
        el('div', { class: 'field' }, [
          el('label', { text: 'Fondo inicial de caja' }),
          openingInput,
        ]),
        el('div', { class: 'field' }, [
          el('label', { text: 'Efectivo contado al cerrar' }),
          countedInput,
        ]),
      ]),
      differenceBox,
      el('div', { class: 'field' }, [
        el('label', { text: 'Notas del cierre', attrs: { for: notesId } }),
        notes,
      ]),
      errorEl,
    ]);

    openModal(ctx, {
      title: 'Cierre de caja',
      subtitle: 'Corte de ventas, sesiones de cyber y movimientos generales.',
      width: 'min(600px, calc(100vw - 48px))',
      build(body) {
        bodyEl = body;
        body.appendChild(form);
        updateDifference();
        try { notes.focus(); } catch { /* noop */ }
      },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close(false) },
        {
          label: 'Confirmar cierre',
          kind: 'danger',
          onClick: async (close) => {
            setText(errorEl, '');
            const opening = round2(toNum(openingInput.value, 0));
            const counted = countedInput.value === '' ? null : round2(toNum(countedInput.value, 0));
            const ok = await askConfirm(ctx, {
              title: 'Confirmar cierre de caja',
              text: `Se cierran los totales del turno (${state.fmt.int(movements)} movimiento${movements === 1 ? '' : 's'}, ${state.fmt.money(total)} registrados). Esta acción no se puede deshacer.`,
              ok: 'Cerrar caja',
              cancel: 'Cancelar',
            });
            if (!ok) return;
            modalBusy(bodyEl, true);
            try {
              const result = await ctx.api.post('/dashboard/cash-close', {
                operator_id: currentUserId || null,
                register_name: cashRegisterName,
                notes: notes.value.trim() || null,
                opening_cash: opening,
                counted_cash: counted,
              });
              const closedTotal = result && result.total !== undefined
                ? toNum(result.total, total)
                : total;
              const diff = result && result.difference !== undefined && result.difference !== null
                ? toNum(result.difference, 0)
                : null;
              toast(ctx, `Cierre registrado. Neto: ${state.fmt.money(closedTotal)}${diff === null ? '' : ` · Diferencia: ${state.fmt.money(diff)}`}.`);
              if (isDemo(ctx)) toast(ctx, 'Modo demo: los cambios no se persisten al reiniciar.', 'info');
              close(true);
              void loadConfig();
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

  /* ── estado general / busy ────────────────────────────────────────────── */

  function setBusy(busy) {
    state.busy = Boolean(busy);
    if (refs.charge) refs.charge.disabled = state.busy || !canPos || currentTicket().items.size === 0
      || ticketTotal(currentTicket()) <= 0;
    for (const button of [
      refs.switchBtn, refs.pendingBtn, refs.deleteBtn, refs.printLast,
      refs.dayBtn, refs.refundBtn, refs.income, refs.expense, refs.closeCash,
    ]) {
      if (button) button.disabled = state.busy;
    }
  }

  /* ── carga inicial ────────────────────────────────────────────────────── */

  function applySelectionFromTicket() {
    const ticket = currentTicket();
    renderPcSelect();
    renderClientSelect();
    if (refs.pc) {
      const value = ticket.pcName !== 'Sin asignar' && state.stationNames.includes(ticket.pcName)
        ? ticket.pcName
        : '';
      refs.pc.value = value;
    }
    if (refs.client) {
      refs.client.value = ticket.clientId && state.clientsById.has(ticket.clientId)
        ? String(ticket.clientId)
        : '';
    }
    renderContextHint();
  }

  /* ── cableado de eventos ──────────────────────────────────────────────── */

  on(refs.scan, 'keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      submitScan();
    }
  });

  on(refs.pc, 'change', () => {
    const ticket = currentTicket();
    ticket.pcName = refs.pc.value || 'Sin asignar';
    persistTickets();
    renderContextHint();
    renderChips();
    focusScanner();
  });

  on(refs.client, 'change', () => {
    const ticket = currentTicket();
    const value = refs.client.value ? toNum(refs.client.value, 0) : null;
    const client = value ? state.clientsById.get(value) : null;
    ticket.clientId = client ? client.id : null;
    ticket.clientName = client ? client.name : 'Público general';
    persistTickets();
    renderContextHint();
    renderChips();
    focusScanner();
  });

  on(refs.productSearch, 'input', () => {
    state.productQuery = refs.productSearch.value;
    clearTimeout(state.searchTimer);
    state.searchTimer = later(() => renderProducts(), SEARCH_DEBOUNCE_MS);
  });

  on(refs.charge, 'click', () => openCheckout());
  on(refs.wholesaleBtn, 'click', () => toggleWholesaleMode());
  on(refs.switchBtn, 'click', () => switchTicket());
  on(refs.pendingBtn, 'click', () => { void savePendingTicket(); });
  on(refs.deleteBtn, 'click', () => { void deleteCurrentTicket(); });
  on(refs.printLast, 'click', () => printLast());
  on(refs.dayBtn, 'click', () => openDaySales());
  on(refs.refundBtn, 'click', () => openRefunds());
  on(refs.income, 'click', () => openCashMovement('income'));
  on(refs.expense, 'click', () => openCashMovement('expense'));
  on(refs.closeCash, 'click', () => openCashClose());

  /* ── tiempo real: refresca catálogo/clientes/estaciones ───────────────── */

  if (ctx.realtime && typeof ctx.realtime.on === 'function') {
    const offClient = ctx.realtime.on('client_updated', () => {
      clearTimeout(state.clientsTimer);
      state.clientsTimer = later(() => { void loadClients(); }, REFRESH_DEBOUNCE_MS);
    });
    if (typeof offClient === 'function') state.unsubs.push(offClient);

    const offStation = ctx.realtime.on('station_updated', () => {
      clearTimeout(state.stationsTimer);
      state.stationsTimer = later(() => { void loadStations(); }, REFRESH_DEBOUNCE_MS);
    });
    if (typeof offStation === 'function') state.unsubs.push(offStation);
  }

  /* ── arranque ─────────────────────────────────────────────────────────── */

  const restored = restoreTickets();
  if (!restored) {
    const first = emptyTicket(1001);
    state.tickets.set(first.no, first);
    state.currentNo = first.no;
    state.nextTicketNo = 1002;
  } else if (!state.nextTicketNo || state.nextTicketNo < 1002) {
    state.nextTicketNo = Math.max(1002, ...[...state.tickets.keys()].map((no) => no + 1));
  }


  renderCategories();
  renderProducts();
  renderChips();
  applySelectionFromTicket();
  renderCart();
  renderPromos();

  if (!canPos) {
    for (const button of [refs.charge, refs.income, refs.expense, refs.closeCash, refs.refundBtn]) {
      if (button) {
        button.disabled = true;
        button.title = 'Tu usuario no tiene permiso de caja';
      }
    }
  }

  await Promise.all([loadConfig(), loadClients(), loadStations()]);
  void loadPromos();

  // Historial cargado: ningún ticket abierto puede reutilizar un folio ya
  // guardado en sales_history_json (evita duplicar ticket_no al cobrar).
  const usedNumbers = new Set(
    state.history
      .map((record) => Math.trunc(toNum(record.ticket_no, 0)))
      .filter((no) => no > 0),
  );
  const maxHistorical = usedNumbers.size ? Math.max(...usedNumbers) : 0;
  if (state.nextTicketNo <= maxHistorical) state.nextTicketNo = maxHistorical + 1;
  let renumbered = false;
  for (const ticket of state.tickets.values()) {
    if (!usedNumbers.has(ticket.no)) continue;
    const oldNo = ticket.no;
    state.tickets.delete(oldNo);
    ticket.no = state.nextTicketNo++;
    state.tickets.set(ticket.no, ticket);
    if (state.currentNo === oldNo) state.currentNo = ticket.no;
    renumbered = true;
  }
  if (renumbered) renderAll();
  persistTickets();

  applySelectionFromTicket();
  renderBadges();
  focusScanner();

  /* ── limpieza ─────────────────────────────────────────────────────────── */

  return function cleanup() {
    state.disposed = true;
    for (const timer of state.timers) clearTimeout(timer);
    state.timers = [];
    clearTimeout(state.searchTimer);
    clearTimeout(state.clientsTimer);
    clearTimeout(state.stationsTimer);
    persistTickets();
    for (const remove of state.listeners) {
      try { remove(); } catch { /* nodo eliminado */ }
    }
    state.listeners = [];
    for (const off of state.unsubs) {
      try { off(); } catch { /* noop */ }
    }
    state.unsubs = [];
    for (const close of [...modalClosers]) {
      try { close(); } catch { /* overlay ya cerrado */ }
    }
    modalClosers.clear();
    if (state.printMoved && refs.printSheet && refs.printSheet.parentNode) {
      try { refs.printSheet.remove(); } catch { /* noop */ }
    }
  };
}
