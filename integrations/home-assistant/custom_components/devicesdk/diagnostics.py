"""Diagnostics download, without the token."""

from __future__ import annotations

from typing import Any

from homeassistant.components.diagnostics import async_redact_data
from homeassistant.const import CONF_TOKEN, CONF_URL
from homeassistant.core import HomeAssistant

from .const import CONF_CA_PEM
from .coordinator import DeviceSDKConfigEntry


async def async_get_config_entry_diagnostics(
    hass: HomeAssistant, entry: DeviceSDKConfigEntry
) -> dict[str, Any]:
    """Return the state of every device."""
    return {
        "entry": async_redact_data(
            dict(entry.data), {CONF_TOKEN, CONF_URL, CONF_CA_PEM}
        ),
        "devices": [
            {
                "project": device.project,
                "device": device.slug,
                "info": device.info,
                "entities": device.entities,
                "connected": device.connected,
                "states": device.states,
                "commanded": device.commanded,
            }
            for device in entry.runtime_data.data.values()
        ],
    }
