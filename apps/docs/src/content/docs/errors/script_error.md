---
title: "Error: script_error"
description: A method of the device script threw an error, or returned a value that is not JSON (HTTP 500).
sidebar:
  label: script_error
  order: 999
---

## What it means

You called a method of the device script over HTTP, MCP, the CLI or a webhook, and
the method threw an error. `message` is the message from the script.

The REST API uses the code `result_not_serializable` when the method worked but
returned something that is not JSON, such as a function.

**Retry:** no, not before you know the reason. Part of the method may have run.

## How to fix it

1. Find the line of the error in the log:

   ```bash
   devicesdk logs lamp
   ```

2. If the method sends a command, check that the device is connected. Commands
   throw when it is offline. Catch the error if that is normal for you:

   ```typescript
   import { DeviceEntrypoint } from "@devicesdk/core";

   export class Lamp extends DeviceEntrypoint {
     async setLevel(level: number) {
       try {
         await this.env.DEVICE.setPwmState(16, 1000, level);
         return { ok: true };
       } catch {
         return { ok: false, reason: "The lamp is offline" };
       }
     }
   }
   ```

3. Return only text, numbers, booleans, arrays and plain objects.

## Related

- [Actions and webhooks](/guides/actions/)
- [`action_timeout`](/errors/action_timeout/) - the method took more than 30 seconds.
