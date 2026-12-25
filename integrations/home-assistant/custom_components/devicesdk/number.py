"""Numbers declared in devicesdk.ts, sent to a method of the device script."""

from __future__ import annotations

from typing import Any

from homeassistant.components.number import NumberDeviceClass, NumberEntity
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.util.enum import try_parse_enum

from .api import DeviceSDKError
from .coordinator import Device, DeviceSDKConfigEntry, DeviceSDKCoordinator
from .entity import ControllableEntity, declared

PARALLEL_UPDATES = 1


async def async_setup_entry(
    hass: HomeAssistant,
    entry: DeviceSDKConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Create the numbers."""
    coordinator = entry.runtime_data
    async_add_entities(
        DeclaredNumber(coordinator, device, declaration)
        for device, declaration in declared(coordinator, "number")
    )


class DeclaredNumber(ControllableEntity, NumberEntity):
    """A `number` declared in devicesdk.ts."""

    def __init__(
        self,
        coordinator: DeviceSDKCoordinator,
        device: Device,
        declaration: dict[str, Any],
    ) -> None:
        """Read the range. Home Assistant uses 0 to 100 without one."""
        super().__init__(coordinator, device, declaration)
        self._attr_device_class = try_parse_enum(
            NumberDeviceClass, declaration.get("device_class")
        )
        self._attr_native_unit_of_measurement = declaration.get("unit")
        for field, attribute in (
            ("min", "_attr_native_min_value"),
            ("max", "_attr_native_max_value"),
            ("step", "_attr_native_step"),
        ):
            if (value := declaration.get(field)) is not None:
                setattr(self, attribute, value)

    @property
    def native_value(self) -> float | None:
        """Return the last value, or None if the script emitted text."""
        try:
            return round(float(self.last_value), 4)
        except (TypeError, ValueError):
            return None

    async def async_set_native_value(self, value: float) -> None:
        """Call the method of the script with the new value."""
        method = self._require("method")
        try:
            await self.coordinator.client.call_method(*self.device.key, method, [value])
        except DeviceSDKError as err:
            raise HomeAssistantError(f"{self.device.slug}: {err}") from err
        self._confirm(value)
