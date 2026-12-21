// chat.js — diálogo de chat con el operador / mostrador.
//
// Usa el endpoint dedicado del servidor:
//   GET  /support/messages?station_id=&side=client  → historial de la estación
//   POST /support/messages {station_id, body, client_id, author_name}
//   WS   support_message                            → aviso en vivo
// Respaldo: reintento cada 4 s mientras el diálogo está abierto.
// Render 100 % textContent.

const FALLBACK_MS = 4_000;
const SHOW_MESSAGES = 200;

const EMOJI_LIST = '😀 😃 😄 😁 😆 😅 😂 🤣 🥲 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😗 😙 😚 😋 😛 😝 😜 🤪 🤨 🧐 🤓 😎 🥸 🤩 🥳 😏 😒 😞 😔 😟 😕 🙁 ☹️ 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤬 🤯 😳 🥵 🥶 😱 😨 😰 😥 😓 🤗 🤔 🤭 🤫 🤥 😶 😐 😑 😬 🙄 😯 😦 😧 😮 😲 🥱 😴 🤤 😪 😵 🤐 🥴 🤢 🤮 🤧 😷 🤒 🤕 👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👋 🤝 🙏 💪 👏 🙌 🤲 🫡 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 💯 🔥 ✨ 🎉 🎊 🎮 🕹️ 🎲 🏆 🥇 ☕ 🍔 🍕 🍟 🌮 🍩 🍺 🍿 🎧 🔊 🔇 📎 📷 🖼️ ⚡ ⚠️ ✅ ❌ ❓ ❗ 💸 💰 🛒 🖥️ 🖨️ 🔧 🔒 🔑 🚀 ⭐ 🌙 ☀️'.split(' ');

let overlayEl = null;
let keyHandler = null;
let threadEl = null;
let inputEl = null;
let statusEl = null;
let errorEl = null;
let sendBtn = null;

let unsubs = [];
let fallbackTimer = 0;
let debounceTimer = 0;

let ctxRef = null;
let clientId = null;
let stationId = null;
let stationName = '';
let snapRef = {};
let peer = 'staff';
let peerSelect = null;
let userName = 'Cliente';
let messages = [];
let sending = false;
let disposed = true;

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

function localIsoNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

const timeFmt = new Intl.DateTimeFormat('es-MX', { hour: '2-digit', minute: '2-digit' });

function fmtTime(raw) {
  const text = toStr(raw).trim();
  if (!text) return '';
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return '';
  try { return timeFmt.format(new Date(ms)); } catch { return ''; }
}

function setStatus(text) {
  if (statusEl) statusEl.textContent = text || '';
}

function setError(text) {
  if (errorEl) errorEl.textContent = text || '';
}

/* ────────────────────────────────────────────────── construcción del DOM ── */

function build(ctx, opts) {
  let host = document.getElementById('overlay-host');
  if (!host) {
    // El panel puede montarse sin el host de overlays: se crea al vuelo.
    host = document.createElement('div');
    host.id = 'overlay-host';
    document.body.appendChild(host);
  }
  if (!host) return false;

  ctxRef = ctx;
  const snap = (opts && opts.snapshot) || {};
  snapRef = snap;
  clientId = toNum(firstOf(snap, ['clientId', 'client_id']), 0) || null;
  stationName = toStr(firstOf(snap, ['stationName', 'station_name']));
  stationId = toNum(firstOf(snap, ['stationId', 'station_id']), 0)
    || toNum(ctx && ctx.config && ctx.config.station && ctx.config.station.id, 0)
    || null;
  userName = toStr(firstOf(snap, ['fullName', 'full_name', 'clientName', 'client_name'])) || 'Cliente';

  overlayEl = make('div', 'overlay');
  overlayEl.setAttribute('role', 'presentation');

  const dialog = make('div', 'dialog pn-chat');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'pn-chat-title');

  const head = make('div', 'dialog__head');
  const title = make('div', 'dialog__title', 'Chat con soporte');
  title.id = 'pn-chat-title';
  const closeBtn = make('button', 'btn btn--ghost btn--sm pn-dlg-close', '✕');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Cerrar chat');
  closeBtn.addEventListener('click', () => close());
  head.appendChild(title);
  head.appendChild(closeBtn);

  const body = make('div', 'dialog__body pn-dlg-body');

  statusEl = make('p', 'pn-dlg-sub', 'Conectando con el mostrador…');
  errorEl = make('p', 'pn-dlg-error', '');

  threadEl = make('div', 'pn-chat-thread scroll');
  threadEl.setAttribute('role', 'log');
  threadEl.setAttribute('aria-live', 'polite');
  threadEl.setAttribute('aria-label', 'Mensajes del chat');

  const peerRow = make('div', 'pn-chat-peer');
  const peerLabel = make('label', 'pn-chat-peer-label', 'Hablar con');
  peerSelect = make('select', 'input pn-chat-peer-select');
  const optStaff = make('option', null, 'Mostrador (soporte)');
  optStaff.value = 'staff';
  peerSelect.appendChild(optStaff);
  peerSelect.addEventListener('change', () => {
    peer = peerSelect.value || 'staff';
    void loadMessages(true);
  });
  peerRow.appendChild(peerLabel);
  peerRow.appendChild(peerSelect);

  const compose = make('div', 'pn-chat-compose');
  inputEl = make('input', 'input');
  inputEl.type = 'text';
  inputEl.placeholder = 'Escribe un mensaje al mostrador…';
  inputEl.setAttribute('aria-label', 'Mensaje para el mostrador');
  inputEl.setAttribute('autocomplete', 'off');
  inputEl.maxLength = 600;

  sendBtn = make('button', 'btn btn--primary pn-chat-send', 'Enviar');
  sendBtn.type = 'button';
  sendBtn.addEventListener('click', () => { void sendMessage(); });

  const emojiBtn = make('button', 'btn btn--ghost pn-chat-emoji-btn', '😀');
  emojiBtn.type = 'button';
  emojiBtn.title = 'Emojis';
  emojiBtn.setAttribute('aria-label', 'Abrir selector de emojis');
  const emojiPanel = make('div', 'pn-chat-emoji-panel hidden');
  emojiPanel.setAttribute('role', 'dialog');
  emojiPanel.setAttribute('aria-label', 'Emojis');
  for (const emoji of EMOJI_LIST) {
    const btn = make('button', 'pn-emoji', emoji);
    btn.type = 'button';
    btn.addEventListener('click', () => {
      if (!inputEl) return;
      inputEl.value = (inputEl.value + emoji).slice(0, 600);
      inputEl.focus();
    });
    emojiPanel.appendChild(btn);
  }
  emojiBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    emojiPanel.classList.toggle('hidden');
  });
  document.addEventListener('click', (ev) => {
    if (emojiPanel.classList.contains('hidden')) return;
    if (emojiPanel.contains(ev.target) || emojiBtn.contains(ev.target)) return;
    emojiPanel.classList.add('hidden');
  });

  compose.appendChild(inputEl);
  compose.appendChild(emojiBtn);
  compose.appendChild(attachBtn);
  compose.appendChild(sendBtn);

  body.appendChild(statusEl);
  body.appendChild(peerRow);
  body.appendChild(threadEl);
  body.appendChild(errorEl);
  body.appendChild(emojiPanel);
  body.appendChild(compose);

  const foot = make('div', 'dialog__foot');
  const note = make('p', 'pn-dlg-note', 'El mostrador responde desde el panel de soporte del administrador.');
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

  inputEl.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      void sendMessage();
    }
  });

  host.appendChild(overlayEl);
  return true;
}

/* ────────────────────────────────────────────────────────── datos ── */

function apiMessage(row) {
  const msg = row && typeof row === 'object' ? row : {};
  const staff = toStr(msg.author) === 'staff';
  return {
    id: msg.id,
    sender: toStr(msg.author_name) || (staff ? 'Mostrador' : 'Cliente'),
    sender_role: staff ? 'admin' : 'client',
    text: toStr(msg.body),
    attachment: toStr(msg.attachment),
    created_at: toStr(msg.created_at),
  };
}

async function loadPeers() {
  if (!peerSelect || !stationId) return;
  try {
    const list = await ctxRef.api.get('/stations/');
    const rows = Array.isArray(list) ? list : [];
    const usable = rows.filter((st) => {
      if (!st) return false;
      if (Number(st.id) === Number(stationId)) return false;
      const status = String(st.status || '').toLowerCase();
      return status === 'in_use' || status === 'paused';
    });
    for (const opt of Array.from(peerSelect.querySelectorAll('option[data-peer]'))) opt.remove();
    for (const st of usable) {
      const opt = make('option', null, st.name || ('PC ' + st.id));
      opt.value = String(st.id);
      opt.dataset.peer = '1';
      peerSelect.appendChild(opt);
    }
    if (peer !== 'staff' && !usable.some((st) => String(st.id) === String(peer))) {
      peer = 'staff';
      peerSelect.value = 'staff';
    }
  } catch { /* sin lista de PCs: queda solo el mostrador */ }
}

async function loadMessages(firstLoad) {
  if (disposed) return;
  if (!stationId) {
    setStatus('');
    setError('Este equipo no está registrado: no se puede usar el chat.');
    return;
  }
  try {
    const data = await ctxRef.api.get('/support/messages', { station_id: stationId, side: 'client', peer });
    if (disposed) return;
    const rows = data && Array.isArray(data.messages) ? data.messages : [];
    messages = rows.map(apiMessage).filter((item) => item.text);
    renderMessages();
    setStatus('');
    setError('');
  } catch (err) {
    if (disposed) return;
    if (firstLoad) {
      messages = [];
      renderMessages();
    }
    setStatus('');
    setError(!navigator.onLine
      ? 'Sin conexión: no se pudieron cargar los mensajes.'
      : 'No se pudieron cargar los mensajes. Se reintentará solo.');
  }
}
function renderMessages() {
  if (!threadEl) return;
  threadEl.textContent = '';

  if (!messages.length) {
    threadEl.appendChild(make('div', 'pn-chat-empty',
      'Aún no hay mensajes. Escribe abajo y el mostrador te responderá.'));
    return;
  }

  const frag = document.createDocumentFragment();
  for (const msg of messages.slice(-SHOW_MESSAGES)) {
    const role = toStr(firstOf(msg, ['sender_role', 'senderRole'])).toLowerCase();
    const me = role === 'client';
    const row = make('div', `pn-msg ${me ? 'pn-msg--me' : 'pn-msg--theirs'}`);
    const bubble = make('div', 'pn-msg-bubble');
    const attachment = toStr(msg.attachment);
    if (attachment) {
      const img = document.createElement('img');
      img.className = 'pn-chat-img';
      img.src = attachment;
      img.alt = 'Adjunto';
      img.loading = 'lazy';
      bubble.appendChild(img);
    }
    if (toStr(msg.text)) bubble.appendChild(make('div', 'pn-chat-text', toStr(msg.text)));
    row.appendChild(bubble);
    const who = me ? 'Tú' : (toStr(firstOf(msg, ['sender'])) || 'Mostrador');
    const when = fmtTime(firstOf(msg, ['created_at', 'createdAt']));
    row.appendChild(make('div', 'pn-msg-meta', when ? `${who} · ${when}` : who));
    frag.appendChild(row);
  }
  threadEl.appendChild(frag);
  threadEl.scrollTop = threadEl.scrollHeight;
}

/* ── comandos del chat del cliente (respuesta local) ─────────────────────── */
function money(value) {
  const n = Number(value) || 0;
  return '$' + n.toFixed(2);
}

function clientCommand(raw) {
  const text = String(raw || '').trim();
  const [cmd] = text.split(/\s+/);
  const snap = snapRef || {};
  const balance = toNum(firstOf(snap, ['balance', 'client_balance']), 0);
  const points = toNum(firstOf(snap, ['points', 'client_points']), 0);
  const startAt = toStr(firstOf(snap, ['startedAt', 'started_at', 'session_started_at']));
  if (cmd === '/ayuda') {
    return 'Comandos:\n/ayuda — esta ayuda\n/saldo — tu saldo y puntos\n/estado — estado de tu sesión\n/ip — datos de este equipo';
  }
  if (cmd === '/saldo') {
    return `Saldo: ${money(balance)}\nPuntos: ${points} pts`;
  }
  if (cmd === '/estado') {
    const started = startAt ? fmtTime(startAt) : '';
    return `Equipo: ${stationName || 'esta PC'}\nInicio: ${started || '—'}\nSaldo: ${money(balance)}`;
  }
  if (cmd === '/ip') {
    const ip = toStr(firstOf(snap, ['ip', 'ip_address', 'station_ip'])) || 'no disponible';
    return `Equipo: ${stationName || 'esta PC'}\nIP: ${ip}`;
  }
  return `Comando desconocido: ${cmd}. Escribí /ayuda`;
}

async function sendAttachment(file) {
  if (disposed || sending || !file) return;
  if (!stationId) {
    setError('Este equipo no está registrado: no se puede enviar.');
    return;
  }
  const bigger = file.size > 12 * 1024 * 1024;
  if (bigger) {
    setError('La imagen supera los 12 MB.');
    return;
  }
  sending = true;
  if (sendBtn) sendBtn.disabled = true;
  setError('');
  setStatus('Subiendo adjunto…');
  try {
    const resp = await fetch('/native/chat/upload', {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file.name || 'chat.png'),
      },
      body: file,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data || !data.ok || !data.url) {
      setError((data && data.error) || 'No se pudo subir el archivo.');
      return;
    }
    const text = inputEl ? inputEl.value.trim() : '';
    await ctxRef.api.post('/support/messages', {
      station_id: stationId,
      body: text || 'Adjunto',
      client_id: clientId || undefined,
      author_name: userName || 'Cliente',
      peer,
      attachment: data.url,
    });
    if (inputEl) inputEl.value = '';
    await loadMessages(false);
    setStatus('Adjunto enviado.');
  } catch (err) {
    setError('No se pudo enviar el adjunto.');
  } finally {
    sending = false;
    if (!disposed && sendBtn) sendBtn.disabled = false;
  }
}

async function sendMessage() {
  if (disposed || sending || !inputEl) return;
  const text = inputEl.value.trim();
  if (text.startsWith('/')) {
    // Comandos: responden local, no viajan al mostrador.
    inputEl.value = '';
    messages.push({
      id: 'cmd-' + Date.now(),
      sender: 'Sistema',
      sender_role: 'admin',
      text: clientCommand(text),
      created_at: new Date().toISOString(),
    });
    renderMessages();
    setError('');
    return;
  }
  if (!text) {
    setError('Escribe un mensaje antes de enviar.');
    inputEl.focus();
    return;
  }
  if (!stationId) {
    setError('Este equipo no está registrado: no se puede enviar.');
    return;
  }

  sending = true;
  if (sendBtn) sendBtn.disabled = true;
  setError('');

  try {
    await ctxRef.api.post('/support/messages', {
      station_id: stationId,
      body: text,
      client_id: clientId || undefined,
      author_name: userName || 'Cliente',
      peer,
    });
    if (disposed) return;
    inputEl.value = '';
    await loadMessages(false);
    setStatus('Mensaje enviado.');
    inputEl.focus();
  } catch (err) {
    if (disposed) return;
    const status = err && err.status;
    setError(!status || status === 502 || status === 503
      ? 'Sin conexión con el servidor. Tu mensaje no se envió.'
      : 'No se pudo enviar el mensaje. Intenta de nuevo.');
  } finally {
    sending = false;
    if (!disposed && sendBtn) sendBtn.disabled = false;
  }
}
function scheduleRefresh() {
  if (disposed) return;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => { void loadMessages(false); }, 320);
}

/* ────────────────────────────────────────────────────────── API pública ── */

export function isOpen() {
  return Boolean(overlayEl);
}

export function open(ctx, opts = {}) {
  if (overlayEl) {
    // Nunca dos instancias: la existente gana y recupera el foco.
    if (inputEl) inputEl.focus();
    return;
  }
  if (!build(ctx, opts)) return;

  disposed = false;
  messages = [];
  renderMessages();
  setStatus('Cargando mensajes…');
  setError('');

  if (inputEl) setTimeout(() => { if (!disposed && inputEl) inputEl.focus(); }, 50);

  void loadPeers();
  void loadMessages(true);

  try {
    unsubs.push(ctx.realtime.on('support_message', () => scheduleRefresh()));
  } catch { /* WS caído */ }

  fallbackTimer = setInterval(() => { void loadMessages(false); }, FALLBACK_MS);
  return true;
}

export function close() {
  if (!overlayEl) return;
  disposed = true;

  clearInterval(fallbackTimer);
  fallbackTimer = 0;
  clearTimeout(debounceTimer);
  debounceTimer = 0;

  for (const off of unsubs) {
    try { off(); } catch { /* ya desuscripto */ }
  }
  unsubs = [];
  unsubs.length = 0;

  if (keyHandler) {
    document.removeEventListener('keydown', keyHandler, true);
    keyHandler = null;
  }

  try { overlayEl.remove(); } catch { /* ya removido */ }
  overlayEl = null;
  threadEl = null;
  inputEl = null;
  statusEl = null;
  errorEl = null;
  sendBtn = null;
  peerSelect = null;
  peer = 'staff';

  messages = [];
  sending = false;
  ctxRef = null;
  clientId = null;
  stationName = '';
  userName = 'Cliente';
}
