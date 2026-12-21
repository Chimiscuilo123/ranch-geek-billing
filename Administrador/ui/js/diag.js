/* Reporter de errores de la interfaz del administrador.
   Manda los errores de JS al host y quedan en el log, así se puede ver por qué
   una sección no se dibuja (antes solo se veía una pestaña vacía). */
(function () {
  function token() {
    try {
      var q = new URLSearchParams(location.search).get('t');
      if (q) return q;
      var m = (location.hash || '').match(/[?&]t=([^&]+)/);
      if (m) return decodeURIComponent(m[1]);
      return sessionStorage.getItem('rgHostToken') || '';
    } catch (e) {
      return '';
    }
  }

  function send(kind, msg) {
    try {
      var t = token();
      var url = '/api/ui-log' + (t ? '?t=' + encodeURIComponent(t) : '');
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: kind, msg: String(msg).slice(0, 2000), href: location.href })
      }).catch(function () {});
    } catch (e) { /* nunca romper la UI por el reporter */ }
  }

  window.addEventListener('error', function (e) {
    var el = e && e.target;
    if (el && el.tagName) {
      send('recurso', el.tagName + ' ' + (el.src || el.href || ''));
      return;
    }
    send('error', (e.message || '') + ' @ ' + (e.filename || '') + ':' + (e.lineno || 0) + ':' + (e.colno || 0));
  }, true);

  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    send('promesa', (r && (r.stack || r.message)) || String(r));
  });
})();
