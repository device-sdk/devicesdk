---
title: "Error: device_offline"
description: The device is not connected to the server, or is in deep sleep, so the command was not sent (HTTP 503).
sidebar:
  label: device_offline
  order: 999
---

## What it means

The server has no connection to the device right now. The command was not sent.

**Retry:** yes, when the device is connected again.

## How to fix it

1. See if the device is connected and when it was last seen:

   ```bash
   devicesdk status
   ```

2. If it shows as asleep, it is in deep sleep and comes back alone. To send it a
   command, turn on **Keep awake** and wait until it wakes up. See
   [Running on a battery](/guides/battery/#deploying-and-updating).
3. Otherwise check its power and its Wi-Fi. If the Wi-Fi name or password
   changed, see [Wi-Fi setup](/guides/wifi-setup/).
4. If the address of the server changed or its token was rotated, flash it again
   with `devicesdk flash <device>`.

More causes are in [Troubleshooting](/resources/troubleshooting/).

## Related

- [`handshake_incomplete`](/errors/handshake_incomplete/) - connected, but not ready.
- [`device_timeout`](/errors/device_timeout/) - connected, but gave no answer.
