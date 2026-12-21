// cash_close.js — corte de caja compartido para el cierre de sesión y de la app.
//
// El corte se consulta y se guarda por usuario y por caja/máquina. No se hace
// un cierre global silencioso: siempre muestra el resumen, el fondo, el efectivo
// contado y la diferencia antes de confirmar.

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'style') node.setAttribute('style', value);
    else if (key === 'attrs') {
      for (const [name, val] of Object.entries(value)) {
        if (val !== undefined && val !== null) node.setAttribute(name, String(val));
      }
    } else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else {
      node.setAttribute(key, String(value));
    }
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function registerName(ctx) {
  const cfg = (ctx && ctx.boot && ctx.boot.adminConfig) || {};
  const native = (ctx && ctx.config) || {};
  const value = String(
    cfg.cash_register_name
    || native.cash_register_name
    || cfg.cash_register_sector
    || native.cash_register_sector
    || 'Caja principal'
  ).trim();
  return value || 'Caja principal';
}

function row(label, value, extra = '') {
  return el('div', {
    class: `ven-summary__row ${extra}`.trim(),
    style: 'display:flex;justify-content:space-between;gap:18px;padding:7px 0;border-bottom:1px solid rgba(140,162,210,.13)',
  }, [
    el('span', { text: label, style: 'color:var(--fg-muted);font-size:13px' }),
    el('strong', { class: 'mono', text: value, style: 'font-size:13px' }),
  ]);
}

/**
 * Abre el corte de caja del usuario actual.
 * @returns {Promise<boolean>} true si se registró el corte; false si se canceló.
 */
export async function openCashClose(ctx, { reason = 'manual' } = {}) {
  const user = ctx && ctx.auth && ctx.auth.user;
  if (!user) return true;
  const register = registerName(ctx);
  const operatorName = user.full_name || user.username || 'Usuario';
  const actionLabel = reason === 'close'
    ? 'Cerrar caja y cerrar programa'
    : reason === 'logout'
      ? 'Cerrar caja y salir'
      : 'Confirmar cierre';

  let shift = null;
  try {
    shift = await ctx.api.get('/dashboard/cash-summary', {
      operator_id: user.id,
      register_name: register,
    });
  } catch (err) {
    const msg = (err && err.message) || 'No se pudo consultar el turno.';
    if (ctx.ui && ctx.ui.toast) ctx.ui.toast(msg, 'err');
    return false;
  }

  let shiftState = null;
  try {
    shiftState = await ctx.api.get('/cash/shift');
  } catch { /* turno opcional */ }
  const openingDefault = Math.max(0, Number((shiftState && shiftState.initial_cash) || 0));

  const money = (n) => (ctx.fmt ? ctx.fmt.money(n) : `$${Number(n || 0).toFixed(2)}`);
  const int = (n) => (ctx.fmt ? ctx.fmt.int(n) : String(n ?? 0));
  const totalCash = Number(shift.total_cash || 0);
  const totalCard = Number(shift.total_card || 0);
  const totalSales = Number(shift.total_sales || 0);
  const totalSessions = Number(shift.total_sessions || 0);
  const totalGeneral = Number(shift.total_general || 0);
  const total = Number(shift.total ?? totalCash + totalCard);
  const movements = Number(shift.movements || 0);

  const summary = el('div', {
    style: 'display:flex;flex-direction:column;margin:4px 0 16px;border-top:1px solid rgba(140,162,210,.18)',
  }, [
    row('Movimientos del turno', int(movements)),
    row('Ventas POS', money(totalSales)),
    row('Sesiones de cyber', money(totalSessions)),
    row('Movimientos generales', money(totalGeneral)),
    row('Efectivo al inicio del turno', money(openingDefault)),
    row('Efectivo', money(totalCash)),
    row('Tarjeta', money(totalCard)),
    row('Total del turno', money(total), 'ven-summary__row--total'),
  ]);

  const openingInput = el('input', {
    class: 'input', type: 'number', min: '0', step: '0.01', value: openingDefault ? String(openingDefault) : '0',
    attrs: { inputmode: 'decimal', placeholder: '0.00' },
  });
  const countedInput = el('input', {
    class: 'input', type: 'number', min: '0', step: '0.01', value: '',
    attrs: { inputmode: 'decimal', placeholder: 'Efectivo contado en caja' },
  });
  const diffValue = el('strong', { class: 'mono', text: money(0) });
  const diffRow = el('div', {
    style: 'display:flex;justify-content:space-between;gap:18px;padding:10px 0 4px;color:var(--fg-muted);font-size:13px',
  }, [el('span', { text: 'Diferencia (contado − esperado)' }), diffValue]);
  const notes = el('textarea', {
    class: 'ven-note',
    attrs: { maxlength: 500, placeholder: 'Notas del cierre (opcional): billetes contados, diferencias, observaciones…' },
  });
  const errorEl = el('div', { class: 'ven-form__error', attrs: { role: 'alert' } });

  const updateDifference = () => {
    const opening = Number(openingInput.value || 0);
    const counted = countedInput.value === '' ? null : Number(countedInput.value || 0);
    const expected = opening + totalCash;
    const diff = counted === null ? null : counted - expected;
    diffValue.textContent = diff === null ? '—' : money(diff);
    diffValue.style.color = diff !== null && Math.abs(diff) > 0.009 ? 'var(--danger, #ff6b6b)' : 'var(--success, #22c55e)';
  };
  openingInput.addEventListener('input', updateDifference);
  countedInput.addEventListener('input', updateDifference);

  const form = el('div', { class: 'ven-form' }, [
    el('div', { class: 'ven-form__hint', text: 'Este corte es del usuario y de esta caja. Incluye ventas POS, sesiones de cyber y movimientos generales. Se descuenta lo ya cerrado por este mismo usuario.' }),
    summary,
    el('div', { class: 'ven-close-fields', style: 'display:grid;grid-template-columns:1fr 1fr;gap:12px' }, [
      el('div', { class: 'field' }, [el('label', { text: 'Fondo inicial de caja' }), openingInput]),
      el('div', { class: 'field' }, [el('label', { text: 'Efectivo contado al cerrar' }), countedInput]),
    ]),
    diffRow,
    el('div', { class: 'field' }, [el('label', { text: 'Notas del cierre' }), notes]),
    errorEl,
  ]);

  return new Promise((resolve) => {
    let done = false;
    let modalRef = null;
    const finish = (value) => {
      if (done) return;
      done = true;
      resolve(Boolean(value));
      if (modalRef) modalRef.close();
    };

    modalRef = ctx.ui.modal({
      title: 'Corte de caja antes de salir',
      subtitle: `${operatorName} · ${register} · ${reason === 'close' ? 'cierre del programa' : reason === 'logout' ? 'cierre de sesión' : 'corte manual'}`,
      width: 'min(640px, calc(100vw - 48px))',
      onClose: () => { if (!done) { done = true; resolve(false); } },
      build(body) { body.appendChild(form); updateDifference(); },
      actions: [
        { label: 'Cancelar', kind: 'ghost', onClick: () => finish(false) },
        {
          label: actionLabel,
          kind: 'danger',
          onClick: async () => {
            errorEl.textContent = '';
            const opening = Number(openingInput.value || 0);
            const counted = countedInput.value === '' ? null : Number(countedInput.value || 0);
            try {
              await ctx.api.post('/dashboard/cash-close', {
                operator_id: user.id,
                register_name: register,
                notes: notes.value.trim() || null,
                opening_cash: opening,
                counted_cash: counted,
              });
              try {
                await ctx.api.post('/cash/shift/close', { total });
              } catch { /* el corte ya quedó registrado */ }
              if (ctx.ui && ctx.ui.toast) {
                ctx.ui.toast(`Corte de ${operatorName} registrado en ${register}.`, 'ok');
              }
              finish(true);
            } catch (err) {
              errorEl.textContent = (err && err.message) || 'No se pudo registrar el corte.';
            }
          },
        },
      ],
    });
  });
}
