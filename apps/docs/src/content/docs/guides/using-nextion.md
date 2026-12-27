---
title: Using Nextion Displays
description: Control ITEAD Nextion touch panels over UART with NextionDisplay - wiring, connect, setPage, setText, setNumber, touches and reading values.
sidebar:
  order: 999
---

A Nextion is a touch panel with its own memory. You draw the screens on a PC with the Nextion Editor and copy them to the panel. Your script then changes the texts and numbers on them, over a [serial port](/guides/using-uart/).

`NextionDisplay` from `@devicesdk/core/nextion` sends the instructions for you.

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
| `listen()` | Sends the touches to `onMessage`, see [Touch](#touch) |
| `touch(message)` | The touch in a message of `onMessage`, or `null` |
| `setPage(page)` | Shows a page, by its number |
| `setText(component, text)` | Sets a text. Quotes are removed, because Nextion cannot show them this way |
| `setNumber(component, value)` | Sets a whole number. For decimals, use `setText` |
| `setVisible(component, visible)` | Shows or hides a component |
| `setTextColor(component, color)`, `setBackgroundColor(component, color)` | Sets a color, as a 16-bit number (RGB565): `63488` is red, `31` is blue |
| `refresh(component)` | Draws a component again |
| `get(component, attribute?)` | Reads an attribute as text, `val` by default |
| `getNumber(component)` | Reads `val` as a number |
| `sendRaw(instruction)` | Sends any other Nextion instruction |

## Read a value from the panel

`get` returns the text of an attribute, and `getNumber` a number:

```typescript
const title = await this.display.get("tTitle", "txt");
const target = await this.display.getNumber("nTarget");
```

They throw when the panel does not answer, or reports an error because the component does not exist.

## Touch

In the Nextion Editor, select the component and turn on **Send Component ID** for **Touch Press Event**. Its number is the `id` in its attributes. Then listen:

```typescript
async onDeviceConnect() {
  await this.display.connect();
  await this.display.listen();
}

async onMessage(message: DeviceResponse) {
  const touch = this.display.touch(message); // { page, component, pressed }
  if (touch?.pressed && touch.component === 3) {
    await this.env.DEVICE.setGpioState(5, "high");
  }
}
```

`pressed` is `false` for a **Touch Release Event**. While `get` and `getNumber` wait for their answer, a touch can be lost.

> `listen` needs firmware 1.1.0.

In [`devicesdk dev`](/cli/dev/), the UART panel of the simulator can send a touch to your script.

## Problems

- **Nothing changes on the panel.** Check that RX and TX are crossed, that GND is shared and that `baudRate` is the one of the design.
- **One component does not change.** Its name must be the same as in the Nextion Editor, including capital letters, and its page must be on the screen.
- **A text is cut.** Raise the maximum length of the component (`txt_maxl`) in the Nextion Editor.
- **`get` fails with "no reply".** Check RX and TX, GND and `baudRate`.

## Next steps

- [`examples/nextion-dashboard`](https://github.com/device-sdk/devicesdk/tree/main/examples/nextion-dashboard) - a complete project for an ESP32.
- [Using UART](/guides/using-uart/) - ports, pins and limits.
