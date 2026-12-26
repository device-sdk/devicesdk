---
title: "Error: handshake_incomplete"
description: The device is connecting but has not told the server which commands it supports yet (HTTP 503).
sidebar:
  label: handshake_incomplete
  order: 999
---

## What it means

The device opened its connection, but has not sent its first message with the
firmware version and the list of commands. The server does not send commands
before that.

**Retry:** yes, after a few seconds. This is normal just after a device connects.

## How to fix it

1. Wait a few seconds and try again.
2. If it does not go away, read the log of the device:

   ```bash
   devicesdk logs lamp
   ```

3. Then flash it with the current firmware: `devicesdk flash lamp`.

## Related

- [`device_offline`](/errors/device_offline/) - no connection.
- [`firmware_too_old`](/errors/firmware_too_old/) - the server refused the firmware.
