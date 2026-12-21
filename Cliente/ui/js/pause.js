// pause.js — pantalla de sesión pausada por el operador.
//
// El reloj está DETENIDO: se pinta el tiempo congelado que dejó el panel.
// Reanudar: PIN/contraseña + POST /stations/sessions/{id}/resume.
//
// NOTA DE CONTRATO: el backend NO valida ningún PIN en /resume (la ruta no
// recibe body y reanuda sin autenticación, igual que hacía el cliente viejo).
// Si la lockscreen guardó el PIN del cliente en ctx.session.user, acá se
// verifica en local antes de llamar; si no hay PIN persistido, solo el
// operador puede impedir la reanudación.

const PAUSE_HANDOFF_KEY = 'cliente_web:pause_snapshot';
const RESYNC_MS = 30_000;
const CALL_COOLDOWN_MS = 8_000;

/* ─────────────────────────────────────────────────────────── utilidades ── */

const pad2 = (n) => String(Math.max(0, Math.floor(n))).padStart(2, '0');

function fmtClock(totalSeconds) {
  const total = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  return `${pad2(Math.floor(total / 3600))}:${pad2(Math.floor((total % 3600) / 60))}:${pad2(total % 60)}`;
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

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function makeMoneyFormatter(cfg) {
  const nf = new Intl.NumberFormat('es-MX', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const cfgSymbol = toStr(cfg && cfg.currency_symbol).trim();
  const cfgCode = toStr(cfg && cfg.currency).trim().toUpperCase();
  let symbol = cfgSymbol || '$';
  if (!cfgSymbol && /^[A-Z]{3}$/.test(cfgCode)) {
    try {
      const parts = new Intl.NumberFormat('es-MX', {
        style: 'currency',
        currency: cfgCode,
        currencyDisplay: 'narrowSymbol',
      }).formatToParts(1234.5);
      const found = parts.find((p) => p.type === 'currency');
      if (found) symbol = found.value;
    } catch { /* código no soportado */ }
  }
  return (n) => `${symbol}${nf.format(round2(n))}`;
}

function localIsoNow() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** Mismo cálculo que panel.js / shared/billing.total_for_elapsed (solo estimación). */
function computeCost(snap, seconds) {
  if (!snap || snap.free) return 0;
  if (snap.billingMode === 'flat_rate') return round2(snap.flatRateAmount);
  const rate = toNum(snap.ratePerHour, 0);
  if (rate <= 0 || seconds <= 0) return 0;
  let secs = Math.max(0, Math.floor(seconds));
  const roundTo = Math.max(1, Math.floor(snap.roundToMinutes || 1));
  if (roundTo > 1) secs = Math.ceil(secs / (roundTo * 60)) * roundTo * 60;
  if (snap.minimumMinutes > 0) secs = Math.max(secs, snap.minimumMinutes * 60);
  return Math.max(round2((secs / 3600) * rate), round2(snap.minimumCharge || 0));
}

/** Acepta el snapshot normalizado del panel o el crudo del backend / host. */
function readSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const sessionId = toNum(firstOf(raw, ['session_id', 'sessionId']), 0);
  let clientId = toNum(firstOf(raw, ['client_id', 'clientId']), 0);
  // ctx.session.user es el CLIENTE de la lockscreen (sin session_id): su `id`.
  if (!clientId && !sessionId) clientId = toNum(firstOf(raw, ['id']), 0);
  return {
    sessionId: sessionId || null,
    stationId: toNum(firstOf(raw, ['station_id', 'stationId']), 0) || null,
    stationName: toStr(firstOf(raw, ['station_name', 'stationName'])),
    clientId: clientId || null,
    clientName: toStr(firstOf(raw, ['client_name', 'clientName', 'username'])),
    fullName: toStr(firstOf(raw, ['client_full_name', 'clientFullName', 'full_name', 'name'])),
    tier: toStr(firstOf(raw, ['client_tier', 'tier'])).toLowerCase(),
    status: toStr(firstOf(raw, ['status'])).toLowerCase() || 'paused',
    elapsedSeconds: Math.max(0, Math.floor(toNum(firstOf(raw, [
      'elapsed_seconds', 'elapsedSeconds', 'total_seconds', 'totalSeconds',
    ]), 0))),
    ratePerHour: toNum(firstOf(raw, ['rate_per_hour', 'ratePerHour', 'rate']), 0),
    free: Boolean(firstOf(raw, ['free', 'is_free'])),
    billingMode: toStr(firstOf(raw, ['billing_mode'])).toLowerCase() || 'hourly',
    flatRateAmount: toNum(firstOf(raw, ['flat_rate_amount']), 0),
    roundToMinutes: Math.max(1, Math.floor(toNum(firstOf(raw, ['round_to_minutes']), 1))),
    minimumMinutes: Math.max(0, Math.floor(toNum(firstOf(raw, ['minimum_minutes']), 0))),
    minimumCharge: toNum(firstOf(raw, ['minimum_charge']), 0),
  };
}

function readHandoff() {
  try {
    const raw = sessionStorage.getItem(PAUSE_HANDOFF_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function clearHandoff() {
  try { sessionStorage.removeItem(PAUSE_HANDOFF_KEY); } catch { /* nada */ }
}

/* ──────────────────────────────────────────────────────────── montar ── */

export async function mount(root, ctx) {
  const refs = {
    clock: root.querySelector('#pz-clock'),
    user: root.querySelector('#pz-user'),
    station: root.querySelector('#pz-station'),
    cost: root.querySelector('#pz-cost'),
    form: root.querySelector('#pz-form'),
    pin: root.querySelector('#pz-pin'),
    error: root.querySelector('#pz-error'),
    resume: root.querySelector('#pz-resume'),
    call: root.querySelector('#pz-call'),
    hint: root.querySelector('#pz-hint'),
  };

  const state = {
    cfg: {},
    snap: null,
    money: makeMoneyFormatter({}),
    busy: false,
    calling: false,
    disposed: false,
    unsubs: [],
    listeners: [],
    resyncTimer: 0,
    resyncDebounce: 0,
    callTimer: 0,
  };

  function on(elem, type, handler, options) {
    if (!elem) return;
    elem.addEventListener(type, handler, options);
    state.listeners.push(() => elem.removeEventListener(type, handler, options));
  }

  function setText(elem, value) {
    if (elem) elem.textContent = value === undefined || value === null ? '' : String(value);
  }

  function setError(message) {
    setText(refs.error, message || '');
  }

  function stationId() {
    const cfgStation = ctx.config && ctx.config.station;
    return toNum(cfgStation && cfgStation.id, 0) || toNum(state.snap && state.snap.stationId, 0);
  }

  /**
   * PIN esperado. La lockscreen NO guarda el PIN en ctx.session.user (lo
   * sanea), así que si hace falta se consulta GET /clients/{id} (ClientResponse
   * incluye `pin`). Si no se puede leer, se permite reanudar: el backend
   * tampoco valida PIN en /resume (ver nota de contrato al inicio).
   */
  async function resolveExpectedPin() {
    const user = ctx.session.user;
    if (!user || typeof user !== 'object') return '';
    const local = toStr(user.pin || user.password).trim();
    if (local) return local;

    const clientIdFromUser = toNum(firstOf(user, ['id', 'client_id']), 0);
    if (!clientIdFromUser) return '';
    try {
      const client = await ctx.api.get(`/clients/${clientIdFromUser}`);
      return toStr(client && client.pin).trim();
    } catch {
      return '';
    }
  }

  function clearError() {
    setError('');
  }

  function paint() {
    const snap = state.snap;
    if (!snap) return;
    setText(refs.clock, fmtClock(snap.elapsedSeconds));
    setText(refs.user, snap.fullName || snap.clientName || 'Cliente');
    setText(refs.station, snap.stationName || (ctx.config && ctx.config.station && ctx.config.station.name) || 'PC');
    const cost = computeCost(snap, snap.elapsedSeconds);
    setText(refs.cost, snap.free ? 'Cortesía' : state.money(cost));
  }

  async function loadConfig() {
    try {
      const cfg = await ctx.api.get('/config/');
      return cfg && typeof cfg === 'object' ? cfg : {};
    } catch {
      return {};
    }
  }

  async function fetchActiveSnapshot() {
    const handoff = readSnapshot(readHandoff());
    const persisted = readSnapshot(ctx.session.user);
    const sid = (handoff && handoff.sessionId) || (persisted && persisted.sessionId) || null;
    const mine = stationId();

    try {
      const list = await ctx.api.get('/dashboard/active-sessions');
      const arr = Array.isArray(list) ? list : [];
      let hit = null;
      if (sid) hit = arr.find((item) => toNum(item && item.session_id, -1) === sid) || null;
      if (!hit && mine) hit = arr.find((item) => toNum(item && item.station_id, -1) === mine) || null;
      return { ok: true, snap: readSnapshot(hit) };
    } catch {
      // Sin red: se conserva lo que ya está pintado (no se degrada el reloj).
      return { ok: false, snap: null };
    }
  }

  function goPanel() {
    if (state.disposed) return;
    state.disposed = true;
    clearHandoff();
    ctx.ui.screen('panel');
  }

  async function goLockscreen(reason) {
    if (state.disposed) return;
    state.disposed = true;
    clearHandoff();
    try { await ctx.session.clear(); } catch { /* host caído */ }
    if (reason) ctx.ui.toast(reason, 'info');
    ctx.ui.screen('lockscreen');
  }

  /* ── reanudar ────────────────────────────────────────────────────────── */

  function setBusy(busy) {
    state.busy = busy;
    if (refs.resume) {
      refs.resume.disabled = busy;
      setText(refs.resume, busy ? 'Reanudando…' : 'Reanudar sesión');
    }
  }

  async function doResume(event) {
    if (event) event.preventDefault();
    if (state.busy || state.disposed) return;

    const pin = refs.pin ? refs.pin.value.trim() : '';
    const sessionId = state.snap && state.snap.sessionId;
    if (!sessionId) {
      setError('No hay una sesión pausada para reanudar.');
      return;
    }

    setBusy(true);
    setError('');
    try {
      // Verificación del PIN: primero local (si ctx.session.user lo tuviera) y
      // si no, GET /clients/{id} (ClientResponse incluye pin). Si no se puede
      // leer, se deja pasar: /resume no valida PIN en el backend actual.
      const expected = await resolveExpectedPin();
      if (expected && pin !== expected) {
        setBusy(false);
        setError('El PIN no coincide con tu sesión. Inténtalo de nuevo.');
        if (refs.pin) { refs.pin.focus(); refs.pin.select(); }
        return;
      }

      // El endpoint no declara body; se manda el PIN igual para un futuro backend
      // que sí lo valide (FastAPI lo ignora hoy) y se documenta en el reporte.
      await ctx.api.post(`/stations/sessions/${sessionId}/resume`, pin ? { pin } : undefined);
    } catch (err) {
      setBusy(false);
      const status = err && err.status;
      const detail = toStr(err && (err.detail || err.message));

      // Puede que el operador la haya reanudado en paralelo: reintentar el estado.
      const fresh = await fetchActiveSnapshot();
      if (fresh.snap && fresh.snap.status !== 'paused') {
        ctx.ui.toast('La sesión ya estaba reanudada.', 'ok');
        goPanel();
        return;
      }
      if (status === 404) {
        setError('La sesión ya no está pausada. Vuelve a iniciar sesión.');
      } else if (!status || status === 502 || status === 503) {
        setError('Sin conexión con el servidor. Pide al operador que reanude la sesión.');
      } else {
        setError(`No se pudo reanudar la sesión${detail ? `: ${detail}` : '.'}`);
      }
      return;
    }
    setBusy(false);
    ctx.ui.toast('Sesión reanudada. ¡Bienvenido de vuelta!', 'ok');
    goPanel();
  }

  /* ── llamar al operador ──────────────────────────────────────────────── */

  async function callOperator() {
    if (state.calling || state.disposed) return;
    state.calling = true;
    if (refs.call) refs.call.disabled = true;

    const snap = state.snap || readSnapshot(ctx.session.user) || {};
    const name = snap.fullName || snap.clientName || 'Cliente';
    const text = 'Solicito asistencia del operador: la sesión está pausada.';

    try {
      // El único canal real de avisos al operador hoy es chat_messages_json
      // (mecanismo legacy compartido con el panel de notificaciones del admin).
      const cfg = await ctx.api.get('/config/');
      let messages = [];
      try {
        messages = JSON.parse((cfg && cfg.chat_messages_json) || '[]');
      } catch {
        messages = [];
      }
      if (!Array.isArray(messages)) messages = [];
      messages.push({
        id: `chat-${Date.now()}`,
        channel: 'cashier',
        sender: name,
        sender_role: 'client',
        sender_client_id: snap.clientId || undefined,
        client_id: snap.clientId || undefined,
        client_tier: snap.tier || undefined,
        station_name: snap.stationName || (ctx.config && ctx.config.station && ctx.config.station.name) || '',
        text,
        created_at: localIsoNow(),
        read_by_admin: false,
      });
      await ctx.api.post('/config/bulk', {
        items: { chat_messages_json: JSON.stringify(messages.slice(-300)) },
      });
      ctx.ui.toast('Aviso enviado al operador.', 'ok');
      setError('');
    } catch {
      ctx.ui.toast('No se pudo avisar al operador. Intenta de nuevo.', 'err');
    } finally {
      clearTimeout(state.callTimer);
      state.callTimer = setTimeout(() => {
        state.calling = false;
        if (refs.call && !state.disposed) refs.call.disabled = false;
      }, CALL_COOLDOWN_MS);
    }
  }

  /* ── suscripciones WS ────────────────────────────────────────────────── */

  function owns(message) {
    const msgStation = toNum(firstOf(message || {}, ['station_id', 'stationId']), 0);
    const mine = stationId();
    if (msgStation && mine && msgStation !== mine) return false;
    const msgSession = toNum(firstOf(message || {}, ['session_id', 'sessionId']), 0);
    const mySession = state.snap && state.snap.sessionId;
    if (msgSession && mySession && msgSession !== mySession) return false;
    return true;
  }

  function subscribe() {
    const add = (type, handler) => {
      try { state.unsubs.push(ctx.realtime.on(type, handler)); } catch { /* WS caído */ }
    };
    add('session_resumed', (msg) => {
      if (owns(msg)) goPanel();
    });
    add('session_updated', (msg) => {
      if (!owns(msg)) return;
      clearTimeout(state.resyncDebounce);
      state.resyncDebounce = setTimeout(() => { void refresh(); }, 400);
    });
    add('session_ended', (msg) => {
      if (owns(msg)) void goLockscreen('La sesión terminó. Vuelve a iniciar sesión.');
    });
  }

  async function refresh() {
    if (state.disposed) return;
    const result = await fetchActiveSnapshot();
    if (state.disposed) return;
    if (result.snap) {
      state.snap = result.snap;
      paint();
      if (result.ok && result.snap.status !== 'paused') goPanel();
      return;
    }
    if (result.ok && state.snap) {
      await goLockscreen('La sesión terminó. Vuelve a iniciar sesión.');
    }
  }

  /* ── arranque ────────────────────────────────────────────────────────── */

  state.cfg = await loadConfig();
  state.money = makeMoneyFormatter(state.cfg);

  let snap = readSnapshot(readHandoff()) || readSnapshot(ctx.session.user);
  if (!snap || !snap.sessionId) {
    const result = await fetchActiveSnapshot();
    snap = result.snap || snap;
  }

  if (!snap) {
    ctx.ui.toast('No hay una sesión pausada en esta PC.', 'err');
    await goLockscreen('');
    return function cleanup() { /* nada montado */ };
  }

  state.snap = snap;
  paint();

  if (snap.status !== 'paused') {
    // El aviso WS de pausa puede adelantarse al estado HTTP: se confirma contra
    // el servidor antes de rebotar al panel (evita el ping-pong de pantallas).
    const result = await fetchActiveSnapshot();
    if (result.ok && result.snap) {
      if (result.snap.status !== 'paused') {
        goPanel();
        return function cleanup() { /* derivó a panel */ };
      }
      state.snap = result.snap;
      paint();
    } else if (snap.sessionId) {
      goPanel();
      return function cleanup() { /* derivó a panel */ };
    } else {
      ctx.ui.toast('No hay una sesión pausada en esta PC.', 'err');
      await goLockscreen('');
      return function cleanup() { /* nada montado */ };
    }
  }

  const expected = await resolveExpectedPin();
  if (refs.hint) {
    setText(
      refs.hint,
      expected
        ? 'El operador también puede reanudar la sesión desde el mostrador.'
        : 'Sin PIN guardado en esta sesión: el operador controla la reanudación.',
    );
  }

  on(refs.form, 'submit', doResume);
  on(refs.call, 'click', () => { void callOperator(); });
  if (refs.pin) {
    // Foco inicial en el campo principal (contrato §3/§7).
    setTimeout(() => {
      if (!state.disposed && refs.pin) refs.pin.focus();
    }, 60);
  }

  state.resyncTimer = setInterval(() => { void refresh(); }, RESYNC_MS);
  subscribe();
  void refresh(); // confirma estado real y detecta reanudación remota

  return function cleanup() {
    state.disposed = true;
    clearInterval(state.resyncTimer);
    clearTimeout(state.resyncDebounce);
    clearTimeout(state.callTimer);
    for (const off of state.unsubs) {
      try { off(); } catch { /* ya desuscripto */ }
    }
    state.unsubs.length = 0;
    for (const remove of state.listeners) {
      try { remove(); } catch { /* nodo destruido */ }
    }
    state.listeners.length = 0;
  };
}
