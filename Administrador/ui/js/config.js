// ============================================================================
// config.js — pantalla Configuración (4 pestañas)
//   Negocio / Pantalla de bloqueo → GET /config/ + POST /config/bulk
//   Usuarios                               → /users/ (CRUD + permisos)
//
// Reglas que cumple este módulo:
//   · Solo datos del servidor por textContent / createElement (nunca innerHTML).
//   · Todos los valores de /config/bulk se mandan como STRING (el backend hace
//     str(value): si mandáramos un número guardaría "1500", pero si mandáramos
//     un objeto guardaría un repr de Python y rompería el JSON).
//   · Botones de red se deshabilitan en vuelo; toda acción destructiva confirma.
//   · cleanup() corta listeners/timers y no deja nada vivo.
// ============================================================================

export const id = 'config';

/* ────────────────────────── constantes de la pantalla ────────────────────── */

const TABS = ['negocio', 'apariencia', 'ventas', 'lockscreen', 'usuarios', 'cliente', 'impresion', 'dashboard', 'portal', 'red', 'respaldos'];

const CLIENT_THEME_PRESETS = [
  { id: 'classic', name: 'Clásico', accent: '#22d3ee', accent2: '#f5b301', background: '#05070d' },
  { id: 'anox', name: 'Escaparate', accent: '#2ccea6', accent2: '#ff5d5d', background: '#0a0a10' },
  { id: 'cyberpunk', name: 'Cyberpunk', accent: '#ff4655', accent2: '#00f0ff', background: '#0a0014' },
  { id: 'midnight', name: 'Midnight', accent: '#6c8cff', accent2: '#ffd166', background: '#050814' },
  { id: 'volcanic', name: 'Volcanic', accent: '#ff6b35', accent2: '#ffd23f', background: '#120707' },
  { id: 'aurora', name: 'Aurora', accent: '#f97316', accent2: '#facc15', background: '#120603' },
  { id: 'royal', name: 'Royal', accent: '#a78bfa', accent2: '#f0abfc', background: '#09071a' },
  { id: 'arctic', name: 'Arctic', accent: '#7dd3fc', accent2: '#e0f2fe', background: '#06121c' },
  { id: 'sakura', name: 'Sakura', accent: '#f472b6', accent2: '#fda4af', background: '#160912' },
  { id: 'toxic', name: 'Toxic', accent: '#a3e635', accent2: '#22d3ee', background: '#08120a' },
];

const ADMIN_THEME_PRESETS = CLIENT_THEME_PRESETS.map((preset) => ({ ...preset }));

// Claves de SystemConfig que edita cada pestaña. Se guardan SIEMPRE como texto.
const IDLE_TEXT_STYLES = [
  { key: 'title', label: 'Título' },
  { key: 'welcome', label: 'Texto de bienvenida' },
  { key: 'prompt', label: 'Mensaje para tocar' },
  { key: 'footer', label: 'Mensaje del pie' },
  { key: 'clock', label: 'Reloj' },
  { key: 'date', label: 'Fecha' },
];
const IDLE_FONT_OPTIONS = [
  ['inherit', 'Predeterminada'], ['Segoe UI', 'Segoe UI'], ['Arial', 'Arial'],
  ['Impact', 'Impact'], ['Trebuchet MS', 'Trebuchet MS'], ['Georgia', 'Georgia'],
  ['Courier New', 'Courier New'], ['Verdana', 'Verdana'],
];
const IDLE_WEIGHT_OPTIONS = [
  ['300', 'Light'], ['400', 'Normal'], ['600', 'Semibold'], ['700', 'Bold'], ['800', 'Extra bold'],
];
const IDLE_EFFECT_OPTIONS = [
  ['normal', 'Normal'], ['neon', 'Neón'], ['shadow', 'Sombra'], ['outline', 'Contorno'],
];
const IDLE_STYLE_DEFAULT = {
  title: { font: 'inherit', size: 14, color: '#6c8cff', weight: '700', effect: 'normal' },
  welcome: { font: 'inherit', size: 20, color: '#f3f6fb', weight: '400', effect: 'normal' },
  prompt: { font: 'inherit', size: 16, color: '#c3d1e0', weight: '400', effect: 'normal' },
  footer: { font: 'inherit', size: 13, color: '#c3d1e0', weight: '400', effect: 'normal' },
  clock: { font: 'inherit', size: 96, color: '#f3f6fb', weight: '700', effect: 'normal' },
  date: { font: 'inherit', size: 15, color: '#c3d1e0', weight: '400', effect: 'normal' },
};

function parseIdleStyle(value) {
  let raw = value;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { raw = null; }
  }
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const item of IDLE_TEXT_STYLES) {
    const incoming = source[item.key] && typeof source[item.key] === 'object' ? source[item.key] : {};
    const base = IDLE_STYLE_DEFAULT[item.key];
    out[item.key] = {
      font: IDLE_FONT_OPTIONS.some(([v]) => v === safeStr(incoming.font)) ? safeStr(incoming.font) : base.font,
      size: Math.max(8, Math.min(240, Math.trunc(Number(incoming.size) || base.size))),
      color: /^#[0-9a-f]{6}$/i.test(safeStr(incoming.color)) ? safeStr(incoming.color) : base.color,
      weight: IDLE_WEIGHT_OPTIONS.some(([v]) => v === safeStr(incoming.weight)) ? safeStr(incoming.weight) : base.weight,
      effect: IDLE_EFFECT_OPTIONS.some(([v]) => v === safeStr(incoming.effect)) ? safeStr(incoming.effect) : base.effect,
    };
  }
  return out;
}

const TAB_FIELDS = {
  red: [
    { key: 'cash_register_mode', el: '#cfg-cash-mode', kind: 'text' },
    { key: 'cash_register_name', el: '#cfg-cash-name', kind: 'text' },
    { key: 'cash_register_sector', el: '#cfg-cash-sector', kind: 'text' },
    { key: 'server_url', el: '#cfg-server-url', kind: 'text' },
  ],
  negocio: [
    { key: 'business_name', el: '#cfg-business-name', kind: 'text' },
    { key: 'business_phone', el: '#cfg-business-phone', kind: 'text' },
    { key: 'business_address', el: '#cfg-business-address', kind: 'text' },
    { key: 'currency', el: '#cfg-currency', kind: 'text' },
  ],
  lockscreen: [
    { key: 'lockscreen_title', el: '#cfg-ls-title', kind: 'text' },
    { key: 'lockscreen_welcome', el: '#cfg-ls-welcome', kind: 'text' },
    { key: 'lockscreen_footer', el: '#cfg-ls-footer', kind: 'text' },
    { key: 'lockscreen_idle_style_json', el: '#cfg-ls-idle-style', kind: 'text' },
  ],
};

/* ─────────────── Pantalla de bloqueo: formas de inicio de sesión ───────────
   Se guarda como UNA clave JSON (`lockscreen_login_json`) que lee el lockscreen.
   Si el server todavía no la tiene, se usan estos defaults.                */

const LOCKSECOND_LOGIN_KEY = 'lockscreen_login_json';
const LOCKSECOND_LOGIN_DEFAULTS = Object.freeze({
  client: true,
  admin: true,
  guest: false,
  guest_minutes: 30,
  client_title: 'Ingresá con tu cuenta',
  admin_title: 'Acceso de administrador',
  guest_title: 'Acceso de invitado',
  show_pinpad: false,
});
const LOCKSECOND_LOGIN_INPUTS = Object.freeze({
  client: '#cfg-ls-login-client',
  admin: '#cfg-ls-login-admin',
  guest: '#cfg-ls-login-guest',
  guest_minutes: '#cfg-ls-guest-minutes',
  client_title: '#cfg-ls-client-title',
  admin_title: '#cfg-ls-admin-title',
  guest_title: '#cfg-ls-guest-title',
  show_pinpad: '#cfg-ls-show-pinpad',
});

const CURRENCIES = [
  { code: 'MXN', label: 'Peso mexicano (MXN)' },
  { code: 'ARS', label: 'Peso argentino (ARS)' },
  { code: 'USD', label: 'Dólar (USD)' },
  { code: 'EUR', label: 'Euro (EUR)' },
  { code: 'BRL', label: 'Real (BRL)' },
  { code: 'CLP', label: 'Peso chileno (CLP)' },
  { code: 'COP', label: 'Peso colombiano (COP)' },
  { code: 'PEN', label: 'Sol (PEN)' },
  { code: 'UYU', label: 'Peso uruguayo (UYU)' },
  { code: 'PYG', label: 'Guaraní (PYG)' },
  { code: 'BOB', label: 'Boliviano (BOB)' },
  { code: 'CRC', label: 'Colón costarricense (CRC)' },
  { code: 'GTQ', label: 'Quetzal (GTQ)' },
];

const PERMISSION_SECTIONS = [
  { section: 'estaciones', label: 'Estaciones', desc: 'Ver y controlar PCs' },
  { section: 'estaciones_ver', label: 'Estaciones · Ver', desc: 'Ver el tablero de PCs' },
  { section: 'estaciones_iniciar', label: 'Estaciones · Iniciar', desc: 'Iniciar sesión en una PC' },
  { section: 'estaciones_cobrar', label: 'Estaciones · Cobrar', desc: 'Cobrar/cerrar una sesión' },
  { section: 'clientes', label: 'Clientes', desc: 'Gestionar clientes' },
  { section: 'clientes_ver', label: 'Clientes · Ver', desc: 'Ver datos de clientes' },
  { section: 'clientes_saldo', label: 'Clientes · Saldo', desc: 'Agregar o descontar saldo' },
  { section: 'ventas', label: 'Ventas / POS', desc: 'Usar el punto de venta' },
  { section: 'cafeteria', label: 'Cafetería', desc: 'Pedidos de cafetería' },
  { section: 'sesiones', label: 'Sesiones', desc: 'Ver historial de sesiones' },
  { section: 'caja', label: 'Caja', desc: 'Caja registradora e ingresos' },
  { section: 'reportes', label: 'Reportes', desc: 'Ver y exportar reportes' },
  { section: 'reportes_ver', label: 'Reportes · Ver', desc: 'Consultar reportes' },
  { section: 'promociones', label: 'Promociones', desc: 'Gestionar promociones' },
  { section: 'premios', label: 'Premios', desc: 'Gestionar recompensas' },
  { section: 'configuracion', label: 'Configuración', desc: 'Configuración del sistema' },
  { section: 'tiempo_gratis', label: 'Tiempo gratis', desc: 'Asignar tiempo sin cobrar' },
  { section: 'cobrar', label: 'Cobrar tiempo', desc: 'Cobrar tiempo a clientes' },
  { section: 'agregar_saldo', label: 'Agregar saldo', desc: 'Recargar saldo a clientes' },
  { section: 'reinicio_datos', label: 'Reinicio de datos', desc: 'Borrar datos del sistema' },
];

const DEFAULT_CASHIER_SECTIONS = [
  'ventas', 'cafeteria',
  'estaciones', 'estaciones_ver', 'estaciones_iniciar', 'estaciones_cobrar',
  'clientes', 'clientes_ver', 'clientes_saldo',
  'sesiones', 'caja', 'tiempo_gratis', 'cobrar', 'agregar_saldo',
  'reportes', 'reportes_ver',
];

const defaultSectionsForRole = (role) => {
  const value = String(role || '').toUpperCase();
  if (value === 'ADMIN') return PERMISSION_SECTIONS.map((item) => item.section);
  if (value === 'CASHIER') return [...DEFAULT_CASHIER_SECTIONS];
  return [];
};

const ROLE_OPTIONS = [
  { value: 'ADMIN', label: 'Administrador' },
  { value: 'CASHIER', label: 'Cajero' },
];

const ROLE_LABEL = { ADMIN: 'Administrador', CASHIER: 'Cajero', CLIENT: 'Cliente' };
const ROLE_BADGE = { ADMIN: 'badge--info', CASHIER: 'badge--ok', CLIENT: '' };

/* ─────────────────────────── Ventas: constantes ───────────────────────────
   Las 4 claves de config del catálogo se guardan como JSON serializado a STRING.
   La forma del producto es EXACTAMENTE la del backend (POS/cliente):
   {id, barcode, description, sale_mode, cost, sale_price, wholesale_price,
    category, inventory_enabled, allow_points, points_cost, stock, minimum,
    wait_minutes, icon_key, image_path}                                        */

const SALES_KEYS = {
  products: 'sales_products_json',
  categories: 'sales_categories_json',
  kiosk: 'sales_kiosk_json',
  ticket: 'sales_ticket_printer_json',
};

// Valores reales que guarda el admin Qt en product.sale_mode.
const SALE_MODES = ['Por unidad/pza', 'A granel', 'Como paquete (kit)'];

const ICON_OPTIONS = [
  { value: 'general', label: 'General' },
  { value: 'drink', label: 'Bebida' },
  { value: 'water', label: 'Agua' },
  { value: 'coffee', label: 'Café' },
  { value: 'snack', label: 'Snack' },
  { value: 'food', label: 'Comida' },
  { value: 'dessert', label: 'Postre' },
  { value: 'usb', label: 'USB' },
  { value: 'print', label: 'Impresión' },
  { value: 'headset', label: 'Audífonos' },
  { value: 'service', label: 'Servicio' },
  { value: 'accessory', label: 'Accesorio' },
  // Valores heredados del admin Qt (se conservan para no romper productos viejos).
  { value: 'bebidas', label: 'Bebidas (heredado)' },
  { value: 'snacks', label: 'Snacks (heredado)' },
  { value: 'servicios', label: 'Servicios (heredado)' },
  { value: 'comida', label: 'Comida (heredado)' },
  { value: 'postres', label: 'Postres (heredado)' },
];

const CARD_SIZES = [
  { value: 'compact', label: 'Compacto' },
  { value: 'medium', label: 'Mediano' },
  { value: 'large', label: 'Grande' },
  { value: 'manual', label: 'Manual' },
];

const KIOSK_LAYOUTS = [
  { value: 'grid', label: 'Cuadrícula' },
  { value: 'list', label: 'Lista' },
];

const CSV_COLUMNS = [
  'id', 'barcode', 'description', 'category', 'sale_price', 'wholesale_price',
  'cost', 'stock', 'minimum', 'icon_key', 'image_path', 'sale_mode',
  'allow_points', 'points_cost', 'inventory_enabled', 'wait_minutes',
];

// Encabezados aceptados (export propio + Excel del admin Qt). Se normalizan
// sin acentos/espacios/underscores antes de comparar.
const CSV_HEADER_ALIASES = {
  id: 'id',
  barcode: 'barcode',
  codigo: 'barcode',
  codigodebarras: 'barcode',
  description: 'description',
  descripcion: 'description',
  nombre: 'description',
  name: 'description',
  producto: 'description',
  category: 'category',
  categoria: 'category',
  saleprice: 'sale_price',
  precioventa: 'sale_price',
  precio: 'sale_price',
  price: 'sale_price',
  wholesaleprice: 'wholesale_price',
  preciomayoreo: 'wholesale_price',
  mayoreo: 'wholesale_price',
  cost: 'cost',
  costo: 'cost',
  preciocosto: 'cost',
  stock: 'stock',
  cantidad: 'stock',
  cantidadactual: 'stock',
  minimum: 'minimum',
  minimo: 'minimum',
  iconkey: 'icon_key',
  icono: 'icon_key',
  icon: 'icon_key',
  imagepath: 'image_path',
  imagen: 'image_path',
  rutaimagen: 'image_path',
  salemode: 'sale_mode',
  mododeventa: 'sale_mode',
  sevende: 'sale_mode',
  allowpoints: 'allow_points',
  puntospermitidos: 'allow_points',
  aceptapuntos: 'allow_points',
  pointscost: 'points_cost',
  puntoscosto: 'points_cost',
  puntos: 'points_cost',
  inventoryenabled: 'inventory_enabled',
  controlinventario: 'inventory_enabled',
  inventario: 'inventory_enabled',
  waitminutes: 'wait_minutes',
  tiempoesperamin: 'wait_minutes',
  tiempoespera: 'wait_minutes',
  margen: '__ignore__',
  margenpct: '__ignore__',
};

const DEFAULT_KIOSK = {
  enabled: true,
  layout: 'grid',
  columns: 4,
  show_images: true,
  card_size: 'medium',
  card_width: 108,
  card_height: 118,
  show_icons: true,
  show_text: true,
  show_price: true,
  visible_categories: [],
};

const DEFAULT_TICKET = {
  enabled: true,
  output_mode: 'ticket',
  printer: '',
  printer_name: '',
  copies: 1,
  width_mm: 58,
  paper_width_mm: 58,
  show_logo: false,
  footer: '¡Gracias por su compra!',
};

/* ───────────────────────── Excel: constantes y claves ─────────────────────
   Los endpoints viven en el host (/native/xlsx/parse y /native/xlsx/build).
   El host devuelve los valores crudos; la conversión fina se hace acá.      */

const XLSX_MAPPING_STORAGE_KEY = 'adm_ventas_xlsx_mapping_v1';
const XLSX_LAST_PATH_KEY = 'adm_ventas_xlsx_last_path';
const XLSX_MAX_PROFILES = 20;
const XLSX_MAX_RECOMMENDED_KB = 300;

// Fallback si el host no devuelve `fields` (mismos destinos que host/xlsx.py).
const XLSX_FALLBACK_FIELDS = [
  { key: 'barcode', label: 'Código de barras' },
  { key: 'description', label: 'Descripción' },
  { key: 'sale_price', label: 'Precio venta' },
  { key: 'cost', label: 'Precio costo' },
  { key: 'wholesale_price', label: 'Precio mayoreo' },
  { key: 'category', label: 'Categoría / Departamento' },
  { key: 'stock', label: 'Existencia' },
  { key: 'minimum', label: 'Inventario mínimo' },
  { key: 'maximum', label: 'Inventario máximo' },
  { key: 'sale_mode', label: 'Tipo de venta' },
  { key: 'points_cost', label: 'Puntos' },
  { key: 'wait_minutes', label: 'Tiempo de preparación' },
];

const DEPARTMENT_PLACEHOLDERS = new Set([
  '', '-', '—', 'n/a', 'na', 'sin departamento', '- sin departamento -',
  'sin categoria', '- sin categoria -', 'general',
]);


/* Productos de ejemplo con la forma real (se les asigna id al importar). */
const DEMO_PRODUCTS = [
  {
    barcode: '7501055300017', description: 'Coca-Cola 600ml', sale_mode: 'Por unidad/pza',
    cost: 12, sale_price: 18, wholesale_price: 16, category: 'Bebidas',
    inventory_enabled: true, allow_points: false, points_cost: 0, stock: 20, minimum: 5,
    wait_minutes: 0, icon_key: 'drink', image_path: '',
  },
  {
    barcode: '7501055300024', description: 'Agua 500ml', sale_mode: 'Por unidad/pza',
    cost: 6, sale_price: 10, wholesale_price: 8, category: 'Bebidas',
    inventory_enabled: true, allow_points: false, points_cost: 0, stock: 30, minimum: 8,
    wait_minutes: 0, icon_key: 'water', image_path: '',
  },
  {
    barcode: '2000000000014', description: 'Café Americano (12 oz)', sale_mode: 'Por unidad/pza',
    cost: 8, sale_price: 25, wholesale_price: 22, category: 'Bebidas',
    inventory_enabled: true, allow_points: true, points_cost: 30, stock: 40, minimum: 10,
    wait_minutes: 3, icon_key: 'coffee', image_path: '',
  },
  {
    barcode: '2000000000021', description: 'Latte (12 oz)', sale_mode: 'Por unidad/pza',
    cost: 10, sale_price: 30, wholesale_price: 26, category: 'Bebidas',
    inventory_enabled: true, allow_points: true, points_cost: 40, stock: 35, minimum: 8,
    wait_minutes: 4, icon_key: 'coffee', image_path: '',
  },
  {
    barcode: '7501055300048', description: 'Papas Fritas', sale_mode: 'Por unidad/pza',
    cost: 10, sale_price: 20, wholesale_price: 18, category: 'Snacks',
    inventory_enabled: true, allow_points: false, points_cost: 0, stock: 15, minimum: 4,
    wait_minutes: 0, icon_key: 'snack', image_path: '',
  },
  {
    barcode: '7501055300055', description: 'Galletas', sale_mode: 'Por unidad/pza',
    cost: 7, sale_price: 15, wholesale_price: 13, category: 'Snacks',
    inventory_enabled: true, allow_points: false, points_cost: 0, stock: 24, minimum: 6,
    wait_minutes: 0, icon_key: 'snack', image_path: '',
  },
  {
    barcode: '2000000000045', description: 'Donut Glaseada', sale_mode: 'Por unidad/pza',
    cost: 9, sale_price: 22, wholesale_price: 20, category: 'Snacks',
    inventory_enabled: true, allow_points: true, points_cost: 25, stock: 12, minimum: 4,
    wait_minutes: 2, icon_key: 'dessert', image_path: '',
  },
  {
    barcode: '2000000000069', description: 'USB 1 Gb', sale_mode: 'Por unidad/pza',
    cost: 15, sale_price: 25, wholesale_price: 22, category: 'Accesorios',
    inventory_enabled: true, allow_points: false, points_cost: 0, stock: 10, minimum: 2,
    wait_minutes: 0, icon_key: 'usb', image_path: '',
  },
  {
    barcode: 'SERV-001', description: 'Impresión B/N', sale_mode: 'Por unidad/pza',
    cost: 0.5, sale_price: 1.5, wholesale_price: 1.2, category: 'Servicios',
    inventory_enabled: false, allow_points: false, points_cost: 0, stock: 0, minimum: 0,
    wait_minutes: 0, icon_key: 'print', image_path: '',
  },
  {
    barcode: 'SERV-002', description: 'Impresión Color', sale_mode: 'Por unidad/pza',
    cost: 1.5, sale_price: 3, wholesale_price: 2.5, category: 'Servicios',
    inventory_enabled: false, allow_points: false, points_cost: 0, stock: 0, minimum: 0,
    wait_minutes: 0, icon_key: 'print', image_path: '',
  },
];


/* ────────────────────────────── utilidades DOM ───────────────────────────── */

const $ = (sel, scope = document) => scope.querySelector(sel);
const $$ = (sel, scope = document) => Array.from(scope.querySelectorAll(sel));

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null) continue;
    if (key === 'class') node.className = String(value);
    else if (key === 'text') node.textContent = String(value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'attrs') {
      for (const [attr, attrValue] of Object.entries(value)) node.setAttribute(attr, String(attrValue));
    } else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'disabled' || key === 'checked' || key === 'hidden' || key === 'selected') {
      node[key] = Boolean(value);
    } else {
      node[key] = value;
    }
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function clear(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

function safeStr(value) {
  if (value === null || value === undefined) return '';
  return String(value);
}

function toast(ctx, message, kind = 'info') {
  try {
    if (ctx && ctx.ui && typeof ctx.ui.toast === 'function') {
      ctx.ui.toast(String(message), kind);
      return;
    }
  } catch (err) {
    console.warn('[cfg] toast nativo falló', err);
  }
  // Fallback (sirve si app.js todavía no expone ui.toast)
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
}

async function confirmAction(ctx, options) {
  const { title = '¿Confirmar?', text = '', ok = 'Aceptar', cancel = 'Cancelar' } = options || {};
  try {
    if (ctx && ctx.ui && typeof ctx.ui.confirm === 'function') {
      const answer = await ctx.ui.confirm({ title, text, ok, cancel });
      return answer !== false;
    }
  } catch (err) {
    console.warn('[cfg] confirm nativo falló', err);
  }
  return false;
}

/* ─────────────────────────── diálogo propio ───────────────────────────────
   Se usa un diálogo construido con las primitivas .overlay/.dialog de base.css
   para controlar con precisión el estado "en vuelo" (deshabilitar botones sin
   cerrar el diálogo) y para no depender de una versión concreta de ui.modal.
   OPEN_DIALOGS permite cerrarlos todos en cleanup(). */

const OPEN_DIALOGS = new Set();

function openDialog({ title = '', subtitle = '', width = 560, build, actions = [] }) {
  const overlay = el('div', { class: 'overlay' });
  overlay.dataset.cfgOwned = '1';
  const dialog = el('div', {
    class: 'dialog',
    attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': title || 'Diálogo' },
  });
  dialog.style.width = `min(${Math.max(360, width)}px, 100%)`;

  const head = el('div', { class: 'dialog__head' }, [
    el('div', { class: 'dialog__title', text: title }),
  ]);
  const body = el('div', { class: 'dialog__body' });
  const foot = el('div', { class: 'dialog__foot' });
  dialog.append(head, body, foot);
  overlay.appendChild(dialog);

  if (subtitle) body.appendChild(el('p', { class: 'muted', text: subtitle, style: 'margin-bottom:var(--space-4)' }));

  let closed = false;
  let busy = false;
  const buttons = [];

  const close = (result) => {
    if (closed) return;
    closed = true;
    OPEN_DIALOGS.delete(close);
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    if (onClose) onClose(result);
  };
  OPEN_DIALOGS.add(close);

  const setBusy = (value) => {
    busy = value;
    for (const btn of buttons) btn.disabled = value || btn.dataset.alwaysDisabled === '1';
    dialog.setAttribute('aria-busy', value ? 'true' : 'false');
  };

  const onKey = (ev) => {
    if (ev.key === 'Escape' && !busy) {
      ev.preventDefault();
      ev.stopPropagation();
      close(false);
    }
  };

  let onClose = null;
  const buildBody = typeof build === 'function' ? build : null;
  if (buildBody) {
    try {
      buildBody(body, close);
    } catch (err) {
      console.error('[cfg] build del diálogo falló', err);
      body.appendChild(el('p', { class: 'cfg-inline-error', text: 'No se pudo construir el formulario.' }));
    }
  }

  for (const action of actions) {
    const kind = action.kind === 'primary' ? 'btn btn--primary'
      : action.kind === 'danger' ? 'btn btn--danger'
        : 'btn';
    const btn = el('button', {
      class: kind,
      type: 'button',
      text: action.label || 'Aceptar',
    });
    if (action.disabled) btn.dataset.alwaysDisabled = '1';
    btn.addEventListener('click', async () => {
      if (busy || closed) return;
      if (typeof action.onClick !== 'function') {
        close(true);
        return;
      }
      setBusy(true);
      let keepOpen = false;
      try {
        const result = await action.onClick(close);
        keepOpen = result === false; // el handler pide mantener abierto
      } catch (err) {
        console.error('[cfg] action error', err);
        keepOpen = true;
      } finally {
        if (!closed) setBusy(false);
      }
      if (!keepOpen && !closed) close(true);
    });
    buttons.push(btn);
    foot.appendChild(btn);
  }

  document.addEventListener('keydown', onKey, true);
  overlay.addEventListener('click', (ev) => {
    if (ev.target === overlay && !busy) close(false);
  });
  document.body.appendChild(overlay);
  setTimeout(() => {
    const focusTarget = dialog.querySelector('input, select, textarea, button.btn--primary, button');
    if (focusTarget && typeof focusTarget.focus === 'function') focusTarget.focus();
  }, 30);

  return {
    close,
    buttons,
    setOnClose(fn) { onClose = fn; },
  };
}

/* ────────────────────────────── formateadores ────────────────────────────── */

function parseDate(value) {
  if (!value) return null;
  const raw = String(value);
  const direct = new Date(raw);
  if (!Number.isNaN(direct.getTime())) return direct;
  const alt = new Date(raw.replace(' ', 'T'));
  return Number.isNaN(alt.getTime()) ? null : alt;
}

function fmtDateTime(ctx, value) {
  try {
    if (ctx && ctx.fmt && typeof ctx.fmt.datetime === 'function') return ctx.fmt.datetime(value);
  } catch (err) { /* fallback abajo */ }
  const d = parseDate(value);
  if (!d) return '—';
  return d.toLocaleString('es-MX', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/* ───────────────────────────────── mount ─────────────────────────────────── */

export async function mount(root, ctx, params = {}) {
  const state = {
    alive: true,
    cfg: {},
    snapshots: { negocio: {}, apariencia: {}, lockscreen: {} },
    clientTheme: { preset: 'midnight', accent: '#6c8cff', accent2: '#ffd166', background: '#050814' },
    adminTheme: { preset: 'midnight', accent: '#6c8cff', accent2: '#ffd166', background: '#050814' },
    activeTab: 'negocio',
    savingTab: null,
    ventas: {
      products: [],
      categories: ['General'],
      categoryMeta: {},
      categoriesShape: 'strings',
      kiosk: { ...DEFAULT_KIOSK },
      ticket: { ...DEFAULT_TICKET },
      snapshots: { products: '[]', categories: '[]', kiosk: '{}', ticket: '{}' },
      dirty: false,
      loaded: false,
      search: '',
      filterCategory: '',
      selectedId: null,
    },
    users: [],
    usersLoaded: false,
    usersBusy: false,
    userBusyIds: new Set(),
    search: '',
    roleFilter: '',
    canEdit: true,
    loadingConfig: false,
    loadingUsers: false,
  };

  const q = (sel) => $(sel, root);
  const qa = (sel) => $$(sel, root);
  const tabButtons = qa('.cfg-tab');
  const panels = qa('.cfg-panel');
  const saveButtons = qa('.cfg-save');
  const loadingChip = q('#cfg-loading');
  const errorBanner = q('#cfg-error');
  const errorText = q('#cfg-error-text');
  const readOnlyChip = q('#cfg-readonly');

  /* ── permisos de la pantalla ── */
  const canEdit = (() => {
    try {
      const auth = ctx && ctx.auth;
      if (!auth) return true;
      if (auth.isMaster) return true;
      if (typeof auth.has === 'function') return Boolean(auth.has('configuracion'));
      return true;
    } catch (err) {
      return true;
    }
  })();
  state.canEdit = canEdit;
  if (!canEdit && readOnlyChip) readOnlyChip.classList.remove('hidden');

  /* ── helpers de estado visual ── */
  const setStatus = (tab, text, dataState) => {
    const chip = q(`.cfg-status[data-status="${tab}"]`);
    if (!chip) return;
    chip.textContent = text;
    chip.dataset.state = dataState;
  };

  const refreshSaveButtons = () => {
    for (const btn of saveButtons) {
      const tab = btn.dataset.save;
      const busy = state.savingTab !== null;
      // Ventas solo se puede guardar si hay cambios pendientes.
      const ventasIdle = tab === 'ventas' && !state.ventas.dirty && state.savingTab !== 'ventas';
      btn.disabled = !state.canEdit || busy || ventasIdle;
      btn.textContent = state.savingTab === tab ? 'Guardando…' : 'Guardar cambios';
    }
  };

  const refreshDirty = (tab) => {
    if (!tab) return;
    const dirty = isTabDirty(tab);
    setStatus(tab, dirty ? 'Cambios sin guardar' : 'Sin cambios', dirty ? 'dirty' : 'clean');
    refreshSaveButtons();
  };

  const showBanner = (message) => {
    if (!errorBanner || !errorText) return;
    errorText.textContent = String(message || '');
    errorBanner.classList.remove('hidden');
  };
  const hideBanner = () => errorBanner && errorBanner.classList.add('hidden');

  /* ── moneda ── */
  const currencySelect = q('#cfg-currency');
  const renderCurrencyOptions = (current) => {
    if (!currencySelect) return;
    clear(currencySelect);
    const known = new Set(CURRENCIES.map((item) => item.code));
    const options = CURRENCIES.slice();
    if (!current) options.unshift({ code: '', label: 'Sin definir' });
    else if (!known.has(current)) options.push({ code: current, label: `${current} (actual)` });
    for (const item of options) {
      currencySelect.appendChild(el('option', { value: item.code, text: item.label }));
    }
    currencySelect.value = current || '';
  };

  /* ── valores de un formulario ── */
  const loginEl = (name) => q(LOCKSECOND_LOGIN_INPUTS[name]);

  const readLoginForm = () => ({
    client: Boolean(loginEl('client') && loginEl('client').checked),
    admin: Boolean(loginEl('admin') && loginEl('admin').checked),
    guest: Boolean(loginEl('guest') && loginEl('guest').checked),
    guest_minutes: safeStr(loginEl('guest_minutes') ? loginEl('guest_minutes').value : '').trim(),
    client_title: safeStr(loginEl('client_title') ? loginEl('client_title').value : '').trim(),
    admin_title: safeStr(loginEl('admin_title') ? loginEl('admin_title').value : '').trim(),
    guest_title: safeStr(loginEl('guest_title') ? loginEl('guest_title').value : '').trim(),
    show_pinpad: Boolean(loginEl('show_pinpad') && loginEl('show_pinpad').checked),
  });

  const fillLoginForm = (login) => {
    const data = normalizeLockscreenLogin(serializeLockscreenLogin(login));
    for (const name of ['client', 'admin', 'guest', 'show_pinpad']) {
      const input = loginEl(name);
      if (input) input.checked = Boolean(data[name]);
    }
    for (const name of ['guest_minutes', 'client_title', 'admin_title', 'guest_title']) {
      const input = loginEl(name);
      if (input) input.value = safeStr(data[name]);
    }
    updateLoginDeps();
    setLoginError('');
  };

  const setLoginError = (message) => {
    const box = q('#cfg-ls-login-error');
    if (!box) return;
    box.textContent = safeStr(message);
    box.hidden = !message;
  };

  const updateLoginDeps = () => {
    const guest = loginEl('guest');
    const minutes = loginEl('guest_minutes');
    if (guest && minutes) {
      minutes.disabled = !guest.checked;
      minutes.setAttribute('aria-disabled', guest.checked ? 'false' : 'true');
    }
  };

  /* ── identidad del local (menú del cliente) ── */
  const MENU_JSON_KEY = 'client_menu_json';
  const menuIdentityInput = (id) => q(id);

  function parseMenuObject(raw) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return { ...raw };
    if (typeof raw !== 'string' || !raw.trim()) return {};
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { ...parsed } : {};
    } catch (_err) {
      return {};
    }
  }

  function buildMenuIdentityJson() {
    const menu = parseMenuObject(state.cfg[MENU_JSON_KEY]);
    const shop = menuIdentityInput('#cfg-menu-shop');
    const branch = menuIdentityInput('#cfg-menu-branch');
    const tagline = menuIdentityInput('#cfg-menu-tagline');
    const logo = menuIdentityInput('#cfg-logo-url');
    menu.shopName = shop ? String(shop.value ?? '').trim() : '';
    menu.branchName = branch ? String(branch.value ?? '').trim() : '';
    menu.tagline = tagline ? String(tagline.value ?? '').trim() : '';
    menu.logoUrl = logo ? normalizeStaticMediaPath(String(logo.value ?? '').trim()) : '';
    return JSON.stringify(menu);
  }

  function renderLogoPreview(url) {
    const box = q('#cfg-logo-preview');
    if (!box) return;
    box.textContent = '';
    const value = safeStr(url);
    if (!value) {
      const empty = document.createElement('span');
      empty.className = 'cfg-logo-preview__empty';
      empty.textContent = 'Sin logo';
      box.appendChild(empty);
      return;
    }
    const img = document.createElement('img');
    img.src = value;
    img.alt = '';
    img.loading = 'lazy';
    img.addEventListener('error', () => renderLogoPreview(''));
    box.appendChild(img);
  }

  function fillMenuIdentity() {
    const menu = parseMenuObject(state.cfg[MENU_JSON_KEY]);
    const shop = menuIdentityInput('#cfg-menu-shop');
    const branch = menuIdentityInput('#cfg-menu-branch');
    const tagline = menuIdentityInput('#cfg-menu-tagline');
    const logo = menuIdentityInput('#cfg-logo-url');
    if (shop) shop.value = safeStr(menu.shopName || state.cfg.business_name || '');
    if (branch) branch.value = safeStr(menu.branchName || '');
    if (tagline) tagline.value = safeStr(menu.tagline || '');
    if (logo) logo.value = safeStr(menu.logoUrl || '');
    renderLogoPreview(menu.logoUrl || '');
  }

  function uploadedLogoUrl(data) {
    const raw = safeStr(data && (data.url || data.media_url || data.path || (data.image_path ? `/static/${data.image_path}` : '')));
    if (!raw) return '';
    if (/^(data:|blob:)/i.test(raw)) return raw;
    return normalizeStaticMediaPath(raw);
  }

  async function uploadLogo(file) {
    const status = q('#cfg-logo-status');
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp|gif)$/i.test(file.type || '')) {
      if (status) status.textContent = 'Formato no permitido. Usá PNG, JPG, WEBP o GIF.';
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      if (status) status.textContent = 'La imagen supera el máximo de 4 MB.';
      return;
    }
    if (status) status.textContent = 'Subiendo imagen…';
    try {
      let url = '';
      if (typeof ctx.isDemo === 'function' && ctx.isDemo()) {
        url = await readFileAsDataUrl(file);
      } else {
        const form = new FormData();
        form.append('file', file, file.name);
        const token = ctx && ctx.api && typeof ctx.api.token === 'string' ? ctx.api.token : '';
        form.append('kind', 'image');
        const response = await fetch('/api/config/media/upload', {
          method: 'POST',
          headers: { 'X-Host-Token': token, Accept: 'application/json' },
          body: form,
        });
        let data = {};
        try { data = await response.json(); } catch (_err) { data = {}; }
        if (!response.ok) throw new Error((data && data.detail) || `No se pudo subir la imagen (HTTP ${response.status}).`);
        url = uploadedLogoUrl(data);
      }
      const input = menuIdentityInput('#cfg-logo-url');
      if (input) input.value = url;
      renderLogoPreview(url);
      if (status) status.textContent = url ? 'Logo cargado. Guardá los cambios para aplicarlo al menú.' : 'No se obtuvo la URL del logo.';
      refreshDirty('negocio');
    } catch (err) {
      if (status) status.textContent = err && err.message ? err.message : 'No se pudo subir la imagen.';
    }
  }

  /* ── temas: cliente (menú) y administrador ── */
  function hexToRgba(hex, alpha) {
    const raw = safeStr(hex).replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(raw)) return '';
    const r = parseInt(raw.slice(0, 2), 16);
    const g = parseInt(raw.slice(2, 4), 16);
    const b = parseInt(raw.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function applyAdminTheme(preset, accent, accent2, background) {
    const root = document.documentElement;
    const selected = ADMIN_THEME_PRESETS.some((item) => item.id === preset) ? preset : 'midnight';
    const base = ADMIN_THEME_PRESETS.find((item) => item.id === selected) || {};
    const color = /^#[0-9a-f]{6}$/i.test(safeStr(accent)) ? safeStr(accent) : (base.accent || '#6c8cff');
    const second = /^#[0-9a-f]{6}$/i.test(safeStr(accent2)) ? safeStr(accent2) : (base.accent2 || '#ffd166');
    const bg = /^#[0-9a-f]{6}$/i.test(safeStr(background)) ? safeStr(background) : (base.background || '#050814');
    root.dataset.adminTheme = selected;
    const rgb = color.replace('#', '');
    const r = parseInt(rgb.slice(0, 2), 16);
    const g = parseInt(rgb.slice(2, 4), 16);
    const b = parseInt(rgb.slice(4, 6), 16);
    const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    const bgRgb = bg.replace('#', '');
    const br = parseInt(bgRgb.slice(0, 2), 16);
    const bgG = parseInt(bgRgb.slice(2, 4), 16);
    const bb = parseInt(bgRgb.slice(4, 6), 16);
    const bgLuminance = (0.2126 * br + 0.7152 * bgG + 0.0722 * bb) / 255;
    const lightBg = bgLuminance > 0.55;
    const lift = lightBg ? '#000000' : '#ffffff';
    root.style.setProperty('--bg', bg);
    root.style.setProperty('--bg-elev', `color-mix(in srgb, ${bg} 90%, ${lift} 10%)`);
    root.style.setProperty('--bg-card', `color-mix(in srgb, ${bg} 84%, ${lift} 16%)`);
    root.style.setProperty('--bg-input', `color-mix(in srgb, ${bg} 78%, ${lift} 22%)`);
    root.style.setProperty('--bg-hover', `color-mix(in srgb, ${bg} 70%, ${lift} 30%)`);
    root.style.setProperty('--fg', lightBg ? '#111827' : '#eef2f9');
    root.style.setProperty('--fg-dim', lightBg ? '#374151' : '#b6c0d2');
    root.style.setProperty('--fg-muted', lightBg ? '#6b7280' : '#7d879b');
    root.style.setProperty('--border', lightBg ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.09)');
    root.style.setProperty('--border-strong', lightBg ? 'rgba(15, 23, 42, 0.24)' : 'rgba(255, 255, 255, 0.2)');
    root.style.setProperty('--accent', color);
    root.style.setProperty('--accent-2', second);
    root.style.setProperty('--accent-fg', luminance > 0.62 ? '#111827' : '#ffffff');
    root.style.setProperty('--accent-weak', hexToRgba(color, 0.15));
    root.style.setProperty('--accent-weak-2', hexToRgba(color, 0.3));
    if (typeof window.syncNativeFrameColors === 'function') window.syncNativeFrameColors();
  }

  function renderAdminThemeCards() {
    const grid = q('#cfg-admin-themes');
    if (!grid) return;
    grid.textContent = '';
    for (const preset of ADMIN_THEME_PRESETS) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `cfg-theme-card${state.adminTheme.preset === preset.id ? ' is-active' : ''}`;
      card.dataset.theme = preset.id;
      const swatches = document.createElement('div');
      swatches.className = 'cfg-theme-swatches';
      for (const color of [preset.background, preset.accent, preset.accent2]) {
        const swatch = document.createElement('span');
        swatch.style.background = color;
        swatches.appendChild(swatch);
      }
      const name = document.createElement('strong');
      name.textContent = preset.name;
      card.append(swatches, name);
      card.addEventListener('click', () => {
        state.adminTheme = { preset: preset.id, accent: preset.accent, accent2: preset.accent2, background: preset.background };
        renderAdminThemeCards();
        updateAdminThemePreview();
        applyAdminTheme(state.adminTheme.preset, state.adminTheme.accent, state.adminTheme.accent2, state.adminTheme.background);
        refreshDirty('apariencia');
      });
      grid.appendChild(card);
    }
    syncAdminThemeControls();
  }

  function syncAdminThemeControls() {
    for (const [id, value] of [
      ['#cfg-admin-accent', state.adminTheme.accent],
      ['#cfg-admin-secondary', state.adminTheme.accent2],
      ['#cfg-admin-bg', state.adminTheme.background],
    ]) {
      const input = q(id);
      if (input) input.value = /^#[0-9a-f]{6}$/i.test(value) ? value : '#000000';
    }
    const grid = q('#cfg-admin-themes');
    if (grid) {
      for (const card of grid.querySelectorAll('.cfg-theme-card')) {
        card.classList.toggle('is-active', card.dataset.theme === state.adminTheme.preset);
      }
    }
    updateAdminThemePreview();
  }

  function updateAdminThemePreview() {
    const preview = q('#cfg-admin-theme-preview');
    if (!preview) return;
    preview.style.setProperty('--cfg-tp-bg', state.adminTheme.background);
    preview.style.setProperty('--cfg-tp-accent', state.adminTheme.accent);
    preview.style.setProperty('--cfg-tp-accent2', state.adminTheme.accent2);
  }

  function clientThemeFromMenu(menu) {
    const theme = menu && typeof menu.theme === 'object' && !Array.isArray(menu.theme) ? menu.theme : {};
    return {
      preset: safeStr(menu.themePreset) || 'midnight',
      accent: safeStr(menu.accentColor) || safeStr(theme.accent) || '#6c8cff',
      accent2: safeStr(menu.secondaryColor) || safeStr(theme.accent2) || '#ffd166',
      background: safeStr(menu.backgroundColor) || safeStr(theme.background) || '#050814',
    };
  }

  function syncClientThemeControls() {
    for (const [id, value] of [
      ['#cfg-client-accent', state.clientTheme.accent],
      ['#cfg-client-secondary', state.clientTheme.accent2],
      ['#cfg-client-bg', state.clientTheme.background],
    ]) {
      const input = q(id);
      if (input) input.value = /^#[0-9a-f]{6}$/i.test(value) ? value : '#000000';
    }
    const grid = q('#cfg-client-themes');
    if (grid) {
      for (const card of grid.querySelectorAll('.cfg-theme-card')) {
        card.classList.toggle('is-active', card.dataset.theme === state.clientTheme.preset);
      }
    }
    updateClientThemePreview();
  }

  function updateClientThemePreview() {
    const preview = q('#cfg-theme-preview');
    if (preview) {
      preview.style.setProperty('--cfg-tp-bg', state.clientTheme.background);
      preview.style.setProperty('--cfg-tp-accent', state.clientTheme.accent);
      preview.style.setProperty('--cfg-tp-accent2', state.clientTheme.accent2);
    }
    const title = q('#cfg-tp-title');
    if (title) {
      const shopInput = q('#cfg-menu-shop');
      const menu = parseMenuObject(state.cfg[MENU_JSON_KEY]);
      title.textContent = safeStr(shopInput ? shopInput.value : '') || safeStr(menu.shopName) || 'Ranch-Geek';
    }
  }

  function renderClientThemeCards() {
    const grid = q('#cfg-client-themes');
    if (!grid) return;
    grid.textContent = '';
    for (const preset of CLIENT_THEME_PRESETS) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `cfg-theme-card${state.clientTheme.preset === preset.id ? ' is-active' : ''}`;
      card.dataset.theme = preset.id;
      const swatches = document.createElement('div');
      swatches.className = 'cfg-theme-swatches';
      for (const color of [preset.background, preset.accent, preset.accent2]) {
        const swatch = document.createElement('span');
        swatch.style.background = color;
        swatches.appendChild(swatch);
      }
      const name = document.createElement('strong');
      name.textContent = preset.name;
      card.append(swatches, name);
      card.addEventListener('click', () => {
        state.clientTheme = { preset: preset.id, accent: preset.accent, accent2: preset.accent2, background: preset.background };
        renderClientThemeCards();
        updateClientThemePreview();
        refreshDirty('apariencia');
      });
      grid.appendChild(card);
    }
    syncClientThemeControls();
  }

  function fillApariencia() {
    const menu = parseMenuObject(state.cfg[MENU_JSON_KEY]);
    const cfgPreset = safeStr(state.cfg.client_theme_preset).trim().toLowerCase();
    const cfgAccent = safeStr(state.cfg.client_theme_accent).trim();
    const cfgAccent2 = safeStr(state.cfg.client_theme_secondary).trim();
    const cfgBg = safeStr(state.cfg.client_theme_bg).trim();
    const validTheme = ADMIN_THEME_PRESETS.some((item) => item.id === cfgPreset)
      && /^#[0-9a-f]{6}$/i.test(cfgAccent)
      && /^#[0-9a-f]{6}$/i.test(cfgAccent2)
      && /^#[0-9a-f]{6}$/i.test(cfgBg);
    state.clientTheme = validTheme
      ? { preset: cfgPreset, accent: cfgAccent, accent2: cfgAccent2, background: cfgBg }
      : clientThemeFromMenu(menu);
    renderClientThemeCards();
    updateClientThemePreview();
    const presetRaw = safeStr(state.cfg.admin_theme_preset).trim().toLowerCase();
    state.adminTheme.preset = ADMIN_THEME_PRESETS.some((item) => item.id === presetRaw) ? presetRaw : 'midnight';
    const base = ADMIN_THEME_PRESETS.find((item) => item.id === state.adminTheme.preset) || {};
    state.adminTheme.accent = /^#[0-9a-f]{6}$/i.test(safeStr(state.cfg.admin_theme_accent).trim())
      ? safeStr(state.cfg.admin_theme_accent).trim()
      : (base.accent || '#6c8cff');
    state.adminTheme.accent2 = /^#[0-9a-f]{6}$/i.test(safeStr(state.cfg.admin_theme_secondary).trim())
      ? safeStr(state.cfg.admin_theme_secondary).trim()
      : (base.accent2 || '#ffd166');
    state.adminTheme.background = /^#[0-9a-f]{6}$/i.test(safeStr(state.cfg.admin_theme_bg).trim())
      ? safeStr(state.cfg.admin_theme_bg).trim()
      : (base.background || '#050814');
    renderAdminThemeCards();
    updateAdminThemePreview();
    applyAdminTheme(state.adminTheme.preset, state.adminTheme.accent, state.adminTheme.accent2, state.adminTheme.background);
    const langSelect = q('#cfg-ui-language');
    if (langSelect) {
      const raw = safeStr(state.cfg.ui_language).trim().toLowerCase();
      langSelect.value = ['es', 'en', 'ru'].includes(raw) ? raw : 'es';
      if (!langSelect.dataset.bound) {
        langSelect.dataset.bound = '1';
        langSelect.addEventListener('change', async () => {
          const value = ['es', 'en', 'ru'].includes(langSelect.value) ? langSelect.value : 'es';
          state.cfg.ui_language = value;
          try {
            await ctx.api.post('/config/bulk', { items: { ui_language: value } });
            if (window.RG_I18N) RG_I18N.set(value);
            ctx.ui.toast('Idioma actualizado.', 'ok');
          } catch (err) {
            ctx.ui.toast('No se pudo guardar el idioma.', 'err');
          }
        });
      }
    }
    const startScreen = q('#cfg-admin-start-screen');
    const startView = q('#cfg-admin-start-view');
    const rawStart = safeStr(state.cfg.admin_start_screen).trim();
    if (startScreen) startScreen.value = ['estaciones', 'ventas'].includes(rawStart) ? rawStart : 'estaciones';
    if (startView) {
      const rawView = safeStr(state.cfg.admin_start_view).trim().toLowerCase();
      startView.value = ['cards', 'list', 'compact', 'map'].includes(rawView) ? rawView : 'cards';
    }
    syncStartViewVisibility();
  }

  function buildClientThemeJson() {
    const menu = parseMenuObject(state.cfg[MENU_JSON_KEY]);
    menu.themePreset = state.clientTheme.preset;
    menu.accentColor = state.clientTheme.accent;
    menu.secondaryColor = state.clientTheme.accent2;
    menu.backgroundColor = state.clientTheme.background;
    menu.theme = {
      ...(menu.theme && typeof menu.theme === 'object' && !Array.isArray(menu.theme) ? menu.theme : {}),
      accent: state.clientTheme.accent,
      accent2: state.clientTheme.accent2,
      background: state.clientTheme.background,
    };
    return JSON.stringify(menu);
  }

  function syncStartViewVisibility() {
    const screen = q('#cfg-admin-start-screen');
    const field = q('#cfg-admin-start-view-field');
    if (field) field.classList.toggle('hidden', Boolean(screen && screen.value === 'ventas'));
  }

  function syncCashRegisterVisibility() {
    const mode = q('#cfg-cash-mode');
    const cash = Boolean(mode && mode.value === 'cash');
    const urlField = q('#cfg-cash-url-field');
    const testField = q('#cfg-cash-test-field');
    if (urlField) urlField.classList.toggle('hidden', !cash);
    if (testField) testField.classList.toggle('hidden', !cash);
  }

  function fillCashRegisterFields() {
    const mode = q('#cfg-cash-mode');
    if (mode) mode.value = state.cfg.cash_register_mode === 'cash' ? 'cash' : 'server';
    const sector = q('#cfg-cash-sector');
    if (sector) {
      const wanted = safeStr(state.cfg.cash_register_sector).trim();
      if (sector.tagName === 'SELECT') {
        if (wanted && !Array.from(sector.options).some((option) => option.value === wanted)) {
          sector.appendChild(el('option', { value: wanted, text: wanted }));
        }
        if (wanted) sector.value = wanted;
      } else {
        sector.value = wanted;
      }
    }
    syncCashRegisterVisibility();
  }

  const rawTabValues = (tab) => {
    const values = {};
    for (const field of TAB_FIELDS[tab] || []) {
      const input = q(field.el);
      values[field.key] = input ? String(input.value ?? '').trim() : '';
    }
    if (tab === 'negocio') {
      values[MENU_JSON_KEY] = buildMenuIdentityJson();
    }
    if (tab === 'apariencia') {
      values[MENU_JSON_KEY] = buildClientThemeJson();
      values.client_theme_preset = state.clientTheme.preset;
      values.client_theme_accent = state.clientTheme.accent;
      values.client_theme_secondary = state.clientTheme.accent2;
      values.client_theme_bg = state.clientTheme.background;
      values.admin_theme_preset = state.adminTheme.preset;
      values.admin_theme_accent = state.adminTheme.accent;
      values.admin_theme_secondary = state.adminTheme.accent2;
      values.admin_theme_bg = state.adminTheme.background;
      const startScreen = q('#cfg-admin-start-screen');
      const startView = q('#cfg-admin-start-view');
      values.admin_start_screen = startScreen ? startScreen.value : 'estaciones';
      values.admin_start_view = startView ? startView.value : 'cards';
    }
    if (tab === 'lockscreen') {
      // Las formas de ingreso se editan en Configuración → Cliente → Acceso.
      // No se guardan desde esta pestaña para no pisar cambios hechos allí.
    }
    return values;
  };

  const isTabDirty = (tab) => {
    const current = rawTabValues(tab);
    const snapshot = state.snapshots[tab] || {};
    const keys = new Set([...Object.keys(current), ...Object.keys(snapshot)]);
    for (const key of keys) {
      if (safeStr(current[key]) !== safeStr(snapshot[key])) return true;
    }
    return false;
  };

  const validateTab = (tab) => {
    const values = rawTabValues(tab);
    for (const field of TAB_FIELDS[tab] || []) {
      const raw = values[field.key];
      if (field.kind === 'int') {
        if (raw === '') continue;
        if (!/^\d+$/.test(raw)) return { error: 'Los minutos deben ser un número entero.', field: q(field.el) };
        if (Number(raw) < (field.min ?? 0)) {
          return { error: `El valor mínimo para este campo es ${field.min ?? 0}.`, field: q(field.el) };
        }
      } else if (field.kind === 'decimal') {
        if (raw === '') continue;
        if (!/^\d+(\.\d+)?$/.test(raw)) return { error: 'Este campo debe ser un número positivo.', field: q(field.el) };
        if (Number(raw) < (field.min ?? 0)) {
          return { error: `El valor mínimo para este campo es ${field.min ?? 0}.`, field: q(field.el) };
        }
      }
    }
    if (tab === 'negocio' && !values.currency) {
      return { error: 'Elegí la moneda del negocio antes de guardar.', field: q('#cfg-currency') };
    }
    if (tab === 'lockscreen') {
      // La validación de acceso se hace en Cliente → Acceso del cliente.
    }
    return { values };
  };

  const fillTab = (tab) => {
    for (const field of TAB_FIELDS[tab] || []) {
      const input = q(field.el);
      if (!input) continue;
      input.value = safeStr(state.cfg[field.key]);
    }
    if (tab === 'negocio') { fillMenuIdentity(); }
    if (tab === 'red' || tab === 'negocio') fillCashRegisterFields();
    if (tab === 'apariencia') fillApariencia();
    if (tab === 'lockscreen') {
      fillLoginForm(normalizeLockscreenLogin(state.cfg[LOCKSECOND_LOGIN_KEY]));
      renderIdleStyleEditor();
      updatePreview();
    }
  };

  const captureSnapshot = (tab) => {
    state.snapshots[tab] = rawTabValues(tab);
    // asegura que también se cubran claves opcionales incluidas al cargar
  };

  const updatePreview = () => {
    const title = q('#cfg-preview-title');
    const welcome = q('#cfg-preview-welcome');
    const footer = q('#cfg-preview-footer');
    const titleValue = q('#cfg-ls-title') ? q('#cfg-ls-title').value.trim() : '';
    const welcomeValue = q('#cfg-ls-welcome') ? q('#cfg-ls-welcome').value.trim() : '';
    const footerValue = q('#cfg-ls-footer') ? q('#cfg-ls-footer').value.trim() : '';
    if (title) title.textContent = titleValue || '—';
    if (welcome) welcome.textContent = welcomeValue || '—';
    if (footer) footer.textContent = footerValue || '—';
    const style = parseIdleStyle(q('#cfg-ls-idle-style') ? q('#cfg-ls-idle-style').value : '{}');
    const apply = (node, item) => {
      if (!node || !item) return;
      node.style.fontFamily = item.font && item.font !== 'inherit' ? `"${item.font}", sans-serif` : '';
      node.style.fontSize = `${item.size}px`;
      node.style.color = item.color;
      node.style.fontWeight = item.weight;
      node.classList.remove('ls-effect-neon', 'ls-effect-shadow', 'ls-effect-outline');
      if (item.effect && item.effect !== 'normal') node.classList.add(`ls-effect-${item.effect}`);
    };
    apply(title, style.title);
    apply(welcome, style.welcome);
    apply(footer, style.footer);
  };

  function renderIdleStyleEditor() {
    const host = q('#cfg-ls-style-editor');
    const hidden = q('#cfg-ls-idle-style');
    if (!host || !hidden) return;
    const style = parseIdleStyle(hidden.value);
    host.textContent = '';
    for (const item of IDLE_TEXT_STYLES) {
      const current = style[item.key];
      const row = el('div', { class: 'cfg-ls-style-row' });
      row.appendChild(el('div', { class: 'cfg-ls-style-row__title', text: item.label }));
      const grid = el('div', { class: 'cfg-ls-style-grid' });
      const fontField = el('div', { class: 'field' }, [el('label', { text: 'Fuente' })]);
      const font = el('select', { class: 'input' });
      for (const [value, label] of IDLE_FONT_OPTIONS) font.appendChild(el('option', { value, text: label }));
      font.value = current.font;
      fontField.appendChild(font);
      const sizeField = el('div', { class: 'field' }, [el('label', { text: 'Tamaño (px)' })]);
      const size = el('input', { class: 'input', type: 'number', min: '8', max: '240', step: '1', value: String(current.size) });
      sizeField.appendChild(size);
      const colorField = el('div', { class: 'field' }, [el('label', { text: 'Color' })]);
      const color = el('input', { class: 'input cfg-color-input', type: 'color', value: current.color });
      colorField.appendChild(color);
      const weightField = el('div', { class: 'field' }, [el('label', { text: 'Grosor' })]);
      const weight = el('select', { class: 'input' });
      for (const [value, label] of IDLE_WEIGHT_OPTIONS) weight.appendChild(el('option', { value, text: label }));
      weight.value = current.weight;
      weightField.appendChild(weight);
      const effectField = el('div', { class: 'field' }, [el('label', { text: 'Efecto' })]);
      const effect = el('select', { class: 'input' });
      for (const [value, label] of IDLE_EFFECT_OPTIONS) effect.appendChild(el('option', { value, text: label }));
      effect.value = current.effect;
      effectField.appendChild(effect);
      grid.append(fontField, sizeField, colorField, weightField, effectField);
      row.appendChild(grid);
      const commit = () => {
        current.font = safeStr(font.value) || 'inherit';
        current.size = Math.max(8, Math.min(240, Math.trunc(Number(size.value) || 14)));
        current.color = /^#[0-9a-f]{6}$/i.test(color.value) ? color.value : current.color;
        current.weight = safeStr(weight.value) || '400';
        current.effect = safeStr(effect.value) || 'normal';
        hidden.value = JSON.stringify(style);
        updatePreview();
        refreshDirty('lockscreen');
      };
      for (const control of [font, size, color, weight, effect]) {
        control.addEventListener('input', commit);
        control.addEventListener('change', commit);
      }
      host.appendChild(row);
    }
  }

  /* ── pestañas ── */
  const activateTab = (tab, focus = false) => {
    if (!TABS.includes(tab)) tab = 'negocio';
    state.activeTab = tab;
    for (const btn of tabButtons) {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.tabIndex = active ? 0 : -1;
      if (active && focus) btn.focus();
    }
    for (const panel of panels) {
      panel.hidden = panel.dataset.panel !== tab;
    }
    if (tab === 'apariencia') {
      loadAdminBehavior();
    }
    if (tab === 'usuarios') {
      if (!state.usersLoaded && !state.loadingUsers) loadUsers();
    }
    if (tab === 'ventas') {
      renderVentasTable();
    }
    // Pestañas Cliente e Impresión: módulos independientes que se montan
    // la primera vez que se abren (import dinámico) y se desmontan en cleanup.
    if (tab === 'cliente') ensureModuloCliente();
    if (tab === 'impresion') ensureModuloImpresion();
    if (tab === 'dashboard') ensureModuloDashboard();
  if (tab === 'portal') ensureModuloPortal();
  if (tab === 'red') ensureModuloRed();
  if (tab === 'respaldos') ensureModuloRespaldos();
  };

  /* ── pestañas modulares (Cliente / Impresión) ───────────────────────────
     Viven en sus propios archivos para no engordar este módulo. Cada uno
     exporta mount(rootEl, ctx) y devuelve una función cleanup() opcional. */
  const modulos = { cliente: null, impresion: null };

  function ensureModuloCliente() {
    if (state.modCliente) return;
    const host = q('#cfg-cliente-root');
    if (!host) return;
    state.modCliente = { cargando: true };
    import('./config_cliente.js')
      .then((mod) => {
        state.modCliente = { mod, cleanup: mod.mount(host, ctx) || null };
      })
      .catch((err) => {
        console.error('[config] config_cliente.js no se pudo cargar', err);
        state.modCliente = null;
        host.replaceChildren(avisoModulo('La configuración del cliente no está disponible.'));
      });
  }

  function ensureModuloImpresion() {
    if (state.modImpresion) return;
    const host = q('#cfg-print-root');
    if (!host) return;
    state.modImpresion = { cargando: true };
    import('./config_print.js')
      .then((mod) => {
        state.modImpresion = { mod, cleanup: mod.mount(host, ctx) || null };
      })
      .catch((err) => {
        console.error('[config] config_print.js no se pudo cargar', err);
        state.modImpresion = null;
        host.replaceChildren(avisoModulo('La configuración de impresión no está disponible.'));
      });
  }

  function ensureModuloRed() {
    if (state.modRed) return;
    const host = q('#cfg-net-root');
    if (!host) return;
    state.modRed = { cargando: true };
    import('./config_red.js')
      .then(async (mod) => {
        const cleanup = await mod.mount(host, ctx);
        state.modRed = { mod, cleanup: typeof cleanup === 'function' ? cleanup : null };
      })
      .catch((err) => {
        console.error('[config] config_red.js no se pudo cargar', err);
        state.modRed = null;
        host.replaceChildren(avisoModulo('La configuración de red no está disponible.'));
      });
  }

  function ensureModuloDashboard() {
    if (state.modDashboard) return;
    const host = q('#cfg-dash-root');
    if (!host) return;
    state.modDashboard = { cargando: true };
    import('./config_dashboard.js')
      .then(async (mod) => {
        const cleanup = await mod.mount(host, ctx);
        state.modDashboard = { mod, cleanup: typeof cleanup === 'function' ? cleanup : null };
      })
      .catch((err) => {
        console.error('[config] config_dashboard.js no se pudo cargar', err);
        state.modDashboard = null;
        host.replaceChildren(avisoModulo('La configuración del dashboard no está disponible.'));
      });
  }

  function ensureModuloPortal() {
    if (state.modPortal) return;
    const host = q('#cfg-portal-root');
    if (!host) return;
    state.modPortal = { cargando: true };
    (async () => {
      try {
        // El panel trae el markup del diseñador (screens/portal.html) y después
        // se monta el módulo, que cablea los controles que ya están en el DOM.
        const resp = await fetch('screens/portal.html', { cache: 'no-store' });
        const html = await resp.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const section = doc.querySelector('#screen-portal');
        if (section) {
          section.removeAttribute('id');
          host.replaceChildren(section);
        }
        if (!document.querySelector('link[data-portal-css]')) {
          const link = document.createElement('link');
          link.rel = 'stylesheet';
          link.href = 'css/portal.css';
          link.dataset.portalCss = '1';
          document.head.appendChild(link);
        }
        const mod = await import('./portal.js');
        const cleanup = await mod.mount(host, ctx);
        state.modPortal = { mod, cleanup: typeof cleanup === 'function' ? cleanup : null };
      } catch (err) {
        console.error('[config] portal no se pudo montar', err);
        state.modPortal = null;
        host.replaceChildren(avisoModulo('El diseñador del portal no está disponible.'));
      }
    })();
  }

  function avisoModulo(texto) {
    const box = document.createElement('div');
    box.className = 'cfg-empty';
    const p = document.createElement('p');
    p.className = 'cfg-empty__title';
    p.textContent = texto;
    box.appendChild(p);
    return box;
  }

  function ensureModuloRespaldos() {
    if (state.modRespaldos) return;
    const host = q('#cfg-backup-root');
    if (!host) return;
    state.modRespaldos = { cargando: true };
    import('./respaldos.js')
      .then(async (mod) => {
        const cleanup = await mod.mount(host, ctx);
        state.modRespaldos = { mod, cleanup: typeof cleanup === 'function' ? cleanup : null };
      })
      .catch((err) => {
        console.error('[config] respaldos.js no se pudo cargar', err);
        state.modRespaldos = null;
        host.replaceChildren(avisoModulo('La configuración de respaldos no está disponible.'));
      });
  }

  for (const btn of tabButtons) {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab));
    btn.addEventListener('keydown', (ev) => {
      if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft' && ev.key !== 'Home' && ev.key !== 'End') return;
      ev.preventDefault();
      const current = TABS.indexOf(state.activeTab);
      let next = current;
      if (ev.key === 'ArrowRight') next = (current + 1) % TABS.length;
      if (ev.key === 'ArrowLeft') next = (current - 1 + TABS.length) % TABS.length;
      if (ev.key === 'Home') next = 0;
      if (ev.key === 'End') next = TABS.length - 1;
      activateTab(TABS[next], true);
    });
  }

  /* ── inputs: marcar cambios y refrescar preview ── */
  const inputListeners = [];
  const bindDirty = (input, tab, onInput) => {
    if (!input) return;
    const handler = () => {
      if (onInput) onInput();
      refreshDirty(tab);
    };
    input.addEventListener('input', handler);
    input.addEventListener('change', handler);
    inputListeners.push({ input, handler });
  };
  for (const field of TAB_FIELDS.negocio) bindDirty(q(field.el), 'negocio');
  const startScreenInput = q('#cfg-admin-start-screen');
  const startViewInput = q('#cfg-admin-start-view');
  const cashModeInput = q('#cfg-cash-mode');
  if (startScreenInput) bindDirty(startScreenInput, 'apariencia', syncStartViewVisibility);
  if (startViewInput) bindDirty(startViewInput, 'apariencia');
  if (cashModeInput) bindDirty(cashModeInput, 'negocio', syncCashRegisterVisibility);
  const cashTestBtn = q('#cfg-cash-test');
  if (cashTestBtn) {
    cashTestBtn.addEventListener('click', async () => {
      const url = safeStr(q('#cfg-server-url') ? q('#cfg-server-url').value : '').trim();
      const status = q('#cfg-cash-test-status');
      if (!url) { if (status) status.textContent = 'Ingresá la URL del servidor.'; return; }
      cashTestBtn.disabled = true;
      if (status) status.textContent = 'Probando…';
      try {
        const result = await ctx.api.native('/native/connection/test', { url }, 'POST');
        if (status) status.textContent = result && result.ok
          ? `Conexión OK · ${result.latency_ms || 0} ms`
          : `Sin respuesta del servidor${result && result.error ? `: ${result.error}` : ''}`;
      } catch (err) {
        if (status) status.textContent = describeError(err, 'No se pudo probar la conexión.');
      } finally { cashTestBtn.disabled = false; }
    });
  }
  for (const id of ['#cfg-menu-shop', '#cfg-menu-branch', '#cfg-menu-tagline']) bindDirty(q(id), 'negocio');
  for (const field of TAB_FIELDS.lockscreen) bindDirty(q(field.el), 'lockscreen', updatePreview);
  const logoFile = q('#cfg-logo-file');
  const logoChoose = q('#cfg-logo-choose');
  const logoUpload = q('#cfg-logo-upload');
  const logoRemove = q('#cfg-logo-remove');
  const openLogoPicker = () => { if (logoFile) logoFile.click(); };
  if (logoChoose) logoChoose.addEventListener('click', openLogoPicker);
  if (logoUpload) logoUpload.addEventListener('click', openLogoPicker);
  if (logoFile) {
    logoFile.addEventListener('change', () => {
      const file = logoFile.files && logoFile.files[0] ? logoFile.files[0] : null;
      logoFile.value = '';
      if (file) void uploadLogo(file);
    });
  }
  if (logoRemove) {
    logoRemove.addEventListener('click', () => {
      const input = menuIdentityInput('#cfg-logo-url');
      if (input) input.value = '';
      renderLogoPreview('');
      const status = q('#cfg-logo-status');
      if (status) status.textContent = 'Logo quitado. Guardá los cambios para aplicarlo al menú.';
      refreshDirty('negocio');
    });
  }

  const bindClientThemeColor = (id, key) => {
    const input = q(id);
    bindDirty(input, 'apariencia', () => {
      if (!input) return;
      state.clientTheme[key] = input.value;
      state.clientTheme.preset = 'custom';
      syncClientThemeControls();
    });
  };
  bindClientThemeColor('#cfg-client-accent', 'accent');
  bindClientThemeColor('#cfg-client-secondary', 'accent2');
  bindClientThemeColor('#cfg-client-bg', 'background');

  const bindAdminThemeColor = (id, key) => {
    const input = q(id);
    bindDirty(input, 'apariencia', () => {
      if (!input) return;
      state.adminTheme[key] = input.value;
      state.adminTheme.preset = 'custom';
      syncAdminThemeControls();
      applyAdminTheme(state.adminTheme.preset, state.adminTheme.accent, state.adminTheme.accent2, state.adminTheme.background);
    });
  };
  bindAdminThemeColor('#cfg-admin-accent', 'accent');
  bindAdminThemeColor('#cfg-admin-secondary', 'accent2');
  bindAdminThemeColor('#cfg-admin-bg', 'background');

  const onLoginInput = () => {
    setLoginError('');
    updateLoginDeps();
    updatePreview();
  };
  for (const name of Object.keys(LOCKSECOND_LOGIN_INPUTS)) {
    bindDirty(loginEl(name), 'lockscreen', onLoginInput);
  }
  updateLoginDeps();

  /* ── guardar ── */
  const saveTab = async (tab) => {
    if (!state.canEdit || state.savingTab) return;
    // primero "sin cambios" (evita mostrar errores de validación en un guardado no-op)
    // "Apariencia" se guarda siempre para no perder temas cuando el snapshot
    // visual no detecta un cambio (por ejemplo, al reaplicar un preset).
    if (!isTabDirty(tab) && tab !== 'apariencia') {
      setStatus(tab, 'Sin cambios', 'clean');
      toast(ctx, 'No hay cambios para guardar.', 'info');
      return;
    }
    const validation = validateTab(tab);
    if (validation.error) {
      toast(ctx, validation.error, 'err');
      if (validation.field && typeof validation.field.focus === 'function') validation.field.focus();
      setStatus(tab, 'Revisá los valores', 'error');
      return;
    }

    // En Pantalla de bloqueo se manda solo lo que cambió (incluido el JSON de
    // formas de inicio: el backend no debe reescribirlo si no se tocó).
    let items = validation.values; // todos strings
    if (tab === 'lockscreen') {
      const snapshot = state.snapshots.lockscreen || {};
      const filtered = {};
      for (const [key, value] of Object.entries(items)) {
        if (safeStr(value) !== safeStr(snapshot[key])) filtered[key] = value;
      }
      items = filtered;
      if (!Object.keys(items).length) {
        setStatus(tab, 'Sin cambios', 'clean');
        toast(ctx, 'No hay cambios para guardar.', 'info');
        return;
      }
    }

    state.savingTab = tab;
    setStatus(tab, 'Guardando…', 'saving');
    refreshSaveButtons();
    try {
      const response = await ctx.api.post('/config/bulk', { items });
      const saved = response && typeof response === 'object' ? response : {};
      // el backend real devuelve {clave: "str guardado"}; el demo devuelve {ok:true}.
      // Solo aplicamos las claves que efectivamente mandamos.
      const merged = { ...state.cfg };
      for (const key of Object.keys(items)) {
        if (Object.prototype.hasOwnProperty.call(saved, key)) merged[key] = safeStr(saved[key]);
        else merged[key] = safeStr(items[key]);
      }
      state.cfg = merged;
      applyCurrencyToFormatter(ctx, state.cfg.currency);
      // lo enviado queda como fuente de verdad del snapshot (el backend hace str)
      state.snapshots[tab] = { ...(state.snapshots[tab] || {}), ...items };
      if (tab === 'negocio' && typeof ctx.updateAdminConfig === 'function') {
        ctx.updateAdminConfig({
          cash_register_mode: merged.cash_register_mode,
          cash_register_name: merged.cash_register_name,
          cash_register_sector: merged.cash_register_sector,
          server_url: merged.server_url,
        });
      }
      if (tab === 'negocio' && safeStr(merged.cash_register_mode) === 'cash' && safeStr(merged.server_url).trim()) {
        try {
          await ctx.api.native('/native/server-config', {
            server_url: safeStr(merged.server_url).trim(),
            cash_register_mode: safeStr(merged.cash_register_mode),
            cash_register_name: safeStr(merged.cash_register_name),
            cash_register_sector: safeStr(merged.cash_register_sector),
          }, 'POST');
          const note = q('#cfg-cash-restart-note');
          if (note) note.textContent = 'server_config.json guardado por el host. Reiniciá el administrador para aplicar el modo caja.';
        } catch (err) {
          const note = q('#cfg-cash-restart-note');
          if (note) note.textContent = 'No se pudo escribir server_config.json. Reiniciá el administrador para aplicar el modo caja.';
        }
      }
      if (tab === 'apariencia' && typeof ctx.loadAdminPreferences === 'function') {
        void ctx.loadAdminPreferences();
      }
      setStatus(tab, 'Guardado', 'saved');
      toast(ctx, 'Configuración guardada.', 'ok');
      window.setTimeout(() => {
        if (state.alive) refreshDirty(tab);
      }, 1800);
    } catch (err) {
      console.error('[cfg] guardar config', err);
      setStatus(tab, 'Error al guardar', 'error');
      toast(ctx, describeError(err, 'No se pudo guardar la configuración.'), 'err');
    } finally {
      state.savingTab = null;
      if (state.alive) refreshSaveButtons();
    }
  };

  for (const btn of saveButtons) {
    const tab = btn.dataset.save;
    btn.addEventListener('click', () => {
      if (tab === 'ventas') saveVentas();
      else saveTab(tab);
    });
  }

  /* ── carga de configuración ── */
  const loadConfig = async () => {
    if (state.loadingConfig) return;
    state.loadingConfig = true;
    if (loadingChip) loadingChip.hidden = false;
    for (const btn of saveButtons) btn.disabled = true;
    try {
      const data = await ctx.api.get('/config/');
      const dict = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
      state.cfg = {};
      for (const [key, value] of Object.entries(dict)) state.cfg[key] = safeStr(value);
      applyCurrencyToFormatter(ctx, state.cfg.currency);

      // el select de moneda necesita un option para el valor actual (o "Sin definir")
      renderCurrencyOptions(safeStr(state.cfg.currency));

      fillTab('negocio');
      fillTab('apariencia');
      fillTab('lockscreen');
      // las pestañas que tienen campos ocultos también necesitan snapshot
      for (const tab of ['negocio', 'apariencia', 'lockscreen']) {
        captureSnapshot(tab);
        setStatus(tab, 'Sin cambios', 'clean');
      }
      loadVentasFromConfig();
      hideBanner();
    } catch (err) {
      console.error('[cfg] GET /config/', err);
      showBanner(describeError(err, 'No se pudo leer la configuración del servidor.'));
      for (const tab of ['negocio', 'apariencia', 'lockscreen']) {
        setStatus(tab, 'Sin conexión', 'error');
      }
      setVentasError(describeError(err, 'No se pudo leer el catálogo de ventas.'));
    } finally {
      state.loadingConfig = false;
      if (state.alive) {
        if (loadingChip) loadingChip.hidden = true;
        refreshSaveButtons();
      }
    }
  };

  /* ── usuarios ── */
  const usersTbody = q('#cfg-users-tbody');
  const usersTableWrap = q('#cfg-users-table-wrap');
  const usersEmpty = q('#cfg-users-empty');
  const usersError = q('#cfg-users-error');
  const usersErrorText = q('#cfg-users-error-text');
  const usersLoading = q('#cfg-users-loading');
  const usersSearch = q('#cfg-users-search');
  const usersRole = q('#cfg-users-role');
  const usersNew = q('#cfg-users-new');

  const filteredUsers = () => {
    const needle = state.search.trim().toLowerCase();
    return state.users.filter((user) => {
      const role = String(user.role || '').toUpperCase();
      // Esta pantalla es sólo para operadores. Los clientes se gestionan en
      // la pantalla Clientes, no acá.
      if (role === 'CLIENT') return false;
      if (state.roleFilter && role !== state.roleFilter) return false;
      if (!needle) return true;
      const haystack = `${safeStr(user.username)} ${safeStr(user.full_name)}`.toLowerCase();
      return haystack.includes(needle);
    });
  };

  const renderUsers = () => {
    if (!usersTbody) return;
    usersTbody.dataset.i18nSkip = '1';
    clear(usersTbody);
    const rows = filteredUsers();
    const operators = state.users.filter(
      (user) => String(user.role || '').toUpperCase() !== 'CLIENT'
    );
    const hasAny = operators.length > 0;
    if (usersTableWrap) usersTableWrap.classList.toggle('hidden', rows.length === 0);
    if (usersEmpty) usersEmpty.classList.toggle('hidden', rows.length > 0);
    if (usersEmpty && rows.length === 0) {
      const title = q('.cfg-empty__title', usersEmpty);
      const text = q('.cfg-empty__text', usersEmpty);
      if (title) title.textContent = hasAny ? 'Sin resultados' : 'No hay administradores ni cajeros';
      if (text) {
        text.textContent = hasAny
          ? 'Probá con otra búsqueda o cambiá el filtro de rol.'
          : 'Creá el primero con el botón "Nuevo admin/cajero".';
      }
    }
    if (rows.length === 0) return;

    for (const user of rows) {
      const busy = state.userBusyIds.has(String(user.id));
      const active = user.is_active !== false;
      const master = Boolean(user.is_master);
      const role = String(user.role || '').toUpperCase();

      const userCell = el('td', {}, [
        el('div', { class: 'cfg-user-cell' }, [
          user.avatar_path
            ? el('img', {
                class: 'cfg-user-avatar-thumb',
                src: `/api/users/${user.id}/avatar${ctx.api.token ? `?t=${encodeURIComponent(ctx.api.token)}` : ''}`,
                alt: '',
              })
            : el('span', {
                class: 'cfg-user-avatar-thumb cfg-user-avatar-thumb--empty',
                text: (safeStr(user.username) || '?').slice(0, 1).toUpperCase(),
              }),
          el('div', { class: 'cfg-user-cell__text' }, [
            el('span', { class: 'cfg-user-name', text: safeStr(user.username) || '—' }),
            el('span', { class: 'cfg-user-sub', text: `#${safeStr(user.id)}` }),
          ]),
        ]),
      ]);

      const contact = [safeStr(user.email), safeStr(user.phone)].filter(Boolean).join(' · ');
      const nameCell = el('td', {}, [
        el('div', { class: 'cfg-user-cell' }, [
          el('div', { class: 'cfg-user-cell__text' }, [
            el('span', { class: 'cfg-user-fullname', text: safeStr(user.full_name) || '—' }),
            contact ? el('span', { class: 'cfg-user-sub', text: contact }) : null,
          ]),
        ]),
      ]);

      const roleBadges = el('div', { class: 'cfg-badges' }, [
        el('span', {
          class: `badge ${ROLE_BADGE[role] || ''}`.trim(),
          text: ROLE_LABEL[role] || role || '—',
        }),
      ]);
      const roleCell = el('td', {}, [roleBadges]);

      const statusBadges = el('div', { class: 'cfg-badges' }, [
        el('span', { class: `badge ${active ? 'badge--ok' : 'badge--err'}`, text: active ? 'Activo' : 'Inactivo' }),
      ]);
      if (master) statusBadges.appendChild(el('span', { class: 'badge badge--info', text: 'Maestro' }));
      const statusCell = el('td', {}, [statusBadges]);

      const permCount = Array.isArray(user.permissions) ? user.permissions.length : null;
      const actions = el('div', { class: 'cfg-row-actions' });
      const editBtn = el('button', { class: 'btn', type: 'button', text: 'Editar', disabled: !state.canEdit || busy });
      editBtn.addEventListener('click', () => openUserDialog(user));
      const permBtn = el('button', {
        class: 'btn',
        type: 'button',
        text: permCount === null ? 'Permisos' : `Permisos (${permCount})`,
        disabled: !state.canEdit || busy,
      });
      permBtn.addEventListener('click', () => openPermissionsDialog(user));
      actions.append(editBtn, permBtn);

      if (active && !master) {
        const deactivate = el('button', {
          class: 'btn btn--danger', type: 'button', text: 'Desactivar', disabled: !state.canEdit || busy,
        });
        deactivate.addEventListener('click', () => toggleUserActive(user, false));
        actions.append(deactivate);
      } else if (!active) {
        const activate = el('button', { class: 'btn', type: 'button', text: 'Activar', disabled: !state.canEdit || busy });
        activate.addEventListener('click', () => toggleUserActive(user, true));
        actions.append(activate);
        if (ctx.auth.isMaster) {
          const remove = el('button', {
            class: 'btn btn--danger', type: 'button', text: 'Eliminar', disabled: !state.canEdit || busy,
          });
          remove.addEventListener('click', () => purgeUser(user));
          actions.append(remove);
        }
      }
      const actionsCell = el('td', { class: 'cfg-actions-col' }, [actions]);

      usersTbody.appendChild(el('tr', {}, [userCell, nameCell, roleCell, statusCell, actionsCell]));
    }
  };

  const setUserBusy = (id, busy) => {
    if (busy) state.userBusyIds.add(String(id));
    else state.userBusyIds.delete(String(id));
    renderUsers();
  };

  const buildPermissionsGrid = (initial = [], disabled = false) => {
    const boxes = [];
    const countLabel = el('span', { class: 'cfg-perm-count', text: `0 de ${PERMISSION_SECTIONS.length}` });
    const grid = el('div', { class: 'cfg-perm-grid' });
    for (const section of PERMISSION_SECTIONS) {
      const checkbox = el('input', {
        type: 'checkbox',
        value: section.section,
        disabled: Boolean(disabled),
      });
      const label = el('label', { class: 'cfg-perm' }, [
        checkbox,
        el('div', { class: 'cfg-perm__text' }, [
          el('span', { class: 'cfg-perm__label', text: section.label }),
          el('span', { class: 'cfg-perm__desc', text: section.desc }),
        ]),
      ]);
      checkbox.addEventListener('change', () => {
        countLabel.textContent = `${boxes.filter((box) => box.checked).length} de ${PERMISSION_SECTIONS.length}`;
      });
      boxes.push(checkbox);
      grid.appendChild(label);
    }
    const apply = (list) => {
      const granted = new Set((Array.isArray(list) ? list : []).map(String));
      for (const box of boxes) box.checked = granted.has(box.value);
      countLabel.textContent = `${boxes.filter((box) => box.checked).length} de ${PERMISSION_SECTIONS.length}`;
    };
    apply(initial);
    return {
      grid,
      countLabel,
      apply,
      selected: () => boxes.filter((box) => box.checked).map((box) => box.value),
    };
  };

  const uploadUserAvatar = async (userId, file) => {
    const data = new FormData();
    data.append('file', file);
    const response = await fetch(`/api/users/${userId}/avatar`, {
      method: 'POST',
      headers: { 'X-Host-Token': ctx.api.token },
      body: data,
    });
    if (!response.ok) {
      let detail = `No se pudo subir la foto (${response.status})`;
      try {
        const payload = await response.json();
        if (payload && payload.detail) detail = String(payload.detail);
      } catch { /* respuesta sin JSON */ }
      throw new Error(detail);
    }
    return response.json().catch(() => ({}));
  };

  const showUsersError = (message) => {
    if (usersTableWrap) usersTableWrap.classList.add('hidden');
    if (usersEmpty) usersEmpty.classList.add('hidden');
    if (usersLoading) usersLoading.hidden = true;
    if (usersError) usersError.classList.remove('hidden');
    if (usersErrorText) usersErrorText.textContent = String(message || '—');
  };

  const loadUsers = async () => {
    if (state.loadingUsers) return;
    state.loadingUsers = true;
    if (usersError) usersError.classList.add('hidden');
    if (usersEmpty) usersEmpty.classList.add('hidden');
    if (usersLoading) usersLoading.hidden = false;
    if (usersTableWrap) usersTableWrap.classList.add('hidden');
    try {
      const data = await ctx.api.get('/users/');
      let list = [];
      if (Array.isArray(data)) list = data;
      else if (data && Array.isArray(data.users)) list = data.users;
      state.users = list.filter((item) => item && typeof item === 'object');
      state.usersLoaded = true;
      state.usersError = '';
      if (usersLoading) usersLoading.hidden = true;
      renderUsers();
    } catch (err) {
      console.error('[cfg] GET /users/', err);
      state.usersLoaded = false;
      showUsersError(describeError(err, 'No se pudo leer la lista de usuarios.'));
    } finally {
      state.loadingUsers = false;
      if (state.alive && state.usersLoaded && usersLoading) usersLoading.hidden = true;
    }
  };

  const toggleUserActive = async (user, activate) => {
    if (!state.canEdit || state.userBusyIds.has(String(user.id))) return;
    if (!activate) {
      const confirmed = await confirmAction(ctx, {
        title: 'Desactivar usuario',
        text: `El usuario "${safeStr(user.username)}" no va a poder iniciar sesión hasta que lo reactives. ¿Continuar?`,
        ok: 'Desactivar',
        cancel: 'Cancelar',
      });
      if (!confirmed) return;
    }
    setUserBusy(user.id, true);
    try {
      if (activate) await ctx.api.post(`/users/${user.id}/activate`);
      else await ctx.api.del(`/users/${user.id}`);
      toast(ctx, activate ? 'Usuario activado.' : 'Usuario desactivado.', 'ok');
      await loadUsers();
    } catch (err) {
      console.error('[cfg] cambiar estado usuario', err);
      toast(ctx, describeError(err, 'No se pudo cambiar el estado del usuario.'), 'err');
    } finally {
      setUserBusy(user.id, false);
    }
  };

  const purgeUser = async (user) => {
    if (!ctx.auth.isMaster || state.userBusyIds.has(String(user.id))) return;
    const confirmed = await confirmAction(ctx, {
      title: 'Eliminar definitivamente',
      text: `Se va a eliminar para siempre la cuenta "${safeStr(user.username)}". Esta acción no se puede deshacer. ¿Continuar?`,
      ok: 'Eliminar definitivamente',
      cancel: 'Cancelar',
    });
    if (!confirmed) return;
    setUserBusy(user.id, true);
    try {
      await ctx.api.del(`/users/${user.id}/purge?actor_id=${ctx.auth.user.id}`);
      toast(ctx, 'Admin/cajero eliminado.', 'ok');
      await loadUsers();
    } catch (err) {
      console.error('[cfg] eliminar usuario', err);
      toast(ctx, describeError(err, 'No se pudo eliminar el admin/cajero.'), 'err');
    } finally {
      setUserBusy(user.id, false);
    }
  };

  const openUserDialog = (user = null) => {
    const editing = Boolean(user && user.id !== undefined);
    const master = Boolean(editing && user.is_master);
    const usernameInput = el('input', {
      id: 'cfg-user-username',
      class: 'input',
      type: 'text',
      autocomplete: 'off',
      maxlength: 32,
      placeholder: 'usuario.apellido',
      value: editing ? safeStr(user.username) : '',
      disabled: editing,
    });
    const nameInput = el('input', {
      id: 'cfg-user-fullname',
      class: 'input',
      type: 'text',
      autocomplete: 'off',
      maxlength: 80,
      placeholder: 'Nombre y apellido',
      value: editing ? safeStr(user.full_name) : '',
    });
    const emailInput = el('input', {
      id: 'cfg-user-email',
      class: 'input',
      type: 'email',
      autocomplete: 'off',
      maxlength: 120,
      placeholder: 'correo@ejemplo.com',
      value: editing ? safeStr(user.email) : '',
    });
    const phoneInput = el('input', {
      id: 'cfg-user-phone',
      class: 'input',
      type: 'tel',
      autocomplete: 'off',
      maxlength: 40,
      placeholder: '555-123-4567',
      value: editing ? safeStr(user.phone) : '',
    });
    const passwordInput = el('input', {
      id: 'cfg-user-password',
      class: 'input',
      type: 'password',
      autocomplete: 'new-password',
      maxlength: 64,
      placeholder: editing ? 'Dejar vacío para conservar la actual' : 'Contraseña inicial',
    });
    const roleSelect = el('select', {
      id: 'cfg-user-role',
      class: 'input cfg-select',
      disabled: master,
    }, ROLE_OPTIONS.map((option) => el('option', { value: option.value, text: option.label })));
    const currentRole = editing ? String(user.role || '').toUpperCase() : '';
    roleSelect.value = ['ADMIN', 'CASHIER'].includes(currentRole) ? currentRole : 'CASHIER';

    const errorLine = el('div', { class: 'cfg-inline-error', attrs: { role: 'alert' } });
    const permissionEditor = buildPermissionsGrid(
      editing
        ? (Array.isArray(user.permissions) && user.permissions.length
            ? user.permissions
            : defaultSectionsForRole(user.role))
        : defaultSectionsForRole(roleSelect.value),
      master || !state.canEdit,
    );
    roleSelect.addEventListener('change', () => {
      if (!editing && !master) permissionEditor.apply(defaultSectionsForRole(roleSelect.value));
    });

    const avatarInput = el('input', {
      id: 'cfg-user-avatar-file',
      type: 'file',
      accept: 'image/png,image/jpeg,image/webp,image/gif',
      hidden: true,
    });
    const avatarPreview = el('div', { class: 'cfg-user-avatar-preview' });
    const avatarStatus = el('p', { class: 'cfg-help' });
    let avatarFile = null;
    let avatarRemoved = false;
    let previewUrl = '';
    const renderAvatar = () => {
      if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = ''; }
      clear(avatarPreview);
      if (avatarFile) {
        previewUrl = URL.createObjectURL(avatarFile);
        avatarPreview.appendChild(el('img', { src: previewUrl, alt: 'Foto seleccionada' }));
      } else if (editing && !avatarRemoved && user.avatar_path) {
        const token = ctx.api.token || '';
        const src = `/api/users/${user.id}/avatar${token ? `?t=${encodeURIComponent(token)}` : ''}`;
        const image = el('img', { src, alt: 'Foto de perfil' });
        image.addEventListener('error', () => {
          clear(avatarPreview);
          avatarPreview.appendChild(el('span', { class: 'cfg-user-avatar-empty', text: 'Sin foto' }));
        });
        avatarPreview.appendChild(image);
      } else {
        avatarPreview.appendChild(el('span', { class: 'cfg-user-avatar-empty', text: 'Sin foto' }));
      }
      avatarStatus.textContent = avatarFile
        ? 'Foto nueva lista para guardar.'
        : (avatarRemoved ? 'Se quitará la foto al guardar.' : 'PNG, JPG, WEBP o GIF. Máximo 5 MB.');
    };
    const chooseAvatar = el('button', { class: 'btn btn--sm', type: 'button', text: 'Elegir foto' });
    chooseAvatar.addEventListener('click', () => avatarInput.click());
    const removeAvatar = el('button', { class: 'btn btn--sm btn--ghost', type: 'button', text: 'Quitar foto' });
    removeAvatar.addEventListener('click', () => {
      avatarFile = null;
      avatarRemoved = true;
      avatarInput.value = '';
      renderAvatar();
    });
    avatarInput.addEventListener('change', () => {
      const file = avatarInput.files && avatarInput.files[0];
      if (!file) return;
      if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
        errorLine.textContent = 'Formato no válido. Usá PNG, JPG, WEBP o GIF.';
        avatarInput.value = '';
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        errorLine.textContent = 'La foto supera los 5 MB.';
        avatarInput.value = '';
        return;
      }
      avatarFile = file;
      avatarRemoved = false;
      errorLine.textContent = '';
      renderAvatar();
    });
    renderAvatar();

    const avatarField = el('div', { class: 'field' }, [
      el('label', { text: 'Foto de perfil' }),
      el('div', { class: 'cfg-user-avatar-row' }, [
        avatarPreview,
        el('div', { class: 'cfg-user-avatar-actions' }, [chooseAvatar, removeAvatar, avatarInput]),
      ]),
      avatarStatus,
    ]);

    const form = el('div', { class: 'cfg-form' }, [
      el('div', { class: 'field' }, [
        el('label', { attrs: { for: 'cfg-user-username' }, text: 'Usuario' }),
        usernameInput,
      ]),
      el('div', { class: 'field' }, [
        el('label', { attrs: { for: 'cfg-user-fullname' }, text: 'Nombre completo' }),
        nameInput,
      ]),
      el('div', { class: 'cfg-form__row' }, [
        el('div', { class: 'field' }, [
          el('label', { attrs: { for: 'cfg-user-email' }, text: 'Correo electrónico' }),
          emailInput,
        ]),
        el('div', { class: 'field' }, [
          el('label', { attrs: { for: 'cfg-user-phone' }, text: 'Teléfono / celular' }),
          phoneInput,
        ]),
      ]),
      el('div', { class: 'cfg-form__row' }, [
        el('div', { class: 'field' }, [
          el('label', { attrs: { for: 'cfg-user-password' }, text: editing ? 'Nueva contraseña (opcional)' : 'Contraseña' }),
          passwordInput,
        ]),
        el('div', { class: 'field' }, [
          el('label', { attrs: { for: 'cfg-user-role' }, text: 'Rol' }),
          roleSelect,
        ]),
      ]),
      avatarField,
      el('div', { class: 'cfg-user-perms' }, [
        el('div', { class: 'cfg-perm-head' }, [
          el('span', { class: 'muted', text: 'Permisos que puede usar este administrador/cajero' }),
          permissionEditor.countLabel,
        ]),
        permissionEditor.grid,
      ]),
      el('p', {
        class: 'cfg-form__hint',
        text: editing
          ? 'El nombre de usuario no se puede cambiar. La contraseña solo se reemplaza si escribís una nueva.'
          : 'La contraseña debe tener al menos 4 caracteres. Al crear ya podés marcar o desmarcar sus permisos.',
      }),
      errorLine,
    ]);

    const dialog = openDialog({
      title: editing ? `Editar admin/cajero · ${safeStr(user.username)}` : 'Nuevo admin/cajero',
      subtitle: editing ? 'Actualizá los datos del operador.' : 'Creá una cuenta de administrador o cajero. Los clientes se crean en la pantalla Clientes.',
      width: 780,
      build: (body) => {
        body.appendChild(form);
      },
      actions: [
        { label: 'Cancelar', onClick: (close) => { close(false); } },
        {
          label: editing ? 'Guardar cambios' : 'Crear admin/cajero',
          kind: 'primary',
          onClick: async () => {
            errorLine.textContent = '';
            const username = usernameInput.value.trim();
            const fullName = nameInput.value.trim();
            const email = emailInput.value.trim();
            const phone = phoneInput.value.trim();
            const password = passwordInput.value;
            const role = String(roleSelect.value || 'CASHIER').toUpperCase();
            const selected = master
              ? PERMISSION_SECTIONS.map((section) => section.section)
              : permissionEditor.selected();

            if (!editing) {
              if (!/^[A-Za-z0-9._-]{3,32}$/.test(username)) {
                errorLine.textContent = 'Usuario inválido: usá entre 3 y 32 caracteres (letras, números, punto, guión o guión bajo).';
                usernameInput.focus();
                return false;
              }
              if (password.trim().length < 4) {
                errorLine.textContent = 'La contraseña debe tener al menos 4 caracteres.';
                passwordInput.focus();
                return false;
              }
            } else if (password.trim() !== '' && password.trim().length < 4) {
              errorLine.textContent = 'La nueva contraseña debe tener al menos 4 caracteres.';
              passwordInput.focus();
              return false;
            }
            if (master && role !== String(user.role || '').toUpperCase()) {
              errorLine.textContent = 'No se puede cambiar el rol de la cuenta maestra.';
              return false;
            }

            try {
              if (editing) {
                const payload = { full_name: fullName, email, phone, role: master ? String(user.role || 'ADMIN') : role, permissions: selected };
                if (password.trim() !== '') payload.password = password;
                await ctx.api.put(`/users/${user.id}`, payload);
                if (avatarRemoved) await ctx.api.del(`/users/${user.id}/avatar`);
                if (avatarFile) await uploadUserAvatar(user.id, avatarFile);
                toast(ctx, 'Admin/cajero actualizado.', 'ok');
              } else {
                const created = await ctx.api.post('/users/', {
                  username,
                  password,
                  full_name: fullName,
                  email,
                  phone,
                  role,
                  permissions: selected,
                });
                if (avatarFile) await uploadUserAvatar(created.id, avatarFile);
                toast(ctx, 'Admin/cajero creado.', 'ok');
              }
              await loadUsers();
              return true;
            } catch (err) {
              console.error('[cfg] guardar usuario', err);
              errorLine.textContent = describeError(err, 'No se pudo guardar el admin/cajero.');
              toast(ctx, errorLine.textContent, 'err');
              return false;
            }
          },
        },
      ],
    });
    dialog.setOnClose(() => { /* nada pendiente */ });
  };
  const openPermissionsDialog = (user) => {
    const master = Boolean(user.is_master);
    const boxes = [];
    const countLabel = el('span', { class: 'cfg-perm-count', text: `0 de ${PERMISSION_SECTIONS.length}` });
    const errorLine = el('div', { class: 'cfg-inline-error', attrs: { role: 'alert' } });
    const grid = el('div', { class: 'cfg-perm-grid' });

    for (const section of PERMISSION_SECTIONS) {
      const checkbox = el('input', {
        type: 'checkbox',
        value: section.section,
        disabled: master || !state.canEdit,
      });
      const label = el('label', { class: 'cfg-perm' }, [
        checkbox,
        el('div', { class: 'cfg-perm__text' }, [
          el('span', { class: 'cfg-perm__label', text: section.label }),
          el('span', { class: 'cfg-perm__desc', text: section.desc }),
        ]),
      ]);
      checkbox.addEventListener('change', () => {
        const total = boxes.filter((box) => box.checked).length;
        countLabel.textContent = `${total} de ${PERMISSION_SECTIONS.length}`;
      });
      boxes.push(checkbox);
      grid.appendChild(label);
    }

    const applyPermissions = (list) => {
      const granted = new Set(Array.isArray(list) ? list.map(String) : []);
      for (const box of boxes) box.checked = granted.has(box.value);
      countLabel.textContent = `${boxes.filter((box) => box.checked).length} de ${PERMISSION_SECTIONS.length}`;
    };
    // precarga desde la fila (GET /users/ real ya trae permissions)
    applyPermissions(Array.isArray(user.permissions) ? user.permissions : []);

    const body = el('div', { class: 'cfg-form' }, [
      master
        ? el('div', {
          class: 'cfg-perm-notice',
          text: 'La cuenta maestra tiene todos los permisos y no se pueden limitar. Los checkboxes están bloqueados.',
        })
        : el('div', { class: 'cfg-perm-head' }, [
          el('span', { class: 'muted', text: 'Marcá las secciones a las que puede acceder este usuario.' }),
          countLabel,
        ]),
      grid,
      errorLine,
    ]);

    openDialog({
      title: `Permisos · ${safeStr(user.username)}`,
      subtitle: 'Los permisos se aplican al guardar y reemplazan la configuración anterior.',
      width: 720,
      build: (bodyEl, close) => {
        bodyEl.appendChild(body);
        if (!master) {
          // refresco desde el endpoint específico (real: {permissions}; demo: array)
          (async () => {
            try {
              const data = await ctx.api.get(`/users/${user.id}/permissions`);
              const list = Array.isArray(data) ? data
                : (data && Array.isArray(data.permissions) ? data.permissions : []);
              if (state.alive) applyPermissions(list);
            } catch (err) {
              console.warn('[cfg] GET permisos', err);
              errorLine.textContent = 'No se pudieron refrescar los permisos actuales; revisá las casillas antes de guardar.';
            }
            if (close) { /* no-op: el diálogo sigue abierto */ }
          })();
        }
      },
      actions: master
        ? [{ label: 'Cerrar', onClick: (close) => { close(true); } }]
        : [
          { label: 'Cancelar', onClick: (close) => { close(false); } },
          {
            label: 'Guardar permisos',
            kind: 'primary',
            onClick: async () => {
              errorLine.textContent = '';
              const selected = boxes.filter((box) => box.checked).map((box) => box.value);
              try {
                await ctx.api.put(`/users/${user.id}/permissions`, selected);
                const index = state.users.findIndex((item) => String(item.id) === String(user.id));
                if (index >= 0) state.users[index] = { ...state.users[index], permissions: selected };
                renderUsers();
                toast(ctx, 'Permisos actualizados.', 'ok');
                return true;
              } catch (err) {
                console.error('[cfg] PUT permisos', err);
                errorLine.textContent = describeError(err, 'No se pudieron guardar los permisos.');
                toast(ctx, errorLine.textContent, 'err');
                return false;
              }
            },
          },
        ],
    });
  };

  usersSearch && usersSearch.addEventListener('input', () => {
    state.search = usersSearch.value || '';
    renderUsers();
  });
  usersRole && usersRole.addEventListener('change', () => {
    state.roleFilter = usersRole.value || '';
    renderUsers();
  });
  usersNew && usersNew.addEventListener('click', () => openUserDialog(null));
  q('#cfg-users-refresh') && q('#cfg-users-refresh').addEventListener('click', () => loadUsers());
  q('#cfg-users-retry') && q('#cfg-users-retry').addEventListener('click', () => loadUsers());

  /* ── comportamiento del administrador (se guarda en el host) ─────────── */
  const behaviorClose = q('#cfg-behavior-close');
  const behaviorLogout = q('#cfg-behavior-logout');
  const behaviorMinimize = q('#cfg-behavior-minimize');
  const behaviorSave = q('#cfg-behavior-save');
  const behaviorStatus = q('#cfg-behavior-status');

  const applyAdminBehavior = (behavior) => {
    const data = behavior && typeof behavior === 'object' ? behavior : {};
    if (behaviorClose) behaviorClose.value = safeStr(data.close_action || 'cash_close');
    if (behaviorLogout) behaviorLogout.value = safeStr(data.logout_action || 'cash_close');
    if (behaviorMinimize) behaviorMinimize.value = safeStr(data.minimize_action || 'tray');
  };

  const loadAdminBehavior = async () => {
    try {
      const data = await ctx.api.native('/native/admin-behavior', undefined, 'GET');
      const behavior = data && data.behavior ? data.behavior : data;
      applyAdminBehavior(behavior);
      if (ctx.config && typeof ctx.config === 'object') ctx.config.admin_behavior = behavior;
      if (behaviorStatus) behaviorStatus.textContent = '';
    } catch (err) {
      console.warn('[cfg] comportamiento del administrador', err);
      if (behaviorStatus) behaviorStatus.textContent = 'No se pudo leer el comportamiento.';
    }
  };

  if (behaviorSave) {
    behaviorSave.addEventListener('click', async () => {
      const payload = {
        close_action: behaviorClose ? behaviorClose.value : 'cash_close',
        logout_action: behaviorLogout ? behaviorLogout.value : 'cash_close',
        minimize_action: behaviorMinimize ? behaviorMinimize.value : 'tray',
      };
      behaviorSave.disabled = true;
      if (behaviorStatus) behaviorStatus.textContent = 'Guardando…';
      try {
        const data = await ctx.api.native('/native/admin-behavior', payload, 'POST');
        const behavior = data && data.behavior ? data.behavior : payload;
        if (ctx.config && typeof ctx.config === 'object') ctx.config.admin_behavior = behavior;
        applyAdminBehavior(behavior);
        if (behaviorStatus) behaviorStatus.textContent = 'Guardado. Se aplica al próximo cierre.';
        toast(ctx, 'Comportamiento del administrador guardado.', 'ok');
      } catch (err) {
        console.error('[cfg] guardar comportamiento', err);
        if (behaviorStatus) behaviorStatus.textContent = 'No se pudo guardar.';
        toast(ctx, describeError(err, 'No se pudo guardar el comportamiento.'), 'err');
      } finally {
        behaviorSave.disabled = false;
      }
    });
  }

  /* ══════════════════════════════ VENTAS ══════════════════════════════════
     Catálogo (sales_products_json), categorías, kiosko y tickets. Todo se
     edita en memoria y se persiste junto con "Guardar cambios" (un solo
     POST /config/bulk con las claves que cambiaron, siempre como string).   */

  const ventasRefs = {
    tbody: q('#cfg-ventas-tbody'),
    tableWrap: q('#cfg-ventas-table-wrap'),
    empty: q('#cfg-ventas-empty'),
    loading: q('#cfg-ventas-loading'),
    summary: q('#cfg-ventas-summary'),
    selection: q('#cfg-ventas-selection'),
    search: q('#cfg-ventas-search'),
    filter: q('#cfg-ventas-filter-category'),
    del: q('#cfg-ventas-delete'),
    csvInput: q('#cfg-ventas-csv-input'),
  };

  function nextProductId() {
    let max = 0;
    for (const product of state.ventas.products) {
      const numeric = Number(product.id);
      if (Number.isFinite(numeric) && numeric > max) max = Math.floor(numeric);
    }
    return max + 1;
  }

  function currentProductsRaw() {
    return state.ventas.products.map((product) => productToRaw(product));
  }

  function serializeCategories() {
    const names = state.ventas.categories;
    if (state.ventas.categoriesShape === 'objects') {
      return names.map((name) => ({ ...(state.ventas.categoryMeta[name] || {}), name }));
    }
    return names.slice();
  }

  function ventasSerialize() {
    return {
      products: JSON.stringify(currentProductsRaw()),
      categories: JSON.stringify(serializeCategories()),
      kiosk: JSON.stringify(state.ventas.kiosk),
      ticket: JSON.stringify(state.ventas.ticket),
    };
  }

  function refreshVentasDirty() {
    const current = ventasSerialize();
    let dirty = false;
    for (const key of Object.keys(SALES_KEYS)) {
      if (current[key] !== state.ventas.snapshots[key]) dirty = true;
    }
    state.ventas.dirty = dirty;
    if (!state.savingTab) {
      setStatus('ventas', dirty ? 'Cambios sin guardar' : 'Sin cambios', dirty ? 'dirty' : 'clean');
    }
    refreshSaveButtons();
  }

  function allVentasCategories() {
    const names = new Set();
    for (const name of state.ventas.categories) if (name) names.add(String(name));
    for (const product of state.ventas.products) {
      if (product.category) names.add(String(product.category));
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'es'));
  }

  function renderCategoriasVentas() {
    const select = ventasRefs.filter;
    if (!select) return;
    const current = state.ventas.filterCategory;
    clear(select);
    select.appendChild(el('option', { value: '', text: 'Todas las categorías' }));
    for (const name of allVentasCategories()) {
      select.appendChild(el('option', { value: name, text: name }));
    }
    const valid = allVentasCategories();
    select.value = valid.includes(current) ? current : '';
    state.ventas.filterCategory = select.value;
  }

  function filteredVentasProducts() {
    const needle = state.ventas.search.trim().toLowerCase();
    return state.ventas.products.filter((product) => {
      if (state.ventas.filterCategory && product.category !== state.ventas.filterCategory) return false;
      if (!needle) return true;
      const haystack = `${product.description} ${product.barcode} ${product.category}`.toLowerCase();
      return haystack.includes(needle);
    });
  }

  function setVentasError(message) {
    state.ventas.loaded = true;
    state.ventas.loadError = safeStr(message) || 'Revisá la conexión con el servidor.';
    state.ventas.dirty = false;
    if (ventasRefs.loading) ventasRefs.loading.classList.add('hidden');
    if (ventasRefs.tableWrap) ventasRefs.tableWrap.classList.add('hidden');
    if (ventasRefs.empty) {
      ventasRefs.empty.classList.remove('hidden');
      const title = q('.cfg-empty__title', ventasRefs.empty);
      const text = q('.cfg-empty__text', ventasRefs.empty);
      if (title) title.textContent = 'No se pudo cargar el catálogo';
      if (text) text.textContent = state.ventas.loadError;
    }
    setStatus('ventas', 'Sin conexión', 'error');
    refreshSaveButtons();
  }

  function loadVentasFromConfig() {
    const cfg = state.cfg || {};

    // ── productos ──
    const rawProducts = jsonList(cfg[SALES_KEYS.products]);
    const products = [];
    const usedIds = new Set();
    let maxId = 0;
    for (const item of rawProducts) {
      const product = normalizeProduct(item);
      let id = product.id;
      const idText = safeStr(id);
      if (!idText || usedIds.has(idText)) id = maxId + 1;
      const numeric = Number(id);
      if (Number.isFinite(numeric) && numeric > maxId) maxId = Math.floor(numeric);
      usedIds.add(safeStr(id));
      product.id = id;
      products.push(product);
    }
    state.ventas.products = products;

    // ── categorías (lista de strings o de objetos {name,...}) ──
    const categoryInfo = parseCategoriesRaw(cfg[SALES_KEYS.categories]);
    state.ventas.categoriesShape = categoryInfo.shape;
    state.ventas.categoryMeta = categoryInfo.meta;
    state.ventas.categories = categoryInfo.names.length ? categoryInfo.names : ['General'];

    // ── kiosko ──
    const kioskRaw = jsonDict(cfg[SALES_KEYS.kiosk]);
    state.ventas.kiosk = {
      ...DEFAULT_KIOSK,
      ...kioskRaw,
      enabled: salesBool(kioskRaw.enabled, true),
      layout: normalizeKioskLayout(kioskRaw.layout),
      columns: clampInteger(kioskRaw.columns, 2, 6, 4),
      card_size: normalizeCardSize(kioskRaw.card_size),
      show_images: salesBool(kioskRaw.show_images, true),
    };

    // ── tickets (acepta la forma nueva y la del admin Qt) ──
    const ticketRaw = jsonDict(cfg[SALES_KEYS.ticket]);
    const width = normalizeTicketWidth(ticketRaw.width_mm, ticketRaw.paper_width_mm);
    const printer = safeStr(ticketRaw.printer || ticketRaw.printer_name || '');
    state.ventas.ticket = {
      ...DEFAULT_TICKET,
      ...ticketRaw,
      enabled: salesBool(ticketRaw.enabled, true),
      printer,
      printer_name: printer,
      copies: clampInteger(ticketRaw.copies, 1, 3, 1),
      width_mm: width,
      paper_width_mm: width,
      show_logo: salesBool(ticketRaw.show_logo, Boolean(ticketRaw.logo_path)),
      footer: safeStr(ticketRaw.footer || DEFAULT_TICKET.footer),
    };

    state.ventas.snapshots = { ...ventasSerialize() };
    state.ventas.dirty = false;
    state.ventas.loaded = true;
    state.ventas.loadError = '';
    state.ventas.selectedId = null;
    if (ventasRefs.loading) ventasRefs.loading.classList.add('hidden');
    renderCategoriasVentas();
    renderVentasTable();
    refreshVentasDirty();
  }

  function formatQty(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return '0';
    return Number.isInteger(numeric) ? String(numeric) : numeric.toFixed(2);
  }

  function ventasRowButton(label, kind, onClick) {
    const button = el('button', {
      class: `btn btn--sm ${kind || ''}`.trim(),
      type: 'button',
      text: label,
    });
    button.addEventListener('click', (ev) => {
      ev.stopPropagation();
      onClick();
    });
    return button;
  }

  function renderVentasTable() {
    if (!ventasRefs.tbody) return;
    if (!state.ventas.loaded) {
      if (ventasRefs.loading) ventasRefs.loading.classList.remove('hidden');
      return;
    }
    if (ventasRefs.loading) ventasRefs.loading.classList.add('hidden');

    clear(ventasRefs.tbody);
    const all = state.ventas.products;
    const filtered = filteredVentasProducts();
    const MAX_ROWS = 200;
    const visible = filtered.slice(0, MAX_ROWS);
    const hasProducts = all.length > 0;
    const showTable = visible.length > 0;

    if (ventasRefs.tableWrap) ventasRefs.tableWrap.classList.toggle('hidden', !showTable);
    if (ventasRefs.empty) {
      ventasRefs.empty.classList.toggle('hidden', showTable);
      if (!showTable) {
        const title = q('.cfg-empty__title', ventasRefs.empty);
        const text = q('.cfg-empty__text', ventasRefs.empty);
        if (state.ventas.loadError && !hasProducts) {
          if (title) title.textContent = 'No se pudo cargar el catálogo';
          if (text) text.textContent = state.ventas.loadError;
        } else {
          if (title) title.textContent = hasProducts ? 'Sin resultados' : 'No hay productos en el catálogo';
          if (text) {
            text.textContent = hasProducts
              ? 'Probá con otra búsqueda o cambiá el filtro de categoría.'
              : 'Creá el primero con Nuevo o cargá ejemplos con Importar demo.';
          }
        }
      }
    }
    if (ventasRefs.summary) {
      const categoryCount = new Set(all.map((product) => product.category).filter(Boolean)).size;
      let summary = `${filtered.length} de ${all.length} productos · ${categoryCount} categorías`;
      if (filtered.length > MAX_ROWS) summary += ` · mostrando ${MAX_ROWS}`;
      ventasRefs.summary.textContent = summary;
    }

    const selected = state.ventas.selectedId === null
      ? null
      : all.find((product) => String(product.id) === String(state.ventas.selectedId)) || null;
    if (ventasRefs.selection) {
      ventasRefs.selection.textContent = selected ? `Seleccionado: ${selected.description}` : 'Ninguno seleccionado';
    }
    if (ventasRefs.del) ventasRefs.del.disabled = !state.canEdit || !selected;
    if (!showTable) return;

    for (const product of visible) {
      const tr = el('tr', { class: String(product.id) === String(state.ventas.selectedId) ? 'is-selected' : '' });
      tr.addEventListener('click', () => {
        state.ventas.selectedId = String(state.ventas.selectedId) === String(product.id) ? null : product.id;
        renderVentasTable();
      });

      // descripción + meta
      const meta = el('div', { class: 'cfg-prod-meta' }, [
        el('span', { class: 'cfg-icon-chip', text: product.icon_key || 'general' }),
        el('span', { text: product.sale_mode }),
      ]);
      if (product.wait_minutes > 0) {
        meta.appendChild(el('span', { class: 'badge badge--info', text: `${product.wait_minutes} min` }));
      }
      const descChildren = [];
      if (product.image_path) {
        const thumb = el('img', {
          class: 'cfg-prod-thumb',
          attrs: { alt: '', loading: 'lazy' },
        });
        thumb.src = productImageUrl(product.image_path);
        thumb.addEventListener('error', () => thumb.classList.add('hidden'));
        descChildren.push(thumb);
      }
      descChildren.push(el('div', { class: 'cfg-prod-cell' }, [
        el('span', { class: 'cfg-prod-name', text: product.description || '(sin descripción)' }),
        meta,
      ]));
      const descCell = el('td', {}, [
        el('div', { class: 'cfg-prod-cellwrap' }, descChildren),
      ]);

      const codeCell = el('td', {}, [
        el('span', { class: product.barcode ? 'cfg-code' : 'cfg-price muted', text: product.barcode || '—' }),
      ]);

      const categoryCell = el('td', {}, [
        el('span', { class: 'badge', text: product.category || 'General' }),
      ]);

      const saleCell = el('td', { class: 'cfg-num-col' }, [
        el('span', { class: 'cfg-price', text: fmtMoney(ctx, product.sale_price) }),
      ]);

      const wholesaleCell = el('td', { class: 'cfg-num-col' }, [
        el('span', {
          class: product.wholesale_price > 0 ? 'cfg-price' : 'cfg-price muted',
          text: product.wholesale_price > 0 ? fmtMoney(ctx, product.wholesale_price) : '—',
        }),
      ]);

      const stockChildren = product.inventory_enabled
        ? [el('span', { class: 'cfg-price', text: formatQty(product.stock) })]
        : [el('span', { class: 'muted', text: '—' })];
      if (product.inventory_enabled && Number(product.stock) <= Number(product.minimum)) {
        stockChildren.push(el('span', { class: 'badge badge--warn', text: 'Bajo' }));
      }
      const stockCell = el('td', { class: 'cfg-num-col' }, [
        el('span', { class: 'cfg-stock' }, stockChildren),
      ]);

      const pointsCell = el('td', { class: 'cfg-num-col' }, [
        el('span', {
          class: product.allow_points ? 'cfg-points' : 'cfg-points muted',
          text: product.allow_points ? `${product.points_cost} pts` : '—',
        }),
      ]);

      const actions = el('div', { class: 'cfg-ventas-actions' }, [
        ventasRowButton('Editar', '', () => openProductDialog(product)),
        ventasRowButton('Duplicar', '', () => duplicateProduct(product)),
        ventasRowButton('Eliminar', 'btn--danger', () => deleteProducts([product])),
      ]);
      const actionsCell = el('td', { class: 'cfg-actions-col' }, [actions]);

      tr.append(descCell, codeCell, categoryCell, saleCell, wholesaleCell, stockCell, pointsCell, actionsCell);
      ventasRefs.tbody.appendChild(tr);
    }
  }

  async function saveVentas() {
    if (!state.canEdit || state.savingTab) return;
    if (!state.ventas.dirty) {
      setStatus('ventas', 'Sin cambios', 'clean');
      toast(ctx, 'No hay cambios para guardar en Ventas.', 'info');
      return;
    }
    const current = ventasSerialize();
    const items = {};
    for (const key of Object.keys(SALES_KEYS)) {
      const configKey = SALES_KEYS[key];
      if (current[key] !== state.ventas.snapshots[key]) items[configKey] = current[key];
    }
    if (Object.keys(items).length === 0) {
      state.ventas.dirty = false;
      refreshVentasDirty();
      return;
    }

    state.savingTab = 'ventas';
    setStatus('ventas', 'Guardando…', 'saving');
    refreshSaveButtons();
    try {
      const response = await ctx.api.post('/config/bulk', { items });
      const saved = response && typeof response === 'object' ? response : {};
      const merged = { ...state.cfg };
      for (const [key, value] of Object.entries(items)) {
        merged[key] = safeStr(Object.prototype.hasOwnProperty.call(saved, key) ? saved[key] : value);
      }
      state.cfg = merged;
      state.ventas.snapshots = { ...current };
      state.ventas.dirty = false;
      renderCategoriasVentas();
      renderVentasTable();
      setStatus('ventas', 'Guardado', 'saved');
      toast(ctx, 'Catálogo de ventas guardado.', 'ok');
      window.setTimeout(() => {
        if (state.alive) refreshVentasDirty();
      }, 1800);
    } catch (err) {
      console.error('[cfg] guardar ventas', err);
      setStatus('ventas', 'Error al guardar', 'error');
      toast(ctx, describeError(err, 'No se pudo guardar el catálogo de ventas.'), 'err');
    } finally {
      state.savingTab = null;
      if (state.alive) refreshSaveButtons();
    }
  }

  /* ── formulario de producto (modal) ── */

  function openProductDialog(product = null) {
    const editing = Boolean(product && product.id !== undefined && product.id !== null);
    const model = editing ? product : normalizeProduct({});
    const rawBase = editing && model.raw && typeof model.raw === 'object' ? { ...model.raw } : {};
    const productId = editing ? model.id : nextProductId();

    const barcodeInput = el('input', {
      id: 'cfg-prod-barcode', class: 'input', type: 'text', maxlength: 40,
      autocomplete: 'off', placeholder: 'Escanear o escribir el código', value: model.barcode,
    });
    const descInput = el('input', {
      id: 'cfg-prod-desc', class: 'input', type: 'text', maxlength: 120,
      autocomplete: 'off', placeholder: 'Ej. Coca-Cola 600 ml', value: model.description,
    });
    const modeSelect = el('select', { id: 'cfg-prod-mode', class: 'input cfg-select' },
      saleModeOptions(model.sale_mode));
    modeSelect.value = normalizeSaleMode(model.sale_mode);

    const numberInput = (id, value, opts = {}) => el('input', {
      id, class: 'input', type: 'number', inputmode: opts.integer ? 'numeric' : 'decimal',
      min: String(opts.min !== undefined ? opts.min : 0),
      step: opts.step || (opts.integer ? '1' : '0.01'),
      value: String(opts.integer ? Math.max(0, Math.trunc(Number(value) || 0)) : salesRound(value)),
    });

    const costInput = numberInput('cfg-prod-cost', model.cost);
    const marginValue = model.margin_percent !== undefined && model.margin_percent !== null
      ? Math.max(0, Number(model.margin_percent) || 0)
      : 20;
    const markupInput = numberInput('cfg-prod-markup', marginValue, { step: '0.1' });
    const saleInput = numberInput('cfg-prod-sale', model.sale_price);
    const wholesaleInput = numberInput('cfg-prod-wholesale', model.wholesale_price);
    const allowPointsCheck = el('input', { id: 'cfg-prod-allow-points', type: 'checkbox', checked: Boolean(model.allow_points) });
    const pointsInput = numberInput('cfg-prod-points', model.points_cost, { integer: true });
    const categorySelect = el('select', { id: 'cfg-prod-category', class: 'input cfg-select' });
    const categoryOptions = allVentasCategories();
    if (model.category && !categoryOptions.includes(model.category)) categoryOptions.push(model.category);
    for (const name of categoryOptions) categorySelect.appendChild(el('option', { value: name, text: name }));
    categorySelect.appendChild(el('option', { value: '__new__', text: 'Nueva categoría…' }));
    categorySelect.value = model.category || 'General';
    if (!categorySelect.value) categorySelect.value = categoryOptions[0] || 'General';

    const newCategoryInput = el('input', {
      id: 'cfg-prod-new-category', class: 'input', type: 'text', maxlength: 40,
      autocomplete: 'off', placeholder: 'Nombre de la nueva categoría',
    });
    const newCategoryRow = el('div', { class: 'field cfg-field--full hidden' }, [
      el('label', { text: 'Nueva categoría' }),
      newCategoryInput,
    ]);

    const inventoryCheck = el('input', { id: 'cfg-prod-inventory', type: 'checkbox', checked: Boolean(model.inventory_enabled) });
    const stockInput = numberInput('cfg-prod-stock', model.stock);
    const minimumInput = numberInput('cfg-prod-minimum', model.minimum);
    const waitInput = numberInput('cfg-prod-wait', model.wait_minutes, { integer: true });

    const iconSelect = el('select', { id: 'cfg-prod-icon', class: 'input cfg-select' }, iconOptionsFor(model.icon_key));
    iconSelect.value = normalizeIconKey(model.icon_key);
    const imageInput = el('input', {
      id: 'cfg-prod-image', class: 'input', type: 'text', maxlength: 4000,
      autocomplete: 'off', placeholder: 'products/mi-imagen.png', value: model.image_path,
    });
    let imagePath = safeStr(model.image_path).trim();
    let imagePreviewUrl = productImageUrl(imagePath);
    const imageFile = el('input', {
      class: 'cfg-image-file', type: 'file', accept: 'image/*,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff,.avif,.heic,.heif',
      attrs: { 'aria-label': 'Elegir archivo de imagen' },
    });
    const imagePreview = el('img', {
      class: 'cfg-image-preview', attrs: { alt: 'Vista previa de la imagen del artículo', loading: 'lazy' },
    });
    const imageEmpty = el('div', { class: 'cfg-image-empty', text: 'Sin imagen' });
    const imageZone = el('div', {
      class: 'cfg-image-zone',
      attrs: { role: 'button', tabindex: '0', 'aria-label': 'Subir imagen del artículo: hacé click o arrastrá un archivo' },
    }, [imagePreview, imageEmpty]);
    const imageSpinner = el('span', { class: 'cfg-upload-spinner hidden', attrs: { 'aria-hidden': 'true' } });
    const imageUploadLabel = el('span', { text: 'Subir imagen' });
    const imageUploadBtn = el('button', { class: 'btn btn--sm btn--primary', type: 'button' }, [imageSpinner, imageUploadLabel]);
    const imageClearBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Quitar imagen' });
    const imageStatus = el('div', { class: 'cfg-help cfg-image-status', attrs: { role: 'status' } });
    const imageManual = el('details', { class: 'cfg-image-manual' }, [
      el('summary', { text: 'Ruta manual de la imagen (avanzado)' }),
      imageInput,
    ]);

    function syncImagePreview() {
      const url = imagePreviewUrl || productImageUrl(imagePath);
      if (url) {
        imagePreview.src = url;
        imagePreview.classList.remove('hidden');
        imageEmpty.classList.add('hidden');
      } else {
        imagePreview.removeAttribute('src');
        imagePreview.classList.add('hidden');
        imageEmpty.classList.remove('hidden');
      }
      const demo = typeof ctx.isDemo === 'function' && ctx.isDemo();
      if (!imagePath) imageStatus.textContent = 'Sin imagen cargada.';
      else if (/^data:/i.test(imagePath)) imageStatus.textContent = 'Imagen local (demo): no se sube al servidor.';
      else imageStatus.textContent = `Imagen actual: ${fileNameOf(imagePath)}${demo ? ' · en demo no se sube al servidor.' : ''}`;
      updatePreview();
    }

    function applyImagePath(path, url) {
      imagePath = safeStr(path).trim();
      imagePreviewUrl = url || productImageUrl(imagePath);
      imageInput.value = imagePath;
      syncImagePreview();
    }

    function setImageBusy(active) {
      imageUploadBtn.disabled = active;
      imageClearBtn.disabled = active;
      imageFile.disabled = active;
      imageSpinner.classList.toggle('hidden', !active);
      imageUploadLabel.textContent = active ? 'Subiendo…' : 'Subir imagen';
      imageZone.setAttribute('aria-busy', active ? 'true' : 'false');
    }

    async function uploadProductImage(file) {
      if (!file) return;
      const ext = productImageExt(file);
      const allowed = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
      if (!allowed.includes(ext)) {
        errorLine.textContent = 'Formato no permitido. Usá PNG, JPG, WEBP o GIF.';
        return;
      }
      if (file.size > 4 * 1024 * 1024) {
        errorLine.textContent = 'La imagen supera el máximo de 4 MB.';
        return;
      }
      errorLine.textContent = '';
      setImageBusy(true);
      try {
        if (typeof ctx.isDemo === 'function' && ctx.isDemo()) {
          const dataUrl = await readFileAsDataUrl(file);
          if (!imageZone.isConnected) return;
          try {
            const saved = await ctx.api.native('/native/demo-product-image', {
              filename: file.name || 'producto.png', data_url: dataUrl,
            }, 'POST');
            const rel = normalizeProductImagePath(saved && (saved.path || saved.url));
            applyImagePath(rel, saved && saved.url ? saved.url : productImageUrl(rel));
            imageStatus.textContent = 'Imagen guardada en el servidor demo.';
          } catch (_err) {
            applyImagePath(dataUrl, dataUrl);
            imageStatus.textContent = 'Imagen cargada localmente en demo.';
          }
          toast(ctx, 'Imagen del producto lista.', 'info');
        } else {
          const form = new FormData();
          form.append('file', file, file.name);
          const token = ctx && ctx.api && typeof ctx.api.token === 'string' ? ctx.api.token : '';
          const response = await fetch('/api/config/product-image/upload', {
            method: 'POST',
            headers: { 'X-Host-Token': token, Accept: 'application/json' },
            body: form,
          });
          let data = {};
          try { data = await response.json(); } catch (err) { data = {}; }
          if (!response.ok) {
            throw new Error(data && data.detail ? data.detail : `No se pudo subir la imagen (HTTP ${response.status}).`);
          }
          if (!imageZone.isConnected) return;
          const uploadedPath = normalizeProductImagePath(data.image_path || data.path || data.url || '');
          const uploadedPreview = productImageUrl(uploadedPath) || normalizeStaticMediaPath(data.url || '');
          applyImagePath(uploadedPath, uploadedPreview);
          imageStatus.textContent = `Imagen subida: ${fileNameOf(data.image_path)}`;
          toast(ctx, 'Imagen subida y asociada al artículo.', 'ok');
        }
      } catch (err) {
        const message = err && err.message ? err.message : 'No se pudo subir la imagen.';
        errorLine.textContent = message;
        toast(ctx, message, 'err');
      } finally {
        if (imageUploadBtn.isConnected) setImageBusy(false);
      }
    }

    imagePreview.addEventListener('error', () => {
      imagePreview.classList.add('hidden');
      if (imageZone.isConnected) {
        imageEmpty.classList.remove('hidden');
        imageStatus.textContent = 'No se pudo cargar la vista previa de la imagen.';
      }
    });
    imageUploadBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      imageFile.click();
    });
    imageZone.addEventListener('click', () => imageFile.click());
    imageZone.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        imageFile.click();
      }
    });
    imageZone.addEventListener('dragover', (event) => {
      event.preventDefault();
      imageZone.classList.add('is-dragover');
    });
    imageZone.addEventListener('dragleave', () => imageZone.classList.remove('is-dragover'));
    imageZone.addEventListener('drop', (event) => {
      event.preventDefault();
      imageZone.classList.remove('is-dragover');
      const file = event.dataTransfer && event.dataTransfer.files ? event.dataTransfer.files[0] : null;
      if (file) uploadProductImage(file);
    });
    async function uploadLocalProductPath(absPath) {
      if (!isLocalAbsolutePath(absPath)) return '';
      const result = await ctx.api.native('/native/file-base64', { path: String(absPath).trim() }, 'POST');
      if (!result || !result.data_url) throw new Error('No se pudo leer la imagen de esa ruta.');
      const comma = result.data_url.indexOf(',');
      const meta = comma >= 0 ? result.data_url.slice(0, comma) : '';
      const payload = comma >= 0 ? result.data_url.slice(comma + 1) : '';
      const bytes = atob(payload);
      const buffer = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i += 1) buffer[i] = bytes.charCodeAt(i);
      const blob = new Blob([buffer], { type: result.mime || 'image/png' });
      const file = new File([blob], result.name || 'producto.png', { type: result.mime || blob.type || 'image/png' });
      await uploadProductImage(file);
      return imagePath;
    }

    imageFile.addEventListener('change', () => {
      const file = imageFile.files && imageFile.files[0] ? imageFile.files[0] : null;
      imageFile.value = '';
      if (file) uploadProductImage(file);
    });
    imageInput.addEventListener('change', async () => {
      if (!isLocalAbsolutePath(imageInput.value)) return;
      imageStatus.textContent = 'Ruta local detectada: intentando subirla al servidor…';
      try {
        const uploaded = await uploadLocalProductPath(imageInput.value);
        if (uploaded) imageStatus.textContent = 'Imagen local subida. Se guardará una ruta del servidor.';
      } catch (err) {
        imageStatus.textContent = 'Esa ruta solo funciona en esta PC; subila con “Subir imagen”.';
      }
    });
    imageClearBtn.addEventListener('click', () => {
      applyImagePath('', '');
      errorLine.textContent = '';
    });
    imageInput.addEventListener('input', () => {
      const raw = imageInput.value.trim();
      if (isLocalAbsolutePath(raw)) {
        imagePath = '';
        imagePreviewUrl = '';
        imageStatus.textContent = 'Esa ruta solo funciona en esta PC; subila para verla en el servidor.';
      } else {
        imagePath = normalizeProductImagePath(raw);
        imagePreviewUrl = productImageUrl(raw);
      }
      syncImagePreview();
    });
    const previewChip = el('span', { class: 'cfg-icon-chip', text: model.icon_key || 'general' });
    const previewName = el('span', { class: 'cfg-product-preview__name', text: model.description || 'Producto sin nombre' });
    const previewMeta = el('span', { class: 'cfg-product-preview__meta', text: '' });
    const preview = el('div', { class: 'cfg-product-preview' }, [
      previewChip,
      el('div', { class: 'cfg-product-preview__text' }, [previewName, previewMeta]),
    ]);

    const errorLine = el('div', { class: 'cfg-inline-error', attrs: { role: 'alert' } });
    const marginFormula = el('p', { class: 'cfg-help cfg-margin-formula', id: 'cfg-prod-margin-formula' });

    const updatePreview = () => {
      previewChip.textContent = iconSelect.value || 'general';
      previewName.textContent = descInput.value.trim() || 'Producto sin nombre';
      const metaParts = [];
      metaParts.push(fmtMoney(ctx, salesNum(saleInput.value, 0)));
      if (categorySelect.value && categorySelect.value !== '__new__') metaParts.push(categorySelect.value);
      if (modeSelect.value) metaParts.push(modeSelect.value);
      if (imageInput.value.trim()) metaParts.push(fileNameOf(imageInput.value));
      previewMeta.textContent = metaParts.join(' · ');
      const margin = Math.max(0, salesNum(markupInput.value, 0));
      const cost = salesNum(costInput.value, 0);
      marginFormula.textContent = `Costo × ${(1 + margin / 100).toFixed(2)} = Precio${cost > 0 ? ` · $${salesRound(cost)} × ${(1 + margin / 100).toFixed(2)} = $${salesRound(cost * (1 + margin / 100))}` : ' · completá el costo para calcularlo'}.`;
    };
    syncImagePreview();

    // vinculación costo ↔ margen ↔ precio venta (el margen se persiste)
    let syncing = false;
    const syncSaleFromMarkup = () => {
      if (syncing) return;
      syncing = true;
      const cost = salesNum(costInput.value, 0);
      const markup = salesNum(markupInput.value, 0);
      saleInput.value = String(salesRound(cost * (1 + markup / 100)));
      updatePreview();
      syncing = false;
      updatePreview();
    };
    const syncMarkupFromSale = () => {
      if (syncing) return;
      syncing = true;
      const cost = salesNum(costInput.value, 0);
      const sale = salesNum(saleInput.value, 0);
      markupInput.value = cost > 0 ? String(salesRound((sale / cost - 1) * 100, 1)) : '0';
      syncing = false;
      updatePreview();
    };
    costInput.addEventListener('input', syncSaleFromMarkup);
    markupInput.addEventListener('input', syncSaleFromMarkup);
    saleInput.addEventListener('input', syncMarkupFromSale);

    const syncPoints = () => {
      pointsInput.disabled = !allowPointsCheck.checked;
    };
    allowPointsCheck.addEventListener('change', syncPoints);
    syncPoints();

    const syncInventory = () => {
      stockInput.disabled = !inventoryCheck.checked;
      minimumInput.disabled = !inventoryCheck.checked;
    };
    inventoryCheck.addEventListener('change', syncInventory);
    syncInventory();

    categorySelect.addEventListener('change', () => {
      const isNew = categorySelect.value === '__new__';
      newCategoryRow.classList.toggle('hidden', !isNew);
      if (isNew) newCategoryInput.focus();
      updatePreview();
    });
    iconSelect.addEventListener('change', updatePreview);
    barcodeInput.addEventListener('input', updatePreview);
    descInput.addEventListener('input', updatePreview);
    imageInput.addEventListener('input', updatePreview);
    wholesaleInput.addEventListener('input', updatePreview);
    updatePreview();

    const field = (label, control) => el('div', { class: 'field' }, [el('label', { text: label }), control]);
    const wideField = (label, control) => el('div', { class: 'field cfg-field--full' }, [el('label', { text: label }), control]);

    const form = el('div', { class: 'cfg-form' }, [
      preview,

      el('div', { class: 'cfg-form-section' }, [
        el('div', { class: 'cfg-form-section__title', text: 'Identificación' }),
        el('div', { class: 'cfg-form-grid' }, [
          field('Código de barras', barcodeInput),
          wideField('Descripción *', descInput),
        ]),
      ]),

      el('div', { class: 'cfg-form-section' }, [
        el('div', { class: 'cfg-form-section__title', text: 'Precios y forma de venta' }),
        el('div', { class: 'cfg-form-grid' }, [
          field('Se vende', modeSelect),
          el('div', { class: 'field' }, [
            el('label', { text: 'Margen de ganancia' }),
            el('p', { class: 'cfg-help', text: 'Al completar el costo se calcula el precio con margen. El porcentaje se guarda en el producto.' }),
          ]),
        ]),
        el('div', { class: 'cfg-price-grid' }, [
          field('Precio costo', costInput),
          field('Margen (%)', markupInput),
          field('Precio venta', saleInput),
          field('Precio mayoreo', wholesaleInput),
        ]),
        marginFormula,
      ]),

      el('div', { class: 'cfg-form-section' }, [
        el('div', { class: 'cfg-form-section__title', text: 'Puntos' }),
        el('div', { class: 'cfg-form-grid' }, [
          el('div', { class: 'field' }, [
            el('label', { text: 'Acepta puntos' }),
            el('label', { class: 'cfg-check' }, [allowPointsCheck, el('span', { text: 'Este producto se puede pagar con puntos' })]),
          ]),
          field('Valor en puntos', pointsInput),
        ]),
      ]),

      el('div', { class: 'cfg-form-section' }, [
        el('div', { class: 'cfg-form-section__title', text: 'Categoría' }),
        el('div', { class: 'cfg-form-grid' }, [
          wideField('Categoría', categorySelect),
          newCategoryRow,
        ]),
      ]),

      el('div', { class: 'cfg-form-section' }, [
        el('div', { class: 'cfg-form-section__title', text: 'Inventario' }),
        el('div', { class: 'cfg-form-grid' }, [
          el('div', { class: 'field' }, [
            el('label', { text: 'Control de stock' }),
            el('label', { class: 'cfg-check' }, [inventoryCheck, el('span', { text: 'Este producto utiliza inventario' })]),
          ]),
          el('div', { class: 'field' }, [
            el('label', { text: 'Cantidad actual', attrs: { for: 'cfg-prod-stock' } }),
            stockInput,
          ]),
          el('div', { class: 'field' }, [
            el('label', { text: 'Mínimo', attrs: { for: 'cfg-prod-minimum' } }),
            minimumInput,
          ]),
        ]),
      ]),

      el('div', { class: 'cfg-form-section' }, [
        el('div', { class: 'cfg-form-section__title', text: 'Preparación' }),
        el('div', { class: 'cfg-form-grid' }, [
          field('Tiempo de espera (minutos)', waitInput),
          el('div', { class: 'field' }, [
            el('label', { text: 'Ayuda' }),
            el('p', { class: 'cfg-help', text: '0 = sin espera. Se usa en el kiosko y en el pedido del cliente.' }),
          ]),
        ]),
      ]),

      el('div', { class: 'cfg-form-section' }, [
        el('div', { class: 'cfg-form-section__title', text: 'Imagen e icono' }),
        el('div', { class: 'cfg-form-grid' }, [
          field('Icono', iconSelect),
        ]),
        el('div', { class: 'field cfg-field--full' }, [
          el('label', { text: 'Imagen del artículo' }),
          imageZone,
          el('div', { class: 'cfg-image-actions' }, [imageUploadBtn, imageClearBtn, imageFile]),
          imageStatus,
          el('p', { class: 'cfg-help', text: 'PNG, JPG, WEBP o GIF · máximo 4 MB. También podés arrastrar el archivo a la zona.' }),
        ]),
        imageManual,
      ]),

      errorLine,
    ]);

    openDialog({
      title: editing ? `Editar producto · ${model.description}` : 'Nuevo producto',
      subtitle: 'Los cambios se aplican al catálogo local y se guardan con "Guardar cambios".',
      width: 860,
      build: (body) => {
        body.appendChild(form);
      },
      actions: [
        { label: 'Cancelar', onClick: (close) => { close(false); } },
        {
          label: editing ? 'Guardar producto' : 'Agregar producto',
          kind: 'primary',
          onClick: async () => {
            errorLine.textContent = '';
            const description = descInput.value.trim();
            if (!description) {
              errorLine.textContent = 'La descripción es obligatoria.';
              descInput.focus();
              return false;
            }
            let finalImagePath = normalizeProductImagePath(imageInput.value);
            if (isLocalAbsolutePath(imageInput.value)) {
              errorLine.textContent = 'Esa ruta solo funciona en esta PC. Subiendo la imagen…';
              try {
                finalImagePath = await uploadLocalProductPath(imageInput.value) || '';
              } catch (_err) {
                finalImagePath = '';
              }
              if (!finalImagePath) {
                errorLine.textContent = 'Esa ruta solo funciona en esta PC; subila con “Subir imagen” para guardarla en el servidor.';
                return false;
              }
            }
            const numeric = {};
            const numericFields = [
              ['cost', costInput, 'Precio costo'],
              ['sale_price', saleInput, 'Precio venta'],
              ['wholesale_price', wholesaleInput, 'Precio mayoreo'],
              ['margin_percent', markupInput, 'Margen'],
              ['stock', stockInput, 'Cantidad actual'],
              ['minimum', minimumInput, 'Mínimo'],
            ];
            for (const [key, input, label] of numericFields) {
              const value = salesParseNumber(input.value);
              const optionalEmpty = !inventoryCheck.checked && (key === 'stock' || key === 'minimum');
              if (!Number.isFinite(value) || value < 0) {
                if (optionalEmpty) {
                  numeric[key] = 0;
                  continue;
                }
                errorLine.textContent = `${label}: ingresá un número mayor o igual a 0.`;
                input.focus();
                return false;
              }
              numeric[key] = salesRound(value);
            }
            let points = 0;
            if (allowPointsCheck.checked) {
              points = salesParseNumber(pointsInput.value);
              if (!Number.isFinite(points) || points < 0 || !Number.isInteger(points)) {
                errorLine.textContent = 'Puntos: ingresá un número entero mayor o igual a 0.';
                pointsInput.focus();
                return false;
              }
            }
            const wait = salesParseNumber(waitInput.value);
            if (!Number.isFinite(wait) || wait < 0 || !Number.isInteger(wait)) {
              errorLine.textContent = 'Tiempo de espera: ingresá un número entero de minutos (0 = sin espera).';
              waitInput.focus();
              return false;
            }

            let category = categorySelect.value;
            if (category === '__new__') {
              const newName = newCategoryInput.value.trim();
              if (!newName) {
                errorLine.textContent = 'Escribí el nombre de la nueva categoría.';
                newCategoryInput.focus();
                return false;
              }
              category = newName;
              if (!state.ventas.categories.some((name) => name.toLowerCase() === newName.toLowerCase())) {
                state.ventas.categories.push(newName);
              }
            }
            if (!category) category = 'General';

            const nextProduct = {
              id: productId,
              raw: rawBase,
              barcode: barcodeInput.value.trim(),
              description,
              sale_mode: normalizeSaleMode(modeSelect.value),
              cost: numeric.cost,
              sale_price: numeric.sale_price,
              wholesale_price: numeric.wholesale_price,
              margin_percent: numeric.margin_percent,
              category,
              inventory_enabled: Boolean(inventoryCheck.checked),
              allow_points: Boolean(allowPointsCheck.checked),
              points_cost: allowPointsCheck.checked ? Math.trunc(points) : 0,
              stock: numeric.stock,
              minimum: numeric.minimum,
              wait_minutes: Math.max(0, Math.trunc(wait)),
              icon_key: iconSelect.value || 'general',
              image_path: finalImagePath || imagePath,
            };

            const index = state.ventas.products.findIndex((item) => String(item.id) === String(productId));
            if (index >= 0) state.ventas.products[index] = nextProduct;
            else state.ventas.products.push(nextProduct);
            state.ventas.selectedId = nextProduct.id;

            refreshVentasDirty();
            renderCategoriasVentas();
            renderVentasTable();
            toast(ctx, editing ? 'Producto actualizado en el catálogo local.' : 'Producto agregado al catálogo local.', 'ok');
            return true;
          },
        },
      ],
    });
  }

  function duplicateProduct(product) {
    if (!state.canEdit) return;
    const cloneRaw = productToRaw(product);
    cloneRaw.id = nextProductId();
    cloneRaw.barcode = '';
    cloneRaw.description = `${product.description} (copia)`;
    const clone = normalizeProduct(cloneRaw);
    clone.raw = {};
    state.ventas.products.push(clone);
    state.ventas.selectedId = clone.id;
    refreshVentasDirty();
    renderCategoriasVentas();
    renderVentasTable();
    toast(ctx, 'Producto duplicado (quedó sin código de barras).', 'ok');
  }

  async function deleteProducts(products) {
    if (!state.canEdit) return;
    const list = (products || []).filter(Boolean);
    if (!list.length) return;
    const names = list.slice(0, 3).map((product) => `“${product.description}”`).join(', ');
    const suffix = list.length > 3 ? ' y más' : '';
    const confirmed = await confirmAction(ctx, {
      title: list.length === 1 ? 'Eliminar producto' : 'Eliminar productos',
      text: `Se eliminará${list.length === 1 ? '' : 'n'} ${list.length} producto(s): ${names}${suffix}. Se aplica al presionar "Guardar cambios".`,
      ok: 'Eliminar',
      cancel: 'Cancelar',
    });
    if (!confirmed) return;
    const ids = new Set(list.map((product) => String(product.id)));
    state.ventas.products = state.ventas.products.filter((product) => !ids.has(String(product.id)));
    if (state.ventas.selectedId !== null && ids.has(String(state.ventas.selectedId))) {
      state.ventas.selectedId = null;
    }
    refreshVentasDirty();
    renderCategoriasVentas();
    renderVentasTable();
    toast(ctx, 'Producto(s) quitados del catálogo local. Guardá los cambios para confirmarlo.', 'ok');
  }

  /* ── categorías ── */

  function openCategoriesDialog() {
    const rows = [];
    const listEl = el('div', { class: 'cfg-cat-list' });
    const errorLine = el('div', { class: 'cfg-inline-error', attrs: { role: 'alert' } });

    const addRow = (name, original) => {
      const input = el('input', { class: 'input', type: 'text', maxlength: 40, value: name, autocomplete: 'off' });
      const removeBtn = el('button', { class: 'btn btn--sm btn--danger', type: 'button', text: 'Quitar' });
      const rowEl = el('div', { class: 'cfg-cat-row' }, [input, removeBtn]);
      removeBtn.addEventListener('click', () => {
        const index = rows.indexOf(entry);
        if (index >= 0) rows.splice(index, 1);
        rowEl.remove();
        if (!rows.length) listEl.appendChild(el('div', { class: 'cfg-cat-empty', text: 'No quedan categorías. Se usará "General".' }));
      });
      const entry = { original: original || '', input, rowEl };
      rows.push(entry);
      listEl.appendChild(rowEl);
    };

    for (const name of state.ventas.categories) addRow(name, name);

    const newInput = el('input', { class: 'input', type: 'text', maxlength: 40, placeholder: 'Nueva categoría', autocomplete: 'off' });
    const addBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Agregar' });
    addBtn.addEventListener('click', () => {
      const value = newInput.value.trim();
      if (!value) {
        newInput.focus();
        return;
      }
      addRow(value, '');
      newInput.value = '';
      newInput.focus();
    });

    const body = el('div', { class: 'cfg-form' }, [
      el('p', { class: 'cfg-help', text: 'Editá el nombre para renombrar. Al guardar se ofrece actualizar los productos que usaban la categoría anterior.' }),
      listEl,
      el('div', { class: 'cfg-new-cat-row' }, [newInput, addBtn]),
      errorLine,
    ]);

    openDialog({
      title: 'Categorías de venta',
      subtitle: 'Las categorías se usan en el catálogo, el kiosko y el filtro de productos.',
      width: 620,
      build: (bodyEl) => { bodyEl.appendChild(body); },
      actions: [
        { label: 'Cancelar', onClick: (close) => { close(false); } },
        {
          label: 'Guardar categorías',
          kind: 'primary',
          onClick: async () => {
            errorLine.textContent = '';
            const pairs = rows.map((entry) => ({
              original: entry.original,
              name: entry.input.value.trim(),
            })).filter((pair) => pair.name !== '');
            const seen = new Set();
            const names = [];
            for (const pair of pairs) {
              const key = pair.name.toLowerCase();
              if (seen.has(key)) continue;
              seen.add(key);
              names.push(pair.name);
            }
            if (!names.length) names.push('General');

            // renombrados que afectan productos
            const renames = pairs.filter((pair) => pair.original && pair.name && pair.original !== pair.name);
            const affected = state.ventas.products.filter((product) => renames.some((pair) => product.category === pair.original));
            if (affected.length > 0) {
              const detail = renames.slice(0, 3).map((pair) => `“${pair.original}” → “${pair.name}”`).join(', ');
              const confirmed = await confirmAction(ctx, {
                title: 'Actualizar productos',
                text: `Hay ${affected.length} producto(s) en categorías renombradas (${detail}${renames.length > 3 ? '…' : ''}). ¿Querés actualizar su categoría? Si elegís Cancelar, la categoría se renombra pero esos productos conservan el nombre viejo.`,
                ok: 'Sí, actualizar productos',
                cancel: 'No, solo renombrar',
              });
              if (confirmed) {
                for (const product of state.ventas.products) {
                  const rename = renames.find((pair) => product.category === pair.original);
                  if (rename) product.category = rename.name;
                }
              }
            }

            // renombrar también las categorías visibles del kiosko
            const kioskVisible = state.ventas.kiosk.visible_categories;
            if (Array.isArray(kioskVisible) && renames.length) {
              state.ventas.kiosk.visible_categories = kioskVisible.map((name) => {
                const rename = renames.find((pair) => pair.original === name);
                return rename ? rename.name : name;
              });
            }

            // metadatos de categorías (forma {name,...})
            const meta = {};
            for (const pair of pairs) {
              if (!pair.name) continue;
              if (state.ventas.categoryMeta[pair.original]) meta[pair.name] = state.ventas.categoryMeta[pair.original];
              else if (state.ventas.categoryMeta[pair.name]) meta[pair.name] = state.ventas.categoryMeta[pair.name];
            }
            state.ventas.categoryMeta = meta;
            state.ventas.categories = names;

            refreshVentasDirty();
            renderCategoriasVentas();
            renderVentasTable();
            toast(ctx, 'Categorías actualizadas en el catálogo local.', 'ok');
            return true;
          },
        },
      ],
    });
  }

  /* ── kiosko ── */

  function openKioskDialog() {
    const config = state.ventas.kiosk;
    const enabledCheck = el('input', { type: 'checkbox', checked: salesBool(config.enabled, true) });
    const layoutSelect = el('select', { class: 'input cfg-select' },
      KIOSK_LAYOUTS.map((item) => el('option', { value: item.value, text: item.label })));
    layoutSelect.value = normalizeKioskLayout(config.layout);
    const columnsSelect = el('select', { class: 'input cfg-select' },
      [2, 3, 4, 5, 6].map((value) => el('option', { value: String(value), text: `${value} columnas` })));
    columnsSelect.value = String(clampInteger(config.columns, 2, 6, 4));
    const imagesCheck = el('input', { type: 'checkbox', checked: salesBool(config.show_images, true) });
    const sizeSelect = el('select', { class: 'input cfg-select' },
      CARD_SIZES.map((item) => el('option', { value: item.value, text: item.label })));
    sizeSelect.value = normalizeCardSize(config.card_size);

    const body = el('div', { class: 'cfg-form' }, [
      el('div', { class: 'cfg-checks' }, [
        el('label', { class: 'cfg-check' }, [enabledCheck, el('span', { text: 'Kiosko habilitado' })]),
        el('label', { class: 'cfg-check' }, [imagesCheck, el('span', { text: 'Mostrar imágenes de productos' })]),
      ]),
      el('div', { class: 'cfg-settings-grid' }, [
        el('div', { class: 'field' }, [el('label', { text: 'Diseño' }), layoutSelect]),
        el('div', { class: 'field' }, [el('label', { text: 'Columnas' }), columnsSelect]),
        el('div', { class: 'field' }, [el('label', { text: 'Tamaño de tarjeta' }), sizeSelect]),
      ]),
      el('p', { class: 'cfg-help', text: 'Se guarda en sales_kiosk_json respetando las claves existentes (por ejemplo card_width/card_height del admin Qt).' }),
    ]);

    openDialog({
      title: 'Kiosko de ventas',
      subtitle: 'Presentación del catálogo en el kiosko de autoservicio.',
      width: 560,
      build: (bodyEl) => { bodyEl.appendChild(body); },
      actions: [
        { label: 'Cancelar', onClick: (close) => { close(false); } },
        {
          label: 'Guardar kiosko',
          kind: 'primary',
          onClick: async () => {
            state.ventas.kiosk = {
              ...state.ventas.kiosk,
              enabled: Boolean(enabledCheck.checked),
              layout: normalizeKioskLayout(layoutSelect.value),
              columns: clampInteger(columnsSelect.value, 2, 6, 4),
              show_images: Boolean(imagesCheck.checked),
              card_size: normalizeCardSize(sizeSelect.value),
            };
            refreshVentasDirty();
            toast(ctx, 'Configuración de kiosko lista. Guardá los cambios para aplicarla.', 'ok');
            return true;
          },
        },
      ],
    });
  }

  /* ── tickets ── */

  function openTicketDialog() {
    const config = state.ventas.ticket;
    const enabledCheck = el('input', { type: 'checkbox', checked: salesBool(config.enabled, true) });
    const printerInput = el('input', {
      class: 'input', type: 'text', maxlength: 120, autocomplete: 'off',
      placeholder: 'Nombre de la impresora', value: safeStr(config.printer || config.printer_name || ''),
    });
    const copiesSelect = el('select', { class: 'input cfg-select' },
      [1, 2, 3].map((value) => el('option', { value: String(value), text: `${value} copia${value === 1 ? '' : 's'}` })));
    copiesSelect.value = String(clampInteger(config.copies, 1, 3, 1));
    const widthSelect = el('select', { class: 'input cfg-select' }, [
      el('option', { value: '58', text: '58 mm' }),
      el('option', { value: '80', text: '80 mm' }),
    ]);
    widthSelect.value = String(normalizeTicketWidth(config.width_mm, config.paper_width_mm));
    const logoCheck = el('input', { type: 'checkbox', checked: salesBool(config.show_logo, Boolean(config.logo_path)) });
    const footerInput = el('textarea', {
      class: 'input cfg-textarea', rows: 2, maxlength: 160,
      placeholder: 'Mensaje al pie del ticket', value: safeStr(config.footer),
    });

    const body = el('div', { class: 'cfg-form' }, [
      el('div', { class: 'cfg-checks' }, [
        el('label', { class: 'cfg-check' }, [enabledCheck, el('span', { text: 'Impresión de tickets habilitada' })]),
        el('label', { class: 'cfg-check' }, [logoCheck, el('span', { text: 'Mostrar logo en el ticket' })]),
      ]),
      el('div', { class: 'cfg-settings-grid' }, [
        el('div', { class: 'field cfg-field--full' }, [el('label', { text: 'Impresora' }), printerInput]),
        el('div', { class: 'field' }, [el('label', { text: 'Copias' }), copiesSelect]),
        el('div', { class: 'field' }, [el('label', { text: 'Ancho de papel' }), widthSelect]),
        el('div', { class: 'field cfg-field--full' }, [el('label', { text: 'Pie del ticket' }), footerInput]),
      ]),
      el('p', { class: 'cfg-help', text: 'Se guarda en sales_ticket_printer_json con las claves nuevas y las del admin Qt (printer_name, paper_width_mm) para no romper ninguna impresión.' }),
    ]);

    openDialog({
      title: 'Tickets e impresora',
      subtitle: 'Datos de impresión y mensaje al pie del comprobante.',
      width: 620,
      build: (bodyEl) => { bodyEl.appendChild(body); },
      actions: [
        { label: 'Cancelar', onClick: (close) => { close(false); } },
        {
          label: 'Guardar tickets',
          kind: 'primary',
          onClick: async () => {
            const width = normalizeTicketWidth(widthSelect.value);
            const printer = printerInput.value.trim();
            state.ventas.ticket = {
              ...state.ventas.ticket,
              enabled: Boolean(enabledCheck.checked),
              printer,
              printer_name: printer,
              copies: clampInteger(copiesSelect.value, 1, 3, 1),
              width_mm: width,
              paper_width_mm: width,
              show_logo: Boolean(logoCheck.checked),
              footer: footerInput.value.trim(),
            };
            refreshVentasDirty();
            toast(ctx, 'Configuración de tickets lista. Guardá los cambios para aplicarla.', 'ok');
            return true;
          },
        },
      ],
    });
  }

  /* ── importar demo ── */

  async function importDemoProducts() {
    if (!state.canEdit) return;
    const products = state.ventas.products;
    if (products.length > 0) {
      const confirmed = await confirmAction(ctx, {
        title: 'Importar productos de ejemplo',
        text: `Ya hay ${products.length} producto(s). Se agregarán solo los de ejemplo cuyo código de barras no exista. ¿Continuar?`,
        ok: 'Agregar ejemplos',
        cancel: 'Cancelar',
      });
      if (!confirmed) return;
    }
    const codes = new Set(products
      .map((product) => safeStr(product.barcode).trim().toLowerCase())
      .filter(Boolean));
    let added = 0;
    for (const demo of DEMO_PRODUCTS) {
      const code = safeStr(demo.barcode).trim().toLowerCase();
      if (code && codes.has(code)) continue;
      const product = normalizeProduct({ ...demo, id: nextProductId() });
      product.raw = {};
      state.ventas.products.push(product);
      if (code) codes.add(code);
      added += 1;
    }
    if (added === 0) {
      toast(ctx, 'No se agregó nada: todos los ejemplos ya estaban cargados.', 'info');
      return;
    }
    // categorías de los ejemplos
    for (const demo of DEMO_PRODUCTS) {
      const exists = state.ventas.categories.some((name) => name.toLowerCase() === demo.category.toLowerCase());
      if (!exists) state.ventas.categories.push(demo.category);
    }
    refreshVentasDirty();
    renderCategoriasVentas();
    renderVentasTable();
    toast(ctx, `${added} producto(s) de ejemplo agregados. Guardá los cambios para confirmarlos.`, 'ok');
  }

  /* ── exportar CSV ── */

  function exportProductsCsv() {
    const products = filteredVentasProducts();
    if (!products.length) {
      toast(ctx, 'No hay productos para exportar con el filtro actual.', 'info');
      return;
    }
    const lines = [CSV_COLUMNS.join(';')];
    for (const product of products) {
      const raw = productToRaw(product);
      const values = CSV_COLUMNS.map((column) => {
        const value = raw[column];
        if (typeof value === 'boolean') return value ? 'true' : 'false';
        if (typeof value === 'number') return String(value);
        return safeStr(value);
      });
      lines.push(values.map((value) => csvEscape(value, ';')).join(';'));
    }
    const csv = `\uFEFF${lines.join('\r\n')}`;
    triggerDownload(csv, `ventas_productos_${fileStamp()}.csv`);
    toast(ctx, `${products.length} producto(s) exportados a CSV.`, 'ok');
  }

  /* ── importar CSV ── */

  async function importCsvFile(file) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      toast(ctx, 'El CSV supera 2 MB. Dividilo en archivos más chicos.', 'err');
      return;
    }
    let text = '';
    try {
      text = await file.text();
    } catch (err) {
      console.error('[cfg] leer CSV', err);
      toast(ctx, 'No se pudo leer el archivo CSV.', 'err');
      return;
    }
    text = text.replace(/^\uFEFF/, '');
    if (!text.trim()) {
      toast(ctx, 'El archivo CSV está vacío.', 'info');
      return;
    }
    const separator = detectCsvSeparator(text);
    const rows = parseCsvText(text, separator);
    if (rows.length < 2) {
      toast(ctx, 'El CSV no tiene filas de datos.', 'info');
      return;
    }

    // mapa encabezado → campo interno
    const headerFields = rows[0].map((header) => normalizeCsvHeader(header));
    const indexMap = {};
    let recognized = 0;
    for (let i = 0; i < headerFields.length; i += 1) {
      const field = CSV_HEADER_ALIASES[headerFields[i]];
      if (!field || field === '__ignore__') continue;
      if (indexMap[field] === undefined) {
        indexMap[field] = i;
        recognized += 1;
      }
    }
    // sin encabezados reconocibles: asumir el orden del export (la 1ª fila ya es dato)
    const positional = recognized === 0;
    const getCell = (cells, field) => {
      const index = positional ? CSV_COLUMNS.indexOf(field) : indexMap[field];
      if (index === undefined || index < 0 || index >= cells.length) return '';
      return cells[index];
    };

    const products = state.ventas.products.slice();
    const byBarcode = new Map();
    const byId = new Map();
    for (const product of products) {
      const code = safeStr(product.barcode).trim().toLowerCase();
      if (code) byBarcode.set(code, product);
      byId.set(safeStr(product.id), product);
    }
    let inserted = 0;
    let updated = 0;
    let errors = 0;
    let nextId = nextProductId();

    const startRow = positional ? 0 : 1;
    for (let rowIndex = startRow; rowIndex < rows.length; rowIndex += 1) {
      const cells = rows[rowIndex];
      if (!cells.some((cell) => safeStr(cell).trim() !== '')) continue;

      const cellText = (field) => safeStr(getCell(cells, field)).trim();
      const barcode = cellText('barcode');
      const idText = cellText('id');
      const description = cellText('description');
      const lookupCode = barcode.toLowerCase();
      const existing = (lookupCode && byBarcode.get(lookupCode)) || (idText ? byId.get(idText) : null) || null;

      // merge parcial: la descripción solo es obligatoria para ALTAS nuevas
      if (!description && !existing) {
        errors += 1;
        continue;
      }

      let invalid = false;
      const hasColumn = (field) => (positional ? true : indexMap[field] !== undefined);
      const numberField = (field) => {
        const text = cellText(field);
        if (!text) return undefined;
        const value = salesParseNumber(text);
        if (!Number.isFinite(value)) {
          invalid = true;
          return undefined;
        }
        return value;
      };
      const integerField = (field) => {
        const value = numberField(field);
        return value === undefined ? undefined : Math.trunc(value);
      };
      const boolField = (field) => {
        const text = cellText(field).toLowerCase();
        if (!text) return undefined;
        if (['1', 'true', 'si', 'sí', 'yes', 'x', 'verdadero', 'activo', 'on'].includes(text)) return true;
        if (['0', 'false', 'no', 'nada', 'off', 'inactivo'].includes(text)) return false;
        invalid = true;
        return undefined;
      };

      // solo se pisan los campos presentes y con valor (no se resetean precios/stock en blanco)
      const patch = {};
      if (description) patch.description = description;
      if (hasColumn('barcode') && barcode) patch.barcode = barcode;
      if (hasColumn('category')) {
        const value = cellText('category');
        if (value) patch.category = value;
      }
      if (hasColumn('sale_mode')) {
        const value = cellText('sale_mode');
        if (value) patch.sale_mode = normalizeSaleMode(value);
      }
      if (hasColumn('icon_key')) {
        const value = cellText('icon_key');
        if (value) patch.icon_key = normalizeIconKey(value);
      }
      if (hasColumn('image_path')) {
        const value = cellText('image_path');
        if (value) patch.image_path = value;
      }
      if (hasColumn('cost')) {
        const value = numberField('cost');
        if (value !== undefined) patch.cost = value;
      }
      if (hasColumn('sale_price')) {
        const value = numberField('sale_price');
        if (value !== undefined) patch.sale_price = value;
      }
      if (hasColumn('wholesale_price')) {
        const value = numberField('wholesale_price');
        if (value !== undefined) patch.wholesale_price = value;
      }
      if (hasColumn('stock')) {
        const value = numberField('stock');
        if (value !== undefined) patch.stock = value;
      }
      if (hasColumn('minimum')) {
        const value = numberField('minimum');
        if (value !== undefined) patch.minimum = value;
      }
      if (hasColumn('points_cost')) {
        const value = integerField('points_cost');
        if (value !== undefined) patch.points_cost = Math.max(0, value);
      }
      if (hasColumn('wait_minutes')) {
        const value = integerField('wait_minutes');
        if (value !== undefined) patch.wait_minutes = Math.max(0, value);
      }
      if (hasColumn('allow_points')) {
        const value = boolField('allow_points');
        if (value !== undefined) patch.allow_points = value;
      }
      if (hasColumn('inventory_enabled')) {
        const value = boolField('inventory_enabled');
        if (value !== undefined) patch.inventory_enabled = value;
      }

      if (invalid) {
        errors += 1;
        continue;
      }
      const negative = ['cost', 'sale_price', 'wholesale_price', 'stock', 'minimum']
        .some((key) => patch[key] !== undefined && (!Number.isFinite(patch[key]) || patch[key] < 0));
      if (negative) {
        errors += 1;
        continue;
      }

      if (existing) {
        const mergedRaw = { ...productToRaw(existing), ...patch };
        mergedRaw.id = existing.id;
        const merged = normalizeProduct(mergedRaw);
        merged.raw = { ...(existing.raw || {}) };
        const index = products.findIndex((item) => String(item.id) === String(existing.id));
        if (index >= 0) products[index] = merged;
        if (lookupCode) byBarcode.set(lookupCode, merged);
        byId.set(safeStr(merged.id), merged);
        updated += 1;
      } else {
        let id = null;
        if (idText && !byId.has(idText)) id = idText;
        if (id === null) {
          while (byId.has(String(nextId))) nextId += 1;
          id = nextId;
          nextId += 1;
        }
        const created = normalizeProduct({ ...patch, id });
        created.raw = {};
        products.push(created);
        byId.set(safeStr(id), created);
        if (lookupCode) byBarcode.set(lookupCode, created);
        inserted += 1;
      }
    }

    if (inserted === 0 && updated === 0) {
      toast(ctx, `No se importó ningún producto${errors ? ` (${errors} fila(s) con errores)` : ''}.`, errors ? 'err' : 'info');
      return;
    }
    state.ventas.products = products;
    // categorías nuevas
    for (const product of products) {
      if (!product.category) continue;
      const exists = state.ventas.categories.some((name) => name.toLowerCase() === product.category.toLowerCase());
      if (!exists) state.ventas.categories.push(product.category);
    }
    refreshVentasDirty();
    renderCategoriasVentas();
    renderVentasTable();
    const summary = [`${inserted} importado(s)`, `${updated} actualizado(s)`];
    if (errors) summary.push(`${errors} con errores`);
    toast(ctx, `CSV: ${summary.join(', ')}. Guardá los cambios para confirmarlo.`, errors ? 'err' : 'ok');
  }

  /* ══════════════════ EXCEL (.xlsx): importar / exportar ══════════════════
     Parse/build los hace el host con openpyxl (/native/xlsx/*). Acá se maneja
     el mapeo columna→campo, el filtro por departamento y la estimación de peso
     del JSON que viaja en cada GET /config/.                              */

  let xlsxExporting = false;

  function xlsxFormatInt(value) {
    const numeric = Number(value) || 0;
    try {
      if (ctx.fmt && typeof ctx.fmt.int === 'function') return ctx.fmt.int(numeric);
    } catch (err) { /* fallback */ }
    return String(numeric);
  }

  function xlsxNormalizeParse(raw) {
    const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const headers = Array.isArray(data.headers) ? data.headers.map((header) => safeStr(header)) : [];
    const rows = Array.isArray(data.rows)
      ? data.rows.map((row) => (Array.isArray(row) ? row : []))
      : [];
    const fieldsRaw = Array.isArray(data.fields) ? data.fields : [];
    const fields = fieldsRaw
      .filter((field) => field && typeof field.key === 'string' && field.key)
      .map((field) => ({ key: field.key, label: safeStr(field.label) || field.key }));
    const usableFields = fields.length >= 6 ? fields : XLSX_FALLBACK_FIELDS.map((f) => ({ ...f }));

    const hostMapping = {};
    if (data.mapping && typeof data.mapping === 'object' && !Array.isArray(data.mapping)) {
      for (const [index, field] of Object.entries(data.mapping)) {
        const numeric = Number(index);
        if (!Number.isInteger(numeric)) continue;
        hostMapping[numeric] = (field && usableFields.some((item) => item.key === field)) ? field : null;
      }
    }
    return {
      ok: data.ok !== false,
      headers,
      rows,
      fields: usableFields,
      sheets: Array.isArray(data.sheets) ? data.sheets.map((sheet) => safeStr(sheet)) : [],
      sheet: safeStr(data.sheet),
      totalRows: Number.isFinite(Number(data.total_rows)) ? Number(data.total_rows) : rows.length,
      preview: Array.isArray(data.preview) ? data.preview : rows.slice(0, 12),
      hostMapping,
      hostDepartments: Array.isArray(data.departments) ? data.departments.map((d) => safeStr(d)) : [],
      warnings: Array.isArray(data.warnings) ? data.warnings.map((w) => safeStr(w)) : [],
    };
  }

  function xlsxColumns(parsed, mapping) {
    const columns = {};
    if (!parsed) return columns;
    for (let index = 0; index < parsed.headers.length; index += 1) {
      const field = mapping[index] || mapping[String(index)] || null;
      if (!field) continue;
      if (columns[field] === undefined) columns[field] = index;
    }
    return columns;
  }

  function xlsxDepartmentsFor(parsed, mapping) {
    const columns = xlsxColumns(parsed, mapping);
    if (!parsed || columns.category === undefined) return [];
    const seen = new Set();
    for (const row of parsed.rows) {
      seen.add(xlsxDepartmentValue(row[columns.category]));
    }
    return Array.from(seen).sort((a, b) => a.localeCompare(b, 'es'));
  }

  function xlsxMappingFromProfile(profileMapping, parsed) {
    const out = {};
    if (!profileMapping || typeof profileMapping !== 'object') return out;
    for (const [index, field] of Object.entries(profileMapping)) {
      if (!parsed.fields.some((item) => item.key === field)) continue;
      const numeric = Number(index);
      if (!Number.isInteger(numeric) || numeric < 0 || numeric >= parsed.headers.length) continue;
      out[numeric] = field;
    }
    return out;
  }

  /* Calcula el catálogo resultante SIN tocar el estado (sirve para estimar). */
  function xlsxBuildImportModel(parsed, mapping, options) {
    const opts = options || {};
    const mode = opts.mode === 'add' ? 'add' : 'upsert';
    const selectedDepartments = opts.selectedDepartments || null;
    const columns = xlsxColumns(parsed, mapping);
    const hasField = (field) => columns[field] !== undefined;
    const cell = (row, field) => (hasField(field) ? row[columns[field]] : '');

    const working = state.ventas.products.slice();
    const byBarcode = new Map();
    const byDescription = new Map();
    working.forEach((product, index) => {
      const barcode = safeStr(product.barcode).trim().toLowerCase();
      if (barcode && !byBarcode.has(barcode)) byBarcode.set(barcode, index);
      const description = safeStr(product.description).trim().toLowerCase();
      if (description && !byDescription.has(description)) byDescription.set(description, index);
    });

    let nextId = nextProductId();
    const stats = {
      totalRows: parsed.rows.length,
      selectedRows: 0,
      added: 0,
      updated: 0,
      skipped: 0,
      errors: 0,
    };
    const importedDepartments = new Set();

    for (const row of parsed.rows) {
      let department = null;
      if (hasField('category')) {
        department = xlsxDepartmentValue(cell(row, 'category'));
        if (selectedDepartments && !selectedDepartments.has(department)) continue;
      }
      stats.selectedRows += 1;
      try {
        const description = xlsxCellText(cell(row, 'description')).trim();
        const salePriceText = xlsxCellText(cell(row, 'sale_price')).trim();
        if (!description) { stats.skipped += 1; continue; }
        if (!salePriceText || salePriceText === '-' || salePriceText === '—') {
          stats.skipped += 1;
          continue;
        }
        const barcode = xlsxBarcodeValue(cell(row, 'barcode')).trim();
        const category = department || 'General';
        const incoming = {
          barcode,
          description,
          sale_mode: normalizeSaleMode(xlsxCellText(cell(row, 'sale_mode'))),
          cost: salesRound(xlsxNumberValue(cell(row, 'cost'))),
          sale_price: salesRound(xlsxNumberValue(cell(row, 'sale_price'))),
          wholesale_price: salesRound(xlsxNumberValue(cell(row, 'wholesale_price'))),
          category,
          inventory_enabled: hasField('stock') || hasField('minimum') || hasField('maximum'),
          allow_points: false,
          points_cost: hasField('points_cost') ? xlsxIntegerValue(cell(row, 'points_cost')) : 0,
          stock: hasField('stock') ? salesRound(xlsxNumberValue(cell(row, 'stock'))) : 0,
          minimum: hasField('minimum') ? salesRound(xlsxNumberValue(cell(row, 'minimum'))) : 0,
          wait_minutes: hasField('wait_minutes') ? xlsxIntegerValue(cell(row, 'wait_minutes')) : 0,
          icon_key: 'general',
          image_path: '',
        };
        if (hasField('maximum')) incoming.maximum = salesRound(xlsxNumberValue(cell(row, 'maximum')));

        const lookupBarcode = barcode.toLowerCase();
        const lookupDescription = description.toLowerCase();
        let existingIndex = -1;
        if (lookupBarcode && byBarcode.has(lookupBarcode)) {
          existingIndex = byBarcode.get(lookupBarcode);
        } else {
          const descriptionIndex = byDescription.get(lookupDescription);
          if (descriptionIndex !== undefined) {
            const candidate = working[descriptionIndex];
            const candidateBarcode = safeStr(candidate.barcode).trim();
            // por descripción solo si el archivo no trae código o el producto
            // existente no tiene código: evita fusionar artículos distintos.
            if (!lookupBarcode || !candidateBarcode) existingIndex = descriptionIndex;
          }
        }

        importedDepartments.add(category);
        if (existingIndex >= 0) {
          if (mode === 'add') { stats.skipped += 1; continue; }
          const existing = working[existingIndex];
          const oldBarcode = safeStr(existing.barcode).trim().toLowerCase();
          const oldDescription = safeStr(existing.description).trim().toLowerCase();
          const mergedRaw = { ...(existing.raw || {}), ...incoming };
          if (!barcode) mergedRaw.barcode = existing.barcode;
          mergedRaw.id = existing.id;
          if (!hasField('maximum') && existing.maximum !== undefined) mergedRaw.maximum = existing.maximum;
          const merged = normalizeProduct(mergedRaw);
          merged.raw = { ...(existing.raw || {}) };
          working[existingIndex] = merged;
          stats.updated += 1;
          if (oldBarcode && oldBarcode !== lookupBarcode) byBarcode.delete(oldBarcode);
          if (oldDescription && oldDescription !== lookupDescription) byDescription.delete(oldDescription);
          if (lookupBarcode) byBarcode.set(lookupBarcode, existingIndex);
          if (lookupDescription) byDescription.set(lookupDescription, existingIndex);
        } else {
          const created = normalizeProduct({ ...incoming, id: nextId });
          nextId += 1;
          created.raw = {};
          working.push(created);
          const createdIndex = working.length - 1;
          if (lookupBarcode) byBarcode.set(lookupBarcode, createdIndex);
          if (lookupDescription) byDescription.set(lookupDescription, createdIndex);
          stats.added += 1;
        }
      } catch (err) {
        stats.errors += 1;
      }
    }

    const categories = state.ventas.categories.slice();
    for (const department of importedDepartments) {
      if (!categories.some((name) => name.toLowerCase() === department.toLowerCase())) {
        categories.push(department);
      }
    }
    if (!categories.some((name) => name.toLowerCase() === 'general')) categories.push('General');
    return { products: working, categories, stats, importedDepartments };
  }

  function xlsxCategoriesPayload(categories) {
    if (state.ventas.categoriesShape === 'objects') {
      return JSON.stringify(categories.map((name) => ({
        ...(state.ventas.categoryMeta[name] || {}),
        name,
      })));
    }
    return JSON.stringify(categories);
  }

  function openXlsxImportDialog() {
    const source = { kind: '', path: '', name: '', dataB64: '' };
    let parsed = null;
    let mapping = {};
    let selectedDepartments = null;
    let departmentColumn = undefined;
    let mode = 'upsert';
    let parsing = false;
    let importing = false;
    let previewTimer = null;
    let bodyRoot = null;

    const fileInput = el('input', {
      class: 'hidden',
      type: 'file',
      accept: '.xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      attrs: { 'aria-hidden': 'true', tabindex: '-1' },
    });
    const pickBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Elegir archivo .xlsx' });
    const fileLabel = el('span', { class: 'cfg-xlsx-file muted', text: 'Ningún archivo elegido' });
    const pathInput = el('input', {
      class: 'input', type: 'text', autocomplete: 'off',
      placeholder: 'Ruta en este equipo, ej. H:\\abarro.xlsx',
      value: safeStr(readStorage(XLSX_LAST_PATH_KEY)),
    });
    const readPathBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Leer ruta' });
    const sheetRow = el('div', { class: 'cfg-xlsx-sheet hidden' });
    const sheetSelect = el('select', { class: 'input cfg-select' });
    sheetRow.append(el('span', { text: 'Hoja:' }), sheetSelect);
    const statusEl = el('p', { class: 'cfg-xlsx-status', attrs: { role: 'status' } });
    const progressWrap = el('div', { class: 'cfg-progress hidden', attrs: { 'aria-hidden': 'true' } });
    const progressBar = el('span');
    progressWrap.appendChild(progressBar);

    // mapeo
    const mappingSection = el('div', { class: 'cfg-xlsx-section hidden' });
    const kpis = el('div', { class: 'cfg-xlsx-kpis' });
    const kpiRows = el('div', { class: 'cfg-xlsx-kpi' }, [
      el('span', { class: 'cfg-xlsx-kpi__value', text: '0' }),
      el('span', { class: 'cfg-xlsx-kpi__label', text: 'filas' }),
    ]);
    const kpiMapped = el('div', { class: 'cfg-xlsx-kpi' }, [
      el('span', { class: 'cfg-xlsx-kpi__value', text: '0' }),
      el('span', { class: 'cfg-xlsx-kpi__label', text: 'columnas mapeadas' }),
    ]);
    const kpiDepartments = el('div', { class: 'cfg-xlsx-kpi' }, [
      el('span', { class: 'cfg-xlsx-kpi__value', text: '0' }),
      el('span', { class: 'cfg-xlsx-kpi__label', text: 'departamentos' }),
    ]);
    kpis.append(kpiRows, kpiMapped, kpiDepartments);

    const mapWrap = el('div', { class: 'cfg-xlsx-map-wrap' });
    const mapTable = el('table', { class: 'cfg-xlsx-map' });
    const mapHead = el('thead', {}, [
      el('tr', {}, [
        el('th', { text: 'Columna del Excel' }),
        el('th', { text: 'Muestra' }),
        el('th', { text: 'Campo destino' }),
      ]),
    ]);
    const mapBody = el('tbody');
    mapTable.append(mapHead, mapBody);
    const mapSelects = new Map();
    mapWrap.appendChild(mapTable);

    const autoBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Volver al mapeo automático' });
    const profileNote = el('p', { class: 'cfg-help', text: '' });
    const validationEl = el('p', { class: 'cfg-xlsx-status', attrs: { role: 'alert' } });

    // departamentos
    const deptSection = el('div', { class: 'cfg-xlsx-section hidden' });
    const deptCount = el('p', { class: 'cfg-help', text: '' });
    const deptList = el('div', { class: 'cfg-xlsx-dept-list' });
    const deptAllBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Todos' });
    const deptNoneBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Ninguno' });
    const deptControls = el('div', { class: 'cfg-xlsx-actions' }, [deptAllBtn, deptNoneBtn]);

    // opciones + estimación
    const optionsSection = el('div', { class: 'cfg-xlsx-section hidden' });
    const modeUpsert = el('input', { type: 'radio', name: 'cfg-xlsx-mode', value: 'upsert', checked: true });
    const modeAdd = el('input', { type: 'radio', name: 'cfg-xlsx-mode', value: 'add' });
    const estimateEl = el('div', { class: 'cfg-xlsx-estimate hidden' });
    const weightWarn = el('div', { class: 'cfg-warn-note hidden' });
    const resultEl = el('div', { class: 'cfg-xlsx-result hidden' });

    const body = el('div', { class: 'cfg-xlsx' }, [
      el('div', { class: 'cfg-xlsx-section' }, [
        el('div', { class: 'cfg-xlsx-section__title', text: '1 · Archivo de origen' }),
        el('div', { class: 'cfg-xlsx-source__row' }, [pickBtn, fileLabel, fileInput]),
        el('div', { class: 'cfg-xlsx-divider', text: 'o' }),
        el('div', { class: 'cfg-xlsx-source__row' }, [pathInput, readPathBtn]),
        el('p', {
          class: 'cfg-help',
          text: 'La ruta se lee en la PC donde corre este panel (host local). También podés elegir el archivo desde el disco.',
        }),
        sheetRow,
        statusEl,
        progressWrap,
      ]),
      mappingSection,
      deptSection,
      optionsSection,
      estimateEl,
      weightWarn,
      resultEl,
    ]);

    mappingSection.append(
      el('div', { class: 'cfg-xlsx-section__title', text: '2 · Mapeo de columnas' }),
      kpis,
      mapWrap,
      el('div', { class: 'cfg-xlsx-actions' }, [autoBtn]),
      profileNote,
      validationEl,
    );

    deptSection.append(
      el('div', { class: 'cfg-xlsx-section__title', text: '3 · Departamentos a importar' }),
      deptCount,
      deptList,
      deptControls,
    );

    optionsSection.append(
      el('div', { class: 'cfg-xlsx-section__title', text: '4 · Cómo importar' }),
      el('div', { class: 'cfg-xlsx-options' }, [
        el('label', { class: 'cfg-xlsx-option' }, [modeUpsert, el('span', { text: 'Agregar nuevos y actualizar existentes (match por código de barras o descripción).' })]),
        el('label', { class: 'cfg-xlsx-option' }, [modeAdd, el('span', { text: 'Solo agregar nuevos: los productos que ya existen se omiten.' })]),
      ]),
    );

    const setStatus = (message, kind) => {
      statusEl.textContent = safeStr(message);
      statusEl.dataset.kind = kind || 'info';
    };
    const setProgress = (percent) => {
      const value = Math.max(0, Math.min(100, Number(percent) || 0));
      progressWrap.classList.toggle('hidden', value <= 0);
      progressBar.style.width = `${value}%`;
    };
    const setSourceDisabled = (disabled) => {
      pickBtn.disabled = disabled;
      readPathBtn.disabled = disabled;
      pathInput.disabled = disabled;
      sheetSelect.disabled = disabled;
    };
    const setBodyDisabled = (disabled) => {
      if (!bodyRoot) return;
      for (const control of bodyRoot.querySelectorAll('button, input, select, textarea')) {
        control.disabled = disabled;
      }
    };

    const mappingValidation = () => {
      if (!parsed) return 'Primero leé un archivo Excel.';
      const columns = xlsxColumns(parsed, mapping);
      if (columns.description === undefined) return 'Falta mapear la columna de descripción (obligatoria).';
      if (columns.sale_price === undefined) return 'Falta mapear la columna de precio de venta (obligatoria).';
      return '';
    };

    const renderSheetSelect = () => {
      clear(sheetSelect);
      const sheets = parsed && parsed.sheets.length ? parsed.sheets : [];
      if (sheets.length <= 1) {
        sheetRow.classList.add('hidden');
        return;
      }
      sheetRow.classList.remove('hidden');
      for (const name of sheets) sheetSelect.appendChild(el('option', { value: name, text: name }));
      sheetSelect.value = parsed.sheet || sheets[0];
    };

    const updateKpis = () => {
      const mappedCount = parsed ? Object.values(mapping).filter(Boolean).length : 0;
      const departments = parsed ? xlsxDepartmentsFor(parsed, mapping) : [];
      kpiRows.querySelector('.cfg-xlsx-kpi__value').textContent = xlsxFormatInt(parsed ? parsed.totalRows : 0);
      kpiMapped.querySelector('.cfg-xlsx-kpi__value').textContent = xlsxFormatInt(mappedCount);
      kpiDepartments.querySelector('.cfg-xlsx-kpi__value').textContent = xlsxFormatInt(departments.length);
    };

    const renderMappingTable = () => {
      clear(mapBody);
      mapSelects.clear();
      if (!parsed) return;
      for (let index = 0; index < parsed.headers.length; index += 1) {
        const header = parsed.headers[index] || `Columna ${index + 1}`;
        const samples = [];
        for (const row of parsed.preview) {
          const value = xlsxCellText(row[index]);
          if (value && !samples.includes(value)) samples.push(value);
          if (samples.length >= 3) break;
        }
        const select = el('select', { class: 'cfg-select', attrs: { 'aria-label': `Campo para ${header}` } });
        const noneOption = el('option', { value: '', text: '— Ignorar —' });
        select.appendChild(noneOption);
        for (const field of parsed.fields) {
          const required = field.key === 'description' || field.key === 'sale_price';
          select.appendChild(el('option', {
            value: field.key,
            text: required ? `${field.label} *` : field.label,
          }));
        }
        select.value = mapping[index] || '';
        select.addEventListener('change', () => {
          if (importing) return;
          const value = select.value || null;
          if (value) {
            for (const [otherIndex, otherSelect] of mapSelects.entries()) {
              if (otherIndex === index) continue;
              if (mapping[otherIndex] === value) {
                mapping[otherIndex] = null;
                otherSelect.value = '';
              }
            }
          }
          mapping[index] = value;
          const columns = xlsxColumns(parsed, mapping);
          if (columns.category !== departmentColumn) {
            departmentColumn = columns.category;
            selectedDepartments = new Set(xlsxDepartmentsFor(parsed, mapping));
            renderDepartmentFilter();
          }
          schedulePreviewRefresh();
        });
        mapSelects.set(index, select);
        const sampleText = samples.length ? samples.join('  ·  ') : '(sin datos)';
        mapBody.appendChild(el('tr', {}, [
          el('td', {}, [
            el('span', { class: 'cfg-xlsx-map__header', text: header || `Columna ${index + 1}` }),
            el('span', { class: 'cfg-muted', text: ` #${index + 1}` }),
          ]),
          el('td', {}, [el('span', { class: 'cfg-xlsx-map__samples', text: sampleText })]),
          el('td', {}, [select]),
        ]));
      }
    };

    const updateMappingNote = (text) => {
      profileNote.textContent = safeStr(text);
      profileNote.classList.toggle('hidden', !text);
    };

    const renderDepartmentFilter = () => {
      clear(deptList);
      if (!parsed || departmentColumn === undefined) {
        deptSection.classList.add('hidden');
        deptCount.textContent = '';
        return;
      }
      deptSection.classList.remove('hidden');
      const departments = xlsxDepartmentsFor(parsed, mapping);
      if (!(selectedDepartments instanceof Set)) selectedDepartments = new Set(departments);
      for (const name of departments) {
        const checkbox = el('input', { type: 'checkbox', checked: selectedDepartments.has(name) });
        checkbox.addEventListener('change', () => {
          if (checkbox.checked) selectedDepartments.add(name);
          else selectedDepartments.delete(name);
          schedulePreviewRefresh();
        });
        deptList.appendChild(el('label', { class: 'cfg-xlsx-dept' }, [checkbox, el('span', { text: name })]));
      }
    };

    const updateSelectedCount = () => {
      if (!parsed) {
        deptCount.textContent = '';
        return;
      }
      const columns = xlsxColumns(parsed, mapping);
      let selectedRows = 0;
      for (const row of parsed.rows) {
        if (columns.category !== undefined && selectedDepartments instanceof Set) {
          const department = xlsxDepartmentValue(row[columns.category]);
          if (!selectedDepartments.has(department)) continue;
        }
        selectedRows += 1;
      }
      const departments = columns.category !== undefined ? xlsxDepartmentsFor(parsed, mapping).length : 0;
      deptCount.textContent = departments
        ? `Se importarán ${xlsxFormatInt(selectedRows)} de ${xlsxFormatInt(parsed.rows.length)} filas (${xlsxFormatInt(departments)} departamentos en el archivo).`
        : `Se importarán ${xlsxFormatInt(selectedRows)} de ${xlsxFormatInt(parsed.rows.length)} filas (sin columna de departamento).`;
      return selectedRows;
    };

    const selectedMode = () => (modeAdd.checked ? 'add' : 'upsert');

    const refreshPreview = () => {
      if (!parsed || !importBtn) return;
      const validation = mappingValidation();
      validationEl.textContent = validation;
      validationEl.dataset.kind = validation ? 'err' : 'info';
      if (validation) {
        estimateEl.classList.add('hidden');
        weightWarn.classList.add('hidden');
        importBtn.disabled = true;
        importBtn.textContent = 'Importar Excel';
        return;
      }
      const selectedRows = updateSelectedCount();
      let model = null;
      try {
        model = xlsxBuildImportModel(parsed, mapping, {
          mode: selectedMode(),
          selectedDepartments: selectedDepartments instanceof Set ? selectedDepartments : null,
        });
      } catch (err) {
        console.error('[cfg] estimación Excel', err);
      }
      if (!model) {
        estimateEl.classList.add('hidden');
        weightWarn.classList.add('hidden');
        importBtn.disabled = true;
        return;
      }
      const json = JSON.stringify(model.products.map((product) => productToRaw(product)));
      const kb = blobSizeKb(json);
      const productsCount = model.products.length;
      estimateEl.classList.remove('hidden');
      clear(estimateEl);
      estimateEl.append(
        el('span', {}, [
          'Catálogo resultante: ',
          el('strong', { text: xlsxFormatInt(productsCount) }),
          ' productos · ~',
          el('strong', { text: `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB` }),
        ]),
        el('span', { class: 'muted', text: `Se procesarán ${xlsxFormatInt(selectedRows || model.stats.selectedRows)} filas.` }),
      );
      const tooHeavy = kb > XLSX_MAX_RECOMMENDED_KB;
      weightWarn.classList.toggle('hidden', !tooHeavy);
      if (tooHeavy) {
        weightWarn.textContent = `El catálogo completo viaja en cada consulta de configuración (~${Math.round(kb)} KB). Conviene importar solo los departamentos que se venden en el cyber.`;
      }
      importBtn.disabled = false;
      const importableRows = selectedRows !== undefined ? selectedRows : model.stats.selectedRows;
      importBtn.textContent = importableRows > 0 ? `Importar ${xlsxFormatInt(importableRows)} filas` : 'Importar Excel';
      if (importableRows === 0) importBtn.disabled = true;
    };

    const schedulePreviewRefresh = () => {
      if (previewTimer) window.clearTimeout(previewTimer);
      previewTimer = window.setTimeout(() => {
        previewTimer = null;
        if (parsed) refreshPreview();
      }, 160);
    };

    const showResults = (model, kb) => {
      const stats = model.stats;
      clear(resultEl);
      resultEl.classList.remove('hidden');
      resultEl.append(
        el('strong', {
          text: `Importación completada: ${xlsxFormatInt(stats.added)} agregados · ${xlsxFormatInt(stats.updated)} actualizados · ${xlsxFormatInt(stats.skipped)} omitidos · ${xlsxFormatInt(stats.errors)} errores.`,
        }),
        el('span', {
          text: `Catálogo resultante: ${xlsxFormatInt(model.products.length)} productos · ~${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB.`,
        }),
      );
    };

    const applyParsed = (raw) => {
      parsed = xlsxNormalizeParse(raw);
      if (!parsed.ok) throw new Error('El host devolvió ok=false al leer el archivo.');
      if (!parsed.headers.length || !parsed.rows.length) {
        throw new Error('La hoja no tiene filas de datos para importar.');
      }
      // una lectura nueva reinicia el estado visual de importación anterior
      resultEl.classList.add('hidden');
      weightWarn.classList.add('hidden');
      estimateEl.classList.add('hidden');
      if (cancelBtn) cancelBtn.textContent = 'Cancelar';
      mapping = { ...parsed.hostMapping };
      let rememberedNote = '';
      const profile = loadXlsxMappingProfile(parsed.headers);
      if (profile) {
        const fromProfile = xlsxMappingFromProfile(profile.mapping, parsed);
        if (Object.keys(fromProfile).length) {
          mapping = fromProfile;
          rememberedNote = 'Se aplicó el mapeo recordado para estos encabezados.';
        }
      }
      departmentColumn = xlsxColumns(parsed, mapping).category;
      selectedDepartments = new Set(xlsxDepartmentsFor(parsed, mapping));
      updateMappingNote(rememberedNote);
      renderSheetSelect();
      renderMappingTable();
      updateKpis();
      renderDepartmentFilter();
      mappingSection.classList.remove('hidden');
      optionsSection.classList.remove('hidden');
      mappingSection.hidden = false;
      optionsSection.hidden = false;
      const warnings = parsed.warnings.slice(0, 3);
      setStatus(
        `Archivo leído: ${xlsxFormatInt(parsed.totalRows)} filas, ${xlsxFormatInt(parsed.headers.length)} columnas${parsed.sheet ? ` (hoja “${parsed.sheet}”)` : ''}.${warnings.length ? ` Avisos: ${warnings.join(' ')}` : ''}`,
        warnings.length ? 'info' : 'ok',
      );
      setProgress(100);
      refreshPreview();
      if (importBtn) {
        importBtn.dataset.alwaysDisabled = '';
        importBtn.disabled = Boolean(mappingValidation());
      }
      window.setTimeout(() => setProgress(0), 900);
    };

    const parseSource = async (sheetName) => {
      if (parsing || importing) return;
      if (!source.kind) {
        setStatus('Elegí un archivo .xlsx o escribí una ruta primero.', 'err');
        return;
      }
      parsing = true;
      setSourceDisabled(true);
      setStatus('Leyendo el archivo…', 'info');
      setProgress(25);
      const payload = source.kind === 'path'
        ? { path: source.path }
        : { name: source.name, data_b64: source.dataB64 };
      if (sheetName) payload.sheet = sheetName;
      try {
        const raw = await ctx.api.native('/native/xlsx/parse', payload, 'POST');
        applyParsed(raw);
        if (source.kind === 'path') writeStorage(XLSX_LAST_PATH_KEY, source.path);
      } catch (err) {
        console.error('[cfg] xlsx parse', err);
        parsed = null;
        mapping = {};
        mapBody && clear(mapBody);
        mapSelects.clear();
        mappingSection.classList.add('hidden');
        deptSection.classList.add('hidden');
        optionsSection.classList.add('hidden');
        estimateEl.classList.add('hidden');
        weightWarn.classList.add('hidden');
        setProgress(0);
        setStatus(describeError(err, 'No se pudo leer el archivo Excel.'), 'err');
        if (importBtn) importBtn.disabled = true;
      } finally {
        parsing = false;
        setSourceDisabled(false);
      }
    };

    const resetToAutomatic = () => {
      if (!parsed || importing) return;
      mapping = { ...parsed.hostMapping };
      departmentColumn = xlsxColumns(parsed, mapping).category;
      selectedDepartments = new Set(xlsxDepartmentsFor(parsed, mapping));
      updateMappingNote('Mapeo automático del host restaurado.');
      renderMappingTable();
      renderDepartmentFilter();
      updateKpis();
      refreshPreview();
    };

    autoBtn.addEventListener('click', resetToAutomatic);
    deptAllBtn.addEventListener('click', () => {
      if (!parsed || importing) return;
      selectedDepartments = new Set(xlsxDepartmentsFor(parsed, mapping));
      renderDepartmentFilter();
      refreshPreview();
    });
    deptNoneBtn.addEventListener('click', () => {
      if (!parsed || importing) return;
      selectedDepartments = new Set();
      renderDepartmentFilter();
      refreshPreview();
    });
    modeUpsert.addEventListener('change', () => { mode = 'upsert'; schedulePreviewRefresh(); });
    modeAdd.addEventListener('change', () => { mode = 'add'; schedulePreviewRefresh(); });

    pickBtn.addEventListener('click', () => { if (!parsing && !importing) fileInput.click(); });
    fileInput.addEventListener('change', async () => {
      if (parsing || importing) return;
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      fileLabel.textContent = file.name;
      setStatus('Leyendo el archivo elegido…', 'info');
      setProgress(15);
      try {
        const base64 = await readFileAsBase64(file);
        source.kind = 'file';
        source.name = file.name;
        source.dataB64 = base64;
        source.path = '';
        await parseSource();
      } catch (err) {
        console.error('[cfg] leer xlsx', err);
        setStatus(describeError(err, 'No se pudo leer el archivo elegido.'), 'err');
        setProgress(0);
      } finally {
        fileInput.value = '';
      }
    });
    readPathBtn.addEventListener('click', () => {
      if (parsing || importing) return;
      const value = pathInput.value.trim();
      if (!value) {
        setStatus('Escribí la ruta completa del archivo .xlsx.', 'err');
        pathInput.focus();
        return;
      }
      source.kind = 'path';
      source.path = value;
      source.name = '';
      source.dataB64 = '';
      fileLabel.textContent = value;
      parseSource();
    });
    sheetSelect.addEventListener('change', () => {
      if (parsing || importing || !source.kind) return;
      parseSource(sheetSelect.value);
    });

    let dialog = null;
    let importBtn = null;
    let cancelBtn = null;

    const runImport = async () => {
      const validation = mappingValidation();
      if (validation) {
        setStatus(validation, 'err');
        return;
      }
      const columns = xlsxColumns(parsed, mapping);
      const departmentsSelection = columns.category !== undefined
        ? (selectedDepartments instanceof Set ? selectedDepartments : new Set())
        : null;
      if (departmentsSelection && departmentsSelection.size === 0) {
        setStatus('Elegí al menos un departamento para importar.', 'err');
        return;
      }
      if (importing) return;
      importing = true;
      let success = false;
      resultEl.classList.add('hidden');
      setBodyDisabled(true);
      if (importBtn) importBtn.disabled = true;
      setStatus('Preparando importación…', 'info');
      setProgress(30);
      await new Promise((resolve) => setTimeout(resolve, 40));
      try {
        const model = xlsxBuildImportModel(parsed, mapping, {
          mode: selectedMode(),
          selectedDepartments: departmentsSelection,
        });
        if (model.stats.added === 0 && model.stats.updated === 0) {
          setStatus('No quedó ninguna fila para importar (revisá el mapeo y los departamentos).', 'err');
          setProgress(0);
          return;
        }
        const productsJson = JSON.stringify(model.products.map((product) => productToRaw(product)));
        const categoriesJson = xlsxCategoriesPayload(model.categories);
        const kb = blobSizeKb(productsJson);
        setStatus(`Guardando ${xlsxFormatInt(model.products.length)} productos en la configuración…`, 'info');
        setProgress(70);
        const items = {
          sales_products_json: productsJson,
          sales_categories_json: categoriesJson,
        };
        const response = await ctx.api.post('/config/bulk', { items });
        const saved = response && typeof response === 'object' ? response : {};
        for (const [key, value] of Object.entries(items)) {
          state.cfg[key] = safeStr(Object.prototype.hasOwnProperty.call(saved, key) ? saved[key] : value);
        }
        state.ventas.products = model.products;
        state.ventas.categories = model.categories;
        state.ventas.snapshots = { ...ventasSerialize() };
        state.ventas.dirty = false;
        renderCategoriasVentas();
        renderVentasTable();
        refreshVentasDirty();
        saveXlsxMappingProfile(parsed.headers, mapping);
        setProgress(100);
        setStatus('Importación completada.', 'ok');
        showResults(model, kb);
        if (importBtn) {
          importBtn.dataset.alwaysDisabled = '1';
          importBtn.disabled = true;
          importBtn.textContent = 'Importado';
        }
        if (cancelBtn) cancelBtn.textContent = 'Cerrar';
        success = true;
        toast(ctx, `Excel importado: ${model.stats.added} agregados, ${model.stats.updated} actualizados.`, 'ok');
      } catch (err) {
        console.error('[cfg] importar xlsx', err);
        setProgress(0);
        setStatus(describeError(err, 'No se pudo importar el catálogo desde Excel.'), 'err');
        toast(ctx, describeError(err, 'No se pudo importar el catálogo desde Excel.'), 'err');
        if (importBtn) importBtn.disabled = false;
      } finally {
        importing = false;
        setBodyDisabled(false);
        if (importBtn) {
          if (importBtn.dataset.alwaysDisabled === '1') importBtn.disabled = true;
          else if (!success) importBtn.disabled = false;
        }
      }
    };

    dialog = openDialog({
      title: 'Importar catálogo desde Excel (.xlsx)',
      subtitle: 'Leé el archivo, revisá el mapeo de columnas y elegí qué departamentos importar. El mapeo se recuerda para la próxima vez.',
      width: 980,
      build: (bodyEl) => {
        bodyRoot = bodyEl;
        bodyEl.appendChild(body);
      },
      actions: [
        {
          label: 'Cancelar',
          onClick: (close) => {
            if (importing) { setStatus('Esperá a que termine la importación…', 'info'); return false; }
            close(false);
          },
        },
        {
          label: 'Importar Excel',
          kind: 'primary',
          onClick: async () => {
            await runImport();
            return false; // se mantiene abierto para mostrar el resumen
          },
        },
      ],
    });
    cancelBtn = dialog.buttons[0];
    importBtn = dialog.buttons[1];
    if (importBtn) importBtn.disabled = true;
  }

  async function exportXlsxCatalog(button) {
    if (xlsxExporting) return;
    if (!state.ventas.products.length) {
      toast(ctx, 'No hay productos en el catálogo para exportar.', 'info');
      return;
    }
    xlsxExporting = true;
    const previousLabel = button ? button.textContent : 'Exportar Excel';
    if (button) {
      button.disabled = true;
      button.textContent = 'Generando…';
    }
    try {
      const products = state.ventas.products.map((product) => productToRaw(product));
      const response = await ctx.api.native('/native/xlsx/build', { products, sheet: 'Sheet1' }, 'POST');
      const data = response && typeof response === 'object' ? response : {};
      if (data.ok === false || !data.data_b64) {
        throw new Error(safeStr(data.error) || 'El host no devolvió el archivo generado.');
      }
      const fileName = `catalogo_ventas_${fileStamp().slice(0, 8)}.xlsx`;
      const okDownload = downloadBytes(
        base64ToBytes(data.data_b64),
        fileName,
        safeStr(data.mime) || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      if (!okDownload) throw new Error('El navegador no pudo iniciar la descarga.');
      toast(ctx, `Catálogo exportado: ${products.length} productos.`, 'ok');
    } catch (err) {
      console.error('[cfg] exportar xlsx', err);
      toast(ctx, describeError(err, 'No se pudo generar el archivo Excel.'), 'err');
    } finally {
      xlsxExporting = false;
      if (button) {
        button.disabled = false;
        button.textContent = previousLabel || 'Exportar Excel';
      }
    }
  }

  /* ── wiring de la pestaña Ventas ── */

  if (ventasRefs.search) {
    ventasRefs.search.addEventListener('input', () => {
      state.ventas.search = ventasRefs.search.value || '';
      renderVentasTable();
    });
  }
  if (ventasRefs.filter) {
    ventasRefs.filter.addEventListener('change', () => {
      state.ventas.filterCategory = ventasRefs.filter.value || '';
      renderVentasTable();
    });
  }
  q('#cfg-ventas-new') && q('#cfg-ventas-new').addEventListener('click', () => openProductDialog(null));
  ventasRefs.del && ventasRefs.del.addEventListener('click', () => {
    const selected = state.ventas.products.find((product) => String(product.id) === String(state.ventas.selectedId));
    if (selected) deleteProducts([selected]);
  });
  q('#cfg-ventas-demo') && q('#cfg-ventas-demo').addEventListener('click', () => importDemoProducts());
  q('#cfg-ventas-export') && q('#cfg-ventas-export').addEventListener('click', () => exportProductsCsv());
  q('#cfg-ventas-import') && q('#cfg-ventas-import').addEventListener('click', () => {
    if (ventasRefs.csvInput) ventasRefs.csvInput.click();
  });
  ventasRefs.csvInput && ventasRefs.csvInput.addEventListener('change', () => {
    const file = ventasRefs.csvInput.files && ventasRefs.csvInput.files[0];
    ventasRefs.csvInput.value = '';
    if (file) importCsvFile(file);
  });
  q('#cfg-ventas-kiosk') && q('#cfg-ventas-kiosk').addEventListener('click', () => openKioskDialog());
  q('#cfg-ventas-ticket') && q('#cfg-ventas-ticket').addEventListener('click', () => openTicketDialog());
  q('#cfg-ventas-categories') && q('#cfg-ventas-categories').addEventListener('click', () => openCategoriesDialog());
  q('#cfg-ventas-import-xlsx') && q('#cfg-ventas-import-xlsx').addEventListener('click', () => openXlsxImportDialog());
  const exportXlsxBtn = q('#cfg-ventas-export-xlsx');
  exportXlsxBtn && exportXlsxBtn.addEventListener('click', () => exportXlsxCatalog(exportXlsxBtn));

  /* ── botones globales ── */
  q('#cfg-reload') && q('#cfg-reload').addEventListener('click', async () => {
    if (state.ventas.dirty) {
      const confirmed = await confirmAction(ctx, {
        title: 'Descartar cambios de Ventas',
        text: 'Hay cambios sin guardar en el catálogo de ventas. Si recargás la configuración, se pierden. ¿Continuar?',
        ok: 'Recargar y descartar',
        cancel: 'Cancelar',
      });
      if (!confirmed) return;
    }
    loadConfig();
  });
  q('#cfg-error-retry') && q('#cfg-error-retry').addEventListener('click', () => loadConfig());

  /* ── arranque ── */
  renderCurrencyOptions('MXN');
  const initialTab = params && typeof params.tab === 'string' && TABS.includes(params.tab)
    ? params.tab
    : 'negocio';
  activateTab(initialTab);
  refreshSaveButtons();
  await Promise.all([loadConfig(), loadUsers()]);
  activateTab(state.activeTab);
  updatePreview();

  /* ── limpieza ── */
  return function cleanup() {
    state.alive = false;
    for (const { input, handler } of inputListeners) {
      input.removeEventListener('input', handler);
      input.removeEventListener('change', handler);
    }
    inputListeners.length = 0;
    // desmontar los módulos externos (Cliente / Impresión) si llegaron a montarse
    for (const clave of ['modCliente', 'modImpresion', 'modRespaldos']) {
      const mod = state[clave];
      if (mod && typeof mod.cleanup === 'function') {
        try { mod.cleanup(); } catch (err) { console.warn('[cfg] cleanup módulo', clave, err); }
      }
      state[clave] = null;
    }
    // los listeners de elementos dentro de root mueren con el DOM; cerramos
    // cualquier diálogo abierto para no dejar overlays ni listeners globales.
    for (const closeDialog of Array.from(OPEN_DIALOGS)) {
      try { closeDialog(false); } catch (err) { console.warn('[cfg] cerrar diálogo', err); }
    }
    OPEN_DIALOGS.clear();
    releaseAllDownloadUrls();
  };
}

/* ─────────────────────────── helpers de error ────────────────────────────── */

function applyCurrencyToFormatter(ctx, code) {
  const value = safeStr(code).toUpperCase();
  if (!/^[A-Z]{3}$/.test(value)) return;
  try {
    const fmt = ctx && ctx.fmt;
    if (fmt && typeof fmt.setCurrency === 'function') fmt.setCurrency(value);
  } catch (err) {
    console.warn('[cfg] no se pudo ajustar la moneda del formateador', err);
  }
}

function describeError(err, fallback) {
  if (!err) return fallback;
  const status = err.status ? ` (${err.status})` : '';
  const detail = typeof err.detail === 'string' ? err.detail : (err.message || '');
  if (detail) return `${detail}${status}`;
  return `${fallback}${status}`;
}

/* ═══════════════════════ helpers de Ventas (módulo) ═══════════════════════ */

function salesNum(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function salesRound(value, decimals = 2) {
  const numeric = salesNum(value, 0);
  const factor = 10 ** decimals;
  return Math.round((numeric + Number.EPSILON) * factor) / factor;
}

function salesParseNumber(value) {
  if (typeof value === 'number') return value;
  let text = safeStr(value).trim().replace(/\s+/g, '').replace(/[^\d.,-]/g, '');
  if (!text) return NaN;
  const lastComma = text.lastIndexOf(',');
  const lastDot = text.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    if (lastComma > lastDot) text = text.replace(/\./g, '').replace(/,/g, '.');
    else text = text.replace(/,/g, '');
  } else if (lastComma >= 0) {
    text = text.replace(/,/g, '.');
  }
  return Number(text);
}

function salesBool(value, fallback = false) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const text = safeStr(value).trim().toLowerCase();
  if (!text) return fallback;
  if (['1', 'true', 'si', 'sí', 'yes', 'x', 'verdadero', 'activo', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'nada', 'off', 'inactivo'].includes(text)) return false;
  return fallback;
}

function clampInteger(value, min, max, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(numeric)));
}

function normalizeLockscreenLogin(value) {
  let raw = value;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch (err) { raw = null; }
  }
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const title = (key, fallback) => (
    typeof source[key] === 'string'
      ? source[key].trim().slice(0, 80)
      : fallback
  );
  return {
    client: source.client === undefined ? LOCKSECOND_LOGIN_DEFAULTS.client : salesBool(source.client, true),
    admin: source.admin === undefined ? LOCKSECOND_LOGIN_DEFAULTS.admin : salesBool(source.admin, true),
    guest: source.guest === undefined ? LOCKSECOND_LOGIN_DEFAULTS.guest : salesBool(source.guest, false),
    guest_minutes: clampInteger(
      source.guest_minutes,
      5,
      240,
      LOCKSECOND_LOGIN_DEFAULTS.guest_minutes,
    ),
    client_title: title('client_title', LOCKSECOND_LOGIN_DEFAULTS.client_title),
    admin_title: title('admin_title', LOCKSECOND_LOGIN_DEFAULTS.admin_title),
    guest_title: title('guest_title', LOCKSECOND_LOGIN_DEFAULTS.guest_title),
    show_pinpad: source.show_pinpad === undefined
      ? LOCKSECOND_LOGIN_DEFAULTS.show_pinpad
      : salesBool(source.show_pinpad, true),
  };
}

function serializeLockscreenLogin(form) {
  const minutes = safeStr(form && form.guest_minutes).trim();
  return JSON.stringify({
    client: Boolean(form && form.client),
    admin: Boolean(form && form.admin),
    guest: Boolean(form && form.guest),
    guest_minutes: /^\d+$/.test(minutes) ? Number(minutes) : minutes,
    client_title: safeStr(form && form.client_title).trim().slice(0, 80),
    admin_title: safeStr(form && form.admin_title).trim().slice(0, 80),
    guest_title: safeStr(form && form.guest_title).trim().slice(0, 80),
    show_pinpad: Boolean(form && form.show_pinpad),
  });
}

function normalizeSaleMode(value) {
  const text = safeStr(value).trim();
  if (!text) return SALE_MODES[0];
  const lower = text.toLowerCase();
  const exact = SALE_MODES.find((mode) => mode.toLowerCase() === lower);
  if (exact) return exact;
  if (/(granel|peso|weight)/.test(lower)) return 'A granel';
  if (/(paquete|kit)/.test(lower)) return 'Como paquete (kit)';
  if (/(unidad|pza|pieza|unit|piece)/.test(lower)) return 'Por unidad/pza';
  return text; // valor desconocido: se conserva
}

function saleModeOptions(current) {
  const values = SALE_MODES.slice();
  const value = safeStr(current).trim();
  if (value && !values.includes(value)) values.push(value);
  return values.map((mode) => el('option', { value: mode, text: mode }));
}

function normalizeCardSize(value) {
  const text = safeStr(value).trim().toLowerCase();
  if (['compact', 'compacto', 'pequeño', 'pequeno', 'small'].includes(text)) return 'compact';
  if (['large', 'grande', 'big'].includes(text)) return 'large';
  if (['manual', 'personalizado'].includes(text)) return 'manual';
  return 'medium';
}

function normalizeKioskLayout(value) {
  const text = safeStr(value).trim().toLowerCase();
  if (text === 'list' || text === 'lista') return 'list';
  return 'grid';
}

function normalizeTicketWidth(...values) {
  for (const value of values) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric >= 80 ? 80 : 58;
  }
  return 58;
}

function normalizeIconKey(value) {
  const text = safeStr(value).trim();
  return text || 'general';
}

function iconOptionsFor(current) {
  const options = ICON_OPTIONS.slice();
  const value = safeStr(current).trim();
  if (value && !options.some((option) => option.value === value)) {
    options.push({ value, label: `${value} (actual)` });
  }
  return options.map((option) => el('option', { value: option.value, text: option.label }));
}

function markupFromPrices(cost, sale) {
  const costValue = salesNum(cost, 0);
  const saleValue = salesNum(sale, 0);
  return costValue > 0 ? salesRound((saleValue / costValue - 1) * 100, 1) : 0;
}

function jsonParseLoose(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'string') {
    try { return JSON.parse(raw); } catch (err) { return null; }
  }
  return raw;
}

function jsonList(raw) {
  const value = jsonParseLoose(raw);
  if (!Array.isArray(value)) return [];
  return value.filter((item) => item && typeof item === 'object' && !Array.isArray(item));
}

function jsonDict(raw) {
  const value = jsonParseLoose(raw);
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function parseCategoriesRaw(raw) {
  const value = jsonParseLoose(raw);
  const names = [];
  const meta = {};
  const pushName = (name) => {
    const text = safeStr(name).trim();
    if (!text) return;
    if (!names.some((item) => item.toLowerCase() === text.toLowerCase())) names.push(text);
  };
  if (Array.isArray(value)) {
    let objects = 0;
    for (const item of value) {
      if (typeof item === 'string') {
        pushName(item);
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        objects += 1;
        const name = safeStr(item.name || item.category);
        pushName(name);
        if (name) {
          const copy = { ...item };
          delete copy.name;
          delete copy.category;
          meta[safeStr(name)] = copy;
        }
      }
    }
    return { names, meta, shape: objects > 0 ? 'objects' : 'strings' };
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      pushName(key);
      if (item && typeof item === 'object') meta[safeStr(key)] = { ...item };
    }
    return { names, meta, shape: 'objects' };
  }
  return { names, meta, shape: 'strings' };
}

function normalizeProduct(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const id = source.id !== undefined && source.id !== null && source.id !== '' ? source.id : null;
  return {
    id,
    raw: source,
    barcode: safeStr(source.barcode),
    description: safeStr(source.description || source.name),
    sale_mode: normalizeSaleMode(source.sale_mode),
    cost: salesRound(source.cost),
    sale_price: salesRound(source.sale_price !== undefined ? source.sale_price : source.price),
    wholesale_price: salesRound(source.wholesale_price),
    margin_percent: source.margin_percent !== undefined && source.margin_percent !== null
      ? salesRound(Math.max(0, salesNum(source.margin_percent, 20)))
      : (salesNum(source.cost, 0) > 0 && salesNum(source.sale_price !== undefined ? source.sale_price : source.price, 0) > 0
        ? markupFromPrices(source.cost, source.sale_price !== undefined ? source.sale_price : source.price)
        : 20),
    category: safeStr(source.category) || 'General',
    inventory_enabled: salesBool(source.inventory_enabled, true),
    allow_points: salesBool(source.allow_points, false),
    points_cost: Math.max(0, Math.trunc(salesNum(source.points_cost, 0))),
    stock: salesRound(source.stock),
    minimum: salesRound(source.minimum),
    maximum: normalizeOptionalQuantity(source.maximum),
    wait_minutes: Math.max(0, Math.trunc(salesNum(source.wait_minutes, 0))),
    icon_key: normalizeIconKey(source.icon_key),
    image_path: safeStr(source.image_path),
  };
}

function productToRaw(product) {
  const base = product && product.raw && typeof product.raw === 'object' ? { ...product.raw } : {};
  const merged = {
    ...base,
    id: product.id,
    barcode: safeStr(product.barcode),
    description: safeStr(product.description),
    sale_mode: normalizeSaleMode(product.sale_mode),
    cost: salesRound(product.cost),
    sale_price: salesRound(product.sale_price),
    wholesale_price: salesRound(product.wholesale_price),
    margin_percent: salesRound(Math.max(0, salesNum(product.margin_percent, 20))),
    category: safeStr(product.category) || 'General',
    inventory_enabled: Boolean(product.inventory_enabled),
    allow_points: Boolean(product.allow_points),
    points_cost: Math.max(0, Math.trunc(salesNum(product.points_cost, 0))),
    stock: salesRound(product.stock),
    minimum: salesRound(product.minimum),
    wait_minutes: Math.max(0, Math.trunc(salesNum(product.wait_minutes, 0))),
    icon_key: normalizeIconKey(product.icon_key),
    image_path: safeStr(product.image_path),
  };
  // `maximum` no está en el formulario Qt pero el Excel lo exporta: se conserva
  // si el producto lo trae (los importados) y nunca se inventa en los nuevos.
  const maximum = normalizeOptionalQuantity(product.maximum);
  if (maximum !== undefined) merged.maximum = maximum;
  // se conservan los alias de datos viejos (name/price) sincronizados
  if (Object.prototype.hasOwnProperty.call(merged, 'name')) merged.name = merged.description;
  if (Object.prototype.hasOwnProperty.call(merged, 'price')) merged.price = merged.sale_price;
  return merged;
}

function normalizeCsvHeader(value) {
  return safeStr(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function detectCsvSeparator(text) {
  const firstLine = safeStr(text).split(/\r?\n/, 1)[0] || '';
  const semicolons = (firstLine.match(/;/g) || []).length;
  const commas = (firstLine.match(/,/g) || []).length;
  return semicolons >= commas ? ';' : ',';
}

function parseCsvText(text, separator) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const content = safeStr(text);
  for (let i = 0; i < content.length; i += 1) {
    const char = content[i];
    if (inQuotes) {
      if (char === '"') {
        if (content[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') { inQuotes = true; continue; }
    if (char === separator) { row.push(field); field = ''; continue; }
    if (char === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    if (char === '\r') continue;
    field += char;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function csvEscape(value, separator) {
  const text = safeStr(value);
  if (text.includes(separator) || text.includes('"') || /[\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/* URLs de descarga creadas (se revocan al limpiar la pantalla). */
const PENDING_DOWNLOAD_URLS = new Set();

function trackDownloadUrl(url) {
  if (!url) return url;
  PENDING_DOWNLOAD_URLS.add(url);
  return url;
}

function releaseDownloadUrl(url) {
  if (!url) return;
  PENDING_DOWNLOAD_URLS.delete(url);
  try { URL.revokeObjectURL(url); } catch (err) { /* ya revocada */ }
}

function releaseAllDownloadUrls() {
  for (const url of Array.from(PENDING_DOWNLOAD_URLS)) releaseDownloadUrl(url);
  PENDING_DOWNLOAD_URLS.clear();
}

function triggerDownload(text, filename, mime) {
  try {
    const blob = new Blob([text], { type: mime || 'text/csv;charset=utf-8;' });
    const url = trackDownloadUrl(URL.createObjectURL(blob));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => releaseDownloadUrl(url), 4000);
  } catch (err) {
    console.warn('[cfg] no se pudo descargar el archivo', err);
  }
}

function downloadBytes(bytes, filename, mime) {
  try {
    const blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
    const url = trackDownloadUrl(URL.createObjectURL(blob));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => releaseDownloadUrl(url), 10_000);
    return true;
  } catch (err) {
    console.warn('[cfg] no se pudo descargar el .xlsx', err);
    return false;
  }
}

function base64ToBytes(base64) {
  const clean = safeStr(base64).replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    try {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('No se pudo leer el archivo elegido.'));
      reader.onload = () => resolve(safeStr(reader.result).replace(/^data:[^;]+;base64,/, ''));
      reader.readAsDataURL(file);
    } catch (err) {
      reject(err);
    }
  });
}

function blobSizeKb(text) {
  try {
    return new Blob([text]).size / 1024;
  } catch (err) {
    try { return new TextEncoder().encode(String(text)).length / 1024; } catch (err2) { return 0; }
  }
}

/* ───────────────────────── Excel: mapeo y conversión ────────────────────── */

function normalizeOptionalQuantity(value) {
  if (value === undefined || value === null) return undefined;
  const text = safeStr(value).trim();
  if (!text || text === '-' || text === '—') return undefined;
  const numeric = salesParseNumber(text);
  return Number.isFinite(numeric) ? salesRound(numeric) : undefined;
}

function xlsxCellText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value).trim();
}

function xlsxNumberValue(value) {
  const text = xlsxCellText(value).trim();
  if (!text) return 0;
  const lower = text.toLowerCase();
  if (['-', '—', 'n/a', 'na', 's/n', 'sin existencia'].includes(lower)) return 0;
  const numeric = salesParseNumber(text);
  return Number.isFinite(numeric) ? numeric : 0;
}

function xlsxIntegerValue(value) {
  const numeric = xlsxNumberValue(value);
  return Math.max(0, Math.trunc(Number.isFinite(numeric) ? numeric : 0));
}

function xlsxBarcodeValue(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) ? String(value) : String(Math.trunc(value));
  }
  return xlsxCellText(value);
}

function xlsxDepartmentValue(value) {
  const text = xlsxCellText(value).trim();
  if (!text) return 'General';
  const lower = text.toLowerCase();
  if (DEPARTMENT_PLACEHOLDERS.has(lower)) return 'General';
  return text;
}

function xlsxMappingSignature(headers) {
  return `v1:${headers.map((header) => normalizeCsvHeader(header)).join('|')}`;
}

function readStorage(key) {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch (err) {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, value);
  } catch (err) {
    console.warn('[cfg] no se pudo guardar en localStorage', err);
  }
}

function loadXlsxMappingProfile(headers) {
  const raw = readStorage(XLSX_MAPPING_STORAGE_KEY);
  if (!raw) return null;
  try {
    const all = JSON.parse(raw);
    const signature = xlsxMappingSignature(headers);
    const profile = all && all[signature];
    if (!profile || typeof profile !== 'object' || !profile.mapping) return null;
    return { mapping: profile.mapping, savedAt: profile.savedAt || '' };
  } catch (err) {
    return null;
  }
}

function saveXlsxMappingProfile(headers, mapping) {
  const signature = xlsxMappingSignature(headers);
  let all = {};
  try {
    const raw = readStorage(XLSX_MAPPING_STORAGE_KEY);
    all = raw ? JSON.parse(raw) : {};
    if (!all || typeof all !== 'object' || Array.isArray(all)) all = {};
  } catch (err) {
    all = {};
  }
  all[signature] = { mapping: { ...mapping }, savedAt: new Date().toISOString() };
  const entries = Object.entries(all)
    .sort((a, b) => String((b[1] && b[1].savedAt) || '').localeCompare(String((a[1] && a[1].savedAt) || '')))
    .slice(0, XLSX_MAX_PROFILES);
  const trimmed = {};
  for (const [key, value] of entries) trimmed[key] = value;
  writeStorage(XLSX_MAPPING_STORAGE_KEY, JSON.stringify(trimmed));
}

function fileStamp() {
  const date = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`;
}

function fileNameOf(path) {
  const text = safeStr(path).trim();
  if (!text) return '';
  const parts = text.split(/[\\/]/);
  return parts[parts.length - 1] || text;
}
function isLocalAbsolutePath(value) {
  const text = safeStr(value).trim();
  return /^[A-Za-z]:[\\/]/.test(text) || /^\\\\/.test(text);
}

function stripLocalOrigin(value) {
  const text = safeStr(value).trim();
  const match = text.match(/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(\/.*)$/i);
  return match ? match[1] : text;
}

function normalizeStaticMediaPath(value, fallbackPrefix = '/static/media/') {
  let text = stripLocalOrigin(value).replace(/\\/g, '/').trim();
  if (!text) return '';
  if (/^(data:|blob:)/i.test(text)) return text;
  if (/^https?:\/\//i.test(text)) {
    try { text = new URL(text).pathname; } catch (_err) { return ''; }
  }
  if (/^[A-Za-z]:\//.test(text) || text.startsWith('//')) return '';
  if (text.startsWith('/static/')) return text;
  if (text.startsWith('static/')) return `/${text}`;
  if (text.startsWith('/media/')) return `/static${text}`;
  if (text.startsWith('media/')) return `/static/${text}`;
  return `${fallbackPrefix}${text.replace(/^\/+/, '')}`;
}

function normalizeProductImagePath(value) {
  const text = stripLocalOrigin(value).replace(/\\/g, '/').trim();
  if (!text) return '';
  if (/^(data:|blob:)/i.test(text)) return text;
  if (/^[A-Za-z]:\//.test(text) || text.startsWith('//')) return '';
  if (/^https?:\/\//i.test(text)) {
    try {
      const pathname = new URL(text).pathname;
      return pathname.startsWith('/static/products/') ? `products/${pathname.slice('/static/products/'.length)}` : '';
    } catch (_err) { return ''; }
  }
  if (text.startsWith('/static/products/')) return `products/${text.slice('/static/products/'.length)}`;
  if (text.startsWith('static/products/')) return text.slice('static/'.length);
  if (text.startsWith('/products/')) return text.slice(1);
  if (text.startsWith('products/')) return text;
  const file = text.split('/').filter(Boolean).pop() || '';
  return file ? `products/${file}` : '';
}

/** URL pública de una imagen de artículo: acepta data:, http(s), /static/... o ruta relativa. */
function productImageUrl(path) {
  let text = stripLocalOrigin(path).replace(/\\/g, '/').trim();
  if (!text || isLocalAbsolutePath(text)) return '';
  if (/^(data:|blob:)/i.test(text)) return text;
  if (/^https?:\/\//i.test(text)) {
    try { text = new URL(text).pathname; } catch (_err) { return ''; }
  }
  if (text.startsWith('/static/products/')) return text;
  if (text.startsWith('static/products/')) return `/${text}`;
  if (text.startsWith('/products/')) return `/static${text}`;
  if (text.startsWith('products/')) return `/static/${text}`;
  if (text.startsWith('static/')) return `/${text}`;
  return `/static/products/${text.replace(/^\/+/, '')}`;
}

function productImageExt(file) {
  const name = safeStr(file && file.name).toLowerCase();
  const match = name.match(/\.([a-z0-9]+)$/);
  return match ? `.${match[1]}` : '';
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    try {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('No se pudo leer el archivo.'));
      reader.readAsDataURL(file);
    } catch (err) {
      reject(err);
    }
  });
}

function fmtMoney(ctx, value) {
  const numeric = salesNum(value, 0);
  try {
    if (ctx && ctx.fmt && typeof ctx.fmt.money === 'function') return ctx.fmt.money(numeric);
  } catch (err) { /* fallback abajo */ }
  return `$${numeric.toFixed(2)}`;
}
