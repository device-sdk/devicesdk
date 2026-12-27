# AGENTS.md - `examples/`

**Work in this folder from the end-user's perspective, not the SDK maintainer's.**

Everything under `examples/` is a standalone project that a customer would copy
and run. When a task here involves running, deploying, or flashing an example,
behave exactly as a customer would: drive everything through the public
`devicesdk` CLI as a black box. Do **not** reach into monorepo internals
(editing `packages/cli`, calling the API by hand, patching firmware, bypassing
auth) to make an example work - if the end-user path is broken, that is itself
the bug to report, not something to route around.

## The end-user flow

Run these from inside the specific example directory (e.g.
`examples/esp32c3-clock`):

1. **Install the CLI.** `pnpm install` (the example declares `@devicesdk/cli` as
   a dep). `pnpm exec devicesdk …` / the `pnpm <script>` shortcuts then run it.
2. **Check auth.** `pnpm exec devicesdk whoami`. If it reports you're not logged
   in, move to step 3; otherwise skip it.
3. **Log in.** `devicesdk login` discovers the server over mDNS and prompts for
   the local admin email and password you created on the server. Ask the user
   to run it themselves with `! devicesdk login` (or `! devicesdk login --host
   https://localhost:8080` if the CLI and server are on the same machine, or if
   mDNS isn't available on the network). Production servers use TLS with a CA
   at `DATA_DIR/tls/ca.pem`; copy it from the server over a channel you already
   trust (e.g. scp/SSH), compare `openssl x509 -in <DATA_DIR>/tls/ca.pem -noout
   -fingerprint -sha256` on the server with the same command on the received
   file, then set `NODE_EXTRA_CA_CERTS=/path/to/data/tls/ca.pem` before Node
   starts, or use a reverse-proxy URL with a publicly trusted certificate. `http://` is only for an explicit plaintext development server
   (`TLS_ENABLED=0` + `DEVICESDK_ALLOW_PLAINTEXT=1`). Set `DEVICESDK_API_URL` /
   `DEVICESDK_TOKEN` for a non-interactive token instead.
4. **Configure.** Set real WiFi credentials (and any other config) in
   `devicesdk.ts` / the device script. **Never commit real secrets** - restore
   the `YOUR_WIFI_*` placeholders before any commit.
5. **Deploy.** `pnpm deploy` (`devicesdk deploy`) uploads the device script.
6. **Flash.** `pnpm flash-remote` (`devicesdk flash <device>`). Pico flashes over
   the BOOTSEL mass-storage volume; ESP32 flashes over serial via `esptool`
   (must be on PATH). The CLI downloads firmware with the WiFi/token baked in
   and writes it to the board.

## Offline build and tests

Each example has a `tests/<device>.scenario.json` and can be built and tested
without hardware, WiFi credentials, authentication, or a server:

```bash
pnpm exec devicesdk build
pnpm exec devicesdk test
```

`devicesdk build` and `devicesdk test` (and `dev`) accept the `YOUR_WIFI_*`
placeholders; `deploy` and `flash` still require real credentials. CI runs both
commands for every example.

## The gallery

`gallery/` is different: one project with every script of the gallery of
automations. It is the source for the dashboard, the docs and MCP. To add one:

1. `gallery/src/devices/<id>.ts`: one exported class, constants for the pins
   (`const RELAY_PIN = 3;`) with the pins of a Pico W, `TIME_ZONE` when it has
   schedules. Outputs that can do harm go off without the server (fail-safe).
   No alert code: `emitState`, and an alert in the metadata.
2. An entry in `gallery/gallery.json`.
3. `gallery/tests/<id>.scenario.json` with what it must do.
4. `bun run gallery-docs` in `apps/server`.

## Conventions

- `DEVICESDK_API_URL` overrides the API endpoint; unset, the CLI uses the host
  saved in `~/.devicesdk/credentials.json`. The `local:*` / `flash-local`
  scripts point at `https://localhost:8080` for SDK contributors (trust the
  server CA via `NODE_EXTRA_CA_CERTS`; use `http://` only for an explicit
  plaintext development server).
- Examples are **not versioned** - they need no changeset entry (a PR that only
  touches `examples/` still needs an *empty* changeset to satisfy the CI gate;
  see root AGENTS.md).
- Keep secrets out of git: WiFi creds, tokens, and `DEVICESDK_TOKEN` never get
  committed.
