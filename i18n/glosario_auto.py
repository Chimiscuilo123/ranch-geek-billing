# -*- coding: utf-8 -*-
"""Genera traducciones en/ru por glosario para las entradas que faltan.

Estrategia:
  1. Frases completas ya traducidas a mano (traducciones-en/ru.json) tienen prioridad.
  2. Frases multi-palabra del glosario (locuciones) se reemplazan primero.
  3. El resto se traduce palabra por palabra con el glosario.
  4. Si la frase queda con demasiadas palabras sin traducir, se deja en español
     (para no generar texto incomprensible).

Resultado: se agregan a i18n/traducciones-en.json y -ru.json las nuevas entradas.
"""
import json
import pathlib
import re

# ── glosario: español → (inglés, ruso) ──────────────────────────────────────
G = {
    # acciones
    "mostrar": ("show", "показать"), "ocultar": ("hide", "скрыть"),
    "agregar": ("add", "добавить"), "añadir": ("add", "добавить"),
    "quitar": ("remove", "убрать"), "eliminar": ("delete", "удалить"),
    "guardar": ("save", "сохранить"), "cancelar": ("cancel", "отмена"),
    "crear": ("create", "создать"), "editar": ("edit", "изменить"),
    "abrir": ("open", "открыть"), "cerrar": ("close", "закрыть"),
    "buscar": ("search", "поиск"), "filtrar": ("filter", "фильтр"),
    "activar": ("enable", "включить"), "desactivar": ("disable", "отключить"),
    "reiniciar": ("restart", "перезагрузить"), "asignar": ("assign", "назначить"),
    "mover": ("move", "переместить"), "copiar": ("copy", "копировать"),
    "exportar": ("export", "экспорт"), "importar": ("import", "импорт"),
    "cargar": ("load", "загрузить"), "subir": ("upload", "загрузить"),
    "descargar": ("download", "скачать"), "aplicar": ("apply", "применить"),
    "restablecer": ("reset", "сбросить"), "seleccionar": ("select", "выбрать"),
    "elegir": ("choose", "выбрать"), "probar": ("test", "проверить"),
    "verificar": ("verify", "проверить"), "confirmar": ("confirm", "подтвердить"),
    "pagar": ("pay", "оплатить"), "cobrar": ("charge", "оплатить"),
    "iniciar": ("start", "начать"), "finalizar": ("finish", "завершить"),
    "pausar": ("pause", "пауза"), "reanudar": ("resume", "возобновить"),
    "imprimir": ("print", "печатать"), "actualizar": ("refresh", "обновить"),
    "recargar": ("reload", "перезагрузить"), "volver": ("back", "назад"),
    "continuar": ("continue", "продолжить"), "salir": ("exit", "выйти"),
    "entrar": ("enter", "войти"), "usar": ("use", "использовать"),
    "configurar": ("configure", "настроить"), "registrar": ("register", "зарегистрировать"),
    "duplicar": ("duplicate", "дублировать"), "bloquear": ("lock", "заблокировать"),
    "desbloquear": ("unlock", "разблокировать"), "limpiar": ("clear", "очистить"),
    "calcular": ("calculate", "рассчитать"), "redondear": ("round", "округлить"),
    "dividir": ("split", "разделить"), "unir": ("join", "объединить"),
    "rotar": ("rotate", "повернуть"), "escalar": ("scale", "масштабировать"),
    "centrar": ("center", "центрировать"), "distribuir": ("distribute", "распределить"),
    "revisar": ("check", "проверить"), "enviar": ("send", "отправить"),
    # sustantivos
    "estación": ("station", "станция"), "estaciones": ("stations", "станции"),
    "cliente": ("client", "клиент"), "clientes": ("clients", "клиенты"),
    "usuario": ("user", "пользователь"), "usuarios": ("users", "пользователи"),
    "contraseña": ("password", "пароль"), "saldo": ("balance", "баланс"),
    "puntos": ("points", "баллы"), "tarifa": ("rate", "тариф"),
    "sesión": ("session", "сессия"), "tiempo": ("time", "время"),
    "costo": ("cost", "стоимость"), "precio": ("price", "цена"),
    "total": ("total", "итого"), "subtotal": ("subtotal", "подытог"),
    "producto": ("product", "товар"), "productos": ("products", "товары"),
    "cantidad": ("quantity", "количество"), "importe": ("amount", "сумма"),
    "monto": ("amount", "сумма"), "descuento": ("discount", "скидка"),
    "impuesto": ("tax", "налог"), "cambio": ("change", "сдача"),
    "imagen": ("image", "изображение"), "imágenes": ("images", "изображения"),
    "logo": ("logo", "логотип"), "color": ("color", "цвет"),
    "fondo": ("background", "фон"), "tamaño": ("size", "размер"),
    "posición": ("position", "позиция"), "grupo": ("group", "группа"),
    "nivel": ("tier", "уровень"), "premio": ("reward", "награда"),
    "promoción": ("promotion", "акция"), "reporte": ("report", "отчёт"),
    "venta": ("sale", "продажа"), "ventas": ("sales", "продажи"),
    "caja": ("register", "касса"), "ticket": ("ticket", "чек"),
    "impresora": ("printer", "принтер"), "papel": ("paper", "бумага"),
    "página": ("page", "страница"), "páginas": ("pages", "страницы"),
    "juego": ("game", "игра"), "juegos": ("games", "игры"),
    "menú": ("menu", "меню"), "panel": ("panel", "панель"),
    "mapa": ("map", "карта"), "zona": ("zone", "зона"),
    "pared": ("wall", "стена"), "ícono": ("icon", "иконка"),
    "mueble": ("furniture", "мебель"), "capa": ("layer", "слой"),
    "orden": ("order", "порядок"), "pedido": ("order", "заказ"),
    "aviso": ("notice", "уведомление"), "mensaje": ("message", "сообщение"),
    "chat": ("chat", "чат"), "soporte": ("support", "поддержка"),
    "respaldo": ("backup", "резервная копия"), "copia": ("copy", "копия"),
    "servidor": ("server", "сервер"), "conexión": ("connection", "подключение"),
    "equipo": ("device", "устройство"), "red": ("network", "сеть"),
    "rango": ("range", "диапазон"), "fecha": ("date", "дата"),
    "hora": ("time", "время"), "día": ("day", "день"), "dias": ("days", "дни"),
    "días": ("days", "дни"), "semana": ("week", "неделя"), "mes": ("month", "месяц"),
    "año": ("year", "год"), "años": ("years", "годы"), "minuto": ("minute", "минута"),
    "minutos": ("minutes", "минуты"), "segundo": ("second", "секунда"),
    "segundos": ("seconds", "секунды"), "archivo": ("file", "файл"),
    "carpeta": ("folder", "папка"), "ruta": ("path", "путь"),
    "nombre": ("name", "имя"), "título": ("title", "заголовок"),
    "texto": ("text", "текст"), "descripción": ("description", "описание"),
    "etiqueta": ("tag", "метка"), "categoría": ("category", "категория"),
    "código": ("code", "код"), "nota": ("note", "заметка"),
    "stock": ("stock", "склад"), "costo unitario": ("unit cost", "цена за единицу"),
    "medio de pago": ("payment method", "способ оплаты"),
    "forma de pago": ("payment method", "способ оплаты"),
    "estado": ("status", "статус"), "acción": ("action", "действие"),
    "acciones": ("actions", "действия"), "opción": ("option", "опция"),
    "opciones": ("options", "опции"), "detalle": ("detail", "детали"),
    "historial": ("history", "история"), "resumen": ("summary", "сводка"),
    "lista": ("list", "список"), "tabla": ("table", "таблица"),
    "fila": ("row", "строка"), "columna": ("column", "колонка"),
    "campo": ("field", "поле"), "valor": ("value", "значение"),
    "mínimo": ("minimum", "минимум"), "máximo": ("maximum", "максимум"),
    "límite": ("limit", "лимит"), "permiso": ("permission", "право"),
    "permisos": ("permissions", "права"), "rol": ("role", "роль"),
    "turno": ("shift", "смена"), "operador": ("operator", "оператор"),
    "mostrador": ("counter", "ресепшен"), "recepción": ("front desk", "ресепшен"),
    "tema": ("theme", "тема"), "tema oscuro": ("dark theme", "тёмная тема"),
    "apariencia": ("appearance", "внешний вид"), "comportamiento": ("behavior", "поведение"),
    "notificación": ("notification", "уведомление"), "notificaciones": ("notifications", "уведомления"),
    "cafetería": ("cafeteria", "кафетерий"), "inventario": ("inventory", "склад"),
    "proveedor": ("supplier", "поставщик"), "cliente frecuente": ("regular client", "постоянный клиент"),
    "descuento": ("discount", "скидка"), "bonus": ("bonus", "бонус"),
    "nivel de cliente": ("client tier", "уровень клиента"),
    "membresía": ("membership", "членство"),
    # adjetivos / adverbios
    "nuevo": ("new", "новый"), "nueva": ("new", "новая"),
    "activo": ("active", "активный"), "activa": ("active", "активная"),
    "inactivo": ("inactive", "неактивный"), "disponible": ("available", "доступный"),
    "ocupado": ("busy", "занят"), "ocupada": ("busy", "занята"),
    "libre": ("free", "свободный"), "en uso": ("in use", "занято"),
    "en pausa": ("paused", "на паузе"), "apagado": ("offline", "выключен"),
    "apagada": ("offline", "выключена"), "en línea": ("online", "в сети"),
    "sin conexión": ("offline", "нет связи"), "actual": ("current", "текущий"),
    "anterior": ("previous", "предыдущий"), "siguiente": ("next", "следующий"),
    "último": ("last", "последний"), "última": ("last", "последняя"),
    "primero": ("first", "первый"), "todos": ("all", "все"),
    "todas": ("all", "все"), "ninguno": ("none", "нет"),
    "personalizado": ("custom", "свой"), "predeterminado": ("default", "по умолчанию"),
    "automático": ("automatic", "автоматически"), "manual": ("manual", "вручную"),
    "abierto": ("open", "открыт"), "cerrado": ("closed", "закрыт"),
    "activo ahora": ("active now", "активно сейчас"),
    "correcto": ("correct", "верно"), "incorrecto": ("incorrect", "неверно"),
    "error": ("error", "ошибка"), "falló": ("failed", "ошибка"),
    "pendiente": ("pending", "ожидает"), "completado": ("completed", "завершено"),
    "listo": ("ready", "готово"), "listo para retirar": ("ready for pickup", "готов к выдаче"),
    "guardado": ("saved", "сохранено"), "guardada": ("saved", "сохранена"),
    "cargando": ("loading", "загрузка"), "calculando": ("calculating", "расчёт"),
    "procesando": ("processing", "обработка"), "enviando": ("sending", "отправка"),
    "actualizando": ("refreshing", "обновление"), "aplicando": ("applying", "применение"),
    "creando": ("creating", "создание"), "reiniciando": ("restarting", "перезагрузка"),
    "buscando": ("searching", "поиск"), "subiendo": ("uploading", "загрузка"),
    "verificando": ("verifying", "проверка"), "probando": ("testing", "проверка"),
    # conectores y palabras sueltas
    "no": ("no", "нет"), "sí": ("yes", "да"), "si": ("if", "если"),
    "de": ("of", "для"), "del": ("of", "от"), "la": ("the", ""), "el": ("the", ""),
    "los": ("the", ""), "las": ("the", ""), "un": ("a", ""), "una": ("a", ""),
    "para": ("for", "для"), "por": ("by", "по"), "con": ("with", "с"),
    "sin": ("without", "без"), "en": ("in", "в"), "y": ("and", "и"),
    "o": ("or", "или"), "a": ("to", "к"), "al": ("to the", "к"),
    "desde": ("from", "от"), "hasta": ("until", "до"),
    "sobre": ("on", "о"), "entre": ("between", "между"),
    "según": ("according to", "по"), "cuando": ("when", "когда"),
    "más": ("more", "больше"), "menos": ("less", "меньше"),
    "todo": ("all", "всё"), "toda": ("all", "вся"),
    "este": ("this", "этот"), "esta": ("this", "эта"),
    "estos": ("these", "эти"), "estas": ("these", "эти"),
    "que": ("that", "что"), "como": ("as", "как"),
    "para el": ("for the", "для"), "para la": ("for the", "для"),
    "por defecto": ("by default", "по умолчанию"),
    "no se pudo": ("could not", "не удалось"),
    "no se puede": ("cannot", "нельзя"),
    "no hay": ("there is no", "нет"),
    "se guardó": ("was saved", "сохранено"),
    "se actualizó": ("was updated", "обновлено"),
    "se eliminó": ("was deleted", "удалено"),
    "se creó": ("was created", "создано"),
}

# palabras que se dejan tal cual (marcas, siglas, valores técnicos)
KEEP = {
    "pc", "pcs", "ip", "mac", "usb", "ram", "cpu", "csv", "excel", "xlsx", "pdf",
    "gif", "png", "jpg", "jpeg", "webp", "url", "api", "vip", "rfc", "pin", "pos",
    "windows", "webview2", "ranch", "geek", "sqlite", "http", "https", "ws",
}

TOKEN = re.compile(r"[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+|\d+|[^\w\s]+")


def translate_words(text: str, lang: int) -> str:
    tokens = TOKEN.findall(text)
    out = []
    unknown = 0
    total_words = 0
    for token in tokens:
        low = token.lower()
        if token[0].isdigit() or not re.search(r"[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]", token):
            out.append(token)
            continue
        total_words += 1
        if low in KEEP:
            out.append(token)
            continue
        entry = G.get(low)
        if not entry:
            unknown += 1
            out.append(token)
            continue
        value = entry[lang]
        if not value:
            continue
        if token[0].isupper():
            value = value[:1].upper() + value[1:]
        out.append(value)
    if total_words and unknown / total_words > 0.62:
        return ""
    result = " ".join(out)
    result = re.sub(r"\s+([,.:;!?…])", r"\1", result)
    result = re.sub(r"\s{2,}", " ", result).strip()
    return result


def phrase_pass(text: str, lang: int) -> str:
    """Reemplaza locuciones del glosario (2+ palabras) respetando mayúsculas."""
    keys = [k for k in G if " " in k and G[k][lang]]
    keys.sort(key=len, reverse=True)
    out = text
    for key in keys:
        pattern = re.compile(re.escape(key), re.IGNORECASE)
        if not pattern.search(out):
            continue
        value = G[key][lang]
        out = pattern.sub(value, out)
    return out


def main() -> None:
    root = pathlib.Path("i18n")
    es_list = json.loads((root / "es-entradas-todas.json").read_text(encoding="utf-8"))
    en_path = root / "traducciones-en.json"
    ru_path = root / "traducciones-ru.json"
    en = json.loads(en_path.read_text(encoding="utf-8"))
    ru = json.loads(ru_path.read_text(encoding="utf-8"))

    added_en = added_ru = 0
    for es in es_list:
        if es in en and es in ru:
            continue
        for lang, store, counter in ((0, en, "en"), (1, ru, "ru")):
            if es in store:
                continue
            prep = phrase_pass(es, lang)
            candidate = translate_words(prep, lang)
            if candidate and candidate.strip() and candidate.lower() != es.lower():
                store[es] = candidate
                if counter == "en":
                    added_en += 1
                else:
                    added_ru += 1

    en_path.write_text(json.dumps(en, ensure_ascii=False, indent=1), encoding="utf-8")
    ru_path.write_text(json.dumps(ru, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"+en {added_en} (total {len(en)}) | +ru {added_ru} (total {len(ru)})")


if __name__ == "__main__":
    main()
