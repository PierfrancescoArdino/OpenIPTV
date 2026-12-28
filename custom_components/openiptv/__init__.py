"""OpenIPTV integration."""
from homeassistant.const import CONF_HOST, CONF_PORT
from homeassistant.exceptions import ConfigEntryNotReady

from .bridge import Bridge
from .artwork import ArtworkCache
from .const import PLATFORMS


async def async_setup_entry(hass, entry):
    data = entry.data
    bridge = Bridge(data[CONF_HOST], data[CONF_PORT], data["tv_ip"], data["token"])
    try:
        await bridge.start()
    except OSError as err:
        raise ConfigEntryNotReady(f"Cannot bind OpenIPTV LAN listener: {err}") from err
    bridge.artwork = ArtworkCache(hass, entry.entry_id, bridge)
    try:
        await bridge.artwork.load()
    except (OSError, ValueError):
        pass
    entry.runtime_data = bridge
    try:
        await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    except BaseException:
        await bridge.close()
        raise
    return True


async def async_unload_entry(hass, entry):
    if not await hass.config_entries.async_unload_platforms(entry, PLATFORMS):
        return False
    await entry.runtime_data.close()
    return True
