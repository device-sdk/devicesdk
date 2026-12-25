---
title: Running on a battery
description: Let an ESP32 sleep between readings, so that a battery lasts for months
sidebar:
  order: 6
---

An ESP32 that stays connected empties a battery in a day or two. In deep sleep it uses very little. Let it wake up, send its readings and sleep again:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

export class GardenSensor extends DeviceEntrypoint {
  async onDeviceConnect() {
    const reading = await this.env.DEVICE.dhtRead(4, "dht22");
    if (reading.type === "dht_read_result") {
      await this.env.DEVICE.emitState("temperature", reading.payload.celsius);
    }
    await this.env.DEVICE.deepSleep(600); // 10 minutes
  }
}
```

Each time it wakes up, the board starts from the beginning, connects and runs `onDeviceConnect`. It is awake for about 3 seconds each time, plus the time your readings take.

You need an ESP32, ESP32-C3 or ESP32-C61. The Pico firmware has no deep sleep.

## While it sleeps

- The device shows as **Asleep**, with the time it should wake up, and does not send an offline alert. When it is more than about a minute late, it counts as offline. For long sleeps the margin is larger (5% of the sleep), because the clock of a sleeping board is not exact.
- Crons do not run. Do the work in `onDeviceConnect`.
- Outputs lose their state and [counters](/concepts/device-api/#counters) start again at zero. Do not use deep sleep on a board that has to hold a relay on or count pulses.
- Variables of your script class stay on the server. Use [KV](/concepts/device-api/#kv-state) for what must survive a restart of the server.
- In Home Assistant, sensors keep their last value. Switches and other controls are unavailable.

## Deploying and updating

A deploy waits on the server: the board runs the new version when it wakes up.

To update the firmware, or to look at a device for longer, it has to stay awake:

1. In the dashboard, open the device, select **Edit** and turn on **Keep awake**.
2. Wait until the device wakes up. It stays online, because the script cannot send it to sleep.
3. Update the firmware or try your commands.
4. Turn **Keep awake** off. The device goes to sleep.

The same setting is `keep_awake` in the API (`PUT /v1/projects/{project}/devices/{device}`) and `keepAwake` in the [MCP](/mcp/) tool `devicesdk_update_device`.

## If something goes wrong

- **The server or the Wi-Fi is away.** The board tries for 30 seconds and then sleeps again for the same time.
- **The script fails before `deepSleep`.** The board stays awake and online, so that you can fix the script. This uses the battery: turn on [alerts](/guides/alerts/) to hear about script errors.
- **The Wi-Fi password changed.** A board that wakes up from deep sleep does not open its [setup network](/guides/wifi-setup/). Press its reset button first.

## Making the battery last

- Sleep for as long as you can. Almost all of the energy goes to the seconds with Wi-Fi.
- Many development boards have a power LED and a USB chip that use far more than the sleeping ESP32. For a battery, choose a board made for it.
- Sensors stay powered from the 3V3 pin while the board sleeps.
