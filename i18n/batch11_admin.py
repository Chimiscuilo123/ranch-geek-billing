# -*- coding: utf-8 -*-
"""Lote 11: cierre definitivo (las últimas 44)."""
import json
import pathlib

P = [
("Se usa en el panel del cliente y como respaldo cuando reposo o inicio de sesión no tienen un fondo propio.",
 "Used in the client panel and as a fallback when idle or sign-in have no background of their own.",
 "Используется в панели клиента и как резерв, если у простоя или входа нет своего фона."),
("Se coloca en el lado elegido y se mueve de arriba a abajo", "Placed on the chosen side and moves top to bottom", "Размещается на выбранной стороне и движется сверху вниз"),
("Permitir que los clientes creen su cuenta desde el menú", "Allow clients to create their account from the menu", "Разрешить клиентам создавать аккаунт из меню"),
("Ruta relativa a la carpeta del menú, URL o imagen subida. La portada se usa en la grilla.",
 "Path relative to the menu folder, URL or uploaded image. The cover is used in the grid.",
 "Путь относительно папки меню, URL или загруженное изображение. Обложка используется в сетке."),
("Sólo actúa si hay una sesión activa. Si nadie toca mouse o teclado durante este tiempo, la sesión se pausa/bloquea y el cajero recibe la alerta.",
 "Only acts if there is an active session. If nobody uses the mouse or keyboard during this time, the session pauses/locks and the cashier gets the alert.",
 "Работает только при активной сессии. Если мышь и клавиатура не используются, сессия приостанавливается/блокируется, кассир получает тревогу."),
("Sin sesiones que mostrar.", "No sessions to show.", "Нет сессий для отображения."),
("Se aplica en esta PC cliente, con Ranch-Geek abierto. Vigila únicamente mouse y teclado: un video o una descarga no cuentan como actividad.",
 "Applies on this client PC with Ranch-Geek open. It monitors only mouse and keyboard: a video or a download does not count as activity.",
 "Применяется на этом ПК клиента при открытом Ranch-Geek. Отслеживает только мышь и клавиатуру: видео или загрузка не считаются активностью."),
("Se muestran en la ficha del juego dentro del menú.", "They are shown on the game card inside the menu.", "Показываются в карточке игры в меню."),
("Tu usuario no tiene ninguna sección habilitada.", "Your user has no section enabled.", "У вашего пользователя нет доступных разделов."),
("juegos eliminados. Sus partidas guardadas se conservaron.", "games deleted. Their saved games were kept.", "игр удалено. Сохранения сохранены."),
("Si el cliente puede crear cuenta, vencimiento y nivel inicial.", "If the client can create an account, expiry and initial tier.", "Если клиент может создать аккаунт: срок и начальный уровень."),
("Nueva regla Color", "New color rule", "Новое правило цвета"),
("Permitir inicio de sesión de administrador (usuario y contraseña)", "Allow administrator sign-in (user and password)", "Разрешить вход администратора (логин и пароль)"),
("Si el vencimiento está desactivado, la cuenta nueva no tiene fecha límite. El nivel inicial se completa desde GET /tariffs/tiers cuando está disponible.",
 "If expiry is disabled, the new account has no deadline. The initial tier is filled from GET /tariffs/tiers when available.",
 "Если срок отключён, у нового аккаунта нет даты окончания. Начальный уровень берётся из GET /tariffs/tiers."),
("Si configuras dos ejecutables, al abrir el juego saldrá un menú para elegir cuál usar.",
 "If you configure two executables, opening the game shows a menu to choose which one to use.",
 "Если заданы два exe, при открытии игры появится меню выбора."),
("Respetar la barra de tareas", "Respect the taskbar", "Учитывать панель задач"),
("Pago y cambios de tiempo", "Payment and time changes", "Оплата и изменения времени"),
("No se pudo guardar el idioma.", "The language could not be saved.", "Не удалось сохранить язык."),
("Permisos que puede usar este administrador/cajero", "Permissions this administrator/cashier can use", "Права этого администратора/кассира"),
("Se quitará la foto al guardar.", "The photo will be removed on save.", "Фото будет удалено при сохранении."),
("Si está activo, el menú guarda la partida al cerrar el juego (y la X del cliente minimiza en vez de cerrar).",
 "If enabled, the menu saves the game when closing it (and the client's X minimizes instead of closing).",
 "Если включено, меню сохраняет игру при закрытии (а X клиента сворачивает вместо закрытия)."),
("Se usa cuando la PC", "Used when the PC", "Используется, когда ПК"),
("Pestaña que se abre", "Tab that opens", "Открываемая вкладка"),
("Se cerrará tu sesión y el operador cobrará el tiempo consumido. ¿Continuar?",
 "Your session will be closed and the operator will charge the time used. Continue?",
 "Сессия будет закрыта, оператор спишет использованное время. Продолжить?"),
("Por PC — cada estación tiene su propia foto", "Per PC — each station has its own photo", "По ПК — у каждой станции своё фото"),
("Tu usuario no tiene permiso de caja", "Your user has no register permission", "У вашего пользователя нет прав кассы"),
("Ruta relativa del menú (la vista previa sólo aplica a URLs http/https).", "Menu relative path (preview only applies to http/https URLs).", "Относительный путь меню (предпросмотр только для http/https)."),
("Pestaña que se abre al entrar a la biblioteca", "Tab that opens when entering the library", "Вкладка, открываемая при входе в библиотеку"),
("Tu usuario no tiene permiso para administrar clientes.", "Your user has no permission to manage clients.", "У вашего пользователя нет прав на управление клиентами."),
("Solo se continúan sesiones pausadas", "Only paused sessions are resumed", "Продолжаются только приостановленные сессии"),
("Se usan al iniciar una sesión desde el panel de la PC.", "Used when starting a session from the PC panel.", "Используются при начале сессии из панели ПК."),
("Por seguridad el servidor no devuelve el PIN: no se puede consultar ni mostrar el actual. Sólo podés fijar uno nuevo o quitarlo.",
 "For security the server does not return the PIN: the current one cannot be viewed. You can only set a new one or remove it.",
 "В целях безопасности сервер не возвращает PIN: текущий нельзя посмотреть. Можно только задать новый или удалить."),
("Sin sesiones de miembros en el período.", "No member sessions in the period.", "Сессий участников за период нет."),
("Se encontró configuración de \"", "Found configuration of \"", "Найдена конфигурация \""),
("Se suma al efectivo/tarjeta del día.", "Added to the day's cash/card.", "Прибавляется к наличным/карте за день."),
("Todos los niveles", "All tiers", "Все уровни"),
("Título de ventana", "Window title", "Заголовок окна"),
("Ver y exportar reportes", "View and export reports", "Просмотр и экспорт отчётов"),
("Si cambiás el identificador, sus tarifas se migran automáticamente a la nueva clave al guardar.",
 "If you change the identifier, its rates are migrated automatically to the new key on save.",
 "При смене идентификатора тарифы автоматически переносятся на новый ключ при сохранении."),
("Solo agregar nuevos: los productos que ya existen se omiten.", "Only add new: existing products are skipped.", "Только новые: существующие товары пропускаются."),
("Solo se envían las claves que cambiaron.", "Only changed keys are sent.", "Отправляются только изменённые ключи."),
("Se registra como movimiento negativo. No puede superar el saldo actual del cliente.",
 "Recorded as a negative movement. It cannot exceed the client's current balance.",
 "Записывается как отрицательное движение. Не может превышать текущий баланс клиента."),
("Rojo", "Red", "Красный"),
("Se aplica al superar el consumo mínimo: suma minutos y/o un porcentaje.", "Applies after exceeding the minimum spend: adds minutes and/or a percentage.", "Применяется при превышении минимальной суммы: добавляет минуты и/или процент."),
("Se suma a los recargos de Avanzado.", "Added to the Advanced surcharges.", "Прибавляется к надбавкам раздела «Дополнительно»."),
]


def main() -> None:
    root = pathlib.Path("i18n")
    en_path = root / "traducciones-en.json"
    ru_path = root / "traducciones-ru.json"
    en = json.loads(en_path.read_text(encoding="utf-8"))
    ru = json.loads(ru_path.read_text(encoding="utf-8"))
    for es, t_en, t_ru in P:
        en[es] = t_en
        ru[es] = t_ru
    en_path.write_text(json.dumps(en, ensure_ascii=False, indent=1), encoding="utf-8")
    ru_path.write_text(json.dumps(ru, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"claves EN {len(en)} | RU {len(ru)}")


if __name__ == "__main__":
    main()
