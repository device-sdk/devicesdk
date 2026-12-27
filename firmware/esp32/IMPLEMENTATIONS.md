# DeviceSDK ESP32 firmware - architecture

Contributor reference for the ESP-IDF firmware in `firmware/esp32/`. It explains how the
board connects to a self-hosted DeviceSDK server and how incoming commands reach the
hardware. For build/flash instructions and the status-LED codes, see [`README.md`](README.md).

> Config (Wi-Fi, API token, server host, project/device IDs) lives in
> [`main/config.h`](main/config.h) as **placeholders**. The server patches the real values
> into a prebuilt binary at `devicesdk flash` time - end users never build or edit source.

## Module map

| File | Responsibility |
|------|----------------|
| `main/devicesdk_main.c` | App entry: boot order, queues, tasks, diagnostic heartbeat. |
| `main/device_config.c/.h` | Wi-Fi, server and identity: patched image values, or those stored in NVS. |
| `main/wifi_link.c/.h` | Wi-Fi station, reconnects, and when to open the setup portal (`wifi_portal.c`). |
| `main/ws_link.c/.h` | Connection to the server and its task: handshake, message reassembly, reconnects, OLED status. |
| `main/link_client_ws.c`, `main/link_client_mqtt.c`, `main/link_client.h` | The WebSocket and the MQTT client that `ws_link.c` uses; both carry the same JSON. |
| `main/device_replies.c/.h` | Builds the JSON of command results and GPIO events. |
| `main/ota_client.c/.h` | Signed OTA: offer checks, download, commit and rollback. |
| `main/heap_guard.c/.h` | Free-heap check before TLS and OTA (policy in `heap_guard_policy.c`). |
| `main/deep_sleep.c/.h` | Deep sleep: when to sleep, and sleeping again when there is no server after waking up. |
| `main/pulse_hal.c`, `main/pulse_counter.h` | Pulse and encoder counters on GPIO interrupts (logic shared with the Pico). |
| `main/websocket_handler.c/.h` | Parses incoming `{type, payload}` JSON (cJSON) into typed commands and enqueues them. |
| `main/worker_task.c/.h` | FreeRTOS worker: dequeues commands, calls the HAL, enqueues responses. |
| `main/hal.c/.h` | Hardware abstraction layer (`devicesdk_hal_*`) - GPIO/PWM/ADC/I2C/SPI/UART/temperature/watchdog/LED/reboot. |
| `main/command_queue.h`, `main/response_queue.h`, `main/shared_buffers.c/.h` | Lock-free-ish queues + shared buffers bridging the WebSocket and worker tasks. |
| `main/display.c/.h`, `main/font5x7.c` | SSD1306-style OLED boot panel + text rendering. |
| `main/base64.c/.h` | Base64 used for binary payloads (e.g. SPI/UART data, framebuffers). |
| `main/trust_store.c/.h`, `../common/sha256.c/.h` | Declarative OTA-key/pinned-CA store: TRUST_BLOCK parsing, CRC, A/B NVS blobs, key/CA fingerprint ids. |
| `main/build_seq.c/.h` | Monotonic `build_seq` parser, image/partition description reader and NVS floor (plan 017 D3). |
| `main/config.h`, `main/Kconfig.projbuild` | Compile-time config placeholders + the *DeviceSDK Configuration* menuconfig (onboard LED pin/type). |

## Boot & connection flow

1. **Boot** - `display_boot_text("Booting")`, `devicesdk_hal_blink_led(1)`, init NVS and the HAL.
2. **Wi-Fi** - connect as a WPA2 station to the configured SSID/password; on success
   `display_boot_text("WiFi")`, `devicesdk_hal_blink_led(2)`.
3. **WebSocket** - build the endpoint and connect via `esp_websocket_client`:
   - Path: `/v1/projects/<projectId>/devices/<deviceId>/connect/websocket` (UUIDs from `config.h`).
   - **TLS is mandatory** (`wss://`, with the CA pinned in the trust store). Only a
     development build with `CONFIG_DEVICESDK_ALLOW_PLAINTEXT` uses `ws://`, and only when
     the configured host has an explicit `:port`.
   - Auth: an `Authorization: Bearer <token>` header.
   - `display_boot_text("Server")` while connecting; on `WEBSOCKET_EVENT_CONNECTED`,
     `display_boot_text("Connected")` + `devicesdk_hal_blink_led(3)`, and the device sends a
     `{"type":"device connect"}` frame.
   - With `mqtt:<port>` as the transport, `esp-mqtt` connects to the broker of the server
     instead, with the same TLS and token. Topics: `devicesdk/<projectId>/<deviceId>/up`
     and `/down`, QoS 0.
4. **Keepalive** - a periodic ping (`DEVICESDK_PING_INTERVAL_MS`, 5 minutes) keeps the
   connection warm.
5. **Reconnect** - on disconnect the panel reverts to `Server` and the client reconnects,
   backing off when the server signals it is rate-limiting reconnections.

## Threading model

Two FreeRTOS tasks decouple the network from the hardware:

- The **WebSocket task** (`ws_link.c` event handler → `websocket_handler.c`) parses each
  inbound frame and pushes a typed command onto the command queue. It never blocks on
  hardware.
- The **worker task** (`worker_task.c`) pops commands, executes them through the HAL, and
  pushes a response onto the response queue, which the WebSocket task serializes back to the
  server. Binary payloads are carried as base64.

## Message protocol

Frames are JSON objects of the shape `{ "type": <string>, "payload": <object> }`.

**Server → device commands** (handled in `websocket_handler.c`):
`set_gpio_state`, `configure_gpio_input`, `set_pwm`,
`i2c_configure` / `i2c_scan` / `i2c_probe` / `i2c_write` / `i2c_read` / `i2c_batch_write`,
`spi_configure` / `spi_transfer` / `spi_write` / `spi_read`,
`uart_configure` / `uart_write` / `uart_read`,
`get_temperature`, `watchdog_configure` / `watchdog_feed`, `reboot`, and (on
`CONFIG_DEVICESDK_LED_IS_ADDRESSABLE` builds) `pio_ws2812_configure` /
`pio_ws2812_update`.

**Device → server responses/events** (built in `device_replies.c`):
`command_ack` (with the acked command), `command_error`, `pin_state_update` (monitored
input changes), and typed results `i2c_scan_result`, `i2c_read_result`,
`temperature_result`, `spi_transfer_result`, `spi_read_result`, `uart_read_result`. The
device also sends `device connect` on connect and periodic pings.

The onboard LED is exposed as virtual **pin 99** so `set_gpio_state { "pin": 99, "state":
"high" | "low" }` controls it once the device is connected. Addressable builds also
accept `pio_ws2812_configure` / `pio_ws2812_update` (see `hal_led_strip_*`), which is
how a device script sets real RGB colours; those builds announce the two commands
in the capability handshake. Virtual pin 99 aliases the strip only while the strip
is configured on `CONFIG_DEVICESDK_LED_PIN`; after reconfiguring another pin the
physical configured pin still drives the strip (set_gpio_state there turns pixel 0
on/off), but 99 falls through as an invalid GPIO. The HAL serializes blink (boot and
WebSocket event tasks) and configure/update/set_gpio (worker task) with a mutex.

## Hardware abstraction layer

All hardware access goes through `main/hal.h` (`devicesdk_hal_*`), so the command handlers stay
target-agnostic and only the HAL is per-chip. The surface covers system
(`init`/`reboot`/`blink_led`), GPIO (digital/analog read, configurable pull, write), PWM,
I2C (configure/scan/probe/read/write), SPI (configure/transfer/read/write), UART
(configure/read/write), the on-die temperature sensor, and the watchdog.

## References

- [RFC 6455 - The WebSocket Protocol](https://datatracker.ietf.org/doc/html/rfc6455)
- [ESP-IDF Programming Guide](https://docs.espressif.com/projects/esp-idf/en/stable/)
- [`esp_websocket_client`](https://components.espressif.com/components/espressif/esp_websocket_client) and [cJSON](https://github.com/DaveGamble/cJSON)
