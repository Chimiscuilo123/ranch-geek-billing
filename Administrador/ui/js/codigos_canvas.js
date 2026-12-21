// codigos_canvas.js — Canvas de diseño para las tarjetas de códigos.
// Permite arrastrar textos/campos/imágenes, guardar el diseño y usarlo al imprimir.

const MM = 3.7795; // px por mm (96 dpi)
const W_MM = 60;
const H_MM = 34;

const FIELDS = [
  { kind: 'field', field: 'code', label: 'Código' },
  { kind: 'field', field: 'password', label: 'Contraseña' },
  { kind: 'field', field: 'minutes', label: 'Tiempo' },
  { kind: 'field', field: 'value', label: 'Valor' },
  { kind: 'field', field: 'expires', label: 'Caducidad' },
  { kind: 'field', field: 'brand', label: 'Marca (RANCH GEEK)' },
];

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

export function defaultDesign() {
  return {
    name: 'Diseño clásico',
    width_mm: W_MM,
    height_mm: H_MM,
    margin_color: '#ffffff',
    elements: [
      { kind: 'text', text: 'RANCH GEEK', x: 4, y: 2, size: 7, color: '#555555', align: 'left' },
      { kind: 'field', field: 'code', x: 4, y: 8, size: 15, color: '#000000', bold: true, align: 'left' },
      { kind: 'field', field: 'password', x: 4, y: 17, size: 8, color: '#222222', align: 'left' },
      { kind: 'field', field: 'minutes', x: 4, y: 22, size: 9, color: '#000000', bold: true, align: 'left' },
      { kind: 'field', field: 'value', x: 30, y: 22, size: 9, color: '#000000', bold: true, align: 'left' },
      { kind: 'field', field: 'expires', x: 4, y: 28, size: 6, color: '#666666', align: 'left' },
    ],
  };
}

export function fieldText(element, code) {
  const value = code || {};
  switch (element.field) {
    case 'code': return value.code || '';
    case 'password': return value.password ? `Contraseña: ${value.password}` : '';
    case 'minutes': return value.minutes ? `${value.minutes} min` : '';
    case 'value': return value.value ? `$${Number(value.value).toFixed(2)}` : '';
    case 'expires': return value.expires_before_use_at
      ? `Válido hasta ${new Date(value.expires_before_use_at).toLocaleDateString()}`
      : 'Sin caducidad';
    case 'brand': return 'RANCH GEEK';
    default: return '';
  }
}

export function renderCard(design, code) {
  const elements = Array.isArray(design && design.elements) ? design.elements : [];
  const card = h('div', {
    style: `position:relative;width:${W_MM}mm;height:${H_MM}mm;background:${design && design.margin_color ? design.margin_color : '#ffffff'};`
      + 'border:1px dashed #999;border-radius:3mm;overflow:hidden;color:#000;',
  });
  for (const el of elements) {
    if (el.hidden) continue;
    const common = `position:absolute;left:${el.x}mm;top:${el.y}mm;font-size:${el.size || 9}pt;`
      + `color:${el.color || '#000'};text-align:${el.align || 'left'};`
      + `font-weight:${el.bold ? 800 : 400};font-family:Segoe UI,Arial,sans-serif;`;
    if (el.kind === 'image' && el.src) {
      card.appendChild(h('img', { src: el.src, style: `${common}width:${el.w || 12}mm;height:${el.h || 12}mm;object-fit:contain;` }));
    } else {
      card.appendChild(h('div', { style: `${common}white-space:pre;`, text: el.kind === 'field' ? fieldText(el, code) : (el.text || '') }));
    }
  }
  return card;
}

export async function openCanvas(ctx, onSaved) {
  let designs = [];
  try {
    designs = await ctx.api.get('/codes/designs', undefined, { timeoutMs: 8060 });
  } catch {
    designs = [];
  }
  let current = designs.length ? designs.find((d) => d.is_default) || designs[0] : defaultDesign();
  let payload = {};
  try {
    payload = typeof current.payload_json === 'string' ? JSON.parse(current.payload_json) : (current.payload_json || {});
  } catch {
    payload = {};
  }
  if (!Array.isArray(payload.elements)) payload.elements = defaultDesign().elements.slice();
  payload.margin_color = payload.margin_color || current.margin_color || '#ffffff';

  const overlay = h('div', { class: 'cod-overlay' });
  const modal = h('div', { class: 'cod-modal cod-modal--wide' });
  const status = h('p', { class: 'cod-info', text: 'Arrastrá los elementos. Doble clic en un texto para editarlo.' });

  // ── hoja ────────────────────────────────────────────────────────────────
  const sheet = h('div', {
    class: 'cvs-sheet',
    style: `position:relative;width:${W_MM * MM}px;height:${H_MM * MM}px;background:${payload.margin_color};`
      + 'border:1px solid #263048;border-radius:6px;overflow:hidden;margin:0 auto 12px;',
  });
  let selectedId = null;

  function elementNode(el, index) {
    const common = `position:absolute;left:${el.x * MM}px;top:${el.y * MM}px;font-size:${(el.size || 9) * 1.333}px;`
      + `color:${el.color || '#000'};text-align:${el.align || 'left'};font-weight:${el.bold ? 800 : 400};`
      + 'cursor:move;user-select:none;white-space:pre;padding:1px 2px;';
    const node = el.kind === 'image' && el.src
      ? h('img', { src: el.src, style: `${common}width:${(el.w || 12) * MM}px;height:${(el.h || 12) * MM}px;object-fit:contain;` })
      : h('div', {
        style: common,
        text: el.kind === 'field' ? `{${el.field}}` : (el.text || ''),
      });
    node.dataset.index = String(index);
    node.classList.toggle('cvs-selected', selectedId === index);
    node.addEventListener('pointerdown', (ev) => startDrag(ev, index));
    node.addEventListener('dblclick', () => {
      if (el.kind === 'text') {
        const next = window.prompt('Texto:', el.text || '');
        if (next !== null) { el.text = next; draw(); }
      }
    });
    return node;
  }

  function draw() {
    sheet.innerHTML = '';
    sheet.style.background = payload.margin_color;
    payload.elements.forEach((el, index) => sheet.appendChild(elementNode(el, index)));
  }

  let drag = null;
  function startDrag(ev, index) {
    ev.preventDefault();
    selectedId = index;
    const el = payload.elements[index];
    drag = {
      index,
      startX: ev.clientX,
      startY: ev.clientY,
      originX: el.x,
      originY: el.y,
    };
    draw();
  }

  window.addEventListener('pointermove', (ev) => {
    if (!drag) return;
    const el = payload.elements[drag.index];
    const dx = (ev.clientX - drag.startX) / MM;
    const dy = (ev.clientY - drag.startY) / MM;
    el.x = Math.max(0, Math.min(W_MM - 6, Number((drag.originX + dx).toFixed(1))));
    el.y = Math.max(0, Math.min(H_MM - 4, Number((drag.originY + dy).toFixed(1))));
    draw();
  });
  window.addEventListener('pointerup', () => { drag = null; });
  window.addEventListener('pointercancel', () => { drag = null; });

  // ── panel de propiedades ────────────────────────────────────────────────
  const sizeInput = h('input', { class: 'input', type: 'number', min: '6', max: '40', value: '12', style: 'width:80px' });
  const colorInput = h('input', { type: 'color', value: '#000000' });
  const boldInput = h('input', { type: 'checkbox' });
  const alignInput = h('select', { class: 'input' }, [
    h('option', { value: 'left', text: 'Izquierda' }),
    h('option', { value: 'center', text: 'Centro' }),
    h('option', { value: 'right', text: 'Derecha' }),
  ]);
  const bgInput = h('input', { type: 'color', value: payload.margin_color || '#ffffff' });

  function applyProps() {
    if (selectedId === null) return;
    const el = payload.elements[selectedId];
    if (!el) return;
    el.size = Number(sizeInput.value) || 9;
    el.color = colorInput.value;
    el.bold = boldInput.checked;
    el.align = alignInput.value;
    draw();
  }
  sizeInput.addEventListener('input', applyProps);
  colorInput.addEventListener('input', applyProps);
  boldInput.addEventListener('change', applyProps);
  alignInput.addEventListener('change', applyProps);
  bgInput.addEventListener('input', () => { payload.margin_color = bgInput.value; draw(); });

  function addElement(kind, extra = {}) {
    payload.elements.push({
      kind,
      x: 4, y: 4, size: 10, color: '#000000', align: 'left',
      ...extra,
    });
    selectedId = payload.elements.length - 1;
    draw();
  }

  const fileInput = h('input', { type: 'file', accept: 'image/*', style: 'display:none' });
  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => addElement('image', { src: String(reader.result), w: 14, h: 14 });
    reader.readAsDataURL(file);
    fileInput.value = '';
  });

  const designSelect = h('select', { class: 'input' }, designs.map((d) => h('option', {
    value: String(d.id), text: d.name, selected: current && d.id === current.id ? 'selected' : null,
  })));
  designSelect.addEventListener('change', () => {
    const found = designs.find((d) => String(d.id) === designSelect.value);
    if (!found) return;
    current = found;
    try {
      payload = typeof found.payload_json === 'string' ? JSON.parse(found.payload_json) : {};
    } catch { payload = {}; }
    if (!Array.isArray(payload.elements)) payload.elements = defaultDesign().elements.slice();
    payload.margin_color = payload.margin_color || found.margin_color || '#ffffff';
    bgInput.value = payload.margin_color;
    draw();
  });

  modal.appendChild(h('h3', { class: 'cod-modal__title', text: '🎨 Canvas de diseño — tarjetas de códigos' }));
  modal.appendChild(h('div', { class: 'cvs-toolbar' }, [
    h('span', { class: 'cvs-toolbar__label', text: 'Agregar:' }),
    h('button', { type: 'button', class: 'btn btn--sm', text: 'Texto', onclick: () => addElement('text', { text: 'Texto' }) }),
    ...FIELDS.map((f) => h('button', {
      type: 'button', class: 'btn btn--sm', text: f.label,
      onclick: () => addElement('field', { field: f.field }),
    })),
    h('button', { type: 'button', class: 'btn btn--sm', text: '🖼️ Imagen', onclick: () => fileInput.click() }),
    fileInput,
  ]));

  modal.appendChild(sheet);
  modal.appendChild(h('div', { class: 'cvs-props' }, [
    h('label', { class: 'cod-field' }, [h('span', { text: 'Tamaño (pt)' }), sizeInput]),
    h('label', { class: 'cod-field' }, [h('span', { text: 'Color' }), colorInput]),
    h('label', { class: 'cod-check' }, [boldInput, h('span', { text: 'Negrita' })]),
    h('label', { class: 'cod-field' }, [h('span', { text: 'Alineación' }), alignInput]),
    h('label', { class: 'cod-field' }, [h('span', { text: 'Fondo' }), bgInput]),
    h('button', {
      type: 'button', class: 'btn btn--sm btn--danger', text: 'Quitar elemento',
      onclick: () => {
        if (selectedId === null) return;
        payload.elements.splice(selectedId, 1);
        selectedId = null;
        draw();
      },
    }),
  ]));

  const nameInput = h('input', { class: 'input', value: current && current.name ? current.name : 'Mi diseño' });
  modal.appendChild(h('div', { class: 'cvs-savebar' }, [
    h('label', { class: 'cod-field' }, [h('span', { text: 'Diseño guardado' }), designSelect]),
    h('label', { class: 'cod-field' }, [h('span', { text: 'Nombre' }), nameInput]),
    h('button', {
      type: 'button', class: 'btn btn--primary', text: '💾 Guardar diseño',
      onclick: async () => {
        try {
          const body = {
            id: current && current.id ? current.id : null,
            name: nameInput.value.trim() || 'Mi diseño',
            layout_type: 'visual',
            width_mm: W_MM,
            height_mm: H_MM,
            margin_color: payload.margin_color || '#ffffff',
            payload_json: JSON.stringify({ elements: payload.elements, margin_color: payload.margin_color }),
            is_default: true,
          };
          const saved = await ctx.api.post('/codes/designs', body);
          ctx.ui.toast('Diseño guardado.', 'ok');
          current = saved || body;
          if (typeof onSaved === 'function') onSaved(saved);
        } catch (err) {
          status.textContent = `No se pudo guardar: ${err.message || err}`;
        }
      },
    }),
  ]));

  modal.appendChild(status);
  modal.appendChild(h('div', { class: 'cod-modal__actions' }, [
    h('button', { type: 'button', class: 'btn', text: 'Cerrar', onclick: () => overlay.remove() }),
  ]));

  overlay.appendChild(modal);
  overlay.addEventListener('click', (ev) => { if (ev.target === overlay) overlay.remove(); });
  document.body.appendChild(overlay);
  draw();
}
