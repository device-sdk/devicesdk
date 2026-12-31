# @devicesdk/simulation

## 0.3.0

### Minor Changes

- ef4baa8: Buttons: `this.env.DEVICE.configureButton(pin)` reports `click`, `double_click` and `long_press` in `button_event` messages. It works on ESP32 and Pico with the new firmware, in the simulator, and in `devicesdk inspect` with `button <pin>`.

  Inputs that a script watches with `configureGpioInputMonitoring` are now read every 5 ms instead of 50, also while a slow command runs, and changes shorter than 10 ms are ignored. The new last argument sets that time.

  The Wi-Fi radio of the board no longer sleeps between messages: a command or an event now takes about 30 ms, where it took 100 to 400 ms. The board uses more power while it is awake.

- 5ea42fe: Pulse counters and servos. `configureCounter` and `readCounter` count pulses on the board (flow and energy meters, rain gauges) or follow a quadrature encoder, without losing any while the script is busy or the server is away. `setServo` moves a servo to an angle.

  PWM pins of an ESP32 can now have up to four different frequencies at the same time: before, changing one changed them all. On the Pico, PWM below 2 kHz now has the right frequency.

- b83c1d3: Deep sleep, for an ESP32 on a battery. `deepSleep(seconds)` turns the board off; it then wakes up, connects and runs `onDeviceConnect`. A sleeping device shows as asleep instead of offline, with the time it wakes up, and alerts only when it does not. The "Keep awake" switch of a device holds the sleep back, to update or examine it.
- c88ee83: Local rules: `this.env.DEVICE.setLocalRules([{ when: { pin: 4, event: "click" }, set: { pin: 5, state: "toggle" } }])` gives the board rules that it follows by itself. They work while the server or the Wi-Fi is down, and after a power cut, because the board saves them. A rule starts with a button, a level or an analog value, can end after some time, and can be limited to the time without a server.

  Fail-safe outputs on an ESP32 now accept pin `99`, the onboard LED.

- 130dc31: Offline readings: with `this.env.DEVICE.setOfflineReadings(300, { temperature: { read: "ds18b20", pin: 4 } })` the board reads its sensors by itself while it has no server. It keeps about 3700 values in flash, also after a power cut, and sends them when the server is back, so the state history has no gap.
- 4e8023a: Serial data that arrives by itself: after `this.env.DEVICE.uartListen(port)`, each line arrives in `onMessage` as `uart_data`, without `uartRead`. A message can also end with other bytes (`end`) or after a silence (`idleMs`). `NextionDisplay` has `listen()` and `touch(message)`, so a script can react to a touch on the panel.

  A Pico now keeps about 2000 bytes between two `uartRead` calls; before, it kept 32.

### Patch Changes

- c9d6a53: Fail-safe outputs: `this.env.DEVICE.configureFailsafe(30_000, { 4: "low" })` makes the board set those pins by itself after that long without the server, instead of keeping a relay on. It works on ESP32 and Pico, needs the new firmware, and the device log says when it was used. `devicesdk inspect` has a `failsafe` command.

  ESP32 fixes: PWM reaches the pin again (since 1.0.0 the pin stayed low), also after `setGpioState` on the same pin, and the board no longer restarts when the server is down for more than about 30 seconds.

- Updated dependencies [4334ecc]
- Updated dependencies [ef4baa8]
- Updated dependencies [5ea42fe]
- Updated dependencies [b5b54bc]
- Updated dependencies [b83c1d3]
- Updated dependencies [f93166b]
- Updated dependencies [bca661e]
- Updated dependencies [e72a2f1]
- Updated dependencies [15dde7f]
- Updated dependencies [c9d6a53]
- Updated dependencies [bbf8ae3]
- Updated dependencies [7f7995d]
- Updated dependencies [7bd8ce6]
- Updated dependencies [c88ee83]
- Updated dependencies [628aa30]
- Updated dependencies [96e9b6c]
- Updated dependencies [130dc31]
- Updated dependencies [2fb4d19]
- Updated dependencies [17abce6]
- Updated dependencies [6dc0f2f]
- Updated dependencies [4e8023a]
- Updated dependencies [c23b896]
  - @devicesdk/core@2.1.0

## 0.2.2

### Patch Changes

- 18ce92a: Unify the mandatory `device_connected` handshake validator on `@devicesdk/core`.
  - The server now imports the shared core parser instead of keeping its own zod copy, and the wire envelope lets raw handshake payloads reach that parser. Rejection codes and error/close-reason messages stay byte-identical to the previous server validator, including advisory `limits`/`telemetry` passthrough and safe-integer bounds. `device_connected` frames with a `null` or array payload are now rejected with close code `4400` and `firmware_too_old` (previously they logged "Invalid device message" and left the socket open).
  - The simulator validates its handshake through the same shared parser.
  - A shared 36-case conformance table now runs against the core parser, the real server WebSocket handshake, and the simulator, and the existing core/server parity test remains on the same table.

- Updated dependencies [3fd0f92]
- Updated dependencies [16d48a3]
- Updated dependencies [fee8177]
- Updated dependencies [e95d153]
- Updated dependencies [0743251]
- Updated dependencies [146764d]
- Updated dependencies [cd4f14d]
- Updated dependencies [756bba5]
- Updated dependencies [d4636bb]
- Updated dependencies [8c4fcd9]
- Updated dependencies [70aa974]
- Updated dependencies [c10e8b8]
- Updated dependencies [aeeab17]
- Updated dependencies [3fea3d8]
- Updated dependencies [baa4741]
- Updated dependencies [4078b15]
- Updated dependencies [d3f21b0]
- Updated dependencies [554c74f]
- Updated dependencies [18ce92a]
  - @devicesdk/core@2.0.0

## 0.2.1

### Patch Changes

- Updated dependencies [eefbd27]
  - @devicesdk/core@1.6.0

## 0.2.0

### Minor Changes

- 4a39013: Add `NextionDisplay`, a device-script driver for ITEAD Nextion serial HMI displays.

  Import it from the new `@devicesdk/core/nextion` subpath:

  ```ts
  import { NextionDisplay } from "@devicesdk/core/nextion";

  const display = new NextionDisplay(this.env.DEVICE, {
    port: 2,
    txPin: 17,
    rxPin: 16,
    baudRate: 115200,
  });
  await display.connect();
  await display.setPage(0);
  await display.setText("tTitle", "Hello");
  await display.setNumber("nTemp", 215);
  ```

  The driver handles the Nextion wire protocol (ASCII instructions terminated
  by `0xFF 0xFF 0xFF`) over the existing `DEVICE.uart*` API: `setPage`,
  `setText` (quotes/control chars stripped, `\\` and `\r` escapes encoded),
  `setNumber`, `setVisible`, color setters, `refresh`, `get(component,
attribute?)` and `getNumber`. `get` reads in short chunks until the frame
  terminator and **throws** on no reply, truncation, or panel error bytes -
  it never returns an empty or truncated value silently - plus
  `toBytes`/`bytesToAscii` helpers for raw reads. Touch events are **not yet
  supported** - the reactive touch path needs an event-driven UART receive push
  on the firmware and is planned as Phase 2 (see
  `docs/designs/nextion-dev-experience.md`).

  The `devicesdk dev` simulator gains a **UART injector panel**: per-port
  receive buffers, hex-byte input with Nextion touch/get presets, and
  hex+ASCII rendering of `uart_write`/`uart_read` in the event log, so
  request/response exchanges can be exercised without hardware.

  New docs: the [Using Nextion Displays](https://docs.devicesdk.com/guides/using-nextion/)
  guide and a runnable `examples/nextion-dashboard` project.

- 3a687f9: Add DS18B20 (1-Wire) and DHT11/DHT22 sensor support end to end.

  Three new device commands are available from device scripts:
  - `DEVICE.onewireSearch(pin)` - walks the 1-Wire bus and returns one ROM code per DS18B20, so several probes can share a single GPIO.
  - `DEVICE.onewireReadTemperature(pin, rom?)` - reads one addressed probe, or the only probe on the bus when `rom` is omitted (Skip ROM).
  - `DEVICE.dhtRead(pin, "dht11" | "dht22")` - returns temperature and humidity in one command.

  Both firmwares implement the protocols natively: the Pico bit-bangs 1-Wire and DHT on core 1, and the ESP32 drives 1-Wire through `espressif/onewire_bus` (RMT backend, or the UART backend on the ESP32-C61 which has no RMT) with DHT bit-banged in short per-bit critical sections. Scratchpad CRC and DHT checksum failures surface as command errors instead of bogus readings, and DHT reads are rate-limited to one every 2 seconds per pin in firmware.

  The `devicesdk dev` simulator answers all three commands with plausible canned data, and the new `/recipes/ds18b20-probe/` page documents wiring (including the required 4.7 kOhm pull-up) and usage.

### Patch Changes

- Updated dependencies [4a39013]
- Updated dependencies [3a687f9]
  - @devicesdk/core@1.5.0

## 0.1.14

### Patch Changes

- Updated dependencies [99ed8dc]
  - @devicesdk/core@1.4.6

## 0.1.13

### Patch Changes

- Updated dependencies [79dcc96]
  - @devicesdk/core@1.4.5

## 0.1.12

### Patch Changes

- Updated dependencies [e299282]
  - @devicesdk/core@1.4.4

## 0.1.11

### Patch Changes

- 6d0a71b: DeviceSDK is now a self-hosted, open-source platform. The Cloudflare-hosted
  backend (`apps/api`) is replaced by `@devicesdk/server`, a single Bun process
  (Hono + bun:sqlite + filesystem storage) that serves the REST API, device and
  watcher WebSockets, and the dashboard UI on one port, distributed as a Docker
  image (amd64 + arm64).
  - Server: in-process device runtime replaces Durable Objects (same watch
    protocol, command acks, connection-gated crons, per-device KV, inter-device
    RPC); local email/password accounts replace Google OAuth; usage metrics in
    SQLite replace Analytics Engine; plans/tiers/daily message limits removed.
  - Dashboard: local login/registration with first-run setup; served
    same-origin by the server; cost/billing UI removed.
  - CLI: no default cloud endpoint - connect with `devicesdk login --host
http://<server>:8080` (stored in credentials) or `DEVICESDK_API_URL`.
  - Firmware: Pico gains plain `ws://` support when the host has an explicit
    port (ESP32 already had it); binaries now publish to rolling GitHub
    Releases instead of R2.
  - License: AGPL-3.0-only.

- Updated dependencies [874cd73]
- Updated dependencies [3a72934]
- Updated dependencies [6d0a71b]
  - @devicesdk/core@1.4.3

## 0.1.10

### Patch Changes

- Updated dependencies [0334095]
  - @devicesdk/core@1.4.2

## 0.1.9

### Patch Changes

- 660920d: May 2026 audit follow-up - security, observability, and tech-debt cleanup.

  **`@devicesdk/api`**
  - Fix: dropped user-worker events (transient retries past `MAX_USER_EVENT_ATTEMPTS`, persistent SyntaxError / missing-script failures) now report to Sentry with `userId` / `projectId` / `deviceId` / `versionId` context. Previously they hit `console.error` only and operators had no signal that a user's device had stopped processing events.
  - Internal: new `foundation/logger.ts` wraps `@sentry/cloudflare` so errors auto-capture and info/warn add breadcrumbs. ~30 ad-hoc `console.*` sites in API code now route through it.
  - Internal: removed the deprecated `GET /v1/projects/:projectId/devices/:deviceId/logs/stream` SSE endpoint (deprecated May 2026). Verified no remaining consumers - both the CLI and dashboard moved to the watcher WebSocket. The `streamLogs()` method and in-memory `logWatchers` Map were dropped from the Device DO.
  - Internal: extracted `enqueueUserWorkerEvent` / `drainPendingUserWorkerEvents` from `device.ts` into a new `userEventQueue.ts` module so the queue logic is testable without spinning up the full Durable Object.
  - Internal: extracted `persistAndBroadcastLog` / `fetchRecentLogs` / `emitStatusEvent` / `broadcastToWatchers` / `broadcastStateFromMessage` from `device.ts` into a new `logStreaming.ts` module. `device.ts` is down from 1633 → 1316 LOC (still over the 700 LOC bar; further slimming is roadmapped).
  - Test infra: vitest coverage thresholds set to lines 70 / statements 70 / functions 75 / branches 55, derived from the 2026-05-10 baseline. Added a node-environment `tests/vitest.unit.config.mts` with the first unit test (`tests/unit/userEventQueue.test.ts`) that mocks `foundation/logger` to assert the dropped-events Sentry contract on both drain failure branches.

  **`@devicesdk/core`**
  - Internal: split the 985-LOC `src/index.ts` into focused modules (`commands.ts`, `responses.ts`, `runtime.ts`, `identity.ts`, `ha.ts`, `entrypoint.ts`); `index.ts` is now a barrel that re-exports everything. The package's `exports` map is unchanged, so consumers see identical types.

  **`@devicesdk/cli`**
  - Internal: split the 850-LOC `src/api.ts` into per-resource modules under `src/api/` (auth, projects, devices, scripts, tokens, commands, envVars, entities, logs, plus a shared helpers module). `src/api.ts` is now a one-line re-export shim, so existing `from "../api.js"` imports keep working unchanged.
  - Test infra: new `tests/` folder with vitest scaffolding plus first opinionated tests for `whoami` and `logout` (existing co-located `src/*.test.ts` tests still run alongside).
  - Internal: narrowed several `any` casts (request response parsing, login error narrowing).

  **`@devicesdk/dashboard`**
  - Add: global Vue error + warning handlers wired through a new `boot/error-handler.ts`. Without this, an exception in a component render or watcher silently kills the UI subtree and the user sees a blank page; now uncaught errors surface as a Quasar Notify toast.
  - Internal: extracted the inline `scriptTemplates` list and ~300-LOC `templateCode` map out of `DeviceDetailsPage.vue` into `src/lib/scriptTemplates.ts`, getting the page from 943 → 629 LOC (back below the 700-LOC ceiling).
  - Internal: replaced `: any` boot-file params with `{ app: App }` shapes; the `useAuth` boot file's `app.$pinia` access uses a narrow cast instead of `any`.
  - Test infra: vitest coverage configured (measurement only, no thresholds yet). New `tests/unit/errorHandler.spec.ts` covers the error-handler boot file (Error → Notify toast, non-Error fallback, warnHandler is console-only).

  **`@devicesdk/simulation`**
  - Test infra: vitest coverage configured (measurement only, no thresholds yet).

  **Repo-wide**
  - New: husky + lint-staged pre-commit hook automates the `pnpm lint` step from CLAUDE.md so it can no longer be bypassed.
  - CI: Playwright browsers cached in the dashboard E2E job in `ci.yml` (saves ~30s per E2E run when warm).
  - New: `roadmap.md` at the repo root tracks the audit's bigger-investment items + the per-tab component split that was deferred from the DeviceDetailsPage refactor.

- Updated dependencies [660920d]
- Updated dependencies [7e66d0f]
  - @devicesdk/core@1.4.1

## 0.1.8

### Patch Changes

- Updated dependencies [d03b5ae]
  - @devicesdk/core@1.4.0

## 0.1.7

### Patch Changes

- 394d469: UX fixes batched from a new-user trial - eight small papercuts, one PR:
  - **@devicesdk/cli**: `loadConfig` / `getConfigDir` now walk up parent directories to find `devicesdk.ts`, so `deploy`, `dev`, `flash`, `logs`, `status`, `inspect`, and `env` work from any subdirectory of a project. `--config` and `DEVICESDK_CONFIG` still short-circuit the walk.
  - **@devicesdk/cli**: `devicesdk logs` accepts optional positionals - both default from `devicesdk.ts`. With one positional it's treated as the device slug (project comes from config); with two, it's `[project] [device]` as before. Multi-device projects without a positional get a friendly "pass one as positional" error listing the available device slugs.
  - **@devicesdk/cli**: 4xx response bodies are no longer dumped to stderr on every API error. Auth-revoked sessions now print one line - `Session expired - run \`devicesdk login\`.`- instead of`Response body (401): { ... }`followed by paragraph-long advice. Run with`--verbose`to keep the raw dump for debugging. The`downloadDeviceFirmware`path picks up the same treatment, so`flash` is quieter on auth/server errors.
  - **@devicesdk/cli**: `flash` permission-denied error mentions the Arch Linux `uucp` group (not just Debian's `dialout`) and links to the docs page that ships a persistent `99-devicesdk-serial.rules` snippet.
  - **@devicesdk/api**: the device runtime no longer prepends `[<projectId>:<deviceId>]` to every `console.log/info/warn/error/debug` call. Persisted log entries were already prefix-free; this drops the redundant tag from Wrangler tail / runtime stdout. Devices already carry their identity via the watcher URL.
  - **@devicesdk/simulation**: when the local dev server restarts after a file edit, the simulator UI now auto-reconnects with exponential backoff (1 s → 30 s) and shows a "Local server restarted - reconnecting…" banner instead of silently going dead until the user refreshes the browser.
  - **@devicesdk/website**: new `concepts/identifiers` page explains project slug vs device slug vs the underlying UUIDs in one place. The CLI reference index now points at it. The `flash` page documents serial-port permissions for both Debian-style (`dialout`) and Arch (`uucp`) systems, ships a copy-pasteable `99-devicesdk-serial.rules` udev snippet for CP210x / CH340 / FTDI bridges, and adds a "Verify connectivity" subsection pointing at `devicesdk status` after the LED sequence. The pin-read example on the first-device page is now a complete copy-pasteable snippet showing how to discriminate digital vs analog reads.

- Updated dependencies [71aedb1]
  - @devicesdk/core@1.3.0

## 0.1.6

### Patch Changes

- Updated dependencies [fd6e829]
  - @devicesdk/core@1.2.1

## 0.1.5

### Patch Changes

- Updated dependencies [e53d79f]
  - @devicesdk/core@1.2.0

## 0.1.4

### Patch Changes

- Updated dependencies [23b8924]
  - @devicesdk/core@1.1.2

## 0.1.3

### Patch Changes

- Updated dependencies [618636f]
- Updated dependencies [6ba99ed]
  - @devicesdk/core@1.1.1

## 0.1.2

### Patch Changes

- Updated dependencies [c9a38e3]
- Updated dependencies [9ab6698]
- Updated dependencies [00991a8]
- Updated dependencies [1c28cba]
  - @devicesdk/core@1.1.0

## 0.1.1

### Patch Changes

- Updated dependencies [bc3493a]
- Updated dependencies [bdd52f7]
  - @devicesdk/core@1.0.0
