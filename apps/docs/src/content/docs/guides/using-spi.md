---
title: Using SPI
description: Talk to SPI sensors and chips with spiConfigure, spiTransfer, spiWrite and spiRead - pins and buses per board, modes and limits.
sidebar:
  order: 999
---

SPI is a fast bus with four wires, used by some sensors, displays and memory chips. If your part also has I2C, [I2C](/guides/using-i2c/) needs fewer wires and is easier.

| Wire | Other names | Direction |
|---|---|---|
| CLK | SCK, SCL | Clock, from the board |
| MOSI | SDI, DIN, TX | Data from the board |
| MISO | SDO, DOUT, RX | Data to the board |
| CS | SS, NCS | Selects the chip, from the board |

## Buses and pins

| Board | `bus` | Pins |
|---|---|---|
| Pico W, Pico 2 W | 0 and 1 | Fixed choices, see [SPI pins](/hardware/pico-w/#spi-pins) |
| ESP32 | 0 or 1, one at a time | Any free GPIO. Common: CLK 18, MOSI 23, MISO 19, CS 5 |
| ESP32-S3 | 0 or 1, one at a time | Any free GPIO |
| ESP32-C3 | 0 | Any free GPIO |
| ESP32-C61 | 0 | Any free GPIO. The onboard LED [stops working](/hardware/esp32-c61/#limits) |

A bus has one CS pin, so it talks to one chip.

## Configure the bus

`spiConfigure(bus, clkPin, mosiPin, misoPin, csPin, frequency, mode)` prepares the bus. Call it in `onDeviceConnect`:

```typescript
// Pico: bus 0, CLK GP18, MOSI GP19, MISO GP16, CS GP17, 1 MHz, mode 0
await this.env.DEVICE.spiConfigure(0, 18, 19, 16, 17, 1_000_000, 0);
```

`frequency` is in Hz. Start with 1 MHz; the datasheet of the chip has its maximum.

The datasheet also has the `mode`. Most chips use 0:

| Mode | Clock when idle (CPOL) | Data is read on the (CPHA) |
|---|---|---|
| 0 | Low | First edge |
| 1 | Low | Second edge |
| 2 | High | First edge |
| 3 | High | Second edge |

## Send and receive bytes

Data is a list of bytes as hexadecimal text, one byte in each item: `["0x9F", "0x00"]`.

### Full-duplex transfer

SPI is full duplex: the board sends and receives a byte at the same time. `spiTransfer` returns as many bytes as you send. To read a register, send its address and then one `0x00` for each byte that you want:

```typescript
const reply = await this.env.DEVICE.spiTransfer(0, ["0x8F", "0x00"]);
if (reply.type === "spi_transfer_result") {
  // The first byte arrived while the address was sent: ignore it.
  console.log("Register 0x0F:", reply.payload.data[1]);
}
```

### Write only

`spiWrite` sends bytes and ignores what comes back:

```typescript
await this.env.DEVICE.spiWrite(0, ["0x20", "0x57"]);
```

### Read only

`spiRead` reads a number of bytes:

```typescript
const reply = await this.env.DEVICE.spiRead(0, 4);
if (reply.type === "spi_read_result") {
  console.log("Bytes:", reply.payload.data);
}
```

The CS wire goes back to idle after each call. When a chip expects a command and its answer together, use one `spiTransfer`, not a `spiWrite` and a `spiRead`.

One call is up to 256 bytes.

## Example: read a motion sensor

This script checks that a LIS3DH motion sensor answers and then reads its acceleration every minute. On this sensor, `0x80` added to the register number means "read" and `0x40` means "and the next registers too".

```typescript
import { DeviceEntrypoint, parseHexBytes } from "@devicesdk/core";

const BUS = 0;
const READ = 0x80;
const NEXT = 0x40;

export class MotionSensor extends DeviceEntrypoint {
  crons = { sample: "* * * * *" };

  async onDeviceConnect() {
    // Pico: CLK GP18, MOSI GP19, MISO GP16, CS GP17
    await this.env.DEVICE.spiConfigure(BUS, 18, 19, 16, 17, 1_000_000, 0);

    const [id] = await this.readRegisters(0x0f, 1);
    if (id !== 0x33) {
      console.error(`Expected chip ID 0x33, got 0x${id?.toString(16)}`);
      return;
    }
    // 100 readings per second, all three axes.
    await this.env.DEVICE.spiWrite(BUS, ["0x20", "0x57"]);
  }

  async onCron() {
    const bytes = await this.readRegisters(0x28, 6);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // At rest, one axis is near 16384, which is 1 g.
    console.log({
      x: view.getInt16(0, true),
      y: view.getInt16(2, true),
      z: view.getInt16(4, true),
    });
  }

  private async readRegisters(register: number, length: number) {
    const command = register | READ | (length > 1 ? NEXT : 0);
    const reply = await this.env.DEVICE.spiTransfer(BUS, [
      `0x${command.toString(16).padStart(2, "0")}`,
      ...Array.from({ length }, () => "0x00"),
    ]);
    if (reply.type !== "spi_transfer_result") {
      throw new Error(`Unexpected reply: ${reply.type}`);
    }
    return parseHexBytes(reply.payload.data).slice(1);
  }
}
```

## Test a chip from the terminal

In [`devicesdk inspect my-device`](/cli/inspect/):

```text
spi configure 0 18 19 16 17 1000000 0
spi transfer 0 0x8F 0x00
```

## Problems

- **All bytes are `0x00` or `0xFF`.** The chip does not answer. Check MOSI and MISO, the CS wire and the power.
- **The bytes are wrong but change.** Try another `mode` or a lower `frequency`.
- **Nothing works on a Pico.** Each pin has a fixed function, and the board does not report a wrong one: check the [SPI pins](/hardware/pico-w/#spi-pins).

## Next steps

- [Using I2C](/guides/using-i2c/) - the bus for most sensors, with ready-made drivers.
- [Device API reference](/concepts/device-api/#spi) - all the SPI methods.
