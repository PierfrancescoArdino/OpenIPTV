"""Bounded local cache for catalogue thumbnails, with no external URLs."""
import asyncio
import base64
import binascii
import re
import time
from collections import OrderedDict

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.storage import Store

_KEY = re.compile(r"[0-9a-f]{16}")
_MAX = 128
_TTL = 7 * 86400


class ArtworkCache:
    def __init__(self, hass, entry_id, bridge):
        self.bridge = bridge
        self.store = Store(hass, 1, f"openiptv.artwork.{entry_id}", private=True)
        self.items = OrderedDict()
        self.lock = asyncio.Lock()

    @staticmethod
    def valid_key(key):
        return isinstance(key, str) and _KEY.fullmatch(key) is not None

    @staticmethod
    def decode(value):
        if not isinstance(value, str) or len(value) > 60000:
            return None
        try:
            image = base64.b64decode(value, validate=True)
        except (ValueError, binascii.Error):
            return None
        return image if image.startswith(b"\xff\xd8") and image.endswith(b"\xff\xd9") else None

    async def load(self):
        data = await self.store.async_load()
        if not isinstance(data, dict):
            return
        now = time.time()
        for key, entry in list(data.items())[-_MAX:]:
            if (self.valid_key(key) and isinstance(entry, list) and len(entry) == 2
                    and isinstance(entry[0], (float, int)) and 0 <= now - entry[0] < _TTL
                    and self.decode(entry[1]) is not None):
                self.items[key] = entry

    async def get(self, identifier, key):
        if not self.valid_key(key):
            return None
        async with self.lock:
            now = time.time()
            cached = self.items.get(key)
            if cached and 0 <= now - cached[0] < _TTL:
                self.items.move_to_end(key)
                return self.decode(cached[1])
            try:
                encoded = await self.bridge.command("image", item=identifier, image=key)
            except HomeAssistantError:
                return None
            image = self.decode(encoded)
            if image is None:
                return None
            self.items[key] = [now, encoded]
            self.items.move_to_end(key)
            while len(self.items) > _MAX:
                self.items.popitem(last=False)
            self.store.async_delay_save(lambda: dict(self.items), 15)
            return image
