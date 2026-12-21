// support_chat.js — Chat de soporte del cliente: autónomo y con estilos propios.
// No depende de #overlay-host ni de hojas externas: siempre se ve igual.

const EMOJIS = ('😀 😃 😄 😁 😆 😅 😂 🙂 😉 😊 😍 🥰 😎 🤩 🥳 😏 😒 😞 😔 😕 🙁 ☹️ 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤬 😳 🥵 🥶 😱 😨 😰 😥 😓 🤗 🤔 🤭 🤫 😶 😐 😑 😬 🙄 😯 😲 🥱 😴 🤤 😪 😵 🤢 🤮 🤧 😷 🤒 🤕 👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🖐️ 🖖 👋 🤝 🙏 💪 👏 🙌 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💯 🔥 ✨ 🎉 🎊 🎮 🕹️ 🎲 🏆 🥇 ☕ 🍔 🍕 🍟 🍩 🍺 🍿 🎧 🔊 📎 📷 🖼️ ⚡ ⚠️ ✅ ❌ ❓ ❗ 💸 💰 🛒 🖥️ 🖨️ 🔧 🔒 🔑 🚀 ⭐ 🌙 ☀️').split(' ');

const CSS = `
.cst-overlay{position:fixed;inset:0;z-index:10050;background:rgba(3,6,14,.78);display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(3px)}
.cst-card{width:min(620px,95vw);max-height:88vh;display:flex;flex-direction:column;background:var(--bg-card,#171b25);border:1px solid var(--border-strong,rgba(255,255,255,.16));border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,.55);color:var(--fg,#eef2f9);font:14px/1.45 "Segoe UI",Arial,sans-serif;overflow:hidden}
.cst-head{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--border,rgba(255,255,255,.075));background:var(--bg-elev,#12151d)}
.cst-title{flex:1;font-size:15px;font-weight:700;margin:0;color:var(--fg,#eef2f9)}
.cst-sub{color:var(--fg-muted,#7d879b);font-size:11px;margin:0}
.cst-x{background:transparent;border:0;color:var(--fg-muted,#7d879b);font-size:18px;cursor:pointer;padding:4px 8px;border-radius:8px}
.cst-x:hover{background:var(--bg-hover,#232936);color:var(--fg,#eef2f9)}
.cst-peer{display:flex;align-items:center;gap:8px;padding:10px 16px;border-bottom:1px solid var(--border,rgba(255,255,255,.075));background:var(--bg-elev,#12151d)}
.cst-peer label{color:var(--fg-muted,#7d879b);font-size:12px}
.cst-peer select{flex:1;background:var(--bg-input,#1e2331);color:var(--fg,#eef2f9);border:1px solid var(--border-strong,rgba(255,255,255,.16));border-radius:8px;padding:6px 8px;font:inherit}
.cst-thread{flex:1;min-height:200px;overflow:auto;padding:14px 16px;display:flex;flex-direction:column;gap:8px;background:var(--bg,#0b0d12)}
.cst-empty{color:var(--fg-muted,#7d879b);font-size:12px;text-align:center;margin:auto}
.cst-msg{max-width:78%;padding:8px 11px;border-radius:12px;font-size:13px;white-space:pre-wrap;word-break:break-word}
.cst-msg--mine{align-self:flex-end;background:var(--accent,#22c55e);color:var(--accent-fg,#04140a);border-bottom-right-radius:4px}
.cst-msg--theirs{align-self:flex-start;background:var(--bg-elev,#12151d);color:var(--fg,#eef2f9);border-bottom-left-radius:4px;border:1px solid var(--border,rgba(255,255,255,.075))}
.cst-msg--sys{align-self:center;background:transparent;color:var(--fg-muted,#7d879b);font-size:11px}
.cst-meta{display:block;font-size:10px;opacity:.75;margin-top:3px}
.cst-img{max-width:220px;border-radius:8px;display:block;margin-top:4px}
.cst-compose{position:relative;display:flex;gap:8px;align-items:center;padding:10px 12px;background:var(--bg-elev,#12151d);border-top:1px solid var(--border,rgba(255,255,255,.075))}
.cst-iconbtn{background:var(--bg-input,#1e2331);border:1px solid var(--border-strong,rgba(255,255,255,.16));color:var(--fg-dim,#b6c0d2);border-radius:8px;width:34px;height:34px;cursor:pointer;font-size:16px;line-height:1}
.cst-iconbtn:hover{background:var(--bg-hover,#232936);color:var(--fg,#eef2f9)}
.cst-emojis{display:none;grid-template-columns:repeat(10,1fr);gap:4px;position:absolute;bottom:58px;left:12px;z-index:20;width:min(340px,90%);max-height:170px;overflow:auto;padding:8px;background:var(--bg-card,#171b25);border:1px solid var(--border-strong,rgba(255,255,255,.16));border-radius:12px;box-shadow:0 14px 30px rgba(0,0,0,.5)}
.cst-emojis.is-open{display:grid}
.cst-emoji{background:transparent;border:0;font-size:17px;cursor:pointer;padding:3px;border-radius:6px}
.cst-emoji:hover{background:var(--bg-hover,#232936)}
.cst-input{flex:1;min-height:38px;max-height:110px;resize:none;background:var(--bg-input,#1e2331);color:var(--fg,#eef2f9);border:1px solid var(--border-strong,rgba(255,255,255,.16));border-radius:10px;padding:8px 11px;font:inherit}
.cst-input::placeholder{color:var(--fg-muted,#7d879b)}
.cst-send{background:var(--accent,#22c55e);color:var(--accent-fg,#04140a);border:0;border-radius:10px;padding:0 16px;height:34px;font-weight:700;cursor:pointer}
.cst-send:hover{filter:brightness(1.08)}
.cst-note{padding:0 12px 6px;color:var(--err,#ef4444);font-size:11px;min-height:14px;background:var(--bg-elev,#12151d)}
`;


let stylesInjected = false;
function ensureStyles() {
  if (stylesInjected) return;
  const style = document.createElement('style');
  style.id = 'cst-styles';
  style.textContent = CSS;
  document.head.appendChild(style);
  stylesInjected = true;
}

function fmtTime(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

let activeOverlay = null;
let activeTimer = 0;

export function close() {
  if (activeTimer) clearInterval(activeTimer);
  activeTimer = 0;
  if (activeOverlay && activeOverlay.isConnected) activeOverlay.remove();
  activeOverlay = null;
}

export function isOpen() {
  return Boolean(activeOverlay && activeOverlay.isConnected);
}

export function open(ctx, opts = {}) {
  try {
  ensureStyles();

  const stationId = Number(
    (opts && (opts.stationId || opts.station_id))
    || (ctx && ctx.config && ctx.config.station && ctx.config.station.id)
    || 0,
  ) || null;
  const clientId = Number((opts && (opts.clientId || opts.client_id)) || 0) || null;
  const authorName = String((opts && (opts.fullName || opts.full_name || opts.clientName)) || 'Cliente');

  const overlay = document.createElement('div');
  overlay.className = 'cst-overlay';
  overlay.innerHTML = `
    <div class="cst-card" role="dialog" aria-modal="true" aria-label="Chat con soporte">
      <div class="cst-head">
        <div style="flex:1">
          <h3 class="cst-title">Chat con soporte</h3>
          <p class="cst-sub">El mostrador responde desde el panel de administración.</p>
        </div>
        <button class="cst-x" type="button" aria-label="Cerrar">✕</button>
      </div>
      <div class="cst-peer">
        <label for="cst-peer">Hablar con</label>
        <select id="cst-peer"><option value="staff">Mostrador (soporte)</option></select>
      </div>
      <div class="cst-thread" id="cst-thread"><p class="cst-empty">Cargando mensajes…</p></div>
      <div class="cst-note" id="cst-note"></div>
      <div class="cst-compose">
        <div class="cst-emojis" id="cst-emojis"></div>
        <textarea class="cst-input" id="cst-input" placeholder="Escribí un mensaje al mostrador…"></textarea>
        <button class="cst-iconbtn" type="button" id="cst-attach" title="Adjuntar imagen">📎</button>
        <input type="file" id="cst-file" accept="image/*" style="display:none">
        <button class="cst-iconbtn" type="button" id="cst-emoji-toggle" title="Emojis">😀</button>
        <button class="cst-send" type="button" id="cst-send">Enviar</button>
      </div>
    </div>`;
document.body.appendChild(overlay);

  const thread = overlay.querySelector('#cst-thread');
  const note = overlay.querySelector('#cst-note');
  const input = overlay.querySelector('#cst-input');
  const peerSelect = overlay.querySelector('#cst-peer');
  const emojis = overlay.querySelector('#cst-emojis');

  let peer = 'staff';
  let lastId = 0;
  let timer = 0;

  const close = () => {
    if (timer) clearInterval(timer);
    overlay.remove();
  };
  overlay.querySelector('.cst-x').addEventListener('click', close);
  overlay.addEventListener('click', (ev) => { if (ev.target === overlay) close(); });
  document.addEventListener('keydown', function onEsc(ev) {
    if (ev.key === 'Escape') { document.removeEventListener('keydown', onEsc); close(); }
  });

  // emojis
  for (const emoji of EMOJIS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cst-emoji';
    btn.textContent = emoji;
    btn.addEventListener('click', () => { input.value += emoji; input.focus(); });
    emojis.appendChild(btn);
  }
  overlay.querySelector('#cst-emoji-toggle').addEventListener('click', () => emojis.classList.toggle('is-open'));

  // pares (otras PCs del local)
  async function loadPeers() {
    try {
      const stations = await ctx.api.get('/stations/', undefined, { timeoutMs: 6000 });
      const list = Array.isArray(stations) ? stations : [];
      for (const st of list) {
        if (!st || !st.id) continue;
        if (Number(st.id) === Number(stationId)) continue;
        const option = document.createElement('option');
        option.value = `pc:${st.id}`;
        option.textContent = `PC ${st.name}`;
        peerSelect.appendChild(option);
      }
    } catch { /* sin lista de PCs */ }
  }
  peerSelect.addEventListener('change', () => {
    peer = peerSelect.value;
    lastId = 0;
    thread.innerHTML = '<p class="cst-empty">Cargando mensajes…</p>';
    void load();
  });

  function renderMessage(row) {
    const mine = String(row.author || '').toLowerCase() === 'client';
    const item = document.createElement('div');
    item.className = `cst-msg ${mine ? 'cst-msg--mine' : 'cst-msg--theirs'}`;
    const body = document.createElement('div');
    body.textContent = String(row.body || '');
    item.appendChild(body);
    if (row.attachment) {
      const link = document.createElement('a');
      link.href = String(row.attachment);
      link.target = '_blank';
      link.rel = 'noopener';
      const img = document.createElement('img');
      img.className = 'cst-img';
      img.src = String(row.attachment);
      img.alt = 'Adjunto';
      link.appendChild(img);
      item.appendChild(link);
    }
    const meta = document.createElement('span');
    meta.className = 'cst-meta';
    meta.textContent = `${mine ? 'Yo' : (row.author_name || 'Mostrador')} · ${fmtTime(row.created_at)}`;
    item.appendChild(meta);
    return item;
  }

  async function load() {
    if (!stationId) {
      thread.innerHTML = '<p class="cst-empty">Esta PC no está registrada: no se puede usar el chat.</p>';
      return;
    }
    try {
      const params = { station_id: stationId };
      if (lastId > 0) params.since_id = lastId;
      if (peer !== 'staff') params.peer = peer;
      const resp = await ctx.api.get('/support/messages', params, { timeoutMs: 8060 });
      // El backend responde { ok, messages: [...] } (no un array directo).
      const list = Array.isArray(resp) ? resp : (Array.isArray(resp && resp.messages) ? resp.messages : []);
      if (lastId === 0) thread.innerHTML = '';
      if (!list.length && lastId === 0) {
        thread.innerHTML = '<p class="cst-empty">Aún no hay mensajes. Escribí abajo y el mostrador te responderá.</p>';
      }
      for (const row of list) {
        if (row.id && row.id > lastId) lastId = row.id;
        thread.appendChild(renderMessage(row));
      }
      thread.scrollTop = thread.scrollHeight;
    } catch (err) {
      if (lastId === 0) {
        thread.innerHTML = '<p class="cst-empty">Sin conexión: no se pudieron cargar los mensajes.</p>';
      }
    }
  }

  async function send() {
    const body = (input.value || '').trim();
    if (!body) { note.textContent = 'Escribí un mensaje antes de enviar.'; return; }
    if (!stationId) { note.textContent = 'Esta PC no está registrada.'; return; }
    note.textContent = '';
    try {
      await ctx.api.post('/support/messages', {
        station_id: stationId,
        body,
        client_id: clientId,
        author_name: authorName,
        peer: peer === 'staff' ? null : peer,
      });
      input.value = '';
      await load();
    } catch (err) {
      note.textContent = (err && err.detail) || (err && err.message) || 'No se pudo enviar el mensaje.';
    }
  }
  overlay.querySelector('#cst-send').addEventListener('click', () => { void send(); });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); void send(); }
  });

  // adjuntos: sube por el host (cuerpo crudo) y manda el mensaje con el URL
  const file = overlay.querySelector('#cst-file');
  overlay.querySelector('#cst-attach').addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const chosen = file.files && file.files[0];
    if (!chosen) return;
    if (chosen.size > 12 * 1024 * 1024) { note.textContent = 'La imagen supera los 12 MB.'; return; }
    note.textContent = 'Subiendo adjunto…';
    try {
      const resp = await fetch('/native/chat/upload', {
        method: 'POST',
        headers: { 'Content-Type': chosen.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(chosen.name || 'chat.png') },
        body: chosen,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data || !data.ok || !data.url) throw new Error((data && data.error) || 'No se pudo subir el archivo');
      await ctx.api.post('/support/messages', {
        station_id: stationId,
        body: (input.value || '').trim() || 'Adjunto',
        client_id: clientId,
        author_name: authorName,
        peer: peer === 'staff' ? null : peer,
        attachment: data.url,
      });
      input.value = '';
      note.textContent = '';
      await load();
    } catch (err) {
      note.textContent = (err && err.message) || 'No se pudo subir el adjunto.';
    } finally {
      file.value = '';
    }
  });

  void loadPeers();
  void load();
  timer = setInterval(() => { if (document.body.contains(overlay)) void load(); }, 5000);
  activeOverlay = overlay;
  activeTimer = timer;
  return { close };
  } catch (err) {
    console.error('[chat] open falló', err);
    throw err;
  }
}
