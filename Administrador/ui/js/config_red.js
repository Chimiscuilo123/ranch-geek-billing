// config_red.js — puertos y red del sistema (Configuración → Red).
// Endpoints: GET /config/, POST /config/bulk, POST /system/restart.

export const id = 'red';

const FIELDS = [
  {
    key: 'server_port',
    label: 'Puerto del servidor (API y WebSocket)',
    hint: 'Los clientes y el administrador se conectan a este puerto. Cambiarlo requiere reiniciar el servidor.',
    min: 1024,
    fallback: '8060',
  },
  {
    key: 'beacon_port',
    label: 'Puerto de descubrimiento (UDP)',
    hint: 'El beacon con el que los clientes encuentran el servidor en la red. Debe estar libre.',
    min: 1024,
    fallback: '34290',
  },
  {
    key: 'client_preview_port',
    label: 'Puerto de vista previa del cliente',
    hint: 'El servidor pide la captura de pantalla de la estación a este puerto.',
    min: 1024,
    fallback: '9987',
  },
  {
    key: 'client_monitor_port',
    label: 'Puerto de monitor del cliente',
    hint: 'Monitor heredado. Se usa sólo si el cliente viejo está activo.',
    min: 1024,
    fallback: '10099',
  },
];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export async function mount(root, ctx) {
  const card = el('div', 'card cfg-card');
  const head = el('div', 'cfg-card__head');
  head.append(
    el('h3', null, 'Red y puertos'),
    el('p', null, 'Puertos que usa el sistema en esta red. Se guardan en la base del servidor y se aplican al reiniciarlo.'),
  );
  card.append(head);

  const grid = el('div', 'cfg-grid');
  const inputs = new Map();
  for (const field of FIELDS) {
    const label = el('label', 'field');
    label.htmlFor = `cfg-net-${field.key}`;
    label.append(el('span', null, field.label));
    const input = el('input', 'input');
    input.id = `cfg-net-${field.key}`;
    input.type = 'number';
    input.min = String(field.min);
    input.max = '65535';
    input.step = '1';
    input.placeholder = field.fallback;
    label.append(input);
    label.append(el('small', 'muted', field.hint));
    grid.append(label);
    inputs.set(field.key, { input, field });
  }
  card.append(grid);

  const tools = el('div', 'cfg-actions');
  const saveBtn = el('button', 'btn btn--primary', 'Guardar puertos');
  saveBtn.type = 'button';
  const restartBtn = el('button', 'btn', 'Reiniciar servidor');
  restartBtn.type = 'button';
  const status = el('span', 'muted', '');
  tools.append(saveBtn, restartBtn, status);
  card.append(tools);


  // El portal tiene su propia pantalla (menú Portal): acá solo un acceso.
  const portalHint = el('p', 'muted');
  portalHint.textContent = 'El portal del celular se diseña en la pestaña Portal de Configuración.';
  root.append(portalHint);


  // ── Panel de administración desde el celular ─────────────────────────────
  const mobileCard = el('div', 'card cfg-card');
  const mobileHead = el('div', 'cfg-card__head');
  mobileHead.append(
    el('h3', null, 'Panel desde el celular'),
    el('p', null, 'Abre este mismo panel en el navegador del celular, dentro del WiFi del local.'),
  );
  mobileCard.append(mobileHead);

  const mobileRow = el('div', 'cfg-grid');
  const mobileStateLabel = el('label', 'field');
  mobileStateLabel.append(el('span', null, 'Acceso desde la red'));
  const mobileState = el('select', 'input cfg-select');
  for (const [value, label] of [['1', 'Habilitado (red local)'], ['0', 'Solo esta PC']]) {
    const option = el('option', null, label);
    option.value = value;
    mobileState.appendChild(option);
  }
  mobileStateLabel.append(mobileState);
  mobileStateLabel.append(el('small', 'muted', 'Al habilitarlo, el administrador escucha en la red. Requiere reiniciar el administrador.'));

  const mobileBaseLabel = el('label', 'field');
  mobileBaseLabel.append(el('span', null, 'URL base del panel (opcional)'));
  const mobileBase = el('input', 'input');
  mobileBase.type = 'text';
  mobileBase.id = 'cfg-net-base';
  mobileBase.placeholder = 'https://panel.milocal.com';
  mobileBase.autocomplete = 'off';
  mobileBaseLabel.append(mobileBase);
  const mobileBaseHint = el('small', 'muted', 'Si usás dominio o VPN, escribí la dirección base. Ej: panel.local, 192.168.0.92:8765 o https://panel.midominio.com');
  mobileBaseLabel.append(mobileBaseHint);

  mobileRow.append(mobileStateLabel, mobileBaseLabel);
  mobileCard.append(mobileRow);

  const mobileUrlLabel = el('label', 'field cfg-field--full');
  mobileUrlLabel.append(el('span', null, 'Enlace para el celular'));
  const mobileUrl = el('input', 'input');
  mobileUrl.type = 'text';
  mobileUrl.id = 'cfg-net-link';
  mobileUrl.readOnly = true;
  mobileUrl.placeholder = 'Se calcula al habilitar el acceso';
  mobileUrlLabel.append(mobileUrl);
  mobileCard.append(mobileUrlLabel);

  const mobileActions = el('div', 'cfg-actions');
  const mobileSave = el('button', 'btn btn--primary', 'Aplicar');
  mobileSave.type = 'button';
  const mobileCopy = el('button', 'btn', 'Copiar enlace');
  mobileCopy.type = 'button';
  const mobileReset = el('button', 'btn', 'Usar red local');
  mobileReset.type = 'button';
  const mobileProbe = el('button', 'btn', 'Probar enlace');
  mobileProbe.type = 'button';
  const mobileFirewall = el('button', 'btn', 'Abrir puertos del firewall');
  mobileFirewall.type = 'button';
  mobileFirewall.title = 'Abre 8060, 34290 (UDP), 10099, 8765 y 9987 en el firewall de Windows';
  const mobileStatus = el('span', 'muted', '');
  mobileStatus.id = 'cfg-net-status';
  mobileActions.append(mobileSave, mobileCopy, mobileReset, mobileProbe, mobileFirewall, mobileStatus);
  mobileCard.append(mobileActions);
  mobileCard.append(el('p', 'muted', 'Ojo: el panel queda accesible para cualquiera que tenga el enlace con token. Para usarlo fuera del local, hacelo por VPN o HTTPS.'));

  mobileFirewall.addEventListener('click', async () => {
    mobileStatus.textContent = 'Pidiendo permisos…';
    try {
      const res = await fetch('/hostz/firewall', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      mobileStatus.textContent = res.ok
        ? 'Listo: aceptá el aviso de Windows para abrir los puertos.'
        : (data.detail || 'No se pudo abrir el firewall.');
    } catch (err) {
      mobileStatus.textContent = 'No se pudo abrir el firewall: ' + err.message;
    }
  });

  root.append(mobileCard);

  let baseEdited = false;

  // Normaliza la URL base: agrega esquema y quita la barra final.
  function normalizeBase(raw) {
    let value = String(raw || '').trim();
    if (!value) return { ok: true, value: '' };
    if (/\s/.test(value)) return { ok: false, value: '', error: 'La URL no puede tener espacios.' };
    if (!/^https?:\/\//i.test(value)) {
      const local = /^(localhost|127\.0\.0\.1|\d{1,3}(\.\d{1,3}){3}|([\w-]+\.)+local)(:\d+)?(\/|$)/i.test(value);
      value = (local ? 'http://' : 'https://') + value;
    }
    try {
      const url = new URL(value);
      if (!url.hostname || !url.hostname.includes('.')) {
        if (url.hostname !== 'localhost') return { ok: false, value: '', error: 'Falta un dominio o IP válida.' };
      }
      url.search = '';
      url.hash = '';
      return { ok: true, value: url.toString().replace(/\/$/, '') };
    } catch {
      return { ok: false, value: '', error: 'La URL no es válida.' };
    }
  }

  function localBase(info) {
    const port = info && info.port && info.port !== 80 ? `:${info.port}` : (info && info.port ? `:${info.port}` : '');
    const ip = (info && info.ip) || window.location.hostname || '127.0.0.1';
    return `http://${ip}${port}`;
  }

  function buildLink(base, token) {
    const clean = String(base || '').replace(/\/$/, '');
    return clean ? `${clean}/?t=${token || ''}` : '';
  }

  async function readLan() {
    try { return await fetch('/hostz/lan').then((r) => r.json()); } catch { return null; }
  }

  async function refreshLink() {
    const info = await readLan();
    let token = '';
    try {
      token = sessionStorage.getItem('host_token') || '';
    } catch { token = ''; }
    if (!token) token = new URLSearchParams(window.location.search).get('t') || '';
    if (info && info.token) token = info.token;

    const parsed = normalizeBase(mobileBase.value);
    if (!parsed.ok) {
      mobileUrl.value = '';
      mobileStatus.textContent = parsed.error;
      mobileStatus.style.color = 'var(--danger, #ff6b6b)';
      return;
    }
    mobileStatus.style.color = '';
    const base = parsed.value || localBase(info);
    if (!mobileBase.value.trim() && info) mobileBase.placeholder = localBase(info);
    if (info) mobileState.value = info.lan ? '1' : '0';
    mobileUrl.value = buildLink(base, token);
    mobileStatus.textContent = parsed.value ? 'URL personalizada' : 'Red local';
  }

  async function loadMobilePanel() {
    const info = await readLan();
    if (info) {
      mobileState.value = info.lan ? '1' : '0';
      if (!baseEdited) mobileBase.value = info.public_url || '';
      if (!info.lan) mobileStatus.textContent = 'Solo local';
    }
    await refreshLink();
  }

  mobileBase.addEventListener('input', () => {
    baseEdited = true;
    void refreshLink();
  });

  mobileReset.addEventListener('click', async () => {
    baseEdited = false;
    mobileBase.value = '';
    await refreshLink();
    mobileStatus.textContent = `Red local: ${mobileUrl.value}`;
  });

  mobileSave.addEventListener('click', async () => {
    const parsed = normalizeBase(mobileBase.value);
    if (!parsed.ok) {
      mobileStatus.textContent = parsed.error;
      return;
    }
    mobileSave.disabled = true;
    try {
      const enabled = mobileState.value === '1';
      await fetch('/hostz/lan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, public_url: parsed.value }),
      });
      mobileBase.value = parsed.value;
      await refreshLink();
      mobileStatus.textContent = enabled
        ? 'Guardado. Reiniciá el administrador si cambiaste el acceso desde la red.'
        : 'Guardado. Reiniciá el administrador para cerrar el acceso.';
    } catch (err) {
      mobileStatus.textContent = `No se pudo guardar: ${err.message}`;
    } finally {
      mobileSave.disabled = false;
    }
  });

  mobileProbe.addEventListener('click', async () => {
    const parsed = normalizeBase(mobileBase.value);
    if (!parsed.ok) {
      mobileStatus.textContent = parsed.error;
      return;
    }
    const url = mobileUrl.value || '';
    if (!url) {
      mobileStatus.textContent = 'Primero configurá una URL o habilitá la red local.';
      return;
    }
    mobileStatus.textContent = 'Probando…';
    try {
      const res = await fetch(`/hostz/check?url=${encodeURIComponent(url)}`).then((r) => r.json());
      mobileStatus.textContent = res.ok
        ? `Responde ${res.status} en ${res.ms} ms`
        : `No responde: ${res.error || res.status}`;
    } catch (err) {
      mobileStatus.textContent = `No se pudo probar: ${err.message}`;
    }
  });

  mobileCopy.addEventListener('click', async () => {
    if (!mobileUrl.value) {
      mobileStatus.textContent = 'Primero configurá una URL válida.';
      return;
    }
    try {
      await navigator.clipboard.writeText(mobileUrl.value);
      mobileCopy.textContent = 'Copiado';
      setTimeout(() => { mobileCopy.textContent = 'Copiar enlace'; }, 1500);
    } catch {
      mobileUrl.select();
    }
  });

  loadMobilePanel();

  const info = el('div', 'cfg-note');
  info.append(
    el('strong', null, 'Importante: '),
    el('span', null,
      'los puertos del cliente (vista previa y monitor) se aplican cuando el cliente se actualice. ' +
      'El puerto del servidor y el beacon se aplican al reiniciar el servidor.'),
  );
  card.append(info);

  root.append(card);

  async function load() {
    status.textContent = '';
    try {
      const cfg = await ctx.api.get('/config/');
      for (const [key, { input, field }] of inputs) {
        const value = cfg && cfg[key] != null && String(cfg[key]).trim() !== '' ? String(cfg[key]) : field.fallback;
        input.value = value;
      }
    } catch (err) {
      status.textContent = `No se pudo leer la configuración: ${err.message}`;
    }
  }


  saveBtn.addEventListener('click', async () => {
    const items = {};
    for (const [key, { input }] of inputs) {
      const value = Number(input.value);
      if (!Number.isInteger(value) || value < 1024 || value > 65535) {
        status.textContent = 'Cada puerto debe ser un número entre 1024 y 65535.';
        return;
      }
      items[key] = String(value);
    }
    saveBtn.disabled = true;
    try {
      await ctx.api.post('/config/bulk', { items });
      status.textContent = 'Guardado. Reiniciá el servidor para aplicarlo.';
    } catch (err) {
      status.textContent = `No se pudo guardar: ${err.message}`;
    } finally {
      saveBtn.disabled = false;
    }
  });

  restartBtn.addEventListener('click', async () => {
    if (!window.confirm('¿Reiniciar el servidor ahora? Los clientes se reconectan solos en unos segundos.')) return;
    restartBtn.disabled = true;
    status.textContent = 'Reiniciando…';
    try {
      const res = await ctx.api.post('/config/system/restart', {});
      status.textContent = (res && res.ok)
        ? 'El servidor se está reiniciando. Esperá unos segundos.'
        : `No se pudo reiniciar: ${(res && res.error) || 'sin detalle'}`;
    } catch (err) {
      status.textContent = `No se pudo reiniciar: ${err.message}`;
    } finally {
      setTimeout(() => { restartBtn.disabled = false; }, 3000);
    }
  });

  await load();

  return () => {
    root.replaceChildren();
  };
}
