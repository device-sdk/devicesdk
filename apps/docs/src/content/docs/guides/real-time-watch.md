---
title: Real-Time Watch WebSocket
description: Subscribe to a device's status, logs, and structured state events over a single long-lived WebSocket - the same primitive the dashboard and Home Assistant integration use.
sidebar:
  order: 999
---


## Overview

The watch WebSocket is the canonical way to subscribe to a device's real-time events. A single connection delivers three categories of event:

- `status` - device connected/disconnected
- `log` - log entries from user code
- `state` - structured entity state changes (GPIO input, temperature, custom telemetry)

The endpoint is designed for always-on subscribers: the connection stays open between hardware events, so a dashboard tab, Home Assistant instance, or background watchdog can stay subscribed to your server indefinitely. Sessions live for the lifetime of the server process and keep serving watchers even while a device is offline.

## Endpoint

```
GET /v1/projects/:projectId/devices/:deviceId/watch
Upgrade: websocket
```

Both ids are the ones in `devicesdk.ts`. In `GET /v1/projects/:projectId/devices`, use the `device_id` of a device, for example `device_id: "front-door"`, not its UUID `id`.

Each frame arrives as a single JSON object:

```json
{ "event": "status", "data": { "connected": true, "connectedSince": 1712345678901 } }
{ "event": "log",    "data": { "id": "...", "level": "info", "message": "...", "created_at": 1712345678902 } }
{ "event": "state",  "data": { "entity_id": "gpio_pin_15", "value": "low", "source": "gpio_state_changed" } }
```

## Authentication

- **Browser** - the browser sends the session cookie automatically on the WebSocket upgrade. No extra work.
- **API token** - pass the token as a query parameter: `wss://<server>:8080/v1/projects/.../watch?token=dsdk_...` (on an explicit plaintext development server, `ws://`). The connection uses the server's pinned-CA TLS by default.

## Quick test with `websocat`

```bash
websocat "wss://<server>:8080/v1/projects/my-project/devices/my-device/watch?token=dsdk_..."
```

You should receive an initial `status` frame, then live `log` and `state` frames as the device emits them.

## When to use watch vs. the REST API

| Use case | Use |
|---|---|
| Dashboard tab showing live logs | Watch WebSocket |
| Home automation / always-on integration | Watch WebSocket |
| One-shot log query with pagination | `GET /logs` |
| One-shot connection status check | `GET /status` |
| Sending a command to hardware | `POST /command` |

The watch WebSocket is for reading real-time events. Commands still go through the REST endpoint.

## State events

State events are the structured alternative to parsing log text. The runtime automatically emits `state` events for three known hardware messages:

- `gpio_state_changed` → `entity_id: "gpio_pin_<pin>"`
- `pin_state_update` → `entity_id: "gpio_pin_<pin>_analog"`
- `temperature_result` → `entity_id: "temperature"`

User code can also emit custom state events from device scripts with `this.env.DEVICE.emitState(entity_id, value)` - see [Emit State](/concepts/emit-state/) for details.

Values published through `emitState` are persisted. Pin and temperature readings
are kept in memory while the device stays connected. When a watcher connects,
the server replays each entity's last-known value as
`{ "event": "state", "data": { "entity_id", "value", "source" }, "replay": true }`
frames right after the initial `status` frame (before `history_complete` when a
log backfill was requested). Live frames never carry `replay`. HTTP history is
available at `GET /v1/projects/:projectId/devices/:deviceId/state` (latest) and
`GET .../state/:entity?since=&until=&limit=&cursor=`.
