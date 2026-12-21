// tools.js — lanzador de juegos y aplicaciones de la estación.
//
// Lista: si el operador definió juegos/apps en la config del sistema
// (`tools_json`, `games_json` o `launch_targets_json`) se usa esa lista;
// si no, la lista fija de abajo.
// Lanzar: POST /native/launch {target} → {ok:true, launched}.
//
// Todo texto dinámico se escribe con textContent.

const LIST_KEYS = ['tools_json', 'games_json', 'launch_targets_json'];

const FALLBACK_TOOLS = [
  { name: 'Steam', target: 'steam', icon: '🎮' },
  { name: 'Discord', target: 'discord', icon: '💬' },
  { name: 'Navegador', target: 'browser', icon: '🌐' },
  { name: 'Calculadora', target: 'calculator', icon: '🧮' },
];

let overlayEl = null;
let keyHandler = null;
let ctxRef = null;
let gridEl = null;
let statusEl = null;
let errorEl = null;

let tools = [];
let disposed = true;
let launching = false;

/* ─────────────────────────────────────────────────────────── utilidades ── */

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function toStr(value) {
  return value === undefined || value === null ? '' : String(value);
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

function setStatus(text) {
  if (statusEl) statusEl.textContent = text || '';
}

function setError(text) {
  if (errorEl) errorEl.textContent = text || '';
}

/* ────────────────────────────────────────────────── construcción del DOM ── */

function build() {
  const host = document.getElementById('overlay-host');
  if (!host) return false;

  overlayEl = make('div', 'overlay');
  overlayEl.setAttribute('role', 'presentation');

  const dialog = make('div', 'dialog pn-tools');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'pn-tools-title');

  const head = make('div', 'dialog__head');
  const title = make('div', 'dialog__title', 'Juegos y aplicaciones');
  title.id = 'pn-tools-title';
  const closeBtn = make('button', 'btn btn--ghost btn--sm pn-dlg-close', '✕');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Cerrar juegos');
  closeBtn.addEventListener('click', () => close());
  head.appendChild(title);
  head.appendChild(closeBtn);

  const body = make('div', 'dialog__body pn-dlg-body');
  body.appendChild(make('p', 'pn-dlg-sub', 'Elige una aplicación para abrirla en esta PC.'));

  gridEl = make('div', 'pn-tools-grid');
  gridEl.setAttribute('role', 'group');
  gridEl.setAttribute('aria-label', 'Juegos y aplicaciones disponibles');
  body.appendChild(gridEl);

  statusEl = make('p', 'pn-dlg-sub', '');
  body.appendChild(statusEl);
  errorEl = make('p', 'pn-dlg-error', '');
  body.appendChild(errorEl);

  const foot = make('div', 'dialog__foot');
  const note = make('p', 'pn-dlg-note', 'Las aplicaciones se abren con tu sesión activa.');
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

  host.appendChild(overlayEl);
  return true;
}

/* ────────────────────────────────────────────────────────── datos ── */

function normalizeTools(raw) {
  const out = [];
  for (const entry of raw) {
    if (entry === undefined || entry === null) continue;
    if (typeof entry === 'string') {
      const target = entry.trim();
      if (target) out.push({ name: target, target, icon: '▸' });
      continue;
    }
    if (typeof entry !== 'object') continue;
    const target = toStr(entry.target || entry.id || entry.key || entry.command).trim();
    if (!target) continue;
    const name = toStr(entry.name || entry.label || entry.title).trim() || target;
    const icon = toStr(entry.icon || entry.emoji).trim() || '▸';
    out.push({ name, target, icon });
  }
  return out;
}

async function loadTools() {
  try {
    const cfg = await ctxRef.api.get('/config/');
    if (disposed) return;
    const config = cfg && typeof cfg === 'object' ? cfg : {};

    for (const key of LIST_KEYS) {
      const raw = config[key];
      if (!raw) continue;
      const normalized = normalizeTools(parseArray(raw));
      if (normalized.length) {
        tools = normalized;
        renderTools();
        return;
      }
    }
    tools = FALLBACK_TOOLS.slice();
    renderTools();
  } catch {
    if (disposed) return;
    tools = FALLBACK_TOOLS.slice();
    renderTools();
    setError('No se pudo leer la lista del servidor; se muestra la lista local.');
  }
}

/* ────────────────────────────────────────────────────────── render ── */

function renderTools() {
  if (!gridEl) return;
  gridEl.textContent = '';

  if (!tools.length) {
    gridEl.appendChild(make('p', 'pn-cafe-empty', 'No hay aplicaciones configuradas.'));
    return;
  }

  for (const tool of tools) {
    const btn = make('button', 'pn-tool');
    btn.type = 'button';
    btn.setAttribute('aria-label', `Abrir ${tool.name}`);

    btn.appendChild(make('span', 'pn-tool-ico', tool.icon));

    const meta = make('span', 'pn-tool-meta');
    meta.appendChild(make('span', 'pn-tool-name', tool.name));
    meta.appendChild(make('span', 'pn-tool-target', tool.target));
    btn.appendChild(meta);

    btn.addEventListener('click', () => { void launch(tool, btn); });
    gridEl.appendChild(btn);
  }
}

async function launch(tool, btn) {
  if (disposed || launching || !tool) return;
  launching = true;
  setError('');
  setStatus(`Abriendo ${tool.name}…`);
  if (btn) btn.disabled = true;

  try {
    const response = await ctxRef.native.launch(tool.target);
    if (disposed) return;
    if (response && response.ok === false) {
      throw new Error(toStr(response.error) || 'el host rechazó la solicitud');
    }
    setStatus(`${tool.name} se está abriendo…`);
    ctxRef.ui.toast(`Abriendo ${tool.name}…`, 'ok');
  } catch (err) {
    if (disposed) return;
    setStatus('');
    const detail = toStr(err && (err.detail || err.message));
    setError(`No se pudo abrir ${tool.name}${detail ? `: ${detail}` : '.'}`);
  } finally {
    launching = false;
    if (!disposed && btn) btn.disabled = false;
  }
}

/* ────────────────────────────────────────────────────────── API pública ── */

export function isOpen() {
  return Boolean(overlayEl);
}

export function open(ctx, opts = {}) {
  if (overlayEl) {
    const first = gridEl ? gridEl.querySelector('.pn-tool') : null;
    if (first) first.focus();
    return;
  }

  ctxRef = ctx;
  if (!build()) return;

  disposed = false;
  launching = false;
  tools = FALLBACK_TOOLS.slice();
  renderTools();
  setStatus('');
  setError('');

  const first = gridEl ? gridEl.querySelector('.pn-tool') : null;
  if (first) setTimeout(() => { if (!disposed) first.focus(); }, 60);

  void loadTools();
}

export function close() {
  if (!overlayEl) return;
  disposed = true;
  launching = false;

  if (keyHandler) {
    document.removeEventListener('keydown', keyHandler, true);
    keyHandler = null;
  }

  try { overlayEl.remove(); } catch { /* ya removido */ }
  overlayEl = null;
  gridEl = null;
  statusEl = null;
  errorEl = null;

  tools = [];
  ctxRef = null;
}
