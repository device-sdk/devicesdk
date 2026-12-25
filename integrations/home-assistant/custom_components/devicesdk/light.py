"""Lights declared in devicesdk.ts: PWM outputs and WS2812 strips."""

from __future__ import annotations

from typing import Any

from homeassistant.components.light import (
    ATTR_BRIGHTNESS,
    ATTR_RGB_COLOR,
    ColorMode,
    LightEntity,
)
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .coordinator import Device, DeviceSDKConfigEntry, DeviceSDKCoordinator
from .entity import ControllableEntity, declared, to_bool

PARALLEL_UPDATES = 1

FULL = 255
WHITE = (255, 255, 255)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: DeviceSDKConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Create the lights."""
    coordinator = entry.runtime_data
    async_add_entities(
        (StripLight if declaration.get("light_type") == "ws2812" else PwmLight)(
            coordinator, device, declaration
        )
        for device, declaration in declared(coordinator, "light")
    )


class DeclaredLight(ControllableEntity, LightEntity):
    """A light. Its value is on/off or `{on, brightness, rgb}`."""

    def __init__(
        self,
        coordinator: DeviceSDKCoordinator,
        device: Device,
        declaration: dict[str, Any],
    ) -> None:
        """Start at full white for the first `turn_on`."""
        super().__init__(coordinator, device, declaration)
        self._last_brightness = FULL
        self._last_rgb: tuple[int, int, int] = WHITE

    def _field(self, name: str) -> Any:
        value = self.last_value
        return value.get(name) if isinstance(value, dict) else None

    @property
    def is_on(self) -> bool | None:
        """Return the state, None before the first command."""
        value = self.last_value
        return to_bool(value.get("on") if isinstance(value, dict) else value)

    @property
    def brightness(self) -> int | None:
        """Return the brightness, 0 to 255."""
        return self._field("brightness")

    def _next(self, kwargs: dict[str, Any]) -> dict[str, Any]:
        """Return the value to turn on with, keeping what was not given."""
        self._last_brightness = kwargs.get(
            ATTR_BRIGHTNESS, self.brightness or self._last_brightness
        )
        self._last_rgb = kwargs.get(ATTR_RGB_COLOR, self.rgb_color or self._last_rgb)
        return {
            "on": True,
            "brightness": self._last_brightness,
            "rgb": self._last_rgb,
        }


class PwmLight(DeclaredLight):
    """A dimmable light on a PWM pin."""

    _attr_color_mode = ColorMode.BRIGHTNESS
    _attr_supported_color_modes = {ColorMode.BRIGHTNESS}

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Set the duty cycle."""
        value = self._next(kwargs)
        await self._set(value, value["brightness"] / FULL)

    async def async_turn_off(self, **kwargs: Any) -> None:
        """Set the duty cycle to zero."""
        await self._set({"on": False}, 0)

    async def _set(self, value: dict[str, Any], duty_cycle: float) -> None:
        await self._command(
            value,
            "set_pwm_state",
            {
                "pin": self._require("pin"),
                "frequency": self._require("pwm_frequency"),
                "duty_cycle": round(duty_cycle, 4),
            },
        )


class StripLight(DeclaredLight):
    """A WS2812 strip, lit in a single color."""

    _attr_color_mode = ColorMode.RGB
    _attr_supported_color_modes = {ColorMode.RGB}

    @property
    def rgb_color(self) -> tuple[int, int, int] | None:
        """Return the color, without the brightness."""
        rgb = self._field("rgb")
        return (rgb[0], rgb[1], rgb[2]) if rgb and len(rgb) == 3 else None

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Light every LED."""
        value = self._next(kwargs)
        scale = value["brightness"] / FULL
        await self._set(value, [round(channel * scale) for channel in value["rgb"]])

    async def async_turn_off(self, **kwargs: Any) -> None:
        """Turn every LED off."""
        await self._set({"on": False}, [0, 0, 0])

    async def _set(self, value: dict[str, Any], color: list[int]) -> None:
        pin, count = self._require("pin"), self._require("num_leds")
        if pin not in self.device.configured_strips:
            await self._send("pio_ws2812_configure", {"pin": pin, "num_leds": count})
            self.device.configured_strips.add(pin)
        await self._command(value, "pio_ws2812_update", {"pixels": [color] * count})
