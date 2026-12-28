"""Native Home Assistant media player backed by the reverse bridge."""
from homeassistant.components.media_player import (
    MediaPlayerEntity,
    MediaPlayerEntityFeature,
    MediaPlayerState,
    MediaType,
)
from homeassistant.helpers.device_registry import DeviceInfo

from .const import DOMAIN


async def async_setup_entry(hass, entry, async_add_entities):
    async_add_entities([OpenIPTVPlayer(entry)])


class OpenIPTVPlayer(MediaPlayerEntity):
    _attr_should_poll = False
    _attr_has_entity_name = True
    _attr_name = None

    def __init__(self, entry):
        self.bridge = entry.runtime_data
        self._attr_unique_id = entry.entry_id
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, entry.entry_id)}, name="OpenIPTV",
            manufacturer="OpenIPTV", model="Tizen player",
        )

    async def async_added_to_hass(self):
        await super().async_added_to_hass()
        self.async_on_remove(self.bridge.subscribe(self.async_write_ha_state))

    @property
    def available(self):
        return self.bridge.available

    @property
    def state(self):
        return {
            "playing": MediaPlayerState.PLAYING,
            "paused": MediaPlayerState.PAUSED,
            "connecting": MediaPlayerState.BUFFERING,
            "rebuffering": MediaPlayerState.BUFFERING,
            "recovering": MediaPlayerState.BUFFERING,
            "seeking": MediaPlayerState.BUFFERING,
        }.get(self.bridge.state.get("phase"), MediaPlayerState.IDLE)

    @property
    def supported_features(self):
        state = self.bridge.state
        if not self.available or not state.get("kind"):
            return MediaPlayerEntityFeature(0)
        features = MediaPlayerEntityFeature.PLAY | MediaPlayerEntityFeature.PAUSE | MediaPlayerEntityFeature.STOP
        if state.get("seekable"):
            features |= MediaPlayerEntityFeature.SEEK
        return features

    @property
    def media_title(self):
        return self.bridge.state.get("title")

    @property
    def media_series_title(self):
        return self.bridge.state.get("series")

    @property
    def media_season(self):
        return self.bridge.state.get("season")

    @property
    def media_episode(self):
        return self.bridge.state.get("episode")

    @property
    def media_channel(self):
        if self.bridge.state.get("kind") == "live":
            return self.media_title
        return None

    @property
    def media_content_type(self):
        return {"live": MediaType.CHANNEL, "movie": MediaType.MOVIE,
                "episode": MediaType.EPISODE, "catchup": MediaType.VIDEO}.get(self.bridge.state.get("kind"))

    @property
    def media_duration(self):
        return self.bridge.state.get("duration")

    @property
    def media_position(self):
        return self.bridge.state.get("position")

    @property
    def media_position_updated_at(self):
        return self.bridge.updated_at

    async def async_media_play(self):
        await self.bridge.command("play")

    async def async_media_pause(self):
        await self.bridge.command("pause")

    async def async_media_stop(self):
        await self.bridge.command("stop")

    async def async_media_seek(self, position):
        await self.bridge.command("seek", seconds=position)
