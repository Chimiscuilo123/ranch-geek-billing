// cafeteria.js — diálogo de cafetería (catálogo, carrito y pedido).
//
// Pedido compartido con el admin en `cafeteria_orders_json`:
//   {id, station_name, station_id?, session_id?, client_id?, client_name,
//    items:[{name,qty,price,unit_price,subtotal}], total,
//    status:"pending"|"paid"|"cancelled",
//    payment_method:"pending"|"cash"|"card"|"wallet",
//    created_by:"admin"|"client", created_at, confirmed_at?, paid_at?,
//    delivered_at?, sale_id?}
//
// Por defecto el pedido se crea PENDIENTE (se paga en caja) y NO se cobra saldo.
// Opción "Pagar ahora con saldo": solo aparece si la config del servidor la
// habilita (`cafeteria_client_pay_with_balance` | `client_pay_cafeteria_with_balance`
// | `cafeteria_allow_client_balance_pay` = true/1/si). Sin esa clave el cliente
// nunca debita saldo (se deja documentado: hoy el admin no la escribe todavía).
//
//   • Catálogo:  GET /config/ → `sales_products_json` (array JSON).
//   • Pedido:    POST /config/bulk → {items:{cafeteria_orders_json:"<json>"}}
//                (y aviso en `chat_messages_json` para el mostrador).
//   • Pago con saldo (opcional): POST /clients/{id}/add-balance?amount=-total&method=cash
//
// Todo texto dinámico se escribe con textContent.

const PRODUCTS_KEY = 'sales_products_json';
const CATEGORIES_KEY = 'sales_categories_json';
const ORDERS_KEY = 'cafeteria_orders_json';
const CHAT_KEY = 'chat_messages_json';
const MAX_ORDERS = 200;
const MAX_CHAT = 300;
const DEFAULT_CATEGORIES = ['General', 'Bebidas', 'Snacks', 'Servicios'];
const PAY_BALANCE_FLAG_KEYS = [
  'cafeteria_client_pay_with_balance',
  'client_pay_cafeteria_with_balance',
  'cafeteria_allow_client_balance_pay',
];

// Emojis por icon_key. Cubre las claves nuevas de administrador_web
// (drink/water/coffee/…) y las heredadas del admin Qt (bebidas/snacks/…).
const ICON_KEY_EMOJI = {
  general: '📦',
  drink: '🥤',
  bebidas: '🥤',
  water: '💧',
  coffee: '☕',
  snack: '🍟',
  snacks: '🍟',
  food: '🍽️',
  comida: '🍽️',
  dessert: '🍩',
  postres: '🍩',
  usb: '🔌',
  print: '🖨️',
  servicios: '🖨️',
  headset: '🎧',
  service: '🛠️',
  accessory: '🧩',
};
const PRODUCT_IMAGE_PREFIX = '/static/products/';

/**
 * URL de la foto del producto (misma convención que administrador_web):
 * - `data:`/`blob:` → tal cual.
 * - `http(s)://IP:8060/static/...` → se quita el origin → `/static/...`
 *   (proxy same-origin del host; evita el CSP del cliente).
 * - `/static/...` → tal cual.
 * - `products/<archivo>`, nombre de archivo o ruta Windows que contenga
 *   `products/` → `/static/products/<archivo>`.
 * - vacío o valor inválido → '' (se usa el emoji).
 */
function resolveProductImage(raw) {
  let text = toStr(raw).trim().replace(/\\/g, '/');
  if (!text) return '';
  if (/^(data:|blob:)/i.test(text)) return text;
  if (/^https?:\/\//i.test(text) || /^\/\//.test(text)) {
    let path = text.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/\/[^/]+/, '');
    if (path.charAt(0) !== '/') path = '/' + path;
    text = path;
  }
  text = text.replace(/\/{2,}/g, '/');
  if (text.charAt(0) === '/') {
    if (/^\/static\//i.test(text)) return text;
    if (/^\/media\//i.test(text)) return text;
    return '';
  }
  if (/^static\//i.test(text)) return '/' + text.replace(/^\/+/, '');
  let file = text.replace(/^\/+/, '');
  const idx = file.toLowerCase().lastIndexOf('products/');
  if (idx >= 0) file = file.slice(idx + 'products/'.length);
  else if (/^[a-z]:\//i.test(file)) file = file.split('/').pop();
  file = file.replace(/^\/+/, '').trim();
  if (!file || file.includes('..') || /[:*?"<>|]/.test(file)) return '';
  return PRODUCT_IMAGE_PREFIX + file;
}

function productEmoji(product) {
  const key = toStr(product && product.iconKey).trim().toLowerCase() || 'general';
  return ICON_KEY_EMOJI[key] || ICON_KEY_EMOJI.general;
}

let overlayEl = null;
let keyHandler = null;
let ctxRef = null;
let snap = {};
let money = null;
let cfgRef = {};

let products = [];
let categories = [];
let cart = new Map();
let activeCategory = 'Todo';

let productsListEl = null;
let categoriesEl = null;
let cartListEl = null;
let totalEl = null;
let countEl = null;
let errorEl = null;
let successEl = null;
let paymentEl = null;
let confirmBtn = null;

let disposed = true;
let busy = false;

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

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function localIsoNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function isTruthyFlag(value) {
  if (value === true) return true;
  if (value === false || value === undefined || value === null) return false;
  const text = String(value).trim().toLowerCase();
  return text === '1' || text === 'true' || text === 'yes' || text === 'si' || text === 'sí' || text === 'on';
}

/** El admin debe habilitar explícitamente el pago con saldo desde el cliente. */
function allowPayWithBalance(cfg) {
  const map = cfg && typeof cfg === 'object' ? cfg : {};
  return PAY_BALANCE_FLAG_KEYS.some((key) => isTruthyFlag(map[key]));
}

function makeMoneyFormatter(cfg) {
  const nf = new Intl.NumberFormat('es-MX', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const symbol = toStr(cfg && cfg.currency_symbol).trim() || '$';
  return (n) => `${symbol}${nf.format(round2(n))}`;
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

function setError(text) {
  if (errorEl) errorEl.textContent = text || '';
}

function setSuccess(text) {
  if (successEl) successEl.textContent = text || '';
}

function setBusy(value) {
  busy = value;
  if (confirmBtn) {
    confirmBtn.disabled = value || cart.size === 0;
    confirmBtn.textContent = value ? 'Enviando pedido…' : 'Confirmar pedido';
  }
}

/* ────────────────────────────────────────────────── construcción del DOM ── */

function build() {
  const host = document.getElementById('overlay-host');
  if (!host) return false;

  overlayEl = make('div', 'overlay');
  overlayEl.setAttribute('role', 'presentation');

  const dialog = make('div', 'dialog pn-cafe');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'pn-cafe-title');

  const head = make('div', 'dialog__head');
  const title = make('div', 'dialog__title', 'Cafetería');
  title.id = 'pn-cafe-title';
  const closeBtn = make('button', 'btn btn--ghost btn--sm pn-dlg-close', '✕');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Cerrar cafetería');
  closeBtn.addEventListener('click', () => close());
  head.appendChild(title);
  head.appendChild(closeBtn);

  const body = make('div', 'dialog__body pn-dlg-body');
  const bodyWrap = make('div', 'pn-cafe-body');

  const sub = make('p', 'pn-dlg-sub', 'Elige tus productos; el pedido se envía al mostrador.');
  body.appendChild(sub);

  const grid = make('div', 'pn-cafe-grid');

  /* columna de productos */
  const productsCol = make('div', 'pn-cafe-products');
  categoriesEl = make('div', 'pn-cafe-cats');
  productsListEl = make('ul', 'pn-cafe-list scroll');
  productsListEl.setAttribute('aria-label', 'Productos de cafetería');
  productsCol.appendChild(categoriesEl);
  productsCol.appendChild(productsListEl);

  /* columna del carrito */
  const cartCol = make('div', 'pn-cart');
  const cartHead = make('div', 'pn-card-head');
  cartHead.appendChild(make('h3', 'pn-card-title', 'Tu pedido'));
  countEl = make('span', 'badge', '0');
  cartHead.appendChild(countEl);

  cartListEl = make('ul', 'pn-cart-list scroll');
  cartListEl.setAttribute('aria-label', 'Productos en el pedido');

  const totals = make('div', 'pn-totals');
  const totalRow = make('div', 'pn-total-row pn-total-row--grand');
  totalRow.appendChild(make('span', '', 'Total'));
  totalEl = make('span', 'mono', money(0));
  totalRow.appendChild(totalEl);
  totals.appendChild(totalRow);

  const payField = make('div', 'field');
  const payLabel = make('label', '', 'Forma de pago');
  payLabel.setAttribute('for', 'pn-cafe-pay');
  paymentEl = make('select', 'input');
  paymentEl.id = 'pn-cafe-pay';
  payField.appendChild(payLabel);
  payField.appendChild(paymentEl);
  totals.appendChild(payField);

  errorEl = make('p', 'pn-dlg-error', '');
  successEl = make('p', 'pn-dlg-ok', '');
  confirmBtn = make('button', 'btn btn--primary btn--block', 'Confirmar pedido');
  confirmBtn.type = 'button';
  confirmBtn.disabled = true;
  confirmBtn.addEventListener('click', () => { void confirmOrder(); });

  cartCol.appendChild(cartHead);
  cartCol.appendChild(cartListEl);
  cartCol.appendChild(totals);
  cartCol.appendChild(errorEl);
  cartCol.appendChild(successEl);
  cartCol.appendChild(confirmBtn);

  grid.appendChild(productsCol);
  grid.appendChild(cartCol);
  bodyWrap.appendChild(grid);
  body.appendChild(bodyWrap);

  const foot = make('div', 'dialog__foot');
  const note = make('p', 'pn-dlg-note',
    'El pedido se envía al mostrador y se paga en caja. Si tu cuenta lo permite, podés pagarlo ahora con tu saldo.');
  const doneBtn = make('button', 'btn', 'Cerrar');
  doneBtn.type = 'button';
  doneBtn.addEventListener('click', () => close());
  foot.appendChild(note);
  foot.appendChild(doneBtn);

  dialog.appendChild(head);
  dialog.appendChild(body);
  dialog.appendChild(foot);
  overlayEl.appendChild(dialog);

  overlayEl.addEventListener('click', (ev) => {
    if (ev.target === overlayEl) close();
  });

  keyHandler = (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', keyHandler, true);

  host.appendChild(overlayEl);
  return true;
}

/* ────────────────────────────────────────────────────────── datos ── */

async function fetchConfig() {
  const cfg = await ctxRef.api.get('/config/');
  return cfg && typeof cfg === 'object' ? cfg : {};
}

function productName(item) {
  return toStr(firstOf(item, ['description', 'name', 'title'])).trim();
}

function productPrice(item) {
  return round2(toNum(firstOf(item, ['sale_price', 'price', 'unit_price']), 0));
}

function productStock(item) {
  const inventory = item && item.inventory_enabled;
  if (inventory === false) return Infinity;
  return toNum(firstOf(item, ['stock']), 0);
}

function normalizeProducts(raw) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const name = productName(item);
    const price = productPrice(item);
    if (!name || price <= 0) continue;
    const iconKey = toStr(firstOf(item, ['icon_key', 'iconKey', 'icon'])).trim().toLowerCase() || 'general';
    const imageUrl = resolveProductImage(firstOf(item, ['image_path', 'imagePath', 'image', 'photo', 'photo_path']));
    out.push({
      id: toNum(firstOf(item, ['id']), out.length + 1),
      name,
      price,
      category: toStr(firstOf(item, ['category'])).trim() || 'General',
      stock: productStock(item),
      iconKey,
      emoji: ICON_KEY_EMOJI[iconKey] || ICON_KEY_EMOJI.general,
      imageUrl,
    });
  }
  return out;
}

async function loadCatalog() {
  try {
    const cfg = await fetchConfig();
    if (disposed) return;
    cfgRef = cfg && typeof cfg === 'object' ? cfg : {};
    products = normalizeProducts(parseArray(cfg && cfg[PRODUCTS_KEY]));

    const rawCats = parseArray(cfg && cfg[CATEGORIES_KEY]);
    const fromProducts = products.map((p) => p.category);
    const merged = [...new Set([...rawCats.map((c) => toStr(c).trim()), ...fromProducts])]
      .filter(Boolean);
    categories = merged.length ? merged : DEFAULT_CATEGORIES.slice();

    renderCategories();
    renderProducts();
    renderPaymentOptions();

    const first = productsListEl ? productsListEl.querySelector('.pn-prod') : null;
    if (first) {
      setTimeout(() => { if (!disposed) first.focus(); }, 60);
    }
  } catch {
    if (disposed) return;
    products = [];
    renderCategories();
    renderProducts();
    setError('No se pudo cargar el catálogo. Revisa la conexión con el servidor.');
  }
}

/* ────────────────────────────────────────────────────────── render ── */

/** Thumb con foto + emoji de respaldo (grilla y carrito). */
function productMediaNode(product, kind) {
  const isCard = kind === 'card';
  const wrap = make('span', isCard ? 'pn-prod-thumb' : 'pn-cart-thumb');
  const fallback = make('span', isCard ? 'pn-prod-emoji' : 'pn-cart-emoji',
    product.emoji || productEmoji(product));
  const img = make('img', isCard ? 'pn-prod-thumb-img' : 'pn-cart-thumb-img');
  img.alt = '';
  // Eager: el thumb arranca oculto (display:none) y con loading=lazy nunca
  // llegaría a cargar; son imágenes chicas, no hace falta diferirlas.
  img.loading = 'eager';
  img.decoding = 'async';
  img.hidden = true;
  wrap.appendChild(fallback);
  wrap.appendChild(img);

  if (product.imageUrl) {
    img.addEventListener('error', () => {
      img.hidden = true;
      fallback.hidden = false;
    }, { once: true });
    img.addEventListener('load', () => {
      if (!img.naturalWidth) {
        img.hidden = true;
        fallback.hidden = false;
        return;
      }
      img.hidden = false;
      fallback.hidden = true;
    }, { once: true });
    img.src = product.imageUrl;
  }
  return wrap;
}

function renderCategories() {
  if (!categoriesEl) return;
  categoriesEl.textContent = '';
  const all = ['Todo', ...categories];
  for (const category of all) {
    const btn = make('button', 'pn-seg-btn' + (category === activeCategory ? ' is-on' : ''), category);
    btn.type = 'button';
    btn.addEventListener('click', () => {
      activeCategory = category;
      renderCategories();
      renderProducts();
    });
    categoriesEl.appendChild(btn);
  }
}

function renderProducts() {
  if (!productsListEl) return;
  productsListEl.textContent = '';

  const visible = activeCategory === 'Todo'
    ? products
    : products.filter((p) => p.category === activeCategory);

  if (!visible.length) {
    const empty = make('li', 'pn-cafe-empty', 'No hay productos disponibles en esta categoría.');
    productsListEl.appendChild(empty);
    return;
  }

  for (const product of visible) {
    const soldOut = product.stock <= 0;
    const btn = make('button', 'pn-prod');
    btn.type = 'button';
    btn.disabled = soldOut;
    btn.setAttribute('aria-label', `${product.name}, ${money(product.price)}${soldOut ? ', agotado' : ''}`);

    btn.appendChild(productMediaNode(product, 'card'));

    const bodyWrap = make('div', 'pn-prod-body');
    bodyWrap.appendChild(make('span', 'pn-prod-name', product.name));
    const meta = make('span', 'pn-prod-meta');
    meta.appendChild(make('span', 'pn-prod-price', soldOut ? 'Agotado' : money(product.price)));
    meta.appendChild(make('span', 'pn-prod-cat', product.category));
    bodyWrap.appendChild(meta);
    btn.appendChild(bodyWrap);

    btn.addEventListener('click', () => addToCart(product));
    productsListEl.appendChild(btn);
  }
}

function addToCart(product) {
  if (disposed || !product) return;
  const current = cart.get(product.id);
  if (current) {
    current.qty += 1;
  } else {
    cart.set(product.id, {
      id: product.id,
      name: product.name,
      price: product.price,
      qty: 1,
      category: product.category,
      iconKey: product.iconKey,
      emoji: product.emoji,
      imageUrl: product.imageUrl,
    });
  }
  setError('');
  setSuccess('');
  renderCart();
}

function changeQty(id, delta) {
  const item = cart.get(id);
  if (!item) return;
  item.qty += delta;
  if (item.qty <= 0) cart.delete(id);
  setSuccess('');
  renderCart();
}

function cartTotal() {
  let total = 0;
  for (const item of cart.values()) total += item.price * item.qty;
  return round2(total);
}

function cartCount() {
  let count = 0;
  for (const item of cart.values()) count += item.qty;
  return count;
}

function renderCart() {
  if (!cartListEl) return;
  cartListEl.textContent = '';

  if (!cart.size) {
    cartListEl.appendChild(make('li', 'pn-cafe-empty', 'Tu pedido está vacío.'));
  } else {
    for (const item of cart.values()) {
      const li = make('li', 'pn-cart-item');

      li.appendChild(productMediaNode(item, 'cart'));

      const name = make('span', 'pn-cart-name', item.name);
      name.title = item.name;

      const qtyWrap = make('div', 'pn-cart-qty');
      const minus = make('button', 'pn-qty-btn', '−');
      minus.type = 'button';
      minus.setAttribute('aria-label', `Quitar uno de ${item.name}`);
      minus.addEventListener('click', () => changeQty(item.id, -1));
      const qty = make('span', 'pn-qty-value', String(item.qty));
      const plus = make('button', 'pn-qty-btn', '+');
      plus.type = 'button';
      plus.setAttribute('aria-label', `Agregar uno de ${item.name}`);
      plus.addEventListener('click', () => changeQty(item.id, 1));
      qtyWrap.appendChild(minus);
      qtyWrap.appendChild(qty);
      qtyWrap.appendChild(plus);

      const subtotal = make('span', 'pn-cart-sub', money(item.price * item.qty));

      li.appendChild(name);
      li.appendChild(qtyWrap);
      li.appendChild(subtotal);
      cartListEl.appendChild(li);
    }
  }

  if (countEl) countEl.textContent = String(cartCount());
  if (totalEl) totalEl.textContent = money(cartTotal());
  if (confirmBtn) confirmBtn.disabled = busy || cart.size === 0;
}

function renderPaymentOptions() {
  if (!paymentEl) return;
  const previous = paymentEl.value;
  paymentEl.textContent = '';
  const options = [['pending', 'Pagar en caja (pendiente)']];
  const clientId = toNum(firstOf(snap, ['clientId', 'client_id']), 0);
  const balance = toNum(firstOf(snap, ['balance']), 0);
  if (clientId && allowPayWithBalance(cfgRef)) {
    options.push(['balance', `Pagar ahora con saldo (${money(balance)})`]);
  }

  for (const [value, label] of options) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    paymentEl.appendChild(option);
  }
  if (options.some(([value]) => value === previous)) paymentEl.value = previous;
  else paymentEl.value = 'pending';
}

/* ────────────────────────────────────────────────────────── pedido ── */

function paymentLabel(method) {
  if (method === 'balance') return 'Saldo de cuenta';
  return 'Pendiente (se paga en caja)';
}

function buildOrderPayload(items, total, method) {
  const clientId = toNum(firstOf(snap, ['clientId', 'client_id']), 0);
  const stationId = toNum(firstOf(snap, ['stationId', 'station_id']), 0);
  const sessionId = toNum(firstOf(snap, ['sessionId', 'session_id']), 0);
  const name = toStr(firstOf(snap, ['fullName', 'full_name', 'clientName', 'client_name'])) || 'Cliente';
  const stationName = toStr(firstOf(snap, ['stationName', 'station_name']));
  const tier = toStr(firstOf(snap, ['tier', 'client_tier'])).toLowerCase();
  const paidNow = method === 'balance';
  const nowIso = new Date().toISOString();

  return {
    id: `caf-${Date.now()}`,
    station_name: stationName,
    station_id: stationId || undefined,
    session_id: sessionId || undefined,
    client_id: clientId || null,
    client_name: name,
    avatar_path: '',
    client_tier: tier,
    items: items.map((item) => ({
      id: item.id,
      name: item.name,
      qty: item.qty,
      price: round2(item.price),
      unit_price: round2(item.price),
      subtotal: round2(item.price * item.qty),
      points_cost: 0,
      wait_minutes: 0,
    })),
    total: round2(total),
    status: paidNow ? 'paid' : 'pending',
    payment_method: paidNow ? 'wallet' : 'pending',
    created_by: 'client',
    created_at: nowIso,
    confirmed_at: paidNow ? nowIso : undefined,
    paid_at: paidNow ? nowIso : undefined,
    balance_used: paidNow ? round2(total) : 0,
    points_used: 0,
  };
}

async function confirmOrder() {
  if (disposed || busy) return;
  const items = [...cart.values()];
  if (!items.length) {
    setError('Agrega al menos un producto.');
    return;
  }

  const total = cartTotal();
  const payWithBalance = paymentEl ? paymentEl.value === 'balance' : false;
  const clientId = toNum(firstOf(snap, ['clientId', 'client_id']), 0);
  const balance = toNum(firstOf(snap, ['balance']), 0);

  if (payWithBalance) {
    if (!allowPayWithBalance(cfgRef)) {
      setError('El pago con saldo no está habilitado: el pedido se paga en caja.');
      renderPaymentOptions();
      return;
    }
    if (!clientId) {
      setError('Esta sesión no tiene una cuenta de cliente para cobrar saldo.');
      return;
    }
    if (balance < total) {
      setError(`Saldo insuficiente: tienes ${money(balance)} y el pedido cuesta ${money(total)}.`);
      return;
    }
  }

  const method = payWithBalance ? 'balance' : 'pending';
  setBusy(true);
  setError('');
  setSuccess('');

  let charged = false;
  try {
    if (payWithBalance) {
      await ctxRef.api.post(`/clients/${clientId}/add-balance`, null, {
        amount: -round2(total),
        method: 'cash',
      });
      charged = true;
      if (snap) snap.balance = round2(balance - total);
    }

    const cfg = await fetchConfig();
    if (disposed) return;

    const orders = parseArray(cfg && cfg[ORDERS_KEY]);
    const payload = buildOrderPayload(items, total, method);
    orders.unshift(payload);

    const chat = parseArray(cfg && cfg[CHAT_KEY]);
    const summary = items.map((item) => `${item.qty}x ${item.name}`).join(', ');
    chat.push({
      id: `chat-${Date.now()}`,
      channel: 'cashier',
      sender: toStr(firstOf(snap, ['fullName', 'full_name', 'clientName', 'client_name'])) || 'Cliente',
      sender_role: 'client',
      client_id: clientId || undefined,
      client_tier: toStr(firstOf(snap, ['tier'])).toLowerCase() || undefined,
      station_name: toStr(firstOf(snap, ['stationName', 'station_name'])) || undefined,
      text: `Pedido de cafetería (${method === 'balance' ? 'pagado con saldo' : 'pendiente de pago'}): ` +
        `${summary}. Total ${money(total)}.`,
      created_at: new Date().toISOString(),
      read_by_admin: false,
    });

    await ctxRef.api.post('/config/bulk', {
      items: {
        [ORDERS_KEY]: JSON.stringify(orders.slice(0, MAX_ORDERS)),
        [CHAT_KEY]: JSON.stringify(chat.slice(-MAX_CHAT)),
      },
    });
    if (disposed) return;

    // Aviso al admin: el pedido queda en la config (fuente de verdad) y se
    // emite el evento WS best-effort; el panel escucha el evento local.
    try {
      if (ctxRef.realtime && typeof ctxRef.realtime.send === 'function') {
        ctxRef.realtime.send({
          type: 'cafeteria_order',
          action: 'created',
          order_id: payload.id,
          station_name: payload.station_name,
        });
      }
    } catch { /* WS caído: la config alcanza */ }
    try {
      window.dispatchEvent(new CustomEvent('rg-cafeteria-order-created', { detail: { id: payload.id } }));
    } catch { /* sin DOM */ }

    cart.clear();
    renderCart();
    setBusy(false);
    renderPaymentOptions();
    ctxRef.ui.toast(
      method === 'balance'
        ? `Pedido pagado con saldo (${money(total)}). Pásalo a recoger.`
        : `Pedido enviado (${money(total)}). Se paga en caja.`,
      'ok',
    );
    close();
  } catch (err) {
    if (disposed) return;
    setBusy(false);
    if (charged) {
      setError('Se descontó tu saldo pero no se pudo registrar el pedido. Avisa al operador.');
    } else {
      const status = err && err.status;
      setError(!status || status === 502 || status === 503
        ? 'Sin conexión con el servidor. El pedido no se envió.'
        : 'No se pudo enviar el pedido. Intenta de nuevo.');
    }
  }
}

/* ────────────────────────────────────────────────────────── API pública ── */

export function isOpen() {
  return Boolean(overlayEl);
}

export function open(ctx, opts = {}) {
  if (overlayEl) {
    if (confirmBtn) confirmBtn.focus();
    return;
  }

  ctxRef = ctx;
  snap = (opts && opts.snapshot) || {};
  money = typeof (opts && opts.money) === 'function'
    ? opts.money
    : makeMoneyFormatter(opts && opts.config);

  if (!build()) return;

  disposed = false;
  busy = false;
  cart = new Map();
  activeCategory = 'Todo';
  products = [];
  categories = DEFAULT_CATEGORIES.slice();
  cfgRef = {};

  renderCategories();
  renderProducts();
  renderCart();
  renderPaymentOptions();
  setError('');
  setSuccess('');

  void loadCatalog();
}

export function close() {
  if (!overlayEl) return;
  disposed = true;
  busy = false;

  if (keyHandler) {
    document.removeEventListener('keydown', keyHandler, true);
    keyHandler = null;
  }

  try { overlayEl.remove(); } catch { /* ya removido */ }
  overlayEl = null;
  productsListEl = null;
  categoriesEl = null;
  cartListEl = null;
  totalEl = null;
  countEl = null;
  errorEl = null;
  successEl = null;
  paymentEl = null;
  confirmBtn = null;

  cart = new Map();
  products = [];
  cfgRef = {};
  ctxRef = null;
  snap = {};
}
