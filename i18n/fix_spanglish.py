# -*- coding: utf-8 -*-
"""Corrección del Spanglish: purga traducciones mixtas y traduce bien la pantalla
   Apariencia/Comportamiento (la que se ve en la captura)."""
import json
import pathlib
import re

# ── 1) traducciones correctas de la pantalla Apariencia ────────────────────
P = [
("Apariencia/Comportamiento", "Appearance/Behavior", "Внешний вид/Поведение"),
("Comportamiento del administrador", "Administrator behavior", "Поведение администратора"),
("Elegí qué pasa al cerrar esta ventana o cerrar sesión. Se guarda solo para esta PC.",
 "Choose what happens when you close this window or sign out. Saved for this PC only.",
 "Выберите, что происходит при закрытии окна или выходе. Сохраняется только для этого ПК."),
("Al cerrar la ventana (X)", "When closing the window (X)", "При закрытии окна (X)"),
("Hacer corte de caja y cerrar", "Close the register and exit", "Закрыть кассу и выйти"),
("Minimizar, sin cerrar sesión", "Minimize without signing out", "Свернуть без выхода"),
("Cerrar sin corte", "Exit without register close", "Выйти без закрытия кассы"),
("Al cerrar sesión", "When signing out", "При выходе"),
("Hacer corte de caja antes de salir", "Close the register before exiting", "Закрыть кассу перед выходом"),
("Salir directo, sin corte", "Exit directly, without register close", "Выйти сразу, без закрытия кассы"),
("Si elegís minimizar", "If you choose minimize", "Если выбрать «Свернуть»"),
("A la bandeja del sistema", "To the system tray", "В системный трей"),
("A la barra de tareas", "To the taskbar", "В панель задач"),
("Con un solo empleado, cada corte queda a nombre del usuario actual y su caja; no hay que elegir empleado. Si usás varias personas, cada una conserva su propio corte.",
 "With a single employee, each register close is recorded under the current user and their register; there is no need to pick an employee. If several people use it, each one keeps their own close.",
 "При одном сотруднике каждое закрытие кассы записывается на текущего пользователя и его кассу; выбирать сотрудника не нужно. Если работают несколько человек, у каждого своё закрытие."),
("Guardar comportamiento", "Save behavior", "Сохранить поведение"),
("Tema del cliente", "Client theme", "Тема клиента"),
("Colores y presets del menú de juegos. Se guardan en",
 "Colors and presets for the game menu. Saved in",
 "Цвета и пресеты меню игр. Сохраняются в"),
("Color de acento", "Accent color", "Акцентный цвет"),
("Color secundario", "Secondary color", "Вторичный цвет"),
("Color de fondo", "Background color", "Цвет фона"),
("Tema del administrador", "Administrator theme", "Тема администратора"),
("Misma apariencia para el panel de administración: presets, colores y vista previa.",
 "Same appearance for the admin panel: presets, colors and preview.",
 "То же оформление для панели администратора: пресеты, цвета и предпросмотр."),
("Se aplica al instante y al recargar el administrador.",
 "Applies instantly and when the administrator reloads.",
 "Применяется сразу и при перезагрузке администратора."),
("Idioma de la interfaz", "Interface language", "Язык интерфейса"),
("Se aplica al administrador y al cliente. Español, inglés y ruso.",
 "Applies to the administrator and the client. Spanish, English and Russian.",
 "Применяется к администратору и клиенту. Испанский, английский и русский."),
("Idioma", "Language", "Язык"),
("Idioma del configurador", "Configurator language", "Язык конфигуратора"),
("Idioma del configurador cambiado.", "Configurator language changed.", "Язык конфигуратора изменён."),
("Configuración", "Settings", "Настройки"),
("Ajustes del negocio, catálogo de ventas, textos de la pantalla de bloqueo, usuarios del sistema y configuración del cliente.",
 "Business settings, sales catalog, lock screen texts, system users and client configuration.",
 "Настройки бизнеса, каталог продаж, тексты экрана блокировки, пользователи системы и настройки клиента."),
("Solo lectura", "Read-only", "Только чтение"),
("Actualizar", "Refresh", "Обновить"),
("Reintentar", "Retry", "Повторить"),
("Negocio", "Business", "Бизнес"),
("Ventas", "Sales", "Продажи"),
("Pantalla de bloqueo", "Lock screen", "Экран блокировки"),
("Admin/Cajeros", "Admin/Cashiers", "Админ/Кассиры"),
("Cliente", "Client", "Клиент"),
("Impresión", "Printing", "Печать"),
("Respaldos", "Backups", "Резервные копии"),
("Cargando…", "Loading…", "Загрузка…"),
("Datos del negocio", "Business data", "Данные бизнеса"),
("Se muestran en tickets, comprobantes y en la pantalla de bloqueo del cliente.",
 "Shown on tickets, receipts and the client lock screen.",
 "Показываются в чеках, квитанциях и на экране блокировки клиента."),
("Nombre del negocio", "Business name", "Название бизнеса"),
("Teléfono", "Phone", "Телефон"),
("Moneda", "Currency", "Валюта"),
("Dirección", "Address", "Адрес"),
("Cómo se guarda", "How it is saved", "Как сохраняется"),
("Los cambios se envían al servidor al presionar", "Changes are sent to the server when you press", "Изменения отправляются на сервер при нажатии"),
("Guardar cambios", "Save changes", "Сохранить изменения"),
("Si una clave no existía, se crea con el valor que escribas.", "If a key did not exist, it is created with the value you write.", "Если ключа не было, он создаётся с вашим значением."),
("Los valores se guardan como texto:", "Values are saved as text:", "Значения сохраняются как текст:"),
("El nombre y la dirección del ticket de impresión se editan aparte, en la configuración de impresión.",
 "The print ticket name and address are edited separately, in the printing settings.",
 "Название и адрес в чеке задаются отдельно, в настройках печати."),
("Identidad del local", "Venue identity", "Данные заведения"),
("Estos datos se muestran en el menú del cliente: nombre, sucursal, lema y logo.",
 "This data is shown in the client menu: name, branch, tagline and logo.",
 "Эти данные показываются в меню клиента: название, филиал, слоган и логотип."),
("Nombre del local", "Venue name", "Название заведения"),
("Sucursal", "Branch", "Филиал"),
("Lema / tagline", "Tagline", "Слоган"),
("Logo del local", "Venue logo", "Логотип заведения"),
("Elegir imagen", "Choose image", "Выбрать изображение"),
("Subir imagen", "Upload image", "Загрузить изображение"),
("Quitar", "Remove", "Убрать"),
("PNG, JPG, WEBP o GIF. Se guarda en el servidor y el menú usa la URL.",
 "PNG, JPG, WEBP or GIF. Saved on the server and the menu uses the URL.",
 "PNG, JPG, WEBP или GIF. Сохраняется на сервере, меню использует URL."),
("Este equipo / Caja", "This PC / Register", "Этот ПК / Касса"),
("Definí si esta PC administra el servidor local o si es una caja conectada a otro servidor.",
 "Define whether this PC runs the local server or is a register connected to another server.",
 "Укажите, этот ПК обслуживает локальный сервер или это касса, подключённая к другому серверу."),
("Modo de este equipo", "This PC mode", "Режим этого ПК"),
("Caja conectada a un servidor", "Register connected to a server", "Касса, подключённая к серверу"),
("Nombre de la caja", "Register name", "Имя кассы"),
("Sector / Área", "Sector / Area", "Сектор / Зона"),
("URL del servidor", "Server URL", "URL сервера"),
("Probar conexión", "Test connection", "Проверить соединение"),
("Al guardar, reiniciá el administrador para aplicar el modo caja y el servidor.",
 "After saving, restart the administrator to apply the register mode and server.",
 "После сохранения перезапустите администратор, чтобы применить режим кассы и сервер."),
("Sin cambios", "No changes", "Без изменений"),
("Configuración guardada.", "Settings saved.", "Настройки сохранены."),
("No se pudo guardar.", "Could not save.", "Не удалось сохранить."),
]

# ── 2) palabras/funcionales en español que delatan Spanglish ───────────────
ES_MARKERS = {
    "el", "la", "los", "las", "de", "del", "que", "para", "con", "sin", "un", "una",
    "se", "al", "su", "sus", "este", "esta", "estos", "estas", "se", "le", "les",
    "muy", "más", "mas", "sobre", "entre", "cuando", "hasta", "desde", "ni", "ya",
    "también", "tambien", "aquí", "aqui", "así", "asi", "porque", "aunque", "mientras",
    "hay", "puede", "debe", "ser", "solo", "cada", "todos", "todas", "otro", "otra",
    "cómo", "como", "cuál", "cual", "queda", "quedan", "guarda", "guardan", "aplica",
    "aplican", "cierra", "cerrar", "abre", "abrir", "elige", "elegí", "cambio", "cambios",
    "caja", "cajas", "ventana", "barra", "tareas", "tarea", "color", "acento", "fondo",
    "idioma", "interfaz", "cliente", "clientes", "administrador", "administradores",
    "juego", "juegos", "usuario", "usuarios", "producto", "productos", "estación",
    "estaciones", "saldo", "puntos", "tarifa", "sesión", "sesiones", "tiempo", "costo",
    "total", "nombre", "título", "imagen", "logo", "panel", "menú", "mapa", "zona",
    "pared", "mueble", "capa", "regla", "reglas", "nivel", "niveles", "premio",
    "promoción", "promociones", "reporte", "reportes", "venta", "ventas", "impresora",
    "papel", "página", "páginas", "equipo", "servidor", "conexión", "red", "rango",
    "fecha", "hora", "día", "días", "semana", "mes", "año", "años", "minuto", "minutos",
    "segundo", "segundos", "archivo", "carpeta", "ruta", "texto", "descripción",
    "etiqueta", "categoría", "código", "nota", "estado", "acción", "acciones", "opción",
    "opciones", "detalle", "historial", "resumen", "lista", "tabla", "fila", "columna",
    "campo", "valor", "mínimo", "máximo", "límite", "permiso", "permisos", "rol",
    "turno", "operador", "mostrador", "recepción", "tema", "apariencia", "comportamiento",
    "notificación", "notificaciones", "cafetería", "inventario", "proveedor", "descuento",
    "membresía", "seleccioná", "agregá", "configurá", "guardá", "escribí", "poné",
    "soltá", "esperá", "marcá", "tocá", "probá", "buscá", "usá", "abrí", "cerrá",
    "activá", "desactivá", "asigná", "esquivá", "revisá", "completá", "elegí",
    "cuando", "tiene", "tienen", "hace", "hacen", "pueden", "deben", "esto", "eso",
    "aquello", "aquella", "según", "segun", "tras", "mediante", "durante", "además",
    "ademas", "entonces", "luego", "después", "despues", "antes", "siempre", "nunca",
}
# palabras que existen igual en inglés (no delatan nada)
SHARED = {
    "panel", "color", "total", "bonus", "logo", "imagen", "menu", "admin", "cliente",
    "server", "servidor", "error", "status", "estado", "normal", "visible", "manual",
    "metal", "hospital", "animal", "hotel", "radar", "video", "audio", "media", "stock",
    "chat", "sprint", "tags", "tag", "staff", "web", "internet", "chat", "ticket",
    "tickets", "premium", "smart", "windows", "linux", "android", "gamer", "gaming",
    "zoom", "snap", "default", "input", "output", "user", "users", "login", "logout",
}


def looks_spanglish(es: str, tr: str, lang: str) -> bool:
    if not tr or tr == es:
        return False
    words = re.findall(r"[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+", tr)
    if not words:
        return False
    left = [w for w in words if w.lower() in ES_MARKERS and w.lower() not in SHARED]
    if lang == "en":
        return len(left) >= 1
    # ruso: si quedan palabras latinas en español mezcladas con cirílico
    cyrillic = sum(1 for ch in tr if "\u0400" <= ch <= "\u04FF")
    if cyrillic and left:
        return True
    return False


def main() -> None:
    root = pathlib.Path("i18n")
    en_path = root / "traducciones-en.json"
    ru_path = root / "traducciones-ru.json"
    es_list = set(json.loads((root / "es-entradas-todas.json").read_text(encoding="utf-8")))
    en = json.loads(en_path.read_text(encoding="utf-8"))
    ru = json.loads(ru_path.read_text(encoding="utf-8"))

    # 1) corregir a mano la pantalla de Apariencia
    for es, t_en, t_ru in P:
        en[es] = t_en
        ru[es] = t_ru
        es_list.add(es)

    # 2) purgar traducciones "spanglish" (mejor español que texto mezclado)
    purged_en = purged_ru = 0
    for key in list(en.keys()):
        if key in es_list and looks_spanglish(key, en[key], "en"):
            if not any(key == p[0] for p in P):
                en.pop(key, None)
                purged_en += 1
    for key in list(ru.keys()):
        if key in es_list and looks_spanglish(key, ru[key], "ru"):
            if not any(key == p[0] for p in P):
                ru.pop(key, None)
                purged_ru += 1

    en_path.write_text(json.dumps(en, ensure_ascii=False, indent=1), encoding="utf-8")
    ru_path.write_text(json.dumps(ru, ensure_ascii=False, indent=1), encoding="utf-8")
    missing = [s for s in es_list if s not in en or s not in ru]
    print(f"purgadas EN {purged_en} | purgadas RU {purged_ru} | quedan sin traducir: {len(missing)}")
    for s in missing[:15]:
        print("  -", s)


if __name__ == "__main__":
    main()
