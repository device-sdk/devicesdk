---
title: "Error: device_offline"
description: The device is not connected, so the command was not delivered.
sidebar:
  order: 999
---

## What it means

`devicesdk_send_command` (and any tool that needs the live WebSocket) found no
open device connection. Nothing was sent to the hardware. Retrying is safe
once the device reconnects.

## How to fix it

1. `devicesdk_device_status` shows `connected`, `last_connected_at` and the
   firmware version.
2. Check the device's power, WiFi credentials and server URL; see the device
   logs for reconnect attempts.
3. Retry the call when `connected` is `true`.

If the device is connected but never announced capabilities, the code is
`handshake_incomplete` instead.

## Related

- [`handshake_incomplete`](../handshake_incomplete/) - socket open, no handshake.
- [`device_timeout`](../device_timeout/) - connected, but no answer in 5 s.
