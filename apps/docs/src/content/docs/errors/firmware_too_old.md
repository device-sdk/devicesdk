---
title: "Error: firmware_too_old"
description: The device firmware predates the protocol/capabilities handshake.
sidebar:
  label: firmware_too_old
  order: 999
---

## What it means

The firmware either sent no `protocol`/`capabilities` fields or announced a
protocol version this server does not speak. The server rejects the connection
instead of guessing: there is no legacy command path.

## How to fix it

1. Reflash the device with the current firmware release:
   `devicesdk flash <device>` (Windows/macOS/Linux, USB).
2. Reconnect; `devicesdk_device_status` should show `protocol` and a populated
   `capabilities` array.
3. Retry the command.

## Related

- [`handshake_incomplete`](../handshake_incomplete/) - socket opened, no handshake at all.
- [`command_not_supported`](../command_not_supported/) - current firmware, missing command.
