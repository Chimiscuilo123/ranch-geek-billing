# -*- coding: utf-8 -*-
"""Último lote: etiquetas compuestas y ayudas del administrador."""
import json
import pathlib
import re

P = [
("(sin descripción)", "(no description)", "(без описания)"),
("+ Agregar", "+ Add", "+ Добавить"),
("+ Agregar acceso", "+ Add shortcut", "+ Добавить ярлык"),
("+ Agregar botón de importe", "+ Add amount button", "+ Добавить кнопку суммы"),
("+ Agregar botón de tiempo", "+ Add time button", "+ Добавить кнопку времени"),
("+ Agregar categoria", "+ Add category", "+ Добавить категорию"),
("+ Agregar categoría", "+ Add category", "+ Добавить категорию"),
("+ Agregar horario", "+ Add schedule", "+ Добавить расписание"),
("+ Agregar impresora", "+ Add printer", "+ Добавить принтер"),
("+ Agregar juego", "+ Add game", "+ Добавить игру"),
("+ Agregar referencia", "+ Add reference", "+ Добавить ссылку"),
("+ Agregar regla", "+ Add rule", "+ Добавить правило"),
("+ Estación", "+ Station", "+ Станция"),
("+ Nueva tarifa", "+ New rate", "+ Новый тариф"),
("+ Nuevo cliente", "+ New client", "+ Новый клиент"),
("+ Nuevo juego", "+ New game", "+ Новая игра"),
("+ Nuevo pedido", "+ New order", "+ Новый заказ"),
("+ Registrar ingreso", "+ Record income", "+ Записать доход"),
("+ Ruta manual", "+ Manual path", "+ Ручной путь"),
("+ Tamaño", "+ Size", "+ Размер"),
("+ Tiempo de compensación", "+ Compensation time", "+ Время компенсации"),
("+Tiempo", "+Time", "+Время"),
("ACCESOS", "SHORTCUTS", "ЯРЛЫКИ"),
("ANUNCIOS", "ANNOUNCEMENTS", "ОБЪЯВЛЕНИЯ"),
("APLICACIONES", "APPS", "ПРИЛОЖЕНИЯ"),
("Actualizado:", "Updated:", "Обновлено:"),
("Actualizados (merge por id/título)", "Updated (merged by id/title)", "Обновлены (по id/названию)"),
("Argumentos:", "Arguments:", "Аргументы:"),
("Aurora: carrusel horizontal de portadas", "Aurora: horizontal cover carousel", "Aurora: горизонтальная карусель обложек"),
("Automática (por grupo)", "Automatic (by group)", "Авто (по группе)"),
("Automático (píldora solo horizontal)", "Automatic (pill, horizontal only)", "Авто (пилюля, только горизонтально)"),
("Automático (rejilla del menú)", "Automatic (menu grid)", "Авто (сетка меню)"),
("Automático (rejilla)", "Automatic (grid)", "Авто (сетка)"),
("Automático: usa la primera imagen vertical de tus fondos.", "Automatic: uses the first vertical image from your backgrounds.", "Авто: берёт первое вертикальное изображение из фонов."),
("BIBLIOTECA", "LIBRARY", "БИБЛИОТЕКА"),
("Bebidas (heredado)", "Drinks (inherited)", "Напитки (наследуется)"),
("Blob (copia comprimida)", "Blob (compressed copy)", "Blob (сжатая копия)"),
("Bloque: 0 min", "Block: 0 min", "Блок: 0 мин"),
("Boliviano (BOB)", "Bolivian boliviano (BOB)", "Боливиано (BOB)"),
("Bonus (minutos)", "Bonus (minutes)", "Бонус (минуты)"),
("Bonus (saldo)", "Bonus (balance)", "Бонус (баланс)"),
("Cada (minutos)", "Every (minutes)", "Каждые (минут)"),
("Cajero:", "Cashier:", "Кассир:"),
("Cliente:", "Client:", "Клиент:"),
("Clásica (actual)", "Classic (current)", "Классическая (текущая)"),
("Cobro: sistema de cobro global", "Charge: global billing system", "Оплата: глобальная система начислений"),
("Cobro: sistema de cobro global.", "Charge: global billing system.", "Оплата: глобальная система начислений."),
("Comida (heredado)", "Food (inherited)", "Еда (наследуется)"),
("Completa (sin recortar)", "Full (no crop)", "Полная (без обрезки)"),
("Continua (referencias)", "Continuous (references)", "Непрерывная (ссылки)"),
("Copiar (conservar en las dos)", "Copy (keep in both)", "Копировать (оставить в обеих)"),
("Cristal (blur)", "Glass (blur)", "Стекло (блюр)"),
("Cursor: —", "Cursor: —", "Курсор: —"),
("Dashboard (panel de sesión)", "Dashboard (session panel)", "Дашборд (панель сессии)"),
("Descuento (%)", "Discount (%)", "Скидка (%)"),
("Desenfoque (px)", "Blur (px)", "Размытие (px)"),
("Deshacer (Ctrl+Z)", "Undo (Ctrl+Z)", "Отменить (Ctrl+Z)"),
("Destacado (trending)", "Featured (trending)", "Избранное (тренды)"),
("Destino (URL o ejecutable)", "Target (URL or executable)", "Цель (URL или exe)"),
("Diferencia (contado − esperado)", "Difference (counted − expected)", "Разница (факт − ожидаемо)"),
("Día (semanal)", "Day (weekly)", "День (недельный)"),
("Dólar (USD)", "US dollar (USD)", "Доллар (USD)"),
("Ej: PISO 1, COCINA, ÁREA 3", "e.g. FLOOR 1, KITCHEN, AREA 3", "напр. ЭТАЖ 1, КУХНЯ, ЗОНА 3"),
("Ejecutable (exePath)", "Executable (exePath)", "Исполняемый файл (exePath)"),
("Error:", "Error:", "Ошибка:"),
("Escaparate: banner doble + panel lateral", "Showcase: double banner + side panel", "Витрина: двойной баннер + боковая панель"),
("Estilo (style)", "Style", "Стиль"),
("Estándar: $", "Standard: $", "Стандарт: $"),
("Euro (EUR)", "Euro (EUR)", "Евро (EUR)"),
("Extender (llenar el marco)", "Extend (fill the frame)", "Расширить (заполнить рамку)"),
("FAVORITOS", "FAVORITES", "ИЗБРАННОЕ"),
("Favorito (destacado en el menú)", "Favorite (featured in the menu)", "Избранное (в меню)"),
("Folio:", "Folio:", "Номер:"),
("GENERAL", "GENERAL", "ОБЩЕЕ"),
("Guaraní (PYG)", "Guaraní (PYG)", "Гуарани (PYG)"),
("Hoja:", "Sheet:", "Лист:"),
("Identificador (slug)", "Identifier (slug)", "Идентификатор (slug)"),
("Imagen (opcional)", "Image (optional)", "Изображение (необязательно)"),
("Importado:", "Imported:", "Импортировано:"),
("Imágenes (static)", "Images (static)", "Изображения (static)"),
("Informativo: lo actualiza el menú al lanzar el juego.", "Informational: the menu updates it when launching the game.", "Информативно: меню обновляет при запуске игры."),
("JUGADOR", "PLAYER", "ИГРОК"),
("Juegos:", "Games:", "Игры:"),
("LANZAR", "LAUNCH", "ЗАПУСТИТЬ"),
("Latte (12 oz)", "Latte (12 oz)", "Латте (12 oz)"),
("Libre (arrastrar bloques)", "Free (drag blocks)", "Свободно (перетаскивать блоки)"),
("Libre (arrastrar en el menú)", "Free (drag in the menu)", "Свободно (перетаскивать в меню)"),
("Marca (logo + nombre)", "Brand (logo + name)", "Бренд (логотип + имя)"),
("Margen (%)", "Margin (%)", "Отступ (%)"),
("Menú: —", "Menu: —", "Меню: —"),
("Minimizar (sin acción configurada)", "Minimize (no action configured)", "Свернуть (без действия)"),
("Mostrador (soporte)", "Counter (support)", "Ресепшен (поддержка)"),
("Mover (dejar sólo en la secundaria)", "Move (keep only in the secondary)", "Переместить (оставить только во второй)"),
("Multimedia (assets)", "Media (assets)", "Медиа (assets)"),
("NOMBRE", "NAME", "ИМЯ"),
("Nivel (tier)", "Tier", "Уровень"),
("Nota:", "Note:", "Примечание:"),
("Opacidad (%)", "Opacity (%)", "Прозрачность (%)"),
("Opcional: carpetas de partidas guardadas.", "Optional: saved-games folders.", "Необязательно: папки сохранений."),
("Opcional: colores, fuente, efecto y tamaño.", "Optional: colors, font, effect and size.", "Необязательно: цвета, шрифт, эффект и размер."),
("Opcional: puedes guardar sin ejecutable y asignarlo después.", "Optional: you can save without an executable and assign it later.", "Необязательно: можно сохранить без exe и назначить позже."),
("PEDIDO", "ORDER", "ЗАКАЗ"),
("PUBLICO", "PUBLIC", "ПУБЛИЧНЫЙ"),
("Pendiente (se paga en caja)", "Pending (pay at the register)", "Ожидает (оплата в кассе)"),
("Pendiente: queda en la lista del operador.", "Pending: it stays in the operator's list.", "Ожидает: остаётся в списке оператора."),
("Plantilla (menuTemplate)", "Template (menuTemplate)", "Шаблон (menuTemplate)"),
("Portada (landing)", "Landing", "Главная (landing)"),
("Postres (heredado)", "Desserts (inherited)", "Десерты (наследуется)"),
("Procesando:", "Processing:", "Обработка:"),
("Producto(s) quitados del catálogo local. Guardá los cambios para confirmarlo.", "Product(s) removed from the local catalog. Save changes to confirm.", "Товар(ы) удалены из локального каталога. Сохраните изменения."),
("Puntos:", "Points:", "Баллы:"),
("Puntos: ingresá un número entero mayor o igual a 0.", "Points: enter an integer greater than or equal to 0.", "Баллы: введите целое число ≥ 0."),
("Quetzal (GTQ)", "Quetzal (GTQ)", "Кетсаль (GTQ)"),
("RAWG: búsqueda y datos de juegos. SteamGridDB: carátulas verticales. Steam funciona sin clave.", "RAWG: game search and data. SteamGridDB: vertical covers. Steam works without a key.", "RAWG: поиск и данные игр. SteamGridDB: вертикальные обложки. Steam работает без ключа."),
("RECOMENDADO", "RECOMMENDED", "РЕКОМЕНДУЕТСЯ"),
("REGLAS", "RULES", "ПРАВИЛА"),
("Real (BRL)", "Brazilian real (BRL)", "Реал (BRL)"),
("Recomendado: horizontal 16:9 (1920x1080) o vertical 3:4 / 9:16. Si no eliges imagen se usa el póster del juego.", "Recommended: horizontal 16:9 (1920x1080) or vertical 3:4 / 9:16. If no image is chosen, the game poster is used.", "Рекомендуется: горизонтально 16:9 (1920x1080) или вертикально 3:4 / 9:16. Без изображения берётся постер игры."),
("Reglas (HASTA / CADA)", "Rules (UNTIL / EVERY)", "Правила (ДО / КАЖДЫЕ)"),
("Rehacer (Ctrl+Y / Ctrl+Shift+Z)", "Redo (Ctrl+Y / Ctrl+Shift+Z)", "Повторить (Ctrl+Y / Ctrl+Shift+Z)"),
("Rellenar (puede recortar)", "Fill (may crop)", "Заполнить (может обрезать)"),
("SISTEMA", "SYSTEM", "СИСТЕМА"),
("Saldo:", "Balance:", "Баланс:"),
("Saldo: se debita del balance del cliente, sin movimiento de caja.", "Balance: charged to the client's balance, no cash movement.", "Баланс: списывается с баланса клиента, без движения кассы."),
("Seleccionado: —", "Selected: —", "Выбрано: —"),
("Servicios (heredado)", "Services (inherited)", "Услуги (наследуется)"),
("Servidor (local)", "Server (local)", "Сервер (локальный)"),
("Snacks (heredado)", "Snacks (inherited)", "Снеки (наследуется)"),
("Snap: Celda", "Snap: Cell", "Привязка: ячейка"),
("Snap: Libre", "Snap: Free", "Привязка: свободно"),
("Snap: Línea", "Snap: Line", "Привязка: линия"),
("Snap: Pared", "Snap: Wall", "Привязка: стена"),
("Sol (PEN)", "Sol (PEN)", "Соль (PEN)"),
("Steam: carátula, descripción, estudio, distribuidor, fecha y género. SteamGridDB: carátula vertical y banner.", "Steam: cover, description, studio, publisher, date and genre. SteamGridDB: vertical cover and banner.", "Steam: обложка, описание, студия, издатель, дата и жанр. SteamGridDB: вертикальная обложка и баннер."),
("TARIFAS", "RATES", "ТАРИФЫ"),
("TENDENCIAS", "TRENDING", "ТРЕНДЫ"),
("Tamaño (px)", "Size (px)", "Размер (px)"),
("Tarifas (textos de display)", "Rates (display texts)", "Тарифы (тексты отображения)"),
("Tiempo (min)", "Time (min)", "Время (мин)"),
("Tolerancia (min)", "Tolerance (min)", "Допуск (мин)"),
("Tolerancia: 0 min", "Tolerance: 0 min", "Допуск: 0 мин"),
("Usuario: solo letras, números, punto, guion y guion bajo.", "User: only letters, numbers, dot, dash and underscore.", "Пользователь: только буквы, цифры, точка, дефис и подчёркивание."),
("VIP: $", "VIP: $", "VIP: $"),
("Velocidad (ms)", "Speed (ms)", "Скорость (ms)"),
("Zoom: 100%", "Zoom: 100%", "Масштаб: 100%"),
("promoción(es)", "promotion(s)", "акция(и)"),
("¿Borrar tus API keys de RAWG y SteamGridDB? Úsalo antes de compartir la carpeta data.", "Delete your RAWG and SteamGridDB API keys? Use it before sharing the data folder.", "Удалить ключи RAWG и SteamGridDB? Используйте перед передачей папки data."),
("¿Tenés PIN? Ingresar con PIN", "Have a PIN? Sign in with PIN", "Есть PIN? Войти по PIN"),
]

# ruido que NO va al catálogo
NOISE = [
    "+ (s.ramTotalMb ? Math.round(s.ramTotalMb / 1024) :", "+ options.key +", "+ skipped +",
    "+ total +", "BUTTON", "CASHIER", "CLIENT", "CONFIGURADOR", "DELETE", "GET", "HTTP",
    "POST", "PUT", "SELECT", "TEXTAREA", "DESTACADO", "LANZAR", "[cfg-cli] no se pudo cargar la configuración",
    "enloquecía",
]


def main() -> None:
    root = pathlib.Path("i18n")
    es_path = root / "es-entradas-todas.json"
    items = json.loads(es_path.read_text(encoding="utf-8"))
    items = [s for s in items if s not in NOISE]
    es_path.write_text(json.dumps(sorted(set(items)), ensure_ascii=False, indent=1), encoding="utf-8")

    en_path = root / "traducciones-en.json"
    ru_path = root / "traducciones-ru.json"
    en = json.loads(en_path.read_text(encoding="utf-8"))
    ru = json.loads(ru_path.read_text(encoding="utf-8"))
    for es, t_en, t_ru in P:
        en[es] = t_en
        ru[es] = t_ru
    en_path.write_text(json.dumps(en, ensure_ascii=False, indent=1), encoding="utf-8")
    ru_path.write_text(json.dumps(ru, ensure_ascii=False, indent=1), encoding="utf-8")

    missing = [s for s in items if s not in en or s not in ru]
    print(f"catálogo: {len(items)} | pendientes: {len(missing)}")
    for s in missing[:15]:
        print("  -", s)


if __name__ == "__main__":
    main()
