"""Base of every DeviceSDK entity."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .api import DeviceSDKError
from .const import DOMAIN
from .coordinator import Device, DeviceSDKCoordinator, stream_key

ON_WORDS = {"on", "true", "high", "open", "yes", "1"}


def to_bool(value: Any) -> bool | None:
    """Read an on/off value the way scripts tend to emit it."""
    if value is None:
        return None
    if isinstance(value, str):
        return value.strip().lower() in ON_WORDS
    return bool(value)


def device_identifier(entry_id: str, device: Device) -> str:
    """Identify a device across servers."""
    return f"{entry_id}_{device.project}_{device.slug}"


def declared(
    coordinator: DeviceSDKCoordinator, entity_type: str
) -> Iterator[tuple[Device, dict[str, Any]]]:
    """Yield the declared entities of one type, with their device."""
    for device in coordinator.data.values():
        for entity in device.entities:
            if entity["type"] == entity_type:
                yield device, entity


class DeviceSDKEntity(CoordinatorEntity[DeviceSDKCoordinator]):
    """An entity that belongs to a DeviceSDK device."""

    _attr_has_entity_name = True

    def __init__(
        self, coordinator: DeviceSDKCoordinator, device: Device, entity_id: str
    ) -> None:
        """Attach the entity to its device."""
        super().__init__(coordinator)
        self.device = device
        identifier = device_identifier(coordinator.config_entry.entry_id, device)
        self._attr_unique_id = f"{identifier}_{entity_id}"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, identifier)},
            name=device.info.get("name") or device.slug,
            manufacturer="DeviceSDK",
            model=device.info.get("device_type"),
            sw_version=device.info.get("firmware_version"),
            configuration_url=(
                f"{coordinator.client.url}/projects/{device.project}"
                f"/devices/{device.slug}"
            ),
        )

    @property
    def available(self) -> bool:
        """Entities are unavailable while the device is offline."""
        return self.device.connected is True or self.device.asleep


class DeclaredEntity(DeviceSDKEntity):
    """An entity declared in devicesdk.ts."""

    def __init__(
        self,
        coordinator: DeviceSDKCoordinator,
        device: Device,
        declaration: dict[str, Any],
    ) -> None:
        """Read the common fields of the declaration."""
        super().__init__(coordinator, device, declaration["entity_id"])
        self.declaration = declaration
        self._stream = stream_key(declaration)
        self._attr_name = declaration["name"]

    @property
    def last_value(self) -> Any:
        """Last value emitted by the device, None before the first one."""
        return self.device.states.get(self._stream) if self._stream else None


class ControllableEntity(DeclaredEntity):
    """An entity that drives an output of the device."""

    @property
    def available(self) -> bool:
        """A device in deep sleep keeps its readings but takes no commands."""
        return self.device.connected is True

    @property
    def last_value(self) -> Any:
        """Last value set from Home Assistant or emitted by the device."""
        commanded = self.device.commanded.get(self.declaration["entity_id"])
        return super().last_value if commanded is None else commanded

    @property
    def assumed_state(self) -> bool:
        """The device reports the output only if its script emits a value."""
        return super().last_value is None

    async def _command(self, value: Any, command: str, payload: dict[str, Any]) -> None:
        """Send a command; remember `value` once the device confirms it."""
        await self._send(command, payload)
        self._confirm(value)

    def _confirm(self, value: Any) -> None:
        self.device.commanded[self.declaration["entity_id"]] = value
        self.async_write_ha_state()

    async def _send(self, command: str, payload: dict[str, Any]) -> None:
        try:
            await self.coordinator.client.send_command(
                *self.device.key, command, payload
            )
        except DeviceSDKError as err:
            raise HomeAssistantError(f"{self.device.slug}: {err}") from err

    def _require(self, field: str) -> Any:
        """Return a field of the declaration that the hardware needs."""
        value = self.declaration.get(field)
        if value is None:
            raise HomeAssistantError(
                f"Add '{field}' to the entity '{self.declaration['entity_id']}' "
                "in devicesdk.ts and deploy again"
            )
        return value
