---
title: Connecting boards with MQTT
description: "Turn on the MQTT broker of the DeviceSDK server, flash an ESP32 or a Pico that connects with MQTT over TLS, and connect hardware with your own firmware"
sidebar:
  order: 5
---

Boards connect to the server with a WebSocket. They can use MQTT instead, over TLS, with a broker that runs inside the server. Scripts, the dashboard and every command work the same way.

Keep the WebSocket if it works for you: it needs no extra port. Use MQTT when:

- your network lets MQTT through but not WebSockets;
- you want to connect hardware with [your own firmware](#connect-your-own-firmware), and it has an MQTT library.

This is not a general broker. A device can only use its own two topics, so other programs cannot exchange messages on it. To send values to another system, use [webhooks](/guides/actions/), [Home Assistant](/guides/home-assistant/) or `fetch` in a script.

## Turn it on

1. Set `MQTT_ENABLED` and restart the server:

   ```yaml
       environment:
         MQTT_ENABLED: "true"
   ```

2. Open port `8883` for your devices in the firewall of the computer. If the container publishes its ports, add `"8883:8883"`.

To use another port, set `MQTT_PORT`. The number must be the same inside and outside the container, because the server writes it into the firmware.

The broker uses the certificate of the server. A server without TLS uses port `1883`, and only development builds of the firmware connect to it.

## Flash a board

The board needs firmware 1.1.0 or later. Set `transport` in [`devicesdk.ts`](/cli/init/#the-devicesdkts-file) and flash it over USB:

```ts
devices: {
  "sensor-1": {
    className: "Sensor",
    main: "./src/sensor.ts",
    deviceType: "esp32",
    transport: "mqtt",
    wifi: { ssid: "my-network", password: "my-password" },
  },
},
```

```bash
devicesdk flash sensor-1
```

In the dashboard, choose **MQTT** in **Flash Firmware**. The choice is only there when the server has MQTT on.

A firmware update over the network keeps the setting. To go back, set `transport: "websocket"` and flash the board again. If you turn MQTT off on the server, the boards that use it stay offline until you flash them.

`GET /v1/projects/:projectId/devices/:deviceId/status` says how a board is connected, in `transport`. An AI agent sees the same with `devicesdk_device_status`.

## Connect your own firmware

Any device with an MQTT 3.1.1 client can be a DeviceSDK device. Create the device, deploy a script to it, and [create a token for it](/concepts/auth/#device-tokens).

| Setting | Value |
|---|---|
| Address | Port `8883` of the server, with TLS. Trust the [CA of the server](/guides/self-hosting/#tls-with-a-pinned-ca) |
| Client id and user name | `<project>/<device>`, the same in both |
| Password | The token of the device |
| Keepalive | 40 seconds. Without a word for 1.5 times that, the device is offline |
| The device subscribes to | `devicesdk/<project>/<device>/down` |
| The device publishes to | `devicesdk/<project>/<device>/up` |
| QoS | 0 |

Each message is one JSON object, up to 64 KB. The first one says what the device can do:

```json
{
  "type": "device_connected",
  "payload": {
    "protocol": 1,
    "firmware_version": "1.0.0",
    "device_type": "esp32",
    "capabilities": ["set_gpio_state", "get_temperature"],
    "limits": { "max_frame_bytes": 4608, "max_command_payload_bytes": 4096 }
  }
}
```

- `capabilities` are the [commands](/concepts/device-api/) that your firmware knows. The server refuses the others with [`command_not_supported`](/errors/command_not_supported/).
- `device_type` is one of the [supported boards](/hardware/): choose the closest one.

A command from the server has an `id`. Answer it with the same `id` in less than 5 seconds:

```json
{ "id": "6dac302e", "type": "get_temperature", "payload": {} }
```

```json
{ "id": "6dac302e", "type": "temperature_result", "payload": { "celsius": 21.5 } }
```

A command without a result gets `command_ack`, and one that failed gets `command_error` with an `error` text in `payload`. An event of the device has no `id`, for example `gpio_state_changed`. It goes to `onMessage` of the script.

This program is a device with a temperature. Run it with Node.js after `npm install mqtt`:

```js
import { readFileSync } from "node:fs";
import mqtt from "mqtt";

const id = "home/sensor-1";
const client = mqtt.connect("mqtts://devicesdk.local:8883", {
  clientId: id,
  username: id,
  password: process.env.DEVICE_TOKEN,
  ca: readFileSync("ca.pem"),
  keepalive: 40,
});
const send = (message) => client.publish(`devicesdk/${id}/up`, JSON.stringify(message));

client.on("connect", async () => {
  await client.subscribeAsync(`devicesdk/${id}/down`);
  send({
    type: "device_connected",
    payload: {
      protocol: 1,
      firmware_version: "1.0.0",
      device_type: "esp32",
      capabilities: ["get_temperature"],
      limits: { max_frame_bytes: 4608, max_command_payload_bytes: 4096 },
    },
  });
});

client.on("message", (topic, data) => {
  const command = JSON.parse(data.toString());
  if (command.type === "get_temperature") {
    send({ id: command.id, type: "temperature_result", payload: { celsius: 21.5 } });
  }
});
```

## Other transports

The server also loads transports that you write. Put a `.js` file in `DATA_DIR/plugins` (or in `PLUGINS_DIR`) and restart the server. Its default export has a `name` and a `start` function that opens a port; the types are `TransportPlugin` and `TransportHost` in `@devicesdk/core`.

A plugin runs inside the server with all its rights. Only use files that you trust.

## If a board does not connect

| What you see | What to do |
|---|---|
| `MQTT is off on this server` when you flash | [Turn it on](#turn-it-on) |
| `Cannot start the device transport mqtt` in the server log | Another program, such as Mosquitto, uses the port. Set `MQTT_PORT` |
| `MQTT connection refused`, `unauthorized` in the server log | The token was replaced, for example by another flash. Flash the board again |
| `MQTT connection refused`, `no_script` in the server log | [Deploy](/cli/deploy/) a script to the device |
| Nothing in the server log | The port is not reachable from the network of the board. Check the firewall |
