---
title: Using Nextion Displays
description: Control ITEAD Nextion touch panels over UART with NextionDisplay - wiring, connect, setPage, setText, setNumber, reading values and touch limits.
sidebar:
  order: 999
---

A Nextion is a touch panel with its own memory. You draw the screens on a PC with the Nextion Editor and copy them to the panel. Your script then changes the texts and numbers on them, over a [serial port](/guides/using-uart/).

`NextionDisplay` from `@devicesdk/core/nextion` sends the instructions for you.

> Touch events do not reach your script by themselves. See [Touch](#touch).

## Wiring

| Panel | Board |
|---|---|
| RX | TX pin |
| TX | RX pin |
| 5V | 5 V supply. Larger panels need their own |
| GND | GND of the board and of the supply |

Ports and pins depend on the board, see [Ports and pins](/guides/using-uart/#ports-and-pins). On a classic ESP32, use port 2 with TX on GPIO 17 and RX on GPIO 16.

## Show text and numbers

This script needs a design whose page 0 has a text component `tTime` and a number component `nCount`:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";
import { NextionDisplay } from "@devicesdk/core/nextion";

export class Panel extends DeviceEntrypoint {
  crons = { update: "* * * * *" }; // every minute
  private count = 0;
  private display = new NextionDisplay(this.env.DEVICE, {
    port: 2,
    txPin: 17,
    rxPin: 16,
    baudRate: 9600,
  });

  async onDeviceConnect() {
    await this.display.connect();
    await this.display.setPage(0);
    await this.update();
  }

  async onCron() {
    await this.update();
  }

  private async update() {
    this.count++;
    const time = new Date().toISOString().slice(11, 16);
    await this.display.setText("tTime", `${time} UTC`);
    await this.display.setNumber("nCount", this.count);
  }
}
```

Call `connect()` first, each time the board connects.

Use plain letters, digits and signs. Characters such as `°` and `é` can appear wrong, because the panel has its own character set.

## NextionDisplay options

| Option | Default | Description |
|---|---|---|
| `port` | Required | UART port |
| `txPin`, `rxPin` | Required | Pins of the board |
| `baudRate` | `9600` | Speed. Must be the one of the design |
| `getBufferSize` | `64` | Longest answer to `get`, in bytes |
| `getTimeoutMs` | `500` | How long `get` waits for the answer |

## NextionDisplay methods

| Method | What it does |
|---|---|
| `connect()` | Prepares the port |
| `setPage(page)` | Shows a page, by its number |
| `setText(component, text)` | Sets a text. Quotes are removed, because Nextion cannot show them this way |
| `setNumber(component, value)` | Sets a number. Nextion numbers are integers |
| `setVisible(component, visible)` | Shows or hides a component |
| `setTextColor(component, color)`, `setBackgroundColor(component, color)` | Sets a color, as a 16-bit number (RGB565): `63488` is red, `31` is blue |
| `refresh(component)` | Draws a component again |
| `get(component, attribute?)` | Reads an attribute as text, `val` by default |
| `getNumber(component)` | Reads `val` as a number |
| `sendRaw(instruction)` | Sends any other Nextion instruction |

If a color does not change, use the form of the Nextion manual: `sendRaw("tTime.pco=63488")` for the text and `sendRaw("tTime.bco=31")` for the background.

## Read a value from the panel

`get` and `getNumber` expect an answer as text. According to the Nextion manual, a panel answers `get` with binary data, so these methods can fail with `cannot parse`. Then read the bytes yourself. This method, for the class above, reads a number component:

```typescript
async readNumber(component: string): Promise<number> {
  await this.display.sendRaw(`get ${component}.val`);
  const reply = await this.env.DEVICE.uartRead(2, 8, 500);
  if (reply.type !== "uart_read_result") throw new Error("No answer");
  const bytes = parseHexBytes(reply.payload.data); // from "@devicesdk/core"
  // 0x71, four bytes with the lowest first, and three times 0xFF
  if (bytes.length < 8 || bytes[0] !== 0x71) throw new Error("Unexpected answer");
  return new DataView(bytes.buffer).getInt32(1, true);
}
```

## Touch

The board does not tell your script when the panel sends something. To react to a button on the screen, read the panel at intervals: let the design change a number when the button is pressed, and read that number.

In [`devicesdk dev`](/cli/dev/), the UART panel of the simulator can send bytes to your script, including a touch, to test how it handles them.

## Problems

- **Nothing changes on the panel.** Check that RX and TX are crossed, that GND is shared and that `baudRate` is the one of the design.
- **One component does not change.** Its name must be the same as in the Nextion Editor, including capital letters, and its page must be on the screen.
- **A text is cut.** Raise the maximum length of the component (`txt_maxl`) in the Nextion Editor.
- **`get` fails with "no reply".** The same causes, or a component that does not exist.

## Next steps

- [`examples/nextion-dashboard`](https://github.com/device-sdk/devicesdk/tree/main/examples/nextion-dashboard) - a complete project for an ESP32.
- [Using UART](/guides/using-uart/) - ports, pins and limits.
