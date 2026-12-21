// respaldos.js — copias de seguridad (ruta principal + secundaria/USB).
// Endpoints: /backup/status, /backup/settings, /backup/run, /backup/list,
//            /backup/test-path. Nunca innerHTML con datos del servidor.

export const id = 'respaldos';

const COMPONENT_LABEL = {
  database: 'Base',
  static: 'Imágenes',
  assets: 'Multimedia',
};

function formatBytes(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(size >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function formatDate(value) {
  const text = String(value || '').trim();
  if (!text) return '—';
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return text;
  return date.toLocaleString('es-MX', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

function ensureStyles() {
  if (document.querySelector('link[data-respaldos-css]')) return;
  if (document.querySelector('link[href="css/respaldos.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'css/respaldos.css';
  link.dataset.respaldosCss = '1';
  document.head.appendChild(link);
}

export async function mount(root, ctx = {}) {
  ensureStyles();
  if (!root.querySelector('#resp-title')) {
    try {
      const response = await fetch('screens/respaldos.html', { cache: 'no-store' });
      if (!response.ok) throw new Error(`No se pudo cargar la pantalla (${response.status})`);
      const text = await response.text();
      const parsed = new DOMParser().parseFromString(text, 'text/html');
      const page = parsed.querySelector('.resp-page');
      if (!page) throw new Error('La pantalla de respaldos no tiene el bloque esperado');
      root.appendChild(document.importNode(page, true));
    } catch (err) {
      root.textContent = (err && err.message) || 'No se pudo cargar la configuración de respaldos.';
      return () => {};
    }
  }
  const api = ctx.api;
  const toast = (ctx.ui && ctx.ui.toast) ? ctx.ui.toast : (() => {});
  const q = (selector) => root.querySelector(selector);

  const state = {
    alive: true,
    busy: false,
    settings: null,
    status: null,
    list: null,
    timer: 0,
    lastRun: '',
  };

  const refs = {
    badge: q('#resp-badge'),
    lastRun: q('#resp-last-run'),
    lastStatus: q('#resp-last-status'),
    next: q('#resp-next'),
    size: q('#resp-size'),
    primary: q('#resp-primary'),
    secondary: q('#resp-secondary'),
    mode: q('#resp-mode'),
    enabled: q('#resp-enabled'),
    frequency: q('#resp-frequency'),
    time: q('#resp-time'),
    weekday: q('#resp-weekday'),
    weekdayWrap: q('#resp-weekday-wrap'),
    keep: q('#resp-keep'),
    db: q('#resp-db'),
    static: q('#resp-static'),
    assets: q('#resp-assets'),
    onShutdown: q('#resp-on-shutdown'),
    onCashClose: q('#resp-on-cash-close'),
    save: q('#resp-save'),
    run: q('#resp-run'),
    refresh: q('#resp-refresh'),
    runHint: q('#resp-run-hint'),
    error: q('#resp-error'),
    primaryHint: q('#resp-primary-hint'),
    secondaryHint: q('#resp-secondary-hint'),
    primaryBody: q('#resp-list-primary'),
    secondaryBody: q('#resp-list-secondary'),
    primaryEmpty: q('#resp-empty-primary'),
    secondaryEmpty: q('#resp-empty-secondary'),
    restorePath: q('#resp-restore-path'),
    restorePathBtn: q('#resp-restore-path-btn'),
    restoreFile: q('#resp-restore-file'),
    restoreFileBtn: q('#resp-restore-file-btn'),
    restoreHint: q('#resp-restore-hint'),
  };

  const cleanupFns = [];
  const on = (target, event, handler, options) => {
    if (!target) return;
    target.addEventListener(event, handler, options);
    cleanupFns.push(() => target.removeEventListener(event, handler, options));
  };

  const showError = (message) => {
    if (!refs.error) return;
    const text = String(message || '').trim();
    refs.error.textContent = text;
    refs.error.hidden = !text;
  };

  const setBusy = (busy) => {
    state.busy = Boolean(busy);
    for (const button of [refs.save, refs.run, refs.refresh, refs.restorePathBtn, refs.restoreFileBtn]) {
      if (button) button.disabled = state.busy;
    }
  };

  const confirmRestore = async (label) => {
    const text = `Se va a reemplazar la base de datos actual con "${label}".\n\n` +
      'Se guarda una copia de la base actual en la carpeta pre-restore. ' +
      'Después de restaurar hay que cerrar y abrir Ranch-Geek. ¿Continuar?';
    try {
      if (ctx.ui && typeof ctx.ui.confirm === 'function') {
        return (await ctx.ui.confirm({
          title: 'Restaurar respaldo',
          text,
          ok: 'Restaurar',
          cancel: 'Cancelar',
        })) !== false;
      }
    } catch { /* usar confirm nativo */ }
    return false;
  };

  const showRestoreResult = (result) => {
    if (refs.restoreHint) {
      refs.restoreHint.textContent = result && result.safety_copy
        ? `Restaurado. Copia de la base anterior: ${result.safety_copy}`
        : 'Respaldo restaurado. Cerrá y abrí Ranch-Geek para aplicarlo.';
    }
    toast('Respaldo restaurado. Cerrá y abrí Ranch-Geek para aplicarlo.', 'ok');
  };

  const restoreFromPath = async (path, label) => {
    const value = String(path || '').trim();
    if (!value) {
      if (refs.restoreHint) refs.restoreHint.textContent = 'Escribí la carpeta o el archivo .db.';
      return;
    }
    if (!(await confirmRestore(label || value))) return;
    setBusy(true);
    showError('');
    if (refs.restoreHint) refs.restoreHint.textContent = 'Restaurando…';
    try {
      const result = await api.post('/backup/restore', { path: value }, undefined, { timeoutMs: 0 });
      showRestoreResult(result);
      await refreshStatus();
    } catch (err) {
      showError((err && err.message) || 'No se pudo restaurar el respaldo.');
      if (refs.restoreHint) refs.restoreHint.textContent = '';
    } finally {
      if (state.alive) setBusy(false);
    }
  };

  const restoreFromFile = async (file) => {
    if (!file) return;
    if (!(await confirmRestore(file.name))) return;
    setBusy(true);
    showError('');
    if (refs.restoreHint) refs.restoreHint.textContent = 'Subiendo y restaurando…';
    try {
      const form = new FormData();
      form.append('file', file);
      const userId = ctx.auth && ctx.auth.user ? ctx.auth.user.id : '';
      const response = await fetch('/api/backup/restore-upload', {
        method: 'POST',
        headers: {
          'X-Host-Token': api.token,
          ...(userId ? { 'X-User-Id': String(userId) } : {}),
        },
        body: form,
      });
      if (!response.ok) {
        let detail = `No se pudo restaurar (${response.status})`;
        try { const payload = await response.json(); if (payload.detail) detail = String(payload.detail); } catch { /* sin json */ }
        throw new Error(detail);
      }
      const result = await response.json();
      showRestoreResult(result);
    } catch (err) {
      showError((err && err.message) || 'No se pudo restaurar el archivo.');
      if (refs.restoreHint) refs.restoreHint.textContent = '';
    } finally {
      if (state.alive) setBusy(false);
    }
  };

  const currentSettings = () => ({
    backup_enabled: refs.enabled ? refs.enabled.checked : true,
    backup_primary_path: (refs.primary && refs.primary.value ? refs.primary.value : '').trim(),
    backup_secondary_path: (refs.secondary && refs.secondary.value ? refs.secondary.value : '').trim(),
    backup_secondary_mode: refs.mode ? refs.mode.value : 'copy',
    backup_frequency: refs.frequency ? refs.frequency.value : 'daily',
    backup_time: refs.time ? refs.time.value || '03:00' : '03:00',
    backup_weekday: refs.weekday ? Number(refs.weekday.value) || 0 : 0,
    backup_keep: refs.keep ? Math.max(1, Math.min(60, Number(refs.keep.value) || 7)) : 7,
    backup_include_db: refs.db ? refs.db.checked : true,
    backup_include_static: refs.static ? refs.static.checked : true,
    backup_include_assets: refs.assets ? refs.assets.checked : true,
    backup_on_shutdown: refs.onShutdown ? refs.onShutdown.checked : false,
    backup_on_cash_close: refs.onCashClose ? refs.onCashClose.checked : false,
  });

  const syncFrequency = () => {
    const manual = refs.frequency && refs.frequency.value === 'manual';
    const weekly = refs.frequency && refs.frequency.value === 'weekly';
    if (refs.time) refs.time.disabled = manual || (refs.enabled && !refs.enabled.checked);
    if (refs.weekdayWrap) refs.weekdayWrap.hidden = !weekly;
    if (refs.weekday) refs.weekday.disabled = !weekly || (refs.enabled && !refs.enabled.checked);
    if (refs.enabled) {
      const off = !refs.enabled.checked;
      if (refs.frequency) refs.frequency.disabled = off;
      if (off && refs.time) refs.time.disabled = true;
    }
  };

  const fillForm = (settings) => {
    if (!settings || typeof settings !== 'object') return;
    if (refs.primary) refs.primary.value = settings.backup_primary_path || settings.backup_primary_default || '';
    if (refs.secondary) refs.secondary.value = settings.backup_secondary_path || '';
    if (refs.mode) refs.mode.value = settings.backup_secondary_mode || 'copy';
    if (refs.enabled) refs.enabled.checked = String(settings.backup_enabled) !== 'false';
    if (refs.frequency) refs.frequency.value = settings.backup_frequency || 'daily';
    if (refs.time) refs.time.value = settings.backup_time || '03:00';
    if (refs.weekday) refs.weekday.value = String(settings.backup_weekday ?? 0);
    if (refs.keep) refs.keep.value = String(settings.backup_keep || 7);
    if (refs.db) refs.db.checked = String(settings.backup_include_db) !== 'false';
    if (refs.static) refs.static.checked = String(settings.backup_include_static) !== 'false';
    if (refs.assets) refs.assets.checked = String(settings.backup_include_assets) !== 'false';
    if (refs.onShutdown) refs.onShutdown.checked = String(settings.backup_on_shutdown) === 'true';
    if (refs.onCashClose) refs.onCashClose.checked = String(settings.backup_on_cash_close) === 'true';
    syncFrequency();
  };

  const renderStatus = (payload) => {
    state.status = payload || null;
    const running = Boolean(payload && payload.running);
    if (refs.badge) {
      refs.badge.textContent = running ? 'Respaldando…' : (payload && payload.last_status === 'error' ? 'Con error' : 'Al día');
      refs.badge.classList.toggle('is-busy', running);
      refs.badge.classList.toggle('is-error', !running && payload && payload.last_status === 'error');
    }
    if (refs.lastRun) refs.lastRun.textContent = formatDate(payload && payload.last_run);
    if (refs.lastStatus) {
      const status = payload && payload.last_status;
      refs.lastStatus.textContent = running ? 'En curso' : (status === 'ok' ? 'Correcto' : status === 'error' ? 'Error' : '—');
    }
    if (refs.next) refs.next.textContent = formatDate(payload && payload.next_run);
    if (refs.runHint) {
      refs.runHint.textContent = running
        ? 'Respaldando: podés seguir usando el sistema; esta pantalla se actualiza sola.'
        : (payload && payload.last_error ? `Último error: ${payload.last_error}` : '');
    }
    if (refs.size && state.list && state.list.primary && state.list.primary[0]) {
      refs.size.textContent = formatBytes(state.list.primary[0].size_bytes);
    }
  };

  const renderList = (payload) => {
    state.list = payload || { primary: [], secondary: [] };
    const fill = (body, empty, items) => {
      if (!body) return;
      body.replaceChildren();
      const rows = Array.isArray(items) ? items : [];
      if (empty) empty.hidden = rows.length > 0;
      for (const item of rows) {
        const tr = document.createElement('tr');
        const name = document.createElement('td');
        name.textContent = item.name || '—';
        const date = document.createElement('td');
        date.textContent = formatDate(item.created_at);
        const size = document.createElement('td');
        size.className = 'resp-num';
        size.textContent = formatBytes(item.size_bytes);
        const content = document.createElement('td');
        const components = Array.isArray(item.components) ? item.components : [];
        content.textContent = components.map((c) => COMPONENT_LABEL[c] || c).join(', ') || '—';
        const actions = document.createElement('td');
        if (item.path) {
          const restore = document.createElement('button');
          restore.type = 'button';
          restore.className = 'btn btn--sm';
          restore.textContent = 'Restaurar';
          restore.addEventListener('click', () => { void restoreFromPath(item.path, item.name || 'respaldo'); });
          actions.appendChild(restore);
        } else {
          actions.textContent = '—';
        }
        tr.append(name, date, size, content, actions);
        body.appendChild(tr);
      }
    };
    fill(refs.primaryBody, refs.primaryEmpty, payload && payload.primary);
    fill(refs.secondaryBody, refs.secondaryEmpty, payload && payload.secondary);
    if (refs.size && payload && payload.primary && payload.primary[0]) {
      refs.size.textContent = formatBytes(payload.primary[0].size_bytes);
    }
  };

  const refreshStatus = async () => {
    try {
      const status = await api.get('/backup/status', undefined, { timeoutMs: 5000 });
      if (!state.alive) return;
      renderStatus(status);
      if (!status.running) {
        if (state.timer) { clearTimeout(state.timer); state.timer = 0; }
        if (state.lastRun && status.last_run && state.lastRun !== status.last_run) {
          state.lastRun = status.last_run;
          const list = await api.get('/backup/list', undefined, { timeoutMs: 5000 });
          if (state.alive) renderList(list);
        }
      } else {
        state.lastRun = status.last_run || state.lastRun;
        state.timer = setTimeout(() => { void refreshStatus(); }, 2500);
      }
    } catch (err) {
      if (!state.alive) return;
      renderStatus({ running: false, last_status: 'error', last_error: (err && err.message) || 'No se pudo leer el estado' });
    }
  };

  const load = async () => {
    setBusy(true);
    showError('');
    try {
      const [status, list] = await Promise.all([
        api.get('/backup/status', undefined, { timeoutMs: 5000 }),
        api.get('/backup/list', undefined, { timeoutMs: 5000 }),
      ]);
      if (!state.alive) return;
      renderList(list);
      fillForm(status && status.settings);
      renderStatus(status);
    } catch (err) {
      showError((err && err.message) || 'No se pudo cargar la configuración de respaldos.');
    } finally {
      if (state.alive) setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    showError('');
    try {
      const settings = await api.put('/backup/settings', currentSettings());
      if (!state.alive) return;
      fillForm(settings);
      toast('Configuración de respaldos guardada', 'ok');
      await refreshStatus();
    } catch (err) {
      showError((err && err.message) || 'No se pudo guardar.');
    } finally {
      if (state.alive) setBusy(false);
    }
  };

  const runNow = async () => {
    setBusy(true);
    showError('');
    try {
      await api.post('/backup/run', {}, undefined, { timeoutMs: 0 });
      toast('Respaldo iniciado. Podés seguir trabajando.', 'info');
      state.lastRun = '';
      state.timer = setTimeout(() => { void pollAfterRun(); }, 1200);
    } catch (err) {
      showError((err && err.message) || 'No se pudo iniciar el respaldo.');
    } finally {
      if (state.alive) setBusy(false);
    }
  };

  const pollAfterRun = async () => {
    if (!state.alive) return;
    try {
      const status = await api.get('/backup/status', undefined, { timeoutMs: 5000 });
      if (!state.alive) return;
      renderStatus(status);
      if (status.running) {
        state.timer = setTimeout(() => { void pollAfterRun(); }, 2500);
        return;
      }
      const list = await api.get('/backup/list', undefined, { timeoutMs: 5000 });
      if (!state.alive) return;
      renderList(list);
      toast(
        status.last_status === 'ok' ? 'Respaldo terminado correctamente.' : 'El respaldo terminó con error.',
        status.last_status === 'ok' ? 'ok' : 'err',
      );
    } catch (err) {
      if (!state.alive) return;
      showError((err && err.message) || 'No se pudo consultar el respaldo.');
    }
  };

  const testPath = async (which) => {
    const input = which === 'primary' ? refs.primary : refs.secondary;
    const hint = which === 'primary' ? refs.primaryHint : refs.secondaryHint;
    const path = (input && input.value ? input.value : '').trim();
    if (!path) {
      if (hint) hint.textContent = 'Escribí una ruta primero.';
      return;
    }
    if (hint) hint.textContent = 'Probando…';
    try {
      const result = await api.post('/backup/test-path', { path });
      if (hint) {
        hint.textContent = result && result.ok
          ? `OK · ${formatBytes(result.free_bytes)} libres`
          : `Error: ${(result && result.error) || 'ruta inválida'}`;
      }
    } catch (err) {
      if (hint) hint.textContent = `Error: ${(err && err.message) || 'ruta inválida'}`;
    }
  };

  on(refs.enabled, 'change', syncFrequency);
  on(refs.frequency, 'change', syncFrequency);
  on(refs.save, 'click', () => { void save(); });
  on(refs.run, 'click', () => { void runNow(); });
  on(refs.refresh, 'click', () => { void load(); });
  on(q('#resp-test-primary'), 'click', () => { void testPath('primary'); });
  on(q('#resp-test-secondary'), 'click', () => { void testPath('secondary'); });
  on(refs.restorePathBtn, 'click', () => {
    void restoreFromPath(refs.restorePath ? refs.restorePath.value : '', 'el respaldo indicado');
  });
  on(refs.restoreFileBtn, 'click', () => { if (refs.restoreFile) refs.restoreFile.click(); });
  on(refs.restoreFile, 'change', () => {
    const file = refs.restoreFile && refs.restoreFile.files ? refs.restoreFile.files[0] : null;
    if (refs.restoreFile) refs.restoreFile.value = '';
    if (file) void restoreFromFile(file);
  });

  await load();
  if (state.status && state.status.running) await refreshStatus();

  return function cleanup() {
    state.alive = false;
    if (state.timer) clearTimeout(state.timer);
    for (const fn of cleanupFns.splice(0)) {
      try { fn(); } catch { /* noop */ }
    }
  };
}
