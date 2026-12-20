# esp32c61-led-blink

A DeviceSDK example that cycles the onboard addressable RGB LED (WS2812 on
GPIO 8) of an ESP32-C61-DevKitC-1 board through red, green and blue every
500 ms.

## How it works

- `crons` are not used here; `onDeviceConnect` configures the single-pixel
  WS2812 strip with `pioWs2812Configure(8, 1)` and starts a 500 ms timer.
- Each tick calls `pioWs2812Update` with the next colour at roughly 25%
  brightness.
- `onDeviceDisconnect` stops the timer; the firmware's LED stays on its last
  colour until the next connection.

The full source is [`src/devices/led.ts`](./src/devices/led.ts).

## Setup

### 1. Install dependencies

```bash
pnpm install
```

### 2. Configure WiFi

Edit `devicesdk.ts` and replace the `YOUR_WIFI_SSID` / `YOUR_WIFI_PASSWORD`
placeholders with the network your board will join.

### 3. Test offline

```bash
pnpm exec devicesdk build
pnpm exec devicesdk test
```

### 4. Deploy and flash

```bash
pnpm deploy
pnpm flash-remote
```

The board joins your WiFi, connects to DeviceSDK and starts blinking the
onboard LED.

## Hardware notes

- Target board: ESP32-C61-DevKitC-1 (N8R2 reference board).
- Onboard WS2812 LED: **GPIO 8**, one pixel. The ESP32-C61 firmware uses the
  `led_strip` SPI backend (no RMT).
- Change `INTERVAL_MS`, `BRIGHTNESS` or `COLORS` in `src/devices/led.ts` to
  customise the animation.

## See also

- [Quickstart](https://docs.devicesdk.com/quickstart/)
- [Device Entrypoints](https://docs.devicesdk.com/concepts/entrypoints/)
- [Testing without hardware](https://docs.devicesdk.com/guides/testing/)
