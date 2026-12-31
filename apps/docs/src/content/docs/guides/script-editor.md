---
title: Editing scripts in the dashboard
description: Write, check and deploy a device script on the Script page of the dashboard, without the CLI - steps, error marks, limits and allowed imports
sidebar:
  order: 6
---

The **Script** page of a device has an editor to write a script and deploy it from the browser. Use it to try an idea or make a quick fix. For anything bigger, use the [CLI](/cli/), which keeps your code in files and checks the types.

## Deploy a script

1. In the dashboard, open the device and click **Script**. The editor shows the script that is deployed now.
2. Write your script, or choose a starting point in **Load Template**.
3. If you want, write a short message about the change.
4. Click **Deploy Script**. The device restarts and runs it.

Check the result in the **Logs** page. If the new version fails within a minute, the server can [go back to the previous one](/concepts/versioning/#automatic) by itself.

Every deploy appears in the **Versions** page, where you can look at an earlier version and deploy it again.

## Errors

The server checks the script as you type and marks the line with the problem: a syntax error, an import that it can't resolve, or a missing class. Hover the mark to read the message. Types are not checked.

Errors that happen while the script runs appear in the **Logs** page, with the line of the script.

## What a script can contain

- JavaScript or TypeScript, in one file of up to 1 MiB.
- One exported class, for example `export default class Lamp extends DeviceEntrypoint`. If the script exports several, the server keeps running the class that is deployed.
- Imports of `@devicesdk/core`, its modules [`@devicesdk/core/i2c`](/guides/using-i2c/), [`@devicesdk/core/modbus`](/guides/modbus/), [`@devicesdk/core/nextion`](/guides/using-nextion/), `@devicesdk/core/devices/esp32` and `@devicesdk/core/devices/pico`, and Node.js modules. To use other packages or several files, deploy with the CLI.

This is a complete script. It blinks the LED of the board every minute:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

export default class Blink extends DeviceEntrypoint {
  crons = { blink: "* * * * *" };

  async onCron() {
    await this.env.DEVICE.setGpioState(99, "high");
    await new Promise((resolve) => setTimeout(resolve, 500));
    await this.env.DEVICE.setGpioState(99, "low");
  }
}
```

## Together with the CLI

If the device was deployed with the CLI, the editor shows the bundle that the CLI produced, not your source files. Your next `devicesdk deploy` replaces what you change here.
