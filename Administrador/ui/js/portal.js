// portal.js — diseñador del portal web para clientes.
// Config: /config/ keys portal_* (theme, sections, texts, enabled, base_url).

export const id = 'portal';

const PRESETS = {
  midnight: { bg: '#0b0f14', card: '#121923', accent: '#6c8cff', fg: '#e8eef7', muted: '#9aa8bb' },
  neon: { bg: '#0d0716', card: '#1a1029', accent: '#a855f7', fg: '#f3e8ff', muted: '#b9a6d6' },
  cyber: { bg: '#04121a', card: '#08222e', accent: '#22d3ee', fg: '#e0fbff', muted: '#8fc7d1' },
  sunset: { bg: '#160b09', card: '#251310', accent: '#fb923c', fg: '#fff1e6', muted: '#d3b3a3' },
};

const SECTIONS = [
  ['balance', 'Saldo'],
  ['points', 'Puntos'],
  ['tier', 'Nivel'],
  ['membership', 'Membresía'],
  ['session', 'Sesión activa'],
  ['summary', 'Resumen del local'],
  ['stations', 'PCs / ocupación'],
  ['book', 'Apartar PC'],
  ['cafe', 'Cafetería'],
  ['promos', 'Promociones'],
  ['games', 'Juegos'],
  ['gamesRanking', 'Ranking de juegos'],
  ['topups', 'Recargas'],
  ['news', 'Noticias'],
];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function parseJson(value) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function mount(root, ctx) {
  const refs = {
    preset: root.querySelector('#pt-preset'),
    bg: root.querySelector('#pt-bg'),
    card: root.querySelector('#pt-card'),
    accent: root.querySelector('#pt-accent'),
    fg: root.querySelector('#pt-fg'),
    muted: root.querySelector('#pt-muted'),
    swatch: root.querySelector('#pt-swatch'),
    sections: root.querySelector('#pt-sections'),
    title: root.querySelector('#pt-title'),
    subtitle: root.querySelector('#pt-subtitle'),
    enabled: root.querySelector('#pt-enabled'),
    base: root.querySelector('#pt-base'),
    link: root.querySelector('#pt-link'),
    baseReset: root.querySelector('#pt-base-reset'),
    test: root.querySelector('#pt-test'),
    copy: root.querySelector('#pt-copy'),
    open: root.querySelector('#pt-open'),
    preview: root.querySelector('#pt-preview'),
    save: root.querySelector('#pt-save'),
    status: root.querySelector('#pt-status'),
    newsList: root.querySelector('#pt-news-list'),
    newsTitle: root.querySelector('#pt-news-title'),
    newsBody: root.querySelector('#pt-news-body'),
    newsPinned: root.querySelector('#pt-news-pinned'),
    newsAdd: root.querySelector('#pt-news-add'),
  };
  if (!refs.preset) return undefined;

  const state = { cfg: {}, serverPort: '8060', news: [] };

  function renderNews() {
    const host = refs.newsList;
    if (!host) return;
    host.replaceChildren();
    if (!state.news.length) {
      const empty = el('p', 'muted', 'Sin avisos todavía.');
      host.appendChild(empty);
      return;
    }
    state.news.forEach((item, index) => {
      const row = el('div', 'pt-news__item');
      const text = el('div');
      text.append(el('strong', null, item.title || 'Aviso'));
      if (item.body) text.append(el('span', null, item.body));
      if (item.pinned) text.append(el('span', null, 'Fijado arriba'));
      const remove = el('button', 'btn btn--sm btn--danger', 'Quitar');
      remove.type = 'button';
      remove.addEventListener('click', () => {
        state.news.splice(index, 1);
        renderNews();
      });
      row.append(text, remove);
      host.appendChild(row);
    });
  }

  function addNews() {
    const title = (refs.newsTitle.value || '').trim();
    const body = (refs.newsBody.value || '').trim();
    if (!title && !body) return;
    state.news.unshift({
      id: `n${Date.now().toString(36)}`,
      title: title || 'Aviso',
      body,
      pinned: Boolean(refs.newsPinned.checked),
      date: new Date().toISOString().slice(0, 10),
    });
    refs.newsTitle.value = '';
    refs.newsBody.value = '';
    refs.newsPinned.checked = false;
    renderNews();
  }

  const sectionBoxes = new Map();
  for (const [key, label] of SECTIONS) {
    const wrap = el('label', 'pt-toggle');
    const input = el('input');
    input.type = 'checkbox';
    input.checked = true;
    input.dataset.sectionKey = key;
    wrap.append(input, el('span', null, label));
    refs.sections.appendChild(wrap);
    sectionBoxes.set(key, input);
  }

  function normalizePortalUrl(raw) {
    let value = String(raw || '').trim();
    if (!value) return '';
    if (!/^https?:\/\//i.test(value)) {
      value = (/^(localhost|127\.0\.0\.1|\d{1,3}(\.\d{1,3}){3}|[\w-]+\.local)(:\d+)?(\/|$)/i.test(value)
        ? 'http://' : 'https://') + value;
    }
    try {
      const url = new URL(value);
      if (!/\/portal(\/|$)/i.test(url.pathname)) {
        url.pathname = url.pathname.replace(/\/?$/, '/') + 'portal/';
      }
      return url.toString();
    } catch {
      return value;
    }
  }

  function portalLink() {
    const custom = normalizePortalUrl(refs.base.value);
    if (custom) return custom;
    const host = window.location.hostname || '127.0.0.1';
    return `http://${host}:${state.serverPort}/portal/`;
  }

  function refreshSwatch() {
    refs.swatch.style.setProperty('--pt-accent', refs.accent.value);
    refs.swatch.style.background = `linear-gradient(135deg, ${refs.card.value}, ${refs.bg.value})`;
    refs.swatch.style.color = refs.fg.value;
  }

  function applyPreset(name) {
    const preset = PRESETS[name];
    if (!preset) return;
    refs.bg.value = preset.bg;
    refs.card.value = preset.card;
    refs.accent.value = preset.accent;
    refs.fg.value = preset.fg;
    refs.muted.value = preset.muted;
    refreshSwatch();
  }

  function markPresetCustom() {
    refs.preset.value = 'custom';
    refreshSwatch();
  }

  async function load() {
    refs.status.textContent = 'Cargando…';
    try {
      const cfg = await ctx.api.get('/config/');
      state.cfg = cfg || {};
      state.serverPort = String((cfg && cfg.server_port) || '8060').trim() || '8060';
      const theme = parseJson(cfg.portal_theme_json);
      const sections = parseJson(cfg.portal_sections_json);
      const texts = parseJson(cfg.portal_texts_json);

      refs.preset.value = PRESETS[theme.preset] ? theme.preset : 'custom';
      refs.bg.value = theme.bg || PRESETS.midnight.bg;
      refs.card.value = theme.card || PRESETS.midnight.card;
      refs.accent.value = theme.accent || PRESETS.midnight.accent;
      refs.fg.value = theme.fg || PRESETS.midnight.fg;
      refs.muted.value = theme.muted || PRESETS.midnight.muted;
      for (const [key, input] of sectionBoxes) {
        input.checked = sections[key] !== false;
      }

      refs.title.value = texts.title || cfg.portal_title || 'Mi cuenta';
      refs.subtitle.value = texts.subtitle || 'Tu saldo, tus puntos y tus PCs favoritas';
      refs.enabled.value = String(cfg.portal_enabled) === '0' ? '0' : '1';
      refs.base.value = cfg.portal_base_url || '';
      let newsItems = [];
      try {
        const raw = JSON.parse(cfg.portal_news_json || '[]');
        if (Array.isArray(raw)) newsItems = raw;
      } catch { newsItems = []; }
      state.news = newsItems;
      renderNews();
      refs.link.value = portalLink();
      refreshSwatch();
      refs.status.textContent = 'Configuración cargada.';
    } catch (err) {
      refs.status.textContent = `No se pudo cargar: ${err.message}`;
    }
  }

  async function save() {
    refs.save.disabled = true;
    refs.status.textContent = 'Guardando…';
    const sections = {};
    for (const [key, input] of sectionBoxes) sections[key] = Boolean(input.checked);
    const theme = {
      preset: refs.preset.value === 'custom' ? 'custom' : refs.preset.value,
      bg: refs.bg.value,
      card: refs.card.value,
      accent: refs.accent.value,
      fg: refs.fg.value,
      muted: refs.muted.value,
    };
    const texts = { title: refs.title.value.trim() || 'Mi cuenta', subtitle: refs.subtitle.value.trim() };
    try {
      await ctx.api.post('/config/bulk', {
        items: {
          portal_theme_json: JSON.stringify(theme),
          portal_sections_json: JSON.stringify(sections),
          portal_texts_json: JSON.stringify(texts),
          portal_enabled: refs.enabled.value === '0' ? '0' : '1',
          portal_title: texts.title,
          portal_base_url: normalizePortalUrl(refs.base.value),
          portal_news_json: JSON.stringify(state.news),
        },
      });
      refs.status.textContent = 'Guardado. Abrí la vista previa para verlo.';
    } catch (err) {
      refs.status.textContent = `No se pudo guardar: ${err.message}`;
    } finally {
      refs.save.disabled = false;
    }
  }

  refs.preset.addEventListener('change', () => {
    if (refs.preset.value === 'custom') { markPresetCustom(); return; }
    applyPreset(refs.preset.value);
  });
  for (const control of [refs.bg, refs.card, refs.accent, refs.fg, refs.muted]) {
    control.addEventListener('input', markPresetCustom);
  }
  refs.base.addEventListener('input', () => { refs.link.value = portalLink(); });
  refs.copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(refs.link.value);
      refs.copy.textContent = 'Copiado';
      setTimeout(() => { refs.copy.textContent = 'Copiar'; }, 1500);
    } catch {
      refs.link.select();
    }
  });
  refs.open.addEventListener('click', () => window.open(refs.link.value, '_blank', 'noopener'));
  refs.baseReset?.addEventListener('click', async () => {
    let host = window.location.hostname || '127.0.0.1';
    try {
      const info = await fetch('/hostz/lan').then((r) => r.json());
      if (info && info.ip && info.ip !== '127.0.0.1') host = info.ip;
    } catch { /* sin host */ }
    refs.base.value = '';
    refs.link.value = `http://${host}:${state.serverPort}/portal/`;
    refs.status.textContent = `Sin URL personalizada. Base de red local: ${refs.link.value}`;
    refs.base.focus();
  });
  refs.test?.addEventListener('click', async () => {
    const url = portalLink();
    refs.status.textContent = `Probando ${url} …`;
    try {
      const res = await ctx.api.post('/config/portal-check', { url });
      if (res && res.ok && res.detected) {
        refs.status.textContent = `Portal OK: ${res.status} en ${res.ms} ms → ${res.url}`;
      } else if (res && res.ok && !res.detected) {
        refs.status.textContent = res.hint || 'Responde pero no parece el portal.';
      } else {
        refs.status.textContent = `No responde: ${(res && (res.error || res.status)) || 'sin detalle'}`;
      }
    } catch (err) {
      refs.status.textContent = `No se pudo probar: ${err.message}`;
    }
  });
  refs.preview.addEventListener('click', () => window.open(portalLink(), '_blank', 'noopener'));
  refs.save.addEventListener('click', () => void save());
  refs.newsAdd.addEventListener('click', addNews);

  await load();

  return () => {
    root.replaceChildren();
  };
}
