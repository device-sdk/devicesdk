---
title: Testing without hardware
description: Run and assert device scripts with the headless harness
sidebar:
  order: 999
---


Device scripts are plain TypeScript classes, so they can run without a board,
a server, or a network. DeviceSDK ships a headless harness in
`@devicesdk/core/harness` plus the [`devicesdk test`](/cli/test/) command built
on top of it.

`devicesdk test` and the MCP `devicesdk_simulate` tool run on the **same shared
engine** as the production server (`@devicesdk/core/engine`): FIFO dispatch,
console capture, command validation/capabilities/timeouts, KV rules, crons and
inter-device RPC depth behave the same. `devicesdk dev` still uses the workerd
simulator until a future version and keeps its legacy `localDeviceSender`
semantics (e.g. it waits for acks on some fire-and-forget commands); do not use
`dev` to validate subtle command semantics - use `devicesdk test`/`simulate`.

**Migration note:** scenarios written against the old simulator may now fail
because the shared engine validates pin/payload arguments, serializes handlers
FIFO and enforces the inter-device RPC depth limit of 3. Fix the script or the
scenario rather than weakening the assertions; these are the production
semantics.

## The CLI loop

```bash
devicesdk init my-project   # generates devicesdk.ts, a scenario, and AGENTS.md
devicesdk test              # smoke: connect + every cron once
devicesdk test thermostat   # one device
devicesdk test --json | jq '.data.devices[].errors'
```

`build`, `deploy` and `test` typecheck the project with the project's own
`typescript` before doing anything else. Type errors fail with exit code `5`
(`build_error`) and print `file:line:column TSxxxx: message`; the JSON error
envelope carries the same list in `error.details.diagnostics`.

Scenarios live in `tests/<device>.scenario.json` (or `.ts`) and use the shape
documented in the [CLI reference](/cli/test/#scenario-mode): steps are
`connect` / `disconnect` / `message` / `tick` / `call`, and `expect` asserts on
`commands`, `logs`, `state`, `kv` or `error`.

## Unit tests with the harness

The same harness is importable, so a Vitest/Jest suite can test the script
class directly with the project's normal runner:

```ts
import { pathToFileURL } from "node:url";
import { createHarness } from "@devicesdk/core/harness";

const h = await createHarness({
  // The build output, or pass `entrypoint: MyDevice` for source tests.
  bundle: pathToFileURL(".devicesdk/build/thermostat.js").href,
  className: "Thermostat",
  vars: { TARGET: "21" },
  commandResponses: {
    get_temperature: { response: { type: "temperature_result", payload: { celsius: 26 } } },
  },
  stepTimeoutMs: 1000,
});

await h.connect();
await h.message({ type: "temperature_result", payload: { celsius: 26 } });
expect(h.kv.last_temp).toBe(26);
expect(h.state).toContainEqual(expect.objectContaining({ entityId: "temp", value: 26 }));
expect(h.commands.map((c) => c.type)).toEqual(["get_temperature"]);
```

### Fake bindings

- **`DEVICE`** records every command with `id`, `type` and `payload`, answers
  with realistic defaults, and rejects unsupported command types with
  `command_not_supported` when `capabilities` is set. While disconnected,
  commands throw `Device not connected` (no queue, like production).
- **`DEVICE.kv`** is in-memory and enforces the server rules: the
  `__internal:` prefix is reserved, keys are capped at 128 chars and values at
  64 KiB.
- **`DEVICES`** is a shared registry you pass to every harness in the project
  (`devices: registry`); RPC bottoms out at the same depth limit as the server
  (`3`) and lifecycle hooks are blocked.
- **`VARS`** is the `vars` object you provide.
- **`emitState` / `persistLog` / `console.*`** are recorded with levels and the
  harness clock timestamp. Console capture uses AsyncLocalStorage like the
  server: work started inside a handler keeps the capture context; host code
  outside a dispatch is never captured.

### Time and crons

The clock starts at `Date.now()` unless you pass `now`. `h.tick(expr | epochMs
| Date)` advances it and fires due crons once; missed slots are skipped, never
replayed. Crons only fire while connected, matching the server's
connection-gated scheduler. `h.runCron(name)` advances to one named cron's next
fire time and calls `onCron(name)` exactly once.

### Limits

`stepTimeoutMs` covers async work that never settles (the promise rejects with
`HarnessTimeoutError`). A synchronous infinite loop cannot be interrupted
in-process: run untrusted code in a child process (or worker) you can terminate.
The CLI runs every device in a separate killed-on-timeout child process; the
harness itself is single-threaded and not reentrant.

## Related

- [`devicesdk test`](/cli/test/) - command reference and scenario format.
- [Device entrypoints](/concepts/entrypoints/) - lifecycle and `this.env` API.
