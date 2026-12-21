// ============================================================================
// soporte.js — pantalla Soporte: chat del administrador con las estaciones.
//
// Datos:
//   GET  /api/support/threads                       → conversaciones + no leídos
//   GET  /api/support/messages?station_id=&side=staff → historial de la estación
//   POST /api/support/messages/reply {station_id, body, author_name}
// Refresco: WS `support_message` (debounce) + respaldo cada 5 s.
// ============================================================================

export const id = 'soporte';

const REFRESH_MS = 5_000;
const EMOJI_LIST = '😀 😃 😄 😁 😆 😅 😂 🤣 🥲 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😗 😙 😚 😋 😛 😝 😜 🤪 🤨 🧐 🤓 😎 🥸 🤩 🥳 😏 😒 😞 😔 😟 😕 🙁 ☹️ 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤬 🤯 😳 🥵 🥶 😱 😨 😰 😥 😓 🤗 🤔 🤭 🤫 🤥 😶 😐 😑 😬 🙄 😯 😦 😧 😮 😲 🥱 😴 🤤 😪 😵 🤐 🥴 🤢 🤮 🤧 😷 🤒 🤕 👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👋 🤝 🙏 💪 👏 🙌 🤲 🫡 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 💯 🔥 ✨ 🎉 🎊 🎮 🕹️ 🎲 🏆 🥇 ☕ 🍔 🍕 🍟 🌮 🍩 🍺 🍿 🎧 🔊 🔇 📎 📷 🖼️ ⚡ ⚠️ ✅ ❌ ❓ ❗ 💸 💰 🛒 🖥️ 🖨️ 🔧 🔒 🔑 🚀 ⭐ 🌙 ☀️'.split(' ');

let root = null;
let ctxRef = null;
let threads = [];
let currentStation = 0;
let messages = [];
let timer = 0;
let debounce = 0;
let unsubs = [];
let disposed = false;

function $(sel) {
  return root ? root.querySelector(sel) : null;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function fmtTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('es-MX', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

async function loadThreads() {
  try {
    const data = await ctxRef.api.get('/support/threads');
    threads = data && Array.isArray(data.threads) ? data.threads : [];
  } catch (err) {
    threads = [];
  }
  renderThreads();
  const delBtnLoad = document.getElementById('soporte-delete-thread');
  if (delBtnLoad) delBtnLoad.hidden = !currentStation;
  if (!currentStation && threads.length) {
    selectStation(threads[0].station_id);
  }
}

function renderThreads() {
  const list = $('#soporte-threads');
  const badge = $('#soporte-unread-total');
  if (!list) return;
  list.textContent = '';
  const total = threads.reduce((sum, item) => sum + Number(item.unread || 0), 0);
  if (badge) {
    badge.textContent = String(total);
    badge.classList.toggle('hidden', total === 0);
  }
  if (!threads.length) {
    list.appendChild(el('p', 'muted soporte-empty', 'Todavía no hay mensajes de clientes.'));
    return;
  }
  for (const thread of threads) {
    const btn = el('button', 'soporte-thread', '');
    btn.type = 'button';
    btn.dataset.station = String(thread.station_id);
    if (Number(thread.station_id) === Number(currentStation)) btn.classList.add('is-active');
    const top = el('div', 'soporte-thread-top');
    top.appendChild(el('strong', null, thread.station_name || `PC ${thread.station_id}`));
    if (Number(thread.unread || 0) > 0) top.appendChild(el('span', 'badge badge--warn', String(thread.unread)));
    btn.appendChild(top);
    btn.appendChild(el('span', 'soporte-thread-last', String(thread.last_body || '').slice(0, 90)));
    btn.appendChild(el('span', 'soporte-thread-meta', `${thread.last_author === 'staff' ? 'Vos' : 'Cliente'} · ${fmtTime(thread.last_at)}`));
    btn.addEventListener('click', () => selectStation(thread.station_id));
    const rowDel = el('button', 'soporte-thread-del', '✕');
    rowDel.type = 'button';
    rowDel.title = 'Eliminar esta conversación';
    rowDel.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      void deleteThread(thread.station_id);
    });
    btn.appendChild(rowDel);
    list.appendChild(btn);
  }
}

function selectStation(stationId) {
  currentStation = Number(stationId) || 0;
  const thread = threads.find((item) => Number(item.station_id) === currentStation);
  const nameEl = $('#soporte-station-name');
  const metaEl = $('#soporte-station-meta');
  const delBtn = document.getElementById('soporte-delete-thread');
  if (delBtn) delBtn.hidden = !currentStation;
  if (nameEl) nameEl.textContent = thread ? (thread.station_name || `PC ${currentStation}`) : 'Elegí una conversación';
  if (metaEl) metaEl.textContent = thread ? `${thread.total} mensajes` : '';
  const input = $('#soporte-input');
  const send = $('#soporte-send');
  if (input) input.disabled = false;
  if (send) send.disabled = !currentStation;
  renderThreads();
  void loadMessages(true);
}

async function loadMessages(markRead) {
  if (!currentStation) return;
  try {
    const data = await ctxRef.api.get('/support/messages', { station_id: currentStation, side: 'staff' });
    messages = data && Array.isArray(data.messages) ? data.messages : [];
  } catch (err) {
    messages = [];
  }
  renderMessages();
  const delBtnMsg = document.getElementById('soporte-delete-thread');
  if (delBtnMsg) delBtnMsg.hidden = !currentStation;
  if (markRead) {
    const thread = threads.find((item) => Number(item.station_id) === currentStation);
    if (thread && Number(thread.unread || 0) > 0) void loadThreads();
  }
}

async function deleteMessage(id) {
  if (!id) return;
  const ui = (ctxRef && ctxRef.ui) || {};
  const ok = ui.confirm
    ? await ui.confirm({ title: 'Eliminar mensaje', text: '¿Borrar este mensaje del chat?', ok: 'Eliminar', cancel: 'Cancelar' })
    : true;
  if (!ok) return;
  try {
    await ctxRef.api.del(`/support/messages/${encodeURIComponent(String(id))}`);
    await loadMessages(false);
    await loadThreads();
  } catch (err) {
    if (ui.toast) ui.toast('No se pudo eliminar el mensaje.', 'err');
  }
}

async function deleteThread(stationIdOverride) {
  const target = Number(stationIdOverride) || currentStation;
  if (!target) return;
  const ui = (ctxRef && ctxRef.ui) || {};
  const ok = ui.confirm
    ? await ui.confirm({ title: 'Eliminar conversación', text: 'Se borran todos los mensajes de esta PC. No se puede deshacer.', ok: 'Eliminar', cancel: 'Cancelar' })
    : true;
  if (!ok) return;
  try {
    await ctxRef.api.del(`/support/threads/${encodeURIComponent(String(target))}`);
    if (target === currentStation) currentStation = 0;
    messages = [];
    renderMessages();
    await loadThreads();
    if (ui.toast) ui.toast('Conversación eliminada.', 'ok');
  } catch (err) {
    if (ui.toast) ui.toast('No se pudo eliminar la conversación.', 'err');
  }
}

function renderMessages() {
  const box = $('#soporte-messages');
  if (!box) return;
  box.textContent = '';
  if (!messages.length) {
    box.appendChild(el('p', 'muted soporte-empty', 'Sin mensajes en esta conversación.'));
    return;
  }
  const frag = document.createDocumentFragment();
  for (const msg of messages) {
    const mine = String(msg.author) === 'staff';
    const row = el('div', `soporte-msg ${mine ? 'soporte-msg--staff' : 'soporte-msg--client'}`);
    const bubble = el('div', 'soporte-bubble', '');
    if (msg.attachment) {
      const img = document.createElement('img');
      img.className = 'soporte-img';
      img.src = msg.attachment;
      img.alt = 'Adjunto';
      img.loading = 'lazy';
      bubble.appendChild(img);
    }
    if (msg.body) bubble.appendChild(el('div', null, msg.body));
    row.appendChild(bubble);
    const meta = el('div', 'soporte-msg-meta', `${msg.author_name || (mine ? 'Mostrador' : 'Cliente')} · ${fmtTime(msg.created_at)}`);
    if (msg.id !== undefined && msg.id !== null) {
      const del = el('button', 'soporte-msg-del', '✕');
      del.type = 'button';
      del.title = 'Eliminar mensaje';
      del.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        void deleteMessage(msg.id);
      });
      meta.appendChild(del);
    }
    row.appendChild(meta);
    frag.appendChild(row);
  }
  box.appendChild(frag);
  box.scrollTop = box.scrollHeight;
}

/* ── comandos rápidos del chat (los ejecuta el propio administrador) ────── */
const COMMANDS = [
  { cmd: '/ayuda', help: 'Lista de comandos' },
  { cmd: '/ip <PC>', help: 'IP de una estación (ej: /ip PC01)' },
  { cmd: '/estado <PC>', help: 'Estado, saldo y tiempo de una estación' },
];

function findStationByText(text) {
  const needle = String(text || '').trim().toLowerCase();
  if (!needle) return null;
  const list = (ctxRef && ctxRef.stations) || [];
  const pool = Array.isArray(list) && list.length ? list : [];
  return pool.find((st) => {
    const name = String(st.name || '').toLowerCase();
    return name === needle || name.includes(needle) || String(st.id) === needle;
  }) || null;
}

function systemLine(text) {
  return { author: 'system', body: text, created_at: new Date().toISOString() };
}

async function runCommand(raw) {
  const text = String(raw || '').trim();
  if (!text.startsWith('/')) return null;
  const [cmd, ...rest] = text.split(/\s+/);
  const arg = rest.join(' ');
  if (cmd === '/ayuda') {
    return systemLine('Comandos:\n' + COMMANDS.map((c) => `${c.cmd} — ${c.help}`).join('\n'));
  }
  if (cmd === '/ip' || cmd === '/estado') {
    let station = findStationByText(arg);
    if (!station && currentStation) {
      try {
        const list = await ctxRef.api.get('/stations/');
        station = (Array.isArray(list) ? list : []).find((st) => Number(st.id) === Number(currentStation)) || null;
      } catch (err) { station = null; }
    }
    if (!station) return systemLine(`No encontré la PC "${arg || currentStation}". Probá /ip PC01`);
    if (cmd === '/ip') {
      return systemLine(`IP de ${station.name || ('PC ' + station.id)}: ${station.ip_address || 'sin IP registrada'}`);
    }
    const status = String(station.status || '').toLowerCase();
    return systemLine(
      `${station.name || ('PC ' + station.id)}\n` +
      `Estado: ${status || '—'}\n` +
      `IP: ${station.ip_address || '—'}\n` +
      `Tarifa/hora: $${Number(station.rate_per_hour || 0).toFixed(2)}\n` +
      `En línea: ${station.is_online ? 'sí' : 'no'}`
    );
  }
  return systemLine(`Comando desconocido: ${cmd}. Escribí /ayuda`);
}

async function sendReply(ev) {
  if (ev) ev.preventDefault();
  const input = $('#soporte-input');
  if (!input || !currentStation) return;
  const body = input.value.trim();
  if (body.startsWith('/')) {
    // Comandos (/ayuda, /ip, /estado): responden local, no se envían al cliente.
    input.value = '';
    try {
      const line = await runCommand(body);
      if (line) {
        messages.push({
          id: `cmd-${Date.now()}`,
          author: 'system',
          author_name: 'Sistema',
          body: line.body,
          created_at: line.created_at,
        });
        renderMessages();
        if (ctxRef.ui && typeof ctxRef.ui.toast === 'function') ctxRef.ui.toast('Comando ejecutado', 'ok');
      }
    } catch (err) {
      ctxRef.ui.toast('No se pudo ejecutar el comando.', 'err');
    }
    return;
  }
  if (!body) return;
  const btn = $('#soporte-send');
  if (btn) btn.disabled = true;
  try {
    await ctxRef.api.post('/support/messages/reply', {
      station_id: currentStation,
      body,
      author_name: (ctxRef.auth && ctxRef.auth.user && (ctxRef.auth.user.full_name || ctxRef.auth.user.username)) || 'Mostrador',
    });
    input.value = '';
    await loadMessages(true);
    void loadThreads();
  } catch (err) {
    ctxRef.ui.toast('No se pudo enviar la respuesta.', 'err');
  } finally {
    if (btn) btn.disabled = false;
    input.focus();
  }
}

async function uploadAttachment(file) {
  if (!file || !currentStation) return;
  if (file.size > 12 * 1024 * 1024) {
    ctxRef.ui.toast('La imagen supera los 12 MB.', 'err');
    return;
  }
  const form = new FormData();
  form.append('file', file, file.name || 'chat.png');
  try {
    const resp = await fetch('/api/config/media/upload', { method: 'POST', body: form });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data || !(data.url || data.path)) {
      ctxRef.ui.toast((data && data.detail) || 'No se pudo subir la imagen.', 'err');
      return;
    }
    const input = $('#soporte-input');
    const text = input ? input.value.trim() : '';
    await ctxRef.api.post('/support/messages/reply', {
      station_id: currentStation,
      body: text || 'Adjunto',
      author_name: (ctxRef.auth && ctxRef.auth.user && (ctxRef.auth.user.full_name || ctxRef.auth.user.username)) || 'Mostrador',
      attachment: data.url || data.path,
    });
    if (input) input.value = '';
    await loadMessages(true);
    void loadThreads();
  } catch (err) {
    ctxRef.ui.toast('No se pudo subir la imagen.', 'err');
  }
}

function renderEmojis() {
  const box = $('#soporte-emojis');
  if (!box) return;
  box.textContent = '';
  box.classList.add('soporte-emoji-panel', 'hidden');

  const btn = el('button', 'btn soporte-emoji-btn', '\u{1F600}');
  btn.type = 'button';
  btn.title = 'Emojis';
  btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    box.classList.toggle('hidden');
  });

  const grid = el('div', 'soporte-emoji-grid', '');
  for (const emoji of EMOJI_LIST) {
    const item = el('button', 'soporte-emoji', emoji);
    item.type = 'button';
    item.addEventListener('click', () => {
      const input = $('#soporte-input');
      if (!input) return;
      input.value = (input.value + emoji).slice(0, 600);
      input.focus();
    });
    grid.appendChild(item);
  }
  box.appendChild(grid);

  const form = $('#soporte-form');
  if (form && !form.querySelector('.soporte-emoji-btn')) {
    form.insertBefore(btn, form.querySelector('#soporte-send'));
  }
  document.addEventListener('click', (ev) => {
    if (box.classList.contains('hidden')) return;
    if (box.contains(ev.target) || btn.contains(ev.target)) return;
    box.classList.add('hidden');
  });
}

function scheduleRefresh() {
  if (disposed) return;
  clearTimeout(debounce);
  debounce = setTimeout(() => {
    void loadThreads();
    if (currentStation) void loadMessages(false);
  }, 320);
}

export function selectStationById(stationId) {
  const id = Number(stationId) || 0;
  if (!id || !root) return;
  try { selectStation(id); } catch (err) { console.warn('[soporte] no se pudo abrir el hilo', err); }
}

export async function mount(mountRoot, ctx) {
  root = mountRoot;
  ctxRef = ctx;
  disposed = false;
  threads = [];
  messages = [];
  currentStation = 0;

  const form = $('#soporte-form');
  if (form && !form.querySelector('.soporte-attach')) {
    const attach = document.createElement('button');
    attach.type = 'button';
    attach.className = 'btn soporte-attach';
    attach.title = 'Adjuntar imagen o GIF';
    attach.textContent = '\u{1F4CE}';
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/png,image/jpeg,image/webp,image/gif,image/avif';
    fileInput.hidden = true;
    attach.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (file) void uploadAttachment(file);
    });
    form.insertBefore(attach, form.querySelector('#soporte-send'));
    form.appendChild(fileInput);
  }
  if (form) form.addEventListener('submit', sendReply);
  const deleteThreadBtn = $('#soporte-delete-thread');
  if (deleteThreadBtn) deleteThreadBtn.addEventListener('click', () => { void deleteThread(); });
  const refresh = $('#soporte-refresh');
  if (refresh) refresh.addEventListener('click', () => { void loadThreads(); if (currentStation) void loadMessages(true); });

  renderEmojis();
  await loadThreads();
  timer = setInterval(() => {
    if (disposed) return;
    void loadThreads();
    if (currentStation) void loadMessages(false);
    const delBtnNow = document.getElementById('soporte-delete-thread');
    if (delBtnNow) delBtnNow.hidden = !currentStation;
  }, REFRESH_MS);
  try {
    unsubs.push(ctx.realtime.on('support_message', scheduleRefresh));
  } catch (err) { /* sin WS */ }

  return function cleanup() {
    disposed = true;
    clearInterval(timer);
    clearTimeout(debounce);
    for (const off of unsubs) {
      try { off(); } catch (err) { /* ya desuscripto */ }
    }
    unsubs = [];
    root = null;
    ctxRef = null;
  };
}
