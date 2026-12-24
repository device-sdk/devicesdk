"""The `devicesdk.call_method` action."""

from __future__ import annotations

import voluptuous as vol

from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import ATTR_DEVICE_ID
from homeassistant.core import (
    HomeAssistant,
    ServiceCall,
    ServiceResponse,
    SupportsResponse,
    callback,
)
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv, device_registry as dr

from .api import DeviceSDKError
from .const import DOMAIN
from .coordinator import Device, DeviceSDKCoordinator
from .entity import device_identifier

SERVICE_CALL_METHOD = "call_method"
ATTR_METHOD = "method"
ATTR_ARGS = "args"

CALL_METHOD_SCHEMA = vol.Schema(
    {
        vol.Required(ATTR_DEVICE_ID): cv.string,
        vol.Required(ATTR_METHOD): cv.string,
        # Not cv.ensure_list: a single object would lose its meaning.
        vol.Optional(ATTR_ARGS, default=list): list,
    }
)


@callback
def async_setup_services(hass: HomeAssistant) -> None:
    """Register the action."""

    async def call_method(call: ServiceCall) -> ServiceResponse:
        coordinator, device = _find_device(hass, call.data[ATTR_DEVICE_ID])
        try:
            value = await coordinator.client.call_method(
                *device.key, call.data[ATTR_METHOD], call.data[ATTR_ARGS]
            )
        except DeviceSDKError as err:
            raise HomeAssistantError(f"{device.slug}: {err}") from err
        return {"value": value} if call.return_response else None

    hass.services.async_register(
        DOMAIN,
        SERVICE_CALL_METHOD,
        call_method,
        schema=CALL_METHOD_SCHEMA,
        supports_response=SupportsResponse.OPTIONAL,
    )


def _find_device(
    hass: HomeAssistant, device_id: str
) -> tuple[DeviceSDKCoordinator, Device]:
    registered = dr.async_get(hass).async_get(device_id)
    for entry in hass.config_entries.async_entries(DOMAIN):
        if not registered or entry.state is not ConfigEntryState.LOADED:
            continue
        coordinator: DeviceSDKCoordinator = entry.runtime_data
        for device in coordinator.data.values():
            identifier = (DOMAIN, device_identifier(entry.entry_id, device))
            if identifier in registered.identifiers:
                return coordinator, device
    raise ServiceValidationError("Choose a DeviceSDK device that is set up")
