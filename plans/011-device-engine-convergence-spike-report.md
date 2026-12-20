# Plan 011 spike report: device-engine convergence

**Baseline:** `origin/main` at `5693e47` (static read-only audit).

## Summary

The extraction described in plan 011 has already been done. The shared engine
lives in `packages/core/src/engine` (`@devicesdk/core/engine`) and is used by:

- the server (`apps/server/src/runtime/deviceSession.ts`);
- `devicesdk test` (`packages/cli/src/commands/testRunner.ts`, through
  `@devicesdk/core/harness`);
- MCP `devicesdk_simulate` (`apps/server/src/mcp/simulateChild.ts`, through
  `@devicesdk/core/harness`);
- `devicesdk dev` (`packages/cli/src/commands/devWorker.ts`).

`workerd` and the old simulator bridge were removed from the CLI. The original
inventory of `apps/server/src/runtime` is stale: `cronDispatch`, `cronParser`,
`deviceSender`, `rpcConstants` and `scriptHost` were removed, while
`crashIsolation`, `engineAdapters`, `scriptErrors` and `stateStore` were added.

## Remaining findings

1. **Low.** The exported `FakeDevice` class in `harness/fakeDevice.ts` is not
   used. The test in `packages/core/tests/harness/harness.test.ts` has a
   misleading name.
2. **Very low.** The `ConsoleCapture` class in `harness/logs.ts` is not used:
   it is dead code.
3. **Medium (dev/UI only).** The simulator (`apps/simulation/src/composables/useSimulator.ts`
   and `apps/simulation/src/lib/capabilities.ts`) diverges from the harness
   `defaultResponse`: temperature 25.0 vs 21.5, jitter, analog 0 vs 2048,
   `reboot` resets state, and it has no `set_pin_config`.
4. **Medium.** The dev worker cron timer (`packages/cli/src/commands/devWorker.ts`)
   has neither the `MAX_TIMER_DELAY_MS` cap nor the server's re-arm floor. It
   can spin or fire early.
5. **Medium.** The dev server WS `close` handler (`packages/cli/src/commands/devServer.ts`)
   disconnects the engine even after the socket has been replaced. The server
   guards this case with `ws !== this.deviceWs`.
6. **Low-medium.** The dev handshake is much more permissive than the server's,
   and `apps/docs/src/content/docs/cli/dev.md` says it is the same.
7. **Low-medium.** The server's direct-command fallback path
   (`deviceSession.sendDirectAndWait`) duplicates the engine's 5000 ms and 100
   pending-command literals.
8. **Low-medium.** Error rate limiting is duplicated: there are literals in
   `crashIsolation.ts` and constants in `consts.ts`, and the dev worker has no
   limit.
9. **Low.** Two child-process runners duplicate marker, timeout and kill logic:
   `packages/cli/src/commands/testRunner.ts` and `apps/server/src/mcp/simulation.ts`.
   The duplication is intentional because the sandboxes differ.
10. **Low.** `engines.node >= 22` is missing from `packages/cli` and
    `packages/core`, and there is an obsolete symlink at
    `packages/cli/src/simulator/assets`.
11. **Very low.** Bookkeeping is out of date in `plans/README.md` and plan 016.
12. **Medium.** Adapter contract coverage is thin:
    `apps/server/tests/e2e/engine-parity.test.ts` has only one happy path.

## STOP conditions

None was activated. The drift check against `bbd724d` showed a material mismatch,
which was resolved by redoing the inventory. `scriptHost` was removed and
`loadEntrypoint` supports an injected loader. Plan 007 is not active. Note:
executable spike copies were not created because the audit was read-only.

## Recommendation

**CONVERGE narrowly and close 011/F3.9.** Do not create
`packages/device-engine`, do not use `node:sqlite`, and do not rewrite the UI.

### Follow-ups

- **P1:** deprecate `FakeDevice` and delete `harness/logs.ts`, add `engines`,
  and fix the obsolete symlink.
- **P2:** add the cron cap and floor in dev, add the WS close guard in dev,
  decide on the dev handshake, share constants for the direct-command fallback
  and error rate limits.
- **P3:** add parity tests (invalid payload, capability gate, timeout, pending
  cap, KV limits, dispose during cron) and a capabilities contract test for the
  simulation UI.
- **Deferred:** a shared fake-firmware module and shared runner helpers.

## Open questions

- Is removing `FakeDevice` a breaking change?
- Should dev keep its permissive handshake?
- Should the simulator and the harness use the same default values?
