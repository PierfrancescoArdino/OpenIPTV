"""Opt-in automatic refresh while OpenIPTV is idle."""
from datetime import timedelta
import time

from homeassistant.components.number import RestoreNumber
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.event import async_track_time_interval
from .const import DOMAIN


async def async_setup_entry(hass, entry, async_add_entities):
    async_add_entities([RefreshInterval(entry)])


class RefreshInterval(RestoreNumber):
    _attr_has_entity_name = True
    _attr_translation_key = "refresh_interval"
    _attr_icon = "mdi:timer-sync-outline"
    _attr_native_min_value = 0
    _attr_native_max_value = 48
    _attr_native_step = 1
    _attr_native_unit_of_measurement = "h"
    _attr_native_value = 0
    _attr_should_poll = False

    def __init__(self, entry):
        self.bridge = entry.runtime_data
        self._attr_unique_id = entry.entry_id + "_refresh_interval"
        self._attr_device_info = DeviceInfo(identifiers={(DOMAIN, entry.entry_id)}, name="OpenIPTV")
        self.last_attempt = 0
        self.busy = False

    async def async_added_to_hass(self):
        await super().async_added_to_hass()
        restored = await self.async_get_last_number_data()
        if restored and restored.native_value is not None:
            self._attr_native_value = max(0, min(48, restored.native_value))
        self.async_on_remove(async_track_time_interval(self.hass, self._tick, timedelta(minutes=5)))

    async def async_set_native_value(self, value):
        self._attr_native_value = value
        self.async_write_ha_state()

    async def _tick(self, _now):
        state = self.bridge.state
        hours = self.native_value or 0
        now = time.time()
        if (not hours or self.busy or not self.bridge.available or not state.get("can_refresh")
                or now - self.last_attempt < 1800 or now - (state.get("last_refresh") or 0) < hours * 3600):
            return
        self.busy = True
        self.last_attempt = now
        try:
            await self.bridge.command("refresh")
        except HomeAssistantError:
            pass
        finally:
            self.busy = False
