"""Keeps the devices of one server up to date."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import logging
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import DeviceSDKAuthError, DeviceSDKClient, DeviceSDKError
from .const import (
    DOMAIN,
    READ_INPUTS_DELAY,
    RECONNECT_MAX,
    RECONNECT_MIN,
    UPDATE_INTERVAL,
)

_LOGGER = logging.getLogger(__name__)

type DeviceSDKConfigEntry = ConfigEntry[DeviceSDKCoordinator]
type DeviceKey = tuple[str, str]


@dataclass
class Device:
    """A device, what it declares and its last known values."""

    project: str
    slug: str
    info: dict[str, Any]
    entities: list[dict[str, Any]]
    # None until the watch WebSocket reports it, and while that is closed.
    connected: bool | None = None
    connected_since: int | None = None
    # In deep sleep: off on purpose until the next reading.
    asleep: bool = False
    # Last value of each stream (see `stream_key`).
    states: dict[str, Any] = field(default_factory=dict)
    # What Home Assistant last set, by entity id. The hardware does not report
    # outputs back, so this stands until the script emits a value or the device
    # restarts.
    commanded: dict[str, Any] = field(default_factory=dict)
    # LED strips already configured since the device connected, by pin.
    configured_strips: set[int] = field(default_factory=set)

    @property
    def key(self) -> DeviceKey:
        """Identify the device on its server."""
        return (self.project, self.slug)

    def _input_streams(self) -> dict[str, int]:
        """Return the pin of each GPIO input stream."""
        return {
            f"gpio_pin_{entity['pin']}": entity["pin"]
            for entity in self.entities
            if entity["source"] == "gpio_state_changed" and "pin" in entity
        }

    def unread_inputs(self) -> dict[str, int]:
        """Return the inputs that did not change since the device connected."""
        return {
            stream: pin
            for stream, pin in self._input_streams().items()
            if stream not in self.states
        }

    def apply(self, frame: dict[str, Any]) -> bool:
        """Apply one watch frame. False when it changes nothing we show."""
        data = frame.get("data")
        if not isinstance(data, dict):
            return False
        if frame.get("event") == "status":
            since = data.get("connectedSince")
            if since is not None and since != self.connected_since:
                self.connected_since = since
                self.commanded.clear()
                # Inputs may have changed while the device was away.
                for stream in self._input_streams():
                    self.states.pop(stream, None)
                self.configured_strips.clear()
            self.connected = bool(data.get("connected"))
            self.asleep = data.get("sleepingUntil") is not None
            return True
        if frame.get("event") == "state" and "entity_id" in data:
            stream = data["entity_id"]
            self.states[stream] = data.get("value")
            # A replayed value can be older than the last command.
            if not frame.get("replay"):
                for entity in self.entities:
                    if stream_key(entity) == stream:
                        self.commanded.pop(entity["entity_id"], None)
            return True
        return False


def stream_key(entity: dict[str, Any]) -> str | None:
    """Return the `entity_id` of the state frames that feed a declared entity."""
    source, pin = entity.get("source"), entity.get("pin")
    if source == "user":
        return entity["entity_id"]
    if source == "temperature_result":
        return "temperature"
    if source == "gpio_state_changed" and pin is not None:
        return f"gpio_pin_{pin}"
    if source == "pin_state_update" and pin is not None:
        return f"gpio_pin_{pin}_analog"
    return None


class DeviceSDKCoordinator(DataUpdateCoordinator[dict[DeviceKey, Device]]):
    """Lists the devices periodically and watches each one."""

    config_entry: DeviceSDKConfigEntry

    def __init__(
        self,
        hass: HomeAssistant,
        entry: DeviceSDKConfigEntry,
        client: DeviceSDKClient,
    ) -> None:
        """Initialize the coordinator."""
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=DOMAIN,
            update_interval=UPDATE_INTERVAL,
        )
        self.client = client

    async def _async_update_data(self) -> dict[DeviceKey, Device]:
        try:
            devices = await self._fetch_devices()
        except DeviceSDKAuthError as err:
            raise ConfigEntryAuthFailed(str(err)) from err
        except DeviceSDKError as err:
            raise UpdateFailed(str(err)) from err

        if not self.data:
            return devices
        if _layout(devices) != _layout(self.data):
            # A deploy changed the devices or their entities: set up again.
            self.hass.config_entries.async_schedule_reload(self.config_entry.entry_id)
        else:
            for key, device in self.data.items():
                device.info = devices[key].info
        return self.data

    async def _fetch_devices(self) -> dict[DeviceKey, Device]:
        devices: dict[DeviceKey, Device] = {}
        for project in await self.client.list_projects():
            project_slug = project["project_slug"]
            for info in await self.client.list_devices(project_slug):
                slug = info["device_id"]
                entities = await self.client.get_entities(project_slug, slug)
                devices[project_slug, slug] = Device(project_slug, slug, info, entities)
        return devices

    def start_watching(self) -> None:
        """Watch every device until the config entry is unloaded."""
        for device in self.data.values():
            self.config_entry.async_create_background_task(
                self.hass, self._watch(device), f"devicesdk watch {device.slug}"
            )

    async def _watch(self, device: Device) -> None:
        delay = RECONNECT_MIN
        while True:
            try:
                async for frame in self.client.watch(*device.key):
                    delay = RECONNECT_MIN
                    since = device.connected_since
                    if device.apply(frame):
                        self.async_update_listeners()
                    if device.connected_since != since and device.unread_inputs():
                        self.config_entry.async_create_background_task(
                            self.hass,
                            self._read_inputs(device),
                            f"devicesdk read inputs {device.slug}",
                        )
            except DeviceSDKAuthError:
                self.config_entry.async_start_reauth(self.hass)
                return
            except DeviceSDKError as err:
                _LOGGER.debug("Watching %s failed: %s", device.slug, err)
            finally:
                device.connected = None
                device.asleep = False
                self.async_update_listeners()
            await asyncio.sleep(delay)
            delay = min(delay * 2, RECONNECT_MAX)

    async def _read_inputs(self, device: Device) -> None:
        """Read the inputs once: the device only reports when they change."""
        await asyncio.sleep(READ_INPUTS_DELAY)
        for stream, pin in device.unread_inputs().items():
            try:
                answer = await self.client.send_command(
                    *device.key, "get_pin_state", {"pin": pin, "mode": "digital"}
                )
            except DeviceSDKError as err:
                _LOGGER.debug("Reading pin %s of %s failed: %s", pin, device.slug, err)
                return
            # A change reported meanwhile is newer than this answer.
            device.states.setdefault(stream, answer.get("value"))
            self.async_update_listeners()


def _layout(devices: dict[DeviceKey, Device]) -> dict[DeviceKey, Any]:
    return {
        key: (device.info.get("name"), device.entities)
        for key, device in devices.items()
    }
