// estaciones_hardware.js — dos vistas extra del tablero de Estaciones:
//   • Hardware: lista tipo tabla con CPU/RAM/GPU y detalle de componentes.
//   • Vista: tarjetas con la vista previa de cada PC.
// Se registran como pestañas dentro del selector de vistas (Tarjetas/Lista/…).

import { api } from './api.js';

const STATUS_LABEL = {
  available: 'Libre', in_use: 'En uso', paused: 'En pausa',
  maintenance: 'Mantenimiento', locked: 'Bloqueada', offline: 'Apagada',
};

function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'style') node.setAttribute('style', value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value !== null && value !== undefined) node.setAttribute(key, value);
  }
  for (const child of children) if (child) node.appendChild(child);
  return node;
}

function pct(value) {
  return Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
}

function usageBar(value, tone, temp, alert) {
  const value_ = pct(value);
  const tempValue = temp ? Math.round(Number(temp)) : null;
  const hot = tempValue !== null && alert && tempValue >= alert;
  return h('div', { class: 'est-hwbar' }, [
    h('span', {
      class: `est-hwbar__temp${hot ? ' est-hwbar__temp--hot' : ''}`,
      text: tempValue !== null ? `${tempValue}°` : '',
    }),
    h('span', { class: 'est-hwbar__value', text: `${value_}%` }),
    h('div', { class: 'est-hwbar__track' }, [
      h('div', { class: 'est-hwbar__fill', style: `width:${value_}%;background:${tone}` }),
    ]),
  ]);
}

function componentRow(icon, label, value) {
  return h('div', { class: 'est-hw-comp' }, [
    h('span', { class: 'est-hw-comp__icon', text: icon }),
    h('span', { class: 'est-hw-comp__label', text: label }),
    h('span', { class: 'est-hw-comp__value', text: value || '—' }),
  ]);
}

function usageRow(label, value, tone, detail) {
  return h('div', { class: 'est-hw-usage__row' }, [
    h('span', { class: 'est-hw-usage__name', text: label }),
    h('span', { class: 'est-hw-usage__pct', text: `${pct(value)}%` }),
    h('div', { class: 'est-hw-usage__bar' }, [
      h('div', { class: 'est-hw-usage__fill', style: `width:${pct(value)}%;background:${tone}` }),
    ]),
    h('span', { class: 'est-hw-usage__detail', text: detail || '—' }),
  ]);
}

function buildDetail(data) {
  const details = data.details || {};
  const disks = Array.isArray(details.disks) ? details.disks : [];
  const ramTotal = Number(details.ram_total_mb) || 0;
  const ramUsed = Number(details.ram_used_mb) || 0;

  const comps = h('div', { class: 'est-hw-card' }, [
    h('div', { class: 'est-hw-card__head' }, [
      h('span', { class: 'est-hw-card__icon', text: '🖥️' }),
      h('h4', { class: 'est-hw-card__title', text: 'Hardware Info' }),
    ]),
    h('div', { class: 'est-hw-comps' }, [
      componentRow('🖥️', 'Monitor', details.monitor),
      componentRow('⌨️', 'Teclado', details.keyboard),
      componentRow('🖱️', 'Mouse', details.mouse),
      componentRow('🧠', 'Procesador', details.cpu_name),
      componentRow('🧩', 'Tarjeta madre', details.motherboard),
      componentRow('🌡️', 'Temperatura',
        [data.cpu_temp ? `CPU ${Math.round(data.cpu_temp)} °C` : '',
         data.gpu_temp ? `GPU ${Math.round(data.gpu_temp)} °C` : ''].filter(Boolean).join(' · ')),
      componentRow('📊', 'RAM', ramTotal ? `${(ramTotal / 1024).toFixed(1)} GB` : ''),
      componentRow('🎮', 'Tarjeta gráfica', details.gpu_name),
      componentRow('💾', 'Almacenamiento', disks.length ? `${disks.length} unidad(es)` : ''),
    ]),
  ]);

  const usage = h('div', { class: 'est-hw-card' }, [
    h('div', { class: 'est-hw-card__head' }, [
      h('span', { class: 'est-hw-card__icon', text: '💓' }),
      h('h4', { class: 'est-hw-card__title', text: 'Uso en tiempo real' }),
    ]),
    h('div', { class: 'est-hw-usage__head' }, [
      h('span', { text: 'COMPONENTE' }),
      h('span', { text: 'USO' }),
      h('span', { text: '' }),
      h('span', { text: 'DETALLE' }),
    ]),
    h('div', { class: 'est-hw-usage' }, [
      usageRow('Procesador (CPU)', data.cpu_percent, '#7ee0a6',
        [details.cpu_name, data.cpu_temp ? `${Math.round(data.cpu_temp)} °C` : ''].filter(Boolean).join(' · ')),
      usageRow('Memoria RAM', data.ram_percent, '#38bdf8', ramTotal
        ? `${(ramUsed / 1024).toFixed(1)} GB / ${(ramTotal / 1024).toFixed(1)} GB` : ''),
      usageRow('Tarjeta gráfica (GPU)', data.gpu_percent, '#c084fc',
        [details.gpu_name, data.gpu_temp ? `${Math.round(data.gpu_temp)} °C` : ''].filter(Boolean).join(' · ')),
      ...disks.map((disk, index) => usageRow(
        `Disco ${disk.mount || disk.device || `#${index + 1}`}`,
        disk.percent ?? disk.used_percent ?? 0,
        index === 0 ? '#fbbf24' : '#7ee0a6',
        disk.total_gb ? `${Number(disk.used_gb || 0).toFixed(0)} GB / ${Number(disk.total_gb).toFixed(0)} GB` : '',
      )),
    ]),
  ]);

  return h('div', { class: 'est-hw-detail-grid' }, [comps, usage]);
}

export function mountHardwareViews(root, ctx, getStations) {
  const switcher = root.querySelector('#est-view');
  const board = root.querySelector('.est-board');
  if (!switcher || switcher.querySelector('[data-view="hardware"]')) return null;

  let panel = root.querySelector('#est-hw-panel');
  if (!panel) {
    panel = h('section', { class: 'est-hw-panel', id: 'est-hw-panel', hidden: 'true' });
    if (board && board.parentNode) board.parentNode.insertBefore(panel, board);
    else root.appendChild(panel);
  }

  void loadAlertConfig();

  const btnHardware = h('button', {
    type: 'button', class: 'est-viewsw__btn', 'data-view': 'hardware',
    'aria-pressed': 'false', title: 'Hardware de cada PC (CPU, RAM, GPU y componentes)',
    text: 'Hardware',
  });
  const btnVista = h('button', {
    type: 'button', class: 'est-viewsw__btn', 'data-view': 'vista',
    'aria-pressed': 'false', title: 'Vista previa de la pantalla de cada PC',
    text: 'Vista',
  });
  switcher.appendChild(btnHardware);
  switcher.appendChild(btnVista);

  const state = { mode: '', expanded: new Set(), timer: 0, vistaTimer: 0, alertC: 85 };
  let vistaCards = [];
  const cache = new Map();

  async function loadAlertConfig() {
    try {
      const cfg = await ctx.api.get('/config/', undefined, { timeoutMs: 6000 });
      const raw = Number(cfg && (cfg.temp_alert_c ?? cfg.temperature_alert_c));
      state.alertC = Number.isFinite(raw) && raw > 0 ? raw : 85;
    } catch {
      state.alertC = 85;
    }
  }

  async function saveAlertConfig(value) {
    const temp = Number(value);
    if (!Number.isFinite(temp) || temp < 30 || temp > 110) return;
    state.alertC = temp;
    try {
      await ctx.api.post('/config/bulk', { items: { temp_alert_c: temp } });
      ctx.ui.toast(`Alarma de temperatura en ${temp} °C`, 'ok');
    } catch {
      ctx.ui.toast('No se pudo guardar la alarma', 'err');
    }
    renderHardware();
  }

  function stopPolling() {
    if (state.timer) clearInterval(state.timer);
    state.timer = 0;
    if (state.vistaTimer) clearInterval(state.vistaTimer);
    state.vistaTimer = 0;
  }


  function startPolling() {
    stopPolling();
    if (state.mode !== 'hardware') return;
    state.timer = setInterval(() => {
      const ids = state.mode === 'hardware'
        ? Array.from(panel.querySelectorAll('[data-hw-row]')).map((el) => el.getAttribute('data-hw-row'))
        : Array.from(state.expanded);
      for (const id of ids) void loadOne(id);
    }, 5000);
  }

  async function loadOne(id) {
    try {
      const data = await ctx.api.get(`/stations/${id}/hardware`, undefined, { timeoutMs: 6000 });
      cache.set(String(id), data || null);
      const detail = panel.querySelector(`[data-hw-detail="${id}"]`);
      if (detail && state.expanded.has(String(id))) {
        detail.innerHTML = '';
        detail.appendChild(buildDetail(data || {}));
      }
      const row = panel.querySelector(`[data-hw-row="${id}"]`);
      if (row && data) {
        const bars = row.querySelectorAll('.est-hwbar');
        const values = [data.cpu_percent, data.ram_percent, data.gpu_percent];
        const temps = [data.cpu_temp, null, data.gpu_temp];
        bars.forEach((bar, index) => {
          const value = pct(values[index]);
          const fill = bar.querySelector('.est-hwbar__fill');
          const label = bar.querySelector('.est-hwbar__value');
          const tempSpan = bar.querySelector('.est-hwbar__temp');
          const temp = temps[index] ? Math.round(Number(temps[index])) : null;
          if (fill) fill.style.width = `${value}%`;
          if (label) label.textContent = `${value}%`;
          if (tempSpan) {
            tempSpan.textContent = temp ? `${temp}°` : '';
            tempSpan.classList.toggle('est-hwbar__temp--hot', !!temp && temp >= state.alertC);
          }
        });
      }
    } catch (err) {
      const slot = panel.querySelector(`[data-hw-detail="${id}"]`);
      if (slot && state.expanded.has(String(id))) {
        slot.innerHTML = '';
        slot.appendChild(h('p', {
          class: 'est-hw-detail__loading',
          text: `No se pudo leer el hardware: ${err && err.message ? err.message : 'sin conexión con el servidor'}`,
        }));
      }
    }
  }

  function setMode(mode) {
    state.mode = mode;
    const active = mode !== '';
    panel.hidden = !active;
    if (board) board.style.display = active ? 'none' : '';
    for (const btn of switcher.querySelectorAll('.est-viewsw__btn')) {
      const isMine = btn.getAttribute('data-view') === mode;
      if (btn.getAttribute('data-view') === 'hardware' || btn.getAttribute('data-view') === 'vista') {
        btn.classList.toggle('est-viewsw__btn--active', isMine);
        btn.setAttribute('aria-pressed', String(isMine));
      } else if (active) {
        btn.classList.remove('est-viewsw__btn--active');
        btn.setAttribute('aria-pressed', 'false');
      }
    }
    if (!active) { stopPolling(); return; }
    if (mode === 'hardware') {
      renderHardware();
      window.setTimeout(() => {
        const ids = Array.from(panel.querySelectorAll('[data-hw-row]')).map((el) => el.getAttribute('data-hw-row'));
        for (const id of ids) void loadOne(id);
      }, 60);
    }
    else renderVista();
    startPolling();
  }

  function renderHardware() {
    const stations = (getStations() || []).slice()
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'es'));
    panel.innerHTML = '';

    const table = h('table', { class: 'adm-table est-table' });
    const thead = h('thead', {}, [
      h('tr', {}, [
        h('th', { style: 'width:34px', text: '' }),
        h('th', { text: 'PC' }),
        h('th', { text: 'Estado' }),
        h('th', { text: 'CPU' }),
        h('th', { text: 'RAM' }),
        h('th', { text: 'GPU' }),
      ]),
    ]);
    const tbody = h('tbody', {});

    for (const station of stations) {
      const key = String(station.id);
      const row = h('tr', { 'data-hw-row': key });
      row.dataset.i18nSkip = '1';
      const detailRow = h('tr', { class: 'est-hw-expand' });
      const detailCell = h('td', { colspan: '7' });
      const slot = h('div', { class: 'est-hw-detail', 'data-hw-detail': key }, [
        h('p', { class: 'est-hw-detail__loading', text: 'Leyendo hardware…' }),
      ]);
      detailCell.appendChild(slot);
      detailRow.appendChild(detailCell);
      detailRow.hidden = true;

      const toggleExpand = () => {
        {
          const open = !state.expanded.has(key);
          if (open) {
            state.expanded.add(key);
            detailRow.hidden = false;
            row.classList.add('is-open');
            const cached = cache.get(key);
            slot.innerHTML = '';
            if (cached) slot.appendChild(buildDetail(cached));
            else slot.appendChild(h('p', { class: 'est-hw-detail__loading', text: 'Leyendo hardware…' }));
            void loadOne(key);
          } else {
            state.expanded.delete(key);
            detailRow.hidden = true;
            row.classList.remove('is-open');
          }
        }
      };

      const toggle = h('button', {
        type: 'button', class: 'est-hw-row__toggle', 'aria-label': `Expandir ${station.name}`,
        onclick: () => toggleExpand(),
      }, [h('span', { class: 'est-hw-row__chevron', text: '›' })]);

      row.appendChild(h('td', {}, [toggle]));
      row.addEventListener('dblclick', () => toggleExpand());
      row.appendChild(h('td', {}, [
        h('div', { class: 'est-hw-cell-name' }, [
          h('strong', { text: station.name }),
          h('span', { text: station.ip_address || 'Sin IP' }),
        ]),
      ]));
      row.appendChild(h('td', {}, [
        h('span', {
          class: `est-hw-row__status est-hw-row__status--${station.status || 'offline'}`,
          text: STATUS_LABEL[station.status] || station.status || '—',
        }),
      ]));
      row.appendChild(h('td', {}, [usageBar(station.cpu_usage, '#7ee0a6', station.cpu_temp, state.alertC)]));
      row.appendChild(h('td', {}, [usageBar(station.ram_usage, '#38bdf8', null, state.alertC)]));
      row.appendChild(h('td', {}, [usageBar(station.gpu_usage, '#c084fc', station.gpu_temp, state.alertC)]));


      if (state.expanded.has(key)) {
        row.classList.add('is-open');
        detailRow.hidden = false;
        const cached = cache.get(key);
        slot.innerHTML = '';
        if (cached) slot.appendChild(buildDetail(cached));
      }

      tbody.appendChild(row);
      tbody.appendChild(detailRow);
    }

    table.appendChild(thead);
    table.appendChild(tbody);

    // Barra superior con la configuración de la alarma
    panel.appendChild(h('div', { class: 'est-hw-alertbar' }, [
      h('span', { class: 'est-hw-alertbar__label', text: '🌡️ Alarma de temperatura' }),
      h('input', {
        class: 'input est-hw-alertbar__input', type: 'number', min: '30', max: '110', step: '1',
        value: String(state.alertC),
        onchange: (ev) => { void saveAlertConfig(ev.target.value); },
      }),
      h('span', { class: 'est-hw-alertbar__unit', text: '°C' }),
      h('span', {
        class: 'est-hw-alertbar__hint',
        text: 'Se marca en rojo cuando la CPU/GPU llega a ese valor.',
      }),
    ]));

    if (!stations.length) {
      panel.appendChild(h('p', { class: 'est-hw-empty', text: 'No hay estaciones para mostrar.' }));
      return;
    }

    panel.appendChild(h('div', { class: 'card est-listcard' }, [
      h('div', { class: 'est-listcard__scroll' }, [table]),
    ]));
  }

  function effectiveStationStatus(station) {
    if (!station) return 'offline';
    const raw = String(station.status || '').toLowerCase();
    const online = station.is_online === true || station.client_connected === true;
    if (raw === 'offline' && online) return 'available';
    return raw || 'available';
  }

  function stationIsOnline(station) {
    if (!station) return false;
    if (station.is_online === true || station.client_connected === true) return true;
    return effectiveStationStatus(station) !== 'offline';
  }

  function renderVista() {
    const stations = (getStations() || []).slice();
    panel.innerHTML = '';
    const grid = h('div', { class: 'est-vista-grid' });
    vistaCards = [];

    for (const station of stations) {
      const card = h('article', { class: 'est-vista-card' });
      card.dataset.i18nSkip = '1';
      const img = h('img', { class: 'est-vista-card__img', alt: `Vista previa de ${station.name}` });
      const placeholder = h('div', {
        class: 'est-vista-card__placeholder',
        text: stationIsOnline(station) ? 'Sin vista previa' : 'PC apagada',
      });
      const stage = h('div', { class: 'est-vista-card__stage' }, [placeholder, img]);

      img.addEventListener('load', () => {
        stage.classList.add('has-frame');
        placeholder.style.display = 'none';
      });
      img.addEventListener('error', () => {
        stage.classList.remove('has-frame');
        placeholder.style.display = '';
      });

      card.appendChild(stage);
      card.appendChild(h('div', { class: 'est-vista-card__foot' }, [
        h('div', { class: 'est-vista-card__id' }, [
          h('strong', { text: station.name }),
          (() => {
            const st = effectiveStationStatus(station);
            return h('span', {
              class: `est-hw-row__status est-hw-row__status--${st}`,
              text: STATUS_LABEL[st] || st,
            });
          })(),
        ]),
        h('span', { class: 'est-vista-card__meta', text: station.ip_address || '' }),
      ]));

      vistaCards.push({ id: station.id, img, placeholder });
      grid.appendChild(card);
    }

    if (!stations.length) {
      panel.appendChild(h('p', { class: 'est-hw-empty', text: 'No hay estaciones para mostrar.' }));
      return;
    }

    panel.appendChild(grid);
    void refreshVistaFrames();
    if (state.vistaTimer) clearInterval(state.vistaTimer);
    state.vistaTimer = setInterval(() => { void refreshVistaFrames(); }, 2500);
  }

  async function refreshVistaFrames() {
    for (const item of vistaCards) {
      try {
        const resp = await fetch(`/api/stations/${item.id}/frame?t=${Date.now()}`, {
          headers: { 'X-Host-Token': api.token, Accept: 'image/jpeg' },
          cache: 'no-store',
        });
        if (!resp.ok) continue;
        const blob = await resp.blob();
        const url = URL.createObjectURL(blob);
        const prev = item.img.dataset.blobUrl;
        item.img.src = url;
        item.img.dataset.blobUrl = url;
        if (prev) URL.revokeObjectURL(prev);
      } catch {
        /* se mantiene la última imagen */
      }
    }
  }

  btnHardware.addEventListener('click', () => setMode(state.mode === 'hardware' ? '' : 'hardware'));
  btnVista.addEventListener('click', () => setMode(state.mode === 'vista' ? '' : 'vista'));

  // Al elegir una vista nativa (Tarjetas/Lista/Compacto/Mapa) se cierra este panel.
  switcher.addEventListener('click', (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest('.est-viewsw__btn') : null;
    if (!btn) return;
    const view = btn.getAttribute('data-view');
    if (view === 'hardware' || view === 'vista') return;
    if (state.mode) setMode('');
  });

  return { refresh: () => { if (state.mode) setMode(state.mode); } };
}
