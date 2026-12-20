---
name: devicesdk-overview
description: DeviceSDK is a free, open-source (AGPL-3.0), self-hosted IoT platform. Users write TypeScript device scripts, deploy them with the CLI to a server they run themselves, and flash firmware onto microcontrollers (Raspberry Pi Pico W, ESP32 family) that connect back over WebSocket. The server also exposes an MCP endpoint and a REST API.
---

## What it is

- **Server side** - a single self-hosted Bun process (one port, default 8080) that executes a TypeScript entrypoint class **in-process** per device connection. You run it yourself on a Raspberry Pi, NUC, NAS, or any Docker host (`ghcr.io/device-sdk/devicesdk`). There is no cloud or SaaS component. The same process serves the REST API (`/v1/*`), device and watcher WebSockets, the dashboard SPA, OpenAPI docs (`/api-docs`), and MCP (`/mcp`).
- **Device side** - firmware for Pico and ESP32 with a HAL for GPIO, PWM, ADC, I2C, SPI, UART, and addressable LEDs (WS2812), connecting over pinned-CA `wss://` (plaintext requires an explicit development build). Signed OTA is available on 8 MB ESP32 boards; Pico and 4 MB boards update over USB.
- **Scripts** - TypeScript classes with lifecycle hooks (`onDeviceConnect`, `onMessage`, `onDeviceDisconnect`, `onCron`). Scripts run on the server, not on the chip; hardware goes through `this.env.DEVICE`.
- **Real-time watch WebSocket** - streams `status`, `log`, and `state` events from each device.
- **Home Assistant bridge** - devices can declare `binary_sensor`, `sensor`, `switch`, and `light` entities; the external Home Assistant integration is deferred.

## Entry points

- Marketing site: <https://devicesdk.com>
- Source and releases: <https://github.com/device-sdk/devicesdk>
- Documentation: <https://docs.devicesdk.com>
- Dashboard, REST API, OpenAPI, and MCP are served by **your own server** at `http://<server>:8080` (dashboard `/`, API `/v1/*`, docs `/api-docs`, MCP `/mcp`). There is no hosted dashboard or API.
- CLI: `npm i -g @devicesdk/cli`, then `devicesdk --help`.

## Agent surfaces

- MCP at `POST /mcp` (Streamable HTTP). OAuth works over HTTPS or localhost. On a plain-HTTP LAN use a static API token as `Authorization: Bearer <token>`.
- Token scopes: `read`, `write`, `hardware`, `admin`. Request only what the task needs.
- `devicesdk_simulate` runs a script in a headless harness without a device (scope `write`); inline bundles need a usable OS sandbox.
- OTA, TLS and backup admin tools exist (`devicesdk_ota_keys|releases|trust|sign`, `devicesdk_device_ota`, `devicesdk_device_ota_status`, `devicesdk_tls_status`, `devicesdk_backup_create|list`); they require `admin` (OTA offers also `hardware` and `confirm`) and never return private keys or backup contents.
- The CLI supports `--json` on every command, with stable exit codes.
- Every docs page has a Markdown mirror at `<page-url>/index.md`.

## Related skills

- `devicesdk-onboard` - create a project and device, flash, deploy a first script.
- `devicesdk-deploy` - build, typecheck, test, deploy, and verify.
- `devicesdk-debug` - status, diagnostics, logs, state, and docs search.
- `devicesdk-api` - REST API details and authentication.
- `devicesdk-cli` - command reference and project layout.
- `devicesdk-firmware` - hardware support and flashing workflow.
