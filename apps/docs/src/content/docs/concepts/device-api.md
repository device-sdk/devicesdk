---
title: Device API reference
description: Every method on this.env.DEVICE - GPIO, PWM, I2C, SPI, UART, KV, watchdog, fail-safe
sidebar:
  order: 25
---


This is a single-page reference of every method on `this.env.DEVICE`. The same surface is documented in JSDoc on `node_modules/@devicesdk/core/dist/index.d.ts` - your editor will surface it on hover and in completions. Use this page when you want a flat overview rather than chasing types.

> Pin numbering: every supported board exposes a virtual **pin 99** mapped to the onboard LED. Use it instead of chip-specific GPIOs to keep your code portable.

## GPIO

```typescript
await this.env.DEVICE.setGpioState(pin: number, state: "high" | "low"): Promise<void>
```

Drive a GPIO output. Use `99` for the onboard LED. Pico W GPIOs are 0–22, 26–28; ESP32 ranges depend on chip - see the [Pico pinout](/hardware/pico-w/) and ESP32 hardware pages.

```typescript
await this.env.DEVICE.getPinState(pin: number, mode: "analog" | "digital"): Promise<DeviceResponse>
```

Read once. Resolves with a `pin_state_update` event whose `payload.value` is `"high" | "low"` for digital reads or a number 0..4095 for analog (Pico ADC).

```typescript
await this.env.DEVICE.configureGpioInputMonitoring(
  pin: number,
  enable: boolean,
  pull?: "up" | "down" | "none"
): Promise<void>
```

Subscribe to GPIO transitions. Each transition fires a `gpio_state_changed` event (handled in `onMessage`).

## PWM

```typescript
await this.env.DEVICE.setPwmState(pin: number, frequency: number, dutyCycle: number): Promise<void>
```

`dutyCycle` is **0..1**, not 0..100. Typical frequencies: 1000–25000 Hz for LEDs, 50 Hz for hobby servos.

## I2C

```typescript
await this.env.DEVICE.i2cConfigure(bus, sdaPin, sclPin, frequency?): Promise<void>
await this.env.DEVICE.i2cScan(bus: number): Promise<DeviceResponse>           // → i2c_scan_result
await this.env.DEVICE.i2cWrite(bus, address, data: string[]): Promise<void>
await this.env.DEVICE.i2cRead(bus, address, bytesToRead, registerToRead?): Promise<DeviceResponse>
                                                                                // → i2c_read_result
```

Addresses are hex strings (`"0x3C"`); data is an array of single-byte hex strings (`["0xAE", "0xD5"]`). See the [I2C guide](/guides/using-i2c/) for batch writes and patterns.

## SPI

```typescript
await this.env.DEVICE.spiConfigure(
  bus, clkPin, mosiPin, misoPin, csPin, frequency, mode: 0 | 1 | 2 | 3
): Promise<void>
await this.env.DEVICE.spiTransfer(bus, data: string[]): Promise<DeviceResponse> // full-duplex
await this.env.DEVICE.spiWrite(bus, data: string[]): Promise<void>
await this.env.DEVICE.spiRead(bus, bytesToRead): Promise<DeviceResponse>
```

See the [SPI guide](/guides/using-spi/).

## UART

```typescript
await this.env.DEVICE.uartConfigure(
  port, txPin, rxPin, baudRate,
  dataBits?: 5|6|7|8, stopBits?: 1|2, parity?: "none" | "even" | "odd"
): Promise<void>
await this.env.DEVICE.uartWrite(port, data: string[]): Promise<void>
await this.env.DEVICE.uartRead(port, bytesToRead, timeoutMs?): Promise<DeviceResponse>
```

See the [UART guide](/guides/using-uart/).

## Addressable LEDs (WS2812 / NeoPixel - Pico)

```typescript
await this.env.DEVICE.pioWs2812Configure(pin: number, numLeds: number): Promise<void>
await this.env.DEVICE.pioWs2812Update(pixels: [number, number, number][]): Promise<void>
```

One `[r, g, b]` triplet per LED. Each channel is 0–255. See the [Addressable LEDs guide](/guides/addressable-leds/).

## Watchdog

```typescript
await this.env.DEVICE.watchdogConfigure(timeoutMs: number, enable: boolean): Promise<void>
await this.env.DEVICE.watchdogFeed(): Promise<void>
```

Once enabled, the watchdog cannot be disabled until reboot. Call `watchdogFeed` within `timeoutMs` or the chip hard-resets.

## Servo

```typescript
await this.env.DEVICE.setServo(pin: number, angle: number, options?: { minUs?: number; maxUs?: number }): Promise<void>
```

Moves a hobby servo to an angle from 0 to 180, and holds it there. `await this.env.DEVICE.setPwmState(pin, 50, 0)` releases it.

- If the servo does not reach the ends, or pushes against them, change the pulse at 0 and at 180 degrees with `minUs` and `maxUs` (544 and 2400 microseconds by default). A servo for 90 degrees often needs 1000 and 2000.
- Give the servo its own 5 V supply, with GND connected to the board. From the 3V3 pin it can restart the board when it moves.
- On the Pico, do not use the other pin of the pair (0 and 1, 2 and 3, ...) for PWM at another frequency.

## Counters

```typescript
await this.env.DEVICE.configureCounter(pin: number, options?: {
  edge?: "rising" | "falling" | "both"; // default "falling"
  pull?: "up" | "down" | "none";        // default "up"
  debounceUs?: number;                  // default 0
  pinB?: number;                        // second pin of an encoder
}): Promise<void>
await this.env.DEVICE.readCounter(pin: number, options?: { reset?: boolean }): Promise<{ count: number; elapsedMs: number }>
```

Counts pulses on the board: flow meters, energy meters, rain gauges, fans. No pulse is lost while your script does something else or the server is away.

```typescript
export class WaterMeter extends DeviceEntrypoint {
  crons = { report: '* * * * *' };

  async onDeviceConnect() {
    await this.env.DEVICE.configureCounter(4);
  }

  async onCron() {
    const { count, elapsedMs } = await this.env.DEVICE.readCounter(4, { reset: true });
    // This sensor gives 450 pulses per litre.
    await this.env.DEVICE.emitState('flow', (count / 450) * (60_000 / elapsedMs));
    const total = ((await this.env.DEVICE.kv.get<number>('pulses')) ?? 0) + count;
    await this.env.DEVICE.kv.put('pulses', total);
    await this.env.DEVICE.emitState('litres', total / 450);
  }
}
```

- `elapsedMs` is the time since the count was zero, measured by the board. Use it to calculate a flow or a speed.
- After a reconnect the count goes on. After a restart of the board it starts at zero, so keep totals in KV as above.
- A mechanical contact, such as a reed switch, bounces: set `debounceUs` to about 5000. An edge then counts only when the pin was quiet for that long before it.
- With `pinB`, the counter follows a quadrature encoder: the count goes up in one direction and down in the other, with four steps per cycle. Most knobs have one cycle per click.
- Up to 8 counters. The limit is around 50,000 pulses per second for all of them together; it is for sensors, not for measuring fast signals.
- The input must not be above 3.3 V. Many flow and energy meters have an open output, for which the default `pull: "up"` is right.

## Fail-safe outputs

```typescript
await this.env.DEVICE.configureFailsafe(timeoutMs: number, outputs: Record<number, "high" | "low">): Promise<void>
```

An output keeps its last state when the board loses the server: a relay that was on stays on. With a fail-safe, the board sets the outputs that you choose by itself, after `timeoutMs` (1 second to one day) without a connection.

```typescript
async onDeviceConnect() {
  // Heater and pump off after 30 seconds without the server.
  await this.env.DEVICE.configureFailsafe(30_000, { 4: "low", 5: "low" });
}
```

- Call it from `onDeviceConnect`. The board forgets it when it restarts. Until the script runs again, only a resistor on the pin can hold an output in a safe state.
- It covers a server that stops, a Wi-Fi that fails and a cut cable. It does not cover a script that blocks or crashes while the board stays connected.
- The board can take up to 30 seconds to notice that a network failed without closing the connection. The time counts from there.
- When the server is back, the outputs stay as they are until your script sets them. The device log has a line saying that the fail-safe was used.
- Up to 16 pins, including PWM pins, which stop their signal. A new call replaces the previous one, and `{}` turns it off.

## Onboard temperature

```typescript
await this.env.DEVICE.getTemperature(): Promise<DeviceResponse>   // → temperature_result
```

Reads the chip's built-in sensor. Less accurate than an external sensor (BME280, DS18B20). The [Discord temperature recipe](/recipes/post-discord-webhook/) uses it.

## 1-Wire (DS18B20)

```typescript
await this.env.DEVICE.onewireSearch(pin: number): Promise<DeviceResponse>
  // → onewire_search_result: { pin, roms: string[] }
await this.env.DEVICE.onewireReadTemperature(pin: number, rom?: string): Promise<DeviceResponse>
  // → onewire_temp_result: { pin, rom, celsius }
```

`onewireSearch` walks the bus and returns one 16-character uppercase hex ROM code per DS18B20 found, so several probes can share a single GPIO. Pass one of those codes as `rom` to address a specific probe; omit it and the firmware uses Skip ROM, which is only correct when exactly one device is on the bus. `pin` must be an integer in 0..28 on every platform.

The data line needs a **4.7 kOhm pull-up to 3V3**. Each read blocks the device's worker for the 750 ms conversion, so poll on a cron rather than in a tight loop. On the ESP32 the bus is driven by the `espressif/onewire_bus` component - through the RMT peripheral on the ESP32 and ESP32-C3, and through the UART1 peripheral on the ESP32-C61 (which has no RMT; leave that UART port free there).

## DHT11 / DHT22

```typescript
await this.env.DEVICE.dhtRead(pin: number, model: "dht11" | "dht22"): Promise<DeviceResponse>
  // → dht_read_result: { pin, celsius, humidity_pct }
```

One command returns both temperature and humidity. DHT11 reports whole degrees and whole percent; DHT22 reports tenths and handles negative temperatures. The firmware enforces a **2 second minimum between reads on the same pin** and fails the command if you ask sooner - the sensors return corrupt frames when polled faster.

The DHT frame is bit-banged on both platforms: on the Pico the ~5 ms frame runs on core 1 with interrupts disabled (core 0 keeps the network alive), and on the ESP32 only each individual bit pulse (~120 us) disables interrupts, with the worker task pinned off the WiFi core. A failed checksum surfaces as a `command_error` rather than a bogus reading. See the [DS18B20 recipe](/recipes/ds18b20-probe/).

## KV state

```typescript
this.env.DEVICE.kv.get<T>(key: string): Promise<T | undefined>
this.env.DEVICE.kv.put<T>(key: string, value: T): Promise<void>
this.env.DEVICE.kv.delete(key: string): Promise<boolean>
```

Per-device key/value storage. Persists across reconnects, deploys, and reboots. Values are JSON-serialised. Keys are limited to 128 characters and serialized values to 64 KB; writes that exceed either limit throw and are not stored. See the [KV recipe](/recipes/persist-counter-kv/) and how to [read and change it from outside](/concepts/kv-inspector/).

## Logs and state events

```typescript
this.env.DEVICE.persistLog(level: string, message: string): Promise<void>
this.env.DEVICE.emitState(entityId: string, value: unknown): Promise<void>
```

`persistLog` writes a structured log entry visible in `devicesdk logs --tail` and the dashboard - but `console.log/info/warn/error` are captured automatically, so prefer those. `emitState` publishes telemetry to dashboard watchers and (if declared in `devicesdk.ts`) Home Assistant. See [Emit state](/concepts/emit-state/).

Values published with `emitState` are stored by the server:

- `GET /v1/projects/:projectId/devices/:deviceId/state` returns the last-known value per entity (`states[]` with `entity_id`, `value`, `source`, `updated_at`).
- `GET /v1/projects/:projectId/devices/:deviceId/state/:entity` returns that entity's history, ascending by `created_at`. Query parameters:
  - `since` / `until` - epoch ms bounds.
  - `limit` - 1..2000 (default 500). **Without `since`** the response holds the most recent `limit` rows; **with `since`** it reads forward from that point.
  - `cursor` - the opaque `next_cursor` from the previous page (a malformed cursor is `400 invalid_cursor`).
  - `downsample` - target number of points; keeps the last real sample per time bucket, never averages.
- Watchers receive the last-known values as `state` frames with `replay: true` on connect.

## Deep sleep

```typescript
await this.env.DEVICE.deepSleep(seconds: number): Promise<void>
```

Turns an ESP32 off for up to a week, to run on a battery. It then starts again, connects and runs `onDeviceConnect`. While it sleeps the device is not offline: it sends no alert and shows when it wakes up. See [Running on a battery](/guides/battery/).

## Reboot

```typescript
await this.env.DEVICE.reboot(): Promise<void>
```

Soft-reboot the device. Don't chain commands after this - there is no offline command queue, so commands sent while the device is not connected throw (void methods) or reject (response-awaiting methods). Handle the rejection or retry from a cron or `onDeviceConnect`.

## Lower-level escape hatches

When a typed wrapper doesn't yet exist, you can emit raw commands:

```typescript
await this.env.DEVICE.sendCommand(command: Omit<DeviceCommand, "id">): Promise<void>
await this.env.DEVICE.sendCommandAndWait<T>(command: Omit<T, "id">): Promise<DeviceResponse>
```

Prefer the typed methods above whenever possible.

## Firmware version reporting

When a device connects, its firmware reports a semver `firmware_version` (e.g. `0.4.0`) and a `device_type` (e.g. `esp32c3`, `pico-w`) as part of the connection handshake. The server stores and exposes both: `devicesdk status` shows a FIRMWARE column, the dashboard device page shows a Firmware row, and the REST API returns `firmware_version` and `device_type` on the device object.

## Command capabilities

The handshake is also the capability contract. The first frame after the WebSocket opens is:

```json
{
  "type": "device_connected",
  "payload": {
    "protocol": 1,
    "firmware_version": "0.4.0",
    "device_type": "esp32c61",
    "capabilities": ["reboot", "set_gpio_state", "get_pin_state", "i2c_scan"],
    "limits": { "max_frame_bytes": 4608, "max_command_payload_bytes": 4096 }
  }
}
```

- `protocol` is the wire protocol version the firmware speaks. A server that speaks a different version closes the connection instead of guessing.
- `capabilities` lists exactly the command types that firmware implements. Each firmware derives the list from its own dispatch table, so it cannot drift from what the device actually runs. There is no platform-wide command list assumption: `pio_ws2812_*` exists only on Pico, `set_pin_config` is not implemented by any current firmware, and targets can gain or lose commands between releases.
- `limits` is informational for now: the server stores and reports it but does not size or split frames from it yet.
- `limits` and `telemetry` are bounded when serialized as UTF-8 JSON: `MAX_HANDSHAKE_LIMITS_BYTES` (1024 bytes) and `MAX_HANDSHAKE_TELEMETRY_BYTES` (2048 bytes). Known fields are always kept; unknown keys from newer firmware are kept only while they fit the byte budget and a bounded key count/depth, and excess unknown keys are dropped without rejecting the handshake. `limits` is what gets persisted and reported; `telemetry` is live-only and returned to clients while connected.

The server persists the matrix (protocol, capabilities, limits) on the device, so `GET /v1/projects/<project>/devices/<device>/status` reports `protocol`, `capabilities` and `limits` even while the device is offline, and watchers receive them in the `status` event.

Sending a command the firmware did not announce fails immediately, before any frame reaches the device, with an actionable error instead of the 5 second command timeout:

```json
{
  "success": false,
  "code": "command_not_supported",
  "error": "Command 'pio_ws2812_configure' is not supported by esp32c61 firmware 0.4.0.",
  "hint": "Reflash the device with a firmware release that implements 'pio_ws2812_configure' (devicesdk flash <device>) or use a target that supports it. The firmware announced: reboot, set_gpio_state, ...",
  "docs": "https://docs.devicesdk.com/concepts/device-api/#command-capabilities"
}
```

The same gate applies to `this.env.DEVICE.*` calls from a script: the error carries `code: "command_not_supported"` plus a `hint`. A socket that opens but never sends `device_connected` (or a reconnect that skips it) is not authorized by the previous handshake: commands fail with HTTP 503 `handshake_incomplete` until the device announces itself again.

> Firmware that predates the capabilities handshake (no `protocol`/`capabilities` in the handshake) is **rejected** on connect with close code `4400` and a `firmware too old: reflash` line in the device log. There is no legacy compatibility mode: reflash the device once, and it keeps working.

## WebSocket frame limit

Both the server and `devicesdk dev` accept inbound WebSocket frames up to the shared `WS_MAX_PAYLOAD_BYTES` cap (64 KiB). Normal device frames stay below 2 KiB (256-byte hex read results and a 1.5 KiB handshake buffer); the worst known case, the Pico echoing an untruncated command id in a `command_error`, is still far below 64 KiB. The simulator can answer a 4096-byte read with ~29 KiB of hex data; 64 KiB leaves clear headroom for all of these while replacing Bun's 16 MiB and `ws`'s 100 MiB defaults. Outbound command frames are unchanged: they stay bounded by the 4096-byte command payload and the device's 4608-byte `max_frame_bytes`.

- **Server (Bun):** a larger frame is never delivered to a message handler. Bun 1.3.14 closes the socket at transport level; the server `close` callback reports code `1006` with reason `Received too big message`, and the peer observes `1006` without a WebSocket close frame (not RFC 6455 `1009`).
- **`devicesdk dev` (`ws`):** a larger frame makes `ws` reject the frame and close the client with `1009` (empty reason); the dev server and worker stay up for the next connection.

## Related

- [Device entrypoints](/concepts/entrypoints/) - how methods on `DeviceEntrypoint` connect to this surface.
- [Cookbook](/recipes/) - task-shaped recipes that use these methods.
- [Error reference](/errors/) - what runtime errors look like.
