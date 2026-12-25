"""Binary sensors: connectivity and declared on/off inputs."""

from __future__ import annotations

from typing import Any

from homeassistant.components.binary_sensor import (
    BinarySensorDeviceClass,
    BinarySensorEntity,
)
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.util.enum import try_parse_enum

from .coordinator import Device, DeviceSDKConfigEntry, DeviceSDKCoordinator
from .entity import DeclaredEntity, DeviceSDKEntity, declared, to_bool

PARALLEL_UPDATES = 0


async def async_setup_entry(
    hass: HomeAssistant,
    entry: DeviceSDKConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Create the binary sensors."""
    coordinator = entry.runtime_data
    async_add_entities(
        ConnectivitySensor(coordinator, device) for device in coordinator.data.values()
    )
    async_add_entities(
        DeclaredBinarySensor(coordinator, device, declaration)
        for device, declaration in declared(coordinator, "binary_sensor")
    )


class ConnectivitySensor(DeviceSDKEntity, BinarySensorEntity):
    """Whether the device is connected to the server."""

    _attr_device_class = BinarySensorDeviceClass.CONNECTIVITY
    _attr_entity_category = EntityCategory.DIAGNOSTIC

    def __init__(self, coordinator: DeviceSDKCoordinator, device: Device) -> None:
        """Use an id that no declaration can have (they start with a letter)."""
        super().__init__(coordinator, device, "_connectivity")

    @property
    def available(self) -> bool:
        """Unknown only while the server itself is unreachable."""
        return self.device.connected is not None

    @property
    def is_on(self) -> bool | None:
        """Return true if the device is connected."""
        return self.device.connected


class DeclaredBinarySensor(DeclaredEntity, BinarySensorEntity):
    """A `binary_sensor` declared in devicesdk.ts."""

    def __init__(
        self,
        coordinator: DeviceSDKCoordinator,
        device: Device,
        declaration: dict[str, Any],
    ) -> None:
        """Read the device class."""
        super().__init__(coordinator, device, declaration)
        self._attr_device_class = try_parse_enum(
            BinarySensorDeviceClass, declaration.get("device_class")
        )

    @property
    def is_on(self) -> bool | None:
        """Return the state, through `state_map` when the pin is inverted."""
        value = self.last_value
        state_map = self.declaration.get("state_map")
        if state_map and isinstance(value, str):
            value = state_map.get(value, value)
        return to_bool(value)
