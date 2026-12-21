// login.js — ingreso al panel. En modo demo acepta cualquier credencial.

export const id = 'login';

export async function mount(root, ctx) {
  const form = root.querySelector('#lg-form');
  const userEl = root.querySelector('#lg-user');
  const passEl = root.querySelector('#lg-pass');
  const btn = root.querySelector('#lg-submit');
  const errEl = root.querySelector('#lg-error');
  const card = root.querySelector('.adm-login__card');
  const connDot = root.querySelector('#lg-conn-dot');
  const connText = root.querySelector('#lg-conn-text');
  const hint = root.querySelector('#lg-hint');

  let busy = false;
  const cleanups = [];

  const showError = (msg) => {
    errEl.textContent = msg || '';
    if (!msg) return;
    card.classList.remove('adm-login__card--shake');
    void card.offsetWidth;            // reinicia la animación
    card.classList.add('adm-login__card--shake');
  };

  // Estado de conexión (en demo no tiene sentido asustar al usuario)
  const setConn = (state, text) => {
    if (!connDot) return;
    connDot.className = 'dot';
    if (state === 'ok') connDot.classList.add('dot--ok');
    else if (state === 'warn') connDot.classList.add('dot--warn');
    else if (state === 'err') connDot.classList.add('dot--err');
    connText.textContent = text;
  };

  if (ctx.isDemo()) {
    setConn('warn', 'Modo demo');
    hint.textContent = 'Cualquier usuario y contraseña';
    if (userEl && !userEl.value) userEl.value = 'admin';
    if (passEl && !passEl.value) passEl.value = 'demo';
  } else {
    try {
      await ctx.api.get('/health', undefined, { timeoutMs: 3500 });
      setConn('ok', 'Servidor conectado');
    } catch {
      setConn('warn', 'Servidor iniciando…');
      showError('El servidor está iniciando; la pantalla sigue disponible.');
    }
    hint.textContent = '';
  }

  const onSubmit = async (ev) => {
    ev.preventDefault();
    if (busy) return;
    const username = (userEl.value || '').trim();
    const password = passEl.value || '';
    if (!username) { showError('Ingresá tu usuario.'); userEl.focus(); return; }
    if (!password) { showError('Ingresá tu contraseña.'); passEl.focus(); return; }

    busy = true;
    btn.disabled = true;
    btn.textContent = 'Ingresando…';
    showError('');
    try {
      const user = await ctx.auth.login(username, password);
      if (!user || !user.username) throw new Error('Respuesta inválida del servidor');
      if (typeof ctx.loadAdminPreferences === 'function') await ctx.loadAdminPreferences();
      const home = ctx.home();
      if (home === 'login') {
        throw new Error('Tu usuario no tiene ninguna sección habilitada.');
      }
      await ctx.ui.screen(home);
    } catch (err) {
      const msg = err && err.status === 401
        ? 'Usuario o contraseña incorrectos.'
        : (err && err.message) || 'No se pudo ingresar.';
      showError(msg);
      passEl.value = '';
      passEl.focus();
    } finally {
      busy = false;
      btn.disabled = false;
      btn.textContent = 'Ingresar';
    }
  };

  form.addEventListener('submit', onSubmit);
  cleanups.push(() => form.removeEventListener('submit', onSubmit));

  return function cleanup() {
    for (const fn of cleanups) { try { fn(); } catch { /* noop */ } }
    cleanups.length = 0;
  };
}
