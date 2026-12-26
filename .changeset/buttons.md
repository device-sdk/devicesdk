---
"@devicesdk/core": minor
"@devicesdk/cli": minor
"@devicesdk/server": minor
"@devicesdk/simulation": minor
"@devicesdk/firmware-esp32": minor
"@devicesdk/firmware-pico": minor
"@devicesdk/docs": patch
---

Buttons: `this.env.DEVICE.configureButton(pin)` reports `click`, `double_click` and `long_press` in `button_event` messages. It works on ESP32 and Pico with the new firmware, in the simulator, and in `devicesdk inspect` with `button <pin>`.

Inputs that a script watches with `configureGpioInputMonitoring` are now read every 5 ms instead of 50, also while a slow command runs, and changes shorter than 10 ms are ignored. The new last argument sets that time.

The Wi-Fi radio of the board no longer sleeps between messages: a command or an event now takes about 30 ms, where it took 100 to 400 ms. The board uses more power while it is awake.
