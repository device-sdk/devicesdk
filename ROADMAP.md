# DeviceSDK Roadmap

DeviceSDK is a self-hosted, open-source platform for building home automations
with real microcontrollers: write TypeScript device scripts, deploy them to a
server you run (Raspberry Pi, NUC, NAS), and let your ESP32/Pico devices
connect to it over WebSocket.

This roadmap tracks where the project is going. Items are roughly ordered;
nothing here is a commitment.

## Home Assistant integration

Planned, deferred without a date (see `plans/016-agent-first-revamp.md`; the
current focus is the agent-first revamp). The server already persists Home
Assistant entity declarations per device (`HaEntityDeclaration` in
`@devicesdk/core`, the `device_entity_configs` table, and `GET/PUT .../entities`)
and streams `state` frames over the watch WebSocket - the groundwork is in
place.

- **HACS custom integration** that points at a DeviceSDK server URL + API
  token, discovers projects/devices via the REST API, creates HA entities
  from each device's entity declarations, and subscribes to the watch
  WebSocket for live state (`state` frames → entity updates).
- Service calls back into DeviceSDK (`POST .../command`) so HA automations
  can drive GPIO/PWM/I2C directly.
- Later: an official Home Assistant **add-on** that runs the DeviceSDK server
  itself inside HA OS, making the whole stack one click.

## Discovery & onboarding

- **mDNS advertisement** - _shipped:_ the server advertises an A record for
  `<MDNS_HOSTNAME>.local` (default `devicesdk.local`), and the ESP32/Pico
  firmware resolve `.local` over mDNS, so devices connect without a static IP.
  _Next:_ full DNS-SD service-type advertisement (`_devicesdk._tcp`) so the CLI
  and the HA integration can browse for servers, not just resolve a known name.
- Firmware provisioning improvements: Wi-Fi + server configuration over
  BLE or a captive portal instead of compile-time placeholders.

## CLI dev-engine convergence

Done: `devicesdk dev`, `devicesdk test` and MCP `devicesdk_simulate` run the
shared `@devicesdk/core/engine`, and the simulator binary dependency is gone.

## Firmware

- OTA updates - _shipped (8 MB ESP32 only):_ signed ECDSA P-256 manifests,
  A/B slots, HTTPS download with pinned CA, `PENDING_VERIFY` commit/rollback and
  anti-downgrade. Pico and 4 MB ESP32 boards remain USB-only.
- Fragmented WebSocket frame reassembly on ESP32 (>2 KB frames are dropped).
- More boards (ESP32-S3, Pico 2 non-W via ethernet hats are candidates).

## Server

- Backup/restore - _shipped:_ `devicesdk backup create|list|download|verify`
  for full server archives (SQLite snapshot via `VACUUM INTO`, scripts and
  secrets) and offline `bun run restore` on the server host; see the
  [CLI backup reference](https://docs.devicesdk.com/cli/backup/).
- Built-in HTTPS/WSS with a pinned self-signed CA - _shipped;_ an operator CA
  file and reverse-proxy TLS mode are supported, and ACME/public certificates
  terminate at a reverse proxy.
- Prometheus-compatible /metrics endpoint.

## Docs & community

- Full documentation pass for self-hosting (the docs still describe the
  hosted-era setup in places).
- Example automation gallery (HA recipes, multi-device RPC patterns).
