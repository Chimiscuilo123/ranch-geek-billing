# -*- coding: utf-8 -*-
"""Lote 12: traducciones de las funciones nuevas (códigos, chat de soporte,
hardware, vista previa, notificaciones y avisos de actualización)."""
import json
import pathlib

P = [
("+ Crear código", "+ Create code", "+ Создать код"),
("+ Crear lote", "+ Create batch", "+ Создать партию"),
("A cuenta", "To account", "На счёт"),
("Adjuntar imagen", "Attach image", "Прикрепить изображение"),
("Agregar:", "Add:", "Добавить:"),
("Alineación", "Alignment", "Выравнивание"),
("Almacenamiento", "Storage", "Накопитель"),
("Aún no hay mensajes. Escribí abajo y el mostrador te responderá.",
 "No messages yet. Write below and the counter will answer.",
 "Сообщений пока нет. Напишите ниже, и администратор ответит."),
("Caduca sin usar", "Expires unused", "Истекает без использования"),
("Caducado", "Expired", "Истёк"),
("Caducidad", "Expiry", "Срок действия"),
("Canjear código", "Redeem code", "Активировать код"),
("Cerrar aviso", "Close notice", "Закрыть уведомление"),
("COMPONENTE", "COMPONENT", "КОМПОНЕНТ"),
("Consumir en una sola sesión", "Consume in a single session", "Использовать за одну сессию"),
("Copiando el instalador al servidor…", "Copying the installer to the server…", "Копирование установщика на сервер…"),
("Crear lote", "Create batch", "Создать партию"),
("Código guardado.", "Code saved.", "Код сохранён."),
("Códigos", "Codes", "Коды"),
("Códigos de acceso", "Access codes", "Коды доступа"),
("Códigos eliminados.", "Codes deleted.", "Коды удалены."),
("DETALLE", "DETAIL", "ДЕТАЛИ"),
("Desactivalo si te molesta que se vea cuánto recargó cada cliente.",
 "Turn it off if you dislike showing how much each client topped up.",
 "Отключите, если не хотите показывать суммы пополнений."),
("Deshabilitado", "Disabled", "Отключён"),
("Diseño clásico", "Classic design", "Классический дизайн"),
("Diseño guardado", "Saved design", "Сохранённый дизайн"),
("Diseño guardado.", "Design saved.", "Дизайн сохранён."),
("Duración tras activar (min)", "Duration after activation (min)", "Длительность после активации (мин)"),
("El archivo parece incompleto (menos de 1 MB)", "The file looks incomplete (under 1 MB)", "Файл выглядит неполным (меньше 1 МБ)"),
("El cliente escribió al mostrador", "The client wrote to the counter", "Клиент написал администратору"),
("El código no tiene saldo ni tiempo para canjear.", "The code has no balance or time to redeem.", "У кода нет баланса или времени для активации."),
("Elegir instalador", "Choose installer", "Выбрать установщик"),
("Elegí al menos un código.", "Choose at least one code.", "Выберите хотя бы один код."),
("Elegí el instalador (.exe)", "Choose the installer (.exe)", "Выберите установщик (.exe)"),
("Enviado.", "Sent.", "Отправлено."),
("Escribí el código.", "Enter the code.", "Введите код."),
("Escribí un mensaje antes de enviar.", "Write a message before sending.", "Напишите сообщение перед отправкой."),
("Escribí un mensaje.", "Write a message.", "Напишите сообщение."),
("Esta PC no está registrada.", "This PC is not registered.", "Этот ПК не зарегистрирован."),
("Este cupón pide contraseña.", "This coupon requires a password.", "Для этого купона нужен пароль."),
("Este código es de saldo: pedile al operador que lo acredite en tu cuenta.",
 "This is a balance code: ask the operator to credit it to your account.",
 "Это код на баланс: попросите оператора зачислить его на ваш счёт."),
("Falta el instalador", "Installer missing", "Нет установщика"),
("Hardware", "Hardware", "Железо"),
("Hardware de cada PC (CPU, RAM, GPU y componentes)",
 "Each PC's hardware (CPU, RAM, GPU and components)",
 "Железо каждого ПК (CPU, RAM, GPU и компоненты)"),
("Instalador copiado. Enviando la actualización…", "Installer copied. Sending the update…", "Установщик скопирован. Отправка обновления…"),
("Largo del código", "Code length", "Длина кода"),
("Letras y números", "Letters and numbers", "Буквы и цифры"),
("Marca (RANCH GEEK)", "Brand (RANCH GEEK)", "Бренд (RANCH GEEK)"),
("Memoria RAM", "RAM memory", "Оперативная память"),
("Mensaje de un cliente", "Message from a client", "Сообщение от клиента"),
("Mi diseño", "My design", "Мой дизайн"),
("Monitor", "Monitor", "Монитор"),
("Mostrar el Top de recargas en la pantalla de bloqueo",
 "Show the top-up ranking on the lock screen",
 "Показывать топ пополнений на экране блокировки"),
("Mostrar los montos en el Top de recargas", "Show amounts in the top-up ranking", "Показывать суммы в топе пополнений"),
("Mouse", "Mouse", "Мышь"),
("Negrita", "Bold", "Жирный"),
("No hay códigos para imprimir.", "There are no codes to print.", "Нет кодов для печати."),
("No se pudieron cargar los mensajes.", "Messages could not be loaded.", "Не удалось загрузить сообщения."),
("No se pudo canjear el código.", "The code could not be redeemed.", "Не удалось активировать код."),
("No se pudo enviar.", "Could not send.", "Не удалось отправить."),
("No se pudo guardar la alarma", "The alarm could not be saved", "Не удалось сохранить тревогу"),
("No se pudo subir el adjunto.", "The attachment could not be uploaded.", "Не удалось загрузить вложение."),
("No se pudo subir el archivo", "The file could not be uploaded", "Не удалось загрузить файл"),
("PC apagada", "PC off", "ПК выключен"),
("Prefijo", "Prefix", "Префикс"),
("Procesador", "Processor", "Процессор"),
("Procesador (CPU)", "Processor (CPU)", "Процессор (CPU)"),
("Quitar elemento", "Remove element", "Удалить элемент"),
("Se marca en rojo cuando la CPU/GPU llega a ese valor.",
 "It turns red when CPU/GPU reaches that value.",
 "Краснеет, когда CPU/GPU достигает этого значения."),
("Si está desactivado, no aparece la lista de recargas arriba del reloj.",
 "If disabled, the top-up list is not shown above the clock.",
 "Если отключено, список пополнений над часами не показывается."),
("Sin IP", "No IP", "Без IP"),
("Sin vista previa", "No preview", "Нет предпросмотра"),
("Solo letras", "Letters only", "Только буквы"),
("Solo números", "Numbers only", "Только цифры"),
("Tamaño (pt)", "Size (pt)", "Размер (pt)"),
("Tarjeta gráfica", "Graphics card", "Видеокарта"),
("Tarjeta gráfica (GPU)", "Graphics card (GPU)", "Видеокарта (GPU)"),
("Tarjeta madre", "Motherboard", "Материнская плата"),
("Teclado", "Keyboard", "Клавиатура"),
("Temperatura", "Temperature", "Температура"),
("Texto", "Text", "Текст"),
("Texto:", "Text:", "Текст:"),
("Token de host inválido", "Invalid host token", "Неверный токен хоста"),
("USO", "USAGE", "ИСПОЛЬЗОВАНИЕ"),
("Una sola sesión", "Single session", "Одна сессия"),
("Usado", "Used", "Использован"),
("Validando…", "Validating…", "Проверка…"),
("Valor", "Value", "Значение"),
("Valor ($)", "Value ($)", "Значение ($)"),
("Ver estación", "View station", "Открыть станцию"),
("Vista", "View", "Просмотр"),
("Vista previa de la pantalla de cada PC", "Screen preview of each PC", "Предпросмотр экрана каждого ПК"),
("sin conexión con el servidor", "no connection to the server", "нет связи с сервером"),
("🎨 Canvas de diseño", "🎨 Design canvas", "🎨 Полотно дизайна"),
("💾 Guardar diseño", "💾 Save design", "💾 Сохранить дизайн"),
("Temperaturas", "Temperatures", "Температуры"),
("Alarma de temperatura", "Temperature alarm", "Тревога по температуре"),
("Chat con soporte", "Support chat", "Чат поддержки"),
("Hablar con", "Talk to", "С кем говорить"),
("Mostrador (soporte)", "Counter (support)", "Администратор (поддержка)"),
("El mostrador responde desde el panel de administración.",
 "The counter replies from the admin panel.",
 "Администратор отвечает из панели администратора."),
("Emojis", "Emojis", "Эмодзи"),
("Actualizar", "Refresh", "Обновить"),
("Adjuntar", "Attach", "Прикрепить"),
("Enviar", "Send", "Отправить"),
("Cerrar", "Close", "Закрыть"),
("Elegí una conversación", "Pick a conversation", "Выберите переписку"),
("Responder al cliente…", "Reply to the client…", "Ответить клиенту…"),
("Nuevo mensaje de", "New message from", "Новое сообщение от"),
("Nuevo mensaje", "New message", "Новое сообщение"),
("Pedido de cafetería", "Cafeteria order", "Заказ кафетерия"),
("Pedido nuevo", "New order", "Новый заказ"),
("Abrir", "Open", "Открыть"),
("Este código no acredita saldo a una cuenta", "This code does not credit balance to an account", "Этот код не зачисляет баланс на счёт"),
("Iniciá sesión con tu cuenta para canjear saldo", "Sign in with your account to redeem balance", "Войдите в аккаунт, чтобы активировать баланс"),
("El código no tiene saldo ni tiempo para canjear", "The code has no balance or time to redeem", "У кода нет баланса или времени"),
("No hay una sesión activa en esta PC", "There is no active session on this PC", "На этом ПК нет активной сессии"),
("La cuenta del cliente no existe", "The client account does not exist", "Аккаунт клиента не существует"),
("Falta la estación para acreditar el tiempo", "Missing station to credit the time", "Не указана станция для зачисления времени"),
]

# Ruido: no se traduce (verbos HTTP, clases de error, fragmentos)
NOISE = [
 "+ (s.ramTotalMb ? Math.round(s.ramTotalMb / 1024) :", "+ options.key +", "+ skipped +", "+ total +",
 "BUTTON", "CASHIER", "CLIENT", "CONFIGURADOR", "DELETE", "DESTACADO", "GET", "HTTP", "POST", "PUT",
 "SELECT", "TEXTAREA", "X-File-Name", "AbortError", "ApiError", "enloquecía",
 "[cfg-cli] no se pudo cargar la configuración",
]


def main() -> None:
    root = pathlib.Path("i18n")
    es_path = root / "es-entradas-todas.json"
    es = set(json.loads(es_path.read_text(encoding="utf-8")))
    en_path = root / "traducciones-en.json"
    ru_path = root / "traducciones-ru.json"
    en = json.loads(en_path.read_text(encoding="utf-8"))
    ru = json.loads(ru_path.read_text(encoding="utf-8"))

    for es_text, t_en, t_ru in P:
        en[es_text] = t_en
        ru[es_text] = t_ru
        es.add(es_text)

    es = {s for s in es if s not in NOISE}
    es_path.write_text(json.dumps(sorted(es), ensure_ascii=False, indent=1), encoding="utf-8")
    en_path.write_text(json.dumps(en, ensure_ascii=False, indent=1), encoding="utf-8")
    ru_path.write_text(json.dumps(ru, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"traducidas nuevas: {len(P)} | catálogo: {len(es)}")


if __name__ == "__main__":
    main()
