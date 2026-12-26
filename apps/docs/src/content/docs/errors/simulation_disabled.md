---
title: "Error: simulation_disabled"
description: The operator turned off the MCP tool devicesdk_simulate with SIMULATE_SANDBOX=off.
sidebar:
  label: simulation_disabled
  order: 999
---

## What it means

This server does not run simulations, because it was started with
`SIMULATE_SANDBOX=off`.

**Retry:** no, not until the setting changes.

## How to fix it

- Run the script on your own computer:

  ```bash
  devicesdk test
  ```

- If the server is yours, remove `SIMULATE_SANDBOX` or set it to `auto`, and
  restart the server.

## Related

- [`devicesdk test`](/cli/test/)
- [Simulation settings](/guides/self-hosting/#simulation-devicesdk_simulate)
