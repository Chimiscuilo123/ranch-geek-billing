// panel.js — pantalla de sesión activa del cliente.
//
// Diseño clave (contrato §3/§4/§8):
//   • El reloj y el costo estimado se calculan EN LOCAL cada segundo con un único
//     setInterval; no se hace ninguna petición por tick.
//   • La única red periódica es la resincronización cada 30 s (y ante eventos del
//     WS: session_updated / station_updated / session_ended / pause_requested…).
//   • La fuente de verdad es HTTP: el WS solo avisa "algo cambió"; jamás se usa
//     el payload para calcular dinero (contrato §8).
//   • Todo texto dinámico se escribe con textContent (nunca innerHTML con datos).

import * as chatDialog from './dialogs/chat.js';
import * as supportChat from './dialogs/support_chat.js';
import * as cafeteriaDialog from './dialogs/cafeteria.js';
import * as printDialog from './dialogs/print.js';
import * as gamesDialog from './dialogs/games.js';

export const id = 'panel';

const TICK_MS = 1000;                 // solo DOM local, sin red
const RESYNC_MS = 30_000;             // resincronización con el servidor
const NATIVE_STATUS_MS = 10_000;      // /native/status (soporte remoto)
const NOTICE_LIMIT = 24;
const PAUSE_HANDOFF_KEY = 'cliente_web:pause_snapshot';
const NOTICE_READ_KEY = 'cliente_web:notices_read';

/* ─────────────────────────────────────────────────────────── utilidades ── */

const pad2 = (n) => String(Math.max(0, Math.floor(n))).padStart(2, '0');

function fmtClock(totalSeconds) {
  const total = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
}

function toNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toStr(value) {
  if (value === undefined || value === null) return '';
  return String(value);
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

/** Formato de dinero con Intl.NumberFormat('es-MX'); la moneda sale de config. */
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
    } catch { /* código no soportado: se queda el $ */ }
  }
  return (n) => `${symbol}${nf.format(round2(n))}`;
}

function loadReadIds() {
  try {
    const raw = sessionStorage.getItem(NOTICE_READ_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch {
    return new Set();
  }
}

function saveReadIds(set) {
  try {
    sessionStorage.setItem(NOTICE_READ_KEY, JSON.stringify([...set].slice(-200)));
  } catch { /* sin sessionStorage: solo se pierde el estado de leído */ }
}

/* ─────────────────────────────────────────── normalización del snapshot ── */

/**
 * Acepta tanto el snapshot del backend (build_live_session_snapshot) como el
 * objeto que la lockscreen guarde en ctx.session (más laxo, con alias).
 */
/** Normaliza reglas [{type:"cada"|"hasta", minutes, amount}] (acepta JSON string). */
function normalizeBillingRules(raw) {
  let list = raw;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { list = []; }
  }
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const typeRaw = toStr(item.type ?? item.kind).toLowerCase();
    const type = (typeRaw === 'cada' || typeRaw === 'every' || typeRaw === 'each') ? 'cada'
      : (typeRaw === 'hasta' || typeRaw === 'until' || typeRaw === 'up_to') ? 'hasta'
        : '';
    const minutes = Math.max(0, toNum(item.minutes ?? item.min, 0));
    const amount = Math.max(0, toNum(item.amount ?? item.price ?? item.cost, 0));
    if (!type || minutes <= 0) continue;
    out.push({ type, minutes, amount: round2(amount) });
  }
  return out;
}

function normalizeSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const nestedSession = raw.session && typeof raw.session === 'object' ? raw.session : null;
  const nestedClient = raw.client && typeof raw.client === 'object' ? raw.client : null;
  const src = nestedSession ? { ...raw, ...nestedSession } : raw;

  const statusRaw = toStr(firstOf(src, ['status', 'session_status'])).toLowerCase();
  if (statusRaw === 'completed' || statusRaw === 'cancelled') return null;

  const status = statusRaw === 'paused' ? 'paused' : 'active';

  let elapsed = Math.max(
    0,
    Math.floor(toNum(firstOf(src, [
      'elapsed_seconds', 'display_total_seconds', 'total_seconds', 'elapsed',
    ]), 0)),
  );

  const sessionId = toNum(firstOf(src, ['session_id', 'sessionId', 'id_session']), 0);
  const stationId = toNum(firstOf(src, ['station_id', 'stationId']), 0);
  // ctx.session.user es solo el CLIENTE (la lockscreen lo deja así), no el
  // snapshot de la sesión: si no hay session_id, un `id` suelto es el client_id.
  let clientId = toNum(firstOf(src, ['client_id', 'clientId']), 0);
  if (!clientId) {
    clientId = toNum(nestedClient && firstOf(nestedClient, ['id', 'client_id']), 0);
  }
  if (!clientId && !sessionId) {
    clientId = toNum(firstOf(src, ['id']), 0);
  }

  // Sin elapsed del servidor, se estima desde started_at (último recurso).
  if (!elapsed) {
    const startedAt = toStr(firstOf(src, ['started_at', 'startedAt']));
    const startedMs = Date.parse(startedAt);
    if (Number.isFinite(startedMs)) {
      elapsed = Math.max(0, Math.floor((Date.now() - startedMs) / 1000));
    }
  }

  const pickClient = (keys) => firstOf(nestedClient || {}, keys);
  const balanceRaw = firstOf(src, ['client_balance', 'balance']);
  const pointsRaw = firstOf(src, ['client_points', 'points']);

  return {
    sessionId: sessionId || null,
    stationId: stationId || null,
    stationName: toStr(firstOf(src, ['station_name', 'stationName'])),
    clientId: clientId || null,
    clientName: toStr(firstOf(src, ['client_name', 'clientName', 'username'])),
    fullName: toStr(firstOf(src, ['client_full_name', 'clientFullName', 'full_name', 'name'])) ||
      toStr(pickClient(['full_name', 'name'])),
    tier: toStr(firstOf(src, ['client_tier', 'tier']) || pickClient(['tier'])).toLowerCase(),
    tierLabel: toStr(firstOf(src, ['client_tier_label', 'tier_label', 'tierLabel'])),
    avatarPath: toStr(firstOf(src, ['client_avatar_path', 'avatar_path']) || pickClient(['avatar_path'])),
    balance: balanceRaw !== undefined ? toNum(balanceRaw, 0) : toNum(pickClient(['balance']), 0),
    points: pointsRaw !== undefined ? toNum(pointsRaw, 0) : toNum(pickClient(['points']), 0),
    status,
    elapsedSeconds: elapsed,
    ratePerHour: toNum(firstOf(src, ['rate_per_hour', 'ratePerHour', 'rate']), 0),
    free: Boolean(firstOf(src, ['free', 'is_free'])) ||
      toStr(firstOf(src, ['session_mode'])).toLowerCase() === 'free' ||
      toStr(firstOf(src, ['session_mode'])).toLowerCase() === 'staff',
    billingMode: toStr(firstOf(src, ['billing_mode'])).toLowerCase() || 'hourly',
    flatRateAmount: toNum(firstOf(src, ['flat_rate_amount']), 0),
    sessionMode: toStr(firstOf(src, ['session_mode'])).toLowerCase(),
    minutesLimit: toNum(firstOf(src, ['minutes_limit', 'minutesLimit']), 0),
    moneyLimit: toNum(firstOf(src, ['money_limit', 'moneyLimit']), 0),
    roundToMinutes: Math.max(1, Math.floor(toNum(firstOf(src, ['round_to_minutes']), 1))),
    minimumMinutes: Math.max(0, Math.floor(toNum(firstOf(src, ['minimum_minutes']), 0))),
    minimumCharge: toNum(firstOf(src, ['minimum_charge']), 0),
    // Tarifador por bloques fijos + tolerancia (0/0 = comportamiento anterior).
    toleranceMinutes: Math.max(0, toNum(firstOf(src, [
      'tolerance_minutes', 'toleranceMinutes', 'tolerance_min', 'tolerance',
    ]), 0)),
    billingBlockMinutes: Math.max(0, Math.floor(toNum(firstOf(src, [
      'billing_block_minutes', 'billingBlockMinutes', 'block_minutes', 'billingBlock',
    ]), 0))),
    // Motor por reglas (Cada/Hasta + ciclo + mínimo), opcional.
    billingEngine: toStr(firstOf(src, ['billing_engine', 'billingEngine'])).trim().toLowerCase(),
    billingRules: normalizeBillingRules(firstOf(src, [
      'billing_rules', 'billingRules', 'billing_rules_json',
    ])),
    billingCycleMinutes: Math.max(0, toNum(firstOf(src, [
      'billing_cycle_minutes', 'billingCycleMinutes', 'billing_cycle',
    ]), 0)),
    billingMinimumCharge: Math.max(0, toNum(firstOf(src, [
      'billing_minimum_charge', 'billingMinimumCharge', 'billing_minimum',
    ]), 0)),
    // Costo que calculó el servidor para el elapsed del snapshot: se usa para
    // calibrar el caso borde del ciclo exacto (ver rulesZeroRestTier).
    serverCost: (() => {
      const rawCost = firstOf(src, ['display_total_cost', 'total_cost', 'totalCost']);
      return rawCost === undefined ? null : toNum(rawCost, 0);
    })(),
  };
}

/** Tarifa local: replica exacta de shared/billing.total_for_elapsed (es solo estimación). */
function computeCost(snap, seconds) {
  if (!snap || snap.free) return 0;
  if (snap.billingMode === 'flat_rate') return round2(snap.flatRateAmount);
  const rate = toNum(snap.ratePerHour, 0);
  if (rate <= 0 || seconds <= 0) return 0;

  let secs = Math.max(0, Math.floor(seconds));
  const roundTo = Math.max(1, Math.floor(snap.roundToMinutes || 1));
  if (roundTo > 1) secs = Math.ceil(secs / (roundTo * 60)) * roundTo * 60;
  const minimumMinutes = Math.max(0, Math.floor(snap.minimumMinutes || 0));
  if (minimumMinutes > 0) secs = Math.max(secs, minimumMinutes * 60);

  const total = round2((secs / 3600) * rate);
  return Math.max(total, round2(snap.minimumCharge || 0));
}

/** Minutos con formato corto: "4" o "2.5". */
function fmtMinutes(value) {
  const n = Number(value) || 0;
  if (!Number.isFinite(n)) return '0';
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/**
 * Motor de cobro por REGLAS (misma fórmula que el backend, task-57):
 *   billable = max(0, elapsed - tolerancia*60).
 *   - primera regla "cada": bloques = ceil(billable/(minutes*60)); total = bloques*amount.
 *   - reglas "hasta" (orden asc): con ciclo>0 → ciclos = billable//(ciclo*60),
 *     resto = billable%(ciclo*60); total = ciclos*importe_último + importe del
 *     tramo que alcanza el resto (o el último si se pasa). Con ciclo==0 →
 *     importe del tramo que alcanza billable (o el último si se pasa).
 *   - total = max(total, cobro mínimo), redondeado a 2.
 * "resto 0": la fórmula documentada agrega el primer tramo; si el snapshot trae
 * el total del servidor se calibra (rulesZeroRestTier) para no divergir.
 */
function computeRulesTotal(snap, billableSeconds, zeroRestTier) {
  const rules = Array.isArray(snap && snap.billingRules) ? snap.billingRules : [];
  if (!rules.length) return null;
  const billable = Math.max(0, toNum(billableSeconds, 0));
  const minimum = round2(Math.max(0, toNum(snap.billingMinimumCharge, 0)));
  const minimumAppliedLater = (rawTotal) => round2(Math.max(rawTotal, minimum));

  if (billable <= 0) {
    return { kind: 'zero', rawTotal: 0, total: 0, minimum, minimumApplied: false };
  }

  if (rules[0].type === 'cada') {
    const rule = rules[0];
    const spanSec = Math.max(1, toNum(rule.minutes, 0) * 60);
    const blocks = Math.ceil(billable / spanSec);
    const rawTotal = round2(blocks * toNum(rule.amount, 0));
    const total = minimumAppliedLater(rawTotal);
    return {
      kind: 'cada', blocks, amount: rule.amount, rawTotal, total,
      minimum, minimumApplied: total > rawTotal,
    };
  }

  const tiers = rules
    .filter((rule) => rule.type === 'hasta' && rule.minutes > 0)
    .slice()
    .sort((a, b) => a.minutes - b.minutes);
  if (!tiers.length) return null;
  const last = tiers[tiers.length - 1];
  const tierFor = (restSec) => {
    for (const tier of tiers) {
      if (restSec <= tier.minutes * 60) return tier;
    }
    return last;
  };

  const cycleSec = Math.max(0, toNum(snap.billingCycleMinutes, 0) * 60);
  let cycles = 0;
  let rest = billable;
  let tier = null;
  let rawTotal = 0;

  if (cycleSec > 0) {
    cycles = Math.floor(billable / cycleSec);
    rest = billable - cycles * cycleSec;
    rawTotal = round2(cycles * toNum(last.amount, 0));
    if (rest > 0 || zeroRestTier) {
      tier = tierFor(rest);
      rawTotal = round2(rawTotal + toNum(tier.amount, 0));
    }
  } else {
    tier = tierFor(billable);
    rawTotal = round2(toNum(tier.amount, 0));
  }

  const total = minimumAppliedLater(rawTotal);
  return {
    kind: 'hasta',
    cycles,
    rest,
    tier: tier ? { minutes: tier.minutes, amount: tier.amount } : null,
    lastAmount: last.amount,
    cycleSec,
    rawTotal,
    total,
    minimum,
    minimumApplied: total > rawTotal,
  };
}

/**
 * Desempate del borde "resto == 0" (solo aplica a "hasta" con ciclo): se
 * recalcula el costo del ELAPSED DEL SNAPSHOT con y sin el primer tramo y se
 * compara con `total_cost` que ya calculó el servidor. Si no hay dato, se usa
 * la fórmula literal documentada (con tramo).
 */
function rulesZeroRestTier(snap) {
  const serverCost = snap && snap.serverCost;
  if (serverCost === null || serverCost === undefined || !Number.isFinite(Number(serverCost))) return true;
  const snapshotElapsed = Math.max(0, toNum(snap.elapsedSeconds, 0));
  const toleranceSec = Math.max(0, toNum(snap.toleranceMinutes, 0)) * 60;
  const billableAtSnapshot = Math.max(0, snapshotElapsed - toleranceSec);
  const target = round2(serverCost);
  const withTier = computeRulesTotal(snap, billableAtSnapshot, true);
  const withoutTier = computeRulesTotal(snap, billableAtSnapshot, false);
  if (withTier && round2(withTier.total) === target) return true;
  if (withoutTier && round2(withoutTier.total) === target) return false;
  return true;
}

/** Texto explicativo del cobro por reglas (para el hint del costo). */
function rulesHint(result, moneyFn) {
  if (!result || !(result.total > 0)) return '';
  if (result.kind === 'cada') {
    const label = result.blocks === 1 ? 'bloque' : 'bloques';
    const base = `${result.blocks} ${label} × ${moneyFn(result.amount)}`;
    return result.minimumApplied ? `${base} · mínimo ${moneyFn(result.minimum)}` : base;
  }
  if (result.kind === 'hasta') {
    if (result.cycleSec > 0) {
      let text = `ciclo ${result.cycles} × ${moneyFn(result.lastAmount)}`;
      if (result.rest > 0 && result.tier) {
        text += ` + tramo ${fmtMinutes(result.tier.minutes)} min`;
      }
      if (result.minimumApplied) text += ` · mínimo ${moneyFn(result.minimum)}`;
      return text;
    }
    if (result.tier) {
      const base = `tramo hasta ${fmtMinutes(result.tier.minutes)} min`;
      return result.minimumApplied ? `${base} · mínimo ${moneyFn(result.minimum)}` : base;
    }
  }
  return '';
}

/* ── pedidos de cafetería del cliente ────────────────────────────────────── */

const ORDERS_KEY = 'cafeteria_orders_json';
const CHAT_MESSAGES_KEY = 'chat_messages_json';
const CLIENT_ORDERS_LIMIT = 6;
const CLIENT_ORDERS_POLL_MS = 15_000;

const ORDER_FLAG_KEYS_CANCEL = ['cafeteria_allow_client_cancel', 'client_can_cancel_orders', 'cafeteria_client_can_cancel'];

function isTruthyFlag(value) {
  if (value === true) return true;
  if (value === false || value === undefined || value === null) return false;
  const text = String(value).trim().toLowerCase();
  return text === '1' || text === 'true' || text === 'yes' || text === 'si' || text === 'sí' || text === 'on';
}

function ordersAllowClientCancel(cfg) {
  const map = cfg && typeof cfg === 'object' ? cfg : {};
  return ORDER_FLAG_KEYS_CANCEL.some((key) => isTruthyFlag(map[key]));
}

/** Estado del pedido normalizado (tolera variantes del admin y del cliente viejo). */
function normalizeOrderStatus(raw) {
  const value = toStr(raw).trim().toLowerCase();
  if (value === 'paid' || value === 'pagado' || value === 'cobrado' || value === 'completed') return 'paid';
  if (value === 'cancelled' || value === 'canceled' || value === 'cancelado') return 'cancelled';
  if (value === 'ready' || value === 'listo') return 'ready';
  if (value === 'delivered' || value === 'entregado') return 'delivered';
  if (value === 'preparing' || value === 'in_progress' || value === 'preparando') return 'preparing';
  return 'pending';
}

function orderPaymentLabel(method) {
  const value = toStr(method).trim().toLowerCase();
  if (value === 'cash' || value === 'efectivo') return 'efectivo';
  if (value === 'card' || value === 'tarjeta') return 'tarjeta';
  if (value === 'wallet' || value === 'saldo') return 'saldo';
  if (value === 'transfer' || value === 'transferencia') return 'transferencia';
  return '';
}

function orderTimestamp(value) {
  const text = toStr(value).trim();
  if (!text) return 0;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : 0;
}

/** JSON array tolerante (string del config o array ya parseado). */
function parseArrayLoose(raw) {
  if (Array.isArray(raw)) return raw;
  const text = toStr(raw).trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Filtra y normaliza los pedidos que le pertenecen a ESTA sesión:
 * por client_id, por session_id o (pedido público) por estación.
 */
function normalizeClientOrders(rawList, context) {
  const info = context && typeof context === 'object' ? context : {};
  const clientId = toNum(info.clientId, 0);
  const sessionId = toNum(info.sessionId, 0);
  const stationId = toNum(info.stationId, 0);
  const stationName = toStr(info.stationName).trim().toLowerCase();
  const out = [];

  for (const raw of Array.isArray(rawList) ? rawList : []) {
    if (!raw || typeof raw !== 'object') continue;
    const id = toStr(raw.id ?? raw.order_id ?? '').trim();
    if (!id) continue;

    const orderClientId = toNum(raw.client_id ?? raw.clientId, 0);
    const orderSessionId = toNum(raw.session_id ?? raw.sessionId, 0);
    const orderStationId = toNum(raw.station_id ?? raw.stationId, 0);
    const orderStationName = toStr(raw.station_name ?? raw.stationName).trim().toLowerCase();

    const mineByClient = clientId > 0 && orderClientId === clientId;
    const mineBySession = sessionId > 0 && orderSessionId === sessionId;
    const mineByStation = orderClientId === 0 && (
      (stationId > 0 && orderStationId === stationId)
      || (Boolean(stationName) && orderStationName === stationName)
    );
    if (!mineByClient && !mineBySession && !mineByStation) continue;

    const rawItems = Array.isArray(raw.items) ? raw.items : [];
    const items = [];
    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const name = toStr(item.name ?? item.description ?? item.title).trim();
      if (!name) continue;
      items.push({
        name,
        qty: Math.max(1, Math.round(toNum(item.qty ?? item.quantity, 1))),
        price: round2(toNum(item.unit_price ?? item.price ?? item.amount, 0)),
      });
    }

    out.push({
      id,
      status: normalizeOrderStatus(raw.status),
      clientName: toStr(raw.client_name ?? raw.clientName).trim(),
      stationName: toStr(raw.station_name ?? raw.stationName).trim(),
      items,
      itemCount: items.reduce((total, item) => total + item.qty, 0),
      total: round2(toNum(raw.total ?? raw.amount, 0)),
      paymentMethod: toStr(raw.payment_method ?? raw.paymentMethod).toLowerCase(),
      createdBy: toStr(raw.created_by ?? raw.createdBy).toLowerCase(),
      createdAt: toStr(raw.created_at ?? raw.createdAt),
      confirmedAt: toStr(raw.confirmed_at ?? raw.confirmedAt),
      paidAt: toStr(raw.paid_at ?? raw.paidAt),
      deliveredAt: toStr(raw.delivered_at ?? raw.deliveredAt),
      cancelledAt: toStr(raw.cancelled_at ?? raw.cancelledAt),
    });
  }

  out.sort((a, b) => orderTimestamp(b.createdAt) - orderTimestamp(a.createdAt));
  return out.slice(0, CLIENT_ORDERS_LIMIT);
}

function orderBaseline(orders) {
  const map = new Map();
  for (const order of orders) {
    map.set(order.id, {
      status: order.status,
      paidAt: order.paidAt,
      deliveredAt: order.deliveredAt,
    });
  }
  return map;
}

/** Avisos a mostrar cuando el admin cambia el estado de un pedido ya conocido. */
function orderStatusNotifications(previous, currentOrders) {
  const events = [];
  if (!previous || previous.size === 0) return events;
  for (const order of currentOrders) {
    const before = previous.get(order.id);
    const label = `Pedido #${order.id}`;
    if (!before) {
      if (order.status === 'pending') {
        events.push({ kind: 'info', message: `Se agregó ${label.toLowerCase()} de cafetería.` });
      }
      continue;
    }
    if (before.status !== order.status) {
      if (order.status === 'ready') {
        events.push({ kind: 'ok', message: 'Tu pedido de cafetería está listo. Pasa a retirarlo.' });
      } else if (order.status === 'delivered') {
        events.push({ kind: 'ok', message: 'Tu pedido de cafetería fue entregado.' });
      } else if (order.status === 'paid') {
        events.push({ kind: 'ok', message: `${label} pagado.` });
      } else if (order.status === 'cancelled') {
        events.push({ kind: 'info', message: `${label} fue cancelado.` });
      } else if (order.status === 'preparing') {
        events.push({ kind: 'info', message: `${label} está en preparación.` });
      }
    } else if (!before.deliveredAt && order.deliveredAt) {
      events.push({ kind: 'ok', message: 'Tu pedido de cafetería fue entregado.' });
    } else if (!before.paidAt && order.paidAt && order.status !== 'paid') {
      events.push({ kind: 'ok', message: `${label} pagado.` });
    }
  }
  return events;
}

/** Devuelve la lista de pedidos (cruda) con los campos del pedido indicado. */
function updateOrderFields(rawList, orderId, fields) {
  const list = Array.isArray(rawList) ? rawList : [];
  let found = false;
  const updated = list.map((raw) => {
    if (!raw || typeof raw !== 'object') return raw;
    if (toStr(raw.id ?? raw.order_id) !== toStr(orderId)) return raw;
    found = true;
    return { ...raw, ...fields };
  });
  return { list: updated, found };
}

/**
 * Vista del tarifador local (solo estimación; la verdad la tiene el servidor).
 *
 * Prioridad: engine "rules" con reglas válidas → reglas; si no, flat_rate →
 * bloque fijo → minuto corrido. La tolerancia se resta siempre.
 */
function billingView(snap, elapsedSeconds) {
  const toleranceMin = Math.max(0, toNum(snap && snap.toleranceMinutes, 0));
  const blockMin = Math.max(0, Math.floor(toNum(snap && snap.billingBlockMinutes, 0)));
  const toleranceSec = toleranceMin * 60;
  const elapsed = Math.max(0, toNum(elapsedSeconds, 0));
  const billable = Math.max(0, elapsed - toleranceSec);
  const inTolerance = toleranceMin > 0 && elapsed <= toleranceSec;
  const base = {
    toleranceMin,
    blockMin,
    elapsed,
    billable,
    inTolerance,
    blocks: 0,
    pricePerBlock: 0,
    cost: 0,
    mode: 'minute',
  };

  if (!snap || snap.free) return { ...base, mode: 'free' };

  // Motor por reglas (opcional): engine === "rules" y al menos una regla válida.
  const rules = Array.isArray(snap.billingRules) ? snap.billingRules : [];
  if (snap.billingEngine === 'rules' && rules.length) {
    const zeroRestTier = rulesZeroRestTier(snap);
    const result = computeRulesTotal(snap, billable, zeroRestTier);
    if (result) {
      return {
        ...base,
        mode: 'rules',
        rules: result,
        blocks: result.kind === 'cada' ? result.blocks : 0,
        cost: result.total,
      };
    }
  }

  if (snap.billingMode === 'flat_rate') {
    return { ...base, mode: 'flat', cost: round2(snap.flatRateAmount) };
  }
  if (blockMin > 0) {
    const rate = toNum(snap.ratePerHour, 0);
    const pricePerBlock = round2(rate * (blockMin / 60));
    const blocks = billable > 0 && pricePerBlock > 0
      ? Math.ceil(billable / (blockMin * 60))
      : 0;
    return {
      ...base,
      mode: 'block',
      blocks,
      pricePerBlock,
      cost: round2(blocks * pricePerBlock),
    };
  }
  return { ...base, mode: 'minute', cost: computeCost(snap, billable) };
}

/* ── fondo del cliente (imagen o video configurado en el admin) ──────────── */

/** Quita el origin de URLs absolutas para usar los proxies same-origin del host. */
function normalizeClientMediaUrl(raw) {
  let text = toStr(raw).trim();
  if (!text) return '';
  if (/^(data:|blob:)/i.test(text)) return text;
  if (/^https?:\/\//i.test(text) || /^\/\//.test(text)) {
    let path = text.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/\/[^/]+/, '');
    if (path.charAt(0) !== '/') path = '/' + path;
    text = path;
  }
  if (text.charAt(0) === '/') return text;
  return '/' + text.replace(/^\/+/, '');
}

/**
 * Aplica `client_bg_type`/`client_bg_url`/`client_bg_scope` como capa fija
 * detrás de la UI. Devuelve cleanup(). Si falla la carga (404/video roto) no
 * toca el fondo actual: la capa se retira sola.
 * - scope: "both" (default) | "panel" | "lockscreen".
 * - prefers-reduced-motion: el video se muestra pausado (sin autoplay).
 */
function setupClientBackground(config, screenKind, root) {
  const noop = () => {};
  const cfg = config && typeof config === 'object' ? config : {};
  const type = toStr(cfg.client_bg_type).trim().toLowerCase();
  const url = toStr(cfg.client_bg_url).trim();
  const scope = toStr(cfg.client_bg_scope).trim().toLowerCase() || 'both';
  const kind = screenKind === 'lockscreen' ? 'lockscreen' : 'panel';
  const bodyCls = kind === 'lockscreen' ? 'ls-client-bg' : 'pn-client-bg';
  if (!root || !url || (type !== 'image' && type !== 'video')) return noop;
  if (!(scope === 'both' || scope === kind)) return noop;

  const rootCls = kind === 'lockscreen' ? 'ls-has-client-bg' : 'pn-has-client-bg';
  // mount(root) recibe #screen-root: la clase va en la sección .pn-screen.
  const screenEl = (root.matches && root.matches('.pn-screen'))
    ? root
    : (root.querySelector ? root.querySelector('.pn-screen') : null);
  const host = screenEl || root;
  const old = host.querySelector(`.${bodyCls}`);
  if (old) {
    old.remove();
    host.classList.remove(rootCls);
  }

  const layer = document.createElement('div');
  layer.className = bodyCls;
  layer.setAttribute('aria-hidden', 'true');
  host.insertBefore(layer, host.firstChild);

  const reduced = Boolean(window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const safeUrl = normalizeClientMediaUrl(url).replace(/["'\n\r]/g, '');
  let video = null;
  let probe = null;
  let disposed = false;

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    host.classList.remove(rootCls);
    if (probe) {
      probe.onload = null;
      probe.onerror = null;
      probe.src = '';
      probe = null;
    }
    if (video) {
      try { video.pause(); } catch { /* ya estaba */ }
      video.removeAttribute('src');
      try { video.load(); } catch { /* nada */ }
      video = null;
    }
    layer.remove();
  };

  if (type === 'image') {
    probe = new Image();
    probe.onload = () => {
      if (disposed) return;
      layer.style.backgroundImage = `url("${safeUrl}")`;
      layer.classList.add(`${bodyCls}--ready`);
      host.classList.add(rootCls);
    };
    probe.onerror = () => cleanup();
    probe.src = safeUrl;
  } else {
    video = document.createElement('video');
    video.className = `${bodyCls}__video`;
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.setAttribute('aria-hidden', 'true');
    video.addEventListener('error', () => cleanup(), { once: true });
    video.addEventListener('loadeddata', () => {
      if (!disposed) {
        layer.classList.add(`${bodyCls}--ready`);
        host.classList.add(rootCls);
      }
    }, { once: true });
    video.src = safeUrl;
    layer.appendChild(video);
    if (!reduced) {
      video.autoplay = true;
      const promise = video.play();
      if (promise && typeof promise.catch === 'function') promise.catch(() => { /* autoplay bloqueado */ });
    } else {
      // Accesibilidad: sin movimiento, el video queda pausado en su primer frame.
      try { video.pause(); } catch { /* nada */ }
    }
  }
  return cleanup;
}

/* ────────────────────────────────────────────────────── montar pantalla ── */

let activeMountCleanup = null;

export async function mount(root, ctx) {
  // Si quedó un montaje anterior vivo (salir/entrar rápido), se limpia antes: era
  // la causa de timers y suscripciones acumuladas que trababan la interfaz.
  if (activeMountCleanup) {
    try { activeMountCleanup(); } catch { /* ya limpiado */ }
    activeMountCleanup = null;
  }
  // Al entrar a sesión, restaurar la preferencia del dashboard (la lockscreen
  // pudo haber forzado la cobertura de la barra de tareas).
  try { await ctx.native.cover(null); } catch { /* host viejo o sin kiosco */ }
  const refs = {
    clockCard: root.querySelector('#pn-clock-card'),
    clock: root.querySelector('#pn-clock'),
    clockTitle: root.querySelector('#pn-clock-title'),
    labelRemaining: root.querySelector('#pn-label-remaining'),
    status: root.querySelector('#pn-status'),
    cost: root.querySelector('#pn-cost'),
    costHint: root.querySelector('#pn-cost-hint'),
    billingChips: root.querySelector('#pn-billing-chips'),
    chipTolerance: root.querySelector('#pn-chip-tolerance'),
    chipBlock: root.querySelector('#pn-chip-block'),
    chipRules: root.querySelector('#pn-chip-rules'),
    remaining: root.querySelector('#pn-remaining'),
    rate: root.querySelector('#pn-rate'),
    progress: root.querySelector('#pn-progress'),
    progressFill: root.querySelector('#pn-progress-fill'),
    note: root.querySelector('#pn-clock-note'),
    avatar: root.querySelector('#pn-avatar'),
    avatarImg: root.querySelector('#pn-avatar-img'),
    avatarInitials: root.querySelector('#pn-avatar-initials'),
    userName: root.querySelector('#pn-user-name'),
    userStation: root.querySelector('#pn-station'),
    username: root.querySelector('#pn-username'),
    tier: root.querySelector('#pn-tier'),
    balance: root.querySelector('#pn-balance'),
    points: root.querySelector('#pn-points'),
    remote: root.querySelector('#pn-remote'),
    notices: root.querySelector('#pn-notices'),
    noticesEmpty: root.querySelector('#pn-notices-empty'),
    unread: root.querySelector('#pn-unread'),
    perks: root.querySelector('#pn-perks'),
    perksEmpty: root.querySelector('#pn-perks-empty'),
    perkTier: root.querySelector('#pn-perk-tier'),
    ordersCard: root.querySelector('#pn-orders-card'),
    orders: root.querySelector('#pn-orders'),
    ordersEmpty: root.querySelector('#pn-orders-empty'),
    ordersBadge: root.querySelector('#pn-orders-badge'),
    actGames: root.querySelector('#pn-act-games'),
    actPrint: root.querySelector('#pn-act-print'),
    actCafeteria: root.querySelector('#pn-act-cafeteria'),
    actChat: root.querySelector('#pn-act-chat'),
    actLogout: root.querySelector('#pn-act-logout'),
    screen: root.querySelector('#screen-panel'),
    pnTop: root.querySelector('.pn-top'),
    compactToggle: root.querySelector('#pn-compact-toggle'),
    miniToggle: root.querySelector('#pn-mini-toggle'),
    mini: root.querySelector('#pn-mini'),
    miniGames: root.querySelector('#pn-mini-games'),
    wall: root.querySelector('#pn-wall'),
    compact: root.querySelector('#pn-compact'),
    compactTime: root.querySelector('#pn-c-time'),
    compactCost: root.querySelector('#pn-c-cost'),
    compactRemaining: root.querySelector('#pn-c-remaining'),
    compactRate: root.querySelector('#pn-c-rate'),
    compactBanner: root.querySelector('#pn-c-banner'),
    compactBannerImg: root.querySelector('#pn-c-banner-img'),
    compactActions: root.querySelector('#pn-c-actions'),
    banner: root.querySelector('#pn-banner'),
    bannerImg: root.querySelector('#pn-banner-img'),
    optionsToggle: root.querySelector('#pn-options-toggle'),
    options: root.querySelector('#pn-options'),
    // Fuera del panel: .pn-screen tiene overflow:hidden y recortaba el menú.
    optionsOrigin: root.querySelector('#pn-options') ? root.querySelector('#pn-options').parentNode : null,
    optProfile: root.querySelector('#pn-opt-profile'),
    optTransfer: root.querySelector('#pn-opt-transfer'),
    optStation: root.querySelector('#pn-opt-station'),
    optCode: root.querySelector('#pn-opt-code'),
    optMobile: root.querySelector('#pn-opt-mobile'),
    modalMobile: root.querySelector('#pn-modal-mobile'),
    mobileQr: root.querySelector('#pn-mobile-qr'),
    mobileUrl: root.querySelector('#pn-mobile-url'),
    modalProfile: root.querySelector('#pn-modal-profile'),
    profileName: root.querySelector('#pn-profile-name'),
    profilePin: root.querySelector('#pn-profile-pin'),
    profileSave: root.querySelector('#pn-profile-save'),
    modalTransfer: root.querySelector('#pn-modal-transfer'),
    transferUser: root.querySelector('#pn-transfer-user'),
    transferAmount: root.querySelector('#pn-transfer-amount'),
    transferSend: root.querySelector('#pn-transfer-send'),
    modalStation: root.querySelector('#pn-modal-station'),
    stationList: root.querySelector('#pn-station-list'),
    miniExpand: root.querySelector('#pn-mini-expand'),
    miniUser: root.querySelector('#pn-mini-user'),
    miniTime: root.querySelector('#pn-mini-time'),
    miniBalance: root.querySelector('#pn-mini-balance'),
    miniCost: root.querySelector('#pn-mini-cost'),
  };

  function applyMinimizeLabel() {
    const labels = {
      mini: 'Minimizar a la mini barra',
      taskbar: 'Minimizar a la barra de tareas',
      tray: 'Enviar al área de notificaciones',
      ignore: 'Minimizar (sin acción configurada)',
    };
    if (refs.miniToggle) {
      refs.miniToggle.title = labels[state.minimizeAction] || labels.mini;
    }
  }

  let compactActionsBuilt = false;
  function ensureCompactActions() {
    if (compactActionsBuilt || !refs.compactActions) return;
    compactActionsBuilt = true;
    const source = document.getElementById('pn-actions');
    if (!source) return;
    for (const btn of source.querySelectorAll('button')) {
      const clone = btn.cloneNode(true);
      clone.removeAttribute('id');
      clone.addEventListener('click', (ev) => {
        ev.preventDefault();
        btn.click();
      });
      refs.compactActions.appendChild(clone);
    }
  }

  function syncCompactBanner() {
    if (!refs.compactBanner || !refs.compactBannerImg) return;
    let src = refs.bannerImg && refs.bannerImg.getAttribute('src');
    if (!src) {
      const ad = (adsState.items && adsState.items[0] && adsState.items[0].url) || '';
      src = ad || '';
    }
    if (src) {
      refs.compactBannerImg.src = src;
      refs.compactBanner.hidden = false;
    } else {
      refs.compactBanner.hidden = true;
    }
  }

  window.__rgWindowMode = (mode) => {
    const next = ['normal', 'compact', 'mini'].includes(mode) ? mode : 'normal';
    state.windowMode = next;
    applyWindowModeClasses(next);
  };

  function applyWindowModeClasses(mode) {
    const next = ['normal', 'compact', 'mini'].includes(mode) ? mode : 'normal';
    // Lo usa el CSS para pintar el fondo igual que la tarjeta: así las esquinas
    // redondeadas de la ventana no muestran un borde negro.
    document.documentElement.dataset.windowMode = next;
    if (next !== 'normal') {
      // Diagnóstico: deja en host.log qué está pintando el fondo de la página.
      try {
        const bodyBg = getComputedStyle(document.body).backgroundColor;
        const rootEl = document.getElementById('screen-root');
        const rootBg = rootEl ? getComputedStyle(rootEl).backgroundColor : 'sin-root';
        ctx.log(`fondo UI modo ${next}: body=${bodyBg} root=${rootBg} dataset=${document.documentElement.dataset.windowMode}`);
      } catch { /* diagnóstico opcional */ }
    }
    applyCompactConfig();
    const dashGrid = document.getElementById('pn-dash');
    if (dashGrid) {
      if (next === 'normal') {
        void loadDashboardConfig();
      } else {
        // En compacto/mini las filas no deben estirarse: la tarjeta del reloj
        // quedaba enorme y con espacio vacío.
        dashGrid.style.gridTemplateRows = 'none';
        dashGrid.style.gridAutoRows = 'auto';
        dashGrid.style.alignContent = 'start';
      }
    }
    if (refs.screen) {
      refs.screen.classList.toggle('is-compact', next === 'compact');
      refs.screen.classList.toggle('is-mini', next === 'mini');
    }
    if (refs.compact) {
      refs.compact.hidden = next !== 'compact';
      if (next === 'compact') {
        ensureCompactActions();
        syncCompactBanner();
      }
    }
    if (refs.compactToggle) refs.compactToggle.textContent = next === 'normal' ? 'Compacto' : 'Expandir';
    // La visibilidad de Minimizar/Opciones la resuelve el CSS según el modo.
    if (refs.optionsToggle) refs.optionsToggle.classList.remove('hidden');
    if (refs.miniToggle) refs.miniToggle.classList.remove('hidden');
    if (next !== 'normal' && refs.options) refs.options.classList.add('hidden');
    if (refs.mini) refs.mini.classList.toggle('hidden', next !== 'mini');
    // Pared de PCs: solo en compacto.
    if (refs.wall) refs.wall.classList.toggle('hidden', next !== 'compact');
    if (next === 'compact') startWall(); else stopWall();
  }

  function applyMenuForWindowMode(next) {
    // Al pasar a compacto/mini el menú de juegos tapa el dashboard: se cierra.
    // No se reabre automáticamente al volver a normal para evitar el bucle de
    // recarga del menú/dashboard. El cliente lo abre cuando quiere.
    if (next !== 'normal' && menuFrame) {
      state.menuWasOpen = true;
      closeGameMenu();
    }
  }

  /** El host puede cambiar el modo (bandeja, menú, admin); la página debe seguirlo. */
  async function syncWindowModeFromHost() {
    try {
      const res = await ctx.api.native('/native/window/mode');
      const mode = res && res.mode;
      if (mode && mode !== state.windowMode) {
        await setWindowMode(mode, { notify: false });
      }
    } catch { /* host viejo o sin endpoint */ }
  }

  async function setWindowMode(mode, options = {}) {
    const next = ['normal', 'compact', 'mini'].includes(mode) ? mode : 'normal';
    if (state.windowMode !== next) ctx.log(`ventana: modo ${next}`);
    state.windowMode = next;
    state.modeBusy = true;
    state.modeTransition = true;
    applyMenuForWindowMode(next, options);
    applyWindowModeClasses(next);
    stopWall();
    window.clearTimeout(state.modeTimer);
    state.modeTimer = window.setTimeout(() => { state.modeTransition = false; }, 250);
    try {
      await ctx.api.native('/native/window/mode', { mode: next });
    } catch (err) {
      if (options.notify !== false) {
        console.warn('[panel] no se pudo cambiar el tamaño de ventana', err);
      }
    } finally {
      state.modeBusy = false;
      // El temporizador ya se encarga de liberar la transición aunque el host
      // tarde o no responda.
    }
  }

  /** Minimiza el cliente con el comportamiento que configuró el administrador. */
  async function minimizeClient() {
    ctx.log(`ventana: minimizar (${state.minimizeAction})`);
    try {
      await ctx.api.native('/native/window/minimize', {});
    } catch (err) {
      console.warn('[panel] el host no pudo minimizar', err);
      // Host viejo: al menos deja la mini barra como antes.
      await setWindowMode('mini', { notify: false });
    }
  }

  /** Desde la mini barra: vuelve a tamaño normal y abre el menú de juegos. */
  async function openMenuFromMini() {
    await setWindowMode('normal', { notify: false });
    void openGameMenu();
  }

  /**
   * Imágenes del panel compacto (se configuran en el admin: Dashboard →
   * "Imágenes del panel compacto"). Rotan cada 6 s sin deformarse.
   */
  function setupCompactBanner() {
    const box = refs.banner;
    const img = refs.bannerImg;
    if (!box || !img) return () => {};
    let list = [];
    try {
      const raw = state.cfg && state.cfg.client_menu_json;
      const menu = typeof raw === 'string' ? JSON.parse(raw) : (raw || {});
      const arr = menu && Array.isArray(menu.compactImages) ? menu.compactImages : [];
      list = arr.map(normalizeClientMediaUrl).filter(Boolean);
    } catch { list = []; }
    if (!list.length) {
      box.classList.remove('is-active');
      img.removeAttribute('src');
      return () => {};
    }
    box.classList.add('is-active');
    let index = 0;
    let timer = 0;
    const paint = (i, fade) => {
      const url = list[i % list.length];
      const apply = () => {
        img.src = url;
        img.onload = () => img.classList.remove('is-fading');
        img.onerror = () => img.classList.remove('is-fading');
      };
      if (!fade) { apply(); return; }
      img.classList.add('is-fading');
      window.setTimeout(apply, 220);
    };
    paint(0, false);
    if (list.length > 1) {
      timer = window.setInterval(() => {
        if (document.visibilityState === 'hidden') return;
        index = (index + 1) % list.length;
        paint(index, true);
      }, 6000);
    }
    return () => {
      window.clearInterval(timer);
      img.onload = null;
      img.onerror = null;
    };
  }

  async function syncModeFromHost() {
    // Mientras hay un cambio de modo en curso, el sondeo NO debe reescribir el
    // estado con el valor viejo del host: eso hacía parpadear el panel entre
    // compacto y normal justo al pulsar el botón.
    if (state.disposed || state.modeBusy || state.modeTransition) return;
    try {
      const result = await ctx.api.native('/native/window/mode', undefined, 'GET');
      const mode = result && ['normal', 'compact', 'mini'].includes(result.mode)
        ? result.mode
        : 'normal';
      if (result && result.minimize_action) {
        state.minimizeAction = String(result.minimize_action).toLowerCase();
        applyMinimizeLabel();
      }
      state.hostModeKnown = true;
      const screenClass = refs.screen && refs.screen.classList;
      const classApplied = screenClass && (
        (mode === 'compact' && screenClass.contains('is-compact')) ||
        (mode === 'mini' && screenClass.contains('is-mini')) ||
        (mode === 'normal' && !screenClass.contains('is-compact') && !screenClass.contains('is-mini'))
      );
      if (mode === state.windowMode && classApplied) return;
      state.windowMode = mode;
      state.hostModeKnown = true;
      applyMenuForWindowMode(mode);
      applyWindowModeClasses(mode);
    } catch {
      // Host viejo o sin kiosco: se usa el ancho real como respaldo.
      state.hostModeKnown = false;
    }
  }

  function applyModeFromCurrentWidth() {
    if (state.modeTransition || state.hostModeKnown) return;
    const width = window.innerWidth;
    // Al minimizar, WebView2 informa un ancho 0 o mínimo. No cambiar de modo
    // por ese estado transitorio: al restaurar parecía que el panel "enloquecía".
    if (!width || width < 200 || document.visibilityState === 'hidden') return;
    const mode = width <= 380 ? 'mini' : (width <= 520 ? 'compact' : 'normal');
    const screenClass = refs.screen && refs.screen.classList;
    const classApplied = screenClass && (
      (mode === 'compact' && screenClass.contains('is-compact')) ||
      (mode === 'mini' && screenClass.contains('is-mini')) ||
      (mode === 'normal' && !screenClass.contains('is-compact') && !screenClass.contains('is-mini'))
    );
    if (mode === state.windowMode && classApplied) return;
    state.windowMode = mode;
    applyMenuForWindowMode(mode);
    applyWindowModeClasses(mode);
  }

  function syncWindowModeFromWidth() {
    applyModeFromCurrentWidth();
  }

  function updateMini() {
    const snap = state.snap || {};
    const user = snap.fullName || snap.username || (ctx.session && ctx.session.user && (ctx.session.user.full_name || ctx.session.user.username)) || 'Cliente';
    if (refs.miniUser) refs.miniUser.textContent = user;
    if (refs.miniTime) refs.miniTime.textContent = refs.clock ? refs.clock.textContent : '00:00:00';
    if (refs.miniBalance) refs.miniBalance.textContent = refs.balance ? refs.balance.textContent : '$0.00';
    if (refs.miniCost) {
      const costNode = root.querySelector('#pn-cost') || root.querySelector('[data-cost]');
      const costText = costNode && costNode.textContent ? costNode.textContent.trim() : '';
      refs.miniCost.textContent = costText ? `≈ ${costText}` : '≈ $0.00';
      refs.miniCost.title = `Costo estimado de la sesión: ${costText || '$0.00'}`;
    }
  }
  const state = {
    cfg: {},
    windowMode: 'normal',
    modeTransition: false,
    modeBusy: false,
    minimizeAction: 'mini',
    modeTimer: 0,
    resizeTimer: 0,
    menuWasOpen: false,
    hostModeKnown: false,
    snap: null,
    baseAt: 0,                 // performance.now() cuando se fijó elapsedSeconds
    unsubs: [],
    listeners: [],
    notices: [],
    readIds: loadReadIds(),
    orders: [],
    ordersById: new Map(),
    ordersLoaded: false,
    ordersError: '',
    ordersBusy: new Set(),
    ordersTimer: 0,
    ordersDebounce: 0,
    tickTimer: 0,
    resyncTimer: 0,
    resyncDebounce: 0,
    statusTimer: 0,
    warnedExpiring: false,
    expiredNotified: false,
    remoteSeen: false,
    avatarUrl: '',
    loggingOut: false,
    disposed: false,
  };

  let money = makeMoneyFormatter({});
  let intFmt = new Intl.NumberFormat('es-MX');
  let noticeTimeFmt = new Intl.DateTimeFormat('es-MX', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

  const warnMinutes = () => {
    const raw = Number(state.cfg && state.cfg.session_warning_minutes);
    if (!Number.isFinite(raw) || raw <= 0) return 5;
    return Math.min(60, Math.max(1, raw));
  };

  const stationId = () => {
    const cfgStation = ctx.config && ctx.config.station;
    return toNum(cfgStation && cfgStation.id, 0) || toNum(state.snap && state.snap.stationId, 0);
  };

  /* ── helpers DOM ─────────────────────────────────────────────────────── */

  function on(elem, type, handler, options) {
    if (!elem) return;
    elem.addEventListener(type, handler, options);
    state.listeners.push(() => elem.removeEventListener(type, handler, options));
  }

  function setText(elem, value) {
    if (elem) elem.textContent = value === undefined || value === null ? '' : String(value);
  }

  function toggleHidden(elem, hidden) {
    if (!elem) return;
    elem.classList.toggle('hidden', Boolean(hidden));
  }

  /** Igual que setText pero sin tocar el DOM si el texto no cambió. */
  function setTextIfChanged(elem, value) {
    if (!elem) return;
    const text = value === undefined || value === null ? '' : String(value);
    if (elem.textContent !== text) elem.textContent = text;
  }

  /* ── reloj local ─────────────────────────────────────────────────────── */

  function elapsedNow() {
    const snap = state.snap;
    if (!snap) return 0;
    if (snap.status !== 'active') return snap.elapsedSeconds;
    const delta = (performance.now() - state.baseAt) / 1000;
    return snap.elapsedSeconds + Math.max(0, delta);
  }

  function currentView() {
    const snap = state.snap;
    if (!snap) return null;
    const elapsed = elapsedNow();
    const billing = billingView(snap, elapsed);
    const cost = billing.cost;
    const moneySec = snap.moneyLimit > 0 && snap.ratePerHour > 0
      ? snap.moneyLimit / snap.ratePerHour * 3600
      : 0;
    const candidates = [];
    if (snap.minutesLimit > 0) candidates.push(snap.minutesLimit * 60);
    if (moneySec > 0) candidates.push(moneySec);
    const limitSec = candidates.length ? Math.min(...candidates) : 0;
    const remainingSec = limitSec > 0 ? limitSec - elapsed : null;
    const warnSec = warnMinutes() * 60;
    const expiring = snap.status === 'active' && remainingSec !== null && remainingSec <= warnSec;
    const expired = remainingSec !== null && remainingSec <= 0;
    return { elapsed, cost, billing, remainingSec, limitSec, expiring, expired };
  }

  function paintClock() {
    if (state.disposed) return;
    const snap = state.snap;
    if (!snap) return;
    const view = currentView();
    if (!view) return;

    const limited = view.remainingSec !== null;
    // Limitado: el reloj principal cuenta hacia atrás; abierto: cuenta el tiempo.
    setText(refs.clock, fmtClock(limited ? Math.max(0, view.remainingSec) : view.elapsed));
    setTextIfChanged(refs.clockTitle, limited ? 'Tiempo restante' : 'Tiempo de sesión');
    setTextIfChanged(refs.labelRemaining, limited ? 'Transcurrido' : 'Tiempo restante');
    // En modo bloque el string del costo se mantiene igual entre bloques.
    setTextIfChanged(refs.cost, snap.free ? 'Sin cargo' : money(view.cost));

    // Tarifador por bloques + tolerancia: el texto solo cambia al cambiar de
    // bloque (o al entrar/salir de la tolerancia), nunca cada segundo.
    const billing = view.billing || billingView(snap, view.elapsed);
    let costHint = '';
    if (!snap.free) {
      if (billing.toleranceMin > 0 && billing.inTolerance) {
        costHint = `Gratis — tolerancia: ${fmtMinutes(billing.toleranceMin)} min`;
      } else if (billing.mode === 'rules') {
        costHint = rulesHint(billing.rules, money);
      } else if (billing.mode === 'block' && billing.blocks > 0) {
        costHint = `${billing.blocks} bloque${billing.blocks === 1 ? '' : 's'} · ${money(billing.cost)}`;
      }
    }
    if (refs.costHint) {
      setTextIfChanged(refs.costHint, costHint);
      toggleHidden(refs.costHint, !costHint);
    }

    const showTolerance = billing.toleranceMin > 0;
    if (refs.chipTolerance) {
      toggleHidden(refs.chipTolerance, !showTolerance);
      if (showTolerance) {
        setTextIfChanged(refs.chipTolerance, `Tolerancia: ${fmtMinutes(billing.toleranceMin)} min`);
      }
    }
    const showBlock = billing.blockMin > 0 && billing.mode === 'block';
    if (refs.chipBlock) {
      toggleHidden(refs.chipBlock, !showBlock);
      if (showBlock) {
        setTextIfChanged(refs.chipBlock, `Bloque: ${fmtMinutes(billing.blockMin)} min`);
      }
    }
    const showRules = billing.mode === 'rules';
    if (refs.chipRules) {
      toggleHidden(refs.chipRules, !showRules);
      if (showRules) setTextIfChanged(refs.chipRules, 'Reglas de cobro');
    }
    toggleHidden(refs.billingChips, !showTolerance && !showBlock && !showRules);

    if (view.remainingSec === null) {
      setText(refs.remaining, snap.free ? 'Sin límite' : 'Ilimitada');
    } else {
      setText(refs.remaining, fmtClock(view.elapsed));
    }

    setText(refs.rate, snap.free ? 'Cortesía' : `${money(snap.ratePerHour)} / h`);

    const showProgress = view.limitSec > 0;
    if (refs.progress) {
      refs.progress.hidden = !showProgress;
      if (showProgress && refs.progressFill) {
        const ratio = Math.min(1, Math.max(0, view.elapsed / view.limitSec));
        refs.progressFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
      }
    }

    paintStatus(view);
    applyLogoutVisibility();

    // Aviso único al entrar en la ventana de "por expirar".
    if (view.expiring && !view.expired && !state.warnedExpiring) {
      state.warnedExpiring = true;
      const mins = Math.max(1, Math.ceil(view.remainingSec / 60));
      ctx.ui.toast(`Te quedan ${mins} minuto${mins === 1 ? '' : 's'} de sesión.`, 'info');
    }
    if (!view.expiring) state.warnedExpiring = false;

    if (view.expired && !state.expiredNotified && !snap.free) {
      state.expiredNotified = true;
      ctx.ui.toast('El tiempo de tu sesión terminó. Avisa al operador.', 'err');
    }
    if (!view.expired) state.expiredNotified = false;
    if (state.windowMode === 'compact') {
      if (refs.compact) refs.compact.hidden = false;
      ensureCompactActions();
      if (refs.compactTime) setText(refs.compactTime, fmtClock(limited ? Math.max(0, view.remainingSec) : view.elapsed));
      if (refs.compactCost) setText(refs.compactCost, snap.free ? 'Sin cargo' : money(view.cost));
      if (refs.compactRemaining) setText(refs.compactRemaining, limited ? `${Math.ceil(Math.max(0, view.remainingSec) / 60)} min` : 'Ilimitada');
      if (refs.compactRate) setText(refs.compactRate, snap.free ? 'Cortesía' : `${money(snap.ratePerHour)} / h`);
      syncCompactBanner();
    }
    updateMini();

    // Mantener la hora del propio equipo en la pared sin pedir red.
    try {
      const own = refs.wall && refs.wall.querySelector('.pn-wall-tile.is-own .pn-wall-time');
      const clockEl = refs.clock;
      if (own && clockEl && clockEl.textContent) own.textContent = clockEl.textContent;
    } catch { /* sin pared */ }
  }

  function paintStatus(view) {
    const snap = state.snap;
    if (!snap || !refs.status) return;

    let label = 'En uso';
    let kind = 'ok';
    if (snap.status === 'paused') {
      label = 'Pausada';
      kind = 'warn';
    } else if (snap.free) {
      label = 'Cortesía';
      kind = 'info';
    } else if (view.expired) {
      label = 'Tiempo cumplido';
      kind = 'err';
    } else if (view.expiring) {
      label = 'Por expirar';
      kind = 'warn';
    }

    refs.status.className = `badge pn-status badge--${kind}`;
    setText(refs.status, label);

    if (refs.clockCard) {
      refs.clockCard.classList.toggle('is-warn', view.expiring && !view.expired);
      refs.clockCard.classList.toggle('is-expired', view.expired);
    }
  }

  /* ── cabecera / datos del cliente ────────────────────────────────────── */

  function paintChrome() {
    const snap = state.snap;
    if (!snap) return;
    const displayName = snap.fullName || snap.clientName || 'Cliente';
    setText(refs.userName, displayName);
    setText(refs.userStation, snap.stationName || (ctx.config && ctx.config.station && ctx.config.station.name) || 'PC');
    setText(refs.username, snap.clientName ? `@${snap.clientName}` : '');
    setText(refs.tier, tierText(snap));
    setText(refs.balance, money(snap.balance));
    setText(refs.points, `${intFmt.format(Math.round(toNum(snap.points, 0)))} pts`);

    const initials = initialsOf(displayName);
    if (refs.avatarInitials) {
      setText(refs.avatarInitials, initials);
      refs.avatarInitials.hidden = Boolean(state.avatarUrl);
    }
    if (refs.avatar) {
      refs.avatar.title = displayName;
    }
  }

  function tierText(snap) {
    const label = snap.tierLabel || snap.tier;
    if (!label) return 'Cliente';
    return label;
  }

  function initialsOf(name) {
    const words = toStr(name).trim().split(/\s+/).filter(Boolean);
    if (!words.length) return '?';
    const first = words[0][0] || '';
    const second = words.length > 1 ? words[words.length - 1][0] || '' : '';
    return (first + second).toUpperCase();
  }

  function revokeAvatar() {
    if (!state.avatarUrl) return;
    try { URL.revokeObjectURL(state.avatarUrl); } catch { /* nada */ }
    state.avatarUrl = '';
  }

  async function loadAvatar(clientId) {
    if (!clientId || state.disposed) return;
    try {
      const resp = await ctx.api.raw(`/clients/${clientId}/avatar`);
      const blob = await resp.blob();
      if (state.disposed || !blob || !blob.size) return;
      revokeAvatar();
      state.avatarUrl = URL.createObjectURL(blob);
      if (refs.avatarImg) {
        refs.avatarImg.src = state.avatarUrl;
        refs.avatarImg.hidden = false;
      }
      if (refs.avatarInitials) refs.avatarInitials.hidden = true;
    } catch {
      // 404 esperado cuando el cliente no tiene avatar: quedan las iniciales.
      revokeAvatar();
      if (refs.avatarImg) {
        refs.avatarImg.hidden = true;
        refs.avatarImg.removeAttribute('src');
      }
      if (refs.avatarInitials) refs.avatarInitials.hidden = false;
    }
  }

  /* ── red (solo en mount / resync / 30 s / WS) ────────────────────────── */


  function applyCompactConfig() {
    const raw = state.cfg && state.cfg.kiosk_dash_compact_json;
    let cfg = {};
    try {
      cfg = typeof raw === 'string' ? JSON.parse(raw) : (raw && typeof raw === 'object' ? raw : {});
    } catch { cfg = {}; }
    const screen = refs.screen;
    if (!screen) return;
    const keys = ['header', 'clock', 'ads', 'actions', 'banner', 'wall'];
    for (const key of keys) {
      const attr = 'compact' + key.charAt(0).toUpperCase() + key.slice(1);
      screen.dataset[attr] = cfg[key] === false ? '0' : '1';
    }
  }

  async function loadConfig() {
    try {
      const cfg = await ctx.api.get('/config/');
      return cfg && typeof cfg === 'object' ? cfg : {};
    } catch {
      return {};
    }
  }

  /**
   * Snapshot real de la sesión activa de ESTA estación.
   * Devuelve {ok, snap}: ok=false → no se pudo hablar con el servidor (se
   * conserva lo que ya se muestra); snap=null con ok=true → no hay sesión.
   * Nunca devuelve el cliente suelto como si fuera sesión: el llamador decide
   * si lo usa como marcador de posición.
   */
  async function fetchActiveSnapshot() {
    const persisted = normalizeSnapshot(ctx.session.user);
    const sid = persisted ? persisted.sessionId : null;
    const sidStation = stationId();

    try {
      const list = await ctx.api.get('/dashboard/active-sessions');
      const arr = Array.isArray(list) ? list : [];
      let hit = null;
      if (sid) {
        hit = arr.find((item) => toNum(item && item.session_id, -1) === sid) || null;
      }
      if (!hit && sidStation) {
        hit = arr.find((item) => toNum(item && item.station_id, -1) === sidStation) || null;
      }
      if (!hit && arr.length === 1) {
        const only = arr[0];
        if (toNum(only && only.station_id, -1) === sidStation || !sidStation) hit = only;
      }
      if (hit) return { ok: true, snap: normalizeSnapshot(hit) };
      // Respaldo: `/stations/{id}` sabe si ESTA estación tiene sesión aunque
      // `active-sessions` no la incluya (lista atrasada, carrera al iniciar,
      // sesión abierta por el admin). Sin esto el panel se devolvía al bloqueo
      // y el bloqueo lo traía de vuelta: ida y vuelta cada pocos segundos.
      if (!sidStation) return { ok: true, snap: null };
      try {
        const est = await ctx.api.get(`/stations/${sidStation}`);
        const estado = String((est && est.status) || '').toLowerCase();
        const haySesion = Boolean(est && (est.session_id
          || estado === 'in_use' || estado === 'paused' || estado === 'pending_payment'));
        if (!haySesion) return { ok: true, snap: null };
        return {
          ok: true,
          snap: normalizeSnapshot({
            session_id: est.session_id,
            station_id: est.id,
            station_name: est.name,
            client_name: est.current_user,
            client_full_name: est.current_user,
            status: estado === 'paused' ? 'paused' : 'active',
            elapsed_seconds: est.session_elapsed_seconds,
            rate_per_hour: est.session_rate_per_hour,
            total_cost: est.session_total_cost,
          }),
        };
      } catch {
        return { ok: false, snap: null };
      }
    } catch {
      return { ok: false, snap: null };
    }
  }

  async function loadBenefits(clientId) {
    if (!clientId) return null;
    try {
      return await ctx.api.get(`/clients/${clientId}/benefits`);
    } catch {
      return null;
    }
  }

  function normalizeNotice(raw, fallbackId) {
    const obj = raw && typeof raw === 'object' ? raw : {};
    const id = toStr(firstOf(obj, ['id', 'notification_id'])).trim() || fallbackId;
    const type = toStr(firstOf(obj, ['notification_type', 'type', 'kind'])).toLowerCase();
    return {
      id,
      title: toStr(firstOf(obj, ['title', 'subject'])).trim() || 'Aviso',
      message: toStr(firstOf(obj, ['message', 'text', 'body'])).trim(),
      type: type || 'info',
      read: Boolean(firstOf(obj, ['is_read', 'read'])),
      createdAt: toStr(firstOf(obj, ['created_at', 'createdAt', 'time', 'date'])),
    };
  }

  /**
   * Bandeja de avisos.
   * 1) Endpoint por cliente: GET /clients/{id}/notifications (si algún día existe).
   * 2) Fallback documentado: config del sistema, clave `client_notifications_json`
   *    (el backend tiene la tabla client_notifications pero hoy no expone ruta HTTP).
   */
  async function loadNotices() {
    const snap = state.snap;
    const clientId = snap && snap.clientId;

    if (clientId) {
      try {
        const list = await ctx.api.get(`/clients/${clientId}/notifications`);
        if (Array.isArray(list)) {
          return list.map((item, index) => normalizeNotice(item, `srv-${index}`))
            .sort(byNewestFirst)
            .slice(0, NOTICE_LIMIT);
        }
      } catch { /* 404 esperado: no hay ruta de notificaciones en el backend */ }
    }

    const rawCfg = state.cfg && state.cfg.client_notifications_json;
    if (typeof rawCfg === 'string' && rawCfg.trim()) {
      try {
        const parsed = JSON.parse(rawCfg);
        if (Array.isArray(parsed)) {
          return parsed.map((item, index) => normalizeNotice(item, `cfg-${index}`))
            .sort(byNewestFirst)
            .slice(0, NOTICE_LIMIT);
        }
      } catch { /* JSON inválido: se ignora */ }
    }
    return [];
  }

  function byNewestFirst(a, b) {
    const ta = Date.parse(a.createdAt);
    const tb = Date.parse(b.createdAt);
    if (Number.isFinite(ta) && Number.isFinite(tb)) return tb - ta;
    return 0;
  }

  async function refreshNotices() {
    const notices = await loadNotices();
    if (state.disposed) return;
    state.notices = notices;
    paintNotices();
  }

  async function refreshBenefits() {
    const snap = state.snap;
    if (!snap) return;
    const benefits = await loadBenefits(snap.clientId);
    if (state.disposed) return;
    if (benefits && typeof benefits === 'object') {
      if (benefits.tier) {
        snap.tier = toStr(benefits.tier).toLowerCase();
        state.snap.tier = snap.tier;
      }
      if (typeof benefits.balance === 'number') {
        snap.balance = benefits.balance;
        state.snap.balance = benefits.balance;
      }
      if (typeof benefits.points === 'number') {
        snap.points = benefits.points;
        state.snap.points = benefits.points;
      }
      paintChrome();
    }
    paintPerks(benefits);
  }

  /* ── pintar avisos / beneficios ──────────────────────────────────────── */

  function isNoticeUnread(notice) {
    if (notice.read) return false;
    return !state.readIds.has(String(notice.id));
  }

  function paintNotices() {
    if (!refs.notices) return;
    const unreadCount = state.notices.reduce((acc, n) => acc + (isNoticeUnread(n) ? 1 : 0), 0);

    setText(refs.unread, String(unreadCount));
    toggleHidden(refs.unread, unreadCount === 0);
    toggleHidden(refs.noticesEmpty, state.notices.length > 0);

    refs.notices.textContent = '';
    for (const notice of state.notices) {
      const unread = isNoticeUnread(notice);
      const li = document.createElement('li');
      li.className = 'pn-notice' + (unread ? ' is-unread' : '');
      if (unread) li.title = 'Marcar como leído';

      const mark = document.createElement('span');
      mark.className = 'pn-notice-mark';
      mark.setAttribute('aria-hidden', 'true');
      if (notice.type === 'warn' || notice.type === 'warning') mark.classList.add('pn-notice-mark--warn');
      if (notice.type === 'err' || notice.type === 'error') mark.classList.add('pn-notice-mark--err');

      const body = document.createElement('div');
      body.className = 'pn-notice-body';

      const title = document.createElement('div');
      title.className = 'pn-notice-title';
      title.textContent = notice.title;

      const text = document.createElement('div');
      text.className = 'pn-notice-text';
      text.textContent = notice.message;

      body.appendChild(title);
      if (notice.message) body.appendChild(text);

      const when = formatNoticeTime(notice.createdAt);
      if (when) {
        const time = document.createElement('span');
        time.className = 'pn-notice-time';
        time.textContent = when;
        body.appendChild(time);
      }

      li.appendChild(mark);
      li.appendChild(body);
      li.addEventListener('click', () => markNoticeRead(notice));
      refs.notices.appendChild(li);
    }
  }

  function formatNoticeTime(raw) {
    const ms = Date.parse(toStr(raw));
    if (!Number.isFinite(ms)) return '';
    try { return noticeTimeFmt.format(new Date(ms)); } catch { return ''; }
  }

  function markNoticeRead(notice) {
    if (!notice || notice.read) return;
    state.readIds.add(String(notice.id));
    saveReadIds(state.readIds);
    paintNotices();
  }

  function pushNotice(notice) {
    const normalized = normalizeNotice(notice, `ws-${Date.now()}`);
    state.notices.unshift(normalized);
    if (state.notices.length > NOTICE_LIMIT) state.notices.length = NOTICE_LIMIT;
    paintNotices();
  }

  function paintPerks(benefits) {
    if (!refs.perks) return;
    const items = [];

    if (benefits && typeof benefits === 'object') {
      const tierCfg = benefits.tier_config;
      if (tierCfg && toNum(tierCfg.discount_percent, 0) > 0) {
        items.push({
          badge: `-${intFmt.format(toNum(tierCfg.discount_percent, 0))}%`,
          label: 'Descuento por nivel en cada sesión',
          locked: false,
        });
      }

      const promos = Array.isArray(benefits.promotions) ? benefits.promotions : [];
      for (const promo of promos) {
        if (!promo || typeof promo !== 'object') continue;
        const badge = perkBadgeFor(promo);
        if (!badge) continue;
        items.push({
          badge,
          label: toStr(promo.title) || 'Promoción',
          locked: false,
        });
      }

      const rewards = Array.isArray(benefits.rewards) ? benefits.rewards : [];
      for (const reward of rewards) {
        if (!reward || typeof reward !== 'object') continue;
        const cost = Math.round(toNum(reward.points_cost, 0));
        if (cost <= 0) continue;
        items.push({
          badge: `${intFmt.format(cost)} pts`,
          label: toStr(reward.name) || 'Recompensa',
          locked: reward.can_afford === false,
        });
      }
    }

    setText(refs.perkTier, state.snap ? tierText(state.snap) : '');
    toggleHidden(refs.perksEmpty, items.length > 0);

    refs.perks.textContent = '';
    for (const item of items.slice(0, 6)) {
      const li = document.createElement('li');
      li.className = 'pn-perk' + (item.locked ? ' is-locked' : '');

      const badge = document.createElement('span');
      badge.className = 'pn-perk-badge';
      badge.textContent = item.badge;

      const label = document.createElement('span');
      label.className = 'pn-perk-label';
      label.textContent = item.label;
      label.title = item.label;

      li.appendChild(badge);
      li.appendChild(label);
      refs.perks.appendChild(li);
    }
  }

  function perkBadgeFor(promo) {
    const discount = toNum(promo.discount_percent, 0);
    const minutes = toNum(promo.bonus_minutes, 0);
    const balance = toNum(promo.bonus_balance, 0);
    if (discount > 0) return `-${intFmt.format(discount)}%`;
    if (minutes > 0) return `+${intFmt.format(minutes)}m`;
    if (balance > 0) return `+${money(balance)}`;
    return '';
  }

  /* ── pedidos de cafetería (Mis pedidos) ──────────────────────────────── */

  function ordersContext() {
    const stationCfg = ctx.config && ctx.config.station;
    return {
      clientId: toNum(state.snap && state.snap.clientId, 0),
      sessionId: toNum(state.snap && state.snap.sessionId, 0),
      stationId: stationId(),
      stationName: (state.snap && state.snap.stationName)
        || toStr(stationCfg && stationCfg.name)
        || '',
    };
  }

  function allowClientCancel() {
    return ordersAllowClientCancel(state.cfg);
  }

  function clientLabel() {
    return (state.snap && (state.snap.fullName || state.snap.clientName)) || 'Cliente';
  }

  function orderStamp(raw) {
    const text = toStr(raw).trim();
    if (!text) return '';
    const ms = Date.parse(text);
    if (!Number.isFinite(ms)) return '';
    try { return noticeTimeFmt.format(new Date(ms)); } catch { return ''; }
  }

  function orderStatusText(order) {
    if (order.status === 'paid') {
      const method = orderPaymentLabel(order.paymentMethod);
      const when = orderStamp(order.paidAt || order.confirmedAt || order.createdAt);
      return `Pagado${method ? ` (${method})` : ''}${when ? ` · ${when}` : ''}`;
    }
    if (order.status === 'ready') return 'Listo para retirar';
    if (order.status === 'delivered') {
      const when = orderStamp(order.deliveredAt || order.confirmedAt);
      return `Entregado${when ? ` · ${when}` : ''}`;
    }
    if (order.status === 'preparing') return 'En preparación';
    if (order.status === 'cancelled') {
      const when = orderStamp(order.cancelledAt);
      return `Cancelado${when ? ` · ${when}` : ''}`;
    }
    return order.confirmedAt ? 'Confirmado — se paga en caja' : 'Pendiente — se paga en caja';
  }

  function orderBadge(status) {
    if (status === 'paid') return { label: 'Pagado', cls: 'badge--ok' };
    if (status === 'ready') return { label: 'Listo', cls: 'badge--ok' };
    if (status === 'delivered') return { label: 'Entregado', cls: 'badge--ok' };
    if (status === 'preparing') return { label: 'Preparando', cls: 'badge--info' };
    if (status === 'cancelled') return { label: 'Cancelado', cls: 'badge--err' };
    return { label: 'Pendiente', cls: 'badge--warn' };
  }

  function buildClientChatEntry(text) {
    const snap = state.snap || {};
    return {
      id: `chat-${Date.now()}`,
      channel: 'cashier',
      sender: clientLabel(),
      sender_role: 'client',
      client_id: toNum(snap.clientId, 0) || undefined,
      client_tier: toStr(snap.tier).toLowerCase() || undefined,
      station_name: toStr(snap.stationName) || (ctx.config && ctx.config.station && ctx.config.station.name) || undefined,
      text,
      created_at: new Date().toISOString(),
      read_by_admin: false,
    };
  }

  function emitOrderEvent(action, order) {
    try {
      if (ctx.realtime && typeof ctx.realtime.send === 'function') {
        ctx.realtime.send({
          type: 'cafeteria_order',
          action,
          order_id: order && order.id,
          station_name: ordersContext().stationName,
        });
      }
    } catch { /* WS caído: el polling y la config alcanzan */ }
  }

  function renderOrders() {
    if (!refs.orders) return;
    const orders = state.orders || [];
    const pendingCount = orders.filter((order) => order.status === 'pending').length;
    if (refs.ordersBadge) {
      setText(refs.ordersBadge, String(pendingCount));
      toggleHidden(refs.ordersBadge, pendingCount === 0);
    }
    toggleHidden(refs.ordersEmpty, orders.length > 0);
    if (!orders.length) {
      setText(refs.ordersEmpty, state.ordersError || 'Sin pedidos recientes.');
    }
    refs.orders.textContent = '';
    const canCancel = allowClientCancel();

    for (const order of orders) {
      const li = document.createElement('li');
      li.className = `pn-order pn-order--${order.status}`;

      const head = document.createElement('div');
      head.className = 'pn-order-head';
      const idEl = document.createElement('span');
      idEl.className = 'pn-order-id mono';
      idEl.textContent = `#${order.id}`;
      const badgeInfo = orderBadge(order.status);
      const badge = document.createElement('span');
      badge.className = `badge pn-order-badge ${badgeInfo.cls}`;
      badge.textContent = badgeInfo.label;
      head.appendChild(idEl);
      head.appendChild(badge);

      const meta = document.createElement('span');
      meta.className = 'pn-order-meta';
      meta.textContent = [order.stationName, orderStamp(order.createdAt)].filter(Boolean).join(' · ');

      const items = document.createElement('span');
      items.className = 'pn-order-items';
      items.textContent = order.items.length
        ? order.items.map((item) => `${item.qty}× ${item.name}`).join(', ')
        : 'Sin detalle de artículos';

      const total = document.createElement('span');
      total.className = 'pn-order-total mono';
      total.textContent = `Total ${money(order.total)}`;

      const statusEl = document.createElement('span');
      statusEl.className = 'pn-order-status';
      statusEl.textContent = orderStatusText(order);

      li.appendChild(head);
      if (meta.textContent) li.appendChild(meta);
      li.appendChild(items);
      li.appendChild(total);
      li.appendChild(statusEl);

      if (order.status === 'pending') {
        const actions = document.createElement('div');
        actions.className = 'pn-order-actions';
        const busy = state.ordersBusy.has(order.id);

        if (!order.confirmedAt) {
          const confirmBtn = document.createElement('button');
          confirmBtn.type = 'button';
          confirmBtn.className = 'btn btn--sm btn--primary';
          confirmBtn.textContent = 'Confirmar pedido';
          confirmBtn.disabled = busy;
          confirmBtn.addEventListener('click', () => { void confirmClientOrder(order); });
          actions.appendChild(confirmBtn);
        }

        if (canCancel) {
          const cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'btn btn--sm btn--danger';
          cancelBtn.textContent = 'Cancelar pedido';
          cancelBtn.disabled = busy;
          cancelBtn.addEventListener('click', () => { void cancelClientOrder(order); });
          actions.appendChild(cancelBtn);
        }

        if (actions.children.length) li.appendChild(actions);
      }

      refs.orders.appendChild(li);
    }
  }

  function applyOrders(rawList, { notify = true } = {}) {
    const orders = normalizeClientOrders(rawList, ordersContext());
    const events = notify && state.ordersLoaded
      ? orderStatusNotifications(state.ordersById, orders)
      : [];
    state.orders = orders;
    state.ordersById = orderBaseline(orders);
    state.ordersLoaded = true;
    state.ordersError = '';
    renderOrders();
    for (const event of events) {
      try { ctx.ui.toast(event.message, event.kind === 'ok' ? 'ok' : 'info'); } catch { /* sin toast */ }
    }
  }

  async function loadOrders({ useCached = false, silent = false } = {}) {
    if (state.disposed) return;
    try {
      let cfg = null;
      if (useCached) {
        cfg = state.cfg || {};
      } else {
        const fresh = await ctx.api.get('/config/');
        if (state.disposed) return;
        cfg = fresh && typeof fresh === 'object' ? fresh : {};
        // Se refrescan solo las claves de pedidos: no se pisa el resto del config.
        state.cfg[ORDERS_KEY] = cfg[ORDERS_KEY];
        state.cfg.cafeteria_orders_json = cfg.cafeteria_orders_json;
        for (const key of ORDER_FLAG_KEYS_CANCEL) {
          if (cfg && Object.prototype.hasOwnProperty.call(cfg, key)) state.cfg[key] = cfg[key];
        }
      }
      const raw = parseArrayLoose(cfg && cfg[ORDERS_KEY]);
      applyOrders(raw, { notify: true });
    } catch (err) {
      if (state.disposed) return;
      state.ordersError = 'No se pudieron leer tus pedidos.';
      if (!silent) {
        setText(refs.ordersEmpty, state.ordersError);
        toggleHidden(refs.ordersEmpty, state.orders.length > 0);
      }
    }
  }

  function scheduleOrdersRefresh(delay = 300) {
    if (state.disposed) return;
    clearTimeout(state.ordersDebounce);
    state.ordersDebounce = setTimeout(() => { void loadOrders({ silent: true }); }, delay);
  }

  async function persistOrderChange(order, fields, chatText) {
    const cfg = await ctx.api.get('/config/');
    if (!cfg || typeof cfg !== 'object') throw new Error('sin configuración');
    const rawList = parseArrayLoose(cfg[ORDERS_KEY]);
    const { list, found } = updateOrderFields(rawList, order.id, fields);
    if (!found) throw new Error('El pedido ya no existe.');
    const chat = parseArrayLoose(cfg[CHAT_MESSAGES_KEY]);
    chat.push(buildClientChatEntry(chatText));
    await ctx.api.post('/config/bulk', {
      items: {
        [ORDERS_KEY]: JSON.stringify(list),
        [CHAT_MESSAGES_KEY]: JSON.stringify(chat.slice(-300)),
      },
    });
    if (state.disposed) return null;
    state.cfg[ORDERS_KEY] = JSON.stringify(list);
    return list;
  }

  async function confirmClientOrder(order) {
    if (state.disposed || !order || state.ordersBusy.has(order.id) || order.confirmedAt) return;
    state.ordersBusy.add(order.id);
    renderOrders();
    try {
      const now = new Date().toISOString();
      const list = await persistOrderChange(
        order,
        { confirmed_at: now, confirmed_by: 'client' },
        `Pedido #${order.id} confirmado por el cliente (${money(order.total)}).`,
      );
      if (!list) return;
      applyOrders(list, { notify: false });
      emitOrderEvent('confirmed', order);
      ctx.ui.toast('Pedido confirmado. Avisamos al mostrador.', 'ok');
    } catch (err) {
      if (state.disposed) return;
      const detail = toStr(err && (err.detail || err.message)).trim();
      ctx.ui.toast(detail ? `No se pudo confirmar el pedido: ${detail}` : 'No se pudo confirmar el pedido.', 'err');
    } finally {
      state.ordersBusy.delete(order.id);
      if (!state.disposed) renderOrders();
    }
  }

  async function cancelClientOrder(order) {
    if (state.disposed || !order || state.ordersBusy.has(order.id) || !allowClientCancel()) return;
    const ok = await ctx.ui.confirm({
      title: 'Cancelar pedido',
      text: `¿Cancelar el pedido #${order.id} de cafetería (${money(order.total)})?`,
      ok: 'Cancelar pedido',
      cancel: 'Volver',
    });
    if (!ok || state.disposed) return;
    state.ordersBusy.add(order.id);
    renderOrders();
    try {
      const now = new Date().toISOString();
      const list = await persistOrderChange(
        order,
        { status: 'cancelled', cancelled_at: now, cancelled_by: 'client' },
        `Pedido #${order.id} cancelado por el cliente.`,
      );
      if (!list) return;
      applyOrders(list, { notify: false });
      emitOrderEvent('cancelled', order);
      ctx.ui.toast('Pedido cancelado.', 'info');
    } catch (err) {
      if (state.disposed) return;
      const detail = toStr(err && (err.detail || err.message)).trim();
      ctx.ui.toast(detail ? `No se pudo cancelar el pedido: ${detail}` : 'No se pudo cancelar el pedido.', 'err');
    } finally {
      state.ordersBusy.delete(order.id);
      if (!state.disposed) renderOrders();
    }
  }

  /* ── snapshot: aplicar / resincronizar ───────────────────────────────── */

  function applySnapshot(fresh, { silent = false } = {}) {
    if (!fresh) return false;
    const previous = state.snap;
    state.snap = fresh;
    state.baseAt = performance.now();
    state.warnedExpiring = false;
    state.expiredNotified = false;

    paintChrome();
    paintClock();

    if (fresh.status === 'paused') {
      if (!silent) {
        ctx.ui.toast('El operador pausó la sesión.', 'info');
      }
      goPause(fresh);
      return true;
    }

    // La sesión cambió (otro cliente en la misma PC): recargar datos del cliente.
    const changedClient = !previous || previous.clientId !== fresh.clientId ||
      previous.sessionId !== fresh.sessionId;
    if (changedClient) {
      void refreshBenefits();
      void refreshNotices();
      void loadAvatar(fresh.clientId);
    }
    return true;
  }

  async function resync(reason) {
    if (state.disposed) return;
    const result = await fetchActiveSnapshot();
    if (state.disposed) return;

    if (result.snap) {
      applySnapshot(result.snap, { silent: true });
      return;
    }
    if (result.ok && state.snap) {
      // El servidor respondió y la sesión ya no está entre las activas.
      console.info('[panel] sesión ausente al resincronizar:', reason);
      await finishSession('La sesión terminó. Vuelve a iniciar sesión.');
    }
  }

  function scheduleResync(delay = 400) {
    if (state.disposed) return;
    clearTimeout(state.resyncDebounce);
    state.resyncDebounce = setTimeout(() => { void resync('WS'); }, delay);
  }

  /* ── navegación ──────────────────────────────────────────────────────── */

  async function finishSession(reason) {
    if (state.disposed) return;
    state.disposed = true;
    try { await ctx.session.clear(); } catch { /* el host puede estar caído */ }
    ctx.ui.toast(reason, 'info');
    ctx.ui.screen('lockscreen');
  }

  function goPause(snap) {
    if (state.disposed) return;
    state.disposed = true;
    try {
      sessionStorage.setItem(PAUSE_HANDOFF_KEY, JSON.stringify(snap || state.snap || {}));
    } catch { /* sin sessionStorage: pause.js vuelve a pedir el snapshot */ }
    ctx.ui.screen('pause');
  }

  /* ── acciones del cliente ────────────────────────────────────────────── */

  function snapshotOptions() {
    return {
      snapshot: state.snap,
      // El panel resincroniza el snapshot cada 30 s: los diálogos que muestran
      // datos de la sesión deben leerlo fresco, no congelado al abrirse.
      getSnapshot: () => state.snap,
      // Tiempo/costo/restante calculados en local por el panel (sin red por tick).
      live: () => currentView(),
      config: state.cfg,
      money,
      intFmt,
    };
  }

  /* ── menú de juegos completo (app original embebida, ui/menu/) ───────── */

  /**
   * Si el host ya expone el puente /native/menu/* se abre el menú completo del
   * dueño (app original, misma ventana WebView2). Si todavía no existe, se cae
   * al catálogo local (games.js) como respaldo, sin romper la sesión.
   */
  async function openGameMenu() {
    if (state.windowMode !== 'normal') {
      state.menuWasOpen = true;
      return;
    }
    const token = (typeof ctx.api.token === 'string' && ctx.api.token)
      || (() => { try { return sessionStorage.getItem('host_token') || ''; } catch { return ''; } })();
    try {
      await ctx.api.native('/native/menu/state', undefined, 'GET');
    } catch (err) {
      const status = err && err.status;
      if (status === 404 || status === 405 || status === 501 || !status || status === 502 || status === 503) {
        ctx.ui.toast('El menú completo todavía no está disponible; abriendo el catálogo de juegos local.', 'info');
        gamesDialog.open(ctx, snapshotOptions());
        return;
      }
      ctx.ui.toast('No se pudo abrir el menú de juegos. Intenta de nuevo.', 'err');
      return;
    }
    // El menú se abre en un IFRAME a pantalla completa (no se navega): así no
    // aparece el diálogo del navegador "¿Abandonar sitio?" y al cerrarlo se
    // vuelve al panel sin recargar. El shim del menú avisa con postMessage.
    const suffix = token
      ? `?t=${encodeURIComponent(token)}&embed=1`
      : '?embed=1';
    if (menuFrame) return;
    const frame = document.createElement('iframe');
    frame.id = 'pn-menu-frame';
    frame.className = 'pn-menu-frame';
    frame.setAttribute('allow', 'fullscreen');
    frame.setAttribute('title', 'Menú de juegos');
    frame.addEventListener('load', () => {
      // app.js oculta la pantalla de carga (duration 0) cuando el menú está listo.
      window.dispatchEvent(new CustomEvent('rg-menu-ready'));
    }, { once: true });
    frame.src = `menu/index.html${suffix}`;
    document.body.appendChild(frame);
    menuFrame = frame;
    document.documentElement.classList.add('pn-menu-open');
    window.addEventListener('message', onMenuMessage);
  }

  let menuFrame = null;

  function closeGameMenu() {
    if (!menuFrame) return;
    window.removeEventListener('message', onMenuMessage);
    try { menuFrame.remove(); } catch { /* ya estaba */ }
    menuFrame = null;
    document.documentElement.classList.remove('pn-menu-open');
  }

  function onMenuMessage(ev) {
    const data = ev && ev.data;
    if (data && data.__rgclose === true) {
      state.menuWasOpen = false;
      closeGameMenu();
    }
  }

  // El jugador no puede cerrar su sesión: la termina el operador desde
  // Estaciones. (Se puede habilitar con `client_allow_logout` en la config.)
  function isPublicLimitedSession() {
    const snap = state.snap;
    if (!snap) return false;
    const isPublic = snap.sessionMode === 'public';
    const limited = (Number(snap.minutesLimit) || 0) > 0 || (Number(snap.moneyLimit) || 0) > 0;
    return isPublic && limited;
  }

  function applyLogoutVisibility() {
    if (!refs.actLogout) return;
    // En sesiones por tiempo de Público (sin cuenta) el jugador NO puede
    // cerrar: debe cobrar el operador. En el resto, según configuración.
    if (isPublicLimitedSession()) {
      refs.actLogout.hidden = true;
      refs.actLogout.style.display = 'none';
      return;
    }
    const permitido = Boolean(state.cfg && state.cfg.client_allow_logout === 'true');
    refs.actLogout.hidden = !permitido;
    refs.actLogout.style.display = permitido ? '' : 'none';
  }

  async function onLogout() {
    if (isPublicLimitedSession()) {
      ctx.ui.toast('Esta sesión la cobra el operador desde caja.', 'info');
      return;
    }
    if (state.loggingOut) return;
    const ok = await ctx.ui.confirm({
      title: 'Cerrar sesión',
      text: 'Se cerrará tu sesión y el operador cobrará el tiempo consumido. ¿Continuar?',
      ok: 'Cerrar sesión',
      cancel: 'Seguir usando',
    });
    if (!ok) return;

    state.loggingOut = true;
    const sessionId = state.snap && state.snap.sessionId;
    let settled = null;
    try {
      if (sessionId) {
        // Cliente registrado: el total se descuenta de su cuenta (saldo).
        const response = await ctx.api.post(`/stations/sessions/${sessionId}/end`, { payment_method: 'wallet' });
        settled = response && typeof response === 'object' ? response : null;
      }
    } catch (err) {
      const status = err && err.status;
      if (status !== 404) {
        // 404 = la sesión ya no existía (el operador la cerró): se sale igual.
        state.loggingOut = false;
        const detail = toStr(err && (err.detail || err.message)) || 'sin conexión';
        ctx.ui.toast(`No se pudo cerrar la sesión: ${detail}`, 'err');
        return;
      }
    }
    state.loggingOut = false;

    const charged = settled && Number.isFinite(Number(settled.cost)) ? Number(settled.cost) : null;
    await finishSession(
      charged !== null
        ? `Sesión cerrada. Total cobrado: ${money(charged)}`
        : 'Sesión cerrada. ¡Gracias!',
    );
  }

  /* ── soporte remoto (/native/status) ─────────────────────────────────── */

  async function pollNativeStatus() {
    if (state.disposed) return;
    if (document.hidden) return;
    let status = null;
    try {
      status = await ctx.native.status();
    } catch {
      return;
    }
    if (state.disposed || !status) return;

    const connected = Boolean(status.monitor_connected);
    toggleHidden(refs.remote, !connected);
    if (connected && !state.remoteSeen) {
      state.remoteSeen = true;
      console.info('[panel] soporte remoto activo');
      ctx.ui.toast('Soporte remoto activo: el operador está conectado.', 'info');
      pushNotice({
        id: `remote-${Date.now()}`,
        title: 'Soporte remoto',
        message: 'El operador está conectado a esta PC.',
        notification_type: 'info',
        created_at: new Date().toISOString(),
      });
    }
    if (!connected) state.remoteSeen = false;
  }

  /* ── suscripciones WS ────────────────────────────────────────────────── */

  function ownsStation(message) {
    const msgStation = toNum(firstOf(message || {}, ['station_id', 'stationId']), 0);
    const mine = stationId();
    if (!msgStation || !mine) return true;
    return msgStation === mine;
  }

  function ownsSession(message) {
    const msgSession = toNum(firstOf(message || {}, ['session_id', 'sessionId']), 0);
    const mine = state.snap && state.snap.sessionId;
    if (!msgSession || !mine) return true;
    return msgSession === mine;
  }

  function subscribe() {
    const add = (type, handler) => {
      try { state.unsubs.push(ctx.realtime.on(type, handler)); } catch { /* WS caído */ }
    };

    add('session_updated', (msg) => {
      if (ownsStation(msg)) scheduleResync(350);
    });
    add('station_updated', (msg) => {
      if (ownsStation(msg)) scheduleResync(350);
    });
    add('session_ended', (msg) => {
      if (!ownsStation(msg) || !ownsSession(msg)) return;
      void finishSession('La sesión terminó. Vuelve a iniciar sesión.');
    });
    add('session_limit_reached', (msg) => {
      if (!ownsStation(msg) || !ownsSession(msg)) return;
      void finishSession('Llegaste al límite de la sesión. Avisá al operador.');
    });
    add('session_paused', (msg) => {
      if (ownsStation(msg) && ownsSession(msg)) goPause(state.snap);
    });
    add('pause_requested', (msg) => {
      if (ownsStation(msg) && ownsSession(msg)) goPause(state.snap);
    });
    add('notification', (msg) => {
      const title = toStr(firstOf(msg, ['title'])).trim() || 'Aviso del operador';
      const message = toStr(firstOf(msg, ['message', 'text'])).trim();
      pushNotice({
        id: firstOf(msg, ['id', 'notification_id']) || `ws-${Date.now()}`,
        title,
        message,
        notification_type: firstOf(msg, ['notification_type', 'type']) || 'info',
        created_at: firstOf(msg, ['created_at']) || new Date().toISOString(),
      });
      ctx.ui.toast(message ? `${title}: ${message}` : title, 'info');
    });
    add('chat_message', () => {
      if (!chatDialog.isOpen()) {
        ctx.ui.toast('Tienes un mensaje nuevo del operador.', 'info');
      }
    });
    add('cafeteria_order', () => {
      // El admin (u otro cliente) tocó un pedido: se relee la config.
      scheduleOrdersRefresh();
    });
  }

  /* ── arranque ────────────────────────────────────────────────────────── */

  // 1) Config del backend (moneda, minutos de aviso) — una sola vez.
  state.cfg = await loadConfig();
  money = makeMoneyFormatter(state.cfg);
  // Con una sesión de cliente en curso el equipo SIEMPRE debe estar bloqueado.
  // Si el técnico había liberado el kiosco desde el bloqueo (o quedó apagado
  // por configuración) el cliente volvía a mostrar su botón en la barra de
  // tareas y la X podía cerrar la aplicación. Se reactiva al montar el panel.
  try { await ctx.native.kiosk(true); } catch { /* demo o host viejo */ }
  // El modo de ventana lo manda el host y sobrevive a los remontajes del panel:
  // si el cliente ya estaba en compacto o mini, se respeta. La preferencia del
  // administrador (`client_dashboard_compact`) solo se aplica desde normal.
  await syncModeFromHost();
  if (state.windowMode === 'normal'
    && (String(state.cfg.client_dashboard_compact || '').toLowerCase() === 'true'
      || state.cfg.client_dashboard_compact === true)) {
    await setWindowMode('compact', { notify: false });
  }
  // Fondo configurado desde el admin (imagen/video) para el panel.
  let clientBgCleanup = setupClientBackground(state.cfg, 'panel', root);
  intFmt = new Intl.NumberFormat('es-MX');
  noticeTimeFmt = new Intl.DateTimeFormat('es-MX', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
  });
  if (refs.note) {
    const warn = warnMinutes();
    setText(refs.note, `El tiempo y el costo se calculan en este equipo; se ajustan con el servidor (aviso a los ${warn} min).`);
  }

  // 2) Snapshot inicial: SIEMPRE se intenta el servidor (la lockscreen deja en
  //    ctx.session.user solo el cliente, sin session_id/tiempo/tarifa).
  const persisted = normalizeSnapshot(ctx.session.user);
  let bootResult = await fetchActiveSnapshot();
  let initial = bootResult.snap || persisted;
  if (!initial) {
    // Un fallo de red puntual no debe devolver al bloqueo: se reintenta una vez
    // antes de decidir que no hay sesión (eso provocaba un ida y vuelta entre
    // panel y bloqueo cada pocos segundos).
    await new Promise((resolve) => { setTimeout(resolve, 1200); });
    bootResult = await fetchActiveSnapshot();
    initial = bootResult.snap || persisted;
  }
  if (!bootResult.ok && persisted) {
    ctx.ui.toast('Sin conexión con el servidor; el reloj se calcula en local.', 'info');
  }

  if (!initial) {
    ctx.log('panel: sin sesión activa; se vuelve al bloqueo');
    ctx.ui.toast('No hay una sesión activa en esta PC.', 'err');
    ctx.ui.screen('lockscreen');
    return function cleanup() { /* nada montado */ };
  }
  ctx.log(`panel: montado (estación ${stationId() || '?'}, modo ${state.windowMode})`);

  state.snap = initial;
  state.baseAt = performance.now();
  setText(refs.userName, initial.fullName || initial.clientName || 'Cliente');
  paintChrome();
  paintClock();
  paintNotices();
  paintPerks(null);
  // Pedidos de cafetería: primera lectura con la config ya cargada (sin otra red).
  void loadOrders({ useCached: true });

  if (initial.status === 'paused') {
    goPause(initial);
    return function cleanup() { /* derivó a pause antes de montar */ };
  }

  // 3) Un único interval local (reloj) + 30 s de resincronización + 10 s nativo.
  state.tickTimer = setInterval(paintClock, TICK_MS);
  state.windowModeTimer = setInterval(() => { void syncWindowModeFromHost(); }, 2000);
  setTimeout(() => { void syncWindowModeFromHost(); }, 800);
  state.resyncTimer = setInterval(() => { void resync('timer'); }, RESYNC_MS);
  state.statusTimer = setInterval(() => { void pollNativeStatus(); }, NATIVE_STATUS_MS);
  // 3.b Pedidos de cafetería: solo mientras el panel está montado, cada 15 s.
  state.ordersTimer = setInterval(() => { void loadOrders({ silent: true }); }, CLIENT_ORDERS_POLL_MS);

  // 4) Datos que no bloquean el render.
  void refreshBenefits();
  void refreshNotices();
  void loadAvatar(initial.clientId);
  void pollNativeStatus();

  // 5) WS: todo evento solo dispara un refetch HTTP (nunca cálculo con payload).
  subscribe();

  // 6) Acciones.
  on(refs.actGames, 'click', async () => {
    if (state.windowMode !== 'normal') await setWindowMode('normal', { notify: false });
    void openGameMenu();
  });
  on(refs.actPrint, 'click', () => {
    printDialog.open(ctx, snapshotOptions());
  });
  on(refs.actCafeteria, 'click', () => {
    cafeteriaDialog.open(ctx, snapshotOptions());
  });
  on(refs.actLogout, 'click', () => { void onLogout(); });
  on(refs.compactToggle, 'click', () => {
    void setWindowMode(state.windowMode === 'normal' ? 'compact' : 'normal');
  });
  // "Minimizar" respeta lo que eligió el administrador: mini barra, bandeja de
  // notificaciones, barra de tareas o nada.
  on(refs.miniToggle, 'click', () => { void minimizeClient(); });
  on(refs.miniExpand, 'click', () => { void setWindowMode('compact'); });
  on(refs.miniGames, 'click', () => { void openMenuFromMini(); });


// Respaldo mínimo del chat: si el diálogo principal no puede construirse,
// se abre este panel simple con el mismo endpoint de soporte.
function openChatFallback(ctx, state) {
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(3,6,14,.8);display:flex;align-items:center;justify-content:center;padding:24px';
  const card = document.createElement('div');
  card.style.cssText = 'width:min(520px,94vw);max-height:80vh;display:flex;flex-direction:column;background:#0b1020;border:1px solid #263048;border-radius:16px;padding:16px;color:#e8edf7;font-size:14px';
  card.innerHTML = [
    '<h3 style="margin:0 0 8px;font-size:16px">Chat con soporte</h3>',
    '<div id="fb-thread" style="flex:1;overflow:auto;min-height:160px;border:1px solid #263048;border-radius:10px;padding:10px;margin-bottom:10px;font-size:13px;color:#cfd9ea">Cargando mensajes…</div>',
    '<textarea id="fb-input" placeholder="Escribí un mensaje al mostrador…" style="width:100%;min-height:64px;background:#0e1526;color:#e8edf7;border:1px solid #263048;border-radius:10px;padding:8px;font:inherit"></textarea>',
    '<p id="fb-msg" style="min-height:16px;margin:6px 0;color:#ffb4b4;font-size:12px"></p>',
    '<div style="display:flex;gap:8px"><button id="fb-send" class="btn btn--primary" type="button">Enviar</button><button id="fb-close" class="btn" type="button">Cerrar</button></div>',
  ].join('');
  overlay.appendChild(card);
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  card.querySelector('#fb-close').addEventListener('click', close);
  
  const thread = card.querySelector('#fb-thread');
  const msg = card.querySelector('#fb-msg');
  const station = (state && (state.stationId || state.station_id)) || (ctx && ctx.config && ctx.config.station && ctx.config.station.id) || null;

  async function load() {
    try {
      const rows = station
        ? await ctx.api.get('/support/messages', { station_id: station })
        : [];
      thread.innerHTML = '';
      const list = Array.isArray(rows) ? rows : [];
      if (!list.length) thread.textContent = 'Aún no hay mensajes. Escribí abajo y el mostrador te responderá.';
      for (const m of list.slice(-40)) {
        const line = document.createElement('div');
        line.style.cssText = 'margin:4px 0;padding:6px 8px;border-radius:8px;'
          + (m.author === 'client' ? 'background:#12233f;' : 'background:#0e1526;');
        line.textContent = `${m.author === 'client' ? 'Yo' : 'Mostrador'}: ${m.body || ''}`;
        thread.appendChild(line);
      }
      thread.scrollTop = thread.scrollHeight;
    } catch (err) {
      thread.textContent = 'No se pudieron cargar los mensajes.';
    }
  }

  card.querySelector('#fb-send').addEventListener('click', async () => {
    const input = card.querySelector('#fb-input');
    const body = (input.value || '').trim();
    if (!body) { msg.textContent = 'Escribí un mensaje.'; return; }
    try {
      await ctx.api.post('/support/messages', {
        station_id: station,
        body,
        author_name: (state && (state.fullName || state.full_name)) || 'Cliente',
        peer: null,
      });
      input.value = '';
      msg.style.color = '#7ee0a6';
      msg.textContent = 'Enviado.';
      void load();
    } catch (err) {
      msg.style.color = '#ffb4b4';
      msg.textContent = (err && err.detail) || (err && err.message) || 'No se pudo enviar.';
    }
  });

  void load();
  setInterval(() => { if (document.body.contains(overlay)) void load(); }, 5000);
}

  // Delegación: si algún binding temprano falla, estos dos siguen funcionando.
  if (!root.dataset.rgDelegated) {
    root.dataset.rgDelegated = '1';
    root.addEventListener('click', (ev) => {
      const target = ev.target && ev.target.closest ? ev.target : null;
      if (!target) return;
      if (target.closest('#pn-act-chat')) {
        ev.preventDefault();
        if (window.RGSupportChat && typeof window.RGSupportChat.open === 'function') return;
        setChatDot(0);
        let chatOptions = {};
        try { chatOptions = snapshotOptions() || {}; } catch (optErr) { console.warn('[panel] snapshot', optErr); }
        try {
          supportChat.open(ctx, chatOptions);
        } catch (err) {
          console.warn('[panel] chat nuevo', err);
          try {
            chatDialog.open(ctx, chatOptions);
          } catch (err2) {
            console.warn('[panel] chat clásico', err2);
            try { ctx.ui.toast(`Chat: ${err2.message || err2}`, 'err'); } catch { /* sin toast */ }
            try {
              // Aviso visible y persistente con el error real (para diagnosticar).
              let banner = document.getElementById('rg-chat-error');
              if (!banner) {
                banner = document.createElement('div');
                banner.id = 'rg-chat-error';
                banner.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:10060;max-width:70vw;'
                  + 'background:#2a1418;border:1px solid #7f1d1d;color:#ffd7d7;border-radius:10px;padding:8px 10px;'
                  + 'font:12px/1.4 "Segoe UI",Arial,sans-serif;white-space:pre-wrap';
                banner.addEventListener('click', () => banner.remove());
                document.body.appendChild(banner);
              }
              banner.textContent = `Chat no disponible: ${String((err2 && (err2.stack || err2.message)) || err2).slice(0, 400)}\n(click para cerrar)`;
            } catch (e3) { /* sin banner */ }
            openChatFallback(ctx, state);
          }
        }
        return;
      }
      const optBtn = target.closest('#pn-options-toggle');
      if (optBtn) {
        ev.preventDefault();
        ev.stopPropagation();
        toggleOptions();
      }
    });
  }

  /* ── opciones habilitadas según la config del servidor ─────────────────
     No se duplican opciones en el admin: se reusan las claves existentes.
       panel_options_menu        → muestra el botón «Opciones»
       client_can_transfer_balance → ítem «Traspasar saldo»
       allow_terminal_switch     → ítem «Cambiar de terminal»
       member_can_change_password (miembros) → ítem «Editar mi perfil»      */

  /* ── pared de PCs del local (solo dashboard compacto) ──────────────────── */
  const WALL_REFRESH_MS = 10_000;
  let wallTimer = 0;

  function wallStatusClass(status) {
    const value = String(status || '').toLowerCase();
    if (value === 'in_use') return 'is-busy';
    if (value === 'paused') return 'is-paused';
    if (value === 'offline') return 'is-offline';
    if (value === 'maintenance') return 'is-maintenance';
    return 'is-free';
  }

  function wallStatusLabel(status) {
    const value = String(status || '').toLowerCase();
    if (value === 'in_use') return 'En uso';
    if (value === 'paused') return 'En pausa';
    if (value === 'offline') return 'Apagada';
    if (value === 'maintenance') return 'Mantenimiento';
    return 'Libre';
  }

  function mmss(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const p = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
  }

  function renderWall(stations, sessions) {
    if (!refs.wall) return;
    const byId = new Map();
    for (const row of (Array.isArray(sessions) ? sessions : [])) {
      const key = String((row && (row.station_id ?? row.id)) || '');
      if (key) byId.set(key, row);
    }
    refs.wall.textContent = '';
    const ownId = String((state.cfg && state.cfg.station && state.cfg.station.id) || '');
    const list = Array.isArray(stations) ? stations : [];
    for (const station of list) {
      const id = String(station && station.id);
      const live = byId.get(id) || null;
      const tile = document.createElement('div');
      tile.className = `pn-wall-tile ${wallStatusClass(station && station.status)}${id === ownId ? ' is-own' : ''}`;
      tile.setAttribute('role', 'listitem');
      const name = document.createElement('span');
      name.className = 'pn-wall-name';
      name.textContent = (station && station.name) || `PC ${id}`;
      const status = document.createElement('span');
      status.className = 'pn-wall-status';
      status.textContent = wallStatusLabel(station && station.status);
      const time = document.createElement('span');
      time.className = 'pn-wall-time mono';
      const remaining = live && (live.remaining_seconds !== undefined ? live.remaining_seconds : null);
      const elapsed = live && (live.elapsed_seconds !== undefined ? live.elapsed_seconds : null);
      if (id === ownId) {
        time.textContent = (state.snap && state.snap.elapsed !== undefined)
          ? mmss(state.snap.elapsed)
          : (elapsed !== null && elapsed !== undefined ? mmss(elapsed) : '—');
      } else if (remaining !== null && remaining !== undefined) {
        time.textContent = mmss(remaining);
      } else if (elapsed !== null && elapsed !== undefined) {
        time.textContent = mmss(elapsed);
      } else {
        time.textContent = '';
      }
      tile.appendChild(name);
      tile.appendChild(status);
      tile.appendChild(time);
      refs.wall.appendChild(tile);
    }
  }

  async function loadWall() {
    if (state.disposed || state.windowMode !== 'compact' || !refs.wall) return;
    try {
      const [stations, sessions] = await Promise.all([
        ctx.api.get('/stations/').catch(() => []),
        ctx.api.get('/dashboard/active-sessions').catch(() => []),
      ]);
      if (state.disposed) return;
      renderWall(stations, sessions);
    } catch {
      /* sin datos: se mantiene lo que había */
    }
  }

  function startWall() {
    if (!refs.wall) return;
    stopWall();
    void loadWall();
    wallTimer = window.setInterval(() => { void loadWall(); }, WALL_REFRESH_MS);
  }

  function stopWall() {
    if (wallTimer) {
      window.clearInterval(wallTimer);
      wallTimer = 0;
    }
  }

  function applyPanelOptions() {
    const opts = state.panelOptions || {};
    const enabled = opts.enabled !== false;
    // Si está deshabilitado en el admin se oculta; el modo lo maneja el CSS.
    if (refs.optionsToggle) refs.optionsToggle.classList.toggle('hidden', !enabled);
    if (refs.optProfile) refs.optProfile.classList.toggle('hidden', opts.profile === false);
    if (refs.optTransfer) refs.optTransfer.classList.toggle('hidden', opts.transfer === false);
    if (refs.optStation) refs.optStation.classList.toggle('hidden', opts.station === false);
    if (refs.optCode) refs.optCode.classList.remove('hidden');
  }

  async function loadPanelOptions() {
    try {
      // Reusa la config ya cargada en el panel: antes se pedía /config/ en cada
      // montaje y con sesiones que entran y salen eso pesaba en la interfaz.
      let cfg = state.cfg;
      if (!cfg || typeof cfg !== 'object') cfg = await ctx.api.get('/config/');
      const raw = cfg ? cfg.client_runtime_options_json : null;
      const runtime = typeof raw === 'string' ? JSON.parse(raw) : (raw || {});
      const gen = (runtime && runtime.session_general) || {};
      const mem = (runtime && runtime.member_sessions) || {};
      state.panelOptions = {
        enabled: gen.panel_options_menu !== false,
        transfer: gen.client_can_transfer_balance !== false,
        station: gen.allow_terminal_switch !== false,
        profile: mem.member_can_change_password !== false,
      };
    } catch {
      state.panelOptions = { enabled: true, profile: true, transfer: true, station: true };
    }
    applyPanelOptions();
  }


  /* ── publicidad y visibilidad del dashboard (config del administrador) ── */
  const adsState = { items: [], index: 0, timer: 0 };

  function adSources(url) {
    const file = String(url || '').split('/').pop();
    const cfg = ctx.config || {};
    const base = String(cfg.server || cfg.server_url || '').replace(/\/+$/, '');
    const token = (ctx.api && ctx.api.token) || '';
    const list = [];
    if (base) list.push(`${base}/api/config/ads/file/${encodeURIComponent(file)}`);
    list.push(`/api/config/ads/file/${encodeURIComponent(file)}?t=${encodeURIComponent(token)}`);
    list.push(String(url || ''));
    return [...new Set(list.filter(Boolean))];
  }

  function paintAd() {
    const box = document.getElementById('pn-ads');
    const img = document.getElementById('pn-ads-img');
    if (!box || !img) return;
    const item = adsState.items[adsState.index];
    if (!item) { box.hidden = true; return; }
    const sources = adSources(item.url);
    adsState.attempt = 0;
    img.onerror = async () => {
      adsState.attempt += 1;
      if (adsState.attempt < sources.length) {
        img.src = sources[adsState.attempt];
        return;
      }
      // Último recurso: bajar la imagen con el token del host (blob).
      if (!adsState.blobTried) {
        adsState.blobTried = true;
        try {
          const file = String(item.url || '').split('/').pop();
          const resp = await ctx.api.raw(`/config/ads/file/${encodeURIComponent(file)}`);
          if (resp && resp.ok) {
            const blob = await resp.blob();
            img.src = URL.createObjectURL(blob);
            box.hidden = false;
            return;
          }
        } catch (err) { /* sin blob */ }
      }
      adsState.failed = (adsState.failed || 0) + 1;
      if (adsState.failed >= adsState.items.length) {
        box.hidden = true;
        return;
      }
      adsState.index = (adsState.index + 1) % adsState.items.length;
      paintAd();
    };
    img.onload = () => { adsState.failed = 0; adsState.blobTried = false; };
    img.src = sources[0];
    img.alt = item.title || 'Publicidad';
    box.hidden = false;
  }

  function startAds(seconds) {
    if (adsState.timer) clearInterval(adsState.timer);
    adsState.timer = 0;
    if (adsState.items.length < 2) return;
    const delay = Math.max(3, Math.min(120, Number(seconds) || 8)) * 1000;
    adsState.timer = setInterval(() => {
      if (document.hidden) return;
      adsState.index = (adsState.index + 1) % adsState.items.length;
      paintAd();
    }, delay);
  }

  async function loadDashboardConfig() {
    let cfg = null;
    try { cfg = await ctx.api.get('/config/'); } catch { return; }
    if (!cfg) return;
    try {
      const ads = JSON.parse(cfg.kiosk_ads_json || '[]');
      adsState.items = Array.isArray(ads) ? ads.filter((x) => x && x.url) : [];
      adsState.index = 0;
      paintAd();
      startAds(cfg.kiosk_ads_seconds);
    } catch { /* sin publicidad */ }
    let sections = {};
    try { sections = JSON.parse(cfg.kiosk_dash_sections_json || '{}') || {}; } catch { sections = {}; }
    const toggle = (id, visible) => {
      const node = document.getElementById(id);
      if (node) node.hidden = visible === false;
    };
    toggle('pn-top', sections.header);
    toggle('pn-clock-card', sections.clock);
    toggle('pn-notices-card', sections.notices);
    toggle('pn-orders-card', sections.orders);
    toggle('pn-perks-card', sections.perks);
    if (sections.ads === false) {
      const box = document.getElementById('pn-ads');
      if (box) box.hidden = true;
    }
    const mobileOpt = document.getElementById('pn-opt-mobile');
    if (mobileOpt) mobileOpt.hidden = sections.qr === false;

    // Organización de los cuadros (orden y ancho) definida en el administrador.
    let layout = {};
    try { layout = JSON.parse(cfg.kiosk_dash_layout_json || '{}') || {}; } catch { layout = {}; }
    const blocks = {
      ads: document.getElementById('pn-ads'),
      clock: document.getElementById('pn-clock-card'),
      notices: document.getElementById('pn-notices-card'),
      orders: document.getElementById('pn-orders-card'),
      perks: document.getElementById('pn-perks-card'),
      actions: document.getElementById('pn-actions'),
    };
    const spans = layout.span || {};
    // La grilla se fija por JS para no depender de la versión del CSS instalada:
    // siempre 12 columnas, spans del administrador y alto repartido.
    const dash = document.getElementById('pn-dash');
    if (dash) {
      dash.style.display = 'grid';
      dash.style.gridTemplateColumns = 'repeat(12, minmax(0, 1fr))';
      dash.style.gridAutoRows = 'minmax(120px, 1fr)';
      dash.style.alignContent = 'stretch';
      dash.style.gap = '10px';
    }
    for (const [key, node] of Object.entries(blocks)) {
      if (!node) continue;
      const span = Number(spans[key]);
      if (Number.isFinite(span) && span > 0) node.style.gridColumn = `span ${Math.min(12, Math.max(1, Math.round(span)))}`;
    }
    // Filas como en la vista previa: alto natural por fila.
    try {
      const orderList = Array.isArray(layout.order) ? layout.order.filter((k) => blocks[k]) : [];
      for (const key of Object.keys(blocks)) if (!orderList.includes(key)) orderList.push(key);
      const sequence = orderList;
      const rows = [];
      let used = 0;
      let current = [];
      for (const key of sequence) {
        const span = Math.min(12, Math.max(1, Math.round(Number(spans[key]) || 12)));
        if (used + span > 12 && current.length) { rows.push(current); current = []; used = 0; }
        current.push(key);
        used += span;
      }
      if (current.length) rows.push(current);
      // Solo la primera fila absorbe el alto sobrante; el resto queda compacto
      // como en la vista previa.
      dash.style.gridTemplateRows = rows
        .map((rowKeys, index) => (index === 0 ? 'minmax(140px, 1fr)' : 'auto'))
        .join(' ');
    } catch { /* sin filas explícitas */ }

    // Escalado al ancho real (misma geometría que la vista previa).
    const scaleHost = document.getElementById('pn-scale');
    const fitScale = () => {
      if (!scaleHost || !dash) return;
      const parent = scaleHost.parentElement || scaleHost;
      const availW = Math.max(320, scaleHost.clientWidth || parent.clientWidth || 1080);
      const topBar = document.getElementById('pn-top');
      const top = topBar ? Math.max(0, topBar.getBoundingClientRect().bottom) : 80;
      const availH = Math.max(240, window.innerHeight - top - 30);
      const virtualW = Math.max(1080, availW);
      dash.style.width = `${virtualW}px`;
      const s = Math.min(1, availW / virtualW);
      dash.style.transform = `scale(${s})`;
      dash.style.height = `${Math.max(240, availH / s)}px`;
      dash.style.minHeight = `${Math.max(240, availH / s)}px`;
      scaleHost.style.height = `${availH}px`;
      scaleHost.style.display = 'block';
    };
    fitScale();
    if (!window.__rgDashScale && typeof ResizeObserver === 'function') {
      const host = document.getElementById('pn-scale');
      if (host) {
        window.__rgDashScale = new ResizeObserver(() => fitScale());
        window.__rgDashScale.observe(host);
      }
    }
    let actions = {};
    try { actions = JSON.parse(cfg.kiosk_dash_actions_json || '{}') || {}; } catch { actions = {}; }
    const actionMap = {
      games: 'pn-act-games',
      print: 'pn-act-print',
      cafeteria: 'pn-act-cafeteria',
      chat: 'pn-act-chat',
      logout: 'pn-act-logout',
    };
    for (const [key, id] of Object.entries(actionMap)) {
      const btn = document.getElementById(id);
      if (btn) btn.hidden = actions[key] === false;
    }
    const actionBar = document.getElementById('pn-actions');
    if (actionBar) actionBar.hidden = Object.values(actions).every((v) => v === false);

    const order = Array.isArray(layout.order) ? layout.order : [];
    order.forEach((key, index) => {
      const node = blocks[key];
      if (node) node.style.order = String(index + 1);
    });


  }

  async function loadMobileQr() {
    if (!refs.mobileQr) return;
    try {
      const info = await ctx.api.get('/portal/share-url', { view: 'cafe' });
      const url = (info && info.url) || '';
      if (refs.mobileUrl) refs.mobileUrl.textContent = url || 'Configurá el portal en el administrador.';
      const token = (ctx.api && ctx.api.token) || '';
      refs.mobileQr.src = `/api/portal/qr.png?size=260&data=${encodeURIComponent(url)}&t=${encodeURIComponent(token)}`;
    } catch (err) {
      if (refs.mobileUrl) refs.mobileUrl.textContent = 'No se pudo cargar el QR.';
    }
  }

  /* ── más opciones (solo dashboard completo) ───────────────────────────── */

  function toggleOptions(show) {
    if (!refs.options) return;
    const willShow = show === undefined ? refs.options.classList.contains('hidden') : Boolean(show);
    if (willShow) {
      try {
        // El menú vive en <body>: fuera de cualquier contenedor con overflow
        // oculto, posicionado en fixed respecto de la ventana.
        if (refs.options.parentNode !== document.body) document.body.appendChild(refs.options);

        // Puede haber más de un encabezado (completo/compacto): usar el botón
        // realmente visible, no una referencia vieja con tamaño 0.
        let anchor = refs.optionsToggle;
        if (!anchor || !anchor.getBoundingClientRect().width) {
          const visibles = Array.from(document.querySelectorAll('#pn-options-toggle'))
            .filter((node) => {
              const rect = node.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            });
          if (visibles.length) anchor = visibles[0];
        }
        const rect = anchor ? anchor.getBoundingClientRect() : null;
        refs.options.style.position = 'fixed';
        refs.options.style.zIndex = '2147483000';
        refs.options.style.right = 'auto';
        refs.options.style.bottom = 'auto';

        const width = 240;
        if (rect && rect.width) {
          const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
          refs.options.style.left = `${left}px`;
          refs.options.style.top = `${Math.min(rect.bottom + 8, Math.max(8, window.innerHeight - 80))}px`;
        } else {
          // Sin ancla medible: pegado a la derecha, debajo del encabezado.
          refs.options.style.left = `${Math.max(8, window.innerWidth - width - 16)}px`;
          refs.options.style.top = `${Math.min(72, Math.max(8, window.innerHeight - 80))}px`;
        }
      } catch (err) {
        console.warn('[panel] no se pudo posicionar el menú', err);
      }
    }

    if (!willShow && refs.optionsOrigin && refs.options.parentNode === document.body) {
      try { refs.optionsOrigin.appendChild(refs.options); } catch (e) { /* opcional */ }
    }
    refs.options.classList.toggle('hidden', !willShow);
    if (willShow) {
      // Nunca un menú vacío: si todas las opciones están ocultas, se avisa.
      const visibles = Array.from(refs.options.querySelectorAll('.pn-option'))
        .filter((node) => !node.classList.contains('hidden'));
      refs.options.dataset.empty = visibles.length ? '0' : '1';
    }
  }

  function openModal(node) {
    if (!node) return;
    toggleOptions(false);
    node.classList.remove('hidden');
  }

  function closeModals() {
    for (const node of [refs.modalProfile, refs.modalTransfer, refs.modalStation, refs.modalMobile]) {
      if (node) node.classList.add('hidden');
    }
  }

  async function saveProfile() {
    const clientId = state.snap && state.snap.clientId;
    if (!clientId) { ctx.ui.toast('No se pudo identificar tu perfil.', 'err'); return; }
    const name = refs.profileName ? refs.profileName.value.trim() : '';
    const pin = refs.profilePin ? refs.profilePin.value.trim() : '';
    if (pin && !/^\d{4,8}$/.test(pin)) {
      ctx.ui.toast('El PIN debe tener entre 4 y 8 dígitos.', 'err');
      return;
    }
    const payload = {};
    if (name) payload.full_name = name;
    if (pin) payload.pin = pin;
    if (!Object.keys(payload).length) { ctx.ui.toast('No hay cambios para guardar.', 'info'); return; }
    try {
      await ctx.api.put(`/clients/${clientId}`, payload);
      if (name) {
        state.snap.fullName = name;
        setText(refs.userName, name);
      }
      ctx.ui.toast('Perfil actualizado.', 'ok');
      closeModals();
    } catch (err) {
      ctx.ui.toast(err && err.detail ? err.detail : 'No se pudo guardar tu perfil.', 'err');
    }
  }

  async function sendTransfer() {
    const clientId = state.snap && state.snap.clientId;
    const target = refs.transferUser ? refs.transferUser.value.trim() : '';
    const amount = refs.transferAmount ? Number(refs.transferAmount.value) : 0;
    if (!clientId) { ctx.ui.toast('No se pudo identificar tu perfil.', 'err'); return; }
    if (!target) { ctx.ui.toast('Escribí el usuario destino.', 'err'); return; }
    if (!Number.isFinite(amount) || amount <= 0) { ctx.ui.toast('El monto debe ser mayor a cero.', 'err'); return; }
    try {
      await ctx.api.post(`/clients/${clientId}/transfer`, {
        target_username: target, transfer_type: 'balance', amount,
      });
      ctx.ui.toast(`Saldo traspasado a @${target}.`, 'ok');
      if (refs.transferUser) refs.transferUser.value = '';
      if (refs.transferAmount) refs.transferAmount.value = '0.00';
      closeModals();
      void resync('transfer');
    } catch (err) {
      ctx.ui.toast(err && err.detail ? err.detail : 'No se pudo traspasar el saldo.', 'err');
    }
  }

  async function loadFreeStations() {
    if (!refs.stationList) return;
    refs.stationList.textContent = '';
    try {
      const list = await ctx.api.get('/stations/');
      const rows = Array.isArray(list) ? list : [];
      const free = rows.filter((s) => String((s && s.status) || '').toLowerCase() === 'available');
      if (!free.length) {
        const p = document.createElement('p');
        p.className = 'pn-modal-hint';
        p.textContent = 'No hay terminales libres en este momento.';
        refs.stationList.appendChild(p);
        return;
      }
      for (const s of free) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pn-station';
        btn.innerHTML = `<span>${s.name || ('PC ' + s.id)}</span><span>Libre</span>`;
        btn.addEventListener('click', () => {
          ctx.ui.toast('Pedile al operador que mueva tu sesión a esa terminal.', 'info');
        });
        refs.stationList.appendChild(btn);
      }
    } catch {
      const p = document.createElement('p');
      p.className = 'pn-modal-hint';
      p.textContent = 'No se pudo consultar las terminales.';
      refs.stationList.appendChild(p);
    }
  }

  state.panelOptions = { enabled: true, profile: true, transfer: true, station: true };
  void loadPanelOptions();
  void loadDashboardConfig();

  // Delegación en el propio menú: sigue funcionando aunque el menú se mueva
  // a <body> para posicionarse (antes se enlazaba elemento por elemento).
  const onOptionClick = (ev) => {
    const opt = ev.target && ev.target.closest ? ev.target.closest('.pn-option') : null;
    if (!opt) return;
    ev.preventDefault();
    ev.stopPropagation();
    const id = opt.id;
    if (id === 'pn-opt-profile') {
      if (refs.profileName && state.snap) refs.profileName.value = state.snap.fullName || '';
      if (refs.profilePin) refs.profilePin.value = '';
      openModal(refs.modalProfile);
      return;
    }
    if (id === 'pn-opt-transfer') { openModal(refs.modalTransfer); return; }
    if (id === 'pn-opt-station') { openModal(refs.modalStation); void loadFreeStations(); return; }
    if (id === 'pn-opt-code') {
      if (refs.options) refs.options.classList.add('hidden');
      openRedeemCodeDialog(ctx, state);
      return;
    }
    if (id === 'pn-opt-mobile') {
      openModal(refs.modalMobile);
      void loadMobileQr();
    }
  };
  if (refs.options) refs.options.addEventListener('click', onOptionClick);
  on(refs.profileSave, 'click', () => { void saveProfile(); });
  on(refs.transferSend, 'click', () => { void sendTransfer(); });
  root.querySelectorAll('[data-close]').forEach((btn) => {
    on(btn, 'click', () => {
      const id = btn.getAttribute('data-close');
      const node = id ? root.querySelector('#' + id) : null;
      if (node) node.classList.add('hidden');
    });
  });
  try {
    if (ctx.realtime && typeof ctx.realtime.on === 'function') {
      ctx.realtime.on('support_message', (msg) => {
        const payload = (msg && (msg.data || msg)) || {};
        if (String(payload.author || '').toLowerCase() !== 'staff') return;
        if (supportChat.isOpen()) return;
        setChatDot(1);
      });
    }
  } catch (err) { /* sin realtime */ }

  const onDocClick = (ev) => {
    if (refs.options && !refs.options.classList.contains('hidden')) {
      if (refs.options.contains(ev.target) || (refs.optionsToggle && refs.optionsToggle.contains(ev.target))) return;
      toggleOptions(false);
    }
  };
  document.addEventListener('click', onDocClick);
  state.listeners.push(() => {
    document.removeEventListener('click', onDocClick);
    try {
      if (refs.options && refs.options.parentNode === document.body) {
        // Se devuelve a su sitio para que el próximo montaje lo encuentre.
        if (refs.optionsOrigin && refs.optionsOrigin.isConnected) {
          refs.optionsOrigin.appendChild(refs.options);
        } else {
          refs.options.remove();
        }
      }
    } catch (err) { /* ya quitado */ }
  });

  // "Minimizar" disponible también en el dashboard completo.
  const bannerCleanup = setupCompactBanner();
  state.listeners.push(() => {
    try { bannerCleanup(); } catch { /* ya limpiado */ }
  });

  // Arrastrar el compacto por su cabecera. La mini barra NO se mueve: queda
  // fija abajo y el host la manda al fondo de la pila de ventanas.
  const dragState = { active: false, x: 0, y: 0 };
  function onDragStart(ev) {
    if (state.windowMode !== 'compact') return;
    if (ev.button !== undefined && ev.button !== 0) return;
    if (ev.target && ev.target.closest && ev.target.closest('button, a, input, select')) return;
    dragState.active = true;
    dragState.x = ev.screenX;
    dragState.y = ev.screenY;
    try { refs.pnTop.setPointerCapture(ev.pointerId); } catch { /* opcional */ }
    document.documentElement.dataset.dragging = '1';
  }
  function onDragMove(ev) {
    if (!dragState.active) return;
    const dx = Math.round(ev.screenX - dragState.x);
    const dy = Math.round(ev.screenY - dragState.y);
    if (!dx && !dy) return;
    dragState.x = ev.screenX;
    dragState.y = ev.screenY;
    void ctx.api.native('/native/window/move', { dx, dy }).catch(() => {});
  }
  function onDragEnd() {
    if (!dragState.active) return;
    dragState.active = false;
    delete document.documentElement.dataset.dragging;
  }
  if (refs.pnTop) {
    refs.pnTop.addEventListener('pointerdown', onDragStart);
    refs.pnTop.addEventListener('pointermove', onDragMove);
    refs.pnTop.addEventListener('pointerup', onDragEnd);
    refs.pnTop.addEventListener('pointercancel', onDragEnd);
    state.listeners.push(() => {
      refs.pnTop.removeEventListener('pointerdown', onDragStart);
      refs.pnTop.removeEventListener('pointermove', onDragMove);
      refs.pnTop.removeEventListener('pointerup', onDragEnd);
      refs.pnTop.removeEventListener('pointercancel', onDragEnd);
    });
  }
  const onWindowResize = () => {
    window.clearTimeout(state.resizeTimer);
    state.resizeTimer = window.setTimeout(syncWindowModeFromWidth, 140);
  };
  window.addEventListener('resize', onWindowResize);
  state.listeners.push(() => window.removeEventListener('resize', onWindowResize));
  // Red de seguridad: algunos cambios nativos de tamaño no disparan `resize`
  // en WebView2. Con este sondeo el panel siempre refleja el tamaño real.
  const modePoll = window.setInterval(() => {
    if (state.disposed) return;
    void syncModeFromHost();
    applyModeFromCurrentWidth();
  }, 500);
  state.listeners.push(() => window.clearInterval(modePoll));
  window.setTimeout(() => { if (!state.disposed) applyModeFromCurrentWidth(); }, 120);

  // 6.b Pantalla de arranque "menu": app.js dispara `rg-start-menu` cuando se
  //     entra a la sesión (login o sesión restaurada) y el admin configuró
  //     client_start_screen="menu". Se abre el menú encima de este panel.
  function onStartMenuRequest() {
    if (state.windowMode !== 'normal') {
      state.menuWasOpen = true;
      return;
    }
    void openGameMenu();
  }
  window.addEventListener('rg-start-menu', onStartMenuRequest);

  // 6.c El diálogo de cafetería avisa cuando crea un pedido: refresco inmediato.
  function onCafeteriaOrderCreated() {
    void loadOrders({ silent: true });
  }
  window.addEventListener('rg-cafeteria-order-created', onCafeteriaOrderCreated);

  // 7) Limpieza total: timers, listeners, suscripciones WS y diálogos abiertos.
  const panelCleanup = function cleanup() {
    if (adsState.timer) { clearInterval(adsState.timer); adsState.timer = 0; }
    state.disposed = true;
    // OJO: el modo de ventana (compacto/mini) es del host y NO se resetea aquí.
    // Resetearlo al desmontar hacía que el panel volviera a tamaño normal cada
    // vez que se remontaba la pantalla.
    clearInterval(state.tickTimer);
    clearInterval(state.windowModeTimer);
    clearInterval(state.resyncTimer);
    clearInterval(state.statusTimer);
    clearInterval(state.ordersTimer);
    clearTimeout(state.resyncDebounce);
    clearTimeout(state.ordersDebounce);
    state.tickTimer = 0;
    state.resyncTimer = 0;
    state.statusTimer = 0;
    state.ordersTimer = 0;
    state.ordersDebounce = 0;
    for (const off of state.unsubs) {
      try { off(); } catch { /* ya desuscripto */ }
    }
    state.unsubs.length = 0;
    for (const remove of state.listeners) {
      try { remove(); } catch { /* nodo destruido */ }
    }
    state.listeners.length = 0;
    window.removeEventListener('rg-start-menu', onStartMenuRequest);
    window.removeEventListener('rg-cafeteria-order-created', onCafeteriaOrderCreated);
    try { clientBgCleanup(); } catch { /* ya limpiado */ }
    closeGameMenu();
    closeDialogs();
    revokeAvatar();
    stopWall();
    window.clearTimeout(state.modeTimer);
    window.clearTimeout(state.resizeTimer);
    state.modeTimer = 0;
    state.resizeTimer = 0;
    if (activeMountCleanup === panelCleanup) activeMountCleanup = null;
  };
  activeMountCleanup = panelCleanup;
  return panelCleanup;

  function closeDialogs() {
    for (const dialog of [chatDialog, cafeteriaDialog, printDialog, gamesDialog]) {
      try { dialog.close(); } catch { /* no estaba abierto */ }
    }
  }
}


// ── Canjear código (saldo o tiempo) desde el panel del cliente ──────────────
function openRedeemCodeDialog(ctx, state) {
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;z-index:10099;background:rgba(3,6,14,.78);display:flex;align-items:center;justify-content:center;padding:24px';
  const card = document.createElement('div');
  card.style.cssText = 'width:min(420px,94vw);background:#0b1020;border:1px solid #263048;border-radius:16px;padding:20px;color:#e8edf7;font-size:14px';
  card.innerHTML = [
    '<h3 style="margin:0 0 6px;font-size:17px">Canjear código</h3>',
    '<p style="margin:0 0 14px;color:#9db0d0;font-size:12px">Los códigos de saldo se suman a tu cuenta; los de tiempo extienden tu sesión.</p>',
    '<label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:#9db0d0">Código',
    '<input id="rc-code" class="input" placeholder="RGXXXXX" autocomplete="off"></label>',
    '<label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:#9db0d0;margin-top:10px">Contraseña (si el cupón la tiene)',
    '<input id="rc-pass" class="input" type="password" autocomplete="off"></label>',
    '<p id="rc-msg" style="min-height:18px;margin:10px 0 0;color:#ffb4b4;font-size:12px"></p>',
    '<div style="display:flex;gap:8px;margin-top:14px">',
    '<button id="rc-ok" class="btn btn--primary" type="button">Canjear</button>',
    '<button id="rc-close" class="btn" type="button">Cerrar</button></div>',
  ].join('');
  overlay.appendChild(card);
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
    card.querySelector('#rc-close').addEventListener('click', close);

  card.querySelector('#rc-ok').addEventListener('click', async () => {
    const msg = card.querySelector('#rc-msg');
    const code = (card.querySelector('#rc-code').value || '').trim().toUpperCase();
    const password = (card.querySelector('#rc-pass').value || '').trim();
    if (!code) { msg.textContent = 'Escribí el código.'; return; }
    msg.style.color = '#9db0d0';
    msg.textContent = 'Validando…';
    try {
      const info = await ctx.api.get('/codes/peek', { code });
      const hasPassword = info && info.has_password;
      if (hasPassword && !password) {
        msg.style.color = '#fbbf24';
        msg.textContent = 'Este cupón pide contraseña.';
        return;
      }
      if (info && Number(info.value) > 0 && info.redeemable_account) {
        const res = await ctx.api.post('/codes/redeem-client', {
          code, password: password || null, client_id: state.clientId || state.client_id || null,
        });
        msg.style.color = '#7ee0a6';
        msg.textContent = `Se acreditaron $${Number(res.credited || 0).toFixed(2)}. Saldo: $${Number(res.balance || 0).toFixed(2)}`;
        setTimeout(() => { close(); window.location.reload(); }, 1400);
        return;
      }
      if (info && Number(info.minutes) > 0) {
        await ctx.api.post('/codes/redeem', { code, password: password || null, redeem_as: 'time' });
        const station = state.stationId || state.station_id || (state.session && state.session.station_id) || null;
        if (station) {
          await ctx.api.post(`/stations/${station}/session/extend`, { minutes_add: Number(info.minutes) });
        }
        msg.style.color = '#7ee0a6';
        msg.textContent = `Se agregaron ${info.minutes} minutos a tu sesión.`;
        setTimeout(() => { close(); window.location.reload(); }, 1400);
        return;
      }
      msg.style.color = '#fbbf24';
      msg.textContent = 'El código no tiene saldo ni tiempo para canjear.';
    } catch (err) {
      msg.style.color = '#ffb4b4';
      msg.textContent = (err && err.detail) || (err && err.message) || 'No se pudo canjear el código.';
    }
  });
}

function bindRedeemCodeOption(root) {
  const btn = root.querySelector('#pn-opt-code');
  if (!btn || btn.dataset.bound) return;
  btn.dataset.bound = '1';
  btn.addEventListener('click', () => {
    openRedeemCodeDialog(ctx, state);
  });
}
