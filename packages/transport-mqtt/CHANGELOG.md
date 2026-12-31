# @devicesdk/transport-mqtt

## 0.1.0

### Minor Changes

- 96e9b6c: Boards can connect with MQTT over TLS in place of a WebSocket. Turn on the broker of the server with `MQTT_ENABLED=true`, set `transport: "mqtt"` for a device in `devicesdk.ts` (or choose MQTT in the dashboard) and flash it over USB. Hardware with your own firmware can connect the same way. The device status says how a board is connected, in `transport`. `TransportPlugin` in `@devicesdk/core` describes other transports, which the server loads from `DATA_DIR/plugins`.

  The ESP32 answers over the WebSocket in about 30 ms in every case: some answers waited 50 ms more for the network.

### Patch Changes

- Updated dependencies [4334ecc]
- Updated dependencies [ef4baa8]
- Updated dependencies [5ea42fe]
- Updated dependencies [b5b54bc]
- Updated dependencies [b83c1d3]
- Updated dependencies [f93166b]
- Updated dependencies [bca661e]
- Updated dependencies [e72a2f1]
- Updated dependencies [15dde7f]
- Updated dependencies [c9d6a53]
- Updated dependencies [bbf8ae3]
- Updated dependencies [7f7995d]
- Updated dependencies [7bd8ce6]
- Updated dependencies [c88ee83]
- Updated dependencies [628aa30]
- Updated dependencies [96e9b6c]
- Updated dependencies [130dc31]
- Updated dependencies [2fb4d19]
- Updated dependencies [17abce6]
- Updated dependencies [6dc0f2f]
- Updated dependencies [4e8023a]
- Updated dependencies [c23b896]
  - @devicesdk/core@2.1.0
