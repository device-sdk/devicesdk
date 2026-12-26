---
title: How do I persist a counter across device reboots?
description: Keep data across reboots, deploys and reconnects with this.env.DEVICE.kv - get, put, delete, limits, and when a class field is enough.
sidebar:
  order: 30
---

To keep a value when the board or the server restarts, or when you deploy a new version, store it in KV: a small key/value store that each device has on the server. This recipe counts how often the board connected. It needs no wiring.

## `devicesdk.ts`

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "connection-counter",
  devices: {
    main: {
      className: "ConnectionCounter",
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

interface Connections {
  count: number;
  lastAt: number;
}

export class ConnectionCounter extends DeviceEntrypoint {
  async onDeviceConnect() {
    // undefined the first time
    const previous = await this.env.DEVICE.kv.get<Connections>("connections");
    const count = (previous?.count ?? 0) + 1;
    await this.env.DEVICE.kv.put<Connections>("connections", {
      count,
      lastAt: Date.now(),
    });

    const last = previous ? new Date(previous.lastAt).toISOString() : "never";
    console.log(`Connection ${count}, previous: ${last}`);
  }
}
```

## Deploy

```bash
devicesdk deploy
devicesdk flash main   # only the first time, with the board on USB
devicesdk logs --tail
```

Restart the board a few times. The number goes up each time:

```text
Connection 1, previous: never
Connection 2, previous: 2026-01-15T10:32:07.114Z
```

`onDeviceConnect` also runs when the board loses the Wi-Fi and comes back, and after a deploy, so this counts connections, not only restarts.

You can see and change the stored value on the **Storage** page of the device.

## What this demonstrates

How to persist data across reboots, deploys and reconnects: write it with `kv.put`, and read it with `kv.get` when the board connects.

## KV methods

| Method | Result |
|---|---|
| `await this.env.DEVICE.kv.get<T>(key)` | The value, or `undefined` if there is none |
| `await this.env.DEVICE.kv.put(key, value)` | Stores a value |
| `await this.env.DEVICE.kv.delete(key)` | `true` if the key existed |

## Rules for stored values

- A value can be anything that JSON can hold: numbers, text, lists, objects.
- A key has at most 128 characters and a value at most 64 KB. `put` throws above that.
- Each device has its own keys. To share a value, [call a method of the other device](/guides/inter-device-communication/).
- Store values that change together under one key, as above. Then they always match.

## KV or a class field?

Use KV for data that must survive. For the rest, a field of the class is enough. A field such as `private last = 0`, keeps its value from one event to the next, and when the board reconnects. It is lost when you deploy, when the script crashes and when the server restarts.

## Next steps

- [KV inspector](/concepts/kv-inspector/) - read or change the values from the dashboard, the API or MCP.
- [Daily summary](/recipes/daily-cron-summary/) - add up readings during the day.
