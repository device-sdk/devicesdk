---
title: Rules without the server
description: Use setLocalRules so that a button, a sensor or a timer switches an output on the board itself, also when the server or the Wi-Fi is down and after a power cut.
sidebar:
  order: 5
---

Your script runs on the server, so a button that switches a light through the script stops working when the server or the Wi-Fi is down. A local rule runs on the board itself. The board saves the rules and follows them less than a second after it gets power, before it has Wi-Fi.

Local rules need firmware 1.1.0, on any board.

## A light switch that always works

Set the rules in `onDeviceConnect`:

```typescript
import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const BUTTON = 4;
const RELAY = 5;

export class LightSwitch extends DeviceEntrypoint {
  async onDeviceConnect() {
    await this.env.DEVICE.setLocalRules([
      { when: { pin: BUTTON, event: "click" }, set: { pin: RELAY, state: "toggle" } },
    ]);
    // The rule can have switched the relay while the server was away.
    const relay = await this.env.DEVICE.getPinState(RELAY, "digital");
    if (relay.type === "pin_state_update") {
      await this.env.DEVICE.emitState("light", relay.payload.value === "high");
    }
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === "local_rule" && message.payload.pin === RELAY) {
      await this.env.DEVICE.emitState("light", message.payload.state === "high");
    }
  }

  async setLight(on: boolean) {
    await this.env.DEVICE.setGpioState(RELAY, on ? "high" : "low");
    await this.env.DEVICE.emitState("light", on);
  }
}
```

The button works with and without the server. `setLight` switches the same relay from the dashboard or another device.

## What starts a rule

| `when` | The rule starts |
|---|---|
| `{ pin: 4, event: "click" }` | With a click. Also `"double_click"` and `"long_press"` (600 ms) |
| `{ pin: 4, event: "low" }` | When the input goes low, or is low when the board starts. Also `"high"` |
| `{ pin: 3, above: 2500 }` | When the analog value, from 0 to 4095, goes above the number. Read once per second |
| `{ pin: 3, below: 900 }` | When the analog value goes below the number |

`event` also takes `pull`, the resistor inside the chip: `"up"` by default, for a button or contact to GND, `"down"` or `"none"`.

A click with a second rule for `"double_click"` on the same pin waits 300 ms, to see if another click follows.

## What a rule does

`set` has the `pin` of the output and the `state`: `"high"`, `"low"` or `"toggle"`. With `forMs` the output goes to the other state after that time, up to one day:

```typescript
// Movement turns the light on for two minutes. New movement starts the time again.
{ when: { pin: 6, event: "high", pull: "down" }, set: { pin: 5, state: "high", forMs: 120_000 } }
```

Pin `99` is the onboard LED. The board then no longer uses it to show the state of the connection.

## Only without the server

With `onlyOffline: true` the board follows the rule only while it has no connection. Use it when the script does the job better, and the rule is the backup:

```typescript
// A thermistor: the script controls the heater, the rules only avoid frost.
{ when: { pin: 3, below: 900 }, set: { pin: 5, state: "high" }, onlyOffline: true },
{ when: { pin: 3, above: 1200 }, set: { pin: 5, state: "low" }, onlyOffline: true },
```

The two numbers are apart on purpose, so the heater does not switch all the time. The board can take up to 30 seconds to notice that the connection is gone.

## Good to know

- Up to 16 rules. Each call replaces all of them.
- The rules belong to the script: when a version that does not call `setLocalRules` connects, the board forgets them.
- A board writes to its flash memory only when the rules change, so you can call `setLocalRules` on each connection.
- Rules for the same output do not add up: the last one that starts wins.
- While the board is connected, `onMessage` gets a `local_rule` message with `rule` (the position in the list), `pin` and `state` each time a rule sets an output. Those of the time offline are lost, so read the pin when the board connects.
- In [`devicesdk dev`](/cli/dev/) the rules work too, except those with `onlyOffline`.

## Next steps

- [Fail-safe outputs](/concepts/device-api/#fail-safe-outputs) - switch outputs off some time after the connection is lost.
- [Buttons](/concepts/device-api/#configurebutton) - clicks for your script.
