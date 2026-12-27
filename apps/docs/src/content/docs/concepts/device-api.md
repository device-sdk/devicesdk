---
title: Device API reference
description: Every method of this.env.DEVICE with its arguments, limits and boards - GPIO, PWM, servo, counters, I2C, SPI, UART, LEDs, sensors, KV, logs, state, watchdog, fail-safe, deep sleep.
sidebar:
  order: 2
---

`this.env.DEVICE` is how a [device script](/concepts/entrypoints/) controls its board. This page lists every method. Your editor shows the same descriptions, from `@devicesdk/core`.

The examples are lines from inside a method of your class, such as `onDeviceConnect`.

## Rules for every command

- **The board must be online.** Commands are not queued. When the board is offline, they fail with `Device not connected` or `No active session`.
- **Some methods wait for the board, some do not.** Methods that read something return the answer. `configureCounter`, `configureFailsafe` and `deepSleep` also wait, until the board has accepted the command. The other methods that return `Promise<void>` finish when the command is sent.
- **An error of the board** makes a method that waits throw `Device error: ...`. For a method that does not wait, it arrives in `onMessage` as a `command_error`, with `payload.command_type` and `payload.error`.
- **The limit is 5 seconds.** A method that waits throws if the board has not answered by then.
- **A wrong argument** throws before anything is sent, with code `invalid_argument` and a message that names the argument.
- **A command that the firmware does not have** throws with code [`command_not_supported`](#command-capabilities).
- The board forgets pins, buses, counters and the fail-safe when it restarts. Configure them in `onDeviceConnect`.

Answers have the type `DeviceResponse`. Check `type` before you read `payload`, so that TypeScript knows its fields:

```typescript
const reading = await this.env.DEVICE.getTemperature();
if (reading.type === "temperature_result") {
  console.log(reading.payload.celsius);
}
```

## Pin numbers

A pin is its GPIO number, not its position on the board. The [hardware pages](/hardware/) list the pins of each board.

Pin `99` is the **onboard LED** of every board. It works only with `setGpioState`: no PWM, and reading it does not give its state. On an ESP32 it needs firmware 1.1.0; with 1.0.0, use the GPIO number of the LED: `2` on most ESP32 boards, `8` on the ESP32-C3 and ESP32-C61 DevKits.

ESP32 boards also refuse the pins of the flash memory and of the serial console (UART0), with `GPIO pin is reserved (flash/console)`.

## GPIO

### setGpioState

```typescript
setGpioState(pin: number, state: "high" | "low"): Promise<void>
```

Makes the pin an output and sets it.

```typescript
await this.env.DEVICE.setGpioState(5, "high");
```

### getPinState

```typescript
getPinState(pin: number, mode: "digital" | "analog"): Promise<DeviceResponse>
```

Reads a pin once. The answer is `pin_state_update`, with `payload.value`:

- `"digital"`: `"high"` or `"low"`.
- `"analog"`: a number from 0 to 4095, on a pin with an analog input: 26 to 28 on the Pico, 32 to 39 on the ESP32, 0 to 4 on the ESP32-C3, 1, 3, 4 and 5 on the ESP32-C61, 1 to 10 on the ESP32-S3. Other pins give `0`, without an error.

```typescript
const reading = await this.env.DEVICE.getPinState(26, "analog");
if (reading.type === "pin_state_update" && reading.payload.mode === "analog") {
  console.log(`${((reading.payload.value / 4095) * 3.3).toFixed(2)} V`);
}
```

### configureGpioInputMonitoring

```typescript
configureGpioInputMonitoring(pin: number, enable: boolean, pull?: "up" | "down" | "none", debounceMs?: number): Promise<void>
```

Watches an input. Each change arrives in `onMessage` as `gpio_state_changed`, with `payload.pin` and `payload.state`. There is no event for the state at the start: read it with `getPinState`.

`pull` is the resistor inside the chip, `"up"` by default: right for a button between the pin and GND. Use `"down"` for a button to 3.3 V.

```typescript
await this.env.DEVICE.configureGpioInputMonitoring(4, true, "up");
```

A change counts when the level is stable for `debounceMs`, from 0 to 1,000 and 10 by default, so the contacts of a button do not report one press twice. The board looks at the pin every 5 ms. To count faster pulses, use a [counter](#counters). To stop, call it with `enable: false`.

### configureButton

```typescript
configureButton(pin: number, options?: {
  pull?: "up" | "down" | "none",
  pressed?: "high" | "low",
  debounceMs?: number,
  doubleClickMs?: number,
  longPressMs?: number,
}): Promise<void>
```

Watches a push button. `onMessage` gets a `button_event`, with `payload.pin` and `payload.event`: `"click"`, `"double_click"` or `"long_press"`. Needs firmware 1.1.0.

```typescript
await this.env.DEVICE.configureButton(4);

// in onMessage:
if (message.type === "button_event" && message.payload.event === "click") {
  // ...
}
```

- `pull` works as above. `pressed` is the level of a pressed button: `"high"` with `pull: "down"`, otherwise `"low"`.
- `doubleClickMs` is the longest time between two clicks, 300 by default. A single click arrives only after this time. With `0` it arrives at once, and there are no double clicks.
- `longPressMs` is 600 by default. The event arrives while the button is still pressed.

A pin is either a button or a monitored input: the last call wins. To stop, call `configureGpioInputMonitoring(pin, false)`.

## PWM

```typescript
setPwmState(pin: number, frequency: number, dutyCycle: number): Promise<void>
```

`frequency` is in Hz, from 1 to 50,000,000. `dutyCycle` is from **0 to 1**, not a percentage: `0.5` is half. Typical frequencies are 1,000 to 25,000 for LEDs and motors.

```typescript
await this.env.DEVICE.setPwmState(5, 1000, 0.5);
```

- ESP32: up to four different frequencies at the same time.
- Pico: the two pins of a pair (0 and 1, 2 and 3, ...) share one frequency.

## Servo

```typescript
setServo(pin: number, angle: number, options?: { minUs?: number; maxUs?: number }): Promise<void>
```

Moves a hobby servo to an angle from 0 to 180, and holds it there. `setPwmState(pin, 50, 0)` releases it.

```typescript
await this.env.DEVICE.setServo(5, 90);
```

- If the servo does not reach the ends, or pushes against them, change the pulse at 0 and at 180 degrees with `minUs` and `maxUs`: 544 and 2400 microseconds by default, from 100 to 5000. A servo for 90 degrees often needs 1000 and 2000.
- Give the servo its own 5 V supply, with GND connected to the board. From the 3V3 pin it can restart the board when it moves.
- On the Pico, do not use the other pin of the pair for PWM at another frequency.

## Counters

```typescript
configureCounter(pin: number, options?: {
  edge?: "rising" | "falling" | "both"; // default "falling"
  pull?: "up" | "down" | "none";        // default "up"
  debounceUs?: number;                  // default 0, up to 100000
  pinB?: number;                        // second pin of an encoder
}): Promise<void>
readCounter(pin: number, options?: { reset?: boolean }): Promise<{ count: number; elapsedMs: number }>
```

Counts pulses on the board: flow meters, energy meters, rain gauges, fans. No pulse is lost while your script does something else or the server is away.

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

export class WaterMeter extends DeviceEntrypoint {
  crons = { report: "* * * * *" };

  async onDeviceConnect() {
    await this.env.DEVICE.configureCounter(4);
  }

  async onCron() {
    const { count, elapsedMs } = await this.env.DEVICE.readCounter(4, { reset: true });
    // This sensor gives 450 pulses per litre.
    await this.env.DEVICE.emitState("flow", (count / 450) * (60_000 / elapsedMs));
    const total = ((await this.env.DEVICE.kv.get<number>("pulses")) ?? 0) + count;
    await this.env.DEVICE.kv.put("pulses", total);
    await this.env.DEVICE.emitState("litres", total / 450);
  }
}
```

- `elapsedMs` is the time since the count was zero, measured by the board. Use it to calculate a flow or a speed.
- After a reconnect the count goes on. After a restart of the board it starts at zero, so keep totals in KV as above.
- A mechanical contact, such as a reed switch, bounces: set `debounceUs` to about 5000. An edge then counts only when the pin was quiet for that long before it.
- With `pinB`, the counter follows a quadrature encoder: the count goes up in one direction and down in the other, with four steps per cycle. Most knobs have one cycle per click.
- Up to 8 counters. The limit is around 50,000 pulses per second for all of them together; it is for sensors, not for measuring fast signals.
- The input must not be above 3.3 V. Many flow and energy meters have an open output, for which the default `pull: "up"` is right.

## I2C

### Configure the I2C bus

There is no typed method for this: use [`sendCommand`](#raw-commands). `frequency` is in Hz and optional.

```typescript
await this.env.DEVICE.sendCommand({
  type: "i2c_configure",
  payload: { bus: 0, sda_pin: 4, scl_pin: 5, frequency: 400_000 },
});
```

`bus` is `0` or `1`. On an ESP32 you must configure the bus before you use it. On a Pico, bus 0 is on pins 4 and 5 and bus 1 on pins 6 and 7, at 100 kHz, until you change it; only [some pairs of pins](/hardware/pico-w/) work.

### i2cScan, i2cWrite and i2cRead

```typescript
i2cScan(bus: number): Promise<DeviceResponse>
i2cWrite(bus: number, address: string, data: string[]): Promise<void>
i2cRead(bus: number, address: string, bytesToRead: number, registerToRead?: string): Promise<DeviceResponse>
```

Addresses and bytes are hex strings: `"0x3C"`, and `["0xAE", "0xD5"]` with one byte per element.

| Method | Answer |
|---|---|
| `i2cScan` | `i2c_scan_result` with `addresses_found: string[]` |
| `i2cRead` | `i2c_read_result` with `data: string[]` |

`registerToRead` is a byte that the board writes before it reads. The most for one read or write is 256 bytes.

For common sensors, use a [ready-made driver](/guides/using-i2c/#sensor-drivers) (BME280, SHT3x, BH1750, ADS1115, INA219). The [I2C guide](/guides/using-i2c/) also covers displays and several writes in one command.

## SPI

```typescript
spiConfigure(bus: number, clkPin: number, mosiPin: number, misoPin: number, csPin: number, frequency: number, mode: 0 | 1 | 2 | 3): Promise<void>
spiTransfer(bus: number, data: string[]): Promise<DeviceResponse>
spiWrite(bus: number, data: string[]): Promise<void>
spiRead(bus: number, bytesToRead: number): Promise<DeviceResponse>
```

`frequency` is from 1 to 62,500,000 Hz. `spiTransfer` writes and reads at the same time and answers `spi_transfer_result`; `spiRead` answers `spi_read_result`. Both have `payload.data: string[]`. Read at most 256 bytes at a time.

The ESP32-C3 and ESP32-C61 have only bus `0`. On the ESP32-C61, SPI takes that bus from the onboard LED or LED strip, which stops until the board restarts. See the [SPI guide](/guides/using-spi/).

## UART

```typescript
uartConfigure(port: number, txPin: number, rxPin: number, baudRate: number, dataBits?: 5 | 6 | 7 | 8, stopBits?: 1 | 2, parity?: "none" | "even" | "odd"): Promise<void>
uartWrite(port: number, data: string[]): Promise<void>
uartRead(port: number, bytesToRead: number, timeoutMs?: number): Promise<DeviceResponse>
uartListen(port: number, options?: { end?: string | string[]; idleMs?: number }): Promise<void>
uartStopListening(port: number): Promise<void>
```

The defaults are 8 data bits, 1 stop bit and no parity. `baudRate` is from 50 to 5,000,000. `uartRead` answers `uart_read_result` with `data` and `bytes_read`, which can be fewer than you asked for. Read at most 256 bytes at a time, and keep `timeoutMs` below 5000: the script stops waiting after 5 seconds.

With `uartListen`, everything that arrives goes to `onMessage` as `uart_data`, by default one message for each line of text. See [Listen to a port](/guides/using-uart/#listen-to-a-port).

On an ESP32, port `0` is the console of the firmware and cannot be used. See the [UART guide](/guides/using-uart/).

## Addressable LEDs (WS2812 / NeoPixel)

```typescript
pioWs2812Configure(pin: number, numLeds: number): Promise<void>
pioWs2812Update(pixels: [number, number, number][]): Promise<void>
```

`pixels` has one `[r, g, b]` per LED, each from 0 to 255. Configure the strip once, then update it with as many pixels as you configured.

```typescript
await this.env.DEVICE.pioWs2812Configure(2, 3);
await this.env.DEVICE.pioWs2812Update([[255, 0, 0], [0, 255, 0], [0, 0, 255]]);
```

Works on the Pico W, Pico 2 W, ESP32-C3, ESP32-C61 and ESP32-S3, not on the classic ESP32. The most is 256 LEDs on a Pico and 291 on an ESP32. See the [Addressable LEDs guide](/guides/addressable-leds/).

## Onboard temperature

```typescript
getTemperature(): Promise<DeviceResponse>
```

Reads the sensor inside the chip. The answer is `temperature_result` with `payload.celsius`. The chip warms itself, so it reads a few degrees above the room. The classic ESP32 has no such sensor: the call fails there.

## 1-Wire (DS18B20)

```typescript
onewireSearch(pin: number): Promise<DeviceResponse>
onewireReadTemperature(pin: number, rom?: string): Promise<DeviceResponse>
```

| Method | Answer |
|---|---|
| `onewireSearch` | `onewire_search_result` with `roms: string[]`, one code of 16 hex characters per sensor, up to 8 |
| `onewireReadTemperature` | `onewire_temp_result` with `rom` and `celsius` |

With one sensor on the pin, leave `rom` out. With several, pass the code of the one to read.

- `pin` is from 0 to 28.
- The data line needs a **4.7 kOhm resistor to 3V3**.
- A read takes about 750 ms, and other commands to this board wait meanwhile. Read on a [cron](/concepts/cron-scheduling/), not in a fast loop.
- On the ESP32-C61, 1-Wire uses UART port 1: do not use that port for something else.

See the [DS18B20 recipe](/recipes/ds18b20-probe/).

## DHT11 / DHT22

```typescript
dhtRead(pin: number, model: "dht11" | "dht22"): Promise<DeviceResponse>
```

Reads the temperature and the humidity of a DHT11 or DHT22 (AM2302) sensor. The answer is `dht_read_result` with `payload.celsius` and `payload.humidity_pct`.

```typescript
const reading = await this.env.DEVICE.dhtRead(4, "dht22");
if (reading.type === "dht_read_result") {
  console.log(`${reading.payload.celsius} C, ${reading.payload.humidity_pct} %`);
}
```

- `pin` is from 0 to 28, with a 10 kOhm resistor to 3V3. Many sensor modules have it already.
- A DHT11 gives whole degrees from 0 up. A DHT22 gives tenths and also negative temperatures.
- Wait at least **2 seconds** between two reads of the same pin: the board refuses faster reads.
- A read that arrives damaged fails with an error, not with a wrong value. Try again after 2 seconds.

## KV state

```typescript
kv.get<T>(key: string): Promise<T | undefined>
kv.put<T>(key: string, value: T): Promise<void>
kv.delete(key: string): Promise<boolean>
```

Saves values of this device on the server. They survive reconnects, deploys and restarts, and work while the board is offline. A value is anything that JSON can hold. A key has up to 128 characters and a value up to 64 KB of JSON; `put` throws above that. `delete` returns `false` when the key did not exist.

```typescript
const starts = ((await this.env.DEVICE.kv.get<number>("starts")) ?? 0) + 1;
await this.env.DEVICE.kv.put("starts", starts);
```

You can also [read and change the values from outside](/concepts/kv-inspector/) the script.

## Logs and state events

```typescript
emitState(entityId: string, value: unknown): Promise<void>
persistLog(level: string, message: string): Promise<void>
```

`emitState` publishes a value, such as a temperature, to the **State** page of the device, to Home Assistant and to the API, with its history. See [Emit state](/concepts/emit-state/).

`persistLog` writes a line to the log of the device. You rarely need it: `console.log`, `info`, `warn`, `error` and `debug` do the same. The server keeps the last 1,000 lines of each device, for 24 hours.

## Fail-safe outputs

```typescript
configureFailsafe(timeoutMs: number, outputs: Record<number, "high" | "low">): Promise<void>
```

An output keeps its last state when the board loses the server: a relay that was on stays on. With a fail-safe, the board sets the outputs that you choose by itself, after `timeoutMs` (1 second to one day) without a connection.

```typescript
// Heater and pump off after 30 seconds without the server.
await this.env.DEVICE.configureFailsafe(30_000, { 4: "low", 5: "low" });
```

- Call it from `onDeviceConnect`. The board forgets it when it restarts. Until the script runs again, only a resistor on the pin can hold an output in a safe state.
- It covers a server that stops, a Wi-Fi that fails and a cut cable. It does not cover a script that blocks or crashes while the board stays connected.
- The board can take up to 30 seconds to notice that a network failed without closing the connection. The time counts from there.
- When the server is back, the outputs stay as they are until your script sets them. The device log has a line saying that the fail-safe was used.
- Up to 16 pins, including PWM pins, which stop their signal. A new call replaces the previous one, and `{}` turns it off.

## Local rules

```typescript
setLocalRules(rules: LocalRule[]): Promise<void>
```

Rules that the board follows by itself, also without the server and after a power cut:

```typescript
await this.env.DEVICE.setLocalRules([
  { when: { pin: 4, event: "click" }, set: { pin: 5, state: "toggle" } },
]);
```

Up to 16, saved on the board. See [Rules without the server](/guides/local-rules/) for everything that a rule can do.

## Offline readings

```typescript
setOfflineReadings(everySeconds: number, readings: Record<string, OfflineReading>): Promise<void>
```

Sensors that the board reads by itself while it has no server. It sends the values when the server is back, and they go to the state history:

```typescript
await this.env.DEVICE.setOfflineReadings(300, {
  temperature: { read: "ds18b20", pin: 4 },
});
```

Up to 8, saved on the board. See [Readings without the server](/guides/offline-readings/) for the sensors and the limits.

## Watchdog

```typescript
watchdogConfigure(timeoutMs: number, enable: boolean): Promise<void>
watchdogFeed(): Promise<void>
```

Restarts the board if your script does not call `watchdogFeed` in time. To turn outputs off when something fails, use the [fail-safe](#fail-safe-outputs) instead: a restart alone does not make them safe.

- **ESP32**: `timeoutMs` is from 1,000 to 30,000. A script that cannot reach the board also cannot feed it, so the board restarts when the connection is away for longer than that. `enable: false` turns it off.
- **Pico**: the firmware has its own watchdog, which it always feeds. Your value only changes its time, moved into 5,000 to 8,000 ms, and it cannot be turned off again. It restarts a firmware that hangs, not a board whose script stopped.

## Deep sleep

```typescript
deepSleep(seconds: number): Promise<void>
```

Turns an ESP32 off for 1 second to one week, to run on a battery. It then starts again, connects and runs `onDeviceConnect`. While it sleeps the device is not offline: it sends no alert and shows when it wakes up. The Pico does not have it. See [Running on a battery](/guides/battery/).

## Reboot

```typescript
reboot(): Promise<void>
```

Restarts the board. It connects again by itself and `onDeviceConnect` runs. Do not send commands after it: they fail until the board is back.

## Raw commands

```typescript
sendCommand(command: { type: string; payload: object }): Promise<void>
sendCommandAndWait(command: { type: string; payload: object }): Promise<DeviceResponse>
```

Send a command by its name. You need them only for the three commands without a method:

| Command | Use |
|---|---|
| `i2c_configure` | [Choose the pins of an I2C bus](#configure-the-i2c-bus) |
| `i2c_batch_write` | [Several I2C writes in one command](/guides/using-i2c/#batch-writes) |
| `display_update` | OLED displays. Use the [`SSD1306` class](/recipes/oled-live-data/) instead |

The same names and payloads work outside a script, in `POST /v1/projects/:projectId/devices/:deviceId/command`, [`devicesdk inspect`](/cli/inspect/) and the [MCP](/mcp/) tool `devicesdk_send_command`.

## Command capabilities

Each firmware tells the server which commands it has when it connects. A command that is not in that list fails at once, in a script with code `command_not_supported`, and in the API with:

```json
{
  "success": false,
  "code": "command_not_supported",
  "error": "Command 'pio_ws2812_configure' is not supported by esp32 firmware 1.0.0.",
  "hint": "Reflash the device with a firmware release that implements 'pio_ws2812_configure' (devicesdk flash <device>) or use a target that supports it. The firmware announced: reboot, set_gpio_state, ...",
  "docs": "https://docs.devicesdk.com/concepts/device-api/#command-capabilities"
}
```

Either the firmware is old, and you [update it](/guides/updating-firmware/), or the board cannot do it. See the capabilities of a device, also while it is offline, in `GET /v1/projects/:projectId/devices/:deviceId/status`: `capabilities`, `firmware_version`, `device_type` and `limits`. No firmware has `set_pin_config`, although the types include it.

> **Firmware too old**: a firmware that does not send this list is refused, with close code `4400` and a `firmware too old: reflash` line in the device log. [Flash the board](/cli/flash/) again with a cable.

## The first message of the board

This is for people who write their own firmware. The first message after the WebSocket opens must be:

```json
{
  "type": "device_connected",
  "payload": {
    "protocol": 1,
    "firmware_version": "1.0.0+0000000001",
    "device_type": "esp32c61",
    "capabilities": ["reboot", "set_gpio_state", "get_pin_state", "i2c_scan"],
    "limits": { "max_frame_bytes": 4608, "max_command_payload_bytes": 4096 }
  }
}
```

- `protocol` must be the version of the server, now `1`. The server closes the connection on any other.
- `capabilities` are the commands that the firmware has.
- `limits` can have up to 1,024 bytes as JSON, and the optional `telemetry` up to 2,048. Fields above that are dropped.
- Until this message arrives, commands fail with HTTP 503 [`handshake_incomplete`](/errors/handshake_incomplete/).
- A message from the board can have up to 64 KiB. The server closes the connection on a larger one.

## Related

- [Device entrypoints](/concepts/entrypoints/) - the class that uses these methods
- [Recipes](/recipes/) - short complete scripts
- [Error reference](/errors/) - what each error code means
