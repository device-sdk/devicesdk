---
title: "Error: simulation_failed"
description: The isolated simulation process could not produce a report.
sidebar:
  label: simulation_failed
  order: 999
---

## What it means

`devicesdk_simulate` starts a child process, feeds it the script and steps, and
reads back one JSON report. This error means the child exited without a report:
it crashed on startup (for example an import-time exception), was killed for
producing too much output, or the operating system refused to start it.

The server itself is unaffected: the simulation never runs on the event loop,
and the parent keeps its own health and the caller's slot accounting.

## How to fix it

- Retry once: a transient process failure is possible.
- Simplify top-level code. `simulate` imports the bundle before any lifecycle
  hook runs, so a throw at module scope fails the whole run; move work into
  `onDeviceConnect`.
- Keep logs small: the child caps logs, commands, state and KV, and the parent
  stops a run that exceeds 1 MB of output.
- If it persists, check the server log for the child's stderr and report it at
  https://github.com/device-sdk/devicesdk/issues.

## Related

- [`simulation_timeout`](../simulation_timeout/) - a loop or stuck await.
- [`invalid_request`](../invalid_request/) - the script or steps did not pass
  validation.
