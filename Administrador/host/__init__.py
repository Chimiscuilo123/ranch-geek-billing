"""Host nativo del administrador Ranch-Geek (WebView2).

La UI vive en `../ui` y se sirve desde un FastAPI local en 127.0.0.1.
A diferencia del cliente, el admin casi no necesita código nativo: todo es
HTTP + WebSocket contra el servidor de facturación. Solo aporta la ventana
WebView2, el proxy (sin CORS) y los datos de ejemplo del modo demo.
"""

__version__ = "1.1.1-beta"



