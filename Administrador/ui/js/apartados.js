// apartados.js — agenda de apartados (reservas de PCs por fecha y hora).
// Endpoints: GET /stations/, GET /reservations?date=, POST/PUT/DELETE /reservations.
// Prefijo de ids/clases: apt-

export const id = 'apartados';

const HOURS = Array.from({ length: 24 }, (_, index) => index);
const TZ_SUFFIX = 'Z';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function toLocalInput(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function toDateValue(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Convierte la fecha local del input a ISO sin zona (el servidor normaliza). */
function localToIso(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().replace(/\.\d{3}Z$/, TZ_SUFFIX);
}

function isoToLocal(iso) {
  const date = new Date(String(iso || ''));
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

function fmtRange(start, end) {
  const a = isoToLocal(start);
  const b = isoToLocal(end);
  if (!a || !b) return '';
  return `${pad(a.getHours())}:${pad(a.getMinutes())} – ${pad(b.getHours())}:${pad(b.getMinutes())}`;
}

export async function mount(root, ctx) {
  const refs = {
    date: root.querySelector('#apt-date'),
    today: root.querySelector('#apt-today'),
    refresh: root.querySelector('#apt-refresh'),
    newBtn: root.querySelector('#apt-new'),
    head: root.querySelector('#apt-grid-head'),
    body: root.querySelector('#apt-grid-body'),
    scroll: root.querySelector('#apt-grid-scroll'),
    hint: root.querySelector('#apt-hint'),
    list: root.querySelector('#apt-list'),
    empty: root.querySelector('#apt-empty'),
    count: root.querySelector('#apt-count'),
    loading: root.querySelector('#apt-loading'),
    dialog: root.querySelector('#apt-dialog'),
    form: root.querySelector('#apt-form'),
    title: root.querySelector('#apt-dialog-title'),
    client: root.querySelector('#apt-client'),
    phone: root.querySelector('#apt-phone'),
    station: root.querySelector('#apt-station'),
    start: root.querySelector('#apt-start'),
    end: root.querySelector('#apt-end'),
    notes: root.querySelector('#apt-notes'),
    error: root.querySelector('#apt-error'),
    save: root.querySelector('#apt-save'),
    cancel: root.querySelector('#apt-cancel'),
    del: root.querySelector('#apt-delete'),
  };
  if (!refs.date) return undefined;

  const state = {
    stations: [],
    reservations: [],
    editing: null,
    day: new Date(),
  };
  state.day.setHours(0, 0, 0, 0);
  refs.date.value = toDateValue(state.day);

  const api = ctx.api;

  async function loadStations() {
    const rows = await api.get('/stations/');
    state.stations = (Array.isArray(rows) ? rows : [])
      .filter((row) => row && row.id)
      .sort((a, b) => Number(a.id) - Number(b.id));
    refs.station.replaceChildren();
    for (const station of state.stations) {
      const option = el('option', null, station.name || `PC ${station.id}`);
      option.value = String(station.id);
      refs.station.appendChild(option);
    }
  }

  async function loadReservations() {
    state.reservations = await api.get(`/reservations?date=${refs.date.value}`);
    if (!Array.isArray(state.reservations)) state.reservations = [];
  }

  function reservationAt(stationId, hour) {
    return state.reservations.find((row) => {
      if (Number(row.station_id) !== Number(stationId)) return false;
      const start = isoToLocal(row.start_at);
      const end = isoToLocal(row.end_at);
      if (!start || !end) return false;
      const slot = new Date(state.day);
      slot.setHours(hour, 0, 0, 0);
      const slotEnd = new Date(slot.getTime() + 3600 * 1000);
      return start < slotEnd && end > slot;
    });
  }

  function renderGrid() {
    refs.head.replaceChildren();
    const headRow = el('tr');
    headRow.appendChild(el('th', 'apt-hour-col', 'Hora'));
    for (const station of state.stations) {
      headRow.appendChild(el('th', null, station.name || `PC ${station.id}`));
    }
    refs.head.appendChild(headRow);

    const fragment = document.createDocumentFragment();
    for (const hour of HOURS) {
      const tr = el('tr');
      tr.appendChild(el('th', 'apt-hour-col', `${pad(hour)}:00`));
      for (const station of state.stations) {
        const found = reservationAt(station.id, hour);
        const td = el('td', 'apt-cell');
        if (found) {
          const block = el('button', 'apt-block', found.client_name || 'Apartado');
          block.type = 'button';
          block.title = `${found.client_name || 'Apartado'} · ${fmtRange(found.start_at, found.end_at)}`;
          block.addEventListener('click', () => openDialog({ reservation: found }));
          td.appendChild(block);
          td.classList.add('apt-cell--busy');
        } else {
          const add = el('button', 'apt-add', '+');
          add.type = 'button';
          add.title = `Apartar ${station.name || 'PC'} a las ${pad(hour)}:00`;
          add.addEventListener('click', () => openDialog({ stationId: station.id, hour }));
          td.appendChild(add);
        }
        tr.appendChild(td);
      }
      fragment.appendChild(tr);
    }
    refs.body.replaceChildren(fragment);
  }

  function renderList() {
    refs.list.replaceChildren();
    const rows = [...state.reservations].sort(
      (a, b) => new Date(a.start_at).getTime() - new Date(b.start_at).getTime(),
    );
    refs.count.textContent = String(rows.length);
    refs.empty.hidden = rows.length > 0;
    for (const row of rows) {
      const station = state.stations.find((item) => Number(item.id) === Number(row.station_id));
      const item = el('li', 'apt-item');
      const main = el('div', 'apt-item__main');
      main.appendChild(el('strong', null, row.client_name || 'Sin nombre'));
      main.appendChild(el('span', 'muted', `${station ? station.name : `PC ${row.station_id}`} · ${fmtRange(row.start_at, row.end_at)}`));
      if (row.client_phone) main.appendChild(el('span', 'muted', row.client_phone));
      if (row.notes) main.appendChild(el('span', 'muted apt-item__note', row.notes));
      item.appendChild(main);
      const actions = el('div', 'apt-item__acts');
      const edit = el('button', 'btn btn--sm', 'Editar');
      edit.type = 'button';
      edit.addEventListener('click', () => openDialog({ reservation: row }));
      const remove = el('button', 'btn btn--sm btn--danger', 'Quitar');
      remove.type = 'button';
      remove.addEventListener('click', () => void deleteReservation(row));
      actions.append(edit, remove);
      item.appendChild(actions);
      refs.list.appendChild(item);
    }
  }

  function openDialog({ reservation = null, stationId = null, hour = null } = {}) {
    state.editing = reservation;
    refs.error.hidden = true;
    refs.title.textContent = reservation ? 'Editar apartado' : 'Nuevo apartado';
    refs.del.hidden = !reservation;

    if (reservation) {
      refs.client.value = reservation.client_name || '';
      refs.phone.value = reservation.client_phone || '';
      refs.station.value = String(reservation.station_id);
      refs.notes.value = reservation.notes || '';
      const start = isoToLocal(reservation.start_at);
      const end = isoToLocal(reservation.end_at);
      refs.start.value = start ? toLocalInput(start) : '';
      refs.end.value = end ? toLocalInput(end) : '';
    } else {
      const base = new Date(state.day);
      base.setHours(hour ?? 12, 0, 0, 0);
      const finish = new Date(base.getTime() + 3600 * 1000);
      refs.client.value = '';
      refs.phone.value = '';
      refs.notes.value = '';
      refs.station.value = String(stationId ?? (state.stations[0] ? state.stations[0].id : ''));
      refs.start.value = toLocalInput(base);
      refs.end.value = toLocalInput(finish);
    }
    if (typeof refs.dialog.showModal === 'function') refs.dialog.showModal();
    else refs.dialog.setAttribute('open', '');
    refs.client.focus();
  }

  function closeDialog() {
    if (typeof refs.dialog.close === 'function') refs.dialog.close();
    else refs.dialog.removeAttribute('open');
  }

  async function saveReservation(event) {
    event.preventDefault();
    refs.error.hidden = true;
    const payload = {
      station_id: Number(refs.station.value),
      client_name: refs.client.value.trim(),
      client_phone: refs.phone.value.trim(),
      start_at: localToIso(refs.start.value),
      end_at: localToIso(refs.end.value),
      notes: refs.notes.value.trim(),
    };
    if (!payload.client_name) {
      refs.error.textContent = 'Escribí el nombre del cliente.';
      refs.error.hidden = false;
      return;
    }
    if (!payload.start_at || !payload.end_at) {
      refs.error.textContent = 'Elegí la hora de inicio y de fin.';
      refs.error.hidden = false;
      return;
    }
    refs.save.disabled = true;
    try {
      if (state.editing) await api.put(`/reservations/${state.editing.id}`, payload);
      else await api.post('/reservations', payload);
      closeDialog();
      await reload();
    } catch (err) {
      refs.error.textContent = err.message || 'No se pudo guardar el apartado.';
      refs.error.hidden = false;
    } finally {
      refs.save.disabled = false;
    }
  }

  async function deleteReservation(row) {
    if (!window.confirm(`¿Quitar el apartado de ${row.client_name || 'este cliente'}?`)) return;
    try {
      await api.del(`/reservations/${row.id}`);
      if (state.editing && state.editing.id === row.id) closeDialog();
      await reload();
    } catch (err) {
      window.alert(err.message || 'No se pudo quitar el apartado.');
    }
  }

  async function reload() {
    refs.loading.hidden = false;
    try {
      await loadReservations();
      renderGrid();
      renderList();
      refs.hint.textContent = state.stations.length
        ? 'Clic en una casilla libre para apartar esa PC a esa hora.'
        : 'No hay estaciones cargadas todavía.';
    } catch (err) {
      refs.hint.textContent = `No se pudo cargar la agenda: ${err.message}`;
    } finally {
      refs.loading.hidden = true;
    }
  }

  refs.date.addEventListener('change', () => {
    const parts = refs.date.value.split('-').map(Number);
    if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
      state.day = new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0);
      void reload();
    }
  });
  refs.today.addEventListener('click', () => {
    state.day = new Date();
    state.day.setHours(0, 0, 0, 0);
    refs.date.value = toDateValue(state.day);
    void reload();
  });
  refs.refresh.addEventListener('click', () => void reload());
  refs.newBtn.addEventListener('click', () => openDialog({}));
  refs.cancel.addEventListener('click', closeDialog);
  refs.form.addEventListener('submit', (event) => void saveReservation(event));
  refs.del.addEventListener('click', () => {
    if (state.editing) void deleteReservation(state.editing);
  });
  refs.dialog.addEventListener('close', () => { state.editing = null; });

  try {
    await loadStations();
  } catch (err) {
    refs.hint.textContent = `No se pudieron cargar las estaciones: ${err.message}`;
  }
  await reload();

  return () => {
    root.replaceChildren();
  };
}
