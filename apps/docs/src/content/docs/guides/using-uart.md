---
title: Using UART
description: Exchange serial data with GPS, Bluetooth and other modules with uartConfigure, uartWrite and uartRead - ports and pins per board, limits and examples.
sidebar:
  order: 999
---

UART, or serial, connects the board to one other device with two wires, one in each direction. GPS receivers, Bluetooth modules and [Nextion displays](/guides/using-nextion/) use it.

## Wiring

The wires cross: what one side sends, the other receives.

| Module | Board |
|---|---|
| RX | TX pin that you configure |
| TX | RX pin that you configure |
| GND | GND |
| VCC | 3V3 or 5V, as the module needs |

The signal must be 3.3 V. The TX of a 5 V module needs a level shifter.

## Ports and pins

| Board | Ports | Pins |
|---|---|---|
| Pico W, Pico 2 W | 0 and 1 | Fixed choices, see [UART pins](/hardware/pico-w/#uart-pins) |
| ESP32 | 1 and 2 | Any free GPIO. Common for port 2: TX 17, RX 16 |
| ESP32-C3 | 1 | Any free GPIO |
| ESP32-C61 | 1 and 2 | Any free GPIO. DS18B20 sensors use port 1 |

On an ESP32, port 0 is reserved for the USB serial port of the board.

## Configure a port

`uartConfigure(port, txPin, rxPin, baudRate, dataBits?, stopBits?, parity?)` prepares a port. Call it in `onDeviceConnect`:

```typescript
await this.env.DEVICE.uartConfigure(1, 4, 5, 9600); // Pico: TX GP4, RX GP5
```

`baudRate` is the speed. It must be the same on both sides; the manual of the module has it, often 9600 or 115200. The rest is 8 data bits, 1 stop bit and no parity, which is right for almost every module and is written as 8N1.

> The boards ignore the `parity` option at the moment: `"even"` and `"odd"` work as `"none"`. A module that needs parity does not work.

## Write bytes

Data is a list of bytes as hexadecimal text. `toHexBytes` from `@devicesdk/core` converts text:

```typescript
const bytes = toHexBytes(new TextEncoder().encode("AT\r\n"));
await this.env.DEVICE.uartWrite(1, bytes); // ["0x41", "0x54", "0x0D", "0x0A"]
```

## Read bytes

`uartRead(port, bytesToRead, timeoutMs?)` waits for data and returns what arrived, which can be less than you asked for or nothing:

```typescript
const reply = await this.env.DEVICE.uartRead(1, 128, 2000);
if (reply.type === "uart_read_result") {
  const text = new TextDecoder().decode(parseHexBytes(reply.payload.data));
  console.log(`${reply.payload.bytes_read} bytes:`, text);
}
```

- Up to 256 bytes in one read.
- `timeoutMs` is 1000 by default. Keep it below 5000: a command that takes longer than 5 seconds fails.
- The board does nothing else while it waits, so other commands wait too.
- There is no event for data that arrives by itself. Between two reads, a Pico keeps only 32 bytes and an ESP32 about 1000; the rest is lost.

## Example: Reading GPS Data Over UART

A GPS module such as the NEO-6M sends its position every second as lines of text at 9600 baud. This script reads the port every minute and publishes the position. A full second of data is longer than one read, so it reads several times.

```typescript
import { DeviceEntrypoint, parseHexBytes } from "@devicesdk/core";

const PORT = 1;

export class GpsTracker extends DeviceEntrypoint {
  crons = { position: "* * * * *" };

  async onDeviceConnect() {
    // Pico: TX GP4 (to the RX of the GPS), RX GP5 (from its TX)
    await this.env.DEVICE.uartConfigure(PORT, 4, 5, 9600);
  }

  async onCron() {
    let text = "";
    for (let i = 0; i < 8; i++) {
      const reply = await this.env.DEVICE.uartRead(PORT, 256, 500);
      if (reply.type !== "uart_read_result") return;
      text += new TextDecoder().decode(parseHexBytes(reply.payload.data));
    }

    // $GPGGA or $GNGGA: time, latitude, N/S, longitude, E/W, quality, ...
    // The last one: the first can be left over from the previous minute.
    const line = text.match(/\$G[PN]GGA,[^\r\n]*\r\n/g)?.at(-1);
    if (!line) {
      console.warn("No GPS data: check the wiring and the baud rate.");
      return;
    }
    const [, , latitude, northSouth, longitude, eastWest, quality] =
      line.split(",");
    if (!latitude || !longitude || quality === "0") {
      console.log("The GPS has no position yet.");
      return;
    }
    await this.env.DEVICE.emitState("position", {
      latitude: toDegrees(latitude, northSouth === "S"),
      longitude: toDegrees(longitude, eastWest === "W"),
    });
  }
}

/** "3843.1234" means 38 degrees and 43.1234 minutes. */
function toDegrees(value: string, negative: boolean): number {
  const number = Number(value);
  const degrees = Math.floor(number / 100);
  const result = degrees + (number - degrees * 100) / 60;
  return negative ? -result : result;
}
```

The position appears on the **State** page of the device. After power-on, a GPS needs from 30 seconds to a few minutes with a view of the sky.

## Example: send AT commands

Many Bluetooth and mobile network modules take text commands that start with `AT` and answer `OK`:

```typescript
import {
  DeviceEntrypoint,
  parseHexBytes,
  toHexBytes,
} from "@devicesdk/core";

const PORT = 1;

export class Modem extends DeviceEntrypoint {
  async onDeviceConnect() {
    await this.env.DEVICE.uartConfigure(PORT, 4, 5, 115200);
    console.log("Answer:", await this.sendAt("AT"));
  }

  async sendAt(command: string): Promise<string> {
    const bytes = new TextEncoder().encode(`${command}\r\n`);
    await this.env.DEVICE.uartWrite(PORT, toHexBytes(bytes));
    const reply = await this.env.DEVICE.uartRead(PORT, 128, 1000);
    if (reply.type !== "uart_read_result") return "";
    return new TextDecoder().decode(parseHexBytes(reply.payload.data)).trim();
  }
}
```

## Test a module from the terminal

In [`devicesdk inspect my-device`](/cli/inspect/):

```text
uart configure 1 4 5 9600
uart write 1 0x41 0x54 0x0D 0x0A
uart read 1 64 2000
```

## Problems

- **Nothing arrives.** Swap the RX and TX wires, and check that both sides share GND.
- **Strange characters.** The baud rate is different on the two sides.
- **`uart_configure` fails on an ESP32.** You used port 0 or a [reserved pin](/hardware/esp32/#pin-mapping).

## Next steps

- [Using Nextion displays](/guides/using-nextion/) - a driver for touch panels on a serial port.
- [Device API reference](/concepts/device-api/#uart) - all the UART methods.
