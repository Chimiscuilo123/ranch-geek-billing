/* Puente window.api para el panel original del menú embebido en el admin web.
 *
 * El panel se sirve en un iframe (/menu-admin/index.html) y no tiene el token
 * del host, por lo que habla con la pantalla padre (juegos.js) por postMessage.
 * La pantalla padre usa ctx.api (con token) y persiste:
 *   client_menu_json  ← config del menú (incluye quick_apps)
 *   client_games_json ← catálogo de juegos (lista)
 *
 * Los métodos de archivos/sistema del panel original se stubean con no-op para
 * que el panel funcione igual en el admin web; el resto del look es el original.
 */
(function () {
  if (window.api && window.api.__webview) return;

  var seq = 0;
  var pending = new Map();
  var listeners = Object.create(null);
  var state = { shop: null, games: [], quickApps: [] };

  function fire(name, payload) {
    var list = listeners[name] || [];
    list.forEach(function (cb) { try { cb(payload); } catch (e) {} });
  }

  function postToParent(method, payload) {
    return new Promise(function (resolve, reject) {
      if (!window.parent || window.parent === window) {
        reject(new Error('Abrí este panel dentro del admin de Juegos.'));
        return;
      }
      var id = ++seq;
      var timer = setTimeout(function () {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error('El admin no respondió a tiempo.'));
        }
      }, 20000);
      pending.set(id, {
        resolve: function (value) { clearTimeout(timer); resolve(value); },
        reject: function (error) { clearTimeout(timer); reject(error); }
      });
      window.parent.postMessage({
        __rgMenuAdmin: true,
        id: id,
        method: method,
        payload: payload || {}
      }, window.location.origin);
    });
  }

  window.addEventListener('message', function (event) {
    if (event.origin !== window.location.origin) return;
    var data = event.data || {};
    if (!data.__rgMenuAdminResponse) return;
    var item = pending.get(data.id);
    if (!item) return;
    pending.delete(data.id);
    if (data.ok) item.resolve(data.result);
    else item.reject(new Error(data.error || 'Error del admin.'));
  });

  function parseJson(value, fallback) {
    if (value && typeof value === 'object') return value;
    if (typeof value !== 'string' || !value.trim()) return fallback;
    try { return JSON.parse(value); } catch (e) { return fallback; }
  }

  function directGetConfig() {
    return fetch('/api/config/', { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then(function (resp) {
        if (!resp.ok) throw new Error('No se pudo leer /api/config/.');
        return resp.json();
      })
      .then(function (raw) {
        var menu = parseJson(raw && raw.client_menu_json, {}) || {};
        var games = parseJson(raw && raw.client_games_json, []);
        if (games && !Array.isArray(games) && Array.isArray(games.games)) games = games.games;
        return {
          shop: menu,
          games: Array.isArray(games) ? games : [],
          quickApps: menu.quick_apps || menu.quickApps || []
        };
      });
  }

  function directSave(items) {
    return fetch('/api/config/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ items: items })
    }).then(function (resp) {
      if (!resp.ok) throw new Error('No se pudo guardar la configuración del menú.');
      return resp.json().catch(function () { return {}; });
    });
  }

  function callHost(method, payload) {
    if (window.parent && window.parent !== window) return postToParent(method, payload);
    // Fallback para abrir el panel solo (sin iframe padre): API directa.
    if (method === 'get-config') return directGetConfig();
    if (method === 'save-menu') {
      var menu = Object.assign({}, payload.menu || {});
      if (Array.isArray(payload.quickApps)) menu.quick_apps = payload.quickApps;
      return directSave({ client_menu_json: JSON.stringify(menu) });
    }
    if (method === 'save-games') {
      return directSave({ client_games_json: JSON.stringify(payload.games || []) });
    }
    if (method === 'save-quick-apps') {
      var next = Object.assign({}, state.shop || {});
      next.quick_apps = payload.quickApps || [];
      return directSave({ client_menu_json: JSON.stringify(next) });
    }
    return Promise.resolve({ ok: true });
  }

  function getConfig() {
    return callHost('get-config', {}).then(function (result) {
      var menu = (result && result.shop) || (result && result.menu) || {};
      var games = (result && result.games) || [];
      if (games && !Array.isArray(games) && Array.isArray(games.games)) games = games.games;
      state.shop = menu;
      state.games = Array.isArray(games) ? games : [];
      state.quickApps = (result && result.quickApps) || menu.quick_apps || menu.quickApps || [];
      return { shop: state.shop, games: state.games, quickApps: state.quickApps };
    });
  }

  function saveShop(shop) {
    if (shop && typeof shop === 'object') state.shop = shop;
    return callHost('save-menu', {
      menu: state.shop || {},
      quickApps: state.quickApps
    }).then(function () { return state.shop; });
  }

  function saveGames(games) {
    state.games = Array.isArray(games) ? games : [];
    return callHost('save-games', { games: state.games }).then(function () { return state.games; });
  }

  function saveQuickApps(apps) {
    state.quickApps = Array.isArray(apps) ? apps : [];
    return callHost('save-quick-apps', {
      menu: state.shop || {},
      quickApps: state.quickApps
    }).then(function () { return state.quickApps; });
  }

  function saveConfig(cfg) {
    if (cfg && typeof cfg === 'object' && (cfg.shop || cfg.games || cfg.quickApps)) {
      var chain = saveShop(cfg.shop || state.shop || {});
      if (Array.isArray(cfg.games)) chain = chain.then(function () { return saveGames(cfg.games); });
      if (Array.isArray(cfg.quickApps)) chain = chain.then(function () { return saveQuickApps(cfg.quickApps); });
      return chain;
    }
    return saveShop(cfg || state.shop || {});
  }

  var events = {
    onGameStarted: 'game:started',
    onGameExited: 'game:exited',
    onAutosave: 'game:autosave'
  };

  var passthrough = {
    getConfig: getConfig,
    setConfig: saveConfig,
    saveConfig: saveConfig,
    saveShop: saveShop,
    saveGames: saveGames,
    saveQuickApps: saveQuickApps,
    saveGamesConfig: saveGames,
    getLanguages: function () { return Promise.resolve([{ code: 'es', name: 'Español' }]); },
    getLanguage: function (code) { return Promise.resolve({ language: code || 'es', name: 'Español', entries: {} }); },
    playerList: function () { return Promise.resolve([]); },
    playerStations: function () { return Promise.resolve([]); },
    playerInspectPaths: function () { return Promise.resolve({ files: [] }); },
    playerTestRoot: function () { return Promise.resolve({ ok: false }); },
    systemInfo: function () { return Promise.resolve({ os: 'Windows', version: '', user: '' }); },
    autostartState: function () { return Promise.resolve(false); },
    setAutostart: function () { return Promise.resolve({ ok: true }); },
    catalogSearch: function () { return Promise.resolve([]); },
    reloadClient: function () {
      return callHost('reload-client', {}).catch(function () { return { ok: true }; });
    },
    mode: function () { return Promise.resolve('admin'); },
    minimize: function () { return Promise.resolve({ ok: true }); },
    close: function () { return Promise.resolve({ ok: true }); },
    openAdmin: function () { return Promise.resolve({ ok: true }); },
    openClient: function () { return Promise.resolve({ ok: true }); },
    openExternal: function () { return Promise.resolve({ ok: true }); },
    openData: function () { return Promise.resolve({ ok: true }); },
    openRanchLink: function () { return Promise.resolve({ ok: true }); }
  };

  function pickViaParent(kind, options) {
    return postToParent(kind, {
      category: (options && options.category) || '',
      multiple: Boolean(options && options.multiple)
    });
  }

  var pickMethods = {
    pickImage: function (category, multiple) {
      return pickViaParent('pick-image', { category: category, multiple: multiple });
    },
    pickVideo: function () {
      return pickViaParent('pick-video', { multiple: false });
    },
    pickFolder: function () { return Promise.resolve(null); },
    pickExe: function () { return Promise.resolve(null); },
    pickSaveFiles: function () { return Promise.resolve([]); },
    pickUpdateArchive: function () { return Promise.resolve(null); },
    pickShortcutIcon: function () { return Promise.resolve(null); }
  };

  var api = new Proxy({}, {
    get: function (_target, name) {
      if (name === '__webview') return true;
      if (events[name]) {
        return function (callback) {
          var key = events[name];
          (listeners[key] = listeners[key] || []).push(callback);
          return function () {
            var list = listeners[key] || [];
            var index = list.indexOf(callback);
            if (index >= 0) list.splice(index, 1);
          };
        };
      }
      if (passthrough[name]) return passthrough[name];
      if (pickMethods[name]) return pickMethods[name];
      return function () { return Promise.resolve(null); };
    }
  });

  try {
    Object.defineProperty(window, 'api', { value: api, configurable: false, writable: false });
  } catch (e) {
    window.api = api;
  }
})();
