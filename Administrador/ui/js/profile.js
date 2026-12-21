// profile.js — "Mi perfil": foto, datos y contraseña del usuario conectado.

const STYLE_ID = 'profile-css';
const AVATAR_KEY = 'adm_avatar_url';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function ensureCss() {
  if (document.getElementById(STYLE_ID)) return;
  const link = document.createElement('link');
  link.id = STYLE_ID;
  link.rel = 'stylesheet';
  link.href = 'css/profile.css';
  document.head.appendChild(link);
}

function sessionToken() {
  try { return sessionStorage.getItem('host_token') || ''; } catch { return ''; }
}

function headers(extra = {}) {
  const h = { 'X-Host-Token': sessionToken() };
  const uid = localStorage.getItem('adm_user_id') || '';
  if (uid) h['X-User-Id'] = uid;
  return { ...h, ...extra };
}

function avatarUrl(user, bust = '') {
  if (!user || !user.id) return '';
  return `/api/users/${user.id}/avatar${bust ? `?v=${bust}` : ''}`;
}

function paintAvatar(img, initialsEl, user, bust = '') {
  const url = avatarUrl(user, bust);
  if (!img || !initialsEl) return;
  img.onerror = () => { img.style.display = 'none'; initialsEl.style.display = 'grid'; };
  img.onload = () => { img.style.display = 'block'; initialsEl.style.display = 'none'; };
  img.src = url;
}

export function refreshSidebarAvatar() {
  const box = document.getElementById('adm-user-avatar');
  if (!box) return;
  let stored = '';
  try { stored = localStorage.getItem(AVATAR_KEY) || ''; } catch { stored = ''; }
  if (!stored) return;
  const img = document.createElement('img');
  img.alt = '';
  img.src = stored;
  box.replaceChildren(img);
  box.classList.add('adm-user__avatar--image');
}

export async function openProfile(ctx) {
  const user = ctx.auth && ctx.auth.user;
  if (!user) {
    if (ctx.ui && ctx.ui.toast) ctx.ui.toast('Iniciá sesión para editar tu perfil.', 'warn');
    return;
  }
  await ensureCss();

  const avatarWrap = el('div', 'pf-avatar');
  const avatarImg = el('img', 'pf-avatar__img');
  avatarImg.alt = 'Foto de perfil';
  const avatarInitials = el('span', 'pf-avatar__initials', (user.full_name || user.username || '?').slice(0, 1).toUpperCase());
  avatarWrap.append(avatarImg, avatarInitials);
  paintAvatar(avatarImg, avatarInitials, user, String(Date.now()));

  const fileInput = el('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/png,image/jpeg,image/webp,image/gif';
  fileInput.hidden = true;

  const pickBtn = el('button', 'btn btn--sm', 'Cambiar foto');
  pickBtn.type = 'button';
  const removeBtn = el('button', 'btn btn--sm btn--ghost', 'Quitar foto');
  removeBtn.type = 'button';

  const avatarActions = el('div', 'pf-avatar__actions');
  avatarActions.append(pickBtn, removeBtn, fileInput);

  const nameInput = el('input', 'input');
  nameInput.type = 'text';
  nameInput.value = user.full_name || '';
  nameInput.placeholder = 'Tu nombre y apellido';
  nameInput.maxLength = 80;

  const userInput = el('input', 'input');
  userInput.type = 'text';
  userInput.value = user.username || '';
  userInput.readOnly = true;

  const emailInput = el('input', 'input');
  emailInput.type = 'email';
  emailInput.value = user.email || '';
  emailInput.placeholder = 'correo@ejemplo.com';

  const phoneInput = el('input', 'input');
  phoneInput.type = 'tel';
  phoneInput.value = user.phone || '';
  phoneInput.placeholder = '55 1234 5678';

  const passInput = el('input', 'input');
  passInput.type = 'password';
  passInput.autocomplete = 'new-password';
  passInput.placeholder = 'Dejar vacío para no cambiarla';

  const pass2Input = el('input', 'input');
  pass2Input.type = 'password';
  pass2Input.autocomplete = 'new-password';
  pass2Input.placeholder = 'Repetir la nueva contraseña';

  const status = el('span', 'pf-status', '');
  const body = el('div', 'pf-body');
  body.append(
    el('div', 'pf-head'),
    avatarWrap,
    avatarActions,
  );
  body.querySelector('.pf-head').append(
    el('strong', null, user.full_name || user.username || 'Mi perfil'),
    el('span', null, `${user.role || 'ADMIN'} · ${user.username || ''}`),
  );

  const grid = el('div', 'pf-grid');
  const field = (label, input, extra) => {
    const wrap = el('label', 'field');
    wrap.append(el('span', null, label), input);
    if (extra) wrap.append(extra);
    return wrap;
  };
  grid.append(
    field('Nombre completo', nameInput),
    field('Usuario', userInput),
    field('Correo', emailInput),
    field('Teléfono', phoneInput),
    field('Nueva contraseña', passInput),
    field('Repetir contraseña', pass2Input),
  );
  body.append(grid, status);

  async function upload(file) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      status.textContent = 'La imagen supera los 5 MB.';
      return;
    }
    status.textContent = 'Subiendo foto…';
    const form = new FormData();
    form.append('file', file);
    try {
      const resp = await fetch('/api/users/me/avatar', { method: 'POST', headers: headers(), body: form });
      if (!resp.ok) throw new Error((await resp.json()).detail || `Error ${resp.status}`);
      const data = await resp.json();
      paintAvatar(avatarImg, avatarInitials, user, String(Date.now()));
      try { localStorage.setItem(AVATAR_KEY, data.avatar_url); } catch { /* privado */ }
      refreshSidebarAvatar();
      status.textContent = 'Foto actualizada.';
    } catch (err) {
      status.textContent = `No se pudo subir la foto: ${err.message}`;
    }
  }

  pickBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => upload(fileInput.files && fileInput.files[0]));

  removeBtn.addEventListener('click', async () => {
    status.textContent = 'Quitando foto…';
    try {
      const resp = await fetch('/api/users/me/avatar', { method: 'DELETE', headers: headers() });
      if (!resp.ok) throw new Error(`Error ${resp.status}`);
      avatarImg.style.display = 'none';
      avatarInitials.style.display = 'grid';
      try { localStorage.removeItem(AVATAR_KEY); } catch { /* privado */ }
      const box = document.getElementById('adm-user-avatar');
      if (box) {
        box.classList.remove('adm-user__avatar--image');
        box.textContent = (user.full_name || user.username || '?').slice(0, 1).toUpperCase();
      }
      status.textContent = 'Foto quitada.';
    } catch (err) {
      status.textContent = `No se pudo quitar: ${err.message}`;
    }
  });

  ctx.ui.modal({
    title: 'Mi perfil',
    subtitle: 'Tu foto, tus datos y tu contraseña',
    width: 'min(560px, calc(100vw - 32px))',
    build(host) {
      host.appendChild(body);
    },
    actions: [
      {
        label: 'Cancelar',
        onClick: (close) => { if (typeof close === 'function') close(); return true; },
      },
      {
        label: 'Guardar cambios',
        kind: 'primary',
        onClick: async (close) => {
          const password = passInput.value;
          if (password && password.length < 6) {
            status.textContent = 'La contraseña debe tener al menos 6 caracteres.';
            return false;
          }
          if (password && password !== pass2Input.value) {
            status.textContent = 'Las contraseñas no coinciden.';
            return false;
          }
          status.textContent = 'Guardando…';
          try {
            const payload = {
              full_name: nameInput.value.trim(),
              email: emailInput.value.trim(),
              phone: phoneInput.value.trim(),
            };
            if (password) payload.password = password;
            const resp = await fetch('/api/users/me/profile', {
              method: 'PUT',
              headers: headers({ 'Content-Type': 'application/json' }),
              body: JSON.stringify(payload),
            });
            const data = await resp.json();
            if (!resp.ok) throw new Error(data.detail || `Error ${resp.status}`);
            const updated = { ...user, ...(data.user || {}) };
            ctx.auth.setUser(updated);
            if (typeof ctx.refreshChrome === 'function') ctx.refreshChrome();
            if (ctx.ui && ctx.ui.toast) ctx.ui.toast('Perfil actualizado.', 'ok');
            if (typeof close === 'function') close();
            return true;
          } catch (err) {
            status.textContent = `No se pudo guardar: ${err.message}`;
            return false;
          }
        },
      },
    ],
  });
}
