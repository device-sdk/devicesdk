---
"@devicesdk/firmware-esp32": patch
---

Drive addressable RGB LEDs (WS2812) from ESP32 firmware:

- Implement `pio_ws2812_configure` and `pio_ws2812_update` in
  `firmware/esp32` (HAL + command dispatch) for targets built with
  `CONFIG_DEVICESDK_LED_IS_ADDRESSABLE`, reusing the `led_strip` component:
  RMT where the chip has it, SPI backend (2.5 MHz, 3 SPI bits per WS2812 bit)
  on the ESP32-C61. The classic ESP32 default does not enable or announce them.
- Advertise both commands in the `device_connected` capability handshake, so
  `DeviceSender.pioWs2812Configure/Update` works end to end instead of failing
  with `command_not_supported`.
- Validate pins like the other GPIO commands (integer 0..255 at the parser,
  target output-capable range in the HAL) and cap updates at the 291 pixels
  that fit in the server's 4096-byte payload. Reconfiguring a strip restores
  the previous one on failure, and all strip access is mutex-protected because
  blink runs on the main task while commands run on the worker.
- The command names stay shared with the Pico firmware (only Pico uses PIO);
  docs now list ESP32 support and the SPI fallback.
