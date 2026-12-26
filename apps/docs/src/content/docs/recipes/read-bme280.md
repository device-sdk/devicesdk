---
title: How do I read a BME280 temperature/humidity sensor on a Pico?
description: Wire a BME280 or BMP280 over I2C and read temperature, humidity and pressure every minute with the BME280 driver.
sidebar:
  order: 10
---

The BME280 is a small I2C sensor for temperature, humidity and air pressure. This recipe reads it every minute. It also works with the BMP280, which has no humidity.

## Wiring

For a Pico W:

| BME280 | Pico W |
|---|---|
| VCC | 3V3 (pin 36) |
| GND | GND |
| SDA | GP0 (pin 1) |
| SCL | GP1 (pin 2) |

## `devicesdk.ts`

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "bme280-monitor",
  devices: {
    main: {
      className: "ClimateSensor",
      main: "./src/devices/main.ts",
      deviceType: "pico-w",
      wifi: { ssid: "YOUR_WIFI_SSID", password: "YOUR_WIFI_PASSWORD" },
    },
  },
});
```

## `src/devices/main.ts`

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";
import { Pico } from "@devicesdk/core/devices/pico";
import { BME280 } from "@devicesdk/core/i2c";

export class ClimateSensor extends DeviceEntrypoint {
  crons = { sample: "* * * * *" }; // every minute
  private sensor = new BME280(this.env.DEVICE, { address: "0x76" });

  async onDeviceConnect() {
    await this.env.DEVICE.sendCommand(
      Pico.i2c({ bus: 0, sda_pin: 0, scl_pin: 1 }),
    );
  }

  async onCron() {
    const { temperatureC, humidityPct, pressureHpa } = await this.sensor.read();
    console.log(
      `${temperatureC.toFixed(1)} °C, ${pressureHpa.toFixed(1)} hPa, ` +
        `humidity ${humidityPct?.toFixed(0) ?? "-"} %`,
    );
    await this.env.DEVICE.emitState("temperature", temperatureC);
    await this.env.DEVICE.emitState("pressure", pressureHpa);
    if (humidityPct !== undefined) {
      await this.env.DEVICE.emitState("humidity", humidityPct);
    }
  }
}
```

## Deploy

```bash
devicesdk deploy
devicesdk flash main   # only the first time, with the board on USB
devicesdk logs --tail
```

Each minute the log has a new line:

```text
21.4 °C, 1013.2 hPa, humidity 48 %
```

`emitState` also publishes the values: the **State** page of the device shows them with their history.

## On an ESP32

Set `deviceType` in `devicesdk.ts` and configure the bus with pins of your board:

```typescript
await this.env.DEVICE.sendCommand({
  type: "i2c_configure",
  payload: { bus: 0, sda_pin: 21, scl_pin: 22 }, // classic ESP32
});
```

On an ESP32-C3, use for example `sda_pin: 5` and `scl_pin: 6`.

## Problems

When a reading fails, the log has the address of the sensor and the reason, and the next minute the script tries again.

- **The sensor does not answer.** Some modules have the address `0x77`: [scan the bus](/guides/using-i2c/#scan-for-devices) and change `address`.
- **The scan finds nothing.** Check the power, and that SDA and SCL are not swapped.
- **There is no humidity.** Your sensor is a BMP280.

## Next steps

- [Show it on an OLED](/recipes/oled-live-data/) - on the same two pins.
- [Show it in Home Assistant](/recipes/sensor-to-home-assistant/) - declare the values as entities.
- [Other sensors](/guides/using-i2c/#sensor-drivers) - ready-made drivers for light, power and analog inputs.
