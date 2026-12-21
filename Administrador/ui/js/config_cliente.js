// ============================================================================
// config_cliente.js — Configuración → Cliente (módulo independiente)
//
// Monta la sección "Cliente" del admin web con navegación lateral de 8 páginas:
//   Opciones de sesión · Programas prohibidos · Terminación del programa ·
//   Filtro de palabras · Protección de archivo/carpeta · Seguridad Kiosco ·
//   Registro de usuarios · Fotos de perfil (avatares)
//
// Datos:
//   · client_runtime_options_json → JSON string con 9 secciones. Las claves
//     internas son EXACTAS a las que lee la app cliente (ver
//     administrador/admin/ui/pages/settings_page.py → _default_client_runtime_config).
//   · public_avatar_mode / public_avatar_per_station → claves top-level de config.
//
// Guardado:
//   · Secciones de runtime: se relee /config/, se mezcla SOLO la sección editada
//     y se manda client_runtime_options_json completo como STRING.
//   · Avatares: se mandan las dos claves top-level (per_station como JSON string).
//
// Contrato: export function mount(root, ctx) → function cleanup().
// Sin innerHTML con datos del servidor; DOM con createElement/textContent.
// ============================================================================

const RUNTIME_KEY = 'client_runtime_options_json';
const AVATAR_MODE_KEY = 'public_avatar_mode';
const AVATAR_MAP_KEY = 'public_avatar_per_station';

/* ───────────────────────────── defaults exactos ───────────────────────────
   Copiados de _default_client_runtime_config (Qt). Si el server no tiene la
   clave o le falta una sección, se completan con estos valores.            */

const DEFAULT_RUNTIME = {
  session_general: {
    limited_login: false,
    limited_time_login: false,
    allow_terminal_switch: true,
    send_wol: false,
    minimize_animation: true,
    stay_on_top: false,
    show_start_time: true,
    show_elapsed_time: true,
    sync_clock: true,
    check_wallpaper: false,
    check_resolution: false,
    client_can_view_message: true,
    auto_open_login: false,
    show_terminal_name: true,
    receive_order_requests: true,
    allow_cross_terminal_changes: false,
    start_billing_on_connect: false,
    client_start_screen: 'dashboard',
    panel_options_menu: true,
    client_can_transfer_balance: true,
  },
  limited_time: {
    show_current_cost: true,
    show_start_hour: true,
    show_remaining_time: true,
    default_paid_advance: false,
    hide_close_log_window: false,
    default_time_change: true,
    lock_rate_change: false,
    warn_before_end: true,
    warn_minutes: 5,
    osd_warning: true,
    audio_warning: true,
    repeat_each_minute: false,
    ignore_minimum_charge: false,
    receive_orders_limited: true,
  },
  member_sessions: {
    member_can_open: true,
    member_can_close: true,
    member_can_change_password: true,
    client_panel_mode: 'Mostrar el tiempo quedado',
    warn_low_balance: true,
    low_balance_amount: 5.0,
    member_osd_warning: true,
    member_audio_warning: true,
    member_repeat_each_minute: false,
    allow_balance_transfer: true,
    lower_limit: 10.0,
    auto_close_after_restart: false,
  },
  files: [],
  drive_hiding: { letters: [] },
  inactivity: {
    lock_enabled: false,
    lock_minutes: 10,
    poweroff_enabled: false,
    poweroff_minutes: 5,
    alert_enabled: true,
  },
  prohibited_programs: { enabled: false, rules: [] },
  program_termination: { mode: 'Automático', processes: [] },
  word_filter: {
    enabled: false,
    report_to_server: false,
    level: 'Medio',
    show_notification: true,
    message: 'El acceso ha sido impedido por la gestión debido a la detección de sitio prohibido.',
    words: [],
  },
  file_protection: { enabled: false, report_to_server: true, paths: [] },
  kiosk_security: {
    enabled: true,
    block_winkey: true,
    block_altf4: true,
    block_alttab: true,
    block_ctrl_esc: true,
    block_ctrl_shift_esc: true,
    block_ctrl_alt_del: true,
    block_alt_esc: true,
    block_alt_space: true,
    disable_taskmgr_registry: true,
    always_on_top: false,
    always_behind: true,
    respect_taskbar: false,
    cover_taskbar: true,
    minimize_to_taskbar: true,
    minimize_action: 'mini',
    block_minimize: true,
    block_close_button: true,
  },
  registration: {
    allow_registration: false,
    use_expiry: false,
    expiry_value: 1,
    expiry_unit: 'years',
    default_tier: 'bronze',
  },
};

const CLIENT_PANEL_MODES = ['Mostrar el tiempo quedado', 'Mostrar saldo', 'Mostrar ambos'];
const MINIMIZE_ACTION_OPTIONS = [
  { value: 'mini', label: 'Mini barra (no cerrar)' },
  { value: 'tray', label: 'Área de notificaciones (no cerrar)' },
  { value: 'taskbar', label: 'Barra de tareas (no cerrar)' },
  { value: 'ignore', label: 'No hacer nada' },
];
const TERMINATION_MODES = ['Automático', 'Usuario definido', 'Ambos', 'Desactivado'];
const RULE_ACTIONS = ['Ignorar', 'Cerrar', 'Advertir', 'Bloquear'];
const WORD_LEVELS = ['Bajo', 'Medio', 'Alto'];
const EXPIRY_UNITS = [
  { value: 'days', label: 'Días' },
  { value: 'months', label: 'Meses' },
  { value: 'years', label: 'Años' },
];
const FALLBACK_TIERS = [
  { tier: 'bronze', label: 'Bronce' },
  { tier: 'silver', label: 'Plata' },
  { tier: 'gold', label: 'Oro' },
  { tier: 'platinum', label: 'Platino' },
  { tier: 'diamond', label: 'Diamante' },
];

const DEFAULT_ACCESS = {
  client: true,
  admin: true,
  guest: false,
  guest_minutes: 30,
  show_pinpad: false,
};

const NAV = [
  { key: 'opciones', label: 'Opciones de sesión', hint: 'Qué puede hacer y ver el cliente durante la sesión.' },
  { key: 'programas', label: 'Programas prohibidos', hint: 'Reglas por título de ventana / ejecutable para bloquear programas.' },
  { key: 'terminacion', label: 'Terminación del programa', hint: 'Cómo se cierran los programas prohibidos y qué procesos finalizar.' },
  { key: 'archivos', label: 'Protección de archivo/carpeta', hint: 'Rutas protegidas para evitar copias de archivos.' },
  { key: 'acceso', label: 'Acceso del cliente', hint: 'Ingreso de cliente/administrador, invitado, PIN y pantalla de reposo.' },
  { key: 'inactividad', label: 'Inactividad', hint: 'Bloquear la PC y apagarla cuando no hay mouse ni teclado.' },
  { key: 'unidades', label: 'Unidades de disco', hint: 'Ocultar letras de unidad en el Explorador del cliente.' },
  { key: 'kiosco', label: 'Seguridad Kiosco', hint: 'Bloqueos de teclas, ventana y Administrador de tareas.' },
  { key: 'registro', label: 'Registro de usuarios', hint: 'Si el cliente puede crear cuenta, vencimiento y nivel inicial.' },
  { key: 'dashboard', label: 'Dashboard / Portada', hint: 'Fondo, video y wallpapers de la portada del menú del cliente.' },
  { key: 'avatares', label: 'Fotos de perfil', hint: 'Fotos públicas de las sesiones: sin foto, aleatoria o por PC.' },
  { key: 'fondo', label: 'Fondo del cliente', hint: 'Imagen o video de fondo para el bloqueo y/o el panel del cliente.' },
  { key: 'inicio', label: 'Pantalla de inicio', hint: 'Imagen, GIF o video y tiempos que se muestran al arrancar el equipo (antes de iniciar sesión).' },
    { key: 'carga', label: 'Pantalla de carga (sesión)', hint: 'Imagen, GIF o video que se muestra al entrar a sesión desde el bloqueo.' },
];

/* ─────────────────────────── definiciones de campos ─────────────────────── */

const FIELD_GROUPS = {
  session_general: [
    {
      title: 'Pantalla inicial',
      fields: [
        {
          key: 'client_start_screen',
          type: 'select',
          label: 'Pantalla inicial del cliente',
          help: 'El cliente abrirá esta pantalla al iniciar sesión y al desbloquearse.',
          options: [
            { value: 'dashboard', label: 'Dashboard (panel de sesión)' },
            { value: 'menu', label: 'Menú de juegos' },
          ],
        },
      ],
    },
    {
      title: 'Permisos y comportamiento del cliente',
      fields: [
        { key: 'limited_login', type: 'check', label: 'El cliente puede abrir la sesión (limitado)' },
        { key: 'limited_time_login', type: 'check', label: 'El cliente puede abrir la sesión (tiempo limitado)' },
        { key: 'allow_terminal_switch', type: 'check', label: 'El cliente puede cambiar el terminal' },
        { key: 'send_wol', type: 'check', label: 'Enviar paquete mágico al abrir sesiones (WOL)' },
        { key: 'minimize_animation', type: 'check', label: 'Usar efecto de animación al minimizar' },
        { key: 'stay_on_top', type: 'check', label: 'El cliente permanece encima del escritorio' },
        { key: 'auto_open_login', type: 'check', label: 'El panel de inicio de sesión se abre automáticamente' },
        { key: 'show_terminal_name', type: 'check', label: 'Mostrar el nombre del terminal en la ventana de espera' },
        { key: 'receive_order_requests', type: 'check', label: 'Recibir solicitudes de pedido' },
        { key: 'allow_cross_terminal_changes', type: 'check', label: 'Permitir cambios entre terminales con distinta tarifa' },
        { key: 'start_billing_on_connect', type: 'check', label: 'Iniciar facturación al conectarse y abrir sesión' },
      ],
    },
    {
      title: 'Información en pantalla',
      fields: [
        { key: 'show_start_time', type: 'check', label: 'Mostrar información de hora de inicio' },
        { key: 'show_elapsed_time', type: 'check', label: 'Mostrar información de tiempo transcurrido' },
        { key: 'sync_clock', type: 'check', label: 'Sincronizar la hora del terminal con el servidor' },
        { key: 'client_can_view_message', type: 'check', label: 'El terminal puede ver el mensaje' },
        { key: 'check_wallpaper', type: 'check', label: 'Comprobar el fondo de escritorio al cerrar la sesión' },
        { key: 'check_resolution', type: 'check', label: 'Comprobar la resolución al cerrar la sesión' },
      ],
    },
    {
      title: 'Dashboard del cliente',
      fields: [
        {
          key: 'panel_options_menu',
          type: 'check',
          label: 'Mostrar el botón «Opciones» en el dashboard completo',
          help: 'Abre la lista con editar perfil, traspasar saldo y cambiar de terminal.',
        },
        {
          key: 'client_can_transfer_balance',
          type: 'check',
          label: 'El cliente puede traspasar saldo a otro cliente',
          help: 'Si está desactivado, la opción «Traspasar saldo» no aparece en el dashboard.',
        },
        {
          key: 'lockscreen_topups_show',
          type: 'check',
          label: 'Mostrar el Top de recargas en la pantalla de bloqueo',
          help: 'Si está desactivado, no aparece la lista de recargas arriba del reloj.',
        },
        {
          key: 'lockscreen_topups_amounts',
          type: 'check',
          label: 'Mostrar los montos en el Top de recargas',
          help: 'Desactivalo si te molesta que se vea cuánto recargó cada cliente.',
        },
      ],
      // «Cambiar de terminal» y «Editar perfil» no se duplican: usan
      // allow_terminal_switch (arriba) y member_can_change_password (miembros).
      hint: 'Cambiar de terminal respeta la opción «El cliente puede cambiar el terminal». Editar perfil respeta «Los miembros pueden cambiar la contraseña».',
    },
  ],
  limited_time: [
    {
      title: 'Panel del cliente',
      fields: [
        { key: 'show_current_cost', type: 'check', label: 'Mostrar el costo de uso actual' },
        { key: 'show_start_hour', type: 'check', label: 'Mostrar la hora de inicio' },
        { key: 'show_remaining_time', type: 'check', label: 'Mostrar el tiempo transcurrido / restante' },
      ],
    },
    {
      title: 'Pago y cambios de tiempo',
      fields: [
        { key: 'default_paid_advance', type: 'check', label: 'Ajustar “Pagado por adelantado” como predeterminado' },
        { key: 'hide_close_log_window', type: 'check', label: 'No mostrar la ventana de registros de cierre' },
        { key: 'default_time_change', type: 'check', label: 'Dar cambio de tiempo como predeterminado' },
        { key: 'lock_rate_change', type: 'check', label: 'Bloquear el cambio de tarifa en la ventana de pago' },
      ],
    },
    {
      title: 'Advertencias de finalización',
      fields: [
        { key: 'warn_before_end', type: 'check', label: 'Advertir antes de que termine el tiempo' },
        { key: 'warn_minutes', type: 'number', label: 'Minutos de anticipación de la advertencia', min: 0, max: 240, step: 1 },
        { key: 'osd_warning', type: 'check', label: 'Mostrar mensaje de advertencia en la ventana del cliente (OSD)' },
        { key: 'audio_warning', type: 'check', label: 'Advertir con audio el tiempo restante' },
        { key: 'repeat_each_minute', type: 'check', label: 'Repetir la advertencia cada minuto' },
      ],
    },
    {
      title: 'Cargos y pedidos',
      fields: [
        { key: 'ignore_minimum_charge', type: 'check', label: 'No aplicar el cargo mínimo en sesiones de tiempo limitado' },
        { key: 'receive_orders_limited', type: 'check', label: 'Recibir solicitudes de pedido' },
      ],
    },
  ],
  member_sessions: [
    {
      title: 'Acciones del miembro',
      fields: [
        { key: 'member_can_open', type: 'check', label: 'El miembro puede abrir la sesión' },
        { key: 'member_can_close', type: 'check', label: 'El miembro puede cerrar la sesión' },
        { key: 'member_can_change_password', type: 'check', label: 'El miembro puede cambiar su contraseña' },
      ],
    },
    {
      title: 'Panel y balance',
      fields: [
        { key: 'client_panel_mode', type: 'select', label: 'Qué muestra el panel del cliente', options: CLIENT_PANEL_MODES },
        { key: 'warn_low_balance', type: 'check', label: 'Advertir cuando se acerque al final del balance' },
        { key: 'low_balance_amount', type: 'number', label: 'Monto de balance bajo', min: 0, max: 10099, step: 0.01 },
        { key: 'lower_limit', type: 'number', label: 'Límite inferior', min: 0, max: 10099, step: 0.01 },
      ],
    },
    {
      title: 'Advertencias y transferencias',
      fields: [
        { key: 'member_osd_warning', type: 'check', label: 'Mostrar advertencia en la ventana del cliente (OSD)' },
        { key: 'member_audio_warning', type: 'check', label: 'Advertir con audio el tiempo restante' },
        { key: 'member_repeat_each_minute', type: 'check', label: 'Repetir la advertencia cada minuto' },
        { key: 'allow_balance_transfer', type: 'check', label: 'Los miembros pueden enviarse balance entre ellos' },
        { key: 'auto_close_after_restart', type: 'check', label: 'Cerrar automáticamente la sesión del miembro tras reiniciar' },
      ],
    },
  ],
  word_filter: [
    {
      title: 'Filtro',
      fields: [
        { key: 'enabled', type: 'check', label: 'Activar el filtrador de palabras' },
        { key: 'report_to_server', type: 'check', label: 'Informar al servidor después de la prohibición' },
        { key: 'show_notification', type: 'check', label: 'Mostrar notificación al cliente' },
      ],
    },
  ],
  file_protection: [
    {
      title: 'Protección',
      fields: [
        { key: 'enabled', type: 'check', label: 'Activar la protección de archivo / carpeta' },
        { key: 'report_to_server', type: 'check', label: 'Informar al servidor los intentos de copiar archivos' },
      ],
    },
  ],
  kiosk_security: [
    {
      title: 'Activación',
      fields: [
        { key: 'enabled', type: 'check', label: 'Activar modo kiosco en sesiones de usuario' },
      ],
    },
    {
      title: 'Teclas bloqueadas',
      fields: [
        { key: 'block_winkey', type: 'check', label: 'Bloquear tecla Windows (Win / Win+R / Win+D / Win+E)' },
        { key: 'block_altf4', type: 'check', label: 'Bloquear Alt+F4 (cerrar aplicación)' },
        { key: 'block_alttab', type: 'check', label: 'Bloquear Alt+Tab (cambiar ventana)' },
        { key: 'block_ctrl_esc', type: 'check', label: 'Bloquear Ctrl+Esc (menú Inicio)' },
        { key: 'block_ctrl_shift_esc', type: 'check', label: 'Bloquear Ctrl+Shift+Esc (Administrador de tareas)' },
        { key: 'block_ctrl_alt_del', type: 'check', label: 'Intentar bloquear Ctrl+Alt+Supr (pantalla de seguridad)' },
        { key: 'block_alt_esc', type: 'check', label: 'Bloquear Alt+Esc (cambiar entre ventanas)' },
        { key: 'block_alt_space', type: 'check', label: 'Bloquear Alt+Espacio (menú de la ventana)' },
      ],
    },
    {
      title: 'Sistema y ventana',
      fields: [
        { key: 'disable_taskmgr_registry', type: 'check', label: 'Deshabilitar el Administrador de tareas (registro)' },
        { key: 'cover_taskbar', type: 'check', label: 'Cubrir la barra de tareas (pantalla completa real)' },
        { key: 'respect_taskbar', type: 'check', label: 'No cubrir la barra de tareas (dejarla siempre visible)' },
        { key: 'minimize_action', type: 'select', label: 'Al cerrar o minimizar el cliente', options: MINIMIZE_ACTION_OPTIONS },
        { key: 'always_on_top', type: 'check', label: 'Permitir que la ventana quede encima de las demás' },
        { key: 'always_behind', type: 'check', label: 'Mantener la ventana detrás de las demás' },
        { key: 'block_minimize', type: 'check', label: 'Bloquear la minimización de la ventana' },
        { key: 'minimize_to_taskbar', type: 'check', label: 'Al minimizar, mostrar en la barra de tareas' },
        { key: 'block_close_button', type: 'check', label: 'Ocultar / deshabilitar el botón de cerrar (×)' },
      ],
    },
  ],
  registration: [
    {
      title: 'Registro desde el kiosco',
      fields: [
        { key: 'allow_registration', type: 'check', label: 'Permitir que los clientes creen su cuenta desde el menú' },
        { key: 'use_expiry', type: 'check', label: 'Asignar fecha de expiración al registrar usuario' },
        { key: 'expiry_value', type: 'number', label: 'Expira en (cantidad)', min: 1, max: 10099, step: 1 },
        { key: 'expiry_unit', type: 'select', label: 'Unidad de vencimiento', options: EXPIRY_UNITS },
        { key: 'default_tier', type: 'select', label: 'Nivel inicial del nuevo usuario', options: [] },
      ],
    },
  ],
};

/* ────────────────────────────── utilidades DOM ───────────────────────────── */

const $ = (selector, scope = document) => scope.querySelector(selector);
const $$ = (selector, scope = document) => Array.from(scope.querySelectorAll(selector));

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null) continue;
    if (key === 'class') node.className = String(value);
    else if (key === 'text') node.textContent = String(value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'attrs') {
      for (const [attr, attrValue] of Object.entries(value)) {
        if (attrValue === undefined || attrValue === null) continue;
        node.setAttribute(attr, String(attrValue));
      }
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
    node.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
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

function clone(value) {
  try { return JSON.parse(JSON.stringify(value)); } catch (err) { return null; }
}

function parseJson(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'object') return value;
  try { return JSON.parse(String(value)); } catch (err) { return null; }
}

function numericValue(value, fallback, min, max) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  let result = numeric;
  if (Number.isFinite(min)) result = Math.max(min, result);
  if (Number.isFinite(max)) result = Math.min(max, result);
  return result;
}

function integerValue(value, fallback, min, max) {
  return Math.trunc(numericValue(value, fallback, min, max));
}

function fmtMoney(ctx, value) {
  try {
    if (ctx && ctx.fmt && typeof ctx.fmt.money === 'function') return ctx.fmt.money(Number(value) || 0);
  } catch (err) { /* fallback */ }
  return `$${(Number(value) || 0).toFixed(2)}`;
}

function showToast(ctx, message, kind = 'info') {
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
    console.warn('[cli] toast', err);
  }
  // fallback mínimo
  let host = document.getElementById('toast-host');
  if (!host) {
    host = el('div', { attrs: { id: 'toast-host' } });
    document.body.appendChild(host);
  }
  const node = el('div', { class: `toast toast--${kind}`, text: String(message) });
  host.appendChild(node);
  setTimeout(() => { node.classList.add('dying'); setTimeout(() => node.remove(), 200); }, 4200);
}

async function askConfirm(ctx, options) {
  try {
    if (ctx && ctx.ui && typeof ctx.ui.confirm === 'function') {
      return (await ctx.ui.confirm(options)) !== false;
    }
  } catch (err) { /* fallback */ }
  return false;
}

function describeError(err, fallback) {
  if (!err) return fallback;
  const detail = typeof err.detail === 'string' ? err.detail : (err.message || '');
  const status = err.status ? ` (${err.status})` : '';
  if (detail) return `${detail}${status}`;
  return `${fallback}${status}`;
}

function ensureStylesheet() {
  try {
    if (document.querySelector('link[data-cfg-cliente-css]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'css/config_cliente.css';
    link.dataset.cfgClienteCss = '1';
    document.head.appendChild(link);
  } catch (err) {
    console.warn('[cli] stylesheet', err);
  }
}

/* ────────────────────────────── mount ───────────────────────────────────── */

export function mount(root, ctx) {
  ensureStylesheet();

  const state = {
    alive: true,
    loaded: false,
    loading: false,
    saving: false,
    canEdit: true,
    active: 'acceso',
    activeSub: 'session_general',
    runtime: clone(DEFAULT_RUNTIME),
    controls: {},
    lists: {
      rules: [],
      processes: [],
      words: [],
      paths: [],
    },
    editors: {},
    baselines: {},
    savedFlash: {},
    saveError: '',
    failedKey: null,
    avatarMode: 'none',
    avatarMap: {},
    clientBg: { type: 'none', url: '', scope: 'both' },
    idleBg: { type: '', url: '' },
    loginBg: { type: '', url: '' },
    loadingScreen: { enabled: false, url: '', duration: 0, message: '' },
    bootScreen: { enabled: true, url: '', fit: 'cover', duration: 15000, message: 'Cargando…' },
    menuMedia: { background: '', video: '', wallpapers: [], compactImages: [] },
    access: { ...DEFAULT_ACCESS },
    compactDashboard: false,
    idleScreen: false,
    idleTimeoutSeconds: 120,
    avatars: [],
    stations: [],
    tiers: FALLBACK_TIERS.slice(),
    supportLoaded: false,
    supportError: '',
    flashTimer: null,
  };

  try {
    const auth = ctx && ctx.auth;
    if (auth && auth.isMaster === false && typeof auth.has === 'function') {
      state.canEdit = Boolean(auth.has('configuracion'));
    }
  } catch (err) {
    state.canEdit = true;
  }

  const showToastCtx = (message, kind) => showToast(ctx, message, kind);

  /* ── shell ── */
  clear(root);
  const navButtons = new Map();
  const panels = new Map();

  const navCard = el('div', { class: 'card cfg-cli__nav' });
  navCard.appendChild(el('div', { class: 'cfg-cli__nav-title', text: 'Configuración del cliente' }));
  const navList = el('div', { class: 'cfg-cli__nav-list' });
  navCard.appendChild(navList);

  const headerTitle = el('h3', { class: 'cfg-cli__title', text: 'Opciones de sesión' });
  const headerHint = el('p', { class: 'cfg-cli__subtitle muted', text: '' });
  const readonlyBadge = el('span', { class: 'badge badge--warn hidden', text: 'Solo lectura' });
  const statusChip = el('span', { class: 'cfg-cli__status', text: 'Sin cambios' });
  const saveBtn = el('button', { class: 'btn btn--primary', type: 'button', text: 'Guardar sección', disabled: true });
  const retryBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Reintentar', hidden: true });
  const errorBanner = el('div', { class: 'cfg-cli__error card hidden', attrs: { role: 'alert' } }, [
    el('span', { class: 'cfg-cli__error-text' }),
    retryBtn,
  ]);
  const bodyHost = el('div', { class: 'cfg-cli__body scroll' });
  const loadingBox = el('div', { class: 'cfg-cli__loading muted', text: 'Cargando configuración del cliente…' });

  const mainCard = el('div', { class: 'card cfg-cli__main' }, [
    el('header', { class: 'cfg-cli__head' }, [
      el('div', { class: 'cfg-cli__head-text' }, [headerTitle, headerHint]),
      el('div', { class: 'cfg-cli__head-side' }, [readonlyBadge, statusChip]),
    ]),
    errorBanner,
    bodyHost,
    el('footer', { class: 'cfg-cli__foot' }, [saveBtn]),
  ]);

  const shell = el('div', { class: 'cfg-cli' }, [navCard, mainCard]);
  root.appendChild(shell);
  if (!state.canEdit) readonlyBadge.classList.remove('hidden');

  for (const item of NAV) {
    const button = el('button', { class: 'cfg-cli__nav-item', type: 'button' }, [
      el('span', { class: 'cfg-cli__nav-label', text: item.label }),
      el('span', { class: 'cfg-cli__dot hidden', attrs: { 'aria-hidden': 'true' } }),
    ]);
    button.dataset.section = item.key;
    button.addEventListener('click', () => setActive(item.key));
    navButtons.set(item.key, button);
    navList.appendChild(button);
  }

  saveBtn.addEventListener('click', () => saveActive());
  retryBtn.addEventListener('click', () => {
    if (errorKind === 'save') {
      if (state.failedKey) setActive(state.failedKey);
      saveActive();
    } else {
      load();
    }
  });

  /* ── helpers de estado visual ── */
  const setStatus = (text, kind) => {
    statusChip.textContent = text;
    statusChip.dataset.state = kind || 'clean';
  };

  let errorKind = 'load';
  const setError = (message, kind = 'load') => {
    errorKind = kind;
    const textEl = $('.cfg-cli__error-text', errorBanner);
    if (textEl) textEl.textContent = safeStr(message);
    errorBanner.classList.toggle('hidden', !message);
    retryBtn.hidden = !message;
    retryBtn.textContent = kind === 'save' ? 'Reintentar guardado' : 'Reintentar';
  };

  const isDirty = (key) => state.baselines[key] !== undefined && snapshot(key) !== state.baselines[key];

  const updateFooter = () => {
    const key = state.active;
    const dirty = isDirty(key);
    if (state.saving) setStatus('Guardando…', 'saving');
    else if (state.saveError) setStatus('Error al guardar', 'error');
    else if (state.savedFlash[key]) setStatus('Guardado', 'saved');
    else if (!state.canEdit) setStatus('Solo lectura', 'muted');
    else setStatus(dirty ? 'Cambios sin guardar' : 'Sin cambios', dirty ? 'dirty' : 'clean');
    saveBtn.disabled = !state.loaded || !state.canEdit || state.saving || !dirty;
    saveBtn.textContent = state.saving ? 'Guardando…' : 'Guardar sección';
    for (const [navKey, button] of navButtons.entries()) {
      const dot = button.querySelector('.cfg-cli__dot');
      if (dot) dot.classList.toggle('hidden', !isDirty(navKey));
    }
  };

  const flashSaved = (key) => {
    state.savedFlash[key] = true;
    if (state.flashTimer) window.clearTimeout(state.flashTimer);
    state.flashTimer = window.setTimeout(() => {
      state.savedFlash[key] = false;
      state.flashTimer = null;
      if (state.alive) updateFooter();
    }, 1600);
  };

  const setFormDisabled = (disabled) => {
    for (const control of $$('button, input, select, textarea', bodyHost)) {
      control.disabled = disabled || !state.canEdit;
    }
    saveBtn.disabled = disabled || !state.canEdit;
    if (!disabled) applyDependencies();
  };

  /* ── navegación ── */
  function setActive(key) {
    if (!NAV.some((item) => item.key === key)) return;
    state.active = key;
    const item = NAV.find((entry) => entry.key === key);
    headerTitle.textContent = item.label;
    headerHint.textContent = item.hint;
    for (const [navKey, button] of navButtons.entries()) {
      const active = navKey === key;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-current', active ? 'page' : 'false');
    }
    for (const [panelKey, panel] of panels.entries()) {
      panel.hidden = panelKey !== key;
    }
    saveBtn.classList.toggle('hidden', key === 'fondo' || key === 'carga');
    updateFooter();
  }

  /* ── constructores de controles ── */
  function fieldControl(section, def) {
    let control = null;
    if (def.type === 'check') {
      control = el('input', { type: 'checkbox' });
      control.checked = Boolean(def.value);
      const row = el('label', { class: 'cfg-cli-check' }, [control, el('span', { text: def.label })]);
      row.dataset.controlFor = `${section}.${def.key}`;
      state.controls[section] = state.controls[section] || {};
      state.controls[section][def.key] = control;
      return row;
    }
    if (def.type === 'number') {
      control = el('input', {
        class: 'input',
        type: 'number',
        inputmode: def.step && def.step < 1 ? 'decimal' : 'numeric',
        min: String(def.min !== undefined ? def.min : 0),
        max: def.max !== undefined ? String(def.max) : undefined,
        step: def.step !== undefined ? String(def.step) : '1',
        value: String(def.value),
      });
    } else if (def.type === 'select') {
      control = el('select', { class: 'input cfg-cli-select' });
      const options = def.options || [];
      const values = options.map((option) => (typeof option === 'string' ? option : option.value));
      for (const option of options) {
        const optionValue = typeof option === 'string' ? option : option.value;
        const optionLabel = typeof option === 'string' ? option : option.label;
        control.appendChild(el('option', { value: optionValue, text: optionLabel }));
      }
      if (def.value !== undefined && def.value !== null && !values.includes(def.value)) {
        control.appendChild(el('option', { value: def.value, text: `${def.value} (actual)` }));
      }
      control.value = def.value !== undefined && def.value !== null ? String(def.value) : (values[0] || '');
    } else if (def.type === 'textarea') {
      control = el('textarea', { class: 'input cfg-cli-textarea', rows: 3 });
      control.value = safeStr(def.value);
    } else {
      control = el('input', { class: 'input', type: 'text', autocomplete: 'off', value: safeStr(def.value) });
    }
    state.controls[section] = state.controls[section] || {};
    state.controls[section][def.key] = control;
    const fieldWrap = el('div', { class: 'cfg-cli-field' }, [
      el('label', { class: 'cfg-cli-field-label', text: def.label }),
      control,
    ]);
    if (def.help) fieldWrap.appendChild(el('p', { class: 'cfg-help', text: def.help }));
    return fieldWrap;
  }

  function renderGroups(container, section, groups) {
    for (const group of groups) {
      const card = el('div', { class: 'cfg-cli-group' });
      card.appendChild(el('div', { class: 'cfg-cli-group__title', text: group.title }));
    if (group.hint) {
      card.appendChild(el('p', { class: 'cfg-cli-group__hint muted', text: group.hint }));
    }
      const grid = el('div', { class: `cfg-cli-grid${group.fields.some((f) => f.type !== 'check') ? ' cfg-cli-grid--mixed' : ''}` });
      for (const def of group.fields) {
        const value = state.runtime[section] ? state.runtime[section][def.key] : undefined;
        grid.appendChild(fieldControl(section, {
          ...def,
          value: value !== undefined ? value : (def.type === 'check' ? false : def.type === 'number' ? (def.min || 0) : ''),
        }));
      }
      card.appendChild(grid);
      container.appendChild(card);
    }
  }

  /* ── opciones de sesión (3 subpestañas) ── */
  function renderOpcionesPanel(panel) {
    const tabs = el('div', { class: 'cfg-cli-subtabs', attrs: { role: 'tablist' } });
    const subPanels = new Map();
    const subs = [
      { key: 'session_general', label: 'General' },
      { key: 'limited_time', label: 'Sesiones limitadas por tiempo' },
      { key: 'member_sessions', label: 'Sesiones de miembros' },
    ];
    const host = el('div', { class: 'cfg-cli-subhost' });
    for (const sub of subs) {
      const button = el('button', {
        class: 'cfg-cli-subtab',
        type: 'button',
        text: sub.label,
        attrs: { role: 'tab' },
      });
      button.dataset.sub = sub.key;
      button.addEventListener('click', () => activateSub(sub.key));
      tabs.appendChild(button);
      const subPanel = el('div', { class: 'cfg-cli-subpanel', attrs: { role: 'tabpanel' } });
      subPanels.set(sub.key, subPanel);
      host.appendChild(subPanel);
    }
    panel.append(tabs, host);

    function activateSub(key) {
      state.activeSub = key;
      for (const button of $$('.cfg-cli-subtab', tabs)) {
        const active = button.dataset.sub === key;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
      }
      for (const [subKey, subPanel] of subPanels.entries()) subPanel.hidden = subKey !== key;
    }

    renderGroups(subPanels.get('session_general'), 'session_general', FIELD_GROUPS.session_general);
    renderGroups(subPanels.get('limited_time'), 'limited_time', FIELD_GROUPS.limited_time);
    renderGroups(subPanels.get('member_sessions'), 'member_sessions', FIELD_GROUPS.member_sessions);
    activateSub(state.activeSub);
  }

  /* ── tablas/editor de listas ── */
  function listTable(columns, rows, renderCells) {
    const wrap = el('div', { class: 'cfg-cli-table-wrap' });
    const table = el('table', { class: 'adm-table cfg-cli-table' });
    const thead = el('thead');
    const headRow = el('tr');
    for (const column of columns) headRow.appendChild(el('th', { text: column }));
    headRow.appendChild(el('th', { class: 'cfg-cli-actions-col', text: 'Acciones' }));
    thead.appendChild(headRow);
    const tbody = el('tbody');
    tbody.dataset.i18nSkip = '1';
    rows.forEach((row, index) => {
      const tr = el('tr');
      for (const cell of renderCells(row, index)) {
        tr.appendChild(el('td', {}, [cell instanceof Node ? cell : el('span', { text: safeStr(cell) })]));
      }
      tbody.appendChild(tr);
    });
    table.append(thead, tbody);
    wrap.appendChild(table);
    return { wrap, table, tbody };
  }

  function rowActions(onEdit, onRemove) {
    const wrap = el('div', { class: 'cfg-cli-row-actions' });
    const edit = el('button', { class: 'btn btn--sm', type: 'button', text: 'Editar' });
    edit.addEventListener('click', onEdit);
    const remove = el('button', { class: 'btn btn--sm btn--danger', type: 'button', text: 'Quitar' });
    remove.addEventListener('click', onRemove);
    wrap.append(edit, remove);
    return wrap;
  }

  function editorRow(children, hintText) {
    const row = el('div', { class: 'cfg-cli-editor' }, children);
    if (hintText) row.appendChild(el('p', { class: 'cfg-help', text: hintText }));
    return row;
  }

  /* ── programas prohibidos ── */
  function renderProgramasPanel(panel) {
    const enabled = el('input', { type: 'checkbox', checked: Boolean(state.runtime.prohibited_programs.enabled) });
    state.controls.prohibited_programs = { enabled };
    panel.appendChild(el('div', { class: 'cfg-cli-group' }, [
      el('label', { class: 'cfg-cli-check' }, [enabled, el('span', { text: 'Activar el bloqueo de programas prohibidos' })]),
      el('p', {
        class: 'cfg-help',
        text: 'Reglas por título de ventana y/o nombre de EXE. Si el título es “%”, aplica a cualquier ventana del ejecutable.',
      }),
    ]));

    const tableHost = el('div');
    panel.appendChild(tableHost);

    const titleInput = el('input', { class: 'input', type: 'text', value: '%', placeholder: 'Título de ventana (ej. Torrent 3.4.1)' });
    const exeInput = el('input', { class: 'input', type: 'text', placeholder: 'Nombre del EXE (ej. utorrent.exe)' });
    const actionSelect = el('select', { class: 'input cfg-cli-select' });
    for (const action of RULE_ACTIONS) actionSelect.appendChild(el('option', { value: action, text: action }));
    const saveRowBtn = el('button', { class: 'btn btn--sm btn--primary', type: 'button', text: 'Agregar regla' });
    const cancelEditBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Cancelar edición', hidden: true });
    const inlineError = el('p', { class: 'cfg-cli-inline-error', attrs: { role: 'alert' } });

    panel.appendChild(editorRow([
      el('div', { class: 'cfg-cli-editor-grid' }, [
        el('div', { class: 'cfg-cli-field' }, [el('label', { class: 'cfg-cli-field-label', text: 'Título de ventana' }), titleInput]),
        el('div', { class: 'cfg-cli-field' }, [el('label', { class: 'cfg-cli-field-label', text: 'Nombre de EXE' }), exeInput]),
        el('div', { class: 'cfg-cli-field' }, [el('label', { class: 'cfg-cli-field-label', text: 'Orden' }), actionSelect]),
        el('div', { class: 'cfg-cli-field cfg-cli-field--actions' }, [saveRowBtn, cancelEditBtn]),
      ]),
      inlineError,
    ], 'Podés usar el título, el EXE o ambos. “Quitar” borra la regla seleccionada (se aplica al guardar).'));

    state.editors.programs = { index: null };

    const resetEditor = () => {
      state.editors.programs.index = null;
      titleInput.value = '%';
      exeInput.value = '';
      actionSelect.value = 'Ignorar';
      saveRowBtn.textContent = 'Agregar regla';
      cancelEditBtn.hidden = true;
      inlineError.textContent = '';
    };

    saveRowBtn.addEventListener('click', () => {
      const exe = exeInput.value.trim();
      const title = titleInput.value.trim() || '%';
      if (!exe && title === '%') {
        inlineError.textContent = 'Escribí al menos un título de ventana o un nombre de EXE.';
        return;
      }
      inlineError.textContent = '';
      const rule = { window_title: title, exe_name: exe || '%', action: actionSelect.value || 'Ignorar' };
      const index = state.editors.programs.index;
      if (index === null) state.lists.rules.push(rule);
      else state.lists.rules[index] = rule;
      resetEditor();
      renderProgramsTable();
      onChanged();
    });
    cancelEditBtn.addEventListener('click', resetEditor);

    function renderProgramsTable() {
      clear(tableHost);
      if (!state.lists.rules.length) {
        tableHost.appendChild(el('div', { class: 'cfg-cli-empty muted', text: 'No hay reglas cargadas.' }));
        return;
      }
      const built = listTable(['Título de ventana', 'Nombre de EXE', 'Orden'], state.lists.rules, (rule) => {
        const actions = rowActions(
          () => {
            state.editors.programs.index = state.lists.rules.indexOf(rule);
            titleInput.value = safeStr(rule.window_title) || '%';
            exeInput.value = safeStr(rule.exe_name) === '%' ? '' : safeStr(rule.exe_name);
            actionSelect.value = RULE_ACTIONS.includes(rule.action) ? rule.action : 'Ignorar';
            saveRowBtn.textContent = 'Actualizar regla';
            cancelEditBtn.hidden = false;
          },
          async () => {
            const ok = await askConfirm(ctx, {
              title: 'Quitar regla',
              text: `¿Quitar la regla “${safeStr(rule.window_title)} / ${safeStr(rule.exe_name)}”?`,
              ok: 'Quitar',
              cancel: 'Cancelar',
            });
            if (!ok) return;
            state.lists.rules = state.lists.rules.filter((item) => item !== rule);
            renderProgramsTable();
            onChanged();
          },
        );
        return [safeStr(rule.window_title) || '%', safeStr(rule.exe_name) || '%', safeStr(rule.action) || 'Ignorar', actions];
      });
      tableHost.appendChild(built.wrap);
    }

    renderProgramsTable();
  }

  /* ── terminación del programa ── */
  function renderTerminacionPanel(panel) {
    const modeSelect = el('select', { class: 'input cfg-cli-select' });
    for (const mode of TERMINATION_MODES) modeSelect.appendChild(el('option', { value: mode, text: mode }));
    modeSelect.value = TERMINATION_MODES.includes(state.runtime.program_termination.mode)
      ? state.runtime.program_termination.mode
      : TERMINATION_MODES[0];
    state.controls.program_termination = { mode: modeSelect };

    panel.appendChild(el('div', { class: 'cfg-cli-group' }, [
      el('div', { class: 'cfg-cli-field' }, [
        el('label', { class: 'cfg-cli-field-label', text: 'Modo de terminación' }),
        modeSelect,
      ]),
      el('p', { class: 'cfg-help', text: 'Automático: cierra el programa al detectarlo. Usuario definido: solo procesos de la lista. Ambos: combina las dos estrategias.' }),
    ]));

    const tableHost = el('div');
    panel.appendChild(tableHost);
    const processInput = el('input', { class: 'input', type: 'text', placeholder: 'Nombre del proceso (ej. utorrent.exe)' });
    const addBtn = el('button', { class: 'btn btn--sm btn--primary', type: 'button', text: 'Agregar proceso' });
    const cancelBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Cancelar edición', hidden: true });
    const inlineError = el('p', { class: 'cfg-cli-inline-error', attrs: { role: 'alert' } });
    panel.appendChild(editorRow([
      el('div', { class: 'cfg-cli-editor-grid' }, [
        el('div', { class: 'cfg-cli-field cfg-cli-field--grow' }, [el('label', { class: 'cfg-cli-field-label', text: 'Proceso' }), processInput]),
        el('div', { class: 'cfg-cli-field cfg-cli-field--actions' }, [addBtn, cancelBtn]),
      ]),
      inlineError,
    ]));
    state.editors.processes = { index: null };
    const reset = () => {
      state.editors.processes.index = null;
      processInput.value = '';
      addBtn.textContent = 'Agregar proceso';
      cancelBtn.hidden = true;
      inlineError.textContent = '';
    };
    addBtn.addEventListener('click', () => {
      const name = processInput.value.trim();
      if (!name) { inlineError.textContent = 'Escribí el nombre del proceso.'; return; }
      if (state.lists.processes.some((item) => item.toLowerCase() === name.toLowerCase())) {
        inlineError.textContent = 'Ese proceso ya está en la lista.';
        return;
      }
      const index = state.editors.processes.index;
      if (index === null) state.lists.processes.push(name);
      else state.lists.processes[index] = name;
      reset();
      renderTable();
      onChanged();
    });
    cancelBtn.addEventListener('click', reset);

    function renderTable() {
      clear(tableHost);
      if (!state.lists.processes.length) {
        tableHost.appendChild(el('div', { class: 'cfg-cli-empty muted', text: 'No hay procesos en la lista.' }));
        return;
      }
      const built = listTable(['Proceso'], state.lists.processes, (name) => {
        const actions = rowActions(
          () => {
            state.editors.processes.index = state.lists.processes.indexOf(name);
            processInput.value = name;
            addBtn.textContent = 'Actualizar proceso';
            cancelBtn.hidden = false;
          },
          async () => {
            const ok = await askConfirm(ctx, {
              title: 'Quitar proceso',
              text: `¿Quitar “${name}” de la lista?`,
              ok: 'Quitar',
              cancel: 'Cancelar',
            });
            if (!ok) return;
            state.lists.processes = state.lists.processes.filter((item) => item !== name);
            renderTable();
            onChanged();
          },
        );
        return [name, actions];
      });
      tableHost.appendChild(built.wrap);
    }
    renderTable();
  }

  /* ── filtro de palabras ── */
  function renderPalabrasPanel(panel) {
    const enabled = el('input', { type: 'checkbox', checked: Boolean(state.runtime.word_filter.enabled) });
    const report = el('input', { type: 'checkbox', checked: Boolean(state.runtime.word_filter.report_to_server) });
    const notification = el('input', { type: 'checkbox', checked: Boolean(state.runtime.word_filter.show_notification) });
    const message = el('textarea', { class: 'input cfg-cli-textarea', rows: 3 });
    message.value = safeStr(state.runtime.word_filter.message);
    state.controls.word_filter = { enabled, report_to_server: report, show_notification: notification, message };

    panel.appendChild(el('div', { class: 'cfg-cli-group' }, [
      el('div', { class: 'cfg-cli-group__title', text: 'Filtro' }),
      el('div', { class: 'cfg-cli-grid' }, [
        el('label', { class: 'cfg-cli-check' }, [enabled, el('span', { text: 'Activar el filtrador de palabras' })]),
        el('label', { class: 'cfg-cli-check' }, [report, el('span', { text: 'Informar al servidor después de la prohibición' })]),
        el('label', { class: 'cfg-cli-check' }, [notification, el('span', { text: 'Mostrar notificación al cliente' })]),
      ]),
    ]));

    const levelGroup = el('div', { class: 'cfg-cli-group' }, [
      el('div', { class: 'cfg-cli-group__title', text: 'Nivel de filtrado' }),
      el('p', { class: 'cfg-help', text: 'Bajo: 3+ palabras · Medio: 2+ palabras · Alto: 1+ palabra.' }),
    ]);
    const levelRadios = {};
    const levelWrap = el('div', { class: 'cfg-cli-radios' });
    for (const level of WORD_LEVELS) {
      const radio = el('input', { type: 'radio', name: 'cfg-cli-word-level', value: level, checked: state.runtime.word_filter.level === level });
      levelRadios[level] = radio;
      levelWrap.appendChild(el('label', { class: 'cfg-cli-radio' }, [radio, el('span', { text: level })]));
    }
    levelGroup.appendChild(levelWrap);
    levelGroup.appendChild(el('div', { class: 'cfg-cli-field' }, [el('label', { class: 'cfg-cli-field-label', text: 'Mensaje de notificación al cliente' }), message]));
    panel.appendChild(levelGroup);
    state.controls.word_filter.level = levelRadios;

    const tableHost = el('div');
    panel.appendChild(tableHost);
    const wordInput = el('input', { class: 'input', type: 'text', placeholder: 'Palabra o frase a filtrar' });
    const addBtn = el('button', { class: 'btn btn--sm btn--primary', type: 'button', text: 'Agregar palabra' });
    const cancelBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Cancelar edición', hidden: true });
    const inlineError = el('p', { class: 'cfg-cli-inline-error', attrs: { role: 'alert' } });
    panel.appendChild(editorRow([
      el('div', { class: 'cfg-cli-editor-grid' }, [
        el('div', { class: 'cfg-cli-field cfg-cli-field--grow' }, [el('label', { class: 'cfg-cli-field-label', text: 'Palabra' }), wordInput]),
        el('div', { class: 'cfg-cli-field cfg-cli-field--actions' }, [addBtn, cancelBtn]),
      ]),
      inlineError,
    ], 'Las palabras se guardan en minúsculas y sin duplicados; se aplican sobre los títulos de ventana.'));
    state.editors.words = { index: null };
    const reset = () => {
      state.editors.words.index = null;
      wordInput.value = '';
      addBtn.textContent = 'Agregar palabra';
      cancelBtn.hidden = true;
      inlineError.textContent = '';
    };
    addBtn.addEventListener('click', () => {
      const word = wordInput.value.trim().toLowerCase();
      if (!word) { inlineError.textContent = 'Escribí una palabra o frase.'; return; }
      const index = state.editors.words.index;
      if (index === null && state.lists.words.includes(word)) {
        inlineError.textContent = 'Esa palabra ya está en la lista.';
        return;
      }
      if (index === null) state.lists.words.push(word);
      else state.lists.words[index] = word;
      state.lists.words = state.lists.words.filter((item) => safeStr(item).trim()).map((item) => safeStr(item).toLowerCase());
      reset();
      renderTable();
      onChanged();
    });
    cancelBtn.addEventListener('click', reset);

    function renderTable() {
      clear(tableHost);
      if (!state.lists.words.length) {
        tableHost.appendChild(el('div', { class: 'cfg-cli-empty muted', text: 'No hay palabras cargadas.' }));
        return;
      }
      const built = listTable(['Palabra'], state.lists.words, (word) => {
        const actions = rowActions(
          () => {
            state.editors.words.index = state.lists.words.indexOf(word);
            wordInput.value = word;
            addBtn.textContent = 'Actualizar palabra';
            cancelBtn.hidden = false;
          },
          async () => {
            const ok = await askConfirm(ctx, {
              title: 'Quitar palabra',
              text: `¿Quitar “${word}” del filtro?`,
              ok: 'Quitar',
              cancel: 'Cancelar',
            });
            if (!ok) return;
            state.lists.words = state.lists.words.filter((item) => item !== word);
            renderTable();
            onChanged();
          },
        );
        return [word, actions];
      });
      tableHost.appendChild(built.wrap);
    }
    renderTable();
  }

  /* ── protección de archivo/carpeta ── */
  function renderArchivosPanel(panel) {
    const enabled = el('input', { type: 'checkbox', checked: Boolean(state.runtime.file_protection.enabled) });
    const report = el('input', { type: 'checkbox', checked: Boolean(state.runtime.file_protection.report_to_server) });
    state.controls.file_protection = { enabled, report_to_server: report };
    panel.appendChild(el('div', { class: 'cfg-cli-group' }, [
      el('div', { class: 'cfg-cli-group__title', text: 'Protección' }),
      el('div', { class: 'cfg-cli-grid' }, [
        el('label', { class: 'cfg-cli-check' }, [enabled, el('span', { text: 'Activar la protección de archivo / carpeta' })]),
        el('label', { class: 'cfg-cli-check' }, [report, el('span', { text: 'Informar al servidor los intentos de copiar archivos' })]),
      ]),
    ]));

    const tableHost = el('div');
    panel.appendChild(tableHost);
    const pathInput = el('input', { class: 'input', type: 'text', placeholder: 'Ej. \\\\server\\PC\\Videos o D:\\Games' });
    const addBtn = el('button', { class: 'btn btn--sm btn--primary', type: 'button', text: 'Agregar ruta' });
    const cancelBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Cancelar edición', hidden: true });
    const inlineError = el('p', { class: 'cfg-cli-inline-error', attrs: { role: 'alert' } });
    panel.appendChild(editorRow([
      el('div', { class: 'cfg-cli-editor-grid' }, [
        el('div', { class: 'cfg-cli-field cfg-cli-field--grow' }, [el('label', { class: 'cfg-cli-field-label', text: 'Ruta o carpeta protegida' }), pathInput]),
        el('div', { class: 'cfg-cli-field cfg-cli-field--actions' }, [addBtn, cancelBtn]),
      ]),
      inlineError,
    ], 'La ruta se interpreta en la PC del cliente (unidad local o recurso de red).'));
    state.editors.paths = { index: null };
    const reset = () => {
      state.editors.paths.index = null;
      pathInput.value = '';
      addBtn.textContent = 'Agregar ruta';
      cancelBtn.hidden = true;
      inlineError.textContent = '';
    };
    addBtn.addEventListener('click', () => {
      const path = pathInput.value.trim();
      if (!path) { inlineError.textContent = 'Escribí una ruta o carpeta.'; return; }
      const index = state.editors.paths.index;
      if (index === null && state.lists.paths.some((item) => item.toLowerCase() === path.toLowerCase())) {
        inlineError.textContent = 'Esa ruta ya está en la lista.';
        return;
      }
      if (index === null) state.lists.paths.push(path);
      else state.lists.paths[index] = path;
      reset();
      renderTable();
      onChanged();
    });
    cancelBtn.addEventListener('click', reset);

    function renderTable() {
      clear(tableHost);
      if (!state.lists.paths.length) {
        tableHost.appendChild(el('div', { class: 'cfg-cli-empty muted', text: 'No hay rutas protegidas.' }));
        return;
      }
      const built = listTable(['Camino'], state.lists.paths, (path) => {
        const actions = rowActions(
          () => {
            state.editors.paths.index = state.lists.paths.indexOf(path);
            pathInput.value = path;
            addBtn.textContent = 'Actualizar ruta';
            cancelBtn.hidden = false;
          },
          async () => {
            const ok = await askConfirm(ctx, {
              title: 'Quitar ruta',
              text: `¿Quitar “${path}” de la protección?`,
              ok: 'Quitar',
              cancel: 'Cancelar',
            });
            if (!ok) return;
            state.lists.paths = state.lists.paths.filter((item) => item !== path);
            renderTable();
            onChanged();
          },
        );
        return [path, actions];
      });
      tableHost.appendChild(built.wrap);
    }
    renderTable();
  }

  /* ── kiosco ── */
  function renderKioscoPanel(panel) {
    renderGroups(panel, 'kiosk_security', FIELD_GROUPS.kiosk_security);
    const kiosk = state.controls.kiosk_security || {};
    if (kiosk.always_on_top && kiosk.always_behind) {
      kiosk.always_on_top.addEventListener('change', () => {
        if (kiosk.always_on_top.checked) kiosk.always_behind.checked = false;
        onChanged();
      });
      kiosk.always_behind.addEventListener('change', () => {
        if (kiosk.always_behind.checked) kiosk.always_on_top.checked = false;
        onChanged();
      });
    }
    panel.appendChild(el('div', { class: 'cfg-cli-warn-note' }, [
      el('strong', { text: 'Nota: ' }),
      el('span', {
        text: 'Ctrl+Alt+Supr no se puede interceptar con un hook de teclado; para un bloqueo real hacen falta políticas de Windows (shell replacement/DisableLockWorkstation).',
      }),
    ]));
  }

  /* ── registro ── */
  function renderRegistroPanel(panel) {
    renderGroups(panel, 'registration', FIELD_GROUPS.registration);
    panel.appendChild(el('p', {
      class: 'cfg-help',
      text: 'Si el vencimiento está desactivado, la cuenta nueva no tiene fecha límite. El nivel inicial se completa desde GET /tariffs/tiers cuando está disponible.',
    }));
    renderTierOptions();
  }

  function renderTierOptions() {
    const select = state.controls.registration && state.controls.registration.default_tier;
    if (!select) return;
    const current = select.value || state.runtime.registration.default_tier || 'bronze';
    clear(select);
    const tiers = state.tiers.length ? state.tiers : FALLBACK_TIERS;
    for (const tier of tiers) {
      select.appendChild(el('option', { value: tier.tier, text: tier.label }));
    }
    if (current && !tiers.some((tier) => tier.tier === current)) {
      select.appendChild(el('option', { value: current, text: `${current} (actual)` }));
    }
    select.value = current;
  }

  function renderAvataresPanel(panel) {
    const modeWrap = el('div', { class: 'cfg-cli-radios' });
    const radios = {};
    const modes = [
      { value: 'none', label: 'Sin foto — mostrar inicial del nombre' },
      { value: 'random', label: 'Aleatoria — foto al azar de la galería' },
      { value: 'per_station', label: 'Por PC — cada estación tiene su propia foto' },
    ];
    for (const mode of modes) {
      const radio = el('input', { type: 'radio', name: 'cfg-cli-avatar-mode', value: mode.value, checked: state.avatarMode === mode.value });
      radios[mode.value] = radio;
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        state.avatarMode = mode.value;
        updateMappingVisibility();
        onChanged();
      });
      modeWrap.appendChild(el('label', { class: 'cfg-cli-radio' }, [radio, el('span', { text: mode.label })]));
    }
    state.controls.avatars = { radios };
    panel.appendChild(el('div', { class: 'cfg-cli-group' }, [
      el('div', { class: 'cfg-cli-group__title', text: 'Modo' }),
      modeWrap,
    ]));

    const gallery = el('div', { class: 'cfg-cli-group' });
    const headRow = el('div', { class: 'cfg-cli-group__head' }, [
      el('div', { class: 'cfg-cli-group__title', text: 'Galería de fotos' }),
    ]);
    const refresh = el('button', { class: 'btn btn--sm', type: 'button', text: 'Actualizar lista' });
    refresh.addEventListener('click', () => loadSupport(true));
    const uploadStatus = el('span', { class: 'cfg-help cfg-cli-avatar-uploadstatus' });
    const uploadInput = el('input', {
      type: 'file',
      accept: 'image/png,image/jpeg,image/webp,image/gif',
      multiple: true,
      hidden: true,
    });
    const uploadBtn = el('button', { class: 'btn btn--sm btn--primary', type: 'button', text: 'Subir fotos' });
    uploadBtn.addEventListener('click', () => uploadInput.click());
    uploadInput.addEventListener('change', async () => {
      const files = Array.from(uploadInput.files || []);
      uploadInput.value = '';
      if (!files.length) return;
      let uploaded = 0;
      let failed = 0;
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        uploadStatus.textContent = `Subiendo ${index + 1} de ${files.length}…`;
        if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
          failed += 1;
          continue;
        }
        if (file.size > 5 * 1024 * 1024) {
          failed += 1;
          continue;
        }
        const form = new FormData();
        form.append('file', file);
        try {
          const response = await fetch('/api/config/public-avatars/upload', {
            method: 'POST',
            headers: { 'X-Host-Token': ctx.api.token },
            body: form,
          });
          if (!response.ok) {
            let detail = `No se pudo subir ${file.name} (${response.status})`;
            try { const payload = await response.json(); if (payload.detail) detail = String(payload.detail); } catch { /* sin json */ }
            throw new Error(detail);
          }
          uploaded += 1;
        } catch (err) {
          failed += 1;
          console.warn('[config_cliente] subir foto', err);
        }
      }
      uploadStatus.textContent = uploaded || failed
        ? `${uploaded} subida(s)${failed ? ` · ${failed} con error` : ''}.`
        : '';
      if (uploaded) {
        showToastCtx(`${uploaded} foto(s) subida(s).`, 'ok');
        await loadSupport(true);
      } else {
        showToastCtx('No se pudo subir ninguna foto. Revisá formato y tamaño (máx. 5 MB).', 'err');
      }
    });
    headRow.append(uploadBtn, uploadInput, refresh);
    gallery.appendChild(headRow);
    gallery.appendChild(uploadStatus);
    const galleryList = el('div', { class: 'cfg-cli-avatar-list' });
    gallery.appendChild(galleryList);
    gallery.appendChild(el('p', {
      class: 'cfg-help',
      text: 'Podés seleccionar varias fotos a la vez (PNG, JPG, WEBP o GIF, hasta 5 MB cada una). Hacé clic en una foto para verla en grande; podés eliminarla con la X.',
    }));
    panel.appendChild(gallery);

    const mappingCard = el('div', { class: 'cfg-cli-group' });
    mappingCard.appendChild(el('div', { class: 'cfg-cli-group__title', text: 'Asignación por PC' }));
    const mappingHost = el('div', { class: 'cfg-cli-map-host' });
    mappingCard.appendChild(mappingHost);
    panel.appendChild(mappingCard);

    state.controls.avatars.refs = { galleryList, mappingHost, mappingCard };

    function updateMappingVisibility() {
      mappingCard.classList.toggle('hidden', state.avatarMode !== 'per_station');
    }

    function renderGallery() {
      clear(galleryList);
      if (!state.avatars.length) {
        galleryList.appendChild(el('span', {
          class: 'muted',
          text: state.supportError ? `No se pudieron leer las fotos (${state.supportError}).` : 'No hay fotos públicas subidas todavía.',
        }));
        return;
      }
      for (const avatar of state.avatars) {
        const card = el('div', { class: 'cfg-cli-avatar-card' });
        const image = el('img', {
          src: avatar.url,
          alt: safeStr(avatar.filename) || 'Foto pública',
          loading: 'lazy',
          title: 'Clic para ver en grande',
        });
        image.addEventListener('click', () => {
          try { window.open(avatar.url, '_blank', 'noopener'); } catch { /* popup bloqueado */ }
        });
        const remove = el('button', {
          class: 'cfg-cli-avatar-card__remove',
          type: 'button',
          text: '×',
          title: 'Eliminar esta foto',
          attrs: { 'aria-label': `Eliminar ${avatar.filename}` },
        });
        remove.addEventListener('click', async () => {
          const ok = await askConfirm(ctx, {
            title: 'Eliminar foto pública',
            text: `¿Eliminar "${safeStr(avatar.filename)}"? Esta acción no se puede deshacer.`,
            ok: 'Eliminar',
            cancel: 'Cancelar',
          });
          if (!ok) return;
          try {
            await ctx.api.del(`/config/public-avatars/${encodeURIComponent(avatar.filename)}`);
            showToastCtx('Foto eliminada.', 'ok');
            await loadSupport(true);
          } catch (err) {
            showToastCtx(describeError(err, 'No se pudo eliminar la foto.'), 'err');
          }
        });
        card.append(image, el('span', { class: 'cfg-cli-avatar-card__name', text: safeStr(avatar.filename) }), remove);
        galleryList.appendChild(card);
      }
    }

    function stationRows() {
      const rows = [];
      if (state.stations.length) {
        for (const station of state.stations) {
          rows.push({ id: safeStr(station.id), label: safeStr(station.name) || `PC ${station.id}` });
        }
        const known = new Set(rows.map((row) => row.id));
        for (const key of Object.keys(state.avatarMap)) {
          if (!known.has(String(key))) rows.push({ id: String(key), label: `PC ${key} (no listada)` });
        }
      } else {
        const keys = Object.keys(state.avatarMap);
        if (keys.length) {
          for (const key of keys) rows.push({ id: String(key), label: `PC ${key}` });
        }
      }
      return rows;
    }

    function avatarOptions(select, current) {
      select.appendChild(el('option', { value: '', text: 'Sin foto' }));
      const values = [];
      for (const avatar of state.avatars) {
        const value = safeStr(avatar.url || avatar.filename);
        if (!value) continue;
        if (values.includes(value)) continue;
        values.push(value);
        select.appendChild(el('option', { value, text: safeStr(avatar.filename) || fileName(value) }));
      }
      const currentValue = safeStr(current);
      if (currentValue && !values.includes(currentValue)) {
        select.appendChild(el('option', { value: currentValue, text: `${fileName(currentValue)} (actual)` }));
        values.push(currentValue);
      }
      select.value = currentValue && values.includes(currentValue) ? currentValue : '';
    }

    function renderMapping() {
      clear(mappingHost);
      const rows = stationRows();
      if (!rows.length) {
        mappingHost.appendChild(el('div', {
          class: 'cfg-cli-empty muted',
          text: 'No se pudieron cargar las PCs (GET /stations/) y no hay asignaciones guardadas.',
        }));
        return;
      }
      const table = el('table', { class: 'adm-table cfg-cli-table cfg-cli-map-table' });
      table.appendChild(el('thead', {}, [
        el('tr', {}, [el('th', { text: 'PC' }), el('th', { text: 'Foto asignada' })]),
      ]));
      const tbody = el('tbody');
    tbody.dataset.i18nSkip = '1';
      for (const row of rows) {
        const select = el('select', { class: 'input cfg-cli-select' });
        avatarOptions(select, state.avatarMap[row.id] || '');
        select.addEventListener('change', () => {
          if (select.value) state.avatarMap[row.id] = select.value;
          else delete state.avatarMap[row.id];
          onChanged();
        });
        tbody.appendChild(el('tr', {}, [
          el('td', {}, [el('span', { class: 'cfg-cli-map-name', text: row.label })]),
          el('td', {}, [select]),
        ]));
      }
      table.appendChild(tbody);
      mappingHost.appendChild(table);
    }

    renderGallery();
    renderMapping();
    updateMappingVisibility();
    state.controls.avatars.renderSupport = () => {
      renderGallery();
      renderMapping();
      updateMappingVisibility();
    };
  }

  function readMediaFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('No se pudo leer el archivo seleccionado.'));
      reader.readAsDataURL(file);
    });
  }

  function normalizeMediaFilePath(value) {
    let text = safeStr(value).replace(/\\/g, '/').trim();
    if (!text) return '';
    if (/^(data:|blob:)/i.test(text)) return text;
    const localOrigin = text.match(/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(\/.*)$/i);
    if (localOrigin) text = localOrigin[1];
    if (/^https?:\/\//i.test(text)) {
      try { text = new URL(text).pathname; } catch (_err) { return ''; }
    }
    if (/^[A-Za-z]:\//.test(text) || text.startsWith('//')) return '';
    if (text.startsWith('/static/')) return text;
    if (text.startsWith('static/')) return `/${text}`;
    if (text.startsWith('/media/')) return `/static${text}`;
    if (text.startsWith('media/')) return `/static/${text}`;
    return `/static/media/${text.replace(/^\/+/, '')}`;
  }

  function mediaUrlFromResponse(data) {
    const raw = safeStr(data && (data.url || data.media_url || data.path || data.image_path || data.filename));
    if (!raw) return '';
    return normalizeMediaFilePath(raw);
  }

  function uploadMediaFile(file, onProgress) {
    return new Promise((resolve, reject) => {
      if (typeof ctx.isDemo === 'function' && ctx.isDemo()) {
        let value = 0;
        const timer = setInterval(() => {
          value = Math.min(92, value + 18);
          if (typeof onProgress === 'function') onProgress(value);
        }, 90);
        readMediaFile(file).then((url) => {
          clearInterval(timer);
          if (typeof onProgress === 'function') onProgress(100);
          setTimeout(() => resolve({ url, demo: true }), 220);
        }).catch((err) => {
          clearInterval(timer);
          reject(err);
        });
        return;
      }
      const form = new FormData();
      form.append('file', file, file.name);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/config/media/upload');
      xhr.setRequestHeader('X-Host-Token', ctx && ctx.api && ctx.api.token ? ctx.api.token : '');
      xhr.responseType = 'text';
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && typeof onProgress === 'function') {
          onProgress(Math.round((ev.loaded / ev.total) * 100));
        }
      };
      xhr.onerror = () => reject(new Error('No se pudo conectar con el servidor para subir el archivo.'));
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText || '{}'); } catch (_) { data = {}; }
        if (xhr.status === 404 || xhr.status === 405) {
          reject(new Error('El servidor todavía no tiene /config/media/upload. Podés pegar la URL del archivo o actualizar el backend.'));
          return;
        }
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(new Error((data && data.detail) || `No se pudo subir el archivo (HTTP ${xhr.status}).`));
          return;
        }
        const url = mediaUrlFromResponse(data);
        if (!url) {
          reject(new Error('El servidor no devolvió la URL del archivo subido.'));
          return;
        }
        if (typeof onProgress === 'function') onProgress(100);
        resolve({ url, demo: false });
      };
      xhr.send(form);
    });
  }

  function renderUnidadesPanel(panel) {
    const selected = new Set(
      Array.isArray(state.runtime.drive_hiding?.letters)
        ? state.runtime.drive_hiding.letters.map((letter) => safeStr(letter).toUpperCase())
        : [],
    );
    const card = el('div', { class: 'cfg-cli-group' });
    card.appendChild(el('div', { class: 'cfg-cli-group__title', text: 'Ocultar unidades de disco' }));
    card.appendChild(el('p', {
      class: 'cfg-help',
      text: 'Marcá las letras que no querés que el cliente vea en el Explorador. Se ocultan del equipo; no borran archivos.',
    }));
    const grid = el('div', { class: 'cfg-cli-drives' });
    for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')) {
      const checkbox = el('input', { type: 'checkbox', value: letter });
      checkbox.checked = selected.has(letter);
      const label = el('label', { class: 'cfg-cli-drive' }, [
        checkbox,
        el('span', { class: 'cfg-cli-drive__letter', text: letter }),
      ]);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selected.add(letter);
        else selected.delete(letter);
        state.runtime.drive_hiding = { letters: [...selected].sort() };
        onChanged();
      });
      grid.appendChild(label);
    }
    card.appendChild(grid);
    card.appendChild(el('p', {
      class: 'cfg-help',
      text: 'Si no marcás ninguna, el cliente muestra todas las unidades. Los cambios se aplican al reiniciar el cliente.',
    }));
    panel.appendChild(card);
  }

  function renderInactividadPanel(panel) {
    const current = state.runtime.inactivity || {};
    const lockEnabled = el('input', { type: 'checkbox' });
    const lockMinutes = el('input', { class: 'input', type: 'number', min: '1', max: '120', step: '1', value: String(current.lock_minutes || 10) });
    const powerEnabled = el('input', { type: 'checkbox' });
    const powerMinutes = el('input', { class: 'input', type: 'number', min: '1', max: '120', step: '1', value: String(current.poweroff_minutes || 5) });
    const alertEnabled = el('input', { type: 'checkbox' });
    lockEnabled.checked = Boolean(current.lock_enabled);
    powerEnabled.checked = Boolean(current.poweroff_enabled);
    alertEnabled.checked = current.alert_enabled !== false;

    const summary = el('div', { class: 'cfg-cli-summary' });
    const summaryTitle = el('strong');
    const summaryText = el('span');
    summary.append(summaryTitle, summaryText);

    const sync = () => {
      const lockOn = Boolean(lockEnabled.checked);
      const powerOn = Boolean(powerEnabled.checked);
      const lockValue = Math.max(1, Math.min(120, Math.trunc(Number(lockMinutes.value) || 10)));
      const powerValue = Math.max(1, Math.min(120, Math.trunc(Number(powerMinutes.value) || 5)));

      state.runtime.inactivity = {
        lock_enabled: lockOn,
        lock_minutes: lockValue,
        poweroff_enabled: powerOn,
        poweroff_minutes: powerValue,
        alert_enabled: Boolean(alertEnabled.checked),
      };

      lockEnabled.disabled = !state.canEdit;
      powerEnabled.disabled = !state.canEdit;
      alertEnabled.disabled = !lockOn || !state.canEdit;
      lockMinutes.disabled = !lockOn || !state.canEdit;
      powerMinutes.disabled = !powerOn || !state.canEdit;

      const parts = [];
      if (lockOn) {
        parts.push(`A los ${lockValue} min sin mouse/teclado se pausa la sesión activa${alertEnabled.checked ? ' y se avisa al cajero' : ''}.`);
      } else {
        parts.push('El bloqueo automático está desactivado.');
      }
      if (powerOn) {
        parts.push(`Si la PC sigue sin uso ${powerValue} min más, se apaga Windows.`);
        if (!lockOn) parts.push('El apagado también aplica a PCs sin sesión.');
      } else {
        parts.push('El apagado automático está desactivado.');
      }
      if (lockOn && powerOn) {
        parts.push('Mover mouse/teclado cancela el apagado; la sesión pausada se reanuda desde el Administrador.');
      }
      summaryTitle.textContent = lockOn || powerOn ? 'Resumen de esta PC' : 'Inactividad desactivada';
      summaryText.textContent = parts.join(' ');
      onChanged();
    };
    for (const input of [lockEnabled, powerEnabled, alertEnabled]) input.addEventListener('change', sync);
    lockMinutes.addEventListener('input', sync);
    powerMinutes.addEventListener('input', sync);

    const infoCard = el('div', { class: 'cfg-cli-group' });
    infoCard.append(
      el('div', { class: 'cfg-cli-group__title', text: 'Cómo funciona' }),
      el('p', {
        class: 'cfg-help',
        text: 'Se aplica en esta PC cliente, con Ranch-Geek abierto. Vigila únicamente mouse y teclado: un video o una descarga no cuentan como actividad.',
      }),
      el('p', {
        class: 'cfg-help',
        text: 'Bloquear pausa la sesión activa y avisa al cajero. Apagar programa el apagado de Windows después del tiempo indicado; al mover mouse/teclado se cancela.',
      }),
    );

    const lockCard = el('div', { class: 'cfg-cli-group' });
    lockCard.appendChild(el('div', { class: 'cfg-cli-group__title', text: 'Bloquear por inactividad' }));
    lockCard.appendChild(el('p', {
      class: 'cfg-help',
      text: 'Sólo actúa si hay una sesión activa. Si nadie toca mouse o teclado durante este tiempo, la sesión se pausa/bloquea y el cajero recibe la alerta.',
    }));
    lockCard.append(
      el('label', { class: 'cfg-cli-check' }, [lockEnabled, el('span', { text: 'Bloquear la PC y avisar al cajero por inactividad' })]),
      el('div', { class: 'cfg-cli-field' }, [
        el('label', { class: 'cfg-cli-field-label', text: 'Minutos sin mouse/teclado para bloquear' }),
        lockMinutes,
      ]),
      el('label', { class: 'cfg-cli-check' }, [alertEnabled, el('span', { text: 'Enviar alerta al Administrador al bloquear' })]),
    );

    const powerCard = el('div', { class: 'cfg-cli-group' });
    powerCard.appendChild(el('div', { class: 'cfg-cli-group__title', text: 'Apagar la PC bloqueada' }));
    powerCard.appendChild(el('p', {
      class: 'cfg-help',
      text: 'Si la PC queda bloqueada, pausada o sin sesión y no hay mouse/teclado durante este tiempo, se apaga Windows. No se enciende sola: hay que presionar el botón físico. Una sesión activa nunca se apaga.',
    }));
    powerCard.append(
      el('label', { class: 'cfg-cli-check' }, [powerEnabled, el('span', { text: 'Apagar la PC si está bloqueada y sin uso' })]),
      el('div', { class: 'cfg-cli-field' }, [
        el('label', { class: 'cfg-cli-field-label', text: 'Minutos sin uso antes de apagar' }),
        powerMinutes,
      ]),
    );

    panel.append(infoCard, summary, lockCard, powerCard);
    sync();
  }

  function renderAccesoPanel(panel) {
    const card = el('div', { class: 'cfg-cli-group' });
    card.appendChild(el('div', { class: 'cfg-cli-group__title', text: 'Acceso del cliente' }));
    card.appendChild(el('p', {
      class: 'cfg-help',
      text: 'Formas de ingreso desde la pantalla de bloqueo. Para permitir crear cuentas nuevas, usá Registro de usuarios.',
    }));
    const client = el('input', { type: 'checkbox' });
    const admin = el('input', { type: 'checkbox' });
    const guest = el('input', { type: 'checkbox' });
    const pin = el('input', { type: 'checkbox' });
    const minutes = el('input', { class: 'input', type: 'number', min: '5', max: '240', step: '1' });
    const dashboardSelect = el('select', { class: 'input cfg-cli-select' });
    const idle = el('input', { type: 'checkbox' });
    const idleTimeout = el('input', {
      class: 'input', type: 'number', min: '30', max: '600', step: '15',
      value: String(state.idleTimeoutSeconds),
    });
    idle.checked = Boolean(state.idleScreen);
    for (const [value, label] of [['normal', 'Dashboard grande (completo)'], ['compact', 'Dashboard compacto']]) {
      dashboardSelect.appendChild(el('option', { value, text: label }));
    }
    dashboardSelect.value = state.compactDashboard ? 'compact' : 'normal';
    client.checked = Boolean(state.access.client);
    admin.checked = Boolean(state.access.admin);
    guest.checked = Boolean(state.access.guest);
    pin.checked = Boolean(state.access.show_pinpad);
    minutes.value = String(state.access.guest_minutes);
    const sync = () => {
      state.access = {
        client: Boolean(client.checked),
        admin: Boolean(admin.checked),
        guest: Boolean(guest.checked),
        guest_minutes: Math.max(5, Math.min(240, Math.trunc(Number(minutes.value) || DEFAULT_ACCESS.guest_minutes))),
        show_pinpad: Boolean(pin.checked),
      };
      state.compactDashboard = dashboardSelect.value === 'compact';
      state.idleScreen = Boolean(idle.checked);
      state.idleTimeoutSeconds = Math.max(30, Math.min(600, Math.trunc(Number(idleTimeout.value) || 120)));
      minutes.disabled = !state.access.guest || !state.canEdit;
      pin.disabled = !state.access.client || !state.canEdit;
      idleTimeout.disabled = !state.idleScreen || !state.canEdit;
      onChanged();
    };
    for (const input of [client, admin, guest, pin, idle]) input.addEventListener('change', sync);
    minutes.addEventListener('input', sync);
    idleTimeout.addEventListener('input', sync);
    dashboardSelect.addEventListener('change', sync);
    card.append(
      el('label', { class: 'cfg-cli-check' }, [client, el('span', { text: 'Permitir ingreso de clientes (usuario y contraseña)' })]),
      el('label', { class: 'cfg-cli-check' }, [admin, el('span', { text: 'Permitir ingreso de administrador/cajero' })]),
      el('label', { class: 'cfg-cli-check' }, [guest, el('span', { text: 'Permitir acceso de invitado sin cuenta' })]),
      el('div', { class: 'cfg-cli-field' }, [
        el('label', { class: 'cfg-cli-field-label', text: 'Minutos por defecto del invitado' }),
        minutes,
      ]),
      el('label', { class: 'cfg-cli-check' }, [pin, el('span', { text: 'Permitir ingreso alternativo con PIN' })]),
      el('div', { class: 'cfg-cli-field' }, [
        el('label', { class: 'cfg-cli-field-label', text: 'Tamaño del dashboard' }),
        dashboardSelect,
      ]),
      el('label', { class: 'cfg-cli-check' }, [idle, el('span', { text: 'Pantalla de reposo: reloj y tocar para ingresar la contraseña' })]),
      el('div', { class: 'cfg-cli-field' }, [
        el('label', { class: 'cfg-cli-field-label', text: 'Volver al reposo tras (segundos sin actividad)' }),
        idleTimeout,
      ]),
      el('p', { class: 'cfg-help', text: 'El PIN y las formas de ingreso se aplican al reiniciar el cliente.' }),
    );
    panel.appendChild(card);
    sync();
  }

  function renderDashboardPanel(panel) {
    const media = {
      type: state.menuMedia.video ? 'video' : (state.menuMedia.background ? 'image' : 'none'),
      url: state.menuMedia.video || state.menuMedia.background || '',
      wallpapers: Array.isArray(state.menuMedia.wallpapers) ? state.menuMedia.wallpapers.slice() : [],
      compactImages: Array.isArray(state.menuMedia.compactImages) ? state.menuMedia.compactImages.slice() : [],
    };
    const card = el('div', { class: 'cfg-cli-group cfg-cli-media' });
    card.appendChild(el('div', { class: 'cfg-cli-group__title', text: 'Dashboard / Portada del menú' }));
    card.appendChild(el('p', {
      class: 'cfg-help',
      text: 'Fondo, video y wallpapers de la portada que ve el cliente. La biblioteca se sigue configurando en Juegos → Menú.',
    }));

    const typeSelect = el('select', { class: 'input cfg-cli-select' });
    for (const [value, label] of [['none', 'Sin fondo'], ['image', 'Imagen'], ['video', 'Video']]) {
      typeSelect.appendChild(el('option', { value, text: label }));
    }
    typeSelect.value = media.type;
    const urlInput = el('input', {
      class: 'input', type: 'url', placeholder: 'https://… o /static/media/archivo.mp4',
      value: media.url, autocomplete: 'off',
    });
    const fileInput = el('input', { type: 'file', accept: 'image/*,video/*', hidden: true });
    const uploadBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Subir fondo' });
    const clearBtn = el('button', { class: 'btn btn--sm btn--danger', type: 'button', text: 'Quitar fondo' });
    const progress = el('progress', { class: 'cfg-cli-media__progress', max: 100, value: 0, hidden: true });
    const status = el('p', { class: 'cfg-help cfg-cli-media__status' });
    const preview = el('div', { class: 'cfg-cli-media__preview' });
    const wallpaperInput = el('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
    const addWallpapersBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Agregar wallpapers' });
    const wallpaperList = el('div', { class: 'cfg-cli-wallpapers' });
    const wallpaperStatus = el('p', { class: 'cfg-help' });
    const compactInput = el('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
    const addCompactBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Agregar imágenes' });
    const compactList = el('div', { class: 'cfg-cli-wallpapers' });
    const compactStatus = el('p', { class: 'cfg-help' });

    const syncState = () => {
      state.menuMedia = {
        background: media.type === 'image' ? normalizeMediaFilePath(media.url) : '',
        video: media.type === 'video' ? normalizeMediaFilePath(media.url) : '',
        wallpapers: media.wallpapers.map(normalizeMediaFilePath).filter(Boolean),
        compactImages: media.compactImages.map(normalizeMediaFilePath).filter(Boolean),
      };
      onChanged();
    };

    function renderPreview() {
      preview.textContent = '';
      if (media.type === 'none' || !media.url) {
        preview.appendChild(el('span', { class: 'cfg-cli-media__empty', text: 'Sin fondo seleccionado' }));
        return;
      }
      if (media.type === 'video') {
        const video = el('video', {
          class: 'cfg-cli-media__video',
          attrs: { autoplay: '', muted: '', loop: '', playsinline: '', preload: 'metadata' },
        });
        video.muted = true;
        video.src = media.url;
        video.addEventListener('error', () => {
          preview.textContent = '';
          preview.appendChild(el('span', { class: 'cfg-cli-media__empty', text: 'Video cargado. Se verá cuando el archivo esté publicado.' }));
        });
        preview.appendChild(video);
      } else {
        const img = el('img', { class: 'cfg-cli-media__image', alt: 'Vista previa de la portada' });
        img.src = media.url;
        img.addEventListener('error', () => {
          preview.textContent = '';
          preview.appendChild(el('span', { class: 'cfg-cli-media__empty', text: 'No se pudo cargar la vista previa.' }));
        });
        preview.appendChild(img);
      }
    }

    const renderWallpapers = () => {
      wallpaperList.textContent = '';
      if (!media.wallpapers.length) {
        wallpaperList.appendChild(el('span', { class: 'cfg-cli-media__empty', text: 'Sin wallpapers de portada.' }));
        return;
      }
      media.wallpapers.forEach((url, index) => {
        const item = el('div', { class: 'cfg-cli-wallpaper' });
        const img = el('img', { alt: `Wallpaper ${index + 1}`, loading: 'lazy' });
        img.src = url;
        const remove = el('button', { class: 'cfg-cli-wallpaper__remove', type: 'button', text: '×', title: 'Quitar wallpaper' });
        remove.addEventListener('click', () => {
          media.wallpapers.splice(index, 1);
          renderWallpapers();
          syncState();
        });
        item.append(img, remove);
        wallpaperList.appendChild(item);
      });
    };

    const renderCompact = () => {
      compactList.textContent = '';
      if (!media.compactImages.length) {
        compactList.appendChild(el('span', { class: 'cfg-cli-media__empty', text: 'Sin imágenes para el panel compacto.' }));
        return;
      }
      media.compactImages.forEach((url, index) => {
        const item = el('div', { class: 'cfg-cli-wallpaper' });
        const img = el('img', { alt: `Imagen compacto ${index + 1}`, loading: 'lazy' });
        img.src = url;
        const remove = el('button', { class: 'cfg-cli-wallpaper__remove', type: 'button', text: '×', title: 'Quitar imagen' });
        remove.addEventListener('click', () => {
          media.compactImages.splice(index, 1);
          renderCompact();
          syncState();
        });
        item.append(img, remove);
        compactList.appendChild(item);
      });
    };

    const refresh = () => {
      typeSelect.disabled = !state.canEdit;
      urlInput.disabled = !state.canEdit || media.type === 'none';
      uploadBtn.disabled = !state.canEdit || media.type === 'none' || !state.loaded;
      clearBtn.disabled = !state.canEdit;
      addWallpapersBtn.disabled = !state.canEdit || !state.loaded;
      addCompactBtn.disabled = !state.canEdit || !state.loaded;
      renderPreview();
      renderWallpapers();
      renderCompact();
    };

    typeSelect.addEventListener('change', () => {
      media.type = safeStr(typeSelect.value);
      if (media.type === 'none') media.url = '';
      urlInput.value = media.url;
      status.textContent = '';
      refresh();
      syncState();
    });
    urlInput.addEventListener('input', () => {
      media.url = safeStr(urlInput.value).trim();
      status.textContent = '';
      renderPreview();
      syncState();
    });
    uploadBtn.addEventListener('click', () => {
      if (uploadBtn.disabled) return;
      fileInput.value = '';
      fileInput.click();
    });
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const isVideo = /^video\//i.test(file.type || '');
      const isImage = /^image\//i.test(file.type || '');
      if (!isVideo && !isImage) {
        status.textContent = 'Elegí una imagen o un video.';
        return;
      }
      progress.hidden = false;
      progress.value = 0;
      uploadBtn.disabled = true;
      status.textContent = 'Subiendo fondo…';
      try {
        const result = await uploadMediaFile(file, (value) => { progress.value = value; });
        media.type = isVideo ? 'video' : 'image';
        media.url = normalizeMediaFilePath(result.url);
        typeSelect.value = media.type;
        urlInput.value = media.url;
        status.textContent = 'Fondo subido. Guardá la sección para aplicarlo.';
        refresh();
        syncState();
      } catch (err) {
        status.textContent = describeError(err, 'No se pudo subir el fondo.');
      } finally {
        progress.hidden = true;
        refresh();
      }
    });
    clearBtn.addEventListener('click', () => {
      media.type = 'none';
      media.url = '';
      typeSelect.value = 'none';
      urlInput.value = '';
      status.textContent = 'Fondo quitado. Guardá la sección para aplicarlo.';
      refresh();
      syncState();
    });
    addWallpapersBtn.addEventListener('click', () => {
      if (addWallpapersBtn.disabled) return;
      wallpaperInput.value = '';
      wallpaperInput.click();
    });
    addCompactBtn.addEventListener('click', () => {
      if (addCompactBtn.disabled) return;
      compactInput.value = '';
      compactInput.click();
    });
    compactInput.addEventListener('change', async () => {
      const files = Array.from(compactInput.files || []).filter((file) => /^image\//i.test(file.type || ''));
      if (!files.length) return;
      compactStatus.textContent = 'Subiendo imágenes…';
      addCompactBtn.disabled = true;
      try {
        for (const file of files) {
          const result = await uploadMediaFile(file);
          const url = normalizeMediaFilePath(result.url);
          if (url && !media.compactImages.includes(url)) media.compactImages.push(url);
        }
        compactStatus.textContent = 'Imágenes agregadas. Guardá la sección para aplicarlas.';
        renderCompact();
        syncState();
      } catch (err) {
        compactStatus.textContent = describeError(err, 'No se pudieron subir las imágenes.');
      } finally {
        addCompactBtn.disabled = !state.canEdit || !state.loaded;
      }
    });
    wallpaperInput.addEventListener('change', async () => {
      const files = Array.from(wallpaperInput.files || []).filter((file) => /^image\//i.test(file.type || ''));
      if (!files.length) return;
      wallpaperStatus.textContent = 'Subiendo wallpapers…';
      addWallpapersBtn.disabled = true;
      try {
        for (const file of files) {
          const result = await uploadMediaFile(file);
          const url = normalizeMediaFilePath(result.url);
          if (url && !media.wallpapers.includes(url)) media.wallpapers.push(url);
        }
        wallpaperStatus.textContent = 'Wallpapers agregados. Guardá la sección para aplicarlos.';
        renderWallpapers();
        syncState();
      } catch (err) {
        wallpaperStatus.textContent = describeError(err, 'No se pudieron subir los wallpapers.');
      } finally {
        addWallpapersBtn.disabled = !state.canEdit || !state.loaded;
      }
    });

    const fields = el('div', { class: 'cfg-cli-media__fields' }, [
      el('div', { class: 'cfg-cli-field' }, [
        el('label', { class: 'cfg-cli-field-label', text: 'Tipo de portada' }), typeSelect,
      ]),
      el('div', { class: 'cfg-cli-field cfg-cli-field--wide' }, [
        el('label', { class: 'cfg-cli-field-label', text: 'Imagen / video' }), urlInput,
      ]),
    ]);
    const uploadRow = el('div', { class: 'cfg-cli-media__upload' }, [uploadBtn, clearBtn, progress, fileInput]);
    const wallpaperSection = el('div', { class: 'cfg-cli-dashboard-wallpapers' }, [
      el('div', { class: 'cfg-cli-group__title', text: 'Wallpapers de la portada' }),
      el('p', { class: 'cfg-help', text: 'Imágenes opcionales para rotar en la portada. También podés subir varias a la vez.' }),
      el('div', { class: 'cfg-cli-media__upload' }, [addWallpapersBtn, wallpaperInput]),
      wallpaperList,
      wallpaperStatus,
    ]);
    const compactSection = el('div', { class: 'cfg-cli-dashboard-wallpapers' }, [
      el('div', { class: 'cfg-cli-group__title', text: 'Imágenes del panel compacto' }),
      el('p', { class: 'cfg-help', text: 'Se muestran abajo de los botones del dashboard compacto, rotando. No se deforman (se ajustan sin estirarse).' }),
      el('div', { class: 'cfg-cli-media__upload' }, [addCompactBtn, compactInput]),
      compactList,
      compactStatus,
    ]);
    card.append(fields, uploadRow, preview, status, wallpaperSection, compactSection);
    panel.appendChild(card);
    refresh();
  }

  function readBgVariant(config, prefix) {
    const cfg = config && typeof config === 'object' ? config : {};
    const type = safeStr(cfg[`${prefix}_type`]).toLowerCase();
    return {
      type: ['none', 'image', 'video'].includes(type) ? type : '',
      url: normalizeMediaFilePath(cfg[`${prefix}_url`]),
    };
  }

  function renderBgVariantEditor(panel, kind) {
    const prefix = kind === 'idle' ? 'client_idle_bg' : 'client_login_bg';
    const stateKey = kind === 'idle' ? 'idleBg' : 'loginBg';
    const current = { ...(state[stateKey] || { type: '', url: '' }) };
    const title = kind === 'idle' ? 'Fondo de la pantalla de reposo' : 'Fondo de inicio de sesión';
    const card = el('div', { class: 'cfg-cli-group cfg-cli-media' });
    card.appendChild(el('div', { class: 'cfg-cli-group__title', text: title }));
    card.appendChild(el('p', {
      class: 'cfg-help',
      text: kind === 'idle'
        ? 'Imagen o video del reloj de reposo. Si no elegís uno, se usa el fondo general.'
        : 'Imagen o video detrás del formulario de usuario y contraseña. Si no elegís uno, se usa el fondo general.',
    }));

    const typeSelect = el('select', { class: 'input cfg-cli-select' });
    for (const [value, label] of [
      ['', 'Usar fondo general (respaldo)'],
      ['none', 'Sin fondo'],
      ['image', 'Imagen'],
      ['video', 'Video'],
    ]) typeSelect.appendChild(el('option', { value, text: label }));
    typeSelect.value = current.type;

    const urlInput = el('input', {
      class: 'input', type: 'url', placeholder: 'https://… o /static/media/archivo.mp4',
      value: current.url, autocomplete: 'off',
    });
    const fileInput = el('input', { type: 'file', accept: 'image/*,video/*', hidden: true });
    const uploadBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Subir archivo' });
    const clearBtn = el('button', { class: 'btn btn--sm btn--danger', type: 'button', text: 'Quitar' });
    const progress = el('progress', { class: 'cfg-cli-media__progress', max: 100, value: 0, hidden: true });
    const status = el('p', { class: 'cfg-help cfg-cli-media__status' });
    const preview = el('div', { class: 'cfg-cli-media__preview' });
    const saveBtn = el('button', { class: 'btn btn--sm btn--primary', type: 'button', text: 'Guardar fondo' });

    const fields = el('div', { class: 'cfg-cli-media__fields' }, [
      el('div', { class: 'cfg-cli-field' }, [
        el('label', { class: 'cfg-cli-field-label', text: 'Fondo' }), typeSelect,
      ]),
      el('div', { class: 'cfg-cli-field cfg-cli-field--wide' }, [
        el('label', { class: 'cfg-cli-field-label', text: 'URL del archivo' }), urlInput,
      ]),
    ]);
    const uploadRow = el('div', { class: 'cfg-cli-media__upload' }, [uploadBtn, clearBtn, progress, fileInput]);
    const actions = el('div', { class: 'cfg-cli-media__actions' }, [saveBtn]);

    function renderPreview() {
      preview.textContent = '';
      if (!current.type) {
        preview.appendChild(el('span', { class: 'cfg-cli-media__empty', text: 'Usa el fondo general del cliente.' }));
        return;
      }
      if (current.type === 'none' || !current.url) {
        preview.appendChild(el('span', { class: 'cfg-cli-media__empty', text: 'Sin fondo para esta pantalla.' }));
        return;
      }
      if (current.type === 'video') {
        const video = el('video', {
          class: 'cfg-cli-media__video',
          attrs: { autoplay: '', muted: '', loop: '', playsinline: '', preload: 'metadata' },
        });
        video.muted = true;
        video.src = current.url;
        video.addEventListener('error', () => {
          preview.textContent = '';
          preview.appendChild(el('span', { class: 'cfg-cli-media__empty', text: 'No se pudo cargar el video.' }));
        });
        preview.appendChild(video);
      } else {
        const img = el('img', { class: 'cfg-cli-media__image', alt: title });
        img.src = current.url;
        img.addEventListener('error', () => {
          preview.textContent = '';
          preview.appendChild(el('span', { class: 'cfg-cli-media__empty', text: 'No se pudo cargar la imagen.' }));
        });
        preview.appendChild(img);
      }
    }

    function refresh() {
      const inherits = !current.type;
      urlInput.disabled = !state.canEdit || inherits || current.type === 'none';
      uploadBtn.disabled = !state.canEdit || !state.loaded || inherits || current.type === 'none';
      clearBtn.disabled = !state.canEdit;
      saveBtn.disabled = !state.canEdit;
      renderPreview();
    }

    typeSelect.addEventListener('change', () => {
      current.type = safeStr(typeSelect.value);
      if (current.type === 'none' || !current.type) current.url = '';
      status.textContent = '';
      refresh();
    });
    urlInput.addEventListener('input', () => {
      current.url = safeStr(urlInput.value).trim();
      status.textContent = '';
      refresh();
    });
    uploadBtn.addEventListener('click', () => {
      if (uploadBtn.disabled) return;
      fileInput.value = '';
      fileInput.click();
    });
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const isVideo = /^video\//i.test(file.type || '');
      const isImage = /^image\//i.test(file.type || '');
      if (!isVideo && !isImage) {
        status.textContent = 'Formato no compatible. Elegí una imagen o un video.';
        return;
      }
      progress.hidden = false;
      progress.value = 0;
      uploadBtn.disabled = true;
      status.textContent = 'Subiendo archivo…';
      try {
        const result = await uploadMediaFile(file, (value) => { progress.value = value; });
        current.type = isVideo ? 'video' : 'image';
        current.url = result.url;
        typeSelect.value = current.type;
        status.textContent = 'Archivo subido. Guardá el fondo para aplicarlo.';
        refresh();
      } catch (err) {
        status.textContent = describeError(err, 'No se pudo subir el archivo.');
      } finally {
        progress.hidden = true;
        refresh();
      }
    });
    clearBtn.addEventListener('click', () => {
      current.type = 'none';
      current.url = '';
      typeSelect.value = 'none';
      urlInput.value = '';
      status.textContent = 'Fondo quitado. Guardá para aplicarlo.';
      refresh();
    });
    saveBtn.addEventListener('click', async () => {
      if (!state.canEdit) return;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Guardando…';
      try {
        const url = current.type === 'image' || current.type === 'video'
          ? normalizeMediaFilePath(current.url)
          : '';
        await ctx.api.post('/config/bulk', { items: {
          [`${prefix}_type`]: current.type,
          [`${prefix}_url`]: url,
        } });
        state[stateKey] = { type: current.type, url };
        status.textContent = 'Fondo guardado.';
        showToastCtx(`${title} guardado.`, 'ok');
      } catch (err) {
        status.textContent = describeError(err, 'No se pudo guardar el fondo.');
        showToastCtx(status.textContent, 'err');
      } finally {
        saveBtn.textContent = 'Guardar fondo';
        refresh();
      }
    });

    card.append(fields, uploadRow, actions, preview, status);
    panel.appendChild(card);
    refresh();
  }

  function renderFondoClientePanel(panel) {
    renderBgVariantEditor(panel, 'idle');
    renderBgVariantEditor(panel, 'login');
    const current = {
      type: ['none', 'image', 'video'].includes(state.clientBg.type) ? state.clientBg.type : 'none',
      url: safeStr(state.clientBg.url),
      scope: ['both', 'lockscreen', 'panel'].includes(state.clientBg.scope) ? state.clientBg.scope : 'both',
    };
    const card = el('div', { class: 'cfg-cli-group cfg-cli-media' });
    card.appendChild(el('div', { class: 'cfg-cli-group__title', text: 'Fondo general (respaldo / panel)' }));
    card.appendChild(el('p', {
      class: 'cfg-help',
      text: 'Se usa en el panel del cliente y como respaldo cuando reposo o inicio de sesión no tienen un fondo propio.',
    }));

    const typeSelect = el('select', { class: 'input cfg-cli-select' });
    for (const [value, label] of [['none', 'Sin fondo'], ['image', 'Imagen'], ['video', 'Video']]) {
      typeSelect.appendChild(el('option', { value, text: label }));
    }
    typeSelect.value = current.type;
    const scopeSelect = el('select', { class: 'input cfg-cli-select' });
    for (const [value, label] of [['both', 'Ambos'], ['lockscreen', 'Bloqueo'], ['panel', 'Panel']]) {
      scopeSelect.appendChild(el('option', { value, text: label }));
    }
    scopeSelect.value = current.scope;
    const urlInput = el('input', {
      class: 'input',
      type: 'url',
      placeholder: 'https://… o /static/media/archivo.mp4',
      value: current.url,
      autocomplete: 'off',
    });
    const fileInput = el('input', {
      type: 'file',
      accept: 'image/*,video/*',
      hidden: true,
    });
    const uploadBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Subir archivo' });
    const progress = el('progress', { class: 'cfg-cli-media__progress', max: 100, value: 0, hidden: true });
    const status = el('p', { class: 'cfg-help cfg-cli-media__status' });
    const preview = el('div', { class: 'cfg-cli-media__preview' });
    const clearBtn = el('button', { class: 'btn btn--sm btn--danger', type: 'button', text: 'Quitar' });
    const saveBtn = el('button', { class: 'btn btn--sm btn--primary', type: 'button', text: 'Guardar fondo', disabled: true });

    const fields = el('div', { class: 'cfg-cli-media__fields' }, [
      el('div', { class: 'cfg-cli-field' }, [
        el('label', { class: 'cfg-cli-field-label', text: 'Tipo de fondo' }), typeSelect,
      ]),
      el('div', { class: 'cfg-cli-field' }, [
        el('label', { class: 'cfg-cli-field-label', text: 'Aplicar a' }), scopeSelect,
      ]),
      el('div', { class: 'cfg-cli-field cfg-cli-field--wide' }, [
        el('label', { class: 'cfg-cli-field-label', text: 'URL del archivo' }), urlInput,
      ]),
    ]);
    const uploadRow = el('div', { class: 'cfg-cli-media__upload' }, [uploadBtn, progress, clearBtn]);
    uploadRow.appendChild(fileInput);
    const actions = el('div', { class: 'cfg-cli-media__actions' }, [saveBtn]);

    function renderPreview() {
      preview.textContent = '';
      const url = safeStr(current.url);
      if (current.type === 'none' || !url) {
        preview.appendChild(el('span', { class: 'cfg-cli-media__empty', text: 'Sin fondo seleccionado' }));
        return;
      }
      if (current.type === 'video') {
        const video = el('video', {
          class: 'cfg-cli-media__video',
          attrs: { autoplay: '', muted: '', loop: '', playsinline: '', preload: 'metadata' },
        });
        video.muted = true;
        video.src = url;
        video.addEventListener('error', () => {
          preview.textContent = '';
          const fallback = el('div', { class: 'cfg-cli-media__videofallback' }, [
            el('span', { class: 'cfg-cli-media__videoicon', text: '▶' }),
            el('span', { text: 'Video cargado. La vista previa se reproduce cuando el archivo esté disponible en el servidor.' }),
          ]);
          preview.appendChild(fallback);
        });
        preview.appendChild(video);
      } else {
        const img = el('img', { class: 'cfg-cli-media__image', alt: 'Vista previa del fondo del cliente' });
        img.src = url;
        img.addEventListener('error', () => {
          preview.textContent = '';
          preview.appendChild(el('span', { class: 'cfg-cli-media__empty', text: 'No se pudo cargar la vista previa.' }));
        });
        preview.appendChild(img);
      }
    }

    const wantsSave = () => JSON.stringify(current) !== JSON.stringify({
      type: ['none', 'image', 'video'].includes(state.clientBg.type) ? state.clientBg.type : 'none',
      url: safeStr(state.clientBg.url),
      scope: ['both', 'lockscreen', 'panel'].includes(state.clientBg.scope) ? state.clientBg.scope : 'both',
    });
    function refresh() {
      typeSelect.value = current.type;
      scopeSelect.value = current.scope;
      urlInput.value = current.url;
      const noBackground = current.type === 'none';
      urlInput.disabled = noBackground || !state.canEdit;
      uploadBtn.disabled = noBackground || !state.canEdit || !state.loaded;
      clearBtn.disabled = !state.canEdit;
      saveBtn.disabled = !state.canEdit || !wantsSave();
      renderPreview();
    }

    typeSelect.addEventListener('change', () => {
      current.type = safeStr(typeSelect.value);
      if (current.type === 'none') current.url = '';
      status.textContent = '';
      refresh();
    });
    scopeSelect.addEventListener('change', () => {
      current.scope = safeStr(scopeSelect.value);
      refresh();
    });
    urlInput.addEventListener('input', () => {
      current.url = safeStr(urlInput.value).trim();
      status.textContent = '';
      refresh();
    });
    uploadBtn.addEventListener('click', () => {
      if (!fileInput || uploadBtn.disabled) return;
      fileInput.value = '';
      fileInput.click();
    });
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const isVideo = /^video\//i.test(file.type || '');
      const isImage = /^image\//i.test(file.type || '');
      if (!isVideo && !isImage) {
        status.textContent = 'Formato no compatible. Elegí una imagen o un video.';
        return;
      }
      progress.hidden = false;
      progress.value = 0;
      uploadBtn.disabled = true;
      status.textContent = 'Subiendo archivo…';
      try {
        const result = await uploadMediaFile(file, (value) => { progress.value = value; });
        current.type = isVideo ? 'video' : 'image';
        current.url = result.url;
        status.textContent = result.demo
          ? 'Archivo cargado localmente en modo demo. Guardá el fondo para persistirlo.'
          : 'Archivo subido. Guardá el fondo para aplicarlo.';
        refresh();
      } catch (err) {
        status.textContent = describeError(err, 'No se pudo subir el archivo.');
      } finally {
        progress.hidden = true;
        uploadBtn.disabled = !state.canEdit || current.type === 'none';
      }
    });
    clearBtn.addEventListener('click', () => {
      current.type = 'none';
      current.url = '';
      status.textContent = 'Fondo quitado. Guardá para aplicarlo.';
      refresh();
    });
    saveBtn.addEventListener('click', async () => {
      if (!state.canEdit || saveBtn.disabled) return;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Guardando…';
      try {
        await ctx.api.post('/config/bulk', {
          items: {
            client_bg_type: current.type,
            client_bg_url: current.type === 'none' ? '' : normalizeMediaFilePath(current.url),
            client_bg_scope: current.scope,
          },
        });
        state.clientBg = { type: current.type, url: current.type === 'none' ? '' : normalizeMediaFilePath(current.url), scope: current.scope };
        try { localStorage.setItem('adm.demo.client_bg', JSON.stringify(state.clientBg)); } catch (_) { /* privado */ }
        status.textContent = 'Fondo del cliente guardado.';
        showToastCtx('Fondo del cliente guardado.', 'ok');
        refresh();
      } catch (err) {
        if (typeof ctx.isDemo === 'function' && ctx.isDemo()) {
          state.clientBg = { type: current.type, url: current.type === 'none' ? '' : current.url, scope: current.scope };
          try { localStorage.setItem('adm.demo.client_bg', JSON.stringify(state.clientBg)); } catch (_) { /* privado */ }
          status.textContent = 'No se pudo guardar en el servidor demo; el fondo quedó respaldado localmente.';
          showToastCtx(status.textContent, 'warn');
        } else {
          status.textContent = describeError(err, 'No se pudo guardar el fondo del cliente.');
          showToastCtx(status.textContent, 'err');
        }
      } finally {
        saveBtn.textContent = 'Guardar fondo';
        refresh();
      }
    });

    card.append(fields, uploadRow, actions, preview, status);
    panel.appendChild(card);
    refresh();
  }

  function renderPantallaInicioPanel(panel) {
    const current = {
      enabled: Boolean(state.bootScreen.enabled),
      url: safeStr(state.bootScreen.url),
      fit: state.bootScreen.fit === 'contain' ? 'contain' : 'cover',
      duration: Math.max(0, Math.trunc(numericValue(state.bootScreen.duration, 15000, 0, 600000))),
      message: safeStr(state.bootScreen.message) || 'Cargando…',
    };
    const card = el('div', { class: 'cfg-cli-group cfg-cli-media' });
    card.appendChild(el('div', { class: 'cfg-cli-group__title', text: 'Pantalla de inicio (antes de entrar a Windows)' }));
    card.appendChild(el('p', { class: 'cfg-help', text: 'Imagen, GIF o video que se muestra al arrancar el equipo. Es independiente de la pantalla de "entrando a sesión".' }));

    const enabled = el('input', { type: 'checkbox', checked: current.enabled });
    const enabledRow = el('label', { class: 'cfg-check' }, [enabled, el('span', { text: 'Mostrar al iniciar el equipo' })]);

    const urlInput = el('input', { class: 'input', type: 'url', placeholder: 'https://…/inicio.gif o inicio.mp4', value: current.url, autocomplete: 'off' });
    const fitSelect = el('select', { class: 'input' }, [
      el('option', { value: 'cover', text: 'Cubrir toda la pantalla (fondo)' }),
      el('option', { value: 'contain', text: 'Centrada (imagen completa)' }),
    ]);
    fitSelect.value = current.fit;
    const durationInput = el('input', { class: 'input', type: 'number', min: '0', step: '500', value: String(current.duration) });
    const messageInput = el('input', { class: 'input', type: 'text', maxlength: '120', placeholder: 'Cargando…', value: current.message, autocomplete: 'off' });

    const fileInput = el('input', { type: 'file', accept: 'image/gif,image/*,video/mp4,video/webm', hidden: true });
    const uploadBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Subir archivo' });
    const clearBtn = el('button', { class: 'btn btn--sm btn--danger', type: 'button', text: 'Quitar' });
    const status = el('p', { class: 'cfg-help cfg-cli-media__status' });
    const preview = el('div', { class: 'cfg-cli-media__preview cfg-loading-preview' });
    const saveBtn = el('button', { class: 'btn btn--sm btn--primary', type: 'button', text: 'Guardar pantalla de inicio' });

    const fields = el('div', { class: 'cfg-cli-media__fields' }, [
      el('div', { class: 'cfg-cli-field cfg-cli-field--wide' }, [el('label', { class: 'cfg-cli-field-label', text: 'Archivo / URL' }), urlInput]),
      el('div', { class: 'cfg-cli-field' }, [el('label', { class: 'cfg-cli-field-label', text: 'Modo' }), fitSelect]),
      el('div', { class: 'cfg-cli-field' }, [el('label', { class: 'cfg-cli-field-label', text: 'Duración (ms · 0 = hasta cargar)' }), durationInput]),
      el('div', { class: 'cfg-cli-field cfg-cli-field--wide' }, [el('label', { class: 'cfg-cli-field-label', text: 'Mensaje' }), messageInput]),
    ]);

    function renderPreview() {
      preview.textContent = '';
      if (!current.url) { preview.appendChild(el('span', { class: 'cfg-cli-media__empty', text: 'Sin archivo seleccionado' })); return; }
      if (/\.(mp4|webm|ogv)(\?|#|$)/i.test(current.url)) {
        const video = el('video', { class: 'cfg-cli-media__image', muted: '', autoplay: '', loop: '' });
        video.muted = true;
        video.src = current.url;
        preview.appendChild(video);
        return;
      }
      const img = el('img', { class: 'cfg-cli-media__image', alt: 'Vista previa' });
      img.src = current.url;
      img.addEventListener('error', () => { preview.textContent = ''; preview.appendChild(el('span', { class: 'cfg-cli-media__empty', text: 'No se pudo cargar el archivo.' })); });
      preview.appendChild(img);
    }

    const refresh = () => {
      urlInput.disabled = !state.canEdit;
      fitSelect.disabled = !state.canEdit;
      durationInput.disabled = !state.canEdit;
      messageInput.disabled = !state.canEdit;
      uploadBtn.disabled = !state.canEdit || !state.loaded;
      clearBtn.disabled = !state.canEdit;
      saveBtn.disabled = !state.canEdit || !state.loaded;
      renderPreview();
    };

    enabled.addEventListener('change', () => { current.enabled = enabled.checked; status.textContent = ''; });
    urlInput.addEventListener('input', () => { current.url = safeStr(urlInput.value).trim(); status.textContent = ''; renderPreview(); });
    fitSelect.addEventListener('change', () => { current.fit = fitSelect.value === 'contain' ? 'contain' : 'cover'; status.textContent = ''; });
    durationInput.addEventListener('input', () => { current.duration = Math.max(0, Math.trunc(numericValue(durationInput.value, 0, 0, 600000))); status.textContent = ''; });
    messageInput.addEventListener('input', () => { current.message = safeStr(messageInput.value).trim(); status.textContent = ''; });
    // "Quitar" borra la pantalla de inicio de verdad: limpia el campo, la
    // desactiva y guarda en el servidor en el mismo paso.
    clearBtn.addEventListener('click', async () => {
      if (clearBtn.disabled) return;
      const ok = await askConfirm(ctx, {
        title: 'Quitar pantalla de inicio',
        text: 'Se borra la imagen/GIF/video configurado y se desactiva al arrancar. ¿Continuar?',
        ok: 'Quitar',
      });
      if (!ok) return;
      clearBtn.disabled = true;
      try {
        await ctx.api.post('/config/bulk', {
          items: {
            client_boot_enabled: 'false',
            client_boot_media_url: '',
            client_boot_fit: current.fit,
            client_boot_duration_ms: String(current.duration),
            client_boot_message: current.message,
          },
        });
        current.url = '';
        current.enabled = false;
        enabled.checked = false;
        urlInput.value = '';
        state.bootScreen = { ...current };
        status.textContent = 'Pantalla de inicio quitada.';
        showToastCtx('Pantalla de inicio quitada.', 'ok');
        renderPreview();
      } catch (err) {
        status.textContent = describeError(err, 'No se pudo quitar la pantalla de inicio.');
        showToastCtx(status.textContent, 'err');
      } finally {
        clearBtn.disabled = !state.canEdit;
      }
    });

    uploadBtn.addEventListener('click', () => { if (!uploadBtn.disabled) { fileInput.value = ''; fileInput.click(); } });
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const name = String(file.name || '');
      const isVideo = /\.(mp4|webm|ogv)$/i.test(name) || /^video\//i.test(file.type || '');
      if (!isVideo && !/^image\//i.test(file.type || '')) {
        status.textContent = 'Elegí una imagen, GIF o video (MP4/WEBM).';
        return;
      }
      if (file.size > 25 * 1024 * 1024) {
        status.textContent = 'El archivo supera 25 MB.';
        return;
      }
      uploadBtn.disabled = true;
      status.textContent = 'Subiendo archivo…';
      try {
        const result = await uploadMediaFile(file);
        current.url = result.url;
        urlInput.value = current.url;
        status.textContent = result.demo
          ? 'Archivo cargado localmente (modo demo). Guardá para persistirlo.'
          : 'Archivo subido. Guardá para aplicarlo.';
        renderPreview();
      } catch (err) {
        status.textContent = describeError(err, 'No se pudo subir el archivo.');
      } finally {
        uploadBtn.disabled = !state.canEdit;
      }
    });

    saveBtn.addEventListener('click', async () => {
      if (saveBtn.disabled) return;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Guardando…';
      try {
        await ctx.api.post('/config/bulk', {
          items: {
            client_boot_enabled: current.enabled ? 'true' : 'false',
            client_boot_media_url: normalizeMediaFilePath(current.url),
            client_boot_fit: current.fit,
            client_boot_duration_ms: String(current.duration),
            client_boot_message: current.message,
          },
        });
        state.bootScreen = { ...current };
        status.textContent = 'Pantalla de inicio guardada.';
        showToastCtx('Pantalla de inicio guardada.', 'ok');
        refresh();
      } catch (err) {
        status.textContent = describeError(err, 'No se pudo guardar la pantalla de inicio.');
        showToastCtx(status.textContent, 'err');
      } finally {
        saveBtn.textContent = 'Guardar pantalla de inicio';
        saveBtn.disabled = !state.canEdit || !state.loaded;
      }
    });

    card.append(fields, enabledRow, el('div', { class: 'cfg-cli-media__upload' }, [uploadBtn, clearBtn, fileInput]), saveBtn, preview, status);
    panel.appendChild(card);
    refresh();
  }

  function renderPantallaCargaPanel(panel) {
    const current = {
      enabled: Boolean(state.loadingScreen.enabled),
      url: safeStr(state.loadingScreen.url),
      duration: Math.max(0, Math.trunc(numericValue(state.loadingScreen.duration, 0, 0, 3600000))),
      message: safeStr(state.loadingScreen.message),
    };
    const card = el('div', { class: 'cfg-cli-group cfg-cli-media' });
    card.appendChild(el('div', { class: 'cfg-cli-group__title', text: 'Pantalla de carga' }));
    card.appendChild(el('p', { class: 'cfg-help', text: 'Imagen, GIF o video (MP4/WEBM/OGV) que se muestra mientras el cliente inicia. La duración indica el tiempo mínimo en pantalla: usá 8060–20000 ms para tapar la carga de Windows.' }));
    const enabled = el('input', { type: 'checkbox', checked: current.enabled });
    const enabledRow = el('label', { class: 'cfg-check' }, [enabled, el('span', { text: 'Mostrar pantalla de carga' })]);
    const urlInput = el('input', { class: 'input', type: 'url', placeholder: 'https://…/carga.gif o carga.mp4', value: current.url, autocomplete: 'off' });
    const durationInput = el('input', { class: 'input', type: 'number', min: '0', step: '100', value: String(current.duration) });
    const messageInput = el('input', { class: 'input', type: 'text', maxlength: '120', placeholder: 'Cargando…', value: current.message, autocomplete: 'off' });
    const fileInput = el('input', { type: 'file', accept: 'image/gif,image/*', hidden: true });
    const uploadBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Subir GIF' });
    const clearBtn = el('button', { class: 'btn btn--sm btn--danger', type: 'button', text: 'Quitar GIF' });
    const status = el('p', { class: 'cfg-help cfg-cli-media__status' });
    const preview = el('div', { class: 'cfg-cli-media__preview cfg-loading-preview' });
    const saveBtn = el('button', { class: 'btn btn--sm btn--primary', type: 'button', text: 'Guardar pantalla de carga' });
    const fields = el('div', { class: 'cfg-cli-media__fields' }, [
      el('div', { class: 'cfg-cli-field cfg-cli-field--wide' }, [el('label', { class: 'cfg-cli-field-label', text: 'GIF / URL' }), urlInput]),
      el('div', { class: 'cfg-cli-field' }, [el('label', { class: 'cfg-cli-field-label', text: 'Duración al entrar a sesión (ms)' }), durationInput]),
      el('div', { class: 'cfg-cli-field cfg-cli-field--wide' }, [el('label', { class: 'cfg-cli-field-label', text: 'Mensaje' }), messageInput]),
    ]);
    const uploadRow = el('div', { class: 'cfg-cli-media__upload' }, [uploadBtn, clearBtn, fileInput]);
    const actions = el('div', { class: 'cfg-cli-media__actions' }, [saveBtn]);
    function renderPreview() {
      preview.textContent = '';
      if (!current.url) { preview.appendChild(el('span', { class: 'cfg-cli-media__empty', text: 'Sin GIF seleccionado' })); return; }
      const img = el('img', { class: 'cfg-cli-media__image', alt: 'Vista previa de pantalla de carga' });
      img.src = current.url;
      img.addEventListener('error', () => { preview.textContent = ''; preview.appendChild(el('span', { class: 'cfg-cli-media__empty', text: 'No se pudo cargar el GIF.' })); });
      preview.appendChild(img);
    }
    const refresh = () => {
      urlInput.disabled = !state.canEdit;
      durationInput.disabled = !state.canEdit;
      messageInput.disabled = !state.canEdit;
      uploadBtn.disabled = !state.canEdit || !state.loaded;
      clearBtn.disabled = !state.canEdit;
      saveBtn.disabled = !state.canEdit || !state.loaded;
      renderPreview();
    };
    enabled.addEventListener('change', () => { current.enabled = enabled.checked; status.textContent = ''; });
    urlInput.addEventListener('input', () => { current.url = safeStr(urlInput.value).trim(); status.textContent = ''; renderPreview(); });
    durationInput.addEventListener('input', () => { current.duration = Math.max(0, Math.trunc(numericValue(durationInput.value, 0, 0, 3600000))); status.textContent = ''; });
    messageInput.addEventListener('input', () => { current.message = safeStr(messageInput.value).trim(); status.textContent = ''; });
    uploadBtn.addEventListener('click', () => { if (!uploadBtn.disabled) { fileInput.value = ''; fileInput.click(); } });
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      if (!/^image\//i.test(file.type || '')) { status.textContent = 'Elegí un archivo de imagen GIF.'; return; }
      uploadBtn.disabled = true; status.textContent = 'Subiendo GIF…';
      try {
        const result = await uploadMediaFile(file);
        current.url = result.url;
        urlInput.value = current.url;
        status.textContent = result.demo ? 'GIF cargado localmente en modo demo. Guardá para persistirlo.' : 'GIF subido. Guardá para aplicarlo.';
        renderPreview();
      } catch (err) { status.textContent = describeError(err, 'No se pudo subir el GIF.'); }
      finally { uploadBtn.disabled = !state.canEdit; }
    });
    clearBtn.addEventListener('click', () => { current.url = ''; urlInput.value = ''; status.textContent = 'GIF quitado. Guardá para aplicarlo.'; renderPreview(); });
    saveBtn.addEventListener('click', async () => {
      if (!state.canEdit || saveBtn.disabled) return;
      saveBtn.disabled = true; saveBtn.textContent = 'Guardando…';
      try {
        await ctx.api.post('/config/bulk', { items: {
          client_loading_enabled: current.enabled ? 'true' : 'false',
          client_loading_gif_url: normalizeMediaFilePath(current.url),
          client_loading_duration_ms: String(current.duration),
          client_loading_message: current.message,
        }});
        state.loadingScreen = { ...current, url: normalizeMediaFilePath(current.url) };
        status.textContent = 'Pantalla de carga guardada.';
        showToastCtx('Pantalla de carga guardada.', 'ok');
      } catch (err) {
        if (typeof ctx.isDemo === 'function' && ctx.isDemo()) {
          state.loadingScreen = { ...current };
          status.textContent = 'No se pudo guardar en el servidor demo; quedó en memoria local.';
          showToastCtx(status.textContent, 'warn');
        } else {
          status.textContent = describeError(err, 'No se pudo guardar la pantalla de carga.');
          showToastCtx(status.textContent, 'err');
        }
      } finally { saveBtn.textContent = 'Guardar pantalla de carga'; refresh(); }
    });
    card.append(enabledRow, fields, uploadRow, actions, preview, status);
    panel.appendChild(card);
    refresh();
  }

  /* ── construcción de paneles ── */
  function buildPanels() {
    clear(bodyHost);
    panels.clear();
    const builders = {
      opciones: renderOpcionesPanel,
      programas: renderProgramasPanel,
      terminacion: renderTerminacionPanel,
      archivos: renderArchivosPanel,
      kiosco: renderKioscoPanel,
      registro: renderRegistroPanel,
      avatares: renderAvataresPanel,
      dashboard: renderDashboardPanel,
      acceso: renderAccesoPanel,
      inactividad: renderInactividadPanel,
      unidades: renderUnidadesPanel,
      fondo: renderFondoClientePanel,
      inicio: renderPantallaInicioPanel,
    carga: renderPantallaCargaPanel,
    };
    for (const item of NAV) {
      const panel = el('div', { class: 'cfg-cli__panel', attrs: { role: 'tabpanel', 'aria-label': item.label } });
      builders[item.key](panel);
      panels.set(item.key, panel);
      bodyHost.appendChild(panel);
    }
    applyDependencies();
    setActive(state.active);
  }

  /* ── lectura de controles ── */
  function readSection(section, groups) {
    const out = {};
    const controls = state.controls[section] || {};
    for (const group of groups) {
      for (const def of group.fields) {
        const control = controls[def.key];
        if (!control) continue;
        if (def.type === 'check') out[def.key] = Boolean(control.checked);
        else if (def.type === 'number') {
          const decimals = def.step !== undefined && def.step < 1;
          out[def.key] = decimals
            ? numericValue(control.value, def.min || 0, def.min, def.max)
            : integerValue(control.value, def.min || 0, def.min, def.max);
        } else if (def.type === 'select') out[def.key] = safeStr(control.value);
        else out[def.key] = safeStr(control.value);
      }
    }
    return out;
  }

  function collectLevel() {
    const radios = state.controls.word_filter && state.controls.word_filter.level;
    if (!radios) return 'Medio';
    for (const level of WORD_LEVELS) {
      if (radios[level] && radios[level].checked) return level;
    }
    return 'Medio';
  }

  function collectRuntimeSection(key) {
    if (key === 'opciones') {
      return {
        session_general: readSection('session_general', FIELD_GROUPS.session_general),
        limited_time: readSection('limited_time', FIELD_GROUPS.limited_time),
        member_sessions: readSection('member_sessions', FIELD_GROUPS.member_sessions),
      };
    }
    if (key === 'programas') {
      return { prohibited_programs: { enabled: Boolean(state.controls.prohibited_programs.enabled.checked), rules: clone(state.lists.rules) || [] } };
    }
    if (key === 'terminacion') {
      return { program_termination: { mode: safeStr(state.controls.program_termination.mode.value), processes: state.lists.processes.slice() } };
    }
    if (key === 'palabras') {
      return {
        word_filter: {
          enabled: Boolean(state.controls.word_filter.enabled.checked),
          report_to_server: Boolean(state.controls.word_filter.report_to_server.checked),
          level: collectLevel(),
          show_notification: Boolean(state.controls.word_filter.show_notification.checked),
          message: safeStr(state.controls.word_filter.message.value).trim(),
          words: state.lists.words.slice(),
        },
      };
    }
    if (key === 'archivos') {
      return {
        file_protection: {
          enabled: Boolean(state.controls.file_protection.enabled.checked),
          report_to_server: Boolean(state.controls.file_protection.report_to_server.checked),
          paths: state.lists.paths.slice(),
        },
      };
    }
    if (key === 'kiosco') return { kiosk_security: readSection('kiosk_security', FIELD_GROUPS.kiosk_security) };
    if (key === 'registro') return { registration: readSection('registration', FIELD_GROUPS.registration) };
    return {};
  }

  function collectAvatars() {
    const radios = state.controls.avatars && state.controls.avatars.radios;
    let mode = 'none';
    if (radios) {
      for (const key of ['none', 'random', 'per_station']) {
        if (radios[key] && radios[key].checked) mode = key;
      }
    }
    const mapping = {};
    for (const [stationId, url] of Object.entries(state.avatarMap || {})) {
      const value = safeStr(url);
      if (value) mapping[stationId] = value;
    }
    return { mode, perStation: mapping };
  }

  function snapshot(key) {
    if (key === 'avatares') return JSON.stringify(collectAvatars());
    if (key === 'dashboard') return JSON.stringify(state.menuMedia);
    if (key === 'acceso') return JSON.stringify({
      ...state.access,
      compactDashboard: state.compactDashboard,
      idleScreen: state.idleScreen,
      idleTimeoutSeconds: state.idleTimeoutSeconds,
    });
    if (key === 'unidades') return JSON.stringify(state.runtime.drive_hiding || { letters: [] });
    if (key === 'inactividad') return JSON.stringify(state.runtime.inactivity || {});
    return JSON.stringify(collectRuntimeSection(key));
  }

  function setBaselines() {
    for (const item of NAV) state.baselines[item.key] = snapshot(item.key);
  }

  /* ── dependencias visuales ── */
  function applyDependencies() {
    const limited = state.controls.limited_time || {};
    if (limited.warn_minutes && limited.warn_before_end) limited.warn_minutes.disabled = !limited.warn_before_end.checked;

    const member = state.controls.member_sessions || {};
    if (member.low_balance_amount && member.warn_low_balance) member.low_balance_amount.disabled = !member.warn_low_balance.checked;

    const registration = state.controls.registration || {};
    if (registration.use_expiry) {
      const enabled = Boolean(registration.use_expiry.checked);
      if (registration.expiry_value) registration.expiry_value.disabled = !enabled;
      if (registration.expiry_unit) registration.expiry_unit.disabled = !enabled;
    }

    const kiosk = state.controls.kiosk_security || {};
    if (kiosk.enabled) {
      const enabled = Boolean(kiosk.enabled.checked);
      for (const key of ['block_winkey', 'block_altf4', 'block_alttab', 'block_ctrl_esc', 'block_ctrl_shift_esc', 'block_ctrl_alt_del', 'block_alt_esc', 'block_alt_space', 'disable_taskmgr_registry', 'always_on_top', 'always_behind', 'respect_taskbar', 'minimize_to_taskbar', 'block_minimize', 'block_close_button']) {
        if (kiosk[key]) kiosk[key].disabled = !enabled;
      }
      if (enabled) {
        if (kiosk.always_on_top && kiosk.always_behind) {
          kiosk.always_on_top.disabled = kiosk.always_behind.checked;
          kiosk.always_behind.disabled = kiosk.always_on_top.checked;
        }
        if (kiosk.minimize_to_taskbar && kiosk.block_minimize) {
          kiosk.minimize_to_taskbar.disabled = kiosk.block_minimize.checked;
        }
      }
    }
    if (!state.canEdit) {
      for (const control of $$('button, input, select, textarea', bodyHost)) control.disabled = true;
      saveBtn.disabled = true;
    } else if (!state.saving) {
      saveBtn.disabled = !state.loaded || !isDirty(state.active);
    }
  }

  function onChanged() {
    if (!state.alive || state.saving) return;
    state.savedFlash[state.active] = false;
    applyDependencies();
    updateFooter();
  }

  /* ── carga ── */
  async function loadSupport(force = false) {
    if (state.supportLoaded && !force) return;
    state.supportError = '';
    try {
      const [avatarsResult, stationsResult, tiersResult] = await Promise.allSettled([
        ctx.api.get('/config/public-avatars'),
        // el backend Qt usa /stations/; algunos entornos exponen /stations sin slash
        ctx.api.get('/stations/').catch(() => ctx.api.get('/stations')),
        ctx.api.get('/tariffs/tiers'),
      ]);
      if (!state.alive) return;
      state.avatars = [];
      if (avatarsResult.status === 'fulfilled' && Array.isArray(avatarsResult.value)) {
        state.avatars = avatarsResult.value
          .filter((item) => item && typeof item === 'object')
          .map((item) => ({ filename: safeStr(item.filename), url: safeStr(item.url) }));
      } else if (avatarsResult.status === 'rejected') {
        state.supportError = describeError(avatarsResult.reason, 'sin conexión');
      }
      state.stations = [];
      if (stationsResult.status === 'fulfilled' && Array.isArray(stationsResult.value)) {
        state.stations = stationsResult.value
          .filter((item) => item && typeof item === 'object' && item.id !== undefined)
          .map((item) => ({ id: item.id, name: safeStr(item.name) }));
      }
      if (tiersResult.status === 'fulfilled' && Array.isArray(tiersResult.value) && tiersResult.value.length) {
        state.tiers = tiersResult.value
          .filter((item) => item && typeof item === 'object' && (item.tier || item.slug))
          .map((item) => ({ tier: safeStr(item.tier || item.slug), label: safeStr(item.label || item.tier || item.slug) }));
      }
      state.supportLoaded = true;
      renderTierOptions();
      const avatarsControls = state.controls.avatars;
      if (avatarsControls && typeof avatarsControls.renderSupport === 'function') avatarsControls.renderSupport();
      updateFooter();
    } catch (err) {
      state.supportError = describeError(err, 'sin conexión');
    }
  }

  async function load() {
    if (state.loading) return;
    state.loading = true;
    setError('');
    clear(bodyHost);
    bodyHost.appendChild(loadingBox);
    try {
      const cfg = await ctx.api.get('/config/');
      if (!state.alive) return;
      const config = cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? cfg : {};
      state.runtime = mergeRuntime(config[RUNTIME_KEY]);
      const startScreen = safeStr(config.client_start_screen);
      state.runtime.session_general.client_start_screen = ['dashboard', 'menu'].includes(startScreen)
        ? startScreen
        : 'dashboard';
      state.avatarMode = ['none', 'random', 'per_station'].includes(safeStr(config[AVATAR_MODE_KEY]))
        ? safeStr(config[AVATAR_MODE_KEY])
        : 'none';
      const parsedMap = parseJson(config[AVATAR_MAP_KEY]);
      state.avatarMap = parsedMap && typeof parsedMap === 'object' && !Array.isArray(parsedMap)
        ? { ...parsedMap }
        : {};
      state.clientBg = {
        type: ['none', 'image', 'video'].includes(safeStr(config.client_bg_type)) ? safeStr(config.client_bg_type) : 'none',
        url: normalizeMediaFilePath(config.client_bg_url),
        scope: ['both', 'lockscreen', 'panel'].includes(safeStr(config.client_bg_scope)) ? safeStr(config.client_bg_scope) : 'both',
      };
      state.idleBg = readBgVariant(config, 'client_idle_bg');
      state.loginBg = readBgVariant(config, 'client_login_bg');
      state.loadingScreen = {
        enabled: config.client_loading_enabled === true || safeStr(config.client_loading_enabled) === 'true' || safeStr(config.client_loading_enabled) === '1',
        url: normalizeMediaFilePath(config.client_loading_gif_url),
        duration: Math.max(0, Math.trunc(numericValue(config.client_loading_duration_ms, 0, 0, 3600000))),
        message: safeStr(config.client_loading_message),
      };
      state.bootScreen = {
        enabled: !(safeStr(config.client_boot_enabled) === 'false' || safeStr(config.client_boot_enabled) === '0'),
        url: normalizeMediaFilePath(config.client_boot_media_url),
        fit: safeStr(config.client_boot_fit) === 'contain' ? 'contain' : 'cover',
        duration: Math.max(0, Math.trunc(numericValue(config.client_boot_duration_ms, 15000, 0, 600000))),
        message: safeStr(config.client_boot_message) || 'Cargando…',
      };
      const menuConfig = parseJson(config.client_menu_json);
      const menu = menuConfig && typeof menuConfig === 'object' ? menuConfig : {};
      state.menuMedia = {
        background: normalizeMediaFilePath(menu.landingBackground),
        video: normalizeMediaFilePath(menu.landingVideo),
        wallpapers: Array.isArray(menu.landingWallpapers)
          ? menu.landingWallpapers.map(normalizeMediaFilePath).filter(Boolean)
          : [],
        compactImages: Array.isArray(menu.compactImages)
          ? menu.compactImages.map(normalizeMediaFilePath).filter(Boolean)
          : [],
      };
      const loginConfig = parseJson(config.lockscreen_login_json);
      state.access = {
        client: loginConfig && loginConfig.client !== false ? true : false,
        admin: loginConfig && loginConfig.admin !== false ? true : false,
        guest: Boolean(loginConfig && loginConfig.guest),
        guest_minutes: Math.max(5, Math.min(240, Math.trunc(numericValue(
          loginConfig && loginConfig.guest_minutes, DEFAULT_ACCESS.guest_minutes, 5, 240,
        )))),
        show_pinpad: Boolean(loginConfig && loginConfig.show_pinpad),
      };
      state.compactDashboard = Boolean(
        config.client_dashboard_compact === true
        || safeStr(config.client_dashboard_compact) === 'true'
        || safeStr(config.client_dashboard_compact) === '1'
      );
      state.idleScreen = Boolean(
        config.client_idle_screen === true
        || safeStr(config.client_idle_screen) === 'true'
        || safeStr(config.client_idle_screen) === '1'
      );
      const idleSeconds = Number(config.client_idle_timeout_seconds);
      state.idleTimeoutSeconds = Number.isFinite(idleSeconds)
        ? Math.max(30, Math.min(600, Math.trunc(idleSeconds)))
        : 120;
      if (typeof ctx.isDemo === 'function' && ctx.isDemo()) {
        try {
          const localBg = JSON.parse(localStorage.getItem('adm.demo.client_bg') || 'null');
          if (localBg && typeof localBg === 'object') {
            state.clientBg = {
              type: ['none', 'image', 'video'].includes(safeStr(localBg.type)) ? safeStr(localBg.type) : 'none',
              url: safeStr(localBg.url),
              scope: ['both', 'lockscreen', 'panel'].includes(safeStr(localBg.scope)) ? safeStr(localBg.scope) : 'both',
            };
          }
        } catch (_) { /* respaldo local inválido */ }
      }
      state.lists.rules = clone(state.runtime.prohibited_programs.rules) || [];
      state.lists.processes = (state.runtime.program_termination.processes || []).map((item) => safeStr(item)).filter(Boolean);
      state.lists.words = (state.runtime.word_filter.words || []).map((item) => safeStr(item)).filter(Boolean);
      state.lists.paths = (state.runtime.file_protection.paths || []).map((item) => safeStr(item)).filter(Boolean);
      state.controls = {};
      state.loaded = true;
      state.saveError = '';
      state.failedKey = null;
      buildPanels();
      setBaselines();
      updateFooter();
      loadSupport();
    } catch (err) {
      if (!state.alive) return;
      console.error('[cfg-cli] no se pudo cargar la configuración', err);
      state.loaded = false;
      clear(bodyHost);
      setError(describeError(err, 'No se pudo leer la configuración del cliente.'), 'load');
      updateFooter();
    } finally {
      state.loading = false;
    }
  }

  function mergeRuntime(rawValue) {
    const raw = parseJson(rawValue);
    const out = clone(DEFAULT_RUNTIME) || clone(DEFAULT_RUNTIME);
    if (!raw || typeof raw !== 'object') return out;
    for (const section of Object.keys(DEFAULT_RUNTIME)) {
      const source = raw[section];
      if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
      out[section] = { ...out[section] };
      for (const key of Object.keys(DEFAULT_RUNTIME[section])) {
        if (source[key] !== undefined) out[section][key] = source[key];
      }
    }
    // coerción por definición de campos
    for (const [section, groups] of Object.entries(FIELD_GROUPS)) {
      if (!out[section]) continue;
      for (const group of groups) {
        for (const def of group.fields) {
          const value = out[section][def.key];
          if (def.type === 'check') out[section][def.key] = Boolean(value);
          else if (def.type === 'number') {
            const decimals = def.step !== undefined && def.step < 1;
            out[section][def.key] = decimals
              ? numericValue(value, DEFAULT_RUNTIME[section][def.key], def.min, def.max)
              : integerValue(value, DEFAULT_RUNTIME[section][def.key], def.min, def.max);
          } else if (def.type === 'select') {
            const options = (def.options || []).map((option) => (typeof option === 'string' ? option : option.value));
            const safeValue = safeStr(value);
            out[section][def.key] = !options.length || options.includes(safeValue)
              ? (safeValue || safeStr(DEFAULT_RUNTIME[section][def.key]))
              : safeStr(DEFAULT_RUNTIME[section][def.key]);
          } else {
            out[section][def.key] = safeStr(value);
          }
        }
      }
    }
    if (!WORD_LEVELS.includes(out.word_filter.level)) out.word_filter.level = 'Medio';
    if (!TERMINATION_MODES.includes(out.program_termination.mode)) out.program_termination.mode = 'Automático';
    if (!EXPIRY_UNITS.some((unit) => unit.value === out.registration.expiry_unit)) out.registration.expiry_unit = 'years';
    if (out.kiosk_security && out.kiosk_security.always_on_top && out.kiosk_security.always_behind) {
      // Son excluyentes: si una configuración vieja tenía las dos, dejamos la
      // ventana detrás (el comportamiento nuevo por defecto).
      out.kiosk_security.always_on_top = false;
    }
    out.word_filter.words = Array.isArray(out.word_filter.words) ? out.word_filter.words.map((item) => safeStr(item)).filter(Boolean) : [];
    out.file_protection.paths = Array.isArray(out.file_protection.paths) ? out.file_protection.paths.map((item) => safeStr(item)).filter(Boolean) : [];
    out.program_termination.processes = Array.isArray(out.program_termination.processes) ? out.program_termination.processes.map((item) => safeStr(item)).filter(Boolean) : [];
    out.prohibited_programs.rules = Array.isArray(out.prohibited_programs.rules)
      ? out.prohibited_programs.rules.filter((rule) => rule && typeof rule === 'object').map((rule) => ({
        window_title: safeStr(rule.window_title) || '%',
        exe_name: safeStr(rule.exe_name) || '%',
        action: RULE_ACTIONS.includes(rule.action) ? rule.action : 'Ignorar',
      }))
      : [];
    const driveLetters = out.drive_hiding && Array.isArray(out.drive_hiding.letters)
      ? out.drive_hiding.letters
      : [];
    out.drive_hiding = {
      letters: [...new Set(driveLetters.map((letter) => safeStr(letter).toUpperCase()).filter((letter) => /^[A-Z]$/.test(letter)))].sort(),
    };
    const inactivity = out.inactivity && typeof out.inactivity === 'object' ? out.inactivity : {};
    out.inactivity = {
      lock_enabled: Boolean(inactivity.lock_enabled),
      lock_minutes: Math.max(1, Math.min(120, Math.trunc(Number(inactivity.lock_minutes) || 10))),
      poweroff_enabled: Boolean(inactivity.poweroff_enabled),
      poweroff_minutes: Math.max(1, Math.min(120, Math.trunc(Number(inactivity.poweroff_minutes) || 5))),
      alert_enabled: inactivity.alert_enabled !== false,
    };
    return out;
  }

  /* ── guardado ── */
  async function saveActive() {
    if (!state.canEdit || state.saving || !state.loaded) return;
    const key = state.active;
    if (!isDirty(key)) {
      showToastCtx('No hay cambios para guardar en esta sección.', 'info');
      return;
    }
    state.saving = true;
    state.saveError = '';
    state.failedKey = null;
    setError('');
    setStatus('Guardando…', 'saving');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Guardando…';
    setFormDisabled(true);
    try {
      if (key === 'avatares') {
        const payload = collectAvatars();
        const items = {
          [AVATAR_MODE_KEY]: payload.mode,
          [AVATAR_MAP_KEY]: JSON.stringify(payload.perStation),
        };
        await ctx.api.post('/config/bulk', { items });
        state.avatarMode = payload.mode;
        state.avatarMap = { ...payload.perStation };
        state.baselines.avatares = JSON.stringify(collectAvatars());
        state.saveError = '';
        state.failedKey = null;
        showToastCtx('Fotos de perfil guardadas.', 'ok');
      } else if (key === 'dashboard') {
        const freshCfg = await ctx.api.get('/config/');
        const fresh = freshCfg && typeof freshCfg === 'object' ? freshCfg : {};
        const currentMenu = parseJson(fresh.client_menu_json);
        const menu = currentMenu && typeof currentMenu === 'object' ? currentMenu : {};
        menu.landingBackground = state.menuMedia.background || '';
        menu.landingVideo = state.menuMedia.video || '';
        menu.landingWallpapers = Array.isArray(state.menuMedia.wallpapers)
          ? state.menuMedia.wallpapers.filter(Boolean)
          : [];
        menu.compactImages = Array.isArray(state.menuMedia.compactImages)
          ? state.menuMedia.compactImages.filter(Boolean)
          : [];
        await ctx.api.post('/config/bulk', { items: { client_menu_json: JSON.stringify(menu) } });
        state.baselines.dashboard = JSON.stringify(state.menuMedia);
        state.saveError = '';
        state.failedKey = null;
        showToastCtx('Dashboard / portada guardado.', 'ok');
      } else if (key === 'inactividad') {
        const freshCfg = await ctx.api.get('/config/');
        const fresh = freshCfg && typeof freshCfg === 'object' ? freshCfg : {};
        const rawRuntime = parseJson(fresh[RUNTIME_KEY]);
        const runtime = rawRuntime && typeof rawRuntime === 'object' ? rawRuntime : {};
        runtime.inactivity = state.runtime.inactivity || {};
        await ctx.api.post('/config/bulk', { items: { [RUNTIME_KEY]: JSON.stringify(runtime) } });
        const current = mergeRuntime(runtime);
        state.runtime.inactivity = current.inactivity;
        state.baselines.inactividad = JSON.stringify(state.runtime.inactivity);
        state.saveError = '';
        state.failedKey = null;
        showToastCtx('Inactividad guardada.', 'ok');
      } else if (key === 'unidades') {
        const freshCfg = await ctx.api.get('/config/');
        const fresh = freshCfg && typeof freshCfg === 'object' ? freshCfg : {};
        const rawRuntime = parseJson(fresh[RUNTIME_KEY]);
        const runtime = rawRuntime && typeof rawRuntime === 'object' ? rawRuntime : {};
        runtime.drive_hiding = {
          letters: Array.isArray(state.runtime.drive_hiding?.letters)
            ? state.runtime.drive_hiding.letters.map((letter) => safeStr(letter).toUpperCase()).filter(Boolean)
            : [],
        };
        await ctx.api.post('/config/bulk', { items: { [RUNTIME_KEY]: JSON.stringify(runtime) } });
        const current = mergeRuntime(runtime);
        state.runtime.drive_hiding = current.drive_hiding;
        state.baselines.unidades = JSON.stringify(state.runtime.drive_hiding);
        state.saveError = '';
        state.failedKey = null;
        showToastCtx('Unidades de disco guardadas.', 'ok');
      } else if (key === 'acceso') {
        const enabledModes = [state.access.client, state.access.admin, state.access.guest].filter(Boolean).length;
        if (!enabledModes) {
          showToastCtx('Habilitá al menos una forma de ingreso.', 'err');
          return;
        }
        if (state.access.guest && (state.access.guest_minutes < 5 || state.access.guest_minutes > 240)) {
          showToastCtx('Los minutos de invitado deben estar entre 5 y 240.', 'err');
          return;
        }
        const freshCfg = await ctx.api.get('/config/');
        const fresh = freshCfg && typeof freshCfg === 'object' ? freshCfg : {};
        const currentLogin = parseJson(fresh.lockscreen_login_json);
        const login = currentLogin && typeof currentLogin === 'object' ? currentLogin : {};
        login.client = Boolean(state.access.client);
        login.admin = Boolean(state.access.admin);
        login.guest = Boolean(state.access.guest);
        login.guest_minutes = state.access.guest_minutes;
        login.show_pinpad = Boolean(state.access.show_pinpad);
        await ctx.api.post('/config/bulk', { items: {
          lockscreen_login_json: JSON.stringify(login),
          client_dashboard_compact: state.compactDashboard ? 'true' : 'false',
          client_idle_screen: state.idleScreen ? 'true' : 'false',
          client_idle_timeout_seconds: String(state.idleTimeoutSeconds),
        } });
        state.baselines.acceso = JSON.stringify(state.access);
        state.saveError = '';
        state.failedKey = null;
        showToastCtx('Acceso del cliente guardado.', 'ok');
      } else {
        const freshCfg = await ctx.api.get('/config/');
        const fresh = freshCfg && typeof freshCfg === 'object' ? freshCfg : {};
        const serverRuntime = mergeRuntime(fresh[RUNTIME_KEY]);
        const collected = collectRuntimeSection(key);
        const merged = { ...serverRuntime, ...collected };
        const json = JSON.stringify(merged);
        const items = { [RUNTIME_KEY]: json };
        if (key === 'opciones') {
          const startScreen = safeStr(collected.session_general && collected.session_general.client_start_screen);
          items.client_start_screen = ['dashboard', 'menu'].includes(startScreen) ? startScreen : 'dashboard';
        }
        await ctx.api.post('/config/bulk', { items });
        state.runtime = { ...state.runtime, ...collected };
        state.baselines[key] = JSON.stringify(collectRuntimeSection(key));
        state.saveError = '';
        state.failedKey = null;
        showToastCtx('Configuración del cliente guardada.', 'ok');
      }
      flashSaved(key);
    } catch (err) {
      const message = describeError(err, 'No se pudo guardar la configuración del cliente.');
      // Se puede reintentar el guardado sin perder los cambios de la sección.
      state.saveError = message;
      state.failedKey = key;
      setStatus('Error al guardar', 'error');
      setError(message, 'save');
      showToastCtx(message, 'err');
    } finally {
      state.saving = false;
      setFormDisabled(false);
      updateFooter();
    }
  }

  /* ── delegación de eventos ── */
  const onFormEvent = () => {
    if (state.saving || !state.loaded) return;
    onChanged();
  };
  bodyHost.addEventListener('input', onFormEvent);
  bodyHost.addEventListener('change', onFormEvent);

  /* ── arranque ── */
  setActive('acceso');
  load();

  /* ── limpieza ── */
  return function cleanup() {
    state.alive = false;
    if (state.flashTimer) {
      window.clearTimeout(state.flashTimer);
      state.flashTimer = null;
    }
    bodyHost.removeEventListener('input', onFormEvent);
    bodyHost.removeEventListener('change', onFormEvent);
    // los controles viven dentro de root y se descartan con el DOM.
    // No se abren diálogos propios ni timers persistentes.
  };
}

/* ───────────────────────── helpers de archivo ───────────────────────────── */

function fileName(value) {
  const text = safeStr(value);
  if (!text) return '';
  const parts = text.split(/[\\/]/);
  return parts[parts.length - 1] || text;
}
