// config_dashboard.js — Configuración → Dashboard del cliente.
//
// Permite al administrador:
//   · Subir imágenes de publicidad para el dashboard del kiosko.
//   · Definir cada cuántos segundos rota la publicidad.
//   · Elegir qué secciones ve el cliente.
//   · Ordenar los cuadros y cambiar su ancho (grilla de 12 columnas).
//   · Ver una vista previa en vivo de cómo queda el dashboard.
//
// Contrato: export function mount(root, ctx) → cleanup().

const ADS_KEY = 'kiosk_ads_json';
const SECONDS_KEY = 'kiosk_ads_seconds';
const SECTIONS_KEY = 'kiosk_dash_sections_json';
const LAYOUT_KEY = 'kiosk_dash_layout_json';
const ACTIONS_KEY = 'kiosk_dash_actions_json';
const COMPACT_KEY = 'kiosk_dash_compact_json';

const ACTIONS = [
  ['games', 'Menú de juegos'],
  ['print', 'Imprimir'],
  ['cafeteria', 'Cafetería'],
  ['chat', 'Chat / Soporte'],
  ['logout', 'Cerrar sesión'],
];

const BLOCKS = [
  ['ads', 'Publicidad'],
  ['clock', 'Reloj de sesión'],
  ['notices', 'Avisos'],
  ['orders', 'Mis pedidos'],
  ['perks', 'Beneficios'],
  ['actions', 'Botones de acciones'],
];

const SPANS = [
  [12, 'Ancho completo'],
  [8, 'Dos tercios'],
  [6, 'Medio'],
  [4, 'Un tercio'],
  [3, 'Un cuarto'],
];

const SECTION_LABELS = [
  ['ads', 'Publicidad en el dashboard'],
  ['header', 'Barra superior (usuario, saldo y botones)'],
  ['clock', 'Reloj de sesión'],
  ['qr', 'Opción "Conexión móvil" (QR del portal)'],
  ['notices', 'Avisos del operador'],
  ['orders', 'Mis pedidos de cafetería'],
  ['perks', 'Beneficios del nivel'],
];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function adSrc(url, token) {
  const file = String(url || '').split('/').pop();
  return `/api/config/ads/file/${encodeURIComponent(file)}?t=${encodeURIComponent(token || '')}`;
}

function parseJSON(value, fallback) {
  try {
    const data = JSON.parse(value);
    return data ?? fallback;
  } catch {
    return fallback;
  }
}

export function mount(root, ctx) {
  root.replaceChildren();

  const wrap = el('div', 'cfg-dash');
  root.appendChild(wrap);

  const left = el('div', 'cfg-dash__left');
  const right = el('aside', 'cfg-dash__preview');
  wrap.append(left, right);

  const head = el('header', 'cfg-dash__head');
  head.appendChild(el('h2', 'cfg-dash__title', 'Dashboard del cliente'));
  head.appendChild(el('p', 'cfg-dash__note', 'Publicidad, secciones y organización de los cuadros del kiosko.'));
  left.appendChild(head);

  /* ── Publicidad ─────────────────────────────────────────────────────────── */
  const adsCard = el('section', 'cfg-dash__card');
  adsCard.appendChild(el('h3', 'cfg-dash__card-title', 'Publicidad'));

  const adsList = el('div', 'cfg-dash__ads');
  adsCard.appendChild(adsList);
  const emptyNote = el('p', 'cfg-dash__empty', 'Sin imágenes. Subí una para mostrarla en el dashboard.');
  adsCard.appendChild(emptyNote);

  const adsActions = el('div', 'cfg-dash__row');
  const uploadBtn = el('button', 'btn btn--sm btn--primary', 'Subir imagen');
  uploadBtn.type = 'button';
  const input = el('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/webp,image/gif';
  input.hidden = true;
  adsActions.append(uploadBtn, input);

  const secondsLabel = el('label', 'cfg-dash__field');
  secondsLabel.appendChild(el('span', '', 'Segundos por imagen'));
  const secondsInput = el('input', 'input');
  secondsInput.type = 'number';
  secondsInput.min = '3';
  secondsInput.max = '120';
  secondsInput.step = '1';
  secondsInput.style.width = '110px';
  secondsLabel.appendChild(secondsInput);
  adsActions.appendChild(secondsLabel);
  adsCard.appendChild(adsActions);

  const adsStatus = el('p', 'cfg-dash__status', '');
  adsCard.appendChild(adsStatus);
  left.appendChild(adsCard);

  /* ── Secciones ──────────────────────────────────────────────────────────── */
  const sectionsCard = el('section', 'cfg-dash__card');
  sectionsCard.appendChild(el('h3', 'cfg-dash__card-title', 'Secciones visibles'));
  const checks = {};
  const checksWrap = el('div', 'cfg-dash__checks');
  for (const [key, label] of SECTION_LABELS) {
    const row = el('label', 'cfg-dash__check');
    const box = el('input');
    box.type = 'checkbox';
    row.append(box, el('span', '', label));
    checks[key] = box;
    checksWrap.appendChild(row);
  }
  sectionsCard.appendChild(checksWrap);
  left.appendChild(sectionsCard);

  /* ── Qué se muestra en la ventana compacta ─────────────────────────────── */
  const COMPACT_LABELS = [
    ['header', 'Barra superior (usuario y saldo)'],
    ['clock', 'Reloj de sesión'],
    ['ads', 'Publicidad'],
    ['actions', 'Botones de acciones'],
    ['banner', 'Imagen del panel'],
    ['wall', 'Pared de equipos'],
  ];
  const compactCard = el('section', 'cfg-dash__card');
  compactCard.appendChild(el('h3', 'cfg-dash__card-title', 'Ventana compacta'));
  compactCard.appendChild(el('p', 'cfg-dash__empty', 'Estas secciones se muestran cuando el dashboard pasa a compacto.'));
  const compactChecks = {};
  const compactWrap = el('div', 'cfg-dash__checks');
  let compactCfg = { header: true, clock: true, ads: true, actions: true, banner: true, wall: false };
  for (const [key, label] of COMPACT_LABELS) {
    const row = el('label', 'cfg-dash__check');
    const box = el('input');
    box.type = 'checkbox';
    row.append(box, el('span', '', label));
    compactChecks[key] = box;
    compactWrap.appendChild(row);
  }
  compactCard.appendChild(compactWrap);
  left.appendChild(compactCard);

  /* ── Botones de acciones ────────────────────────────────────────────────── */
  const actionsCard = el('section', 'cfg-dash__card');
  actionsCard.appendChild(el('h3', 'cfg-dash__card-title', 'Botones de acciones'));
  const actionChecks = {};
  const actionWrap = el('div', 'cfg-dash__checks');
  for (const [key, label] of ACTIONS) {
    const row = el('label', 'cfg-dash__check');
    const box = el('input');
    box.type = 'checkbox';
    row.append(box, el('span', '', label));
    actionChecks[key] = box;
    actionWrap.appendChild(row);
  }
  actionsCard.appendChild(actionWrap);
  left.appendChild(actionsCard);

  /* ── Organización de los cuadros ────────────────────────────────────────── */
  const layoutCard = el('section', 'cfg-dash__card');
  layoutCard.appendChild(el('h3', 'cfg-dash__card-title', 'Organización de los cuadros'));
  layoutCard.appendChild(el('p', 'cfg-dash__empty', 'Usá las flechas para ordenar y elegí el ancho de cada cuadro.'));
  const layoutList = el('div', 'cfg-dash__layout');
  layoutCard.appendChild(layoutList);
  left.appendChild(layoutCard);

  const layout = {
    order: BLOCKS.map(([key]) => key),
    span: { ads: 12, clock: 8, notices: 4, orders: 4, perks: 4, actions: 12 },
  };

  const saveBtn = el('button', 'btn btn--primary', 'Guardar dashboard');
  saveBtn.type = 'button';
  left.appendChild(saveBtn);
  const status = el('p', 'cfg-dash__status', '');
  left.appendChild(status);

  /* ── Vista previa ───────────────────────────────────────────────────────── */
  const previewHead = el('div', 'cfg-preview__head');
  previewHead.appendChild(el('span', 'cfg-preview__title', 'Vista previa'));
  const previewNote = el('span', 'cfg-preview__note', 'Se actualiza al cambiar el orden o el ancho');
  previewHead.appendChild(previewNote);
  const previewModes = el('div', 'cfg-dash__row');
  const btnFull = el('button', 'btn btn--sm btn--primary', 'Completo');
  const btnCompact = el('button', 'btn btn--sm', 'Compacto');
  btnFull.type = 'button';
  btnCompact.type = 'button';
  previewModes.append(btnFull, btnCompact);
  previewHead.appendChild(previewModes);
  right.appendChild(previewHead);

  const frame = el('div', 'cfg-preview__frame');
  const canvas = el('div', 'cfg-preview__canvas');
  frame.appendChild(canvas);
  right.appendChild(frame);

  const mockTop = el('div', 'cfg-preview__top');
  mockTop.append(
    el('div', 'cfg-preview__avatar', 'D'),
    (() => {
      const info = el('div', 'cfg-preview__user');
      info.append(el('strong', '', 'cliente'), el('span', '', 'DESKTOP-KIOSKO · @usuario'));
      return info;
    })(),
    (() => {
      const wallet = el('div', 'cfg-preview__wallet');
      wallet.append(el('span', '', 'SALDO'), el('b', '', '$35.00'), el('span', '', 'PUNTOS'), el('b', '', '12'));
      return wallet;
    })(),
  );
  const topActions = el('div', 'cfg-preview__top-actions');
  for (const label of ['Compacto', 'Minimizar', 'Opciones ⋯']) {
    topActions.appendChild(el('span', 'cfg-preview__mini-btn', label));
  }
  mockTop.appendChild(topActions);
  canvas.appendChild(mockTop);

  const grid = el('div', 'cfg-preview__grid');
  canvas.appendChild(grid);

  const blocks = {};
  const blockDefs = {
    ads: () => {
      const box = el('div', 'cfg-preview__block cfg-preview__ads');
      const img = el('img');
      img.alt = 'Publicidad';
      box.appendChild(img);
      box.appendChild(el('span', 'cfg-preview__ads-empty', 'Publicidad'));
      blocks.adsImg = img;
      blocks.adsEmpty = box.lastChild;
      return box;
    },
    clock: () => {
      const box = el('div', 'cfg-preview__block cfg-preview__clock');
      const clockHead = el('div', 'cfg-preview__clock-head');
      clockHead.appendChild(el('span', 'cfg-preview__label', 'TIEMPO DE SESIÓN'));
      clockHead.appendChild(el('span', 'cfg-preview__badge', 'En uso'));
      box.appendChild(clockHead);
      box.appendChild(el('span', 'cfg-preview__clock-time', '00:12:34'));
      const metrics = el('div', 'cfg-preview__metrics');
      for (const [label, value] of [['Costo', '$2.10'], ['Restante', 'Ilimitada'], ['Tarifa', '$30/h']]) {
        const met = el('div', 'cfg-preview__metric');
        met.append(el('span', '', label), el('b', '', value));
        metrics.appendChild(met);
      }
      const chips = el('div', 'cfg-preview__chips');
      for (const text of ['Tolerancia: 0 min', 'Bloque: 30 min']) {
        chips.appendChild(el('span', 'cfg-preview__chip', text));
      }
      box.appendChild(metrics);
      box.appendChild(chips);
      const bar = el('div', 'cfg-preview__bar');
      bar.appendChild(el('span'));
      box.appendChild(bar);
      box.appendChild(el('span', 'cfg-preview__note2', 'El tiempo se calcula en este equipo.'));
      return box;
    },
    notices: () => miniCard('Avisos', 'Sin avisos del operador.'),
    orders: () => miniCard('Mis pedidos', 'Sin pedidos recientes.'),
    perks: () => miniCard('Beneficios', 'Sin promociones activas.'),
  };

  const footerButtons = {};
  const footer = el('div', 'cfg-preview__actions');
  for (const [key, label, icon] of [
    ['games', 'Menú de juegos', '🎮'],
    ['print', 'Imprimir', '🖨️'],
    ['cafeteria', 'Cafetería', '☕'],
    ['chat', 'Chat / Soporte', '💬'],
    ['logout', 'Cerrar sesión', '⏻'],
  ]) {
    const btn = el('span', key === 'logout' ? 'cfg-preview__action cfg-preview__action--danger' : 'cfg-preview__action');
    btn.append(el('i', '', icon), el('b', '', label));
    footerButtons[key] = btn;
    footer.appendChild(btn);
  }
  footer.dataset.block = 'actions';
  blocks.actions = footer;
  grid.appendChild(footer);

  function miniCard(title, text) {
    const box = el('div', 'cfg-preview__block cfg-preview__mini');
    box.appendChild(el('span', 'cfg-preview__label', title.toUpperCase()));
    box.appendChild(el('span', 'cfg-preview__empty', text));
    return box;
  }

  for (const [key] of BLOCKS) {
    if (key === 'actions') continue; // el pie de acciones ya está en la grilla
    const node = blockDefs[key]();
    node.dataset.block = key;
    blocks[key] = node;
    grid.appendChild(node);
  }

  const compactHost = el('div', 'cfg-preview__compact-host');
  compactHost.hidden = true;
  canvas.appendChild(compactHost);
  const normalChildren = [mockTop, grid];

  let previewCompact = false;

  function buildCompactPreview() {
    const card = el('div', 'cfg-preview__pcard');
    if (compactChecks.header.checked) {
      const top = el('div', 'cfg-preview__phead');
      top.append(
        el('div', 'cfg-preview__pavatar', 'D'),
      );
      const who = el('div', 'cfg-preview__pwho');
      who.append(
        el('strong', '', 'cliente'),
        el('span', 'cfg-preview__ptier', 'BRONCE'),
        el('span', 'cfg-preview__pstation', 'KIOSKO'),
      );
      top.append(who);
      card.append(top);
      const wallet = el('div', 'cfg-preview__pwallet');
      wallet.append(
        el('div', 'cfg-preview__pstat', 'SALDO · $35.00'),
        el('div', 'cfg-preview__pstat', 'PUNTOS · 12'),
      );
      card.append(wallet);
    }
    if (compactChecks.clock.checked) {
      const clock = el('div', 'cfg-preview__pblock');
      clock.append(
        el('span', 'cfg-preview__plabel', 'TIEMPO DE SESIÓN'),
        el('strong', 'cfg-preview__ptime', '00:12:34'),
        el('span', 'cfg-preview__pbadge', 'En uso'),
      );
      card.append(clock);
    }
    if (compactChecks.banner.checked) {
      const banner = el('div', 'cfg-preview__pbanner');
      const first = items[0];
      if (first) {
        const img = el('img');
        img.src = adSrc(first.url, ctx.api.token);
        img.alt = '';
        banner.append(img);
      } else {
        banner.append(el('span', 'cfg-preview__pempty', 'Imagen del panel'));
      }
      card.append(banner);
    }
    if (compactChecks.actions.checked) {
      const gridEl = el('div', 'cfg-preview__pactions');
      const icons = { games: '🎮', print: '🖨', cafeteria: '☕', chat: '💬', logout: '⏻' };
      for (const [key, label] of ACTIONS) {
        if (actionChecks[key] && actionChecks[key].checked === false) continue;
        const b = el('div', 'cfg-preview__paction');
        b.append(el('span', '', icons[key] || '▸'), el('small', '', label));
        gridEl.append(b);
      }
      card.append(gridEl);
    }
    if (compactChecks.wall.checked) {
      const wall = el('div', 'cfg-preview__pwall');
      wall.append(el('span', '', 'Pared de equipos'));
      card.append(wall);
    }
    return card;
  }

  function renderPreview() {
    canvas.classList.toggle('cfg-preview__canvas--compact', previewCompact);
    if (previewCompact) {
      for (const node of normalChildren) node.hidden = true;
      compactHost.hidden = false;
      compactHost.replaceChildren(buildCompactPreview());
      return;
    }
    compactHost.hidden = true;
    for (const node of normalChildren) node.hidden = false;
    for (const [key] of BLOCKS) {
      const node = blocks[key];
      if (!node) continue;
      // La publicidad siempre se dibuja en la vista previa: aun sin imágenes
      // muestra dónde iría y qué tamaño tendría.
      if (key !== 'actions') node.hidden = checks[key] ? checks[key].checked === false : false;
      const span = Number(layout.span[key]);
      if (Number.isFinite(span) && span > 0) {
        node.style.gridColumn = `span ${Math.min(12, Math.max(1, Math.round(span)))}`;
      }
      const index = layout.order.indexOf(key);
      node.style.order = String(index === -1 ? 99 : index + 1);
    }
    if (mockTop) {
      const headerOk = checks.header ? checks.header.checked !== false : true;
      mockTop.hidden = previewCompact ? (compactChecks.header.checked === false || !headerOk) : !headerOk;
    }
    if (previewCompact) {
      if (blocks.ads) blocks.ads.hidden = compactChecks.ads.checked === false;
      if (blocks.clock) blocks.clock.hidden = compactChecks.clock.checked === false;
      for (const key of ['notices', 'orders', 'perks']) {
        if (blocks[key]) blocks[key].hidden = true;
      }
    }
    const first = items[0];
    if (blocks.adsImg) {
      if (first) {
        blocks.adsImg.src = adSrc(first.url, ctx.api.token);
        blocks.adsImg.hidden = false;
        if (blocks.adsEmpty) blocks.adsEmpty.hidden = true;
      } else {
        blocks.adsImg.removeAttribute('src');
        blocks.adsImg.hidden = true;
        if (blocks.adsEmpty) {
          blocks.adsEmpty.hidden = false;
          blocks.adsEmpty.textContent = 'Publicidad · sin imágenes (se oculta en el kiosko)';
        }
      }
    }
    for (const [key] of ACTIONS) {
      const btn = footerButtons[key];
      if (btn) btn.hidden = actionChecks[key] ? actionChecks[key].checked === false : false;
    }
    previewNote.textContent = items.length > 1
      ? `Rota cada ${Math.max(3, Number(secondsInput.value) || 8)} s · ${items.length} imágenes`
      : 'Se actualiza al cambiar el orden o el ancho';
  }

  /* ── datos ──────────────────────────────────────────────────────────────── */
  let items = [];
  let seconds = 8;
  let sections = { ads: true, qr: true, clock: true, notices: true, orders: true, perks: true };
  let actions = { games: true, print: true, cafeteria: true, chat: true, logout: true };

  function renderAds() {
    adsList.replaceChildren();
    emptyNote.hidden = items.length > 0;
    items.forEach((item, index) => {
      const card = el('figure', 'cfg-dash__ad');
      const img = el('img');
      img.src = adSrc(item.url, ctx.api.token);
      img.alt = `Publicidad ${index + 1}`;
      img.loading = 'lazy';
      const remove = el('button', 'btn btn--sm btn--danger', 'Quitar');
      remove.type = 'button';
      remove.addEventListener('click', () => void removeAd(item.url));
      card.append(img, remove);
      adsList.appendChild(card);
    });
    renderPreview();
  }

  function renderLayout() {
    layoutList.replaceChildren();
    layout.order.forEach((key, index) => {
      const label = (BLOCKS.find(([id]) => id === key) || [key, key])[1];
      const row = el('div', 'cfg-dash__layout-row');
      row.appendChild(el('span', 'cfg-dash__layout-name', label));

      const up = el('button', 'btn btn--sm btn--ghost', '↑');
      up.type = 'button';
      up.disabled = index === 0;
      up.addEventListener('click', () => move(index, -1));
      const down = el('button', 'btn btn--sm btn--ghost', '↓');
      down.type = 'button';
      down.disabled = index === layout.order.length - 1;
      down.addEventListener('click', () => move(index, 1));

      const select = el('select', 'input');
      for (const [value, text] of SPANS) {
        const opt = el('option', null, text);
        opt.value = String(value);
        select.appendChild(opt);
      }
      select.value = String(layout.span[key] || 4);
      select.style.width = '170px';
      select.addEventListener('change', () => {
        layout.span[key] = Number(select.value) || 4;
        renderPreview();
      });

      row.append(up, down, select);
      layoutList.appendChild(row);
    });
  }

  function move(index, delta) {
    const next = index + delta;
    if (next < 0 || next >= layout.order.length) return;
    const [item] = layout.order.splice(index, 1);
    layout.order.splice(next, 0, item);
    renderLayout();
    renderPreview();
  }

  function fitCanvas() {
    if (!canvas || !frame) return;
    const width = Math.max(320, frame.clientWidth || 720);
    canvas.style.zoom = String(Math.min(1, width / 1080));
  }

  async function loadConfig() {
    try {
      const cfg = await ctx.api.get('/config/');
      items = parseJSON(cfg[ADS_KEY], []);
      if (!Array.isArray(items)) items = [];
      items = items.filter((x) => x && x.url);
      seconds = Number(cfg[SECONDS_KEY]) || 8;
      secondsInput.value = String(seconds);
      sections = { ...sections, ...parseJSON(cfg[SECTIONS_KEY], {}) };
      const savedLayout = parseJSON(cfg[LAYOUT_KEY], {});
      const order = Array.isArray(savedLayout.order)
        ? savedLayout.order.filter((k) => BLOCKS.some(([id]) => id === k))
        : [];
      for (const [key] of BLOCKS) if (!order.includes(key)) order.push(key);
      layout.order = order;
      layout.span = { ...layout.span, ...(savedLayout.span || {}) };
      for (const [key] of SECTION_LABELS) {
        if (checks[key]) checks[key].checked = sections[key] !== false;
      }
      compactCfg = { ...compactCfg, ...parseJSON(cfg[COMPACT_KEY], {}) };
      for (const [key] of COMPACT_LABELS) {
        if (compactChecks[key]) compactChecks[key].checked = compactCfg[key] !== false;
      }
      actions = { ...actions, ...parseJSON(cfg[ACTIONS_KEY], {}) };
      for (const [key] of ACTIONS) {
        if (actionChecks[key]) actionChecks[key].checked = actions[key] !== false;
      }
      renderLayout();
      renderAds();
    } catch (err) {
      status.textContent = `No se pudo leer la configuración: ${err.message}`;
    }
  }

  async function upload(file) {
    if (!file) return;
    const form = new FormData();
    form.append('file', file);
    adsStatus.textContent = 'Subiendo…';
    try {
      const resp = await fetch('/api/config/ads/upload', {
        method: 'POST',
        headers: { 'X-Host-Token': ctx.api.token },
        body: form,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.detail || `Error ${resp.status}`);
      items = Array.isArray(data.items) ? data.items : items;
      adsStatus.textContent = 'Imagen agregada.';
      renderAds();
    } catch (err) {
      adsStatus.textContent = `No se pudo subir: ${err.message}`;
    }
  }

  async function removeAd(url) {
    adsStatus.textContent = 'Quitando…';
    try {
      const resp = await fetch(`/api/config/ads/item?url=${encodeURIComponent(url)}`, {
        method: 'DELETE',
        headers: { 'X-Host-Token': ctx.api.token },
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.detail || `Error ${resp.status}`);
      items = Array.isArray(data.items) ? data.items : items.filter((x) => x.url !== url);
      adsStatus.textContent = 'Imagen eliminada.';
      renderAds();
    } catch (err) {
      adsStatus.textContent = `No se pudo quitar: ${err.message}`;
    }
  }

  async function save() {
    saveBtn.disabled = true;
    status.textContent = 'Guardando…';
    try {
      const payload = {
        [SECONDS_KEY]: String(Math.max(3, Math.min(120, Number(secondsInput.value) || 8))),
        [SECTIONS_KEY]: JSON.stringify({
          ads: checks.ads.checked,
          qr: checks.qr.checked,
          clock: checks.clock.checked,
          notices: checks.notices.checked,
          orders: checks.orders.checked,
          perks: checks.perks.checked,
        }),
        [LAYOUT_KEY]: JSON.stringify(layout),
        [COMPACT_KEY]: JSON.stringify(Object.fromEntries(
          COMPACT_LABELS.map(([key]) => [key, compactChecks[key].checked])
        )),
        [ACTIONS_KEY]: JSON.stringify({
          games: actionChecks.games.checked,
          print: actionChecks.print.checked,
          cafeteria: actionChecks.cafeteria.checked,
          chat: actionChecks.chat.checked,
          logout: actionChecks.logout.checked,
        }),
      };
      await ctx.api.post('/config/bulk', { items: payload });
      status.textContent = 'Guardado. El dashboard se actualiza al reabrir sesión.';
    } catch (err) {
      status.textContent = `No se pudo guardar: ${err.message}`;
    } finally {
      saveBtn.disabled = false;
    }
  }

  uploadBtn.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    input.value = '';
    void upload(file);
  });
  saveBtn.addEventListener('click', () => void save());
  btnFull.addEventListener('click', () => {
    previewCompact = false;
    btnFull.classList.add('btn--primary');
    btnCompact.classList.remove('btn--primary');
    renderPreview();
  });
  btnCompact.addEventListener('click', () => {
    previewCompact = true;
    btnCompact.classList.add('btn--primary');
    btnFull.classList.remove('btn--primary');
    renderPreview();
  });
  for (const [key] of COMPACT_LABELS) {
    if (compactChecks[key]) compactChecks[key].addEventListener('change', () => renderPreview());
  }
  secondsInput.addEventListener('change', () => renderPreview());
  for (const [key] of SECTION_LABELS) {
    if (checks[key]) checks[key].addEventListener('change', () => renderPreview());
  }

  void loadConfig();
  fitCanvas();
  let resizeObserver = null;
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => fitCanvas());
    resizeObserver.observe(frame);
  }

  return () => {
    if (resizeObserver) resizeObserver.disconnect();
    /* sin timers ni listeners globales */
  };
}
