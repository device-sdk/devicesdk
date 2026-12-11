---
title: Emit State
description: Publish structured state values from a device script so the dashboard, Home Assistant, and other watchers see them as entity updates.
sidebar:
  order: 999
---


## Overview

`this.env.DEVICE.emitState(entityId, value)` publishes a structured state update from a device script. Every subscriber on the device's [watch WebSocket](/guides/real-time-watch/) receives the value as a `state` event. The planned Home Assistant integration will use these events to update the matching entity in real time; the integration is not available yet, so today `emitState` is consumed by the dashboard and any direct watch subscriber.

Use `emitState` for anything you want exposed as an entity that isn't one of the built-in hardware signals (GPIO input, onboard temperature, analog reads, which are broadcast automatically).

## Signature

```typescript
emitState(entityId: string, value: unknown): Promise<void>
```

- `entityId` - matches the `entity_id` declared in your `devicesdk.ts` under `ha.entities`. Must be lowercase letters, digits, and underscores.
- `value` - any JSON-serializable value. Numbers become sensor readings, strings become text states, booleans become binary sensor states.

## Example: Soil moisture sensor

```typescript
// devicesdk.ts
export default defineConfig({
  projectId: 'garden',
  devices: {
    'planter-1': {
      entrypoint: 'Planter',
      main: './src/devices/planter.ts',
      deviceType: 'pico-w',
      wifi: { ssid: 'HomeNet', password: 'secret' },
      ha: {
        entities: [
          {
            entity_id: 'soil_moisture',
            type: 'sensor',
            name: 'Planter Moisture',
            unit: '%',
            source: 'user',
          },
        ],
      },
    },
  },
});
```

```typescript
// src/devices/planter.ts
import { DeviceEntrypoint, type DeviceResponse } from '@devicesdk/core';
import type { Env } from '../../devicesdk-env';

export class Planter extends DeviceEntrypoint<Env> {
  crons = { poll: '* * * * *' };

  async onCron() {
    // Read the moisture sensor on ADC pin 26
    const reading = await this.env.DEVICE.getPinState(26, 'analog');
    const raw = (reading.payload as { value: number }).value;
    const percent = Math.round((raw / 4095) * 100);

    // Publish to Home Assistant - appears on the "Planter Moisture" sensor
    await this.env.DEVICE.emitState('soil_moisture', percent);
  }

  async onDeviceConnect() {}
  async onDeviceDisconnect() {}
  async onMessage(_message: DeviceResponse) {}
}
```

After `devicesdk deploy`, the `sensor.planter_moisture` entity in Home Assistant updates every minute with the new reading.

## When to use `emitState` vs. a hardware source

DeviceSDK already broadcasts structured state events for GPIO digital changes, analog reads, and the onboard temperature sensor. If your entity is backed by one of those, declare the matching `source` in `devicesdk.ts` and you do not need `emitState` at all.

Use `emitState` when:

- Reading an I2C / SPI / UART sensor (soil moisture, CO₂, IMU, power meters)
- Computing a derived value (rolling average, state machine result)
- Exposing KV state (last-known device setting, last reboot reason)
- Anything else that isn't one of the built-in hardware sources

## Persistence and overhead

`emitState` persists values in SQLite: the last-known value per entity (so a
watcher that connects later still sees it) and a bounded history (7 days,
10,000 rows per device; repeated values are coalesced to at most one row per
second and deduplicated with a 5-minute heartbeat). At most 256 entities per
device are persisted. Values larger than 4 KB or ids beyond that cap are still
broadcast live to watchers but not stored; entity ids must be lowercase
letters, digits, underscore, dot or dash.

On each write the value is broadcast to every active watcher. A watcher that
connects later receives the stored last-known values as `state` frames with
`replay: true`, followed by live updates. Read history with
[`devicesdk state`](/cli/state/) or `GET /v1/projects/:projectId/devices/:deviceId/state/:entity`.
