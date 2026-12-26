---
title: "Error: firmware_too_old"
description: The firmware on the device is too old for this server, so the server refuses its connection; flash the device again.
sidebar:
  label: firmware_too_old
  order: 999
---

## What it means

When a device connects, it says which protocol it speaks and which commands it
has. This firmware does not say it, so the server closes the connection. The
device stays offline, and commands to it answer with this error.

You can see the same problem as `protocol_mismatch`, when the device speaks
another protocol version, or `invalid_handshake`, when its data is not valid.

**Retry:** no. The device needs new firmware.

## How to fix it

1. Connect the device over USB and flash it:

   ```bash
   devicesdk flash lamp
   ```

2. Check that it is connected:

   ```bash
   devicesdk status
   ```

If the device has newer firmware than the server, update the server instead.

## Related

- [Updating firmware](/guides/updating-firmware/)
- [`command_not_supported`](/errors/command_not_supported/) - connected, but without one command.
