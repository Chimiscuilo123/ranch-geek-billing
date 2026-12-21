/* Traducciones del menú del jugador. Usa el mismo catálogo de data/idiomas/<idioma>.json */
(function () {
  const I18N = { code: 'es', name: 'Español', entries: {}, ready: false };
  window.CLIENT_I18N = I18N;

  I18N.t = function (text) {
    if (text == null) return '';
    const key = String(text);
    return Object.prototype.hasOwnProperty.call(I18N.entries, key) ? I18N.entries[key] : key;
  };

  let applyTimer = null;
  let observer = null;

  function scheduleApply() {
    if (!I18N.ready) return;
    clearTimeout(applyTimer);
    applyTimer = setTimeout(function () { I18N.apply(document.body); }, 40);
  }

  I18N.startObserver = function () {
    if (observer) return;
    try {
      observer = new MutationObserver(scheduleApply);
      observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['placeholder', 'title', 'aria-label'] });
    } catch (e) { }
  };

  I18N.load = async function (code) {
    const lang = code || I18N.code || 'es';
    try {
      const data = await appApi.getLanguage(lang);
      if (data && data.entries) {
        I18N.code = data.language || lang;
        I18N.name = data.name || lang;
        I18N.entries = data.entries;
        I18N.ready = true;
        I18N.startObserver();
        I18N.apply(document.body);
        return true;
      }
    } catch (e) { }
    return false;
  };

  I18N.apply = function (root) {
    if (!I18N.ready || !root) return;
    const dict = I18N.entries;
    const phraseKeys = Object.keys(dict)
      .filter(function (k) { return k.length >= 4 && /[A-Za-zÁÉÍÓÚáéíóúÑñ]/.test(k); })
      .sort(function (a, b) { return b.length - a.length; });

    const translate = function (text) {
      if (!text) return text;
      const trimmed = text.trim();
      if (!trimmed) return text;
      if (Object.prototype.hasOwnProperty.call(dict, trimmed)) {
        const value = dict[trimmed];
        if (value && value !== trimmed) return text.replace(trimmed, value);
      }
      for (let i = 0; i < phraseKeys.length; i++) {
        const key = phraseKeys[i];
        if (key === trimmed) continue;
        const value = dict[key];
        if (!value || value === key) continue;
        const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp('(^|[^\\p{L}\\p{N}])' + escaped + '(?=$|[^\\p{L}\\p{N}])', 'gu');
        if (re.test(text)) {
          re.lastIndex = 0;
          return text.replace(re, function (m, prefix) { return prefix + value; });
        }
      }
      return text;
    };

    try {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      nodes.forEach(function (node) {
        const tag = node.parentElement && node.parentElement.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE') return;
        const next = translate(node.nodeValue);
        if (next !== node.nodeValue) node.nodeValue = next;
      });
      root.querySelectorAll('[placeholder], [title], [aria-label]').forEach(function (el) {
        ['placeholder', 'title', 'aria-label'].forEach(function (attr) {
          if (el.hasAttribute(attr)) {
            const value = el.getAttribute(attr);
            const next = translate(value);
            if (next !== value) el.setAttribute(attr, next);
          }
        });
      });
    } catch (e) { }
  };
})();
