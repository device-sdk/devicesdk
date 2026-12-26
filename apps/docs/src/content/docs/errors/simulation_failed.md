---
title: "Error: simulation_failed"
description: The process of devicesdk_simulate ended without a result, usually because of code that runs when the script loads.
sidebar:
  label: simulation_failed
  order: 999
---

## What it means

`devicesdk_simulate` runs the script in its own process. That process stopped
before it could send a result. The server and your devices are not affected.

**Retry:** once. If it fails again, the reason is in the script or the server.

## How to fix it

1. Look at code outside the class. It runs when the script loads, and an error
   there stops everything. Move it into `onDeviceConnect`.
2. Write less to the log. The process is stopped after 1 MB of output.
3. Try the script on your computer, where you see more details:

   ```bash
   devicesdk test
   ```

4. Look in the server log for the reason.

## Related

- [`simulation_timeout`](/errors/simulation_timeout/) - the script never ended.
