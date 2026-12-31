# DeviceSDK Roadmap

DeviceSDK is a self-hosted, open-source platform for building home automations
with real microcontrollers: write TypeScript device scripts, deploy them to a
server you run (Raspberry Pi, NUC, NAS), and let your ESP32/Pico devices
connect to it over WebSocket.

This roadmap tracks where the project is going. Items are roughly ordered;
nothing here is a commitment.

## Home Assistant integration

- Custom integration - _shipped:_ `integrations/home-assistant` turns the
  entities declared in `devicesdk.ts` into sensors, binary sensors, switches,
  lights and numbers, with live state from the watch WebSocket and a `call_method` action;
  see the [guide](https://docs.devicesdk.com/guides/home-assistant/).
- HACS: needs a mirror repository with `custom_components/` at its root.
- Later: an official Home Assistant **add-on** that runs the DeviceSDK server
  itself inside HA OS, making the whole stack one click.

## Discovery & onboarding

- **mDNS advertisement** - _shipped:_ the server advertises an A record for
  `<MDNS_HOSTNAME>.local` (default `devicesdk.local`), and the ESP32/Pico
  firmware resolve `.local` over mDNS, so devices connect without a static IP.
- **DNS-SD** - _shipped:_ the server announces the service `_devicesdk._tcp`,
  and the CLI finds servers with any name and port. _Next:_ the Home Assistant
  integration finds them too.
- Wi-Fi setup from a phone - _shipped:_ a device that cannot join its
  network, or loses it for five minutes, opens its own, with a page to choose
  another one.
- Flashing from the browser - _shipped:_ the dashboard flashes ESP32 boards over
  Web Serial and prepares the UF2 file for the Pico.

## CLI dev-engine convergence

Done: `devicesdk dev`, `devicesdk test` and MCP `devicesdk_simulate` run the
shared `@devicesdk/core/engine`, and the simulator binary dependency is gone.

## Firmware

- OTA updates - _shipped:_ signed ECDSA P-256 manifests, A/B slots, HTTPS
  download with pinned CA, commit/rollback and anti-downgrade, on the ESP32
  boards and the Pico. _Next:_ test it on a real Pico, ESP32 and ESP32-C3.
- WebSocket reassembly on ESP32 - _shipped:_ messages up to 4608 bytes, in one
  or more frames. On TLS connections the free heap is the tighter limit: a
  command with an array of hundreds of bytes can still be refused.
- ESP32-S3 - _shipped,_ tested in an emulator. _Next:_ test it on a real board.
- More boards (Pico 2 non-W via ethernet hats is a candidate).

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
- Modbus RTU over RS485 in scripts - _shipped._ _Next:_ test it with a real
  meter.
- Script editor in the dashboard - _shipped,_ for single-file TypeScript.

## Docs & community

- Gallery of automations - _shipped:_ `examples/gallery`, in the dashboard, the
  docs and MCP, with some that use several boards.
