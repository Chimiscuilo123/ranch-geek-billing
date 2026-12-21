"""Puente WebSocket ⇄ TCP para probar RFB desde el navegador (solo local)."""

from __future__ import annotations

import argparse
import asyncio

import websockets


async def handler(ws, tcp_host: str, tcp_port: int):
    reader, writer = await asyncio.open_connection(tcp_host, tcp_port)

    async def ws_to_tcp():
        try:
            async for msg in ws:
                if isinstance(msg, str):
                    msg = msg.encode()
                writer.write(msg)
                await writer.drain()
        except Exception:  # noqa: BLE001
            pass
        finally:
            writer.close()

    async def tcp_to_ws():
        try:
            while True:
                data = await reader.read(65536)
                if not data:
                    break
                await ws.send(data)
        except Exception:  # noqa: BLE001
            pass
        finally:
            await ws.close()

    await asyncio.gather(ws_to_tcp(), tcp_to_ws())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=5902)
    ap.add_argument("--rfb-port", type=int, default=5901)
    args = ap.parse_args()

    async def run():
        async with websockets.serve(
            lambda ws: handler(ws, "127.0.0.1", args.rfb_port),
            "127.0.0.1",
            args.port,
            max_size=8 * 1024 * 1024,
        ):
            print(f"WS bridge ws://127.0.0.1:{args.port} -> rfb 127.0.0.1:{args.rfb_port}", flush=True)
            await asyncio.Future()

    asyncio.run(run())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
