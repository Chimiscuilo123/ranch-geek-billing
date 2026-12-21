// clientes_importar.js — "Importar de PanCafe" (o de cualquier Excel/CSV).
// Flujo guiado para el operador: elegir archivo → analizar → mapear columnas → importar.
// Sin dependencias externas; usa el proxy /api del host local.

const TEXT = {
  title: 'Importar clientes de otro sistema',
  sub: 'Traé los socios desde PanCafe (o cualquier Excel/CSV) sin ayuda técnica.',
  step1: '1. Elegí el archivo exportado (CSV, TXT o Excel).',
  step2: '2. Revisá el mapeo de columnas. Se detecta automáticamente.',
  step3: '3. Importá: los clientes se crean con su saldo y sus puntos.',
  analyze: 'Analizar archivo',
  importBtn: 'Importar clientes',
  cancel: 'Cancelar',
  close: 'Cerrar',
  rows: 'filas',
  created: 'Creados',
  skipped: 'Omitidos',
  errors: 'Con error',
  help: 'En PanCafe: Miembros → seleccionar la lista (Ctrl+A) → Ctrl+C → pegar en Excel → Guardar como CSV. PanCafe no permite leer su backup .pbf directamente porque está cifrado.',
  fields: {
    username: 'Usuario',
    full_name: 'Nombre',
    last_name: 'Apellido',
    pin: 'PIN / contraseña',
    balance: 'Saldo',
    points: 'Puntos',
    tier: 'Nivel',
    email: 'Email',
    phone: 'Teléfono',
  },
};

const BACKEND = '/api/import/pancafe';

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'style') node.setAttribute('style', value);
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value !== null && value !== undefined) {
      node.setAttribute(key, value);
    }
  }
  for (const child of children) {
    if (child) node.appendChild(child);
  }
  return node;
}

async function postJson(path, body) {
  const token = (window.__rgApi && window.__rgApi.token) || '';
  const resp = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Host-Token': token },
    body: JSON.stringify(body),
  });
  const text = await resp.text();
  const data = text ? JSON.parse(text) : null;
  if (!resp.ok) {
    const detail = (data && (data.detail || data.error)) || `Error ${resp.status}`;
    throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
  }
  return data;
}

async function uploadFile(path, file) {
  const token = (window.__rgApi && window.__rgApi.token) || '';
  const form = new FormData();
  form.append('file', file);
  const resp = await fetch(path, {
    method: 'POST',
    headers: { 'X-Host-Token': token },
    body: form,
  });
  const text = await resp.text();
  const data = text ? JSON.parse(text) : null;
  if (!resp.ok) {
    const detail = (data && (data.detail || data.error)) || `Error ${resp.status}`;
    throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
  }
  return data;
}

export function mountImportar(root, ctx, onDone) {
  const acts = root.querySelector('.cli-head__acts');
  if (!acts || acts.querySelector('#cli-import')) return;

  const button = el('button', {
    type: 'button',
    id: 'cli-import',
    class: 'btn',
    title: 'Importar socios desde PanCafe o desde un Excel/CSV',
    text: '⇪ Importar de PanCafe',
  });
  const newBtn = acts.querySelector('#cli-new');
  acts.insertBefore(button, newBtn || null);
  button.addEventListener('click', () => openModal(ctx, onDone));
}

function openModal(ctx, onDone) {
  const overlay = el('div', {
    style: 'position:fixed;inset:0;z-index:9999;background:rgba(3,6,14,.72);'
      + 'display:flex;align-items:center;justify-content:center;padding:24px;backdrop-filter:blur(3px)',
  });
  const card = el('div', {
    style: 'width:min(980px,96vw);max-height:92vh;overflow:auto;background:#0b1020;'
      + 'border:1px solid #263048;border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,.55);'
      + 'padding:20px 22px;color:#e8edf7;font-size:14px',
  });

  const status = el('p', { style: 'margin:8px 0 0;color:#9db0d0;min-height:18px', text: '' });
  const fileInput = el('input', {
    type: 'file',
    accept: '.csv,.txt,.tsv,.xlsx,.xlsm',
    style: 'margin-left:8px;color:#cfd9ea',
  });

  const mappingBox = el('div', { style: 'display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:14px 0' });
  const sampleBox = el('div', { style: 'max-height:260px;overflow:auto;border:1px solid #263048;border-radius:10px' });
  const reportBox = el('div', { style: 'margin-top:10px' });

  let preview = null;
  let selects = {};

  const analyzeBtn = el('button', {
    type: 'button',
    class: 'btn btn--primary',
    text: TEXT.analyze,
    style: 'margin-left:6px',
    onclick: async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) {
        status.textContent = 'Elegí un archivo primero.';
        return;
      }
      analyzeBtn.disabled = true;
      status.textContent = 'Leyendo el archivo…';
      try {
        preview = await uploadFile(`${BACKEND}/preview`, file);
        status.textContent = `${preview.total_rows} ${TEXT.rows} detectadas. Revisá el mapeo y presioná “${TEXT.importBtn}”.`;
        renderMapping();
        renderSample();
      } catch (err) {
        status.textContent = `No se pudo leer el archivo: ${err.message}`;
      } finally {
        analyzeBtn.disabled = false;
      }
    },
  });

  const importBtn = el('button', {
    type: 'button',
    class: 'btn btn--primary',
    text: TEXT.importBtn,
    style: 'margin-left:8px',
    onclick: async () => {
      if (!preview) {
        status.textContent = 'Primero analizá el archivo.';
        return;
      }
      const mapping = {};
      for (const [field, select] of Object.entries(selects)) {
        mapping[field] = select.value === '' ? null : Number(select.value);
      }
      importBtn.disabled = true;
      status.textContent = 'Importando…';
      try {
        const res = await postJson(`${BACKEND}/apply`, {
          headers: preview.headers,
          rows: preview.rows,
          mapping,
          dry_run: false,
          create_password: false,
        });
        reportBox.innerHTML = '';
        reportBox.appendChild(el('p', {
          style: 'margin:0 0 6px;color:#7ee0a6;font-weight:600',
          text: `${TEXT.created}: ${res.created} · ${TEXT.skipped}: ${res.skipped} · ${TEXT.errors}: ${res.errors.length}`,
        }));
        if (res.errors.length) {
          reportBox.appendChild(el('pre', {
            style: 'max-height:120px;overflow:auto;font-size:12px;color:#ffb4b4;margin:0',
            text: res.errors.slice(0, 20).join('\n'),
          }));
        }
        status.textContent = 'Importación terminada.';
        if (typeof onDone === 'function') onDone();
      } catch (err) {
        status.textContent = `No se pudo importar: ${err.message}`;
      } finally {
        importBtn.disabled = false;
      }
    },
  });

  function renderMapping() {
    mappingBox.innerHTML = '';
    selects = {};
    const options = [el('option', { value: '', text: '— sin usar —' })]
      .concat(preview.headers.map((h, i) => el('option', { value: String(i), text: h })));
    for (const [field, label] of Object.entries(TEXT.fields)) {
      const select = el('select', { class: 'input', style: 'padding:6px 8px' });
      for (const opt of options) select.appendChild(opt.cloneNode(true));
      const suggested = preview.suggested ? preview.suggested[field] : null;
      if (typeof suggested === 'number') select.value = String(suggested);
      selects[field] = select;
      mappingBox.appendChild(el('label', {
        style: 'display:flex;flex-direction:column;gap:4px;font-size:12px;color:#9db0d0',
      }, [el('span', { text: label }), select]));
    }
  }

  function renderSample() {
    sampleBox.innerHTML = '';
    const table = el('table', { style: 'border-collapse:collapse;width:100%;font-size:12px' });
    const head = el('tr', {});
    for (const h of preview.headers) {
      head.appendChild(el('th', {
        style: 'position:sticky;top:0;background:#111a2e;padding:6px 8px;text-align:left;border-bottom:1px solid #263048',
        text: h,
      }));
    }
    table.appendChild(head);
    const body = el('tbody', {});
    for (const row of preview.rows.slice(0, 12)) {
      const tr = el('tr', {});
      tr.dataset.i18nSkip = '1';
      for (let i = 0; i < preview.headers.length; i += 1) {
        tr.appendChild(el('td', {
          style: 'padding:5px 8px;border-bottom:1px solid #1b2438;white-space:nowrap',
          text: row[i] || '',
        }));
      }
      body.appendChild(tr);
    }
    table.appendChild(body);
    sampleBox.appendChild(table);
  }

  card.appendChild(el('h3', { style: 'margin:0 0 4px;font-size:18px', text: TEXT.title }));
  card.appendChild(el('p', { style: 'margin:0 0 14px;color:#9db0d0', text: TEXT.sub }));
  card.appendChild(el('p', { style: 'margin:0 0 6px', text: TEXT.step1 }));
  card.appendChild(el('div', { style: 'display:flex;align-items:center;flex-wrap:wrap;gap:6px' }, [fileInput, analyzeBtn]));
  card.appendChild(status);
  card.appendChild(el('p', { style: 'margin:16px 0 4px;color:#9db0d0;font-size:12px', text: TEXT.step2 }));
  card.appendChild(mappingBox);
  card.appendChild(el('p', { style: 'margin:6px 0 4px;color:#9db0d0;font-size:12px', text: TEXT.step3 }));
  card.appendChild(importBtn);
  card.appendChild(reportBox);
  card.appendChild(sampleBox);
  card.appendChild(el('p', { style: 'margin:14px 0 0;color:#8b9cb8;font-size:12px', text: TEXT.help }));

  const closeBtn = el('button', {
    type: 'button',
    class: 'btn',
    text: TEXT.close,
    style: 'margin-top:14px',
    onclick: () => overlay.remove(),
  });
  card.appendChild(closeBtn);

  overlay.appendChild(card);
  document.body.appendChild(overlay);
  overlay.addEventListener('click', (ev) => {
    if (ev.target === overlay) overlay.remove();
  });
}
