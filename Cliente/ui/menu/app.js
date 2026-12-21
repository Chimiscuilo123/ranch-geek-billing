/* Ranch Geek Menú de juegos - cliente */
const appApi = window.api;
const IS_KIOSK = new URLSearchParams(window.location.search).get('kiosk') === '1';
const state = {
  shop: null,
  games: [],
  quickApps: [],
  player: { signedIn: false },
  wallpaperIndex: 0,
  wallpaperTimer: null,
  authMode: 'login',
  allowRegistration: false,
  detailGameId: null,
  activeTab: 'all'
};

const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

function m(rel) {
  if (!rel) return '';
  let text = String(rel).trim();
  if (!text) return '';
  if (/^(data:|blob:)/i.test(text)) return text;

  // URLs absolutas: se quita el origin para usar los proxies del host local
  // (y no chocar con el CSP same-origin del menú).
  const hadOrigin = /^https?:\/\//i.test(text) || /^\/\//.test(text);
  let absolute = hadOrigin || text.charAt(0) === '/';
  if (hadOrigin) {
    text = text.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/\/[^/]+/, '');
    if (text.charAt(0) !== '/') text = '/' + text;
  }
  if (absolute) {
    if (text.startsWith('/static/') || text.startsWith('/media/')
      || text.startsWith('/menu-media/') || text.startsWith('/menu/')) {
      return text;
    }
    text = text.replace(/^\/+/, '');
  }

  if (text.startsWith('products/')) {
    return '/static/products/' + text.slice('products/'.length);
  }
  if (text.startsWith('menu-media/')) return '/' + text;
  if (text.startsWith('media/')) text = text.slice('media/'.length);
  // El host sirve `<ui>/menu/media` en /menu-media (acepta también media/).
  const base = window.__RG_MEDIA_BASE || '/';
  return base.replace(/\/+$/, '') + '/menu-media/media/' + text;
}

function toast(message, isError) {
  const t = $('#toast');
  t.textContent = message;
  t.classList.toggle('error', !!isError);
  t.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => t.classList.remove('show'), 3600);
}

function fmtSeconds(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const mnt = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${mnt}m` : `${mnt}m`;
}

function initial(text) {
  return String(text || '?').trim().slice(0, 1).toUpperCase() || '?';
}

function applyTheme() {
  const theme = state.shop.theme || {};
  document.documentElement.style.setProperty('--accent', theme.accent || '#22d3ee');
  document.documentElement.style.setProperty('--accent2', theme.accent2 || '#f5b301');
  document.documentElement.style.setProperty('--bg', theme.background || '#05070d');
  const setColor = (name, value) => {
    if (value) document.documentElement.style.setProperty(name, value);
    else document.documentElement.style.removeProperty(name);
  };
  const rs = state.shop.ratesStyle || {};
  const rl = state.shop.rulesStyle || {};
  setColor('--rates-title-color', rs.titleColor);
  setColor('--rates-text-color', rs.textColor);
  setColor('--rules-title-color', rl.titleColor);
  setColor('--rules-text-color', rl.textColor);
  const setVar = (name, value) => {
    if (value) document.documentElement.style.setProperty(name, value);
    else document.documentElement.style.removeProperty(name);
  };
  setVar('--rates-font', rs.font);
  setVar('--rates-text-size', rs.size ? rs.size + 'px' : '');
  setVar('--rules-font', rl.font);
  setVar('--rules-text-size', rl.size ? rl.size + 'px' : '');
  document.body.classList.remove('rates-effect-normal', 'rates-effect-neon', 'rates-effect-shadow', 'rates-effect-pulse', 'rates-effect-rainbow', 'rates-effect-outline');
  document.body.classList.add('rates-effect-' + (rs.effect || 'normal'));
  document.body.classList.remove('rules-effect-normal', 'rules-effect-neon', 'rules-effect-shadow', 'rules-effect-pulse', 'rules-effect-rainbow', 'rules-effect-outline');
  document.body.classList.add('rules-effect-' + (rl.effect || 'normal'));
}

/* ---------------- render ---------------- */
function renderBrand() {
  const s = state.shop;
  const L = s.layout || {};
  const hero = L.hero || {};
  const titles = L.sectionTitles || {};
  $('#brandShop').textContent = s.shopName || 'RANCH GEEK';
  $('#brandBranch').textContent = s.branchName || '';
  $('#brandShop').style.display = s.layout && s.layout.brand === 'hidden' ? 'none' : '';
  const logo = $('#brandLogo');
  const heroLogo = $('#heroLogo');
  if (s.logoUrl) {
    logo.src = m(s.logoUrl);
    heroLogo.src = m(s.logoUrl);
    logo.style.display = '';
    heroLogo.style.display = '';
  } else {
    logo.removeAttribute('src');
    heroLogo.removeAttribute('src');
    logo.style.display = 'none';
    heroLogo.style.display = 'none';
  }
  if (!s.logoUrl) heroLogo.style.display = 'none';
  const heroBox = document.querySelector('.hero');
  if (heroBox) {
    heroBox.style.display = hero.visible === false ? 'none' : '';
    heroBox.style.minHeight = hero.bannerHeight ? Number(hero.bannerHeight) + 'px' : '';
    heroBox.style.padding = hero.bannerImage || hero.bannerHeight ? '22px 18px' : '';
    heroBox.style.borderRadius = hero.bannerImage ? '18px' : '';
    heroBox.style.backgroundImage = hero.bannerImage
      ? `linear-gradient(180deg, rgba(5,8,14,.25), rgba(5,7,13,.88)), url("${m(hero.bannerImage)}")`
      : '';
    heroBox.style.backgroundSize = 'cover';
    heroBox.style.backgroundPosition = 'center';
  }
  $('#heroName').textContent = s.shopName || 'RANCH GEEK';
  $('#heroTagline').textContent = s.tagline || s.branchName || '';
  const heroNameVisible = L.hero == null || L.hero.showName !== false;
  $('#heroName').style.display = heroNameVisible ? '' : 'none';
  $('#heroTagline').style.display = heroNameVisible ? '' : 'none';
  const trTitle = document.querySelector('#trendingShelf .shelf-title');
  const trSub = document.querySelector('#trendingShelf .shelf-sub');
  const faTitle = document.querySelector('#favoritesShelf .shelf-title');
  const faSub = document.querySelector('#favoritesShelf .shelf-sub');
  if (trTitle) trTitle.textContent = titles.trending || 'JUEGOS DESTACADOS';
  if (trSub) trSub.textContent = titles.trendingSub || 'LOS MÁS JUGADOS';
  if (faTitle) faTitle.textContent = titles.favorites || 'FAVORITOS';
  if (faSub) faSub.textContent = titles.favoritesSub || 'TU SELECCIÓN';
  const saveBtn = document.getElementById('btnSaveLoad');
  if (saveBtn) {
    const saves = s.playerSaves || {};
    saveBtn.classList.toggle('hidden', !saves.enabled || (saves.placement || 'brand') === 'player');
  }
  $('#clockBox').style.display = s.layout && s.layout.showClock === false ? 'none' : '';
  $('#ratesPanel').style.display = s.layout && s.layout.showRates === false ? 'none' : '';
  $('#rulesPanel').style.display = s.layout && s.layout.showRules === false ? 'none' : '';
  $('#quickbar').style.display = s.layout && s.layout.showQuickApps === false ? 'none' : '';
  $('#tickerWrap').style.display = s.layout && s.layout.showAnnouncements === false ? 'none' : '';
  document.getElementById('trendingShelf').style.display = s.layout && s.layout.showTrending === false ? 'none' : '';
  document.getElementById('favoritesShelf').style.display = s.layout && s.layout.showFavorites === false ? 'none' : '';
}

function hideAurora(cls, on) { document.body.classList.toggle(cls, !!on); }

function applyLayout() {
  const s = state.shop;
  const L = s.layout || {};
  document.body.classList.toggle('qa-right', L.quickAppsPosition === 'right');
  document.body.classList.remove('cards-sm', 'cards-md', 'cards-lg');
  document.body.classList.add('cards-' + (L.cardScale === 'sm' || L.cardScale === 'lg' ? L.cardScale : 'md'));
  document.body.classList.toggle('cards-rect', L.cardShape === 'rect');
  document.body.classList.toggle('template-anox', L.menuTemplate === 'anox');
  document.body.classList.toggle('template-aurora', L.menuTemplate === 'aurora');
  hideAurora('aurora-show-ticker', L.auroraShowTicker === true);
  hideAurora('aurora-show-rules', L.auroraShowRules === true);
  hideAurora('aurora-show-rates', L.auroraShowRates === true);
  hideAurora('aurora-show-quickapps', L.auroraShowQuickApps === true);
  hideAurora('aurora-show-player', L.auroraShowPlayer === true);
  document.body.classList.toggle('cards-contain', L.cardImageFit === 'contain');
  document.body.classList.toggle('cards-stretch', L.cardImageFit === 'stretch');
  document.body.classList.toggle('hide-card-titles', L.cardShowTitle === false);
  document.documentElement.style.setProperty('--card-radius', Math.max(0, Math.min(40, Number(L.cardRadius == null ? 12 : L.cardRadius))) + 'px');
  const ov = document.getElementById('libraryOverlay');
  ov.classList.remove('fade', 'none', 'lib-up', 'lib-down', 'lib-left', 'lib-right');
  if (L.libraryTransition === 'fade') ov.classList.add('fade');
  else if (L.libraryTransition === 'none') ov.classList.add('none');
  const dir = ['up', 'down', 'left', 'right'].includes(L.libraryDirection) ? L.libraryDirection : 'up';
  ov.classList.add('lib-' + dir);
  document.body.classList.remove('lib-up', 'lib-down', 'lib-left', 'lib-right');
  document.body.classList.add('lib-' + dir);
  const dur = Math.max(150, Math.min(3000, Number(L.libraryDurationMs) || 700));
  document.documentElement.style.setProperty('--lib-dur', dur + 'ms');
  const hide = (cls, on) => document.body.classList.toggle(cls, !!on);
  hide('hide-topbar', L.showTopbar === false);
  hide('hide-quickbar', L.showQuickApps === false);
  hide('hide-ticker', L.showAnnouncements === false);
  document.body.classList.remove('banner-hover-none', 'banner-hover-lift', 'banner-hover-zoom', 'banner-hover-glow');
  const bannerCfg = L.banner || {};
  document.body.classList.add('banner-hover-' + (bannerCfg.hoverEffect || 'lift'));
  const bannerIntensity = Math.max(0, Math.min(100, Number(bannerCfg.hoverIntensity == null ? 50 : bannerCfg.hoverIntensity)));
  document.documentElement.style.setProperty('--banner-hover-lift', (bannerIntensity / 100 * 8).toFixed(1) + 'px');
  document.documentElement.style.setProperty('--banner-hover-scale', (1 + bannerIntensity / 100 * 0.04).toFixed(3));
  document.documentElement.style.setProperty('--banner-hover-glow', (bannerIntensity / 100 * 40).toFixed(0) + 'px');
  document.documentElement.style.setProperty('--banner-hover-speed', Math.max(60, Math.min(1200, Number(bannerCfg.hoverSpeed) || 220)) + 'ms');
  hide('hide-player', L.showPlayer === false);
  hide('hide-brand-logo', L.showLogo === false);
  hide('hide-shop-name', L.showShopName === false);
  hide('hide-branch', L.showBranch === false);
  hide('hide-tagline', L.showTagline === false);
  hide('hide-login', L.showLogin === false);
  hide('hide-saveload', L.showSaveLoad === false);
  const brandEmpty = L.showLogo === false && L.showShopName === false && L.showBranch === false && L.showSaveLoad === false;
  hide('brand-empty', brandEmpty);
  hide('topbar-empty', brandEmpty && L.showClock === false);
  const anoxRulesHidden = L.showRules === false || L.menuTemplate === 'anox';
  const bottomEmpty = L.showAnnouncements === false && anoxRulesHidden && L.showPlayer === false;
  const bottomCompact = !bottomEmpty && L.showAnnouncements !== false && anoxRulesHidden && L.showPlayer === false;
  hide('bottom-empty', bottomEmpty);
  hide('bottom-compact', bottomCompact);
  hide('hide-rates', L.showRates === false);
  hide('hide-rules', L.showRules === false);
  hide('hide-hero', L.showHero === false);
  hide('hide-trending', L.showTrending === false);
  hide('hide-favorites', L.showFavorites === false);
  hide('hide-gameofday', L.showGameOfDay === false);
  hide('hide-library-button', L.showLibraryButton === false);
  hide('hide-anox-banner', L.showAnoxBanner === false);
  hide('hide-anox-filters', L.showAnoxFilters === false);
  hide('hide-anox-grid', L.showAnoxGrid === false);
  hide('hide-anox-rail', L.showAnoxRail === false);
  hide('hide-anox-library', L.showAnoxLibraryButton === false);
  hide('hide-library-screen', L.menuTemplate === 'anox' && L.anoxNoLibrary === true);
  document.documentElement.style.setProperty('--anox-banner-h', Math.max(120, Math.min(480, Number(L.anoxBannerHeight) || 240)) + 'px');
  document.documentElement.style.setProperty('--anox-rail-w', Math.max(220, Math.min(450, Number(L.anoxRailWidth) || 300)) + 'px');
  document.body.classList.remove('anox-cols-3', 'anox-cols-4', 'anox-cols-5', 'anox-cols-6', 'anox-cols-8');
  if (L.anoxGridColumns && L.anoxGridColumns !== 'auto') document.body.classList.add('anox-cols-' + L.anoxGridColumns);
  applyPositions();
}

const LAYOUT_TARGETS = {
  brand: '.brand',
  clock: '#clockBox',
  rates: '#ratesPanel',
  quickapps: '#quickbar',
  rules: '#rulesPanel',
  ticker: '#tickerWrap',
  player: '#playerChip'
};

function applyPositions() {
  const L = state.shop.layout || {};
  const mode = L.layoutMode || (L.freeLayout ? 'free' : 'auto');
  const positions = L.positions || {};
  const anchors = L.anchors || {};
  const am = L.anchorMargins || {};
  const anchorSide = Math.max(0, Math.min(20, Number(am.side == null ? 1.2 : am.side)));
  const anchorVert = Math.max(0, Math.min(20, Number(am.vertical == null ? 1.5 : am.vertical)));
  const uiScale = Math.max(1, Math.min(100, Number(L.uiScale == null ? 50 : L.uiScale)));
  const scaleFactor = 0.75 + uiScale / 200;
  document.documentElement.style.setProperty('--ui-scale', scaleFactor.toFixed(3));
  document.body.classList.toggle('ui-custom-scale', uiScale !== 50);
  document.body.classList.toggle('free-layout', mode === 'free');
  document.body.classList.toggle('anchors-layout', mode === 'anchors');
  Object.entries(LAYOUT_TARGETS).forEach(([key, selector]) => {
    const node = document.querySelector(selector);
    if (!node) return;
    // reset
    node.style.position = '';
    node.style.left = '';
    node.style.right = '';
    node.style.top = '';
    node.style.bottom = '';
    node.style.transform = '';
    node.style.zIndex = '';
    node.style.width = '';
    node.style.zoom = '';
    if (key === 'clock') node.dataset.avoidShift = '0';
    if (mode === 'free') {
      const p = positions[key] || { x: 50, y: 50 };
      node.style.position = 'fixed';
      node.style.left = p.x + '%';
      node.style.top = p.y + '%';
      node.style.transform = 'translate(-50%, -50%)';
      node.style.zIndex = '6';
    } else if (mode === 'anchors') {
      let a = anchors[key] || { edge: 'left', align: 'center' };
      if (!a.edge && (a.v || a.h)) {
        // compatibilidad con el formato anterior (v/h)
        if (a.h && a.h !== 'center') a = { edge: a.h, align: a.v === 'top' ? 'start' : a.v === 'bottom' ? 'end' : 'center' };
        else if (a.v && a.v !== 'center') a = { edge: a.v, align: a.h === 'left' ? 'start' : a.h === 'right' ? 'end' : 'center' };
        else a = { edge: 'left', align: 'center' };
      }
      const edge = ['left', 'right', 'top', 'bottom'].includes(a.edge) ? a.edge : 'left';
      const align = ['start', 'center', 'end'].includes(a.align) ? a.align : 'center';
      const sideMargin = Math.max(0, Math.min(20, Number(a.side == null ? anchorSide : a.side)));
      const vertMargin = Math.max(0, Math.min(20, Number(a.vertical == null ? anchorVert : a.vertical)));
      node.style.position = 'fixed';
      node.style.zIndex = '6';
      if (edge === 'left') {
        node.style.left = sideMargin + '%';
        node.style.top = align === 'start' ? vertMargin + '%' : align === 'end' ? 'auto' : '50%';
        if (align === 'end') node.style.bottom = vertMargin + '%';
        node.style.transform = `translateY(${align === 'start' ? '0' : align === 'end' ? '-100%' : '-50%'})`;
      } else if (edge === 'right') {
        node.style.right = sideMargin + '%';
        node.style.top = align === 'start' ? vertMargin + '%' : align === 'end' ? 'auto' : '50%';
        if (align === 'end') node.style.bottom = vertMargin + '%';
        node.style.transform = `translateY(${align === 'start' ? '0' : align === 'end' ? '-100%' : '-50%'})`;
      } else if (edge === 'top') {
        node.style.top = vertMargin + '%';
        node.style.left = align === 'start' ? sideMargin + '%' : align === 'end' ? 'auto' : '50%';
        if (align === 'end') node.style.right = sideMargin + '%';
        node.style.transform = `translateX(${align === 'start' ? '0' : align === 'end' ? '-100%' : '-50%'})`;
      } else {
        node.style.bottom = vertMargin + '%';
        node.style.left = align === 'start' ? sideMargin + '%' : align === 'end' ? 'auto' : '50%';
        if (align === 'end') node.style.right = sideMargin + '%';
        node.style.transform = `translateX(${align === 'start' ? '0' : align === 'end' ? '-100%' : '-50%'})`;
      }
    } else {
      return;
    }
    if (key === 'quickapps') node.style.width = '86px';
    if (key === 'ticker') node.style.width = '52vw';
    if (key === 'rules') node.style.width = '300px';
    if (mode === 'anchors') {
      const elScale = Math.max(1, Math.min(100, Number((anchors[key] || {}).scale == null ? 50 : (anchors[key] || {}).scale)));
      const elFactor = elScale <= 50 ? (0.5 + elScale / 100) : (1 + (elScale - 50) / 50);
      if (elScale !== 50) node.style.zoom = elFactor.toFixed(3);
    }
  });
  applyPanelAlignment();
  applyQuickAppsStyle();
  applyQuickAppsShape();
  avoidClockControls();
  if (mode === 'free' || mode === 'anchors') requestAnimationFrame(keepPanelsInside);
}

function keepInView(node) {
  const pad = 8;
  const r = node.getBoundingClientRect();
  if (!r.width || !r.height) return;
  let dx = 0;
  let dy = 0;
  if (r.left < pad) dx = pad - r.left;
  if (r.right > window.innerWidth - pad) dx = window.innerWidth - pad - r.right;
  if (r.top < pad) dy = pad - r.top;
  if (r.bottom > window.innerHeight - pad) dy = window.innerHeight - pad - r.bottom;
  if (!dx && !dy) return;
  const cx = r.left + r.width / 2 + dx;
  const cy = r.top + r.height / 2 + dy;
  node.style.left = cx + 'px';
  node.style.top = cy + 'px';
}

function applyPanelAlignment() {
  const L = state.shop.layout || {};
  const mode = L.layoutMode || (L.freeLayout ? 'free' : 'auto');
  const positions = L.positions || {};
  const anchors = L.anchors || {};
  const setAlign = (selector, fallback) => {
    const node = document.querySelector(selector);
    if (!node) return;
    node.classList.remove('align-left', 'align-center', 'align-right');
    let x = null;
    if (mode === 'free') {
      x = (positions[Object.keys(LAYOUT_TARGETS).find((k) => LAYOUT_TARGETS[k] === selector)] || {}).x;
    } else if (mode === 'anchors') {
      const key = Object.keys(LAYOUT_TARGETS).find((k) => LAYOUT_TARGETS[k] === selector);
      const a = (key && anchors[key]) || {};
      const edge = a.edge || (a.v === 'top' || a.v === 'bottom' ? a.v : a.h || '');
      if (edge === 'left') x = 0;
      else if (edge === 'right') x = 100;
      else if (edge === 'top' || edge === 'bottom') x = a.align === 'start' ? 0 : a.align === 'end' ? 100 : 50;
    }
    if (x == null || !isFinite(Number(x))) x = fallback === 'left' ? 0 : fallback === 'center' ? 50 : 100;
    x = Number(x);
    node.classList.add(x < 40 ? 'align-left' : x > 60 ? 'align-right' : 'align-center');
  };
  setAlign('#clockBox', 'right');
  setAlign('#ratesPanel', 'right');
  setAlign('#rulesPanel', 'left');
}

function keepPanelsInside() {
  Object.values(LAYOUT_TARGETS).forEach((selector) => {
    const node = document.querySelector(selector);
    if (node) keepInView(node);
  });
}

function avoidClockControls() {
  const controls = document.querySelector('.window-actions');
  const clock = document.getElementById('clockBox');
  if (!controls || !clock) return;
  clock.classList.remove('clock-avoid-controls');
  const L = state.shop.layout || {};
  const mode = L.layoutMode || (L.freeLayout ? 'free' : 'auto');
  const cs = getComputedStyle(clock);
  const previous = Number(clock.dataset.avoidShift || 0);
  let baseRight = cs.right === 'auto' ? null : parseFloat(cs.right);
  let baseLeft = cs.left === 'auto' ? null : parseFloat(cs.left);
  if (previous) {
    if (clock.dataset.avoidSide === 'right' && baseRight != null) baseRight -= previous;
    else if (clock.dataset.avoidSide === 'left' && baseLeft != null) baseLeft += previous;
  }
  clock.dataset.avoidShift = '0';
  const visible = controls.offsetParent !== null && getComputedStyle(controls).display !== 'none';
  if (!visible) return;
  const c = controls.getBoundingClientRect();
  const k = clock.getBoundingClientRect();
  if (!c.width || !c.height || !k.width || !k.height) return;
  const horizontalOverlap = k.right > c.left - 8 && k.left < c.right + 8;
  if (!horizontalOverlap) return;
  if (mode === 'auto') {
    clock.classList.add('clock-avoid-controls');
    clock.dataset.avoidShift = '0';
    return;
  }
  const dx = k.right - (c.left - 10);
  if (dx <= 0) return;
  if (baseRight != null) {
    clock.style.right = (baseRight + dx) + 'px';
    clock.dataset.avoidSide = 'right';
    clock.dataset.avoidShift = String(dx);
  } else if (baseLeft != null) {
    clock.style.left = (baseLeft - dx) + 'px';
    clock.dataset.avoidSide = 'left';
    clock.dataset.avoidShift = String(dx);
  }
}

function applyQuickAppsShape() {
  const bar = document.getElementById('quickbar');
  if (!bar) return;
  const L = state.shop.layout || {};
  const mode = L.layoutMode || (L.freeLayout ? 'free' : 'auto');
  let horizontal = false;
  let edge = '';
  if (mode === 'free') {
    const p = (L.positions && L.positions.quickapps) || { x: 50, y: 50 };
    horizontal = (p.x > 24 && p.x < 76) || p.y < 22 || p.y > 78;
  } else if (mode === 'anchors') {
    const a = (L.anchors && L.anchors.quickapps) || {};
    edge = a.edge || (a.v === 'top' ? 'top' : a.v === 'bottom' ? 'bottom' : a.h || 'left');
    horizontal = edge === 'top' || edge === 'bottom';
  }
  bar.classList.toggle('qa-horizontal', horizontal);
  bar.classList.toggle('qa-vertical', !horizontal);
  if (horizontal) {
    bar.style.width = 'auto';
    bar.style.maxWidth = '88vw';
    bar.style.padding = '8px 12px';
    bar.style.maxHeight = '';
    if (mode === 'anchors' && edge === 'bottom') {
      bar.style.top = 'auto';
      bar.style.bottom = 'calc(4% + 78px)';
    } else if (mode === 'anchors' && edge === 'top') {
      bar.style.bottom = 'auto';
      bar.style.top = 'calc(4% + 78px)';
    }
  } else {
    const root = document.documentElement;
    if (document.body.classList.contains('qa-custom-size')) {
      const desired = parseFloat(root.style.getPropertyValue('--qa-icon-desired')) || 56;
      const count = Math.max(1, bar.querySelectorAll('.qa').length);
      const gapPx = parseFloat(getComputedStyle(bar).gap) || 8;
      const available = Math.max(220, window.innerHeight - 120);
      const maxIcon = Math.max(32, Math.floor((available - (count - 1) * gapPx - 24) / count));
      const actual = Math.min(desired, maxIcon);
      root.style.setProperty('--qa-icon-size', actual + 'px');
      root.style.setProperty('--qa-col', Math.max(86, actual + 24) + 'px');
    }
    const qaCol = parseFloat(getComputedStyle(root).getPropertyValue('--qa-col')) || 86;
    bar.style.width = (mode === 'free' || mode === 'anchors') ? Math.max(86, qaCol) + 'px' : '';
    bar.style.maxWidth = '';
    bar.style.padding = '';
    bar.style.maxHeight = '';
  }
  if (mode === 'free' || mode === 'anchors') requestAnimationFrame(() => keepInView(bar));
}

function applyQuickAppsStyle() {
  const L = state.shop.layout || {};
  const qs = L.quickAppsStyle || {};
  const bar = document.getElementById('quickbar');
  if (!bar) return;
  const frame = ['auto', 'none', 'pill', 'panel', 'glass'].includes(qs.frame) ? qs.frame : 'auto';
  ['qa-frame-auto', 'qa-frame-none', 'qa-frame-pill', 'qa-frame-panel', 'qa-frame-glass'].forEach((c) => bar.classList.remove(c));
  bar.classList.add('qa-frame-' + frame);
  const root = document.documentElement;
  const alpha = Math.max(0, Math.min(100, Number(qs.bgOpacity == null ? 78 : qs.bgOpacity))) / 100;
  root.style.setProperty('--qa-bg-alpha', alpha.toFixed(2));
  root.style.setProperty('--qa-radius', Math.max(0, Number(qs.radius == null ? 999 : qs.radius)) + 'px');
  root.style.setProperty('--qa-blur', Math.max(0, Number(qs.blur == null ? 10 : qs.blur)) + 'px');
  root.style.setProperty('--qa-hover-lift', Math.max(0, Number(qs.hoverLift == null ? 2 : qs.hoverLift)) + 'px');
  root.style.setProperty('--qa-hover-scale', (Math.max(100, Math.min(160, Number(qs.hoverScale == null ? 104 : qs.hoverScale))) / 100).toFixed(2));
  const legacySize = Math.max(0, Number(qs.iconSize) || 0);
  const scale = Math.max(1, Math.min(100, Number(qs.iconScale == null ? 50 : qs.iconScale)));
  const iconSize = legacySize > 0 ? legacySize : Math.round(56 * scale / 50);
  const customSize = legacySize > 0 || scale !== 50;
  const gap = Math.max(0, Number(qs.gap) || 0);
  document.body.classList.toggle('qa-custom-size', customSize);
  document.body.classList.toggle('qa-custom-gap', gap > 0);
  if (customSize) {
    root.style.setProperty('--qa-icon-desired', iconSize + 'px');
    root.style.setProperty('--qa-icon-size', iconSize + 'px');
  }
  root.style.setProperty('--qa-col', Math.max(86, iconSize + 24) + 'px');
  if (gap > 0) root.style.setProperty('--qa-gap', gap + 'px');
}

function isPageMode() {
  const pb = state.shop && state.shop.layout && state.shop.layout.proceduralBg;
  return !!(pb && pb.enabled);
}

const imageSizeCache = new Map();

function imageSize(rel) {
  if (!rel) return Promise.resolve(null);
  if (imageSizeCache.has(rel)) return imageSizeCache.get(rel);
  const promise = new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => resolve(null);
    img.src = m(rel);
  });
  imageSizeCache.set(rel, promise);
  return promise;
}

let continuousToken = 0;

async function applyContinuousBackground() {
  const token = ++continuousToken;
  const layer = document.getElementById('proceduralContinuous');
  if (!layer) return;
  const pb = (state.shop && state.shop.layout && state.shop.layout.proceduralBg) || {};
  if (!isPageMode() || pb.continuous === false) {
    layer.style.backgroundImage = '';
    return;
  }
  let chosen = pb.continuousImage || '';
  const candidates = []
    .concat(state.shop.landingWallpapers || [], state.shop.libraryWallpapers || [])
    .filter(Boolean);
  if (!chosen) {
    for (const rel of candidates) {
      const size = await imageSize(rel);
      if (size && size.h > size.w * 1.05) { chosen = rel; break; }
    }
  }
  if (token !== continuousToken) return;
  if (!chosen) chosen = ((state.games || []).map((g) => g.posterUrl).filter(Boolean)[0]) || '';
  if (!chosen && candidates.length) chosen = candidates[0];
  if (!chosen) chosen = 'media/wallpapers/fondo-procedural-continuo.jpg';
  const preload = new Image();
  preload.decoding = 'async';
  preload.src = m(chosen);
  layer.style.backgroundImage = 'url("' + m(chosen) + '")';
}

function applyLayoutMode() {
  const page = isPageMode();
  const pb = (state.shop && state.shop.layout && state.shop.layout.proceduralBg) || {};
  const continuous = page && pb.continuous !== false;
  document.body.classList.toggle('page-mode', page);
  document.body.classList.toggle('overlay-mode', !page);
  document.body.classList.toggle('procedural-continuous', continuous);
  applyContinuousBackground();
  const root = document.getElementById('pageScroll');
  if (root && !page) root.scrollTop = 0;
  if (!page) {
    const lib = document.getElementById('libraryOverlay');
    if (lib) lib.classList.remove('open');
    document.body.classList.remove('library-open');
  }
}

function renderVideoBackgrounds() {
  const s = state.shop || {};
  const landing = document.getElementById('bgVideoLanding');
  const library = document.getElementById('bgVideoLibrary');
  const setVideo = (el, rel) => {
    if (!el) return;
    const src = rel ? m(rel) : '';
    if (src && el.getAttribute('src') !== src) {
      el.setAttribute('src', src);
      el.load();
    }
    if (!src) {
      el.pause();
      el.removeAttribute('src');
      el.classList.remove('active');
      return;
    }
    el.classList.add('active');
    const p = el.play();
    if (p && p.catch) p.catch(() => {});
  };
  setVideo(landing, s.landingVideo);
  setVideo(library, s.libraryVideo);
}

function syncLibraryVideo() {
  const video = document.getElementById('bgVideoLibrary');
  const landing = document.getElementById('bgVideoLanding');
  const open = document.body.classList.contains('library-open');
  if (landing) landing.style.visibility = open ? 'hidden' : '';
  if (!video || !video.classList.contains('active')) return;
  if (open) { const p = video.play(); if (p && p.catch) p.catch(() => {}); }
  else video.pause();
}

function renderProceduralBackgrounds() {
  const L = state.shop.layout || {};
  const cfg = L.proceduralBg || {};
  const landing = document.getElementById('proceduralLanding');
  const library = document.getElementById('proceduralLibrary');
  const enabled = !!cfg.enabled;
  document.body.classList.toggle('procedural-bg-on', enabled);
  document.body.classList.toggle('procedural-bg-animate', enabled && cfg.animate !== false);
  const root = document.documentElement;
  root.style.setProperty('--proc-blur', (cfg.blurEnabled === false ? 0 : Math.max(0, Number(cfg.blur == null ? 22 : cfg.blur))) + 'px');
  root.style.setProperty('--proc-opacity', (cfg.opacityEnabled === false ? 1 : Math.max(0, Math.min(100, Number(cfg.opacity == null ? 40 : cfg.opacity))) / 100).toFixed(2));
  if (!landing || !library) return;
  if (!enabled) { landing.innerHTML = ''; library.innerHTML = ''; return; }

  const posters = (state.games || []).map((g) => g.posterUrl).filter(Boolean);
  const wallpapers = (state.shop.landingWallpapers || []).concat(state.shop.libraryWallpapers || []).filter(Boolean);
  const pool = posters.length ? posters : wallpapers;
  if (!pool.length) { landing.innerHTML = ''; library.innerHTML = ''; return; }
  const unique = Array.from(new Set(pool));
  const landingGames = (state.games || [])
    .filter((g) => g.isGameOfDay || g.isFavorite || g.isTrending)
    .map((g) => g.posterUrl).filter(Boolean);
  const landingPool = landingGames.length ? Array.from(new Set(landingGames)) : unique;

  const fill = (el, source, shuffle) => {
    el.innerHTML = '';
    const items = source.slice();
    if (shuffle) {
      for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const t = items[i]; items[i] = items[j]; items[j] = t;
      }
    }
    const count = 18;
    for (let i = 0; i < count; i++) {
      const img = document.createElement('img');
      img.alt = '';
      img.src = m(items[i % items.length]);
      el.appendChild(img);
    }
  };
  fill(landing, landingPool, false);
  fill(library, unique, true);
}

function renderWallpapers() {
  const s = state.shop;
  const defaultWallpaper = 'media/branding/landing.svg';
  const list = (s.landingWallpapers && s.landingWallpapers.length)
    ? s.landingWallpapers
    : [s.landingBackground || defaultWallpaper];
  const layers = [document.getElementById('wallpaper'), document.getElementById('wallpaper2')];
  const libBg = document.getElementById('libraryBg');
  if (libBg) {
    const libImage = (s.libraryWallpapers && s.libraryWallpapers.length)
      ? s.libraryWallpapers[0]
      : (s.libraryBackground || list[0] || defaultWallpaper);
    libBg.style.backgroundImage = libImage ? `url("${m(libImage)}")` : '';
  }
  if (!list.length) { layers.forEach((l) => (l.style.backgroundImage = '')); return; }
  state.wallpaperIndex = 0;
  layers.forEach((l) => { l.style.backgroundImage = ''; l.style.opacity = '0'; });
  layers[0].style.backgroundImage = `url("${m(list[0])}")`;
  layers[0].style.opacity = '1';
  layers[0].style.zIndex = '1';
  layers[1].style.zIndex = '0';
  clearInterval(state.wallpaperTimer);
  if (s.enableWallpaperShuffle !== false && list.length > 1) {
    const interval = Math.max(3, Number(s.wallpaperInterval || 12)) * 1000;
    let active = 0;
    state.wallpaperTimer = setInterval(() => {
      state.wallpaperIndex = (state.wallpaperIndex + 1) % list.length;
      const next = active === 0 ? 1 : 0;
      const nextIndex = state.wallpaperIndex;
      const preload = new Image();
      const apply = () => {
        layers[next].style.backgroundImage = `url("${m(list[nextIndex])}")`;
        layers[next].style.zIndex = '2';
        layers[next].style.opacity = '1';
        layers[active].style.opacity = '0';
        layers[active].style.zIndex = '1';
        active = next;
      };
      preload.onload = apply;
      preload.onerror = apply;
      preload.src = m(list[nextIndex]);
    }, interval);
  }
}

function sortedQuickApps() {
  return (state.quickApps || []).slice().sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));
}

function renderQuickApps() {
  const wrap = $('#quickbar');
  wrap.innerHTML = '';
  sortedQuickApps()
    .forEach((app) => {
      const btn = el('button', 'qa');
      btn.title = app.name || app.target || '';
      if (app.iconUrl) {
        const img = el('img');
    img.loading = 'lazy';
    img.decoding = 'async';
        img.src = m(app.iconUrl);
        img.alt = '';
        img.onerror = () => { img.remove(); btn.appendChild(el('span', 'qa-letter', app.shortLabel || initial(app.name))); };
        btn.appendChild(img);
      } else {
        btn.appendChild(el('span', 'qa-letter', app.shortLabel || initial(app.name)));
      }
      btn.onclick = async () => {
        const res = await appApi.launchQuickApp(app);
        if (res && !res.ok && res.error) toast(res.error, true);
      };
      wrap.appendChild(btn);
    });
  applyQuickAppsStyle();
  applyQuickAppsShape();
}

function renderRates() {
  const rates = state.shop.rates || {};
  const body = $('#ratesBody');
  body.innerHTML = '';
  if (rates.membership) body.appendChild(el('div', 'rate-membership', rates.membership));
  const group = (title, lines) => {
    if (!lines || !lines.length) return;
    body.appendChild(el('div', 'rate-group-title', title));
    lines.forEach((line) => line && body.appendChild(el('div', 'rate-line', line)));
  };
  group('TARIFA REGULAR', rates.regular || []);
  group('TARIFA VIP', rates.vip || []);
}

function renderRules() {
  const list = $('#rulesList');
  list.innerHTML = '';
  (state.shop.rules || []).forEach((rule) => rule && list.appendChild(el('li', '', rule)));
}

function applyTickerStyle() {
  const ts = (state.shop && state.shop.tickerStyle) || {};
  const root = document.documentElement;
  root.style.setProperty('--ticker-color', ts.color || '#f5b301');
  root.style.setProperty('--ticker-bg', ts.transparent === false ? (ts.background || '#05070d') : 'transparent');
  root.style.setProperty('--ticker-font', ts.font || 'inherit');
  root.style.setProperty('--ticker-size', (Number(ts.size) || 12) + 'px');
  root.style.setProperty('--ticker-weight', String(ts.weight || 400));
  root.style.setProperty('--ticker-spacing', (ts.spacing == null ? 1.5 : Number(ts.spacing)) + 'px');
  root.style.setProperty('--ticker-transform', ts.transform || 'uppercase');
  document.body.classList.remove('ticker-effect-normal', 'ticker-effect-neon', 'ticker-effect-shadow', 'ticker-effect-pulse', 'ticker-effect-rainbow', 'ticker-effect-outline');
  document.body.classList.add('ticker-effect-' + (ts.effect || 'normal'));
}

function defaultBannerGame() {
  const games = state.games || [];
  return games.find((g) => g.isGameOfDay) || games.find((g) => g.isTrending) || games.find((g) => g.isFavorite) || games[0] || null;
}

function runBannerAction(action, game) {
  if (!game || !action || action === 'none') return;
  if (action === 'launch') { launchGame(game); return; }
  if (action === 'info') openDetail(game.id);
}

function bindBannerClick(el, getGame) {
  if (!el) return;
  const cfg = (state.shop && state.shop.layout && state.shop.layout.banner) || {};
  const single = cfg.singleEnabled === false ? 'none' : (cfg.clickAction || 'info');
  const dbl = cfg.doubleEnabled === true ? (cfg.dblClickAction || 'none') : 'none';
  if (single === 'none' && dbl === 'none') return;
  el.classList.add('banner-clickable');
  let timer = null;
  el.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (timer) {
      clearTimeout(timer);
      timer = null;
      runBannerAction(dbl, getGame());
      return;
    }
    timer = setTimeout(() => { timer = null; runBannerAction(single, getGame()); }, dbl === 'none' ? 0 : 230);
  });
  el.addEventListener('dblclick', (e) => e.preventDefault());
}

let anoxFilter = null;
let anoxSystemTimer = null;
let anoxBannerTimer = null;

function renderAnoxHome() {
  const L = state.shop.layout || {};
  const isAnox = L.menuTemplate === 'anox';
  const home = document.getElementById('anoxHome');
  if (!home || !isAnox) {
    if (anoxSystemTimer) clearInterval(anoxSystemTimer);
    if (anoxBannerTimer) clearInterval(anoxBannerTimer);
    anoxBannerTimer = null;
    return;
  }
  if (anoxBannerTimer) clearInterval(anoxBannerTimer);
  anoxBannerTimer = null;
  home.innerHTML = '';

  // Banner doble con el juego del día y los más jugados.
  const selected = [];
  const addUnique = (g) => { if (g && !selected.some((x) => x.id === g.id)) selected.push(g); };
  addUnique((state.games || []).find((g) => g.isGameOfDay));
  (state.games || []).slice().sort((a, b) => (b.playCount || 0) - (a.playCount || 0)).forEach(addUnique);
  (state.games || []).filter((g) => g.isFavorite).forEach(addUnique);
  (state.games || []).forEach(addUnique);
  const banner = el('div', 'anox-banner');
  let primaryHero = null;
  const bannerHeroes = [];
  const primaryDefault = selected[0] || null;
  selected.slice(0, 2).forEach((g, idx) => {
    const art = gameBannerArt(g);
    const hero = el('div', 'anox-hero');
    const bg = el('div', 'anox-hero-bg');
    if (art.type === 'img') bg.style.backgroundImage = 'url("' + art.src + '")';
    hero.appendChild(bg);
    const info = el('div', 'anox-hero-info');
    const kicker = el('div', 'anox-hero-kicker', idx === 0 ? 'JUEGO DEL DÍA' : 'DESTACADO');
    const name = el('div', 'anox-hero-name', g.title || 'Juego');
    const cat = el('div', 'anox-hero-cat', (g.genre || '').split(',')[0] || 'Juego');
    info.appendChild(kicker);
    info.appendChild(name);
    info.appendChild(cat);
    hero.appendChild(info);
    hero._currentGame = g;
    hero._bg = bg; hero._kicker = kicker; hero._name = name; hero._cat = cat;
    bindBannerClick(hero, () => hero._currentGame || g);
    if (idx === 0) primaryHero = hero;
    bannerHeroes.push(hero);
    banner.appendChild(hero);
  });
  home.appendChild(banner);

  const bannerGamePool = (state.games || []).slice();
  let rotationPrimaryGame = primaryDefault;
  let rotationPrimaryIndex = 0;
  let rotationSecondaryIndex = 1;
  const setBannerHero = (hero, game, kickerText) => {
    if (!hero || !game) return;
    const art = gameBannerArt(game);
    if (art.type === 'img') {
      const bgUrl = 'url("' + art.src + '")';
      hero.style.backgroundImage = bgUrl;
      hero._bg.style.backgroundImage = bgUrl;
      hero._bg.style.opacity = '1';
    }
    hero._kicker.textContent = kickerText;
    hero._name.textContent = game.title || 'Juego';
    hero._cat.textContent = (game.genre || '').split(',')[0] || 'Juego';
    hero._currentGame = game;
  };

  // Filtros.
  const tabs = libraryTabs().filter((t) => t.id !== 'apps');
  if (!anoxFilter || !tabs.some((t) => t.id === anoxFilter)) anoxFilter = 'all';
  const filters = el('div', 'anox-filters');
  tabs.forEach((tab) => {
    const b = el('button', 'anox-filter' + (anoxFilter === tab.id ? ' active' : ''), tab.name);
    b.onclick = () => { anoxFilter = tab.id; renderAnoxHome(); };
    filters.appendChild(b);
  });
  const allGames = el('button', 'anox-filter anox-all-games', 'VER BIBLIOTECA');
  allGames.onclick = openLibrary;
  filters.appendChild(allGames);
  home.appendChild(filters);

  // Cuadrícula.
  const grid = el('div', 'anox-grid');
  const games = (state.games || []).slice().sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0))
    .filter((g) => anoxFilter === 'all' || (g.categories || []).includes(anoxFilter.replace('cat:', '')));
  games.slice(0, L.anoxNoLibrary === true ? 200 : 60).forEach((g) => grid.appendChild(makeCard(g)));
  home.appendChild(grid);

  // El banner cambia al pasar el mouse por una tarjeta.
  if (primaryHero && primaryDefault && L.anoxBannerHover !== false) {
    const applyHero = (game, kickerText) => setBannerHero(primaryHero, game, kickerText);
    Array.prototype.forEach.call(grid.querySelectorAll('.game-card'), (card, i) => {
      const game = games[i];
      if (!game) return;
      card.addEventListener('mouseenter', () => { state._anoxHovering = true; applyHero(game, 'VISTA PREVIA'); });
      card.addEventListener('focus', () => { state._anoxHovering = true; applyHero(game, 'VISTA PREVIA'); });
    });
    grid.addEventListener('mouseleave', () => { state._anoxHovering = false; applyHero(rotationPrimaryGame, 'JUEGO DEL DÍA'); });
  }

  // Rotación automática de los dos banners.
  const bannerCfg = L.banner || {};
  const rotateEnabled = bannerCfg.autoRotate !== false && bannerHeroes.length > 0 && bannerGamePool.length > 1;
  if (rotateEnabled) {
    const seconds = Math.max(3, Math.min(120, Number(bannerCfg.rotateSeconds) || 12));
    anoxBannerTimer = setInterval(() => {
      if (document.hidden || state._anoxHovering) return;
      const pick = (index, otherGame) => {
        for (let step = 1; step <= bannerGamePool.length; step++) {
          const candidate = bannerGamePool[(index + step) % bannerGamePool.length];
          if (candidate && (!otherGame || candidate.id !== otherGame.id)) return { game: candidate, at: (index + step) % bannerGamePool.length };
        }
        return { game: bannerGamePool[index % bannerGamePool.length], at: index };
      };
      const primaryPick = pick(rotationPrimaryIndex, null);
      rotationPrimaryIndex = primaryPick.at;
      rotationPrimaryGame = primaryPick.game;
      setBannerHero(bannerHeroes[0], primaryPick.game, 'DESTACADO');
      if (bannerHeroes[1]) {
        const secondaryPick = pick(rotationSecondaryIndex, rotationPrimaryGame);
        rotationSecondaryIndex = secondaryPick.at;
        setBannerHero(bannerHeroes[1], secondaryPick.game, 'DESTACADO');
      }
    }, seconds * 1000);
  }

  renderAnoxRail();
  if (anoxSystemTimer) clearInterval(anoxSystemTimer);
  if (L.anoxShowSystem !== false) anoxSystemTimer = setInterval(refreshAnoxSystem, 15000);
}

let auroraSelectedId = null;

function renderAuroraHome() {
  const L = state.shop.layout || {};
  const home = document.getElementById('auroraHome');
  if (!home) return;
  if (L.menuTemplate !== 'aurora') {
    home.classList.add('hidden');
    home.innerHTML = '';
    if (window.__auroraKeyHandler) {
      document.removeEventListener('keydown', window.__auroraKeyHandler);
      window.__auroraKeyHandler = null;
    }
    return;
  }
  home.classList.remove('hidden');
  home.innerHTML = '';
  const games = (state.games || []).slice().sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));
  if (!games.length) {
    home.appendChild(el('div', 'aurora-empty', 'Todavía no hay juegos en la biblioteca.'));
    return;
  }
  let currentIndex = games.findIndex((g) => g.id === auroraSelectedId);
  if (currentIndex < 0) currentIndex = 0;
  let current = games[currentIndex];

  const auroraStyle = ['row', 'center', 'fixed', 'spotlight'].includes(L.auroraCarouselStyle) ? L.auroraCarouselStyle : 'row';
  const scene = el('div', 'aurora-scene aurora-style-' + auroraStyle + (L.auroraReflection === false ? ' no-reflection' : '') + ' aurora-size-' + (L.auroraCoverSize || 'md'));
  scene.style.setProperty('--aurora-accent', (state.shop.theme && state.shop.theme.accent) || '#f97316');
  scene.style.setProperty('--aurora-accent2', (state.shop.theme && state.shop.theme.accent2) || '#facc15');
  scene.style.setProperty('--aurora-bg', (state.shop.theme && state.shop.theme.background) || '#120603');
  const bg = el('div', 'aurora-bg');
  const bgVideo = el('video', 'aurora-video');
  bgVideo.muted = true; bgVideo.loop = true; bgVideo.playsInline = true; bgVideo.autoplay = true; bgVideo.preload = 'auto';
  const shade = el('div', 'aurora-shade');
  const bubbles = el('div', 'aurora-bubbles');
  for (let i = 0; i < 15; i++) {
    const b = el('i');
    b.style.left = ((i * 37) % 100) + '%';
    b.style.top = ((i * 61) % 100) + '%';
    b.style.width = b.style.height = (10 + (i * 13) % 90) + 'px';
    b.style.animationDelay = (-(i * 0.7)) + 's';
    bubbles.appendChild(b);
  }
  scene.appendChild(bg);
  scene.appendChild(bgVideo);
  scene.appendChild(shade);
  scene.appendChild(bubbles);

  const head = el('header', 'aurora-head');
  const headLeft = el('div', 'aurora-head-left');
  const brandline = el('div', 'aurora-brandline');
  if (L.auroraShowLogo !== false && L.showLogo !== false && state.shop.logoUrl) {
    const logo = el('img', 'aurora-logo');
    logo.src = m(state.shop.logoUrl);
    logo.alt = state.shop.shopName || 'Logo';
    brandline.appendChild(logo);
  }
  const brandCopy = el('div', 'aurora-brand-copy');
  if (L.showShopName !== false && state.shop.shopName) brandCopy.appendChild(el('div', 'aurora-brand-name', state.shop.shopName));
  const brandSub = L.showBranch !== false ? (state.shop.branchName || '') : (L.showTagline !== false ? (state.shop.tagline || '') : '');
  if (brandSub) brandCopy.appendChild(el('div', 'aurora-brand-sub', brandSub));
  if (brandCopy.children.length) brandline.appendChild(brandCopy);
  if (brandline.children.length) headLeft.appendChild(brandline);
  const crumb = el('div', 'aurora-crumb', 'TODOS LOS JUEGOS');
  headLeft.appendChild(crumb);
  const title = el('div', 'aurora-title');
  const counter = el('div', 'aurora-counter');
  headLeft.appendChild(title);
  headLeft.appendChild(counter);
  const profile = el('div', 'aurora-profile');
  if (L.auroraShowProfile !== false) {
    const signed = state.player && state.player.signedIn;
    if (signed) {
      const profileName = state.player.username || 'Jugador';
      const avatar = el('div', 'aurora-avatar', initial(profileName));
      const copy = el('div', 'aurora-profile-copy');
      copy.appendChild(el('div', 'aurora-profile-name', profileName));
      copy.appendChild(el('div', 'aurora-profile-sub', 'JUGADOR'));
      copy.appendChild(el('div', 'aurora-profile-score', (fmtSeconds(state.player.playToday || 0)) + ' hoy'));
      profile.appendChild(copy);
      profile.appendChild(avatar);
      if (state.shop.playerSaves && state.shop.playerSaves.enabled) {
        profile.style.cursor = 'pointer';
        profile.onclick = () => openMyGames();
      }
    } else if (L.showLogin !== false) {
      const login = el('button', 'aurora-login', 'Iniciar sesión');
      login.type = 'button';
      login.onclick = () => openAuth('login');
      profile.appendChild(login);
    }
    if (profile.children.length) head.appendChild(profile);
  }
  // El perfil va a la derecha; head-left queda a la izquierda.
  head.insertBefore(headLeft, profile.parentNode === head ? profile : null);
  scene.appendChild(head);

  const topActions = el('div', 'aurora-top-actions');
  if (L.auroraNoLibrary !== true) {
    const libBtn = el('button', 'aurora-utility-btn', 'VER TODA LA BIBLIOTECA');
    libBtn.type = 'button';
    libBtn.onclick = openLibrary;
    topActions.appendChild(libBtn);
  }
  const savesCfg = state.shop.playerSaves || {};
  if (savesCfg.enabled && L.showSaveLoad !== false) {
    const saveBtn = el('button', 'aurora-utility-btn secondary', 'GUARDAR Y CARGAR');
    saveBtn.type = 'button';
    saveBtn.onclick = () => {
      if (state.player.signedIn) openMyGames();
      else { state.pendingSaves = true; openAuth('login'); }
    };
    topActions.appendChild(saveBtn);
  }
  if (topActions.children.length) scene.appendChild(topActions);

  const bigCover = el('div', 'aurora-big-cover');
  const bigCoverArt = el('div', 'aurora-big-cover-art');
  bigCover.appendChild(bigCoverArt);
  bigCover.setAttribute('role', 'button');
  bigCover.tabIndex = 0;
  bigCover.onclick = () => {
    if (!current) return;
    const action = L.auroraClickAction || 'info';
    if (action === 'info') openDetail(current.id);
    else if (action === 'launch') launchGame(current);
  };
  bigCover.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); bigCover.click(); } };
  if ((L.auroraClickAction || 'info') !== 'none') bigCover.classList.add('is-clickable');
  scene.appendChild(bigCover);

  const carousel = el('div', 'aurora-carousel');
  carousel.tabIndex = 0;
  const cards = [];
  games.forEach((g, idx) => {
    const card = el('button', 'aurora-card');
    card.type = 'button';
    card.setAttribute('data-id', g.id || '');
    const art = gameArt(g);
    if (art.type === 'img') {
      const img = el('img');
      img.src = art.src;
      img.alt = g.title || '';
      img.loading = 'lazy';
      card.appendChild(img);
    } else {
      card.appendChild(el('div', 'aurora-cover-letter', art.text || initial(g.title)));
    }
    card.appendChild(el('span', 'aurora-card-name', g.title || 'Juego'));
    card.onclick = () => {
      selectGame(idx, false);
      const action = L.auroraClickAction || 'info';
      if (action === 'info') openDetail(g.id);
      else if (action === 'launch') launchGame(g);
    };
    cards.push(card);
    carousel.appendChild(card);
  });
  scene.appendChild(carousel);

  home.appendChild(scene);

  function applyAuroraBackground() {
    const mode = L.auroraBackgroundMode || 'configured';
    bg.style.backgroundImage = '';
    try { bgVideo.pause(); } catch (e) { }
    bgVideo.style.display = 'none';
    if (mode === 'colors') return;
    if (mode === 'game') {
      const art = gameBannerArt(current);
      if (art.type === 'img') bg.style.backgroundImage = 'url("' + art.src + '")';
      return;
    }
    const image = state.shop.landingBackground || ((state.shop.landingWallpapers || [])[0] || '');
    if (image) bg.style.backgroundImage = 'url("' + m(image) + '")';
    const video = state.shop.landingVideo || '';
    if (video) {
      bgVideo.src = m(video);
      bgVideo.style.display = 'block';
      try { bgVideo.play().catch(() => { }); } catch (e) { }
    }
  }

  let auroraProgrammaticScroll = false;
  let auroraProgrammaticTimer = null;
  function selectGame(index, shouldScroll) {
    currentIndex = Math.max(0, Math.min(games.length - 1, index));
    current = games[currentIndex];
    auroraSelectedId = current.id;
    title.textContent = current.title || 'Juego';
    counter.textContent = (currentIndex + 1) + ' de ' + games.length;
    applyAuroraBackground();
    const coverArt = gameArt(current);
    bigCoverArt.innerHTML = '';
    if (coverArt.type === 'img') {
      const bigImg = el('img');
      bigImg.src = coverArt.src;
      bigImg.alt = current.title || '';
      bigCoverArt.appendChild(bigImg);
    } else {
      bigCoverArt.appendChild(el('div', 'aurora-cover-letter', coverArt.text || initial(current.title)));
    }
    cards.forEach((card, i) => {
      card.style.setProperty('--dist', String(Math.abs(i - currentIndex)));
      card.classList.toggle('is-selected', i === currentIndex);
      card.classList.toggle('is-passed', i < currentIndex);
      card.setAttribute('aria-current', i === currentIndex ? 'true' : 'false');
    });
    const drawer = document.getElementById('detailDrawer');
    if (drawer && !drawer.classList.contains('hidden') && state.detailGameId !== current.id) {
      openDetail(current.id);
    }
    if (shouldScroll && cards[currentIndex]) {
      auroraProgrammaticScroll = true;
      clearTimeout(auroraProgrammaticTimer);
      auroraProgrammaticTimer = setTimeout(() => { auroraProgrammaticScroll = false; }, 550);
      const card = cards[currentIndex];
      const maxLeft = Math.max(0, carousel.scrollWidth - carousel.clientWidth);
      const target = auroraStyle === 'spotlight'
        ? card.offsetLeft - 8
        : card.offsetLeft - (carousel.clientWidth - card.offsetWidth) / 2;
      carousel.scrollTo({ left: Math.max(0, Math.min(maxLeft, target)), behavior: 'smooth' });
    }
  }

  let auroraScrollTimer = null;
  carousel.addEventListener('scroll', () => {
    if (auroraProgrammaticScroll) return;
    if (auroraScrollTimer) clearTimeout(auroraScrollTimer);
    auroraScrollTimer = setTimeout(() => {
      const box = carousel.getBoundingClientRect();
      const anchor = auroraStyle === 'spotlight' ? box.left + 18 : box.left + box.width / 2;
      let best = currentIndex;
      let bestDist = Infinity;
      cards.forEach((card, i) => {
        const r = card.getBoundingClientRect();
        const point = auroraStyle === 'spotlight' ? r.left : (r.left + r.right) / 2;
        const d = Math.abs(point - anchor);
        if (d < bestDist) { bestDist = d; best = i; }
      });
      if (best !== currentIndex) selectGame(best, auroraStyle === 'spotlight');
    }, 90);
  }, { passive: true });

  let auroraLastWheelAt = 0;
  carousel.addEventListener('wheel', (ev) => {
    const delta = Math.abs(ev.deltaY) >= Math.abs(ev.deltaX) ? ev.deltaY : ev.deltaX;
    if (!delta) return;
    ev.preventDefault();
    ev.stopPropagation();
    const scrollSpeed = Math.max(0.5, Math.min(10, Number(L.auroraScrollSpeed) || 3.2));
    const cooldown = Math.max(55, 360 / scrollSpeed);
    const now = Date.now();
    if (now - auroraLastWheelAt < cooldown) return;
    auroraLastWheelAt = now;
    selectGame(currentIndex + (delta > 0 ? 1 : -1), true);
  }, { passive: false });
  carousel.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') { ev.preventDefault(); selectGame(currentIndex + 1, true); }
    else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') { ev.preventDefault(); selectGame(currentIndex - 1, true); }
    else if (ev.key === 'Enter') { ev.preventDefault(); if (current) launchGame(current); }
  });
  if (window.__auroraKeyHandler) document.removeEventListener('keydown', window.__auroraKeyHandler);
  window.__auroraKeyHandler = (ev) => {
    if (carousel.contains(document.activeElement)) return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (document.activeElement && document.activeElement.isContentEditable)) return;
    if (document.body.classList.contains('library-open')) return;
    if (!document.getElementById('authModal').classList.contains('hidden')) return;
    if (!document.getElementById('myGamesModal').classList.contains('hidden')) return;
    if (!document.getElementById('passModal').classList.contains('hidden')) return;
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') {
      ev.preventDefault();
      selectGame(currentIndex + 1, true);
    } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      selectGame(currentIndex - 1, true);
    }
  };
  document.addEventListener('keydown', window.__auroraKeyHandler);
  selectGame(currentIndex, auroraStyle !== 'row');
  applyAuroraBackground();
  requestAnimationFrame(() => { try { carousel.focus({ preventScroll: true }); } catch (e) { } });
}

function renderAnoxRail() {
  const L = state.shop.layout || {};
  const trending = document.getElementById('anoxTrending');
  const quick = document.getElementById('anoxQuick');
  if (!trending || !quick) return;
  trending.innerHTML = '';
  const trendBlock = trending.closest('.anox-rail-block');
  const quickBlock = quick.closest('.anox-rail-block');
  const sysBox = document.getElementById('anoxSystem');
  const sysBlock = sysBox ? sysBox.closest('.anox-rail-block') : null;
  if (trendBlock) trendBlock.style.display = L.anoxShowTrending === false ? 'none' : '';
  if (quickBlock) quickBlock.style.display = L.anoxShowQuick === false ? 'none' : '';
  if (sysBlock) sysBlock.style.display = L.anoxShowSystem === false ? 'none' : '';
  if (L.anoxShowTrending !== false) {
    (state.games || []).slice().sort((a, b) => (b.playCount || 0) - (a.playCount || 0)).slice(0, 5).forEach((g) => {
      const row = el('div', 'anox-trend-row');
      const art = gameArt(g);
      const thumb = el('div', 'anox-trend-art');
      if (art.type === 'img') { const img = el('img'); img.src = art.src; img.alt = ''; thumb.appendChild(img); }
      const main = el('div', null);
      main.appendChild(el('div', 'anox-trend-name', g.title || 'Juego'));
      main.appendChild(el('div', 'anox-trend-sub', (g.genre || '').split(',')[0] || 'Juego'));
      row.appendChild(thumb); row.appendChild(main);
      row.onclick = () => openDetail(g.id);
      trending.appendChild(row);
    });
  }
  quick.innerHTML = '';
  if (L.anoxShowQuick !== false) {
    sortedQuickApps().forEach((app) => {
      const btn = el('button', null);
      btn.title = app.name || app.target || '';
      if (app.iconUrl) { const img = el('img'); img.src = m(app.iconUrl); img.alt = ''; btn.appendChild(img); }
      else btn.textContent = initial(app.name || app.shortLabel || 'A');
      btn.onclick = async () => { const res = await appApi.launchQuickApp(app); if (res && !res.ok && res.error) toast(res.error, true); };
      quick.appendChild(btn);
    });
  }
  if (L.anoxShowSystem !== false) refreshAnoxSystem();
}

async function refreshAnoxSystem() {
  const box = document.getElementById('anoxSystem');
  if (!box) return;
  try {
    const s = await appApi.systemInfo();
    const row = (label, value) => {
      const r = el('div', 'anox-sys-row');
      r.appendChild(el('span', 'anox-sys-label', label));
      r.appendChild(el('span', 'anox-sys-value', value == null || value === '' ? '—' : String(value)));
      return r;
    };
    box.innerHTML = '';
    box.appendChild(row('CPU', s.cpuName));
    box.appendChild(row('Cores', (s.cpuCores || '—') + ' / ' + (s.cpuThreads || '—') + ' hilos'));
    box.appendChild(row('GPU', s.gpuName));
    box.appendChild(row('RAM', (s.ramUsedMb ? Math.round(s.ramUsedMb / 1024) : '—') + ' / ' + (s.ramTotalMb ? Math.round(s.ramTotalMb / 1024) : '—') + ' GB'));
    const bar = el('div', 'anox-drive');
    const fill = el('i');
    fill.style.width = Math.max(0, Math.min(100, Number(s.ramPercent) || 0)) + '%';
    bar.appendChild(fill);
    box.appendChild(bar);
    box.appendChild(row('IP', s.ip));
    box.appendChild(row('PC', s.computer));
  } catch (e) {
    box.textContent = 'Sistema no disponible';
  }
}

function renderFloatingButton() {
  const old = document.getElementById('floatingButton');
  if (old) old.remove();
  const oldViewer = document.getElementById('floatingImageViewer');
  if (oldViewer) oldViewer.remove();
  const fb = ((state.shop.layout || {}).floatingButton) || {};
  if (fb.enabled !== true) return;

  const shape = fb.shape === 'pill' ? 'pill' : 'circle';
  const pos = fb.position || 'bottom-right';
  let isFree = pos === 'free';
  const size = Math.max(40, Math.min(120, Number(fb.size) || 62));
  const offX = Math.max(0, Math.min(400, Number(fb.offsetX == null ? 24 : fb.offsetX) || 0));
  const offY = Math.max(0, Math.min(400, Number(fb.offsetY == null ? 24 : fb.offsetY) || 0));
  let xPct = Math.max(4, Math.min(96, Number(fb.xPct == null ? 88 : fb.xPct) || 88));
  let yPct = Math.max(4, Math.min(96, Number(fb.yPct == null ? 82 : fb.yPct) || 82));
  const btn = el('button', 'floating-btn fb-' + shape + ' fb-' + pos);
  btn.id = 'floatingButton';
  btn.style.setProperty('--fb-size', size + 'px');
  btn.style.setProperty('--fb-color', fb.color || '#22d3ee');
  btn.style.setProperty('--fb-anim', (fb.effectSpeed == null ? 3 : fb.effectSpeed) + 's');
  if (fb.effect && fb.effect !== 'none') btn.classList.add('fb-effect-' + fb.effect);
  if (isFree) {
    btn.classList.add('fb-free');
    btn.style.left = xPct + '%';
    btn.style.top = yPct + '%';
  } else {
    if (pos.indexOf('right') !== -1) btn.style.right = offX + 'px';
    else btn.style.left = offX + 'px';
    if (pos.indexOf('top') !== -1) btn.style.top = offY + 'px';
    else btn.style.bottom = offY + 'px';
  }

  if (fb.buttonIcon) {
    const img = el('img');
    img.src = m(fb.buttonIcon);
    img.alt = '';
    btn.appendChild(img);
  }
  const label = fb.showText !== false ? (fb.text || '') : '';
  if (shape === 'circle') {
    if (!fb.buttonIcon) btn.appendChild(el('span', 'fb-label', label || '★'));
  } else if (label) {
    btn.appendChild(el('span', 'fb-label', label));
  }
  const tipText = fb.tooltip || '';
  if (tipText) {
    const tip = el('span', 'floating-tip', tipText);
    btn.appendChild(tip);
    btn.title = tipText;
  } else if (fb.text) {
    btn.title = fb.text;
  }
  let wasDragged = false;
  let drag = null;
  const clampPct = (v) => Math.max(4, Math.min(96, v));
  const applyFreePos = (x, y) => {
    xPct = clampPct(x); yPct = clampPct(y);
    btn.style.left = xPct + '%';
    btn.style.top = yPct + '%';
  };
  btn.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    const rect = btn.getBoundingClientRect();
    drag = {
      startX: ev.clientX, startY: ev.clientY,
      offX: ev.clientX - (rect.left + rect.width / 2),
      offY: ev.clientY - (rect.top + rect.height / 2),
      moved: false
    };
    try { btn.setPointerCapture(ev.pointerId); } catch (e) { }
    btn.classList.add('fb-dragging');
  });
  btn.addEventListener('pointermove', (ev) => {
    if (!drag) return;
    if (Math.abs(ev.clientX - drag.startX) > 3 || Math.abs(ev.clientY - drag.startY) > 3) drag.moved = true;
    if (!drag.moved) return;
    if (!isFree) {
      isFree = true;
      btn.classList.add('fb-free');
      btn.style.right = '';
      btn.style.bottom = '';
      btn.style.left = xPct + '%';
      btn.style.top = yPct + '%';
    }
    applyFreePos(((ev.clientX - drag.offX) / window.innerWidth) * 100, ((ev.clientY - drag.offY) / window.innerHeight) * 100);
  });
  const endDrag = () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    btn.classList.remove('fb-dragging');
    if (moved) {
      wasDragged = true;
      try { appApi.saveFloatingPosition(xPct, yPct); } catch (e) { }
      setTimeout(() => { wasDragged = false; }, 120);
    }
  };
  btn.addEventListener('pointerup', endDrag);
  btn.addEventListener('pointercancel', endDrag);
  btn.onclick = (e) => {
    e.stopPropagation();
    if (wasDragged) { wasDragged = false; return; }
    if (!fb.actionImage) { toast('Este botón no tiene una imagen configurada.', true); return; }
    const overlay = el('div', 'floating-image-viewer');
    overlay.id = 'floatingImageViewer';
    const img = el('img');
    img.src = m(fb.actionImage);
    img.alt = fb.tooltip || fb.text || 'Imagen';
    const close = el('button', 'floating-image-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Cerrar');
    const closeViewer = () => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (ev) => { if (ev.key === 'Escape') closeViewer(); };
    overlay.addEventListener('click', (ev) => { if (ev.target === overlay) closeViewer(); });
    close.onclick = closeViewer;
    document.addEventListener('keydown', onKey);
    overlay.appendChild(img);
    overlay.appendChild(close);
    document.body.appendChild(overlay);
  };
  document.body.appendChild(btn);
}

function renderTicker() {
  const items = (state.shop.announcements || []).filter(Boolean);
  const track = $('#tickerTrack');
  track.innerHTML = '';
  if (!items.length) return;
  const repeat = 3;
  for (let i = 0; i < repeat; i++) {
    items.forEach((text) => {
      const span = el('span', '', text);
      track.appendChild(span);
    });
  }
  const speed = Math.max(10, 120 - Number(state.shop.tickerSpeed || 60));
  track.style.animation = 'none';
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const total = track.scrollWidth || 1200;
    const oneCopy = total / repeat;
    const duration = Math.max(8, oneCopy / speed);
    track.style.animation = `tickerLoop ${duration}s linear infinite`;
  }));
}

function gameArt(game) {
  if (game.posterUrl) return { type: 'img', src: m(game.posterUrl) };
  if (game.iconUrl) return { type: 'img', src: m(game.iconUrl) };
  return { type: 'initial', text: initial(game.title) };
}

function gameBannerArt(game) {
  if (game.bannerUrl) return { type: 'img', src: m(game.bannerUrl) };
  return gameArt(game);
}

function makeCard(game, compact) {
  const card = el('div', 'game-card');
  card.setAttribute('data-title', game.title || 'Juego');
  const art = el('div', 'card-art');
  const a = gameArt(game);
  if (a.type === 'img') {
    const img = el('img');
    img.loading = 'eager';
    img.decoding = 'async';
    img.src = a.src;
    img.alt = game.title || '';
    img.onerror = () => { img.remove(); art.appendChild(el('div', 'initial', initial(game.title))); };
    art.appendChild(img);
  } else {
    art.appendChild(el('div', 'initial', a.text));
  }
  card.appendChild(art);
  card.appendChild(el('div', 'card-title', game.title || 'Juego'));
  const info = el('button', 'card-info', 'i');
  info.title = 'Informacion';
  info.onclick = (e) => { e.stopPropagation(); openDetail(game.id); };
  card.appendChild(info);
  card.onclick = () => {
    const action = ((state.shop && state.shop.layout && state.shop.layout.banner) || {}).cardAction || 'info';
    if (action === 'launch') launchGame(game);
    else if (action === 'info') openDetail(game.id);
  };
  return card;
}

function renderShelves() {
  const games = state.games || [];
  const L = state.shop.layout || {};
  const maxT = Math.max(1, Number(L.maxTrending) || 5);
  const maxF = Math.max(1, Number(L.maxFavorites) || 5);
  const trending = games
    .filter((g) => g.isTrending)
    .sort((a, b) => (b.playCount || 0) - (a.playCount || 0))
    .slice(0, maxT);
  const favs = games.filter((g) => g.isFavorite).slice(0, maxF);
  const god = games.find((g) => g.isGameOfDay);
  const fill = (rowId, list) => {
    const row = document.getElementById(rowId);
    if (!row) return;
    row.innerHTML = '';
    if (!list.length) { row.appendChild(el('div', 'empty', 'SIN ENTRADAS TODAVIA')); return; }
    list.forEach((g) => row.appendChild(makeCard(g, true)));
  };
  fill('trendingRow', trending);
  fill('favoritesRow', favs);
  fill('gameOfDayRow', god ? [god] : []);
  const trendingShelf = document.getElementById('trendingShelf');
  if (trendingShelf) trendingShelf.style.display = (L.showTrending !== false && trending.length) ? '' : 'none';
  const favoritesShelf = document.getElementById('favoritesShelf');
  if (favoritesShelf) favoritesShelf.style.display = (L.showFavorites !== false && favs.length) ? '' : 'none';
  const godShelf = document.getElementById('gameOfDayShelf');
  if (godShelf) godShelf.style.display = (L.showGameOfDay !== false && god) ? '' : 'none';
}

function libraryCategories() {
  const lib = state.shop.library || {};
  return (lib.categories || [])
    .slice()
    .sort((a, b) => (a.order || 0) - (b.order || 0));
}

function libraryTabs() {
  const lib = state.shop.library || {};
  const tabs = [];
  if (lib.showAllTab !== false) tabs.push({ id: 'all', name: 'TODOS' });
  libraryCategories().forEach((cat) => {
    if (cat.visible !== false) tabs.push({ id: 'cat:' + cat.id, name: cat.name, categoryId: cat.id });
  });
  tabs.push({ id: 'apps', name: 'APLICACIONES' });
  return tabs;
}

function renderLibraryTabs() {
  const wrap = document.getElementById('libTabs');
  if (!wrap) return;
  wrap.innerHTML = '';
  libraryTabs().forEach((tab) => {
    const btn = el('button', 'lib-tab' + (state.activeTab === tab.id ? ' active' : ''), tab.name);
    btn.onclick = () => {
      state.activeTab = tab.id;
      renderLibraryTabs();
      renderLibrary(document.getElementById('searchInput').value || '');
    };
    wrap.appendChild(btn);
  });
}

function makeAppCard(app) {
  const card = el('div', 'game-card');
  const art = el('div', 'card-art');
  if (app.iconUrl) {
    const img = el('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.src = m(app.iconUrl);
    img.alt = app.name || '';
    img.onerror = () => { img.remove(); art.appendChild(el('div', 'initial', app.shortLabel || initial(app.name))); };
    art.appendChild(img);
  } else {
    art.appendChild(el('div', 'initial', app.shortLabel || initial(app.name)));
  }
  card.appendChild(art);
  card.appendChild(el('div', 'card-title', app.name || 'Aplicación'));
  card.onclick = async () => {
    const res = await appApi.launchQuickApp(app);
    if (res && !res.ok && res.error) toast(res.error, true);
  };
  return card;
}

function renderLibrary(filter = '') {
  const grid = document.getElementById('libraryGrid');
  if (!grid) return;
  grid.innerHTML = '';
  const q = String(filter || '').trim().toLowerCase();
  const active = state.activeTab || 'all';

  if (active === 'apps') {
    const apps = state.quickApps.filter((a) => !q || String(a.name || '').toLowerCase().includes(q));
    if (!apps.length) { grid.appendChild(el('div', 'empty', q ? 'Sin resultados.' : 'No hay accesos rápidos.')); return; }
    apps.forEach((a) => grid.appendChild(makeAppCard(a)));
    return;
  }

  let games = state.games;
  if (active.startsWith('cat:')) {
    const catId = active.slice(4);
    games = games.filter((g) => Array.isArray(g.categories) && g.categories.includes(catId));
  }
  games = games.filter((g) => !q || String(g.title || '').toLowerCase().includes(q));
  if (!games.length) {
    grid.appendChild(el('div', 'empty', q ? 'Sin resultados.' : 'No hay juegos en esta sección.'));
    return;
  }
  games.forEach((g) => grid.appendChild(makeCard(g)));
}

function renderPlayer() {
  const chip = $('#playerChip');
  chip.innerHTML = '';
  if (!state.player.signedIn) {
    const btn = el('button', 'player-login', 'Iniciar sesión');
    btn.onclick = () => openAuth('login');
    chip.appendChild(btn);
    return;
  }
  chip.appendChild(el('div', 'player-name', state.player.username));
  chip.appendChild(el('div', 'player-time', `Hoy: ${fmtSeconds(state.player.playToday)}`));
  const savesCfg = state.shop.playerSaves || {};
  if (savesCfg.enabled && (savesCfg.placement || 'brand') === 'player') {
    const bSave = el('button', 'player-btn', 'Guardar y cargar');
    bSave.onclick = openMyGames;
    chip.appendChild(bSave);
  }
  const b1 = el('button', 'player-btn', 'Mis juegos');
  b1.onclick = openMyGames;
  const bPass = el('button', 'player-btn', 'Clave');
  bPass.onclick = () => {
    $('#passOld').value = '';
    $('#passNew').value = '';
    $('#passError').textContent = '';
    $('#passModal').classList.remove('hidden');
    setTimeout(() => $('#passOld').focus(), 30);
  };
  const b2 = el('button', 'player-btn', 'Salir');
  b2.onclick = async () => {
    await appApi.playerLogout();
    await refreshPlayer();
    toast('Sesión cerrada');
  };
  chip.appendChild(b1);
  chip.appendChild(b2);
}

async function refreshPlayer() {
  state.player = await appApi.playerStatus();
  renderPlayer();
}

/* ---------------- acciones ---------------- */
function hideSplash() {
  const ov = document.getElementById('splashOverlay');
  if (!ov) return;
  ov.classList.remove('show');
  setTimeout(() => ov.classList.add('hidden'), 260);
}

function showSplash(game, cfg) {
  return new Promise((resolve) => {
    const ov = document.getElementById('splashOverlay');
    const bg = document.getElementById('splashBg');
    const img = document.getElementById('splashImage');
    const title = document.getElementById('splashTitle');
    const sub = document.getElementById('splashSub');
    if (!ov) { resolve(); return; }
    const customOn = !!game.enableCustomSplash;
    const imageSetting = customOn && game.customSplashUrl ? game.customSplashUrl : cfg.imageUrl;
    const custom = imageSetting ? m(imageSetting) : '';
    const poster = game.posterUrl ? m(game.posterUrl) : (game.iconUrl ? m(game.iconUrl) : '');
    bg.style.backgroundImage = custom ? `url("${custom}")` : (poster ? `url("${poster}")` : '');
    if (poster) {
      img.src = poster;
      img.classList.remove('hidden');
    } else {
      img.removeAttribute('src');
      img.classList.add('hidden');
    }
    ov.classList.toggle('blur', cfg.blur !== false);
    ov.classList.toggle('dark', cfg.darkOverlay !== false);
    title.textContent = (customOn && game.customSplashTitle) ? game.customSplashTitle : (game.title || '');
    const rawDelay = (customOn && game.customSplashDuration != null) ? game.customSplashDuration : cfg.delaySec;
    let sec = Math.max(0, Math.floor(Number(rawDelay) || 0));
    const update = () => {
      sub.textContent = sec > 0 ? `Iniciando en ${sec}...` : 'Iniciando juego...';
    };
    update();
    ov.classList.remove('hidden');
    requestAnimationFrame(() => ov.classList.add('show'));
    if (sec === 0) {
      setTimeout(resolve, 400);
      return;
    }
    const tick = setInterval(() => {
      sec -= 1;
      update();
      if (sec <= 0) {
        clearInterval(tick);
        setTimeout(resolve, 300);
      }
    }, 1000);
  });
}

function gameExecutableOptions(game) {
  const primary = game.exePath || game.executablePath || game.exe || '';
  const options = [];
  if (primary) options.push({
    label: game.exeLabel || 'Ejecutable principal',
    path: primary,
    arguments: game.arguments || '',
    workingDir: game.workingDir || '',
    runAsAdmin: game.runAsAdmin === true
  });
  const alt = game.altExePath || '';
  if (alt) options.push({
    label: game.altExeLabel || 'Segundo ejecutable',
    path: alt,
    arguments: game.altArguments || '',
    workingDir: game.altWorkingDir || '',
    runAsAdmin: game.altRunAsAdmin === true
  });
  return options;
}

function applyExecutableOption(game, option) {
  return Object.assign({}, game, {
    exePath: option.path,
    arguments: option.arguments || '',
    workingDir: option.workingDir || '',
    runAsAdmin: option.runAsAdmin === true
  });
}

function chooseGameExecutable(game) {
  const options = gameExecutableOptions(game);
  if (options.length === 0) return Promise.resolve(game);
  if (options.length === 1) return Promise.resolve(applyExecutableOption(game, options[0]));
  return new Promise((resolve) => {
    const overlay = el('div', 'exec-choice-overlay');
    const panel = el('div', 'exec-choice-panel');
    const head = el('div', 'exec-choice-head');
    head.appendChild(el('div', 'exec-choice-kicker', 'ELEGIR EJECUTABLE'));
    head.appendChild(el('h2', 'exec-choice-title', game.title || 'Juego'));
    panel.appendChild(head);
    panel.appendChild(el('p', 'exec-choice-hint', 'Este juego tiene dos ejecutables configurados. ¿Cuál quieres abrir?'));
    const grid = el('div', 'exec-choice-grid');
    let closed = false;
    const close = (value) => {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      resolve(value);
    };
    const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); close(null); } };
    options.forEach((opt, index) => {
      const card = el('button', 'exec-choice-option');
      card.type = 'button';
      card.appendChild(el('span', 'exec-choice-index', index === 0 ? '1' : '2'));
      card.appendChild(el('span', 'exec-choice-label', opt.label));
      card.appendChild(el('span', 'exec-choice-path', opt.path));
      if (opt.arguments) card.appendChild(el('span', 'exec-choice-meta', 'Argumentos: ' + opt.arguments));
      card.onclick = () => close(applyExecutableOption(game, opt));
      grid.appendChild(card);
    });
    panel.appendChild(grid);
    const actions = el('div', 'exec-choice-actions');
    const cancel = el('button', 'btn ghost', 'Cancelar');
    cancel.type = 'button';
    cancel.onclick = () => close(null);
    actions.appendChild(cancel);
    panel.appendChild(actions);
    overlay.appendChild(panel);
    overlay.addEventListener('click', (ev) => { if (ev.target === overlay) close(null); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
  });
}

async function launchGame(game) {
  const executable = await chooseGameExecutable(game);
  if (!executable) return;
  game = executable;
  closeDetail();
  if (!game.exePath && !game.executablePath && !game.exe) {
    toast('Este juego no tiene ejecutable asignado.', true);
    return;
  }
  const savesCfg = state.shop.playerSaves || {};
  if (savesCfg.enabled && game.savePaths && game.savePaths.length) {
    if (!state.player.signedIn) {
      if (savesCfg.requireLoginToLaunch) {
        toast('Inicia sesión para jugar este juego.', true);
        state.pendingSaves = true;
        openAuth('login');
        return;
      }
    } else {
      try {
        const r = await appApi.playerPrepare(game);
        if (r && r.ok && r.restoredBlob) toast('Partida cargada.');
      } catch (e) { /* ignore */ }
    }
  }
  const splash = state.shop.splash || {};
  const useSplash = splash.enabled || game.enableCustomSplash;
  if (useSplash) await showSplash(game, splash);
  let res;
  try {
    res = await appApi.launchGame(game);
  } catch (e) {
    res = { ok: false, error: e.message };
  }
  if (useSplash) hideSplash();
  if (!res || !res.ok) { toast((res && res.error) || 'No se pudo iniciar el juego.', true); return; }
  toast(`Abriendo ${game.title || 'juego'}...`);
  if (state.player.signedIn) refreshPlayer();
  // El menú queda detrás del juego, en el modo configurado (no se cierra).
  const afterLaunch = (state.shop.layout || {}).afterLaunch || 'behind';
  if (afterLaunch === 'compact' || afterLaunch === 'mini') {
    try { await appApi.dashboard(afterLaunch); } catch (e) { /* se ignora */ }
  }
}

function openDetail(gameId) {
  state.detailGameId = gameId;
  const g = state.games.find((x) => x.id === gameId);
  if (!g) return;
  const body = $('#detailBody');
  body.innerHTML = '';
  const art = el('div', 'drawer-art');
  const a = gameArt(g);
  if (a.type === 'img') {
    const img = el('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.src = a.src;
    img.alt = '';
    img.onerror = () => { img.remove(); art.appendChild(el('div', 'initial', initial(g.title))); };
    art.appendChild(img);
  } else {
    art.appendChild(el('div', 'initial', a.text));
  }
  body.appendChild(art);
  body.appendChild(el('div', 'drawer-title', g.title || 'Juego'));
  const meta = [g.genre, g.developer, g.publisher].filter(Boolean).join('  |  ');
  if (meta) body.appendChild(el('div', 'drawer-meta', meta));
  if (g.description) body.appendChild(el('div', 'drawer-desc', g.description));
  const info = el('div', 'badge', `${g.playCount || 0} partidas`);
  body.appendChild(info);
  const actions = el('div', 'drawer-actions');
  const launch = el('button', 'btn primary', 'LANZAR');
  launch.onclick = () => launchGame(g);
  actions.appendChild(launch);
  const fav = el('button', 'btn', g.isFavorite ? 'Quitar favorito' : 'Favorito');
  fav.onclick = async () => {
    g.isFavorite = !g.isFavorite;
    state.games = state.games.map((x) => (x.id === g.id ? g : x));
    await appApi.saveGames(state.games);
    renderShelves();
    renderLibrary($('#searchInput').value || '');
    openDetail(g.id);
  };
  actions.appendChild(fav);
  if (state.player.signedIn) {
    const tracked = (state.player.trackedGames || []).includes(g.id);
    const tr = el('button', 'btn', tracked ? 'Dejar de seguir' : 'Seguir juego');
    tr.onclick = async () => {
      await appApi.playerTrack(g.id, !tracked);
      await refreshPlayer();
      openDetail(g.id);
    };
    actions.appendChild(tr);
    if ((g.savePaths || []).length) {
      const save = el('button', 'btn', 'Guardar partida');
      save.onclick = async () => {
        const r = await appApi.playerSave(g);
        toast(r.ok ? 'Partida guardada.' : (r.error || 'No se pudo guardar.'), !r.ok);
      };
      actions.appendChild(save);
      const restore = el('button', 'btn', 'Restaurar partida');
      restore.onclick = async () => {
        const r = await appApi.playerRestore(g);
        toast(r.ok ? 'Partida restaurada.' : (r.error || 'No se pudo restaurar.'), !r.ok);
      };
      actions.appendChild(restore);
    }
  }
  const close = el('button', 'btn ghost', 'Cerrar');
  close.onclick = closeDetail;
  actions.appendChild(close);
  body.appendChild(actions);
  $('#detailDrawer').classList.remove('hidden');
}

function closeDetail() { $('#detailDrawer').classList.add('hidden'); }

let libraryContentReady = false;

function prepareLibraryContent() {
  if (libraryContentReady) return;
  libraryContentReady = true;
  const lib = state.shop.library || {};
  const def = lib.defaultTab || 'all';
  let target = 'all';
  if (def === 'apps') target = 'apps';
  else if (def !== 'all') target = 'cat:' + def;
  if (!libraryTabs().some((t) => t.id === target)) target = 'all';
  state.activeTab = target;
  renderLibraryTabs();
  renderLibrary($('#searchInput').value || '');
}

function preloadGameArt() {
  const seen = new Set();
  (state.games || []).forEach((g) => {
    [g.posterUrl, g.iconUrl].forEach((src) => {
      if (!src || seen.has(src)) return;
      seen.add(src);
      const img = new Image();
      img.decoding = 'async';
      img.src = m(src);
    });
  });
}

function warmLibrary() {
  try { prepareLibraryContent(); } catch (e) { }
  preloadGameArt();
}

function openLibrary() {
  const L = (state.shop && state.shop.layout) || {};
  if (L.menuTemplate === 'anox' && L.anoxNoLibrary === true) return;
  if (L.menuTemplate === 'aurora' && L.auroraNoLibrary === true) return;
  prepareLibraryContent();
  if (isPageMode()) {
    const page = document.getElementById('pageScroll');
    if (page) page.scrollTo({ top: page.clientHeight, behavior: 'smooth' });
    document.body.classList.add('library-open');
    syncLibraryVideo();
  } else {
    const lib = document.getElementById('libraryOverlay');
    if (lib) lib.classList.add('open');
    document.body.classList.add('library-open');
    syncLibraryVideo();
  }
}

function closeLibrary() {
  if (isPageMode()) {
    const page = document.getElementById('pageScroll');
    if (page) page.scrollTo({ top: 0, behavior: 'smooth' });
  } else {
    const lib = document.getElementById('libraryOverlay');
    if (lib) lib.classList.remove('open');
  }
  document.body.classList.remove('library-open');
  syncLibraryVideo();
}

function openAuth(mode) {
  state.authMode = state.allowRegistration ? (mode || 'login') : 'login';
  $('#authTitle').textContent = state.authMode === 'login' ? 'INICIAR SESIÓN' : 'CREAR CUENTA';
  const switchBtn = $('#btnAuthSwitch');
  if (switchBtn) {
    switchBtn.hidden = !state.allowRegistration;
    switchBtn.textContent = state.authMode === 'login' ? 'Crear cuenta' : 'Ya tengo cuenta';
  }
  $('#btnAuthGo').textContent = state.authMode === 'login' ? 'Entrar' : 'Crear';
  $('#authError').textContent = '';
  $('#authUser').value = '';
  $('#authPass').value = '';
  $('#authModal').classList.remove('hidden');
  setTimeout(() => $('#authUser').focus(), 30);
}

function closeAuth() { $('#authModal').classList.add('hidden'); }

async function submitAuth() {
  const user = $('#authUser').value.trim();
  const pass = $('#authPass').value;
  if (!user || !pass) { $('#authError').textContent = 'Escribe usuario y contrasena.'; return; }
  const res = state.authMode === 'login' ? await appApi.playerLogin(user, pass) : await appApi.playerSignup(user, pass);
  if (!res.ok) { $('#authError').textContent = res.error || 'Error.'; return; }
  closeAuth();
  state.player = res.status;
  renderPlayer();
  toast(`Bienvenido, ${state.player.username}`);
  if (state.pendingSaves) {
    state.pendingSaves = false;
    openMyGames();
  }
}

async function openMyGames() {
  const body = $('#myGamesBody');
  body.innerHTML = '';
  await refreshPlayer();
  const savesCfg = state.shop.playerSaves || {};
  const head = (text) => body.appendChild(el('div', 'mygames-head', text));
  const rowArt = (g) => {
    const art = el('div', 'mygame-art');
    const a = gameArt(g);
    if (a.type === 'img') {
      const img = el('img');
    img.loading = 'lazy';
    img.decoding = 'async';
      img.src = a.src;
      img.onerror = () => img.remove();
      art.appendChild(img);
    } else {
      art.appendChild(el('div', 'initial', a.text));
    }
    return art;
  };
  if (savesCfg.enabled) {
    if (!state.player.signedIn) {
      body.appendChild(el('div', 'empty', 'Inicia sesión para guardar y cargar tus partidas.'));
      const login = el('button', 'btn primary', 'Iniciar sesión');
      login.onclick = () => {
        $('#myGamesModal').classList.add('hidden');
        state.pendingSaves = true;
        openAuth('login');
      };
      body.appendChild(login);
    } else {
      let saved = [];
      try { saved = await appApi.playerMyGames(); } catch (e) { saved = []; }
      head('PARTIDAS GUARDADAS');
      if (!saved.length) {
        body.appendChild(el('div', 'empty', 'Todavía no hay partidas guardadas. Al salir de un juego con rutas de guardado se guarda automáticamente.'));
      }
      saved.forEach((s) => {
        const g = state.games.find((x) => x.id === s.gameId) || { id: s.gameId, title: s.title, posterUrl: s.posterUrl };
        const row = el('div', 'mygame-row');
        row.appendChild(rowArt(g));
        const info = el('div', 'mygame-info');
        info.appendChild(el('div', 'mygame-title', s.title || g.title || 'Juego'));
        info.appendChild(el('div', 'mygame-sub', `${s.snapshots} copia(s) | ${new Date(s.lastSave).toLocaleString()}`));
        row.appendChild(info);
        const snaps = s.snapshotsList || [];
        let chosen = null;
        if (snaps.length > 1) {
          chosen = el('select', 'btn ghost');
          snaps.forEach((snap) => {
            const opt = document.createElement('option');
            opt.value = snap.file;
            opt.textContent = new Date(snap.createdAt).toLocaleString();
            chosen.appendChild(opt);
          });
          row.appendChild(chosen);
        }
        const loadBtn = el('button', 'btn', 'Cargar');
        loadBtn.onclick = async () => {
          const r = await appApi.playerRestore(g, chosen ? chosen.value : undefined);
          if (r && r.ok) toast('Partida cargada.'); else toast((r && r.error) || 'No se pudo cargar.', true);
        };
        const saveBtn = el('button', 'btn', 'Guardar');
        saveBtn.onclick = async () => {
          const r = await appApi.playerSave(g);
          if (r && r.ok) { toast('Partida guardada.'); openMyGames(); } else toast((r && r.error) || 'No se pudo guardar.', true);
        };
        const delBtn = el('button', 'btn ghost', 'Borrar');
        delBtn.onclick = async () => {
          if (!confirm(`¿Borrar las partidas guardadas de ${s.title || g.title}?`)) return;
          await appApi.playerClearGame(g.id);
          toast('Partidas borradas.');
          openMyGames();
        };
        row.appendChild(loadBtn);
        row.appendChild(saveBtn);
        row.appendChild(delBtn);
        body.appendChild(row);
      });
      head('MIS JUEGOS');
    }
  }
  const tracked = state.games.filter((g) => (state.player.trackedGames || []).includes(g.id));
  if (!savesCfg.enabled) head('MIS JUEGOS');
  if (!tracked.length) {
    body.appendChild(el('div', 'empty', 'Todavía no sigues ningún juego. Abre un juego y pulsa "Seguir juego".'));
  }
  tracked.forEach((g) => {
    const row = el('div', 'mygame-row');
    row.appendChild(rowArt(g));
    const info = el('div', 'mygame-info');
    info.appendChild(el('div', 'mygame-title', g.title || 'Juego'));
    info.appendChild(el('div', 'mygame-sub', `${g.playCount || 0} partidas | ${g.lastPlayed ? new Date(g.lastPlayed).toLocaleDateString() : 'nunca'}`));
    row.appendChild(info);
    const b = el('button', 'btn', 'Jugar');
    b.onclick = () => { $('#myGamesModal').classList.add('hidden'); launchGame(g); };
    row.appendChild(b);
    body.appendChild(row);
  });
  $('#myGamesModal').classList.remove('hidden');
}

/* ---------------- eventos ---------------- */
function bindEvents() {
  $('#btnLibrary').onclick = openLibrary;
  $('#btnCloseLibrary').onclick = closeLibrary;
  $('#searchInput').oninput = () => renderLibrary($('#searchInput').value);
  $('#btnAuthCancel').onclick = closeAuth;
  $('#btnAuthGo').onclick = submitAuth;
  $('#btnAuthSwitch').onclick = () => openAuth(state.authMode === 'login' ? 'signup' : 'login');
  const saveLoadBtn = document.getElementById('btnSaveLoad');
  if (saveLoadBtn) {
    saveLoadBtn.onclick = () => {
      if (state.player.signedIn) openMyGames();
      else { state.pendingSaves = true; openAuth('login'); }
    };
  }
  $('#authPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitAuth(); });
  $('#btnMyGamesClose').onclick = () => $('#myGamesModal').classList.add('hidden');
  const passCancel = document.getElementById('btnPassCancel');
  if (passCancel) passCancel.onclick = () => $('#passModal').classList.add('hidden');
  const passSave = document.getElementById('btnPassSave');
  if (passSave) {
    passSave.onclick = async () => {
      const oldPass = $('#passOld').value;
      const newPass = $('#passNew').value;
      const err = $('#passError');
      if (!oldPass || !newPass) { err.textContent = 'Completa los dos campos.'; return; }
      const r = await appApi.playerChangePassword(state.player.username, oldPass, newPass);
      if (!r || !r.ok) { err.textContent = (r && r.error) || 'No se pudo cambiar.'; return; }
      $('#passModal').classList.add('hidden');
      toast('Contraseña cambiada.');
    };
  }
  $('#btnMinimize').onclick = () => appApi.minimize((state.shop.layout || {}).minimizeTarget || 'auto');
  const dashBtnEl = document.getElementById('btnDashboard');
  if (dashBtnEl) {
    dashBtnEl.onclick = () => appApi.dashboard((state.shop.layout || {}).dashboardTarget || 'normal');
  }
  $('#btnClose').onclick = async () => {
    if (state.shop.layout && state.shop.layout.preventClosing) { toast('El cierre esta bloqueado en este menú.', true); return; }
    appApi.close();
  };

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#detailDrawer').classList.contains('hidden')) return closeDetail();
      if (document.body.classList.contains('library-open')) return closeLibrary();
      if (!$('#authModal').classList.contains('hidden')) return closeAuth();
      if (!$('#myGamesModal').classList.contains('hidden')) return $('#myGamesModal').classList.add('hidden');
      if (!$('#passModal').classList.contains('hidden')) return $('#passModal').classList.add('hidden');
    }
    if (e.key === 'F12' || (e.ctrlKey && e.shiftKey && (e.key === 'I' || e.key === 'J'))) e.preventDefault();
    if (IS_KIOSK && (e.key === 'F5' || (e.ctrlKey && e.key.toLowerCase() === 'r'))) e.preventDefault();
  });
  document.addEventListener('contextmenu', (e) => e.preventDefault());

  // Navegacion tipo scroll: rueda abajo abre la biblioteca, rueda arriba la cierra.
  const pageScroll = document.getElementById('pageScroll');
  if (pageScroll) {
    pageScroll.addEventListener('scroll', () => {
      const auroraMode = state.shop && state.shop.layout && state.shop.layout.menuTemplate === 'aurora';
      if (auroraMode || !isPageMode()) return;
      const atLibrary = pageScroll.scrollTop > pageScroll.clientHeight * 0.45;
      if (atLibrary) prepareLibraryContent();
      document.body.classList.toggle('library-open', atLibrary);
      syncLibraryVideo();
    });
  }

  window.addEventListener('wheel', (e) => {
    if (state.shop && state.shop.layout && state.shop.layout.menuTemplate === 'aurora') return;
    if (isPageMode()) return;
    if (['authModal', 'myGamesModal', 'passModal'].some((id) => { const n = document.getElementById(id); return n && !n.classList.contains('hidden'); })) return;
    const open = document.body.classList.contains('library-open');
    const grid = document.getElementById('libraryGrid');
    if (!open && e.deltaY > 35) openLibrary();
    else if (open && grid && grid.scrollTop <= 0 && e.deltaY < -35) closeLibrary();
  }, { passive: true });

  document.addEventListener('keydown', (e) => {
    const libOpen = document.body.classList.contains('library-open');
    if (e.key === 'PageDown' && !libOpen && !(state.shop && state.shop.layout && state.shop.layout.menuTemplate === 'aurora')) openLibrary();
    if ((e.key === 'PageUp' || e.key === 'Home') && libOpen && document.getElementById('libraryGrid').scrollTop <= 0) closeLibrary();
  });

  appApi.onGameStarted((data) => toast(`Iniciando ${data.title || 'juego'}...`));
  appApi.onGameExited(async (data) => {
    const mins = fmtSeconds(data.seconds);
    toast(`${data.title || 'Juego'} cerrado (${mins} de juego)`);
    const cfg = await appApi.getConfig();
    state.games = cfg.games;
    renderShelves();
    renderLibrary($('#searchInput').value || '');
    refreshPlayer();
  });
  appApi.onAutosave(async ({ game }) => {
    if (!state.player.signedIn) return;
    const r = await appApi.playerSave(game);
    if (r.ok) toast(`Partida de ${game.title || 'juego'} guardada automaticamente.`);
  });
  setInterval(updateClock, 1000);
}

function updateClock() {
  const now = new Date();
  const lang = (window.CLIENT_I18N && CLIENT_I18N.code) || 'es';
  const locale = lang === 'es' ? 'es-MX' : lang;
  const time = now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: lang !== 'ru' });
  const date = now.toLocaleDateString(locale, { weekday: 'short', day: '2-digit', month: 'short' });
  $('#clockTime').textContent = time;
  $('#clockDate').textContent = date;
  avoidClockControls();
}

/* ---------------- init ---------------- */
function applyOverlayPrefs() {
  const L = (state.shop && state.shop.layout) || {};
  const pct = (v, def) => Math.max(0, Math.min(100, Number(v == null ? def : v))) / 100;
  const l = L.landingOverlayEnabled === false ? 0 : pct(L.landingOverlay, 100);
  const b = L.libraryOverlayEnabled === false ? 0 : pct(L.libraryOverlay, 100);
  document.documentElement.style.setProperty('--landing-overlay-a', (0.55 * l).toFixed(3));
  document.documentElement.style.setProperty('--landing-overlay-b', (0.82 * l).toFixed(3));
  document.documentElement.style.setProperty('--library-overlay-a', (0.45 * b).toFixed(3));
  document.documentElement.style.setProperty('--library-overlay-b', (0.92 * b).toFixed(3));
  document.documentElement.style.setProperty('--right-reserve', (Math.max(0, Number(L.rightReserve) || 0)) + 'px');
  const close = document.getElementById('btnClose');
  if (close) close.style.display = L.showCloseButton === false ? 'none' : '';
  // Botones opcionales de la barra superior (la clase .hidden no se puede
  // pisar con style.display = '': por eso se usa classList).
  const dash = document.getElementById('btnDashboard');
  if (dash) {
    dash.classList.toggle('hidden', L.showDashboardButton !== true);
    dash.title = 'Dashboard ' + ({ normal: 'completo', compact: 'compacto', mini: 'mini barra' }[L.dashboardTarget] || 'completo');
  }
  const minBtn = document.getElementById('btnMinimize');
  if (minBtn) minBtn.classList.toggle('hidden', L.showMinimizeButton === false);
}

async function init() {
  try {
    const cfg = await appApi.getConfig();
    state.shop = cfg.shop;
    state.games = cfg.games || [];
    state.quickApps = cfg.quickApps || [];
    state.allowRegistration = Boolean(
      (cfg.access && cfg.access.allow_registration)
      || (state.shop && state.shop.access && state.shop.access.allow_registration)
    );
    const switchBtn = document.getElementById('btnAuthSwitch');
    if (switchBtn) switchBtn.hidden = !state.allowRegistration;
  } catch (e) {
    document.body.innerHTML = '<div style="color:#fff;padding:40px;font-family:sans-serif">Error cargando configuración: ' + e.message + '</div>';
    return;
  }
  applyLayoutMode();
  try { if (window.CLIENT_I18N) await CLIENT_I18N.load((state.shop && state.shop.language) || 'es'); } catch (e) { }
  applyTheme();
  applyLayout();
  applyTickerStyle();
  applyOverlayPrefs();
  renderBrand();
  renderWallpapers();
  renderVideoBackgrounds();
  renderQuickApps();
  renderRates();
  renderRules();
  renderTicker();
  renderFloatingButton();
  renderShelves();
  const classicHero = document.querySelector('.hero');
  if (classicHero) bindBannerClick(classicHero, defaultBannerGame);
  renderAnoxHome();
  renderAuroraHome();
  renderProceduralBackgrounds();
  if (isPageMode()) {
    setTimeout(warmLibrary, 350);
  } else {
    if (window.requestIdleCallback) requestIdleCallback(warmLibrary, { timeout: 1800 });
    else setTimeout(warmLibrary, 700);
  }
  await refreshPlayer();
  updateClock();
  bindEvents();
  window.addEventListener('resize', () => { applyQuickAppsShape(); avoidClockControls(); });
  $('#shell').classList.remove('hidden');
  const pageRoot = document.getElementById('pageScroll');
  if (pageRoot) pageRoot.scrollTop = 0;
  setTimeout(avoidClockControls, 150);
  if (IS_KIOSK) document.body.classList.add('kiosk');
}

init();
