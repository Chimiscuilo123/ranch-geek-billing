// codigos.js — pestaña "Códigos" de Tarifación.
// Códigos independientes de tiempo/valor, lotes, borrado e impresión de tarjetas.

import { openCanvas, renderCard, defaultDesign } from './codigos_canvas.js';

const STATUS_LABEL = {
  active: 'Activo', in_use: 'En uso', used: 'Usado',
  expired: 'Caducado', disabled: 'Deshabilitado',
};

function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key === 'style') node.setAttribute('style', value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value !== null && value !== undefined) node.setAttribute(key, value);
  }
  for (const child of children) if (child) node.appendChild(child);
  return node;
}

const money = (value) => `$${Number(value || 0).toFixed(2)}`;
const dateTime = (iso) => {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString();
};

export function mountCodigos(root, ctx) {
  const panel = root;
  const state = { codes: [], selected: new Set(), loading: false, design: null };

  panel.innerHTML = '';
  const toolbar = h('div', { class: 'cod-toolbar' });
  const info = h('p', { class: 'cod-info', text: 'Cargando códigos…' });
  const tableWrap = h('div', { class: 'card cod-tablecard' });
  const printArea = h('div', { class: 'cod-printarea', id: 'cod-printarea' });

  panel.appendChild(toolbar);
  panel.appendChild(info);
  panel.appendChild(tableWrap);
  panel.appendChild(printArea);

  const btnNew = h('button', { type: 'button', class: 'btn btn--primary', text: '+ Crear código', onclick: () => openEditor(null) });
  const btnBatch = h('button', { type: 'button', class: 'btn', text: '+ Crear lote', onclick: () => openBatch() });
  const btnPrintSel = h('button', { type: 'button', class: 'btn', text: '🖨️ Imprimir seleccionados', onclick: () => printCodes(selectedCodes()) });
  const btnPrintAll = h('button', { type: 'button', class: 'btn', text: '🖨️ Imprimir todo', onclick: () => printCodes(state.codes) });
  const btnDelete = h('button', { type: 'button', class: 'btn btn--danger', text: '🗑️ Eliminar', onclick: () => removeSelected() });
  const btnCanvas = h('button', {
    type: 'button', class: 'btn', text: '🎨 Canvas de diseño',
    onclick: () => openCanvas(ctx, async () => { await loadDesign(); }),
  });
  toolbar.append(btnNew, btnBatch, btnCanvas, btnPrintSel, btnPrintAll, btnDelete);

  function selectedCodes() {
    return state.codes.filter((code) => state.selected.has(code.id));
  }

  async function loadDesign() {
    try {
      const designs = await ctx.api.get('/codes/designs', undefined, { timeoutMs: 8060 });
      const list = Array.isArray(designs) ? designs : [];
      const found = list.find((d) => d.is_default) || list[0] || null;
      if (!found) {
        state.design = defaultDesign();
        return;
      }
      let payload = {};
      try {
        payload = typeof found.payload_json === 'string' ? JSON.parse(found.payload_json) : (found.payload_json || {});
      } catch { payload = {}; }
      state.design = {
        elements: Array.isArray(payload.elements) ? payload.elements : defaultDesign().elements,
        margin_color: payload.margin_color || found.margin_color || '#ffffff',
      };
    } catch {
      state.design = defaultDesign();
    }
  }

  async function load() {
    state.loading = true;
    try {
      const rows = await ctx.api.get('/codes', undefined, { timeoutMs: 8060 });
      state.codes = Array.isArray(rows) ? rows : [];
      render();
    } catch (err) {
      info.textContent = `No se pudieron cargar los códigos: ${err && err.message ? err.message : err}`;
    } finally {
      state.loading = false;
    }
  }

  function render() {
    info.textContent = `${state.codes.length} código(s). Los usados/caducados se muestran igual para poder reimprimirlos.`;
    tableWrap.innerHTML = '';
    if (!state.codes.length) {
      tableWrap.appendChild(h('p', { class: 'cod-empty', text: 'Todavía no hay códigos. Usá “+ Crear código” o “+ Crear lote”.' }));
      return;
    }

    const table = h('table', { class: 'adm-table' });
    table.appendChild(h('thead', {}, [
      h('tr', {}, [
        h('th', { style: 'width:28px' }),
        h('th', { text: 'Código' }),
        h('th', { text: 'Contraseña' }),
        h('th', { text: 'Tiempo' }),
        h('th', { text: 'Valor' }),
        h('th', { text: 'Caduca sin usar' }),
        h('th', { text: 'Duración tras activar' }),
        h('th', { text: 'A cuenta' }),
        h('th', { text: 'Uso' }),
        h('th', { text: 'Restante' }),
        h('th', { text: 'Estado' }),
      ]),
    ]));

    const tbody = h('tbody', {});
    for (const code of state.codes) {
      const row = h('tr', {});
      const check = h('input', {
        type: 'checkbox',
        onchange: (ev) => {
          if (ev.target.checked) state.selected.add(code.id);
          else state.selected.delete(code.id);
        },
      });
      row.appendChild(h('td', {}, [check]));
      row.appendChild(h('td', {}, [
        h('button', {
          type: 'button', class: 'cod-link', text: code.code,
          onclick: () => openEditor(code),
        }),
      ]));
      row.appendChild(h('td', { text: code.password || '—', class: 'mono' }));
      row.appendChild(h('td', { text: code.minutes ? `${code.minutes} min` : '—' }));
      row.appendChild(h('td', { text: code.value ? money(code.value) : '—' }));
      row.appendChild(h('td', { text: code.expires_before_use_at ? dateTime(code.expires_before_use_at) : '—' }));
      row.appendChild(h('td', {
        text: code.expires_after_use_minutes
          ? `${code.consume_in_one_session ? 'Una sola sesión' : `${code.expires_after_use_minutes} min`}`
          : '—',
      }));
      row.appendChild(h('td', { text: code.redeemable_account ? 'Sí' : 'No' }));
      row.appendChild(h('td', { text: code.redeemed_at ? dateTime(code.redeemed_at) : '—' }));
      row.appendChild(h('td', { text: code.remaining_minutes != null ? `${code.remaining_minutes} min` : '—' }));
      row.appendChild(h('td', {}, [
        h('span', { class: `cod-status cod-status--${code.status || 'active'}`, text: STATUS_LABEL[code.status] || code.status || '—' }),
      ]));
      tbody.appendChild(row);
    }
    table.appendChild(tbody);
    tableWrap.appendChild(table);
  }

  async function removeSelected() {
    const ids = Array.from(state.selected);
    if (!ids.length) {
      ctx.ui.toast('Elegí al menos un código.', 'warn');
      return;
    }
    const ok = await ctx.ui.confirm(`¿Eliminar ${ids.length} código(s)?`);
    if (!ok) return;
    try {
      for (const id of ids) await ctx.api.del(`/codes/${id}`);
      state.selected.clear();
      ctx.ui.toast('Códigos eliminados.', 'ok');
      await load();
    } catch (err) {
      ctx.ui.toast(`No se pudo eliminar: ${err.message || err}`, 'err');
    }
  }

  // ── impresión ────────────────────────────────────────────────────────────
  function printCodes(codes) {
    if (!codes.length) {
      ctx.ui.toast('No hay códigos para imprimir.', 'warn');
      return;
    }
    printArea.innerHTML = '';
    const sheet = h('div', { class: 'cod-sheet' });
    const design = state.design || defaultDesign();
    for (const code of codes) sheet.appendChild(renderCard(design, code));
    printArea.appendChild(sheet);
    window.print();
  }

  // ── editor ───────────────────────────────────────────────────────────────
  function field(label, input) {
    return h('label', { class: 'cod-field' }, [h('span', { text: label }), input]);
  }

  function formFields(data = {}) {
    const prefix = h('input', { class: 'input', value: data.prefix || '', maxlength: '10', placeholder: 'RG' });
    const length = h('input', { class: 'input', type: 'number', min: '4', max: '10', value: String(data.body_length || 5) });
    const type = h('select', { class: 'input' }, [
      h('option', { value: 'alphanum', text: 'Letras y números', selected: (data.code_type || 'alphanum') === 'alphanum' ? 'selected' : null }),
      h('option', { value: 'numeric', text: 'Solo números', selected: data.code_type === 'numeric' ? 'selected' : null }),
      h('option', { value: 'alpha', text: 'Solo letras', selected: data.code_type === 'alpha' ? 'selected' : null }),
    ]);
    const password = h('input', { class: 'input', value: data.password || '', placeholder: 'Opcional (se genera si se deja vacío)' });
    const minutes = h('input', { class: 'input', type: 'number', min: '0', value: String(data.minutes || 0) });
    const value = h('input', { class: 'input', type: 'number', min: '0', step: '0.01', value: String(data.value || 0) });
    const account = h('select', { class: 'input' }, [
      h('option', { value: '1', text: 'Sí, se abona a la cuenta', selected: data.redeemable_account !== false ? 'selected' : null }),
      h('option', { value: '0', text: 'No, solo se usa en la estación', selected: data.redeemable_account === false ? 'selected' : null }),
    ]);
    const expires = h('input', { class: 'input', type: 'datetime-local' });
    const afterUse = h('input', { class: 'input', type: 'number', min: '0', value: String(data.expires_after_use_minutes || 0) });
    const oneSession = h('input', { type: 'checkbox', checked: data.consume_in_one_session ? 'checked' : null });
    const notes = h('input', { class: 'input', value: data.notes || '' });
    return {
      prefix, length, type, password, minutes, value, account, expires, afterUse, oneSession, notes,
      payload(batch) {
        const body = {
          prefix: prefix.value.trim(),
          body_length: Number(length.value) || 5,
          code_type: type.value,
          password: password.value.trim() || null,
          minutes: Number(minutes.value) || 0,
          value: Number(value.value) || 0,
          redeemable_account: account.value === '1',
          expires_before_use_at: expires.value ? new Date(expires.value).toISOString() : null,
          expires_after_use_minutes: Number(afterUse.value) || null,
          consume_in_one_session: !!oneSession.checked,
          notes: notes.value.trim(),
        };
        if (batch) return body;
        return body;
      },
      nodes() {
        return [
          h('div', { class: 'cod-grid' }, [
            field('Prefijo', prefix),
            field('Largo del código', length),
            field('Tipo', type),
            field('Contraseña', password),
          ]),
          h('div', { class: 'cod-grid' }, [
            field('Minutos', minutes),
            field('Valor ($)', value),
            field('A cuenta', account),
            field('Caduca sin usar', expires),
          ]),
          h('div', { class: 'cod-grid' }, [
            field('Duración tras activar (min)', afterUse),
            field('Notas', notes),
          ]),
          h('label', { class: 'cod-check' }, [oneSession, h('span', { text: 'Consumir en una sola sesión' })]),
        ];
      },
    };
  }

  function openEditor(code) {
    const overlay = h('div', { class: 'cod-overlay' });
    const card = h('div', { class: 'cod-modal' });
    const status = h('p', { class: 'cod-info', text: '' });
    const form = formFields(code || {});

    const save = h('button', {
      type: 'button', class: 'btn btn--primary', text: 'Guardar',
      onclick: async () => {
        try {
          if (code) {
            const payload = form.payload(false);
            await ctx.api.put(`/codes/${code.id}`, {
              password: payload.password,
              minutes: payload.minutes,
              value: payload.value,
              redeemable_account: payload.redeemable_account,
              expires_before_use_at: payload.expires_before_use_at,
              expires_after_use_minutes: payload.expires_after_use_minutes,
              consume_in_one_session: payload.consume_in_one_session,
              notes: payload.notes,
            });
          } else {
            await ctx.api.post('/codes', form.payload(false));
          }
          ctx.ui.toast('Código guardado.', 'ok');
          overlay.remove();
          await load();
        } catch (err) {
          status.textContent = `No se pudo guardar: ${err.message || err}`;
        }
      },
    });

    card.appendChild(h('h3', { class: 'cod-modal__title', text: code ? `Código ${code.code}` : 'Nuevo código' }));
    if (code) {
      card.appendChild(h('p', {
        class: 'cod-info',
        text: `Estado: ${STATUS_LABEL[code.status] || code.status} · Canjeado: ${code.redeemed_at ? dateTime(code.redeemed_at) : 'no'}`,
      }));
    }
    for (const node of form.nodes()) card.appendChild(node);
    card.appendChild(status);
    card.appendChild(h('div', { class: 'cod-modal__actions' }, [
      save,
      h('button', { type: 'button', class: 'btn', text: 'Cancelar', onclick: () => overlay.remove() }),
    ]));

    overlay.appendChild(card);
    overlay.addEventListener('click', (ev) => { if (ev.target === overlay) overlay.remove(); });
    document.body.appendChild(overlay);
  }

  function openBatch() {
    const overlay = h('div', { class: 'cod-overlay' });
    const card = h('div', { class: 'cod-modal' });
    const status = h('p', { class: 'cod-info', text: '' });
    const form = formFields({});
    const quantity = h('input', { class: 'input', type: 'number', min: '1', max: '500', value: '10' });

    const create = h('button', {
      type: 'button', class: 'btn btn--primary', text: 'Crear lote',
      onclick: async () => {
        try {
          const body = { ...form.payload(true), quantity: Number(quantity.value) || 1 };
          const res = await ctx.api.post('/codes/batch', body);
          ctx.ui.toast(`Lote creado: ${res && res.created != null ? res.created : body.quantity} códigos.`, 'ok');
          overlay.remove();
          await load();
        } catch (err) {
          status.textContent = `No se pudo crear el lote: ${err.message || err}`;
        }
      },
    });

    card.appendChild(h('h3', { class: 'cod-modal__title', text: 'Crear lote de códigos' }));
    card.appendChild(h('div', { class: 'cod-grid' }, [h('label', { class: 'cod-field' }, [
      h('span', { text: 'Cantidad' }), quantity,
    ])]));
    for (const node of form.nodes()) card.appendChild(node);
    card.appendChild(status);
    card.appendChild(h('div', { class: 'cod-modal__actions' }, [
      create,
      h('button', { type: 'button', class: 'btn', text: 'Cancelar', onclick: () => overlay.remove() }),
    ]));
    overlay.appendChild(card);
    overlay.addEventListener('click', (ev) => { if (ev.target === overlay) overlay.remove(); });
    document.body.appendChild(overlay);
  }

  void loadDesign();
  void load();
  return { reload: load };
}
