---
title: "Error: command_not_supported"
description: The firmware on the device does not have the hardware command you sent (HTTP 400); nothing reached the device.
sidebar:
  label: command_not_supported
  order: 999
---

## What it means

DeviceSDK knows this command, but the firmware on the connected board did not
list it in its `capabilities`. The server refused it at once and sent nothing to
the device.

**Retry:** no. The answer stays the same until the firmware changes.

## How to fix it

1. See which commands the device has. The `hint` of the error lists them, and so
   does `capabilities` in the MCP tool `devicesdk_device_status`.
2. Check that your board can do it. For example, `pio_ws2812_configure` and
   `pio_ws2812_update` exist only on the Pico.
3. If the board can do it, the firmware is old. Update it:

   ```bash
   devicesdk flash lamp
   ```

## Related

- [Command capabilities](/concepts/device-api/#command-capabilities)
- [`firmware_too_old`](/errors/firmware_too_old/) - the firmware lists no commands at all.
