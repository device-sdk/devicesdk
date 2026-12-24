# DeviceSDK Roadmap

DeviceSDK is a self-hosted, open-source platform for building home automations
with real microcontrollers: write TypeScript device scripts, deploy them to a
server you run (Raspberry Pi, NUC, NAS), and let your ESP32/Pico devices
connect to it over WebSocket.

This roadmap tracks where the project is going. Items are roughly ordered;
nothing here is a commitment.

## Home Assistant integration

- Custom integration - _shipped:_ `integrations/home-assistant` turns the
  entities declared in `devicesdk.ts` into sensors, binary sensors, switches and
  lights, with live state from the watch WebSocket and a `call_method` action;
  see the [guide](https://docs.devicesdk.com/guides/home-assistant/).
- HACS: needs a mirror repository with `custom_components/` at its root.
- The `number` entity type, which needs a way to send a value to a script.
- Later: an official Home Assistant **add-on** that runs the DeviceSDK server
  itself inside HA OS, making the whole stack one click.

## Discovery & onboarding

- **mDNS advertisement** - _shipped:_ the server advertises an A record for
  `<MDNS_HOSTNAME>.local` (default `devicesdk.local`), and the ESP32/Pico
  firmware resolve `.local` over mDNS, so devices connect without a static IP.
  _Next:_ full DNS-SD service-type advertisement (`_devicesdk._tcp`) so the CLI
  and the HA integration can browse for servers, not just resolve a known name.
- Wi-Fi setup from a phone - _shipped (ESP32):_ a device that cannot join its
  network opens its own, with a page to choose another one. _Next:_ the same on
  the Pico, and opening it when the network disappears while running.
- Flashing from the browser - _shipped:_ the dashboard flashes ESP32 boards over
  Web Serial and prepares the UF2 file for the Pico.

## CLI dev-engine convergence

Done: `devicesdk dev`, `devicesdk test` and MCP `devicesdk_simulate` run the
shared `@devicesdk/core/engine`, and the simulator binary dependency is gone.

## Firmware

- OTA updates - _shipped (8 MB ESP32 only):_ signed ECDSA P-256 manifests,
  A/B slots, HTTPS download with pinned CA, `PENDING_VERIFY` commit/rollback and
  anti-downgrade. Pico and 4 MB ESP32 boards remain USB-only.
- WebSocket reassembly on ESP32 - _shipped:_ messages up to 4608 bytes, in one
  or more frames. On TLS connections the free heap is the tighter limit: a
  command with an array of hundreds of bytes can still be refused.
- More boards (ESP32-S3, Pico 2 non-W via ethernet hats are candidates).

## Server

- Backup/restore - _shipped:_ `devicesdk backup create|list|download|verify`
  for full server archives (SQLite snapshot via `VACUUM INTO`, scripts and
  secrets) and offline `bun run restore` on the server host; see the
  [CLI backup reference](https://docs.devicesdk.com/cli/backup/).
- Built-in HTTPS/WSS with a pinned self-signed CA - _shipped;_ an operator CA
  file and reverse-proxy TLS mode are supported, and ACME/public certificates
  terminate at a reverse proxy.
- Prometheus-compatible `/metrics` endpoint - _shipped,_ with its own token.
- Alerts (webhook, ntfy), device actions over HTTP and signed webhooks -
  _shipped._
- Script editor in the dashboard - _shipped,_ for single-file TypeScript.

## Docs & community

- Full documentation pass for self-hosting (the docs still describe the
  hosted-era setup in places).
- Example automation gallery (HA recipes, multi-device RPC patterns).
