---
title: "Error: simulation_timeout"
description: devicesdk_simulate stopped the script because it did not finish in time (5 seconds, at most 15).
sidebar:
  label: simulation_timeout
  order: 999
---

## What it means

The simulated script did not finish before the time limit and was stopped. The
usual reason is a loop that never ends, or an `await` that never gets an answer.
The server and your devices are not affected.

**Retry:** only after a change.

## How to fix it

1. Look for loops such as `while (true)` and replace them with
   [crons](/concepts/cron-scheduling/). On a real device they block the script
   too.
2. Send fewer `steps`.
3. If the script is only slow, raise `timeoutMs`, up to 15000.

## Related

- [`simulation_failed`](/errors/simulation_failed/) - the process stopped before the limit.
