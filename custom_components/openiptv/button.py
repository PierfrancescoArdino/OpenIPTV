"""Manual catalogue refresh."""
from homeassistant.components.button import ButtonEntity
from homeassistant.helpers.device_registry import DeviceInfo
from .const import DOMAIN


async def async_setup_entry(hass, entry, async_add_entities):
    async_add_entities([RefreshButton(entry)])


class RefreshButton(ButtonEntity):
    _attr_has_entity_name = True
    _attr_translation_key = "refresh_catalogue"
    _attr_icon = "mdi:refresh"
    _attr_should_poll = False

    def __init__(self, entry):
        self.bridge = entry.runtime_data
        self._attr_unique_id = entry.entry_id + "_refresh_catalogue"
        self._attr_device_info = DeviceInfo(identifiers={(DOMAIN, entry.entry_id)}, name="OpenIPTV")

    @property
    def available(self):
        return self.bridge.available and self.bridge.state.get("can_refresh", False)

    async def async_added_to_hass(self):
        await super().async_added_to_hass()
        self.async_on_remove(self.bridge.subscribe(self.async_write_ha_state))

    async def async_press(self):
        await self.bridge.command("refresh")
