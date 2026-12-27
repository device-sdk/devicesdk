---
title: Real-Time Watch WebSocket
description: Follow the status, logs and values of one device live over the /watch WebSocket - endpoint, authentication header, frame formats, replay and log history
sidebar:
  order: 999
---

The watch WebSocket sends you what happens on a device at the moment it happens: it connects or disconnects, writes a log line, or has a new value. The dashboard and the Home Assistant integration use it. Use it in your own program instead of asking the API again and again.

In a terminal, you do not need to write a client. `devicesdk logs <project> <device> --tail` and `devicesdk state <device> --tail` use the same connection; see [`logs`](/cli/logs/) and [`state`](/cli/state/).

## Endpoint

```
wss://<server>/v1/projects/<project>/devices/<device>/watch
```

`<project>` and `<device>` are the names from `devicesdk.ts`. In the answer of `GET /v1/projects/<project>/devices`, the name of the device is `device_id`, for example `"device_id": "front-door"`. Do not use its `id`, which is a UUID.

| Query parameter | Meaning |
|---|---|
| `backfillLimit` | Also send the last log lines, 1 to 100. Without it, you only get new ones. |
| `backfillLevel` | Only send old lines of this level: `log`, `info`, `warn`, `error` or `debug`. |

One connection follows one device. It stays open while the device is offline.

## Authentication

Send a token with the `read` scope in the `Authorization: Bearer <token>` header of the WebSocket request. A token in the URL is not accepted.

A page on the same address as the server, like the dashboard, does not need a token: the browser sends the session cookie. Other web pages cannot connect, because browsers do not let them set the header. Connect from a server of your own.

## Example client

This runs with Node.js 22 or later, without packages. Save it as `watch.mjs`:

```javascript
const url =
  "wss://devicesdk.local:8080/v1/projects/my-home/devices/front-door/watch?backfillLimit=20";

function connect() {
  const socket = new WebSocket(url, {
    headers: { Authorization: `Bearer ${process.env.DEVICESDK_TOKEN}` },
  });
  socket.onmessage = ({ data }) => {
    const frame = JSON.parse(data);
    if (frame.event === "state") console.log(frame.data.entity_id, "=", frame.data.value);
    if (frame.event === "log") console.log(frame.data.level, frame.data.message);
    if (frame.event === "status") console.log("connected:", frame.data.connected);
  };
  socket.onclose = () => setTimeout(connect, 5000);
}

connect();
```

Run it with the [CA of your server](/guides/self-hosting/#trust-the-ca-on-your-computers):

```bash
export DEVICESDK_TOKEN=your-api-token
NODE_EXTRA_CA_CERTS=./devicesdk-ca.pem node watch.mjs
```

The first line is `connected: true` or `connected: false`. The connection closes when the server restarts, so connect again after a few seconds, as the example does.

## Frames

Each message is a JSON object with `event` and `data`. Frames with `"replay": true` repeat something from before you connected. Times are in milliseconds since 1970. Ignore events and fields that you do not know.

After you connect, frames arrive in this order:

1. One `status` frame.
2. One `state` frame with `replay` for each value that the server knows.
3. With `backfillLimit`: the old log lines, oldest first, and then `{"event": "history_complete"}`.

Live frames can arrive in between.

### Status

Sent when you connect, and when something in it changes: the device connects, disconnects or goes to sleep, or its script has an error.

```json
{
  "event": "status",
  "data": {
    "connected": true,
    "connectedSince": 1766700000000,
    "sleepingUntil": null,
    "firmwareVersion": "1.1.0",
    "deviceType": "esp32c61",
    "lastError": null,
    "rollback": null
  }
}
```

- `sleepingUntil` - when a device in [deep sleep](/guides/battery/) should wake up.
- `lastError` - the last script error, `{ "message", "kind", "at" }`, or `null`.
- `rollback` - the last [automatic rollback](/concepts/versioning/#automatic), `{ "from_version_id", "to_version_id", "reason", "at" }`, or `null`.

The frame also has `protocol`, `flashSize`, `capabilities` and `limits`, which describe the firmware.

### Log

A line that the script wrote with `console.log` and similar, or an error.

```json
{
  "event": "log",
  "data": { "id": "5f0c...", "level": "info", "message": "Door opened", "created_at": 1766700000123 }
}
```

### State events

A new value. `source` says where it comes from:

| `source` | `entity_id` | `value` |
|---|---|---|
| `gpio_state_changed` | `gpio_pin_<pin>` | `"high"` or `"low"` |
| `local_rule` | `gpio_pin_<pin>` | `"high"` or `"low"` |
| `pin_state_update` | `gpio_pin_<pin>` for a digital reading | `"high"` or `"low"` |
| `pin_state_update` | `gpio_pin_<pin>_analog` for an analog one | The reading of the pin |
| `temperature_result` | `temperature` | Degrees Celsius |
| `user` | The name in [`emitState`](/concepts/emit-state/) | What the script sent |

```json
{
  "event": "state",
  "data": { "entity_id": "gpio_pin_15", "value": "low", "source": "gpio_state_changed" }
}
```

Replayed frames also have `updated_at`. Values from `emitState` are stored, so you get the last one even after a restart of the server. Pin and temperature readings are only kept while the device is connected.

## When to use the API instead

- Old values: `GET /v1/projects/<project>/devices/<device>/state/<entity>`. See [Emit state](/concepts/emit-state/).
- Old logs: `GET /v1/projects/<project>/devices/<device>/logs`.
- The status, once: `GET /v1/projects/<project>/devices/<device>/status`.
- Doing something: [call a script method](/guides/actions/). The watch WebSocket only sends; it ignores what you send to it.

## Problems

| Answer | Reason |
|---|---|
| `401` | The token is missing or not valid. |
| `403 insufficient_scope` | The token does not have the `read` scope. |
| `404` | There is no such project or device in your account. |
| `426` | The request was not a WebSocket request, or it used `ws://` on a server with TLS (`tls_required`). |
