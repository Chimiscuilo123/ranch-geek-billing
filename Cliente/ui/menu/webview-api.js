/* ============================================================================
   webview-api.js — integración Ranch-Geek: puente `window.api` del menú embebido.
   ----------------------------------------------------------------------------
   Reemplaza al webview-api.js original del menú (que hablaba con el host
   WebView2 por chrome.webview.postMessage). Este shim implementa la MISMA
   superficie que usa app.js/i18n.js, pero contra el host local de nuestro
   cliente vía fetch same-origin:

     GET  /native/menu/state                 → getConfig()
     POST /native/menu/launch-game  {game}   → launchGame(game)
     POST /native/menu/launch-app   {app}    → launchQuickApp(app)
     POST /native/menu/save-games   {games}  → saveGames(games)
     POST /native/menu/save-position {x,y}   → saveFloatingPosition(x,y)
     GET  /native/menu/system-info           → systemInfo()
     POST /native/menu/close                 → close()
     POST /native/menu/minimize              → minimize()
     GET  /native/menu/events?since=<seq>    → onGameStarted/onGameExited/onAutosave
     /native/menu/player/*                   → playerStatus, playerLogin, …

   Token: se toma de `?t=` (o sessionStorage) y viaja en header X-Host-Token.

   DEGRADACIÓN (host sin el puente todavía): todos los métodos devuelven objetos
   vacíos VÁLIDOS para que el menú se dibuje sin romperse; se avisa una vez con
   un toast "Menú sin conexión" y se intentan respaldos que el host ya tiene
   (/api/config, /native/games/launch, /native/games/running, /native/window,
   /native/hardware). Nunca se lanza una excepción no capturada.
   ========================================================================== */

(function () {
  'use strict';

  var TIMEOUT_MS = 8060;
  var EVENTS_POLL_MS = 2000;

  /* ── token del host ───────────────────────────────────────────────────── */

  var TOKEN = (function () {
    try {
      var url = new URL(window.location.href);
      var fromUrl = url.searchParams.get('t') || '';
      if (fromUrl) {
        try { sessionStorage.setItem('host_token', fromUrl); } catch (e) { /* modo privado */ }
        return fromUrl;
      }
      return sessionStorage.getItem('host_token') || '';
    } catch (e) {
      return '';
    }
  })();

  if (TOKEN) {
    try { sessionStorage.setItem('host_token', TOKEN); } catch (e) { /* nada */ }
  }

  /* Base de los medios: el parche de app.js la usa en m(); el host sirve
     /menu-media/ desde ui/menu/media. Como el menú vive en /menu/index.html,
     la base absoluta '/' evita que "menu-media/…" se resuelva a /menu/menu-media/… */
  window.__RG_MEDIA_BASE = window.__RG_MEDIA_BASE || '/';
  window.__RG_MENU_HOME = window.__RG_MENU_HOME || '/';

  /* ── estado de degradación ────────────────────────────────────────────── */

  var bridgeMode = 'unknown'; // 'unknown' | 'ok' | 'missing'
  var offlineToastShown = false;

  function showToast(message, isError) {
    try {
      var t = document.getElementById('toast');
      if (!t) return;
      t.textContent = String(message || '');
      t.classList.toggle('error', !!isError);
      t.classList.add('show');
      clearTimeout(showToast._timer);
      showToast._timer = setTimeout(function () { t.classList.remove('show'); }, 3600);
    } catch (e) { /* sin DOM: ignorar */ }
  }

  function markOffline(err) {
    if (bridgeMode !== 'missing') bridgeMode = 'missing';
    if (!offlineToastShown) {
      offlineToastShown = true;
      showToast('Menú sin conexión: el puente del host no está disponible.', true);
    }
    if (window.console && console.warn) {
      console.warn('[menu] puente /native/menu no disponible:', err && (err.status || err.message));
    }
  }

  function isMissing(err) {
    var s = err && err.status;
    return s === 404 || s === 405 || s === 501;
  }

  function isOffline(err) {
    var s = err && err.status;
    return !s || s === 0 || s === 502 || s === 503;
  }

  /* ── fetch al host local ──────────────────────────────────────────────── */

  function request(path, options) {
    var opts = options || {};
    var method = opts.method || 'GET';
    var body = opts.body;
    var query = opts.query;
    var timeout = opts.timeout || TIMEOUT_MS;

    var url = path;
    if (query) {
      var qs = new URLSearchParams();
      Object.keys(query).forEach(function (key) {
        var value = query[key];
        if (value !== undefined && value !== null && value !== '') qs.set(key, String(value));
      });
      var qsText = qs.toString();
      if (qsText) url += (url.indexOf('?') >= 0 ? '&' : '?') + qsText;
    }

    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, timeout) : null;

    var init = {
      method: method,
      headers: { 'Accept': 'application/json', 'X-Host-Token': TOKEN },
      cache: 'no-store'
    };
    if (controller) init.signal = controller.signal;
    if (body !== undefined && body !== null && method !== 'GET') {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    return fetch(url, init).then(function (resp) {
      if (!resp.ok) {
        var err = new Error('HTTP ' + resp.status);
        err.status = resp.status;
        return resp.text().then(function (text) {
          try {
            var data = JSON.parse(text);
            if (data && (data.detail || data.error)) err.detail = data.detail || data.error;
          } catch (e) { /* respuesta no JSON */ }
          throw err;
        });
      }
      return resp.text().then(function (text) {
        var data = null;
        if (text) {
          try { data = JSON.parse(text); } catch (e) { data = null; }
        }
        return data;
      });
    }).catch(function (err) {
      if (err && typeof err.status === 'number') throw err;
      var offline = new Error('Sin conexión con el host local');
      offline.status = 0;
      throw offline;
    }).finally(function () {
      if (timer) clearTimeout(timer);
    });
  }

  function post(path, body, timeout) {
    return request(path, { method: 'POST', body: body || {}, timeout: timeout });
  }

  /* ── utilidades de forma ──────────────────────────────────────────────── */

  function safeJson(raw, fallback) {
    if (raw === undefined || raw === null || raw === '') return fallback;
    if (typeof raw === 'object') return raw;
    try { return JSON.parse(String(raw)); } catch (e) { return fallback; }
  }

  function asArray(value) {
    return Array.isArray(value) ? value : [];
  }

  function unwrapPlayer(data) {
    if (!data || typeof data !== 'object') return null;
    if (data.player && typeof data.player === 'object') return data.player;
    if (data.status && typeof data.status === 'object') return data.status;
    if (data.data && typeof data.data === 'object' && !Array.isArray(data.data)) return data.data;
    return data;
  }

  function normalizePlayer(raw) {
    var p = raw && typeof raw === 'object' ? raw : {};
    var explicitFalse = p.signedIn === false || p.signed_in === false;
    var signedIn = explicitFalse ? false : Boolean(
      p.signedIn === true || p.signed_in === true || p.username || p.name || p.full_name || p.client_id
    );
    var hours = Number(p.hours || 0) || 0;
    var playToday = p.playToday !== undefined ? Number(p.playToday) || 0
      : (p.play_today !== undefined ? Number(p.play_today) || 0 : hours * 3600);
    return {
      signedIn: signedIn,
      username: p.username || p.name || p.full_name || '',
      name: p.name || p.username || p.full_name || '',
      balance: Number(p.balance || 0) || 0,
      points: Number(p.points || 0) || 0,
      remaining_seconds: Number(p.remaining_seconds !== undefined ? p.remaining_seconds : (p.remainingSeconds || 0)) || 0,
      rate: Number(p.rate || 0) || 0,
      hours: hours,
      playToday: playToday,
      trackedGames: asArray(p.trackedGames || p.tracked_games).map(String)
    };
  }

  var DEFAULT_SHOP = {
    shopName: 'Ranch-Geek',
    branchName: '',
    tagline: 'ZONA GAMER',
    logoUrl: '',
    language: 'es',
    themePreset: 'midnight',
    theme: {},
    layout: {},
    landingBackground: '',
    landingVideo: '',
    landingWallpapers: [],
    libraryBackground: '',
    libraryVideo: '',
    libraryWallpapers: [],
    library: { categories: [], showAllTab: true, defaultTab: 'all' },
    enableWallpaperShuffle: false,
    wallpaperInterval: 12,
    rates: {},
    ratesStyle: {},
    rules: [],
    rulesStyle: {},
    announcements: [],
    tickerSpeed: 40,
    tickerStyle: {},
    splash: { enabled: false },
    playerSaves: { enabled: false },
    customPresets: [],
    integrations: {},
    games_root: ''
  };

  function cloneDefaults() {
    try { return JSON.parse(JSON.stringify(DEFAULT_SHOP)); } catch (e) { return {}; }
  }

  function normalizeGames(rawList) {
    var out = [];
    asArray(rawList).forEach(function (raw) {
      if (!raw || typeof raw !== 'object') return;
      var id = raw.id !== undefined && raw.id !== null ? raw.id : raw.game_id;
      if (id === undefined || id === null || id === '') return;
      var game = {};
      for (var key in raw) {
        if (Object.prototype.hasOwnProperty.call(raw, key)) game[key] = raw[key];
      }
      game.id = String(id);
      game.title = String(raw.title || raw.name || game.id);
      game.categories = asArray(raw.categories).map(String);
      out.push(game);
    });
    return out;
  }

  /** Construye el objeto EXACTO que espera su app.js: {shop, games, quickApps, …}. */
  function buildConfig(state) {
    var src = state && typeof state === 'object' ? state : {};
    var shop = cloneDefaults();
    var configObj = src.config && typeof src.config === 'object'
      ? src.config
      : safeJson(src.config, {});
    var shopObj = src.shop && typeof src.shop === 'object' ? src.shop : {};

    Object.keys(configObj || {}).forEach(function (key) { shop[key] = configObj[key]; });
    Object.keys(shopObj).forEach(function (key) { shop[key] = shopObj[key]; });

    shop.theme = shop.theme && typeof shop.theme === 'object' ? shop.theme : {};
    shop.layout = shop.layout && typeof shop.layout === 'object' ? shop.layout : {};
    shop.rates = shop.rates && typeof shop.rates === 'object' ? shop.rates : {};
    shop.ratesStyle = shop.ratesStyle && typeof shop.ratesStyle === 'object' ? shop.ratesStyle : {};
    shop.rulesStyle = shop.rulesStyle && typeof shop.rulesStyle === 'object' ? shop.rulesStyle : {};
    shop.tickerStyle = shop.tickerStyle && typeof shop.tickerStyle === 'object' ? shop.tickerStyle : {};
    shop.library = shop.library && typeof shop.library === 'object' ? shop.library : { categories: [], showAllTab: true };
    shop.splash = shop.splash && typeof shop.splash === 'object' ? shop.splash : { enabled: false };
    shop.playerSaves = shop.playerSaves && typeof shop.playerSaves === 'object' ? shop.playerSaves : { enabled: false };
    shop.rules = asArray(shop.rules);
    shop.announcements = asArray(shop.announcements);
    shop.landingWallpapers = asArray(shop.landingWallpapers);
    shop.libraryWallpapers = asArray(shop.libraryWallpapers);
    shop.customPresets = asArray(shop.customPresets);
    var quickApps = asArray(src.quickApps).length
      ? asArray(src.quickApps)
      : asArray(shop.quickApps);
    var access = src.access && typeof src.access === 'object' ? src.access : {};
    shop.access = access;

    return {
      shop: shop,
      access: access,
      games: normalizeGames(src.games),
      quickApps: quickApps,
      playerSaves: src.playerSaves && typeof src.playerSaves === 'object' ? src.playerSaves : {},
      customPresets: shop.customPresets,
      player: normalizePlayer(src.player),
      system: src.system && typeof src.system === 'object' ? src.system : {}
    };
  }

  function emptyConfig() {
    var shop = cloneDefaults();
    return {
      shop: shop,
      games: [],
      quickApps: [],
      playerSaves: {},
      customPresets: [],
      player: normalizePlayer(null),
      system: {}
    };
  }

  /* ── eventos ──────────────────────────────────────────────────────────── */

  var listeners = { started: [], exited: [], autosave: [] };

  function fire(kind, payload) {
    asArray(listeners[kind]).forEach(function (cb) {
      try { cb(payload); } catch (e) {
        if (window.console && console.warn) console.warn('[menu] callback de evento falló', e);
      }
    });
  }

  var eventSeq = 0;
  var lastRunning = {};      // fallback: id → info
  var pollTimer = null;
  var polling = false;

  function pollBridgeEvents() {
    if (polling) return;
    polling = true;
    request('/native/menu/events', { query: { since: eventSeq } })
      .then(function (data) {
        polling = false;
        if (!data || typeof data !== 'object') return;
        bridgeMode = 'ok';
        if (data.seq !== undefined && Number.isFinite(Number(data.seq))) eventSeq = Number(data.seq);
        asArray(data.events).forEach(function (event) {
          if (!event || typeof event !== 'object') return;
          if (Number.isFinite(Number(event.seq))) eventSeq = Math.max(eventSeq, Number(event.seq));
          var type = String(event.type || event.event || '');
          var payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
          if (type === 'game-started') fire('started', payload);
          else if (type === 'game-exited') fire('exited', payload);
          else if (type === 'autosave') fire('autosave', payload.game ? payload : { game: payload });
        });
      })
      .catch(function (err) {
        polling = false;
        if (isMissing(err)) markOffline(err);
      });
  }

  /** Sin puente: deriva eventos de /native/games/running (el host sí lo tiene). */
  function pollFallbackEvents() {
    if (polling) return;
    polling = true;
    request('/native/games/running')
      .then(function (data) {
        polling = false;
        var arr = asArray(data && data.running);
        var now = {};
        arr.forEach(function (item) {
          if (!item || item.id === undefined || item.id === null) return;
          now[String(item.id)] = item;
        });
        Object.keys(now).forEach(function (id) {
          if (!lastRunning[id]) {
            fire('started', {
              id: id,
              title: now[id].title || id,
              pid: now[id].pid,
              started_at: now[id].started_at
            });
          }
        });
        Object.keys(lastRunning).forEach(function (id) {
          if (!now[id]) {
            fire('exited', {
              id: id,
              title: lastRunning[id].title || id,
              seconds: Math.round(Number(lastRunning[id].elapsed_s) || 0)
            });
          }
        });
        lastRunning = now;
      })
      .catch(function () {
        polling = false;
      });
  }

  function startEventPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(function () {
      if (bridgeMode === 'missing') pollFallbackEvents();
      else pollBridgeEvents();
    }, EVENTS_POLL_MS);
  }

  /* ── getConfig / sistema ──────────────────────────────────────────────── */

  function fetchBackendConfig() {
    return request('/api/config/').then(function (cfg) {
      var map = cfg && typeof cfg === 'object' ? cfg : {};
      var menuCfg = safeJson(map.client_menu_json, {});
      var games = safeJson(map.client_games_json, []);
      var runtime = safeJson(map.client_runtime_options_json, {});
      var registration = runtime && typeof runtime.registration === 'object' ? runtime.registration : {};
      return buildConfig({
        shop: menuCfg && typeof menuCfg === 'object' ? menuCfg : {},
        config: menuCfg && typeof menuCfg === 'object' ? menuCfg : {},
        games: asArray(games),
        quickApps: asArray(menuCfg && menuCfg.quickApps),
        access: { allow_registration: registration.allow_registration === true }
      });
    });
  }

  function getConfig() {
    return request('/native/menu/state').then(function (state) {
      bridgeMode = 'ok';
      return buildConfig(state);
    }).catch(function (err) {
      if (isMissing(err)) {
        markOffline(err);
        // Respaldo: el catálogo real de la config del servidor vía proxy del host.
        return fetchBackendConfig().catch(function () { return emptyConfig(); });
      }
      if (isOffline(err)) {
        markOffline(err);
        return fetchBackendConfig().catch(function () { return emptyConfig(); });
      }
      if (window.console && console.warn) console.warn('[menu] getConfig falló', err);
      return fetchBackendConfig().catch(function () { return emptyConfig(); });
    });
  }

  function fetchHardware() {
    return request('/native/hardware').catch(function () { return null; });
  }

  function systemInfo() {
    var baseInfo = request('/native/menu/system-info').catch(function (err) {
      if (isMissing(err) || isOffline(err)) markOffline(err);
      return null;
    });
    var hardware = fetchHardware();
    return Promise.all([baseInfo, hardware]).then(function (results) {
      var info = results[0] && typeof results[0] === 'object' ? results[0] : {};
      var hw = results[1] && typeof results[1] === 'object' ? results[1] : {};
      var session = info.session && typeof info.session === 'object' ? info.session : {};
      return {
        computer: info.station || info.hostname || session.station_name || '',
        hostname: info.hostname || '',
        ip: info.ip_local || info.ip || '',
        uptime_s: Number(info.uptime_s || 0) || 0,
        cpuName: hw.cpu_name || hw.cpuName || '',
        gpuName: hw.gpu_name || hw.gpuName || '',
        cpuCores: hw.cpu_cores || hw.cpuCores || '',
        cpuThreads: hw.cpu_threads || hw.cpuThreads || '',
        ramPercent: Number(hw.ram_percent || hw.ramPercent || 0) || 0,
        ramUsedMb: Number(hw.ram_used_mb || hw.ramUsedMb || 0) || 0,
        ramTotalMb: Number(hw.ram_total_mb || hw.ramTotalMb || 0) || 0,
        raw: { menu: info, hardware: hw }
      };
    });
  }

  /* ── lanzar juegos / apps ─────────────────────────────────────────────── */

  function friendlyLaunchError(err, game) {
    var detail = (err && (err.detail || err.message)) || '';
    if (/no se encontr[oó] el ejecutable/i.test(detail)) return detail;
    if (game && (game.isWebUrl || game.webUrl)) return 'Este juego requiere un navegador.';
    return detail || 'No se pudo iniciar el juego.';
  }

  function fallbackLaunchGame(game) {
    return post('/native/games/launch', { id: game.id }).then(function (data) {
      if (data && data.ok === false) {
        return { ok: false, error: data.error || 'No se pudo iniciar el juego.' };
      }
      return { ok: true, fallback: true, data: data };
    });
  }

  function launchGame(game) {
    if (!game || game.id === undefined || game.id === null || game.id === '') {
      return Promise.resolve({ ok: false, error: 'Juego inválido.' });
    }
    return post('/native/menu/launch-game', { game: game }).then(function (data) {
      if (data && data.ok === false) return { ok: false, error: data.error || 'No se pudo iniciar el juego.' };
      bridgeMode = 'ok';
      return { ok: true, data: data };
    }).catch(function (err) {
      if (isMissing(err) || isOffline(err)) {
        markOffline(err);
        bridgeMode = 'missing';
        return fallbackLaunchGame(game).catch(function (err2) {
          return { ok: false, error: friendlyLaunchError(err2, game) };
        });
      }
      return { ok: false, error: friendlyLaunchError(err, game) };
    });
  }

  function launchQuickApp(app) {
    var target = app && (app.target || app.id || app.key || app.exePath || app.command);
    if (!target) return Promise.resolve({ ok: false, error: 'Acceso rápido inválido.' });
    return post('/native/menu/launch-app', { app: app }).then(function (data) {
      if (data && data.ok === false) return { ok: false, error: data.error || 'No se pudo abrir la aplicación.' };
      return { ok: true };
    }).catch(function (err) {
      if (isMissing(err) || isOffline(err)) {
        markOffline(err);
        var fallback = app.id ? post('/native/games/launch', { id: app.id }) : post('/native/launch', { target: target });
        return fallback.then(function (data) {
          if (data && data.ok === false) return { ok: false, error: data.error || 'No se pudo abrir la aplicación.' };
          return { ok: true, fallback: true };
        }).catch(function (err2) {
          return { ok: false, error: friendlyLaunchError(err2, null) };
        });
      }
      return { ok: false, error: friendlyLaunchError(err, null) };
    });
  }

  /* ── ventana / guardado ───────────────────────────────────────────────── */

  function goBackToPanel() {
    // Modo embebido (iframe del panel): no se navega, se avisa al panel para
    // que saque el iframe. Así no aparece el diálogo "¿Abandonar sitio?".
    if (window.parent && window.parent !== window) {
      try {
        window.parent.postMessage({ __rgclose: true }, window.location.origin);
        return;
      } catch (e) { /* sigue abajo */ }
    }
    var suffix = TOKEN ? ('?t=' + encodeURIComponent(TOKEN)) : '';
    try {
      window.location.href = window.__RG_MENU_HOME + suffix;
    } catch (e) { /* nada */ }
  }

  /* ── Modo embebido: el jugador NO administra su cuenta desde el menú ──
     Su cuenta la toma de la sesión de la PC (cuenta base). Se ocultan los
     botones de iniciar/cerrar sesión y se anula el logout. */
  var EMBEBIDO = window.parent && window.parent !== window;
  if (EMBEBIDO) {
    var estilo = document.createElement('style');
    estilo.setAttribute('data-rg-embed', '1');
    // Solo se ocultan los botones de administrar la cuenta (Clave/Salir).
    // El login SÍ queda visible: una sesión sin cliente registrado debe
    // poder entrar con su cuenta desde el menú.
    estilo.textContent = [
      '#playerChip .player-btn:not(:first-child) { display: none !important; }'
    ].join('\n');
    (document.head || document.documentElement).appendChild(estilo);
  }

  function closeMenu() {
    var done = post('/native/menu/close', {}).catch(function () { return null; });
    return done.then(function () { goBackToPanel(); return { ok: true }; });
  }

  function minimize(target) {
    var payload = target ? { target: String(target) } : {};
    return post('/native/menu/minimize', payload).catch(function (err) {
      if (isMissing(err) || isOffline(err)) {
        return post('/native/window', { action: 'minimize' }).catch(function () { return null; });
      }
      return null;
    }).then(function () { return { ok: true }; });
  }

  /** Abre el dashboard del cliente en el modo elegido y cierra el menú. */
  function dashboard(mode) {
    var wanted = ['normal', 'compact', 'mini'].indexOf(String(mode)) >= 0 ? String(mode) : 'normal';
    return post('/native/menu/dashboard', { mode: wanted }).catch(function () {
      return post('/native/window/mode', { mode: wanted }).catch(function () { return null; });
    }).then(function () {
      goBackToPanel();
      return { ok: true, mode: wanted };
    });
  }

  function saveGames(games) {
    var list = normalizeGames(games);
    return post('/native/menu/save-games', { games: list }).then(function (data) {
      if (data && data.ok === false) return { ok: false, error: data.error || 'No se pudo guardar.' };
      return { ok: true, persisted: data ? data.persisted !== false : true };
    }).catch(function (err) {
      if (isMissing(err) || isOffline(err)) {
        markOffline(err);
        // Respaldo: persistir el catálogo en config del servidor vía proxy del host.
        return post('/config/bulk', { items: { client_games_json: JSON.stringify(list) } })
          .then(function () { return { ok: true, persisted: true }; })
          .catch(function () { return { ok: true, persisted: false }; });
      }
      return { ok: false, error: err.detail || 'No se pudo guardar.' };
    });
  }

  function saveFloatingPosition(xPct, yPct) {
    var x = Number(xPct) || 0;
    var y = Number(yPct) || 0;
    try { localStorage.setItem('rg:floating-position', JSON.stringify({ x: x, y: y })); } catch (e) { /* nada */ }
    return post('/native/menu/save-position', { x: x, y: y }).then(function () {
      return { ok: true };
    }).catch(function () {
      return { ok: true, local: true };
    });
  }

  /* ── jugador (mapeado a nuestro cliente) ──────────────────────────────── */

  function playerStatus() {
    return request('/native/menu/player/status').then(function (data) {
      return normalizePlayer(unwrapPlayer(data));
    }).catch(function (err) {
      if (isMissing(err) || isOffline(err)) {
        markOffline(err);
        return normalizePlayer(null);
      }
      return normalizePlayer(null);
    });
  }

  function playerLogin(user, pass) {
    return post('/native/menu/player/login', { user: user, pass: pass }).then(function (data) {
      var ok = !(data && data.ok === false);
      if (!ok) return { ok: false, error: (data && data.error) || 'PIN incorrecto.' };
      return { ok: true, status: normalizePlayer(unwrapPlayer(data)) };
    }).catch(function (err) {
      if (isMissing(err) || isOffline(err)) {
        markOffline(err);
        return { ok: false, error: 'Menú sin conexión. Iniciá sesión desde la recepción.' };
      }
      return { ok: false, error: err.detail || 'No se pudo iniciar sesión.' };
    });
  }

  function playerSignup(user, pass) {
    return post('/native/menu/player/signup', { user: user, pass: pass }).then(function (data) {
      if (data && data.ok === false) return { ok: false, error: data.error || 'El registro se hace en recepción.' };
      return { ok: true, status: normalizePlayer(unwrapPlayer(data)) };
    }).catch(function (err) {
      if (isMissing(err) || isOffline(err)) markOffline(err);
      return { ok: false, error: (err && err.detail) || 'El registro se hace en recepción.' };
    });
  }

  function playerLogout() {
    if (EMBEBIDO || (window.parent && window.parent !== window)) {
      return Promise.resolve({
        ok: false,
        error: 'La sesión la cierra el operador desde el mostrador.',
      });
    }
    return post('/native/menu/player/logout', {}).catch(function () { return null; })
      .then(function () { return { ok: true }; });
  }

  function playerChangePassword(user, oldPass, newPass) {
    return post('/native/menu/player/change-password', { user: user, old: oldPass, pass: newPass })
      .then(function (data) {
        if (data && data.ok === false) return { ok: false, error: data.error || 'No se pudo cambiar.' };
        return { ok: true };
      }).catch(function (err) {
        if (isMissing(err) || isOffline(err)) markOffline(err);
        return { ok: false, error: (err && err.detail) || 'Cambiá el PIN en recepción.' };
      });
  }

  function playerPrepare(game) {
    return post('/native/menu/player/prepare', { game: game }).catch(function () { return null; });
  }

  function playerSave(game, slot) {
    return post('/native/menu/player/save', { game: game, slot: slot }).catch(function () { return null; });
  }

  function playerRestore(game, slot) {
    return post('/native/menu/player/restore', { game: game, slot: slot }).catch(function () { return null; });
  }

  function playerClearGame(id) {
    return post('/native/menu/player/clear-game', { id: id }).catch(function () { return null; });
  }

  function playerMyGames() {
    return request('/native/menu/player/my-games').then(function (data) {
      if (Array.isArray(data)) return data;
      if (data && Array.isArray(data.games)) return data.games;
      if (data && Array.isArray(data.saves)) return data.saves;
      return [];
    }).catch(function () { return []; });
  }

  function playerTrack(id, tracked) {
    return post('/native/menu/player/track', { id: id, tracked: !!tracked }).catch(function () { return null; });
  }

  /* ── i18n (catálogo local copiado del menú original) ──────────────────── */

  function getLanguage(lang) {
    var code = String(lang || 'es').trim().toLowerCase();
    if (!/^(es|en|ru)$/.test(code)) code = 'es';
    return fetch('i18n/' + code + '.json', { cache: 'no-store' })
      .then(function (resp) {
        if (!resp.ok) return null;
        return resp.json();
      })
      .then(function (data) {
        if (!data || typeof data !== 'object' || !data.entries) return null;
        return {
          language: data.language || code,
          name: data.name || code,
          entries: data.entries
        };
      })
      .catch(function () { return null; });
  }

  /* ── superficie window.api (la misma que usaba su app.js) ─────────────── */

  function registerCallback(kind) {
    return function (cb) {
      if (typeof cb !== 'function') return function () {};
      listeners[kind].push(cb);
      startEventPolling();
      return function () {
        var index = listeners[kind].indexOf(cb);
        if (index >= 0) listeners[kind].splice(index, 1);
      };
    };
  }

  var api = {
    // configuración / ventana
    getConfig: getConfig,
    launchGame: launchGame,
    launchQuickApp: launchQuickApp,
    saveGames: saveGames,
    saveFloatingPosition: saveFloatingPosition,
    systemInfo: systemInfo,
    minimize: minimize,
    dashboard: dashboard,
    close: closeMenu,

    // eventos
    onGameStarted: registerCallback('started'),
    onGameExited: registerCallback('exited'),
    onAutosave: registerCallback('autosave'),

    // jugador
    playerStatus: playerStatus,
    playerLogin: playerLogin,
    playerSignup: playerSignup,
    playerLogout: playerLogout,
    playerChangePassword: playerChangePassword,
    playerPrepare: playerPrepare,
    playerSave: playerSave,
    playerRestore: playerRestore,
    playerClearGame: playerClearGame,
    playerMyGames: playerMyGames,
    playerTrack: playerTrack,

    // extras que usa i18n.js del menú
    getLanguage: getLanguage,

    // compatibilidad con el puente original
    mode: function () { return Promise.resolve('client'); }
  };

  try {
    Object.defineProperty(window, 'api', { value: api, configurable: true, writable: false });
  } catch (e) {
    window.api = api;
  }
})();
