"""Entities: values, availability and commands."""

from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import Any

import pytest
from pytest_homeassistant_custom_component.common import async_fire_time_changed

from custom_components.devicesdk import coordinator
from custom_components.devicesdk.api import DeviceSDKAuthError, DeviceSDKError
from custom_components.devicesdk.coordinator import stream_key
from custom_components.devicesdk.diagnostics import async_get_config_entry_diagnostics
from homeassistant.config_entries import ConfigEntryState
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.util import dt as dt_util

from .conftest import CONNECTED, Setup

DOOR = {
    "entity_id": "door_open",
    "type": "binary_sensor",
    "name": "Door",
    "device_class": "door",
    "source": "gpio_state_changed",
    "pin": 15,
    "state_map": {"high": "off", "low": "on"},
}
RELAY = {
    "entity_id": "relay",
    "type": "switch",
    "name": "Relay",
    "source": "user",
    "pin": 5,
}
DIMMER = {
    "entity_id": "lamp",
    "type": "light",
    "name": "Lamp",
    "source": "user",
    "light_type": "pwm",
    "pin": 6,
    "pwm_frequency": 1000,
}
STRIP = {
    "entity_id": "strip",
    "type": "light",
    "name": "Strip",
    "source": "user",
    "light_type": "ws2812",
    "pin": 8,
    "num_leds": 2,
}

TARGET = {
    "entity_id": "target",
    "type": "number",
    "name": "Target",
    "source": "user",
    "method": "setTarget",
    "min": 5,
    "max": 30,
    "step": 0.5,
    "unit": "°C",
}


def sensor(**fields: Any) -> dict[str, Any]:
    """Declare a sensor fed by the script."""
    return {
        "entity_id": "value",
        "type": "sensor",
        "name": "Value",
        "source": "user",
        **fields,
    }


@pytest.mark.parametrize(
    ("declaration", "expected"),
    [
        ({"source": "gpio_state_changed", "pin": 0}, "gpio_pin_0"),
        ({"source": "pin_state_update", "pin": 26}, "gpio_pin_26_analog"),
        ({"source": "temperature_result"}, "temperature"),
        ({"source": "user", "entity_id": "soil"}, "soil"),
        ({"source": "gpio_state_changed"}, None),
    ],
)
def test_stream_key(declaration: dict[str, Any], expected: str | None) -> None:
    """Hardware sources use the stream names of the server."""
    assert stream_key(declaration) == expected


async def test_connectivity_and_availability(setup: Setup) -> None:
    """The device going offline makes its entities unavailable."""
    await setup.start(DOOR)
    assert setup.state("binary_sensor.desk_connectivity") == "on"
    assert setup.state("binary_sensor.desk_door") == "unknown"
    await setup.emit("gpio_pin_15", "low")
    assert setup.state("binary_sensor.desk_door") == "on"
    await setup.emit("gpio_pin_15", "high")
    assert setup.state("binary_sensor.desk_door") == "off"

    await setup.send({"event": "status", "data": {"connected": False}})
    assert setup.state("binary_sensor.desk_connectivity") == "off"
    assert setup.state("binary_sensor.desk_door") == "unavailable"


async def test_deep_sleep_keeps_the_readings(setup: Setup) -> None:
    """A device that sleeps on purpose has readings but takes no commands."""
    await setup.start(DOOR, RELAY)
    await setup.emit("gpio_pin_15", "low")
    asleep = {"connected": False, "sleepingUntil": 1_800_000_000_000}
    await setup.send({"event": "status", "data": asleep})
    assert setup.state("binary_sensor.desk_connectivity") == "off"
    assert setup.state("binary_sensor.desk_door") == "on"
    assert setup.state("switch.desk_relay") == "unavailable"
    await setup.send(
        {"event": "status", "data": {"connected": False, "sleepingUntil": None}}
    )
    assert setup.state("binary_sensor.desk_door") == "unavailable"


async def test_reads_inputs_once_connected(
    setup: Setup, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A door that nobody opened since the restart still has a state."""
    monkeypatch.setattr(coordinator, "READ_INPUTS_DELAY", 0.001)
    await setup.start(DOOR)
    await asyncio.sleep(0.01)
    assert setup.state("binary_sensor.desk_door") == "on"
    assert setup.server.commands == [("get_pin_state", {"pin": 15, "mode": "digital"})]


async def test_reconnects_when_the_socket_closes(
    setup: Setup, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A server restart does not need a reload."""
    monkeypatch.setattr(coordinator, "RECONNECT_MIN", 0.001)
    await setup.start()
    await setup.send(None)
    assert setup.state("binary_sensor.desk_connectivity") == "unavailable"
    await asyncio.sleep(0.01)
    await setup.send(CONNECTED)
    assert setup.state("binary_sensor.desk_connectivity") == "on"


@pytest.mark.parametrize(
    ("fields", "value", "expected"),
    [
        ({"unit": "°C", "device_class": "temperature"}, 21.5, "21.5"),
        ({"unit": "%"}, "44", "44.0"),
        ({"unit": "°C"}, 26.2999992370605, "26.3"),
        ({"unit": "%"}, "n/a", "unknown"),
        ({"unit": "%"}, {"a": 1}, "unknown"),
        ({}, "idle", "idle"),
        ({}, {"a": 1}, '{"a": 1}'),
        ({}, "x" * 300, "x" * 255),
        ({"device_class": "no_such_class"}, 3, "3"),
        ({"device_class": "timestamp"}, "2026-01-01", "2026-01-01"),
    ],
)
async def test_sensor_values(
    setup: Setup, fields: dict[str, Any], value: Any, expected: str
) -> None:
    """Whatever a script emits gives a valid state."""
    await setup.start(sensor(**fields))
    await setup.emit("value", value)
    assert setup.state("sensor.desk_value") == expected


async def test_sensor_statistics(setup: Setup) -> None:
    """Counters use the state class Home Assistant expects of them."""
    await setup.start(
        sensor(unit="kWh", device_class="energy"),
        sensor(entity_id="other", name="Other", unit="lx"),
        sensor(entity_id="text", name="Text"),
    )
    classes = {
        name: setup.hass.states.get(f"sensor.desk_{name}").attributes.get("state_class")
        for name in ("value", "other", "text")
    }
    assert classes == {
        "value": "total_increasing",
        "other": "measurement",
        "text": None,
    }


async def test_switch(setup: Setup) -> None:
    """The state is what was commanded until the script says otherwise."""
    await setup.start(RELAY)
    entity = "switch.desk_relay"
    assert setup.state(entity) == "unknown"
    assert setup.hass.states.get(entity).attributes["assumed_state"] is True
    await setup.call("switch.turn_on", entity)
    assert setup.state(entity) == "on"
    assert setup.server.commands == [("set_gpio_state", {"pin": 5, "state": "high"})]

    # An old value replayed after a reconnection must not undo the command.
    await setup.emit("relay", False, replay=True)
    assert setup.state(entity) == "on"
    await setup.emit("relay", False)
    assert setup.state(entity) == "off"
    assert "assumed_state" not in setup.hass.states.get(entity).attributes


async def test_failed_command_keeps_the_state(setup: Setup) -> None:
    """The user sees the error of the server."""
    await setup.start(RELAY)
    setup.server.error = DeviceSDKError("Device is not connected")
    with pytest.raises(HomeAssistantError, match="desk: Device is not connected"):
        await setup.call("switch.turn_on", "switch.desk_relay")
    assert setup.state("switch.desk_relay") == "unknown"


async def test_device_restart_forgets_commands(setup: Setup) -> None:
    """Outputs go back to their default when the device restarts."""
    await setup.start(RELAY, STRIP)
    await setup.call("switch.turn_on", "switch.desk_relay")
    await setup.call("light.turn_on", "light.desk_strip")
    await setup.send(
        {"event": "status", "data": {"connected": True, "connectedSince": 2000}}
    )
    assert setup.state("switch.desk_relay") == "unknown"
    setup.server.commands.clear()
    await setup.call("light.turn_on", "light.desk_strip")
    assert [name for name, _ in setup.server.commands] == [
        "pio_ws2812_configure",
        "pio_ws2812_update",
    ]


async def test_pwm_light(setup: Setup) -> None:
    """Brightness is remembered while the light is off."""
    await setup.start(DIMMER)
    await setup.call("light.turn_on", "light.desk_lamp", brightness=51)
    await setup.call("light.turn_off", "light.desk_lamp")
    assert setup.state("light.desk_lamp") == "off"
    await setup.call("light.turn_on", "light.desk_lamp")
    assert [payload["duty_cycle"] for _, payload in setup.server.commands] == [
        0.2,
        0,
        0.2,
    ]
    assert setup.server.commands[0][1]["frequency"] == 1000


async def test_strip_light(setup: Setup) -> None:
    """Every LED gets the color, scaled by the brightness."""
    await setup.start(STRIP)
    await setup.call(
        "light.turn_on", "light.desk_strip", rgb_color=[255, 100, 0], brightness=128
    )
    await setup.call("light.turn_off", "light.desk_strip")
    assert setup.server.commands == [
        ("pio_ws2812_configure", {"pin": 8, "num_leds": 2}),
        ("pio_ws2812_update", {"pixels": [[128, 50, 0]] * 2}),
        ("pio_ws2812_update", {"pixels": [[0, 0, 0]] * 2}),
    ]
    await setup.emit("strip", {"on": True, "brightness": 10, "rgb": [1, 2, 3]})
    attributes = setup.hass.states.get("light.desk_strip").attributes
    assert attributes["brightness"] == 10
    assert attributes["rgb_color"] == (1, 2, 3)


async def test_light_without_pin(setup: Setup) -> None:
    """A missing field is explained instead of guessed."""
    await setup.start({key: STRIP[key] for key in STRIP if key != "pin"})
    with pytest.raises(HomeAssistantError, match="Add 'pin'"):
        await setup.call("light.turn_on", "light.desk_strip")


async def test_deploy_changes_the_entities(setup: Setup) -> None:
    """New entities appear and removed ones go, without a manual reload."""
    await setup.start(DOOR)
    setup.server.entities = [RELAY]
    async_fire_time_changed(setup.hass, dt_util.utcnow() + timedelta(seconds=61))
    await setup.hass.async_block_till_done()
    await setup.send(CONNECTED)
    assert setup.state("switch.desk_relay") == "unknown"
    assert er.async_get(setup.hass).async_get("binary_sensor.desk_door") is None

    setup.server.devices = ["shelf"]
    async_fire_time_changed(setup.hass, dt_util.utcnow() + timedelta(seconds=130))
    await setup.hass.async_block_till_done()
    devices = dr.async_entries_for_config_entry(
        dr.async_get(setup.hass), setup.entry.entry_id
    )
    assert [device.name for device in devices] == ["Shelf"]


async def test_call_method(setup: Setup) -> None:
    """The action returns the value of the method."""
    await setup.start()
    device = dr.async_entries_for_config_entry(
        dr.async_get(setup.hass), setup.entry.entry_id
    )[0]
    result = await setup.hass.services.async_call(
        "devicesdk",
        "call_method",
        {"device_id": device.id, "method": "setTarget", "args": [21, {"a": 1}]},
        blocking=True,
        return_response=True,
    )
    assert result == {"value": {"args": [21, {"a": 1}]}}
    assert setup.server.calls == [("setTarget", [21, {"a": 1}])]
    with pytest.raises(ServiceValidationError):
        await setup.hass.services.async_call(
            "devicesdk",
            "call_method",
            {"device_id": "nope", "method": "x"},
            blocking=True,
        )


async def test_unload(setup: Setup) -> None:
    """Unloading stops the watch tasks."""
    await setup.start(DOOR)
    assert await setup.hass.config_entries.async_unload(setup.entry.entry_id)
    assert setup.entry.state is ConfigEntryState.NOT_LOADED


@pytest.mark.parametrize("where", ["error", "watch_error"])
async def test_rejected_token_asks_for_a_new_one(setup: Setup, where: str) -> None:
    """Both the REST calls and the WebSocket notice it."""
    setattr(setup.server, where, DeviceSDKAuthError("no"))
    await setup.start()
    flows = setup.hass.config_entries.flow.async_progress()
    assert [flow["step_id"] for flow in flows] == ["reauth_confirm"]


async def test_diagnostics_hide_the_token(setup: Setup) -> None:
    """The download can be attached to a public issue."""
    await setup.start(DOOR)
    data = await async_get_config_entry_diagnostics(setup.hass, setup.entry)
    assert "test-token" not in str(data)
    assert data["devices"][0]["connected"] is True


async def test_number(setup: Setup) -> None:
    """The value goes to the script, which has the last word about it."""
    await setup.start(
        TARGET, {**TARGET, "entity_id": "old", "name": "Old", "method": None}
    )
    entity = "number.desk_target"
    assert setup.state(entity) == "unknown"
    attributes = setup.hass.states.get(entity).attributes
    assert (attributes["min"], attributes["max"], attributes["step"]) == (5, 30, 0.5)

    await setup.call("number.set_value", entity, value=21.5)
    assert setup.server.calls == [("setTarget", [21.5])]
    assert setup.state(entity) == "21.5"
    await setup.emit("target", 20)
    assert setup.state(entity) == "20.0"
    await setup.emit("target", "n/a")
    assert setup.state(entity) == "unknown"

    with pytest.raises(ServiceValidationError):
        await setup.call("number.set_value", entity, value=31)
    with pytest.raises(HomeAssistantError, match="Add 'method'"):
        await setup.call("number.set_value", "number.desk_old", value=6)
    setup.server.error = DeviceSDKError("The method threw")
    with pytest.raises(HomeAssistantError, match="desk: The method threw"):
        await setup.call("number.set_value", entity, value=6)


async def test_type_change(setup: Setup) -> None:
    """A sensor that becomes a number does not stay behind."""
    await setup.start({**TARGET, "type": "sensor"})
    assert setup.state("sensor.desk_target") == "unknown"
    setup.server.entities = [TARGET]
    await setup.hass.config_entries.async_reload(setup.entry.entry_id)
    await setup.send(CONNECTED)
    assert setup.state("sensor.desk_target") is None
    assert setup.state("number.desk_target") == "unknown"
