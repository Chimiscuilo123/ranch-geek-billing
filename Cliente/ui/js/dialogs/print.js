// print.js — GESTOR DE IMPRESIÓN por archivo (flujo principal) con calculadora
// manual como RESPALDO si el host no expone el módulo /native/print/*.
//
// Flujo principal (contrato de la tarea task-25):
//   1) POST /native/print/pick                          → {ok, path, filename}
//   2) POST /native/print/analyze {path}                → páginas + cotización inicial
//   3) GET  /native/print/printers                      → [{name, color, status, offline}]
//   4) POST /native/print/quote  {path,printer,mode,copies,pages_range}
//   5) POST /native/print/submit {...client_id}         → {id, total} (pending)
//      POST /native/print/{id}/approve {method, client_id} → imprime de verdad
//      POST /native/print/{id}/cancel
//   7) GET  /native/print/jobs                          → historial local
//   8) GET  /native/print/watch/status                  → chip "Intercepción activa"
//
// Pago con saldo: POST /clients/{id}/add-balance?amount=-total&method=cash
//   (mismo mecanismo que usaba la calculadora; el backend no tiene otro cargo).
// Pago pendiente: registro en config `print_pending_jobs_json` (mecanismo legacy).
//
// DEGRADACIÓN: si cualquier endpoint /native/print/* responde 404/405 (host sin
// módulo) se cae a la calculadora manual (POST /native/print-job, que el host
// actual sí tiene) con un aviso claro.
//
// TODO(contrato): el host está implementando el módulo en paralelo. Si cambia la
// ruta o el nombre de algún campo, ajustar EP/normalize* (puntos marcados abajo).
//
// Todo texto dinámico se escribe con textContent; sin innerHTML.

/* ─────────────────────────────────────────────────────────── constantes ── */

const EP = {
  printers: '/native/print/printers',
  pick: '/native/print/pick',
  analyze: '/native/print/analyze',
  quote: '/native/print/quote',
  submit: '/native/print/submit',
  approve: (id) => `/native/print/${encodeURIComponent(String(id))}/approve`,
  cancel: (id) => `/native/print/${encodeURIComponent(String(id))}/cancel`,
  jobs: '/native/print/jobs',
  watch: '/native/print/watch/status',
};

const QUOTE_DEBOUNCE_MS = 260;
const HISTORY_MAX = 14;
const PENDING_KEY = 'print_pending_jobs_json';
const CHAT_KEY = 'chat_messages_json';
const MAX_PENDING = 100;
const MAX_CHAT = 300;

const MODE_LABELS = { auto: 'Automático', color: 'Color', bw: 'B/N' };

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

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function localIsoNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function makeMoneyFormatter(config) {
  const nf = new Intl.NumberFormat('es-MX', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const symbol = toStr(config && config.currency_symbol).trim() || '$';
  return (n) => `${symbol}${nf.format(round2(n))}`;
}

function parseArray(raw) {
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

function parseObject(raw) {
  if (raw && typeof raw === 'object') return raw;
  const text = toStr(raw).trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Algunos endpoints del host pueden envolver la respuesta: {ok, <key>:{...}}. */
function unwrap(response, key) {
  if (response && typeof response === 'object' &&
    response[key] && typeof response[key] === 'object') {
    return response[key];
  }
  return response;
}

function baseName(path) {
  const text = toStr(path).replace(/[\\/]+$/, '');
  const parts = text.split(/[\\/]/);
  return parts[parts.length - 1] || text;
}

function clampInt(value, min, max) {
  const n = Math.floor(toNum(value, min));
  return Math.min(max, Math.max(min, n));
}

const dateFmt = new Intl.DateTimeFormat('es-MX', {
  day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
});

function formatDate(raw) {
  const text = toStr(raw).trim();
  if (!text) return '';
  // Acepta ISO con o sin zona y epoch en segundos/milisegundos.
  const asNumber = Number(text);
  const ms = Number.isFinite(asNumber) && !Number.isNaN(asNumber) && text.length <= 13
    ? (asNumber > 1e12 ? asNumber : asNumber * 1000)
    : Date.parse(text);
  if (!Number.isFinite(ms)) return text;
  try { return dateFmt.format(new Date(ms)); } catch { return text; }
}

/* ────────────────────────────────────────────────────── estado del diálogo ── */

let overlayEl = null;
let keyHandler = null;
let ctxRef = null;
let optsRef = null;
let snap = {};
let config = {};
let money = makeMoneyFormatter({});

const refs = {};
const state = {
  disposed: true,
  view: 'manager',            // manager | fallback
  moduleAvailable: true,
  printers: [],
  printer: '',
  mode: 'auto',
  copies: 1,
  pagesRange: 'todas',
  file: null,                 // {path, filename}
  analysis: null,
  quote: null,
  payMethod: 'saldo',
  pendingJob: null,           // {id, total, printer}
  submitted: false,
  charged: false,             // ya se debitó saldo en esta operación
  jobs: [],
  jobsLoaded: false,
  jobsVisible: false,
  jobsError: '',
  watchActive: false,
  busy: false,
  quoting: false,
  quoteSeq: 0,
  quoteTimer: 0,
  debounceTimer: 0,
  // respaldo (calculadora manual)
  fb: {
    pages: 1,
    color: false,
    duplex: false,
    result: null,
    payMethod: 'pendiente',
    loaded: false,
    paid: false,
  },
};

/* ──────────────────────────────────────────────────────── helpers de API ── */

function apiNative(path, body, method) {
  return ctxRef.api.native(path, body, method || 'POST');
}

/** 404/405 ⇒ el host no tiene el módulo de impresión (contrato: degradar). */
function isMissingModule(err) {
  const status = err && err.status;
  return status === 404 || status === 405;
}

function errorDetail(err, fallback) {
  const text = toStr(err && (err.detail || err.message)).trim();
  return text || fallback || 'error desconocido';
}

function errorMessage(err, fallback) {
  const status = err && err.status;
  if (!status || status === 502 || status === 503) {
    return 'Sin conexión con el equipo (host). Intenta de nuevo.';
  }
  return `${fallback || 'No se pudo completar la operación'}: ${errorDetail(err)}`;
}

function clientId() {
  return toNum(firstOf(snap, ['clientId', 'client_id']), 0) || 0;
}

function clientBalance() {
  return toNum(firstOf(snap, ['balance']), 0);
}

function modeValue() {
  return state.mode === 'color' ? 'color' : state.mode === 'bw' ? 'bw' : 'auto';
}

/* ──────────────────────────────────────────────────────── helpers de UI ── */

function setText(elem, value) {
  if (elem) elem.textContent = value === undefined || value === null ? '' : String(value);
}

function toggle(elem, visible) {
  if (!elem) return;
  // Se toca el atributo Y la clase utilitaria: algunos nodos se crean con
  // class="hidden" y otros se ocultan solo con el atributo, así ambos caminos
  // quedan consistentes.
  elem.hidden = !visible;
  elem.classList.toggle('hidden', !visible);
}

function setError(text) {
  setText(refs.error, text || '');
  toggle(refs.error, Boolean(text));
}

function setNotice(text, kind) {
  if (!refs.result) return;
  refs.result.className = 'prt-result' + (kind ? ` prt-result--${kind}` : '');
  setText(refs.result, text || '');
  toggle(refs.result, Boolean(text));
}

function setFootNote(text) {
  setText(refs.footNote, text || '');
}

/* ─────────────────────────────────────────────── construcción del diálogo ── */

function build() {
  const host = document.getElementById('overlay-host');
  if (!host) return false;

  overlayEl = make('div', 'overlay');
  overlayEl.setAttribute('role', 'presentation');

  const dialog = make('div', 'dialog prt-print');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'prt-title');

  /* ── cabecera ── */
  const head = make('div', 'dialog__head');
  const title = make('div', 'dialog__title', 'Impresión');
  title.id = 'prt-title';
  refs.watchChip = make('span', 'prt-chip hidden', 'Intercepción activa');
  refs.watchChip.title = 'El equipo está detectando trabajos de impresión pendientes.';
  refs.closeBtn = make('button', 'btn btn--ghost btn--sm pn-dlg-close', '✕');
  refs.closeBtn.type = 'button';
  refs.closeBtn.setAttribute('aria-label', 'Cerrar impresión');
  refs.closeBtn.addEventListener('click', () => close());
  head.appendChild(title);
  head.appendChild(refs.watchChip);
  head.appendChild(refs.closeBtn);

  /* ── cuerpo ── */
  const body = make('div', 'dialog__body pn-dlg-body');
  refs.body = make('div', 'prt-body');
  refs.managerView = make('div', 'prt-view');
  refs.fallbackView = make('div', 'prt-view hidden');
  buildManager(refs.managerView);
  buildFallback(refs.fallbackView);
  refs.body.appendChild(refs.managerView);
  refs.body.appendChild(refs.fallbackView);
  body.appendChild(refs.body);

  /* ── pie ── */
  const foot = make('div', 'dialog__foot');
  refs.footNote = make('p', 'pn-dlg-note', '');
  refs.cancelJobBtn = make('button', 'btn btn--danger', 'Cancelar trabajo');
  refs.cancelJobBtn.type = 'button';
  refs.cancelJobBtn.hidden = true;
  refs.cancelJobBtn.addEventListener('click', () => { void cancelPending(); });
  refs.doneBtn = make('button', 'btn', 'Cerrar');
  refs.doneBtn.type = 'button';
  refs.doneBtn.addEventListener('click', () => close());
  refs.submitBtn = make('button', 'btn btn--primary', 'Cobrar e imprimir');
  refs.submitBtn.type = 'button';
  refs.submitBtn.disabled = true;
  refs.submitBtn.addEventListener('click', () => { void submitAndPrint(); });
  refs.chargeBtn = make('button', 'btn btn--primary', 'Cobrar');
  refs.chargeBtn.type = 'button';
  refs.chargeBtn.disabled = true;
  refs.chargeBtn.hidden = true;
  refs.chargeBtn.addEventListener('click', () => { void fallbackCharge(); });

  foot.appendChild(refs.footNote);
  foot.appendChild(refs.cancelJobBtn);
  foot.appendChild(refs.doneBtn);
  foot.appendChild(refs.submitBtn);
  foot.appendChild(refs.chargeBtn);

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

  host.appendChild(overlayEl);
  return true;
}

/* ────────────────────────────────────────────── vista: gestor de archivo ── */

function buildManager(parent) {
  /* ── 1. archivo ── */
  const fileSection = make('section', 'prt-section');
  const fileHead = make('div', 'prt-section-head');
  fileHead.appendChild(make('h3', 'prt-section-title', '1 · Archivo'));
  refs.fileBtn = make('button', 'btn btn--primary btn--sm', 'Elegir archivo…');
  refs.fileBtn.type = 'button';
  refs.fileBtn.addEventListener('click', () => { void pickFile(); });
  fileHead.appendChild(refs.fileBtn);
  fileSection.appendChild(fileHead);

  refs.fileCard = make('div', 'prt-file');
  refs.fileName = make('div', 'prt-file-name', 'Ningún archivo seleccionado');
  refs.fileMeta = make('div', 'prt-file-meta', 'Elegí un archivo para analizarlo e imprimirlo.');
  refs.fileCard.appendChild(make('span', 'prt-file-ico', '📄'));
  const fileBody = make('div', 'prt-file-body');
  fileBody.appendChild(refs.fileName);
  fileBody.appendChild(refs.fileMeta);
  refs.fileCard.appendChild(fileBody);
  fileSection.appendChild(refs.fileCard);

  refs.coverageNote = make('p', 'prt-warn hidden', '');
  fileSection.appendChild(refs.coverageNote);
  parent.appendChild(fileSection);

  /* ── 2. opciones ── */
  const optSection = make('section', 'prt-section');
  const optHead = make('div', 'prt-section-head');
  optHead.appendChild(make('h3', 'prt-section-title', '2 · Opciones'));
  optSection.appendChild(optHead);

  const printerRow = make('div', 'prt-row');
  printerRow.appendChild(make('span', 'prt-label', 'Impresora'));
  refs.printer = make('select', 'input');
  refs.printer.id = 'prt-printer';
  refs.printer.setAttribute('aria-label', 'Impresora');
  refs.printer.addEventListener('change', () => {
    state.printer = refs.printer.value;
    enforcePrinterColorSupport();
    renderPrinterHint();
    scheduleQuote();
    refreshActionState();
  });
  printerRow.appendChild(refs.printer);
  optSection.appendChild(printerRow);

  refs.printerHint = make('p', 'prt-hint', '');
  optSection.appendChild(refs.printerHint);

  const modeRow = make('div', 'prt-row');
  modeRow.appendChild(make('span', 'prt-label', 'Modo'));
  refs.modeSeg = make('div', 'prt-seg');
  refs.modeSeg.setAttribute('role', 'group');
  refs.modeSeg.setAttribute('aria-label', 'Modo de color');
  modeRow.appendChild(refs.modeSeg);
  optSection.appendChild(modeRow);

  const copiesRow = make('div', 'prt-row');
  copiesRow.appendChild(make('span', 'prt-label', 'Copias'));
  refs.copies = make('input', 'input prt-input-num');
  refs.copies.type = 'number';
  refs.copies.min = '1';
  refs.copies.max = '99';
  refs.copies.step = '1';
  refs.copies.value = '1';
  refs.copies.setAttribute('aria-label', 'Copias');
  refs.copies.addEventListener('input', () => {
    state.copies = clampInt(refs.copies.value, 1, 99);
    refs.copies.value = String(state.copies);
    scheduleQuote();
  });
  copiesRow.appendChild(refs.copies);
  copiesRow.appendChild(make('span', 'prt-label', 'Rango'));
  refs.range = make('input', 'input prt-input-range');
  refs.range.type = 'text';
  refs.range.value = 'todas';
  refs.range.placeholder = 'todas o 1-3,5';
  refs.range.setAttribute('aria-label', 'Rango de páginas');
  refs.range.addEventListener('input', () => {
    state.pagesRange = toStr(refs.range.value).trim() || 'todas';
    scheduleQuote();
  });
  copiesRow.appendChild(refs.range);
  optSection.appendChild(copiesRow);
  parent.appendChild(optSection);

  /* ── 3. cotización ── */
  const quoteSection = make('section', 'prt-section prt-quote');
  const quoteHead = make('div', 'prt-section-head');
  quoteHead.appendChild(make('h3', 'prt-section-title', '3 · Cotización'));
  refs.quoteState = make('span', 'prt-quote-state', '');
  quoteHead.appendChild(refs.quoteState);
  quoteSection.appendChild(quoteHead);

  const totalLine = make('div', 'prt-total');
  totalLine.appendChild(make('span', 'prt-total-label', 'Total'));
  refs.quoteTotal = make('span', 'prt-total-value mono', money(0));
  totalLine.appendChild(refs.quoteTotal);
  quoteSection.appendChild(totalLine);

  refs.quoteDetail = make('div', 'prt-detail');
  quoteSection.appendChild(refs.quoteDetail);
  refs.quoteNote = make('p', 'prt-hint', 'El cálculo lo hace este equipo con las tarifas configuradas.');
  quoteSection.appendChild(refs.quoteNote);
  parent.appendChild(quoteSection);

  /* ── 4. pago ── */
  const paySection = make('section', 'prt-section');
  const payHead = make('div', 'prt-section-head');
  payHead.appendChild(make('h3', 'prt-section-title', '4 · Forma de pago'));
  paySection.appendChild(payHead);
  refs.paySeg = make('div', 'prt-seg');
  refs.paySeg.setAttribute('role', 'group');
  refs.paySeg.setAttribute('aria-label', 'Forma de pago');
  paySection.appendChild(refs.paySeg);
  parent.appendChild(paySection);

  /* ── 5. historial / trabajos ── */
  const jobsSection = make('section', 'prt-section');
  const jobsHead = make('div', 'prt-section-head');
  jobsHead.appendChild(make('h3', 'prt-section-title', 'Trabajos recientes'));
  refs.jobsToggle = make('button', 'btn btn--ghost btn--sm', 'Ver trabajos');
  refs.jobsToggle.type = 'button';
  refs.jobsToggle.addEventListener('click', () => { void toggleJobs(); });
  jobsHead.appendChild(refs.jobsToggle);
  jobsSection.appendChild(jobsHead);
  refs.jobsList = make('div', 'prt-jobs');
  jobsSection.appendChild(refs.jobsList);
  refs.jobsEmpty = make('p', 'prt-hint hidden', 'Sin trabajos recientes.');
  jobsSection.appendChild(refs.jobsEmpty);
  parent.appendChild(jobsSection);

  /* ── avisos del gestor ── */
  refs.result = make('p', 'prt-result hidden', '');
  parent.appendChild(refs.result);
  refs.error = make('p', 'prt-error hidden', '');
  parent.appendChild(refs.error);

  renderModeSeg();
  renderPaySeg();
}

function renderModeSeg() {
  if (!refs.modeSeg) return;
  refs.modeSeg.textContent = '';
  const printer = currentPrinter();
  const colorUnavailable = Boolean(printer && !printer.color);
  const options = [['auto', MODE_LABELS.auto], ['color', MODE_LABELS.color], ['bw', MODE_LABELS.bw]];
  for (const [value, label] of options) {
    const btn = make('button', 'prt-seg-btn' + (state.mode === value ? ' is-on' : ''), label);
    btn.type = 'button';
    btn.disabled = state.busy || (value === 'color' && colorUnavailable);
    if (value === 'color' && colorUnavailable) {
      btn.title = 'La impresora elegida no imprime a color.';
    }
    btn.addEventListener('click', () => {
      if (state.mode === value) return;
      state.mode = value;
      renderModeSeg();
      scheduleQuote();
    });
    refs.modeSeg.appendChild(btn);
  }
}

function renderPaySeg() {
  if (!refs.paySeg) return;
  refs.paySeg.textContent = '';
  const options = [];
  if (clientId()) options.push(['saldo', `Saldo (${money(clientBalance())})`]);
  options.push(['efectivo', 'Efectivo en caja']);
  options.push(['pendiente', 'Pendiente']);

  if (!options.some(([value]) => value === state.payMethod)) state.payMethod = options[0][0];

  for (const [value, label] of options) {
    const btn = make('button', 'prt-seg-btn' + (state.payMethod === value ? ' is-on' : ''), label);
    btn.type = 'button';
    btn.disabled = state.busy;
    btn.addEventListener('click', () => {
      state.payMethod = value;
      renderPaySeg();
      refreshActionState();
    });
    refs.paySeg.appendChild(btn);
  }
}

/* ─────────────────────────────────────────────────── acciones del gestor ── */

async function probeModule() {
  if (state.disposed) return;
  setText(refs.quoteState, 'Consultando impresoras…');
  try {
    const list = await apiNative(EP.printers, undefined, 'GET');
    state.moduleAvailable = true;
    state.printers = normalizePrinters(list);
    populatePrinters();
    state.printer = refs.printer ? refs.printer.value : '';
    enforcePrinterColorSupport();
    renderModeSeg();
    renderPrinterHint();
    setText(refs.quoteState, '');
    refreshActionState();
    // Si el usuario ya había elegido un archivo mientras se consultaban las
    // impresoras, se relanza la cotización con la impresora por defecto.
    if (state.file && !state.quote) scheduleQuote();
    void loadJobs(false);
    void loadWatch();
  } catch (err) {
    if (isMissingModule(err)) {
      degrade('Este equipo no tiene el módulo de impresión. Ingresá las páginas a mano.');
    } else if (!err || !err.status || err.status === 502 || err.status === 503) {
      degrade('No se pudo hablar con el host de impresión. Se muestra la calculadora manual.');
    } else {
      // Otro error del host: se informa y se deja la calculadora como respaldo.
      degrade(`El módulo de impresión respondió con error (${errorDetail(err)}). Se muestra la calculadora manual.`);
    }
  }
}

function normalizePrinters(list) {
  const arr = Array.isArray(list)
    ? list
    : (list && Array.isArray(list.printers) ? list.printers : []);
  const printers = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    // TODO(contrato): el host debe devolver {name, color, status, offline}.
    const name = toStr(firstOf(item, ['name', 'printer', 'queue'])).trim();
    if (!name) continue;
    const status = toStr(firstOf(item, ['status', 'state'])).trim();
    const offline = Boolean(item.offline) || item.online === false ||
      /offline|off|desconect|deshabilit|error|no disponible/i.test(status);
    // el host reporta la capacidad como `color_capable` (o `bw_only`)
    const canColor = item.color === undefined ? item.color_capable : item.color;
    printers.push({ name, color: Boolean(canColor), status, offline });
  }
  return printers;
}

function populatePrinters() {
  if (!refs.printer) return;
  refs.printer.textContent = '';
  if (!state.printers.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'Sin impresoras disponibles';
    refs.printer.appendChild(option);
    refs.printer.disabled = true;
    return;
  }
  refs.printer.disabled = state.busy;
  for (const printer of state.printers) {
    const option = document.createElement('option');
    option.value = printer.name;
    option.textContent = printer.offline
      ? `${printer.name} — ${printer.status || 'sin conexión'}`
      : printer.name + (printer.color ? '' : ' (B/N)');
    option.disabled = printer.offline;
    refs.printer.appendChild(option);
  }
  const preferred = state.printers.find((p) => !p.offline) || state.printers[0];
  refs.printer.value = preferred ? preferred.name : '';
  state.printer = refs.printer.value;
}

function currentPrinter() {
  return state.printers.find((p) => p.name === state.printer) || null;
}

/** Si la impresora no soporta color, se fuerza B/N y se avisa. */
function enforcePrinterColorSupport() {
  const printer = currentPrinter();
  if (!printer) return;
  if (!printer.color && state.mode === 'color') {
    state.mode = 'bw';
    renderModeSeg();
    setNotice(`La impresora "${printer.name}" no imprime a color: se forzó B/N.`, 'info');
  }
}

function renderPrinterHint() {
  if (!refs.printerHint) return;
  const printer = currentPrinter();
  if (!printer) {
    setText(refs.printerHint, state.printers.length ? 'Elegí una impresora.' : 'No hay impresoras disponibles.');
    toggle(refs.printerHint, true);
    return;
  }
  const bits = [];
  if (printer.color) bits.push('Color y B/N');
  else bits.push('Solo B/N');
  if (printer.status) bits.push(printer.status);
  if (printer.offline) bits.push('desconectada');
  setText(refs.printerHint, bits.join(' · '));
  toggle(refs.printerHint, true);
}

async function pickFile() {
  if (state.busy || state.disposed) return;
  setError('');
  setNotice('', '');
  setBusy(true);
  setText(refs.fileMeta, 'Esperando el archivo en el explorador del equipo…');
  try {
    const picked = await apiNative(EP.pick, {});
    if (!picked || !picked.path) {
      // El host puede devolver {ok:false, canceled:true} si el usuario canceló.
      if (picked && picked.canceled) {
        setText(refs.fileMeta, state.file ? refs.fileName.textContent : 'Elegí un archivo para analizarlo e imprimirlo.');
      } else {
        throw new Error('el host no devolvió la ruta del archivo');
      }
      return;
    }
    state.file = {
      path: toStr(picked.path),
      filename: toStr(firstOf(picked, ['filename', 'name'])) || baseName(picked.path),
    };
    state.analysis = null;
    state.quote = null;
    state.pendingJob = null;
    state.submitted = false;
    renderFile();
    await analyzeFile();
  } catch (err) {
    if (state.disposed) return;
    if (isMissingModule(err)) {
      degrade('Este equipo no tiene el módulo de impresión. Ingresá las páginas a mano.');
      return;
    }
    if (err && err.status === undefined) {
      // Error normal del flujo (p. ej. "el host no devolvió la ruta").
      setError(errorDetail(err, 'No se pudo abrir el archivo.'));
    } else {
      setError(errorMessage(err, 'No se pudo elegir el archivo'));
    }
    restoreFileCard();
  } finally {
    if (!state.disposed) setBusy(false);
  }
}

function restoreFileCard() {
  if (!refs.fileMeta) return;
  if (!state.file) {
    setText(refs.fileName, 'Ningún archivo seleccionado');
    setText(refs.fileMeta, 'Elegí un archivo para analizarlo e imprimirlo.');
  }
}

async function analyzeFile() {
  if (state.disposed || !state.file) return;
  setText(refs.fileMeta, `${state.file.filename} · analizando…`);
  setText(refs.quoteState, 'Analizando…');
  try {
    const rawAnalysis = await apiNative(EP.analyze, { path: state.file.path });
    const analysis = unwrap(rawAnalysis, 'analysis');
    if (!analysis || typeof analysis !== 'object') throw new Error('respuesta de análisis inválida');
    state.analysis = analysis;
    if (firstOf(analysis, ['filename'])) state.file.filename = toStr(analysis.filename);

    const initialQuote = analysis.quote && typeof analysis.quote === 'object' ? analysis.quote : null;
    if (initialQuote) state.quote = initialQuote;

    renderFile();
    applyAnalysisToOptions();
    await quoteNow({ silent: Boolean(initialQuote) });
  } catch (err) {
    if (state.disposed) return;
    if (isMissingModule(err)) {
      degrade('Este equipo no tiene el módulo de impresión. Ingresá las páginas a mano.');
      return;
    }
    setText(refs.fileMeta, `${state.file.filename} · sin analizar`);
    setText(refs.quoteState, '');
    state.quote = null;
    renderQuote();
    setError(errorMessage(err, 'No se pudo analizar el archivo'));
    refreshActionState();
  }
}

function renderFile() {
  if (!refs.fileName || !refs.fileMeta) return;
  if (!state.file) {
    restoreFileCard();
    toggle(refs.coverageNote, false);
    return;
  }
  setText(refs.fileName, state.file.filename);
  setText(refs.fileMeta, summarizeAnalysis());
  const estimated = Boolean(state.analysis && firstOf(state.analysis, ['coverage_estimated']));
  if (estimated) {
    setText(refs.coverageNote,
      'La cobertura de color es estimada: el precio final puede variar unos centavos.');
  }
  toggle(refs.coverageNote, estimated);
}

function summarizeAnalysis() {
  const analysis = state.analysis;
  if (!analysis || typeof analysis !== 'object') return `${state.file ? state.file.filename : ''} · analizando…`;
  const bits = [];
  const kind = toStr(firstOf(analysis, ['kind', 'type'])).trim();
  if (kind) bits.push(kind.toUpperCase());
  const totalPages = toNum(firstOf(analysis, ['total_pages', 'pages_count']), 0);
  bits.push(`${totalPages} página${totalPages === 1 ? '' : 's'}`);
  const colorPages = toNum(firstOf(analysis, ['color_pages']), 0);
  if (Boolean(firstOf(analysis, ['has_color']))) {
    bits.push(`${colorPages} con color`);
  } else {
    bits.push('solo B/N');
  }
  if (state.file) bits.push(state.file.filename);
  return bits.join(' · ');
}

function applyAnalysisToOptions() {
  const analysis = state.analysis;
  if (!analysis) return;
  // Si el archivo no tiene color, no tiene sentido el modo Color.
  const hasColor = Boolean(firstOf(analysis, ['has_color']));
  if (!hasColor && state.mode === 'color') {
    state.mode = 'auto';
    renderModeSeg();
  }
  enforcePrinterColorSupport();
  renderPrinterHint();
  const quoteMode = toStr(state.quote && firstOf(state.quote, ['mode'])).toLowerCase();
  if (quoteMode === 'color' || quoteMode === 'bw' || quoteMode === 'auto') {
    // El host puede sugerir el modo; solo se informa, se respeta la elección.
  }
}

/* ── rango de páginas ── */

const RANGE_RE = /^(todas|all|(\d{1,4}(-\d{1,4})?)(\s*,\s*\d{1,4}(-\d{1,4})?)*)$/i;

function validPagesRange() {
  const value = toStr(state.pagesRange).trim() || 'todas';
  if (!RANGE_RE.test(value)) return 'rango inválido (usá "todas" o "1-3,5")';
  const parts = value.toLowerCase() === 'todas' || value.toLowerCase() === 'all'
    ? []
    : value.split(',').map((p) => p.trim());
  for (const part of parts) {
    const [from, to] = part.split('-').map((n) => toNum(n, 0));
    if (from < 1) return 'las páginas empiezan en 1';
    if (to !== undefined && to < from) return `el rango "${part}" está invertido`;
  }
  return '';
}

/* ── cotización ── */

function scheduleQuote() {
  if (state.disposed) return;
  const rangeProblem = validPagesRange();
  if (rangeProblem) {
    setError(`Rango de páginas: ${rangeProblem}.`);
    return;
  }
  setError('');
  clearTimeout(state.quoteTimer);
  state.quoteTimer = setTimeout(() => { void quoteNow({}); }, QUOTE_DEBOUNCE_MS);
}

async function quoteNow({ silent = false } = {}) {
  if (state.disposed) return;
  if (!state.file) return;

  const printer = state.printer;
  if (!printer) {
    state.quote = null;
    renderQuote();
    refreshActionState();
    return;
  }

  const seq = ++state.quoteSeq;
  state.quoting = true;
  if (!silent) {
    setText(refs.quoteState, 'Calculando…');
    toggle(refs.quoteState, true);
  }

  try {
    const payload = {
      path: state.file.path,
      printer,
      mode: modeValue(),
      copies: state.copies,
      pages_range: state.pagesRange,
    };
    const rawQuote = await apiNative(EP.quote, payload);
    if (state.disposed || seq !== state.quoteSeq) return;
    const quote = unwrap(rawQuote, 'quote');
    if (!quote || typeof quote !== 'object') throw new Error('respuesta de cotización inválida');
    state.quote = quote;
    renderQuote();
  } catch (err) {
    if (state.disposed || seq !== state.quoteSeq) return;
    if (isMissingModule(err)) {
      degrade('Este equipo no tiene el módulo de impresión. Ingresá las páginas a mano.');
      return;
    }
    state.quote = null;
    renderQuote();
    setText(refs.quoteState, '');
    setError(errorMessage(err, 'No se pudo cotizar el trabajo'));
  } finally {
    if (!state.disposed && seq === state.quoteSeq) {
      state.quoting = false;
      refreshActionState();
    }
  }
}

function updateQuoteState() {
  if (!refs.quoteState) return;
  if (state.quoting) {
    setText(refs.quoteState, 'Calculando…');
    toggle(refs.quoteState, true);
    return;
  }
  if (state.quote) {
    const pages = toNum(firstOf(state.quote, ['print_pages', 'pages', 'page_count', 'total_pages']), 0);
    setText(refs.quoteState, pages ? `${pages} hoja${pages === 1 ? '' : 's'}` : '');
    toggle(refs.quoteState, Boolean(pages));
  } else {
    setText(refs.quoteState, '');
    toggle(refs.quoteState, false);
  }
}

function renderQuote() {
  updateQuoteState();
  if (refs.quoteDetail) refs.quoteDetail.textContent = '';

  const quote = state.quote;
  const total = quote ? round2(toNum(firstOf(quote, ['total', 'amount']), NaN)) : NaN;

  if (refs.quoteTotal) {
    refs.quoteTotal.textContent = Number.isFinite(total) ? money(total) : money(0);
  }

  if (!quote || !Number.isFinite(total)) {
    if (refs.quoteDetail) {
      refs.quoteDetail.appendChild(make('p', 'prt-hint',
        state.file ? 'Elegí impresora y opciones para ver la cotización.' : 'Elegí un archivo para empezar.'));
    }
    refreshActionState();
    return;
  }

  // El host devuelve el desglose en `detail` (contrato viejo) o en `pages` (array).
  const breakdown = firstOf(quote, ['detail', 'breakdown', 'pages_detail']) ||
    (Array.isArray(quote.pages) ? quote.pages : undefined);
  const rows = detailRows(breakdown);
  if (!rows.length) {
    refs.quoteDetail.appendChild(make('p', 'prt-hint', 'Sin desglose por página.'));
  } else {
    for (const row of rows) {
      const line = make('div', 'prt-detail-row');
      const left = make('div', 'prt-detail-text');
      left.appendChild(make('span', 'prt-detail-main', row.main));
      if (row.sub) left.appendChild(make('span', 'prt-detail-sub', row.sub));
      line.appendChild(left);
      if (row.amount) line.appendChild(make('span', 'prt-detail-amount mono', row.amount));
      refs.quoteDetail.appendChild(line);
    }
  }

  const surcharges = firstOf(quote, ['surcharges', 'extras', 'adjustments']);
  const surchargeText = summarizeSurcharges(surcharges);
  if (surchargeText) {
    const line = make('div', 'prt-detail-row prt-detail-row--surcharge');
    line.appendChild(make('div', 'prt-detail-text', surchargeText));
    refs.quoteDetail.appendChild(line);
  }

  refreshActionState();
}

function summarizeSurcharges(surcharges) {
  if (surcharges === undefined || surcharges === null) return '';
  if (typeof surcharges === 'number') {
    return surcharges > 0 ? `Recargos: ${money(surcharges)}` : '';
  }
  if (typeof surcharges === 'string') return surcharges.trim();
  if (Array.isArray(surcharges)) {
    const parts = [];
    for (const entry of surcharges) {
      if (typeof entry === 'number') {
        if (entry > 0) parts.push(money(entry));
        continue;
      }
      if (typeof entry === 'string') {
        if (entry.trim()) parts.push(entry.trim());
        continue;
      }
      if (entry && typeof entry === 'object') {
        const label = toStr(firstOf(entry, ['label', 'name', 'concept', 'reason'])).trim();
        const amount = toNum(firstOf(entry, ['amount', 'price', 'total', 'value']), 0);
        const text = label || 'Recargo';
        parts.push(amount > 0 ? `${text}: ${money(amount)}` : text);
      }
    }
    return parts.length ? `Recargos — ${parts.join(' · ')}` : '';
  }
  if (typeof surcharges === 'object') {
    const parts = [];
    for (const [key, value] of Object.entries(surcharges)) {
      if (typeof value === 'number' && value > 0) parts.push(`${key}: ${money(value)}`);
      else if (typeof value === 'string' && value.trim()) parts.push(`${key}: ${value.trim()}`);
      else if (value === true) parts.push(key);
    }
    return parts.length ? `Recargos — ${parts.join(' · ')}` : '';
  }
  return '';
}

function detailRows(detail) {
  const rows = [];
  const push = (entry) => {
    if (entry === undefined || entry === null) return;
    if (typeof entry === 'string' || typeof entry === 'number') {
      rows.push({ main: String(entry), sub: '', amount: '' });
      return;
    }
    if (typeof entry !== 'object') {
      rows.push({ main: String(entry), sub: '', amount: '' });
      return;
    }
    // TODO(contrato): forma esperada {page, mode, coverage, tariff_name, unit, qty, subtotal, surcharges}
    const page = firstOf(entry, ['page', 'page_number']);
    const modeRaw = toStr(firstOf(entry, ['mode', 'type'])).toLowerCase();
    const modeLabel = modeRaw === 'color' ? 'Color'
      : modeRaw === 'black' || modeRaw === 'bw' || modeRaw === 'mono' || modeRaw === 'negro' ? 'B/N'
        : (modeRaw ? modeRaw : '');
    const coverage = toNum(firstOf(entry, ['coverage', 'coverage_percent']), NaN);
    const tariff = toStr(firstOf(entry, ['tariff_name', 'rule', 'tariff'])).trim();
    const qty = toNum(firstOf(entry, ['qty', 'copies']), 0);
    const subtotal = firstOf(entry, ['subtotal', 'price', 'amount', 'total']);

    const mainParts = [];
    if (page !== undefined) mainParts.push(`Página ${toStr(page)}`);
    else mainParts.push(tariff || 'Página');
    if (modeLabel && page !== undefined) mainParts.push(modeLabel);
    if (qty > 1) mainParts.push(`×${qty}`);

    const subParts = [];
    if (tariff && page !== undefined) subParts.push(tariff);
    if (Number.isFinite(coverage)) subParts.push(`cobertura ${coverage.toFixed(1)}%`);
    const unit = toNum(firstOf(entry, ['unit', 'unit_price']), NaN);
    if (Number.isFinite(unit) && unit > 0) subParts.push(`unitario ${money(unit)}`);

    rows.push({
      main: mainParts.join(' · '),
      sub: subParts.join(' · '),
      amount: subtotal === undefined ? '' : money(toNum(subtotal, 0)),
    });
  };

  if (Array.isArray(detail)) {
    for (const entry of detail) push(entry);
  } else if (detail && typeof detail === 'object') {
    for (const [key, value] of Object.entries(detail)) {
      if (value && typeof value === 'object') push({ label: key, ...value });
    }
  }
  return rows;
}

/* ── pago y confirmación ── */

function paymentLabel(method) {
  if (method === 'saldo') return 'Saldo de cuenta';
  if (method === 'efectivo') return 'Efectivo';
  return 'Pendiente';
}

function submitPayload() {
  // Campos EXACTOS del contrato de task-25 (sin extras: el host recotiza).
  return {
    path: state.file ? state.file.path : '',
    printer: state.printer,
    mode: modeValue(),
    copies: state.copies,
    pages_range: state.pagesRange,
    client_id: clientId() || undefined,
  };
}

async function submitAndPrint() {
  if (state.disposed || state.busy) return;
  if (state.submitted) return;
  if (!state.moduleAvailable) return;
  if (!state.file) {
    setError('Elegí un archivo para imprimir.');
    return;
  }
  if (!state.printer) {
    setError('Elegí una impresora.');
    return;
  }
  const rangeProblem = validPagesRange();
  if (rangeProblem) {
    setError(`Rango de páginas: ${rangeProblem}.`);
    return;
  }
  if (!state.quote) {
    setError('Esperá a que termine la cotización.');
    return;
  }

  const total = round2(toNum(firstOf(state.quote, ['total', 'amount']), 0));
  if (total <= 0) {
    setError('La cotización no tiene costo; no hay nada que cobrar.');
    return;
  }
  if (state.payMethod === 'saldo') {
    if (!clientId()) {
      setError('Esta sesión no tiene cuenta de cliente para cobrar saldo.');
      return;
    }
    if (clientBalance() < total) {
      setError(`Saldo insuficiente: tienes ${money(clientBalance())} y el trabajo cuesta ${money(total)}.`);
      return;
    }
  }

  setBusy(true);
  setError('');
  setNotice('', '');

  let job = null;
  try {
    // a) crear el trabajo (queda pending en el host)
    const rawJob = await apiNative(EP.submit, submitPayload());
    job = unwrap(rawJob, 'job');
    if (!job || firstOf(job, ['id', 'job_id']) === undefined) {
      throw new Error('el host no devolvió el identificador del trabajo');
    }
    const jobId = firstOf(job, ['id', 'job_id']);
    const jobTotal = round2(toNum(firstOf(job, ['total', 'amount']), total));
    state.pendingJob = { id: jobId, total: jobTotal, printer: state.printer };
    // Desde acá ya existe un trabajo en el host: se bloquea otro submit para no
    // duplicar trabajos; si el pago falla queda disponible "Cancelar trabajo".
    state.submitted = true;
    refreshActionState();

    if (state.payMethod === 'pendiente') {
      await registerPendingInConfig(jobId, jobTotal);
      if (state.disposed) return;
      setNotice(`Trabajo pendiente registrado por ${money(jobTotal)}. El operador lo aprobará en caja.`, 'ok');
      setFootNote('Pendiente: queda en la lista del operador.');
      ctxRef.ui.toast('Trabajo de impresión pendiente registrado.', 'ok');
      void loadJobs(false);
      return;
    }

    // b) El HOST cobra el saldo dentro de /approve (paso atómico con la
    //    impresión): acá NO se debita para no cobrar dos veces. El saldo
    //    local se refleja después de que el host confirma.

    // c) aprobar => el host imprime de verdad
    const rawApproved = await apiNative(EP.approve(jobId), {
      method: state.payMethod,
      client_id: clientId() || undefined,
    });
    const approved = unwrap(rawApproved, 'result');
    if (state.disposed) return;
    if (approved && approved.ok === false) {
      throw new Error(toStr(approved.error) || 'el host rechazó la impresión');
    }
    // El host responde {ok, job, printed: bool, print: {ok, queued_pages, output_file, ...}}
    const printInfo = (approved && approved.print && typeof approved.print === 'object') ? approved.print : {};
    const printedPages = toNum(firstOf(printInfo, ['queued_pages', 'pages_printed', 'printed_pages']), 0) ||
      toNum(firstOf(approved || {}, ['printed_pages', 'pages']), 0);
    state.charged = false;
    state.pendingJob = null;
    const pagesText = printedPages > 0
      ? `${printedPages} página${printedPages === 1 ? '' : 's'}`
      : 'El trabajo';
    setNotice(`Se enviaron ${pagesText} a "${state.printer}".`, 'ok');
    const outFile = toStr(firstOf(printInfo, ['output_file', 'output_path'])).trim();
    setFootNote(paymentLabel(state.payMethod) +
      (outFile ? ` · impreso en ${baseName(outFile)}` : ' · impresión enviada.'));
    ctxRef.ui.toast('Impresión enviada a la impresora.', 'ok');
    if (state.payMethod === 'saldo' && snap) {
      snap.balance = round2(clientBalance() - jobTotal);
    }
    void loadJobs(false);
  } catch (err) {
    if (state.disposed) return;
    if (isMissingModule(err)) {
      degrade('Este equipo no tiene el módulo de impresión. Ingresá las páginas a mano.');
      return;
    }
    const detail = errorMessage(err, 'No se pudo imprimir');
    if (state.charged) {
      // Se debitó el saldo pero el host no confirmó la impresión.
      setNotice(`Se descontó tu saldo pero la impresión no se confirmó. ${detail}. Avisá al operador para el reembolso.`, 'err');
    } else {
      setNotice(detail, 'err');
    }
    // Si el trabajo llegó a crearse, se deja el botón "Cancelar trabajo".
    refreshActionState();
    void loadJobs(false);
  } finally {
    if (!state.disposed) setBusy(false);
  }
}

async function debitBalance(total) {
  const id = clientId();
  if (!id) throw new Error('no hay una cuenta de cliente asociada');
  // Mismo mecanismo que la calculadora anterior (único cargo real del backend).
  await ctxRef.api.post(`/clients/${id}/add-balance`, null, {
    amount: -round2(total),
    method: 'cash',
  });
}

async function registerPendingInConfig(jobId, total) {
  // Mecanismo legacy: el backend todavía no tiene endpoint de trabajos pendientes.
  const response = await ctxRef.api.get('/config/');
  const cfg = response && typeof response === 'object' ? response : {};
  const pending = parseArray(cfg[PENDING_KEY]);
  const name = toStr(firstOf(snap, ['fullName', 'full_name', 'clientName', 'client_name'])) || 'Cliente';
  pending.unshift({
    id: `print-${jobId}`,
    job_id: jobId,
    created_at: localIsoNow(),
    client_id: clientId() || null,
    client_name: name,
    station_name: toStr(firstOf(snap, ['stationName', 'station_name'])),
    payment: 'Pendiente',
    status: 'pending',
    total: round2(total),
    pages: state.analysis ? toNum(firstOf(state.analysis, ['total_pages']), 0) : 0,
    color: state.mode === 'color',
    mode: modeValue(),
    copies: state.copies,
    pages_range: state.pagesRange,
    printer: state.printer,
    file: state.file ? state.file.filename : '',
  });

  const chat = parseArray(cfg[CHAT_KEY]);
  chat.push({
    id: `chat-${Date.now()}`,
    channel: 'cashier',
    sender: name,
    sender_role: 'client',
    client_id: clientId() || undefined,
    station_name: toStr(firstOf(snap, ['stationName', 'station_name'])) || undefined,
    text: `Impresión pendiente de ${state.file ? state.file.filename : 'archivo'} ` +
      `(${state.copies} copia${state.copies === 1 ? '' : 's'}). Total ${money(total)}.`,
    created_at: localIsoNow(),
    read_by_admin: false,
  });

  await ctxRef.api.post('/config/bulk', {
    items: {
      [PENDING_KEY]: JSON.stringify(pending.slice(0, MAX_PENDING)),
      [CHAT_KEY]: JSON.stringify(chat.slice(-MAX_CHAT)),
    },
  });
}

async function cancelPending() {
  if (state.disposed || state.busy || !state.pendingJob) return;
  const jobId = state.pendingJob.id;
  setBusy(true);
  setError('');
  try {
    await apiNative(EP.cancel(jobId), {});
    if (state.disposed) return;
    state.pendingJob = null;
    state.submitted = false;
    ctxRef.ui.toast('Trabajo cancelado.', 'info');
    close();
  } catch (err) {
    if (state.disposed) return;
    if (isMissingModule(err)) {
      degrade('Este equipo no tiene el módulo de impresión. Ingresá las páginas a mano.');
      return;
    }
    setError(errorMessage(err, 'No se pudo cancelar el trabajo'));
  } finally {
    if (!state.disposed) setBusy(false);
  }
}

/* ── historial de trabajos ── */

async function loadJobs(showIfFirstTime) {
  if (state.disposed) return;
  try {
    const response = await apiNative(EP.jobs, undefined, 'GET');
    if (state.disposed) return;
    state.jobs = normalizeJobs(response);
    state.jobsLoaded = true;
    state.jobsError = '';
    renderJobs();
    if (showIfFirstTime && !state.jobsVisible) {
      state.jobsVisible = true;
      renderJobs();
    }
  } catch (err) {
    if (state.disposed) return;
    state.jobsLoaded = true;
    if (isMissingModule(err)) {
      state.jobs = [];
      state.jobsError = '';
    } else {
      state.jobs = [];
      state.jobsError = errorMessage(err, 'No se pudo leer el historial');
    }
    renderJobs();
  }
}

function normalizeJobs(response) {
  const arr = Array.isArray(response)
    ? response
    : (response && Array.isArray(response.jobs) ? response.jobs : []);
  const jobs = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    // TODO(contrato): campos esperados (id, file/filename, printer, pages, total, status, created_at, origin).
    const id = firstOf(item, ['id', 'job_id']);
    if (id === undefined || id === null) continue;
    jobs.push({
      id,
      file: toStr(firstOf(item, ['file', 'filename', 'file_name', 'name'])).trim() || 'Archivo',
      printer: toStr(firstOf(item, ['printer', 'printer_name'])).trim(),
      pages: toNum(firstOf(item, ['pages', 'total_pages', 'printed_pages', 'page_count']), 0),
      total: toNum(firstOf(item, ['total', 'amount']), 0),
      status: toStr(firstOf(item, ['status', 'state'])).toLowerCase() || 'pending',
      origin: toStr(firstOf(item, ['origin', 'source'])).toLowerCase(),
      createdAt: firstOf(item, ['created_at', 'finished_at', 'updated_at', 'time']),
    });
  }
  return jobs.sort((a, b) => {
    const ta = Date.parse(toStr(a.createdAt));
    const tb = Date.parse(toStr(b.createdAt));
    if (Number.isFinite(ta) && Number.isFinite(tb)) return tb - ta;
    return 0;
  }).slice(0, HISTORY_MAX);
}

function statusLabel(status) {
  if (status === 'pending') return 'Pendiente';
  if (status === 'printed' || status === 'done' || status === 'completed' || status === 'ok') return 'Impreso';
  if (status === 'cancelled' || status === 'canceled') return 'Cancelado';
  if (status === 'error' || status === 'failed') return 'Error';
  if (status === 'printing') return 'Imprimiendo';
  return status || '—';
}

function statusKind(status) {
  if (status === 'pending') return 'warn';
  if (status === 'printed' || status === 'done' || status === 'completed' || status === 'ok') return 'ok';
  if (status === 'cancelled' || status === 'canceled' || status === 'error' || status === 'failed') return 'err';
  return 'info';
}

function renderJobs() {
  if (!refs.jobsList) return;
  refs.jobsList.textContent = '';
  toggle(refs.jobsToggle, true);

  if (!state.jobsVisible) {
    setText(refs.jobsEmpty, 'Abrí "Ver trabajos" para ver el historial.');
    toggle(refs.jobsEmpty, true);
    toggle(refs.jobsList, false);
    return;
  }

  toggle(refs.jobsList, true);
  if (state.jobsError) {
    refs.jobsList.appendChild(make('p', 'prt-hint', state.jobsError));
    toggle(refs.jobsEmpty, false);
    return;
  }
  if (!state.jobs.length) {
    setText(refs.jobsEmpty, 'Sin trabajos recientes.');
    toggle(refs.jobsEmpty, true);
    return;
  }
  toggle(refs.jobsEmpty, false);

  for (const job of state.jobs) {
    const row = make('div', 'prt-job');
    const info = make('div', 'prt-job-info');
    const line = make('div', 'prt-job-line');
    line.appendChild(make('span', 'prt-job-file', job.file));
    const badge = make('span', `badge prt-job-status badge--${statusKind(job.status)}`, statusLabel(job.status));
    line.appendChild(badge);
    info.appendChild(line);

    const meta = [];
    const when = formatDate(job.createdAt);
    if (when) meta.push(when);
    if (job.printer) meta.push(job.printer);
    if (job.pages > 0) meta.push(`${job.pages} pág.`);
    if (job.total > 0) meta.push(money(job.total));
    if (job.origin === 'queue') meta.push('interceptado');
    info.appendChild(make('div', 'prt-job-meta', meta.join(' · ')));

    row.appendChild(info);

    const canApprove = job.status === 'pending' && job.origin === 'queue' &&
      (state.payMethod === 'saldo' || state.payMethod === 'efectivo');
    if (canApprove) {
      const approveBtn = make('button', 'btn btn--sm prt-job-approve', 'Cobrar y aprobar');
      approveBtn.type = 'button';
      approveBtn.addEventListener('click', () => { void approveQueueJob(job, approveBtn); });
      row.appendChild(approveBtn);
    }

    refs.jobsList.appendChild(row);
  }
}

async function toggleJobs() {
  state.jobsVisible = !state.jobsVisible;
  setText(refs.jobsToggle, state.jobsVisible ? 'Ocultar trabajos' : 'Ver trabajos');
  if (state.jobsVisible) {
    setText(refs.jobsEmpty, state.jobsLoaded ? 'Sin trabajos recientes.' : 'Cargando…');
    toggle(refs.jobsEmpty, !state.jobsLoaded || state.jobs.length === 0);
    await loadJobs(false);
  } else {
    renderJobs();
  }
}

async function approveQueueJob(job, button) {
  if (state.disposed || state.busy) return;
  if (state.payMethod === 'pendiente') {
    setError('Elegí Saldo o Efectivo para aprobar un trabajo interceptado.');
    return;
  }
  const total = round2(toNum(job.total, 0));
  if (state.payMethod === 'saldo') {
    if (!clientId()) {
      setError('Esta sesión no tiene cuenta para cobrar el trabajo con saldo.');
      return;
    }
    if (clientBalance() < total) {
      setError(`Saldo insuficiente: tienes ${money(clientBalance())} y el trabajo cuesta ${money(total)}.`);
      return;
    }
  }
  setBusy(true);
  setError('');
  if (button) button.disabled = true;
  try {
    if (state.payMethod === 'saldo') await debitBalance(total);
    const rawApproved = await apiNative(EP.approve(job.id), {
      method: state.payMethod,
      client_id: clientId() || undefined,
    });
    const approved = unwrap(rawApproved, 'result');
    if (state.disposed) return;
    if (approved && approved.ok === false) {
      throw new Error(toStr(approved.error) || 'el host rechazó la impresión');
    }
    if (state.payMethod === 'saldo' && snap) snap.balance = round2(clientBalance() - total);
    ctxRef.ui.toast(`Trabajo ${job.file} aprobado e impreso.`, 'ok');
    await loadJobs(false);
  } catch (err) {
    if (state.disposed) return;
    if (isMissingModule(err)) {
      degrade('Este equipo no tiene el módulo de impresión. Ingresá las páginas a mano.');
      return;
    }
    setError(errorMessage(err, 'No se pudo aprobar el trabajo'));
  } finally {
    if (!state.disposed) {
      setBusy(false);
      renderJobs();
    }
  }
}

/* ── watcher (opcional) ── */

async function loadWatch() {
  if (state.disposed) return;
  try {
    const status = await apiNative(EP.watch, undefined, 'GET');
    if (state.disposed) return;
    const active = Boolean(status && (status.active || status.enabled || status.watching));
    state.watchActive = active;
    toggle(refs.watchChip, active);
    if (active) {
      refs.watchChip.title = 'El equipo está interceptando trabajos de impresión para aprobarlos.';
    }
  } catch (err) {
    if (state.disposed) return;
    // Opcional: si no existe el endpoint, no se muestra el chip ni se degrada.
    state.watchActive = false;
    toggle(refs.watchChip, false);
  }
}

/* ─────────────────────────────────────── vista: calculadora de respaldo ── */

function buildFallback(parent) {
  const notice = make('p', 'prt-notice', '');
  refs.fbNotice = notice;
  parent.appendChild(notice);

  const section = make('section', 'prt-section');
  const head = make('div', 'prt-section-head');
  head.appendChild(make('h3', 'prt-section-title', 'Calculadora manual'));
  section.appendChild(head);

  const pagesRow = make('div', 'prt-row');
  pagesRow.appendChild(make('span', 'prt-label', 'Páginas'));
  refs.fbPages = make('input', 'input prt-input-num');
  refs.fbPages.type = 'number';
  refs.fbPages.min = '1';
  refs.fbPages.max = '999';
  refs.fbPages.step = '1';
  refs.fbPages.value = '1';
  refs.fbPages.setAttribute('aria-label', 'Cantidad de páginas');
  refs.fbPages.addEventListener('change', () => fbResetResult());
  pagesRow.appendChild(refs.fbPages);
  section.appendChild(pagesRow);

  const colorRow = make('div', 'prt-row');
  colorRow.appendChild(make('span', 'prt-label', 'Color'));
  refs.fbColorSeg = make('div', 'prt-seg');
  refs.fbColorSeg.setAttribute('role', 'group');
  refs.fbColorSeg.setAttribute('aria-label', 'Tipo de impresión');
  colorRow.appendChild(refs.fbColorSeg);
  section.appendChild(colorRow);

  const duplexRow = make('div', 'prt-row');
  duplexRow.appendChild(make('span', 'prt-label', 'Doble cara'));
  const duplexLabel = make('label', 'prt-check');
  refs.fbDuplex = make('input');
  refs.fbDuplex.type = 'checkbox';
  refs.fbDuplex.addEventListener('change', () => fbResetResult());
  duplexLabel.appendChild(refs.fbDuplex);
  duplexLabel.appendChild(make('span', '', 'Imprimir a doble cara'));
  duplexRow.appendChild(duplexLabel);
  section.appendChild(duplexRow);

  const paperRow = make('div', 'prt-row');
  paperRow.appendChild(make('span', 'prt-label', 'Papel'));
  refs.fbPaper = make('select', 'input');
  refs.fbPaper.setAttribute('aria-label', 'Tamaño de papel');
  refs.fbPaper.addEventListener('change', () => fbResetResult());
  paperRow.appendChild(refs.fbPaper);
  section.appendChild(paperRow);

  const printerRow = make('div', 'prt-row');
  printerRow.appendChild(make('span', 'prt-label', 'Impresora'));
  refs.fbPrinter = make('select', 'input');
  refs.fbPrinter.setAttribute('aria-label', 'Impresora');
  refs.fbPrinter.addEventListener('change', () => fbResetResult());
  printerRow.appendChild(refs.fbPrinter);
  section.appendChild(printerRow);

  const calcRow = make('div', 'prt-row');
  refs.fbCalc = make('button', 'btn', 'Calcular');
  refs.fbCalc.type = 'button';
  refs.fbCalc.addEventListener('click', () => { void fallbackCalculate(); });
  calcRow.appendChild(refs.fbCalc);
  section.appendChild(calcRow);

  refs.fbTotalWrap = make('div', 'prt-total prt-total--panel hidden');
  refs.fbTotalWrap.appendChild(make('span', 'prt-total-label', 'Total'));
  refs.fbTotal = make('span', 'prt-total-value mono', money(0));
  refs.fbTotalWrap.appendChild(refs.fbTotal);
  section.appendChild(refs.fbTotalWrap);

  refs.fbDetail = make('div', 'prt-detail');
  section.appendChild(refs.fbDetail);

  const payRow = make('div', 'prt-row');
  payRow.appendChild(make('span', 'prt-label', 'Forma de pago'));
  refs.fbPaySeg = make('div', 'prt-seg');
  refs.fbPaySeg.setAttribute('role', 'group');
  refs.fbPaySeg.setAttribute('aria-label', 'Forma de pago');
  payRow.appendChild(refs.fbPaySeg);
  section.appendChild(payRow);

  parent.appendChild(section);

  refs.fbResult = make('p', 'prt-result hidden', '');
  parent.appendChild(refs.fbResult);
  refs.fbError = make('p', 'prt-error hidden', '');
  parent.appendChild(refs.fbError);

  renderFbColorSeg();
  renderFbPaySeg();
}

function fbSetError(text) {
  setText(refs.fbError, text || '');
  toggle(refs.fbError, Boolean(text));
}

function fbSetResult(text, kind) {
  if (!refs.fbResult) return;
  refs.fbResult.className = 'prt-result' + (kind ? ` prt-result--${kind}` : '');
  setText(refs.fbResult, text || '');
  toggle(refs.fbResult, Boolean(text));
}

function renderFbColorSeg() {
  if (!refs.fbColorSeg) return;
  refs.fbColorSeg.textContent = '';
  for (const [value, label] of [[false, 'B/N'], [true, 'Color']]) {
    const btn = make('button', 'prt-seg-btn' + (state.fb.color === value ? ' is-on' : ''), label);
    btn.type = 'button';
    btn.disabled = state.busy;
    btn.addEventListener('click', () => {
      state.fb.color = value;
      renderFbColorSeg();
      fbResetResult();
    });
    refs.fbColorSeg.appendChild(btn);
  }
}

function renderFbPaySeg() {
  if (!refs.fbPaySeg) return;
  refs.fbPaySeg.textContent = '';
  const options = [];
  if (clientId()) options.push(['saldo', `Saldo (${money(clientBalance())})`]);
  options.push(['consumo', 'Consumo de sesión']);
  options.push(['pendiente', 'Pendiente en caja']);
  if (!options.some(([value]) => value === state.fb.payMethod)) state.fb.payMethod = options[0][0];
  for (const [value, label] of options) {
    const btn = make('button', 'prt-seg-btn' + (state.fb.payMethod === value ? ' is-on' : ''), label);
    btn.type = 'button';
    btn.disabled = state.busy;
    btn.addEventListener('click', () => {
      state.fb.payMethod = value;
      renderFbPaySeg();
      refreshActionState();
    });
    refs.fbPaySeg.appendChild(btn);
  }
}

async function loadFallbackOptions() {
  if (state.fb.loaded) return;
  state.fb.loaded = true;

  // El panel pasa la config del backend; si no llegó, se pide una vez acá.
  if (!config || !Object.keys(config).length) {
    try {
      const fresh = await ctxRef.api.get('/config/');
      if (fresh && typeof fresh === 'object') config = fresh;
    } catch { /* se usan los defaults */ }
    if (state.disposed) return;
  }

  const printers = parseArray(config.print_printers);
  const printerEntries = [];
  for (const printer of printers) {
    if (!printer || typeof printer !== 'object') continue;
    if (printer.active === false) continue;
    const label = toStr(firstOf(printer, ['name', 'label'])).trim();
    const value = toStr(firstOf(printer, ['internal_name', 'key', 'name'])).trim();
    if (label && value) printerEntries.push([value, label]);
  }
  if (!printerEntries.length) printerEntries.push(['default', 'Impresora predeterminada']);
  fillSelect(refs.fbPrinter, printerEntries, null);

  const advanced = parseObject(config.print_advanced);
  const sizes = [];
  const rules = advanced && Array.isArray(advanced.sheet_rules) ? advanced.sheet_rules : [];
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') continue;
    const size = toStr(rule.size).trim();
    if (size && !sizes.includes(size)) sizes.push(size);
  }
  fillSelect(refs.fbPaper, (sizes.length ? sizes : ['A4', 'Carta', 'Oficio']).map((s) => [s, s]), 'A4');
}

function fillSelect(select, entries, selectedValue) {
  if (!select) return;
  select.textContent = '';
  let found = false;
  for (const [value, label] of entries) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    if (value === selectedValue) {
      option.selected = true;
      found = true;
    }
    select.appendChild(option);
  }
  if (!found && entries.length) select.value = entries[0][0];
}

function fbResetResult() {
  state.fb.result = null;
  state.fb.paid = false;
  toggle(refs.fbTotalWrap, false);
  if (refs.fbDetail) refs.fbDetail.textContent = '';
  fbSetError('');
  fbSetResult('', '');
  refreshActionState();
}

async function fallbackCalculate() {
  if (state.disposed || state.busy) return;
  const pages = clampInt(refs.fbPages ? refs.fbPages.value : 1, 1, 999);
  if (refs.fbPages) refs.fbPages.value = String(pages);
  if (pages < 1) {
    fbSetError('Indicá al menos 1 página.');
    return;
  }

  setBusy(true);
  fbSetError('');
  fbSetResult('', '');
  if (refs.fbCalc) {
    refs.fbCalc.disabled = true;
    setText(refs.fbCalc, 'Calculando…');
  }
  try {
    const response = await apiNative('/native/print-job', {
      pages,
      color: state.fb.color,
      duplex: Boolean(refs.fbDuplex && refs.fbDuplex.checked),
      paper: refs.fbPaper ? refs.fbPaper.value : '',
      printer: refs.fbPrinter ? refs.fbPrinter.value : '',
    });
    if (state.disposed) return;
    const total = round2(toNum(firstOf(response || {}, ['total', 'amount']), NaN));
    if (!Number.isFinite(total)) throw new Error('el host no devolvió el total');
    state.fb.result = { total, detail: firstOf(response || {}, ['detail', 'breakdown']) };
    setText(refs.fbTotal, money(total));
    toggle(refs.fbTotalWrap, true);
    renderFbDetail(state.fb.result.detail);
  } catch (err) {
    if (state.disposed) return;
    state.fb.result = null;
    toggle(refs.fbTotalWrap, false);
    if (refs.fbDetail) refs.fbDetail.textContent = '';
    fbSetError(errorMessage(err, 'No se pudo calcular la impresión'));
  } finally {
    if (!state.disposed) {
      setBusy(false);
      if (refs.fbCalc) {
        refs.fbCalc.disabled = false;
        setText(refs.fbCalc, 'Calcular');
      }
      refreshActionState();
    }
  }
}

function renderFbDetail(detail) {
  if (!refs.fbDetail) return;
  refs.fbDetail.textContent = '';
  const rows = detailRows(detail);
  if (!rows.length) {
    refs.fbDetail.appendChild(make('p', 'prt-hint', 'Sin desglose disponible.'));
    return;
  }
  for (const row of rows) {
    const line = make('div', 'prt-detail-row');
    const left = make('div', 'prt-detail-text');
    left.appendChild(make('span', 'prt-detail-main', row.main));
    if (row.sub) left.appendChild(make('span', 'prt-detail-sub', row.sub));
    line.appendChild(left);
    if (row.amount) line.appendChild(make('span', 'prt-detail-amount mono', row.amount));
    refs.fbDetail.appendChild(line);
  }
}

async function fallbackCharge() {
  if (state.disposed || state.busy) return;
  if (state.fb.paid) return;
  if (!state.fb.result) {
    fbSetError('Primero calculá la impresión.');
    return;
  }
  const total = round2(state.fb.result.total);
  if (total <= 0) {
    fbSetError('El trabajo no tiene costo.');
    return;
  }

  if (state.fb.payMethod === 'saldo') {
    if (!clientId()) {
      fbSetError('Esta sesión no tiene cuenta de cliente para cobrar saldo.');
      return;
    }
    if (clientBalance() < total) {
      fbSetError(`Saldo insuficiente: tienes ${money(clientBalance())} y el trabajo cuesta ${money(total)}.`);
      return;
    }
  }

  setBusy(true);
  fbSetError('');
  try {
    if (state.fb.payMethod === 'saldo') {
      await debitBalance(total);
      if (snap) snap.balance = round2(clientBalance() - total);
      if (state.disposed) return;
      fbSetResult(`Impresión cobrada a tu saldo (${money(total)}).`, 'ok');
    } else {
      const cfgResponse = await ctxRef.api.get('/config/');
      const cfg = cfgResponse && typeof cfgResponse === 'object' ? cfgResponse : {};
      const pending = parseArray(cfg[PENDING_KEY]);
      pending.unshift({
        id: `print-manual-${Date.now()}`,
        created_at: localIsoNow(),
        client_id: clientId() || null,
        client_name: toStr(firstOf(snap, ['fullName', 'full_name', 'clientName', 'client_name'])) || 'Cliente',
        station_name: toStr(firstOf(snap, ['stationName', 'station_name'])),
        payment: state.fb.payMethod === 'consumo' ? 'Consumo de sesión' : 'Pendiente en caja',
        status: 'pending',
        total,
        pages: clampInt(refs.fbPages ? refs.fbPages.value : 1, 1, 999),
        color: state.fb.color,
        printer: refs.fbPrinter ? refs.fbPrinter.value : '',
      });
      const chat = parseArray(cfg[CHAT_KEY]);
      chat.push({
        id: `chat-${Date.now()}`,
        channel: 'cashier',
        sender: toStr(firstOf(snap, ['fullName', 'full_name', 'clientName', 'client_name'])) || 'Cliente',
        sender_role: 'client',
        client_id: clientId() || undefined,
        station_name: toStr(firstOf(snap, ['stationName', 'station_name'])) || undefined,
        text: `Impresión manual (${state.fb.color ? 'color' : 'B/N'}): ${money(total)}. ` +
          `Pago: ${state.fb.payMethod === 'consumo' ? 'consumo de sesión' : 'pendiente'}.`,
        created_at: localIsoNow(),
        read_by_admin: false,
      });
      await ctxRef.api.post('/config/bulk', {
        items: {
          [PENDING_KEY]: JSON.stringify(pending.slice(0, MAX_PENDING)),
          [CHAT_KEY]: JSON.stringify(chat.slice(-MAX_CHAT)),
        },
      });
      if (state.disposed) return;
      fbSetResult(
        state.fb.payMethod === 'consumo'
          ? `Impresión registrada a consumo (${money(total)}); se suma al cierre de tu sesión.`
          : `Impresión registrada como pendiente (${money(total)}); paga en caja.`,
        'ok',
      );
    }
    ctxRef.ui.toast('Impresión registrada.', 'ok');
    state.fb.paid = true;
  } catch (err) {
    if (state.disposed) return;
    if (isMissingModule(err)) {
      // Degradar de la calculadora no tiene sentido (ya es el respaldo): error claro.
      fbSetError('El host no tiene el módulo de impresión ni la calculadora. Avisá al operador.');
      return;
    }
    fbSetError(errorMessage(err, 'No se pudo registrar la impresión'));
  } finally {
    if (!state.disposed) setBusy(false);
  }
}

/* ─────────────────────────────────────────────── estado / presentación ── */

function setBusy(value) {
  state.busy = Boolean(value);
  if (refs.fileBtn) refs.fileBtn.disabled = state.busy;
  if (refs.printer) refs.printer.disabled = state.busy || !state.printers.length;
  if (refs.copies) refs.copies.disabled = state.busy;
  if (refs.range) refs.range.disabled = state.busy;
  if (refs.jobsToggle) refs.jobsToggle.disabled = state.busy;
  for (const btn of refs.modeSeg ? [...refs.modeSeg.children] : []) btn.disabled = state.busy;
  for (const btn of refs.paySeg ? [...refs.paySeg.children] : []) btn.disabled = state.busy;
  for (const btn of refs.fbColorSeg ? [...refs.fbColorSeg.children] : []) btn.disabled = state.busy;
  for (const btn of refs.fbPaySeg ? [...refs.fbPaySeg.children] : []) btn.disabled = state.busy;
  if (refs.fbCalc) refs.fbCalc.disabled = state.busy;
  refreshActionState();
}

function refreshActionState() {
  const hasQuote = Boolean(state.quote && Number.isFinite(toNum(firstOf(state.quote, ['total', 'amount']), NaN)));
  const canSubmit = state.view === 'manager' && state.moduleAvailable &&
    Boolean(state.file) && Boolean(state.printer) && hasQuote &&
    !state.busy && !state.submitted;
  if (refs.submitBtn) refs.submitBtn.disabled = !canSubmit;
  if (refs.cancelJobBtn) {
    refs.cancelJobBtn.hidden = !(state.pendingJob && !state.busy);
    refs.cancelJobBtn.disabled = state.busy;
  }
  if (refs.chargeBtn) {
    const canCharge = state.view === 'fallback' && Boolean(state.fb.result) &&
      !state.fb.paid && !state.busy;
    refs.chargeBtn.disabled = !canCharge;
  }
}

function showView(view) {
  state.view = view;
  toggle(refs.managerView, view === 'manager');
  toggle(refs.fallbackView, view === 'fallback');
  toggle(refs.submitBtn, view === 'manager');
  toggle(refs.chargeBtn, view === 'fallback');
  toggle(refs.watchChip, view === 'manager' && state.watchActive);
  setFootNote(
    view === 'manager'
      ? 'El cobro con saldo se descuenta al confirmar; el resto se cobra en caja.'
      : 'Calculadora de respaldo: el precio lo calcula igual el host con las tarifas del sistema.',
  );
  refreshActionState();
}

function degrade(message) {
  if (state.disposed) return;
  state.moduleAvailable = false;
  showView('fallback');
  if (refs.fbNotice) {
    setText(refs.fbNotice, message || 'Este equipo no tiene el módulo de impresión: ingresá las páginas a mano.');
    toggle(refs.fbNotice, true);
  }
  setNotice('', '');
  setError('');
  void loadFallbackOptions();
  if (refs.fbPages) {
    setTimeout(() => {
      if (!state.disposed && refs.fbPages) {
        refs.fbPages.focus();
        refs.fbPages.select();
      }
    }, 60);
  }
}

/* ────────────────────────────────────────────────────────── API pública ── */

export function isOpen() {
  return Boolean(overlayEl);
}

export function open(ctx, opts = {}) {
  if (overlayEl) {
    if (refs.fileBtn && !refs.fileBtn.disabled) refs.fileBtn.focus();
    return;
  }

  ctxRef = ctx;
  optsRef = opts || {};
  snap = (opts && opts.snapshot) || {};
  config = (opts && opts.config) || {};
  money = typeof (opts && opts.money) === 'function'
    ? opts.money
    : makeMoneyFormatter(config);

  // reset de estado entre aperturas
  state.disposed = false;
  state.view = 'manager';
  state.moduleAvailable = true;
  state.printers = [];
  state.printer = '';
  state.mode = 'auto';
  state.copies = 1;
  state.pagesRange = 'todas';
  state.file = null;
  state.analysis = null;
  state.quote = null;
  state.payMethod = 'saldo';
  state.pendingJob = null;
  state.submitted = false;
  state.charged = false;
  state.jobs = [];
  state.jobsLoaded = false;
  state.jobsVisible = false;
  state.jobsError = '';
  state.watchActive = false;
  state.busy = false;
  state.quoting = false;
  state.quoteSeq = 0;
  state.quoteTimer = 0;
  state.fb = { pages: 1, color: false, duplex: false, result: null, payMethod: 'pendiente', loaded: false, paid: false };

  if (!build()) return null;

  showView('manager');
  renderFile();
  renderPaySeg();
  populatePrinters();
  renderQuote();
  renderJobs();
  if (refs.fbNotice) toggle(refs.fbNotice, false);
  setFootNote('Elegí un archivo para analizarlo y cotizarlo.');
  setText(refs.fileBtn, 'Elegir archivo…');
  if (refs.fbPages) refs.fbPages.value = '1';

  // Foco inicial en el botón principal.
  setTimeout(() => {
    if (!state.disposed && refs.fileBtn && !refs.fileBtn.disabled) refs.fileBtn.focus();
  }, 60);

  // Sonda del módulo: decide gestor vs calculadora.
  void probeModule();
  return true;
}

export function close() {
  if (!overlayEl) return;
  state.disposed = true;
  state.quoteSeq += 1;
  state.busy = false;
  clearTimeout(state.quoteTimer);
  clearTimeout(state.debounceTimer);
  state.quoteTimer = 0;
  state.debounceTimer = 0;

  if (keyHandler) {
    document.removeEventListener('keydown', keyHandler, true);
    keyHandler = null;
  }

  try { overlayEl.remove(); } catch { /* ya removido */ }
  overlayEl = null;

  for (const key of Object.keys(refs)) delete refs[key];

  state.printers = [];
  state.jobs = [];
  state.file = null;
  state.analysis = null;
  state.quote = null;
  state.pendingJob = null;
  state.fb.result = null;
  ctxRef = null;
  optsRef = null;
  snap = {};
  config = {};
}
