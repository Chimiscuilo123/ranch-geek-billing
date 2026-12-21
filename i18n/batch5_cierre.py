# -*- coding: utf-8 -*-
"""Cierre de traducciones: palabras cortas del catálogo y limpieza de ruido."""
import json
import pathlib
import re

# ── traducciones de las palabras que faltaban ───────────────────────────────
P = [
("Accesorio", "Accessory", "Аксессуар"), ("Accesorios", "Accessories", "Аксессуары"),
("Acento", "Accent", "Акцент"), ("Activos", "Active", "Активные"),
("Adjunto", "Attachment", "Вложение"), ("Agotado", "Out of stock", "Нет в наличии"),
("Agua", "Water", "Вода"), ("Alto", "Height", "Высота"),
("Ambos", "Both", "Оба"), ("Ancho", "Width", "Ширина"),
("Apagadas", "Offline", "Выключенные"), ("Aprobada", "Approved", "Одобрено"),
("Argumentos", "Arguments", "Аргументы"), ("Ascensor", "Elevator", "Лифт"),
("Avanzado", "Advanced", "Дополнительно"), ("Avisos", "Notices", "Уведомления"),
("Ayuda", "Help", "Справка"), ("Azul", "Blue", "Синий"),
("Bajar", "Lower", "Опустить"), ("Base", "Base", "База"),
("Bebida", "Drink", "Напиток"), ("Bebidas", "Drinks", "Напитки"),
("Bloqueadas", "Locked", "Заблокированные"), ("Bloqueo", "Lock", "Блокировка"),
("Borde", "Border", "Граница"), ("Brillo", "Brightness", "Яркость"),
("Bronce", "Bronze", "Бронза"), ("Calculadora", "Calculator", "Калькулятор"),
("Cambiar", "Change", "Изменить"), ("Camino", "Path", "Путь"),
("Cancelada", "Cancelled", "Отменена"), ("Cancelados", "Cancelled", "Отменены"),
("Canjeable", "Redeemable", "Обмениваемые"), ("Canjear", "Redeem", "Обменять"),
("Carrito", "Cart", "Корзина"), ("Carta", "Board", "Доска"),
("Centro", "Center", "Центр"), ("Clave", "Key", "Ключ"),
("Cobrada", "Charged", "Оплачено"), ("Color", "Color", "Цвет"),
("Columnas", "Columns", "Колонки"), ("Comida", "Food", "Еда"),
("Concepto", "Concept", "Понятие"), ("Consola", "Console", "Консоль"),
("Contenido", "Content", "Содержимое"), ("Continua", "Continuous", "Непрерывный"),
("Contorno", "Outline", "Контур"), ("Copias", "Copies", "Копии"),
("Cores", "Cores", "Ядра"), ("Desactivado", "Disabled", "Отключено"),
("Desarrollador", "Developer", "Разработчик"), ("Descontar", "Deduct", "Списать"),
("Desglose", "Breakdown", "Разбивка"), ("Deshacer", "Undo", "Отменить"),
("Deslizar", "Slide", "Сдвинуть"), ("Destacado", "Featured", "Избранное"),
("Destello", "Flash", "Вспышка"), ("Devoluciones", "Refunds", "Возвраты"),
("Devolver", "Refund", "Вернуть"), ("Devuelta", "Refunded", "Возвращено"),
("Devueltas", "Refunded", "Возвращены"), ("Diamante", "Diamond", "Бриллиант"),
("Diaria", "Daily", "Ежедневно"), ("Distribuidor", "Distributor", "Распространитель"),
("Domingo", "Sunday", "Воскресенье"), ("Editor", "Editor", "Редактор"),
("Efectivo", "Cash", "Наличные"), ("Efecto", "Effect", "Эффект"),
("Ejecutables", "Executables", "Исполняемые файлы"), ("Elevar", "Raise", "Поднять"),
("Email", "Email", "Email"), ("Entendido", "Got it", "Понятно"),
("Entregados", "Delivered", "Выданы"), ("Error.", "Error.", "Ошибка."),
("Escaleras", "Stairs", "Лестница"), ("Escaparate", "Showcase", "Витрина"),
("Estilo", "Style", "Стиль"), ("Existencia", "Stock", "Наличие"),
("Extender", "Extend", "Расширить"), ("Extintor", "Fire extinguisher", "Огнетушитель"),
("Extras", "Extras", "Дополнительно"), ("Favorito", "Favorite", "Избранное"),
("Filtro", "Filter", "Фильтр"), ("Fin", "End", "Конец"),
("Flecha", "Arrow", "Стрелка"), ("Folio", "Folio", "Номер"),
("Forma", "Shape", "Форма"), ("Fuente", "Font", "Шрифт"),
("Futbolito", "Foosball", "Кикер"), ("Galletas", "Cookies", "Печенье"),
("Gasto", "Expense", "Расход"), ("Genero", "Genre", "Жанр"),
("Grande", "Large", "Большой"), ("Grandes", "Large", "Большие"),
("Grilla", "Grid", "Сетка"), ("Gris", "Gray", "Серый"),
("Grosor", "Thickness", "Толщина"), ("Grupos", "Groups", "Группы"),
("Guardando...", "Saving...", "Сохранение..."), ("Herramientas", "Tools", "Инструменты"),
("Historia", "History", "История"), ("Horario", "Schedule", "Расписание"),
("Horarios", "Schedules", "Расписания"), ("Horas", "Hours", "Часы"),
("Identidad", "Identity", "Идентичность"), ("Idioma", "Language", "Язык"),
("Ignorar", "Ignore", "Игнорировать"), ("Ilimitada", "Unlimited", "Неограниченно"),
("Importado", "Imported", "Импортировано"), ("Importando...", "Importing...", "Импорт..."),
("Impresa", "Printed", "Напечатано"), ("Impresoras", "Printers", "Принтеры"),
("Imprimiendo", "Printing", "Печать"), ("Inactiva", "Inactive", "Неактивная"),
("Inactividad", "Inactivity", "Бездействие"), ("Inactivos", "Inactive", "Неактивные"),
("Informacion", "Information", "Информация"), ("Ingresar", "Sign in", "Войти"),
("Ingreso", "Income", "Доход"), ("Ingresos", "Income", "Доходы"),
("Inicio", "Home", "Главная"), ("Intercambiar", "Swap", "Обменять"),
("Jueves", "Thursday", "Четверг"), ("Jugador", "Player", "Игрок"),
("Jugando", "Playing", "Играет"), ("Jugar", "Play", "Играть"),
("Kiosko", "Kiosk", "Киоск"), ("Lanzamiento", "Launch", "Запуск"),
("Lavamanos", "Sink", "Раковина"), ("Libres", "Free", "Свободные"),
("Limitado", "Limited", "Ограниченный"), ("Listos", "Ready", "Готовы"),
("Logo", "Logo", "Логотип"), ("Lunes", "Monday", "Понедельник"),
("Maestro", "Master", "Мастер"), ("Manual", "Manual", "Руководство"),
("Martes", "Tuesday", "Вторник"), ("Mayoreo", "Wholesale", "Опт"),
("Media", "Medium", "Средняя"), ("Medianas", "Medium", "Средние"),
("Mediano", "Medium", "Средний"), ("Medio", "Half", "Половина"),
("Mensajes", "Messages", "Сообщения"), ("Mesa", "Table", "Стол"),
("Meses", "Months", "Месяцы"), ("Miembro", "Member", "Участник"),
("Miembros", "Members", "Участники"), ("Modo", "Mode", "Режим"),
("Moneda", "Currency", "Валюта"), ("Monedero", "Wallet", "Кошелёк"),
("Motor", "Engine", "Движок"), ("Movimientos", "Movements", "Движения"),
("Muebles", "Furniture", "Мебель"), ("Multimedia", "Media", "Медиа"),
("Multiplicador", "Multiplier", "Множитель"), ("Navegador", "Browser", "Браузер"),
("Niveles", "Tiers", "Уровни"), ("Normal", "Normal", "Обычный"),
("Notas", "Notes", "Заметки"), ("Nuevos", "New", "Новые"),
("Ocupadas", "In use", "Заняты"), ("Oficio", "Official letter", "Официальный"),
("Opcional", "Optional", "Необязательно"), ("Origen", "Source", "Источник"),
("Oro", "Gold", "Золото"), ("Otros", "Others", "Другие"),
("Pago", "Payment", "Платёж"), ("Palabra", "Word", "Слово"),
("Paquetes", "Packages", "Пакеты"), ("Pastilla", "Pill", "Таблетка"),
("Pausada", "Paused", "На паузе"), ("Pendientes", "Pending", "Ожидают"),
("Pizarra", "Whiteboard", "Доска"), ("Planta", "Floor", "Этаж"),
("Plata", "Silver", "Серебро"), ("Platino", "Platinum", "Платина"),
("Poster", "Poster", "Постер"), ("Postre", "Dessert", "Десерт"),
("Postres", "Desserts", "Десерты"), ("Predeterminada", "Default", "По умолчанию"),
("Preparando", "Preparing", "Подготовка"), ("Prioridad", "Priority", "Приоритет"),
("Probador", "Fitting room", "Примерочная"), ("Proceso", "Process", "Процесс"),
("Promedio", "Average", "Среднее"), ("Propiedades", "Properties", "Свойства"),
("Puerta", "Door", "Дверь"), ("Pulso", "Pulse", "Пульс"),
("Reactivar", "Re-enable", "Включить снова"), ("Rebote", "Bounce", "Отскок"),
("Recompensa", "Reward", "Награда"), ("Redondeo", "Rounding", "Округление"),
("Regla", "Rule", "Правило"), ("Reglas", "Rules", "Правила"),
("Rehacer", "Redo", "Повторить"), ("Reimprimir", "Reprint", "Печать снова"),
("Relleno", "Fill", "Заливка"), ("Reloj", "Clock", "Часы"),
("Reproducciones", "Plays", "Прослушивания"), ("Reservadas", "Reserved", "Забронированы"),
("Restaurar", "Restore", "Восстановить"), ("Rojo", "Red", "Красный"),
("Royal", "Royal", "Роял"), ("Secundario", "Secondary", "Вторичный"),
("Semanal", "Weekly", "Недельный"), ("Semanas", "Weeks", "Недели"),
("Servicio", "Service", "Услуга"), ("Servicios", "Services", "Услуги"),
("Sesiones", "Sessions", "Сессии"), ("Silla", "Chair", "Стул"),
("Simulador", "Simulator", "Симулятор"), ("Snack", "Snack", "Снек"),
("Snacks", "Snacks", "Снеки"), ("Snap", "Snap", "Привязка"),
("Sombra", "Shadow", "Тень"), ("Stock", "Stock", "Склад"),
("Subtotal", "Subtotal", "Подытог"), ("Sucursal", "Branch", "Филиал"),
("Tarjeta", "Card", "Карта"), ("Tendencia", "Trending", "Тренды"),
("Tendencias", "Trending", "Тренды"), ("Terminal intercambiada", "Terminal swapped", "Терминал заменён"),
("Ticket", "Ticket", "Чек"), ("Tickets", "Tickets", "Чеки"),
("Tipo", "Type", "Тип"), ("Tolerancia", "Tolerance", "Допуск"),
("Transferencia", "Transfer", "Перевод"), ("Transferir", "Transfer", "Перевести"),
("Traspasar", "Transfer", "Перевести"), ("Ubicaciones", "Locations", "Расположения"),
("Ventana", "Window", "Окно"), ("Viernes", "Friday", "Пятница"),
("Vigencia", "Validity", "Срок действия"), ("Violeta", "Purple", "Фиолетовый"),
("Visible", "Visible", "Видимый"), ("Vos", "You", "Вы"),
("Web", "Web", "Веб"), ("WiFi", "WiFi", "WiFi"),
("Windows", "Windows", "Windows"), ("Zonas", "Zones", "Зоны"),
("Zoom", "Zoom", "Масштаб"),
("¿Abandonar sitio?", "Leave site?", "Покинуть сайт?"),
("Este juego tiene dos ejecutables configurados. ¿Cuál quieres abrir?", "This game has two configured executables. Which one do you want to open?", "У этой игры два исполняемых файла. Какой открыть?"),
("No hay aplicaciones configuradas.", "No apps configured.", "Приложения не настроены."),
]

# ── nombres propios / códigos: identidad ───────────────────────────────────
IDENTITY = [
    "ADMIN", "Admin", "Administrador", "ARS", "BOB", "BRL", "CLP", "COP", "CRC", "EUR", "GTQ",
    "MXN", "PEN", "PYG", "USD", "UYU", "CPU", "GPU", "RAM", "MAC", "PC", "PCs", "PIN", "USB",
    "Arctic", "Aurora", "Cyberpunk", "Midnight", "Sakura", "Toxic", "Volcanic", "Impact",
    "Arial", "Verdana", "Georgia", "Bold", "Semibold", "Light", "Discord", "Facebook", "PayPal",
    "Telegram", "YouTube", "Steam", "SteamGridDB", "Valve", "RAWG", "SERV-001", "SERV-002",
    "PUBLICO_GENERAL", "Sheet1", "MARCA", "RELOJ", "TOTAL", "INPUT", "Email", "Home", "End",
    "Enter", "Escape", "Space", "Delete", "Backspace", "PageUp", "PageDown", "ArrowUp",
    "ArrowDown", "Futbolito", "Exe", "Snap", "NFD", "YYYY-MM-DD", "YYYY-MM-DDTHH:MM:SS",
    "YYYY-MM-DDTHH:mm", "X-Host-Token", "X-User-Id", "Content-Type", "Background",
    "BrowserBack", "Files", "Cores", "Base",
]

NOISE = re.compile(
    r"^(--[\w-]+|-fullscreen|\[[a-z_]+\]|M\d+\s|POST |XYZ|ABCDEF)"
)


def main() -> None:
    root = pathlib.Path("i18n")
    es_path = root / "es-entradas-todas.json"
    items = json.loads(es_path.read_text(encoding="utf-8"))

    # quitar ruido del catálogo (variables CSS, logs, rutas SVG, fragmentos)
    kept = [s for s in items if not NOISE.match(s)]
    es_path.write_text(json.dumps(sorted(set(kept)), ensure_ascii=False, indent=1), encoding="utf-8")

    en_path = root / "traducciones-en.json"
    ru_path = root / "traducciones-ru.json"
    en = json.loads(en_path.read_text(encoding="utf-8"))
    ru = json.loads(ru_path.read_text(encoding="utf-8"))

    for es, t_en, t_ru in P:
        en[es] = t_en
        ru[es] = t_ru
    for name in IDENTITY:
        en.setdefault(name, name)
        ru.setdefault(name, name)

    en_path.write_text(json.dumps(en, ensure_ascii=False, indent=1), encoding="utf-8")
    ru_path.write_text(json.dumps(ru, ensure_ascii=False, indent=1), encoding="utf-8")

    missing = [s for s in kept if s not in en or s not in ru]
    print(f"catálogo: {len(kept)} | pendientes: {len(missing)}")
    for s in missing[:20]:
        print("  -", s)


if __name__ == "__main__":
    main()
