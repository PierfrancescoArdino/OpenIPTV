"""Configure a local reverse WebSocket listener."""
from ipaddress import IPv4Address

import voluptuous as vol
from homeassistant import config_entries
from homeassistant.const import CONF_HOST, CONF_PORT

from .const import DOMAIN, DEFAULT_PORT


def private_ip(value):
    """Accept only RFC1918 addresses."""
    address = IPv4Address(value)
    a, b, _, _ = address.packed
    if not (a == 10 or (a == 172 and 16 <= b <= 31) or (a == 192 and b == 168)):
        raise ValueError("Not a private LAN address")
    return str(address)


class OpenIPTVConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input=None):
        errors = {}
        if user_input is not None:
            try:
                host = private_ip(user_input[CONF_HOST])
                tv_ip = private_ip(user_input["tv_ip"])
                token = user_input["token"]
                if len(token) < 32 or len(token) > 256:
                    errors["token"] = "invalid_token"
                if host == tv_ip:
                    errors["base"] = "invalid_address"
            except (ValueError, TypeError):
                errors["base"] = "invalid_address"
            if not errors:
                await self.async_set_unique_id(tv_ip)
                self._abort_if_unique_id_configured()
                return self.async_create_entry(
                    title=f"OpenIPTV {tv_ip}",
                    data={**user_input, CONF_HOST: host, "tv_ip": tv_ip},
                )
        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema({
                vol.Required(CONF_HOST): str,
                vol.Required("tv_ip"): str,
                vol.Required(CONF_PORT, default=DEFAULT_PORT): vol.All(vol.Coerce(int), vol.Range(min=1024, max=65535)),
                vol.Required("token"): str,
            }),
            errors=errors,
        )
