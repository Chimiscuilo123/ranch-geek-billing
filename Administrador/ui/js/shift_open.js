// shift_open.js — apertura de turno con efectivo inicial.
// Se muestra al iniciar sesión si no hay turno abierto, para que el corte
// posterior tenga el "efectivo al inicio" ya registrado.

const STYLE_ID = 'shift-open-css';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

async function ensureCss() {
  if (document.getElementById(STYLE_ID)) return;
  const link = document.createElement('link');
  link.id = STYLE_ID;
  link.rel = 'stylesheet';
  link.href = 'css/shift_open.css';
  document.head.appendChild(link);
}

function fmtMoney(ctx, value) {
  const n = Number(value) || 0;
  return ctx && ctx.fmt ? ctx.fmt.money(n) : `$${n.toFixed(2)}`;
}

function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('es-MX', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export async function maybeOpenShift(ctx) {
  let state = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      state = await ctx.api.get('/cash/shift');
      break;
    } catch {
      // El servidor puede estar arrancando: reintentar antes de rendirse.
      if (attempt === 3) return;
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
  }
  if (!state || state.open) return;
  await ensureCss();

  const initial = Number(state.initial_cash || 0);
  const lastClose = state.last_close_at ? fmtDate(state.last_close_at) : '';
  const lastTotal = Number(state.last_total || 0);

  const amount = el('input', 'shift-amount__input');
  amount.type = 'number';
  amount.min = '0';
  amount.step = '0.01';
  amount.inputMode = 'decimal';
  amount.value = initial ? String(initial) : '';

  const amountBox = el('label', 'shift-amount');
  amountBox.append(el('span', 'shift-amount__label', 'Efectivo en caja al inicio'), amount);

  const chips = el('div', 'shift-chips');
  for (const value of [200, 500, 1000, 2000]) {
    const chip = el('button', 'shift-chip', ctx.fmt ? ctx.fmt.money(value) : `$${value}`);
    chip.type = 'button';
    chip.addEventListener('click', () => {
      amount.value = String(value);
      amount.focus();
      const end = amount.value.length;
      try { amount.setSelectionRange(end, end); } catch { /* input numérico */ }
    });
    chips.appendChild(chip);
  }

  const info = el('p', 'shift-info');
  info.textContent = lastClose
    ? `Último corte: ${fmtMoney(ctx, lastTotal)} el ${lastClose}.`
    : 'Todavía no hay cortes registrados.';

  const body = el('div', 'shift-body');
  body.append(
    el('p', 'shift-lead', 'Registrá con cuánto arranca la caja. El corte lo toma como base automáticamente.'),
    amountBox,
    chips,
    info,
    el('p', 'shift-hint', 'Podés cambiarlo después en el corte, pero así no se te olvida.'),
  );

  const openBtn = el('button', 'btn btn--primary shift-open', 'Abrir turno');
  openBtn.type = 'button';
  const laterBtn = el('button', 'btn', 'Después');
  laterBtn.type = 'button';

  let register = '';
  try {
    const cfg = await ctx.api.get('/config/');
    register = String((cfg && cfg.cash_register_name) || '').trim();
  } catch { /* sin config */ }

  const ref = ctx.ui.modal({
    title: 'Abrir turno',
    subtitle: register ? `Caja: ${register}` : 'Caja',
    width: '460px',
    build: (host) => {
      host.appendChild(body);
      // Los clics internos no deben llegar al fondo del modal.
      body.addEventListener('click', (ev) => ev.stopPropagation());
      return { close: () => {} };
    },
    actions: [
      {
        label: 'Después',
        onClick: (close) => { if (typeof close === 'function') close(); return true; },
      },
      {
        label: 'Abrir turno',
        primary: true,
        onClick: async (close) => {
          const value = Math.max(0, Number(amount.value) || 0);
          try {
            await ctx.api.post('/cash/shift/open', { initial_cash: value, register_name: register });
            if (ctx.ui && ctx.ui.toast) ctx.ui.toast(`Turno abierto con ${fmtMoney(ctx, value)} en caja`, 'ok');
            if (typeof close === 'function') close();
            return true;
          } catch (err) {
            if (ctx.ui && ctx.ui.toast) ctx.ui.toast(`No se pudo abrir el turno: ${err.message}`, 'err');
            return false;
          }
        },
      },
    ],
  });

  // El botón de apertura va en verde (el modal sólo conoce primary/danger).
  try {
    const btn = [...ref.foot.querySelectorAll('button')].find((b) => b.textContent === 'Abrir turno');
    if (btn) btn.classList.add('shift-open');
  } catch { /* sin pie */ }
  // Sin select-all: al abrir, el cursor va al final para poder editar/borrar
  // sin que el primer clic o Backspace borre todo el monto.
  setTimeout(() => {
    amount.focus();
    const end = amount.value.length;
    try { amount.setSelectionRange(end, end); } catch { /* input numérico */ }
  }, 60);
}
