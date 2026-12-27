---
"@devicesdk/server": minor
"@devicesdk/core": minor
"@devicesdk/cli": minor
"@devicesdk/dashboard": minor
"@devicesdk/firmware-esp32": minor
"@devicesdk/firmware-pico": minor
"@devicesdk/transport-mqtt": minor
"@devicesdk/docs": patch
---

Boards can connect with MQTT over TLS in place of a WebSocket. Turn on the broker of the server with `MQTT_ENABLED=true`, set `transport: "mqtt"` for a device in `devicesdk.ts` (or choose MQTT in the dashboard) and flash it over USB. Hardware with your own firmware can connect the same way. The device status says how a board is connected, in `transport`. `TransportPlugin` in `@devicesdk/core` describes other transports, which the server loads from `DATA_DIR/plugins`.

The ESP32 answers over the WebSocket in about 30 ms in every case: some answers waited 50 ms more for the network.
