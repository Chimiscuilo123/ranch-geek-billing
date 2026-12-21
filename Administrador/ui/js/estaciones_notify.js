// estaciones_notify.js — Avisos flotantes del tablero de Estaciones.
// Muestra, abajo a la derecha, los pedidos de cafetería y los chats que llegan.

const MAX = 4;
const SEEN_TTL = 30 * 60 * 1000;

function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'style') node.setAttribute('style', value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value !== null && value !== undefined) node.setAttribute(key, value);
  }
  for (const child of children) if (child) node.appendChild(child);
  return node;
}

export function mountNotify(root, ctx, openScreen) {
  let host = root.querySelector('#est-notify');
  if (!host) {
    host = h('div', { class: 'est-notify', id: 'est-notify', role: 'status', 'aria-live': 'polite' });
    document.body.appendChild(host);
  }

  const seen = new Map();
  const cards = [];

  const css = `
    .est-notify{position:fixed;right:18px;bottom:18px;z-index:9000;display:flex;flex-direction:column;gap:8px;align-items:flex-end;pointer-events:none}
    .est-notify-card{pointer-events:auto;display:flex;gap:10px;align-items:flex-start;width:min(340px,86vw);padding:11px 12px;border-radius:12px;
      background:#0d1526;border:1px solid #2a3550;box-shadow:0 12px 28px rgba(0,0,0,.45);color:#e8edf7;
      font:13px/1.4 "Segoe UI",Arial,sans-serif;animation:est-nfy-in .18s ease-out}
    .est-notify-card--chat{border-left:3px solid #6ea8ff}
    .est-notify-card--order{border-left:3px solid #f4b740}
    .est-notify-ico{font-size:18px;line-height:1}
    .est-notify-body{flex:1;min-width:0}
    .est-notify-title{font-weight:700;font-size:12px;letter-spacing:.02em}
    .est-notify-text{color:#a8b7cf;font-size:12px;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .est-notify-actions{display:flex;gap:6px;margin-top:6px}
    .est-notify-btn{background:#1a2740;border:1px solid #2a3550;color:#cfd9ea;border-radius:8px;padding:4px 9px;font-size:11px;cursor:pointer}
    .est-notify-btn:hover{background:#22314e}
    .est-notify-x{background:transparent;border:0;color:#7f91ad;cursor:pointer;font-size:14px;padding:0 2px}
    @keyframes est-nfy-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
  `;
  if (!document.getElementById('est-notify-styles')) {
    const style = document.createElement('style');
    style.id = 'est-notify-styles';
    style.textContent = css;
    document.head.appendChild(style);
  }

  function dismiss(card) {
    card.remove();
    const index = cards.indexOf(card);
    if (index >= 0) cards.splice(index, 1);
  }

  function push({ kind, icon, title, text, screen, params }) {
    try { console.info('[avisos]', kind, title, text); } catch (e) { /* sin consola */ }
    if (cards.length >= MAX) dismiss(cards[0]);
    const card = h('div', { class: `est-notify-card est-notify-card--${kind}` });
    card.appendChild(h('span', { class: 'est-notify-ico', text: icon || '🔔' }));
    const body = h('div', { class: 'est-notify-body' }, [
      h('div', { class: 'est-notify-title', text: title }),
      h('div', { class: 'est-notify-text', text: text }),
    ]);
    const actions = h('div', { class: 'est-notify-actions' });
    if (screen) {
      actions.appendChild(h('button', {
        type: 'button', class: 'est-notify-btn', text: 'Abrir',
        onclick: () => { dismiss(card); if (typeof openScreen === 'function') openScreen(screen, params); },
      }));
    }
    actions.appendChild(h('button', {
      type: 'button', class: 'est-notify-btn', text: 'Ver estación',
      onclick: () => { dismiss(card); if (typeof openScreen === 'function') openScreen('estaciones'); },
    }));
    body.appendChild(actions);
    card.appendChild(body);
    card.appendChild(h('button', {
      type: 'button', class: 'est-notify-x', text: '✕', 'aria-label': 'Cerrar aviso',
      onclick: () => dismiss(card),
    }));
    host.appendChild(card);
    cards.push(card);
    setTimeout(() => { if (card.isConnected) dismiss(card); }, 14000);
    return card;
  }

  function remember(key) {
    const now = Date.now();
    for (const [k, at] of seen) if (now - at > SEEN_TTL) seen.delete(k);
    if (seen.has(key)) return false;
    seen.set(key, now);
    return true;
  }

  async function pollChats() {
    try {
      const data = await ctx.api.get('/support/threads', undefined, { timeoutMs: 8060 });
      const threads = Array.isArray(data && data.threads) ? data.threads : [];
      for (const thread of threads) {
        const unread = Number(thread.unread || 0);
        const lastAuthor = String(thread.last_author || '').toLowerCase();
        // Avisa si hay no leídos O si el último mensaje es del cliente y es nuevo.
        const signature = `${thread.station_id}:${thread.last_at || ''}:${String(thread.last_body || '').slice(0, 40)}`;
        const key = `chat:${signature}`;
        if (!unread && lastAuthor !== 'client') continue;
        if (!remember(key)) continue;
        push({
          kind: 'chat',
          icon: '💬',
          title: `Nuevo mensaje de ${thread.station_name || `PC ${thread.station_id}`}`,
          text: thread.last_body || 'El cliente escribió al mostrador',
          screen: 'notificaciones',
          params: { tab: 'chat', station_id: thread.station_id },
        });
      }
    } catch (err) {
      console.warn('[avisos] hilos', err);
    }
  }

  async function pollOrders() {
    try {
      const data = await ctx.api.get('/cafeteria/orders', { status: 'pending' }, { timeoutMs: 8060 });
      const orders = Array.isArray(data) ? data : (Array.isArray(data && data.orders) ? data.orders : []);
      for (const order of orders) {
        const key = `order:${order.id}`;
        if (!remember(key)) continue;
        push({
          kind: 'order',
          icon: '🥤',
          title: `Pedido de cafetería #${order.id}`,
          text: `${order.station_name || 'PC'} · ${order.client_name || 'Público general'}`,
          screen: 'notificaciones',
          params: { tab: 'chat', station_id: thread.station_id },
        });
      }
    } catch { /* sin servidor */ }
  }

  // Realtime: avisos al instante si el WS está conectado.
  try {
    if (ctx.realtime && typeof ctx.realtime.on === 'function') {
      ctx.realtime.on('support_message', (msg) => {
        const payload = msg && (msg.data || msg) || {};
        // Solo avisos de mensajes del CLIENTE (no de nuestras respuestas).
        if (String(payload.author || '').toLowerCase() !== 'client') return;
        const station = payload.station_name || payload.station_id || '';
        const key = `chat-event:${payload.id || station}`;
        if (!remember(key)) return;
        push({
          kind: 'chat',
          icon: '💬',
          title: `Nuevo mensaje${station ? ` de ${station}` : ''}`,
          text: payload.body || 'Mensaje de un cliente',
          screen: 'notificaciones',
        });
      });
      ctx.realtime.on('cafeteria_order', (msg) => {
        const payload = msg && (msg.data || msg) || {};
        const key = `order-event:${payload.id || Date.now()}`;
        if (!remember(key)) return;
        push({
          kind: 'order',
          icon: '🥤',
          title: `Pedido nuevo #${payload.id || ''}`,
          text: `${payload.station_name || 'PC'} · ${payload.client_name || 'Público general'}`,
          screen: 'notificaciones',
        });
      });
    }
  } catch { /* sin realtime */ }

  void pollChats();
  void pollOrders();
  const timer = setInterval(() => { void pollChats(); void pollOrders(); }, 10000);

  return {
    dispose() { clearInterval(timer); host.remove(); },
    push,
  };
}
