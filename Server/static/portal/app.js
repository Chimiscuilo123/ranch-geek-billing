// Portal de clientes (móvil). API: /api/portal/*
const API = '/api/portal';
const TOKEN_KEY = 'rg_portal_token';

const state = {
  token: localStorage.getItem(TOKEN_KEY) || '',
  client: null,
  stations: [],
  view: 'home',
  cfg: null,
  startView: '',
  startStation: '',
};

const $ = (sel) => document.querySelector(sel);

function money(value) {
  const num = Number(value) || 0;
  return num.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
}

function pad(n) { return String(n).padStart(2, '0'); }

function fmtDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('es-MX', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const resp = await fetch(API + path, { ...options, headers });
  const text = await resp.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!resp.ok) {
    const detail = (data && (data.detail || data.message)) || `Error ${resp.status}`;
    throw new Error(detail);
  }
  return data;
}

function show(view) {
  state.view = view;
  for (const section of document.querySelectorAll('.view')) {
    section.hidden = section.id !== `view-${view}`;
  }
  for (const tab of document.querySelectorAll('.tab')) {
    tab.classList.toggle('is-active', tab.dataset.view === view);
  }
}

function loggedIn(isIn) {
  $('#view-login').hidden = isIn;
  $('#tabbar').hidden = !isIn;
  $('#logout').hidden = !isIn;
  const profileBtn = $('#profile-open');
  if (profileBtn) profileBtn.hidden = !isIn;
  if (!isIn) return;
  const wanted = state.startView;
  if (wanted === 'profile') {
    state.startView = '';
    void openProfile();
    return;
  }
  if (wanted && TAB_BY_VIEW[wanted]) {
    show(wanted);
    if (wanted === 'stations') loadStations();
    if (wanted === 'book') loadReservations();
    if (wanted === 'cafe') loadOrders();
    if (wanted === 'promos') loadPromos();
    if (wanted === 'games') { loadGames(); loadGamesTop(); }
    state.startView = '';
    return;
  }
  show('home');
}

async function loadBranding() {
  try {
    const cfg = await api('/config');
    $('#brand-name').textContent = cfg.business_name || 'Ranch-Geek';
    applyPortalConfig(cfg);
    if (!cfg.enabled) {
      $('#login-error').textContent = 'El portal está deshabilitado por el local.';
      $('#login-error').hidden = false;
      $('#login-btn').disabled = true;
    }
  } catch { /* sin conexión */ }
}

async function login() {
  const username = $('#login-user').value.trim();
  const password = $('#login-pass').value;
  const error = $('#login-error');
  error.hidden = true;
  if (!username || !password) {
    error.textContent = 'Completá usuario y contraseña.';
    error.hidden = false;
    return;
  }
  $('#login-btn').disabled = true;
  try {
    const data = await api('/login', { method: 'POST', body: JSON.stringify({ username, password }) });
    state.token = data.token;
    state.client = data.client;
    localStorage.setItem(TOKEN_KEY, state.token);
    loggedIn(true);
    await refreshAll();
  } catch (err) {
    error.textContent = err.message || 'No se pudo entrar.';
    error.hidden = false;
  } finally {
    $('#login-btn').disabled = false;
  }
}

function logout() {
  state.token = '';
  state.client = null;
  localStorage.removeItem(TOKEN_KEY);
  $('#login-pass').value = '';
  loggedIn(false);
  show('login');
}


const TAB_BY_VIEW = { stations: 'stations', book: 'book', cafe: 'cafe', promos: 'promos', games: 'games' };

function applyPortalConfig(cfg) {
  state.cfg = cfg || {};
  const theme = (cfg && cfg.theme) || {};
  const root = document.documentElement;
  const map = {
    bg: '--bg', card: '--card', accent: '--accent', fg: '--fg',
    muted: '--muted', ok: '--ok', warn: '--warn', err: '--err',
  };
  for (const [key, cssVar] of Object.entries(map)) {
    const value = String(theme[key] || '').trim();
    if (/^#[0-9a-f]{6}$/i.test(value)) root.style.setProperty(cssVar, value);
  }
  const texts = (cfg && cfg.texts) || {};
  const title = texts.title || (cfg && cfg.title) || 'Mi cuenta';
  const subtitle = texts.subtitle || '';
  $('#login-title').textContent = title;
  $('#login-subtitle').textContent = subtitle;
  document.title = title;

  const sections = (cfg && cfg.sections) || {};
  for (const node of document.querySelectorAll('[data-section]')) {
    const key = node.dataset.section;
    if (key === 'session') {
      // Visible solo si hay sesión activa (lo decide loadHome).
      if (sections.session === false) node.hidden = true;
      continue;
    }
    node.hidden = sections[key] === false;
  }
  for (const [view, key] of Object.entries(TAB_BY_VIEW)) {
    const tab = document.querySelector(`.tab[data-view="${view}"]`);
    if (tab) tab.hidden = sections[key] === false;
    if (sections[key] === false && state.view === view) show('home');
  }
  // (acciones rápidas retiradas: la barra inferior ya navega)
  document.querySelectorAll('[data-goto]').forEach((btn) => {
    const view = btn.dataset.goto;
    btn.hidden = sections[TAB_BY_VIEW[view]] === false;
  });
}

let timer = null;

function startTimer(info) {
  if (timer) clearInterval(timer);
  const started = new Date(info.started_at).getTime();
  const rate = Number(info.rate_per_hour) || 0;
  const tick = () => {
    const elapsed = Math.max(0, Math.floor((Date.now() - started) / 1000));
    const h = Math.floor(elapsed / 3600);
    const m = Math.floor((elapsed % 3600) / 60);
    const s = elapsed % 60;
    $('#session-time').textContent = `${pad(h)}:${pad(m)}:${pad(s)}`;
    $('#session-cost').textContent = money(rate * elapsed / 3600);
  };
  tick();
  timer = setInterval(tick, 1000);
}

async function loadHome() {
  const me = await api('/me');
  state.client = me.client;
  $('#stat-balance').textContent = money(me.client.balance);
  $('#stat-points').textContent = String(me.client.points);
  const tierEl = $('#stat-tier');
  if (tierEl) tierEl.textContent = me.client.tier ? me.client.tier.toUpperCase() : '—';
  $('#stat-membership').textContent = me.client.membership_expires_at
    ? fmtDate(me.client.membership_expires_at) : 'Sin caducidad';

  const name = (me.client && (me.client.full_name || me.client.username)) || '';
  const firstName = name ? String(name).trim().split(' ')[0] : 'Hola';
  const hi = $('#hero-hi');
  if (hi) hi.textContent = name ? `Hola, ${firstName}` : 'Hola';
  const avatar = $('#hero-avatar');
  if (avatar) avatar.textContent = (firstName || '?').slice(0, 1).toUpperCase();
  const tierPill = $('#hero-tier');
  const tier = (me.client && me.client.tier) || '';
  if (tierPill) {
    tierPill.textContent = tier ? tier.toUpperCase() : 'CLIENTE';
    const sections = (state.cfg && state.cfg.sections) || {};
    tierPill.hidden = !tier || sections.tier === false;
  }
  const sub = $('#hero-sub');
  if (sub && state.cfg) {
    sub.textContent = (state.cfg.texts && state.cfg.texts.subtitle) || 'Bienvenido de nuevo';
  }

  const card = $('#session-card');
  if (me.session) {
    card.hidden = false;
    $('#session-station').textContent = me.session.station_name;
    startTimer(me.session);
  } else {
    card.hidden = true;
    if (timer) { clearInterval(timer); timer = null; }
  }

  const stations = state.stations.length ? state.stations : await api('/stations');
  state.stations = stations;
  const free = stations.filter((s) => s.status === 'available').length;
  const busy = stations.filter((s) => s.status === 'in_use' || s.status === 'paused').length;
  const summary = $('#summary');
  summary.replaceChildren();
  for (const [label, value, kind] of [
    ['Libres', free, 'pill--free'],
    ['Ocupadas', busy, 'pill--busy'],
    ['Total', stations.length, ''],
  ]) {
    const pill = document.createElement('span');
    pill.className = `pill${kind ? ' ' + kind : ''}`;
    pill.textContent = `${label}: ${value}`;
    summary.appendChild(pill);
  }
  const totalEl = $('#summary-total');
  if (totalEl) totalEl.textContent = `${stations.length} PCs`;
  const bar = $('#summary-bar');
  if (bar) {
    const pct = stations.length ? Math.round((free / stations.length) * 100) : 0;
    bar.style.width = `${Math.max(4, pct)}%`;
  }
}

function stationCard(station, { bookable = false } = {}) {
  const card = document.createElement('button');
  card.type = 'button';
  const kind = station.status === 'in_use' ? 'busy'
    : station.status === 'paused' ? 'paused'
    : station.status === 'available' ? 'free' : 'off';
  card.className = `station is-${kind}`;

  const head = document.createElement('div');
  head.className = 'station__row';
  const name = document.createElement('span');
  name.className = 'station__name';
  name.textContent = station.name;
  const status = document.createElement('span');
  status.className = 'status';
  const dot = document.createElement('i');
  status.append(dot, document.createTextNode(
    kind === 'busy' ? 'En uso' : kind === 'paused' ? 'Pausa' : kind === 'free' ? 'Libre' : 'Apagada'));
  head.append(name, status);

  const meta = document.createElement('span');
  meta.className = 'station__meta';
  const group = station.group_name ? `${station.group_name} · ` : '';
  meta.textContent = `${group}${money(station.rate_per_hour)}/h`;

  card.append(head, meta);
  if (kind === 'free') card.classList.add('is-bookable');
  if (kind === 'free') {
    const hint = document.createElement('span');
    hint.className = 'station__meta station__meta--action';
    hint.textContent = 'Tocá para apartar →';
    card.appendChild(hint);
  }
  if (kind === 'free') {
    card.addEventListener('click', () => {
      const select = $('#book-station');
      if (select) select.value = String(station.id);
      prefillBook(60);
      show('book');
      updateEstimate();
      loadReservations();
    });
  }
  return card;
}

async function loadStations() {
  state.stations = await api('/stations');
  const list = $('#station-list');
  list.replaceChildren(...state.stations.map((s) => stationCard(s)));
  const select = $('#book-station');
  select.replaceChildren();
  for (const station of state.stations) {
    const option = document.createElement('option');
    option.value = String(station.id);
    option.textContent = `${station.name}${station.status === 'available' ? '' : ' (ocupada)'}`;
    select.appendChild(option);
  }
  if (state.startStation) {
    select.value = String(state.startStation);
    state.startStation = '';
    prefillBook(60);
    updateEstimate();
  }
}

function prefillBook(minutes = 60) {
  const start = new Date();
  start.setMinutes(0, 0, 0);
  start.setHours(start.getHours() + 1);
  const end = new Date(start.getTime() + minutes * 60000);
  const toInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  $('#book-start').value = toInput(start);
  $('#book-end').value = toInput(end);
}


function updateEstimate() {
  const select = $('#book-station');
  const startEl = $('#book-start');
  const endEl = $('#book-end');
  if (!select || !startEl || !endEl) return;
  const station = state.stations.find((item) => String(item.id) === String(select.value));
  const rate = station ? Number(station.rate_per_hour) || 0 : 0;
  const start = new Date(startEl.value);
  const end = new Date(endEl.value);
  const minutes = Math.max(0, Math.round((end - start) / 60000));
  const hours = minutes / 60;
  const total = rate * hours;
  const perAmount = Number((state.cfg && state.cfg.points_per_amount) || 100) || 100;
  const rawPoints = perAmount > 0 ? total / perAmount : 0;
  const points = Math.round(rawPoints * 10) / 10;
  const pointsLabel = Number.isInteger(points) ? String(points) : points.toFixed(1);

  $('#book-rate').textContent = `${money(rate)}/h`;
  $('#book-hours').textContent = minutes >= 60
    ? `${(hours % 1 === 0 ? hours : hours.toFixed(1))} h`
    : `${minutes} min`;
  $('#book-total').textContent = money(total);
  $('#book-points').textContent = `${pointsLabel} pt${points === 1 ? '' : 's'}`;
  const note = $('#book-note');
  if (note) {
    note.textContent = station
      ? `Apartás ${station.name}. El apartado no se cobra ahora: se paga al usar la PC.`
      : 'Elegí una PC para ver el costo.';
  }
}

async function loadReservations() {
  const rows = await api('/reservations');
  const list = $('#book-list');
  list.replaceChildren();
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'Todavía no tenés apartados.';
    list.appendChild(empty);
    return;
  }
  for (const row of rows) {
    const item = document.createElement('article');
    item.className = 'item';
    const head = document.createElement('div');
    head.className = 'item__head';
    const title = document.createElement('span');
    title.className = 'item__title';
    title.textContent = row.station_name;
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = fmtDate(row.start_at);
    head.append(title, badge);
    const range = document.createElement('span');
    range.className = 'muted';
    range.textContent = `Hasta ${fmtDate(row.end_at)}`;
    const actions = document.createElement('div');
    actions.className = 'item__actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancelar';
    cancel.addEventListener('click', async () => {
      try {
        await api(`/reservations/${row.id}`, { method: 'DELETE' });
        await loadReservations();
      } catch (err) {
        $('#book-msg').textContent = err.message;
      }
    });
    actions.appendChild(cancel);
    item.append(head, range, actions);
    list.appendChild(item);
  }
}

async function submitBook(event) {
  event.preventDefault();
  const msg = $('#book-msg');
  msg.textContent = '';
  const payload = {
    station_id: Number($('#book-station').value),
    start_at: new Date($('#book-start').value).toISOString(),
    end_at: new Date($('#book-end').value).toISOString(),
    phone: $('#book-phone').value.trim(),
    notes: '',
  };
  try {
    await api('/reservations', { method: 'POST', body: JSON.stringify(payload) });
    msg.textContent = '¡Listo! Tu apartado quedó registrado.';
    await loadReservations();
  } catch (err) {
    msg.textContent = err.message || 'No se pudo apartar.';
  }
}

async function loadOrders() {
  const rows = await api('/orders');
  const list = $('#order-list');
  list.replaceChildren();
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'Sin pedidos todavía.';
    list.appendChild(empty);
    return;
  }
  for (const order of rows) {
    const item = document.createElement('article');
    item.className = 'item';
    const head = document.createElement('div');
    head.className = 'item__head';
    const title = document.createElement('span');
    title.className = 'item__title';
    title.textContent = money(order.total || 0);
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = order.status === 'paid' ? 'Pagado' : 'Pendiente';
    head.append(title, badge);
    const detail = document.createElement('span');
    detail.className = 'muted';
    const items = Array.isArray(order.items) ? order.items : [];
    detail.textContent = items.map((it) => `${it.qty || 1}× ${it.name || 'Producto'}`).join(' · ') || 'Pedido';
    item.append(head, detail);
    list.appendChild(item);
  }
}

async function loadPromos() {
  const data = await api('/promotions');
  const note = document.getElementById('points-note');
  if (note && state.cfg) {
    const value = Number(state.cfg.points_value || 0);
    note.textContent = `1 punto = ${money(value)} al canjearlo por saldo`;
  }
  const promos = $('#promo-list');
  promos.replaceChildren();
  if (!data.promotions.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'Sin promociones activas.';
    promos.appendChild(empty);
  }
  for (const promo of data.promotions) {
    const item = document.createElement('article');
    item.className = 'item';
    const head = document.createElement('div');
    head.className = 'item__head';
    const title = document.createElement('span');
    title.className = 'item__title';
    title.textContent = promo.title;
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = promo.discount_percent > 0 ? `-${promo.discount_percent}%`
      : promo.bonus_minutes > 0 ? `+${promo.bonus_minutes} min`
      : promo.bonus_balance > 0 ? `+${money(promo.bonus_balance)}` : 'Promo';
    head.append(title, badge);
    item.appendChild(head);
    if (promo.description) {
      const desc = document.createElement('span');
      desc.className = 'muted';
      desc.textContent = promo.description;
      item.appendChild(desc);
    }
    promos.appendChild(item);
  }

  const rewards = $('#reward-list');
  rewards.replaceChildren();
  if (!data.rewards.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'Sin canjes configurados.';
    rewards.appendChild(empty);
  }
  for (const reward of data.rewards) {
    const item = document.createElement('article');
    item.className = 'item';
    const head = document.createElement('div');
    head.className = 'item__head';
    const title = document.createElement('span');
    title.className = 'item__title';
    title.textContent = reward.name;
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = `${reward.points_cost} pts`;
    head.append(title, badge);
    item.appendChild(head);
    if (reward.description) {
      const desc = document.createElement('span');
      desc.className = 'muted';
      desc.textContent = reward.description;
      item.appendChild(desc);
    }
    const actions = document.createElement('div');
    actions.className = 'item__actions';
    const canjear = document.createElement('button');
    canjear.type = 'button';
    canjear.textContent = 'Canjear';
    canjear.addEventListener('click', async () => {
      canjear.disabled = true;
      try {
        const res = await api(`/rewards/${reward.id}/redeem`, { method: 'POST', body: '{}' });
        const msg = document.getElementById('promo-msg');
        if (msg) msg.textContent = `Canjeado: ${res.reward} · código ${res.code}. Mostralo en recepción.`;
        await loadHome();
        await loadPromos();
      } catch (err) {
        const msg = document.getElementById('promo-msg');
        if (msg) msg.textContent = err.message || 'No se pudo canjear.';
      } finally {
        canjear.disabled = false;
      }
    });
    actions.appendChild(canjear);
    item.appendChild(actions);
    rewards.appendChild(item);
  }

  // Mis canjes
  const redemptions = await api('/redemptions').catch(() => []);
  const mine = document.getElementById('redemption-list');
  if (mine) {
    mine.replaceChildren();
    if (!redemptions.length) {
      const empty = document.createElement('p');
      empty.className = 'soft';
      empty.textContent = 'Todavía no canjeaste premios.';
      mine.appendChild(empty);
    }
    for (const row of redemptions) {
      const item = document.createElement('article');
      item.className = 'item';
      const head = document.createElement('div');
      head.className = 'item__head';
      const title = document.createElement('span');
      title.className = 'item__title';
      title.textContent = row.reward_name || 'Premio';
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = row.status === 'delivered' ? 'Entregado'
        : row.status === 'cancelled' ? 'Cancelado' : 'Pendiente';
      head.append(title, badge);
      const meta = document.createElement('span');
      meta.className = 'station__meta';
      meta.textContent = `Código ${row.code} · ${row.points_spent} pts · ${fmtDate(row.created_at)}`;
      item.append(head, meta);
      mine.appendChild(item);
    }
  }
}

async function loadGames() {
  const rows = await api('/games');
  const list = $('#game-list');
  list.replaceChildren();
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'Todavía no jugaste con una cuenta del local.';
    list.appendChild(empty);
    return;
  }
  for (const game of rows) {
    const item = document.createElement('article');
    item.className = 'item';
    const head = document.createElement('div');
    head.className = 'item__head';
    const title = document.createElement('span');
    title.className = 'item__title';
    title.textContent = game.title || game.platform;
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = game.platform || 'Juego';
    head.append(title, badge);
    item.appendChild(head);
    const meta = document.createElement('span');
    meta.className = 'station__meta';
    const bits = [];
    if (game.username) bits.push(`cuenta ${game.username}`);
    if (game.station_name) bits.push(game.station_name);
    if (game.last_used) bits.push(fmtDate(game.last_used));
    if (game.plays) bits.push(`${game.plays} partida${game.plays === 1 ? '' : 's'}`);
    meta.textContent = bits.join(' · ');
    item.appendChild(meta);
    list.appendChild(item);
  }
}


async function loadNews() {
  const rows = await api('/news');
  const list = $('#news-list');
  if (!list) return;
  list.replaceChildren();
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'soft';
    empty.textContent = 'No hay avisos por ahora.';
    list.appendChild(empty);
    return;
  }
  for (const item of rows) {
    const card = document.createElement('article');
    card.className = 'item';
    const head = document.createElement('div');
    head.className = 'item__head';
    const title = document.createElement('span');
    title.className = 'item__title';
    title.textContent = item.title;
    head.appendChild(title);
    if (item.pinned) {
      const pin = document.createElement('span');
      pin.className = 'badge';
      pin.textContent = 'Fijado';
      head.appendChild(pin);
    }
    card.appendChild(head);
    if (item.body) {
      const body = document.createElement('span');
      body.className = 'soft';
      body.textContent = item.body;
      card.appendChild(body);
    }
    if (item.date) {
      const date = document.createElement('span');
      date.className = 'station__meta';
      date.textContent = fmtDate(item.date);
      card.appendChild(date);
    }
    list.appendChild(card);
  }
}

async function loadTopups() {
  const data = await api('/topups');
  const list = $('#topups-list');
  const total = $('#topups-total');
  if (!list) return;
  if (total) total.textContent = `Total: ${money(data.total)}`;
  list.replaceChildren();
  if (!data.items.length) {
    const empty = document.createElement('p');
    empty.className = 'soft';
    empty.textContent = 'Todavía no hiciste recargas.';
    list.appendChild(empty);
    return;
  }
  for (const row of data.items) {
    const item = document.createElement('article');
    item.className = 'item';
    const head = document.createElement('div');
    head.className = 'item__head';
    const amount = document.createElement('span');
    amount.className = 'item__title';
    amount.textContent = `+${money(row.amount)}`;
    const method = document.createElement('span');
    method.className = 'badge';
    method.textContent = row.method === 'card' ? 'Tarjeta' : row.method === 'transfer' ? 'Transferencia' : 'Efectivo';
    head.append(amount, method);
    const meta = document.createElement('span');
    meta.className = 'station__meta';
    meta.textContent = [row.description, fmtDate(row.date)].filter(Boolean).join(' · ');
    item.append(head, meta);
    list.appendChild(item);
  }
}

async function loadGamesTop() {
  const rows = await api('/games/top');
  const list = $('#games-top-list');
  if (!list) return;
  list.replaceChildren();
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'soft';
    empty.textContent = 'Todavía no hay partidas registradas.';
    list.appendChild(empty);
    return;
  }
  rows.forEach((row, index) => {
    const item = document.createElement('article');
    item.className = 'item';
    const head = document.createElement('div');
    head.className = 'item__head';
    const title = document.createElement('span');
    title.className = 'item__title';
    title.textContent = `${index + 1}. ${row.title}`;
    const plays = document.createElement('span');
    plays.className = 'badge';
    plays.textContent = `${row.plays} partida${row.plays === 1 ? '' : 's'}`;
    head.append(title, plays);
    const meta = document.createElement('span');
    meta.className = 'station__meta';
    meta.textContent = row.platform || '';
    item.append(head, meta);
    list.appendChild(item);
  });
}


async function uploadPhoto(file) {
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) {
    $('#profile-msg').textContent = 'La imagen supera los 5 MB.';
    return;
  }
  const form = new FormData();
  form.append('file', file);
  const msg = $('#profile-msg');
  msg.textContent = 'Subiendo foto…';
  try {
    const resp = await fetch(`${API}/me/avatar`, {
      method: 'POST',
      headers: state.token ? { Authorization: `Bearer ${state.token}` } : {},
      body: form,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.detail || `Error ${resp.status}`);
    paintPhoto();
    msg.textContent = 'Foto actualizada.';
  } catch (err) {
    msg.textContent = `No se pudo subir: ${err.message}`;
  }
}

function paintPhoto() {
  const img = $('#profile-avatar');
  const initials = $('#profile-initials');
  if (!img || !state.client) return;
  const url = `/api/clients/${state.client.id}/avatar?v=${Date.now()}`;
  img.onerror = () => { img.hidden = true; if (initials) initials.hidden = false; };
  img.onload = () => { img.hidden = false; if (initials) initials.hidden = true; };
  img.src = url;
}

function fillProfile() {
  const c = state.client || {};
  if ($('#profile-name')) $('#profile-name').value = c.full_name || '';
  if ($('#profile-email')) $('#profile-email').value = c.email || '';
  if ($('#profile-phone')) $('#profile-phone').value = c.phone || '';
  const initials = $('#profile-initials');
  if (initials) initials.textContent = ((c.full_name || c.username || '?').trim().slice(0, 1) || '?').toUpperCase();
  paintPhoto();
}

async function openProfile() {
  try {
    const me = await api('/me');
    state.client = me.client;
  } catch { /* usa el que haya */ }
  fillProfile();
  show('profile');
}

async function saveProfile() {
  const msg = $('#profile-msg');
  msg.textContent = '';
  const pass = $('#profile-pass').value;
  if (pass && pass.length < 6) { msg.textContent = 'La contraseña debe tener al menos 6 caracteres.'; return; }
  if (pass && pass !== $('#profile-pass2').value) { msg.textContent = 'Las contraseñas no coinciden.'; return; }
  const payload = {
    full_name: $('#profile-name').value.trim(),
    email: $('#profile-email').value.trim(),
    phone: $('#profile-phone').value.trim(),
  };
  if (pass) payload.password = pass;
  $('#profile-save').disabled = true;
  try {
    const res = await api('/me/profile', { method: 'PUT', body: JSON.stringify(payload) });
    state.client = { ...(state.client || {}), ...(res.client || {}) };
    $('#profile-pass').value = '';
    $('#profile-pass2').value = '';
    msg.textContent = 'Perfil guardado.';
    await loadHome();
  } catch (err) {
    msg.textContent = err.message || 'No se pudo guardar.';
  } finally {
    $('#profile-save').disabled = false;
  }
}

async function refreshAll() {
  try {
    await loadHome();
    await Promise.all([
      loadStations(), loadReservations(), loadOrders(), loadPromos(), loadGames(),
      loadNews(), loadTopups(), loadGamesTop(),
    ]);
  } catch (err) {
    if (String(err.message).includes('401') || String(err.message).toLowerCase().includes('token')) logout();
  }
}

function bind() {
  $('#login-btn').addEventListener('click', login);
  $('#login-pass').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') login(); });
  $('#logout').addEventListener('click', logout);
  $('#profile-open')?.addEventListener('click', () => void openProfile());
  $('#profile-back')?.addEventListener('click', () => show('home'));
  $('#profile-save')?.addEventListener('click', () => void saveProfile());
  $('#profile-photo-btn')?.addEventListener('click', () => $('#profile-file')?.click());
  $('#profile-file')?.addEventListener('change', () => {
    const file = $('#profile-file').files && $('#profile-file').files[0];
    if (file) void uploadPhoto(file);
    $('#profile-file').value = '';
  });
  $('#profile-photo-del')?.addEventListener('click', async () => {
    try {
      await fetch(`${API}/me/avatar`, { method: 'DELETE', headers: state.token ? { Authorization: `Bearer ${state.token}` } : {} });
      const img = $('#profile-avatar');
      const initials = $('#profile-initials');
      if (img) img.hidden = true;
      if (initials) initials.hidden = false;
      $('#profile-msg').textContent = 'Foto quitada.';
    } catch { /* sin foto */ }
  });
  $('#book-form').addEventListener('submit', submitBook);
  for (const el of ['#book-station', '#book-start', '#book-end']) {
    const node = $(el);
    if (node) node.addEventListener('change', updateEstimate);
  }
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      show(tab.dataset.view);
      if (tab.dataset.view === 'book') { loadReservations(); updateEstimate(); }
      if (tab.dataset.view === 'stations') loadStations();
      if (tab.dataset.view === 'cafe') loadOrders();
      if (tab.dataset.view === 'promos') loadPromos();
      if (tab.dataset.view === 'games') { loadGames(); loadGamesTop(); }
    });
  });
  // (acciones rápidas retiradas: la barra inferior ya navega)
  document.querySelectorAll('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const view = btn.dataset.goto;
      if (view === 'stations') await loadStations();
      if (view === 'book') await loadReservations();
      if (view === 'cafe') await loadOrders();
      if (view === 'promos') await loadPromos();
      show(view);
    });
  });
}

async function boot() {
  bind();
  try {
    const params = new URLSearchParams(location.search);
    const wanted = params.get('view');
    if (wanted && (TAB_BY_VIEW[wanted] || wanted === 'profile')) state.startView = wanted;
    const stationParam = params.get('station');
    if (stationParam) state.startStation = stationParam;
  } catch { /* sin URLSearchParams */ }
  // Acceso directo por enlace (#token=...) para QR o enlaces del local.
  const hashToken = (location.hash.match(/token=([^&]+)/) || [])[1];
  if (hashToken) {
    state.token = decodeURIComponent(hashToken);
    localStorage.setItem(TOKEN_KEY, state.token);
    history.replaceState(null, '', location.pathname);
  }
  await loadBranding();
  prefillBook(60);
  if (state.token) {
    try {
      await api('/me');
      loggedIn(true);
      await refreshAll();
      return;
    } catch { logout(); }
  }
  loggedIn(false);
  show('login');
}

boot();
