---
"@devicesdk/core": patch
"@devicesdk/cli": patch
"@devicesdk/server": patch
"@devicesdk/dashboard": patch
"@devicesdk/docs": patch
---

Displays: `SSD1306` turns off pixels that were lit in an earlier command, and `NextionDisplay` sets colors, reads numbers and texts with `get`, and reports the errors of the panel. `setNumber` now refuses decimals, which the panel never accepted.

CLI: `deploy --device` creates a new device, the smoke report of `test` has the commands, logs, state and KV, and `--json` prints only JSON in `flash`, `tls` and `ota`. `backup download --out -` refuses `--json`.

Server: a command to a device with refused firmware answers `firmware_too_old`, `conflict` is no longer marked as safe to retry for MCP clients, a digital `getPinState` updates `gpio_pin_<n>`, mDNS does not announce the addresses of Docker, and the login works on a plain HTTP server without `SECURE_COOKIES=false`. New projects and devices have names of up to 32 characters, which is what a board can store.
