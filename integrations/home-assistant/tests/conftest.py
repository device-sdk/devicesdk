"""A fake DeviceSDK server behind the real client."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Any
from unittest.mock import patch

import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.devicesdk.api import DeviceSDKClient
from custom_components.devicesdk.const import DOMAIN
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant

URL = "http://server:8080"
CONNECTED = {
    "event": "status",
    "data": {"connected": True, "connectedSince": 1000},
}


@pytest.fixture(autouse=True)
def _custom_integrations(enable_custom_integrations: None) -> None:
    """Load integrations from custom_components."""


class FakeServer:
    """One project (`home`) with one device (`desk`)."""

    def __init__(self) -> None:
        self.entities: list[dict[str, Any]] = []
        self.devices = ["desk"]
        self.commands: list[tuple[str, dict[str, Any]]] = []
        self.calls: list[tuple[str, list[Any]]] = []
        self.pin_level = "low"
        self.error: Exception | None = None
        self.watch_error: Exception | None = None
        self.frames: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()

    async def list_projects(self) -> list[dict[str, Any]]:
        if self.error:
            raise self.error
        return [{"project_slug": "home"}]

    async def list_devices(self, project: str) -> list[dict[str, Any]]:
        return [
            {
                "device_id": slug,
                "name": slug.title(),
                "device_type": "esp32c61",
                "firmware_version": "1.1.0",
            }
            for slug in self.devices
        ]

    async def get_entities(self, project: str, device: str) -> list[dict[str, Any]]:
        return self.entities

    async def send_command(
        self, project: str, device: str, command: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        if self.error:
            raise self.error
        self.commands.append((command, payload))
        return {"value": self.pin_level} if command == "get_pin_state" else {}

    async def call_method(
        self, project: str, device: str, method: str, args: list[Any]
    ) -> Any:
        if self.error:
            raise self.error
        self.calls.append((method, args))
        return {"args": args}

    async def watch(self, project: str, device: str) -> Any:
        if self.watch_error:
            raise self.watch_error
        while (frame := await self.frames.get()) is not None:
            yield frame


@pytest.fixture
def server() -> Any:
    """Replace the network calls of the client."""
    fake = FakeServer()
    names = [name for name in dir(fake) if hasattr(DeviceSDKClient, name)]
    with patch.multiple(
        DeviceSDKClient,
        **{
            name: (lambda method: lambda self, *args: method(*args))(
                getattr(fake, name)
            )
            for name in names
            if not name.startswith("_")
        },
    ):
        yield fake


class Setup:
    """A configured entry and helpers to drive it."""

    def __init__(
        self, hass: HomeAssistant, server: FakeServer, entry: MockConfigEntry
    ) -> None:
        self.hass = hass
        self.server = server
        self.entry = entry

    async def start(self, *entities: dict[str, Any]) -> None:
        """Set up with these declarations and a connected device."""
        self.server.entities = list(entities)
        self.entry.add_to_hass(self.hass)
        await self.hass.config_entries.async_setup(self.entry.entry_id)
        await self.send(CONNECTED)

    async def send(self, *frames: dict[str, Any] | None) -> None:
        """Deliver watch frames; None closes the socket."""
        for frame in frames:
            self.server.frames.put_nowait(frame)
        for _ in range(5):
            await asyncio.sleep(0)
        await self.hass.async_block_till_done()

    async def emit(self, stream: str, value: Any, *, replay: bool = False) -> None:
        """Deliver a state frame."""
        frame: dict[str, Any] = {
            "event": "state",
            "data": {"entity_id": stream, "value": value},
        }
        await self.send({**frame, "replay": True} if replay else frame)

    async def call(self, action: str, entity_id: str, **data: Any) -> None:
        """Call an entity action such as `switch.turn_on`."""
        domain, service = action.split(".")
        await self.hass.services.async_call(
            domain, service, {"entity_id": entity_id, **data}, blocking=True
        )

    def state(self, entity_id: str) -> str | None:
        """Return the state of an entity."""
        state = self.hass.states.get(entity_id)
        return state.state if state else None


@pytest.fixture
async def setup(hass: HomeAssistant, server: FakeServer) -> AsyncIterator[Setup]:
    """Return an entry that is not set up yet, and unload it at the end."""
    entry = MockConfigEntry(
        domain=DOMAIN, title=URL, data={"url": URL, "token": "test-token"}
    )
    yield Setup(hass, server, entry)
    await hass.async_block_till_done()
    if entry.state is ConfigEntryState.LOADED:
        await hass.config_entries.async_unload(entry.entry_id)
