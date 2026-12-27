---
title: Laundry done
description: "A message when the washing machine finishes. It feels the vibration, so any machine works. Parts, wiring for each board and the script."
sidebar:
  order: 20
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

A message when the washing machine finishes. It feels the vibration, so any machine works.

Five quiet minutes after the machine moved mean that it finished. Look at `vibration` on the **State** page during a wash, and set `MOVING_ABOVE` between the quiet and the moving values.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- SW-420 vibration sensor module

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| Vibration sensor, DO | 2 | 2 | 18 | 2 | 5 | 5 |

- Vibration sensor: VCC to 3V3, GND to GND. Fix it to the machine with tape.

## Script

In the dashboard, open **Gallery** and choose **Laundry done**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

const VIBRATION_PIN = 2;

const MOVING_ABOVE = 20; // pulses per minute
const QUIET_MINUTES = 5; // machines also pause during a program

export class LaundryDone extends DeviceEntrypoint {
  crons = { check: "* * * * *" }; // every minute

  async onDeviceConnect() {
    await this.env.DEVICE.configureCounter(VIBRATION_PIN, { debounceUs: 1000 });
    await this.env.DEVICE.emitState("washer", await this.state());
  }

  async onCron() {
    const { count } = await this.env.DEVICE.readCounter(VIBRATION_PIN, { reset: true });
    await this.env.DEVICE.emitState("vibration", count);
    if (count > MOVING_ABOVE) {
      await this.env.DEVICE.kv.put("quiet", 0);
      await this.setState("running");
      return;
    }
    if ((await this.state()) !== "running") return;
    const quiet = ((await this.env.DEVICE.kv.get<number>("quiet")) ?? 0) + 1;
    await this.env.DEVICE.kv.put("quiet", quiet);
    if (quiet >= QUIET_MINUTES) await this.setState("done");
  }

  /** Call it when you took the laundry out. */
  async emptied() {
    await this.setState("empty");
  }

  private async state() {
    return (await this.env.DEVICE.kv.get<string>("washer")) ?? "empty";
  }

  private async setState(state: "empty" | "running" | "done") {
    if (state === (await this.state())) return;
    await this.env.DEVICE.kv.put("washer", state);
    await this.env.DEVICE.emitState("washer", state);
    console.log(`Washing machine: ${state}`);
  }
}
```

## Alerts

The gallery adds the alert to the **Alerts** page of the device. With the CLI, put it in `devicesdk.ts`, and `devicesdk deploy` sends it with the script:

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "home",
  devices: {
    "laundry-done": {
      main: "./src/devices/main.ts",
      className: "LaundryDone",
      deviceType: "pico-w",
      wifi: { ssid: "MyNetwork", password: "my-password" },
      alerts: [
        {
          name: "The laundry is done",
          entity_id: "washer",
          condition: "equals",
          value: "done",
        },
      ],
    },
  },
});
```

To get the message on your phone, [set up alerts](/guides/alerts/) once on the server.

## Next steps

- [All automations](/automations/)
- [Panel](/guides/panels/) - values and buttons on your phone
- [Home Assistant](/guides/home-assistant/) - use it in your other automations
