"""Local-only test receiver for the experimental OpenIPTV bridge. Requires websockets 15."""
import argparse
import asyncio
import getpass
import hmac
import json
import uuid

from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed


async def run(host: str, port: int, token: str):
    clients = set()

    async def handler(ws):
        try:
            hello = json.loads(await asyncio.wait_for(ws.recv(), 5))
            candidate = hello.get("token", "")
            if (
                hello.get("type") != "hello"
                or hello.get("protocol") != 1
                or not isinstance(candidate, str)
                or not hmac.compare_digest(candidate.encode(), token.encode())
            ):
                await ws.close(code=1008, reason="Authentication failed")
                return
            clients.add(ws)
            await ws.send(json.dumps({"type": "welcome", "protocol": 1}))
            print("Authenticated player:", ws.remote_address, flush=True)
            async for raw in ws:
                message = json.loads(raw)
                if message.get("type") == "state":
                    # Never echo arbitrary payloads, tokens, or provider URLs.
                    keys = ("visible", "phase", "title", "kind", "group", "series",
                            "season", "episode", "position", "duration", "paused", "seekable")
                    print("STATE", json.dumps({k: message.get(k) for k in keys},
                                              ensure_ascii=False), flush=True)
                elif message.get("type") == "result":
                    print("RESULT", message.get("id"), message.get("ok"), flush=True)
        except (ConnectionClosed, TimeoutError, ValueError, AttributeError):
            pass
        finally:
            clients.discard(ws)

    async with serve(handler, host, port, max_size=8192, ping_interval=20):
        print(f"Listening on {host}:{port}. Commands: play, pause, stop, seek SECONDS, quit")
        while True:
            try:
                line = (await asyncio.to_thread(input, "> ")).strip().split()
            except EOFError:
                return
            if not line:
                continue
            if line == ["quit"]:
                return
            if not clients:
                print("No authenticated player")
                continue
            command = line[0]
            payload = {"type": "command", "id": uuid.uuid4().hex, "command": command}
            if command == "seek" and len(line) == 2:
                try:
                    payload["seconds"] = float(line[1])
                except ValueError:
                    print("Invalid position")
                    continue
            elif command not in ("play", "pause", "stop") or len(line) != 1:
                print("Unknown command")
                continue
            if len(clients) != 1:
                print("Expected exactly one authenticated player")
                continue
            for ws in list(clients):
                try:
                    await ws.send(json.dumps(payload, allow_nan=False))
                except (ConnectionClosed, ValueError):
                    print("Command not sent")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, help="Local LAN address")
    parser.add_argument("--port", type=int, default=8766)
    args = parser.parse_args()
    secret = getpass.getpass("Bridge token (at least 32 characters): ")
    if len(secret) < 32:
        parser.error("Token too short")
    asyncio.run(run(args.host, args.port, secret))
