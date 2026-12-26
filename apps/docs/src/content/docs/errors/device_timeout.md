---
title: "Error: device_timeout"
description: The device got the command but did not answer within 5 seconds (HTTP 504).
sidebar:
  label: device_timeout
  order: 999
---

## What it means

The server sent the command to the device, but no answer came back in 5 seconds.
The device may have done it or not.

The REST API answers HTTP `504` without a `code`. `device_timeout` is the code of
the MCP tools and of `devicesdk inspect`.

**Retry:** yes, if doing it twice is harmless, such as reading a pin. Before you
repeat a command that moves something, check what happened.

## How to fix it

1. Check that the device is still connected with `devicesdk status`.
2. Read its log for errors:

   ```bash
   devicesdk logs lamp
   ```

3. Send a harmless command, such as reading a pin. If that also gets no answer,
   the Wi-Fi is weak or the board hangs: restart it.
4. For a sensor or bus command, check the wiring. A bus that hangs can block the
   answer.

## Related

- [`device_offline`](/errors/device_offline/) - no connection at all.
- [`action_timeout`](/errors/action_timeout/) - a script method took too long.
