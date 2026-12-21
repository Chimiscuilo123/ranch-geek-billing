/* Ranch Geek Menú de juegos - configurador */
const appApi = window.api;
const state = { shop: null, games: [], quickApps: [], tab: 'themes', libTab: 'titles', dirty: false, changeSeq: 0, saving: false, saveChain: Promise.resolve() };

const $ = (sel) => document.querySelector(sel);

function h(tag, props, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') node.className = v;
      else if (k === 'style') node.style.cssText = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (k === 'html') node.innerHTML = v;
      else if (v !== undefined && v !== null) node.setAttribute(k, v);
    }
  }
  for (const c of children.flat()) {
    if (c == null) continue;
    node.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return node;
}

function m(rel) { return rel ? '/' + String(rel).replace(/^\/+/, '') : ''; }

function toast(message, isError) {
  const t = $('#toast');
  t.textContent = message;
  t.classList.toggle('error', !!isError);
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 3200);
}

function appDialog(opts) {
  return new Promise((resolve) => {
    const o = opts || {};
    const backdrop = h('div', { class: 'app-dialog-backdrop' });
    const box = h('div', { class: 'app-dialog', role: 'dialog', 'aria-modal': 'true' });
    const title = h('h3', null, o.title || 'Confirmar');
    const message = h('div', { class: 'app-dialog-message' }, o.message || '');
    const input = o.withInput ? h('input', { type: 'text', value: o.value || '', placeholder: o.placeholder || '' }) : null;
    const cancel = h('button', { class: 'btn ghost', type: 'button' }, o.cancelText || 'Cancelar');
    const accept = h('button', { class: 'btn primary', type: 'button' }, o.acceptText || 'Aceptar');
    const actions = h('div', { class: 'app-dialog-actions' }, cancel, accept);
    box.appendChild(title);
    box.appendChild(message);
    if (input) box.appendChild(input);
    box.appendChild(actions);
    backdrop.appendChild(box);
    document.body.appendChild(backdrop);
    requestAnimationFrame(() => backdrop.classList.add('show'));
    let closed = false;
    const close = (value) => {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey);
      backdrop.classList.remove('show');
      setTimeout(() => { try { backdrop.remove(); } catch (e) { } }, 140);
      resolve(value);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(input ? null : false); }
      else if (e.key === 'Enter') { e.preventDefault(); close(input ? input.value : true); }
    };
    cancel.onclick = () => close(input ? null : false);
    accept.onclick = () => close(input ? input.value : true);
    backdrop.onclick = (e) => { if (e.target === backdrop) close(input ? null : false); };
    document.addEventListener('keydown', onKey);
    setTimeout(() => {
      try { (input || accept).focus(); if (input) input.select(); } catch (e) { }
    }, 30);
  });
}

function appConfirm(message, opts) { return appDialog(Object.assign({ message: message }, opts || {})); }
function appPrompt(message, defaultValue) {
  return appDialog({ message: message, withInput: true, value: defaultValue || '', title: 'Escribir valor' });
}

let autosaveTimer = null;

function markDirty() {
  state.dirty = true;
  state.changeSeq++;
  $('#dirtyDot').classList.add('dirty');
  $('#dirtyText').textContent = 'Cambios sin guardar';
  // Autoguardado: evita perder categorias, juegos o banners si se cierra sin guardar.
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => { if (state.dirty) saveData(false); }, 1500);
}

function markClean() {
  state.dirty = false;
  if (window.APP_I18N) APP_I18N.apply(document.body);
  $('#dirtyDot').classList.remove('dirty');
  $('#dirtyText').textContent = 'Sin cambios';
}

function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', null, label), input, hint ? h('small', null, hint) : null);
}

function textInput(value, onInput, opts = {}) {
  const i = h('input', { type: opts.type || 'text', value: value == null ? '' : value, placeholder: opts.placeholder || '' });
  if (opts.step) i.step = opts.step;
  if (opts.min != null) i.min = opts.min;
  i.addEventListener('input', () => { onInput(i.value); markDirty(); });
  return i;
}

function colorInput(value, onChange) {
  const initial = /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value) : '#22d3ee';
  const color = h('input', { type: 'color', value: initial });
  const text = h('input', { type: 'text', value: value || initial, placeholder: '#22d3ee' });
  color.addEventListener('input', () => { text.value = color.value; onChange(color.value); markDirty(); if (window.updateThemePreview) window.updateThemePreview(); });
  color.addEventListener('change', () => { text.value = color.value; onChange(color.value); markDirty(); if (window.updateThemePreview) window.updateThemePreview(); });
  text.addEventListener('input', () => {
    const v = text.value.trim();
    if (/^#[0-9a-f]{6}$/i.test(v)) { color.value = v; onChange(v); markDirty(); if (window.updateThemePreview) window.updateThemePreview(); }
  });
  return h('div', { class: 'color-field' }, color, text);
}

function checkInput(label, checked, onChange) {
  const input = h('input', { type: 'checkbox' });
  input.checked = !!checked;
  input.addEventListener('change', () => { onChange(input.checked); markDirty(); });
  return h('label', { class: 'check' }, input, label);
}

function selectInput(value, options, onChange) {
  const sel = h('select');
  options.forEach(([val, label]) => {
    const opt = h('option', { value: val }, label);
    if (val === value) opt.selected = true;
    sel.appendChild(opt);
  });
  sel.addEventListener('change', () => { onChange(sel.value); markDirty(); });
  return sel;
}

function linesOf(arr) { return (arr || []).join('\n'); }
function splitLines(text) { return String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean); }

/* ---------- media ---------- */
async function pickLogo() {
  const rel = await appApi.pickImage('branding', false);
  if (!rel) return;
  state.shop.logoUrl = rel;
  markDirty();
  render();
}

async function addWallpapers() {
  const rels = await appApi.pickImage('wallpapers', true);
  if (!rels || !rels.length) return;
  state.shop.landingWallpapers = [...(state.shop.landingWallpapers || []), ...rels];
  markDirty();
  render();
}

async function addLibraryWallpapers() {
  const rels = await appApi.pickImage('wallpapers', true);
  if (!rels || !rels.length) return;
  state.shop.libraryWallpapers = [...(state.shop.libraryWallpapers || []), ...rels];
  markDirty();
  render();
}

async function pickLibraryBackground() {
  const rels = await appApi.pickImage('wallpapers', true);
  if (!rels || !rels.length) return;
  state.shop.libraryWallpapers = rels;
  markDirty();
  render();
}

async function pickBackgroundVideo(which) {
  const rel = await appApi.pickVideo();
  if (!rel) return;
  state.shop[which] = rel;
  markDirty();
  render();
}

async function pickGameImage(game, kind) {
  const rel = await appApi.pickImage(kind, false);
  if (!rel) return;
  if (kind === 'posters') game.posterUrl = rel; else game.iconUrl = rel;
  markDirty();
  render();
}

/* ---------- guardado ---------- */
function saveData(reload) {
  const run = async () => {
    const seq = state.changeSeq;
    state.saving = true;
    try {
      $('#dirtyText').textContent = 'Guardando...';
      // No reemplazamos los objetos locales por la respuesta: evita perder
      // cambios que el usuario hizo mientras la escritura estaba en curso.
      await appApi.saveShop(state.shop);
      await appApi.saveGames(state.games);
      await appApi.saveQuickApps(state.quickApps);
      if (seq === state.changeSeq) {
        markClean();
      } else {
        state.dirty = true;
        $('#dirtyText').textContent = 'Cambios sin guardar';
        $('#dirtyDot').classList.add('dirty');
        if (autosaveTimer) clearTimeout(autosaveTimer);
        autosaveTimer = setTimeout(() => { if (state.dirty) saveData(false); }, 900);
      }
      if (reload) appApi.reloadClient().catch(() => {});
      return true;
    } catch (e) {
      state.dirty = true;
      $('#dirtyText').textContent = 'Error al guardar';
      $('#dirtyDot').classList.add('dirty');
      toast('Error al guardar: ' + (e && e.message ? e.message : e), true);
      return false;
    } finally {
      state.saving = false;
    }
  };
  state.saveChain = state.saveChain.then(run, run);
  return state.saveChain;
}

async function saveAll() {
  const btn = $('#btnSave');
  if (btn) btn.disabled = true;
  try {
    const ok = await saveData(false);
    if (ok) toast('Cambios guardados.');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function importOldConfiguration() {
  const folder = await appApi.pickFolder();
  if (!folder) return;
  try {
    const detect = await appApi.importDetect(folder);
    if (!detect || !detect.ok) {
      toast('No se pudo leer esa carpeta: ' + ((detect && detect.error) || 'no parece una carpeta data antigua.'), true);
      return;
    }
    const msg = 'Se encontró configuración de "' + (detect.shopName || 'menú anterior') + '".\n' +
      'Juegos: ' + (detect.games || 0) + '\nAccesos rápidos: ' + (detect.quickApps || 0) + '\n\n' +
      'Se agregarán los juegos y accesos que no existan y se copiarán sus medios. ¿Continuar?';
    if (!(await appConfirm(msg))) return;
    const result = await appApi.importRun(folder);
    if (!result || !result.ok) throw new Error((result && result.error) || 'No se pudo importar.');
    const cfg = await appApi.getConfig();
    state.shop = cfg.shop;
    state.games = cfg.games || [];
    state.quickApps = cfg.quickApps || [];
    markClean();
    render();
    toast('Importado: ' + (result.gamesAdded || 0) + ' juegos y ' + (result.appsAdded || 0) + ' accesos. Respaldo: ' + (result.backup || ''));
  } catch (e) {
    toast('Error al importar: ' + (e && e.message ? e.message : e), true);
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(reader.error || new Error('No se pudo leer el archivo.'));
    reader.readAsDataURL(file);
  });
}

let updateInProgress = false;

function updateTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('La actualización tardó demasiado. Intenta con un .rar más pequeño o vuelve a seleccionarlo.')), ms))
  ]);
}

function setUpdaterStatus(text, isError) {
  const status = document.getElementById('updateStatus');
  if (!status) return;
  status.textContent = text;
  status.style.color = isError ? 'var(--danger)' : 'var(--accent)';
}

async function runUpdater(request, alreadyBusy) {
  if (updateInProgress && !alreadyBusy) return;
  updateInProgress = true;
  setUpdaterStatus('Leyendo y preparando actualización...');
  toast('Preparando actualización...');
  try {
    const r = await updateTimeout(request(), 120000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'No se pudo preparar la actualización.');
    setUpdaterStatus('La aplicación se reiniciará para actualizar...');
    toast('La aplicación se reiniciará para actualizar.');
    setTimeout(() => appApi.close(), 2500);
  } catch (e) {
    setUpdaterStatus('Error: ' + (e && e.message ? e.message : e), true);
    toast('Error de actualización: ' + (e && e.message ? e.message : e), true);
    updateInProgress = false;
  }
}

async function applyUpdateFile(file) {
  if (!file) return;
  if (!/\.rar$/i.test(file.name || '')) { toast('Selecciona un archivo .rar de actualización.', true); return; }
  if (updateInProgress) return;
  if (file.size > 300 * 1024 * 1024) {
    setUpdaterStatus('El archivo supera el límite de 300 MB.', true);
    toast('El archivo de actualización es demasiado grande.', true);
    return;
  }
  updateInProgress = true;
  let token = '';
  try {
    const started = await appApi.beginUpdateUpload(file.name);
    if (!started || !started.ok || !started.token) throw new Error((started && started.error) || 'No se pudo iniciar la carga.');
    token = started.token;
    const chunkSize = 2 * 1024 * 1024;
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      const chunk = file.slice(offset, Math.min(offset + chunkSize, file.size));
      const b64 = await fileToBase64(chunk);
      const part = await updateTimeout(appApi.appendUpdateChunk(token, b64), 30000);
      if (!part || !part.ok) throw new Error((part && part.error) || 'No se pudo subir un bloque de la actualización.');
      const pct = Math.min(99, Math.round(((offset + chunk.size) / file.size) * 100));
      setUpdaterStatus('Subiendo actualización... ' + pct + '%');
    }
    updateInProgress = false;
    await runUpdater(() => appApi.finishUpdateUpload(token), true);
  } catch (e) {
    setUpdaterStatus('Error: ' + (e && e.message ? e.message : e), true);
    toast('Error de actualización: ' + (e && e.message ? e.message : e), true);
    updateInProgress = false;
  }
}

async function applyUpdatePath(path) {
  if (!path) return;
  await runUpdater(() => appApi.applyUpdatePath(path));
}

/* ---------- navegacion ---------- */
const THEME_PRESETS = [
  { id: 'classic', name: 'Clásico', accent: '#22d3ee', accent2: '#f5b301', background: '#05070d' },
  { id: 'anox', name: 'Escaparate', accent: '#2ccea6', accent2: '#ff5d5d', background: '#0a0a10' },
  { id: 'cyberpunk', name: 'Cyberpunk', accent: '#ff4655', accent2: '#00f0ff', background: '#0a0014' },
  { id: 'midnight', name: 'Midnight', accent: '#6c8cff', accent2: '#ffd166', background: '#050814' },
  { id: 'volcanic', name: 'Volcanic', accent: '#ff6b35', accent2: '#ffd23f', background: '#120707' },
  { id: 'aurora', name: 'Aurora', accent: '#f97316', accent2: '#facc15', background: '#120603' },
  { id: 'royal', name: 'Royal', accent: '#a78bfa', accent2: '#f0abfc', background: '#09071a' },
  { id: 'arctic', name: 'Arctic', accent: '#7dd3fc', accent2: '#e0f2fe', background: '#06121c' },
  { id: 'sakura', name: 'Sakura', accent: '#f472b6', accent2: '#fda4af', background: '#160912' },
  { id: 'toxic', name: 'Toxic', accent: '#a3e635', accent2: '#22d3ee', background: '#08120a' }
];

const TABS = [
  { id: 'themes', title: 'Temas', icon: '🎨' },
  { id: 'display', title: 'Pantalla y diseño', icon: '▦' },
  { id: 'rates', title: 'Tarifas y reglas', icon: '$' },
  { id: 'announcements', title: 'Anuncios', icon: '📣' },
  { id: 'quickapps', title: 'Accesos rápidos', icon: '⚡' },
  { id: 'players', title: 'Jugadores', icon: '👤' },
  { id: 'saveload', title: 'Guardado y carga', icon: '💾' },
  { id: 'system', title: 'Sistema', icon: '⚙' }
];

function renderNav() {
  const nav = $('#nav');
  nav.innerHTML = '';
  TABS.forEach((t) => {
    const b = h('button', { class: 'nav-item' + (state.tab === t.id ? ' active' : '') },
      h('span', { class: 'ic' }, t.icon), t.title);
    b.onclick = () => { state.tab = t.id; render(); };
    nav.appendChild(b);
  });
  const current = TABS.find((t) => t.id === state.tab);
  $('#pageTitle').textContent = current ? current.title : '';
}

const RENDERERS = {
  branding: renderBranding,
  display: renderDisplay,
  themes: renderThemes,
  rates: renderRates,
  announcements: renderAnnouncements,
  library: renderLibrary,
  quickapps: renderQuickApps,
  players: renderPlayers,
  saveload: renderSaveLoad,
  system: renderSystem
};

function render() {
  ensureDropListener();
  renderNav();
  const content = $('#content');
  content.innerHTML = '';
  if (!state.shop || typeof state.shop !== 'object') {
    // Sin datos: se avisa en vez de dejar la pestaña en blanco por una excepción.
    content.appendChild(h('div', { class: 'section' },
      h('div', { class: 'card' },
        h('h2', null, 'Cargando configuración…'),
        h('div', { class: 'hint' }, 'No se pudo leer el menú del servidor. Probá con «Recargar».')
      )
    ));
    return;
  }
  if (!state.shop.layout || typeof state.shop.layout !== 'object') state.shop.layout = {};
  try {
    RENDERERS[state.tab]();
  } catch (err) {
    content.appendChild(h('div', { class: 'section' },
      h('div', { class: 'card' },
        h('h2', null, 'No se pudo dibujar esta sección'),
        h('div', { class: 'hint' }, String((err && err.message) || err))
      )
    ));
    throw err;
  }
  if (window.APP_I18N) APP_I18N.apply(document.body);
}

/* ---------- branding ---------- */
function renderBranding() {
  const s = state.shop;
  const L = s.layout || (s.layout = {});
  const logoThumb = h('div', { class: 'media-thumb' },
    s.logoUrl ? h('img', { src: m(s.logoUrl), alt: '' }) : 'Sin logo');
  const wallList = h('div', { class: 'media-list' });
  (s.landingWallpapers || []).forEach((wp, idx) => {
    const item = h('div', { class: 'media-item' }, h('img', { src: m(wp), alt: '', loading: 'lazy' }),
      h('button', {
        onclick: () => {
          s.landingWallpapers.splice(idx, 1);
          markDirty(); render();
        }
      }, '×'));
    wallList.appendChild(item);
  });

  const content = $('#content');
  content.appendChild(h('div', { class: 'section' },
    h('div', { class: 'card' },
      h('h2', null, 'Identidad del local'),
      h('div', { class: 'grid2' },
        field('Nombre del local', textInput(s.shopName, (v) => (s.shopName = v))),
        field('Sucursal', textInput(s.branchName, (v) => (s.branchName = v)))
      ),
      field('Lema / tagline', textInput(s.tagline, (v) => (s.tagline = v))),
      h('div', { class: 'field' }, h('span', null, 'Logo del local'),
        h('div', { class: 'media-row' }, logoThumb,
          h('button', { class: 'btn', onclick: pickLogo }, 'Elegir imagen'),
          h('button', { class: 'btn ghost', onclick: async () => {
            const rel = await appApi.pickImage('branding', false);
            if (rel) { s.logoUrl = rel; markDirty(); render(); }
          } }, 'Subir otra'),
          s.logoUrl ? h('button', { class: 'btn danger', onclick: () => { s.logoUrl = ''; markDirty(); render(); } }, 'Quitar') : null
        ),
        h('small', null, 'PNG/JPG/SVG. Se guarda dentro de la carpeta de marca (data/media/branding).')
      )
    ),
  ));
}

/* ---------- display ---------- */
function renderDisplay() {
  const s = state.shop;
  const L = s.layout;
  const isAnox = L.menuTemplate === 'anox';
  const hero = L.hero || (L.hero = { visible: true, bannerHeight: 0, bannerImage: '' });
  const banner = L.banner || (L.banner = {});
  const titles = L.sectionTitles || (L.sectionTitles = { trending: 'JUEGOS DESTACADOS', trendingSub: 'LOS MÁS JUGADOS', favorites: 'FAVORITOS', favoritesSub: 'TU SELECCIÓN' });
  const sp = s.splash || (s.splash = { enabled: false, delaySec: 3, imageUrl: '', blur: true, darkOverlay: true });
  const content = $('#content');
  content.appendChild(h('div', { class: 'section' },
    h('div', { class: 'card', id: 'qaAppearanceCard' },
      h('h2', null, 'Apariencia de accesos rápidos'),
      (() => {
        const qs = L.quickAppsStyle || (L.quickAppsStyle = {
          frame: 'auto', bgOpacity: 78, radius: 999, iconSize: 0, gap: 0,
          hoverLift: 2, hoverScale: 104, blur: 10
        });
        const num = (v, def) => (v == null || v === '' ? def : Number(v));
        return h('div', null,
          h('div', { class: 'hint', style: 'margin-bottom:10px' }, 'Personaliza el marco, tamaño y efecto de los iconos. Estilo tipo dock.'),
          h('div', { class: 'grid2' },
            field('Estilo del marco', selectInput(qs.frame || 'auto', [
              ['auto', 'Automático (píldora solo horizontal)'],
              ['none', 'Sin marco'],
              ['pill', 'Píldora'],
              ['panel', 'Panel'],
              ['glass', 'Cristal (blur)']
            ], (v) => { qs.frame = v; markDirty(); render(); })),
            field('Opacidad del fondo (%)', textInput(qs.bgOpacity == null ? 78 : qs.bgOpacity, (v) => (qs.bgOpacity = Math.max(0, Math.min(100, Number(v) || 0))), { type: 'number', min: 0, max: 100 })),
            field('Radio del marco (px)', textInput(qs.radius == null ? 999 : qs.radius, (v) => (qs.radius = Math.max(0, Number(v) || 0)), { type: 'number', min: 0 })),
            field('Desenfoque del fondo (px)', textInput(qs.blur == null ? 10 : qs.blur, (v) => (qs.blur = Math.max(0, Number(v) || 0)), { type: 'number', min: 0, max: 40 })),
            field('Escala de iconos (1-100, 50 = normal)', textInput(qs.iconScale == null ? 50 : qs.iconScale, (v) => (qs.iconScale = Math.max(1, Math.min(100, Number(v) || 50))), { type: 'number', min: 1, max: 100 })),
            field('Separación entre iconos (px, 0 = automático)', textInput(qs.gap || 0, (v) => (qs.gap = Math.max(0, Number(v) || 0)), { type: 'number', min: 0, max: 40 })),
            field('Elevación al pasar (px)', textInput(qs.hoverLift == null ? 2 : qs.hoverLift, (v) => (qs.hoverLift = Math.max(0, Number(v) || 0)), { type: 'number', min: 0, max: 40 })),
            field('Escala al pasar (%)', textInput(qs.hoverScale == null ? 104 : qs.hoverScale, (v) => (qs.hoverScale = Math.max(100, Math.min(160, Number(v) || 100))), { type: 'number', min: 100, max: 160 }))
          ),
          h('div', { class: 'hint' }, 'Escala 50 = tamaño actual. Más de 50 agranda; menos de 50 reduce.'),
          h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:12px' },
            h('button', { class: 'btn sm', onclick: () => {
              qs.frame = 'glass'; qs.bgOpacity = 62; qs.radius = 22; qs.iconScale = 56; qs.gap = 12; qs.hoverLift = 14; qs.hoverScale = 118; qs.blur = 14;
              markDirty(); render();
            } }, 'Estilo RocketDock'),
            h('button', { class: 'btn sm ghost', onclick: () => {
              qs.frame = 'auto'; qs.bgOpacity = 78; qs.radius = 999; qs.iconScale = 50; qs.gap = 0; qs.hoverLift = 2; qs.hoverScale = 104; qs.blur = 10;
              markDirty(); render();
            } }, 'Restablecer apariencia')
          )
        );
      })()
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Banner principal'),
      !isAnox ? h('div', null,
        checkInput('Mostrar banner (logo + nombre)', hero.visible !== false, (v) => { hero.visible = v; markDirty(); render(); }),
        checkInput('Mostrar nombre y lema en el banner', hero.showName !== false, (v) => { hero.showName = v; markDirty(); render(); }),
        field('Alto del banner (px, 0 = automático)', textInput(hero.bannerHeight || 0, (v) => (hero.bannerHeight = Number(v) || 0), { type: 'number', min: 0, max: 900 })),
        h('div', { style: 'display:flex;gap:10px;align-items:center;margin-top:10px;flex-wrap:wrap' },
          hero.bannerImage ? h('img', { src: m(hero.bannerImage), alt: '', style: 'height:56px;border-radius:8px;border:1px solid rgba(255,255,255,.12)' }) : null,
          h('button', { class: 'btn', onclick: async () => {
            const rel = await appApi.pickImage('wallpapers', false);
            if (rel) { hero.bannerImage = rel; markDirty(); render(); }
          } }, 'Elegir imagen de fondo'),
          hero.bannerImage ? h('button', { class: 'btn ghost', onclick: () => { hero.bannerImage = ''; markDirty(); render(); } }, 'Quitar imagen') : null
        ),
        h('div', { class: 'hint' }, 'El logo y el nombre se configuran en "Identidad y marca". Aquí solo el fondo y el alto del banner.')
      ) : h('div', null,
        h('div', { class: 'hint' }, 'La apariencia del banner de Escaparate se configura en Temas → Distribución de la plantilla Escaparate.'),
        h('div', { class: 'grid2', style: 'margin-top:10px' },
          field('Alto del banner (px)', textInput(L.anoxBannerHeight == null ? 240 : L.anoxBannerHeight, (v) => (L.anoxBannerHeight = Math.max(120, Math.min(480, Number(v) || 240))), { type: 'number', min: 120, max: 480 })),
          field('Ancho del panel lateral (px)', textInput(L.anoxRailWidth == null ? 300 : L.anoxRailWidth, (v) => (L.anoxRailWidth = Math.max(220, Math.min(450, Number(v) || 300))), { type: 'number', min: 220, max: 450 }))
        )
      ),
      h('h3', { style: 'margin:18px 0 10px' }, 'Interacción del banner'),
      checkInput('Activar un clic en el banner', banner.singleEnabled !== false, (v) => { banner.singleEnabled = v; markDirty(); render(); }),
      banner.singleEnabled !== false ? field('Acción al hacer clic en el banner', selectInput(banner.clickAction || 'info', [
        ['info', 'Abrir información del juego'],
        ['launch', 'Abrir el juego'],
        ['none', 'No hacer nada']
      ], (v) => { banner.clickAction = v; markDirty(); })) : null,
      checkInput('Activar doble clic en el banner', banner.doubleEnabled === true, (v) => { banner.doubleEnabled = v; markDirty(); render(); }),
      banner.doubleEnabled === true ? field('Acción con doble clic en el banner', selectInput(banner.dblClickAction || 'none', [
        ['none', 'No hacer nada'],
        ['info', 'Abrir información del juego'],
        ['launch', 'Abrir el juego']
      ], (v) => { banner.dblClickAction = v; markDirty(); })) : null,
      h('h3', { style: 'margin:18px 0 10px' }, 'Rotación automática'),
      checkInput('Rotar automáticamente los banners', banner.autoRotate !== false, (v) => { banner.autoRotate = v; markDirty(); render(); }),
      banner.autoRotate !== false ? field('Intervalo de rotación (segundos)', textInput(banner.rotateSeconds == null ? 12 : banner.rotateSeconds, (v) => (banner.rotateSeconds = Math.max(3, Math.min(120, Number(v) || 12))), { type: 'number', min: 3, max: 120 })) : null,
      h('div', { class: 'hint' }, 'La rotación aplica a los dos banners de la plantilla Escaparate.'),
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Tarjetas de juegos'),
      h('div', { class: 'hint', style: 'margin-bottom:10px' }, 'Se aplica a todas las plantillas y temas.'),
      h('div', { class: 'grid2' },
        field('Tamaño de las tarjetas',
          selectInput(L.cardScale || 'md', [['sm', 'Pequeñas'], ['md', 'Medianas'], ['lg', 'Grandes']], (v) => { L.cardScale = v; markDirty(); render(); })),
        field('Forma de las tarjetas',
          selectInput(L.cardShape || 'normal', [['normal', 'Normal'], ['rect', 'Más rectangulares']], (v) => { L.cardShape = v; markDirty(); render(); }))
      ),
      field('Ajuste de las portadas',
        selectInput(L.cardImageFit || 'cover', [
          ['cover', 'Rellenar (puede recortar)'],
          ['contain', 'Completa (sin recortar)'],
          ['stretch', 'Extender (llenar el marco)']
        ], (v) => { L.cardImageFit = v; markDirty(); render(); })),
      h('div', { class: 'grid2' },
        h('div', { style: 'align-self:end;padding-bottom:6px' },
          checkInput('Mostrar nombre debajo de las tarjetas', L.cardShowTitle !== false, (v) => { L.cardShowTitle = v; markDirty(); render(); })
        ),
        field('Radio de las esquinas (px, 0 = rectas)',
          textInput(L.cardRadius == null ? 12 : L.cardRadius, (v) => { L.cardRadius = Math.max(0, Math.min(40, Number(v) || 0)); markDirty(); }, { type: 'number', min: 0, max: 40 }))
      ),
      h('h3', { style: 'margin:18px 0 10px' }, 'Interacción de tarjetas'),
      field('Acción al hacer clic en una tarjeta de juego', selectInput(banner.cardAction || 'info', [
        ['info', 'Abrir información del juego'],
        ['launch', 'Abrir el juego'],
        ['none', 'No hacer nada']
      ], (v) => { banner.cardAction = v; markDirty(); })),
      field('Efecto al pasar el mouse', selectInput(banner.hoverEffect || 'lift', [
        ['none', 'Ninguno'],
        ['lift', 'Elevar'],
        ['zoom', 'Zoom'],
        ['glow', 'Brillo']
      ], (v) => { banner.hoverEffect = v; markDirty(); render(); })),
      h('div', { class: 'grid2' },
        field('Intensidad del efecto (0-100)', textInput(banner.hoverIntensity == null ? 50 : banner.hoverIntensity, (v) => (banner.hoverIntensity = Math.max(0, Math.min(100, Number(v) || 0))), { type: 'number', min: 0, max: 100 })),
        field('Velocidad del efecto (ms)', textInput(banner.hoverSpeed == null ? 220 : banner.hoverSpeed, (v) => (banner.hoverSpeed = Math.max(60, Math.min(1200, Number(v) || 220))), { type: 'number', min: 60, max: 1200, step: 20 }))
      )
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Títulos y contenido del inicio'),
      h('h3', { style: 'margin:0 0 10px' }, 'Títulos de las secciones'),
      h('div', { class: 'grid2' },
        field('Título de "destacados"', textInput(titles.trending || '', (v) => (titles.trending = v))),
        field('Subtítulo de "destacados"', textInput(titles.trendingSub || '', (v) => (titles.trendingSub = v))),
        field('Título de "favoritos"', textInput(titles.favorites || '', (v) => (titles.favorites = v))),
        field('Subtítulo de "favoritos"', textInput(titles.favoritesSub || '', (v) => (titles.favoritesSub = v)))
      ),
      h('h3', { style: 'margin:16px 0 10px' }, 'Contenido del inicio'),
      h('div', { class: 'grid3' },
        field('Máximo de juegos destacados', textInput(L.maxTrending || 5, (v) => (L.maxTrending = Number(v) || 5), { type: 'number', min: 1, max: 30 })),
        field('Máximo de favoritos', textInput(L.maxFavorites || 5, (v) => (L.maxFavorites = Number(v) || 5), { type: 'number', min: 1, max: 30 })),
        h('div', { style: 'align-self:end;padding-bottom:6px' }, checkInput('Mostrar juego del día', L.showGameOfDay !== false, (v) => (L.showGameOfDay = v)))
      ),
      h('div', { class: 'hint' }, 'Puedes cambiar los títulos de las secciones sin tocar el código.')
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Acomodar elementos en la pantalla'),
      field('Modo de diseño',
        selectInput(L.layoutMode || (L.freeLayout ? 'free' : 'auto'), [
          ['auto', 'Automático (rejilla del menú)'],
          ['anchors', 'Por posición (lado + lugar)'],
          ['free', 'Libre (arrastrar bloques)']
        ], (v) => {
          L.layoutMode = v;
          L.freeLayout = v === 'free';
          markDirty();
          render();
        })),
      (L.layoutMode || (L.freeLayout ? 'free' : 'auto')) === 'anchors'
        ? h('div', null,
            h('div', { class: 'hint', style: 'margin:10px 0' },
              'Primero elige el lado (izquierda, derecha, arriba o abajo) y después la posición dentro de ese lado: si es lateral las opciones son arriba/centro/abajo, y si es arriba/abajo las opciones son izquierda/centro/derecha.'),
            buildAnchorEditor(L))
        : ((L.layoutMode || 'auto') === 'free'
          ? h('div', null,
              h('div', { class: 'hint', style: 'margin:10px 0' },
                'Arrastra los bloques del recuadro para colocar cada elemento donde quieras (se guarda en % de la pantalla).'),
              buildLayoutEditor(L),
              h('div', { style: 'margin-top:10px' },
                h('button', { class: 'btn ghost', onclick: () => {
                  L.positions = {
                    brand: { x: 9, y: 5 }, clock: { x: 91, y: 5 }, rates: { x: 91, y: 45 },
                    quickapps: { x: 4, y: 50 }, rules: { x: 12, y: 91 }, ticker: { x: 55, y: 91 },
                    player: { x: 92, y: 93 }
                  };
                  markDirty(); render();
                } }, 'Restablecer posiciones')
              ))
          : h('div', { class: 'hint', style: 'margin:10px 0' },
              'Distribución automática por rejilla (la que viene por defecto). Cambia a "Por posición" si quieres mover cada bloque.')),
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Ventana'),
      field('Tamaño de la ventana',
        selectInput(L.windowMode || 'workarea', [
          ['workarea', 'Respetar la barra de tareas (recomendado)'],
          ['fullscreen', 'Pantalla completa (cubre la barra de tareas)']
        ], (v) => (L.windowMode = v)),
        'Con "Respetar la barra de tareas" el menú ocupa solo el area de trabajo de Windows: nunca se pone encima de la barra de tareas.'),
      h('div', { class: 'hint' }, 'Se aplica al guardar; el menú lo toma la próxima vez que se abra.')
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Botón flotante'),
      (() => {
        const fb = L.floatingButton || (L.floatingButton = {});
        const iconPreview = h('div', { class: 'media-thumb', style: 'width:52px;height:52px' },
          fb.buttonIcon ? h('img', { src: m(fb.buttonIcon) }) : 'Sin icono');
        const imagePreview = h('div', { class: 'media-thumb', style: 'width:110px;height:62px' },
          fb.actionImage ? h('img', { src: m(fb.actionImage), style: 'width:100%;height:100%;object-fit:cover' }) : 'Sin imagen');
        return h('div', null,
          checkInput('Mostrar botón flotante en el menú', fb.enabled === true, (v) => { fb.enabled = v; markDirty(); render(); }),
          fb.enabled === true ? h('div', null,
            h('div', { class: 'grid2', style: 'margin-top:10px' },
              field('Forma', selectInput(fb.shape || 'circle', [['circle', 'Círculo'], ['pill', 'Pastilla']], (v) => { fb.shape = v; markDirty(); render(); })),
              field('Posición', selectInput(fb.position || 'bottom-right', [
                ['bottom-right', 'Abajo derecha'], ['bottom-left', 'Abajo izquierda'],
                ['top-right', 'Arriba derecha'], ['top-left', 'Arriba izquierda'],
                ['free', 'Libre (arrastrar en el menú)']
              ], (v) => { fb.position = v; markDirty(); render(); }))
            ),
            h('div', { class: 'grid2' },
              field('Tamaño (px)', textInput(fb.size == null ? 62 : fb.size, (v) => (fb.size = Math.max(40, Math.min(120, Number(v) || 62))), { type: 'number', min: 40, max: 120 })),
              field('Color', colorInput(fb.color || '#22d3ee', (v) => (fb.color = v)))
            ),
            h('div', { class: 'grid2' },
              field('Efecto', selectInput(fb.effect || 'none', [
                ['none', 'Ninguno'], ['pulse', 'Pulso'], ['glow', 'Brillo'],
                ['neon', 'Neón'], ['shine', 'Destello'], ['bounce', 'Rebote']
              ], (v) => { fb.effect = v; markDirty(); render(); })),
              field('Velocidad del efecto (segundos)', textInput(fb.effectSpeed == null ? 3 : fb.effectSpeed, (v) => (fb.effectSpeed = Math.max(1, Math.min(20, Number(v) || 3))), { type: 'number', min: 1, max: 20, step: 0.5 }))
            ),
            (fb.position || 'bottom-right') === 'free' ? h('div', null,
              h('div', { class: 'grid2' },
                field('Posición horizontal (%)', textInput(fb.xPct == null ? 88 : fb.xPct, (v) => (fb.xPct = Math.max(4, Math.min(96, Number(v) || 88))), { type: 'number', min: 4, max: 96 })),
                field('Posición vertical (%)', textInput(fb.yPct == null ? 82 : fb.yPct, (v) => (fb.yPct = Math.max(4, Math.min(96, Number(v) || 82))), { type: 'number', min: 4, max: 96 }))
              ),
              h('div', { class: 'hint' }, 'También puedes arrastrar el botón directamente sobre el menú en cualquier posición. Al soltarlo se guarda como posición libre.')
            ) : h('div', { class: 'grid2' },
              field('Margen horizontal (px)', textInput(fb.offsetX == null ? 24 : fb.offsetX, (v) => (fb.offsetX = Math.max(0, Math.min(400, Number(v) || 0))), { type: 'number', min: 0, max: 400 })),
              field('Margen vertical (px)', textInput(fb.offsetY == null ? 24 : fb.offsetY, (v) => (fb.offsetY = Math.max(0, Math.min(400, Number(v) || 0))), { type: 'number', min: 0, max: 400 }))
            ),
            field('Texto del botón', textInput(fb.text || '', (v) => (fb.text = v), { placeholder: 'Ej. MENÚ, INFO, OFERTAS...' })),
            checkInput('Mostrar texto dentro del botón', fb.showText !== false, (v) => { fb.showText = v; markDirty(); render(); }),
            field('Texto al pasar el mouse', textInput(fb.tooltip || '', (v) => (fb.tooltip = v), { placeholder: 'Texto que aparece al pasar el mouse' })),
            h('div', { class: 'field' }, h('span', null, 'Icono del botón'),
              h('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' }, iconPreview,
                h('button', { class: 'btn sm', onclick: async () => {
                  const rel = await appApi.pickImage('icons', false);
                  if (rel) { fb.buttonIcon = rel; markDirty(); render(); }
                } }, 'Elegir icono'),
                fb.buttonIcon ? h('button', { class: 'btn sm ghost', onclick: () => { fb.buttonIcon = ''; markDirty(); render(); } }, 'Quitar') : null
              ),
              h('small', { style: 'color:var(--muted)' }, 'Si no eliges icono se usa el texto o la inicial.')
            ),
            h('div', { class: 'field' }, h('span', null, 'Imagen que abre al pulsarlo'),
              h('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' }, imagePreview,
                h('button', { class: 'btn sm', onclick: async () => {
                  const rel = await appApi.pickImage('wallpapers', false);
                  if (rel) { fb.actionImage = rel; markDirty(); render(); }
                } }, 'Elegir imagen'),
                fb.actionImage ? h('button', { class: 'btn sm ghost', onclick: () => { fb.actionImage = ''; markDirty(); render(); } }, 'Quitar') : null
              )
            ),
            h('div', { class: 'hint' }, 'El botón abre la imagen en pantalla completa. Se aplica al recargar o abrir el menú.')
          ) : h('div', { class: 'hint' }, 'Actívalo para mostrar un botón circular o tipo pastilla en el menú.')
        );
      })()
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Pantalla de inicio de juego (splash)'),
      checkInput('Activar pantalla de carga al iniciar un juego', sp.enabled, (v) => { sp.enabled = v; markDirty(); render(); }),
      h('div', { class: 'hint' }, 'Muestra una imagen/póster durante unos segundos antes de lanzar el juego.'),
      field('Segundos antes de iniciar el juego', textInput(sp.delaySec == null ? 3 : sp.delaySec, (v) => (sp.delaySec = Number(v) || 0), { type: 'number', min: 0, max: 30 })),
      h('div', { style: 'display:flex;gap:10px;align-items:center;margin-top:10px;flex-wrap:wrap' },
        sp.imageUrl ? h('img', { src: m(sp.imageUrl), alt: '', style: 'height:70px;border-radius:8px;border:1px solid rgba(255,255,255,.12)' }) : null,
        h('button', { class: 'btn', onclick: async () => {
          const rel = await appApi.pickImage('wallpapers', false);
          if (rel) { sp.imageUrl = rel; markDirty(); render(); }
        } }, 'Elegir imagen'),
        sp.imageUrl ? h('button', { class: 'btn ghost', onclick: () => { sp.imageUrl = ''; markDirty(); render(); } }, 'Quitar imagen') : null
      ),
      h('div', { class: 'hint' }, 'Recomendado: horizontal 16:9 (1920x1080) o vertical 3:4 / 9:16. Si no eliges imagen se usa el póster del juego.'),
      checkInput('Desenfocar el fondo del splash', sp.blur !== false, (v) => (sp.blur = v)),
      checkInput('Capa oscura sobre el fondo del splash', sp.darkOverlay !== false, (v) => (sp.darkOverlay = v))
    ),
  ));
}

/* ---------- tarifas y reglas ---------- */
function buildAnchorEditor(L) {
  L.anchors = L.anchors || {};
  const am = L.anchorMargins || (L.anchorMargins = { side: 1.2, vertical: 1.5 });
  const settings = h('div', { style: 'margin-bottom:10px' },
    h('div', { class: 'grid2' },
      field('Escala general del menú (1-100, 50 = actual)', textInput(L.uiScale == null ? 50 : L.uiScale, (v) => (L.uiScale = Math.max(1, Math.min(100, Number(v) || 50))), { type: 'number', min: 1, max: 100 }), '50 = tamaño actual. Valores altos pueden requerir ajustar márgenes/posiciones.')
    ),
    h('div', { class: 'hint' }, 'El tamaño y la forma de las tarjetas se configuran en Temas → Tarjetas de juegos.'),
    h('div', { class: 'hint', style: 'margin-top:6px' }, 'Cada elemento tiene X/Y de margen y S de tamaño. S: 50 = actual, 80 = 60% más grande, 100 = doble tamaño, 1 = mitad.'),
    h('div', { style: 'margin-top:6px' },
      h('button', { class: 'btn sm ghost', onclick: () => {
        const el = document.getElementById('qaAppearanceCard');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } }, 'Tamaño y estilo de iconos de accesos')
    )
  );
  const items = [
    ['brand', 'Marca (logo + nombre)'], ['clock', 'Reloj y fecha'], ['rates', 'Tarifas'],
    ['quickapps', 'Accesos rápidos'], ['rules', 'Reglas'], ['ticker', 'Anuncios'], ['login', 'Iniciar sesión'], ['player', 'Barra de jugador']
  ];
  const list = h('div', { class: 'list' });
  items.forEach(([key, label]) => {
    let a = L.anchors[key];
    if (!a || (!a.edge && (a.v || a.h))) {
      // compatibilidad con el formato anterior (v/h)
      if (a && a.h && a.h !== 'center') a = { edge: a.h, align: a.v === 'top' ? 'start' : a.v === 'bottom' ? 'end' : 'center' };
      else if (a && a.v && a.v !== 'center') a = { edge: a.v, align: a.h === 'left' ? 'start' : a.h === 'right' ? 'end' : 'center' };
      else a = { edge: 'left', align: 'center' };
    }
    if (!a || !a.edge) a = { edge: 'left', align: 'center' };
    L.anchors[key] = a;
    const isVerticalEdge = a.edge === 'left' || a.edge === 'right';
    const alignOptions = isVerticalEdge
      ? [['start', 'Arriba'], ['center', 'Centro'], ['end', 'Abajo']]
      : [['start', 'Izquierda'], ['center', 'Centro'], ['end', 'Derecha']];
    const edgeSel = selectInput(a.edge, [
      ['left', 'Izquierda'], ['right', 'Derecha'], ['top', 'Arriba'], ['bottom', 'Abajo']
    ], (val) => {
      a.edge = val;
      a.align = 'center';
      markDirty();
      render();
    });
    const alignSel = selectInput(a.align || 'center', alignOptions, (val) => { a.align = val; markDirty(); });
    const sideInput = textInput(a.side == null ? (am.side == null ? 1.2 : am.side) : a.side, (v) => (a.side = Math.max(0, Math.min(20, Number(v) || 0))), { type: 'number', min: 0, max: 20, step: '0.1' });
    sideInput.title = 'Margen lateral (%) para este elemento';
    sideInput.style.width = '48px';
    const vertInput = textInput(a.vertical == null ? (am.vertical == null ? 1.5 : am.vertical) : a.vertical, (v) => (a.vertical = Math.max(0, Math.min(20, Number(v) || 0))), { type: 'number', min: 0, max: 20, step: '0.1' });
    vertInput.title = 'Margen superior/inferior (%) para este elemento';
    vertInput.style.width = '48px';
    const scaleInput = textInput(a.scale == null ? 50 : a.scale, (v) => (a.scale = Math.max(1, Math.min(100, Number(v) || 50))), { type: 'number', min: 1, max: 100 });
    scaleInput.title = 'Tamaño de este elemento (1-100, 50 = actual)';
    scaleInput.style.width = '48px';
    edgeSel.style.width = '104px';
    alignSel.style.width = '104px';
    list.appendChild(h('div', { class: 'row anchor-row' },
      h('div', { class: 'r-main' },
        h('div', { class: 'r-title' }, label),
        h('div', { class: 'r-sub' }, isVerticalEdge ? 'Se coloca en el lado elegido y se mueve de arriba a abajo' : 'Se coloca arriba/abajo y se mueve de izquierda a derecha')
      ),
      h('div', { class: 'anchor-actions' },
        h('span', { class: 'muted', style: 'font-size:10px' }, 'X'),
        sideInput,
        h('span', { class: 'muted', style: 'font-size:10px' }, 'Y'),
        vertInput,
        h('span', { class: 'muted', style: 'font-size:10px' }, 'S'),
        scaleInput,
        edgeSel,
        alignSel
      )
    ));
  });
  return h('div', null, settings, list);
}

function buildLayoutEditor(L) {
  L.positions = L.positions || {};
  const preview = h('div', { class: 'layout-preview' });
  const items = [
    ['brand', 'MARCA'], ['clock', 'RELOJ'], ['rates', 'TARIFAS'],
    ['quickapps', 'ACCESOS'], ['rules', 'REGLAS'], ['ticker', 'ANUNCIOS'], ['player', 'JUGADOR']
  ];
  items.forEach(([key, label]) => {
    const block = h('div', { class: 'layout-block', 'data-key': key }, label);
    const p = L.positions[key] || { x: 50, y: 50 };
    block.style.left = p.x + '%';
    block.style.top = p.y + '%';
    block.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      const rect = preview.getBoundingClientRect();
      const onMove = (e) => {
        const x = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
        const y = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));
        L.positions[key] = { x: Math.round(x), y: Math.round(y) };
        L.freeLayout = true;
        block.style.left = x + '%';
        block.style.top = y + '%';
        markDirty();
      };
      const onUp = () => {
        block.removeEventListener('pointermove', onMove);
        block.removeEventListener('pointerup', onUp);
        block.classList.remove('dragging');
        render();
      };
      block.classList.add('dragging');
      try { block.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      block.addEventListener('pointermove', onMove);
      block.addEventListener('pointerup', onUp);
    });
    preview.appendChild(block);
  });
  return preview;
}

function updateThemePreview() {
  const el = document.getElementById('themePreview');
  if (!el) return;
  const t = (state.shop && state.shop.theme) || {};
  el.style.setProperty('--tp-bg', t.background || '#05070d');
  el.style.setProperty('--tp-accent', t.accent || '#22d3ee');
  el.style.setProperty('--tp-accent2', t.accent2 || '#f5b301');
}
window.updateThemePreview = updateThemePreview;

function templateDistributionCard(s, L, isAnox, isAurora) {
  if (isAurora) {
    return h('div', { class: 'card' },
      h('h2', null, 'Distribución de la plantilla Aurora'),
      h('div', { class: 'hint', style: 'margin-bottom:10px' }, 'Aurora usa un carrusel horizontal. Puedes mover la selección con la rueda y elegir qué hacer al hacer clic en una portada. Los cambios se aplican al guardar.'),
      field('Fondo de Aurora', selectInput(L.auroraBackgroundMode || 'configured', [
        ['configured', 'Fondo o video configurado en Temas'],
        ['game', 'Portada del juego seleccionado'],
        ['colors', 'Solo colores del tema']
      ], (v) => { L.auroraBackgroundMode = v; markDirty(); render(); }),
        'Usa el fondo de inicio y el video configurado, o toma la portada del juego seleccionado.'),
      h('div', { class: 'grid2', style: 'margin-top:10px' },
        field('Tamaño de portadas', selectInput(L.auroraCoverSize || 'md', [
          ['sm', 'Pequeñas'], ['md', 'Medianas'], ['lg', 'Grandes']
        ], (v) => { L.auroraCoverSize = v; markDirty(); render(); })),
        checkInput('Mostrar reflejo de portadas', L.auroraReflection !== false, (v) => { L.auroraReflection = v; markDirty(); render(); })
      ),
      field('Estilo del carrusel', selectInput(L.auroraCarouselStyle || 'row', [
        ['row', 'Fila horizontal'],
        ['center', 'Portada centrada (coverflow)'],
        ['fixed', 'Portada fija en el centro'],
        ['spotlight', 'Portada grande a la izquierda + tira']
      ], (v) => { L.auroraCarouselStyle = v; markDirty(); render(); }),
        'Cambia solo la forma de la ruleta de juegos. La fila horizontal es la actual; la portada centrada agranda el juego seleccionado; la portada fija bloquea una portada grande en el centro mientras las demás se mueven a los lados; la portada izquierda usa una tira abajo.'),
      field('Velocidad del scroll', textInput(L.auroraScrollSpeed == null ? 3.2 : L.auroraScrollSpeed, (v) => (L.auroraScrollSpeed = Math.max(0.5, Math.min(10, Number(v) || 3.2))), { type: 'number', min: 0.5, max: 10, step: 0.5 }),
        'La rueda avanza un juego por paso, igual que las flechas. 1 = lento, 10 = rápido. Por defecto 3.2.'),
      h('div', { class: 'grid2', style: 'margin-top:10px' },
        checkInput('Mostrar logo del local', L.auroraShowLogo !== false, (v) => { L.auroraShowLogo = v; markDirty(); render(); }),
        checkInput('Mostrar perfil del jugador', L.auroraShowProfile !== false, (v) => L.auroraShowProfile = v)
      ),
      field('Acción al hacer clic en una portada', selectInput(L.auroraClickAction || 'info', [
        ['info', 'Abrir información del juego'],
        ['launch', 'Abrir el juego'],
        ['none', 'Solo seleccionar la portada']
      ], (v) => { L.auroraClickAction = v; markDirty(); render(); })),
      checkInput('Ocultar segunda pantalla de biblioteca', L.auroraNoLibrary === true, (v) => L.auroraNoLibrary = v),
      h('h3', { style: 'margin:16px 0 8px' }, 'Elementos visibles'),
      h('div', { class: 'grid2' },
        checkInput('Mostrar cintillo de anuncios', L.auroraShowTicker === true, (v) => { L.auroraShowTicker = v; markDirty(); render(); }),
        checkInput('Mostrar reglas', L.auroraShowRules === true, (v) => { L.auroraShowRules = v; markDirty(); render(); })
      ),
      h('div', { class: 'grid2', style: 'margin-top:8px' },
        checkInput('Mostrar tarifas', L.auroraShowRates === true, (v) => { L.auroraShowRates = v; markDirty(); render(); }),
        checkInput('Mostrar accesos rápidos', L.auroraShowQuickApps === true, (v) => { L.auroraShowQuickApps = v; markDirty(); render(); })
      ),
      checkInput('Mostrar barra de jugador', L.auroraShowPlayer === true, (v) => { L.auroraShowPlayer = v; markDirty(); render(); }),
      h('div', { class: 'hint', style: 'margin-top:6px' }, 'Los juegos se eligen con la rueda del mouse o con las flechas. Al hacer clic se aplica la acción configurada. El logo, nombre, sucursal y botón de sesión respetan los ajustes generales de la plantilla.'),
      h('div', { style: 'margin-top:14px;display:flex;gap:8px;flex-wrap:wrap' },
        h('button', { class: 'btn primary', onclick: () => {
          s.theme = s.theme || {};
          s.theme.accent = '#f97316';
          s.theme.accent2 = '#facc15';
          s.theme.background = '#120603';
          s.themePreset = 'aurora';
          markDirty();
          render();
        } }, 'Aplicar colores Aurora'),
        h('div', { class: 'hint', style: 'align-self:center' }, 'Naranja, ámbar y fondo cálido.')
      )
    );
  }
  return h('div', { class: 'card' },
      h('h2', null, isAnox ? 'Distribución de la plantilla Escaparate' : 'Distribución de la plantilla Clásica'),
      h('div', { class: 'hint', style: 'margin-bottom:10px' },
        isAnox
          ? 'Activa o desactiva las partes de la plantilla Escaparate. Los cambios se aplican al guardar.'
          : 'Activa o desactiva las partes del menú clásico. Los cambios se aplican al guardar.'
      ),
      h('h3', { style: 'margin:0 0 8px' }, 'General'),
      h('div', { class: 'grid2' },
        checkInput('Mostrar reloj y fecha', L.showClock !== false, (v) => (L.showClock = v)),
        checkInput('Mostrar barra superior', L.showTopbar !== false, (v) => (L.showTopbar = v)),
        checkInput('Mostrar accesos rápidos', L.showQuickApps, (v) => (L.showQuickApps = v)),
        checkInput('Mostrar anuncios (cintillo)', L.showAnnouncements, (v) => (L.showAnnouncements = v)),
        checkInput('Mostrar barra de jugador', L.showPlayer !== false, (v) => (L.showPlayer = v)),
        checkInput('Mostrar logo', L.showLogo !== false, (v) => (L.showLogo = v)),
        checkInput('Mostrar nombre del local', L.showShopName !== false, (v) => (L.showShopName = v)),
        checkInput('Mostrar sucursal', L.showBranch !== false, (v) => (L.showBranch = v)),
        checkInput('Mostrar lema', L.showTagline !== false, (v) => (L.showTagline = v)),
        checkInput('Mostrar inicio de sesión', L.showLogin !== false, (v) => (L.showLogin = v)),
        checkInput('Mostrar guardado y carga', L.showSaveLoad !== false, (v) => (L.showSaveLoad = v))
      ),
      h('h3', { style: 'margin:14px 0 8px' }, 'Barra superior: botones y acciones'),
      h('div', { class: 'hint', style: 'margin-bottom:8px' },
        'Qué botones salen en la barra superior y qué hace cada uno. El reloj se puede mostrar aunque la barra esté oculta.'),
      h('div', { class: 'grid2' },
        checkInput('Botón Dashboard', L.showDashboardButton === true, (v) => (L.showDashboardButton = v)),
        h('label', { class: 'field' },
          h('span', null, 'Dashboard abre'),
          selectInput(
            L.dashboardTarget || 'normal',
            [['normal', 'Dashboard completo'], ['compact', 'Dashboard compacto'], ['mini', 'Mini barra']],
            (v) => (L.dashboardTarget = v)
          )
        ),
        checkInput('Botón minimizar', L.showMinimizeButton !== false, (v) => (L.showMinimizeButton = v)),
        h('label', { class: 'field' },
          h('span', null, 'Minimizar a'),
          selectInput(
            L.minimizeTarget || 'auto',
            [['auto', 'Según la configuración del kiosco'], ['mini', 'Mini barra'], ['tray', 'Área de notificaciones'], ['taskbar', 'Barra de tareas']],
            (v) => (L.minimizeTarget = v)
          )
        ),
        checkInput('Botón cerrar', L.showCloseButton !== false, (v) => (L.showCloseButton = v)),
        h('label', { class: 'field' },
          h('span', null, 'Al abrir un juego'),
          selectInput(
            L.afterLaunch || 'behind',
            [['behind', 'Quedar detrás (menú completo)'], ['compact', 'Quedar detrás en compacto'], ['mini', 'Quedar detrás en mini barra']],
            (v) => (L.afterLaunch = v)
          )
        )
      ),
      h('p', { class: 'hint', style: 'margin:8px 0 0' },
        'El menú nunca se cierra al lanzar: queda detrás del juego en el modo elegido y vuelve a primer plano al salir.'),
      isAnox
        ? h('div', { style: 'margin-top:12px' },
            h('h3', { style: 'margin:0 0 8px' }, 'Plantilla Escaparate'),
            h('div', { class: 'grid2' },
              checkInput('Mostrar banner doble', L.showAnoxBanner !== false, (v) => (L.showAnoxBanner = v)),
              checkInput('Mostrar filtros', L.showAnoxFilters !== false, (v) => (L.showAnoxFilters = v)),
              checkInput('Mostrar cuadrícula', L.showAnoxGrid !== false, (v) => (L.showAnoxGrid = v)),
              checkInput('Mostrar panel lateral', L.showAnoxRail !== false, (v) => (L.showAnoxRail = v)),
              checkInput('Mostrar botón Ver biblioteca', L.showAnoxLibraryButton !== false, (v) => (L.showAnoxLibraryButton = v)),
              checkInput('Ocultar accesos rápidos y usar todo el ancho', L.anoxHideQuickbar === true, (v) => (L.anoxHideQuickbar = v))
            ),
            h('h3', { style: 'margin:16px 0 8px' }, 'Panel lateral'),
            h('div', { class: 'grid2' },
              checkInput('Mostrar tendencias', L.anoxShowTrending !== false, (v) => (L.anoxShowTrending = v)),
              checkInput('Mostrar accesos rápidos en el panel derecho', L.anoxShowQuick !== false, (v) => (L.anoxShowQuick = v)),
              checkInput('Mostrar panel de sistema', L.anoxShowSystem !== false, (v) => (L.anoxShowSystem = v)),
              checkInput('Mostrar también accesos rápidos en la barra izquierda', L.anoxQuickLeft === true, (v) => (L.anoxQuickLeft = v))
            ),
            h('div', { style: 'margin-top:8px' },
              checkInput('Cambiar banner al pasar el mouse', L.anoxBannerHover !== false, (v) => (L.anoxBannerHover = v)),
              checkInput('Ocultar segunda pantalla de biblioteca', L.anoxNoLibrary === true, (v) => (L.anoxNoLibrary = v)),
              h('div', { class: 'hint' }, 'En Escaparate la cuadrícula del inicio ya hace de biblioteca. Actívalo si no quieres la segunda pantalla.')
            ),
            h('h3', { style: 'margin:16px 0 8px' }, 'Tamaño'),
            h('div', { class: 'grid2' },
              field('Alto del banner (px)', textInput(L.anoxBannerHeight == null ? 240 : L.anoxBannerHeight, (v) => (L.anoxBannerHeight = Math.max(120, Math.min(480, Number(v) || 240))), { type: 'number', min: 120, max: 480 })),
              field('Ancho del panel lateral (px)', textInput(L.anoxRailWidth == null ? 300 : L.anoxRailWidth, (v) => (L.anoxRailWidth = Math.max(220, Math.min(450, Number(v) || 300))), { type: 'number', min: 220, max: 450 }))
            ),
            field('Columnas de la cuadrícula', selectInput(String(L.anoxGridColumns || 'auto'), [
              ['auto', 'Automáticas'], ['3', '3 columnas'], ['4', '4 columnas'], ['5', '5 columnas'], ['6', '6 columnas'], ['8', '8 columnas']
            ], (v) => { L.anoxGridColumns = v; markDirty(); render(); })),
            h('div', { class: 'hint' }, 'El panel lateral y las columnas se aplican al guardar y recargar el menú.')
          )
        : h('div', { style: 'margin-top:12px' },
            h('h3', { style: 'margin:0 0 8px' }, 'Plantilla clásica'),
            h('div', { class: 'grid2' },
              checkInput('Mostrar banner', L.showHero !== false, (v) => (L.showHero = v)),
              checkInput('Mostrar tarifas', L.showRates, (v) => (L.showRates = v)),
              checkInput('Mostrar reglas', L.showRules, (v) => (L.showRules = v)),
              checkInput('Mostrar juegos destacados', L.showTrending, (v) => (L.showTrending = v)),
              checkInput('Mostrar favoritos', L.showFavorites, (v) => (L.showFavorites = v)),
              checkInput('Mostrar juego del día', L.showGameOfDay !== false, (v) => (L.showGameOfDay = v)),
              checkInput('Mostrar botón Ver biblioteca', L.showLibraryButton !== false, (v) => (L.showLibraryButton = v))
            ),
            h('div', { style: 'margin-top:10px' },
              h('button', { class: 'btn sm ghost', onclick: async () => {
                if (!(await appConfirm('¿Quitar la marca de destacado a todos los juegos?'))) return;
                state.games.forEach((g) => { g.isTrending = false; });
                markDirty();
                render();
                toast('Juegos destacados eliminados.');
              } }, 'Quitar todos los destacados')
            )
          )
    )
}

function renderThemeBackgroundCards(s) {
  const L = s.layout || (s.layout = {});
  const wallList = h('div', { class: 'media-list' });
  (s.libraryWallpapers || []).forEach((wp, idx) => {
    const item = h('div', { class: 'media-item' }, h('img', { src: m(wp), alt: '', loading: 'lazy' }),
      h('button', { onclick: () => { s.libraryWallpapers.splice(idx, 1); markDirty(); render(); } }, '×'));
    wallList.appendChild(item);
  });
  return [
    h('div', { class: 'card' },
      h('h2', null, 'Fondos de la biblioteca'),
      h('p', { class: 'hint' }, 'La portada/dashboard se configura en Configuración → Cliente → Dashboard / Portada.'),
      h('div', { class: 'media-row' },
        h('button', { class: 'btn', onclick: addLibraryWallpapers }, 'Agregar imágenes de biblioteca'),
        h('button', { class: 'btn ghost', onclick: pickLibraryBackground }, 'Elegir fondo de biblioteca'),
        h('button', { class: 'btn ghost', onclick: () => { s.libraryWallpapers = []; s.libraryBackground = ''; markDirty(); render(); } }, 'Quitar fondos'),
        h('button', { class: 'btn ghost', onclick: () => {
          s.libraryWallpapers = [];
          s.libraryBackground = 'media/branding/electron-library.svg';
          if (s.layout && s.layout.proceduralBg) s.layout.proceduralBg.enabled = false;
          markDirty();
          render();
        } }, 'Usar fondo base Electron')
      ),
      wallList,
      (() => {
        const libWp = (s.libraryWallpapers && s.libraryWallpapers[0]) || s.libraryBackground || '';
        return h('div', { class: 'field', style: 'margin-top:14px' },
          h('span', null, 'Fondo de la biblioteca'),
          h('div', { class: 'media-row' },
            h('div', { class: 'media-thumb' }, libWp ? h('img', { src: m(libWp), alt: '' }) : 'Sin fondo propio'),
            h('small', { style: 'flex:1' }, 'Si está vacío, usa el primer wallpaper de biblioteca.')
          )
        );
      })(),
      h('div', { class: 'field', style: 'margin-top:14px' }, h('span', null, 'Video de fondo de la biblioteca'),
        h('div', { class: 'media-row' },
          h('button', { class: 'btn sm', onclick: () => pickBackgroundVideo('libraryVideo') }, 'Elegir video'),
          s.libraryVideo ? h('small', { style: 'flex:1' }, s.libraryVideo.split('/').pop()) : h('small', { style: 'flex:1' }, 'Sin video: se usa la imagen.'),
          s.libraryVideo ? h('button', { class: 'btn sm danger', onclick: () => { s.libraryVideo = ''; markDirty(); render(); } }, 'Quitar') : null
        )
      ),
      h('div', { class: 'hint', style: 'margin-top:6px' }, 'Videos MP4/WEBM/OGV en bucle, silenciados. Para GIF usá los wallpapers: se reproduce animado.'),
      h('div', { class: 'grid2', style: 'margin-top:14px' },
        field('Intervalo de rotación (segundos)', textInput(s.wallpaperInterval, (v) => (s.wallpaperInterval = Number(v) || 10), { type: 'number', min: 3 })),
        checkInput('Activar rotación automática', s.enableWallpaperShuffle, (v) => (s.enableWallpaperShuffle = v))
      )
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Apertura de la biblioteca'),
      (() => {
        const pb = L.proceduralBg || (L.proceduralBg = { enabled: false, opacity: 40, blur: 22, animate: true });
        const mode = pb.enabled ? 'page' : (L.libraryTransition === 'fade' ? 'fade' : (L.libraryTransition === 'none' ? 'none' : 'scroll'));
        return h('div', null,
          h('div', { class: 'hint', style: 'margin-bottom:10px' },
            'Elige cómo se abre la biblioteca. Solo se muestran los ajustes del modo seleccionado.'
          ),
          field('Modo de apertura',
            selectInput(mode, [
              ['scroll', 'Deslizar'],
              ['fade', 'Aparecer con fundido'],
              ['none', 'Sin animación'],
              ['page', 'Página completa continua']
            ], (v) => {
              if (v === 'page') {
                pb.enabled = true;
                L.libraryTransition = 'scroll';
              } else {
                pb.enabled = false;
                L.libraryTransition = v;
              }
              markDirty();
              render();
            })),
          mode === 'page'
            ? h('div', null,
                checkInput('Fondo continuo entre inicio y biblioteca', pb.continuous !== false, (v) => { pb.continuous = v; markDirty(); render(); }),
                h('div', { class: 'media-row', style: 'margin-top:8px' },
                  h('button', { class: 'btn ghost', onclick: async () => {
                    const rel = await appApi.pickImage('wallpapers', false);
                    if (rel) { pb.continuousImage = rel; markDirty(); render(); }
                  } }, 'Elegir imagen continua'),
                  pb.continuousImage ? h('span', { style: 'display:flex;gap:8px;align-items:center' },
                    h('img', { src: m(pb.continuousImage), alt: '', style: 'height:54px;border-radius:6px;border:1px solid rgba(255,255,255,.15)' }),
                    h('button', { class: 'btn sm danger', onclick: () => { pb.continuousImage = ''; markDirty(); render(); } }, 'Quitar')
                  ) : h('small', null, 'Automático: usa la primera imagen vertical de tus fondos.')
                ),
                h('h3', { style: 'margin:16px 0 8px' }, 'Efectos del fondo'),
                h('div', { class: 'grid2' },
                  h('div', null,
                    checkInput('Aplicar opacidad', pb.opacityEnabled !== false, (v) => { pb.opacityEnabled = v; markDirty(); render(); }),
                    pb.opacityEnabled !== false ? field('Opacidad (%)', textInput(pb.opacity == null ? 40 : pb.opacity, (v) => (pb.opacity = Math.max(0, Math.min(100, Number(v) || 0))), { type: 'number', min: 0, max: 100 })) : null
                  ),
                  h('div', null,
                    checkInput('Aplicar desenfoque', pb.blurEnabled !== false, (v) => { pb.blurEnabled = v; markDirty(); render(); }),
                    pb.blurEnabled !== false ? field('Desenfoque (px)', textInput(pb.blur == null ? 22 : pb.blur, (v) => (pb.blur = Math.max(0, Number(v) || 0)), { type: 'number', min: 0, max: 80 })) : null
                  )
                ),
                h('div', { style: 'margin-top:8px' },
                  checkInput('Animar lentamente', pb.animate !== false, (v) => { pb.animate = v; markDirty(); render(); })
                ),
                h('div', { class: 'hint', style: 'margin-top:8px' },
                  'Cada pantalla arma su propia composición con las carátulas de los juegos. Si un juego no tiene carátula, se omiten sus medios.'
                )
              )
            : h('div', null,
                mode === 'scroll' ? h('div', { class: 'grid2' },
                  field('Dirección de entrada', selectInput(L.libraryDirection || 'up', [
                    ['up', 'Desde abajo'], ['down', 'Desde arriba'], ['left', 'Desde la izquierda'], ['right', 'Desde la derecha']
                  ], (v) => (L.libraryDirection = v))),
                  field('Velocidad (ms)', textInput(L.libraryDurationMs || 700, (v) => (L.libraryDurationMs = Number(v) || 700), { type: 'number', min: 150, step: 50 }))
                ) : h('div', { class: 'grid2' },
                  field('Velocidad (ms)', textInput(L.libraryDurationMs || 700, (v) => (L.libraryDurationMs = Number(v) || 700), { type: 'number', min: 150, step: 50 }))
                )
              ),
          h('h3', { style: 'margin:18px 0 8px' }, 'Superposición y capas'),
          h('div', { class: 'grid2' },
            checkInput('Oscurecer fondo del menú', L.landingOverlayEnabled !== false, (v) => { L.landingOverlayEnabled = v; markDirty(); render(); }),
            checkInput('Oscurecer fondo de la biblioteca', L.libraryOverlayEnabled !== false, (v) => { L.libraryOverlayEnabled = v; markDirty(); render(); })
          ),
          h('div', { class: 'grid2' },
            L.landingOverlayEnabled !== false ? field('Oscurecer menú (%)', textInput(L.landingOverlay == null ? 100 : L.landingOverlay, (v) => (L.landingOverlay = Math.max(0, Math.min(100, Number(v) || 0))), { type: 'number', min: 0, max: 100 })) : null,
            L.libraryOverlayEnabled !== false ? field('Oscurecer biblioteca (%)', textInput(L.libraryOverlay == null ? 100 : L.libraryOverlay, (v) => (L.libraryOverlay = Math.max(0, Math.min(100, Number(v) || 0))), { type: 'number', min: 0, max: 100 })) : null
          ),
          h('div', { class: 'grid2' },
            field('Reservar borde derecho (px)', textInput(L.rightReserve || 0, (v) => (L.rightReserve = Math.max(0, Number(v) || 0)), { type: 'number', min: 0 })),
            h('div', { style: 'align-self:end;padding-bottom:6px' }, checkInput('Mostrar botón de cerrar (X)', L.showCloseButton !== false, (v) => { L.showCloseButton = v; markDirty(); render(); }))
          ),
          h('div', { class: 'hint' }, 'La reserva derecha deja espacio para relojes/temporizadores externos.')
        );
      })()
    ),
  ];
}

function clonePresetValue(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }

function snapshotPreset(s, name) {
  return {
    id: 'preset-' + Date.now().toString(36),
    name: name,
    createdAt: new Date().toISOString(),
    themePreset: s.themePreset || 'custom',
    theme: clonePresetValue(s.theme || {}),
    layout: clonePresetValue(s.layout || {}),
    tickerStyle: clonePresetValue(s.tickerStyle || {}),
    ratesStyle: clonePresetValue(s.ratesStyle || {}),
    rulesStyle: clonePresetValue(s.rulesStyle || {}),
    landingWallpapers: clonePresetValue(s.landingWallpapers || []),
    libraryWallpapers: clonePresetValue(s.libraryWallpapers || []),
    landingBackground: s.landingBackground || '',
    libraryBackground: s.libraryBackground || '',
    landingVideo: s.landingVideo || '',
    libraryVideo: s.libraryVideo || '',
    wallpaperInterval: s.wallpaperInterval,
    enableWallpaperShuffle: s.enableWallpaperShuffle
  };
}

function applyPreset(s, p) {
  if (!p) return;
  s.themePreset = p.themePreset || 'custom';
  s.theme = clonePresetValue(p.theme || {});
  s.layout = clonePresetValue(p.layout || {});
  s.tickerStyle = clonePresetValue(p.tickerStyle || {});
  s.ratesStyle = clonePresetValue(p.ratesStyle || {});
  s.rulesStyle = clonePresetValue(p.rulesStyle || {});
  s.landingWallpapers = clonePresetValue(p.landingWallpapers || []);
  s.libraryWallpapers = clonePresetValue(p.libraryWallpapers || []);
  s.landingBackground = p.landingBackground || '';
  s.libraryBackground = p.libraryBackground || '';
  s.landingVideo = p.landingVideo || '';
  s.libraryVideo = p.libraryVideo || '';
  if (p.wallpaperInterval != null) s.wallpaperInterval = p.wallpaperInterval;
  if (p.enableWallpaperShuffle != null) s.enableWallpaperShuffle = p.enableWallpaperShuffle;
}

function renderSavedPresetsCard(s) {
  const presets = s.customPresets || (s.customPresets = []);
  const nameInput = h('input', { type: 'text', placeholder: 'Nombre del preset' });
  nameInput.style.flex = '1';
  const saveBtn = h('button', { class: 'btn primary' }, 'Guardar preset actual');
  saveBtn.onclick = async () => {
    const name = (nameInput.value || '').trim();
    if (!name) { toast('Escribe un nombre para el preset.', true); nameInput.focus(); return; }
    const existing = presets.find((p) => (p.name || '').toLowerCase() === name.toLowerCase());
    const snapshot = snapshotPreset(s, name);
    if (existing) { snapshot.id = existing.id; presets[presets.indexOf(existing)] = snapshot; }
    else presets.push(snapshot);
    markDirty();
    render();
    try { await saveData(false); } catch (e) { }
    toast('Preset guardado: ' + name);
  };
  const list = h('div', { class: 'list' });
  if (!presets.length) list.appendChild(h('div', { class: 'hint' }, 'Todavía no hay presets guardados.'));
  presets.slice().reverse().forEach((p) => {
    const swatches = h('div', { class: 'preset-swatches' },
      h('span', { style: 'background:' + ((p.theme || {}).background || '#05070d') }),
      h('span', { style: 'background:' + ((p.theme || {}).accent || '#22d3ee') }),
      h('span', { style: 'background:' + ((p.theme || {}).accent2 || '#f5b301') })
    );
    const overwrite = h('button', { class: 'btn sm ghost', title: 'Guardar la configuración actual en este preset' }, 'Guardar');
    overwrite.onclick = async () => {
      const snapshot = snapshotPreset(s, p.name);
      snapshot.id = p.id;
      const idx = presets.indexOf(p);
      if (idx >= 0) presets[idx] = snapshot;
      markDirty();
      render();
      try { await saveData(false); } catch (e) { }
      toast('Preset actualizado: ' + (p.name || ''));
    };
    const apply = h('button', { class: 'btn sm' }, 'Aplicar');
    apply.onclick = async () => {
      applyPreset(s, p);
      markDirty();
      render();
      try { await saveData(false); } catch (e) { }
      toast('Preset aplicado: ' + (p.name || ''));
    };
    const del = h('button', { class: 'btn sm danger' }, 'Eliminar');
    del.onclick = async () => {
      if (!(await appConfirm('Eliminar el preset "' + (p.name || '') + '"?'))) return;
      s.customPresets = presets.filter((x) => x.id !== p.id);
      markDirty();
      render();
      try { await saveData(false); } catch (e) { }
      toast('Preset eliminado.');
    };
    list.appendChild(h('div', { class: 'row' }, swatches,
      h('div', { class: 'r-main' }, h('div', { class: 'r-title' }, p.name || 'Preset'), h('div', { class: 'r-sub' }, 'Tema + plantilla + fondos guardados')),
      h('div', { class: 'r-actions' }, overwrite, apply, del)
    ));
  });
  return h('div', { class: 'card' },
    h('h2', null, 'Presets guardados'),
    h('div', { class: 'hint', style: 'margin-bottom:10px' }, 'Guarda la combinación actual de tema, colores, plantilla, distribución, efectos y fondos para reutilizarla.'),
    h('div', { style: 'display:flex;gap:8px;margin-bottom:12px;align-items:center;flex-wrap:wrap' }, nameInput, saveBtn),
    list
  );
}

function renderThemes() {
  const s = state.shop;
  const L = s.layout || (s.layout = {});
  const content = $('#content');

  content.appendChild(h('div', { class: 'section' },
    h('div', { class: 'card' },
      h('h2', null, 'Colores del tema'),
      h('div', { class: 'hint' }, 'Los colores y presets del tema se configuran en Configuración → Apariencia.'),
      h('div', { style: 'display:flex;justify-content:flex-end;margin-top:12px' },
        h('button', { class: 'btn primary', onclick: () => {
          const target = '/?screen=config&tab=apariencia';
          try {
            if (window.parent && window.parent !== window) window.parent.location.href = target;
            else window.location.href = target;
          } catch (e) {
            window.location.href = target;
          }
        } }, 'Abrir Apariencia')
      )
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Plantilla de menú'),
      h('div', { class: 'hint', style: 'margin-bottom:10px' }, 'La plantilla define cómo se organiza el menú: banner, filtros, cuadrícula y panel lateral.'),
      field('Plantilla', selectInput(L.menuTemplate || 'classic', [
        ['classic', 'Clásica (actual)'],
        ['anox', 'Escaparate: banner doble + panel lateral'],
        ['aurora', 'Aurora: carrusel horizontal de portadas']
      ], (v) => { L.menuTemplate = v; markDirty(); render(); })),
      h('div', { class: 'hint' }, L.menuTemplate === 'anox'
        ? 'Muestra dos juegos destacados, filtros y cuadrícula en el inicio, con panel lateral de tendencias, accesos rápidos y sistema.'
        : (L.menuTemplate === 'aurora'
          ? 'Carrusel horizontal tipo consola: portada seleccionada, título grande, perfil y barra de acciones. Ideal para una pantalla de presentación.'
          : 'Mantiene el inicio actual con héroe, estanterías y tarifas.'))
    ),
    templateDistributionCard(s, L, L.menuTemplate === 'anox', L.menuTemplate === 'aurora'),
    ...renderThemeBackgroundCards(s)
  ));
}

function renderRates() {
  const s = state.shop;
  const content = $('#content');
  // Si el JSON del menú no trae tarifas/reglas, se crean para que la pestaña
  // no quede vacía (y para que al guardar queden persistidas).
  const r = s.rates || (s.rates = { membership: '', regular: [], vip: [] });
  if (!Array.isArray(r.regular)) r.regular = [];
  if (!Array.isArray(r.vip)) r.vip = [];
  if (!Array.isArray(s.rules)) s.rules = [];
  const rs = s.ratesStyle || (s.ratesStyle = {});
  const rl = s.rulesStyle || (s.rulesStyle = {});
  const membership = textInput(r.membership, (v) => (r.membership = v));
  const regular = h('textarea');
  regular.value = linesOf(r.regular);
  regular.addEventListener('input', () => { r.regular = splitLines(regular.value); markDirty(); });
  const vip = h('textarea');
  vip.value = linesOf(r.vip);
  vip.addEventListener('input', () => { r.vip = splitLines(vip.value); markDirty(); });
  const rules = h('textarea');
  rules.style.minHeight = '130px';
  rules.value = linesOf(s.rules);
  rules.addEventListener('input', () => { s.rules = splitLines(rules.value); markDirty(); });

  content.appendChild(h('div', { class: 'section' },
    h('div', { class: 'card' },
      h('h2', null, 'Tarifas'),
      field('Texto de membresia', membership),
      h('div', { class: 'grid2' },
        field('Color del título de tarifas', colorInput(rs.titleColor || '#f5b301', (v) => (rs.titleColor = v))),
        field('Color del texto de tarifas', colorInput(rs.textColor || '#dfe9f5', (v) => (rs.textColor = v)))
      ),
      h('div', { class: 'grid2' },
        field('Fuente de tarifas', selectInput(rs.font || 'inherit', [
          ['inherit', 'Predeterminada'], ['Segoe UI', 'Segoe UI'], ['Arial', 'Arial'], ['Impact', 'Impact'], ['Trebuchet MS', 'Trebuchet MS'], ['Georgia', 'Georgia'], ['Courier New', 'Courier New'], ['Verdana', 'Verdana']
        ], (v) => (rs.font = v))),
        field('Efecto de tarifas', selectInput(rs.effect || 'normal', [
          ['normal', 'Normal'], ['neon', 'Neón'], ['shadow', 'Sombra'], ['pulse', 'Pulso'], ['rainbow', 'Arcoíris'], ['outline', 'Contorno']
        ], (v) => (rs.effect = v)))
      ),
      field('Tamaño del texto de tarifas (px)', textInput(rs.size == null ? 13 : rs.size, (v) => (rs.size = Math.max(9, Math.min(26, Number(v) || 13))), { type: 'number', min: 9, max: 26 })),
      h('div', { class: 'grid2' },
        h('label', { class: 'field' }, h('span', null, 'Tarifa regular (una por línea)'), regular),
        h('label', { class: 'field' }, h('span', null, 'Tarifa VIP (una por línea)'), vip)
      )
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Reglas del local'),
      h('div', { class: 'grid2' },
        field('Color del título de reglas', colorInput(rl.titleColor || '#f5b301', (v) => (rl.titleColor = v))),
        field('Color del texto de reglas', colorInput(rl.textColor || '#c3d1e0', (v) => (rl.textColor = v)))
      ),
      h('div', { class: 'grid2' },
        field('Fuente de reglas', selectInput(rl.font || 'inherit', [
          ['inherit', 'Predeterminada'], ['Segoe UI', 'Segoe UI'], ['Arial', 'Arial'], ['Impact', 'Impact'], ['Trebuchet MS', 'Trebuchet MS'], ['Georgia', 'Georgia'], ['Courier New', 'Courier New'], ['Verdana', 'Verdana']
        ], (v) => (rl.font = v))),
        field('Efecto de reglas', selectInput(rl.effect || 'normal', [
          ['normal', 'Normal'], ['neon', 'Neón'], ['shadow', 'Sombra'], ['pulse', 'Pulso'], ['rainbow', 'Arcoíris'], ['outline', 'Contorno']
        ], (v) => (rl.effect = v)))
      ),
      field('Tamaño del texto de reglas (px)', textInput(rl.size == null ? 10 : rl.size, (v) => (rl.size = Math.max(8, Math.min(22, Number(v) || 10))), { type: 'number', min: 8, max: 22 })),
      h('label', { class: 'field' }, h('span', null, 'Una regla por línea'), rules)
    )
  ));
}

/* ---------- anuncios ---------- */
function renderAnnouncements() {
  const s = state.shop;
  const ts = s.tickerStyle || (s.tickerStyle = {});
  const ann = h('textarea');
  ann.style.minHeight = '140px';
  ann.value = linesOf(s.announcements);
  ann.addEventListener('input', () => { s.announcements = splitLines(ann.value); markDirty(); });
  const content = $('#content');
  content.appendChild(h('div', { class: 'section' },
    h('div', { class: 'card' },
      h('h2', null, 'Anuncios del cintillo'),
      h('label', { class: 'field' }, h('span', null, 'Un anuncio por línea'), ann),
      field('Velocidad del cintillo', textInput(s.tickerSpeed, (v) => (s.tickerSpeed = Number(v) || 60), { type: 'number', min: 10, step: 5 }),
        'Valores mas altos = mas rapido.'),
      h('div', { class: 'grid2' },
        field('Color del texto', colorInput(ts.color || '#f5b301', (v) => (ts.color = v))),
        field('Color de fondo', colorInput(ts.background || '#05070d', (v) => (ts.background = v)))
      ),
      checkInput('Fondo transparente', ts.transparent !== false, (v) => (ts.transparent = v)),
      h('div', { class: 'grid2' },
        field('Fuente', selectInput(ts.font || 'inherit', [
          ['inherit', 'Predeterminada'],
          ['Segoe UI', 'Segoe UI'],
          ['Arial', 'Arial'],
          ['Impact', 'Impact'],
          ['Trebuchet MS', 'Trebuchet MS'],
          ['Georgia', 'Georgia'],
          ['Courier New', 'Courier New'],
          ['Verdana', 'Verdana']
        ], (v) => (ts.font = v))),
        field('Tamaño de fuente (px)', textInput(ts.size == null ? 12 : ts.size, (v) => (ts.size = Math.max(8, Math.min(40, Number(v) || 12))), { type: 'number', min: 8, max: 40 }))
      ),
      h('div', { class: 'grid2' },
        field('Grosor', selectInput(String(ts.weight || 400), [['400', 'Normal'], ['600', 'Semibold'], ['700', 'Bold'], ['800', 'Extra bold']], (v) => (ts.weight = Number(v)))),
        field('Espaciado entre letras (px)', textInput(ts.spacing == null ? 1.5 : ts.spacing, (v) => (ts.spacing = Math.max(0, Math.min(12, Number(v) || 0))), { type: 'number', min: 0, max: 12 }))
      ),
      h('div', { class: 'grid2' },
        field('Mayúsculas', selectInput(ts.transform || 'uppercase', [['uppercase', 'Sí'], ['none', 'No']], (v) => (ts.transform = v))),
        field('Efecto', selectInput(ts.effect || 'normal', [
          ['normal', 'Normal'],
          ['neon', 'Neón'],
          ['shadow', 'Sombra'],
          ['pulse', 'Pulso'],
          ['rainbow', 'Arcoíris'],
          ['outline', 'Contorno']
        ], (v) => (ts.effect = v)))
      )
    )
  ));
}

/* ---------- biblioteca ---------- */
function libCategories() {
  const lib = state.shop.library || (state.shop.library = { categories: [], showAllTab: true, defaultTab: 'all' });
  if (!Array.isArray(lib.categories)) lib.categories = [];
  return lib.categories;
}

function renderLibrary() {
  const content = $('#content');
  const wrap = h('div', { class: 'section' });

  // sub-pestañas titulos / categorias
  const sub = h('div', { class: 'subtabs' },
    h('button', { class: 'subtab' + (state.libTab !== 'categories' ? ' active' : ''), onclick: () => { state.libTab = 'titles'; render(); } },
      `Titulos (${state.games.length})`),
    h('button', { class: 'subtab' + (state.libTab === 'categories' ? ' active' : ''), onclick: () => { state.libTab = 'categories'; render(); } },
      `Categorias (${libCategories().length})`)
  );
  wrap.appendChild(sub);

  if (state.libTab === 'categories') {
    renderLibraryCategories(wrap);
  } else {
    renderLibraryTitles(wrap);
  }
  content.appendChild(wrap);
}

async function deleteGamesByIds(ids) {
  const unique = Array.from(new Set(ids || [])).filter(Boolean);
  if (!unique.length) return;
  const games = state.games.filter((g) => unique.includes(g.id));
  if (!games.length) return;
  const label = games.length === 1 ? ('"' + (games[0].title || 'Juego') + '"') : (games.length + ' juegos');
  const ok = await appConfirm('¿Eliminar ' + label + '?\n\nSe borrarán carátulas, banners, iconos y splash del juego.\nLas partidas guardadas NO se borran.');
  if (!ok) return;
  for (const game of games) {
    try { await appApi.deleteGameMedia(game); } catch (e) { }
  }
  state.games = state.games.filter((g) => !unique.includes(g.id));
  if (state.selectedGames) unique.forEach((id) => state.selectedGames.delete(id));
  markDirty();
  try { await saveData(false); } catch (e) { }
  render();
  toast(games.length === 1 ? 'Juego eliminado. Sus partidas guardadas se conservaron.' : (games.length + ' juegos eliminados. Sus partidas guardadas se conservaron.'));
}

function renderLibraryTitles(wrap) {
  const list = h('div', { class: 'list' });
  const cats = libCategories();
  if (!state.selectedGames) state.selectedGames = new Set();
  const validIds = new Set(state.games.map((g) => g.id));
  Array.from(state.selectedGames).forEach((id) => { if (!validIds.has(id)) state.selectedGames.delete(id); });
  const selectedCount = () => state.games.filter((g) => state.selectedGames.has(g.id)).length;
  let bulkCount = null;
  let selectAll = null;
  let bulkDelete = null;
  const refreshBulk = () => {
    if (bulkCount) bulkCount.textContent = selectedCount() + ' seleccionado(s)';
    if (bulkDelete) bulkDelete.disabled = selectedCount() === 0;
    if (selectAll) selectAll.checked = state.games.length > 0 && selectedCount() === state.games.length;
  };
  if (!state.games.length) list.appendChild(h('div', { class: 'hint' }, 'Todavia no hay juegos. Pulsa "Agregar juego".'));
  state.games
    .slice()
    .sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0))
    .forEach((g) => {
      const art = h('div', { class: 'r-art' });
      const img = g.posterUrl || g.iconUrl;
      if (img) art.appendChild(h('img', { src: m(img), alt: '', loading: 'lazy' }));
      else art.appendChild(document.createTextNode(String(g.title || '?').slice(0, 1).toUpperCase()));
      const flags = h('div', { class: 'flags' });
      (g.categories || []).forEach((cid) => {
        const cat = cats.find((c) => c.id === cid);
        if (cat) flags.appendChild(h('span', { class: 'flag on' }, cat.name));
      });
      if (g.isTrending) flags.appendChild(h('span', { class: 'flag on' }, 'destacado'));
      if (g.isFavorite) flags.appendChild(h('span', { class: 'flag on' }, 'favorito'));
      if (g.isGameOfDay) flags.appendChild(h('span', { class: 'flag on' }, 'juego del dia'));
      if (g.runAsAdmin) flags.appendChild(h('span', { class: 'flag on' }, 'como admin'));
      if (g.altExePath) flags.appendChild(h('span', { class: 'flag on' }, '2 ejecutables'));
      const selectBox = h('input', { type: 'checkbox', class: 'game-select' });
      selectBox.checked = state.selectedGames.has(g.id);
      selectBox.onchange = () => {
        if (selectBox.checked) state.selectedGames.add(g.id);
        else state.selectedGames.delete(g.id);
        refreshBulk();
      };
      const row = h('div', { class: 'row' }, h('label', { class: 'row-check', title: 'Seleccionar juego' }, selectBox), art,
        h('div', { class: 'r-main' },
          h('div', { class: 'r-title' }, g.title || 'Sin título'),
          h('div', { class: 'r-sub' }, g.exePath || 'Sin ejecutable'),
          flags
        ),
        h('div', { class: 'r-actions' },
          h('button', { class: 'btn sm ghost', onclick: () => openGameEditor(g) }, 'Editar'),
          h('button', { class: 'btn sm danger', onclick: () => deleteGamesByIds([g.id]) }, 'Eliminar')
        )
      );
      list.appendChild(row);
    });
  refreshBulk();
  const gamesZone = h('div', { class: 'drop-zone' }, 'Arrastra aquí ejecutables de juegos. Se buscan carátula y datos en Steam.');
  wireDropZone(gamesZone, { kind: 'game', categoryId: null });
  selectAll = h('input', { type: 'checkbox', class: 'game-select' });
  selectAll.onchange = () => {
    if (selectAll.checked) state.games.forEach((g) => state.selectedGames.add(g.id));
    else state.selectedGames.clear();
    render();
  };
  bulkCount = h('span', { class: 'bulk-count' }, '0 seleccionado(s)');
  bulkDelete = h('button', { class: 'btn sm danger' }, 'Eliminar seleccionados');
  bulkDelete.onclick = () => deleteGamesByIds(Array.from(state.selectedGames));
  const bulkBar = h('div', { class: 'bulk-bar' },
    h('label', { class: 'row-check' }, selectAll, h('span', null, 'Seleccionar todos')),
    bulkCount,
    bulkDelete
  );
  refreshBulk();
  wrap.appendChild(h('div', { class: 'card' },
    h('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:12px' },
      h('h2', { style: 'margin:0' }, 'Juegos'),
      h('div', { style: 'display:flex;gap:8px;align-items:center' },
        h('button', { class: 'btn ghost', onclick: async (ev) => {
          if (!state.games.length) return;
          if (state._bulkUpdating) return;
          state._bulkUpdating = true;
          const btn = ev.currentTarget;
          btn.disabled = true;
          btn.textContent = 'Actualizando...';
          const total = state.games.length;
          const games = state.games.slice();
          let next = 0;
          let done = 0;
          let updated = 0;
          let skipped = 0;
          const applyResult = async (game, r) => {
            if (r.posterUrl) game.posterUrl = r.posterUrl;
            if (r.bannerUrl) game.bannerUrl = r.bannerUrl;
            if (!game.bannerUrl) {
              try {
                const b = await appApi.catalogBanner(game.title || '', '');
                if (b && b.url) {
                  const local = await appApi.downloadImage(b.url, 'wallpapers');
                  if (local) game.bannerUrl = local;
                }
              } catch (e) { }
            }
            if (r.description) game.description = r.description;
            if (r.developer) game.developer = r.developer;
            if (r.publisher) game.publisher = r.publisher;
            if (r.releaseDate) game.releaseDate = r.releaseDate;
            if (r.genre) game.genre = r.genre;
          };
          const worker = async () => {
            while (true) {
              const i = next++;
              if (i >= games.length) return;
              const game = games[i];
              try {
                const r = await appApi.metadataLookup(game.title || '');
                if (r && r.ok) { await applyResult(game, r); updated++; }
                else skipped++;
              } catch (e) { skipped++; }
              done++;
              if (done % 5 === 0 || done === total) toast('Actualizando ' + done + '/' + total + '...');
            }
          };
          try {
            await Promise.all([worker(), worker(), worker(), worker()]);
            markDirty();
            await saveData(false);
            render();
            toast('Actualizado: ' + updated + ' juegos, ' + skipped + ' sin coincidencia.');
          } catch (e) {
            toast('Error al actualizar: ' + (e && e.message ? e.message : e), true);
          } finally {
            state._bulkUpdating = false;
          }
        } }, 'Actualizar desde Steam'),
        h('button', { class: 'btn primary', onclick: () => openCatalogSearch() }, '+ Agregar juego')
      )
    ),
    gamesZone,
    bulkBar,
    list
  ));
  wrap.appendChild(h('div', { class: 'card' },
    h('h2', null, 'Como se muestran las categorias en el menú'),
    checkInput('Mostrar la pestaña TODOS', state.shop.library.showAllTab !== false, (v) => (state.shop.library.showAllTab = v)),
    field('Pestaña que se abre al entrar a la biblioteca',
      selectInput(state.shop.library.defaultTab || 'all',
        [['all', 'TODOS'], ...libCategories().map((c) => [c.id, c.name]), ['apps', 'APLICACIONES']],
        (v) => (state.shop.library.defaultTab = v)))
  ));
}

function renderLibraryCategories(wrap) {
  const lib = state.shop.library;
  const cats = libCategories();
  const list = h('div', { class: 'list' });
  cats
    .slice()
    .sort((a, b) => (a.order || 0) - (b.order || 0))
    .forEach((cat, idx) => {
      const count = state.games.filter((g) => (g.categories || []).includes(cat.id)).length;
      const eye = h('button', { class: 'btn sm ghost', title: cat.visible === false ? 'Mostrar' : 'Ocultar' },
        cat.visible === false ? 'Ocultar' : 'Visible');
      eye.onclick = () => { cat.visible = cat.visible === false; markDirty(); render(); };
      const up = h('button', { class: 'btn sm ghost', title: 'Subir' }, '^');
      up.onclick = () => {
        const sorted = cats.slice().sort((a, b) => (a.order || 0) - (b.order || 0));
        const i = sorted.findIndex((c) => c.id === cat.id);
        if (i > 0) { const prev = sorted[i - 1]; const t = cat.order; cat.order = prev.order; prev.order = t; markDirty(); render(); }
      };
      const down = h('button', { class: 'btn sm ghost', title: 'Bajar' }, 'v');
      down.onclick = () => {
        const sorted = cats.slice().sort((a, b) => (a.order || 0) - (b.order || 0));
        const i = sorted.findIndex((c) => c.id === cat.id);
        if (i >= 0 && i < sorted.length - 1) { const next = sorted[i + 1]; const t = cat.order; cat.order = next.order; next.order = t; markDirty(); render(); }
      };
      const del = h('button', { class: 'btn sm danger', title: 'Eliminar' }, 'Eliminar');
      del.onclick = async () => {
        if (!(await appConfirm(`¿Eliminar la categoría "${cat.name}"? Los juegos no se borran, solo pierden esa categoría.`))) return;
        state.shop.library.categories = cats.filter((c) => c.id !== cat.id);
        state.games.forEach((g) => { g.categories = (g.categories || []).filter((c) => c !== cat.id); });
        if (state.shop.library.defaultTab === cat.id) state.shop.library.defaultTab = 'all';
        markDirty(); render();
      };
      const nameInput = textInput(cat.name, (v) => (cat.name = v));
      nameInput.style.flex = '1';
      const catRow = h('div', { class: 'row' },
        h('span', { class: 'r-sub', style: 'min-width:26px' }, String(idx + 1)),
        h('div', { class: 'r-main' }, nameInput),
        h('span', { class: 'flag' }, `${count} titulos`),
        h('div', { class: 'r-actions' }, eye, up, down, del)
      );
      wireDropZone(catRow, { kind: 'game', categoryId: cat.id });
      list.appendChild(catRow);
    });
  if (!cats.length) list.appendChild(h('div', { class: 'hint' }, 'No hay categorias. Crea una para separar, por ejemplo, juegos online y offline.'));

  wrap.appendChild(h('div', { class: 'card' },
    h('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:12px' },
      h('h2', { style: 'margin:0' }, 'Categorias de la biblioteca'),
      h('button', { class: 'btn primary', onclick: async () => {
        const lib2 = state.shop.library = state.shop.library || {};
        if (!Array.isArray(lib2.categories)) lib2.categories = [];
        let id = 'cat' + Date.now().toString(36);
        while (lib2.categories.some((c) => c.id === id)) id += 'x';
        const maxOrder = lib2.categories.reduce((m, c) => Math.max(m, Number(c.order) || 0), 0);
        lib2.categories.push({ id: id, name: 'NUEVA CATEGORIA', visible: true, order: maxOrder + 1 });
        markDirty();
        render();
        // Guardar de inmediato para que no se pierda al seguir editando.
        await saveData(false);
      } }, '+ Agregar categoria')
    ),
    h('div', { class: 'hint', style: 'margin-bottom:10px' },
      'Estas son las pestañas de la biblioteca en el menú del jugador, entre TODOS y APLICACIONES. Usa el lápiz "Editar" de cada juego (pestaña Titulos) para asignarlo a una o varias categorias.'),
    list
  ));
  wrap.appendChild(h('div', { class: 'card' },
    h('h2', null, 'Pestañas del menú de jugador'),
    checkInput('Mostrar la pestaña TODOS', lib.showAllTab !== false, (v) => (lib.showAllTab = v)),
    field('Pestaña que se abre al entrar a la biblioteca',
      selectInput(lib.defaultTab || 'all',
        [['all', 'TODOS'], ...cats.map((c) => [c.id, c.name]), ['apps', 'APLICACIONES']],
        (v) => (lib.defaultTab = v)))
  ));
}

function openCatalogSearch() {
  const box = $('#modalBox');
  box.className = 'modal-box wide';
  box.innerHTML = '';
  box.appendChild(h('div', { class: 'modal-title' }, 'Agregar juego'));
  box.appendChild(h('div', { class: 'hint', style: 'margin-bottom:12px' },
    'Busca un juego para importar automáticamente título, descripción y carátula. Después puedes editar el resto.'));

  const input = h('input', { type: 'text', placeholder: 'Nombre del juego...' });
  const searchBtn = h('button', { class: 'btn primary' }, 'Buscar');
  const results = h('div', { class: 'catalog-results' });

  const doSearch = async () => {
    const q = input.value.trim();
    if (!q) { input.focus(); return; }
    results.innerHTML = '';
    results.appendChild(h('div', { class: 'hint', style: 'padding:12px 0' }, 'Buscando en el catálogo...'));
    searchBtn.disabled = true;
    let res = null;
    try { res = await appApi.catalogSearch(q); } catch (e) { }
    searchBtn.disabled = false;
    results.innerHTML = '';
    if (!res || !res.ok || !Array.isArray(res.items) || !res.items.length) {
      results.appendChild(h('div', { class: 'hint', style: 'padding:12px 0' }, (res && res.error) ? res.error : 'No se encontraron juegos. Prueba otro nombre.'));
      return;
    }
    if (res.warning) results.appendChild(h('div', { class: 'hint', style: 'padding:6px 0 10px' }, res.warning));
    res.items.forEach((item) => {
      const art = h('div', { class: 'catalog-art' });
      if (item.posterUrl) art.appendChild(h('img', { src: item.posterUrl, alt: '' }));
      else art.appendChild(document.createTextNode(String(item.name || '?').slice(0, 1).toUpperCase()));
      const importBtn = h('button', { class: 'btn primary' }, 'Importar y editar');
      importBtn.onclick = async () => {
        importBtn.disabled = true;
        importBtn.textContent = 'Importando...';
        let info = null;
        try { info = await appApi.catalogDetails(item.source || '', String(item.id || ''), item.name || ''); } catch (e) { }
        const data = (info && info.ok) ? info : item;
        let poster = data.posterUrl || item.posterUrl || item.image || '';
        try {
          const cover = await appApi.catalogCover(item.name || data.name || '', poster);
          if (cover && cover.url) poster = cover.url;
        } catch (e) { }
        if (poster) {
          try {
            const local = await appApi.downloadImage(poster, 'posters');
            if (local) poster = local;
          } catch (e) { }
        }
        let banner = data.bannerUrl || '';
        if (!banner) {
          try {
            const b = await appApi.catalogBanner(item.name || data.name || '', '');
            if (b && b.url) {
              const localBanner = await appApi.downloadImage(b.url, 'wallpapers');
              if (localBanner) banner = localBanner;
            }
          } catch (e) { }
        }
        const g = {
          id: '', title: data.name || item.name || '', exePath: '', workingDir: '', arguments: '',
          altExePath: '', altWorkingDir: '', altArguments: '', altRunAsAdmin: false, exeLabel: '', altExeLabel: '',
          iconUrl: '', posterUrl: poster, bannerUrl: banner, genre: data.genre || '',
          developer: data.developer || '', publisher: data.publisher || '',
          releaseDate: data.releaseDate || '', description: data.description || '',
          playCount: 0, isFavorite: false, isTrending: false, isGameOfDay: false,
          displayOrder: (state.games || []).length + 1, runAsAdmin: false,
          isWebUrl: false, savePaths: [], categories: []
        };
        closeModal();
        openGameEditor(g, true);
      };
      const sourceLabel = item.source === 'rawg' ? 'RAWG' : (item.source === 'sgdb' ? 'SteamGridDB' : 'Steam');
      results.appendChild(h('div', { class: 'row catalog-row' },
        art,
        h('div', { class: 'r-main' },
          h('div', { class: 'r-title' }, item.name || ''),
          h('div', { class: 'r-sub' }, (item.genre || sourceLabel) + ' · ' + sourceLabel)
        ),
        h('div', { class: 'r-actions' }, importBtn)
      ));
    });
  };

  searchBtn.onclick = doSearch;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });
  box.appendChild(h('div', { style: 'display:flex;gap:8px;margin-bottom:12px' }, input, searchBtn));
  box.appendChild(results);
  box.appendChild(h('div', { class: 'modal-actions', style: 'justify-content:space-between' },
    h('button', { class: 'btn ghost', onclick: () => { closeModal(); openGameEditor(null); } }, 'O editar los detalles manualmente →'),
    h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancelar')
  ));
  $('#modal').classList.remove('hidden');
  setTimeout(() => input.focus(), 60);
}

function openGameEditor(game, forceNew) {
  const isNew = forceNew != null ? forceNew : !game;
  const g = game ? JSON.parse(JSON.stringify(game)) : {
    id: '', title: '', exePath: '', workingDir: '', arguments: '', iconUrl: '', posterUrl: '', bannerUrl: '',
    altExePath: '', altWorkingDir: '', altArguments: '', altRunAsAdmin: false, exeLabel: '', altExeLabel: '',
    genre: '', developer: '', publisher: '', releaseDate: '', description: '',
    playCount: 0, isFavorite: false, isTrending: false, isGameOfDay: false,
    displayOrder: state.games.length + 1, runAsAdmin: false, isWebUrl: false, savePaths: [], categories: []
  };
  const box = $('#modalBox');
  box.innerHTML = '';

  const art = h('div', { class: 'media-thumb', style: 'width:74px;height:74px' },
    (g.posterUrl || g.iconUrl) ? h('img', { src: m(g.posterUrl || g.iconUrl) }) : 'Sin arte');
  const bannerArt = h('div', { class: 'media-thumb', style: 'width:150px;height:64px' },
    g.bannerUrl ? h('img', { src: m(g.bannerUrl), style: 'width:100%;height:100%;object-fit:cover' }) : 'Sin banner');

  function setBanner(rel) {
    if (!rel) return;
    g.bannerUrl = rel;
    renderEditorBanner();
    markDirty();
  }
  function renderEditorBanner() {
    bannerArt.innerHTML = '';
    if (g.bannerUrl) bannerArt.appendChild(h('img', { src: m(g.bannerUrl), style: 'width:100%;height:100%;object-fit:cover' }));
    else bannerArt.appendChild(document.createTextNode('Sin banner'));
  }
  const titleInput = textInput(g.title, (v) => (g.title = v));

  const browse = async () => {
    const picked = await appApi.pickExe();
    if (!picked) return;
    let target = picked;
    if (/\.lnk$/i.test(picked)) {
      const res = await appApi.resolveShortcut(picked);
      if (res && res.target) { target = res.target; if (!g.title) g.title = res.target.split(/[\\/]/).pop().replace(/\.exe$/i, ''); }
    }
    g.exePath = target;
    if (!g.title) g.title = target.split(/[\\/]/).pop().replace(/\.exe$/i, '');
    const icon = await appApi.extractIcon(target);
    if (icon) g.iconUrl = icon;
    renderEditorArt();
    box.querySelector('#gTitle').value = g.title;
    box.querySelector('#gPath').value = g.exePath;
  };

  const browseAlt = async () => {
    const picked = await appApi.pickExe();
    if (!picked) return;
    let target = picked;
    if (/\.lnk$/i.test(picked)) {
      const res = await appApi.resolveShortcut(picked);
      if (res && res.target) target = res.target;
    }
    g.altExePath = target;
    box.querySelector('#gAltPath').value = g.altExePath;
    markDirty();
  };

  function renderEditorArt() {
    art.innerHTML = '';
    if (g.posterUrl || g.iconUrl) art.appendChild(h('img', { src: m(g.posterUrl || g.iconUrl) }));
    else art.appendChild(document.createTextNode('Sin arte'));
    renderEditorBanner();
  }

  const pathEntries = (g.savePaths || []).map((e) => (typeof e === 'string' ? { path: e, mode: 'auto' } : { path: e.path || '', mode: e.mode || 'auto' }));
  const savePathsBox = h('div', { class: 'list' });
  function syncSavePaths() {
    g.savePaths = pathEntries
      .filter((e) => String(e.path || '').trim())
      .map((e) => ({ path: String(e.path).trim(), mode: e.mode || 'auto' }));
  }
  function renderPathRows() {
    savePathsBox.innerHTML = '';
    if (!pathEntries.length) {
      savePathsBox.appendChild(h('div', { class: 'hint' }, 'Sin rutas todavía. Agrega una carpeta o un archivo abajo.'));
    }
    pathEntries.forEach((entry, idx) => {
      const input = textInput(entry.path, (v) => {
        entry.path = v;
        syncSavePaths();
      });
      input.style.flex = '1';
      const mode = selectInput(entry.mode, [
        ['auto', 'Automático (carpeta = enlace, archivo = copia)'],
        ['blob', 'Blob (copia comprimida)'],
        ['link', 'Enlace simbólico (carpeta, local o red)'],
        ['copy', 'Copia normal (archivo o carpeta)']
      ], (v) => {
        entry.mode = v;
        syncSavePaths();
      });
      const del = h('button', { class: 'btn sm danger', onclick: () => {
        pathEntries.splice(idx, 1);
        syncSavePaths();
        renderPathRows();
      } }, 'Quitar');
      savePathsBox.appendChild(h('div', { class: 'row' }, h('div', { class: 'r-main' }, input), mode, del));
    });
  }

  const release = textInput(g.releaseDate, (v) => (g.releaseDate = v), { placeholder: 'YYYY-MM-DD' });
  const desc = h('textarea');
  desc.value = g.description || '';
  desc.addEventListener('input', () => (g.description = desc.value));

  box.appendChild(h('h3', null, isNew ? 'Agregar juego' : 'Editar juego'));
  const two = (...nodes) => h('div', { class: 'grid2' }, ...nodes);
  box.appendChild(two(
    h('label', { class: 'field' }, h('span', null, 'Título'), (() => { titleInput.id = 'gTitle'; return titleInput; })()),
    h('label', { class: 'field' }, h('span', null, 'Genero'), textInput(g.genre, (v) => (g.genre = v)))
  ));
  box.appendChild(h('div', { class: 'field' }, h('span', null, 'Ejecutable principal'),
    h('div', { style: 'display:flex;gap:8px' },
      (() => { const i = textInput(g.exePath, (v) => (g.exePath = v)); i.id = 'gPath'; return i; })(),
      h('button', { class: 'btn', onclick: browse }, 'Buscar...')
    ),
    h('small', { style: 'color:var(--muted)' }, 'Opcional: puedes guardar sin ejecutable y asignarlo después.'),

    h('label', { class: 'field' }, h('span', null, 'Etiqueta del ejecutable principal'), textInput(g.exeLabel, (v) => (g.exeLabel = v), { placeholder: 'Principal' })),
    two(
      h('label', { class: 'field' }, h('span', null, 'Carpeta de trabajo'), textInput(g.workingDir, (v) => (g.workingDir = v))),
      h('label', { class: 'field' }, h('span', null, 'Argumentos'), textInput(g.arguments, (v) => (g.arguments = v)))
    ),
    checkInput('Ejecutar como administrador', g.runAsAdmin, (v) => (g.runAsAdmin = v)),
    h('h3', { style: 'margin:18px 0 8px' }, 'Segundo ejecutable (opcional)'),
    h('div', { style: 'display:flex;gap:8px' },
      (() => { const i = textInput(g.altExePath, (v) => (g.altExePath = v)); i.id = 'gAltPath'; return i; })(),
      h('button', { class: 'btn', onclick: browseAlt }, 'Buscar...'),
      g.altExePath ? h('button', { class: 'btn ghost', onclick: () => { g.altExePath = ''; g.altWorkingDir = ''; g.altArguments = ''; g.altRunAsAdmin = false; markDirty(); closeModal(); openGameEditor(g, isNew); } }, 'Quitar') : null
    ),
    h('small', { style: 'color:var(--muted)' }, 'Si configuras dos ejecutables, al abrir el juego saldrá un menú para elegir cuál usar.'),
    h('label', { class: 'field' }, h('span', null, 'Etiqueta del segundo ejecutable'), textInput(g.altExeLabel, (v) => (g.altExeLabel = v), { placeholder: 'Secundario' })),
    two(
      h('label', { class: 'field' }, h('span', null, 'Carpeta de trabajo del segundo ejecutable'), textInput(g.altWorkingDir, (v) => (g.altWorkingDir = v))),
      h('label', { class: 'field' }, h('span', null, 'Argumentos del segundo ejecutable'), textInput(g.altArguments, (v) => (g.altArguments = v)))
    ),
    checkInput('Ejecutar segundo ejecutable como administrador', g.altRunAsAdmin, (v) => (g.altRunAsAdmin = v)),
    h('h3', { style: 'margin:18px 0 8px' }, 'Arte del juego'),
    h('div', { style: 'display:flex;gap:8px;margin-top:8px;align-items:center;flex-wrap:wrap' }, art,
      h('button', { class: 'btn sm', onclick: async () => { const rel = await appApi.pickImage('posters', false); if (rel) { g.posterUrl = rel; renderEditorArt(); } } }, 'Poster'),
      h('button', { class: 'btn sm', onclick: async () => { const rel = await appApi.pickImage('icons', false); if (rel) { g.iconUrl = rel; renderEditorArt(); } } }, 'Icono'),
      h('button', { class: 'btn sm ghost', onclick: async () => { if (g.exePath) { const rel = await appApi.extractIcon(g.exePath); if (rel) { g.iconUrl = rel; renderEditorArt(); } } } }, 'Extraer icono del exe'),
      h('button', { class: 'btn sm ghost', onclick: async () => {
        const url = await appPrompt('Pega la URL de la carátula (JPG, PNG o WEBP):', '');
        if (!url) return;
        const rel = await appApi.downloadImage(url, 'posters');
        if (rel) { g.posterUrl = rel; renderEditorArt(); markDirty(); }
        else toast('No se pudo descargar esa imagen.', true);
      } }, 'Carátula desde URL')
    ),
    h('div', { class: 'field', style: 'margin-top:10px' },
      h('span', null, 'Banner del juego'),
      h('div', { class: 'media-row' },
        bannerArt,
        h('button', { class: 'btn sm', onclick: async () => { const rel = await appApi.pickImage('wallpapers', false); if (rel) setBanner(rel); } }, 'Banner'),
        h('button', { class: 'btn sm ghost', onclick: async () => {
          const url = await appPrompt('Pega la URL del banner horizontal (JPG, PNG o WEBP):', '');
          if (!url) return;
          const rel = await appApi.downloadImage(url, 'wallpapers');
          if (rel) setBanner(rel);
          else toast('No se pudo descargar ese banner.', true);
        } }, 'Banner desde URL'),
        h('button', { class: 'btn sm ghost', onclick: async () => {
          if (!g.title || !g.title.trim()) { toast('Escribe el título del juego primero.', true); return; }
          const cover = await appApi.catalogBanner(g.title, '');
          if (!cover || !cover.url) { toast('SteamGridDB no devolvió un banner.', true); return; }
          const local = await appApi.downloadImage(cover.url, 'wallpapers');
          if (!local) { toast('No se pudo descargar el banner.', true); return; }
          setBanner(local);
          toast('Banner actualizado desde SteamGridDB.');
        } }, 'Banner SteamGridDB')
      )
    ),
    h('div', { style: 'display:flex;gap:8px;margin-top:8px;flex-wrap:wrap' },
      h('button', { class: 'btn sm', onclick: async () => {
        if (!g.title || !g.title.trim()) { toast('Escribe el título del juego primero.', true); return; }
        const r = await appApi.metadataLookup(g.title);
        if (!r || !r.ok) { toast((r && r.error) || 'No se encontró información en Steam.', true); return; }
        const pct = Math.round((Number(r.score) || 0) * 100);
        const autoApply = r.cached === true || Number(r.score) >= 0.8;
        if (!autoApply && !(await appConfirm('Se encontró "' + r.matchedName + '" en Steam (' + pct + '%).\n\n¿Usar su carátula e información?'))) return;
        if (r.posterUrl) g.posterUrl = r.posterUrl;
        if (r.bannerUrl) g.bannerUrl = r.bannerUrl;
        if (r.description) g.description = r.description;
        if (r.developer) g.developer = r.developer;
        if (r.publisher) g.publisher = r.publisher;
        if (r.releaseDate) g.releaseDate = r.releaseDate;
        if (r.genre) g.genre = r.genre;
        markDirty();
        closeModal();
        openGameEditor(g, isNew);
        toast('Juego actualizado desde Steam.');
      } }, 'Buscar en Steam'),
      h('button', { class: 'btn sm', onclick: async () => {
        if (!g.title || !g.title.trim()) { toast('Escribe el título del juego primero.', true); return; }
        toast('Buscando carátula en SteamGridDB...');
        const cover = await appApi.catalogCover(g.title, g.posterUrl || '');
        if (!cover || !cover.url) { toast('SteamGridDB no devolvió una carátula.', true); return; }
        const local = await appApi.downloadImage(cover.url, 'posters');
        if (!local) { toast('No se pudo descargar la carátula.', true); return; }
        g.posterUrl = local;
        renderEditorArt();
        markDirty();
        toast('Carátula actualizada desde SteamGridDB.');
      } }, 'Buscar carátula en SteamGridDB'),
      h('button', { class: 'btn sm', onclick: async () => {
        if (!g.title || !g.title.trim()) { toast('Escribe el título del juego primero.', true); return; }
        toast('Buscando banner en SteamGridDB...');
        const cover = await appApi.catalogBanner(g.title, '');
        if (!cover || !cover.url) { toast('SteamGridDB no devolvió un banner.', true); return; }
        const local = await appApi.downloadImage(cover.url, 'wallpapers');
        if (!local) { toast('No se pudo descargar el banner.', true); return; }
        setBanner(local);
        toast('Banner actualizado desde SteamGridDB.');
      } }, 'Buscar banner en SteamGridDB'),
      h('small', { style: 'color:var(--muted)' }, 'Steam: carátula, descripción, estudio, distribuidor, fecha y género. SteamGridDB: carátula vertical y banner.')
    )
  ));
  box.appendChild(two(
    h('label', { class: 'field' }, h('span', null, 'Desarrollador'), textInput(g.developer, (v) => (g.developer = v))),
    h('label', { class: 'field' }, h('span', null, 'Distribuidor'), textInput(g.publisher, (v) => (g.publisher = v)))
  ));
  box.appendChild(two(
    h('label', { class: 'field' }, h('span', null, 'Fecha de lanzamiento'), release),
    h('label', { class: 'field' }, h('span', null, 'Orden en la biblioteca'), textInput(g.displayOrder, (v) => (g.displayOrder = Number(v) || 0), { type: 'number' }))
  ));
  box.appendChild(h('label', { class: 'field' }, h('span', null, 'Descripción'), desc));
  if (libCategories().length) {
    const catGrid = h('div', { class: 'grid2' });
    libCategories().slice().sort((a, b) => (a.order || 0) - (b.order || 0)).forEach((cat) => {
      catGrid.appendChild(checkInput(cat.name, (g.categories || []).includes(cat.id), (v) => {
        g.categories = g.categories || [];
        if (v && !g.categories.includes(cat.id)) g.categories.push(cat.id);
        if (!v) g.categories = g.categories.filter((x) => x !== cat.id);
      }));
    });
    box.appendChild(h('div', { class: 'field' }, h('span', null, 'Categorias de la biblioteca'), catGrid));
  }
  box.appendChild(h('div', { class: 'grid2' },
    checkInput('Destacado (trending)', g.isTrending, (v) => (g.isTrending = v)),
    checkInput('Favorito', g.isFavorite, (v) => (g.isFavorite = v)),
    checkInput('Juego del dia', g.isGameOfDay, (v) => (g.isGameOfDay = v))
  ));
  const savePathsInfo = h('div', { class: 'hint', style: 'margin-top:6px' });
  const addFileBtn = h('button', { class: 'btn sm', onclick: async () => {
    const files = await appApi.pickSaveFiles();
    if (!files || !files.length) return;
    files.forEach((f) => {
      if (!pathEntries.some((e) => e.path === f)) pathEntries.push({ path: f, mode: 'auto' });
    });
    syncSavePaths();
    renderPathRows();
  } }, 'Agregar archivo...');
  const addFolderBtn = h('button', { class: 'btn sm', onclick: async () => {
    const folder = await appApi.pickFolder();
    if (!folder) return;
    if (!pathEntries.some((e) => e.path === folder)) pathEntries.push({ path: folder, mode: 'auto' });
    syncSavePaths();
    renderPathRows();
  } }, 'Agregar carpeta...');
  const addManualBtn = h('button', { class: 'btn sm ghost', onclick: () => {
    pathEntries.push({ path: '', mode: 'auto' });
    renderPathRows();
  } }, '+ Ruta manual');
  const checkPathsBtn = h('button', { class: 'btn sm', onclick: async () => {
    const tmp = Object.assign({}, g, { savePaths: pathEntries.map((e) => ({ path: e.path, mode: e.mode })) });
    const res = await appApi.playerInspectPaths(tmp);
    savePathsInfo.innerHTML = '';
    if (!res || !res.length) { savePathsInfo.textContent = 'No hay rutas escritas.'; return; }
    res.forEach((r) => {
      const label = r.exists ? (r.kind === 'file' ? 'archivo' : 'carpeta') : 'no existe';
      const modeLabel = r.mode === 'link' ? 'enlace simbólico' : (r.mode === 'blob' ? 'blob' : 'copia');
      savePathsInfo.appendChild(h('div', { style: 'margin-top:4px;color:' + (r.exists ? '#2ea043' : '#e5534b') },
        `${r.exists ? '✔' : '✖'} ${r.raw} → ${r.expanded || '(vacío)'} (${label}${r.exists ? `, ${r.files} archivo(s)` : ''}, modo: ${modeLabel})`));
    });
  } }, 'Comprobar rutas');
  renderPathRows();
  box.appendChild(h('label', { class: 'field' }, h('span', null, 'Rutas de guardado (carpetas y archivos)'),
    savePathsBox,
    h('small', null, 'Tokens: %APPDATA%, %LOCALAPPDATA%, %DOCUMENTS%, %USERPROFILE%, %PUBLIC%, %PROGRAMDATA%, %SAVEDGAMES%. Modos: Automático (carpeta = enlace, archivo = copia), Blob (copia comprimida), Enlace simbólico y Copia normal.'),
    h('div', { style: 'margin-top:8px;display:flex;gap:10px;align-items:flex-start;flex-wrap:wrap' }, addFileBtn, addFolderBtn, addManualBtn, checkPathsBtn),
    savePathsInfo));

  box.appendChild(h('div', { style: 'margin-top:14px;border-top:1px solid rgba(255,255,255,.08);padding-top:12px' },
    checkInput('Usar splash propio para este juego', !!g.enableCustomSplash, (v) => {
      g.enableCustomSplash = v;
      markDirty();
      closeModal();
      openGameEditor(g, isNew);
    }),
    g.enableCustomSplash ? h('div', null,
      h('div', { class: 'grid2' },
        field('Segundos del splash', textInput(g.customSplashDuration == null ? 3 : g.customSplashDuration, (v) => (g.customSplashDuration = Number(v) || 0), { type: 'number', min: 0, max: 30 })),
        field('Título del splash', textInput(g.customSplashTitle || '', (v) => (g.customSplashTitle = v), { placeholder: 'Vacío = título del juego' }))
      ),
      h('div', { style: 'display:flex;gap:10px;align-items:center;margin-top:10px;flex-wrap:wrap' },
        g.customSplashUrl ? h('img', { src: m(g.customSplashUrl), alt: '', style: 'height:60px;border-radius:8px;border:1px solid rgba(255,255,255,.12)' }) : null,
        h('button', { class: 'btn sm', onclick: async () => {
          const rel = await appApi.pickImage('wallpapers', false);
          if (rel) { g.customSplashUrl = rel; markDirty(); closeModal(); openGameEditor(g, isNew); }
        } }, 'Elegir imagen'),
        g.customSplashUrl ? h('button', { class: 'btn sm ghost', onclick: () => { g.customSplashUrl = ''; markDirty(); closeModal(); openGameEditor(g, isNew); } }, 'Quitar imagen') : null
      ),
      h('small', null, 'Si no eliges imagen se usa el póster del juego. El splash global está en Pantalla y diseño.')) : null
  ));

  const actions = h('div', { class: 'modal-actions' },
    h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancelar'),
    h('button', { class: 'btn primary', onclick: () => {
      if (!g.title || !g.title.trim()) { toast('El título es obligatorio.', true); return; }
      // El ejecutable es opcional: se puede guardar la ficha/carátula y asignarlo después.
      g.exePath = (g.exePath || '').trim();
      g.altExePath = (g.altExePath || '').trim();
      g.altWorkingDir = (g.altWorkingDir || '').trim();
      g.altArguments = (g.altArguments || '').trim();
      if (isNew) {
        g.id = 'game-' + Date.now().toString(36);
        state.games.push(g);
      } else {
        const idx = state.games.findIndex((x) => x.id === g.id);
        if (idx >= 0) state.games[idx] = g;
      }
      markDirty(); closeModal(); render();
    } }, isNew ? 'Agregar' : 'Guardar'));
  box.appendChild(actions);
  $('#modal').classList.remove('hidden');
  // Prefetch silencioso: al abrir el editor se consulta/cachea en segundo plano
  if (g.title && g.title.trim().length > 1) {
    setTimeout(() => { appApi.metadataLookup(g.title).catch(() => {}); }, 500);
  }
}

function dropBaseName(p) { return String(p || '').split(/[\\/]/).pop() || ''; }
function dropDirName(p) { return String(p || '').replace(/[\\/][^\\/]+$/, ''); }
function dropTitle(p) { return dropBaseName(p).replace(/\.[^.]+$/, ''); }

function inferDropTarget() {
  if (state.tab === 'quickapps') return { kind: 'quick' };
  if (state.tab === 'library') return { kind: 'game', categoryId: null };
  return null;
}

function wireDropZone(el, target) {
  if (!el) return;
  el.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    el.classList.add('drag-over');
    state.dropTarget = target;
  });
  el.addEventListener('dragleave', () => el.classList.remove('drag-over'));
  el.addEventListener('drop', (e) => {
    if (!e.dataTransfer) return;
    e.preventDefault();
    el.classList.remove('drag-over');
    state.dropTarget = target;
    const files = Array.from(e.dataTransfer.files || []);
    try {
      if (files.length && window.chrome && window.chrome.webview && window.chrome.webview.postMessageWithAdditionalObjects) {
        window.chrome.webview.postMessageWithAdditionalObjects({ __dropFiles: true, target: target }, files);
        return;
      }
    } catch (x) { }
    const paths = files.map((f) => f.path).filter(Boolean);
    if (paths.length) processDroppedPaths(paths, target);
    else state.waitingDropTarget = target;
  });
  if (el.classList.contains('drop-zone')) {
    el.title = 'También puedes hacer clic para elegir un archivo';
    el.addEventListener('click', async () => {
      const picked = await appApi.pickExe();
      if (picked) processDroppedPaths([picked], target);
    });
  }
}

function ensureDropListener() {
  if (state._dropListenerReady) return;
  state._dropListenerReady = true;
  document.addEventListener('dragover', (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault();
  });
  document.addEventListener('drop', (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault();
  });
  if (window.chrome && window.chrome.webview) {
    window.chrome.webview.addEventListener('message', (ev) => {
      const d = ev.data || {};
      if (d.__event !== 'files:dropped') return;
      const target = d.target || state.waitingDropTarget || state.dropTarget || inferDropTarget();
      state.waitingDropTarget = null;
      processDroppedPaths(d.paths || [], target);
    });
  }
}

async function addQuickFromPath(path) {
  let target = path;
  let display = dropBaseName(path);
  if (/\.lnk$/i.test(path)) {
    try {
      const r = await appApi.resolveShortcut(path);
      if (r && r.target) { target = r.target; display = dropBaseName(target); }
    } catch (e) { }
  }
  if (state.quickApps.some((a) => String(a.target || '').toLowerCase() === target.toLowerCase())) return false;
  let icon = '';
  try { icon = await appApi.extractIcon(path); } catch (e) { }
  if (!icon && target !== path) { try { icon = await appApi.extractIcon(target); } catch (e) { } }
  const maxOrder = state.quickApps.reduce((m, a) => Math.max(m, Number(a.displayOrder) || 0), 0);
  state.quickApps.push({
    id: 'app-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 9000 + 1000),
    name: dropTitle(display) || 'Acceso',
    target: target,
    arguments: '',
    iconUrl: icon || '',
    displayOrder: maxOrder + 1,
    isWebUrl: false
  });
  return true;
}

async function addGameFromPath(path, categoryId) {
  let target = path;
  let display = dropBaseName(path);
  if (/\.lnk$/i.test(path)) {
    try {
      const r = await appApi.resolveShortcut(path);
      if (r && r.target) { target = r.target; display = dropBaseName(target); }
    } catch (e) { }
  }
  if (state.games.some((g) => String(g.exePath || '').toLowerCase() === target.toLowerCase())) return null;
  const title = dropTitle(display) || 'Juego';
  let icon = '';
  try { icon = await appApi.extractIcon(path); } catch (e) { }
  if (!icon && target !== path) { try { icon = await appApi.extractIcon(target); } catch (e) { } }
  const maxOrder = state.games.reduce((m, g) => Math.max(m, Number(g.displayOrder) || 0), 0);
  const game = {
    id: 'game-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 9000 + 1000),
    title: title,
    exePath: target,
    workingDir: dropDirName(target),
    arguments: '',
    iconUrl: icon || '',
    posterUrl: '',
    bannerUrl: '',
    altExePath: '', altWorkingDir: '', altArguments: '', altRunAsAdmin: false, exeLabel: '', altExeLabel: '',
    genre: '', developer: '', publisher: '', releaseDate: '', description: '',
    playCount: 0,
    isFavorite: false,
    isTrending: false,
    isGameOfDay: false,
    displayOrder: maxOrder + 1,
    runAsAdmin: false,
    isWebUrl: false,
    savePaths: [],
    categories: categoryId ? [categoryId] : []
  };
  state.games.push(game);
  return game;
}

async function enrichDroppedGame(game) {
  if (!game) return;
  try {
    const meta = await appApi.metadataLookup(game.title || '');
    if (!meta || !meta.ok) return;
    if (meta.matchedName) game.title = meta.matchedName;
    if (meta.posterUrl) game.posterUrl = meta.posterUrl;
    if (meta.bannerUrl) game.bannerUrl = meta.bannerUrl;
    if (!game.posterUrl) {
      try {
        const cover = await appApi.catalogCover(game.title || meta.matchedName || '', '');
        if (cover && cover.url) {
          const local = await appApi.downloadImage(cover.url, 'posters');
          if (local) game.posterUrl = local;
        }
      } catch (e) { }
    }
    if (!game.bannerUrl) {
      try {
        const cover = await appApi.catalogBanner(game.title || '', '');
        if (cover && cover.url) {
          const local = await appApi.downloadImage(cover.url, 'wallpapers');
          if (local) game.bannerUrl = local;
        }
      } catch (e) { }
    }
    if (meta.description) game.description = meta.description;
    if (meta.developer) game.developer = meta.developer;
    if (meta.publisher) game.publisher = meta.publisher;
    if (meta.releaseDate) game.releaseDate = meta.releaseDate;
    if (meta.genre) game.genre = meta.genre;
    markDirty();
    render();
    try { await saveData(false); } catch (e) { }
    toast('Carátula e información actualizadas: ' + game.title);
  } catch (e) { }
}

async function processDroppedPaths(paths, target) {
  const list = Array.from(new Set((paths || []).filter(Boolean)));
  if (!list.length) return;
  const key = list.join('|') + '@' + JSON.stringify(target || {});
  const now = Date.now();
  if (state._lastDropKey === key && now - (state._lastDropAt || 0) < 1200) return;
  state._lastDropKey = key;
  state._lastDropAt = now;
  ensureDropListener();
  const t = target || inferDropTarget();
  if (!t) { toast('Abre Biblioteca o Accesos rápidos para arrastrar archivos.', true); return; }
  let added = 0;
  let skipped = 0;
  const droppedGames = [];
  for (const path of list) {
    if (!/\.(exe|lnk|bat|cmd|url)$/i.test(path)) { skipped++; continue; }
    if (t.kind === 'quick') {
      if (await addQuickFromPath(path)) added++; else skipped++;
    } else {
      const game = await addGameFromPath(path, t.categoryId || null);
      if (game) { added++; droppedGames.push(game); } else skipped++;
    }
    toast('Procesando: ' + dropBaseName(path));
  }
  if (added) {
    markDirty();
    render();
    try { await saveData(false); } catch (e) { }
    toast(added + ' agregado(s)' + (skipped ? ', ' + skipped + ' omitido(s).' : '.'));
    for (const game of droppedGames) enrichDroppedGame(game);
  } else {
    toast(skipped ? 'No se agregó nada: archivos no válidos o ya existentes.' : 'No se encontraron archivos.', true);
  }
}

/* ---------- accesos rápidos ---------- */
function renderQuickApps() {
  const content = $('#content');
  const list = h('div', { class: 'list' });
  state.quickApps
    .slice()
    .sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0))
    .forEach((app) => {
      const art = h('div', { class: 'r-art' });
      if (app.iconUrl) art.appendChild(h('img', { src: m(app.iconUrl), alt: '', loading: 'lazy' }));
      else art.appendChild(document.createTextNode(app.shortLabel || String(app.name || '?')[0]));
      list.appendChild(h('div', { class: 'row' }, art,
        h('div', { class: 'r-main' },
          h('div', { class: 'r-title' }, app.name || 'Sin nombre'),
          h('div', { class: 'r-sub' }, app.target || ''),
          h('div', { class: 'flags' },
            h('span', { class: 'flag' + (app.isWebUrl ? ' on' : '') }, app.isWebUrl ? 'web' : 'programa'),
            h('span', { class: 'flag' }, 'orden ' + (app.displayOrder || 0))
          )
        ),
        h('div', { class: 'r-actions' },
          h('button', { class: 'btn sm ghost', onclick: () => openQuickAppEditor(app) }, 'Editar'),
          h('button', { class: 'btn sm danger', onclick: async () => { if (await appConfirm('¿Eliminar este acceso?')) { state.quickApps = state.quickApps.filter((x) => x.id !== app.id); markDirty(); render(); } } }, 'Eliminar')
        )
      ));
    });
  if (!state.quickApps.length) list.appendChild(h('div', { class: 'hint' }, 'Sin accesos rápidos.'));
  content.appendChild(h('div', { class: 'section' },
    h('div', { class: 'card' },
      h('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:12px' },
        h('h2', { style: 'margin:0' }, 'Accesos rápidos'),
        h('button', { class: 'btn primary', onclick: () => openQuickAppEditor(null) }, '+ Agregar acceso')
      ),
      (() => {
        const zone = h('div', { class: 'drop-zone' }, 'Arrastra aquí uno o varios .exe o .lnk');
        wireDropZone(zone, { kind: 'quick' });
        return zone;
      })(),
      list
    )
  ));
}

function openQuickAppEditor(app) {
  const isNew = !app;
  const a = app ? JSON.parse(JSON.stringify(app)) : { id: '', name: '', shortLabel: '', target: '', arguments: '', iconUrl: '', isWebUrl: false, displayOrder: state.quickApps.length + 1, group: 'apps' };
  const box = $('#modalBox');
  box.innerHTML = '';
  const icon = h('div', { class: 'media-thumb' }, a.iconUrl ? h('img', { src: m(a.iconUrl) }) : 'Sin icono');
  const refreshIcon = () => { icon.innerHTML = ''; if (a.iconUrl) icon.appendChild(h('img', { src: m(a.iconUrl) })); else icon.textContent = 'Sin icono'; };

  box.appendChild(h('h3', null, isNew ? 'Agregar acceso rapido' : 'Editar acceso rapido'));
  box.appendChild(h('div', { class: 'grid2' },
    h('label', { class: 'field' }, h('span', null, 'Nombre'), textInput(a.name, (v) => (a.name = v))),
    h('label', { class: 'field' }, h('span', null, 'Etiqueta corta'), textInput(a.shortLabel, (v) => (a.shortLabel = v)))
  ));
  box.appendChild(h('div', { class: 'field' }, h('span', null, 'Destino (URL o ejecutable)'),
    h('div', { style: 'display:flex;gap:8px' },
      textInput(a.target, (v) => (a.target = v)),
      h('button', { class: 'btn', onclick: async () => { const p = await appApi.pickExe(); if (p) { a.target = p; box.querySelectorAll('input')[2].value = p; } } }, 'Buscar...')
    )
  ));
  box.appendChild(h('div', { class: 'grid2' },
    h('label', { class: 'field' }, h('span', null, 'Argumentos'), textInput(a.arguments, (v) => (a.arguments = v))),
    h('label', { class: 'field' }, h('span', null, 'Orden'), textInput(a.displayOrder, (v) => (a.displayOrder = Number(v) || 0), { type: 'number' }))
  ));
  box.appendChild(h('div', { class: 'media-row' }, icon,
    h('button', { class: 'btn sm', onclick: async () => { const rel = await appApi.pickImage('icons', false); if (rel) { a.iconUrl = rel; refreshIcon(); } } }, 'Elegir icono'),
    h('button', { class: 'btn sm', onclick: async () => { if (a.target && !a.isWebUrl) { const rel = await appApi.extractIcon(a.target); if (rel) { a.iconUrl = rel; refreshIcon(); } } } }, 'Extraer del exe'),
    h('button', { class: 'btn sm ghost', onclick: async () => {
      const url = (a.target || '').trim();
      if (!url) { toast('Escribe la URL primero.', true); return; }
      const rel = await appApi.fetchWebIcon(url);
      if (rel) { a.iconUrl = rel; refreshIcon(); markDirty(); }
      else toast('No se encontró un icono en esa web.', true);
    } }, 'Icono desde web')
  ));
  box.appendChild(checkInput('Es una URL web', a.isWebUrl, (v) => (a.isWebUrl = v)));
  box.appendChild(h('div', { class: 'modal-actions' },
    h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancelar'),
    h('button', { class: 'btn primary', onclick: () => {
      if (!a.name || !a.target) { toast('Nombre y destino son obligatorios.', true); return; }
      if (isNew) { a.id = 'qa-' + Date.now().toString(36); state.quickApps.push(a); }
      else { const i = state.quickApps.findIndex((x) => x.id === a.id); if (i >= 0) state.quickApps[i] = a; }
      markDirty(); closeModal(); render();
    } }, isNew ? 'Agregar' : 'Guardar')
  ));
  $('#modal').classList.remove('hidden');
}

/* ---------- jugadores ---------- */
async function renderPlayers() {
  const content = $('#content');
  const accounts = await appApi.playerList();
  const list = h('div', { class: 'list' });
  accounts.forEach((acc) => {
    list.appendChild(h('div', { class: 'row' },
      h('div', { class: 'r-art' }, String(acc.username)[0].toUpperCase()),
      h('div', { class: 'r-main' },
        h('div', { class: 'r-title' }, acc.username),
        h('div', { class: 'r-sub' }, `${Math.round((acc.playSeconds || 0) / 60)} min jugados | ${acc.trackedGames} juegos seguidos | ultimo acceso: ${acc.lastLogin ? new Date(acc.lastLogin).toLocaleString() : 'nunca'}`)
      ),
      h('div', { class: 'r-actions' },
        h('button', { class: 'btn sm danger', onclick: async () => { if (await appConfirm('¿Eliminar la cuenta ' + acc.username + '?')) { await appApi.playerRemove(acc.username); toast('Cuenta eliminada.'); render(); } } }, 'Eliminar')
      )
    ));
  });
  if (!accounts.length) list.appendChild(h('div', { class: 'hint' }, 'No hay cuentas de jugador creadas. Los jugadores pueden crear la suya desde el menú.'));
  const user = h('input', { type: 'text', placeholder: 'Usuario' });
  const pass = h('input', { type: 'password', placeholder: 'Contrasena' });
  content.appendChild(h('div', { class: 'section' },
    h('div', { class: 'card' },
      h('h2', null, 'Cuentas de jugador'),
      h('div', { class: 'hint', style: 'margin-bottom:12px' }, 'Las cuentas guardan tiempo jugado, juegos seguidos y partidas guardadas en data/players.'),
      list
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Crear cuenta manualmente'),
      h('div', { class: 'grid2' }, user, pass),
      h('div', { style: 'margin-top:12px' },
        h('button', { class: 'btn primary', onclick: async () => {
          const res = await appApi.playerSignup(user.value.trim(), pass.value);
          if (!res.ok) { toast(res.error || 'Error', true); return; }
          toast('Cuenta creada.'); user.value = ''; pass.value = ''; render();
        } }, 'Crear cuenta')
      )
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Cambiar contraseña de una cuenta'),
      h('div', { class: 'grid2' },
        selectInput(accounts[0] ? accounts[0].username : '', accounts.map((a) => [a.username, a.username]), () => {}),
        (() => { const p = h('input', { type: 'password', placeholder: 'Nueva contraseña' }); return p; })()
      ),
      h('div', { style: 'margin-top:12px;display:flex;gap:10px;align-items:center' },
        h('button', { class: 'btn', onclick: async (ev) => {
          const card = ev.target.closest('.card');
          const sel = card.querySelector('select');
          const inp = card.querySelector('input[type=password]');
          if (!sel || !sel.value) { toast('No hay cuentas para cambiar.', true); return; }
          const r = await appApi.playerResetPassword(sel.value, inp.value);
          if (!r || !r.ok) { toast((r && r.error) || 'No se pudo cambiar.', true); return; }
          inp.value = '';
          toast('Contraseña cambiada para ' + sel.value + '.');
        } }, 'Cambiar contraseña'),
        h('small', null, 'Útil si un jugador olvidó su contraseña.')
      )
    )
  ));
}

/* ---------- guardado y carga ---------- */
async function renderSaveLoad() {
  const content = $('#content');
  const s = state.shop;
  const ps = s.playerSaves || (s.playerSaves = {
    enabled: false, root: '', autoSave: true, liveSave: true, autoCaptureMinutes: 10,
    maxSnapshots: 5, deleteSavesAfterDays: 0, syncScope: 'played', allowSignUp: true,
    keepSignedIn: true, requireLoginToLaunch: false, stationSaves: false,
    placement: 'brand', style: 'default'
  });
  const gamesWithSaves = state.games.filter((g) => (g.savePaths || []).length > 0);
  const stations = await appApi.playerStations().catch(() => []);

  const rootInput = textInput(ps.root || '', (v) => (ps.root = v));
  rootInput.placeholder = '\\\\SERVIDOR\\RAPlayers  (vacío = data/saved-games)';

  content.appendChild(h('div', { class: 'section' },
    h('div', { class: 'card' },
      h('h2', null, 'Guardado y carga (Save and Load)'),
      checkInput('Activar Guardado y carga', !!ps.enabled, (v) => { ps.enabled = v; markDirty(); render(); }),
      h('div', { class: 'hint' }, 'Muestra el botón GUARDAR Y CARGAR en el menú del jugador y permite guardar/restaurar partidas por juego.'),
      h('div', { class: 'grid2' },
        field('Carpeta donde se guardan las partidas', rootInput,
          'Puede ser una ruta de red (\\\\SERVIDOR\\RAPlayers) accesible desde todas las PC. Vacío = data/saved-games.'),
        h('div', { style: 'align-self:end;padding-bottom:6px;display:flex;gap:8px;flex-wrap:wrap' },
          h('button', { class: 'btn', onclick: async () => {
            const folder = await appApi.pickFolder();
            if (folder) { ps.root = folder; markDirty(); render(); }
          } }, 'Elegir carpeta'),
          h('button', { class: 'btn ghost', onclick: async () => {
            const r = await appApi.playerTestRoot();
            if (r && r.ok) toast('Carpeta correcta: ' + r.path);
            else toast('No se puede escribir en la carpeta: ' + ((r && (r.error || r.path)) || 'error'), true);
          } }, 'Probar carpeta'))
      ),
      h('div', { class: 'hint', style: 'margin-top:10px' },
        `${gamesWithSaves.length} de ${state.games.length} juegos tienen rutas de guardado configuradas. Se asignan en Biblioteca de juegos → editar juego → Rutas de guardado.`)
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Guardado automático'),
      checkInput('Guardar automáticamente', ps.autoSave !== false, (v) => { ps.autoSave = v; markDirty(); render(); }),
      h('div', { class: 'hint' }, 'Si está activo, el menú guarda la partida al cerrar el juego (y la X del cliente minimiza en vez de cerrar).'),
      checkInput('Guardar mientras el jugador está jugando', ps.liveSave !== false, (v) => (ps.liveSave = v)),
      h('div', { class: 'hint' }, 'El menú sigue vigilando y guarda cada cierto tiempo mientras el juego está abierto.'),
      h('div', { class: 'grid3' },
        field('Guardar cada (minutos)', textInput(ps.autoCaptureMinutes == null ? 10 : ps.autoCaptureMinutes, (v) => (ps.autoCaptureMinutes = Number(v) || 0), { type: 'number', min: 0, max: 240 })),
        field('Copias por juego', textInput(ps.maxSnapshots || 5, (v) => (ps.maxSnapshots = Number(v) || 5), { type: 'number', min: 1, max: 50 })),
        field('Borrar copias tras (días)', textInput(ps.deleteSavesAfterDays || 0, (v) => (ps.deleteSavesAfterDays = Number(v) || 0), { type: 'number', min: 0, max: 365 }))
      )
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Jugadores y sesiones'),
      field('Qué partidas cargar al iniciar sesión',
        selectInput(ps.syncScope === 'all' ? 'all' : 'played', [
          ['played', 'Juegos que el jugador ya jugó'],
          ['all', 'Todos los juegos con guardado']
        ], (v) => (ps.syncScope = v)),
        'Las partidas se restauran al lanzar el juego.'),
      checkInput('Los jugadores pueden crear su cuenta', ps.allowSignUp !== false, (v) => (ps.allowSignUp = v)),
      checkInput('Mantener sesión al cerrar el menú', ps.keepSignedIn !== false, (v) => (ps.keepSignedIn = v)),
      checkInput('Obligatorio iniciar sesión para jugar juegos con guardado', !!ps.requireLoginToLaunch, (v) => (ps.requireLoginToLaunch = v)),
      checkInput('Las PC guardan sus propias partidas (sin cuenta)', !!ps.stationSaves, (v) => { ps.stationSaves = v; if (v) ps.autoSave = true; markDirty(); render(); }),
      h('div', { class: 'hint' }, 'Con esto activo, los clientes sin cuenta también conservan su progreso en esa PC (se identifica por el nombre del equipo).')
    ),
    h('div', { class: 'card' },
      h('h2', null, 'PCs guardadas'),
      h('div', { class: 'hint', style: 'margin-bottom:10px' }, 'Partidas guardadas por equipo (clientes sin cuenta). Se identifican por el nombre del PC.'),
      (() => {
        const list = h('div', { class: 'list' });
        if (!stations.length) list.appendChild(h('div', { class: 'hint' }, 'Todavía no hay PCs con partidas guardadas.'));
        stations.forEach((st) => {
          list.appendChild(h('div', { class: 'row' },
            h('div', { class: 'r-main' },
              h('div', { class: 'r-title' }, st.host || st.key),
              h('div', { class: 'r-sub' }, `${st.games} juego(s) | último guardado: ${st.lastSave ? new Date(st.lastSave).toLocaleString() : 'nunca'}`)
            ),
            h('button', { class: 'btn sm danger', onclick: async () => {
              if (!(await appConfirm('¿Borrar las partidas guardadas de ' + (st.host || st.key) + '?'))) return;
              await appApi.playerClearStation(st.key);
              toast('Partidas de la PC borradas.');
              render();
            } }, 'Limpiar')
          ));
        });
        return list;
      })()
    ),
    h('div', { class: 'card' },
      h('h2', null, 'Botón en el cliente'),
      field('Dónde mostrar GUARDAR Y CARGAR',
        selectInput(ps.placement || 'brand', [
          ['brand', 'Arriba a la izquierda (bajo el nombre del local)'],
          ['player', 'Abajo a la derecha (junto al jugador)']
        ], (v) => (ps.placement = v))),
      h('div', { class: 'hint' }, 'El botón abre el inicio de sesión y la lista de partidas guardadas.')
    )
  ));
}

/* ---------- sistema ---------- */
async function renderSystem() {
  // Solo lo que controlamos desde el panel: API keys de RAWG y SteamGridDB.
  // El resto (información del equipo, arranque, kiosco, accesos, parámetros,
  // importar config anterior y actualizar app) lo controla el sistema/instalador.
  const content = $('#content');
  content.appendChild(h('div', { class: 'section' },
    h('div', { class: 'card' },
        h('h2', null, 'API keys e integraciones'),
        (() => {
          const s = state.shop;
          s.integrations = s.integrations || {};
          const ints = s.integrations;
          return h('div', null,
            h('div', { class: 'hint', style: 'margin-bottom:10px' }, 'Configura tus claves gratuitas para el catálogo y las carátulas. Steam no necesita clave.'),
            h('div', { class: 'grid2' },
              field('RAWG API key', textInput(ints.rawgKey || '', (v) => (ints.rawgKey = v), { placeholder: 'Pega tu API key de RAWG' })),
              field('SteamGridDB API key', textInput(ints.steamGridDbKey || '', (v) => (ints.steamGridDbKey = v), { placeholder: 'Pega tu API key de SteamGridDB' }))
            ),
            h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px' },
              h('button', { class: 'btn sm ghost', onclick: () => appApi.openExternal('https://rawg.io/apidocs') }, 'Crear cuenta / API key de RAWG'),
              h('button', { class: 'btn sm ghost', onclick: () => appApi.openExternal('https://www.steamgriddb.com/profile/preferences/api') }, 'Crear API key de SteamGridDB'),
              h('button', { class: 'btn sm danger', onclick: async () => {
                if (!(await appConfirm('¿Borrar tus API keys de RAWG y SteamGridDB? Úsalo antes de compartir la carpeta data.'))) return;
                ints.rawgKey = '';
                ints.steamGridDbKey = '';
                markDirty();
                render();
                try { await saveData(false); } catch (e) { }
                try { await appApi.clearApiKeys(); } catch (e) { }
                toast('API keys eliminadas. Ya puedes compartir la carpeta data.');
              } }, 'Borrar API keys para compartir')
            ),
            h('div', { class: 'hint', style: 'margin-top:10px' },
              'RAWG: búsqueda y datos de juegos. SteamGridDB: carátulas verticales. Steam funciona sin clave. ',
              'Las carpetas de guardado de cada juego se agregan manualmente en el editor del juego.'
            )
          );
        })()
      ),
  ));
}

/* ---------- modal / global ---------- */
function openRanchModal() {
  const box = $('#modalBox');
  box.className = 'modal-box wide';
  box.innerHTML = '';
  box.appendChild(h('div', { class: 'modal-title' }, 'RANCH-GEEK'));
  box.appendChild(h('div', { class: 'hint', style: 'margin-bottom:8px' }, 'Síguenos o apóyanos:'));
  const links = [
    ['facebook', 'Facebook', 'facebook.com/diego.i.nuno'],
    ['telegram', 'Telegram', 't.me/+CFPvuinhU9JmNjU5'],
    ['paypal', 'PayPal', 'paypal.me/DiegoisaacN']
  ];
  links.forEach(([kind, label, display]) => {
    box.appendChild(h('div', { class: 'row' },
      h('div', { class: 'r-main' },
        h('div', { class: 'r-title' }, label),
        h('div', { class: 'r-sub' }, display)
      ),
      h('div', { class: 'r-actions' },
        h('button', { class: 'btn primary', onclick: () => appApi.openRanchLink(kind) }, 'Abrir'))
    ));
  });
  box.appendChild(h('div', { class: 'modal-actions' },
    h('button', { class: 'btn ghost', onclick: () => $('#modal').classList.add('hidden') }, 'Cerrar')));
  $('#modal').classList.remove('hidden');
}

function closeModal() { $('#modal').classList.add('hidden'); }

async function loadLanguageOptions() {
  const sel = $('#langSelect');
  if (!sel) return;
  let langs = [];
  try { langs = await appApi.getLanguages(); } catch (e) { }
  if (!Array.isArray(langs) || !langs.length) langs = [{ code: 'es', name: 'Español' }];
  sel.innerHTML = '';
  langs.forEach((l) => {
    const o = document.createElement('option');
    o.value = l.code;
    o.textContent = l.name || l.code;
    sel.appendChild(o);
  });
  sel.value = (state.shop && state.shop.language) || 'es';
  if (!sel.value && langs.length) sel.value = langs[0].code;
}

/* Completa el JSON del menú con las secciones que el editor espera. Si al
   guardar se perdió "rates"/"rules", la pestaña "Tarifas y reglas" quedaba
   vacía; acá se recrean con valores coherentes con las tarifas del servidor. */
async function ensureShopShape() {
  const s = state.shop || (state.shop = {});
  if (!s.rates || typeof s.rates !== 'object') {
    let std = 15;
    let vip = 30;
    try {
      const raw = await fetch('/api/config/', { headers: { Accept: 'application/json' }, cache: 'no-store' })
        .then((r) => r.json());
      if (raw && Number(raw.rate_standard) > 0) std = Number(raw.rate_standard) / 100;
      if (raw && Number(raw.rate_vip) > 0) vip = Number(raw.rate_vip) / 100;
    } catch (e) { /* se usan los valores por defecto */ }
    s.rates = {
      membership: '',
      regular: ['Estándar: $' + std.toFixed(2) + ' / hora'],
      vip: ['VIP: $' + vip.toFixed(2) + ' / hora'],
    };
  }
  if (!Array.isArray(s.rates.regular)) s.rates.regular = [];
  if (!Array.isArray(s.rates.vip)) s.rates.vip = [];
  if (!Array.isArray(s.rules)) s.rules = [];
  return s;
}

async function init() {
  const cfg = await appApi.getConfig();
  state.shop = cfg.shop;
  state.games = cfg.games || [];
  state.quickApps = cfg.quickApps || [];
  await ensureShopShape();
  try {
    const q = new URLSearchParams(location.search);
    const wanted = q.get('tab');
    if (wanted && TABS.some((x) => x.id === wanted)) state.tab = wanted;
  } catch (e) { }
  await loadLanguageOptions();
  try { if (window.APP_I18N) await APP_I18N.load((state.shop && state.shop.language) || 'es'); } catch (e) { }
  render();
  markClean();

  $('#btnRanchBrand').onclick = () => {
    // Abrir el modal de enlaces; no lanzar los tres navegadores de golpe.
    openRanchModal();
  };
  $('#langSelect').onchange = async () => {
    state.shop.language = $('#langSelect').value;
    markDirty();
    await saveData(false);
    try { if (window.APP_I18N) await APP_I18N.load(state.shop.language); } catch (e) { }
    render();
    toast('Idioma del configurador cambiado.');
  };
  $('#btnSave').onclick = saveAll;
  $('#btnReload').onclick = async () => {
    if (state.dirty && !(await appConfirm('Hay cambios sin guardar. ¿Recargar de todas formas?'))) return;
    const c = await appApi.getConfig();
    state.shop = c.shop;
    state.games = c.games || [];
    state.quickApps = c.quickApps || [];
    render();
    markClean();
    toast('Configuración recargada.');
  };
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal();
    if (e.ctrlKey && e.key.toLowerCase() === 's') { e.preventDefault(); saveAll(); }
  });
  window.addEventListener('beforeunload', (e) => {
    if (state.dirty) { e.preventDefault(); e.returnValue = ''; }
  });
}

init();
