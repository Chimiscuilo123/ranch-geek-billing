// juegos_cuentas.js — Cuentas de juegos, juegos que las requieren y robots editables.
// Tres pestañas: Cuentas · Juegos que requieren cuenta · Robots de inicio de sesión.

const PLATFORMS = [
  ['steam', 'Steam'],
  ['epic', 'Epic Games'],
  ['riot', 'Riot'],
  ['parsec', 'Parsec'],
  ['other', 'Otra'],
];

const STEP_TYPES = [
  ['wait', 'wait (segundos)'],
  ['focus', 'focus (ventana)'],
  ['focus_click', 'focus_click (x,y)'],
  ['click', 'click (x,y)'],
  ['type', 'type (texto)'],
  ['type_username', 'type_username'],
  ['type_password', 'type_password'],
  ['press_tab', 'press_tab (veces)'],
  ['press_enter', 'press_enter (veces)'],
  ['press_esc', 'press_esc (veces)'],
  ['press_down', 'press_down (veces)'],
  ['press_up', 'press_up (veces)'],
  ['key', 'key (enter/tab/…)'],
];

const STEP_HELP = {
  wait: 'Espera N segundos (acepta decimales, ej. 1.5).',
  focus: 'Trae al frente la ventana cuyo título contenga el texto.',
  focus_click: 'Enfoca la ventana y hace clic en x,y. Usá "Capturar posición" para tomar las coordenadas.',
  click: 'Clic izquierdo en las coordenadas x,y de la pantalla.',
  type: 'Escribe el texto indicado; admite {user} y {pass}.',
  type_username: 'Escribe el usuario de la cuenta asignada.',
  type_password: 'Escribe la contraseña de la cuenta asignada (no se muestra).',
  press_tab: 'Pulsa TAB la cantidad de veces indicada.',
  press_enter: 'Pulsa ENTER la cantidad de veces indicada.',
  press_esc: 'Pulsa ESC la cantidad de veces indicada.',
  press_down: 'Pulsa FLECHA ABAJO la cantidad de veces indicada.',
  press_up: 'Pulsa FLECHA ARRIBA la cantidad de veces indicada.',
  key: 'Pulsa una tecla suelta: enter, tab, esc, space, down, up…',
};

const ROBOT_PRESETS_VERSION = 3;
const ROBOT_PRESETS = {
  steam: {
    name: 'Steam',
    platform: 'steam',
    enabled: true,
    exe: 'C:\\Program Files (x86)\\Steam\\steam.exe',
    args: '-login {user} {pass}',
    delay_s: 8,
    steps: [{ type: 'wait', value: 8 }, { type: 'focus', value: 'Steam' }],
  },
  epic: {
    name: 'Epic Games',
    platform: 'epic',
    enabled: true,
    exe: 'C:\\Program Files (x86)\\Epic Games\\Launcher\\Portal\\Binaries\\Win32\\EpicGamesLauncher.exe',
    args: '',
    delay_s: 12,
    steps: [
      { type: 'wait', value: 12 },
      { type: 'focus', value: 'Epic' },
      { type: 'wait', value: 1.5 },
      { type: 'focus_click', value: '0,0,1', x: 0, y: 0 },
      { type: 'wait', value: 0.8 },
      { type: 'type_username' },
      { type: 'press_tab', value: 1 },
      { type: 'type_password' },
      { type: 'press_enter', value: 1 },
      { type: 'wait', value: 6 },
    ],
  },
};

/* ── utilidades de UI ─────────────────────────────────────────────────── */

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

function platformLabel(value) {
  return (PLATFORMS.find((item) => item[0] === value) || [value, value])[1];
}

function section(title, hint) {
  const wrap = h('section', { class: 'card', style: 'padding:14px 16px;margin-bottom:14px' });
  wrap.appendChild(h('h3', { style: 'margin:0 0 4px;font-size:15px', text: title }));
  if (hint) wrap.appendChild(h('p', { class: 'muted', style: 'margin:0 0 10px;font-size:12px', text: hint }));
  return wrap;
}

function labeled(label, control, width) {
  const wrap = h('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:12px;min-width:0' + (width ? `;width:${width}` : '') });
  wrap.appendChild(h('span', { class: 'muted', text: label }));
  wrap.appendChild(control);
  return wrap;
}

function table(headers) {
  const box = h('div', { style: 'border:1px solid var(--border,#263048);border-radius:10px;overflow:hidden;margin:8px 0' });
  const head = h('div', {
    style: 'display:flex;gap:10px;padding:7px 10px;background:rgba(255,255,255,.05);font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--fg-muted,#9aa7bd)',
  });
  for (const label of headers) head.appendChild(h('span', { style: 'flex:1', text: label }));
  box.appendChild(head);
  return box;
}

function row(cells, actions) {
  const line = h('div', { style: 'display:flex;gap:10px;padding:7px 10px;border-top:1px solid var(--border,#263048);font-size:12px;align-items:center' });
  for (const cell of cells) line.appendChild(h('span', { style: 'flex:1', text: cell }));
  if (actions) line.appendChild(actions);
  return line;
}

function pickStation(ctx, stations, title, text, okLabel) {
  return new Promise((resolve) => {
    let closed = false;
    const stationSelect = h('select', { class: 'input' });
    for (const station of stations) {
      stationSelect.appendChild(h('option', { value: String(station.id), text: `${station.name || station.id} (id ${station.id})` }));
    }
    ctx.ui.modal({
      title,
      width: 'min(520px, 94vw)',
      actions: [{
        label: okLabel || 'Aceptar', kind: 'primary',
        onClick: (close) => { closed = true; resolve(Number(stationSelect.value) || null); close(); },
      }],
      build: (el) => {
        el.appendChild(h('p', { class: 'muted', style: 'font-size:12px;margin:0 0 8px', text }));
        el.appendChild(stationSelect);
      },
      onClose: () => { if (!closed) resolve(null); },
    });
  });
}

/* ── pantalla ─────────────────────────────────────────────────────────── */

export function mount(panel, ctx) {
  const api = ctx.api;

  let accounts = [];
  let stations = [];
  let games = [];
  let required = {};
  let robots = {};
  let onlyAvailable = false;
  let activeRobot = 'steam';

  panel.innerHTML = '';
  const status = h('p', { class: 'muted', style: 'font-size:12px;min-height:16px;margin:6px 0', text: 'Cargando…' });

  /* sub-pestañas */
  const tabBar = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px' });
  const pages = { cuentas: h('div'), requieren: h('div'), robots: h('div') };
  const TABS = [['cuentas', 'Cuentas'], ['requieren', 'Juegos que requieren cuenta'], ['robots', 'Robots de inicio de sesión']];
  for (const [id, label] of TABS) {
    const btn = h('button', { type: 'button', class: 'btn btn--sm', text: label });
    btn.dataset.tab = id;
    btn.addEventListener('click', () => showTab(id));
    tabBar.appendChild(btn);
  }
  panel.appendChild(tabBar);
  for (const id of ['cuentas', 'requieren', 'robots']) panel.appendChild(pages[id]);
  panel.appendChild(status);

  function showTab(key) {
    for (const id of ['cuentas', 'requieren', 'robots']) pages[id].style.display = id === key ? '' : 'none';
    for (const btn of tabBar.children) btn.classList.toggle('btn--primary', btn.dataset.tab === key);
  }

  /* ══ datos ══════════════════════════════════════════════════════════ */

  async function loadStations() {
    try {
      const list = await api.get('/stations/');
      stations = Array.isArray(list) ? list : (list && Array.isArray(list.stations) ? list.stations : []);
    } catch (err) { stations = []; }
  }

  async function loadConfig() {
    try {
      const cfg = await api.get('/config/');
      games = JSON.parse((cfg && cfg.client_games_json) || '[]');
      required = JSON.parse((cfg && cfg.game_accounts_required_json) || '{}') || {};
      robots = JSON.parse((cfg && cfg.game_accounts_robots_json) || '{}') || {};
    } catch (err) {
      games = []; required = {}; robots = {};
    }
    for (const [id, preset] of Object.entries(ROBOT_PRESETS)) {
      if (!robots[id]) robots[id] = JSON.parse(JSON.stringify(preset));
    }
    robots.__v = ROBOT_PRESETS_VERSION;
  }

  async function saveConfig(key, value) {
    await api.post('/config/bulk', { items: { [key]: JSON.stringify(value) } });
  }

  /* ══ 1. CUENTAS ═════════════════════════════════════════════════════ */

  const cuentasSection = section('1 · Cuentas de juegos', 'Cada cuenta tiene N licencias simultáneas. La contraseña se guarda cifrada y nunca se muestra.');
  const cuentasTools = h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px' });
  const newAccountBtn = h('button', { type: 'button', class: 'btn btn--primary btn--sm', text: '+ Nueva cuenta' });
  const availBtn = h('button', { type: 'button', class: 'btn btn--sm', text: 'Ver disponibles' });
  const refreshBtn = h('button', { type: 'button', class: 'btn btn--sm', text: 'Actualizar' });
  cuentasTools.append(newAccountBtn, availBtn, refreshBtn);
  cuentasSection.appendChild(cuentasTools);
  const cuentasTable = table(['Plataforma', 'Usuario', 'Juego', 'Licencias', 'Estado', 'Acciones']);
  cuentasSection.appendChild(cuentasTable);
  pages.cuentas.appendChild(cuentasSection);

  async function loadAccounts() {
    try {
      const data = onlyAvailable ? await api.get('/game-accounts/available') : await api.get('/game-accounts');
      accounts = (data && data.accounts) || [];
      renderAccounts();
    } catch (err) {
      status.textContent = (err && err.detail) || 'No se pudieron cargar las cuentas.';
    }
  }

  function renderAccounts() {
    cuentasTable.querySelectorAll('.rg-row').forEach((node) => node.remove());
    if (!accounts.length) {
      cuentasTable.appendChild(h('div', { class: 'rg-row', style: 'padding:10px;font-size:12px', text: 'Sin cuentas cargadas.' }));
      return;
    }
    for (const account of accounts) {
      const filled = Number(account.slots || 1) - Number(account.free || 0);
      const state = !account.active ? 'Inactiva' : (account.free > 0 ? 'Libre' : 'En uso');
      const actions = h('span', { style: 'display:flex;gap:4px;flex-wrap:wrap;flex:1' });
      const assignBtn = h('button', { type: 'button', class: 'btn btn--sm', text: 'Asignar', onclick: () => openAssign(account) });
      assignBtn.disabled = !account.active || account.free <= 0;
      const releaseBtn = h('button', {
        type: 'button', class: 'btn btn--sm', text: 'Liberar',
        onclick: async () => {
          try { await api.post(`/game-accounts/${account.id}/release`, { reason: 'manual' }); await loadAccounts(); status.textContent = 'Cuenta liberada.'; }
          catch (err) { status.textContent = (err && err.detail) || 'No se pudo liberar.'; }
        },
      });
      releaseBtn.disabled = account.in_use <= 0;
      actions.append(
        assignBtn,
        releaseBtn,
        h('button', { type: 'button', class: 'btn btn--sm', text: 'Editar', onclick: () => openAccountForm(account) }),
        h('button', {
          type: 'button', class: 'btn btn--sm btn--danger', text: 'Eliminar',
          onclick: async () => {
            const ok = await ctx.ui.confirm({ title: 'Eliminar cuenta', text: `¿Eliminar ${account.username}?`, confirmText: 'Eliminar' });
            if (!ok) return;
            try { await api.delete(`/game-accounts/${account.id}`); await loadAccounts(); status.textContent = 'Cuenta eliminada.'; }
            catch (err) { status.textContent = (err && err.detail) || 'No se pudo eliminar.'; }
          },
        }),
      );
      const line = row([platformLabel(account.platform), account.username, account.game_title || '—', `${filled}/${account.slots}`, state, ''], actions);
      line.classList.add('rg-row');
      cuentasTable.appendChild(line);
    }
  }

  function openAccountForm(account) {
    const editing = Boolean(account && account.id);
    const platform = h('select', { class: 'input' });
    for (const [value, label] of PLATFORMS) platform.appendChild(h('option', { value, text: label }));
    platform.value = (account && account.platform) || 'steam';
    const username = h('input', { class: 'input', value: (account && account.username) || '' });
    const password = h('input', { class: 'input', type: 'password', placeholder: editing ? 'Dejar vacío para no cambiar' : 'contraseña' });
    const gameTitle = h('input', { class: 'input', value: (account && account.game_title) || '' });
    const email = h('input', { class: 'input', value: (account && account.email) || '' });
    const slots = h('input', { class: 'input', type: 'number', min: '1', max: '50', value: String((account && account.slots) || 1) });
    const active = h('input', { type: 'checkbox' });
    active.checked = account ? Boolean(account.active) : true;

    const modal = ctx.ui.modal({
      title: editing ? `Editar ${account.username}` : 'Nueva cuenta',
      width: 'min(560px, 96vw)',
      actions: [{
        label: editing ? 'Guardar' : 'Crear', kind: 'primary',
        onClick: async (close) => {
          const body = {
            platform: platform.value,
            username: username.value.trim(),
            password: password.value || undefined,
            game_title: gameTitle.value.trim(),
            email: email.value.trim(),
            slots: Number(slots.value) || 1,
            active: active.checked,
          };
          if (!body.username) { modal.setStatus('El usuario es obligatorio.'); return; }
          try {
            if (editing) await api.put(`/game-accounts/${account.id}`, body);
            else await api.post('/game-accounts', body);
            close(); await loadAccounts(); status.textContent = editing ? 'Cuenta actualizada.' : 'Cuenta creada.';
          } catch (err) { modal.setStatus((err && err.detail) || 'No se pudo guardar.'); }
        },
      }],
      build: (el) => {
        el.style.display = 'grid';
        el.style.gap = '8px';
        el.append(
          labeled('Plataforma', platform),
          labeled('Usuario', username),
          labeled(editing ? 'Nueva contraseña (opcional)' : 'Contraseña', password),
          labeled('Juego (opcional)', gameTitle),
          labeled('Correo (opcional)', email),
          labeled('Licencias simultáneas', slots),
          (() => { const l = h('label', { style: 'display:flex;gap:6px;align-items:center;font-size:12px' }); l.append(active, h('span', { text: 'Activa' })); return l; })(),
        );
      },
    });
  }

  function openAssign(account) {
    if (!stations.length) { status.textContent = 'No hay estaciones registradas.'; return; }
    const stationSelect = h('select', { class: 'input' });
    for (const station of stations) stationSelect.appendChild(h('option', { value: String(station.id), text: `${station.name || station.id} (id ${station.id})` }));
    const modal = ctx.ui.modal({
      title: `Asignar ${account.username}`,
      width: 'min(460px, 94vw)',
      actions: [{
        label: 'Asignar', kind: 'primary',
        onClick: async (close) => {
          try { await api.post(`/game-accounts/${account.id}/assign`, { station_id: Number(stationSelect.value) }); close(); await loadAccounts(); status.textContent = 'Cuenta asignada.'; }
          catch (err) { modal.setStatus((err && err.detail) || 'No se pudo asignar.'); }
        },
      }],
      build: (el) => { el.append(labeled('PC', stationSelect)); },
    });
  }

  newAccountBtn.addEventListener('click', () => openAccountForm(null));
  refreshBtn.addEventListener('click', () => void loadAccounts());
  availBtn.addEventListener('click', () => {
    onlyAvailable = !onlyAvailable;
    availBtn.textContent = onlyAvailable ? 'Ver todas' : 'Ver disponibles';
    void loadAccounts();
  });

  /* ══ 2. JUEGOS QUE REQUIEREN CUENTA ═════════════════════════════════ */

  const reqSection = section('2 · Juegos que requieren cuenta', 'Elegí un juego del catálogo y la plataforma de la cuenta que debe usarse al lanzarlo.');
  const gameSelect = h('select', { class: 'input' });
  const reqPlatform = h('select', { class: 'input' });
  for (const [value, label] of PLATFORMS) reqPlatform.appendChild(h('option', { value, text: label }));
  const addReqBtn = h('button', { type: 'button', class: 'btn btn--sm btn--primary', text: 'Agregar' });
  reqSection.appendChild(h('div', { style: 'display:grid;grid-template-columns:2fr 1fr auto;gap:8px;align-items:end' }, [
    labeled('Juego', gameSelect),
    labeled('Plataforma de la cuenta', reqPlatform),
    addReqBtn,
  ]));
  const reqTable = table(['Juego', 'Plataforma', 'Acciones']);
  reqSection.appendChild(reqTable);
  pages.requieren.appendChild(reqSection);

  function renderRequired() {
    reqTable.querySelectorAll('.rg-row').forEach((node) => node.remove());
    const entries = Object.entries(required);
    if (!entries.length) {
      reqTable.appendChild(h('div', { class: 'rg-row', style: 'padding:10px;font-size:12px', text: 'Ningún juego pide cuenta todavía.' }));
      return;
    }
    for (const [gameId, platform] of entries) {
      const game = games.find((item) => (item.id || item.title) === gameId);
      const line = row([(game && game.title) || gameId, platformLabel(platform), ''], h('button', {
        type: 'button', class: 'btn btn--sm btn--danger', text: 'Quitar',
        onclick: async () => { delete required[gameId]; await saveConfig('game_accounts_required_json', required); renderRequired(); status.textContent = 'Juego quitado.'; },
      }));
      line.classList.add('rg-row');
      reqTable.appendChild(line);
    }
  }

  addReqBtn.addEventListener('click', async () => {
    const key = gameSelect.value;
    if (!key) { status.textContent = 'No hay juegos en el catálogo.'; return; }
    required[key] = reqPlatform.value;
    try { await saveConfig('game_accounts_required_json', required); renderRequired(); status.textContent = 'Juego agregado.'; }
    catch (err) { status.textContent = (err && err.detail) || 'No se pudo guardar.'; }
  });

  /* ══ 3. ROBOTS ══════════════════════════════════════════════════════ */

  const robotsSection = section('3 · Robots de inicio de sesión', 'El ejecutable se lanza primero y después se ejecutan los pasos. Usá {user} y {pass} en los textos; la contraseña no se muestra.');
  const robotsTabs = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px' });
  robotsSection.appendChild(robotsTabs);
  const robotBody = h('div');
  robotsSection.appendChild(robotBody);
  const robotsActions = h('div', { style: 'display:flex;gap:8px;margin-top:10px;flex-wrap:wrap' });
  const saveRobotsBtn = h('button', { type: 'button', class: 'btn btn--primary btn--sm', text: 'Guardar robots' });
  const testRobotsBtn = h('button', { type: 'button', class: 'btn btn--sm', text: 'Probar robot en una PC' });
  robotsActions.append(saveRobotsBtn, testRobotsBtn);
  robotsSection.appendChild(robotsActions);
  const robotLog = h('pre', { style: 'display:none' });
  robotsSection.appendChild(robotLog);
  pages.robots.appendChild(robotsSection);

  function robotIds() {
    return Object.keys(robots).filter((id) => !id.startsWith('__'));
  }

  function currentRobot() {
    const ids = robotIds();
    if (!robots[activeRobot]) activeRobot = ids[0] || 'steam';
    if (!robots[activeRobot]) {
      robots[activeRobot] = { name: 'Steam', platform: activeRobot, enabled: true, exe: '', args: '', delay_s: 0, steps: [] };
    }
    const robot = robots[activeRobot];
    robot.platform = robot.platform || activeRobot;
    robot.name = robot.name || activeRobot;
    if (!Array.isArray(robot.steps)) robot.steps = [];
    return robot;
  }

  function renderRobots() {
    robotsTabs.innerHTML = '';
    const ids = robotIds();
    for (const id of ids) {
      robotsTabs.appendChild(h('button', {
        type: 'button',
        class: 'btn btn--sm' + (id === activeRobot ? ' btn--primary' : ''),
        text: robots[id].name || id,
        onclick: () => { activeRobot = id; renderRobots(); renderRobot(); },
      }));
    }
    const addBtn = h('button', { type: 'button', class: 'btn btn--sm', text: '+ Nuevo robot' });
    addBtn.addEventListener('click', openNewRobot);
    robotsTabs.appendChild(addBtn);

    const restore = h('button', { type: 'button', class: 'btn btn--sm', text: 'Restaurar presets' });
    restore.addEventListener('click', () => {
      for (const [id, preset] of Object.entries(ROBOT_PRESETS)) {
        if (!robots[id]) robots[id] = JSON.parse(JSON.stringify(preset));
      }
      renderRobots(); renderRobot();
      status.textContent = 'Presets restaurados. Guardá para conservarlos.';
    });
    robotsTabs.appendChild(restore);

    if (ids.length > 1) {
      const del = h('button', { type: 'button', class: 'btn btn--sm btn--danger', text: 'Eliminar este robot' });
      del.addEventListener('click', async () => {
        const ok = await ctx.ui.confirm({ title: 'Eliminar robot', text: `¿Eliminar «${robots[activeRobot].name}»?`, confirmText: 'Eliminar' });
        if (!ok) return;
        delete robots[activeRobot];
        activeRobot = robotIds()[0] || 'steam';
        renderRobots(); renderRobot();
      });
      robotsTabs.appendChild(del);
    }
  }

  function openNewRobot() {
    const presetSelect = h('select', { class: 'input' });
    presetSelect.appendChild(h('option', { value: '', text: 'En blanco (sin pasos)' }));
    for (const [id, preset] of Object.entries(ROBOT_PRESETS)) {
      presetSelect.appendChild(h('option', { value: id, text: `Preset ${preset.name}` }));
    }
    presetSelect.appendChild(h('option', { value: 'custom', text: 'Otro (nombre libre)' }));
    const nameInput = h('input', { class: 'input', value: 'Mi robot' });

    const modal = ctx.ui.modal({
      title: 'Nuevo robot',
      width: 'min(520px, 94vw)',
      actions: [{
        label: 'Crear', kind: 'primary',
        onClick: (close) => {
          const choice = presetSelect.value;
          let id;
          let base;
          if (choice === 'custom' || choice === '') {
            const name = String(nameInput.value || '').trim();
            if (!name) { modal.setStatus('Escribí un nombre.'); return; }
            id = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
            base = { name, platform: id, enabled: true, exe: '', args: '', delay_s: 0, steps: [] };
          } else {
            id = choice;
            base = JSON.parse(JSON.stringify(ROBOT_PRESETS[choice]));
            base.platform = id;
          }
          if (!id) { modal.setStatus('Nombre inválido.'); return; }
          if (robots[id]) { modal.setStatus('Ya existe un robot con ese identificador.'); return; }
          robots[id] = base;
          activeRobot = id;
          close();
          renderRobots(); renderRobot();
        },
      }],
      build: (el) => {
        el.appendChild(h('p', { class: 'muted', style: 'font-size:12px;margin:0 0 6px', text: 'Elegí un preset (Steam/Epic) o creá uno en blanco.' }));
        el.appendChild(presetSelect);
        el.appendChild(h('p', { class: 'muted', style: 'font-size:12px;margin:8px 0 6px', text: 'Nombre visible' }));
        el.appendChild(nameInput);
      },
    });
  }

  function renderRobot() {
    robotBody.innerHTML = '';
    const robot = currentRobot();

    const nameInput = h('input', { class: 'input', value: robot.name || activeRobot });
    nameInput.addEventListener('input', () => { robot.name = nameInput.value; });
    const enabled = h('input', { type: 'checkbox' });
    enabled.checked = robot.enabled !== false;
    enabled.addEventListener('change', () => { robot.enabled = enabled.checked; });

    robotBody.appendChild(labeled('Nombre', nameInput));
    const enabledRow = h('label', { style: 'display:flex;gap:6px;align-items:center;font-size:12px;margin:8px 0' });
    enabledRow.append(enabled, h('span', { text: 'Robot activo' }));
    robotBody.appendChild(enabledRow);

    const exe = h('input', { class: 'input', value: robot.exe || '', placeholder: 'C:\\Program Files (x86)\\Steam\\steam.exe' });
    exe.addEventListener('input', () => { robot.exe = exe.value; });
    const args = h('input', { class: 'input', value: robot.args || '', placeholder: '-login {user} {pass}' });
    args.addEventListener('input', () => { robot.args = args.value; });
    const delay = h('input', { class: 'input', type: 'number', min: '0', max: '120', step: '1', value: String(robot.delay_s || 0) });
    delay.addEventListener('input', () => { robot.delay_s = Number(delay.value) || 0; });

    robotBody.appendChild(h('div', { style: 'display:grid;grid-template-columns:2fr 2fr 140px;gap:8px;margin:8px 0 12px' }, [
      labeled('Ejecutable (se lanza al iniciar)', exe),
      labeled('Argumentos', args),
      labeled('Espera tras lanzar (s)', delay),
    ]));

    robotBody.appendChild(h('p', { class: 'muted', style: 'font-size:12px;margin:0 0 6px', text: 'Pasos (se ejecutan después de lanzar el ejecutable):' }));
    const stepsBox = h('div', { style: 'border:1px solid var(--border,#263048);border-radius:10px;overflow:hidden' });
    robotBody.appendChild(stepsBox);

    function renderSteps() {
      stepsBox.innerHTML = '';
      if (!robot.steps.length) {
        stepsBox.appendChild(h('div', { style: 'padding:10px;font-size:12px', text: 'Sin pasos. Agregá el primero abajo.' }));
      }

      robot.steps.forEach((step, index) => {
        const row = h('div', {
          style: 'display:grid;grid-template-columns:26px 200px minmax(0,1fr) 34px 32px 32px 34px;gap:8px;align-items:center;padding:7px 10px;border-top:1px solid var(--border,#263048)',
        });

        const typeSelect = h('select', { class: 'input', style: 'width:200px' });
        for (const [value, label] of STEP_TYPES) typeSelect.appendChild(h('option', { value, text: label }));
        typeSelect.value = step.type || 'wait';
        typeSelect.addEventListener('change', () => { step.type = typeSelect.value; renderSteps(); });

        const params = h('div', { style: 'display:flex;gap:8px;align-items:center;min-width:0' });
        const isClick = step.type === 'click' || step.type === 'focus_click';
        const isPress = String(step.type).startsWith('press_');

        if (isClick) {
          const x = h('input', { class: 'input', type: 'number', style: 'width:90px' });
          x.value = String(step.x ?? 0);
          x.addEventListener('input', () => { step.x = Number(x.value) || 0; });
          const y = h('input', { class: 'input', type: 'number', style: 'width:90px' });
          y.value = String(step.y ?? 0);
          y.addEventListener('input', () => { step.y = Number(y.value) || 0; });
          params.append(h('span', { class: 'muted', style: 'font-size:12px', text: 'x' }), x, h('span', { class: 'muted', style: 'font-size:12px', text: 'y' }), y);
          const capture = h('button', { type: 'button', class: 'btn btn--sm', text: 'Capturar posición' });
          capture.addEventListener('click', async () => {
            if (!stations.length) { status.textContent = 'No hay estaciones.'; return; }
            const stationId = await pickStation(ctx, stations, 'Capturar posición', 'Elegí la PC y, al aceptar, tenés 3 segundos para dejar el ratón donde hay que hacer clic.', 'Capturar en esta PC');
            if (!stationId) return;
            status.textContent = 'Capturando en 3 segundos…';
            await new Promise((r) => setTimeout(r, 3000));
            let off = null;
            const result = await new Promise((resolve) => {
              const timer = setTimeout(() => { if (off) off(); resolve({ ok: false }); }, 8060);
              try {
                off = ctx.realtime.on('client_command_result', (msg) => {
                  const data = (msg && msg.data) || msg || {};
                  if (Number(data.station_id) !== stationId) return;
                  if (String(data.action || '') !== 'cursor') return;
                  clearTimeout(timer); if (off) off(); resolve(data.data || {});
                });
              } catch (err) { /* sin ws */ }
              void api.post(`/stations/${stationId}/cmd`, { action: 'cursor', payload: {} });
            });
            if (result && result.ok) {
              step.x = result.x;
              step.y = result.y;
              step.value = `${result.x},${result.y},1`;
              status.textContent = `Capturado: ${result.x},${result.y}`;
              renderSteps();
            } else {
              status.textContent = 'No se pudo capturar la posición.';
            }
          });
          params.appendChild(capture);
        } else if (step.type === 'wait') {
          const v = h('input', { class: 'input', type: 'number', step: '0.5', style: 'width:120px', placeholder: 'segundos' });
          v.value = String(step.value ?? '');
          v.addEventListener('input', () => { step.value = v.value; });
          params.append(v);
        } else if (isPress) {
          const v = h('input', { class: 'input', type: 'number', style: 'width:100px', placeholder: 'veces' });
          v.value = String(step.value ?? 1);
          v.addEventListener('input', () => { step.value = v.value; });
          params.append(v);
        } else if (step.type === 'focus' || step.type === 'type') {
          const v = h('input', { class: 'input', style: 'flex:1', placeholder: step.type === 'focus' ? 'título de la ventana' : 'texto con {user} / {pass}' });
          v.value = String(step.value ?? '');
          v.addEventListener('input', () => { step.value = v.value; });
          params.append(v);
        } else {
          params.append(h('span', { class: 'muted', style: 'font-size:12px', text: 'usa la cuenta asignada' }));
        }

        const help = h('button', { type: 'button', class: 'btn btn--sm', text: '?' });
        help.addEventListener('click', () => ctx.ui.modal({
          title: `Paso ${index + 1}: ${step.type}`,
          width: 'min(520px, 94vw)',
          build: (el) => { el.appendChild(h('p', { style: 'font-size:13px;line-height:1.5', text: STEP_HELP[step.type] || 'Sin ayuda para este tipo.' })); },
        }));

        const up = h('button', { type: 'button', class: 'btn btn--sm', text: '↑' });
        up.addEventListener('click', () => { if (index > 0) { const [it] = robot.steps.splice(index, 1); robot.steps.splice(index - 1, 0, it); renderSteps(); } });
        const down = h('button', { type: 'button', class: 'btn btn--sm', text: '↓' });
        down.addEventListener('click', () => { if (index < robot.steps.length - 1) { const [it] = robot.steps.splice(index, 1); robot.steps.splice(index + 1, 0, it); renderSteps(); } });
        const del = h('button', { type: 'button', class: 'btn btn--sm btn--danger', text: '✕' });
        del.addEventListener('click', () => { robot.steps.splice(index, 1); renderSteps(); });

        row.append(
          h('span', { class: 'muted', style: 'font-size:12px;text-align:right', text: String(index + 1) }),
          typeSelect,
          params,
          help, up, down, del,
        );
        stepsBox.appendChild(row);
      });
    }
    renderSteps();

    const addStep = h('div', { style: 'display:grid;grid-template-columns:220px 1fr auto;gap:8px;margin-top:8px' });
    const newType = h('select', { class: 'input' });
    for (const [value, label] of STEP_TYPES) newType.appendChild(h('option', { value, text: label }));
    const newValue = h('input', { class: 'input', placeholder: 'valor (segundos, veces, texto…)' });
    const addBtn = h('button', { type: 'button', class: 'btn btn--sm', text: 'Agregar paso' });
    addBtn.addEventListener('click', () => { robot.steps.push({ type: newType.value, value: newValue.value }); newValue.value = ''; renderSteps(); });
    addStep.append(newType, newValue, addBtn);
    robotBody.appendChild(addStep);
  }


  saveRobotsBtn.addEventListener('click', async () => {
    robots.__v = ROBOT_PRESETS_VERSION;
    try {
      await saveConfig('game_accounts_robots_json', robots);
      status.textContent = 'Robots guardados.';
      ctx.ui.toast('Robots guardados.', 'ok');
    } catch (err) {
      status.textContent = (err && err.detail) || 'No se pudieron guardar los robots.';
    }
  });

  testRobotsBtn.addEventListener('click', async () => {
    const robot = currentRobot();
    if (!stations.length) { status.textContent = 'No hay estaciones registradas.'; return; }
    const stationId = await pickStation(ctx, stations, `Probar «${robot.name}»`, 'Se ejecutarán los pasos en la PC elegida usando USUARIO_DEMO / CLAVE_DEMO. Puede abrir programas y mover el ratón.', 'Probar en esta PC');
    if (!stationId) return;
    status.textContent = 'Ejecutando robot…';
    let off = null;
    const result = await new Promise((resolve) => {
      const timer = setTimeout(() => { if (off) off(); resolve({ ok: false, error: 'Sin respuesta de la PC' }); }, 60000);
      try {
        off = ctx.realtime.on('client_command_result', (msg) => {
          const data = (msg && msg.data) || msg || {};
          if (Number(data.station_id) !== stationId) return;
          if (String(data.action || '') !== 'robot_test') return;
          clearTimeout(timer); if (off) off(); resolve(data.data || {});
        });
      } catch (err) { /* sin ws */ }
      void api.post(`/stations/${stationId}/cmd`, { action: 'robot_test', payload: { steps: robot.steps, exe: robot.exe || '', args: robot.args || '' } });
    });
    robotLog.style.display = 'block';
    robotLog.textContent = (result && result.log ? result.log.join('\n') : '') || (result && result.error) || 'Sin log';
    status.textContent = result && result.ok ? 'Robot ejecutado. Revisá el log.' : ((result && result.error) || 'Falló la prueba.');
  });

  /* ══ arranque ═══════════════════════════════════════════════════════ */

  (async () => {
    try {
      await Promise.all([loadStations(), loadConfig()]);
      for (const game of games) gameSelect.appendChild(h('option', { value: game.id || game.title, text: game.title || game.id }));
      if (!games.length) gameSelect.appendChild(h('option', { value: '', text: 'Sin juegos en el catálogo' }));
      renderRequired();
      renderRobots();
      renderRobot();
      showTab('cuentas');
      await loadAccounts();
      status.textContent = '';
    } catch (err) {
      console.error('[cuentas] arranque', err);
      status.textContent = `Error al cargar: ${err && err.message ? err.message : err}`;
    }
  })();
}
