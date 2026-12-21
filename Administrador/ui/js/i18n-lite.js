/* i18n-lite.js — traductor de la interfaz (es/en/ru).
   Catálogo: window.RG_I18N_DATA[idioma].entries = { "texto en español": "traducción" }.
   Para catálogos grandes usa un Map de coincidencia exacta (rápido); el reemplazo
   por frase solo se activa con catálogos chicos.
   Aplica a todo el DOM (textos + placeholder/title/aria-label) y sigue aplicando
   lo que se dibuja después (MutationObserver). */
(function () {
  var STORAGE_KEY = 'rg.lang';
  var PHRASE_LIMIT = 300;
  var I18N = { code: 'es', entries: {}, ready: false };
  window.RG_I18N = I18N;

  var exact = new Map();
  var phraseKeys = [];
  var timer = null;
  var observer = null;

  I18N.t = function (text) {
    if (text == null) return '';
    var key = String(text);
    if (!I18N.ready) return key;
    var hit = exact.get(key);
    return hit !== undefined ? hit : key;
  };

  function translate(text) {
    if (!text) return text;
    var trimmed = String(text).trim();
    if (!trimmed) return text;
    var direct = exact.get(trimmed);
    if (direct !== undefined) return String(text).replace(trimmed, direct);
    var norm = trimmed.replace(/\s+/g, ' ');
    if (norm !== trimmed) {
      var hitNorm = exact.get(norm);
      if (hitNorm !== undefined) return hitNorm;
    }
    if (!phraseKeys.length) return text;
    for (var i = 0; i < phraseKeys.length; i += 1) {
      var key = phraseKeys[i];
      if (key === trimmed) continue;
      var value = exact.get(key);
      if (!value || value === key) continue;
      var escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      var re = new RegExp('(^|[^\\p{L}\\p{N}])' + escaped + '(?=$|[^\\p{L}\\p{N}])', 'gu');
      if (re.test(text)) {
        re.lastIndex = 0;
        return String(text).replace(re, function (m, prefix) { return prefix + value; });
      }
    }
    return text;
  }

  function scheduleApply() {
    if (!I18N.ready) return;
    clearTimeout(timer);
    timer = setTimeout(function () { I18N.apply(document.body); }, 60);
  }

  I18N.startObserver = function () {
    if (observer) return;
    try {
      observer = new MutationObserver(scheduleApply);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['placeholder', 'title', 'aria-label'],
      });
    } catch (e) { /* sin observer */ }
  };

  function isSkipped(node) {
    try {
      var el = node && node.parentElement;
      if (!el) return false;
      if (el.closest && el.closest('[data-i18n-skip]')) return true;
      if (el.closest && el.closest('[translate="no"]')) return true;
      return false;
    } catch (e) {
      return false;
    }
  }

  I18N.apply = function (root) {
    if (!I18N.ready || !root || !exact.size) return;
    try {
      var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
      var nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (var n = 0; n < nodes.length; n += 1) {
        var node = nodes[n];
        var tag = node.parentElement && node.parentElement.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE') continue;
        if (isSkipped(node)) continue;
        var next = translate(node.nodeValue);
        if (next !== node.nodeValue) node.nodeValue = next;
      }
      root.querySelectorAll('[placeholder], [title], [aria-label]').forEach(function (el) {
        ['placeholder', 'title', 'aria-label'].forEach(function (attr) {
          if (!el.hasAttribute(attr)) return;
          if (isSkipped(el)) return;
          var value = el.getAttribute(attr);
          var nextValue = translate(value);
          if (nextValue !== value) el.setAttribute(attr, nextValue);
        });
      });
    } catch (e) { /* nunca romper la UI */ }
  };

  I18N.set = function (code) {
    var lang = String(code || 'es').toLowerCase();
    if (lang !== 'en' && lang !== 'ru') lang = 'es';
    var data = (window.RG_I18N_DATA || {})[lang] || { entries: {} };
    var entries = data.entries || {};
    exact = new Map();
    Object.keys(entries).forEach(function (key) {
      var value = entries[key];
      if (value && value !== key) exact.set(key, value);
    });
    phraseKeys = [];
    if (exact.size && exact.size <= PHRASE_LIMIT) {
      phraseKeys = Array.from(exact.keys())
        .filter(function (k) { return k.length >= 6; })
        .sort(function (a, b) { return b.length - a.length; });
    }
    I18N.code = lang;
    I18N.entries = entries;
    I18N.ready = true;
    try { localStorage.setItem(STORAGE_KEY, lang); } catch (e) { /* privado */ }
    document.documentElement.setAttribute('lang', lang);
    I18N.startObserver();
    I18N.apply(document.body);
    return lang;
  };

  I18N.stored = function () {
    try { return localStorage.getItem(STORAGE_KEY) || ''; } catch (e) { return ''; }
  };
})();
