---
title: CO2 monitor
description: "Measures the CO2 of a room and tells you when to open a window. Parts, wiring for each board and the script."
sidebar:
  order: 10
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Measures the CO2 of a room and tells you when to open a window.

Above 1200 ppm people get tired. The alert comes after ten minutes above that value.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- MH-Z19B or MH-Z19C sensor

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| MH-Z19, RX | 8 | 8 | 17 | 24 | 5 | 17 |
| MH-Z19, TX | 9 | 9 | 16 | 25 | 6 | 18 |

- MH-Z19: Vin to 5V (VBUS on a Pico), GND to GND.

## Script

In the dashboard, open **Gallery** and choose **CO2 monitor**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

const TX_PIN = 8;
const RX_PIN = 9;

const UART_PORT = 1;
const READ_CO2 = ["0xFF", "0x01", "0x86", "0x00", "0x00", "0x00", "0x00", "0x00", "0x79"];

export class Co2Monitor extends DeviceEntrypoint {
  crons = { measure: "* * * * *" }; // every minute

  async onDeviceConnect() {
    await this.env.DEVICE.uartConfigure(UART_PORT, TX_PIN, RX_PIN, 9600);
    console.log("The sensor needs three minutes to warm up");
  }

  async onCron() {
    await this.env.DEVICE.uartWrite(UART_PORT, READ_CO2);
    const answer = await this.env.DEVICE.uartRead(UART_PORT, 9, 1000);
    if (answer.type !== "uart_read_result") return;
    const bytes = answer.payload.data.map((byte) => Number.parseInt(byte, 16));
    const sum = bytes.slice(1, 8).reduce((total, byte) => total + byte, 0);
    const checksum = (256 - (sum % 256)) % 256;
    if (bytes[0] !== 0xff || bytes[1] !== 0x86 || bytes[8] !== checksum) {
      throw new Error("No answer from the CO2 sensor: check TX, RX and the 5 V");
    }
    await this.env.DEVICE.emitState("co2", bytes[2] * 256 + bytes[3]);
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
    "co2-monitor": {
      main: "./src/devices/main.ts",
      className: "Co2Monitor",
      deviceType: "pico-w",
      wifi: { ssid: "MyNetwork", password: "my-password" },
      alerts: [
        {
          name: "Open a window",
          entity_id: "co2",
          condition: "above",
          value: 1200,
          for_seconds: 600, // 10 minutes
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
