// promociones.js — Promociones & Premios del admin web.
// Endpoints: GET/POST/PUT/DELETE /promotions/ y /rewards/.
// Reglas: textContent para datos, sin innerHTML dinámico, cleanup().

export const id = 'promociones';

const TIERS = [
  { value: '', label: 'Todos' },
  { value: 'bronze', label: 'Bronce' },
  { value: 'silver', label: 'Plata' },
  { value: 'gold', label: 'Oro' },
  { value: 'platinum', label: 'Platino' },
  { value: 'diamond', label: 'Diamante' },
  { value: 'vip', label: 'VIP' },
];

const TIER_LABEL = Object.fromEntries(TIERS.map((item) => [item.value, item.label]));

function toNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toStr(value) {
  return value === null || value === undefined ? '' : String(value);
}

function safeJson(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  try { return JSON.parse(value); } catch (_err) { return null; }
}

function normalizePromotion(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  return {
    id: toNum(item.id, 0),
    title: toStr(item.title || item.name || 'Sin título'),
    description: toStr(item.description),
    discountPercent: toNum(item.discount_percent ?? item.value, 0),
    bonusMinutes: toNum(item.bonus_minutes, 0),
    bonusBalance: toNum(item.bonus_balance, 0),
    minPurchase: toNum(item.min_purchase, 0),
    minTier: toStr(item.min_tier),
    isActive: item.is_active === undefined ? item.active !== false : Boolean(item.is_active),
    startsAt: toStr(item.starts_at),
    endsAt: toStr(item.ends_at),
  };
}

function normalizeReward(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  return {
    id: toNum(item.id, 0),
    name: toStr(item.name || item.title || 'Sin nombre'),
    description: toStr(item.description),
    pointsCost: toNum(item.points_cost, 0),
    stock: toNum(item.stock, -1),
    minTier: toStr(item.min_tier),
    isActive: item.is_active === undefined ? item.active !== false : Boolean(item.is_active),
    imagePath: toStr(item.image_path),
  };
}

export async function mount(root, ctx = {}) {
  window.__promoCtx = ctx;
  const q = (selector) => root.querySelector(selector);
  const qa = (selector) => Array.from(root.querySelectorAll(selector));
  const state = {
    alive: true,
    loading: false,
    tab: 'promotions',
    promotions: [],
    rewards: [],
    selected: { promotions: null, rewards: null },
    error: '',
    saving: false,
  };
  const openDialogs = new Set();

  const refs = {
    note: q('#promo-note'),
    toolbar: q('.promo-toolbar'),
    newBtn: q('#promo-new'),
    editBtn: q('#promo-edit'),
    deleteBtn: q('#promo-delete'),
    refreshBtn: q('#promo-refresh'),
    tabs: qa('[data-promo-tab]'),
    panels: qa('.promo-panel'),
    error: q('#promo-error'),
    errorText: q('#promo-error-text'),
    promoBody: q('#promo-body-promotions'),
    rewardBody: q('#promo-body-rewards'),
    promoEmpty: q('#promo-empty-promotions'),
    rewardEmpty: q('#promo-empty-rewards'),
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function cell(text, className) {
    return el('td', className, text);
  }

  function money(value) {
    try {
      if (ctx.fmt && typeof ctx.fmt.money === 'function') return ctx.fmt.money(value);
    } catch (_err) { /* fallback */ }
    return `$${toNum(value, 0).toFixed(2)}`;
  }

  function dateText(value) {
    if (!value) return '—';
    try {
      if (ctx.fmt && typeof ctx.fmt.datetime === 'function') return ctx.fmt.datetime(value);
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? value : date.toLocaleString('es-MX');
    } catch (_err) { return value; }
  }

  function tierText(value) {
    return value ? (TIER_LABEL[value] || value) : 'Todos';
  }

  function activeBadge(active) {
    const badge = el('span', `badge ${active ? 'badge--ok' : 'badge--warn'}`, active ? 'Activa' : 'Inactiva');
    return badge;
  }

  function showError(message) {
    state.error = toStr(message);
    if (refs.error && refs.errorText) {
      refs.errorText.textContent = state.error;
      refs.error.hidden = !state.error;
    }
  }

  function toast(message, kind = 'info') {
    try {
      if (ctx.ui && typeof ctx.ui.toast === 'function') ctx.ui.toast(message, kind);
    } catch (_err) { /* sin host */ }
  }

  function selectedItem() {
    const selectedId = state.selected[state.tab];
    const list = state.tab === 'promotions' ? state.promotions : state.rewards;
    return list.find((item) => item.id === selectedId) || null;
  }

  function syncToolbar() {
    const isPromotions = state.tab === 'promotions';
    if (refs.newBtn) refs.newBtn.textContent = isPromotions ? '＋ Nueva promoción' : '＋ Nuevo premio';
    const selected = selectedItem();
    if (refs.editBtn) refs.editBtn.disabled = !selected;
    if (refs.deleteBtn) refs.deleteBtn.disabled = !selected;
    if (refs.note) {
      const count = isPromotions ? state.promotions.length : state.rewards.length;
      refs.note.textContent = `${count} ${isPromotions ? 'promoción(es)' : 'premio(s)'}`;
    }
  }

  function rowForPromotion(item) {
    const tr = el('tr');
    tr.dataset.id = String(item.id);
    if (state.selected.promotions === item.id) tr.classList.add('is-selected');
    tr.append(
      cell(String(item.id)),
      cell(item.title, 'promo-strong'),
      cell(item.discountPercent.toFixed(2), 'promo-num'),
      cell(String(item.bonusMinutes), 'promo-num'),
      cell(money(item.bonusBalance), 'promo-num'),
      cell(money(item.minPurchase), 'promo-num'),
      cell(tierText(item.minTier)),
      cell(''),
      cell(''),
      cell(''),
    );
    tr.children[7].appendChild(activeBadge(item.isActive));
    const vigencia = el('span', 'promo-vigencia', `${dateText(item.startsAt)} → ${dateText(item.endsAt)}`);
    tr.children[8].appendChild(vigencia);
    const actions = el('div', 'promo-row-actions');
    const edit = el('button', 'btn btn--sm', 'Editar');
    edit.type = 'button';
    edit.addEventListener('click', (event) => { event.stopPropagation(); selectItem('promotions', item.id); openPromotionDialog(item); });
    const del = el('button', 'btn btn--sm btn--danger', 'Eliminar');
    del.type = 'button';
    del.addEventListener('click', (event) => { event.stopPropagation(); void deletePromotion(item); });
    actions.append(edit, del);
    tr.children[9].appendChild(actions);
    tr.addEventListener('click', () => { selectItem('promotions', item.id); });
    tr.addEventListener('dblclick', () => openPromotionDialog(item));
    return tr;
  }

  function rowForReward(item) {
    const tr = el('tr');
    tr.dataset.id = String(item.id);
    if (state.selected.rewards === item.id) tr.classList.add('is-selected');
    tr.append(
      cell(String(item.id)),
      cell(item.name, 'promo-strong'),
      cell(String(item.pointsCost), 'promo-num'),
      cell(item.stock < 0 ? '∞' : String(item.stock), 'promo-num'),
      cell(tierText(item.minTier)),
      cell(''),
      cell(''),
    );
    tr.children[5].appendChild(activeBadge(item.isActive));
    const actions = el('div', 'promo-row-actions');
    const edit = el('button', 'btn btn--sm', 'Editar');
    edit.type = 'button';
    edit.addEventListener('click', (event) => { event.stopPropagation(); selectItem('rewards', item.id); openRewardDialog(item); });
    const del = el('button', 'btn btn--sm btn--danger', 'Eliminar');
    del.type = 'button';
    del.addEventListener('click', (event) => { event.stopPropagation(); void deleteReward(item); });
    actions.append(edit, del);
    tr.children[6].appendChild(actions);
    tr.addEventListener('click', () => selectItem('rewards', item.id));
    tr.addEventListener('dblclick', () => openRewardDialog(item));
    return tr;
  }

  function render() {
    if (refs.promoBody) {
      refs.promoBody.textContent = '';
      for (const item of state.promotions) refs.promoBody.appendChild(rowForPromotion(item));
    }
    if (refs.rewardBody) {
      refs.rewardBody.textContent = '';
      for (const item of state.rewards) refs.rewardBody.appendChild(rowForReward(item));
    }
    if (refs.promoEmpty) refs.promoEmpty.hidden = state.promotions.length > 0;
    if (refs.rewardEmpty) refs.rewardEmpty.hidden = state.rewards.length > 0;
    for (const tab of refs.tabs) {
      const active = tab.dataset.promo === undefined ? tab.dataset.promoTab === state.tab : tab.dataset.promo === state.tab;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
      tab.tabIndex = active ? 0 : -1;
    }
    for (const panel of refs.panels) panel.hidden = panel.id !== `promo-panel-${state.tab}`;
    syncToolbar();
  }

  function selectItem(tab, id) {
    state.selected[tab] = id;
    render();
  }

  async function fetchFirst(paths) {
    let lastError = null;
    for (const path of paths) {
      try { return await ctx.api.get(path); } catch (err) { lastError = err; }
    }
    throw lastError || new Error('No disponible');
  }

  async function load() {
    if (state.loading) return;
    state.loading = true;
    if (refs.note) refs.note.textContent = 'Cargando…';
    showError('');
    try {
      const [promotions, rewards] = await Promise.all([
        fetchFirst(['/promotions/', '/promotions']),
        fetchFirst(['/rewards/', '/rewards']),
      ]);
      if (!state.alive) return;
      state.promotions = (Array.isArray(promotions) ? promotions : []).map(normalizePromotion);
      state.rewards = (Array.isArray(rewards) ? rewards : []).map(normalizeReward);
      state.selected.promotions = null;
      state.selected.rewards = null;
      render();
    } catch (err) {
      if (!state.alive) return;
      showError(`No se pudieron cargar promociones/premios: ${err && err.message ? err.message : 'no disponible'}. Las demás pantallas siguen funcionando.`);
      state.promotions = [];
      state.rewards = [];
      render();
    } finally {
      state.loading = false;
    }
  }

  function field(labelText, input, full = false) {
    const wrap = el('div', `field${full ? ' field--full' : ''}`);
    const label = el('label', '', labelText);
    wrap.append(label, input);
    return wrap;
  }

  function textInput(value, type = 'text', attrs = {}) {
    const input = el('input', 'input');
    input.type = type;
    input.value = toStr(value);
    for (const [key, val] of Object.entries(attrs)) input.setAttribute(key, String(val));
    return input;
  }

  function textareaInput(value) {
    const area = el('textarea', 'input');
    area.rows = 3;
    area.value = toStr(value);
    return area;
  }

  function tierSelect(value) {
    const select = el('select', 'input');
    for (const tier of TIERS) {
      const option = el('option', '', tier.label);
      option.value = tier.value;
      select.appendChild(option);
    }
    select.value = value || '';
    return select;
  }

  function datetimeInput(value) {
    let initial = '';
    if (value) {
      const date = new Date(value);
      if (!Number.isNaN(date.getTime())) {
        const pad = (n) => String(n).padStart(2, '0');
        initial = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
      } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) {
        initial = value.slice(0, 16);
      }
    }
    return textInput(initial, 'datetime-local');
  }

  function openPromotionDialog(item) {
    const editing = Boolean(item);
    const data = item || { title: '', description: '', discountPercent: 0, bonusMinutes: 0, bonusBalance: 0, minPurchase: 0, minTier: '', isActive: true, startsAt: '', endsAt: '' };
    const form = el('div', 'promo-form');
    const error = el('p', 'promo-form-error', '');
    const title = textInput(data.title, 'text', { maxlength: 100, required: 'required' });
    const description = textareaInput(data.description);
    const discount = textInput(data.discountPercent, 'number', { min: 0, max: 100, step: 0.01 });
    const bonusMinutes = textInput(data.bonusMinutes, 'number', { min: 0, step: 1 });
    const bonusBalance = textInput(data.bonusBalance, 'number', { min: 0, step: 0.01 });
    const minPurchase = textInput(data.minPurchase, 'number', { min: 0, step: 0.01 });
    const minTier = tierSelect(data.minTier);
    const active = el('input');
    active.type = 'checkbox';
    active.checked = data.isActive !== false;
    const activeRow = el('label', 'promo-check');
    activeRow.append(active, el('span', '', 'Promoción activa'));
    const starts = datetimeInput(data.startsAt);
    const ends = datetimeInput(data.endsAt);
    const grid = el('div', 'promo-grid');
    grid.append(
      field('Título *', title, true),
      field('Descripción', description, true),
      field('Descuento %', discount),
      field('Minutos bonus', bonusMinutes),
      field('Saldo bonus', bonusBalance),
      field('Compra mínima', minPurchase),
      field('Tier mínimo', minTier),
      field('Vigencia desde', starts),
      field('Vigencia hasta', ends),
      field('Estado', activeRow),
    );
    form.append(grid, error);

    const dialog = ctx.ui.modal({
      title: editing ? 'Editar promoción' : 'Nueva promoción',
      subtitle: 'Los datos se guardan en el servidor al confirmar.',
      width: 'min(720px, calc(100vw - 32px))',
      build: (body) => { body.appendChild(form); },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close() },
        {
          label: editing ? 'Guardar cambios' : 'Crear promoción',
          kind: 'primary',
          onClick: async (close) => {
            error.textContent = '';
            const titleValue = title.value.trim();
            if (!titleValue) { error.textContent = 'El título es obligatorio.'; title.focus(); return; }
            const payload = {
              title: titleValue,
              description: description.value.trim() || null,
              discount_percent: toNum(discount.value, 0),
              bonus_minutes: Math.round(toNum(bonusMinutes.value, 0)),
              bonus_balance: toNum(bonusBalance.value, 0),
              min_purchase: toNum(minPurchase.value, 0),
              min_tier: minTier.value || null,
              is_active: active.checked,
              starts_at: starts.value || null,
              ends_at: ends.value || null,
            };
            try {
              if (editing) await ctx.api.put(`/promotions/${data.id}`, payload);
              else await ctx.api.post('/promotions/', payload);
              toast(editing ? 'Promoción actualizada.' : 'Promoción creada.', 'ok');
              openDialogs.delete(dialog);
              close();
              await load();
            } catch (err) {
              error.textContent = err && err.message ? err.message : 'No se pudo guardar la promoción.';
            }
          },
        },
      ],
    });
    openDialogs.add(dialog);
  }

  function openRewardDialog(item) {
    const editing = Boolean(item);
    const data = item || { name: '', description: '', pointsCost: 0, stock: -1, minTier: '', isActive: true, imagePath: '' };
    const form = el('div', 'promo-form');
    const error = el('p', 'promo-form-error', '');
    const name = textInput(data.name, 'text', { maxlength: 100, required: 'required' });
    const description = textareaInput(data.description);
    const points = textInput(data.pointsCost, 'number', { min: 0, step: 1 });
    const stock = textInput(data.stock, 'number', { min: -1, step: 1 });
    const minTier = tierSelect(data.minTier);
    const image = textInput(data.imagePath, 'text', { maxlength: 500, placeholder: 'URL o ruta de imagen (opcional)' });
    const preview = el('img', 'promo-img-preview');
    preview.hidden = !data.imagePath;
    preview.alt = '';
    if (data.imagePath) preview.src = data.imagePath;
    image.addEventListener('input', () => {
      const value = image.value.trim();
      preview.hidden = !value;
      if (value) preview.src = value;
      else preview.removeAttribute('src');
    });
    const active = el('input');
    active.type = 'checkbox';
    active.checked = data.isActive !== false;
    const activeRow = el('label', 'promo-check');
    activeRow.append(active, el('span', '', 'Premio activo'));
    const grid = el('div', 'promo-grid');
    grid.append(
      field('Nombre *', name, true),
      field('Descripción', description, true),
      field('Puntos', points),
      field('Stock (-1 = ilimitado)', stock),
      field('Tier mínimo', minTier),
      field('Imagen (opcional)', image, true),
      field('Estado', activeRow),
    );
    form.append(grid, preview, error);

    const dialog = ctx.ui.modal({
      title: editing ? 'Editar premio' : 'Nuevo premio',
      subtitle: 'El premio se guarda en el catálogo de canjes.',
      width: 'min(720px, calc(100vw - 32px))',
      build: (body) => { body.appendChild(form); },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: (close) => close() },
        {
          label: editing ? 'Guardar cambios' : 'Crear premio',
          kind: 'primary',
          onClick: async (close) => {
            error.textContent = '';
            const nameValue = name.value.trim();
            if (!nameValue) { error.textContent = 'El nombre es obligatorio.'; name.focus(); return; }
            const pointsValue = Math.round(toNum(points.value, 0));
            if (pointsValue < 0) { error.textContent = 'Los puntos no pueden ser negativos.'; points.focus(); return; }
            const payload = {
              name: nameValue,
              description: description.value.trim() || null,
              points_cost: pointsValue,
              stock: Math.round(toNum(stock.value, -1)),
              min_tier: minTier.value || null,
              is_active: active.checked,
              image_path: image.value.trim() || null,
            };
            try {
              if (editing) await ctx.api.put(`/rewards/${data.id}`, payload);
              else await ctx.api.post('/rewards/', payload);
              toast(editing ? 'Premio actualizado.' : 'Premio creado.', 'ok');
              openDialogs.delete(dialog);
              close();
              await load();
            } catch (err) {
              error.textContent = err && err.message ? err.message : 'No se pudo guardar el premio.';
            }
          },
        },
      ],
    });
    openDialogs.add(dialog);
  }

  async function deletePromotion(item) {
    const ok = await confirmDialog({
      title: `Eliminar promoción “${item.title}”`,
      text: 'Esta acción no se puede deshacer.',
      ok: 'Eliminar',
    });
    if (!ok) return;
    try {
      await ctx.api.del(`/promotions/${item.id}`);
      toast('Promoción eliminada.', 'ok');
      await load();
    } catch (err) {
      showError(`No se pudo eliminar la promoción: ${err && err.message ? err.message : 'error'}.`);
    }
  }

  async function deleteReward(item) {
    const ok = await confirmDialog({
      title: `Eliminar premio “${item.name}”`,
      text: 'Esta acción no se puede deshacer.',
      ok: 'Eliminar',
    });
    if (!ok) return;
    try {
      await ctx.api.del(`/rewards/${item.id}`);
      toast('Premio eliminado.', 'ok');
      await load();
    } catch (err) {
      showError(`No se pudo eliminar el premio: ${err && err.message ? err.message : 'error'}.`);
    }
  }

  function confirmDialog(options) {
    if (ctx.ui && typeof ctx.ui.confirm === 'function') return ctx.ui.confirm(options);
    return Promise.resolve(false);
  }

  function selectTab(tab) {
    if (tab !== 'promotions' && tab !== 'rewards') return;
    state.tab = tab;
    state.selected[tab] = state.selected[tab] || null;
    render();
  }

  const onNew = () => {
    if (state.tab === 'promotions') openPromotionDialog(null);
    else openRewardDialog(null);
  };
  const onEdit = () => {
    const item = selectedItem();
    if (!item) return;
    if (state.tab === 'promotions') openPromotionDialog(item);
    else openRewardDialog(item);
  };
  const onDelete = () => {
    const item = selectedItem();
    if (!item) return;
    if (state.tab === 'promotions') void deletePromotion(item);
    else void deleteReward(item);
  };
  const onRefresh = () => { void load(); };

  const onTabClick = (event) => {
    const button = event.target.closest('[data-promo-tab]');
    if (!button) return;
    selectTab(button.dataset.promoTab);
  };

  refs.newBtn?.addEventListener('click', onNew);
  refs.editBtn?.addEventListener('click', onEdit);
  refs.deleteBtn?.addEventListener('click', onDelete);
  refs.refreshBtn?.addEventListener('click', onRefresh);
  for (const tab of refs.tabs) tab.addEventListener('click', onTabClick);

  render();
  await load();
  void initRedemptions();

  return function cleanup() {
    state.alive = false;
    for (const dialog of Array.from(openDialogs)) {
      try { dialog.close(); } catch (_err) { /* ya cerrado */ }
    }
    openDialogs.clear();
    refs.newBtn?.removeEventListener('click', onNew);
    refs.editBtn?.removeEventListener('click', onEdit);
    refs.deleteBtn?.removeEventListener('click', onDelete);
    refs.refreshBtn?.removeEventListener('click', onRefresh);
    for (const tab of refs.tabs) tab.removeEventListener('click', onTabClick);
  };
}

/* ─────────────────── canjes de premios (entrega en local) ──────────────── */

async function initRedemptions() {
  const screen = document.querySelector('#screen-promociones');
  const ctx = window.__promoCtx;
  if (!screen || !ctx || screen.querySelector('#promo-redemptions')) return;

  const card = document.createElement('section');
  card.className = 'card promo-redemptions';
  card.id = 'promo-redemptions';

  const head = document.createElement('div');
  head.className = 'promo-toolbar';
  const title = document.createElement('h2');
  title.textContent = 'Canjes pendientes';
  const refresh = document.createElement('button');
  refresh.className = 'btn btn--sm btn--ghost';
  refresh.type = 'button';
  refresh.textContent = '↻ Actualizar';
  head.append(title, refresh);
  card.appendChild(head);

  const status = document.createElement('p');
  status.className = 'promo-note';
  card.appendChild(status);

  const form = document.createElement('div');
  form.className = 'promo-redemptions__form';

  const clientField = document.createElement('label');
  clientField.className = 'field';
  const clientLabel = document.createElement('span');
  clientLabel.textContent = 'Cliente';
  const clientSel = document.createElement('select');
  clientSel.className = 'input';
  clientField.append(clientLabel, clientSel);

  const rewardField = document.createElement('label');
  rewardField.className = 'field';
  const rewardLabel = document.createElement('span');
  rewardLabel.textContent = 'Premio';
  const rewardSel = document.createElement('select');
  rewardSel.className = 'input';
  rewardField.append(rewardLabel, rewardSel);

  const redeemBtn = document.createElement('button');
  redeemBtn.className = 'btn btn--primary btn--sm';
  redeemBtn.type = 'button';
  redeemBtn.textContent = 'Canjear para el cliente';
  form.append(clientField, rewardField, redeemBtn);
  card.appendChild(form);

  const list = document.createElement('div');
  list.className = 'promo-redemptions__list';
  card.appendChild(list);
  screen.appendChild(card);

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  async function loadClientsAndRewards() {
    try {
      const [clients, rewards] = await Promise.all([
        ctx.api.get('/clients/'),
        ctx.api.get('/rewards/active'),
      ]);
      clientSel.replaceChildren();
      if (!(clients || []).length) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'Sin clientes';
        clientSel.appendChild(opt);
      }
      for (const c of clients || []) {
        const opt = document.createElement('option');
        opt.value = String(c.id);
        opt.textContent = `${c.full_name || c.username} · ${c.points || 0} pts`;
        clientSel.appendChild(opt);
      }
      rewardSel.replaceChildren();
      if (!(rewards || []).length) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'Sin premios activos (creá uno en la pestaña Premios)';
        rewardSel.appendChild(opt);
      }
      for (const r of rewards || []) {
        const opt = document.createElement('option');
        opt.value = String(r.id);
        opt.textContent = `${r.name} · ${r.points_cost} pts`;
        rewardSel.appendChild(opt);
      }
    } catch { /* sin listas */ }
  }

  async function loadRedemptions() {
    list.replaceChildren();
    let rows = [];
    try {
      rows = await ctx.api.get('/rewards/redemptions', { status: 'pending' });
    } catch (err) {
      status.textContent = `No se pudieron leer los canjes: ${err.message}`;
      return;
    }
    status.textContent = rows.length ? `${rows.length} canje(s) por entregar.` : 'Sin canjes pendientes.';
    for (const row of rows) {
      const item = el('div', 'promo-redemption');
      item.append(
        el('strong', null, row.code || '—'),
        el('span', null, `${row.reward_name} · ${row.client_name} · ${row.points_spent} pts`),
      );
      const actions = el('div', 'promo-redemption__actions');
      const deliver = el('button', 'btn btn--sm btn--primary', 'Entregar');
      deliver.type = 'button';
      deliver.addEventListener('click', async () => {
        deliver.disabled = true;
        try {
          await ctx.api.post(`/rewards/redemptions/${row.id}/deliver`, {});
          await loadRedemptions();
        } finally {
          deliver.disabled = false;
        }
      });
      const cancel = el('button', 'btn btn--sm btn--ghost', 'Cancelar');
      cancel.type = 'button';
      cancel.addEventListener('click', async () => {
        cancel.disabled = true;
        try {
          await ctx.api.post(`/rewards/redemptions/${row.id}/cancel`, {});
          await loadRedemptions();
        } finally {
          cancel.disabled = false;
        }
      });
      actions.append(deliver, cancel);
      item.appendChild(actions);
      list.appendChild(item);
    }
  }

  redeemBtn.addEventListener('click', async () => {
    const clientId = Number(clientSel.value);
    const rewardId = Number(rewardSel.value);
    if (!clientId || !rewardId) {
      status.textContent = 'Elegí cliente y premio.';
      return;
    }
    redeemBtn.disabled = true;
    try {
      const res = await ctx.api.post(`/rewards/${rewardId}/redeem`, { client_id: clientId });
      status.textContent = `Canjeado: código ${res.redemption.code}`;
      await loadRedemptions();
      await loadClientsAndRewards();
    } catch (err) {
      status.textContent = `No se pudo canjear: ${err.message}`;
    } finally {
      redeemBtn.disabled = false;
    }
  });

  refresh.addEventListener('click', () => { void loadRedemptions(); void loadClientsAndRewards(); });
  await Promise.all([loadRedemptions(), loadClientsAndRewards()]);
}
