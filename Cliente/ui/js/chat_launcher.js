/* chat_launcher.js — Chat de soporte autocontenido (script clásico, sin imports).
   Se carga con <script src="js/chat_launcher.js"></script> antes del módulo app.js.
   Garantiza que el botón "Chat / Soporte" abra SIEMPRE algo, aunque el panel
   tenga algún problema: escucha el clic en fase de captura y detiene la
   propagación para no abrir dos ventanas. */
(function () {
  'use strict';

  var EMOJIS = '😀 😃 😄 😁 😆 😅 😂 🙂 😉 😊 😍 🥰 😎 🤩 🥳 😏 😒 😞 😔 😕 🙁 ☹️ 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤬 😳 🥵 🥶 😱 😨 😰 😥 😓 🤗 🤔 🤭 🤫 😶 😐 😑 😬 🙄 😯 😦 😧 😮 😲 🥱 😴 🤤 😪 😵 🤢 🤮 🤧 😷 🤒 🤕 👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🖐️ 🖖 👋 🤝 🙏 💪 👏 🙌 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💯 🔥 ✨ 🎉 🎊 🎮 🕹️ 🎲 🏆 🥇 ☕ 🍔 🍕 🍟 🍩 🍺 🍿 🎧 🔊 📎 📷 🖼️ ⚡ ⚠️ ✅ ❌ ❓ ❗ 💸 💰 🛒 🖥️ 🖨️ 🔧 🔒 🔑 🚀 ⭐ 🌙 ☀️'.split(' ');

  var CSS = [
    '.rgc-overlay{position:fixed;inset:0;z-index:10060;background:rgba(3,6,14,.78);display:flex;align-items:center;justify-content:center;padding:20px}',
    '.rgc-card{width:min(620px,95vw);max-height:88vh;display:flex;flex-direction:column;background:var(--bg-card,#171b25);border:1px solid var(--border-strong,rgba(255,255,255,.16));border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,.55);color:var(--fg,#eef2f9);font:14px/1.45 "Segoe UI",Arial,sans-serif;overflow:hidden}',
    '.rgc-head{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--border,rgba(255,255,255,.075));background:var(--bg-elev,#12151d)}',
    '.rgc-title{flex:1;font-size:15px;font-weight:700;margin:0;color:var(--fg,#eef2f9)}',
    '.rgc-sub{color:var(--fg-muted,#7d879b);font-size:11px;margin:2px 0 0}',
    '.rgc-x{background:transparent;border:0;color:var(--fg-muted,#7d879b);font-size:18px;cursor:pointer;padding:4px 8px;border-radius:8px}',
    '.rgc-x:hover{background:var(--bg-hover,#232936);color:var(--fg,#eef2f9)}',
    '.rgc-peer{display:flex;align-items:center;gap:8px;padding:10px 16px;border-bottom:1px solid var(--border,rgba(255,255,255,.075));background:var(--bg-elev,#12151d)}',
    '.rgc-peer label{color:var(--fg-muted,#7d879b);font-size:12px}',
    '.rgc-peer select{flex:1;background:var(--bg-input,#1e2331);color:var(--fg,#eef2f9);border:1px solid var(--border-strong,rgba(255,255,255,.16));border-radius:8px;padding:6px 8px;font:inherit}',
    '.rgc-thread{flex:1;min-height:200px;overflow:auto;padding:14px 16px;display:flex;flex-direction:column;gap:8px;background:var(--bg,#0b0d12)}',
    '.rgc-empty{color:var(--fg-muted,#7d879b);font-size:12px;text-align:center;margin:auto}',
    '.rgc-msg{max-width:78%;padding:8px 11px;border-radius:12px;font-size:13px;white-space:pre-wrap;word-break:break-word}',
    '.rgc-mine{align-self:flex-end;background:var(--accent,#22c55e);color:var(--accent-fg,#04140a);border-bottom-right-radius:4px}',
    '.rgc-theirs{align-self:flex-start;background:var(--bg-elev,#12151d);color:var(--fg,#eef2f9);border:1px solid var(--border,rgba(255,255,255,.075));border-bottom-left-radius:4px}',
    '.rgc-meta{display:block;font-size:10px;opacity:.75;margin-top:3px}',
    '.rgc-img{max-width:220px;border-radius:8px;display:block;margin-top:4px}',
    '.rgc-compose{position:relative;display:flex;gap:8px;align-items:center;padding:10px 12px;background:var(--bg-elev,#12151d);border-top:1px solid var(--border,rgba(255,255,255,.075))}',
    '.rgc-icon{background:var(--bg-input,#1e2331);border:1px solid var(--border-strong,rgba(255,255,255,.16));color:var(--fg-dim,#b6c0d2);border-radius:8px;width:34px;height:34px;cursor:pointer;font-size:16px;line-height:1}',
    '.rgc-icon:hover{background:var(--bg-hover,#232936);color:var(--fg,#eef2f9)}',
    '.rgc-emojis{display:none;grid-template-columns:repeat(10,1fr);gap:4px;position:absolute;bottom:58px;left:12px;z-index:20;width:min(340px,90%);max-height:170px;overflow:auto;padding:8px;background:var(--bg-card,#171b25);border:1px solid var(--border-strong,rgba(255,255,255,.16));border-radius:12px;box-shadow:0 14px 30px rgba(0,0,0,.5)}',
    '.rgc-emojis.open{display:grid}',
    '.rgc-emoji{background:transparent;border:0;font-size:17px;cursor:pointer;padding:3px;border-radius:6px}',
    '.rgc-emoji:hover{background:var(--bg-hover,#232936)}',
    '.rgc-input{flex:1;min-height:38px;max-height:110px;resize:none;background:var(--bg-input,#1e2331);color:var(--fg,#eef2f9);border:1px solid var(--border-strong,rgba(255,255,255,.16));border-radius:10px;padding:8px 11px;font:inherit}',
    '.rgc-send{background:var(--accent,#22c55e);color:var(--accent-fg,#04140a);border:0;border-radius:10px;padding:0 16px;height:34px;font-weight:700;cursor:pointer}',
    '.rgc-note{padding:0 12px 6px;color:var(--err,#ef4444);font-size:11px;min-height:14px;background:var(--bg-elev,#12151d)}'
  ].join('');

  var stylesDone = false;
  function ensureStyles() {
    if (stylesDone || document.getElementById('rgc-styles')) { stylesDone = true; return; }
    var style = document.createElement('style');
    style.id = 'rgc-styles';
    style.textContent = CSS;
    document.head.appendChild(style);
    stylesDone = true;
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function apiBase() { return '/api'; }

  /* Token del host: el cliente lo recibe por ?t= y lo guarda en sessionStorage.
     Sin esta cabecera el proxy responde 403 "Token de host inválido". */
  function hostToken() {
    try {
      var fromUrl = new URLSearchParams(window.location.search).get('t');
      if (fromUrl) {
        try { window.sessionStorage.setItem('host_token', fromUrl); } catch (e) { /* privado */ }
        return fromUrl;
      }
      return window.sessionStorage.getItem('host_token') || '';
    } catch (e) { return ''; }
  }

  function authHeaders(extra) {
    var headers = { Accept: 'application/json' };
    var token = hostToken();
    if (token) headers['X-Host-Token'] = token;
    if (extra) {
      for (var key in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, key)) headers[key] = extra[key];
      }
    }
    return headers;
  }

  function token() {
    try { return document.querySelector('meta[name="rg-token"]') && document.querySelector('meta[name="rg-token"]').content || ''; } catch (e) { return ''; }
  }

  function fetchJson(path) {
    return fetch(apiBase() + path, { headers: authHeaders(), cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)); });
  }

  function postJson(path, body) {
    return fetch(apiBase() + path, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body || {}),
    }).then(function (r) {
      return r.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (!r.ok) {
          var detail = data && (data.detail || data.error);
          throw new Error(typeof detail === 'string' ? detail : ('HTTP ' + r.status));
        }
        return data;
      });
    });
  }

  var stationId = null;

  function readStore(key) {
    try { return window.localStorage.getItem(key) || ''; } catch (e) { return ''; }
  }

  function fromStorage() {
    var raw = readStore('cliente_web:station_id') || readStore('rg_station_id');
    var id = Number(raw) || 0;
    return id > 0 ? id : null;
  }

  function fromGlobal() {
    var id = Number(window.__rgStationId) || 0;
    return id > 0 ? id : null;
  }

  function fromConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return null;
    var candidates = [cfg.station, cfg.client_station, cfg.station_info];
    for (var i = 0; i < candidates.length; i += 1) {
      var st = candidates[i];
      if (st && Number(st.id) > 0) return Number(st.id);
    }
    if (Number(cfg.station_id) > 0) return Number(cfg.station_id);
    var raw = cfg.station_json;
    if (typeof raw === 'string') {
      try {
        var parsed = JSON.parse(raw);
        if (parsed && Number(parsed.id) > 0) return Number(parsed.id);
      } catch (e) { /* sin json */ }
    }
    return null;
  }

  function fetchJsonSafe(url) {
    return fetch(url, { cache: 'no-store', headers: authHeaders() })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; });
  }

  function nameFromLocal() {
    return readStore('cliente_web:station_name') || readStore('rg_station_name') || '';
  }

  function findByName(name) {
    var needle = String(name || '').trim().toLowerCase();
    if (!needle) return Promise.resolve(null);
    return fetchJsonSafe('/api/stations/').then(function (list) {
      var rows = Array.isArray(list) ? list : (list && Array.isArray(list.stations) ? list.stations : []);
      for (var i = 0; i < rows.length; i += 1) {
        var row = rows[i];
        if (!row) continue;
        if (String(row.name || '').trim().toLowerCase() === needle && Number(row.id) > 0) {
          return Number(row.id);
        }
      }
      return null;
    });
  }

  function resolveStation() {
    if (stationId) return Promise.resolve(stationId);
    // 1) lo que ya sabemos
    var local = fromGlobal() || fromStorage();
    if (local) { stationId = local; return Promise.resolve(local); }

    // 2) /native/server (el host informa la estación registrada)
    return fetchJsonSafe('/native/server')
      .then(function (server) {
        var id = server && server.station && Number(server.station.id);
        if (id > 0) { stationId = id; return id; }
        var name = (server && server.station && server.station.name) || nameFromLocal();
        // 3) buscar por nombre en el servidor
        return findByName(name).then(function (found) {
          if (found) { stationId = found; return found; }
          // 4) otros endpoints del host
          return fetchJsonSafe('/native/status').then(function (status) {
            var sid = (status && fromConfig(status)) || (status && Number(status.station_id));
            if (sid) { stationId = Number(sid); return stationId; }
            return fetchJsonSafe('/native/config').then(function (cfg) {
              var cid = cfg && fromConfig(cfg);
              if (cid) { stationId = Number(cid); return stationId; }
              var cfgName = cfg && (cfg.station_name || cfg.client_station_name);
              return findByName(cfgName || name || nameFromLocal());
            });
          });
        });
      })
      .then(function (id) {
        if (id) {
          stationId = Number(id);
          try { window.localStorage.setItem('rg_station_id', String(stationId)); } catch (e) { /* privado */ }
        }
        return stationId;
      })
      .catch(function () { return stationId; });
  }

  function renderTime(value) {
    var date = value ? new Date(value) : new Date();
    if (isNaN(date.getTime())) return '';
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  var active = null;
  var timer = 0;

  function close() {
    if (timer) clearInterval(timer);
    timer = 0;
    if (active && active.parentNode) active.parentNode.removeChild(active);
    active = null;
  }

  function isOpen() { return Boolean(active && active.parentNode); }

  function openChat() {
    ensureStyles();
    if (isOpen()) { close(); }
    resolveStation();

    var overlay = el('div', 'rgc-overlay');
    overlay.innerHTML = [
      '<div class="rgc-card" role="dialog" aria-modal="true" aria-label="Chat con soporte">',
      '  <div class="rgc-head"><div style="flex:1"><h3 class="rgc-title">Chat con soporte</h3>',
      '  <p class="rgc-sub">El mostrador responde desde el panel de administración.</p></div>',
      '  <button class="rgc-x" type="button" aria-label="Cerrar">✕</button></div>',
      '  <div class="rgc-peer"><label for="rgc-peer">Hablar con</label>',
      '  <select id="rgc-peer"><option value="staff">Mostrador (soporte)</option></select></div>',
      '  <div class="rgc-thread" id="rgc-thread"><p class="rgc-empty">Cargando mensajes…</p></div>',
      '  <div class="rgc-note" id="rgc-note"></div>',
      '  <div class="rgc-compose">',
      '    <div class="rgc-emojis" id="rgc-emojis"></div>',
      '    <textarea class="rgc-input" id="rgc-input" placeholder="Escribí un mensaje al mostrador…"></textarea>',
      '    <button class="rgc-icon" type="button" id="rgc-attach" title="Adjuntar imagen">📎</button>',
      '    <input type="file" id="rgc-file" accept="image/*" style="display:none">',
      '    <button class="rgc-icon" type="button" id="rgc-emoji" title="Emojis">😀</button>',
      '    <button class="rgc-send" type="button" id="rgc-send">Enviar</button>',
      '  </div>',
      '</div>'
    ].join('');
    document.body.appendChild(overlay);
    active = overlay;

    var thread = overlay.querySelector('#rgc-thread');
    var note = overlay.querySelector('#rgc-note');
    var input = overlay.querySelector('#rgc-input');
    var peerSelect = overlay.querySelector('#rgc-peer');
    var emojiBox = overlay.querySelector('#rgc-emojis');
    var fileInput = overlay.querySelector('#rgc-file');
    var lastId = 0;

    function dismiss() { close(); }
    overlay.querySelector('.rgc-x').addEventListener('click', dismiss);
    overlay.addEventListener('click', function (ev) { if (ev.target === overlay) dismiss(); });
    document.addEventListener('keydown', function onEsc(ev) {
      if (ev.key === 'Escape') { document.removeEventListener('keydown', onEsc); dismiss(); }
    });

    for (var i = 0; i < EMOJIS.length; i += 1) {
      (function (emoji) {
        var btn = el('button', 'rgc-emoji', emoji);
        btn.type = 'button';
        btn.addEventListener('click', function () { input.value += emoji; input.focus(); });
        emojiBox.appendChild(btn);
      })(EMOJIS[i]);
    }
    overlay.querySelector('#rgc-emoji').addEventListener('click', function () { emojiBox.classList.toggle('open'); });
    overlay.querySelector('#rgc-attach').addEventListener('click', function () { fileInput.click(); });

    peerSelect.addEventListener('change', function () {
      lastId = 0;
      thread.innerHTML = '<p class="rgc-empty">Cargando mensajes…</p>';
      void load();
    });

    function renderMessage(row) {
      var mine = String(row.author || '').toLowerCase() === 'client';
      var item = el('div', 'rgc-msg ' + (mine ? 'rgc-mine' : 'rgc-theirs'));
      item.appendChild(el('div', null, String(row.body || '')));
      if (row.attachment) {
        var img = document.createElement('img');
        img.className = 'rgc-img';
        img.src = String(row.attachment);
        img.alt = 'Adjunto';
        item.appendChild(img);
      }
      var meta = el('span', 'rgc-meta', (mine ? 'Yo' : (row.author_name || 'Mostrador')) + ' · ' + renderTime(row.created_at));
      item.appendChild(meta);
      return item;
    }

    function load() {
      if (!stationId) {
        thread.innerHTML = '<p class="rgc-empty">Esta PC no está registrada: no se puede usar el chat.</p>';
        return Promise.resolve();
      }
      var query = '?station_id=' + encodeURIComponent(stationId);
      if (lastId > 0) query += '&since_id=' + encodeURIComponent(lastId);
      if (peerSelect.value && peerSelect.value !== 'staff') query += '&peer=' + encodeURIComponent(peerSelect.value);
      return fetchJson('/support/messages' + query)
        .then(function (resp) {
          var list = Array.isArray(resp) ? resp : (resp && Array.isArray(resp.messages) ? resp.messages : []);
          if (lastId === 0) thread.innerHTML = '';
          if (!list.length && lastId === 0) {
            thread.innerHTML = '<p class="rgc-empty">Aún no hay mensajes. Escribí abajo y el mostrador te responderá.</p>';
          }
          for (var i = 0; i < list.length; i += 1) {
            if (list[i].id && list[i].id > lastId) lastId = list[i].id;
            thread.appendChild(renderMessage(list[i]));
          }
          thread.scrollTop = thread.scrollHeight;
        })
        .catch(function () {
          if (lastId === 0) thread.innerHTML = '<p class="rgc-empty">Sin conexión: no se pudieron cargar los mensajes.</p>';
        });
    }

    function send() {
      var body = (input.value || '').trim();
      if (!body) { note.textContent = 'Escribí un mensaje antes de enviar.'; return; }
      if (!stationId) { note.textContent = 'Esta PC no está registrada.'; return; }
      note.textContent = '';
      postJson('/support/messages', {
        station_id: stationId,
        body: body,
        peer: peerSelect.value === 'staff' ? null : peerSelect.value
      }).then(function () {
        input.value = '';
        return load();
      }).catch(function (err) {
        note.textContent = err.message || 'No se pudo enviar el mensaje.';
      });
    }

    overlay.querySelector('#rgc-send').addEventListener('click', send);
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); send(); }
    });

    fileInput.addEventListener('change', function () {
      var chosen = fileInput.files && fileInput.files[0];
      if (!chosen) return;
      note.textContent = 'Subiendo adjunto…';
      fetch('/native/chat/upload', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': chosen.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(chosen.name || 'chat.png') }),
        body: chosen
      }).then(function (r) { return r.json().catch(function () { return {}; }); })
        .then(function (data) {
          if (!data || !data.ok || !data.url) throw new Error((data && data.error) || 'No se pudo subir el archivo');
          return postJson('/support/messages', {
            station_id: stationId,
            body: (input.value || '').trim() || 'Adjunto',
            peer: peerSelect.value === 'staff' ? null : peerSelect.value,
            attachment: data.url
          });
        })
        .then(function () { input.value = ''; note.textContent = ''; return load(); })
        .catch(function (err) { note.textContent = err.message || 'No se pudo subir el adjunto.'; })
        .then(function () { fileInput.value = ''; });
    });

    resolveStation().then(function (id) {
      if (!id) {
        thread.innerHTML = '<p class="rgc-empty">Esta PC no está registrada: no se puede usar el chat.</p>';
        return;
      }
      load();
    });

    timer = setInterval(function () { if (isOpen()) load(); }, 5000);
  }

  /* Exposición global para el panel */
  window.RGSupportChat = { open: openChat, close: close, isOpen: isOpen };

  /* Captura del clic: garantiza que el botón abra el chat pase lo que pase. */
  document.addEventListener('click', function (ev) {
    var target = ev.target;
    if (!target || !target.closest) return;
    var btn = target.closest('#pn-act-chat, #pn-mini-chat, [data-open-chat]');
    if (!btn) return;
    ev.preventDefault();
    ev.stopPropagation();
    try { openChat(); } catch (err) {
      console.error('[chat] no se pudo abrir', err);
    }
  }, true);
})();
