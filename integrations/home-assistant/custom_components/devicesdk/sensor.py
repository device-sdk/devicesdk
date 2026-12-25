"""Sensors declared in devicesdk.ts."""

from __future__ import annotations

import json
from typing import Any

from homeassistant.components.sensor import (
    DEVICE_CLASS_STATE_CLASSES,
    SensorDeviceClass,
    SensorEntity,
    SensorStateClass,
)
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.util.enum import try_parse_enum

from .coordinator import Device, DeviceSDKConfigEntry, DeviceSDKCoordinator
from .entity import DeclaredEntity, declared

PARALLEL_UPDATES = 0

MAX_TEXT = 255
# These need dates or a fixed list of options, which a declaration can't give.
UNSUPPORTED_CLASSES = {
    SensorDeviceClass.DATE,
    SensorDeviceClass.ENUM,
    SensorDeviceClass.TIMESTAMP,
}


async def async_setup_entry(
    hass: HomeAssistant,
    entry: DeviceSDKConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Create the sensors."""
    coordinator = entry.runtime_data
    async_add_entities(
        DeclaredSensor(coordinator, device, declaration)
        for device, declaration in declared(coordinator, "sensor")
    )


class DeclaredSensor(DeclaredEntity, SensorEntity):
    """A `sensor` declared in devicesdk.ts."""

    def __init__(
        self,
        coordinator: DeviceSDKCoordinator,
        device: Device,
        declaration: dict[str, Any],
    ) -> None:
        """Work out whether the sensor is a number and how to keep statistics."""
        super().__init__(coordinator, device, declaration)
        device_class = try_parse_enum(
            SensorDeviceClass, declaration.get("device_class")
        )
        if device_class in UNSUPPORTED_CLASSES:
            device_class = None
        self._attr_device_class = device_class
        self._attr_native_unit_of_measurement = declaration.get("unit")
        self._numeric = (
            device_class is not None
            or declaration.get("unit") is not None
            or declaration["source"] != "user"
        )
        if self._numeric:
            self._attr_state_class = _state_class(device_class)

    @property
    def native_value(self) -> str | int | float | None:
        """Return the last value, or None if a numeric sensor got text."""
        value = self.last_value
        if value is None:
            return None
        if self._numeric:
            if isinstance(value, bool):
                return None
            try:
                # Devices send 32-bit floats: 26.3 arrives as 26.2999992370605.
                return value if isinstance(value, int) else round(float(value), 4)
            except (TypeError, ValueError):
                return None
        if isinstance(value, (int, float, str)) and not isinstance(value, bool):
            return value if not isinstance(value, str) else value[:MAX_TEXT]
        return json.dumps(value)[:MAX_TEXT]


def _state_class(device_class: SensorDeviceClass | None) -> SensorStateClass | None:
    """Measurement where allowed; counters such as energy only go up."""
    if device_class is None:
        return SensorStateClass.MEASUREMENT
    allowed = DEVICE_CLASS_STATE_CLASSES.get(device_class, set())
    for candidate in (SensorStateClass.MEASUREMENT, SensorStateClass.TOTAL_INCREASING):
        if candidate in allowed:
            return candidate
    return None
