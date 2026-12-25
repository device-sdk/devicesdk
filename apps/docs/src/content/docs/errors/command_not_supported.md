---
title: "Error: command_not_supported"
description: The connected firmware did not announce this command in its handshake.
sidebar:
  label: command_not_supported
  order: 999
---

## What it means

The command type exists in the platform, but the connected firmware's
`capabilities` list does not include it. The server rejects it immediately
(`400`, MCP code `command_not_supported`) instead of waiting out the 5 second
timeout. Nothing was sent to the device.

## How to fix it

- Read `capabilities` from `devicesdk_device_status` (or the `hint`, which
  echoes the announced list) and use a supported command.
- Some commands are board-specific: `pio_ws2812_*` is Pico-only, DHT/OneWire
  need firmware built with those sensor drivers.
- Reflash with a firmware release that implements the command.

## Related

- [Device API: command capabilities](/concepts/device-api/#command-capabilities)
- [`firmware_too_old`](../firmware_too_old/) - no capabilities at all.
