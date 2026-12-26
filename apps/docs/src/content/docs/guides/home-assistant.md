---
title: Home Assistant Integration
description: Install the DeviceSDK integration in Home Assistant and declare ha.entities in devicesdk.ts - sensors, binary sensors, switches, lights and numbers, and the devicesdk.call_method action.
sidebar:
  order: 999
---


The DeviceSDK integration shows your devices in Home Assistant: a GPIO input as a `binary_sensor`, a reading as a `sensor`, a GPIO output as a `switch`, a setting as a `number`, an LED strip as a `light`. You can then use them in dashboards, automations and voice assistants.

Home Assistant connects to your DeviceSDK server over your network. Changes arrive at once, without polling and without an MQTT broker.

## Installation

You need Home Assistant 2025.6 or later.

1. Copy the integration to the `custom_components` folder of your Home Assistant configuration. In a terminal on Home Assistant, for example with the *Terminal & SSH* add-on:

   ```bash
   cd /config && mkdir -p custom_components
   curl -L https://github.com/device-sdk/devicesdk/archive/refs/heads/main.tar.gz \
     | tar xz -C custom_components --strip-components=4 \
       devicesdk-main/integrations/home-assistant/custom_components/devicesdk
   ```

2. Restart Home Assistant.

To update it, repeat both steps. It is not in HACS yet.

## Connect to your server

1. In the DeviceSDK dashboard, open **API Tokens** and create a token with the scopes `read`, `write` and `hardware`. Switches and lights need `hardware`, numbers and `devicesdk.call_method` need `write`. With `read` alone, Home Assistant only shows values.
2. In Home Assistant, go to **Settings → Devices & services → Add integration** and choose **DeviceSDK**.
3. Enter the server URL, for example `https://devicesdk.local:8080`, and the token.
4. If the server uses its own certificate authority, which is the default, Home Assistant shows its fingerprint. Compare it with the output of [`devicesdk tls fingerprint`](/cli/tls/#tls-fingerprint) and confirm. The token is not sent before that.

Every device of the server appears with a connectivity sensor. To get more entities, declare them.

## Declaring entities

Entities are declared in `devicesdk.ts` under each device's `ha.entities` array. The CLI uploads these declarations when you run `devicesdk deploy`.

```typescript
import { defineConfig } from '@devicesdk/cli';

export default defineConfig({
  projectId: 'my-home',
  devices: {
    'front-door': {
      className: 'DoorSensor',
      main: './src/devices/doorSensor.ts',
      deviceType: 'pico-w',
      wifi: { ssid: 'HomeNet', password: 'secret' },
      ha: {
        entities: [
          {
            entity_id: 'door_open',
            type: 'binary_sensor',
            name: 'Front Door',
            device_class: 'door',
            source: 'gpio_state_changed',
            pin: 15,
            state_map: { high: 'off', low: 'on' },
          },
          {
            entity_id: 'temperature',
            type: 'sensor',
            name: 'Front Door Temperature',
            device_class: 'temperature',
            unit: '°C',
            source: 'temperature_result',
          },
        ],
      },
    },
    'living-room-leds': {
      className: 'LedStrip',
      main: './src/devices/ledStrip.ts',
      deviceType: 'pico-w',
      wifi: { ssid: 'HomeNet', password: 'secret' },
      ha: {
        entities: [
          {
            entity_id: 'living_room_leds',
            type: 'light',
            name: 'Living Room LEDs',
            source: 'user',
            light_type: 'ws2812',
            pin: 2,
            num_leds: 60,
          },
        ],
      },
    },
  },
});
```

Home Assistant picks up the entities within a minute of a deploy, and removes the ones you deleted.

## Supported entity types

| Hardware capability | HA entity | `source` | Notes |
|---|---|---|---|
| Device connected | `binary_sensor` (connectivity) | automatic | Always created, one per device. |
| GPIO digital input | `binary_sensor` | `gpio_state_changed` | Needs `pin`; `state_map` is optional. The script must call `configureGpioInputMonitoring` for the pin. |
| ADC / analog read | `sensor` | `pin_state_update` | Needs `pin`; set `unit`. Updates each time the script reads the pin. |
| Onboard temperature | `sensor` | `temperature_result` | Celsius. Updates each time the script calls `getTemperature`. |
| Custom telemetry | `sensor`, `binary_sensor` | `user` | Fed by `this.env.DEVICE.emitState(entity_id, value)`. |
| GPIO digital output | `switch` | `user` | Needs `pin`. |
| PWM output | `light` | `user` | `light_type: "pwm"`; needs `pin` and `pwm_frequency`. |
| Any setting of the script | `number` | `user` | Needs `method`; `min`, `max`, `step` and `unit` are optional. See [Numbers](#numbers). |
| WS2812 LED strip | `light` (RGB) | `user` | `light_type: "ws2812"`; needs `pin` and `num_leds` (up to 256 on a Pico and 291 on an ESP32). The whole strip has one color. |

### State of switches and lights

Home Assistant sets the pin directly, without going through your script. The device doesn't report outputs back, so Home Assistant shows what it last set, and *unknown* after the device restarts.

If your script also changes the output, tell Home Assistant with `emitState` and the `entity_id` of the switch or light:

```typescript
await this.env.DEVICE.emitState('relay', true);
await this.env.DEVICE.emitState('living_room_leds', { on: true, brightness: 128, rgb: [255, 120, 0] });
```

### Numbers

A `number` is a slider or a box that sends a value to a method of your script, for example the target of a thermostat:

```typescript
{
  entity_id: 'target',
  type: 'number',
  name: 'Target temperature',
  source: 'user',
  method: 'setTarget',
  min: 5,
  max: 30,
  step: 0.5,
  unit: '°C',
}
```

```typescript
async setTarget(value: number) {
  await this.env.DEVICE.kv.put('target', value);
  await this.env.DEVICE.emitState('target', value);
}
```

`emitState` with the `entity_id` tells Home Assistant the value that the script uses, also after Home Assistant restarts and when the script changes it by itself. Without a range, it goes from 0 to 100. The token needs the `write` scope.

## Run your own code from Home Assistant

The action `devicesdk.call_method` runs a public method of the device script. Use it in automations and scripts when setting a pin is not enough:

```yaml
action: devicesdk.call_method
data:
  device_id: 1a2b3c4d5e6f
  method: setTarget
  args:
    - 21.5
response_variable: result
```

The value that the method returns is in `result.value`. See [Actions](/guides/actions/) for which methods can be called. In the visual editor you choose the device from a list instead of typing its id.

## Troubleshooting

**An entity is missing.** Check that `devicesdk deploy` printed the number of entities it uploaded, then wait a minute.

**A device sleeps.** Sensors of a device in [deep sleep](/guides/battery/) keep their last value. Its switches and other controls are unavailable until it wakes up.

**A device is unavailable.** It is not connected to the DeviceSDK server; its connectivity sensor is off. If that sensor is unavailable too, Home Assistant can't reach the server. It reconnects by itself.

**A switch or light gives an error.** The message comes from the server. *This request needs the `hardware` scope* means that the token doesn't have the `hardware` scope: create another and enter it with **Reconfigure** in the menu of the integration.

**A custom sensor doesn't update.** The `entity_id` in `emitState` must be the one in `devicesdk.ts`. A sensor with a `unit` or `device_class` shows *unknown* when it receives text.

**"The server's certificate is not valid for this address".** Use a name or address that the certificate includes; `devicesdk tls status` lists them.
