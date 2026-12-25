"""Switches declared in devicesdk.ts, backed by a GPIO output."""

from __future__ import annotations

from typing import Any

from homeassistant.components.switch import SwitchDeviceClass, SwitchEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.util.enum import try_parse_enum

from .coordinator import Device, DeviceSDKConfigEntry, DeviceSDKCoordinator
from .entity import ControllableEntity, declared, to_bool

PARALLEL_UPDATES = 1


async def async_setup_entry(
    hass: HomeAssistant,
    entry: DeviceSDKConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Create the switches."""
    coordinator = entry.runtime_data
    async_add_entities(
        DeclaredSwitch(coordinator, device, declaration)
        for device, declaration in declared(coordinator, "switch")
    )


class DeclaredSwitch(ControllableEntity, SwitchEntity):
    """A `switch` declared in devicesdk.ts."""

    def __init__(
        self,
        coordinator: DeviceSDKCoordinator,
        device: Device,
        declaration: dict[str, Any],
    ) -> None:
        """Read the device class."""
        super().__init__(coordinator, device, declaration)
        self._attr_device_class = try_parse_enum(
            SwitchDeviceClass, declaration.get("device_class")
        )

    @property
    def is_on(self) -> bool | None:
        """Return the state, None before the first command."""
        return to_bool(self.last_value)

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Set the pin high."""
        await self._set(True)

    async def async_turn_off(self, **kwargs: Any) -> None:
        """Set the pin low."""
        await self._set(False)

    async def _set(self, on: bool) -> None:
        await self._command(
            on,
            "set_gpio_state",
            {"pin": self._require("pin"), "state": "high" if on else "low"},
        )
