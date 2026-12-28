"""Authenticated LAN receiver for OpenIPTV protocol v1."""
import asyncio
import base64
import binascii
import hashlib
import hmac
import json
import math
from uuid import uuid4

from aiohttp import WSMsgType, web
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util

PHASES = {"idle", "connecting", "playing", "rebuffering", "recovering", "paused", "seeking", "ended", "failed"}
KINDS = {"live", "movie", "episode", "catchup"}


def parse_state(message):
    """Validate and retain only supported metadata."""
    if not isinstance(message.get("phase"), str) or message["phase"] not in PHASES or type(message.get("visible")) is not bool:
        return None
    state = {"phase": message["phase"], "visible": message["visible"]}
    for key in ("title", "group", "series", "episode_title", "programme", "media_key"):
        value = message.get(key)
        state[key] = value[:512] if isinstance(value, str) else None
    kind = message.get("kind")
    state["kind"] = kind if isinstance(kind, str) and kind in KINDS else None
    for key in ("season", "episode", "position", "duration", "programme_start", "programme_end", "last_refresh"):
        value = message.get(key)
        state[key] = value if type(value) in (int, float) and 0 <= value <= 1e12 and math.isfinite(value) else None
    for key in ("paused", "seekable", "catalogue", "can_navigate", "catalogue_images", "refresh_supported", "refreshing", "can_refresh"):
        state[key] = message.get(key) is True
    return state


class Bridge:
    def __init__(self, host, port, tv_ip, token):
        self.host = host
        self.port = port
        self.tv_ip = tv_ip
        self._token = token
        self._runner = None
        self._socket = None
        self._pending = {}
        self._listeners = set()
        self.state = {}
        self.image = None
        self.image_hash = None
        self.updated_at = None
        self.available = False

    def subscribe(self, callback):
        self._listeners.add(callback)
        return lambda: self._listeners.discard(callback)

    def _notify(self):
        for callback in tuple(self._listeners):
            callback()

    def _clear(self):
        self.state = {}
        self.image = None
        self.image_hash = None
        self.available = False
        self.updated_at = None
        for future in self._pending.values():
            if not future.done():
                future.set_result((False, None))
        self._pending.clear()
        self._notify()

    async def start(self):
        app = web.Application(client_max_size=8192)
        app.router.add_get("/", self._handler)
        self._runner = web.AppRunner(app, access_log=None)
        await self._runner.setup()
        try:
            await web.TCPSite(self._runner, self.host, self.port).start()
        except BaseException:
            await self._runner.cleanup()
            self._runner = None
            raise

    async def close(self):
        if self._socket is not None:
            await self._socket.close()
        if self._runner is not None:
            await self._runner.cleanup()
            self._runner = None
        self._clear()

    async def _handler(self, request):
        if request.remote != self.tv_ip:
            raise web.HTTPForbidden()
        ws = web.WebSocketResponse(max_msg_size=65536, heartbeat=10)
        await ws.prepare(request)
        try:
            hello = await ws.receive_json(timeout=5)
            token = hello.get("token") if isinstance(hello, dict) else None
            if (not isinstance(token, str) or not hmac.compare_digest(token.encode(), self._token.encode())
                    or hello.get("type") != "hello" or hello.get("protocol") != 1):
                await ws.close(code=1008, message=b"Authentication failed")
                return ws
            old = self._socket
            self._socket = ws
            self._clear()
            if old is not None:
                await old.close()
            await ws.send_json({"type": "welcome", "protocol": 1})
            loop = asyncio.get_running_loop()
            last_state = loop.time()
            while self._socket is ws:
                remaining = 12 - (loop.time() - last_state)
                if remaining <= 0:
                    break
                message = await ws.receive(timeout=remaining)
                if message.type != WSMsgType.TEXT:
                    if message.type in (WSMsgType.CLOSE, WSMsgType.CLOSED, WSMsgType.ERROR):
                        break
                    continue
                try:
                    data = json.loads(message.data)
                except ValueError:
                    continue
                if not isinstance(data, dict):
                    continue
                if data.get("type") == "state":
                    state = parse_state(data)
                    if state is not None:
                        last_state = loop.time()
                        if state.get("media_key") != self.state.get("media_key") or not state["visible"]:
                            self.image = None
                            self.image_hash = None
                        changed = state != self.state
                        self.state = state
                        self.available = state["visible"]
                        if changed:
                            self.updated_at = dt_util.utcnow()
                            self._notify()
                elif data.get("type") == "artwork":
                    encoded = data.get("data")
                    if (self.available and self.state.get("media_key") is not None
                            and data.get("media_key") == self.state["media_key"]
                            and isinstance(encoded, str) and len(encoded) <= 60000):
                        try:
                            image = base64.b64decode(encoded, validate=True)
                        except (ValueError, binascii.Error):
                            continue
                        if image.startswith(b"\xff\xd8") and image.endswith(b"\xff\xd9"):
                            self.image = image
                            self.image_hash = hashlib.sha256(image).hexdigest()[:16]
                            self._notify()
                elif data.get("type") == "result":
                    identifier = data.get("id")
                    future = self._pending.get(identifier) if isinstance(identifier, str) else None
                    if future is not None and not future.done():
                        future.set_result((data.get("ok") is True, data.get("data")))
        except (asyncio.TimeoutError, ValueError, TypeError, ConnectionError):
            pass
        finally:
            if self._socket is ws:
                self._socket = None
                self._clear()
            await ws.close()
        return ws

    async def command(self, command, **fields):
        ws = self._socket
        if not self.available or ws is None or ws.closed:
            raise HomeAssistantError("OpenIPTV is not connected")
        identifier = uuid4().hex
        future = asyncio.get_running_loop().create_future()
        self._pending[identifier] = future
        try:
            await ws.send_json({"type": "command", "id": identifier, "command": command, **fields})
            timeout = 90 if command == "refresh" else 40 if command in ("browse", "search", "open", "image") else 5
            ok, data = await asyncio.wait_for(future, timeout=timeout)
            if not ok:
                raise HomeAssistantError("OpenIPTV did not accept the command (content unavailable or player busy)")
            return data
        except (asyncio.TimeoutError, ConnectionError) as err:
            raise HomeAssistantError("OpenIPTV did not respond") from err
        finally:
            self._pending.pop(identifier, None)
