---
"@devicesdk/cli": minor
---

Engine-convergence updates for `devicesdk dev` and package requirements:

- **Node requirement:** the CLI now declares `engines.node >=22`.
- **Stricter dev handshake (close 4400):** the dev server now validates the
  simulator/custom-client `device_connected` frame with the same mandatory
  contract as the server and rejects incomplete or mismatched handshakes with
  close code `4400` and the reflash message. Custom dev clients must send
  `protocol`, `firmware_version`, `device_type`, `capabilities` and `limits`
  (for example via `buildDeviceConnectedFrame` from `@devicesdk/core`) on
  connect; frames that only send `capabilities` are no longer accepted.
- **Dev cron timer cap and floor:** cron timers now use the shared core helper.
  Delays beyond the 32-bit timer ceiling (about 24.8 days) are split into hops
  instead of firing early, and a `nextFireAt` already in the past (or equal to
  now) is floored to a 1 second re-arm instead of spinning at 0 ms.
- **Replaced socket close:** closing a UI WebSocket that was already replaced
  by a new connection no longer disconnects the active dev engine.

The obsolete `packages/cli/src/simulator/assets` source symlink was also
removed; `build` copies assets from `apps/simulation/dist` and fails clearly if
the simulator has not been built.
