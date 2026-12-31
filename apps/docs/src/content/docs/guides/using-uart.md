---
title: Using UART
description: Exchange serial data with GPS, Bluetooth and other modules with uartConfigure, uartListen, uartWrite and uartRead - ports and pins per board, limits and examples.
sidebar:
  order: 999
---

UART, or serial, connects the board to one other device with two wires, one in each direction. GPS receivers, Bluetooth modules and [Nextion displays](/guides/using-nextion/) use it. For energy meters and sensors with RS485, see [Modbus](/guides/modbus/).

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
| ESP32-S3 | 1 and 2 | Any free GPIO |
| ESP32-C3 | 1 | Any free GPIO |
| ESP32-C61 | 1 and 2 | Any free GPIO. DS18B20 sensors use port 1 |

On an ESP32, port 0 is reserved for the USB serial port of the board.

## Configure a port

`uartConfigure(port, txPin, rxPin, baudRate, dataBits?, stopBits?, parity?)` prepares a port. Call it in `onDeviceConnect`:

```typescript
await this.env.DEVICE.uartConfigure(1, 4, 5, 9600); // Pico: TX GP4, RX GP5
```

`baudRate` is the speed. It must be the same on both sides; the manual of the module has it, often 9600 or 115200. The rest is 8 data bits, 1 stop bit and no parity, which is right for almost every module and is written as 8N1.

> `"even"` and `"odd"` parity need firmware 1.1.0. Older firmware ignores the option.

## Write bytes

Data is a list of bytes as hexadecimal text. `toHexBytes` from `@devicesdk/core` converts text:

```typescript
const bytes = toHexBytes(new TextEncoder().encode("AT\r\n"));
await this.env.DEVICE.uartWrite(1, bytes); // ["0x41", "0x54", "0x0D", "0x0A"]
```

## Listen to a port

`uartListen(port)` sends each line of text to `onMessage` when it arrives:

```typescript
async onDeviceConnect() {
  await this.env.DEVICE.uartConfigure(1, 4, 5, 9600);
  await this.env.DEVICE.uartListen(1);
}

async onMessage(message: DeviceResponse) {
  if (message.type === "uart_data") console.log(message.payload.text);
}
```

Call `uartListen` after `uartConfigure`, which stops it. Options say where a message ends:

| Option | Default | Description |
|---|---|---|
| `end` | `"\n"` | Text, or up to 4 bytes such as `["0xFF", "0xFF"]` |
| `idleMs` | None | A silence this long, from 5 to 10000 ms. For modules that send only bytes, such as many card readers |

- `payload.text` is the message as text and `payload.data` has its bytes, without `end`.
- A message has at most 256 bytes; a longer one arrives in parts. Empty lines do not arrive.
- What arrives while the board is offline is lost.
- `uartRead` fails on a port that listens. `uartStopListening(port)` ends it.

> Needs firmware 1.1.0.

## Ask and read the answer

For a module that only answers questions, `uartRead(port, bytesToRead, timeoutMs?)` waits for data and returns what arrived, which can be less than you asked for or nothing:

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
- Between two reads, the board keeps about 2000 bytes. The rest is lost.

## Example: Reading GPS Data Over UART

A GPS module such as the NEO-6M sends its position every second as lines of text at 9600 baud. This script publishes the position once a minute:

```typescript
import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const PORT = 1;

export class GpsTracker extends DeviceEntrypoint {
  private nextAt = 0;

  async onDeviceConnect() {
    // Pico: TX GP4 (to the RX of the GPS), RX GP5 (from its TX)
    await this.env.DEVICE.uartConfigure(PORT, 4, 5, 9600);
    await this.env.DEVICE.uartListen(PORT);
  }

  async onMessage(message: DeviceResponse) {
    if (message.type !== "uart_data" || Date.now() < this.nextAt) return;

    // $GPGGA or $GNGGA: time, latitude, N/S, longitude, E/W, quality, ...
    const [name, , latitude, northSouth, longitude, eastWest, quality] =
      message.payload.text.split(",");
    if (!/^\$G[PN]GGA$/.test(name)) return;
    // Without a view of the sky, the GPS sends lines with no position.
    if (!latitude || !longitude || quality === "0") return;

    this.nextAt = Date.now() + 60_000;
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

In [`devicesdk dev`](/cli/dev/), the UART panel of the simulator sends bytes to your script.

## Problems

- **Nothing arrives.** Swap the RX and TX wires, and check that both sides share GND.
- **Strange characters.** The baud rate is different on the two sides.
- **`uart_configure` fails on an ESP32.** You used port 0 or a [reserved pin](/hardware/esp32/#pin-mapping).

## Next steps

- [Using Nextion displays](/guides/using-nextion/) - a driver for touch panels on a serial port.
- [Device API reference](/concepts/device-api/#uart) - all the UART methods.
