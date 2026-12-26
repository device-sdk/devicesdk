---
title: How do I watch a device's state and logs in real time?
description: Follow the logs, state and connection of a device live with devicesdk logs --tail, or from your own program over the watch WebSocket.
sidebar:
  order: 100
---

Use `devicesdk logs --tail` to follow a device in the terminal. To use its logs, values and connection in your own program, connect to the watch WebSocket.

## In the terminal

In the folder of a project with one device:

```bash
devicesdk logs --tail
```

Anywhere else, or with more devices, name the project and the device:

```bash
devicesdk logs my-project my-device --tail
```

It shows the last 50 lines and then each new one, until you press Ctrl-C. Some variations:

```bash
devicesdk logs my-project my-device                        # last 50 lines, then exit
devicesdk logs my-project my-device --tail --level error   # only errors
devicesdk logs my-project my-device --tail --json          # one JSON object per line
```

In the dashboard, the same is on the **Logs** and **State** pages of the device.

## In your own program

Your program needs an [API token](/concepts/auth/#creating-a-scoped-api-token) with the `read` scope. This one is for Node.js and uses the `ws` package (`npm install ws`). Save it as `watch.mjs`:

```javascript
import WebSocket from "ws";

const server = "wss://devicesdk.local:8080";
const socket = new WebSocket(
  `${server}/v1/projects/my-project/devices/my-device/watch?backfillLimit=20`,
  { headers: { Authorization: `Bearer ${process.env.DEVICESDK_TOKEN}` } },
);

socket.on("message", (raw) => {
  const { event, data } = JSON.parse(raw.toString());
  if (event === "status") console.log(data.connected ? "online" : "offline");
  if (event === "log") console.log(`[${data.level}] ${data.message}`);
  if (event === "state") {
    console.log(`${data.entity_id} = ${JSON.stringify(data.value)}`);
  }
});
socket.on("error", (error) => console.error(error.message));
socket.on("close", () => console.log("Disconnected"));
```

Your server has its own certificate authority by default, so Node.js needs its certificate, the file `tls/ca.pem` in the data folder of the server:

```bash
NODE_EXTRA_CA_CERTS=./ca.pem DEVICESDK_TOKEN=dsdk_... node watch.mjs
```

You should see `online` or `offline` at once, then the last 20 log lines, and then everything new. The program does not reconnect by itself: connect again when the socket closes.

## Messages

Each message is a JSON object with an `event` and its `data`:

| `event` | When | Main fields of `data` |
|---|---|---|
| `status` | At the start, and when the device connects, disconnects or falls asleep | `connected`, `connectedSince`, `sleepingUntil`, `lastError` |
| `log` | For each log line | `id`, `level`, `message`, `created_at` |
| `state` | When a value is published with `emitState`, and when a watched pin, an analog input or the chip temperature is read | `entity_id`, `value`, `source` |
| `history_complete` | After the old log lines, if you asked for them | |

At the start, the old log lines and the last value of each entity arrive too. Those messages have `"replay": true`. Times are in milliseconds since 1970.

The `message` of a `console.log` is a JSON list with its arguments: `console.log("Fan", "on")` arrives as `["Fan","on"]`. The lines that the server itself writes are plain text.

## Next steps

- [Real-time watch](/guides/real-time-watch/) - the full reference of this connection.
- [Emit state](/concepts/emit-state/) - publish your own values.
- [`devicesdk logs`](/cli/logs/) - all the options of the command.
