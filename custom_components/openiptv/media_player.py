"""Native Home Assistant media player backed by the reverse bridge."""
from homeassistant.components.media_player import (
    BrowseMedia,
    MediaPlayerEntity,
    MediaClass,
    MediaPlayerEntityFeature,
    MediaPlayerState,
    MediaType,
)
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.components.media_player.browse_media import SearchMedia
from homeassistant.exceptions import HomeAssistantError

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
        features = MediaPlayerEntityFeature(0)
        if not self.available:
            return features
        if state.get("catalogue"):
            features |= MediaPlayerEntityFeature.BROWSE_MEDIA | MediaPlayerEntityFeature.SEARCH_MEDIA
            if state.get("can_navigate"):
                features |= MediaPlayerEntityFeature.PLAY_MEDIA
        if state.get("kind"):
            features |= MediaPlayerEntityFeature.PLAY | MediaPlayerEntityFeature.PAUSE
            if not state.get("catalogue") or state.get("can_navigate"):
                features |= MediaPlayerEntityFeature.STOP
            if state.get("seekable"):
                features |= MediaPlayerEntityFeature.SEEK
            if state.get("can_navigate") and state.get("catalogue"):
                features |= MediaPlayerEntityFeature.NEXT_TRACK | MediaPlayerEntityFeature.PREVIOUS_TRACK
        return features

    @property
    def media_title(self):
        state = self.bridge.state
        return state.get("episode_title") or state.get("programme") or state.get("title")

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
            return self.bridge.state.get("title")
        return None

    @property
    def media_content_type(self):
        return {"live": MediaType.CHANNEL, "movie": MediaType.MOVIE,
                "episode": MediaType.EPISODE, "catchup": MediaType.VIDEO}.get(self.bridge.state.get("kind"))

    @property
    def media_duration(self):
        value = self.bridge.state.get("duration")
        return round(value) if value is not None else None

    @property
    def media_position(self):
        value = self.bridge.state.get("position")
        return round(value) if value is not None else None

    @property
    def media_position_updated_at(self):
        return self.bridge.updated_at

    async def async_media_play(self):
        await self.bridge.command("play")

    async def async_media_pause(self):
        await self.bridge.command("pause")

    async def async_media_stop(self):
        if self.bridge.available and not self.bridge.state.get("kind"):
            return
        await self.bridge.command("stop")

    async def async_media_seek(self, position):
        await self.bridge.command("seek", seconds=position)

    @property
    def media_image_hash(self):
        return self.bridge.image_hash

    async def async_get_media_image(self):
        if self.bridge.image is not None:
            return self.bridge.image, "image/jpeg"
        return None, None

    @property
    def app_name(self):
        return "OpenIPTV"

    @property
    def extra_state_attributes(self):
        state = self.bridge.state
        return {key: state[key] for key in (
            "group", "programme", "programme_start", "programme_end", "title",
            "last_refresh", "refreshing", "can_refresh", "refresh_supported"
        ) if state.get(key) is not None}

    async def async_media_next_track(self):
        await self.bridge.command("next")

    async def async_media_previous_track(self):
        await self.bridge.command("previous")

    def _catalogue_rows(self, data):
        if not isinstance(data, list):
            raise HomeAssistantError("Invalid OpenIPTV catalogue response")
        types = {
            "folder": (MediaClass.DIRECTORY, "directory", False, True),
            "channel": (MediaClass.CHANNEL, MediaType.CHANNEL, True, False),
            "movie": (MediaClass.MOVIE, MediaType.MOVIE, True, False),
            "series": (MediaClass.TV_SHOW, MediaType.TVSHOW, False, True),
            "episode": (MediaClass.EPISODE, MediaType.EPISODE, True, False),
        }
        rows = []
        for item in data[:40]:
            if not isinstance(item, dict):
                continue
            kind, identifier, title = item.get("kind"), item.get("id"), item.get("title")
            if not isinstance(kind, str) or kind not in types or not isinstance(identifier, str) or not identifier.isascii() or not identifier.isdigit() or len(identifier) > 20 or not isinstance(title, str):
                continue
            media_class, media_type, can_play, can_expand = types[kind]
            rows.append(BrowseMedia(
                media_class=media_class, media_content_id=identifier, media_content_type=media_type,
                title=title[:250], can_play=can_play, can_expand=can_expand,
                thumbnail=self.get_browse_image_url(media_type, identifier, item["image"])
                if self.bridge.artwork.valid_key(item.get("image")) else None,
            ))
        return rows

    async def async_browse_media(self, media_content_type=None, media_content_id=None):
        identifier = media_content_id or ""
        if identifier and (not identifier.isascii() or not identifier.isdigit() or len(identifier) > 20):
            raise HomeAssistantError("Invalid OpenIPTV catalogue identifier")
        rows = self._catalogue_rows(await self.bridge.command("browse", item=identifier))
        return BrowseMedia(
            media_class=MediaClass.DIRECTORY, media_content_id=identifier,
            media_content_type=media_content_type or "directory", title="OpenIPTV",
            can_play=False, can_expand=True, children=rows, can_search=True,
        )

    async def async_search_media(self, query):
        rows = self._catalogue_rows(await self.bridge.command("search", query=query.search_query[:120]))
        return SearchMedia(result=rows)

    async def async_play_media(self, media_type, media_id, **kwargs):
        if (media_type not in (MediaType.CHANNEL, MediaType.MOVIE, MediaType.EPISODE)
                or not isinstance(media_id, str) or not media_id.isascii() or not media_id.isdigit() or len(media_id) > 20):
            raise HomeAssistantError("Select content from the OpenIPTV media browser")
        await self.bridge.command("open", item=media_id)

    async def async_get_browse_image(self, media_content_type, media_content_id, media_image_id=None):
        if (not isinstance(media_content_id, str) or not media_content_id.isascii()
                or not media_content_id.isdigit() or len(media_content_id) > 20):
            return None, None
        image = await self.bridge.artwork.get(media_content_id, media_image_id)
        return (image, "image/jpeg") if image else (None, None)
