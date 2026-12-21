"""Catálogo semilla del menú.

Se usa SOLO la primera vez (o si el operador vacía el catálogo): el cliente
siempre lee el catálogo y la configuración del servidor. Si la base no tiene
`client_games_json`, el servidor siembra este catálogo de ejemplo para que la
instalación nueva ya muestre juegos y portadas.
"""

from __future__ import annotations

import json
import logging

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.models import SystemConfig

log = logging.getLogger(__name__)

SEED_GAMES: list[dict] = [{'id': 'steam-730', 'title': 'Counter-Strike 2', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Acción, Free to Play', 'description': 'Durante las dos últimas décadas, Counter‑Strike ha proporcionado una experiencia competitiva de primer nivel para los millones de jugadores de todo el mundo que contribuyeron a darle forma. Ahora el próximo capítulo en la historia de CS está a punto de comenzar. Hablamos de Counter‑Strike\xa02.', 'iconUrl': '', 'posterUrl': 'media/posters/steam-730.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-730.jpg', 'isFavorite': True, 'isGameOfDay': True, 'isTrending': True, 'enabled': True}, {'id': 'steam-570', 'title': 'Dota 2', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Acción, Estrategia, Free to Play', 'description': 'Cada día, millones de jugadores de todo el mundo entran en batalla como uno de los más de cien héroes de Dota. Y no importa si es su décima hora de juego o la milésima, siempre hay algo nuevo que descubrir.', 'iconUrl': '', 'posterUrl': 'media/posters/steam-570.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-570.jpg', 'isFavorite': True, 'isGameOfDay': True, 'isTrending': False, 'enabled': True}, {'id': 'steam-578080', 'title': 'PUBG: BATTLEGROUNDS', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Acción, Aventura, Multijugador masivo, Free to Play', 'description': '¡PUBG: BATTLEGROUNDS, el shooter con mucho que perder y todo que ganar que empezó el boom de los Battle Royale, es gratuito! Aterriza en mapas muy diversos, saquea armas y suministros únicos, y sobrevive en una zona menguante en la que cada turno podría ser el último.', 'iconUrl': '', 'posterUrl': 'media/posters/steam-578080.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-578080.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-2767030', 'title': 'Marvel Rivals', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Acción, Aventura, Casual, Multijugador masivo, Carreras, Rol, Estrategia, Free to Play', 'description': '¡Marvel Rivals es un juego de disparos de JcJ por equipos de superhéroes! Reúne un equipo de personajes de Marvel y combina sus poderes para idear infinitas estrategias y habilidades de agrupación, y lucha en campos de batalla destruibles y en constante cambio a lo largo del universo de Marvel.', 'iconUrl': '', 'posterUrl': 'media/posters/steam-2767030.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-2767030.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-1172470', 'title': 'Apex Legends', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Acción, Aventura, Free to Play', 'description': 'Apex Legends es el galardonado juego gratuito de acción en primera persona de Respawn Entertainment. Domina un elenco creciente de leyendas con potentes habilidades. Juego estratégico basado en pelotones y jugabilidad innovadora en la nueva evolución del Battle Royale y la acción en primera persona.', 'iconUrl': '', 'posterUrl': 'media/posters/steam-1172470.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-1172470.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-1422450', 'title': 'Deadlock', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Acción', 'description': 'Deadlock es un juego multijugador en fase temprana de desarrollo.', 'iconUrl': '', 'posterUrl': 'media/posters/steam-1422450.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-1422450.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-1086940', 'title': "Baldur's Gate 3", 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Aventura, Rol, Estrategia', 'description': 'Reúne a tu grupo y vuelve a los Reinos Olvidados en un relato de compañerismo y traición, sacrificio y supervivencia, además de la atracción de un poder absoluto.', 'iconUrl': '', 'posterUrl': 'media/posters/steam-1086940.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-1086940.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-1091500', 'title': 'Cyberpunk 2077', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Rol', 'description': 'Cyberpunk 2077 es un RPG de aventura y acción de mundo abierto ambientado en el futuro sombrío de Night City, una peligrosa megalópolis obsesionada con el poder, el glamur y las incesantes modificaciones corporales.', 'iconUrl': '', 'posterUrl': 'media/posters/steam-1091500.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-1091500.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-292030', 'title': 'The Witcher 3: Wild Hunt', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Rol', 'description': 'The Witcher 3: Wild Hunt — Remastered moderniza el célebre título de rol con multitud de mejoras. En la piel de Geralt de Rivia, cazador de monstruos a sueldo, recorre a tus anchas un tétrico mundo a rebosar de fantasía épica en busca de Ciri, tu hija adoptiva.', 'iconUrl': '', 'posterUrl': 'media/posters/steam-292030.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-292030.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-489830', 'title': 'The Elder Scrolls V: Skyrim', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Rol', 'description': 'The Elder Scrolls V: Skyrim Special Edition, ganador de más de 200 premios al “Juego del año”, da vida a la fantasía épica con un nivel de detalle asombroso. La Special Edition incluye el juego aclamado por la crítica y complementos con nuevas funcionalidades.', 'iconUrl': '', 'posterUrl': 'media/posters/steam-489830.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-489830.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-1145360', 'title': 'Hades', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Acción, Indie, Rol', 'description': 'Desafía al dios de los muertos y protagoniza una salvaje fuga del Inframundo en este juego de exploración de mazmorras de los creadores de Bastion, Transistor y Pyre.', 'iconUrl': '', 'posterUrl': 'media/posters/steam-1145360.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-1145360.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-4115450', 'title': 'Phantom Blade Zero', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Acción, Rol', 'description': 'S-GAME presenta Phantom Blade Zero, un juego hecho en Unreal Engine 5 que combina narrativa «wuxia» y acción frenética. Ponte en la piel de Soul, un guerrero al que le quedan 66 días de vida. Enfréntate a asesinos, revela conspiraciones y defiende tus valores a muerte.', 'iconUrl': '', 'posterUrl': 'media/posters/steam-4115450.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-4115450.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-892970', 'title': 'Valheim', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Acción, Aventura, Indie, Rol', 'description': 'Un juego colaborativo de exploración y supervivencia para 1-10 jugadores, ambientado en un más allá generado por procedimientos e inspirado en la cultura vikinga. ¡Lucha, construye y conquista tu camino hacia una saga digna del patrocinio de Odín!', 'iconUrl': '', 'posterUrl': 'media/posters/steam-892970.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-892970.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-227300', 'title': 'Euro Truck Simulator 2', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Indie, Simuladores', 'description': 'Travel across Europe as king of the road, a trucker who delivers important cargo across impressive distances! With dozens of cities to explore, your endurance, skill and speed will all be pushed to their limits.', 'iconUrl': '', 'posterUrl': 'media/posters/steam-227300.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-227300.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-1222670', 'title': 'The Sims 4', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Aventura, Casual, Simuladores, Free to Play', 'description': 'Disfruta del poder de crear y controlar a personas en un mundo virtual donde no hay reglas. ¡Ejerce tu poder con total libertad, diviértete y juega a la vida!', 'iconUrl': '', 'posterUrl': 'media/posters/steam-1222670.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-1222670.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-105600', 'title': 'Terraria', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Acción, Aventura, Indie, Rol', 'description': '¡Cava, lucha, explora, construye! Con este juego de aventuras repleto de acción nada es imposible. ¡Pack de Cuatro también disponible!', 'iconUrl': '', 'posterUrl': 'media/posters/steam-105600.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-105600.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-381210', 'title': 'Dead by Daylight', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Acción', 'description': '10 años de terror. 10 años de sustos y huidas. 10 años de sacrificios brutales y escapatorias emocionantes. Dead by Daylight es un juego de horror de multijugador (4 contra 1) en el que un jugador representa el rol del asesino despiadado y los 4 restantes juegan como supervivientes', 'iconUrl': '', 'posterUrl': 'media/posters/steam-381210.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-381210.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-1966720', 'title': 'Lethal Company', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Acción, Aventura, Indie, Acceso anticipado', 'description': 'A co-op horror about scavenging at abandoned moons to sell scrap to the Company.', 'iconUrl': '', 'posterUrl': 'media/posters/steam-1966720.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-1966720.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-367520', 'title': 'Hollow Knight', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Acción, Aventura, Indie', 'description': '¡Forja tu propio camino en Hollow Knight! Una aventura épica a través de un vasto reino de insectos y héroes que se encuentra en ruinas. Explora cavernas tortuosas, combate contra criaturas corrompidas y entabla amistad con extraños insectos, todo en un estilo clásico en 2D dibujado a mano.', 'iconUrl': '', 'posterUrl': 'media/posters/steam-367520.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-367520.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'steam-413150', 'title': 'Stardew Valley', 'exePath': '', 'arguments': '', 'categories': [], 'genre': 'Indie, Rol, Simuladores', 'description': 'Acabas de heredar la vieja parcela agrícola de tu abuelo de Stardew Valley. Decides partir hacia una nueva vida con unas herramientas usadas y algunas monedas. ¿Te ves capaz de vivir de la tierra y convertir estos campos descuidados en un hogar próspero?', 'iconUrl': '', 'posterUrl': 'media/posters/steam-413150.jpg', 'bannerUrl': 'media/wallpapers/steam-hero-413150.jpg', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'local-bada-2-cashier-badacashier-exe', 'title': 'Bada Cashier', 'exePath': 'Bada 2\\cashier\\BadaCashier.exe', 'arguments': '', 'categories': ['Instalados'], 'genre': 'Plataforma del local', 'description': 'Caja/administración de la plataforma Bada.', 'iconUrl': '', 'posterUrl': '', 'bannerUrl': '', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'local-bada-2-nserver-serverclient-exe', 'title': 'Bada Client', 'exePath': 'Bada 2\\nserver\\ServerClient.exe', 'arguments': '', 'categories': ['Instalados'], 'genre': 'Plataforma del local', 'description': 'Cliente de juego de la plataforma Bada.', 'iconUrl': '', 'posterUrl': '', 'bannerUrl': '', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'local-bnet-bnet-cafe-client-bnet-cafe-client-bnet-cafe-client-exe', 'title': 'BNet Cafe Client', 'exePath': 'bnet\\BNet.Cafe.Client\\BNet.Cafe.Client\\BNet.Cafe.Client.exe', 'arguments': '', 'categories': ['Instalados'], 'genre': 'Plataforma del local', 'description': 'Cliente de la plataforma BNet.', 'iconUrl': '', 'posterUrl': '', 'bannerUrl': '', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'local-bnet-bnet-cafe-websocket-bnet-cafe-websocket-bnet-cafe-websocket-exe', 'title': 'BNet Websocket', 'exePath': 'bnet\\BNet.Cafe.Websocket\\BNet.Cafe.Websocket\\BNet.Cafe.Websocket.exe', 'arguments': '', 'categories': ['Instalados'], 'genre': 'Servicio del local', 'description': 'Servicio de comunicación de BNet.', 'iconUrl': '', 'posterUrl': '', 'bannerUrl': '', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}, {'id': 'local-bada-2-updateserver-badaupdateplat-nt-exe', 'title': 'Bada Update', 'exePath': 'Bada 2\\updateserver\\BadaUpdatePlat_nt.exe', 'arguments': '', 'categories': ['Instalados'], 'genre': 'Servicio del local', 'description': 'Actualizador de la plataforma Bada.', 'iconUrl': '', 'posterUrl': '', 'bannerUrl': '', 'isFavorite': False, 'isGameOfDay': False, 'isTrending': False, 'enabled': True}]


SEED_MENU_DEFAULTS: dict[str, str] = {
    "shopName": "Ranch-Geek",
    "tagline": "Tu cyber, tus juegos",
    "branchName": "Sucursal principal",
    "language": "es",
    "themePreset": "midnight",
    "columns": 4,
    "showClock": True,
    "showBalance": True,
    "showRates": True,
    "landingWallpapers": [],
    "libraryWallpapers": [],
}


def _empty_games(value: str | None) -> bool:
    try:
        data = json.loads(value or "[]")
    except (TypeError, ValueError):
        return True
    if isinstance(data, dict):
        data = data.get("games")
    return not isinstance(data, list) or not data


def _is_bada_or_bnet_game(game: object) -> bool:
    if not isinstance(game, dict):
        return False
    gid = str(game.get("id") or "").lower()
    title = str(game.get("title") or "").strip().lower()
    exe = str(game.get("exePath") or "").replace("/", "\\").lower()
    return (
        gid.startswith("local-bada-")
        or gid.startswith("local-bnet-")
        or title.startswith("bada")
        or title.startswith("bnet")
        or "bada 2\\" in exe
        or "\\bnet\\" in exe
    )


async def remove_bada_games(db: AsyncSession) -> int:
    """Quita del catálogo guardado los juegos Bada/BNet de instalaciones viejas."""
    fila = (
        await db.execute(select(SystemConfig).where(SystemConfig.key == "client_games_json"))
    ).scalar_one_or_none()
    if fila is None or not fila.value:
        return 0
    try:
        data = json.loads(fila.value)
    except (TypeError, ValueError):
        return 0
    games = data.get("games") if isinstance(data, dict) else data
    if not isinstance(games, list):
        return 0
    filtered = [game for game in games if not _is_bada_or_bnet_game(game)]
    removed = len(games) - len(filtered)
    if not removed:
        return 0
    if isinstance(data, dict):
        data["games"] = filtered
    else:
        data = filtered
    fila.value = json.dumps(data, ensure_ascii=False)
    await db.commit()
    log.info("Juegos Bada/BNet eliminados del catálogo: %s", removed)
    return removed


async def seed_menu_catalog(db: AsyncSession) -> bool:
    """Si el catálogo está vacío, siembra `SEED_GAMES`. Devuelve True si sembró."""
    fila = (
        await db.execute(select(SystemConfig).where(SystemConfig.key == "client_games_json"))
    ).scalar_one_or_none()
    if fila is not None and not _empty_games(fila.value):
        return False
    valor = json.dumps({"schema_version": 1, "games": SEED_GAMES}, ensure_ascii=False)
    if fila is None:
        db.add(SystemConfig(key="client_games_json", value=valor))
    else:
        fila.value = valor
    # Menú: completar solo las claves que falten, sin pisar lo configurado.
    fila_menu = (
        await db.execute(select(SystemConfig).where(SystemConfig.key == "client_menu_json"))
    ).scalar_one_or_none()
    actual: dict = {}
    if fila_menu is not None and fila_menu.value:
        try:
            actual = json.loads(fila_menu.value) or {}
        except (TypeError, ValueError):
            actual = {}
    if not isinstance(actual, dict):
        actual = {}
    cambio = False
    for clave, valor_default in SEED_MENU_DEFAULTS.items():
        if clave not in actual:
            actual[clave] = valor_default
            cambio = True
    if fila_menu is None:
        db.add(SystemConfig(key="client_menu_json", value=json.dumps(actual, ensure_ascii=False)))
        cambio = True
    elif cambio:
        fila_menu.value = json.dumps(actual, ensure_ascii=False)
    await db.commit()
    log.info(
        "Catálogo semilla cargado: %s juegos (el cliente los lee del servidor)",
        len(SEED_GAMES),
    )
    return True
