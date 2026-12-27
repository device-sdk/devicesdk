---
title: Panel
description: Put live values, charts, buttons, switches and sliders of several devices on one page of the dashboard, and connect them to the methods of your scripts.
sidebar:
  order: 4
---

Each project has a **Panel** page in the dashboard, for the things that you look at and use every day. It also fits on a phone.

Open a project, go to **Panel** and click **Add Card**. With **Edit** you move, change and delete cards. Every change is saved at once.

## Cards

| Card | What it does |
|---|---|
| **Value** | Shows the last value, live |
| **Chart** | Up to six lines, also of different devices, for the last hour, day or week |
| **Button** | Calls a method of the script, with fixed arguments if you want |
| **Switch** | Shows if something is on, and calls the method with `true` or `false` |
| **Slider** | Shows a number, and calls the method with the new one |

The values are the ones that a script sends with [`emitState`](/concepts/emit-state/), or readings of the board such as `gpio_pin_5`. The server keeps their history for 7 days.

## A script for a switch and a slider

A control needs two things in the script: a public method that does the work, and `emitState` with the result. Without the second one, the card goes back to the old value after a few seconds.

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

export class Lamp extends DeviceEntrypoint {
  async setLight(on: boolean) {
    await this.env.DEVICE.setGpioState(5, on ? "high" : "low");
    await this.env.DEVICE.emitState("light", on);
  }

  async setBrightness(percent: number) {
    await this.env.DEVICE.setPwmState(4, 1000, percent / 100);
    await this.env.DEVICE.emitState("brightness", percent);
  }
}
```

- **Switch:** value `light`, method `setLight`.
- **Slider:** value `brightness`, method `setBrightness`, from 0 to 100.

A switch counts `true`, `1`, `"on"`, `"high"` and `"open"` as on.

## From an AI agent

With the [MCP server](/mcp/), an agent builds the panel for you: `devicesdk_get_panel` reads the cards and `devicesdk_set_panel` replaces them. The API has the same in `GET` and `PUT /v1/projects/:projectId/panel`.

## Related

- [Actions and webhooks](/guides/actions/) - call the same methods from the CLI or another service
- [Alerts](/guides/alerts/) - get a message when a value crosses a limit
