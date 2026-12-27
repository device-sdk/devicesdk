---
"@devicesdk/core": minor
"@devicesdk/server": minor
"@devicesdk/simulation": minor
"@devicesdk/cli": minor
"@devicesdk/firmware-esp32": minor
"@devicesdk/firmware-pico": minor
"@devicesdk/docs": patch
---

Serial data that arrives by itself: after `this.env.DEVICE.uartListen(port)`, each line arrives in `onMessage` as `uart_data`, without `uartRead`. A message can also end with other bytes (`end`) or after a silence (`idleMs`). `NextionDisplay` has `listen()` and `touch(message)`, so a script can react to a touch on the panel.

A Pico now keeps about 2000 bytes between two `uartRead` calls; before, it kept 32.
