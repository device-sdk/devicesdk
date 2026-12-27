---
name: devicesdk-overview
description: DeviceSDK is a free, open-source (AGPL-3.0), self-hosted IoT platform. Users write TypeScript device scripts, deploy them with the CLI to a server they run themselves, and flash firmware onto microcontrollers (Raspberry Pi Pico W, ESP32 family) that connect back over WebSocket. The server also exposes an MCP endpoint and a REST API.
---

## What it is

- **Server side** - a single self-hosted Bun process (one port, default 8080) that executes a TypeScript entrypoint class per device, each in its own thread. You run it yourself on a Raspberry Pi, NUC, NAS, or any Docker host (`ghcr.io/device-sdk/devicesdk`). There is no cloud or SaaS component. The same process serves the REST API (`/v1/*`), device and watcher WebSockets, the dashboard SPA, OpenAPI docs (`/api-docs`), and MCP (`/mcp`).
- **Device side** - firmware for Pico and ESP32 with a HAL for GPIO, PWM, ADC, I2C, SPI, UART, and addressable LEDs (WS2812), connecting over pinned-CA `wss://` (plaintext requires an explicit development build). Signed OTA is available on 8 MB ESP32 boards; Pico and 4 MB boards update over USB.
- **Scripts** - TypeScript classes with lifecycle hooks (`onDeviceConnect`, `onMessage`, `onDeviceDisconnect`, `onCron`). Scripts run on the server, not on the chip; hardware goes through `this.env.DEVICE`.
- **Real-time watch WebSocket** - streams `status`, `log`, and `state` events from each device.
- **Home Assistant bridge** - devices declare entities such as `sensor`, `binary_sensor`, `switch`, `light` and `number`, and the DeviceSDK integration (`integrations/home-assistant` in the repository) shows them in Home Assistant. Guide: <https://docs.devicesdk.com/guides/home-assistant/>.

## Entry points

- Marketing site: <https://devicesdk.com>
- Source and releases: <https://github.com/device-sdk/devicesdk>
- Documentation: <https://docs.devicesdk.com>
- Dashboard, REST API, OpenAPI, and MCP are served by **your own server** at `https://<server>:8080` (dashboard `/`, API `/v1/*`, docs `/api-docs`, MCP `/mcp`). Production servers use built-in TLS with a CA at `DATA_DIR/tls/ca.pem`; copy it over a channel you already trust (e.g. scp/SSH), verify by comparing `openssl x509 -in <DATA_DIR>/tls/ca.pem -noout -fingerprint -sha256` on the server with the same command on the received file, then trust it on clients (Node: `NODE_EXTRA_CA_CERTS=/path/to/data/tls/ca.pem` before starting the process) or terminate TLS at a reverse proxy with a publicly trusted certificate. An explicit plaintext development server (`TLS_ENABLED=0` + `DEVICESDK_ALLOW_PLAINTEXT=1`) uses `http://`. There is no hosted dashboard or API.
- CLI: `npm i -g @devicesdk/cli`, then `devicesdk --help`.

## Agent surfaces

- MCP at `POST /mcp` (Streamable HTTP). OAuth works over HTTPS or localhost. On a plain-HTTP LAN use a static API token as `Authorization: Bearer <token>`.
- Token scopes: `read`, `write`, `hardware`, `admin`. Request only what the task needs.
- MCP mutating tools separate plan from execute: `dry_run: true` returns a plan plus an opaque, single-use `plan_token` (5-minute expiry, bound to credential, tool, exact arguments and state). A gated `confirm: true` (disruptive commands, deletes, token rotation, backup/OTA admin actions, batch deploy, and upload/deploy while the device is connected or connectivity is unknown) requires that token; changed arguments/state or a missing/expired/used token fail with `plan_mismatch`, `plan_state_changed`, `plan_token_required`, `plan_token_invalid`, `plan_token_expired` or `plan_token_used`, and nothing executes. Non-disruptive commands and known-offline upload/deploy execute directly and ignore `confirm` without needing a token. The REST API has no plan tokens.
- `devicesdk_list_examples` and `devicesdk_get_example` have ready-made automations with parts, wiring for each board and a tested script. Start from one when it is close to what the user wants.
- `devicesdk_simulate` runs a script in a headless harness without a device (scope `write`); inline bundles need a usable OS sandbox.
- OTA, TLS and backup admin tools exist (`devicesdk_ota_keys|releases|trust|sign`, `devicesdk_device_ota`, `devicesdk_device_ota_status`, `devicesdk_tls_status`, `devicesdk_backup_create|run|list`); they require `admin` (OTA offers also `hardware`; deletes/token rotation/OTA offers/backups/sign require `confirm: true` with the plan's `plan_token`) and never return private keys or backup contents.
- MCP covers almost everything that the dashboard and the REST API do, including script methods (`devicesdk_call_method`), signed webhooks (`devicesdk_*_webhook*`), account tokens (`devicesdk_*_token*`) and whole-project OTA (`devicesdk_project_ota`). Flashing over USB, backup downloads, standby key exports, the account password and account deletion need the CLI or the dashboard.
- The CLI supports `--json` on every command, with stable exit codes.
- Every docs page has a Markdown mirror at `<page-url>/index.md`.

## Related skills

- `devicesdk-onboard` - create a project and device, flash, deploy a first script.
- `devicesdk-deploy` - build, typecheck, test, deploy, and verify.
- `devicesdk-debug` - status, diagnostics, logs, state, and docs search.
- `devicesdk-api` - REST API details and authentication.
- `devicesdk-cli` - command reference and project layout.
- `devicesdk-firmware` - hardware support and flashing workflow.
