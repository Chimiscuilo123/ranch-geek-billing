// ============================================================================
// notificaciones.js — pantalla Notificaciones (Chat + Pedidos de cafetería)
//
// Fuente de datos: GET /api/config/ → dos claves JSON-en-texto:
//   · chat_messages_json    → array de mensajes (formas reales abajo)
//   · cafeteria_orders_json → array de pedidos
//
// Formas toleradas (se normalizan en un solo lugar):
//   mensaje real  : {id, channel, sender, sender_role, client_id, station_name,
//                    thread_id, text, created_at, read_by_admin, attachment?}
//   mensaje demo  : {id, from, to, text, ts, read}
//   Además se acepta el JSON como objeto {hilo: [mensajes…]}.
//
// Escritura: SIEMPRE read-modify-write fresco (GET /config/ → mutar → POST
// /config/bulk con el JSON serializado como STRING, porque el backend hace
// str(value) y un objeto terminaría guardado como repr de Python).
//
// Refresco: eventos WS 'chat_message' / 'cafeteria_order' + respaldo cada 15 s
// solo si la pantalla está visible. cleanup() corta timers, WS y listeners.
// ============================================================================

import * as soporteChat from './soporte.js';

export const id = 'notificaciones';

const KEY_CHAT = 'chat_messages_json';
const KEY_ORDERS = 'cafeteria_orders_json';
const REFRESH_MS = 15_000;
const WS_DEBOUNCE_MS = 350;
const MAX_MESSAGES = 300;

const STATUS_META = {
  pending: { label: 'Pendiente', badge: 'badge--warn' },
  confirmed: { label: 'Confirmado', badge: 'badge--info' },
  preparing: { label: 'En preparación', badge: 'badge--info' },
  ready: { label: 'Listo', badge: 'badge--ok' },
  paid: { label: 'Pagado', badge: 'badge--ok' },
  delivered: { label: 'Entregado', badge: 'badge--ok' },
  cancelled: { label: 'Cancelado', badge: 'badge--err' },
};

const STATUS_ALIASES = {
  pending: 'pending',
  pending_admin: 'pending',
  new: 'pending',
  confirmed: 'confirmed',
  confirmado: 'confirmed',
  preparing: 'preparing',
  in_progress: 'preparing',
  ready: 'ready',
  listo: 'ready',
  paid: 'paid',
  pagado: 'paid',
  delivered: 'delivered',
  completed: 'delivered',
  entregado: 'delivered',
  cancelled: 'cancelled',
  canceled: 'cancelled',
};

const ORDER_ACTIONS = [
  { key: 'delivered', label: 'Entregado' },
  { key: 'cancelled', label: 'Cancelar' },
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
    console.warn('[not] toast nativo falló', err);
  }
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
    console.warn('[not] confirm nativo falló', err);
  }
  return false;
}

function describeError(err, fallback) {
  if (!err) return fallback;
  const status = err.status ? ` (${err.status})` : '';
  const detail = typeof err.detail === 'string' ? err.detail : (err.message || '');
  if (detail) return `${detail}${status}`;
  return `${fallback}${status}`;
}

function applyCurrencyToFormatter(ctx, code) {
  const value = safeStr(code).toUpperCase();
  if (!/^[A-Z]{3}$/.test(value)) return;
  try {
    const fmt = ctx && ctx.fmt;
    if (fmt && typeof fmt.setCurrency === 'function') fmt.setCurrency(value);
  } catch (err) {
    console.warn('[not] no se pudo ajustar la moneda del formateador', err);
  }
}

/* ────────────────────────────── fechas / dinero ──────────────────────────── */

function parseDate(value) {
  if (!value) return null;
  const raw = String(value);
  const direct = new Date(raw);
  if (!Number.isNaN(direct.getTime())) return direct;
  const alt = new Date(raw.replace(' ', 'T'));
  return Number.isNaN(alt.getTime()) ? null : alt;
}

function fmtTime(ctx, value) {
  try {
    if (ctx && ctx.fmt && typeof ctx.fmt.time === 'function') return ctx.fmt.time(value);
  } catch (err) { /* fallback */ }
  const d = parseDate(value);
  if (!d) return '—';
  return d.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
}

function fmtMoney(ctx, value) {
  const num = Number(value);
  try {
    if (ctx && ctx.fmt && typeof ctx.fmt.money === 'function') return ctx.fmt.money(Number.isFinite(num) ? num : 0);
  } catch (err) { /* fallback */ }
  return `$${(Number.isFinite(num) ? num : 0).toFixed(2)}`;
}

function isoNow() {
  // mismo formato que usa el backend: hora local naive "YYYY-MM-DDTHH:MM:SS"
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/* ─────────────────────────── parseo tolerante ─────────────────────────────
   JSON corrupto o ausente => lista vacía (nunca rompe la pantalla). */

function parseRawValue(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'string') {
    try { return JSON.parse(raw); } catch (err) { return null; }
  }
  return raw;
}

function parseList(raw) {
  const value = parseRawValue(raw);
  if (!Array.isArray(value)) return [];
  return value.filter((item) => item && typeof item === 'object' && !Array.isArray(item));
}

function parseChatArray(raw) {
  const value = parseRawValue(raw);
  if (Array.isArray(value)) return parseList(value);
  if (value && typeof value === 'object') {
    // Adaptación: {thread_id: [mensajes]} o {thread_id: mensaje}
    const out = [];
    for (const [key, bucket] of Object.entries(value)) {
      if (Array.isArray(bucket)) {
        for (const item of bucket) {
          if (item && typeof item === 'object') out.push({ thread_id: item.thread_id || key, ...item });
        }
      } else if (bucket && typeof bucket === 'object') {
        out.push({ thread_id: bucket.thread_id || key, ...bucket });
      }
    }
    return out;
  }
  return [];
}

/* ─────────────────────────── normalización ──────────────────────────────── */

function isStaffRole(role) {
  const value = safeStr(role).toLowerCase();
  return value === 'admin' || value === 'cashier';
}

function normalizeMessage(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const sender = safeStr(source.sender || source.from || source.username);
  let role = safeStr(source.sender_role || source.role).toLowerCase();
  if (!role) {
    const from = safeStr(source.from).toLowerCase();
    role = (from === 'admin' || from === 'cashier' || from === 'cajero' || from === 'sistema') ? 'admin' : 'client';
  }
  const createdAt = safeStr(source.created_at || source.ts || source.time);
  const read = source.read_by_admin === true || source.read === true;
  const attachment = source.attachment && typeof source.attachment === 'object' ? source.attachment : null;
  return {
    raw: source,
    id: safeStr(source.id),
    sender: sender || '—',
    role,
    text: safeStr(source.text ?? source.message),
    createdAt,
    read,
    clientId: source.client_id ?? source.clientId ?? null,
    stationName: safeStr(source.station_name || source.station || source.pc),
    channel: safeStr(source.channel),
    clientTier: safeStr(source.client_tier || source.tier),
    threadId: safeStr(source.thread_id),
    attachment,
  };
}

function threadKeyOf(msg) {
  if (msg.clientId !== null && msg.clientId !== undefined && msg.clientId !== '') {
    return `client:${msg.clientId}`;
  }
  if (msg.stationName) return `station:${msg.stationName.toLowerCase()}`;
  if (msg.threadId) return msg.threadId;
  if (isStaffRole(msg.role)) {
    const target = safeStr(msg.raw.to || msg.raw.recipient_client_id || msg.raw.recipient_user_id);
    if (target) return `sender:${target.toLowerCase()}`;
  }
  const who = msg.sender || safeStr(msg.raw.to);
  return `sender:${who.toLowerCase()}`;
}

function messageTime(msg) {
  const date = parseDate(msg.createdAt);
  return date ? date.getTime() : 0;
}

function buildThreads(messages) {
  const buckets = new Map();
  for (const msg of messages) {
    const key = threadKeyOf(msg);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(msg);
  }
  const threads = [];
  for (const [key, list] of buckets.entries()) {
    const sorted = list.slice().sort((a, b) => messageTime(a) - messageTime(b));
    const latest = sorted[sorted.length - 1];
    const counterpart = sorted.find((msg) => !isStaffRole(msg.role)) || latest;
    const unread = sorted.some((msg) => !isStaffRole(msg.role) && !msg.read);
    const title = counterpart.sender && counterpart.sender !== '—'
      ? counterpart.sender
      : (counterpart.stationName || 'Conversación');
    threads.push({
      key,
      messages: sorted,
      latest,
      counterpart,
      unread,
      title,
      station: counterpart.stationName || latest.stationName || '',
      tier: counterpart.clientTier || '',
      unreadCount: sorted.filter((msg) => !isStaffRole(msg.role) && !msg.read).length,
    });
  }
  threads.sort((a, b) => messageTime(b.latest) - messageTime(a.latest));
  return threads;
}

function normalizeOrder(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const rawStatus = safeStr(source.status || 'pending').toLowerCase();
  const statusKey = STATUS_ALIASES[rawStatus] || 'pending';
  const items = Array.isArray(source.items) ? source.items.filter((item) => item && typeof item === 'object') : [];
  return {
    raw: source,
    id: safeStr(source.id ?? source.order_id ?? '—'),
    clientName: safeStr(source.client_name || source.client || source.username) || 'Cliente',
    clientTier: safeStr(source.client_tier || source.tier),
    stationName: safeStr(source.station_name || source.station || source.pc),
    items,
    total: Number(source.total ?? source.amount ?? 0) || 0,
    sector: safeStr(source.sector || source.area || source.kitchen_sector),
    createdAt: safeStr(source.created_at || source.ts || source.time),
    deliveredAt: safeStr(source.delivered_at || source.deliveredAt),
    statusRaw: rawStatus,
    statusKey,
  };
}

function statusMeta(key) {
  return STATUS_META[key] || { label: 'Pendiente', badge: 'badge--warn' };
}

/* ───────────────────────────────── mount ─────────────────────────────────── */

export async function mount(root, ctx, params = {}) {
  const state = {
    alive: true,
    cfg: {},
    rawMessages: [],
    rawOrders: [],
    activeTab: 'orders',
    activeThreadKey: '',
    unreadOnly: false,
    orderFilter: 'all',
    cashSector: '',
    loading: false,
    readBusy: new Set(),
    busyOrders: new Set(),
    sending: false,
    refreshTimer: null,
    debounceTimer: null,
    lastLoadAt: 0,
    wsUnsubs: [],
    error: '',
  };

  const q = (sel) => $(sel, root);
  const qa = (sel) => $$(sel, root);

  const refs = {
    tabs: qa('.not-tab'),
    panels: qa('.not-panel'),
    errorBanner: q('#not-error'),
    errorText: q('#not-error-text'),
    loadingChip: q('#not-loading'),
    live: q('#not-live'),
    threadsList: q('#not-threads-list'),
    threadsEmpty: q('#not-threads-empty'),
    unreadOnly: q('#not-unread-only'),
    threadTitle: q('#not-thread-title'),
    threadMeta: q('#not-thread-meta'),
    threadBadge: q('#not-thread-badge'),
    messages: q('#not-messages'),
    messagesEmpty: q('#not-messages-empty'),
    replyForm: q('#not-reply-form'),
    replyText: q('#not-reply-text'),
    replySend: q('#not-reply-send'),
    ordersTbody: q('#not-orders-tbody'),
    ordersTableWrap: q('#not-orders-table-wrap'),
    ordersEmpty: q('#not-orders-empty'),
    ordersSummary: q('#not-orders-summary'),
    chatCount: q('#not-chat-count'),
    ordersCount: q('#not-orders-count'),
    filterChips: qa('.not-chip'),
  };

  // El chat ahora vive en la pantalla "Chat / Soporte"; acá quedan los pedidos.
  const hasChatPanel = Boolean(refs.messages && refs.threadsList);

  // El chat es el de "Chat / Soporte": se monta dentro de la pestaña Chat.
  let soporteCleanup = null;

  const showError = (message) => {
    state.error = String(message || '');
    if (refs.errorText && message) refs.errorText.textContent = String(message);
    if (refs.errorBanner) refs.errorBanner.classList.toggle('hidden', !message);
  };

  const updateLive = () => {
    if (!refs.live) return;
    let connected = false;
    try {
      const rt = ctx && ctx.realtime;
      if (rt) {
        const value = rt.connected;
        connected = typeof value === 'function' ? Boolean(value()) : Boolean(value);
        if (!connected && typeof rt.state === 'string') connected = rt.state === 'open';
      }
    } catch (err) {
      connected = false;
    }
    refs.live.dataset.state = connected ? 'open' : 'closed';
    refs.live.textContent = connected ? 'En vivo' : 'Respaldo 15 s';
    refs.live.title = connected
      ? 'Los cambios llegan por WebSocket'
      : 'Sin WebSocket: se refresca automáticamente cada 15 segundos';
  };

  const canRefresh = () => state.alive && !document.hidden && root.isConnected !== false;

  /* ── pestañas ── */
  const activateTab = async (tab, focus = false) => {
    if (tab !== 'chat' && tab !== 'orders') tab = 'chat';
    state.activeTab = tab;
    for (const btn of refs.tabs) {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.tabIndex = active ? 0 : -1;
      if (active && focus) btn.focus();
    }
    for (const panel of refs.panels) panel.hidden = panel.dataset.panel !== tab;
    // El panel de chat contiene la UI de Chat / Soporte: se monta una vez.
    if (tab === 'chat' && !soporteCleanup) {
      const host = root.querySelector('#not-panel-chat');
      if (host) {
        soporteCleanup = await soporteChat.mount(host, ctx).catch(() => null);
    if (params && (params.tab === 'chat' || params.station_id)) {
      activateTab('chat', false);
      if (params.station_id) {
        setTimeout(() => { try { soporteChat.selectStationById(params.station_id); } catch { /* sin hilo */ } }, 250);
      }
    }
      }
    }
  };

  for (const btn of refs.tabs) {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab));
    btn.addEventListener('keydown', (ev) => {
      if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
      ev.preventDefault();
      const tabs = refs.tabs.map((item) => item.dataset.tab);
      const current = tabs.indexOf(state.activeTab);
      const next = ev.key === 'ArrowRight'
        ? (current + 1) % tabs.length
        : (current - 1 + tabs.length) % tabs.length;
      activateTab(tabs[next], true);
    });
  }

  /* ── contadores de pestañas ── */
  const updateCounts = () => {
    if (!hasChatPanel) return;
    const messages = state.rawMessages.map(normalizeMessage);
    const unread = messages.filter((msg) => !isStaffRole(msg.role) && !msg.read).length;
    const orders = state.rawOrders.map(normalizeOrder);
    const pending = orders.filter((order) => order.statusKey === 'pending').length;

    if (refs.chatCount) {
      refs.chatCount.textContent = String(unread);
      refs.chatCount.classList.toggle('hidden', unread === 0);
      refs.chatCount.title = `${unread} mensaje(s) sin leer`;
    }
    if (refs.ordersCount) {
      refs.ordersCount.textContent = String(pending);
      refs.ordersCount.classList.toggle('hidden', pending === 0);
      refs.ordersCount.title = `${pending} pedido(s) pendientes`;
    }
  };

  /* ────────────────────────────── CHAT ────────────────────────────── */

  const currentThread = () => {
    if (!state.activeThreadKey) return null;
    const messages = state.rawMessages.map(normalizeMessage);
    return buildThreads(messages).find((thread) => thread.key === state.activeThreadKey) || null;
  };

  const isNearBottom = (node) => {
    if (!node) return true;
    return node.scrollHeight - node.scrollTop - node.clientHeight < 90;
  };

  const renderThreads = () => {
    if (!hasChatPanel) return;
    if (!refs.threadsList) return;
    const messages = state.rawMessages.map(normalizeMessage);
    const threads = buildThreads(messages);
    const visible = state.unreadOnly ? threads.filter((thread) => thread.unread) : threads;

    clear(refs.threadsList);
    if (refs.threadsEmpty) refs.threadsEmpty.classList.toggle('hidden', visible.length > 0);
    refs.threadsList.classList.toggle('hidden', visible.length === 0);

    for (const thread of visible) {
      const active = thread.key === state.activeThreadKey;
      const button = el('button', {
        class: `not-thread${active ? ' is-active' : ''}`,
        type: 'button',
        attrs: { role: 'listitem', 'aria-current': active ? 'true' : 'false' },
      });
      button.appendChild(el('span', { class: 'not-thread__top' }, [
        thread.unread ? el('span', { class: 'not-thread__dot', attrs: { 'aria-hidden': 'true' } }) : null,
        el('span', { class: 'not-thread__name', text: thread.title }),
        el('span', { class: 'not-thread__time', text: fmtTime(ctx, thread.latest.createdAt) }),
      ]));
      const preview = thread.latest.text
        || (thread.latest.attachment ? `Adjunto: ${safeStr(thread.latest.attachment.name)}` : '(sin texto)');
      button.appendChild(el('span', { class: 'not-thread__preview', text: preview }));
      const metaParts = [];
      if (thread.station) metaParts.push(thread.station);
      if (thread.tier) metaParts.push(thread.tier);
      metaParts.push(thread.messages.length === 1 ? '1 mensaje' : `${thread.messages.length} mensajes`);
      if (thread.unreadCount > 0) metaParts.push(`${thread.unreadCount} sin leer`);
      button.appendChild(el('span', { class: 'not-thread__meta', text: metaParts.join(' · ') }));
      button.addEventListener('click', () => selectThread(thread.key));

      // Menú de la conversación: marcar pendiente / eliminar.
      const wrap = el('div', { class: 'not-threadwrap' });
      wrap.style.position = 'relative';
      const menuBtn = el('button', { class: 'btn btn--sm', type: 'button', text: '⋯', title: 'Opciones de la conversación' });
      menuBtn.style.cssText = 'position:absolute;top:6px;right:6px;padding:0 8px;min-width:0;line-height:20px;height:22px;opacity:.75';
      menuBtn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const modal = ctx.ui.modal({
          title: `Conversación · ${thread.title}`,
          width: 'min(460px, 94vw)',
          actions: [
            {
              label: 'Marcar como pendiente', kind: 'ghost',
              onClick: async (close) => { close(); await markThreadPending(thread.key, thread.title); },
            },
            {
              label: 'Eliminar conversación', kind: 'danger',
              onClick: async (close) => { close(); await deleteThread(thread.key, thread.title); },
            },
            { label: 'Cancelar', kind: 'ghost' },
          ],
          build: (bodyEl) => {
            const p1 = el('p', { class: 'cfg-help' });
            p1.textContent = `${thread.messages.length} mensaje(s) · ${thread.unreadCount || 0} sin leer`;
            bodyEl.appendChild(p1);
            const p2 = el('p', { class: 'cfg-help' });
            p2.textContent = 'Al abrir una conversación se marca como leída y deja de contar como pendiente. "Marcar como pendiente" la vuelve a poner sin leer.';
            bodyEl.appendChild(p2);
          },
        });
        void modal;
      });
      wrap.append(button, menuBtn);
      refs.threadsList.appendChild(wrap);
    }
  };

  const renderMessages = (forceScroll = false) => {
    if (!refs.messages) return;
    const thread = currentThread();
    const wasEmpty = refs.messages.childElementCount === 0;
    const stick = forceScroll || wasEmpty || isNearBottom(refs.messages);

    clear(refs.messages);

    if (!thread) {
      if (refs.threadTitle) refs.threadTitle.textContent = 'Seleccioná una conversación';
      if (refs.threadMeta) refs.threadMeta.textContent = '';
      if (refs.threadBadge) refs.threadBadge.classList.add('hidden');
      if (refs.messagesEmpty) refs.messagesEmpty.classList.remove('hidden');
      if (refs.replyForm) refs.replyForm.classList.add('hidden');
      return;
    }

    if (refs.messagesEmpty) refs.messagesEmpty.classList.add('hidden');
    if (refs.replyForm) refs.replyForm.classList.remove('hidden');
    if (refs.threadTitle) refs.threadTitle.textContent = thread.title;
    const metaParts = [];
    if (thread.station) metaParts.push(`PC ${thread.station}`);
    if (thread.tier) metaParts.push(thread.tier);
    metaParts.push(thread.messages.length === 1 ? '1 mensaje' : `${thread.messages.length} mensajes`);
    if (refs.threadMeta) refs.threadMeta.textContent = metaParts.join(' · ');
    if (refs.threadBadge) refs.threadBadge.classList.toggle('hidden', !thread.unread);

    for (const msg of thread.messages) {
      const mine = isStaffRole(msg.role);
      const bubble = el('div', { class: `not-bubble${mine ? ' not-bubble--mine' : ''}` });
      bubble.appendChild(el('div', { class: 'not-bubble__head' }, [
        el('span', { class: 'not-bubble__sender', text: mine ? (msg.sender || 'Soporte') : thread.title }),
        el('span', { text: fmtTime(ctx, msg.createdAt) }),
      ]));
      bubble.appendChild(el('div', { class: 'not-bubble__text', text: msg.text || '(sin texto)' }));
      if (msg.attachment && msg.attachment.name) {
        bubble.appendChild(el('div', { class: 'not-bubble__attach', text: `Adjunto: ${safeStr(msg.attachment.name)}` }));
      }
      const del = el('button', { class: 'btn btn--sm', type: 'button', text: '✕', title: 'Eliminar este mensaje' });
      del.style.cssText = 'position:absolute;top:4px;right:4px;padding:0 6px;min-width:0;height:20px;line-height:18px;font-size:11px;opacity:.55';
      del.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        void deleteOneMessage(msg.raw);
      });
      bubble.style.position = 'relative';
      bubble.appendChild(del);
      refs.messages.appendChild(bubble);
    }

    if (stick) refs.messages.scrollTop = refs.messages.scrollHeight;
  };

  const renderChat = () => {
    renderThreads();
    renderMessages();
  };

  /* Marcar el hilo activo como leído (persistencia silenciosa, tolerante a fallos). */
  const markThreadRead = async (threadKey) => {
    const messages = state.rawMessages.map(normalizeMessage);
    const unread = messages.filter((msg) => threadKeyOf(msg) === threadKey && !isStaffRole(msg.role) && !msg.read);
    if (unread.length === 0 || state.readBusy.has(threadKey)) return;
    state.readBusy.add(threadKey);
    try {
      const fresh = await fetchChatFresh();
      const normalized = fresh.map(normalizeMessage);
      let changed = false;
      for (let i = 0; i < fresh.length; i += 1) {
        const msg = normalized[i];
        if (threadKeyOf(msg) !== threadKey) continue;
        if (isStaffRole(msg.role) || msg.read) continue;
        const raw = fresh[i];
        if (raw && typeof raw === 'object') {
          raw.read_by_admin = true;
          raw.read = true;
          changed = true;
        }
      }
      if (!changed) return;
      await persistChat(fresh);
      if (!state.alive) return;
      state.rawMessages = fresh;
      renderChat();
      updateCounts();
    } catch (err) {
      console.warn('[not] marcar leído', err);
    } finally {
      state.readBusy.delete(threadKey);
    }
  };

  const selectThread = (key) => {
    state.activeThreadKey = key;
    renderThreads();
    renderMessages(true);
    markThreadRead(key);
  };

  /* ── envío de respuesta ── */
  const buildReplyMessage = (thread, text) => {
    const counterpart = thread.counterpart;
    const user = (() => {
      try { return (ctx && ctx.auth && ctx.auth.user) || null; } catch (err) { return null; }
    })();
    const senderName = safeStr(user && (user.full_name || user.username)) || 'Administrador';
    const role = safeStr(user && user.role).toUpperCase() || 'ADMIN';
    const now = isoNow();
    const reply = {
      id: `admin-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      channel: counterpart.channel || 'cashier',
      sender: senderName,
      sender_role: role,
      user_id: user ? user.id : null,
      avatar_path: safeStr(user && user.avatar_path),
      text,
      created_at: now,
      read_by_admin: true,
      ephemeral: false,
      // alias compatibles con la forma "demo" ({from, to, ts, read}) y con el chat del cliente
      from: senderName,
      ts: now,
      read: true,
    };
    if (counterpart.clientId !== null && counterpart.clientId !== undefined && counterpart.clientId !== '') {
      reply.client_id = counterpart.clientId;
    }
    if (counterpart.clientTier) reply.client_tier = counterpart.clientTier;
    if (counterpart.stationName) reply.station_name = counterpart.stationName;
    if (counterpart.threadId) reply.thread_id = counterpart.threadId;
    if (counterpart.raw && counterpart.raw.recipient_user_id) reply.recipient_user_id = counterpart.raw.recipient_user_id;
    if (counterpart.raw && counterpart.raw.recipient_client_id) reply.recipient_client_id = counterpart.raw.recipient_client_id;
    // para hilos sin client_id/station/thread (forma demo) el hilo se identifica por "to"
    if (!reply.station_name && !reply.client_id && !reply.thread_id) reply.to = thread.title;
    return reply;
  };

  const sendReply = async () => {
    if (!state.alive || state.sending) return;
    const text = refs.replyText ? refs.replyText.value.trim() : '';
    if (!text) {
      if (refs.replyText) refs.replyText.focus();
      return;
    }
    const thread = currentThread();
    if (!thread) return;

    state.sending = true;
    if (refs.replySend) {
      refs.replySend.disabled = true;
      refs.replySend.textContent = 'Enviando…';
    }
    try {
      let fresh;
      try {
        fresh = await fetchChatFresh();
      } catch (err) {
        console.warn('[not] no se pudo refrescar el chat, se usa la copia local', err);
        fresh = state.rawMessages.slice();
      }
      const reply = buildReplyMessage(thread, text);
      const list = [...fresh, reply].slice(-MAX_MESSAGES);
      await persistChat(list);
      if (!state.alive) return;
      state.rawMessages = list;
      if (refs.replyText) refs.replyText.value = '';
      renderChat();
      updateCounts();
      toast(ctx, 'Mensaje enviado.', 'ok');
    } catch (err) {
      console.error('[not] enviar respuesta', err);
      toast(ctx, describeError(err, 'No se pudo enviar el mensaje.'), 'err');
    } finally {
      state.sending = false;
      if (refs.replySend) {
        refs.replySend.disabled = false;
        refs.replySend.textContent = 'Enviar';
      }
    }
  };

  if (refs.replyForm) {
    refs.replyForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      sendReply();
    });
  }
  if (refs.replyText) {
    refs.replyText.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        sendReply();
      }
    });
  }
  if (refs.unreadOnly) {
    refs.unreadOnly.addEventListener('change', () => {
      state.unreadOnly = Boolean(refs.unreadOnly.checked);
      renderThreads();
    });
  }

  /* ───────────────────────── PEDIDOS DE CAFETERÍA ───────────────────────── */

  const orderFilterMatches = (order, filter) => {
    if (filter === 'all') return true;
    if (filter === 'pending') return order.statusKey === 'pending' || order.statusKey === 'preparing';
    if (filter === 'delivered') return order.statusKey === 'delivered';
    return order.statusKey === filter;
  };

  const renderOrders = () => {
    if (!refs.ordersTbody) return;
    const orders = state.rawOrders.map(normalizeOrder);
    const scoped = orders.filter((order) => !state.cashSector || !order.sector || order.sector === state.cashSector);
    const visible = scoped.filter((order) => orderFilterMatches(order, state.orderFilter));
    clear(refs.ordersTbody);

    const hasAny = scoped.length > 0;
    const showTable = visible.length > 0;
    if (refs.ordersTableWrap) refs.ordersTableWrap.classList.toggle('hidden', !showTable);
    if (refs.ordersEmpty) {
      refs.ordersEmpty.classList.toggle('hidden', showTable);
      if (!showTable) {
        const title = q('.not-empty__title', refs.ordersEmpty);
        const text = q('.not-empty__text', refs.ordersEmpty);
        if (title) title.textContent = hasAny ? 'Sin pedidos en este estado' : 'No hay pedidos';
        if (text) {
          text.textContent = hasAny
            ? 'Cambiá el filtro o esperá a que lleguen pedidos nuevos desde el panel del cliente.'
            : 'Cuando un cliente haga un pedido de cafetería desde su PC aparecerá en esta tabla.';
        }
      }
    }
    if (refs.ordersSummary) {
      const pending = orders.filter((order) => order.statusKey === 'pending').length;
      refs.ordersSummary.textContent = `${visible.length} de ${orders.length} pedidos · ${pending} pendientes`;
    }
    if (!showTable) return;

    for (const order of visible) {
      const busy = state.busyOrders.has(String(order.id));
      const meta = statusMeta(order.statusKey);

      const idCell = el('td', {}, [
        el('div', { class: 'not-order-id', text: `#${order.id}` }),
        el('div', { class: 'not-order-time', text: fmtTime(ctx, order.createdAt) }),
      ]);

      const clientCell = el('td', {}, [
        el('div', { class: 'not-order-client' }, [
          el('span', { class: 'not-order-client__name', text: order.clientName }),
          order.clientTier
            ? el('span', { class: 'not-order-client__tier', text: order.clientTier })
            : null,
        ]),
      ]);

      const stationCell = el('td', {}, [
        el('span', { class: order.stationName ? '' : 'not-muted-value', text: order.stationName || '—' }),
      ]);

      const itemsBox = el('div', { class: 'not-order-items' });
      if (order.items.length === 0) {
        itemsBox.appendChild(el('span', { class: 'not-order-items__line', text: 'Sin artículos' }));
      } else {
        for (const item of order.items.slice(0, 4)) {
          const qty = Number(item.qty ?? item.quantity ?? 1) || 1;
          const name = safeStr(item.name || item.description || item.product_name) || 'Artículo';
          itemsBox.appendChild(el('span', { class: 'not-order-items__line', text: `${qty}× ${name}` }));
        }
        if (order.items.length > 4) {
          itemsBox.appendChild(el('span', { class: 'not-order-items__line', text: `… +${order.items.length - 4} más` }));
        }
      }
      const itemsCell = el('td', {}, [itemsBox]);

      const totalCell = el('td', {}, [
        el('span', { class: 'not-order-total', text: fmtMoney(ctx, order.total) }),
      ]);

      const statusCell = el('td', {}, [
        el('span', { class: `badge ${meta.badge}`.trim(), text: order.deliveredAt && order.statusKey === 'pending' ? 'Pendiente · Entregado' : meta.label }),
      ]);

      const actions = el('div', { class: 'not-order-actions' });
      if (order.statusKey === 'cancelled') {
        actions.appendChild(el('span', { class: 'not-muted-value', text: '—' }));
      } else {
        const orderActions = order.statusKey === 'pending' ? ORDER_ACTIONS : ORDER_ACTIONS.filter((action) => action.key === 'delivered');
        for (const action of orderActions) {
          const current = order.statusKey === action.key;
          const btn = el('button', {
            class: `btn btn--sm${current ? ' is-current' : ''}`,
            type: 'button',
            text: action.label,
            disabled: busy || current,
            attrs: { 'aria-pressed': current ? 'true' : 'false' },
          });
          btn.addEventListener('click', () => changeOrderStatus(order, action.key));
          actions.appendChild(btn);
        }
      }
      const actionsCell = el('td', { class: 'not-actions-col' }, [actions]);

      refs.ordersTbody.appendChild(el('tr', {}, [
        idCell, clientCell, stationCell, itemsCell, totalCell, statusCell, actionsCell,
      ]));
    }
  };

  const changeOrderStatus = async (order, target) => {
    if (!state.alive || state.busyOrders.has(String(order.id))) return;
    if (order.statusKey === target) return;

    if (target === 'delivered') {
      const confirmed = await confirmAction(ctx, {
        title: 'Marcar pedido como entregado',
        text: `¿Confirmás que el pedido #${order.id} de ${order.clientName} ya fue entregado?`,
        ok: 'Marcar entregado',
        cancel: 'Cancelar',
      });
      if (!confirmed) return;
    }

    state.busyOrders.add(String(order.id));
    renderOrders();
    try {
      let fresh;
      try {
        fresh = await fetchOrdersFresh();
      } catch (err) {
        console.warn('[not] no se pudo refrescar pedidos, se usa la copia local', err);
        fresh = state.rawOrders.slice();
      }
      const index = fresh.findIndex((raw) => safeStr(raw && raw.id) === String(order.id));
      if (index < 0) throw new Error('El pedido ya no existe en la configuración.');
      const raw = fresh[index];
      if (target === 'delivered') {
        raw.delivered_at = new Date().toISOString();
      } else {
        raw.status = target;
        if (target === 'cancelled') raw.cancelled_at = new Date().toISOString();
      }
      await persistOrders(fresh);
      if (!state.alive) return;
      state.rawOrders = fresh;
      // si el filtro actual ya no lo muestra, el re-render lo oculta solo
      renderOrders();
      updateCounts();
      toast(ctx, `Pedido #${order.id}: ${statusMeta(target).label}.`, 'ok');
    } catch (err) {
      console.error('[not] cambiar estado pedido', err);
      toast(ctx, describeError(err, 'No se pudo actualizar el pedido.'), 'err');
    } finally {
      state.busyOrders.delete(String(order.id));
      if (state.alive) renderOrders();
    }
  };

  for (const chip of refs.filterChips) {
    chip.addEventListener('click', () => {
      state.orderFilter = chip.dataset.filter || 'all';
      for (const other of refs.filterChips) {
        other.classList.toggle('is-active', other === chip);
        other.setAttribute('aria-pressed', other === chip ? 'true' : 'false');
      }
      renderOrders();
    });
    if (!chip.hasAttribute('aria-pressed')) chip.setAttribute('aria-pressed', chip.classList.contains('is-active') ? 'true' : 'false');
  }

  /* ───────────────────── lectura / escritura de JSON ───────────────────── */

  const fetchConfigMap = async () => {
    const data = await ctx.api.get('/config/');
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
    return data;
  };

  const fetchChatFresh = async () => {
    if (!hasChatPanel) return [];
    const cfg = await fetchConfigMap();
    return parseChatArray(cfg[KEY_CHAT]);
  };

  const fetchOrdersFresh = async () => {
    const cfg = await fetchConfigMap();
    return parseList(cfg[KEY_ORDERS]);
  };

  const persistChat = async (messages) => {
    // JSON serializado como STRING: el backend hace str(value)
    await ctx.api.post('/config/bulk', { items: { [KEY_CHAT]: JSON.stringify(messages) } });
  };

  const persistOrders = async (orders) => {
    await ctx.api.post('/config/bulk', { items: { [KEY_ORDERS]: JSON.stringify(orders) } });
  };

  /* ─────────────────── eliminar / marcar pendiente (chat) ─────────────── */

  const deleteThread = async (threadKey, title) => {
    const ok = await confirmAction(ctx, {
      title: 'Eliminar conversación',
      text: `Se borran todos los mensajes de “${title || threadKey}”. No se puede deshacer.`,
      ok: 'Eliminar',
    });
    if (!ok) return;
    try {
      const fresh = await fetchChatFresh();
      const keep = fresh.filter((raw) => threadKeyOf(normalizeMessage(raw)) !== threadKey);
      await persistChat(keep);
      if (state.activeThreadKey === threadKey) state.activeThreadKey = '';
      state.rawMessages = keep;
      renderChat();
      updateCounts();
      toast(ctx, 'Conversación eliminada.', 'ok');
    } catch (err) {
      toast(ctx, describeError(err, 'No se pudo eliminar la conversación.'), 'err');
    }
  };

  const markThreadPending = async (threadKey, title) => {
    try {
      const fresh = await fetchChatFresh();
      let changed = false;
      for (const raw of fresh) {
        if (!raw || typeof raw !== 'object') continue;
        const msg = normalizeMessage(raw);
        if (threadKeyOf(msg) !== threadKey) continue;
        if (isStaffRole(msg.role)) continue;
        if (!msg.read) continue;
        raw.read = false;
        raw.read_by_admin = false;
        changed = true;
      }
      if (!changed) {
        toast(ctx, 'Esa conversación no tiene mensajes del cliente que marcar.', 'info');
        return;
      }
      await persistChat(fresh);
      state.rawMessages = fresh;
      renderChat();
      updateCounts();
      toast(ctx, `“${title || threadKey}” marcada como pendiente.`, 'ok');
    } catch (err) {
      toast(ctx, describeError(err, 'No se pudo marcar como pendiente.'), 'err');
    }
  };

  const deleteOneMessage = async (rawMessage) => {
    const msg = normalizeMessage(rawMessage);
    const ok = await confirmAction(ctx, {
      title: 'Eliminar mensaje',
      text: `¿Borrar el mensaje de ${msg.sender || 'cliente'}?\n\n“${(msg.text || '(sin texto)').slice(0, 140)}”`,
      ok: 'Eliminar',
    });
    if (!ok) return;
    try {
      const fresh = await fetchChatFresh();
      const keep = fresh.filter((raw) => {
        if (raw === rawMessage) return false;
        if (msg.id && safeStr(raw && raw.id) === msg.id) return false;
        return true;
      });
      if (keep.length === fresh.length) return;
      await persistChat(keep);
      state.rawMessages = keep;
      renderChat();
      updateCounts();
      toast(ctx, 'Mensaje eliminado.', 'ok');
    } catch (err) {
      toast(ctx, describeError(err, 'No se pudo eliminar el mensaje.'), 'err');
    }
  };

  /* ───────────────────────────── carga general ──────────────────────────── */

  const load = async (silent = false) => {
    if (!state.alive || state.loading) return;
    state.loading = true;
    if (refs.loadingChip) refs.loadingChip.classList.toggle('hidden', silent);
    try {
      const cfg = await fetchConfigMap();
      state.cfg = cfg;
      state.cashSector = safeStr(cfg.cash_register_sector).trim();
      applyCurrencyToFormatter(ctx, cfg.currency);
      state.rawMessages = parseChatArray(cfg[KEY_CHAT]);
      state.rawOrders = parseList(cfg[KEY_ORDERS]);
      state.lastLoadAt = Date.now();
      showError('');
      if (state.activeThreadKey) {
        const stillThere = buildThreads(state.rawMessages.map(normalizeMessage))
          .some((thread) => thread.key === state.activeThreadKey);
        if (!stillThere) state.activeThreadKey = '';
      }
      renderChat();
      renderOrders();
      updateCounts();
      updateLive();
    } catch (err) {
      console.error('[not] GET /config/', err);
      const message = describeError(err, 'No se pudieron leer las notificaciones del servidor.');
      showError(message);
      if (!silent) toast(ctx, message, 'err');
    } finally {
      state.loading = false;
      if (state.alive && refs.loadingChip) refs.loadingChip.classList.add('hidden');
    }
  };

  const scheduleRefresh = () => {
    if (!state.alive) return;
    if (state.debounceTimer) window.clearTimeout(state.debounceTimer);
    state.debounceTimer = window.setTimeout(() => {
      state.debounceTimer = null;
      if (canRefresh()) load(true);
    }, WS_DEBOUNCE_MS);
  };

  const onRealtime = () => {
    updateLive();
    scheduleRefresh();
  };

  /* ── suscripciones WS (solo avisan; los datos se piden por HTTP) ── */
  try {
    const realtime = ctx && ctx.realtime;
    if (realtime && typeof realtime.on === 'function') {
      for (const type of ['chat_message', 'cafeteria_order', 'notification']) {
        const unsubscribe = realtime.on(type, onRealtime);
        if (typeof unsubscribe === 'function') state.wsUnsubs.push(unsubscribe);
      }
      if (typeof realtime.onState === 'function') {
        const unsubscribeState = realtime.onState(() => updateLive());
        if (typeof unsubscribeState === 'function') state.wsUnsubs.push(unsubscribeState);
      }
    }
  } catch (err) {
    console.warn('[not] realtime no disponible', err);
  }

  /* ── respaldo cada 15 s (solo visible) ── */
  state.refreshTimer = window.setInterval(() => {
    if (!canRefresh()) return;
    if (Date.now() - state.lastLoadAt < REFRESH_MS - 1000) return;
    load(true);
  }, REFRESH_MS);

  const onVisibility = () => {
    if (document.hidden) return;
    if (!canRefresh()) return;
    if (Date.now() - state.lastLoadAt >= REFRESH_MS - 1000) load(true);
    else updateLive();
  };
  document.addEventListener('visibilitychange', onVisibility);

  /* ── botones de cabecera / error ── */
  const refreshBtn = q('#not-refresh');
  if (refreshBtn) refreshBtn.addEventListener('click', () => load(false));
  const retryBtn = q('#not-error-retry');
  if (retryBtn) retryBtn.addEventListener('click', () => load(false));

  /* ── arranque ── */
  activateTab('chat');
  updateLive();
  renderChat();
  renderOrders();
  updateCounts();
  await load(false);
  activateTab(state.activeTab);

  /* ── limpieza ── */
  return function cleanup() {
    state.alive = false;
    try { if (typeof soporteCleanup === 'function') soporteCleanup(); } catch (_e) { /* sin chat */ }
    soporteCleanup = null;
    if (state.refreshTimer) window.clearInterval(state.refreshTimer);
    if (state.debounceTimer) window.clearTimeout(state.debounceTimer);
    state.refreshTimer = null;
    state.debounceTimer = null;
    document.removeEventListener('visibilitychange', onVisibility);
    for (const unsubscribe of state.wsUnsubs) {
      try { unsubscribe(); } catch (err) { console.warn('[not] unsubscribe', err); }
    }
    state.wsUnsubs.length = 0;
    state.busyOrders.clear();
    state.readBusy.clear();
  };
}
