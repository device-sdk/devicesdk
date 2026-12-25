"""The DeviceSDK integration."""

from __future__ import annotations

from homeassistant.const import CONF_TOKEN, CONF_URL, Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers import (
    config_validation as cv,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.typing import ConfigType

from .api import DeviceSDKClient, create_ssl_context
from .const import CONF_CA_PEM, DOMAIN
from .coordinator import DeviceSDKConfigEntry, DeviceSDKCoordinator
from .entity import device_identifier
from .services import async_setup_services

PLATFORMS = [
    Platform.BINARY_SENSOR,
    Platform.LIGHT,
    Platform.NUMBER,
    Platform.SENSOR,
    Platform.SWITCH,
]

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register the actions."""
    async_setup_services(hass)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: DeviceSDKConfigEntry) -> bool:
    """Connect to a server and create the entities of its devices."""
    ca_pem = entry.data.get(CONF_CA_PEM)
    client = DeviceSDKClient(
        async_get_clientsession(hass),
        entry.data[CONF_URL],
        entry.data[CONF_TOKEN],
        await hass.async_add_executor_job(create_ssl_context, ca_pem)
        if ca_pem
        else None,
    )
    coordinator = DeviceSDKCoordinator(hass, entry, client)
    await coordinator.async_config_entry_first_refresh()
    entry.runtime_data = coordinator
    _remove_stale(hass, entry)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    coordinator.start_watching()
    return True


async def async_unload_entry(hass: HomeAssistant, entry: DeviceSDKConfigEntry) -> bool:
    """Unload a server. Its watch tasks end with the entry."""
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


def _remove_stale(hass: HomeAssistant, entry: DeviceSDKConfigEntry) -> None:
    """Forget devices and entities that are no longer on the server."""
    # With the platform: a declaration can change its type.
    known_entities: set[tuple[str, str]] = set()
    identifiers: set[tuple[str, str]] = set()
    for device in entry.runtime_data.data.values():
        identifier = device_identifier(entry.entry_id, device)
        identifiers.add((DOMAIN, identifier))
        known_entities.add((Platform.BINARY_SENSOR, f"{identifier}__connectivity"))
        known_entities |= {
            (item["type"], f"{identifier}_{item['entity_id']}")
            for item in device.entities
        }

    entities = er.async_get(hass)
    for entity in er.async_entries_for_config_entry(entities, entry.entry_id):
        if (entity.domain, entity.unique_id) not in known_entities:
            entities.async_remove(entity.entity_id)
    devices = dr.async_get(hass)
    for known in dr.async_entries_for_config_entry(devices, entry.entry_id):
        if not known.identifiers & identifiers:
            devices.async_update_device(known.id, remove_config_entry_id=entry.entry_id)
