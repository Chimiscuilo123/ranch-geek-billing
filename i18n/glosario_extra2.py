# -*- coding: utf-8 -*-
"""Segunda ampliación del glosario + limpieza de fragmentos de código del catálogo."""
import json
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import glosario_auto as ga  # noqa: E402

EXTRA = {
    "pudo": ("could", "мог"), "todavía": ("still", "ещё"), "guion": ("dash", "дефис"),
    "trim": ("trim", "trim"), "cobertura": ("coverage", "покрытие"),
    "json": ("JSON", "JSON"), "admin": ("admin", "админ"),
    "cajero": ("cashier", "кассир"), "categorías": ("categories", "категории"),
    "bajo": ("low", "низкий"), "baja": ("low", "низкая"),
    "barra": ("bar", "панель"), "icono": ("icon", "иконка"),
    "guardados": ("saved", "сохранённые"), "guardadas": ("saved", "сохранённые"),
    "dashboard": ("dashboard", "дашборд"), "partidas": ("saves", "сохранения"),
    "portada": ("landing", "обложка"), "string": ("string", "строка"),
    "preset": ("preset", "пресет"), "presets": ("presets", "пресеты"),
    "biblioteca": ("library", "библиотека"), "accesos": ("shortcuts", "ярлыки"),
    "rápidos": ("quick", "быстрые"), "actualizado": ("updated", "обновлён"),
    "acceso": ("access", "доступ"), "alta": ("create", "создание"),
    "heredado": ("inherited", "наследуемый"), "borrar": ("delete", "удалить"),
    "paredes": ("walls", "стены"), "botón": ("button", "кнопка"),
    "botones": ("buttons", "кнопки"), "punto": ("point", "точка"),
    "puntos": ("points", "баллы"), "letras": ("letters", "буквы"),
    "números": ("numbers", "цифры"), "promociones": ("promotions", "акции"),
    "impresión": ("printing", "печать"), "cuenta": ("account", "аккаунт"),
    "cuentas": ("accounts", "аккаунты"), "leer": ("read", "читать"),
    "margen": ("margin", "отступ"), "peso": ("weight", "вес"),
    "premios": ("rewards", "награды"), "wallpapers": ("wallpapers", "обои"),
    "velocidad": ("speed", "скорость"), "abajo": ("bottom", "вниз"),
    "izquierda": ("left", "влево"), "derecha": ("right", "вправо"),
    "arriba": ("top", "вверх"), "eliminado": ("deleted", "удалён"),
    "eliminada": ("deleted", "удалена"), "área": ("area", "зона"),
    "plano": ("floor plan", "план"), "principal": ("main", "основной"),
    "seleccionado": ("selected", "выбранный"), "seleccionada": ("selected", "выбранная"),
    "guardan": ("are saved", "сохраняются"), "pedidos": ("orders", "заказы"),
    "ctrl": ("Ctrl", "Ctrl"), "local": ("local", "локальный"),
    "identificador": ("identifier", "идентификатор"),
    "plantilla": ("template", "шаблон"), "recargo": ("surcharge", "надбавка"),
    "alinear": ("align", "выровнять"), "elemento": ("element", "элемент"),
    "elementos": ("elements", "элементы"), "steamgriddb": ("SteamGridDB", "SteamGridDB"),
    "advertencia": ("warning", "предупреждение"),
    "advertencias": ("warnings", "предупреждения"),
    "advertir": ("warn", "предупреждать"), "transferencias": ("transfers", "переводы"),
    "acercarse": ("get close", "приблизиться"), "final": ("end", "конец"),
    "balance": ("balance", "баланс"), "rotación": ("rotation", "поворот"),
    "inscripción": ("enrollment", "регистрация"), "cuota": ("fee", "взнос"),
    "artículos": ("items", "товары"), "artículo": ("item", "товар"),
    "integración": ("integration", "интеграция"),
    "integraciones": ("integrations", "интеграции"),
    "interpretar": ("interpret", "интерпретировать"),
    "arrastrar": ("drag", "перетащить"), "arrastrá": ("drag", "перетащите"),
    "bibliotecas": ("libraries", "библиотеки"),
    "administradores": ("administrators", "администраторы"),
    "cajeros": ("cashiers", "кассиры"), "velocidades": ("speeds", "скорости"),
    "estilos": ("styles", "стили"), "del": ("of the", "от"),
    "borrador": ("draft", "черновик"), "superior": ("upper", "верхний"),
    "inferior": ("lower", "нижний"), "lateral": ("side", "боковой"),
    "deslizante": ("slider", "ползунок"), "diapositiva": ("slide", "слайд"),
    "pestaña": ("tab", "вкладка"), "pestañas": ("tabs", "вкладки"),
    "apagar": ("shut down", "выключить"), "encender": ("power on", "включить"),
    "reiniciar": ("restart", "перезагрузить"), "apagarse": ("shut down", "выключиться"),
    "componentes": ("components", "компоненты"),
    "rendimiento": ("performance", "производительность"),
    "supervisión": ("monitoring", "мониторинг"),
    "requerido": ("required", "требуется"), "requerida": ("required", "требуется"),
    "duplicado": ("duplicate", "дубликат"), "inválido": ("invalid", "неверный"),
    "inválida": ("invalid", "неверная"), "válido": ("valid", "верный"),
    "vacía": ("empty", "пустая"), "vacío": ("empty", "пустой"),
    "expirado": ("expired", "истёк"), "expirada": ("expired", "истекла"),
    "vencido": ("expired", "истёк"), "renovación": ("renewal", "продление"),
    "del": ("of the", "от"), "ninguno": ("none", "нет"),
    "parámetro": ("parameter", "параметр"), "parámetros": ("parameters", "параметры"),
    "frecuencia": ("frequency", "частота"), "intervalo": ("interval", "интервал"),
    "cada": ("every", "каждый"), "durante": ("during", "во время"),
    "detrás": ("behind", "за"), "delante": ("in front", "перед"),
    "dentro": ("inside", "внутри"), "fuera": ("outside", "снаружи"),
    "cerca": ("near", "рядом"), "lejos": ("far", "далеко"),
    "dentro de": ("inside", "внутри"), "fuera de": ("outside", "вне"),
}


def clean_catalog() -> None:
    """Quita del catálogo los fragmentos de código que no son texto de interfaz."""
    p = pathlib.Path("i18n/es-entradas-todas.json")
    items = json.loads(p.read_text(encoding="utf-8"))
    bad = re.compile(r"^\s*[)\]}(,:;+*/]|\.\w+\s*[\(:]|\?\s|\|\||&&|=>|\$\{")
    kept = [s for s in items if not bad.search(s) and not re.match(r"^[A-Za-z_$][\w$.]*\s*[:(]", s)]
    p.write_text(json.dumps(sorted(set(kept)), ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"catálogo: {len(items)} → {len(kept)} (sin fragmentos de código)")


def main() -> None:
    clean_catalog()
    ga.G.update(EXTRA)
    ga.main()


if __name__ == "__main__":
    main()
