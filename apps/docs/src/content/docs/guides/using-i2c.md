---
title: Using I2C
description: Connect I2C sensors and displays - configure the bus, scan for addresses, use the BME280, SHT3x, BH1750, ADS1115 and INA219 drivers, read and write bytes.
sidebar:
  order: 30
---

I2C is a bus with two wires, SDA (data) and SCL (clock), that most small sensors and displays use. Several devices share the same two wires, each with its own address, such as `0x3C`.

For a common sensor you only need three steps: wire it, configure the bus, and use a [ready-made driver](#sensor-drivers).

## Wiring

| Sensor | Board |
|---|---|
| VCC or VIN | 3V3 |
| GND | GND |
| SDA | The SDA pin that you configure |
| SCL | The SCL pin that you configure |

SDA and SCL need a pull-up resistor each, of about 4.7 kOhm to 3V3. Most sensor modules have them. All signals must be 3.3 V.

## Configure the bus

Configure the bus in `onDeviceConnect`, before you use it. On a Pico, `Pico.i2c` accepts only pins that work:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";
import { Pico } from "@devicesdk/core/devices/pico";

export class MyDevice extends DeviceEntrypoint {
  async onDeviceConnect() {
    await this.env.DEVICE.sendCommand(
      Pico.i2c({ bus: 0, sda_pin: 0, scl_pin: 1 }),
    );
  }
}
```

On an ESP32, send the command yourself:

```typescript
await this.env.DEVICE.sendCommand({
  type: "i2c_configure",
  payload: { bus: 0, sda_pin: 5, scl_pin: 6, frequency: 400_000 },
});
```

| Board | Buses | Pins |
|---|---|---|
| Pico W, Pico 2 W | 0 and 1 | Fixed pairs, see [I2C pins](/hardware/pico-w/#i2c-pins) |
| ESP32 | 0 and 1 | Any free GPIO that is not input-only |
| ESP32-C3, ESP32-C61 | 0 | Any free GPIO |
| ESP32-S3 | 0 and 1 | Any free GPIO |

`frequency` is in Hz and is 100000 by default. Most displays and sensors also work at 400000.

## Scan for devices

`i2cScan` lists the addresses that answer on a bus. Use it when you connect something new:

```typescript
const result = await this.env.DEVICE.i2cScan(0);
if (result.type === "i2c_scan_result") {
  console.log("Found:", result.payload.addresses_found); // ["0x3C", "0x76"]
}
```

Or without a script, from the terminal, in [`devicesdk inspect my-device`](/cli/inspect/):

```text
i2c configure 0 0 1
i2c scan 0
```

If the list is empty, check the power, look for swapped SDA and SCL wires, and check that you configured the same pins.

## Sensor drivers

`@devicesdk/core/i2c` has a driver for these sensors, so that you don't have to read their registers:

| Driver | Measures | Address | Read with |
|---|---|---|---|
| `BME280` | Temperature, pressure, humidity (a BMP280 has no humidity) | `0x76` | `read()` returns `{ temperatureC, pressureHpa, humidityPct? }` |
| `SHT3x` | Temperature, humidity | `0x44` | `read()` returns `{ temperatureC, humidityPct }` |
| `BH1750` | Light | `0x23` | `read()` returns `{ lux }` |
| `ADS1115` | 4 analog inputs, 16 bits | `0x48` | `readChannel(0)` returns `{ raw, volts }` |
| `INA219` | Voltage, current, power | `0x40` | `read()` returns `{ busVoltageV, shuntVoltageMv, currentA, powerW }` |

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";
import { Pico } from "@devicesdk/core/devices/pico";
import { BH1750, SHT3x } from "@devicesdk/core/i2c";

export class Greenhouse extends DeviceEntrypoint {
  crons = { sample: "* * * * *" }; // every minute
  private climate = new SHT3x(this.env.DEVICE);
  private light = new BH1750(this.env.DEVICE, { address: "0x5C" });

  async onDeviceConnect() {
    await this.env.DEVICE.sendCommand(
      Pico.i2c({ bus: 0, sda_pin: 0, scl_pin: 1 }),
    );
  }

  async onCron() {
    const { temperatureC, humidityPct } = await this.climate.read();
    const { lux } = await this.light.read();
    await this.env.DEVICE.emitState("temperature", temperatureC);
    await this.env.DEVICE.emitState("humidity", humidityPct);
    await this.env.DEVICE.emitState("light", lux);
  }
}
```

All drivers take `{ bus, address }` as an option: bus 0 and the address of the table by default. Two have one more:

- `ADS1115`: `range`, the highest voltage that it measures: `6.144`, `4.096` (default), `2.048`, `1.024`, `0.512` or `0.256`.
- `INA219`: `shuntOhms`, the value of its resistor. The default `0.1` measures up to 3.2 A.

A read that fails throws an error with the sensor and its address. It appears in the device log, and the next cron tries again.

## Displays

The `SSD1306` class draws text and shapes for SSD1306 and SH1106 OLED displays. See [Show live data on an OLED](/recipes/oled-live-data/).

## Read and write bytes

For a sensor without a driver, read and write its registers. An address and a byte are text in hexadecimal, `"0x76"`. Data is a list with **one byte in each item**:

```typescript
await this.env.DEVICE.i2cWrite(0, "0x76", ["0xF4", "0x27"]); // right: two bytes
await this.env.DEVICE.i2cWrite(0, "0x76", ["0xF427"]); // wrong
```

`i2cRead(bus, address, bytesToRead, registerToRead?)` returns the bytes:

```typescript
const reply = await this.env.DEVICE.i2cRead(0, "0x76", 1, "0xD0");
if (reply.type === "i2c_read_result") {
  console.log("Chip ID:", reply.payload.data[0]); // "0x60" for a BME280
}
```

- One read or write is up to 256 bytes.
- `i2cRead` throws when the device does not answer. `i2cWrite` does not wait: a failure arrives in `onMessage` as a `command_error`.

To make your own driver, extend `I2cSensor` from `@devicesdk/core/i2c` and use its `readBytes(length, register?)` and `writeBytes(...bytes)`.

### Batch writes

`i2c_batch_write` sends several writes to one address in a single command, for example to set up a chip. Each write is up to 128 bytes:

```typescript
await this.env.DEVICE.sendCommand({
  type: "i2c_batch_write",
  payload: {
    bus: 0,
    address: "0x3C",
    writes: [["0x00", "0xAE"], ["0x00", "0xD5", "0x80"]],
  },
});
```

## Problems

- **Two devices with the same address.** They answer at the same time and the readings are wrong. Change one with its address pin, often called ADDR or SDO, or use the second bus.
- **Readings fail now and then.** Use shorter wires or a lower `frequency`.
- **It worked until the board restarted.** Configure the bus in `onDeviceConnect`, not only once.

## Next steps

- [Read a BME280 sensor](/recipes/read-bme280/) - a complete project with wiring.
- [Show live data on an OLED](/recipes/oled-live-data/) - text on a display.
