// ============================================================================
// juegos.js — pantalla Juegos del admin web (catálogo del menú de la estación).
//
// Compatible con el `games.json` del menú propio del dueño (Game Menu Quick):
// lista plana de juegos con metadatos ricos, más los ajustes del menú.
//
// Config (todas JSON-string, se guardan con JSON.stringify):
//   client_games_json → [
//     {id, title, exePath, altExePath, arguments, altArguments, workingDir,
//      altWorkingDir, runAsAdmin, isWebUrl, webUrl, categories:[], genre,
//      developer, publisher, releaseDate, description, iconUrl, posterUrl,
//      bannerUrl, displayOrder, isFavorite, isGameOfDay, isTrending,
//      playCount, savePaths:[], enabled}
//   ]
//   client_menu_json → {shopName, tagline, themePreset, columns (2-6),
//      tickerSpeed, showClock, showBalance, showRates,
//      rates:{hour_standard, hour_gaming, hour_vip}, language ("es"|"en"|"ru"),
//      landingBackground, logoUrl[, games_root]}
//
// Reglas (contrato): solo tokens CSS; prefijo jue-; sin innerHTML con datos;
// dinero con ctx.fmt.money; confirmación antes de borrar; un único
// POST /config/bulk por guardado con las claves cambiadas; cleanup() completo.
// ============================================================================

export const id = 'juegos';

const SEARCH_DEBOUNCE_MS = 160;
const MAX_TAG_LENGTH = 60;

const DEFAULT_THEME = { accent: '#6c8cff', accent2: '#ffd166', background: '#050814' };

// Presets reales que entiende el menú del dueño (THEME_PRESETS de su admin).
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
  { id: 'toxic', name: 'Toxic', accent: '#a3e635', accent2: '#22d3ee', background: '#08120a' },
];

const LANGUAGES = [
  { value: 'es', label: 'Español' },
  { value: 'en', label: 'Inglés' },
  { value: 'ru', label: 'Ruso' },
];

// Opciones de los estilos que el menú ya interpreta (tomadas de su admin).
const FONT_OPTIONS = [
  ['inherit', 'Predeterminada'], ['Segoe UI', 'Segoe UI'], ['Arial', 'Arial'],
  ['Impact', 'Impact'], ['Trebuchet MS', 'Trebuchet MS'], ['Georgia', 'Georgia'],
  ['Courier New', 'Courier New'], ['Verdana', 'Verdana'],
];
const EFFECT_OPTIONS = [
  ['normal', 'Normal'], ['neon', 'Neón'], ['shadow', 'Sombra'],
  ['pulse', 'Pulso'], ['rainbow', 'Arcoíris'], ['outline', 'Contorno'],
];
const TICKER_WEIGHT_OPTIONS = [
  ['400', 'Normal'], ['600', 'Semibold'], ['700', 'Bold'], ['800', 'Extra bold'],
];

const DEFAULT_RATES_STYLE = { titleColor: '#f5b301', textColor: '#dfe9f5', font: 'inherit', effect: 'normal', size: 13 };
const DEFAULT_RULES_STYLE = { titleColor: '#f5b301', textColor: '#c3d1e0', font: 'inherit', effect: 'normal', size: 10 };
const DEFAULT_TICKER_STYLE = {
  color: '#f5b301', background: '#05070d', transparent: true, font: 'inherit',
  size: 12, weight: 400, spacing: 1.5, transform: 'uppercase', effect: 'normal',
};

// Claves de primer nivel que el editor reconoce del config.json del menú.
const MENU_TOP_KEYS = [
  'shopName', 'branchName', 'tagline', 'logoUrl', 'language', 'themePreset', 'theme',
  'layout', 'landingBackground', 'landingVideo', 'landingWallpapers',
  'enableWallpaperShuffle', 'wallpaperInterval', 'libraryBackground', 'libraryVideo',
  'libraryWallpapers', 'library', 'rates', 'ratesStyle', 'rules', 'rulesStyle',
  'announcements', 'tickerSpeed', 'tickerStyle', 'splash', 'playerSaves',
  'quick_apps', 'quickApps', 'customPresets', 'integrations', 'games_root',
  'columns', 'showClock', 'showBalance', 'showRates',
];

const LAYOUT_BOOLEAN_KEYS = [
  'showTopbar', 'showClock', 'showRates', 'showRules', 'showAnnouncements',
  'showFavorites', 'showTrending', 'showQuickApps', 'showLogin', 'showPlayer',
  'showShopName', 'showTagline', 'showBranch', 'showLogo', 'showSaveLoad',
];
const LAYOUT_SELECTS = {
  menuTemplate: [['classic', 'Clásica (actual)'], ['anox', 'Escaparate'], ['aurora', 'Aurora']],
  layoutMode: [['auto', 'Automático (rejilla)'], ['anchors', 'Por posición (lado + lugar)'], ['free', 'Libre (arrastrar bloques)']],
  cardScale: [['sm', 'Pequeñas'], ['md', 'Medianas'], ['lg', 'Grandes']],
  cardShape: [['normal', 'Normal'], ['rect', 'Más rectangulares']],
  cardImageFit: [['cover', 'Rellenar (puede recortar)'], ['contain', 'Completa (sin recortar)'], ['stretch', 'Extender']],
  windowMode: [['workarea', 'Respetar la barra de tareas'], ['fullscreen', 'Pantalla completa']],
};

const DEFAULT_MENU = {
  // Identidad
  shopName: 'Ranch-Geek',
  branchName: '',
  tagline: 'ZONA GAMER',
  logoUrl: '',
  language: 'es',
  // Tema
  themePreset: 'midnight',
  theme: { ...DEFAULT_THEME },
  // Diseño (sólo las claves que el editor formula; el resto vive en el JSON avanzado)
  layout: {
    showTopbar: true,
    showClock: false,
    showRates: true,
    showRules: true,
    showAnnouncements: true,
    showFavorites: true,
    showTrending: false,
    showQuickApps: false,
    showLogin: false,
    showPlayer: false,
    showShopName: false,
    showTagline: false,
    showBranch: false,
    showLogo: false,
    showSaveLoad: false,
    menuTemplate: 'classic',
    layoutMode: 'auto',
    uiScale: 50,
    cardScale: 'md',
    cardShape: 'normal',
    cardImageFit: 'cover',
    windowMode: 'workarea',
  },
  // Portada y biblioteca
  landingBackground: '',
  landingVideo: '',
  landingWallpapers: [],
  enableWallpaperShuffle: true,
  wallpaperInterval: 10,
  libraryBackground: '',
  libraryVideo: '',
  libraryWallpapers: [],
  library: { categories: [], defaultTab: 'all', showAllTab: true },
  // Tarifas, reglas y anuncios
  rates: { membership: '', regular: [], vip: [] },
  ratesStyle: {},
  rules: [],
  rulesStyle: {},
  announcements: [],
  tickerSpeed: 40,
  tickerStyle: {},
  // Splash y partidas
  splash: { enabled: false, imageUrl: '', blur: true, darkOverlay: true, delaySec: 3 },
  playerSaves: {
    enabled: false,
    root: '',
    autoSave: true,
    liveSave: true,
    autoCaptureMinutes: 10,
    maxSnapshots: 5,
    deleteSavesAfterDays: 0,
    syncScope: 'played',
    allowSignUp: true,
    keepSignedIn: true,
    requireLoginToLaunch: false,
    stationSaves: false,
    placement: 'brand',
    style: 'default',
  },
  // Extensiones nuestras
  quick_apps: [],
  customPresets: [],
  integrations: { rawgKey: '', steamGridDbKey: '' },
  games_root: '',
  // Compatibilidad con el panel de cliente propio
  columns: 4,
  showClock: true,
  showBalance: true,
  showRates: true,
};


const DEFAULT_GAME = {
  id: '',
  title: '',
  exePath: '',
  altExePath: '',
  arguments: '',
  altArguments: '',
  workingDir: '',
  altWorkingDir: '',
  runAsAdmin: false,
  isWebUrl: false,
  webUrl: '',
  categories: [],
  genre: '',
  developer: '',
  publisher: '',
  releaseDate: '',
  description: '',
  iconUrl: '',
  posterUrl: '',
  bannerUrl: '',
  displayOrder: 0,
  isFavorite: false,
  isGameOfDay: false,
  isTrending: false,
  playCount: 0,
  savePaths: [],
  enabled: true,
};

// Cierres de modales locales abiertos por esta pantalla (cleanup los cierra).
const modalClosers = new Set();

/* ─────────────────────────────────────────────────────────── utilidades ── */

const toStr = (value) => (value === undefined || value === null ? '' : String(value));

const toNum = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const toInt = (value, fallback = 0) => Math.trunc(toNum(value, fallback));

const clone = (value) => JSON.parse(JSON.stringify(value));

function el(tag, options = {}, children = []) {
  const node = document.createElement(tag);
  if (options.class) node.className = options.class;
  if (options.text !== undefined) node.textContent = toStr(options.text);
  if (options.attrs) {
    for (const [key, value] of Object.entries(options.attrs)) {
      if (value !== undefined && value !== null && value !== false) {
        node.setAttribute(key, String(value));
      }
    }
  }
  if (options.on) {
    for (const [type, handler] of Object.entries(options.on)) {
      if (typeof handler === 'function') node.addEventListener(type, handler);
    }
  }
  if (options.hidden === true) node.hidden = true;
  for (const [key, value] of Object.entries(options)) {
    if (['class', 'text', 'attrs', 'on', 'hidden'].includes(key)) continue;
    if (value === undefined || value === null) continue;
    try { node[key] = value; } catch (_) { /* propiedad de solo lectura */ }
  }
  for (const child of children) {
    if (child) node.appendChild(child);
  }
  return node;
}

function parseJson(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return clone(fallback);
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return clone(fallback);
  }
}

/** Acepta lista, string JSON, {games|items|juegos} o {client_games_json}. */
function parseGamesPayload(raw) {
  let value = parseJson(raw, []);
  if (typeof value === 'string') value = parseJson(value, []);
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    for (const key of ['games', 'items', 'juegos', 'client_games_json', 'data']) {
      if (value[key] !== undefined && value[key] !== null && value[key] !== value) {
        const nested = parseGamesPayload(value[key]);
        if (nested.length) return nested;
      }
    }
  }
  return [];
}

function parseMenuPayload(raw) {
  let value = parseJson(raw, {});
  if (typeof value === 'string') value = parseJson(value, {});
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (typeof value.client_menu_json === 'string' || (value.client_menu_json && typeof value.client_menu_json === 'object')) {
      return parseMenuPayload(value.client_menu_json);
    }
    return value;
  }
  return {};
}

function slugify(value) {
  return toStr(value)
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function uniqueId(desired, usedIds, fallback = 'juego') {
  const base = slugify(desired) || fallback;
  let candidate = base;
  let index = 2;
  while (usedIds.has(candidate.toLowerCase())) {
    candidate = `${base}-${index}`;
    index += 1;
  }
  return candidate;
}

function dirOf(path) {
  const raw = toStr(path).trim();
  if (!raw) return '';
  const slash = raw.includes('\\') ? '\\' : '/';
  const parts = raw.split(/[\\/]/);
  parts.pop();
  return parts.join(slash);
}

// Acepta http(s) y también protocolos de launcher (steam://, uplay://, bnet://…).
function isValidLaunchUrl(value) {
  return /^[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+$/.test(toStr(value).trim());
}

function tagList(raw) {
  if (Array.isArray(raw)) {
    return raw.map((item) => toStr(item).trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw.split(',').map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

function normalizeGame(raw, index = 0) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const out = { ...clone(DEFAULT_GAME), ...source };
  out.id = toStr(source.id || '').trim();
  out.title = toStr(source.title || source.name || '').trim();
  out.exePath = toStr(source.exePath || source.exe || '').trim();
  out.altExePath = toStr(source.altExePath || '').trim();
  out.arguments = toStr(source.arguments || source.launchArgs || '').trim();
  out.altArguments = toStr(source.altArguments || '').trim();
  out.workingDir = toStr(source.workingDir || '').trim();
  out.altWorkingDir = toStr(source.altWorkingDir || '').trim();
  out.runAsAdmin = Boolean(source.runAsAdmin);
  out.isWebUrl = Boolean(source.isWebUrl);
  out.webUrl = toStr(source.webUrl || '').trim();
  out.categories = tagList(source.categories);
  out.genre = toStr(source.genre || '').trim();
  out.developer = toStr(source.developer || '').trim();
  out.publisher = toStr(source.publisher || '').trim();
  out.releaseDate = toStr(source.releaseDate || '').trim();
  out.description = toStr(source.description || '').trim();
  out.iconUrl = toStr(source.iconUrl || '').trim();
  out.posterUrl = toStr(source.posterUrl || '').trim();
  out.bannerUrl = toStr(source.bannerUrl || '').trim();
  const order = Number(source.displayOrder);
  out.displayOrder = Number.isFinite(order) ? Math.max(0, Math.trunc(order)) : index + 1;
  out.isFavorite = Boolean(source.isFavorite);
  out.isGameOfDay = Boolean(source.isGameOfDay);
  out.isTrending = Boolean(source.isTrending);
  out.playCount = Math.max(0, toInt(source.playCount, 0));
  out.savePaths = tagList(source.savePaths);
  out.enabled = source.enabled === undefined ? true : Boolean(source.enabled);
  return out;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Merge profundo: los objetos se combinan, los arrays y escalares se reemplazan. */
function deepMerge(base, patch) {
  if (!isPlainObject(patch)) return Array.isArray(patch) ? patch.slice() : patch;
  const out = isPlainObject(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(out[key])) out[key] = deepMerge(out[key], value);
    else if (Array.isArray(value)) out[key] = value.slice();
    else out[key] = value;
  }
  return out;
}

function strList(value) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => toStr(item).trim()).filter(Boolean);
}

function clampInt(value, min, max, fallback) {
  const parsed = toInt(value, fallback);
  return Math.min(max, Math.max(min, Number.isFinite(parsed) ? parsed : fallback));
}

function normalizeHexInput(value) {
  const raw = toStr(value).trim().toLowerCase();
  if (!raw) return null;
  const clean = raw.startsWith('#') ? raw.slice(1) : raw;
  if (/^[0-9a-f]{3}$/.test(clean)) {
    return `#${clean.split('').map((char) => char + char).join('')}`;
  }
  if (/^[0-9a-f]{6}$/.test(clean)) return `#${clean}`;
  return null;
}

function normalizeTheme(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const out = deepMerge(clone(DEFAULT_THEME), source);
  out.accent = normalizeHexInput(out.accent) || DEFAULT_THEME.accent;
  out.accent2 = normalizeHexInput(out.accent2) || DEFAULT_THEME.accent2;
  out.background = normalizeHexInput(out.background) || DEFAULT_THEME.background;
  return out;
}

function normalizeRates(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const out = { ...source };
  out.membership = toStr(source.membership).trim();
  out.regular = strList(source.regular);
  out.vip = strList(source.vip);
  // Compatibilidad: si el panel propio guarda tarifas numéricas, se conservan.
  for (const key of ['hour_standard', 'hour_gaming', 'hour_vip']) {
    if (source[key] !== undefined) out[key] = Math.max(0, toNum(source[key], 0));
  }
  return out;
}

function normalizeLibrary(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const out = deepMerge({ categories: [], defaultTab: 'all', showAllTab: true }, source);
  out.categories = (Array.isArray(source.categories) ? source.categories : [])
    .filter((cat) => isPlainObject(cat))
    .map((cat, index) => ({
      ...cat,
      id: toStr(cat.id).trim() || `cat-${index + 1}`,
      name: toStr(cat.name).trim() || `Categoría ${index + 1}`,
      order: clampInt(cat.order, 0, 10099, index + 1),
      visible: cat.visible === undefined ? true : Boolean(cat.visible),
    }));
  out.defaultTab = toStr(out.defaultTab).trim() || 'all';
  out.showAllTab = out.showAllTab === undefined ? true : Boolean(out.showAllTab);
  return out;
}

function normalizeQuickApp(raw, index) {
  const source = isPlainObject(raw) ? raw : {};
  const out = { ...source };
  out.id = toStr(source.id).trim() || `app-${index + 1}`;
  out.label = toStr(source.label !== undefined ? source.label : source.name).trim();
  out.icon = toStr(
    source.icon !== undefined ? source.icon
      : (source.iconUrl !== undefined ? source.iconUrl : source.image),
  ).trim();
  out.target = toStr(source.target !== undefined ? source.target : source.url).trim();
  out.exePath = toStr(
    source.exePath !== undefined ? source.exePath
      : (source.exe !== undefined ? source.exe : ''),
  ).trim();
  out.arguments = toStr(source.arguments).trim();
  out.workingDir = toStr(source.workingDir).trim();
  return out;
}

function normalizeQuickApps(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const apps = list
    .filter((item) => isPlainObject(item))
    .map((item, index) => normalizeQuickApp(item, index));
  if (apps.some((app) => Number.isFinite(Number(app.displayOrder)))) {
    apps.sort((a, b) => toInt(a.displayOrder, 0) - toInt(b.displayOrder, 0));
  }
  return apps;
}

function normalizeSplash(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const out = deepMerge({ enabled: false, imageUrl: '', blur: true, darkOverlay: true, delaySec: 3 }, source);
  out.enabled = Boolean(out.enabled);
  out.imageUrl = toStr(out.imageUrl).trim();
  out.blur = out.blur === undefined ? true : Boolean(out.blur);
  out.darkOverlay = out.darkOverlay === undefined ? true : Boolean(out.darkOverlay);
  out.delaySec = clampInt(out.delaySec, 0, 30, 3);
  return out;
}

function normalizePlayerSaves(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const defaults = DEFAULT_MENU.playerSaves;
  const out = deepMerge(clone(defaults), source);
  for (const key of ['enabled', 'autoSave', 'liveSave', 'allowSignUp', 'keepSignedIn', 'requireLoginToLaunch', 'stationSaves']) {
    out[key] = Boolean(out[key]);
  }
  out.root = toStr(out.root).trim();
  out.autoCaptureMinutes = clampInt(out.autoCaptureMinutes, 0, 240, defaults.autoCaptureMinutes);
  out.maxSnapshots = clampInt(out.maxSnapshots, 1, 50, defaults.maxSnapshots);
  out.deleteSavesAfterDays = clampInt(out.deleteSavesAfterDays, 0, 365, defaults.deleteSavesAfterDays);
  out.syncScope = out.syncScope === 'all' ? 'all' : 'played';
  out.placement = out.placement === 'player' ? 'player' : 'brand';
  out.style = toStr(out.style).trim() || 'default';
  return out;
}

function normalizeLayout(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const out = deepMerge(clone(DEFAULT_MENU.layout), source);
  for (const key of LAYOUT_BOOLEAN_KEYS) out[key] = Boolean(out[key]);
  for (const key of Object.keys(LAYOUT_SELECTS)) {
    if (typeof out[key] !== 'string' || !out[key]) out[key] = DEFAULT_MENU.layout[key];
  }
  out.uiScale = clampInt(out.uiScale, 0, 100, 50);
  return out;
}

function normalizeGameMediaPath(value) {
  let text = toStr(value).replace(/\\/g, '/').trim();
  if (!text) return '';
  if (/^(data:|blob:)/i.test(text)) return text;
  const localOrigin = text.match(/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(\/.*)$/i);
  if (localOrigin) text = localOrigin[1];
  if (/^https?:\/\//i.test(text)) {
    try { text = new URL(text).pathname; } catch (_err) { return ''; }
  }
  if (/^[A-Za-z]:\//.test(text) || text.startsWith('//')) return '';
  if (text.startsWith('/static/')) return text;
  if (text.startsWith('static/')) return `/${text}`;
  if (text.startsWith('/media/')) return `/static${text}`;
  if (text.startsWith('media/')) return `/static/${text}`;
  return `/static/media/${text.replace(/^\/+/, '')}`;
}

function normalizeMenu(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const out = deepMerge(clone(DEFAULT_MENU), source);

  out.shopName = toStr(out.shopName).trim() || DEFAULT_MENU.shopName;
  out.branchName = toStr(out.branchName).trim();
  out.tagline = toStr(out.tagline).trim();
  out.logoUrl = normalizeGameMediaPath(out.logoUrl);
  out.language = ['es', 'en', 'ru'].includes(toStr(out.language).toLowerCase())
    ? toStr(out.language).toLowerCase()
    : DEFAULT_MENU.language;
  out.themePreset = toStr(out.themePreset).trim() || DEFAULT_MENU.themePreset;
  out.theme = normalizeTheme(out.theme);
  out.layout = normalizeLayout(out.layout);

  out.landingBackground = normalizeGameMediaPath(out.landingBackground);
  out.landingVideo = normalizeGameMediaPath(out.landingVideo);
  out.landingWallpapers = strList(out.landingWallpapers).map(normalizeGameMediaPath).filter(Boolean);
  out.libraryBackground = normalizeGameMediaPath(out.libraryBackground);
  out.libraryVideo = normalizeGameMediaPath(out.libraryVideo);
  out.libraryWallpapers = strList(out.libraryWallpapers).map(normalizeGameMediaPath).filter(Boolean);
  out.enableWallpaperShuffle = out.enableWallpaperShuffle === undefined
    ? true : Boolean(out.enableWallpaperShuffle);
  out.wallpaperInterval = clampInt(out.wallpaperInterval, 3, 3600, 10);
  out.library = normalizeLibrary(out.library);

  out.rates = normalizeRates(out.rates);
  out.ratesStyle = isPlainObject(out.ratesStyle) ? { ...out.ratesStyle } : {};
  out.rulesStyle = isPlainObject(out.rulesStyle) ? { ...out.rulesStyle } : {};
  out.tickerStyle = isPlainObject(out.tickerStyle) ? { ...out.tickerStyle } : {};
  out.rules = strList(out.rules);
  out.announcements = strList(out.announcements);
  out.tickerSpeed = clampInt(out.tickerSpeed, 0, 500, 40);

  out.splash = normalizeSplash(out.splash);
  out.playerSaves = normalizePlayerSaves(out.playerSaves);

  const quickSource = out.quick_apps !== undefined ? out.quick_apps : out.quickApps;
  out.quick_apps = normalizeQuickApps(quickSource);
  delete out.quickApps;

  out.customPresets = (Array.isArray(out.customPresets) ? out.customPresets : [])
    .filter((preset) => isPlainObject(preset))
    .map((preset) => ({ ...preset }));
  out.integrations = deepMerge({ rawgKey: '', steamGridDbKey: '' }, isPlainObject(out.integrations) ? out.integrations : {});
  out.integrations.rawgKey = toStr(out.integrations.rawgKey).trim();
  out.integrations.steamGridDbKey = toStr(out.integrations.steamGridDbKey).trim();
  out.games_root = toStr(out.games_root).trim();

  // Compatibilidad con el panel de cliente propio.
  out.columns = clampInt(out.columns, 2, 8, 4);
  for (const key of ['showClock', 'showBalance', 'showRates']) {
    out[key] = out[key] === undefined ? true : Boolean(out[key]);
  }
  return out;
}


function makeFmt(ctx) {
  const provided = (ctx && ctx.fmt) || {};
  const moneyFb = (n) => {
    try {
      return `$${new Intl.NumberFormat('es-MX', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(toNum(n, 0))}`;
    } catch {
      return `$${toNum(n, 0).toFixed(2)}`;
    }
  };
  const wrap = (fn, fallback) => (value) => {
    if (typeof fn !== 'function') return fallback(value);
    try {
      const out = fn(value);
      return out === undefined || out === null ? fallback(value) : out;
    } catch {
      return fallback(value);
    }
  };
  return { money: wrap(provided.money, moneyFb) };
}

function errMsg(err) {
  if (!err) return 'Error desconocido';
  if (typeof err.detail === 'string' && err.detail.trim()) return err.detail;
  if (err.isOffline) return 'Sin conexión con el servidor';
  if (typeof err.message === 'string' && err.message.trim()) return err.message;
  return 'No se pudo completar la operación';
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    try {
      if (typeof FileReader !== 'function') {
        reject(new Error('El navegador no permite leer archivos.'));
        return;
      }
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('No se pudo leer el archivo.'));
      reader.readAsDataURL(file);
    } catch (err) {
      reject(err);
    }
  });
}

function toast(ctx, message, kind = 'info') {
  try {
    if (ctx && ctx.ui && typeof ctx.ui.toast === 'function') {
      ctx.ui.toast(String(message), kind);
      return;
    }
    if (ctx && typeof ctx.toast === 'function') {
      ctx.toast(String(message), kind);
    }
  } catch (err) {
    console.warn('[juegos] toast', err);
  }
}

async function askConfirm(ctx, options) {
  const opts = options || {};
  try {
    if (ctx && ctx.ui && typeof ctx.ui.confirm === 'function') {
      return (await ctx.ui.confirm(opts)) !== false;
    }
    if (ctx && typeof ctx.confirm === 'function') {
      return (await ctx.confirm(opts)) !== false;
    }
  } catch (err) {
    console.warn('[juegos] confirm', err);
  }
  return true;
}

function modalBusy(bodyEl, busy) {
  try {
    const dialog = bodyEl && bodyEl.closest ? bodyEl.closest('.dialog') : null;
    if (!dialog) return;
    dialog.querySelectorAll('.dialog__foot .btn').forEach((btn) => {
      btn.disabled = Boolean(busy);
    });
  } catch {
    /* noop */
  }
}

/** Modal local con el mismo contrato que ctx.ui.modal. */
function localModal({ title, subtitle, width, build, actions = [] }) {
  const host = document.getElementById('overlay-host') || document.body;
  const previousFocus = document.activeElement;

  const overlay = el('div', { class: 'overlay' });
  const dialog = el('div', { class: 'dialog', attrs: { role: 'dialog', 'aria-modal': 'true' } });
  if (width) dialog.style.width = String(width);

  const head = el('div', { class: 'dialog__head' });
  head.appendChild(el('div', { class: 'dialog__title', text: title || '' }));
  const closeBtn = el('button', {
    class: 'btn btn--ghost btn--sm',
    text: '✕',
    attrs: { type: 'button', 'aria-label': 'Cerrar' },
  });
  closeBtn.style.marginLeft = 'auto';
  head.appendChild(closeBtn);
  dialog.appendChild(head);

  const body = el('div', { class: 'dialog__body scroll' });
  if (subtitle) body.appendChild(el('p', { class: 'adm-hint', text: subtitle }));
  dialog.appendChild(body);

  const foot = el('div', { class: 'dialog__foot' });
  dialog.appendChild(foot);

  const close = () => {
    overlay.remove();
    modalClosers.delete(close);
    document.removeEventListener('keydown', onKey, true);
    if (previousFocus && typeof previousFocus.focus === 'function') {
      try { previousFocus.focus(); } catch { /* nodo eliminado */ }
    }
  };
  modalClosers.add(close);
  closeBtn.addEventListener('click', close);

  const onKey = (ev) => {
    if (ev.key === 'Escape') { ev.preventDefault(); close(); }
  };

  actions.forEach((action) => {
    const kind = action.kind ? `btn--${action.kind}` : '';
    foot.appendChild(el('button', {
      class: `btn ${kind}`.trim(),
      text: action.label || 'Aceptar',
      attrs: { type: 'button' },
      on: {
        click: () => {
          try {
            const result = action.onClick ? action.onClick(close) : undefined;
            if (result === false) return;
            if (result && typeof result.catch === 'function') result.catch(() => {});
          } catch (err) {
            console.error('[juegos] modal action', err);
          }
        },
      },
    }));
  });

  overlay.appendChild(dialog);
  host.appendChild(overlay);
  document.addEventListener('keydown', onKey, true);
  overlay.addEventListener('click', (ev) => { if (ev.target === overlay) close(); });

  try { build(body, close); } catch (err) { console.error('[juegos] modal build', err); }
  return { close, body, foot };
}

function openModal(ctx, options) {
  try {
    if (ctx && ctx.ui && typeof ctx.ui.modal === 'function') {
      const ref = ctx.ui.modal(options);
      if (ref && ref.body) {
        if (typeof ref.close === 'function') {
          modalClosers.add(ref.close);
          ref.body.__jueClose = ref.close;
          ref.body.__jueFoot = ref.foot;
        }
        return ref.body;
      }
      if (ref && ref.nodeType === 1) return ref;
    }
  } catch (err) {
    console.error('[juegos] ctx.ui.modal falló, se usa el modal local', err);
  }
  const local = localModal(options);
  if (local && local.body && typeof local.close === 'function') local.body.__jueClose = local.close;
  if (local && local.body) local.body.__jueFoot = local.foot;
  return local.body;
}

function attachEnterSubmit(bodyEl) {
  if (!bodyEl) return;
  bodyEl.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return;
    const tag = (ev.target && ev.target.tagName) || '';
    if (tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'A') return;
    if (ev.target && ev.target.dataset && (ev.target.dataset.jueTagInput === '1' || ev.target.dataset.jueSearchInput === '1')) return;
    ev.preventDefault();
    const dialog = bodyEl.closest ? bodyEl.closest('.dialog') : null;
    const primary = dialog ? dialog.querySelector('.dialog__foot .btn--primary') : null;
    if (primary && !primary.disabled) primary.click();
  });
}

function readFileText(file) {
  return new Promise((resolve, reject) => {
    try {
      if (typeof file.text === 'function') {
        file.text().then(resolve).catch(reject);
        return;
      }
      if (typeof FileReader === 'function') {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('No se pudo leer el archivo.'));
        reader.readAsText(file);
        return;
      }
      reject(new Error('Este entorno no permite leer archivos.'));
    } catch (err) {
      reject(err);
    }
  });
}

function pathToFileUrl(path) {
  let normalized = toStr(path).trim().replace(/\\/g, '/');
  if (/^[A-Za-z]:\//.test(normalized)) normalized = `/${normalized}`;
  if (!normalized.startsWith('/')) normalized = `/${normalized}`;
  return `file://${encodeURI(normalized)}`;
}

/** Intenta leer una ruta del equipo (endpoint nativo del host o file://). */
async function readPathText(ctx, path) {
  const clean = toStr(path).trim();
  if (!clean) throw new Error('Pegá la ruta del archivo games.json.');
  try {
    if (ctx && ctx.api && typeof ctx.api.native === 'function') {
      const res = await ctx.api.native('/native/read-text', { path: clean });
      const text = typeof res === 'string' ? res : (res && (res.text || res.content));
      if (typeof text === 'string' && text.trim()) return text;
    }
  } catch (err) {
    console.warn('[juegos] /native/read-text no disponible', errMsg(err));
  }
  try {
    if (typeof fetch === 'function') {
      const response = await fetch(pathToFileUrl(clean));
      if (response.ok) return await response.text();
    }
  } catch (err) {
    console.warn('[juegos] fetch file:// bloqueado', errMsg(err));
  }
  throw new Error('El navegador no puede leer rutas absolutas. Usá "Elegir archivo" o pegá el JSON.');
}

/* ─────────────────────────────────────── mapeo del games.json importado ── */

/**
 * Mapea un juego del menú del dueño al modelo del admin, aceptando alias de
 * versiones anteriores (`name`, `exe`, `target`, `cover`, `heroCover`, …).
 * Devuelve {game, hasId, hasEnabled, hasOrder, hasPlayCount} o {error}.
 */
function mapImportedGame(raw, index, minOrder) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: `Elemento ${index + 1}: no es un objeto` };
  }
  const title = toStr(raw.title || raw.name || raw.nombre).trim();
  if (!title) return { error: `Elemento ${index + 1}: sin título` };

  const out = { ...clone(DEFAULT_GAME), ...raw };
  out.title = title;
  const hasId = Boolean(toStr(raw.id).trim());
  out.id = hasId ? toStr(raw.id).trim() : slugify(title) || `juego-${index + 1}`;
  const hasOrder = Number.isFinite(Number(raw.displayOrder));
  out.displayOrder = hasOrder
    ? Math.max(0, Math.trunc(Number(raw.displayOrder)))
    : minOrder + index;
  const hasEnabled = raw.enabled !== undefined;
  out.enabled = hasEnabled ? Boolean(raw.enabled) : true;
  const hasPlayCount = raw.playCount !== undefined;

  const exe = toStr(
    raw.exePath !== undefined ? raw.exePath : (raw.exe !== undefined ? raw.exe : raw.target),
  ).trim();
  const webUrlRaw = toStr(raw.webUrl !== undefined ? raw.webUrl : raw.url).trim();
  const declaredWeb = raw.isWebUrl !== undefined ? Boolean(raw.isWebUrl) : undefined;
  const isWeb = declaredWeb !== undefined ? declaredWeb : Boolean(webUrlRaw) || /^https?:\/\//i.test(toStr(raw.target));
  out.isWebUrl = isWeb;
  out.webUrl = webUrlRaw || (isWeb ? toStr(raw.target).trim() : '');
  if (!isWeb && !exe) out.exePath = toStr(raw.target).trim();
  else if (!isWeb) out.exePath = exe;
  else out.exePath = toStr(raw.exePath || '').trim();

  out.arguments = toStr(raw.arguments !== undefined ? raw.arguments : raw.launchArgs).trim();
  out.altArguments = toStr(raw.altArguments).trim();
  out.altExePath = toStr(raw.altExePath).trim();
  out.workingDir = toStr(raw.workingDir !== undefined ? raw.workingDir : raw.working_dir).trim();
  out.altWorkingDir = toStr(raw.altWorkingDir).trim();
  out.runAsAdmin = Boolean(raw.runAsAdmin !== undefined ? raw.runAsAdmin : raw.admin);
  out.genre = toStr(raw.genre !== undefined ? raw.genre : raw.category).trim();
  out.developer = toStr(raw.developer).trim();
  out.publisher = toStr(raw.publisher).trim();
  out.releaseDate = toStr(
    raw.releaseDate !== undefined ? raw.releaseDate
      : (raw.releaseYear !== undefined ? raw.releaseYear : raw.release_date),
  ).trim();
  out.description = toStr(raw.description).trim();
  out.iconUrl = toStr(raw.iconUrl !== undefined ? raw.iconUrl : raw.icon).trim();
  out.posterUrl = toStr(
    raw.posterUrl !== undefined ? raw.posterUrl
      : (raw.poster !== undefined ? raw.poster : (raw.cover !== undefined ? raw.cover : raw.image)),
  ).trim();
  out.bannerUrl = toStr(
    raw.bannerUrl !== undefined ? raw.bannerUrl
      : (raw.banner !== undefined ? raw.banner : raw.heroCover),
  ).trim();
  const rawCategories = raw.categories !== undefined ? raw.categories : (Array.isArray(raw.tags) ? raw.tags : []);
  out.categories = tagList(rawCategories);
  if (!out.categories.length && typeof raw.category === 'string' && raw.category.trim() && raw.category !== 'all') {
    out.categories = [raw.category.trim()];
  }
  out.savePaths = tagList(raw.savePaths !== undefined ? raw.savePaths : raw.save_paths);
  out.isFavorite = Boolean(raw.isFavorite !== undefined ? raw.isFavorite : raw.favorite);
  out.isGameOfDay = Boolean(raw.isGameOfDay);
  out.isTrending = Boolean(raw.isTrending !== undefined ? raw.isTrending : raw.trending);
  out.playCount = Math.max(0, toInt(raw.playCount !== undefined ? raw.playCount : raw.plays, 0));

  return { game: out, hasId, hasEnabled, hasOrder, hasPlayCount };
}

function gameKey(game) {
  const idValue = toStr(game.id).trim().toLowerCase();
  if (idValue) return `id:${idValue}`;
  return `title:${toStr(game.title).trim().toLowerCase()}`;
}

function normalizeIdList(games) {
  const used = new Set();
  for (const game of games) {
    let base = toStr(game.id).trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(base)) {
      base = slugify(game.title) || 'juego';
    }
    let candidate = base;
    let index = 2;
    while (used.has(candidate.toLowerCase())) {
      candidate = `${slugify(base) || 'juego'}-${index}`;
      index += 1;
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(candidate)) {
      candidate = `juego-${used.size + 1}`;
    }
    game.id = candidate;
    used.add(candidate.toLowerCase());
  }
}

/* ───────────────────────────────────────────────────── montar pantalla ── */

import { mount as mountCuentas } from './juegos_cuentas.js';

export async function mount(root, ctx, params = {}) {

  const refs = {
    newBtn: root.querySelector('#jue-new'),
    importBtn: root.querySelector('#jue-import'),
    importMenuBtn: root.querySelector('#jue-import-menu'),
    saveBtn: root.querySelector('#jue-save'),
    status: root.querySelector('#jue-status'),
    error: root.querySelector('#jue-error'),
    errorText: root.querySelector('#jue-error-text'),
    retry: root.querySelector('#jue-retry'),
    search: root.querySelector('#jue-search'),
    filterGenre: root.querySelector('#jue-filter-genre'),
    filterType: root.querySelector('#jue-filter-type'),
    filterCategory: root.querySelector('#jue-filter-category'),
    categoriesBtn: root.querySelector('#jue-categories'),
    selectAllBtn: root.querySelector('#jue-select-all'),
    deleteSelectedBtn: root.querySelector('#jue-delete-selected'),
    steamBtn: root.querySelector('#jue-steam'),
    dropzone: root.querySelector('#jue-dropzone'),
    exeInput: root.querySelector('#jue-exe-input'),
    selectAllBox: root.querySelector('#jue-select-all-box'),
    countInfo: root.querySelector('#jue-count-info'),
    badgesCount: root.querySelector('#jue-badge-count'),
    badgesFav: root.querySelector('#jue-badge-fav'),
    tbody: root.querySelector('#jue-tbody'),
    table: root.querySelector('.jue-table'),
    empty: root.querySelector('#jue-empty'),
    emptyImport: root.querySelector('#jue-empty-import'),
    emptyNew: root.querySelector('#jue-empty-new'),
    noResults: root.querySelector('#jue-no-results'),
    loading: root.querySelector('#jue-loading'),
    footInfo: root.querySelector('#jue-foot-info'),
    menuSummary: root.querySelector('#jue-menu-summary'),
    file: root.querySelector('#jue-file'),
    tabs: root.querySelector('#jue-tabs'),
    catalogPanel: root.querySelector('#jue-panel-catalogo'),
    settingsPanel: root.querySelector('#jue-panel-ajustes'),
    menuFrame: root.querySelector('#jue-menu-frame'),
    menuReload: root.querySelector('#jue-menu-reload'),
  };

  const canEdit = (() => {
    try {
      const auth = ctx && ctx.auth;
      if (!auth) return true;
      if (auth.isMaster) return true;
      if (typeof auth.has === 'function') return Boolean(auth.has('configuracion'));
      return true;
    } catch {
      return true;
    }
  })();

  const state = {
    games: [],
    menu: clone(DEFAULT_MENU),
    snap: { games: '[]', menu: JSON.stringify(DEFAULT_MENU) },
    canEdit,
    loading: true,
    saving: false,
    saveError: '',
    savedFlash: false,
    loadError: '',
    disposed: false,
    search: '',
    filterGenre: '',
    filterType: 'all',
    filterCategory: '',
    selectedIds: new Set(),
    steamBusy: false,
    metadataMenu: null,
    tab: params && params.tab === 'ajustes' ? 'ajustes' : 'catalogo',
    fmt: makeFmt(ctx),
    listeners: [],
    timers: [],
    searchTimer: 0,
    importHandler: null,
  };

  /* ── helpers de ciclo de vida ─────────────────────────────────────────── */

  function on(elem, type, handler, options) {
    if (!elem) return;
    elem.addEventListener(type, handler, options);
    state.listeners.push(() => elem.removeEventListener(type, handler, options));
  }

  function later(fn, ms) {
    const timer = setTimeout(() => {
      state.timers = state.timers.filter((item) => item !== timer);
      if (!state.disposed) fn();
    }, ms);
    state.timers.push(timer);
    return timer;
  }

  function setText(node, value) {
    if (node) node.textContent = value === undefined || value === null ? '' : String(value);
  }

  function setHidden(node, hidden) {
    if (!node) return;
    node.hidden = Boolean(hidden);
    node.classList.toggle('hidden', Boolean(hidden));
  }

  function snapshotGames() {
    return JSON.stringify(state.games);
  }

  function snapshotMenu() {
    return JSON.stringify(state.menu);
  }

  function isDirty() {
    return snapshotGames() !== state.snap.games || snapshotMenu() !== state.snap.menu;
  }

  function takeSnapshot() {
    state.snap = { games: snapshotGames(), menu: snapshotMenu() };
  }

  /* ── estado visual ────────────────────────────────────────────────────── */

  function refreshStatus() {
    let text = 'Sin cambios';
    let dataState = 'clean';
    if (state.loading) { text = 'Cargando…'; dataState = 'saving'; }
    else if (state.loadError) { text = 'Error al cargar'; dataState = 'error'; }
    else if (state.saveError) { text = 'Error al guardar'; dataState = 'error'; }
    else if (!state.canEdit) { text = 'Solo lectura'; dataState = 'clean'; }
    else if (state.saving) { text = 'Guardando…'; dataState = 'saving'; }
    else if (!isDirty() && state.savedFlash) { text = 'Guardado'; dataState = 'saved'; }
    else if (isDirty()) { text = 'Cambios sin guardar'; dataState = 'dirty'; }

    setText(refs.status, text);
    if (refs.status) refs.status.setAttribute('data-state', dataState);

    const disabled = !state.canEdit || state.loading || state.saving || Boolean(state.loadError) || !isDirty();
    if (refs.saveBtn) {
      refs.saveBtn.disabled = disabled;
      setText(refs.saveBtn, state.saving ? 'Guardando…' : 'Guardar');
    }
    for (const node of [refs.newBtn, refs.importBtn, refs.importMenuBtn, refs.emptyNew, refs.emptyImport, refs.categoriesBtn, refs.steamBtn]) {
      if (node) node.disabled = !state.canEdit || state.loading || state.saving || state.steamBusy;
    }
    if (refs.steamBtn) setText(refs.steamBtn, state.steamBusy ? 'Actualizando…' : 'Actualizar metadatos ▾');
    if (refs.dropzone) refs.dropzone.setAttribute('aria-disabled', String(!state.canEdit || state.loading || state.saving));
    refreshSelectionControls();
  }

  /* ── carga ────────────────────────────────────────────────────────────── */

  async function load() {
    state.loading = true;
    state.loadError = '';
    state.saveError = '';
    setHidden(refs.error, true);
    setHidden(refs.loading, false);
    setHidden(refs.empty, true);
    setHidden(refs.noResults, true);
    refreshStatus();
    try {
      const config = await ctx.api.get('/config/');
      if (state.disposed) return;
      const cfg = config && typeof config === 'object' ? config : {};
      const games = parseGamesPayload(cfg.client_games_json)
        .filter((item) => item && typeof item === 'object')
        .map((item, index) => normalizeGame(item, index))
        .filter((game) => game.title);
      normalizeIdList(games);
      state.games = games;
      state.selectedIds.clear();
      state.menu = normalizeMenu(parseMenuPayload(cfg.client_menu_json));
      if (typeof ctx.isDemo === 'function' && ctx.isDemo()) {
        try {
          const localMenu = JSON.parse(localStorage.getItem('adm.demo.client_menu_json') || 'null');
          if (localMenu && typeof localMenu === 'object') state.menu = normalizeMenu(localMenu);
        } catch (_) { /* respaldo local inválido */ }
      }
      takeSnapshot();
      state.loading = false;
      renderAll();
    } catch (err) {
      if (state.disposed) return;
      state.loading = false;
      state.loadError = errMsg(err);
      setText(refs.errorText, `No se pudo cargar el catálogo: ${state.loadError}`);
      setHidden(refs.error, false);
      setHidden(refs.loading, true);
      renderTable();
      renderBadges();
      refreshStatus();
      toast(ctx, `No se pudo cargar Juegos: ${state.loadError}`, 'err');
    } finally {
      if (!state.disposed) refreshStatus();
    }
  }

  /* ── render ───────────────────────────────────────────────────────────── */

  function genreOptions() {
    const set = new Set();
    for (const game of state.games) {
      if (game.genre) set.add(game.genre);
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'es'));
  }

  function libraryCategories() {
    if (!state.menu || !state.menu.library || !Array.isArray(state.menu.library.categories)) return [];
    return state.menu.library.categories
      .filter((category) => category && (category.name || category.id))
      .slice()
      .sort((a, b) => toInt(a.order, 0) - toInt(b.order, 0));
  }

  function categoryNames() {
    const names = new Map();
    for (const category of libraryCategories()) {
      const name = toStr(category.name || category.id).trim();
      if (name) names.set(name.toLowerCase(), name);
    }
    for (const game of state.games) {
      for (const name of game.categories) {
        if (name) names.set(name.toLowerCase(), name);
      }
    }
    return [...names.values()].sort((a, b) => a.localeCompare(b, 'es'));
  }

  function refreshSelectionControls() {
    const visible = visibleGames();
    const selectedVisible = visible.filter((game) => state.selectedIds.has(String(game.id)));
    if (refs.selectAllBox) {
      refs.selectAllBox.checked = visible.length > 0 && selectedVisible.length === visible.length;
      refs.selectAllBox.indeterminate = selectedVisible.length > 0 && selectedVisible.length < visible.length;
      refs.selectAllBox.disabled = !state.canEdit || state.loading || state.saving || visible.length === 0;
    }
    if (refs.deleteSelectedBtn) {
      refs.deleteSelectedBtn.disabled = !state.canEdit || state.loading || state.saving || state.selectedIds.size === 0;
    }
    if (refs.selectAllBtn) {
      refs.selectAllBtn.disabled = !state.canEdit || state.loading || state.saving || visible.length === 0;
    }
  }

  function selectAllVisible() {
    const visible = visibleGames();
    const allSelected = visible.length > 0 && visible.every((game) => state.selectedIds.has(String(game.id)));
    if (allSelected) visible.forEach((game) => state.selectedIds.delete(String(game.id)));
    else visible.forEach((game) => state.selectedIds.add(String(game.id)));
    renderTable();
  }

  async function deleteSelectedGames() {
    if (!state.canEdit || state.selectedIds.size === 0) return;
    const selected = state.games.filter((game) => state.selectedIds.has(String(game.id)));
    if (!selected.length) return;
    const ok = await askConfirm(ctx, {
      title: 'Eliminar juegos seleccionados',
      text: `Se quitarán ${selected.length} juego(s) del catálogo. Esta acción se aplica al guardar.`,
      ok: 'Eliminar seleccionados',
      cancel: 'Cancelar',
    });
    if (!ok) return;
    const ids = new Set(selected.map((game) => String(game.id)));
    state.games = state.games.filter((game) => !ids.has(String(game.id)));
    state.selectedIds.clear();
    renderAll();
    toast(ctx, `${selected.length} juego(s) eliminados del catálogo local.`, 'info');
  }

  function openCategoriesDialog() {
    if (!state.canEdit) return;
    const body = el('div', { class: 'jue-cat-manager' });
    const categories = () => {
      if (!state.menu.library) state.menu.library = { categories: [], defaultTab: 'all', showAllTab: true };
      if (!Array.isArray(state.menu.library.categories)) state.menu.library.categories = [];
      return state.menu.library.categories;
    };

    function applyRename(oldName, newName) {
      if (!newName || oldName === newName) return;
      const duplicate = categoryNames().some((name) => name.toLowerCase() === newName.toLowerCase() && name.toLowerCase() !== oldName.toLowerCase());
      if (duplicate) {
        toast(ctx, `Ya existe una categoría “${newName}”.`, 'info');
        render();
        return;
      }
      for (const game of state.games) {
        game.categories = game.categories.map((name) => (name === oldName ? newName : name));
      }
      if (state.filterCategory === oldName) state.filterCategory = newName;
      renderAll();
    }

    async function removeCategory(category) {
      const name = toStr(category.name || category.id);
      const ok = await askConfirm(ctx, {
        title: `Eliminar categoría “${name}”`,
        text: 'Los juegos no se eliminan: solo se les quita esta categoría.',
        ok: 'Eliminar categoría',
        cancel: 'Cancelar',
      });
      if (!ok) return;
      state.menu.library.categories = categories().filter((item) => item.id !== category.id);
      for (const game of state.games) {
        game.categories = game.categories.filter((item) => item !== name);
      }
      if (state.filterCategory === name) state.filterCategory = '';
      renderAll();
      render();
    }

    function render() {
      body.textContent = '';
      const sorted = categories()
        .slice()
        .sort((a, b) => toInt(a.order, 0) - toInt(b.order, 0));
      if (!sorted.length) {
        body.appendChild(el('p', { class: 'jue-hint', text: 'Todavía no hay categorías. Creá la primera abajo.' }));
      }
      for (const category of sorted) {
        const input = textControl(category.name || '', { placeholder: 'Nombre de la categoría', maxLength: 40 });
        input.value = toStr(category.name || category.id);
        let previous = input.value;
        input.addEventListener('change', () => {
          const next = input.value.trim();
          if (!next) { input.value = previous; return; }
          const old = category.name;
          category.name = next;
          applyRename(old, next);
          previous = next;
          refreshStatus();
        });
        const del = el('button', {
          class: 'btn btn--sm btn--danger',
          text: 'Eliminar',
          attrs: { type: 'button' },
        });
        del.addEventListener('click', () => { void removeCategory(category); });
        body.appendChild(el('div', { class: 'jue-cat-manager__row' }, [input, del]));
      }
      const newInput = textControl('', { placeholder: 'Nueva categoría', maxLength: 40 });
      const add = el('button', { class: 'btn btn--sm', text: 'Agregar categoría', attrs: { type: 'button' } });
      const addCategory = () => {
        const name = newInput.value.trim();
        if (!name) return;
        if (categoryNames().some((item) => item.toLowerCase() === name.toLowerCase())) {
          toast(ctx, `La categoría “${name}” ya existe.`, 'info');
          return;
        }
        const maxOrder = categories().reduce((max, item) => Math.max(max, toInt(item.order, 0)), 0);
        categories().push({ id: `cat-${Date.now().toString(36)}`, name, order: maxOrder + 1, visible: true });
        newInput.value = '';
        renderAll();
        render();
        toast(ctx, `Categoría “${name}” creada.`, 'ok');
      };
      add.addEventListener('click', addCategory);
      newInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); addCategory(); }
      });
      body.appendChild(el('div', { class: 'jue-cat-manager__row' }, [newInput, add]));
      body.appendChild(el('p', { class: 'jue-hint', text: 'Los cambios se guardan con “Guardar cambios” de la cabecera.' }));
      refreshSelectionControls();
    }

    openModal(ctx, {
      title: 'Categorías de la biblioteca',
      subtitle: 'Creá, renombrá o eliminá categorías. Se reflejan en el catálogo y en el menú.',
      width: 620,
      build: (host) => {
        host.appendChild(body);
        render();
      },
      actions: [{ label: 'Cerrar', kind: 'primary', onClick: (close) => close() }],
    });
  }

  function openAssignCategoriesDialog(game) {
    if (!state.canEdit || !game) return;
    const available = categoryNames();
    if (!available.length) {
      toast(ctx, 'Primero creá una categoría desde “Categorías”.', 'info');
      openCategoriesDialog();
      return;
    }
    const checks = new Map();
    const list = el('div', { class: 'jue-assign-list' });
    for (const name of available) {
      const input = el('input', { attrs: { type: 'checkbox', 'aria-label': `Categoría ${name}` } });
      input.checked = game.categories.includes(name);
      checks.set(name, input);
      list.appendChild(el('label', { class: 'jue-assign-item' }, [input, el('span', { text: name })]));
    }
    openModal(ctx, {
      title: `Categorías de “${game.title}”`,
      subtitle: 'Elegí las categorías en las que aparece el juego.',
      width: 520,
      build: (host) => { host.appendChild(list); },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close() },
        {
          label: 'Guardar categorías',
          kind: 'primary',
          onClick: (close) => {
            game.categories = available.filter((name) => checks.get(name).checked);
            renderAll();
            close();
            toast(ctx, 'Categorías del juego actualizadas.', 'ok');
          },
        },
      ],
    });
  }

  const METADATA_SOURCES = [
    { id: 'steam', label: 'Steam' },
    { id: 'rawg', label: 'RAWG' },
    { id: 'steamgrid', label: 'SteamGridDB' },
  ];

  function closeMetadataMenu() {
    if (state.metadataMenu) {
      try { state.metadataMenu.remove(); } catch (_err) { /* ya removido */ }
      state.metadataMenu = null;
    }
  }

  function positionMetadataMenu(menu, anchor) {
    const rect = anchor && typeof anchor.getBoundingClientRect === 'function'
      ? anchor.getBoundingClientRect()
      : { left: 12, top: 12, right: 120, bottom: 40 };
    const width = menu.offsetWidth || 220;
    const height = menu.offsetHeight || 120;
    const pad = 8;
    let left = rect.right - width;
    if (left < pad) left = pad;
    if (left + width > window.innerWidth - pad) left = Math.max(pad, window.innerWidth - width - pad);
    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - pad) top = Math.max(pad, rect.top - height - 6);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  }

  function openMetadataMenu(anchor) {
    closeMetadataMenu();
    const menu = el('div', {
      class: 'jue-metamenu',
      attrs: { role: 'menu', 'aria-label': 'Fuente de metadatos' },
    });
    for (const source of METADATA_SOURCES) {
      const item = el('button', {
        class: 'jue-metamenu__item',
        text: source.label,
        attrs: { type: 'button', role: 'menuitem' },
      });
      item.addEventListener('click', () => {
        closeMetadataMenu();
        void updateMetadata(source.id);
      });
      menu.appendChild(item);
    }
    menu.style.visibility = 'hidden';
    document.body.appendChild(menu);
    state.metadataMenu = menu;
    positionMetadataMenu(menu, anchor || refs.steamBtn);
    menu.style.visibility = '';
    const first = menu.querySelector('button');
    if (first) setTimeout(() => { try { first.focus(); } catch (_err) { /* sin foco */ } }, 0);
  }

  function metadataLookupPayload(game, source, query) {
    const appId = extractSteamAppId(game) || toStr(game.appId).trim();
    return {
      source,
      query: toStr(query || game.title).trim(),
      appId: appId || undefined,
    };
  }

  function normalizeMetadataResponse(response) {
    if (!response || typeof response !== 'object') return null;
    if (Array.isArray(response.results) && response.results.length) {
      return response.results[0] && typeof response.results[0] === 'object' ? response.results[0] : null;
    }
    if (response.result && typeof response.result === 'object') return response.result;
    if (response.title || response.name || response.coverUrl || response.posterUrl) return response;
    return null;
  }

  async function requestMetadata(game, source, query) {
    const payload = metadataLookupPayload(game, source, query);
    const response = await ctx.api.post('/config/game-metadata/lookup', payload);
    return normalizeMetadataResponse(response);
  }

  function metadataPosterFallback(game) {
    const appId = extractSteamAppId(game) || toStr(game.appId).trim();
    if (appId) {
      for (const path of [`media/posters/steam-${appId}.jpg`, `media/posters/catalog-${appId}.jpg`]) {
        // No consultamos el sistema de archivos: la imagen puede fallar y se muestra el fallback.
        return path;
      }
    }
    return '';
  }

  function fillGameFromMetadata(game, data) {
    if (!game || !data) return false;
    let changed = false;
    const texts = [
      ['title', ['title', 'name']],
      ['description', ['description', 'summary']],
      ['developer', ['developer', 'developers']],
      ['publisher', ['publisher', 'publishers']],
      ['releaseDate', ['releaseDate', 'released', 'year']],
      ['genre', ['genre', 'genres']],
    ];
    for (const [target, keys] of texts) {
      if (game[target]) continue;
      const value = keys.map((key) => data[key]).find((item) => item !== undefined && item !== null && item !== '');
      if (value === undefined) continue;
      game[target] = Array.isArray(value) ? value.join(', ') : toStr(value);
      changed = true;
    }
    const images = [
      ['posterUrl', ['coverUrl', 'posterUrl', 'cover', 'poster']],
      ['bannerUrl', ['bannerUrl', 'banner', 'background']],
      ['iconUrl', ['iconUrl', 'icon']],
    ];
    for (const [target, keys] of images) {
      if (game[target]) continue;
      const value = keys.map((key) => data[key]).find((item) => item !== undefined && item !== null && item !== '');
      if (value === undefined) continue;
      game[target] = toStr(value);
      changed = true;
    }
    if (!game.appId) {
      const appId = data.appId || data.steamAppId || '';
      if (appId) { game.appId = toStr(appId); changed = true; }
    }
    return changed;
  }

  async function updateMetadata(source) {
    if (!state.canEdit || state.steamBusy || state.loading || state.saving) return;
    const sourceLabel = (METADATA_SOURCES.find((item) => item.id === source) || {}).label || source;
    const selected = state.games.filter((game) => state.selectedIds.has(String(game.id)));
    const targets = selected.length ? selected : state.games.slice();
    if (!targets.length) {
      toast(ctx, 'No hay juegos para actualizar.', 'info');
      return;
    }
    state.steamBusy = true;
    refreshStatus();
    let updated = 0;
    let missing = 0;
    let errors = 0;
    for (const game of targets) {
      try {
        let data = null;
        try {
          data = await requestMetadata(game, source, game.title);
        } catch (_err) {
          data = null;
        }
        let changed = data ? fillGameFromMetadata(game, data) : false;
        if (!data && source === 'steam') {
          const poster = metadataPosterFallback(game);
          if (poster && !game.posterUrl) {
            game.posterUrl = poster;
            changed = true;
          }
        }
        if (changed) updated += 1;
        else missing += 1;
      } catch (_err) {
        errors += 1;
        missing += 1;
      }
    }
    renderAll();
    state.steamBusy = false;
    refreshStatus();
    const suffix = errors ? ` · ${errors} error(es)` : '';
    toast(ctx, `Metadatos (${sourceLabel}): ${updated} actualizado(s), ${missing} sin datos${suffix}.`, errors ? 'err' : 'ok');
  }

  function extractSteamAppId(game) {
    const fromId = toStr(game.id).match(/steam[-_](\d+)/i);
    if (fromId) return fromId[1];
    const fromUrl = toStr(game.webUrl).match(/rungameid\/(\d+)/i);
    if (fromUrl) return fromUrl[1];
    const fromPath = toStr(game.exePath).match(/steamapps[\\/]+common[\\/]+([^\\/]+)/i);
    if (fromPath && /^\d+$/.test(fromPath[1])) return fromPath[1];
    return '';
  }


  function findPosterByTitle(title) {
    const key = autoTitleKey(title);
    if (!key) return '';
    const withPoster = state.games.filter((game) => game.posterUrl || game.iconUrl);
    const exact = withPoster.find((game) => autoTitleKey(game.title) === key);
    if (exact) return exact.posterUrl || exact.iconUrl;
    const fuzzy = withPoster
      .filter((game) => {
        const other = autoTitleKey(game.title);
        return other.length >= 3 && (key.includes(other) || other.includes(key));
      })
      .sort((a, b) => autoTitleKey(b.title).length - autoTitleKey(a.title).length)[0];
    return fuzzy ? (fuzzy.posterUrl || fuzzy.iconUrl) : '';
  }

  function addDroppedGames(files) {
    if (!state.canEdit) return;
    const list = Array.from(files || []).filter((file) => /\.exe$/i.test(file.name || ''));
    if (!list.length) {
      toast(ctx, 'Solo se pueden agregar archivos .exe.', 'info');
      return;
    }
    let added = 0;
    let maxOrder = state.games.reduce((max, game) => Math.max(max, toInt(game.displayOrder, 0)), 0);
    for (const file of list) {
      const title = toStr(file.name).replace(/\.exe$/i, '').trim() || 'Juego sin título';
      const path = toStr(file.path || file.webkitRelativePath || file.name);
      if (state.games.some((game) => game.exePath && game.exePath.toLowerCase() === path.toLowerCase())) continue;
      maxOrder += 1;
      const id = uniqueGameId(title);
      const game = normalizeGame({
        id,
        title,
        exePath: path,
        categories: [],
        displayOrder: maxOrder,
        iconUrl: '',
        posterUrl: findPosterByTitle(title),
        enabled: true,
      }, state.games.length);
      state.games.push(game);
      added += 1;
    }
    if (!added) {
      toast(ctx, 'Los ejecutables ya estaban en el catálogo.', 'info');
      return;
    }
    normalizeIdList(state.games);
    renderAll();
    toast(ctx, `${added} juego(s) agregados desde ejecutables. Completá la ruta si el navegador no la expuso.`, 'ok');
  }

  function renderFilters() {
    if (!refs.filterGenre) return;
    const current = state.filterGenre;
    refs.filterGenre.textContent = '';
    refs.filterGenre.appendChild(el('option', { text: 'Todos los géneros', attrs: { value: '' } }));
    for (const genre of genreOptions()) {
      refs.filterGenre.appendChild(el('option', { text: genre, attrs: { value: genre } }));
    }
    refs.filterGenre.value = genreOptions().includes(current) ? current : '';
    state.filterGenre = refs.filterGenre.value;
    if (refs.filterType) refs.filterType.value = state.filterType;
    if (refs.filterCategory) {
      const currentCategory = state.filterCategory;
      refs.filterCategory.textContent = '';
      refs.filterCategory.appendChild(el('option', { text: 'Todas las categorías', attrs: { value: '' } }));
      for (const name of categoryNames()) {
        refs.filterCategory.appendChild(el('option', { text: name, attrs: { value: name } }));
      }
      refs.filterCategory.value = categoryNames().includes(currentCategory) ? currentCategory : '';
      state.filterCategory = refs.filterCategory.value;
    }
  }

  function matchesFilters(game) {
    if (state.filterType === 'web' && !game.isWebUrl) return false;
    if (state.filterType === 'exe' && game.isWebUrl) return false;
    if (state.filterGenre && game.genre !== state.filterGenre) return false;
    if (state.filterCategory && !game.categories.includes(state.filterCategory)) return false;
    const term = state.search.trim().toLowerCase();
    if (!term) return true;
    const haystack = [
      game.title, game.id, game.genre, game.developer, game.publisher,
      game.exePath, game.webUrl, game.categories.join(' '), game.description,
    ].join(' ').toLowerCase();
    return haystack.includes(term);
  }

  function visibleGames() {
    return state.games
      .filter(matchesFilters)
      .slice()
      .sort((a, b) => {
        const orderA = toInt(a.displayOrder, 0);
        const orderB = toInt(b.displayOrder, 0);
        if (orderA !== orderB) return orderA - orderB;
        return a.title.localeCompare(b.title, 'es');
      });
  }

  function renderBadges() {
    const favorites = state.games.filter((game) => game.isFavorite).length;
    setText(refs.badgesCount, `${state.fmt.money ? '' : ''}${state.games.length} juego${state.games.length === 1 ? '' : 's'}`);
    setText(refs.badgesFav, `${favorites} favorito${favorites === 1 ? '' : 's'}`);
  }

  function renderMenuSummary() {
    if (!refs.menuSummary) return;
    const menu = state.menu;
    const language = (LANGUAGES.find((item) => item.value === menu.language) || { label: menu.language }).label;
    setText(
      refs.menuSummary,
      `Menú: ${menu.shopName} · ${menu.themePreset} · ${menu.columns} columnas · ${language}${menu.games_root ? ` · ${menu.games_root}` : ''}`,
    );
  }

  function posterNode(game) {
    const box = el('div', { class: 'jue-poster' });
    const source = game.posterUrl || game.iconUrl;
    const fallback = el('span', { class: 'jue-poster__fallback', text: '🎮' });
    if (source) {
      const img = el('img', {
        attrs: { src: source, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' },
      });
      img.addEventListener('error', () => {
        img.remove();
        box.appendChild(fallback);
      });
      box.appendChild(img);
    } else {
      box.appendChild(fallback);
    }
    return box;
  }

  function buildRow(game) {
    const tr = el('tr', { class: game.enabled ? '' : 'jue-row--off' });

    const selectCell = el('td', { class: 'jue-col-select' });
    const selectBox = el('input', {
      class: 'jue-row-select',
      attrs: { type: 'checkbox', 'aria-label': `Seleccionar ${game.title}` },
    });
    selectBox.checked = state.selectedIds.has(String(game.id));
    selectBox.disabled = !state.canEdit;
    selectBox.addEventListener('change', () => {
      if (selectBox.checked) state.selectedIds.add(String(game.id));
      else state.selectedIds.delete(String(game.id));
      refreshSelectionControls();
      refreshStatus();
    });
    selectCell.appendChild(selectBox);
    tr.appendChild(selectCell);

    const posterCell = el('td', { class: 'jue-col-poster' });
    posterCell.appendChild(posterNode(game));
    tr.appendChild(posterCell);

    const titleCell = el('td');
    const titleBox = el('div', { class: 'jue-title' }, [
      el('span', { class: 'jue-title__name', text: game.title, attrs: { title: game.title } }),
    ]);
    const meta = el('div', { class: 'jue-title__meta' });
    meta.appendChild(el('span', { class: 'jue-title__id', text: game.id }));
    const tagButton = (label, key) => {
      const btn = el('button', {
        class: `jue-tagbtn ${game[key] ? 'is-on' : ''}`.trim(),
        text: label,
        attrs: { type: 'button', 'aria-pressed': String(Boolean(game[key])), title: `Alternar ${label}` },
      });
      btn.disabled = !state.canEdit;
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        game[key] = !game[key];
        renderTable();
        refreshStatus();
      });
      return btn;
    };
    meta.appendChild(tagButton('Destacado', 'isTrending'));
    meta.appendChild(tagButton('Favorito', 'isFavorite'));
    meta.appendChild(tagButton('Juego del día', 'isGameOfDay'));
    titleBox.appendChild(meta);
    titleCell.appendChild(titleBox);
    tr.appendChild(titleCell);

    const categoriesCell = el('td');
    const chips = el('div', { class: 'jue-cat-chips' });
    if (game.categories.length) {
      for (const name of game.categories) chips.appendChild(el('span', { class: 'jue-cat-chip', text: name }));
    } else {
      chips.appendChild(el('span', { class: 'jue-route--empty', text: '—' }));
    }
    categoriesCell.appendChild(chips);
    tr.appendChild(categoriesCell);

    tr.appendChild(el('td', { class: 'jue-genre', text: game.genre || '—' }));

    const typeCell = el('td', { class: 'jue-col-type' });
    typeCell.appendChild(el('span', {
      class: `jue-type ${game.isWebUrl ? 'jue-type--web' : ''}`.trim(),
      text: game.isWebUrl ? 'Web' : 'Exe',
    }));
    tr.appendChild(typeCell);

    const routeText = game.isWebUrl ? game.webUrl : game.exePath;
    const routeCell = el('td');
    routeCell.appendChild(el('span', {
      class: `jue-route ${game.isWebUrl ? 'jue-route--web' : ''}${routeText ? '' : ' jue-route--empty'}`.trim(),
      text: routeText || 'Sin ejecutable',
      attrs: { title: routeText || '' },
    }));
    tr.appendChild(routeCell);

    const favCell = el('td', { class: 'jue-col-flag' });
    const favBtn = el('button', {
      class: `jue-star ${game.isFavorite ? 'jue-star--on' : ''}`.trim(),
      text: game.isFavorite ? '★' : '☆',
      attrs: {
        type: 'button',
        'aria-pressed': String(game.isFavorite),
        'aria-label': `${game.isFavorite ? 'Quitar de' : 'Marcar como'} favorito: ${game.title}`,
        title: game.isFavorite ? 'Quitar de favoritos' : 'Marcar como favorito',
      },
      on: {
        click: () => {
          if (!state.canEdit) return;
          game.isFavorite = !game.isFavorite;
          renderTable();
          renderBadges();
          refreshStatus();
        },
      },
    });
    favBtn.disabled = !state.canEdit;
    favCell.appendChild(favBtn);
    tr.appendChild(favCell);

    const activeCell = el('td', { class: 'jue-col-flag' });
    const activeInput = el('input', {
      class: 'jue-flag',
      attrs: { type: 'checkbox', 'aria-label': `Activo: ${game.title}` },
    });
    activeInput.checked = Boolean(game.enabled);
    activeInput.disabled = !state.canEdit;
    activeInput.addEventListener('change', () => {
      game.enabled = Boolean(activeInput.checked);
      tr.classList.toggle('jue-row--off', !game.enabled);
      refreshStatus();
    });
    activeCell.appendChild(activeInput);
    tr.appendChild(activeCell);

    tr.appendChild(el('td', { class: 'jue-col-order jue-order', text: String(game.displayOrder) }));

    const actions = el('td', { class: 'jue-col-actions' });
    const actionBox = el('div', { class: 'jue-actions' });
    const catsBtn = el('button', {
      class: 'btn btn--sm',
      text: 'Categorías',
      attrs: { type: 'button' },
      on: { click: () => openAssignCategoriesDialog(game) },
    });
    const editBtn = el('button', {
      class: 'btn btn--sm',
      text: 'Editar',
      attrs: { type: 'button' },
      on: { click: () => openGameDialog(game) },
    });
    const duplicateBtn = el('button', {
      class: 'btn btn--sm',
      text: 'Duplicar',
      attrs: { type: 'button' },
      on: { click: () => duplicateGame(game) },
    });
    const deleteBtn = el('button', {
      class: 'btn btn--sm btn--danger',
      text: 'Eliminar',
      attrs: { type: 'button' },
      on: { click: () => { void deleteGame(game); } },
    });
    for (const btn of [catsBtn, editBtn, duplicateBtn, deleteBtn]) btn.disabled = !state.canEdit;
    actionBox.appendChild(catsBtn);
    actionBox.appendChild(editBtn);
    actionBox.appendChild(duplicateBtn);
    actionBox.appendChild(deleteBtn);
    actions.appendChild(actionBox);
    tr.appendChild(actions);

    return tr;
  }

  function renderTable() {
    const visible = visibleGames();
    if (refs.tbody) {
      refs.tbody.textContent = '';
      const fragment = document.createDocumentFragment();
      for (const game of visible) fragment.appendChild(buildRow(game));
      refs.tbody.appendChild(fragment);
    }

    const hasGames = state.games.length > 0;
    const hasVisible = visible.length > 0;
    setHidden(refs.table, !hasVisible);
    setHidden(refs.empty, state.loading || Boolean(state.loadError) || hasGames);
    setHidden(refs.noResults, state.loading || Boolean(state.loadError) || !hasGames || hasVisible);
    setHidden(refs.loading, !state.loading);

    setText(refs.countInfo, state.loading
      ? '—'
      : `${visible.length} de ${state.games.length} juego${state.games.length === 1 ? '' : 's'}`);
    setText(refs.footInfo, state.loading
      ? '—'
      : `Mostrando ${visible.length} de ${state.games.length} · ordenados por orden de aparición`);
    renderBadges();
    renderMenuSummary();
    refreshSelectionControls();
  }

  function mediaReadFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('No se pudo leer el archivo seleccionado.'));
      reader.readAsDataURL(file);
    });
  }

  function mediaUrlFromResponse(data) {
    const raw = toStr(data && (data.url || data.media_url || data.path || data.image_path || data.filename)).trim();
    if (!raw) return '';
    return normalizeGameMediaPath(raw);
  }

  function uploadMediaFile(file, onProgress) {
    return new Promise((resolve, reject) => {
      if (typeof ctx.isDemo === 'function' && ctx.isDemo()) {
        let value = 0;
        const timer = setInterval(() => {
          value = Math.min(92, value + 18);
          if (typeof onProgress === 'function') onProgress(value);
        }, 90);
        mediaReadFile(file).then((url) => {
          clearInterval(timer);
          if (typeof onProgress === 'function') onProgress(100);
          setTimeout(() => resolve({ url, demo: true }), 220);
        }).catch((err) => {
          clearInterval(timer);
          reject(err);
        });
        return;
      }
      const form = new FormData();
      form.append('file', file, file.name);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/config/media/upload');
      xhr.setRequestHeader('X-Host-Token', ctx && ctx.api && ctx.api.token ? ctx.api.token : '');
      xhr.responseType = 'text';
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && typeof onProgress === 'function') {
          onProgress(Math.round((ev.loaded / ev.total) * 100));
        }
      };
      xhr.onerror = () => reject(new Error('No se pudo conectar con el servidor para subir el archivo.'));
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText || '{}'); } catch (_) { data = {}; }
        if (xhr.status === 404 || xhr.status === 405) {
          reject(new Error('El servidor todavía no tiene /config/media/upload. Podés pegar la URL del archivo o actualizar el backend.'));
          return;
        }
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(new Error((data && data.detail) || `No se pudo subir el archivo (HTTP ${xhr.status}).`));
          return;
        }
        const url = mediaUrlFromResponse(data);
        if (!url) {
          reject(new Error('El servidor no devolvió la URL del archivo subido.'));
          return;
        }
        if (typeof onProgress === 'function') onProgress(100);
        resolve({ url, demo: false });
      };
      xhr.send(form);
    });
  }

  function renderMultimediaCard() {
    const host = refs.multimediaHost;
    if (!host) return;
    host.textContent = '';
    let before = JSON.stringify(state.menu);
    const card = el('section', { class: 'card jue-media' });
    card.appendChild(el('div', { class: 'jue-media__head' }, [
      el('div', {}, [
        el('h3', { class: 'jue-media__title', text: 'Multimedia del menú' }),
        el('p', { class: 'jue-hint', text: 'Fondos del landing y de la biblioteca. Acepta imagen o video; el menú ya interpreta landingVideo/libraryVideo.' }),
      ]),
    ]));
    const grid = el('div', { class: 'jue-media__grid' });
    card.appendChild(grid);

    const saveBtn = el('button', { class: 'btn btn--sm btn--primary', type: 'button', text: 'Guardar multimedia', disabled: !canEdit });
    const saveStatus = el('p', { class: 'jue-hint jue-media__savestatus' });

    function markDirty() {
      const dirty = JSON.stringify(state.menu) !== before;
      saveBtn.disabled = !canEdit || !dirty;
      refreshStatus();
    }

    function previewInto(preview, type, url) {
      preview.textContent = '';
      if (!url || type === 'none') {
        preview.appendChild(el('span', { class: 'jue-media__empty', text: 'Sin fondo' }));
        return;
      }
      if (type === 'video') {
        const video = el('video', {
          class: 'jue-media__video',
          attrs: { autoplay: '', muted: '', loop: '', playsinline: '', preload: 'metadata' },
        });
        video.muted = true;
        video.src = url;
        video.addEventListener('error', () => {
          preview.textContent = '';
          preview.appendChild(el('div', { class: 'jue-media__videofallback' }, [
            el('span', { class: 'jue-media__videoicon', text: '▶' }),
            el('span', { text: 'Video cargado. Se reproducirá en el menú cuando el archivo esté publicado.' }),
          ]));
        });
        preview.appendChild(video);
      } else {
        const img = el('img', { class: 'jue-media__img', alt: 'Vista previa del fondo' });
        img.src = url;
        img.addEventListener('error', () => {
          preview.textContent = '';
          preview.appendChild(el('span', { class: 'jue-media__empty', text: 'No se pudo cargar la vista previa.' }));
        });
        preview.appendChild(img);
      }
    }

    function addBackgroundSection(options) {
      const menu = state.menu;
      const inferType = () => {
        if (toStr(menu[options.videoKey]).trim()) return 'video';
        if (toStr(menu[options.imageKey]).trim()) return 'image';
        return 'none';
      };
      let currentType = inferType();
      const currentUrl = () => (currentType === 'video' ? toStr(menu[options.videoKey]).trim() : toStr(menu[options.imageKey]).trim());
      const section = el('div', { class: 'jue-media__section' });
      section.appendChild(el('h4', { class: 'jue-media__sectiontitle', text: options.title }));
      const typeSelect = el('select', { class: 'input jue-media__type' });
      for (const [value, label] of [['none', 'Sin fondo'], ['image', 'Imagen'], ['video', 'Video']]) {
        typeSelect.appendChild(el('option', { attrs: { value }, text: label }));
      }
      typeSelect.value = currentType;
      const urlInput = el('input', {
        class: 'input',
        attrs: { type: 'url', placeholder: 'https://… o /static/media/archivo.mp4' },
        value: currentUrl(),
      });
      const preview = el('div', { class: 'jue-media__preview' });
      const fileInput = el('input', { attrs: { type: 'file', accept: 'image/*,video/*' }, hidden: true });
      const uploadBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Subir archivo' });
      const clearBtn = el('button', { class: 'btn btn--sm btn--danger', type: 'button', text: 'Quitar' });
      const progress = el('progress', { class: 'jue-media__progress', attrs: { max: '100', value: '0' }, hidden: true });
      const status = el('p', { class: 'jue-hint jue-media__status' });

      function applyBackground() {
        if (currentType === 'none') {
          menu[options.imageKey] = '';
          menu[options.videoKey] = '';
        } else if (currentType === 'video') {
          menu[options.imageKey] = '';
          menu[options.videoKey] = toStr(urlInput.value).trim();
        } else {
          menu[options.videoKey] = '';
          menu[options.imageKey] = toStr(urlInput.value).trim();
        }
        previewInto(preview, currentType, currentUrl());
        urlInput.disabled = currentType === 'none' || !canEdit;
        uploadBtn.disabled = currentType === 'none' || !canEdit;
        markDirty();
      }
      typeSelect.addEventListener('change', () => {
        currentType = toStr(typeSelect.value);
        if (currentType === 'none') urlInput.value = '';
        status.textContent = '';
        applyBackground();
      });
      urlInput.addEventListener('input', () => {
        status.textContent = '';
        applyBackground();
      });
      uploadBtn.addEventListener('click', () => {
        if (uploadBtn.disabled) return;
        fileInput.value = '';
        fileInput.click();
      });
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        const isVideo = /^video\//i.test(file.type || '');
        const isImage = /^image\//i.test(file.type || '');
        if (!isVideo && !isImage) {
          status.textContent = 'Formato no compatible. Elegí una imagen o un video.';
          return;
        }
        progress.hidden = false;
        progress.value = 0;
        uploadBtn.disabled = true;
        status.textContent = 'Subiendo archivo…';
        try {
          const result = await uploadMediaFile(file, (value) => { progress.value = value; });
          currentType = isVideo ? 'video' : 'image';
          typeSelect.value = currentType;
          urlInput.value = result.url;
          status.textContent = result.demo
            ? 'Archivo cargado localmente en modo demo. Guardá multimedia para persistirlo.'
            : 'Archivo subido. Guardá multimedia para aplicarlo.';
          applyBackground();
        } catch (err) {
          status.textContent = errMsg(err);
        } finally {
          progress.hidden = true;
          uploadBtn.disabled = !canEdit || currentType === 'none';
        }
      });
      clearBtn.addEventListener('click', () => {
        currentType = 'none';
        typeSelect.value = 'none';
        urlInput.value = '';
        status.textContent = 'Fondo quitado. Guardá multimedia para aplicarlo.';
        applyBackground();
      });

      const uploadRow = el('div', { class: 'jue-media__upload' }, [uploadBtn, clearBtn, progress, fileInput]);
      section.append(
        el('div', { class: 'jue-media__row' }, [typeSelect, urlInput]),
        uploadRow,
        preview,
        status,
      );
      grid.appendChild(section);
      applyBackground();
      return { section, urlInput, preview };
    }

    function addWallpapersSection(options) {
      const section = el('div', { class: 'jue-media__section jue-media__section--wallpapers' });
      section.appendChild(el('h4', { class: 'jue-media__sectiontitle', text: options.title }));
      section.appendChild(el('p', { class: 'jue-hint', text: 'Opcional: varias imágenes. Se guardan como rutas en ' + options.key + '.' }));
      const list = el('div', { class: 'jue-media__wallpapers' });
      const fileInput = el('input', { attrs: { type: 'file', accept: 'image/*', multiple: '' }, hidden: true });
      const uploadBtn = el('button', { class: 'btn btn--sm', type: 'button', text: 'Agregar imágenes' });
      const progress = el('progress', { class: 'jue-media__progress', attrs: { max: '100', value: '0' }, hidden: true });
      const status = el('p', { class: 'jue-hint jue-media__status' });
      const renderList = () => {
        list.textContent = '';
        const items = Array.isArray(state.menu[options.key]) ? state.menu[options.key] : [];
        if (!items.length) {
          list.appendChild(el('span', { class: 'jue-media__empty', text: 'Sin wallpapers' }));
          return;
        }
        items.forEach((url, index) => {
          const item = el('div', { class: 'jue-media__wallpaper' });
          const img = el('img', { class: 'jue-media__thumb', alt: `Wallpaper ${index + 1}` });
          img.src = toStr(url);
          const remove = el('button', { class: 'jue-media__remove', type: 'button', text: '×', title: 'Quitar wallpaper' });
          remove.addEventListener('click', () => {
            state.menu[options.key].splice(index, 1);
            renderList();
            markDirty();
          });
          item.append(img, remove);
          list.appendChild(item);
        });
      };
      uploadBtn.addEventListener('click', () => {
        if (uploadBtn.disabled) return;
        fileInput.value = '';
        fileInput.click();
      });
      fileInput.addEventListener('change', async () => {
        const files = [...(fileInput.files || [])].filter((file) => /^image\//i.test(file.type || ''));
        if (!files.length) {
          status.textContent = 'Elegí una o más imágenes para los wallpapers.';
          return;
        }
        progress.hidden = false;
        progress.value = 0;
        uploadBtn.disabled = true;
        status.textContent = 'Subiendo imágenes…';
        let done = 0;
        try {
          for (const file of files) {
            const result = await uploadMediaFile(file, (value) => {
              progress.value = Math.round(((done + (value / 100)) / files.length) * 100);
            });
            state.menu[options.key] = Array.isArray(state.menu[options.key]) ? state.menu[options.key] : [];
            if (!state.menu[options.key].includes(result.url)) state.menu[options.key].push(result.url);
            done += 1;
            renderList();
            markDirty();
          }
          status.textContent = 'Imágenes agregadas. Guardá multimedia para persistirlas.';
        } catch (err) {
          status.textContent = errMsg(err);
        } finally {
          progress.hidden = true;
          uploadBtn.disabled = !canEdit;
        }
      });
      section.append(list, el('div', { class: 'jue-media__upload' }, [uploadBtn, progress, fileInput]), status);
      grid.appendChild(section);
      renderList();
    }

    addBackgroundSection({
      title: 'Fondo del landing', imageKey: 'landingBackground', videoKey: 'landingVideo', wallpaperKey: '',
    });
    addWallpapersSection({ title: 'Wallpapers del landing', key: 'landingWallpapers' });
    addBackgroundSection({
      title: 'Fondo de la biblioteca', imageKey: 'libraryBackground', videoKey: 'libraryVideo', wallpaperKey: '',
    });
    addWallpapersSection({ title: 'Wallpapers de la biblioteca', key: 'libraryWallpapers' });

    saveBtn.addEventListener('click', async () => {
      if (!canEdit || saveBtn.disabled || state.saving) return;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Guardando…';
      saveStatus.textContent = '';
      try {
        state.menu = normalizeMenu(state.menu);
        await ctx.api.post('/config/bulk', { items: { client_menu_json: JSON.stringify(state.menu) } });
        if (state.disposed) return;
        try { localStorage.setItem('adm.demo.client_menu_json', JSON.stringify(state.menu)); } catch (_) { /* privado */ }
        state.snap.menu = JSON.stringify(state.menu);
        before = JSON.stringify(state.menu);
        saveBtn.disabled = true;
        refreshStatus();
        saveBtn.textContent = 'Guardado';
        saveStatus.textContent = 'Multimedia del menú guardada.';
        toast(ctx, 'Multimedia del menú guardada.', 'ok');
        setTimeout(() => { saveBtn.textContent = 'Guardar multimedia'; }, 1200);
      } catch (err) {
        if (typeof ctx.isDemo === 'function' && ctx.isDemo()) {
          try { localStorage.setItem('adm.demo.client_menu_json', JSON.stringify(state.menu)); } catch (_) { /* privado */ }
          saveStatus.textContent = 'No se pudo guardar en el servidor demo; la multimedia quedó respaldada localmente.';
          saveBtn.textContent = 'Guardar multimedia';
          saveBtn.disabled = false;
          toast(ctx, saveStatus.textContent, 'warn');
        } else {
          saveStatus.textContent = errMsg(err);
          saveBtn.textContent = 'Guardar multimedia';
          saveBtn.disabled = false;
          toast(ctx, errMsg(err), 'err');
        }
      }
    });

    card.appendChild(el('div', { class: 'jue-media__foot' }, [saveBtn, saveStatus]));
    host.appendChild(card);
    markDirty();
  }

  function renderAll() {
    renderFilters();
    renderTable();
    refreshStatus();
  }

  /* ── controles de formulario ──────────────────────────────────────────── */

  let controlSeq = 0;
  function nextId(prefix) {
    controlSeq += 1;
    return `jue-${prefix}-${controlSeq}`;
  }

  function field(labelText, control, hint) {
    const id = control.getAttribute('id') || '';
    const controlTag = (control.tagName || '').toUpperCase();
    const isFormControl = controlTag === 'INPUT' || controlTag === 'SELECT' || controlTag === 'TEXTAREA';
    const labelNode = el(isFormControl ? 'label' : 'span', {
      text: labelText,
      attrs: isFormControl && id ? { for: id } : {},
    });
    return el('div', { class: 'jue-field' }, [
      labelNode,
      control,
      hint ? el('span', { class: 'jue-hint', text: hint }) : null,
    ]);
  }

  function textControl(value, { placeholder = '', maxLength = 200, mono = false } = {}, onInput) {
    const input = el('input', {
      class: `input jue-input ${mono ? 'jue-input--mono' : ''}`.trim(),
      attrs: { type: 'text', maxlength: String(maxLength), placeholder, autocomplete: 'off', spellcheck: 'false' },
    });
    input.id = nextId('txt');
    input.value = toStr(value);
    input.addEventListener('input', () => {
      if (onInput) onInput(input.value);
      refreshStatus();
    });
    return input;
  }

  function numberControl(value, { min = 0, max = 10099, step = 1 } = {}, onChange) {
    const input = el('input', {
      class: 'input jue-input jue-input--num',
      attrs: { type: 'number', min: String(min), max: String(max), step: String(step), inputmode: 'decimal' },
    });
    input.id = nextId('num');
    input.value = String(toNum(value, 0));
    input.addEventListener('change', () => {
      const parsed = toNum(input.value, min);
      const normalized = Math.min(max, Math.max(min, parsed));
      input.value = String(normalized);
      if (onChange) onChange(normalized);
      refreshStatus();
    });
    return input;
  }

  function textareaControl(value, { placeholder = '', maxLength = 2000 } = {}) {
    const area = el('textarea', {
      class: 'jue-textarea',
      attrs: { placeholder, maxlength: String(maxLength), rows: '4' },
    });
    area.id = nextId('area');
    area.value = toStr(value);
    area.addEventListener('input', () => refreshStatus());
    return area;
  }

  function switchControl(labelText, checked, onChange, disabled = false) {
    const input = el('input', { attrs: { type: 'checkbox', 'aria-label': labelText } });
    input.checked = Boolean(checked);
    input.disabled = Boolean(disabled);
    input.addEventListener('change', () => {
      if (onChange) onChange(Boolean(input.checked));
      refreshStatus();
    });
    const wrapper = el('label', { class: 'jue-switch' }, [input, el('span', { text: labelText })]);
    return { node: wrapper, input };
  }

  function group(titleText, hintText, children) {
    const head = el('div', { class: 'jue-group__title' }, [
      el('span', { text: titleText }),
      hintText ? el('small', { text: hintText }) : null,
    ]);
    return el('section', { class: 'jue-group' }, [head, ...children]);
  }

  function tagEditor(initial, { placeholder = 'Nueva etiqueta…', disabled = false } = {}) {
    const values = tagList(initial);
    const tagsBox = el('div', { class: 'jue-tags' });
    const input = el('input', {
      class: 'input jue-input',
      attrs: { type: 'text', maxlength: String(MAX_TAG_LENGTH), placeholder, autocomplete: 'off' },
    });
    input.id = nextId('tag');
    input.dataset.jueTagInput = '1';
    const addBtn = el('button', { class: 'btn btn--sm', text: 'Agregar', attrs: { type: 'button' } });
    addBtn.disabled = disabled;
    input.disabled = disabled;

    function render() {
      tagsBox.textContent = '';
      if (!values.length) {
        tagsBox.appendChild(el('span', { class: 'jue-tag-empty', text: 'Sin etiquetas' }));
        return;
      }
      values.forEach((value, index) => {
        const chip = el('span', { class: 'jue-tag' }, [el('span', { text: value })]);
        const removeBtn = el('button', {
          class: 'jue-tag__x',
          text: '✕',
          attrs: { type: 'button', 'aria-label': `Quitar ${value}` },
          on: {
            click: () => {
              values.splice(index, 1);
              render();
              refreshStatus();
            },
          },
        });
        removeBtn.disabled = disabled;
        chip.appendChild(removeBtn);
        tagsBox.appendChild(chip);
      });
    }

    function addValue() {
      const value = input.value.trim();
      if (!value) return;
      if (values.some((item) => item.toLowerCase() === value.toLowerCase())) {
        toast(ctx, `La etiqueta "${value}" ya está agregada.`, 'info');
        input.value = '';
        return;
      }
      values.push(value);
      input.value = '';
      render();
      refreshStatus();
    }

    input.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      addValue();
    });
    addBtn.addEventListener('click', addValue);

    const node = el('div', {}, [
      tagsBox,
      el('div', { class: 'jue-tag-add' }, [input, addBtn]),
    ]);
    render();
    return { node, values: () => values.slice() };
  }

  /* ── modal: crear / editar / duplicar juego ───────────────────────────── */

  function defaultOrder() {
    return state.games.reduce((max, game) => Math.max(max, toInt(game.displayOrder, 0)), 0) + 1;
  }

  function uniqueGameId(desired, ignoreId = '') {
    const used = new Set(
      state.games
        .filter((game) => game.id !== ignoreId)
        .map((game) => game.id.toLowerCase()),
    );
    return uniqueId(desired, used, 'juego');
  }

  function autoTitleFromFile(file, folder) {
    const rawFile = toStr(file && file.name).replace(/\.exe$/i, '');
    const rawFolder = toStr(folder).replace(/[\\/]+$/g, '').split(/[\\/]/).filter(Boolean).pop() || '';
    const generic = /^(launcher|start|game|client|run|play|app|bootstrap)$/i.test(rawFile);
    let value = generic && rawFolder ? rawFolder : rawFile;
    value = value
      .replace(/[._-]+/g, ' ')
      .replace(/\b(v?\d+(?:\.\d+)+|x64|x86|win32|win64|launcher|start|game|client|setup|installer)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!value) value = rawFolder || rawFile || 'Juego';
    return value.charAt(0).toUpperCase() + value.slice(1);
  }

  function autoTitleKey(value) {
    return toStr(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function autoFolderOf(file, relativePath) {
    const rel = toStr(relativePath || (file && file.webkitRelativePath) || '').replace(/\\/g, '/');
    const parts = rel.split('/').filter(Boolean);
    if (parts.length > 1) return parts.slice(0, -1).join('/');
    const path = toStr(file && (file.path || file.webkitRelativePath)).replace(/\\/g, '/');
    const idx = path.lastIndexOf('/');
    return idx > 0 ? path.slice(0, idx) : '';
  }

  function autoExePath(file, relativePath) {
    const direct = toStr(file && (file.path || file.webkitRelativePath)).replace(/\//g, '\\');
    if (direct) return direct;
    const relative = toStr(relativePath).replace(/\//g, '\\');
    return relative ? `${relative}\\${file.name}` : toStr(file && file.name);
  }

  function pickMainExe(files, folderName) {
    if (!files.length) return null;
    if (files.length === 1) return files[0];
    const target = toStr(folderName).toLowerCase();
    const score = (entry) => {
      const name = toStr(entry.file.name).toLowerCase().replace(/\.exe$/i, '');
      let value = Math.min(40, (entry.file.size || 0) / (2 * 1024 * 1024));
      if (target && (name === target || target.includes(name) || name.includes(target))) value += 100;
      if (/^(launcher|start|game|client|run|play)$/.test(name)) value -= 40;
      if (/unins|setup|crash|unity|ue4|dxsetup|vcredist|update|prereq|redist/i.test(name)) value -= 120;
      return value;
    };
    return files.slice().sort((a, b) => score(b) - score(a))[0];
  }

  function groupExeCandidates(entries) {
    const groups = new Map();
    for (const entry of entries) {
      if (!/\.exe$/i.test(entry.file.name || '')) continue;
      const folder = entry.folder || autoFolderOf(entry.file, entry.relativePath);
      const key = folder || entry.file.name;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(entry);
    }
    const result = [];
    for (const [folder, files] of groups) {
      const folderName = folder.split(/[\\/]/).filter(Boolean).pop() || '';
      const main = folder ? pickMainExe(files, folderName) : files[0];
      if (main) result.push(main);
    }
    return result;
  }

  function collectDropEntries(dataTransfer) {
    const entries = [];
    const items = dataTransfer && dataTransfer.items ? Array.from(dataTransfer.items) : [];
    if (!items.length || !items.some((item) => typeof item.webkitGetAsEntry === 'function')) {
      const files = dataTransfer && dataTransfer.files ? Array.from(dataTransfer.files) : [];
      return Promise.resolve(files.map((file) => ({ file, folder: autoFolderOf(file, ''), relativePath: '' })));
    }
    async function walk(entry, relativePath) {
      if (!entry) return;
      if (entry.isFile) {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
        entries.push({ file, relativePath });
      } else if (entry.isDirectory && entries.length < 300) {
        const reader = entry.createReader();
        const readBatch = () => new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        let batch = await readBatch();
        while (batch && batch.length) {
          for (const child of batch) {
            const childPath = relativePath ? `${relativePath}/${child.name}` : child.name;
            await walk(child, childPath);
          }
          batch = await readBatch();
        }
      }
    }
    return (async () => {
      for (const item of items) {
        const entry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null;
        if (entry) await walk(entry, '');
      }
      if (!entries.length) {
        const files = dataTransfer.files ? Array.from(dataTransfer.files) : [];
        return files.map((file) => ({ file, folder: autoFolderOf(file, ''), relativePath: '' }));
      }
      return entries;
    })();
  }

  function inferCategoryFromGenres(data) {
    const categories = categoryNames();
    if (!categories.length) return '';
    const text = toStr((data && (data.genres || data.genre)) || '').toLowerCase();
    if (!text) return '';
    return categories.find((name) => {
      const lower = name.toLowerCase();
      return text.includes(lower) || lower.split(/[\s/]+/).some((part) => part && text.includes(part));
    }) || '';
  }

  function openGameSearchDialog() {
    if (!state.canEdit) return;
    let closeSearch = null;
    const queryInput = textControl('', { placeholder: 'Nombre del juego…', maxLength: 120 });
    queryInput.dataset.jueSearchInput = '1';
    const sourceSelect = el('select', { class: 'input jue-select', attrs: { 'aria-label': 'Fuente de búsqueda' } });
    for (const source of METADATA_SOURCES) sourceSelect.appendChild(el('option', { value: source.id, text: source.label }));
    const searchBtn = el('button', { class: 'btn btn--primary btn--sm', text: 'Buscar', attrs: { type: 'button' } });
    const status = el('div', { class: 'jue-search-status', attrs: { role: 'status' } });
    const results = el('div', { class: 'jue-search-results' });
    results.hidden = true;
    const manualLink = el('button', { class: 'jue-inline-btn', text: 'O editar los detalles manualmente →', attrs: { type: 'button' } });
    let busy = false;

    function openForm(result) {
      const prefill = result ? {
        title: toStr(result.title || result.name),
        appId: toStr(result.appId || result.steamAppId),
        description: toStr(result.description || result.summary),
        developer: toStr(result.developer || (Array.isArray(result.developers) ? result.developers.join(', ') : result.developers)),
        publisher: toStr(result.publisher || (Array.isArray(result.publishers) ? result.publishers.join(', ') : result.publishers)),
        releaseDate: toStr(result.releaseDate || result.released || result.year),
        genre: toStr(result.genre || (Array.isArray(result.genres) ? result.genres.join(', ') : result.genres)),
        posterUrl: toStr(result.coverUrl || result.posterUrl || result.cover || result.poster),
        bannerUrl: toStr(result.bannerUrl || result.banner || result.background),
        iconUrl: toStr(result.iconUrl || result.icon),
      } : null;
      if (typeof closeSearch === 'function') closeSearch();
      openGameDialog(prefill, { prefill: Boolean(prefill), focusExe: Boolean(prefill), fromSearch: Boolean(prefill) });
    }

    function renderResults(items, fallback) {
      results.textContent = '';
      if (!items.length) {
        results.hidden = true;
        setText(status, fallback ? 'Sin coincidencias locales. Podés agregar manualmente.' : 'Sin resultados. Probá otra fuente o agregá manualmente.');
        return;
      }
      results.hidden = false;
      for (const item of items.slice(0, 10)) {
        const button = el('button', { class: 'jue-search-result', attrs: { type: 'button' } });
        const thumb = el('span', { class: 'jue-search-result__thumb', text: '🎮' });
        const cover = toStr(item.coverUrl || item.posterUrl || item.cover || item.poster);
        if (cover) {
          const img = el('img', { attrs: { src: cover, alt: '', loading: 'lazy' } });
          img.addEventListener('error', () => img.remove());
          thumb.textContent = '';
          thumb.appendChild(img);
        }
        const rawYear = toStr(item.releaseDate || item.released || item.year);
        const yearMatch = rawYear.match(/(19|20)\d{2}/);
        const year = yearMatch ? yearMatch[0] : rawYear.slice(0, 4);
        const title = toStr(item.title || item.name) || 'Sin título';
        button.append(thumb, el('span', { class: 'jue-search-result__text' }, [
          el('strong', { text: title }),
          el('span', { class: 'muted', text: [year, toStr(item.developer || item.publishers || '')].filter(Boolean).join(' · ') }),
        ]));
        button.addEventListener('click', () => openForm(item));
        results.appendChild(button);
      }
      setText(status, `${items.length} resultado(s). Elegí uno para autocompletar.`);
    }

    async function runSearch() {
      if (busy) return;
      const query = queryInput.value.trim();
      if (!query) { status.textContent = 'Escribí un nombre para buscar.'; queryInput.focus(); return; }
      const source = sourceSelect.value || 'steam';
      busy = true;
      searchBtn.disabled = true;
      status.textContent = 'Buscando…';
      results.hidden = true;
      let items = [];
      let fallback = false;
      try {
        const response = await ctx.api.post('/config/game-metadata/lookup', { query, source });
        if (Array.isArray(response && response.results)) items = response.results;
        else if (response && response.result) items = [response.result];
        else if (response && (response.title || response.name)) items = [response];
      } catch (_err) { fallback = true; }
      if (!items.length) {
        fallback = true;
        const term = query.toLowerCase();
        items = state.games
          .filter((game) => game.title.toLowerCase().includes(term))
          .map((game) => ({
            title: game.title,
            appId: extractSteamAppId(game) || game.appId,
            releaseDate: game.releaseDate,
            developer: game.developer,
            publisher: game.publisher,
            coverUrl: game.posterUrl,
            bannerUrl: game.bannerUrl,
            iconUrl: game.iconUrl,
            description: game.description,
            genre: game.genre,
          }));
      }
      busy = false;
      if (searchBtn.isConnected) searchBtn.disabled = false;
      renderResults(items, fallback);
      if (fallback && items.length) status.textContent = 'La fuente no respondió; usando coincidencias locales. Elegí una para autocompletar.';
    }

    searchBtn.addEventListener('click', () => { void runSearch(); });
    queryInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      event.stopPropagation();
      void runSearch();
    });
    manualLink.addEventListener('click', () => openForm(null));

    const body = el('div', { class: 'jue-search-modal' }, [
      el('div', { class: 'jue-search-row' }, [queryInput, sourceSelect, searchBtn]),
      status,
      results,
      el('div', { class: 'jue-search-modal__foot' }, [manualLink]),
    ]);
    const hostBody = openModal(ctx, {
      title: 'Agregar juego',
      subtitle: 'Buscá el juego: si hay coincidencia se autocompleta todo y sólo queda elegir el ejecutable.',
      width: 'min(760px, calc(100vw - 48px))',
      build: (host) => {
        host.appendChild(body);
        setTimeout(() => { try { queryInput.focus(); } catch (_err) { /* sin foco */ } }, 30);
      },
      actions: [{ label: 'Cancelar', kind: 'ghost', onClick: (close) => close() }],
    });
    if (hostBody && typeof hostBody.__jueClose === 'function') closeSearch = hostBody.__jueClose;
  }

  function openAutoGameDialog() {
    if (!state.canEdit) return;
    const detected = [];
    let busy = false;
    const body = el('div', { class: 'jue-auto' });
    const dropzone = el('div', {
      class: 'jue-auto__drop',
      attrs: { role: 'button', tabindex: '0', 'aria-label': 'Arrastrar ejecutables o abrir el selector de archivos' },
    }, [
      el('span', { class: 'jue-auto__drop-icon', text: '⬇' }),
      el('strong', { text: 'Arrastrá el ejecutable del juego (.exe) o hacé clic para elegirlo' }),
      el('span', { class: 'muted', text: 'También podés soltar una carpeta o varios ejecutables. Se buscan carátula y datos en Steam.' }),
    ]);
    const fileInput = el('input', { class: 'jue-auto__file', attrs: { type: 'file', accept: '.exe', multiple: 'multiple', 'aria-label': 'Ejecutables de juegos' } });
    const folderInput = el('input', { class: 'jue-auto__file', attrs: { type: 'file', webkitdirectory: 'webkitdirectory', 'aria-label': 'Carpeta del juego' } });
    const links = el('div', { class: 'jue-auto__links' }, [
      el('button', { class: 'jue-inline-btn', text: 'Elegir ejecutables', attrs: { type: 'button' } }),
      el('button', { class: 'jue-inline-btn', text: 'Elegir carpeta', attrs: { type: 'button' } }),
      el('button', { class: 'jue-inline-btn', text: 'Agregar manualmente', attrs: { type: 'button' } }),
    ]);
    const list = el('div', { class: 'jue-auto__list' });
    const status = el('div', { class: 'jue-auto__status', attrs: { role: 'status' } });
    let footerPrimary = null;
    body.append(dropzone, links, status, list);
    status.textContent = 'Esperando ejecutables…';
    for (const node of [fileInput, folderInput]) body.appendChild(node);

    function updateActions() {
      const valid = detected.filter((item) => !item.duplicate);
      if (footerPrimary) {
        footerPrimary.textContent = `Agregar ${valid.length} juego(s)`;
        footerPrimary.disabled = !valid.length || busy;
      }
    }

    function renderCards() {
      list.textContent = '';
      if (!detected.length) {
        list.appendChild(el('p', { class: 'jue-hint', text: 'Los juegos detectados aparecerán acá antes de agregarlos.' }));
        updateActions();
        return;
      }
      for (const item of detected) {
        const card = el('article', { class: `jue-auto-card${item.duplicate ? ' jue-auto-card--dup' : ''}` });
  card.dataset.i18nSkip = '1';
        const preview = el('div', { class: 'jue-auto-card__poster' });
        if (item.data && (item.data.coverUrl || item.data.posterUrl || item.data.cover || item.data.poster)) {
          const img = el('img', { attrs: { src: item.data.coverUrl || item.data.posterUrl || item.data.cover || item.data.poster, alt: '', loading: 'lazy' } });
          img.addEventListener('error', () => img.remove());
          preview.appendChild(img);
        } else {
          preview.appendChild(el('span', { text: '🎮' }));
        }
        const info = el('div', { class: 'jue-auto-card__info' });
        info.appendChild(el('strong', { text: item.title }));
        const year = toStr(item.data && (item.data.releaseDate || item.data.released || item.data.year)).slice(0, 4);
        info.appendChild(el('span', { class: 'muted', text: [year, item.data && (item.data.developer || item.data.publishers), item.exePath].filter(Boolean).join(' · ') }));
        const badges = el('div', { class: 'jue-auto-card__badges' });
        if (item.status === 'loading') badges.appendChild(el('span', { class: 'jue-auto-card__badge', text: 'Buscando datos en Steam…' }));
        else if (item.status === 'ok') badges.appendChild(el('span', { class: 'jue-auto-card__badge is-ok', text: 'Auto-detectado' }));
        else if (item.status === 'fallback') badges.appendChild(el('span', { class: 'jue-auto-card__badge', text: item.data && item.data.posterUrl ? 'Sin datos de Steam; portada local' : 'Sin datos de Steam (portada manual)' }));
        else badges.appendChild(el('span', { class: 'jue-auto-card__badge is-warn', text: 'Sin datos de Steam (portada manual)' }));
        if (item.duplicate) badges.appendChild(el('span', { class: 'jue-auto-card__badge is-warn', text: 'Ya existe en el catálogo' }));
        info.appendChild(badges);
        const catSelect = el('select', { class: 'input jue-select jue-auto-card__cat', attrs: { 'aria-label': `Categoría de ${item.title}` } });
        catSelect.appendChild(el('option', { value: '', text: 'Sin categoría' }));
        for (const name of categoryNames()) catSelect.appendChild(el('option', { value: name, text: name }));
        catSelect.value = item.category || '';
        catSelect.addEventListener('change', () => { item.category = catSelect.value; });
        info.appendChild(catSelect);
        const cardActions = el('div', { class: 'jue-auto-card__actions' });
        const editBtn = el('button', { class: 'btn btn--sm', text: 'Editar detalles', attrs: { type: 'button' } });
        editBtn.addEventListener('click', () => {
          const closeAuto = body.__jueClose;
          if (typeof closeAuto === 'function') closeAuto();
          const prefill = {
            title: item.title,
            exePath: item.exePath,
            appId: item.data && (item.data.appId || item.data.steamAppId) || '',
            description: item.data && item.data.description || '',
            developer: item.data && item.data.developer || '',
            publisher: item.data && item.data.publisher || '',
            releaseDate: item.data && item.data.releaseDate || '',
            genre: item.data && (item.data.genres || item.data.genre) || '',
            posterUrl: item.data && (item.data.coverUrl || item.data.posterUrl) || '',
            bannerUrl: item.data && item.data.bannerUrl || '',
            iconUrl: item.data && item.data.iconUrl || '',
            categories: item.category ? [item.category] : [],
          };
          openGameDialog(prefill, { prefill: true });
        });
        const remove = el('button', { class: 'btn btn--sm btn--danger', text: 'Quitar', attrs: { type: 'button' } });
        remove.addEventListener('click', () => {
          const index = detected.indexOf(item);
          if (index >= 0) detected.splice(index, 1);
          renderCards();
        });
        cardActions.append(editBtn, remove);
        card.append(preview, info, cardActions);
        list.appendChild(card);
      }
      updateActions();
    }

    async function inspectCandidate(candidate) {
      candidate.status = 'loading';
      renderCards();
      const payload = {
        source: 'steam',
        query: candidate.title,
        appId: candidate.appId || undefined,
      };
      try {
        const response = await ctx.api.post('/config/game-metadata/lookup', payload);
        const data = normalizeMetadataResponse(response);
        if (data) {
          candidate.data = data;
          candidate.status = 'ok';
          if (data.title || data.name) candidate.title = toStr(data.title || data.name);
          candidate.category = inferCategoryFromGenres(data);
        } else {
          candidate.status = 'fallback';
        }
      } catch (_err) {
        candidate.status = 'fallback';
      }
      const dataAppId = toStr(candidate.data && (candidate.data.appId || candidate.data.steamAppId)).trim();
      if (dataAppId) candidate.appId = dataAppId;
      if (candidate.status !== 'ok') {
        const poster = findPosterByTitle(candidate.title);
        if (poster) candidate.data = { ...(candidate.data || {}), posterUrl: poster };
      }
      const titleKey = autoTitleKey(candidate.title);
      candidate.duplicate = state.games.some((game) => autoTitleKey(game.title) === titleKey
        || (candidate.appId && toStr(game.appId).trim() === candidate.appId))
        || detected.some((other) => other !== candidate && autoTitleKey(other.title) === titleKey);
      renderCards();
    }

    async function addCandidates(entries) {
      if (busy) return;
      busy = true;
      updateActions();
      const grouped = groupExeCandidates(entries);
      if (!grouped.length) {
        busy = false;
        status.textContent = 'No se encontraron ejecutables .exe.';
        updateActions();
        return;
      }
      for (const entry of grouped) {
        const folder = entry.folder || autoFolderOf(entry.file, entry.relativePath);
        const title = autoTitleFromFile(entry.file, folder);
        const appIdMatch = toStr(entry.file.name).match(/steam[-_ ]?(\d+)/i);
        detected.push({
          title,
          exePath: autoExePath(entry.file, entry.relativePath),
          appId: appIdMatch ? appIdMatch[1] : '',
          folder,
          data: null,
          status: 'loading',
          category: '',
          duplicate: false,
        });
      }
      renderCards();
      for (const item of detected.filter((entry) => entry.status === 'loading')) {
        await inspectCandidate(item);
      }
      busy = false;
      status.textContent = detected.some((item) => item.status === 'loading')
        ? 'Buscando…'
        : `${detected.filter((item) => item.status === 'ok').length} auto-detectado(s), ${detected.filter((item) => item.status === 'fallback').length} sin datos de Steam.`;
      updateActions();
    }

    async function handleFileList(files) {
      const entries = Array.from(files || []).map((file) => ({ file, folder: autoFolderOf(file, ''), relativePath: '' }));
      await addCandidates(entries);
    }

    function resetDetected() {
      detected.length = 0;
      status.textContent = 'Esperando ejecutables…';
      renderCards();
    }

    function addAll() {
      if (busy) return;
      const valid = detected.filter((item) => !item.duplicate);
      if (!valid.length) return;
      let added = 0;
      let withCover = 0;
      let withoutData = 0;
      let maxOrder = state.games.reduce((max, game) => Math.max(max, toInt(game.displayOrder, 0)), 0);
      for (const item of valid) {
        const itemAppId = item.appId || toStr(item.data && (item.data.appId || item.data.steamAppId)).trim();
        const duplicate = state.games.some((game) => autoTitleKey(game.title) === autoTitleKey(item.title)
          || (itemAppId && toStr(game.appId).trim() === itemAppId));
        if (duplicate) continue;
        maxOrder += 1;
        const raw = {
          id: item.appId ? `steam-${item.appId}` : uniqueGameId(item.title),
          title: item.title,
          exePath: item.exePath,
          appId: item.appId || (item.data && (item.data.appId || item.data.steamAppId)) || '',
          description: item.data && item.data.description || '',
          developer: item.data && item.data.developer || '',
          publisher: item.data && item.data.publisher || '',
          releaseDate: item.data && (item.data.releaseDate || item.data.released) || '',
          genre: item.data && (item.data.genres || item.data.genre) || '',
          posterUrl: item.data && (item.data.coverUrl || item.data.posterUrl) || '',
          bannerUrl: item.data && item.data.bannerUrl || '',
          iconUrl: item.data && item.data.iconUrl || '',
          categories: item.category ? [item.category] : [],
          displayOrder: maxOrder,
          enabled: true,
        };
        const game = normalizeGame(raw, state.games.length);
        state.games.push(game);
        added += 1;
        if (game.posterUrl) withCover += 1;
        if (item.status !== 'ok') withoutData += 1;
      }
      normalizeIdList(state.games);
      renderAll();
      resetDetected();
      const summary = `${added} agregado(s) · ${withCover} con portada · ${withoutData} sin datos`;
      toast(ctx, summary, added ? 'ok' : 'info');
      status.textContent = added ? `Listo: ${summary}. Podés arrastrar más ejecutables.` : 'No se agregó ningún juego.';
    }

    // Enlaces / eventos
    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        fileInput.click();
      }
    });
    dropzone.addEventListener('dragover', (event) => {
      event.preventDefault();
      dropzone.classList.add('is-dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
    dropzone.addEventListener('drop', async (event) => {
      event.preventDefault();
      dropzone.classList.remove('is-dragover');
      const entries = await collectDropEntries(event.dataTransfer);
      await addCandidates(entries);
    });
    fileInput.addEventListener('change', () => {
      const files = fileInput.files ? Array.from(fileInput.files) : [];
      fileInput.value = '';
      if (files.length) void handleFileList(files);
    });
    folderInput.addEventListener('change', () => {
      const files = folderInput.files ? Array.from(folderInput.files) : [];
      folderInput.value = '';
      if (files.length) void handleFileList(files);
    });
    const linkButtons = links.querySelectorAll('button');
    linkButtons[0].addEventListener('click', () => fileInput.click());
    linkButtons[1].addEventListener('click', () => folderInput.click());
    linkButtons[2].addEventListener('click', () => {
      const closeAuto = body.__jueClose;
      if (typeof closeAuto === 'function') closeAuto();
      openGameDialog(null);
    });


    const hostBody = openModal(ctx, {
      title: 'Agregar juego',
      subtitle: 'Soltá ejecutables o una carpeta: los datos y la portada se buscan automáticamente.',
      width: 'min(860px, calc(100vw - 48px))',
      build(host) {
        host.appendChild(body);
        renderCards();
        status.textContent = 'Esperando ejecutables…';
      },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close() },
        {
          label: 'Agregar otro',
          kind: 'ghost',
          onClick: () => { resetDetected(); fileInput.click(); },
        },
        { label: 'Agregar 0 juego(s)', kind: 'primary', onClick: () => addAll() },
      ],
    });
    if (hostBody && typeof hostBody.__jueClose === 'function') body.__jueClose = hostBody.__jueClose;
    if (hostBody && hostBody.__jueFoot) {
      footerPrimary = [...hostBody.__jueFoot.querySelectorAll('button')].find((button) => button.classList.contains('btn--primary')) || null;
      updateActions();
    }
  }

  function openGameDialog(game = null, { duplicate = false, prefill = false, focusExe = false, fromSearch = false } = {}) {
    if (!state.canEdit) return;
    const editing = Boolean(game && !duplicate && !prefill);
    const original = game || null;

    const draft = editing
      ? clone(game)
      : prefill && game
        ? { ...clone(DEFAULT_GAME), ...clone(game), id: toStr(game.id), displayOrder: defaultOrder() }
        : {
          ...clone(DEFAULT_GAME),
          ...(duplicate && original
            ? {
              ...clone(original),
              id: '',
              title: `${original.title} (copia)`,
              displayOrder: defaultOrder(),
            }
            : { displayOrder: defaultOrder() }),
        };

    let bodyEl = null;
    let idTouched = Boolean(draft.id);
    const errorEl = el('div', { class: 'jue-error-inline', attrs: { role: 'alert' }, hidden: true });

    // Identidad
    const titleInput = textControl(draft.title, { placeholder: 'ej. Counter-Strike 2', maxLength: 120 }, () => {
      if (!idTouched) {
        idInput.value = slugify(titleInput.value);
      }
    });
    titleInput.id = nextId('title');
    const idInput = textControl(draft.id, { placeholder: 'steam-730', maxLength: 80, mono: true }, () => {
      idTouched = true;
    });
    idInput.id = nextId('game-id');
    const appIdInput = textControl(draft.appId || extractSteamAppId(draft), {
      placeholder: '730', maxLength: 20, mono: true,
    });
    appIdInput.id = nextId('game-appid');
    appIdInput.addEventListener('input', () => {
      const value = appIdInput.value.replace(/[^0-9]/g, '');
      if (value && !editing) {
        idInput.value = `steam-${value}`;
        idTouched = true;
      }
    });
    const orderInput = numberControl(draft.displayOrder, { min: 0, max: 10099, step: 1 }, () => {});
    const enabledSwitch = switchControl('Juego activo (visible en el menú)', draft.enabled !== false, () => {});

    const identityGroup = group('Identidad', 'El id se usa como clave del juego en el menú.', [
      el('div', { class: 'jue-grid' }, [
        field('Título *', titleInput),
        field('Id interno', idInput, 'Si lo dejás vacío se genera solo a partir del título.'),
        field('AppID Steam', appIdInput, 'Opcional; se usa para buscar metadatos en Steam.'),
        field('Orden de aparición', orderInput, 'Los juegos se listan de menor a mayor.'),
        field('Estado', enabledSwitch.node),
      ]),
    ]);

    // Ejecución
    const exeInput = textControl(draft.exePath, { placeholder: 'Bada 2\\cashier\\BadaCashier.exe', maxLength: 500, mono: true });
    const argsInput = textControl(draft.arguments, { placeholder: '-fullscreen', maxLength: 500, mono: true });
    const workInput = textControl(draft.workingDir, { placeholder: 'Bada 2\\cashier', maxLength: 500, mono: true });
    const altExeInput = textControl(draft.altExePath, { placeholder: 'D:\\Juegos\\BadaCashier.exe', maxLength: 500, mono: true });
    const altArgsInput = textControl(draft.altArguments, { placeholder: '', maxLength: 500, mono: true });
    const altWorkInput = textControl(draft.altWorkingDir, { placeholder: 'D:\\Juegos', maxLength: 500, mono: true });

    const exeFileInput = el('input', { class: 'jue-auto__file', attrs: { type: 'file', accept: '.exe', 'aria-label': 'Elegir ejecutable principal' } });
    const exePickBtn = el('button', { class: 'btn btn--sm', text: 'Buscar…', attrs: { type: 'button' } });
    const exeWrap = el('div', { class: 'jue-exe-picker' }, [exeInput, exePickBtn, exeFileInput]);
    const exeDropHint = el('span', { class: 'jue-exe-drop-hint', text: 'Arrastrá el .exe acá o usá Buscar…' });
    exeWrap.appendChild(exeDropHint);
    exePickBtn.addEventListener('click', () => exeFileInput.click());
    const applyPrimaryExe = (file) => {
      if (!file) return;
      const path = toStr(file.path || file.webkitRelativePath || file.name);
      exeInput.value = path;
      exeInput.dispatchEvent(new Event('input', { bubbles: true }));
      if (!titleInput.value.trim()) {
        titleInput.value = autoTitleFromFile(file, '');
        titleInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (!workInput.value.trim()) {
        workInput.value = dirOf(path);
        workInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
    };
    exeFileInput.addEventListener('change', () => {
      const file = exeFileInput.files && exeFileInput.files[0] ? exeFileInput.files[0] : null;
      exeFileInput.value = '';
      applyPrimaryExe(file);
    });
    exeWrap.addEventListener('dragover', (event) => {
      event.preventDefault();
      exeWrap.classList.add('is-dragover');
    });
    exeWrap.addEventListener('dragleave', () => exeWrap.classList.remove('is-dragover'));
    exeWrap.addEventListener('drop', (event) => {
      event.preventDefault();
      exeWrap.classList.remove('is-dragover');
      const file = event.dataTransfer && event.dataTransfer.files ? event.dataTransfer.files[0] : null;
      applyPrimaryExe(file);
    });
    const exeLabelInput = textControl(draft.exeLabel || 'Principal', { placeholder: 'Principal', maxLength: 60 });
    const altExeLabelInput = textControl(draft.altExeLabel || 'Secundario', { placeholder: 'Secundario', maxLength: 60 });
    const altAdminSwitch = switchControl('Ejecutar como administrador', Boolean(draft.altRunAsAdmin), () => {});
    const adminSwitch = switchControl('Ejecutar como administrador', Boolean(draft.runAsAdmin), () => {});

    const useExeDir = el('button', { class: 'jue-inline-btn', text: 'Usar la carpeta del .exe', attrs: { type: 'button' } });
    useExeDir.addEventListener('click', () => {
      workInput.value = dirOf(exeInput.value);
      workInput.dispatchEvent(new Event('input'));
    });
    const useAltDir = el('button', { class: 'jue-inline-btn', text: 'Usar la carpeta del .exe alternativo', attrs: { type: 'button' } });
    useAltDir.addEventListener('click', () => {
      altWorkInput.value = dirOf(altExeInput.value);
      altWorkInput.dispatchEvent(new Event('input'));
    });

    const executionGroup = group('Ejecución', 'Rutas relativas a la carpeta base de juegos; se admiten espacios y acentos.', [
      el('div', { class: 'jue-subhead', text: 'Ejecutable principal' }),
      el('div', { class: 'jue-grid' }, [
        field('Etiqueta del ejecutable', exeLabelInput, 'Se muestra como nombre del acceso en el menú.'),
        field('Ejecutable principal *', exeWrap, 'Obligatorio salvo que el juego sea Web.'),
        field('Carpeta de trabajo', workInput),
        useExeDir,
        field('Argumentos', argsInput),
        field('Permisos', adminSwitch.node),
      ]),
      el('div', { class: 'jue-subhead', text: 'Segundo ejecutable (opcional)' }),
      el('div', { class: 'jue-grid' }, [
        field('Etiqueta del segundo ejecutable', altExeLabelInput),
        field('Segundo ejecutable', altExeInput, 'Para una PC con otra ubicación del juego.'),
        field('Carpeta de trabajo del segundo', altWorkInput),
        useAltDir,
        field('Argumentos del segundo', altArgsInput),
        field('Permisos del segundo', altAdminSwitch.node),
      ]),
    ]);

    // Tipo
    const webSwitch = switchControl('Es un juego Web (se abre una URL)', Boolean(draft.isWebUrl), (value) => {
      webInput.disabled = !value;
    });
    const webInput = textControl(draft.webUrl, { placeholder: 'https://ejemplo.com/juego', maxLength: 500, mono: true });
    webInput.disabled = !draft.isWebUrl;
    const typeGroup = group('Tipo', 'Un juego es Ejecutable (.exe) o Web (URL).', [
      el('div', { class: 'jue-grid' }, [
        field('Web', webSwitch.node),
        field('URL del juego Web *', webInput, 'Solo se usa si el juego es Web. Admite http(s):// o protocolos como steam://rungameid/730.'),
      ]),
    ]);

    // Metadatos
    const genreInput = textControl(draft.genre, { placeholder: 'Acción, Free to Play', maxLength: 120 });
    const devInput = textControl(draft.developer, { placeholder: 'Valve', maxLength: 120 });
    const publisherInput = textControl(draft.publisher, { placeholder: 'Valve', maxLength: 120 });
    const releaseInput = textControl(draft.releaseDate, { placeholder: '21 AGO 2012', maxLength: 60 });
    const descriptionArea = textareaControl(draft.description, { placeholder: 'Descripción que verá el cliente en el menú.', maxLength: 2000 });
    const metaGroup = group('Metadatos', 'Se muestran en la ficha del juego dentro del menú.', [
      el('div', { class: 'jue-grid jue-grid--three' }, [
        field('Género', genreInput),
        field('Desarrollador', devInput),
        field('Editor', publisherInput),
        field('Fecha de lanzamiento', releaseInput),
      ]),
      field('Descripción', descriptionArea),
    ]);

    // Imágenes
    const posterInput = textControl(draft.posterUrl, { placeholder: 'media/posters/steam-730.jpg', maxLength: 500, mono: true });
    const iconInput = textControl(draft.iconUrl, { placeholder: 'media/icons/juego.png', maxLength: 500, mono: true });
    const bannerInput = textControl(draft.bannerUrl, { placeholder: 'media/wallpapers/juego.jpg', maxLength: 500, mono: true });

    function imagePreviewFor(input) {
      const img = el('img', { class: 'jue-img-preview', attrs: { alt: '', loading: 'lazy' }, hidden: true });
      const sync = () => {
        const value = input.value.trim();
        if (value) {
          img.src = value;
          img.hidden = false;
        } else {
          img.removeAttribute('src');
          img.hidden = true;
        }
      };
      img.addEventListener('error', () => { img.hidden = true; });
      input.addEventListener('input', sync);
      sync();
      return img;
    }

    const posterPreview = imagePreviewFor(posterInput);
    const iconPreview = imagePreviewFor(iconInput);
    const bannerPreview = imagePreviewFor(bannerInput);
    const posterFile = el('input', {
      class: 'jue-img-file', type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif',
      attrs: { 'aria-label': 'Subir imagen de portada' },
    });
    const posterUploadBtn = el('button', { class: 'btn btn--sm', text: 'Subir imagen', attrs: { type: 'button' } });
    const posterUploadLabel = el('span', { class: 'jue-img-upload-status', text: '' });
    posterUploadBtn.addEventListener('click', () => posterFile.click());
    posterFile.addEventListener('change', async () => {
      const file = posterFile.files && posterFile.files[0] ? posterFile.files[0] : null;
      posterFile.value = '';
      if (!file) return;
      if (!/\.(png|jpe?g|webp|gif)$/i.test(file.name)) {
        setText(errorEl, 'Formato de imagen no permitido.');
        setHidden(errorEl, false);
        return;
      }
      if (file.size > 4 * 1024 * 1024) {
        setText(errorEl, 'La imagen supera el máximo de 4 MB.');
        setHidden(errorEl, false);
        return;
      }
      posterUploadBtn.disabled = true;
      setText(posterUploadLabel, 'Subiendo…');
      try {
        if (typeof ctx.isDemo === 'function' && ctx.isDemo()) {
          const dataUrl = await readFileAsDataUrl(file);
          posterInput.value = dataUrl;
          posterInput.dispatchEvent(new Event('input', { bubbles: true }));
          setText(posterUploadLabel, 'Imagen local (demo)');
        } else {
          const form = new FormData();
          form.append('file', file, file.name);
          const token = ctx && ctx.api && typeof ctx.api.token === 'string' ? ctx.api.token : '';
          const response = await fetch('/api/config/product-image/upload', {
            method: 'POST',
            headers: { 'X-Host-Token': token, Accept: 'application/json' },
            body: form,
          });
          let data = {};
          try { data = await response.json(); } catch (_err) { data = {}; }
          if (!response.ok) throw new Error((data && data.detail) || `No se pudo subir la imagen (HTTP ${response.status}).`);
          posterInput.value = data.url || data.image_path || '';
          posterInput.dispatchEvent(new Event('input', { bubbles: true }));
          setText(posterUploadLabel, 'Imagen subida');
        }
        setHidden(errorEl, true);
      } catch (err) {
        setText(errorEl, err && err.message ? err.message : 'No se pudo subir la imagen.');
        setHidden(errorEl, false);
        setText(posterUploadLabel, '');
      } finally {
        posterUploadBtn.disabled = false;
      }
    });

    const posterField = el('div', { class: 'jue-img-field' }, [posterInput, posterPreview, el('div', { class: 'jue-img-actions' }, [posterUploadBtn, posterFile, posterUploadLabel])]);
    const artStatus = el('div', { class: 'jue-search-status', attrs: { role: 'status' } });
    const artButton = (label, onClick, title) => {
      const button = el('button', { class: 'btn btn--sm', text: label, attrs: { type: 'button', title: title || '' } });
      button.addEventListener('click', onClick);
      return button;
    };
    const posterUrlBtn = artButton('Carátula desde URL', () => { posterInput.focus(); posterInput.select(); });
    const iconUrlBtn = artButton('Icono desde URL', () => { iconInput.focus(); iconInput.select(); });
    const bannerBtn = artButton('Banner', () => { bannerInput.focus(); bannerInput.select(); });
    const bannerUrlBtn = artButton('Banner desde URL', () => { bannerInput.focus(); bannerInput.select(); });
    const extractIconBtn = artButton('Extraer icono del exe', () => {
      setText(artStatus, 'La extracción del icono requiere una utilidad nativa; por ahora podés pegar la URL del icono.');
    });
    const steamLookupBtn = artButton('Buscar en Steam', () => { void lookupArt('steam', 'all'); });
    const steamGridPosterBtn = artButton('Buscar carátula en SteamGridDB', () => { void lookupArt('steamgrid', 'poster'); });
    const steamGridBannerBtn = artButton('Buscar banner en SteamGridDB', () => { void lookupArt('steamgrid', 'banner'); });
    const artButtonsRow = el('div', { class: 'jue-img-actions' }, [
      artButton('Poster', () => posterFile.click()),
      artButton('Icono', () => iconInput.focus()),
      extractIconBtn,
      posterUrlBtn,
      iconUrlBtn,
    ]);
    const bannerButtonsRow = el('div', { class: 'jue-img-actions' }, [
      bannerBtn,
      bannerUrlBtn,
      steamLookupBtn,
      steamGridPosterBtn,
      steamGridBannerBtn,
    ]);

    async function lookupArt(source, mode) {
      const buttons = [steamLookupBtn, steamGridPosterBtn, steamGridBannerBtn];
      for (const button of buttons) button.disabled = true;
      setText(artStatus, 'Buscando arte en la fuente…');
      try {
        const response = await ctx.api.post('/config/game-metadata/lookup', {
          source,
          query: titleInput.value.trim() || appIdInput.value.trim(),
          appId: appIdInput.value.trim() || undefined,
        });
        const data = normalizeMetadataResponse(response);
        if (!data) {
          setText(artStatus, 'La fuente no devolvió arte. Podés pegar una URL manualmente.');
          return;
        }
        if (mode === 'poster') {
          const cover = data.coverUrl || data.posterUrl || data.cover || data.poster;
          if (cover) {
            posterInput.value = toStr(cover);
            posterInput.dispatchEvent(new Event('input', { bubbles: true }));
            setText(artStatus, 'Carátula actualizada desde SteamGridDB.');
          } else {
            setText(artStatus, 'Sin carátula en la fuente.');
          }
        } else if (mode === 'banner') {
          const banner = data.bannerUrl || data.banner || data.background;
          if (banner) {
            bannerInput.value = toStr(banner);
            bannerInput.dispatchEvent(new Event('input', { bubbles: true }));
            setText(artStatus, 'Banner actualizado desde SteamGridDB.');
          } else {
            setText(artStatus, 'Sin banner en la fuente.');
          }
        } else {
          applyMetadataToDraft(data);
          setText(artStatus, 'Datos y arte completados desde Steam.');
        }
      } catch (_err) {
        setText(artStatus, 'No se pudo consultar la fuente de arte; podés pegar una URL.');
      } finally {
        for (const button of buttons) button.disabled = false;
      }
    }

    const imagesGroup = group('Arte del juego y banner', 'Ruta relativa a la carpeta del menú, URL o imagen subida. La portada se usa en la grilla.', [
      el('div', { class: 'jue-grid jue-grid--three' }, [
        field('Poster', posterField),
        field('Icono', el('div', { class: 'jue-img-field' }, [iconInput, iconPreview])),
        field('Banner', el('div', { class: 'jue-img-field' }, [bannerInput, bannerPreview])),
      ]),
      artButtonsRow,
      bannerButtonsRow,
      artStatus,
    ]);

    // Extras
    const libraryCatNames = categoryNames();
    const customCats = draft.categories.filter((name) => !libraryCatNames.includes(name));
    const categoriesEditor = tagEditor(customCats, { placeholder: 'Nueva categoría (Enter agrega)', disabled: !state.canEdit });
    const categoryChecks = new Map();
    const categoryPick = el('div', { class: 'jue-catpick' });
    for (const name of libraryCatNames) {
      const checkbox = el('input', { attrs: { type: 'checkbox', 'aria-label': `Categoría ${name}` } });
      checkbox.checked = draft.categories.includes(name);
      checkbox.disabled = !state.canEdit;
      categoryChecks.set(name, checkbox);
      categoryPick.appendChild(el('label', { class: 'jue-assign-item' }, [checkbox, el('span', { text: name })]));
    }
    if (!libraryCatNames.length) {
      categoryPick.appendChild(el('span', { class: 'jue-hint', text: 'Todavía no hay categorías creadas. Podés crearlas desde el botón Categorías del catálogo.' }));
    }
    const savePathsEditor = tagEditor(draft.savePaths, { placeholder: 'ej. %APPDATA%\\Juego', disabled: !state.canEdit });
    const favSwitch = switchControl('Favorito (destacado en el menú)', draft.isFavorite, () => {});
    const daySwitch = switchControl('Juego del día', draft.isGameOfDay, () => {});
    const trendingSwitch = switchControl('Destacado', draft.isTrending, () => {});
    const playCountInput = numberControl(draft.playCount, { min: 0, max: 999999, step: 1 }, () => {});
    playCountInput.disabled = true;
    const extrasGroup = group('Extras', 'Categorías, rutas de guardado y destacados.', [
      field('Categorías existentes', categoryPick, 'Seleccioná una o varias.'),
      field('Otras categorías', categoriesEditor.node, 'Se usan para agrupar en el menú. Enter agrega una nueva.'),
      field('Rutas de guardado', savePathsEditor.node, 'Opcional: carpetas de partidas guardadas.'),
      el('div', { class: 'jue-grid jue-grid--three' }, [
        field('Favorito', favSwitch.node),
        field('Juego del día', daySwitch.node),
        field('Destacado', trendingSwitch.node),
      ]),
      el('div', { class: 'jue-grid' }, [
        field('Reproducciones', playCountInput, 'Informativo: lo actualiza el menú al lanzar el juego.'),
      ]),
    ]);

    // Buscar metadatos
    const searchNameInput = textControl('', { placeholder: 'Nombre del juego para buscar…', maxLength: 120 });
    searchNameInput.dataset.jueSearchInput = '1';
    const searchSourceSelect = el('select', { class: 'input jue-select', attrs: { 'aria-label': 'Fuente de metadatos' } });
    for (const source of METADATA_SOURCES) {
      searchSourceSelect.appendChild(el('option', { value: source.id, text: source.label }));
    }
    const searchBtn = el('button', { class: 'btn btn--primary btn--sm', text: 'Buscar', attrs: { type: 'button' } });
    const searchStatus = el('div', { class: 'jue-search-status', attrs: { role: 'status' } });
    const searchResults = el('div', { class: 'jue-search-results' });
    searchResults.hidden = true;
    let searchBusy = false;

    function applyMetadataToDraft(data) {
      if (!data) return;
      const title = toStr(data.title || data.name).trim();
      if (title) {
        titleInput.value = title;
        titleInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const appId = toStr(data.appId || data.steamAppId).replace(/[^0-9]/g, '');
      if (appId) {
        appIdInput.value = appId;
        appIdInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const fields = [
        [descriptionArea, ['description', 'summary']],
        [devInput, ['developer', 'developers']],
        [publisherInput, ['publisher', 'publishers']],
        [releaseInput, ['releaseDate', 'released', 'year']],
        [genreInput, ['genre', 'genres']],
        [posterInput, ['coverUrl', 'posterUrl', 'cover', 'poster']],
        [bannerInput, ['bannerUrl', 'banner', 'background']],
        [iconInput, ['iconUrl', 'icon']],
      ];
      for (const [input, keys] of fields) {
        const value = keys.map((key) => data[key]).find((item) => item !== undefined && item !== null && item !== '');
        if (value === undefined) continue;
        input.value = Array.isArray(value) ? value.join(', ') : toStr(value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      setText(searchStatus, `Datos aplicados: ${title || 'resultado seleccionado'}. Revisá y completá lo que falte.`);
      setHidden(errorEl, true);
    }

    function renderSearchResults(items, message) {
      searchResults.textContent = '';
      if (!items.length) {
        searchResults.hidden = true;
        setText(searchStatus, message || 'Sin resultados.');
        return;
      }
      searchResults.hidden = false;
      for (const item of items.slice(0, 8)) {
        const button = el('button', { class: 'jue-search-result', attrs: { type: 'button' } });
        const thumb = el('span', { class: 'jue-search-result__thumb', text: '🎮' });
        const cover = toStr(item.coverUrl || item.posterUrl || item.cover || item.poster);
        if (cover) {
          const img = el('img', { attrs: { src: cover, alt: '', loading: 'lazy' } });
          img.addEventListener('error', () => img.remove());
          thumb.textContent = '';
          thumb.appendChild(img);
        }
        const rawYear = toStr(item.releaseDate || item.released || item.year);
        const yearMatch = rawYear.match(/(19|20)\d{2}/);
        const year = yearMatch ? yearMatch[0] : rawYear.slice(0, 4);
        const title = toStr(item.title || item.name) || 'Sin título';
        button.append(
          thumb,
          el('span', { class: 'jue-search-result__text' }, [
            el('strong', { text: title }),
            el('span', { class: 'muted', text: [year, toStr(item.developer || item.publishers || '')].filter(Boolean).join(' · ') }),
          ]),
        );
        button.addEventListener('click', () => applyMetadataToDraft(item));
        searchResults.appendChild(button);
      }
      setText(searchStatus, message || `${Math.min(items.length, 8)} resultado(s).`);
    }

    async function searchMetadata() {
      if (searchBusy) return;
      const query = searchNameInput.value.trim();
      if (!query) {
        setText(searchStatus, 'Escribí un nombre para buscar.');
        searchNameInput.focus();
        return;
      }
      const source = searchSourceSelect.value || 'steam';
      searchBusy = true;
      searchBtn.disabled = true;
      setText(searchStatus, 'Buscando…');
      searchResults.hidden = true;
      let items = [];
      let fallback = false;
      try {
        const response = await ctx.api.post('/config/game-metadata/lookup', { query, source });
        if (Array.isArray(response && response.results)) items = response.results;
        else if (response && response.result) items = [response.result];
        else if (response && (response.title || response.name)) items = [response];
      } catch (_err) {
        fallback = true;
      }
      if (!items.length) {
        fallback = true;
        const term = query.toLowerCase();
        items = state.games
          .filter((game) => game.title.toLowerCase().includes(term))
          .map((game) => ({
            title: game.title,
            appId: extractSteamAppId(game) || game.appId,
            releaseDate: game.releaseDate,
            developer: game.developer,
            coverUrl: game.posterUrl,
            description: game.description,
            genre: game.genre,
            bannerUrl: game.bannerUrl,
            iconUrl: game.iconUrl,
          }));
      }
      searchBusy = false;
      if (searchBtn.isConnected) searchBtn.disabled = false;
      renderSearchResults(items, fallback
        ? 'La fuente de metadatos no respondió; se muestran coincidencias locales.'
        : undefined);
    }

    searchBtn.addEventListener('click', () => { void searchMetadata(); });
    searchNameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        void searchMetadata();
      }
    });
    const searchGroup = group('Buscar metadatos', 'Consultá Steam, RAWG o SteamGridDB y completá los campos con un resultado.', [
      el('div', { class: 'jue-search-row' }, [searchNameInput, searchSourceSelect, searchBtn]),
      searchStatus,
      searchResults,
    ]);

    const prefillNote = fromSearch
      ? el('div', { class: 'jue-prefill-note', attrs: { role: 'status' }, text: 'Los datos ya se completaron; sólo elegí el ejecutable.' })
      : null;
    const form = el('div', { class: 'jue-form' }, [
      ...(prefillNote ? [prefillNote] : []),
      identityGroup,
      executionGroup,
      typeGroup,
      metaGroup,
      imagesGroup,
      extrasGroup,
      errorEl,
    ]);

    const submit = (close) => {
      const title = titleInput.value.trim();
      const isWeb = Boolean(webSwitch.input.checked);
      if (!title) {
        setText(errorEl, 'El título es obligatorio.');
        setHidden(errorEl, false);
        titleInput.focus();
        return;
      }
      let idValue = idInput.value.trim();
      if (!idValue) {
        idValue = uniqueGameId(slugify(title) || 'juego', editing ? game.id : '');
        idInput.value = idValue;
      }
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(idValue)) {
        setText(errorEl, 'El id solo admite letras, números, punto, guion y guion bajo (máx. 80).');
        setHidden(errorEl, false);
        idInput.focus();
        return;
      }
      const duplicateTitle = state.games.some(
        (item) => item.title.trim().toLowerCase() === title.toLowerCase() && (!editing || item !== game),
      );
      if (duplicateTitle) {
        setText(errorEl, `Ya existe un juego llamado "${title}".`);
        setHidden(errorEl, false);
        titleInput.focus();
        return;
      }
      const duplicateId = state.games.some(
        (item) => item.id.toLowerCase() === idValue.toLowerCase() && (!editing || item !== game),
      );
      if (duplicateId) {
        setText(errorEl, `Ya existe un juego con el id "${idValue}".`);
        setHidden(errorEl, false);
        idInput.focus();
        return;
      }
      const typedAppId = appIdInput.value.replace(/[^0-9]/g, '');
      const duplicateApp = typedAppId && state.games.some(
        (item) => toStr(item.appId).trim() === typedAppId && (!editing || item !== game),
      );
      if (duplicateApp) {
        setText(errorEl, `Ya existe un juego con el AppID ${typedAppId}.`);
        setHidden(errorEl, false);
        appIdInput.focus();
        return;
      }
      if (isWeb) {
        const url = webInput.value.trim();
        if (!url) {
          setText(errorEl, 'Un juego Web necesita la URL.');
          setHidden(errorEl, false);
          webInput.focus();
          return;
        }
        if (!isValidLaunchUrl(url)) {
          setText(errorEl, 'La URL debe tener un protocolo válido (https://, steam://, …).');
          setHidden(errorEl, false);
          webInput.focus();
          return;
        }
      } else if (!exeInput.value.trim() && !(editing && !toStr(original && original.exePath).trim())) {
        setText(errorEl, 'Un juego ejecutable necesita la ruta del .exe.');
        setHidden(errorEl, false);
        exeInput.focus();
        return;
      }
      setHidden(errorEl, true);

      const base = editing ? clone(game) : { ...clone(DEFAULT_GAME), ...(prefill && original ? clone(original) : {}), ...(duplicate && original ? clone(original) : {}) };
      base.id = idValue;
      base.title = title;
      base.appId = appIdInput.value.replace(/[^0-9]/g, '');
      base.exePath = isWeb ? '' : exeInput.value.trim();
      base.arguments = argsInput.value.trim();
      base.workingDir = workInput.value.trim();
      base.altExePath = altExeInput.value.trim();
      base.altArguments = altArgsInput.value.trim();
      base.altWorkingDir = altWorkInput.value.trim();
      base.exeLabel = exeLabelInput.value.trim();
      base.altExeLabel = altExeLabelInput.value.trim();
      base.runAsAdmin = Boolean(adminSwitch.input.checked);
      base.altRunAsAdmin = Boolean(altAdminSwitch.input.checked);
      base.isWebUrl = isWeb;
      base.webUrl = isWeb ? webInput.value.trim() : '';
      base.genre = genreInput.value.trim();
      base.developer = devInput.value.trim();
      base.publisher = publisherInput.value.trim();
      base.releaseDate = releaseInput.value.trim();
      base.description = descriptionArea.value.trim();
      base.iconUrl = iconInput.value.trim();
      base.posterUrl = posterInput.value.trim();
      base.bannerUrl = bannerInput.value.trim();
      const selectedCats = [...categoryChecks.entries()]
        .filter(([, checkbox]) => checkbox.checked)
        .map(([name]) => name);
      const mergedCats = [];
      for (const name of [...selectedCats, ...categoriesEditor.values()]) {
        const value = toStr(name).trim();
        if (value && !mergedCats.some((item) => item.toLowerCase() === value.toLowerCase())) mergedCats.push(value);
      }
      base.categories = mergedCats;
      base.savePaths = savePathsEditor.values();
      base.isFavorite = Boolean(favSwitch.input.checked);
      base.isGameOfDay = Boolean(daySwitch.input.checked);
      base.isTrending = Boolean(trendingSwitch.input.checked);
      base.enabled = Boolean(enabledSwitch.input.checked);
      base.displayOrder = Math.max(0, toInt(orderInput.value, 0));

      if (editing) {
        const index = state.games.indexOf(game);
        if (index >= 0) state.games[index] = base;
        else state.games.push(base);
      } else {
        state.games.push(base);
      }
      normalizeIdList(state.games.filter((item) => item.title));
      renderAll();
      close(true);
      toast(ctx, editing ? 'Juego actualizado.' : 'Juego agregado.');
    };

    openModal(ctx, {
      title: editing ? 'Editar juego' : (prefill ? 'Agregar juego' : (duplicate ? 'Duplicar juego' : 'Nuevo juego')),
      subtitle: fromSearch
        ? 'Revisá los datos y completá el ejecutable para terminar.'
        : 'Los cambios se guardan con el botón Guardar de la cabecera.',
      width: 'min(940px, calc(100vw - 48px))',
      build(body) {
        bodyEl = body;
        body.appendChild(form);
        attachEnterSubmit(body);
        try {
          if (focusExe || fromSearch) {
            setTimeout(() => { try { exeInput.focus(); } catch (_err) { /* sin foco */ } }, 60);
          } else {
            titleInput.focus();
          }
        } catch { /* noop */ }
      },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close(false) },
        {
          label: editing ? 'Guardar juego' : 'Agregar juego',
          kind: 'primary',
          onClick: (close) => submit(close),
        },
      ],
    });
    void bodyEl;
  }

  function duplicateGame(game) {
    if (!state.canEdit) return;
    openGameDialog(game, { duplicate: true });
  }

  async function deleteGame(game) {
    if (!state.canEdit) return;
    const ok = await askConfirm(ctx, {
      title: `Eliminar ${game.title}`,
      text: `Se quita "${game.title}" del catálogo. Esta acción no se puede deshacer hasta guardar.`,
      ok: 'Eliminar juego',
      cancel: 'Cancelar',
    });
    if (!ok) return;
    const index = state.games.indexOf(game);
    if (index >= 0) state.games.splice(index, 1);
    renderAll();
    toast(ctx, 'Juego eliminado.', 'info');
  }

  /* ── modal: ajustes del menú ──────────────────────────────────────────── */

  /* ── modal: configuración COMPLETA del menú ───────────────────────────── */

  const MENU_TABS = [
    { id: 'identity', label: 'Identidad' },
    { id: 'theme', label: 'Tema' },
    { id: 'landing', label: 'Portada' },
    { id: 'library', label: 'Biblioteca' },
    { id: 'rates', label: 'Tarifas' },
    { id: 'rules', label: 'Reglas' },
    { id: 'announcements', label: 'Anuncios' },
    { id: 'splash', label: 'Splash y partidas' },
    { id: 'quickapps', label: 'Accesos rápidos' },
    { id: 'advanced', label: 'Avanzado' },
  ];

  function splitLines(value) {
    return toStr(value).split('\n').map((line) => line.trim()).filter(Boolean);
  }

  function hexToRgba(hex, alpha) {
    const normalized = normalizeHexInput(hex) || DEFAULT_THEME.accent;
    const raw = normalized.slice(1);
    const r = parseInt(raw.slice(0, 2), 16);
    const g = parseInt(raw.slice(2, 4), 16);
    const b = parseInt(raw.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function openMenuDialog() {
    if (!state.canEdit) return;

    const draft = clone(state.menu);
    if (!Array.isArray(draft.quick_apps)) draft.quick_apps = [];
    if (!Array.isArray(draft.customPresets)) draft.customPresets = [];
    if (!isPlainObject(draft.ratesStyle)) draft.ratesStyle = {};
    if (!isPlainObject(draft.rulesStyle)) draft.rulesStyle = {};
    if (!isPlainObject(draft.tickerStyle)) draft.tickerStyle = {};
    if (!isPlainObject(draft.integrations)) draft.integrations = { rawgKey: '', steamGridDbKey: '' };

    const rawColors = new Map(); // clave lógica -> texto hex tal como lo escribió el usuario
    let layoutJsonInvalid = false;
    let bodyEl = null;
    let navEl = null;
    let contentEl = null;
    let previewEl = null;
    let activeTab = MENU_TABS[0].id;

    /* ── controles específicos del editor ──────────────────────────────── */

    function selectControl(value, options, onChange) {
      const current = toStr(value);
      const list = options.map(([val, labelText]) => [String(val), labelText]);
      if (current && !list.some(([val]) => val === current)) list.unshift([current, current]);
      const select = el('select', { class: 'input jue-input jue-select' });
      for (const [val, labelText] of list) select.appendChild(el('option', { text: labelText, attrs: { value: val } }));
      select.value = current && list.some(([val]) => val === current) ? current : (list[0] ? list[0][0] : '');
      select.addEventListener('change', () => { if (onChange) onChange(select.value); });
      return select;
    }

    function colorField(key, labelText, value, fallback, onChange, hint) {
      const initial = normalizeHexInput(value) || fallback;
      rawColors.set(key, initial);
      const picker = el('input', {
        class: 'jue-color__picker',
        attrs: { type: 'color', value: initial, 'aria-label': labelText },
      });
      const text = el('input', {
        class: 'input jue-input jue-input--mono jue-color__hex',
        attrs: { type: 'text', maxlength: '7', spellcheck: 'false', placeholder: '#rrggbb' },
      });
      text.value = initial;
      const errorEl = el('span', { class: 'jue-hint jue-color__err', text: 'Hex inválido (ej. #22d3ee)', hidden: true });
      function apply(raw) {
        rawColors.set(key, raw);
        const normalized = normalizeHexInput(raw);
        errorEl.hidden = Boolean(normalized);
        text.classList.toggle('jue-input--bad', !normalized);
        if (normalized) {
          picker.value = normalized;
          onChange(normalized);
        }
      }
      picker.addEventListener('input', () => { text.value = picker.value; apply(picker.value); });
      text.addEventListener('input', () => {
        apply(text.value);
        const normalized = normalizeHexInput(text.value);
        if (normalized) picker.value = normalized;
      });
      const row = el('div', { class: 'jue-color-row' }, [picker, text]);
      const wrapper = el('label', { class: 'jue-field jue-color-field' }, [
        el('span', { class: 'jue-field__label', text: labelText }),
        row,
        errorEl,
      ]);
      if (hint) wrapper.appendChild(el('span', { class: 'jue-hint', text: hint }));
      return wrapper;
    }

    function linesArea(values, onChange, { placeholder = 'Una por línea…', rows = 5 } = {}) {
      const area = el('textarea', {
        class: 'jue-textarea',
        attrs: { rows: String(rows), spellcheck: 'false', placeholder },
      });
      area.value = (Array.isArray(values) ? values : []).join('\n');
      area.addEventListener('input', () => {
        onChange(splitLines(area.value));
        markChanged();
      });
      return area;
    }

    function stringListEditor(values, onChange, { placeholder = '', emptyText = 'Sin elementos.' } = {}) {
      const list = el('div', { class: 'jue-list-rows' });
      function render() {
        list.textContent = '';
        if (!values.length) list.appendChild(el('p', { class: 'jue-hint', text: emptyText }));
        values.forEach((value, index) => {
          const input = el('input', {
            class: 'input jue-input jue-input--mono',
            attrs: { type: 'text', placeholder, spellcheck: 'false' },
          });
          input.value = value;
          input.addEventListener('input', () => {
            values[index] = input.value;
            onChange(values);
            markChanged();
          });
          const removeBtn = el('button', {
            class: 'btn btn--sm btn--danger',
            text: '✕',
            attrs: { type: 'button', 'aria-label': `Quitar elemento ${index + 1}` },
          });
          removeBtn.addEventListener('click', () => {
            values.splice(index, 1);
            onChange(values);
            render();
            markChanged();
          });
          list.appendChild(el('div', { class: 'jue-list-row' }, [input, removeBtn]));
        });
      }
      render();
      const addBtn = el('button', { class: 'btn btn--sm', text: '+ Agregar', attrs: { type: 'button' } });
      addBtn.addEventListener('click', () => {
        values.push('');
        onChange(values);
        render();
        markChanged();
      });
      return el('div', { class: 'jue-list-editor' }, [list, addBtn]);
    }

    function styleEditor(styleKey, target, defaults, { sizeMin, sizeMax, sizeDefault }) {
      const colorTitleKey = `${styleKey}.titleColor`;
      const colorTextKey = `${styleKey}.textColor`;
      const grid = el('div', { class: 'jue-grid jue-grid--three' }, [
        colorField(colorTitleKey, 'Color del título', target.titleColor, defaults.titleColor,
          (value) => { target.titleColor = value; markChanged(); }),
        colorField(colorTextKey, 'Color del texto', target.textColor, defaults.textColor,
          (value) => { target.textColor = value; markChanged(); }),
        field('Fuente', selectControl(target.font === undefined ? defaults.font : target.font, FONT_OPTIONS,
          (value) => { target.font = value; markChanged(); })),
        field('Efecto', selectControl(target.effect === undefined ? defaults.effect : target.effect, EFFECT_OPTIONS,
          (value) => { target.effect = value; markChanged(); })),
        field('Tamaño (px)', numberControl(
          target.size === undefined ? (sizeDefault || defaults.size) : target.size,
          { min: sizeMin, max: sizeMax, step: 1 },
          (value) => { target.size = value; markChanged(); },
        )),
      ]);
      return el('div', {}, [
        el('p', { class: 'jue-hint', text: 'Se aplican al menú al guardar. Las claves de estilo que no veas acá se conservan tal cual.' }),
        grid,
      ]);
    }

    function tickerStyleEditor() {
      const style = draft.tickerStyle;
      const defaults = DEFAULT_TICKER_STYLE;
      return el('div', {}, [
        el('div', { class: 'jue-grid jue-grid--three' }, [
          colorField('tickerStyle.color', 'Color del texto', style.color, defaults.color,
            (value) => { style.color = value; markChanged(); }),
          colorField('tickerStyle.background', 'Color de fondo', style.background, defaults.background,
            (value) => { style.background = value; markChanged(); }),
          field('Fondo transparente', switchControl(
            'Fondo transparente',
            style.transparent === undefined ? defaults.transparent : style.transparent,
            (value) => { style.transparent = value; markChanged(); },
          ).node),
          field('Fuente', selectControl(style.font === undefined ? defaults.font : style.font, FONT_OPTIONS,
            (value) => { style.font = value; markChanged(); })),
          field('Tamaño (px)', numberControl(style.size === undefined ? defaults.size : style.size,
            { min: 8, max: 40, step: 1 }, (value) => { style.size = value; markChanged(); })),
          field('Grosor', selectControl(String(style.weight === undefined ? defaults.weight : style.weight),
            TICKER_WEIGHT_OPTIONS, (value) => { style.weight = Number(value); markChanged(); })),
          field('Espaciado entre letras (px)', numberControl(style.spacing === undefined ? defaults.spacing : style.spacing,
            { min: 0, max: 12, step: '0.1' }, (value) => { style.spacing = value; markChanged(); })),
          field('Mayúsculas', selectControl(style.transform === undefined ? defaults.transform : style.transform,
            [['uppercase', 'Sí'], ['none', 'No']], (value) => { style.transform = value; markChanged(); })),
          field('Efecto', selectControl(style.effect === undefined ? defaults.effect : style.effect, EFFECT_OPTIONS,
            (value) => { style.effect = value; markChanged(); })),
        ]),
        el('p', { class: 'jue-hint', text: 'Las claves de estilo que no veas acá se conservan tal cual.' }),
      ]);
    }

    function layoutJsonArea() {
      const area = el('textarea', {
        class: 'jue-textarea jue-json-area',
        attrs: { rows: '12', spellcheck: 'false' },
      });
      area.value = JSON.stringify(draft.layout || {}, null, 2);
      const status = el('span', { class: 'jue-hint', text: 'JSON válido' });
      function validate() {
        try {
          const parsed = JSON.parse(area.value);
          if (!isPlainObject(parsed)) throw new Error('debe ser un objeto JSON');
          draft.layout = parsed;
          layoutJsonInvalid = false;
          status.textContent = 'JSON válido: se guarda tal cual (anchors, positions, hero…).';
          status.className = 'jue-hint jue-hint--ok';
        } catch (err) {
          layoutJsonInvalid = true;
          status.textContent = `JSON inválido: ${errMsg(err)}`;
          status.className = 'jue-hint jue-hint--err';
        }
      }
      area.addEventListener('input', validate);
      validate();
      return el('div', {}, [area, status]);
    }

    /* ── vista previa lateral ──────────────────────────────────────────── */

    function paintPreview() {
      if (!previewEl) return;
      previewEl.textContent = '';
      const theme = {
        accent: normalizeHexInput(draft.theme.accent) || DEFAULT_THEME.accent,
        accent2: normalizeHexInput(draft.theme.accent2) || DEFAULT_THEME.accent2,
        background: normalizeHexInput(draft.theme.background) || DEFAULT_THEME.background,
      };
      const mock = el('div', { class: 'jue-menu-preview__mock' });
      mock.style.background = theme.background;
      mock.style.borderColor = hexToRgba(theme.accent, 0.6);

      const brand = el('div', { class: 'jue-menu-preview__brand' });
      const shop = el('strong', { text: draft.shopName || DEFAULT_MENU.shopName });
      shop.style.color = theme.accent2;
      shop.style.textShadow = `0 0 10px ${hexToRgba(theme.accent2, 0.45)}`;
      const tagline = el('span', { text: draft.tagline || '' });
      tagline.style.color = theme.accent;
      brand.append(shop, tagline);

      const grid = el('div', { class: 'jue-menu-preview__grid' });
      grid.style.gridTemplateColumns = `repeat(${Math.min(8, Math.max(2, toInt(draft.columns, 4)))}, minmax(0, 1fr))`;
      for (let index = 0; index < Math.min(12, Math.max(2, toInt(draft.columns, 4)) * 2); index += 1) {
        const cell = el('div', { class: 'jue-menu-preview__cell', attrs: { 'aria-hidden': 'true' } });
        cell.style.background = index === 0 ? hexToRgba(theme.accent, 0.35) : hexToRgba(theme.accent, 0.12);
        cell.style.borderColor = hexToRgba(theme.accent, 0.35);
        grid.appendChild(cell);
      }

      const rates = el('div', { class: 'jue-menu-preview__rates' });
      rates.style.color = theme.accent;
      const regularFirst = (draft.rates.regular || [])[0];
      const vipFirst = (draft.rates.vip || [])[0];
      const legacyHours = draft.rates.hour_standard !== undefined
        ? `Hora: ${state.fmt.money(draft.rates.hour_standard)}` : '';
      rates.textContent = [regularFirst, vipFirst, legacyHours].filter(Boolean).join('  ·  ') || 'Sin tarifas configuradas';

      const meta = el('div', { class: 'jue-menu-preview__meta' });
      meta.style.color = hexToRgba(theme.accent2, 0.9);
      meta.textContent = `${draft.themePreset} · ${draft.language.toUpperCase()} · ${toInt(draft.columns, 4)} columnas`;
      const counters = el('div', { class: 'jue-menu-preview__meta' });
      counters.style.color = hexToRgba(theme.accent2, 0.7);
      counters.textContent = `${draft.rules.length} reglas · ${draft.announcements.length} anuncios · ${draft.quick_apps.length} accesos`;

      mock.append(brand, grid, rates, meta, counters);
      previewEl.appendChild(el('div', { class: 'jue-menu-preview__title', text: 'Vista previa' }));
      previewEl.appendChild(mock);
      previewEl.appendChild(el('p', {
        class: 'jue-hint',
        text: 'Mini-mock del menú del cliente: se actualiza con tus cambios, no es una copia real.',
      }));
    }

    function markChanged() {
      paintPreview();
    }

    /* ── sub-pestaña: identidad ────────────────────────────────────────── */

    function renderIdentityTab() {
      const shopInput = textControl(draft.shopName, { placeholder: 'Ranch-Geek', maxLength: 80 });
      shopInput.addEventListener('input', () => { draft.shopName = shopInput.value; markChanged(); });
      const branchInput = textControl(draft.branchName, { placeholder: 'SUCURSAL PRINCIPAL', maxLength: 80 });
      branchInput.addEventListener('input', () => { draft.branchName = branchInput.value; markChanged(); });
      const taglineInput = textControl(draft.tagline, { placeholder: 'ZONA GAMER', maxLength: 120 });
      taglineInput.addEventListener('input', () => { draft.tagline = taglineInput.value; markChanged(); });
      const logoInput = textControl(draft.logoUrl, { placeholder: 'media/branding/logo-ranch-geek.png', maxLength: 500, mono: true });
      const logoPreview = el('div', { class: 'jue-logo-preview' });
      function paintLogo() {
        logoPreview.textContent = '';
        const value = logoInput.value.trim();
        if (/^https?:\/\//i.test(value) || /^data:image\//i.test(value)) {
          const img = el('img', { attrs: { src: value, alt: 'Vista previa del logo' } });
          img.addEventListener('error', () => {
            logoPreview.textContent = '';
            logoPreview.appendChild(el('span', { class: 'jue-hint', text: 'No se pudo cargar la imagen.' }));
          });
          logoPreview.appendChild(img);
        } else {
          logoPreview.appendChild(el('span', {
            class: 'jue-hint',
            text: value ? 'Ruta relativa del menú (la vista previa sólo aplica a URLs http/https).' : 'Sin logo.',
          }));
        }
      }
      logoInput.addEventListener('input', () => { draft.logoUrl = logoInput.value.trim(); paintLogo(); markChanged(); });
      paintLogo();

      const languageSelect = selectControl(draft.language, LANGUAGES.map((item) => [item.value, item.label]),
        (value) => { draft.language = value; markChanged(); });
      const gamesRootInput = textControl(draft.games_root, { placeholder: 'C:\\Juegos', maxLength: 500, mono: true });
      gamesRootInput.addEventListener('input', () => { draft.games_root = gamesRootInput.value.trim(); markChanged(); });

      const columnsInput = numberControl(draft.columns, { min: 2, max: 8, step: 1 },
        (value) => { draft.columns = value; markChanged(); });
      const clockSwitch = switchControl('Mostrar reloj', draft.showClock, (value) => { draft.showClock = value; markChanged(); });
      const balanceSwitch = switchControl('Mostrar saldo', draft.showBalance, (value) => { draft.showBalance = value; markChanged(); });
      const legacyRatesSwitch = switchControl('Mostrar tarifas (panel propio)', draft.showRates,
        (value) => { draft.showRates = value; markChanged(); });

      contentEl.appendChild(group('Identidad del menú', 'Lo primero que ve el cliente al abrir el menú.', [
        el('div', { class: 'jue-grid' }, [
          field('Nombre del local *', shopInput),
          field('Sucursal', branchInput, 'Se muestra si el layout tiene "Mostrar sucursal".'),
          field('Tagline / eslogan', taglineInput),
          field('Idioma', languageSelect),
          field('Logo', logoInput, 'Ruta media/ del menú o una URL https.'),
          field('Carpeta base de juegos', gamesRootInput,
            'Clave nuestra (extensión): resuelve los exePath relativos del catálogo. El menú del dueño no la usa.'),
        ]),
        logoPreview,
      ]));

      contentEl.appendChild(group('Compatibilidad con el panel propio', 'Claves que usa nuestro panel; el menú del dueño las ignora.', [
        el('div', { class: 'jue-grid jue-grid--three' }, [
          field('Columnas', columnsInput, 'Grilla del panel propio (2-8).'),
          field('Reloj', clockSwitch.node),
          field('Saldo', balanceSwitch.node),
          field('Tarifas', legacyRatesSwitch.node),
        ]),
      ]));
    }

    /* ── sub-pestaña: tema ─────────────────────────────────────────────── */

    function renderThemeTab() {
      const presetSelect = selectControl(draft.themePreset,
        [...THEME_PRESETS.map((preset) => [preset.id, preset.name]), ['custom', 'Personalizado']],
        (value) => {
          draft.themePreset = value;
          const preset = THEME_PRESETS.find((item) => item.id === value);
          if (preset) {
            draft.theme = { ...draft.theme, accent: preset.accent, accent2: preset.accent2, background: preset.background };
            rawColors.delete('theme.accent');
            rawColors.delete('theme.accent2');
            rawColors.delete('theme.background');
            renderTab();
          } else {
            markChanged();
          }
        });

      const resetBtn = el('button', { class: 'btn btn--sm', text: 'Restablecer tema', attrs: { type: 'button' } });
      resetBtn.addEventListener('click', () => {
        const preset = THEME_PRESETS.find((item) => item.id === draft.themePreset) || THEME_PRESETS[3];
        draft.theme = { ...draft.theme, accent: preset.accent, accent2: preset.accent2, background: preset.background };
        rawColors.delete('theme.accent');
        rawColors.delete('theme.accent2');
        rawColors.delete('theme.background');
        renderTab();
        paintPreview();
      });

      const colors = el('div', { class: 'jue-grid jue-grid--three' }, [
        colorField('theme.accent', 'Color de acento', draft.theme.accent, DEFAULT_THEME.accent,
          (value) => { draft.theme.accent = value; draft.themePreset = 'custom'; markChanged(); }),
        colorField('theme.accent2', 'Color secundario', draft.theme.accent2, DEFAULT_THEME.accent2,
          (value) => { draft.theme.accent2 = value; draft.themePreset = 'custom'; markChanged(); }),
        colorField('theme.background', 'Color de fondo', draft.theme.background, DEFAULT_THEME.background,
          (value) => { draft.theme.background = value; draft.themePreset = 'custom'; markChanged(); }),
      ]);

      contentEl.appendChild(group('Tema visual', 'Preset del menú y colores; al tocar un color el preset pasa a "Personalizado".', [
        el('div', { class: 'jue-grid' }, [
          field('Preset', presetSelect, 'Presets reales que entiende el menú (THEME_PRESETS del dueño).'),
          field('', resetBtn),
        ]),
        colors,
        el('p', { class: 'jue-hint', text: 'Nota: el menú sólo interpreta theme.accent, theme.accent2 y theme.background.' }),
      ]));
    }

    /* ── sub-pestaña: portada ──────────────────────────────────────────── */

    function renderLandingTab() {
      const backgroundInput = textControl(draft.landingBackground,
        { placeholder: 'media/branding/electron-landing.svg', maxLength: 500, mono: true });
      backgroundInput.addEventListener('input', () => { draft.landingBackground = backgroundInput.value.trim(); markChanged(); });
      const videoInput = textControl(draft.landingVideo,
        { placeholder: 'media/video/intro.mp4', maxLength: 500, mono: true });
      videoInput.addEventListener('input', () => { draft.landingVideo = videoInput.value.trim(); markChanged(); });
      const wallpapers = stringListEditor(draft.landingWallpapers,
        (values) => { draft.landingWallpapers = values; }, {
          placeholder: 'media/wallpapers/fondo-1.jpg',
          emptyText: 'Sin wallpapers de portada.',
        });
      const shuffleSwitch = switchControl('Rotar wallpapers automáticamente',
        draft.enableWallpaperShuffle, (value) => { draft.enableWallpaperShuffle = value; markChanged(); });
      const intervalInput = numberControl(draft.wallpaperInterval, { min: 3, max: 3600, step: 1 },
        (value) => { draft.wallpaperInterval = value; markChanged(); });

      contentEl.appendChild(group('Portada (landing)', 'Fondo, video y wallpapers de la pantalla de inicio.', [
        el('div', { class: 'jue-grid' }, [
          field('Background', backgroundInput, 'Ruta relativa a la carpeta del menú.'),
          field('Video', videoInput, 'MP4/WEBM/OGV en bucle, silenciado.'),
        ]),
        field('Wallpapers de portada', wallpapers),
        el('div', { class: 'jue-grid jue-grid--three' }, [
          field('Rotación automática', shuffleSwitch.node),
          field('Intervalo de rotación (segundos)', intervalInput, 'Mínimo 3 segundos.'),
        ]),
      ]));
    }

    /* ── sub-pestaña: biblioteca ───────────────────────────────────────── */

    function renderLibraryTab() {
      const backgroundInput = textControl(draft.libraryBackground,
        { placeholder: 'media/branding/electron-library.svg', maxLength: 500, mono: true });
      backgroundInput.addEventListener('input', () => { draft.libraryBackground = backgroundInput.value.trim(); markChanged(); });
      const videoInput = textControl(draft.libraryVideo,
        { placeholder: 'media/video/biblioteca.mp4', maxLength: 500, mono: true });
      videoInput.addEventListener('input', () => { draft.libraryVideo = videoInput.value.trim(); markChanged(); });
      const wallpapers = stringListEditor(draft.libraryWallpapers,
        (values) => { draft.libraryWallpapers = values; }, {
          placeholder: 'media/wallpapers/biblioteca-1.jpg',
          emptyText: 'Sin wallpapers de biblioteca.',
        });

      const categories = draft.library.categories;
      const sorted = categories.slice().sort((a, b) => toInt(a.order, 0) - toInt(b.order, 0));
      const rows = el('div', { class: 'jue-list-rows' });
      sorted.forEach((category, index) => {
        const nameInput = textControl(category.name, { placeholder: 'NOMBRE', maxLength: 40 });
        nameInput.addEventListener('input', () => { category.name = nameInput.value; markChanged(); });
        const idInput = textControl(category.id, { placeholder: 'id-categoria', maxLength: 40, mono: true });
        idInput.addEventListener('input', () => { category.id = idInput.value.trim(); markChanged(); });
        const orderInput = numberControl(category.order, { min: 0, max: 10099, step: 1 },
          (value) => { category.order = value; renderTab(); });
        const visibleSwitch = switchControl('Visible', category.visible !== false,
          (value) => { category.visible = value; markChanged(); });
        const upBtn = el('button', { class: 'btn btn--sm', text: '↑', attrs: { type: 'button', 'aria-label': 'Subir categoría' } });
        upBtn.disabled = index === 0;
        upBtn.addEventListener('click', () => {
          if (index === 0) return;
          const previous = sorted[index - 1];
          const tmp = category.order;
          category.order = previous.order;
          previous.order = tmp;
          renderTab();
        });
        const downBtn = el('button', { class: 'btn btn--sm', text: '↓', attrs: { type: 'button', 'aria-label': 'Bajar categoría' } });
        downBtn.disabled = index === sorted.length - 1;
        downBtn.addEventListener('click', () => {
          if (index >= sorted.length - 1) return;
          const next = sorted[index + 1];
          const tmp = category.order;
          category.order = next.order;
          next.order = tmp;
          renderTab();
        });
        const deleteBtn = el('button', { class: 'btn btn--sm btn--danger', text: 'Eliminar', attrs: { type: 'button' } });
        deleteBtn.addEventListener('click', () => {
          void (async () => {
            const ok = await askConfirm(ctx, {
              title: `Eliminar categoría "${category.name}"`,
              text: 'Los juegos no se borran: sólo dejan de estar en esta categoría hasta que guardes.',
              ok: 'Eliminar categoría',
              cancel: 'Cancelar',
            });
            if (!ok) return;
            draft.library.categories = categories.filter((item) => item.id !== category.id);
            if (draft.library.defaultTab === category.id) draft.library.defaultTab = 'all';
            markChanged();
            renderTab();
          })();
        });
        rows.appendChild(el('div', { class: 'jue-cat-row' }, [
          el('div', { class: 'jue-cat-row__main' }, [
            field('Nombre', nameInput),
            field('Id', idInput),
          ]),
          field('Orden', orderInput),
          field('Visible', visibleSwitch.node),
          el('div', { class: 'jue-cat-row__actions' }, [upBtn, downBtn, deleteBtn]),
        ]));
      });
      if (!categories.length) rows.appendChild(el('p', { class: 'jue-hint', text: 'Todavía no hay categorías de biblioteca.' }));

      const addCatBtn = el('button', { class: 'btn btn--sm', text: '+ Agregar categoría', attrs: { type: 'button' } });
      addCatBtn.addEventListener('click', () => {
        const maxOrder = categories.reduce((max, item) => Math.max(max, toInt(item.order, 0)), 0);
        categories.push({ id: `cat-${Date.now().toString(36)}`, name: 'NUEVA CATEGORÍA', order: maxOrder + 1, visible: true });
        markChanged();
        renderTab();
      });

      const defaultTabOptions = [
        ['all', 'TODOS'],
        ...categories.map((category) => [category.id, category.name || category.id]),
        ['apps', 'APLICACIONES'],
      ];
      const defaultTabSelect = selectControl(draft.library.defaultTab, defaultTabOptions,
        (value) => { draft.library.defaultTab = value; markChanged(); });
      const showAllSwitch = switchControl('Mostrar la pestaña TODOS', draft.library.showAllTab,
        (value) => { draft.library.showAllTab = value; markChanged(); });

      contentEl.appendChild(group('Biblioteca', 'Fondo, video y wallpapers de la biblioteca de juegos.', [
        el('div', { class: 'jue-grid' }, [
          field('Background', backgroundInput),
          field('Video', videoInput),
        ]),
        field('Wallpapers de biblioteca', wallpapers),
      ]));
      contentEl.appendChild(group('Categorías de la biblioteca', 'Pestañas que ve el jugador entre TODOS y APLICACIONES.', [
        rows,
        addCatBtn,
        el('div', { class: 'jue-grid' }, [
          field('Pestaña que se abre', defaultTabSelect),
          field('Pestaña TODOS', showAllSwitch.node),
        ]),
      ]));
    }

    /* ── sub-pestaña: tarifas ──────────────────────────────────────────── */

    function renderRatesTab() {
      const membershipInput = textControl(draft.rates.membership,
        { placeholder: '$100 CUOTA DE INSCRIPCIÓN…', maxLength: 300 });
      membershipInput.addEventListener('input', () => { draft.rates.membership = membershipInput.value; markChanged(); });
      const regularArea = linesArea(draft.rates.regular,
        (values) => { draft.rates.regular = values; }, {
          placeholder: '$15 / 1 HORA\n$40 / 3 HORAS',
          rows: 4,
        });
      const vipArea = linesArea(draft.rates.vip,
        (values) => { draft.rates.vip = values; }, {
          placeholder: '$30 / 3 HORAS\n$55 / 5 HORAS',
          rows: 4,
        });

      contentEl.appendChild(group('Tarifas (textos de display)', 'Se muestran tal cual en el menú; una tarifa por línea.', [
        field('Texto de membresía', membershipInput),
        el('div', { class: 'jue-grid' }, [
          field('Tarifas regulares', regularArea),
          field('Tarifas VIP', vipArea),
        ]),
      ]));
      contentEl.appendChild(group('Estilo de las tarifas (ratesStyle)', 'Opcional: colores, fuente, efecto y tamaño.', [
        styleEditor('ratesStyle', draft.ratesStyle, DEFAULT_RATES_STYLE,
          { sizeMin: 9, sizeMax: 26, sizeDefault: DEFAULT_RATES_STYLE.size }),
      ]));

      const hasLegacy = ['hour_standard', 'hour_gaming', 'hour_vip'].some((key) => draft.rates[key] !== undefined);
      if (hasLegacy) {
        const legacyStandard = numberControl(draft.rates.hour_standard, { min: 0, max: 99999, step: '0.01' },
          (value) => { draft.rates.hour_standard = value; markChanged(); });
        const legacyGaming = numberControl(draft.rates.hour_gaming, { min: 0, max: 99999, step: '0.01' },
          (value) => { draft.rates.hour_gaming = value; markChanged(); });
        const legacyVip = numberControl(draft.rates.hour_vip, { min: 0, max: 99999, step: '0.01' },
          (value) => { draft.rates.hour_vip = value; markChanged(); });
        contentEl.appendChild(group('Compatibilidad con el panel propio', 'Tarifas numéricas que usa nuestro panel (se conservan las que existan).', [
          el('div', { class: 'jue-grid jue-grid--three' }, [
            field('Hora estándar', legacyStandard, state.fmt.money(draft.rates.hour_standard)),
            field('Hora gaming', legacyGaming, state.fmt.money(draft.rates.hour_gaming)),
            field('Hora VIP', legacyVip, state.fmt.money(draft.rates.hour_vip)),
          ]),
        ]));
      }
    }

    /* ── sub-pestaña: reglas ───────────────────────────────────────────── */

    function renderRulesTab() {
      const rulesArea = linesArea(draft.rules,
        (values) => { draft.rules = values; }, {
          placeholder: 'PROHIBIDO FUMAR / VAPEAR',
          rows: 7,
        });
      contentEl.appendChild(group('Reglas del local', 'Una regla por línea; el menú las muestra en el panel de reglas.', [
        field('Reglas', rulesArea),
      ]));
      contentEl.appendChild(group('Estilo de las reglas (rulesStyle)', '', [
        styleEditor('rulesStyle', draft.rulesStyle, DEFAULT_RULES_STYLE,
          { sizeMin: 8, sizeMax: 22, sizeDefault: DEFAULT_RULES_STYLE.size }),
      ]));
    }

    /* ── sub-pestaña: anuncios ─────────────────────────────────────────── */

    function renderAnnouncementsTab() {
      const announcementsArea = linesArea(draft.announcements,
        (values) => { draft.announcements = values; }, {
          placeholder: '¡BIENVENIDO!\n[ AVISOS ] …',
          rows: 7,
        });
      const speedInput = numberControl(draft.tickerSpeed, { min: 0, max: 500, step: 5 },
        (value) => { draft.tickerSpeed = value; markChanged(); });
      contentEl.appendChild(group('Anuncios del cintillo', 'Un anuncio por línea; el menú los pasa por el ticker.', [
        field('Anuncios', announcementsArea),
        el('div', { class: 'jue-grid' }, [
          field('Velocidad del ticker', speedInput, 'Valores más altos = más rápido.'),
        ]),
      ]));
      contentEl.appendChild(group('Estilo del cintillo (tickerStyle)', '', [tickerStyleEditor()]));
    }

    /* ── sub-pestaña: splash + partidas ────────────────────────────────── */

    function renderSplashTab() {
      const splash = draft.splash;
      const playerSaves = draft.playerSaves;
      const enabledSwitch = switchControl('Mostrar splash al lanzar un juego', splash.enabled,
        (value) => { splash.enabled = value; markChanged(); });
      const imageInput = textControl(splash.imageUrl,
        { placeholder: 'media/wallpapers/splash.jpg', maxLength: 500, mono: true });
      imageInput.addEventListener('input', () => { splash.imageUrl = imageInput.value.trim(); markChanged(); });
      const delayInput = numberControl(splash.delaySec, { min: 0, max: 30, step: 1 },
        (value) => { splash.delaySec = value; markChanged(); });
      const blurSwitch = switchControl('Desenfocar el fondo del splash', splash.blur,
        (value) => { splash.blur = value; markChanged(); });
      const overlaySwitch = switchControl('Capa oscura sobre el fondo', splash.darkOverlay,
        (value) => { splash.darkOverlay = value; markChanged(); });

      const savesEnabled = switchControl('Activar Guardado y carga', playerSaves.enabled,
        (value) => { playerSaves.enabled = value; markChanged(); });
      const rootInput = textControl(playerSaves.root,
        { placeholder: '\\\\SERVIDOR\\RAPlayers (vacío = data/saved-games)', maxLength: 500, mono: true });
      rootInput.addEventListener('input', () => { playerSaves.root = rootInput.value.trim(); markChanged(); });
      const autoSaveSwitch = switchControl('Guardar automáticamente al cerrar el juego', playerSaves.autoSave,
        (value) => { playerSaves.autoSave = value; markChanged(); });
      const liveSaveSwitch = switchControl('Guardar mientras se juega', playerSaves.liveSave,
        (value) => { playerSaves.liveSave = value; markChanged(); });
      const minutesInput = numberControl(playerSaves.autoCaptureMinutes, { min: 0, max: 240, step: 1 },
        (value) => { playerSaves.autoCaptureMinutes = value; markChanged(); });
      const snapshotsInput = numberControl(playerSaves.maxSnapshots, { min: 1, max: 50, step: 1 },
        (value) => { playerSaves.maxSnapshots = value; markChanged(); });
      const deleteDaysInput = numberControl(playerSaves.deleteSavesAfterDays, { min: 0, max: 365, step: 1 },
        (value) => { playerSaves.deleteSavesAfterDays = value; markChanged(); });
      const syncSelect = selectControl(playerSaves.syncScope === 'all' ? 'all' : 'played', [
        ['played', 'Juegos que el jugador ya jugó'],
        ['all', 'Todos los juegos con guardado'],
      ], (value) => { playerSaves.syncScope = value; markChanged(); });
      const signUpSwitch = switchControl('Los jugadores pueden crear su cuenta', playerSaves.allowSignUp,
        (value) => { playerSaves.allowSignUp = value; markChanged(); });
      const keepSwitch = switchControl('Mantener sesión al cerrar el menú', playerSaves.keepSignedIn,
        (value) => { playerSaves.keepSignedIn = value; markChanged(); });
      const loginSwitch = switchControl('Obligatorio iniciar sesión para jugar con guardado', playerSaves.requireLoginToLaunch,
        (value) => { playerSaves.requireLoginToLaunch = value; markChanged(); });
      const stationSwitch = switchControl('Las PCs guardan sus propias partidas (sin cuenta)', playerSaves.stationSaves,
        (value) => { playerSaves.stationSaves = value; markChanged(); });
      const placementSelect = selectControl(playerSaves.placement === 'player' ? 'player' : 'brand', [
        ['brand', 'Arriba a la izquierda (bajo el nombre del local)'],
        ['player', 'Abajo a la derecha (junto al jugador)'],
      ], (value) => { playerSaves.placement = value; markChanged(); });
      const styleInput = textControl(playerSaves.style, { placeholder: 'default', maxLength: 60, mono: true });
      styleInput.addEventListener('input', () => { playerSaves.style = styleInput.value.trim(); markChanged(); });

      contentEl.appendChild(group('Splash de inicio de juego', 'Imagen/póster que aparece antes de lanzar el juego.', [
        el('div', { class: 'jue-grid' }, [
          field('Activar', enabledSwitch.node),
          field('Imagen / logo', imageInput, 'Ruta media/ del menú. Si está vacía se usa el póster del juego.'),
          field('Segundos antes de iniciar (delaySec)', delayInput),
          field('Desenfocar fondo', blurSwitch.node),
          field('Capa oscura', overlaySwitch.node),
        ]),
      ]));
      contentEl.appendChild(group('Guardado y carga (playerSaves)', 'Estado del servidor de partidas del menú.', [
        el('div', { class: 'jue-grid jue-grid--three' }, [
          field('Activar', savesEnabled.node),
          field('Guardar automático', autoSaveSwitch.node),
          field('Guardado en vivo', liveSaveSwitch.node),
          field('Cada (minutos)', minutesInput),
          field('Copias por juego', snapshotsInput),
          field('Borrar copias tras (días)', deleteDaysInput),
          field('Cuentas de jugador', signUpSwitch.node),
          field('Mantener sesión', keepSwitch.node),
          field('Login obligatorio', loginSwitch.node),
          field('Partidas por PC', stationSwitch.node),
          field('Qué cargar al iniciar sesión', syncSelect),
          field('Botón en el cliente', placementSelect),
        ]),
        el('div', { class: 'jue-grid' }, [
          field('Carpeta de partidas (root)', rootInput, 'Puede ser una ruta de red. Vacío = data/saved-games.'),
          field('Estilo (style)', styleInput, 'Clave del estilo del panel de guardado.'),
        ]),
      ]));
    }

    /* ── sub-pestaña: accesos rápidos ──────────────────────────────────── */

    function renderQuickAppsTab() {
      const apps = draft.quick_apps;
      const rows = el('div', { class: 'jue-qa-rows' });

      function moveApp(index, delta) {
        const next = index + delta;
        if (next < 0 || next >= apps.length) return;
        const tmp = apps[index];
        apps[index] = apps[next];
        apps[next] = tmp;
        markChanged();
        renderTab();
      }

      apps.forEach((app, index) => {
        const labelInput = textControl(app.label, { placeholder: 'YouTube', maxLength: 60 });
        labelInput.addEventListener('input', () => { app.label = labelInput.value; markChanged(); });
        const idInput = textControl(app.id, { placeholder: 'app-youtube', maxLength: 60, mono: true });
        idInput.addEventListener('input', () => { app.id = idInput.value.trim(); markChanged(); });
        const iconInput = textControl(app.icon, { placeholder: 'media/icons/youtube.png', maxLength: 300, mono: true });
        iconInput.addEventListener('input', () => { app.icon = iconInput.value.trim(); markChanged(); });
        const targetInput = textControl(app.target, { placeholder: 'https://youtube.com', maxLength: 500, mono: true });
        targetInput.addEventListener('input', () => { app.target = targetInput.value.trim(); markChanged(); });
        const exeInput = textControl(app.exePath, { placeholder: 'C:\\Program Files\\App\\app.exe', maxLength: 500, mono: true });
        exeInput.addEventListener('input', () => { app.exePath = exeInput.value.trim(); markChanged(); });
        const argsInput = textControl(app.arguments, { placeholder: '--fullscreen', maxLength: 300, mono: true });
        argsInput.addEventListener('input', () => { app.arguments = argsInput.value; markChanged(); });
        const workInput = textControl(app.workingDir, { placeholder: 'C:\\Program Files\\App', maxLength: 500, mono: true });
        workInput.addEventListener('input', () => { app.workingDir = workInput.value.trim(); markChanged(); });

        const upBtn = el('button', { class: 'btn btn--sm', text: '↑', attrs: { type: 'button', 'aria-label': 'Subir acceso' } });
        upBtn.disabled = index === 0;
        upBtn.addEventListener('click', () => moveApp(index, -1));
        const downBtn = el('button', { class: 'btn btn--sm', text: '↓', attrs: { type: 'button', 'aria-label': 'Bajar acceso' } });
        downBtn.disabled = index === apps.length - 1;
        downBtn.addEventListener('click', () => moveApp(index, 1));
        const delBtn = el('button', { class: 'btn btn--sm btn--danger', text: 'Eliminar', attrs: { type: 'button' } });
        delBtn.addEventListener('click', () => {
          apps.splice(index, 1);
          markChanged();
          renderTab();
        });

        rows.appendChild(el('div', { class: 'jue-qa-row' }, [
          el('div', { class: 'jue-qa-row__head' }, [
            el('span', { class: 'jue-qa-row__index', text: String(index + 1) }),
            field('Etiqueta *', labelInput),
            field('Id', idInput),
            el('div', { class: 'jue-cat-row__actions' }, [upBtn, downBtn, delBtn]),
          ]),
          el('div', { class: 'jue-grid' }, [
            field('Icono', iconInput),
            field('URL destino (target)', targetInput, 'Para accesos web.'),
            field('Ejecutable (exePath)', exeInput, 'Para apps del local.'),
            field('Argumentos', argsInput),
            field('Carpeta de trabajo', workInput),
          ]),
        ]));
      });

      if (!apps.length) rows.appendChild(el('p', { class: 'jue-hint', text: 'Sin accesos rápidos configurados.' }));
      const addBtn = el('button', { class: 'btn btn--sm', text: '+ Agregar acceso', attrs: { type: 'button' } });
      addBtn.addEventListener('click', () => {
        apps.push({
          id: `app-${Date.now().toString(36)}`,
          label: 'Nuevo acceso', icon: '', target: '', exePath: '', arguments: '', workingDir: '',
        });
        markChanged();
        renderTab();
      });

      contentEl.appendChild(group('Accesos rápidos', 'Botones rápidos del menú (web o aplicaciones). Se guardan en client_menu_json.quick_apps.', [
        el('p', { class: 'jue-hint', text: 'Cada acceso necesita etiqueta y al menos target (URL) o exePath.' }),
        rows,
        addBtn,
      ]));
    }

    /* ── sub-pestaña: avanzado ─────────────────────────────────────────── */

    function renderAdvancedTab() {
      // Diseño (layout)
      const toggles = el('div', { class: 'jue-grid jue-grid--three' });
      for (const key of LAYOUT_BOOLEAN_KEYS) {
        const control = switchControl(layoutLabel(key), draft.layout[key], (value) => {
          draft.layout[key] = value;
          markChanged();
        });
        toggles.appendChild(field(layoutLabel(key), control.node));
      }
      const selects = el('div', { class: 'jue-grid jue-grid--three' });
      for (const [key, options] of Object.entries(LAYOUT_SELECTS)) {
        const control = selectControl(draft.layout[key], options, (value) => {
          draft.layout[key] = value;
          if (key === 'layoutMode') draft.layout.freeLayout = value === 'free';
          markChanged();
        });
        selects.appendChild(field(layoutLabel(key), control));
      }
      const uiScaleInput = numberControl(draft.layout.uiScale, { min: 0, max: 100, step: 1 },
        (value) => { draft.layout.uiScale = value; markChanged(); });
      selects.appendChild(field('Escala de interfaz (uiScale)', uiScaleInput, '50 = actual.'));

      contentEl.appendChild(group('Pantalla y diseño (layout)',
        'Sólo las claves más usadas; el resto (anchors, positions, hero, proceduralBg…) está en el JSON avanzado.', [
          toggles,
          selects,
        ]));

      // JSON avanzado del layout
      const layoutJson = layoutJsonArea();
      contentEl.appendChild(group('JSON avanzado del layout', 'Edición directa del objeto layout completo.', [
        layoutJson,
      ]));

      // Presets guardados
      const presets = draft.customPresets;
      const presetRows = el('div', { class: 'jue-list-rows' });
      presets.forEach((preset, index) => {
        const nameInput = textControl(preset.name, { placeholder: 'Nombre del preset', maxLength: 80 });
        nameInput.addEventListener('input', () => { preset.name = nameInput.value; markChanged(); });
        const meta = el('span', {
          class: 'jue-hint mono',
          text: `${preset.id || 'sin id'} · ${preset.createdAt ? new Date(preset.createdAt).toLocaleString('es-MX') : 'sin fecha'}`,
        });
        const duplicateBtn = el('button', { class: 'btn btn--sm', text: 'Duplicar', attrs: { type: 'button' } });
        duplicateBtn.addEventListener('click', () => {
          const copy = clone(preset);
          copy.id = `preset-${Date.now().toString(36)}`;
          copy.createdAt = new Date().toISOString();
          copy.name = `${preset.name || 'Preset'} (copia)`;
          presets.push(copy);
          markChanged();
          renderTab();
        });
        const deleteBtn = el('button', { class: 'btn btn--sm btn--danger', text: 'Eliminar', attrs: { type: 'button' } });
        deleteBtn.addEventListener('click', () => {
          void (async () => {
            const ok = await askConfirm(ctx, {
              title: `Eliminar preset "${preset.name || preset.id}"`,
              text: 'Se quita de la lista al guardar. El resto de la configuración no cambia.',
              ok: 'Eliminar preset',
              cancel: 'Cancelar',
            });
            if (!ok) return;
            draft.customPresets = presets.filter((item) => item !== preset);
            markChanged();
            renderTab();
          })();
        });
        presetRows.appendChild(el('div', { class: 'jue-preset-row' }, [
          el('div', { class: 'jue-cat-row__main' }, [field('Nombre', nameInput), meta]),
          el('div', { class: 'jue-cat-row__actions' }, [duplicateBtn, deleteBtn]),
          el('span', { class: 'jue-hint', text: `Preset ${index + 1}` }),
        ]));
      });
      if (!presets.length) presetRows.appendChild(el('p', { class: 'jue-hint', text: 'Sin presets guardados.' }));
      contentEl.appendChild(group('Presets guardados (customPresets)',
        'Snapshots de tema + layout. Se conservan completos; acá sólo se renombran, duplican o eliminan.', [
          presetRows,
        ]));

      // Integraciones
      const rawgInput = textControl(draft.integrations.rawgKey, { placeholder: 'RAWG API key', maxLength: 200, mono: true });
      rawgInput.addEventListener('input', () => { draft.integrations.rawgKey = rawgInput.value.trim(); markChanged(); });
      const steamInput = textControl(draft.integrations.steamGridDbKey, { placeholder: 'SteamGridDB API key', maxLength: 200, mono: true });
      steamInput.addEventListener('input', () => { draft.integrations.steamGridDbKey = steamInput.value.trim(); markChanged(); });
      contentEl.appendChild(group('Integraciones', 'Claves de APIs que usa el menú para carátulas y metadatos.', [
        el('div', { class: 'jue-grid' }, [
          field('RAWG', rawgInput),
          field('SteamGridDB', steamInput),
        ]),
        el('p', { class: 'jue-hint', text: 'Las claves de integraciones que no veas acá se conservan tal cual.' }),
      ]));
    }

    function layoutLabel(key) {
      const labels = {
        showTopbar: 'Mostrar barra superior',
        showClock: 'Mostrar reloj',
        showRates: 'Mostrar tarifas',
        showRules: 'Mostrar reglas',
        showAnnouncements: 'Mostrar anuncios',
        showFavorites: 'Mostrar favoritos',
        showTrending: 'Mostrar tendencias',
        showQuickApps: 'Mostrar accesos rápidos',
        showLogin: 'Mostrar login',
        showPlayer: 'Mostrar barra de jugador',
        showShopName: 'Mostrar nombre del local',
        showTagline: 'Mostrar tagline',
        showBranch: 'Mostrar sucursal',
        showLogo: 'Mostrar logo',
        showSaveLoad: 'Mostrar Guardar y cargar',
        menuTemplate: 'Plantilla (menuTemplate)',
        layoutMode: 'Modo de layout',
        cardScale: 'Tamaño de tarjetas',
        cardShape: 'Forma de tarjetas',
        cardImageFit: 'Ajuste de imágenes',
        windowMode: 'Modo de ventana',
        uiScale: 'Escala de interfaz',
      };
      return labels[key] || key;
    }

    /* ── navegación y render de sub-pestañas ───────────────────────────── */

    const tabRenderers = {
      identity: renderIdentityTab,
      theme: renderThemeTab,
      landing: renderLandingTab,
      library: renderLibraryTab,
      rates: renderRatesTab,
      rules: renderRulesTab,
      announcements: renderAnnouncementsTab,
      splash: renderSplashTab,
      quickapps: renderQuickAppsTab,
      advanced: renderAdvancedTab,
    };

    function paintNav() {
      if (!navEl) return;
      navEl.textContent = '';
      for (const tab of MENU_TABS) {
        const button = el('button', {
          class: `jue-menu-nav__btn ${tab.id === activeTab ? 'jue-menu-nav__btn--active' : ''}`.trim(),
          text: tab.label,
          attrs: { type: 'button', 'aria-current': tab.id === activeTab ? 'page' : 'false' },
        });
        button.addEventListener('click', () => {
          activeTab = tab.id;
          paintNav();
          renderTab();
        });
        navEl.appendChild(button);
      }
    }

    function renderTab() {
      if (!contentEl) return;
      contentEl.textContent = '';
      const renderer = tabRenderers[activeTab] || tabRenderers.identity;
      renderer();
    }

    function tabForColorKey(key) {
      if (key.startsWith('theme.')) return 'theme';
      if (key.startsWith('ratesStyle')) return 'rates';
      if (key.startsWith('rulesStyle')) return 'rules';
      if (key.startsWith('tickerStyle')) return 'announcements';
      return activeTab;
    }

    function submit(close) {
      if (!draft.shopName.trim()) {
        activeTab = 'identity';
        paintNav();
        renderTab();
        toast(ctx, 'El nombre del local es obligatorio.', 'err');
        return;
      }
      const invalidColor = [...rawColors.entries()].find(([, raw]) => !normalizeHexInput(raw));
      if (invalidColor) {
        activeTab = tabForColorKey(invalidColor[0]);
        paintNav();
        renderTab();
        toast(ctx, `Color inválido: ${invalidColor[0]} (usá #rrggbb).`, 'err');
        return;
      }
      if (layoutJsonInvalid) {
        activeTab = 'advanced';
        paintNav();
        renderTab();
        toast(ctx, 'El JSON del layout es inválido; corregilo antes de guardar.', 'err');
        return;
      }
      const badApp = draft.quick_apps.find((app) => !toStr(app.label).trim() || (!toStr(app.target).trim() && !toStr(app.exePath).trim()));
      if (badApp) {
        activeTab = 'quickapps';
        paintNav();
        renderTab();
        toast(ctx, 'Cada acceso rápido necesita etiqueta y target o exePath.', 'err');
        return;
      }
      if (toInt(draft.wallpaperInterval, 10) < 3) {
        activeTab = 'landing';
        paintNav();
        renderTab();
        toast(ctx, 'El intervalo de rotación debe ser de al menos 3 segundos.', 'err');
        return;
      }
      state.menu = normalizeMenu(draft);
      renderMenuSummary();
      refreshStatus();
      close(true);
      toast(ctx, 'Configuración del menú actualizada. Guardá para aplicarla.');
    }


    openModal(ctx, {
      title: 'Ajustes del menú',
      subtitle: 'Configuración completa de la portada que ven los clientes (equivale al config.json del menú).',
      width: 'min(1320px, calc(100vw - 24px))',
      build(body) {
        bodyEl = body;
        navEl = el('nav', { class: 'jue-menu-nav', attrs: { 'aria-label': 'Secciones del menú' } });
        contentEl = el('div', { class: 'jue-menu-content' });
        previewEl = el('aside', { class: 'jue-menu-preview', attrs: { 'aria-label': 'Vista previa' } });
        const editor = el('div', { class: 'jue-menu-editor' }, [navEl, contentEl, previewEl]);
        body.classList.add('dialog__body--menu');
        body.appendChild(editor);
        paintNav();
        renderTab();
        paintPreview();
      },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close(false) },
        { label: 'Guardar ajustes', kind: 'primary', onClick: (close) => submit(close) },
      ],
    });
    void bodyEl;
  }

  /* ── modal: importar config.json del menú ─────────────────────────────── */

  function parseMenuConfigText(text) {
    const parsed = parseJson(text, null);
    if (parsed === null) throw new Error('El archivo no es un JSON válido.');
    const raw = isPlainObject(parsed) && parsed.client_menu_json !== undefined
      ? parseMenuPayload(parsed.client_menu_json)
      : parsed;
    if (!isPlainObject(raw)) throw new Error('El JSON no parece una configuración de menú.');
    const keys = Object.keys(raw);
    if (!keys.length) throw new Error('La configuración de menú está vacía.');
    return { raw, keys };
  }

  function openMenuImportDialog() {
    if (!state.canEdit) return;
    let pending = null;
    let bodyEl = null;
    const errorEl = el('div', { class: 'jue-import-error', attrs: { role: 'alert' }, hidden: true });
    const summaryBox = el('div', { class: 'jue-import-summary', hidden: true });
    const summaryRows = el('div', {});
    const summaryList = el('ul', { class: 'jue-import-list' });
    summaryBox.append(summaryRows, summaryList);

    const fileLabel = el('span', { class: 'jue-file-name', text: 'Ningún archivo elegido.' });
    const chooseBtn = el('button', { class: 'btn btn--sm', text: 'Elegir archivo…', attrs: { type: 'button' } });
    const pathInput = textControl('', { placeholder: 'C:\\Users\\diego\\...\\Ranch-Geek Menu\\data\\config.json', maxLength: 500, mono: true });
    const readPathBtn = el('button', { class: 'btn btn--sm', text: 'Leer ruta', attrs: { type: 'button' } });
    const savedBtn = el('button', { class: 'btn btn--sm', text: 'Leer de la configuración guardada', attrs: { type: 'button' } });
    const pasteArea = textareaControl('', { placeholder: '{ "shopName": "Ranch-Geek", "theme": { … }, … }', maxLength: 400000 });
    pasteArea.classList.add('jue-import-textarea');
    const readPasteBtn = el('button', { class: 'btn btn--sm', text: 'Leer JSON pegado', attrs: { type: 'button' } });

    const importBtnHolder = { btn: null };

    function showError(message) {
      errorEl.textContent = message;
      errorEl.hidden = false;
    }

    function resetSummary() {
      pending = null;
      summaryBox.hidden = true;
      summaryRows.textContent = '';
      summaryList.textContent = '';
      errorEl.hidden = true;
      updateButton();
    }

    function updateButton() {
      const btn = importBtnHolder.btn;
      if (!btn) return;
      if (!pending) {
        btn.disabled = true;
        btn.textContent = 'Aplicar configuración';
        return;
      }
      btn.disabled = false;
      btn.textContent = `Aplicar ${pending.keys.length} clave${pending.keys.length === 1 ? '' : 's'}`;
    }

    function setPending(raw, keys, sourceLabel) {
      pending = { raw, keys };
      const applied = keys.filter((key) => MENU_TOP_KEYS.includes(key));
      const ignored = keys.filter((key) => !MENU_TOP_KEYS.includes(key));
      summaryRows.textContent = '';
      const row = (label, value) => el('div', { class: 'jue-import-summary__row' }, [
        el('span', { text: label }),
        el('strong', { class: 'mono', text: value }),
      ]);
      summaryRows.appendChild(row('Origen', sourceLabel));
      summaryRows.appendChild(row('Claves aplicadas', String(applied.length)));
      summaryRows.appendChild(row('Claves no reconocidas (se conservan)', String(ignored.length)));
      summaryList.textContent = '';
      for (const key of applied.slice(0, 30)) summaryList.appendChild(el('li', { text: `✓ ${key}` }));
      for (const key of ignored.slice(0, 30)) summaryList.appendChild(el('li', { text: `· ${key} (preservada)` }));
      summaryBox.hidden = false;
      errorEl.hidden = true;
      updateButton();
    }

    function parseSource(text, sourceLabel) {
      try {
        const result = parseMenuConfigText(text);
        setPending(result.raw, result.keys, sourceLabel);
      } catch (err) {
        resetSummary();
        showError(errMsg(err));
      }
    }

    state.importHandler = (text, fileName) => {
      fileLabel.textContent = fileName || 'archivo elegido';
      pasteArea.value = text;
      parseSource(text, `Archivo: ${fileName || 'config.json'}`);
    };

    chooseBtn.addEventListener('click', () => { if (refs.file) refs.file.click(); });
    readPasteBtn.addEventListener('click', () => {
      const text = pasteArea.value.trim();
      if (!text) {
        showError('Pegá el contenido del config.json en el cuadro de texto.');
        return;
      }
      parseSource(text, 'JSON pegado');
    });
    readPathBtn.addEventListener('click', async () => {
      readPathBtn.disabled = true;
      try {
        const text = await readPathText(ctx, pathInput.value);
        pasteArea.value = text;
        parseSource(text, `Ruta: ${pathInput.value.trim()}`);
      } catch (err) {
        resetSummary();
        showError(errMsg(err));
      } finally {
        readPathBtn.disabled = false;
      }
    });
    savedBtn.addEventListener('click', async () => {
      savedBtn.disabled = true;
      try {
        const config = await ctx.api.get('/config/');
        const text = toStr((config || {}).client_menu_json);
        if (!text.trim()) {
          showError('La configuración guardada no tiene client_menu_json.');
          return;
        }
        pasteArea.value = text;
        parseSource(text, 'Configuración guardada (client_menu_json)');
      } catch (err) {
        resetSummary();
        showError(errMsg(err));
      } finally {
        savedBtn.disabled = false;
      }
    });

    const sourceFile = el('section', { class: 'jue-source' }, [
      el('div', { class: 'jue-source__title' }, [
        el('span', { text: '1) Archivo config.json' }),
        el('small', { text: 'El config.json real del menú del dueño.' }),
      ]),
      el('div', { class: 'jue-path-row' }, [chooseBtn, fileLabel]),
    ]);
    const sourcePath = el('section', { class: 'jue-source' }, [
      el('div', { class: 'jue-source__title' }, [
        el('span', { text: '2) Ruta en el equipo' }),
        el('small', { text: 'Requiere que el host exponga /native/read-text.' }),
      ]),
      el('div', { class: 'jue-path-row' }, [pathInput, readPathBtn]),
      el('p', { class: 'jue-hint', text: 'Si la ruta no se puede leer, usá el archivo o pegá el JSON.' }),
    ]);
    const sourcePaste = el('section', { class: 'jue-source' }, [
      el('div', { class: 'jue-source__title' }, [
        el('span', { text: '3) Pegar JSON' }),
        el('small', { text: 'También acepta el volcado de /config/ con client_menu_json.' }),
      ]),
      pasteArea,
      el('div', { class: 'jue-path-row' }, [readPasteBtn, savedBtn]),
    ]);

    const form = el('div', { class: 'jue-import' }, [
      sourceFile,
      sourcePath,
      sourcePaste,
      summaryBox,
      errorEl,
      el('p', {
        class: 'jue-hint',
        text: 'Se aplica un merge profundo: las claves del archivo pisan a las actuales y las que no reconozcamos se conservan tal cual.',
      }),
    ]);

    openModal(ctx, {
      title: 'Importar config.json del menú',
      subtitle: 'Adopta la configuración real del menú del dueño sin perder claves.',
      width: 'min(880px, calc(100vw - 40px))',
      build(body) {
        bodyEl = body;
        body.appendChild(form);
        attachEnterSubmit(body);
        void bodyEl;
      },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => { state.importHandler = null; close(false); } },
        {
          label: 'Aplicar configuración',
          kind: 'primary',
          onClick: (close) => {
            if (!pending) return;
            const applied = pending.keys.filter((key) => MENU_TOP_KEYS.includes(key)).length;
            const ignored = pending.keys.length - applied;
            state.menu = normalizeMenu(deepMerge(clone(state.menu), pending.raw));
            state.importHandler = null;
            renderAll();
            close(true);
            toast(ctx, `Configuración aplicada: ${applied} claves (${ignored} no reconocidas preservadas).`);
            refreshStatus();
            // Persistir el menú importado para que llegue al cliente.
            void save();
          },
        },
      ],
    });

    let dialog = null;
    try {
      dialog = bodyEl && bodyEl.closest ? bodyEl.closest('.dialog') : null;
    } catch {
      dialog = null;
    }
    const primary = dialog ? dialog.querySelector('.dialog__foot .btn--primary') : null;
    if (primary) {
      importBtnHolder.btn = primary;
      updateButton();
    }
  }



  /* ── modal: importar games.json ───────────────────────────────────────── */

  function parseImportText(text) {
    const parsed = parseJson(text, null);
    if (parsed === null) throw new Error('El archivo no es un JSON válido.');
    const list = parseGamesPayload(parsed);
    if (!list.length) throw new Error('El JSON no contiene una lista de juegos (array o clave games).');
    const minOrder = state.games.reduce((max, game) => Math.max(max, toInt(game.displayOrder, 0)), 0) + 1;
    const mapped = [];
    const errors = [];
    list.forEach((item, index) => {
      const result = mapImportedGame(item, index, minOrder);
      if (result.error) errors.push(result.error);
      else mapped.push(result);
    });
    if (!mapped.length) throw new Error(errors[0] || 'No se pudo interpretar ningún juego.');
    return { mapped, errors, total: list.length };
  }

  function planImport(mapped) {
    const existing = new Map(state.games.map((game) => [gameKey(game), game]));
    let added = 0;
    let updated = 0;
    const titles = [];
    for (const entry of mapped) {
      const key = gameKey(entry.game);
      if (existing.has(key)) updated += 1;
      else added += 1;
      titles.push(entry.game.title);
    }
    return { added, updated, titles };
  }

  function applyImport(mapped) {
    const indexByKey = new Map(state.games.map((game, index) => [gameKey(game), index]));
    let added = 0;
    let updated = 0;
    const maxOrder = state.games.reduce((max, game) => Math.max(max, toInt(game.displayOrder, 0)), 0);
    let nextOrder = maxOrder + 1;
    for (const entry of mapped) {
      const key = gameKey(entry.game);
      if (indexByKey.has(key)) {
        const index = indexByKey.get(key);
        const previous = state.games[index];
        const merged = { ...previous, ...entry.game };
        if (!entry.hasId) merged.id = previous.id;
        if (!entry.hasEnabled) merged.enabled = previous.enabled;
        if (!entry.hasOrder) merged.displayOrder = previous.displayOrder;
        merged.playCount = Math.max(toInt(previous.playCount, 0), toInt(entry.game.playCount, 0));
        state.games[index] = normalizeGame(merged, index);
        updated += 1;
      } else {
        const incoming = normalizeGame(entry.game, state.games.length);
        if (!entry.hasOrder) {
          incoming.displayOrder = nextOrder;
          nextOrder += 1;
        }
        state.games.push(incoming);
        indexByKey.set(key, state.games.length - 1);
        added += 1;
      }
    }
    normalizeIdList(state.games.filter((game) => game.title));
    renderAll();
    return { added, updated };
  }

  function openImportDialog() {
    if (!state.canEdit) return;
    let bodyEl = null;
    let pending = null; // {mapped, errors, total}
    const errorEl = el('div', { class: 'jue-import-error', attrs: { role: 'alert' }, hidden: true });
    const summaryBox = el('div', { class: 'jue-import-summary', hidden: true });
    const summaryRows = el('div', {});
    const summaryList = el('ul', { class: 'jue-import-list' });
    summaryBox.appendChild(summaryRows);
    summaryBox.appendChild(summaryList);

    const fileLabel = el('span', { class: 'jue-file-name', text: 'Ningún archivo elegido.' });
    const chooseBtn = el('button', { class: 'btn btn--sm', text: 'Elegir archivo…', attrs: { type: 'button' } });
    const pathInput = textControl('', { placeholder: 'C:\\Users\\diego\\...\\data\\games.json', maxLength: 500, mono: true });
    const readPathBtn = el('button', { class: 'btn btn--sm', text: 'Leer ruta', attrs: { type: 'button' } });
    const savedBtn = el('button', { class: 'btn btn--sm', text: 'Leer de la configuración guardada', attrs: { type: 'button' } });
    const pasteArea = textareaControl('', { placeholder: '[ { "id": "steam-730", "title": "Counter-Strike 2", ... } ]', maxLength: 400000 });
    pasteArea.classList.add('jue-import-textarea');
    const readPasteBtn = el('button', { class: 'btn btn--sm', text: 'Leer JSON pegado', attrs: { type: 'button' } });

    function showError(message) {
      setText(errorEl, message);
      setHidden(errorEl, false);
    }

    function resetSummary() {
      pending = null;
      setHidden(summaryBox, true);
      summaryRows.textContent = '';
      summaryList.textContent = '';
      setHidden(errorEl, true);
    }

    function setPending(mapped, errors, total, sourceLabel) {
      pending = { mapped, errors, total };
      const plan = planImport(mapped);
      summaryRows.textContent = '';
      const row = (label, value) => el('div', { class: 'jue-import-summary__row' }, [
        el('span', { text: label }),
        el('strong', { class: 'mono', text: value }),
      ]);
      summaryRows.appendChild(row('Origen', sourceLabel));
      summaryRows.appendChild(row('Juegos leídos', String(total)));
      summaryRows.appendChild(row('Nuevos', String(plan.added)));
      summaryRows.appendChild(row('Actualizados (merge por id/título)', String(plan.updated)));
      if (errors.length) summaryRows.appendChild(row('Con problemas', String(errors.length)));
      summaryList.textContent = '';
      for (const title of plan.titles.slice(0, 40)) {
        summaryList.appendChild(el('li', { text: title }));
      }
      if (plan.titles.length > 40) {
        summaryList.appendChild(el('li', { text: `…y ${plan.titles.length - 40} más` }));
      }
      for (const problem of errors.slice(0, 10)) {
        summaryList.appendChild(el('li', { text: `⚠ ${problem}` }));
      }
      setHidden(summaryBox, false);
      setHidden(errorEl, true);
      updateImportButton();
    }

    const importBtnHolder = { btn: null };
    function updateImportButton() {
      const btn = importBtnHolder.btn;
      if (!btn) return;
      if (!pending || !pending.mapped.length) {
        btn.disabled = true;
        setText(btn, 'Importar');
        return;
      }
      btn.disabled = false;
      setText(btn, `Importar ${pending.mapped.length} juego${pending.mapped.length === 1 ? '' : 's'}`);
    }

    function parseSource(text, sourceLabel) {
      try {
        const result = parseImportText(text);
        setPending(result.mapped, result.errors, result.total, sourceLabel);
        if (result.errors.length) {
          showError(`${result.errors.length} elemento(s) no se pudieron importar. Revisá el detalle abajo.`);
        }
      } catch (err) {
        resetSummary();
        showError(errMsg(err));
      }
    }

    state.importHandler = (text, fileName) => {
      fileLabel.textContent = fileName || 'archivo elegido';
      pasteArea.value = text;
      parseSource(text, `Archivo: ${fileName || 'games.json'}`);
    };

    chooseBtn.addEventListener('click', () => {
      if (refs.file) refs.file.click();
    });
    readPasteBtn.addEventListener('click', () => {
      const text = pasteArea.value.trim();
      if (!text) {
        showError('Pegá el contenido del games.json en el cuadro de texto.');
        return;
      }
      parseSource(text, 'JSON pegado');
    });
    readPathBtn.addEventListener('click', async () => {
      readPathBtn.disabled = true;
      try {
        const text = await readPathText(ctx, pathInput.value);
        pasteArea.value = text;
        parseSource(text, `Ruta: ${pathInput.value.trim()}`);
      } catch (err) {
        resetSummary();
        showError(errMsg(err));
      } finally {
        readPathBtn.disabled = false;
      }
    });
    savedBtn.addEventListener('click', async () => {
      savedBtn.disabled = true;
      try {
        const config = await ctx.api.get('/config/');
        const text = toStr((config || {}).client_games_json);
        if (!text.trim()) {
          showError('La configuración guardada no tiene client_games_json.');
          return;
        }
        pasteArea.value = text;
        parseSource(text, 'Configuración guardada (client_games_json)');
      } catch (err) {
        resetSummary();
        showError(errMsg(err));
      } finally {
        savedBtn.disabled = false;
      }
    });

    const sourceFile = el('section', { class: 'jue-source' }, [
      el('div', { class: 'jue-source__title' }, [
        el('span', { text: '1) Archivo games.json' }),
        el('small', { text: 'Del menú del dueño o una copia de respaldo.' }),
      ]),
      el('div', { class: 'jue-path-row' }, [chooseBtn, fileLabel]),
    ]);

    const sourcePath = el('section', { class: 'jue-source' }, [
      el('div', { class: 'jue-source__title' }, [
        el('span', { text: '2) Ruta en el equipo' }),
        el('small', { text: 'El navegador solo puede leerla si el host expone /native/read-text.' }),
      ]),
      el('div', { class: 'jue-path-row' }, [pathInput, readPathBtn]),
      el('p', {
        class: 'jue-hint',
        text: 'Si la ruta no se puede leer, usá "Elegir archivo" o pegá el JSON en el punto 3.',
      }),
    ]);

    const sourcePaste = el('section', { class: 'jue-source' }, [
      el('div', { class: 'jue-source__title' }, [
        el('span', { text: '3) Pegar JSON' }),
        el('small', { text: 'También acepta el volcado de /config/ con client_games_json.' }),
      ]),
      pasteArea,
      el('div', { class: 'jue-path-row' }, [readPasteBtn, savedBtn]),
    ]);

    const form = el('div', { class: 'jue-import' }, [
      sourceFile,
      sourcePath,
      sourcePaste,
      summaryBox,
      errorEl,
      el('p', {
        class: 'jue-hint',
        text: 'La importación combina por id (o título si el juego no tiene id): no borra los juegos que ya existen.',
      }),
    ]);

    openModal(ctx, {
      title: 'Importar games.json',
      subtitle: 'Carga el catálogo del menú del dueño y combínalo con el actual.',
      width: 'min(860px, calc(100vw - 48px))',
      build(body) {
        bodyEl = body;
        body.appendChild(form);
        attachEnterSubmit(body);
        void importBtnHolder;
      },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => { state.importHandler = null; close(false); } },
        {
          label: 'Importar',
          kind: 'primary',
          onClick: async (close) => {
            if (!pending || !pending.mapped.length) return;
            const result = applyImport(pending.mapped);
            state.importHandler = null;
            close(true);
            toast(ctx, `Importados: ${result.added} nuevos, ${result.updated} actualizados.`);
            if (pending.errors.length) {
              toast(ctx, `${pending.errors.length} elemento(s) con problemas se omitieron.`, 'info');
            }
            refreshStatus();
            // Persistir de inmediato: antes solo cambiaba la pantalla y el
            // cliente seguía con el catálogo viejo.
            await save();
          },
        },
      ],
    });
    void bodyEl;

    // Referencia al botón primario real del modal para actualizar su etiqueta.
    let dialog = null;
    try {
      dialog = bodyEl && bodyEl.closest ? bodyEl.closest('.dialog') : null;
    } catch {
      dialog = null;
    }
    const primary = dialog ? dialog.querySelector('.dialog__foot .btn--primary') : null;
    if (primary) {
      importBtnHolder.btn = primary;
      updateImportButton();
    }
  }

  /* ── guardado ─────────────────────────────────────────────────────────── */

  /**
   * Validación de guardado (estructural). No exige exePath a las entradas de
   * catálogo importadas (el games.json del dueño trae juegos de Steam sin ruta
   * porque los lanza el propio menú). El alta/edición desde el modal sí lo pide.
   */
  function validateGames() {
    const ids = new Set();
    for (const game of state.games) {
      if (!game.title) return 'Hay un juego sin título.';
      const idValue = toStr(game.id).trim();
      if (!idValue) return `El juego "${game.title}" no tiene id.`;
      if (ids.has(idValue.toLowerCase())) return `El id "${idValue}" está repetido.`;
      ids.add(idValue.toLowerCase());
      if (game.isWebUrl) {
        if (!game.webUrl.trim()) return `El juego Web "${game.title}" no tiene URL.`;
        if (!isValidLaunchUrl(game.webUrl)) return `La URL de "${game.title}" no es válida.`;
      }
    }
    return '';
  }

  async function save() {
    if (!state.canEdit || state.saving || state.loading || state.loadError) return;
    if (!isDirty()) {
      refreshStatus();
      toast(ctx, 'No hay cambios para guardar.', 'info');
      return;
    }
    state.saveError = '';
    state.savedFlash = false;
    const problem = validateGames();
    if (problem) {
      setText(refs.status, 'Revisá los juegos');
      if (refs.status) refs.status.setAttribute('data-state', 'error');
      toast(ctx, problem, 'err');
      return;
    }
    const items = {};
    const gamesJson = snapshotGames();
    const menuJson = snapshotMenu();
    if (gamesJson !== state.snap.games) items.client_games_json = gamesJson;
    if (menuJson !== state.snap.menu) items.client_menu_json = menuJson;
    if (!Object.keys(items).length) {
      refreshStatus();
      return;
    }
    state.saving = true;
    refreshStatus();
    try {
      await ctx.api.post('/config/bulk', { items });
      if (state.disposed) return;
      takeSnapshot();
      state.savedFlash = true;
      refreshStatus();
      toast(ctx, 'Catálogo de juegos guardado.');
      later(() => {
        if (state.disposed) return;
        state.savedFlash = false;
        refreshStatus();
      }, 1600);
    } catch (err) {
      if (state.disposed) return;
      state.saveError = errMsg(err);
      toast(ctx, `No se pudo guardar: ${state.saveError}`, 'err');
    } finally {
      state.saving = false;
      if (!state.disposed) refreshStatus();
    }
  }

  /* ── pestañas internas / panel original del menú ───────────────────────── */

  function menuAdminFrameUrl() {
    const url = new URL('menu-admin/index.html', document.baseURI);
    url.searchParams.set('t', String(Date.now()));
    return url.href;
  }

  function reloadMenuAdminFrame() {
    if (!refs.menuFrame) return;
    refs.menuFrame.src = menuAdminFrameUrl();
  }

  function selectJueTab(tab) {
    const next = (tab === 'ajustes' || tab === 'cuentas') ? tab : 'catalogo';
    const changed = state.tab !== next;
    state.tab = next;
    if (refs.tabs) {
      for (const button of refs.tabs.querySelectorAll('[data-jue-tab]')) {
        const on = button.getAttribute('data-jue-tab') === next;
        button.classList.toggle('is-on', on);
        button.setAttribute('aria-selected', on ? 'true' : 'false');
        button.tabIndex = on ? 0 : -1;
      }
    }
    const host = root.querySelector('#screen-juegos');
    if (host) host.setAttribute('data-jue-tab', next);
    if (next === 'cuentas') {
      const panel = root.querySelector('#jue-panel-cuentas');
      if (panel && !panel.dataset.mounted) {
        panel.dataset.mounted = '1';
        try { mountCuentas(panel, ctx); } catch (err) { console.warn('[juegos] cuentas', err); }
      }
    }
    const cuentasPanel = root.querySelector('#jue-panel-cuentas');
    if (refs.catalogPanel) refs.catalogPanel.hidden = next !== 'catalogo';
    if (cuentasPanel) cuentasPanel.hidden = next !== 'cuentas';
    if (refs.settingsPanel) refs.settingsPanel.hidden = next !== 'ajustes';
    if (next === 'ajustes') reloadMenuAdminFrame();
  }

  function replyMenuAdmin(frame, id, ok, result, error) {
    if (!frame || !frame.contentWindow) return;
    try {
      frame.contentWindow.postMessage({
        __rgMenuAdminResponse: true,
        id,
        ok,
        result: result === undefined ? null : result,
        error: error === undefined ? null : error,
      }, window.location.origin);
    } catch (_err) { /* iframe no disponible */ }
  }


  function pickFilesFromInput(accept, multiple) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept || '';
      input.multiple = Boolean(multiple);
      input.style.position = 'fixed';
      input.style.left = '-9999px';
      let settled = false;
      const finish = (files) => {
        if (settled) return;
        settled = true;
        input.remove();
        resolve(Array.from(files || []));
      };
      input.addEventListener('change', () => finish(input.files));
      input.addEventListener('cancel', () => finish([]));
      document.body.appendChild(input);
      input.click();
      setTimeout(() => { if (!settled) finish([]); }, 120000);
    });
  }

  async function onMenuAdminMessage(event) {
    const frame = refs.menuFrame;
    if (!frame || event.source !== frame.contentWindow) return;
    if (event.origin !== window.location.origin) return;
    const data = event.data || {};
    if (!data.__rgMenuAdmin) return;
    const reply = (ok, result, error) => replyMenuAdmin(frame, data.id, ok, result, error);
    try {
      if (data.method === 'get-config') {
        const config = await ctx.api.get('/config/');
        if (state.disposed) return;
        const menu = parseMenuPayload(config && config.client_menu_json);
        const games = parseGamesPayload(config && config.client_games_json);
        const quickApps = Array.isArray(menu.quick_apps)
          ? menu.quick_apps
          : (Array.isArray(menu.quickApps) ? menu.quickApps : []);
        reply(true, { shop: menu, games, quickApps });
        return;
      }
      if (!state.canEdit) {
        reply(false, null, 'Solo lectura: no tenés permiso para guardar la configuración.');
        return;
      }
      if (data.method === 'pick-image' || data.method === 'pick-video') {
        const payload = data.payload || {};
        const isVideo = data.method === 'pick-video';
        const files = await pickFilesFromInput(isVideo ? 'video/*' : 'image/*', Boolean(payload.multiple));
        if (!files.length) { reply(true, isVideo ? null : (payload.multiple ? [] : null)); return; }
        const urls = [];
        for (const file of files) {
          const result = await uploadMediaFile(file);
          if (result && result.url) urls.push(result.url);
        }
        reply(true, payload.multiple ? urls : (urls[0] || null));
        return;
      }
      if (data.method === 'save-menu' || data.method === 'save-quick-apps') {
        const payload = data.payload || {};
        const menu = payload.menu && typeof payload.menu === 'object' ? { ...payload.menu } : { ...state.menu };
        const quickApps = Array.isArray(payload.quickApps) ? payload.quickApps : null;
        if (quickApps) menu.quick_apps = quickApps;
        await ctx.api.post('/config/bulk', { items: { client_menu_json: JSON.stringify(menu) } });
        if (state.disposed) return;
        state.menu = normalizeMenu(menu);
        state.snap.menu = snapshotMenu();
        renderAll();
        refreshStatus();
        reply(true, { ok: true });
        return;
      }
      if (data.method === 'save-games') {
        const payload = data.payload || {};
        const games = Array.isArray(payload.games) ? payload.games : [];
        await ctx.api.post('/config/bulk', { items: { client_games_json: JSON.stringify(games) } });
        if (state.disposed) return;
        state.games = games
          .filter((item) => item && typeof item === 'object')
          .map((item, index) => normalizeGame(item, index))
          .filter((game) => game.title);
        normalizeIdList(state.games);
        state.snap.games = snapshotGames();
        renderAll();
        refreshStatus();
        reply(true, { ok: true });
        return;
      }
      if (data.method === 'reload-client') {
        toast(ctx, 'Cambios del menú guardados. El menú del cliente los tomará al recargar.');
        reply(true, { ok: true });
        return;
      }
      reply(true, { ok: true });
    } catch (err) {
      reply(false, null, errMsg(err));
    }
  }

  /* ── cableado ─────────────────────────────────────────────────────────── */

  on(refs.newBtn, 'click', () => openGameSearchDialog());
  on(refs.emptyNew, 'click', () => openGameSearchDialog());
  on(refs.importBtn, 'click', () => openImportDialog());
  on(refs.emptyImport, 'click', () => openImportDialog());
  on(refs.importMenuBtn, 'click', () => openMenuImportDialog());
  if (refs.tabs) {
    on(refs.tabs, 'click', (event) => {
      const button = event.target && event.target.closest ? event.target.closest('[data-jue-tab]') : null;
      if (button) selectJueTab(button.getAttribute('data-jue-tab'));
    });
    on(refs.tabs, 'keydown', (event) => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      const buttons = Array.from(refs.tabs.querySelectorAll('[data-jue-tab]'));
      const index = buttons.findIndex((button) => button.getAttribute('data-jue-tab') === state.tab);
      const delta = event.key === 'ArrowRight' ? 1 : -1;
      const target = buttons[(index + delta + buttons.length) % buttons.length];
      if (!target) return;
      event.preventDefault();
      target.focus();
      selectJueTab(target.getAttribute('data-jue-tab'));
    });
  }
  on(refs.menuReload, 'click', () => reloadMenuAdminFrame());
  on(window, 'message', onMenuAdminMessage);
  on(refs.saveBtn, 'click', () => { void save(); });
  on(refs.retry, 'click', () => { void load(); });

  on(refs.search, 'input', () => {
    state.search = refs.search.value;
    clearTimeout(state.searchTimer);
    state.searchTimer = later(renderTable, SEARCH_DEBOUNCE_MS);
  });
  on(refs.filterGenre, 'change', () => {
    state.filterGenre = refs.filterGenre.value;
    renderTable();
  });
  on(refs.filterType, 'change', () => {
    state.filterType = refs.filterType.value;
    renderTable();
  });
  on(refs.filterCategory, 'change', () => {
    state.filterCategory = refs.filterCategory.value;
    renderTable();
  });
  on(document, 'pointerdown', (event) => {
    if (!state.metadataMenu) return;
    if (state.metadataMenu.contains(event.target)) return;
    if (refs.steamBtn && refs.steamBtn.contains(event.target)) return;
    closeMetadataMenu();
  }, true);
  on(document, 'keydown', (event) => {
    if (event.key === 'Escape') closeMetadataMenu();
  });
  on(refs.categoriesBtn, 'click', () => openCategoriesDialog());
  on(refs.selectAllBtn, 'click', () => selectAllVisible());
  on(refs.deleteSelectedBtn, 'click', () => { void deleteSelectedGames(); });
  on(refs.steamBtn, 'click', () => openMetadataMenu(refs.steamBtn));
  on(refs.selectAllBox, 'change', () => selectAllVisible());
  if (refs.dropzone && refs.exeInput) {
    on(refs.dropzone, 'click', () => {
      if (!state.canEdit || state.loading || state.saving) return;
      refs.exeInput.click();
    });
    on(refs.dropzone, 'keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      if (state.canEdit) refs.exeInput.click();
    });
    on(refs.dropzone, 'dragover', (event) => {
      event.preventDefault();
      refs.dropzone.classList.add('is-dragover');
    });
    on(refs.dropzone, 'dragleave', () => refs.dropzone.classList.remove('is-dragover'));
    on(refs.dropzone, 'drop', (event) => {
      event.preventDefault();
      refs.dropzone.classList.remove('is-dragover');
      if (!state.canEdit) return;
      addDroppedGames(event.dataTransfer ? event.dataTransfer.files : []);
    });
    on(refs.exeInput, 'change', () => {
      const files = refs.exeInput.files ? Array.from(refs.exeInput.files) : [];
      refs.exeInput.value = '';
      if (files.length) addDroppedGames(files);
    });
  }
  on(refs.file, 'change', () => {
    const file = refs.file && refs.file.files ? refs.file.files[0] : null;
    if (!file) return;
    const handler = state.importHandler;
    readFileText(file)
      .then((text) => {
        if (typeof handler === 'function') handler(text, file.name);
      })
      .catch((err) => toast(ctx, `No se pudo leer el archivo: ${errMsg(err)}`, 'err'))
      .finally(() => { try { refs.file.value = ''; } catch { /* noop */ } });
  });

  /* ── arranque ─────────────────────────────────────────────────────────── */

  selectJueTab(state.tab);
  renderFilters();
  renderTable();
  await load();

  return function cleanup() {
    state.disposed = true;
    for (const timer of state.timers) clearTimeout(timer);
    state.timers = [];
    clearTimeout(state.searchTimer);
    for (const remove of state.listeners) {
      try { remove(); } catch { /* nodo eliminado */ }
    }
    state.listeners = [];
    for (const close of [...modalClosers]) {
      try { close(); } catch { /* overlay ya cerrado */ }
    }
    modalClosers.clear();
    state.importHandler = null;
    closeMetadataMenu();
    if (refs.menuFrame) {
      try { refs.menuFrame.src = 'about:blank'; } catch { /* iframe ya removido */ }
    }
  };
}
