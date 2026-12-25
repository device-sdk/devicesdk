---
title: "Error: simulation_timeout"
description: The isolated simulation hit its hard wall-clock limit and was killed.
sidebar:
  label: simulation_timeout
  order: 999
---

## What it means

`devicesdk_simulate` runs the script in a separate child process with a hard
timeout (5 seconds by default, `timeoutMs` up to 15 s). The process was
SIGKILLed before it produced a report, which almost always means the script
never yields: a synchronous `while (true)`, a blocking loop over hardware
reads, or an `await` that never settles.

Because the run happened in its own process, the DeviceSDK server stayed
healthy; no device was touched and no database row was written.

## How to fix it

- Look for synchronous loops or very large computations in `onDeviceConnect`,
  `onMessage`, `onCron` or the method you called.
- Reduce the number of `steps` (each step has its own 2 s harness limit), and
  replace long waits with a shorter message/tick sequence.
- Raise `timeoutMs` (max 15000) only after ruling out a loop - a slower timeout
  hides the bug without fixing it.

## Related

- [`simulation_failed`](../simulation_failed/) - the process crashed instead of
  timing out.
- [`device_timeout`](../device_timeout/) - a real device did not answer.
