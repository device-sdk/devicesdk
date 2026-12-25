---
title: How do I read a BME280 temperature/humidity sensor on a Pico?
description: I2C-based BME280 driver - configure the bus, read temperature, humidity and pressure on a cron
sidebar:
  order: 10
---


The BME280 is a tiny Bosch sensor that reports temperature, humidity, and pressure over I2C. It's the standard sensor for indoor environment monitoring. This recipe configures the bus and reads the sensor on a cron. It also works with the BMP280, which has no humidity sensor.

## Wiring (Pico W)

| BME280 pin | Pico W pin |
|---|---|
| VCC | 3V3 (pin 36) |
| GND | GND (any) |
| SDA | GP0 (pin 1) |
| SCL | GP1 (pin 2) |

If your breakout has an `ADDR` jumper, leave it default (`0x76`); jumpered addresses appear as `0x77`.

## `devicesdk.ts`

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "bme280-monitor",
  devices: {
    sensor: {
      className: "EnvSensor",
      main: "./src/devices/envSensor.ts",
      deviceType: "pico-w",
      wifi: { ssid: "YOUR_WIFI_SSID", password: "YOUR_WIFI_PASSWORD" },
    },
  },
});
```

## `src/devices/envSensor.ts`

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";
import { Pico } from "@devicesdk/core/devices/pico";
import { BME280 } from "@devicesdk/core/i2c";

export class EnvSensor extends DeviceEntrypoint {
  crons = { sample: "* * * * *" }; // every minute
  sensor = new BME280(this.env.DEVICE); // { address: "0x77" } if jumpered

  async onDeviceConnect() {
    await this.env.DEVICE.sendCommand(
      Pico.i2c({ bus: 0, sda_pin: 0, scl_pin: 1 }),
    );
  }

  async onCron() {
    const { temperatureC, humidityPct, pressureHpa } = await this.sensor.read();
    console.log(
      `${temperatureC.toFixed(1)} °C, ${humidityPct?.toFixed(0)} %, ${pressureHpa.toFixed(1)} hPa`,
    );
    await this.env.DEVICE.emitState("temperature", temperatureC);
  }
}
```

## What this demonstrates

- Configuring an I2C bus with `Pico.i2c({ ... })` for compile-time-validated pin pairs.
- Reading a sensor with a [ready-made driver](/guides/using-i2c/#sensor-drivers), which loads the chip's calibration and applies Bosch's compensation formulas.
- A `crons` schedule firing `onCron` once a minute.
- Publishing a value with `emitState`, so it shows up in the dashboard's State page with its history.

If the sensor is missing or mis-wired, `read()` throws with the address and the reason. The error shows up in the device logs and the next cron tries again.

## Going further

- Persist the most recent reading with `this.env.DEVICE.kv.put("last", { temp, hum })` and read it on cold start.
- Forward to Home Assistant - see the [HA recipe](../sensor-to-home-assistant/).
- Forward to Discord - see the [Discord recipe](../post-discord-webhook/).
