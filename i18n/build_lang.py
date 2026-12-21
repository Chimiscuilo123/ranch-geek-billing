# -*- coding: utf-8 -*-
"""Genera los catálogos lang/*.js a partir de la lista completa en español
   y de las traducciones ya cargadas (en/ru).

   - Lee i18n/es-entradas-todas.json (claves en español).
   - Lee i18n/traducciones-en.json y i18n/traducciones-ru.json si existen.
   - Escribe Administrador/ui/lang/{es,en,ru}.js y Cliente/ui/lang/{es,en,ru}.js
   - Reporta cuántas faltan traducir.
"""
import json, pathlib, sys

root = pathlib.Path('.')
out_dir = root / 'i18n'
es_list = json.loads((out_dir / 'es-entradas-todas.json').read_text(encoding='utf-8'))

def load(name):
    p = out_dir / name
    if not p.is_file():
        return {}
    data = json.loads(p.read_text(encoding='utf-8'))
    return data if isinstance(data, dict) else {}

en = load('traducciones-en.json')
ru = load('traducciones-ru.json')

def js(code, name, entries):
    body = json.dumps(entries, ensure_ascii=False, indent=0)
    return ("/* Catálogo de idioma: %s (%s). Clave = texto en español, valor = traducción. */\n"
            "(function () {\n  window.RG_I18N_DATA = window.RG_I18N_DATA || {};\n"
            "  window.RG_I18N_DATA['%s'] = { code: '%s', name: '%s', entries: %s };\n})();\n"
            % (name, code, code, code, name, body))

# unión: lista extraída + todas las claves ya traducidas
all_keys = sorted(set(es_list) | set(en.keys()) | set(ru.keys()))
es_entries = {key: key for key in all_keys}
en_entries = {k: en[k] for k in all_keys if k in en and en[k]}
ru_entries = {k: ru[k] for k in all_keys if k in ru and ru[k]}

for base in (root / 'Administrador' / 'ui', root / 'Cliente' / 'ui'):
    d = base / 'lang'
    d.mkdir(parents=True, exist_ok=True)
    (d / 'es.js').write_text(js('es', 'Español', es_entries), encoding='utf-8')
    (d / 'en.js').write_text(js('en', 'English', en_entries), encoding='utf-8')
    (d / 'ru.js').write_text(js('ru', 'Русский', ru_entries), encoding='utf-8')

print(f'Entradas en español: {len(all_keys)}')
print(f'Traducidas al inglés: {len(en_entries)} ({len(all_keys) - len(en_entries)} pendientes)')
print(f'Traducidas al ruso:   {len(ru_entries)} ({len(all_keys) - len(ru_entries)} pendientes)')
