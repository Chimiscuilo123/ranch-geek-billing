# Traducciones (es / en / ru) — 100% del catálogo

## Estado
- Catálogo en español: **3.447** entradas (`i18n/es-entradas-todas.json`).
- Traducidas al inglés: **3.447**.
- Traducidas al ruso: **3.447**.

## Pipeline
1. `i18n/traducciones-en.json` / `-ru.json`: diccionario "texto en español" → traducción.
2. `i18n/glosario_auto.py` + `glosario_extra.py` + `glosario_extra2.py`: traducen por glosario
   las entradas que no estaban a mano (acciones, sustantivos, conectores, voseo).
3. `i18n/batch3_cliente.py` y `batch4_admin.py`: lotes traducidos manualmente.
4. `python i18n/build_lang.py`: regenera `ui/lang/{es,en,ru}.js` en el administrador y el cliente.

## Runtime
- `ui/js/i18n-lite.js` aplica el idioma al DOM (textos y placeholder/title/aria-label) con
  coincidencia exacta por Map y observa los cambios de DOM.
- Idioma guardado en `ui_language` (servidor) y en `localStorage` (`rg.lang`).
- Selector: Administrador → Configuración → Apariencia y comportamiento → Idioma de la interfaz.
