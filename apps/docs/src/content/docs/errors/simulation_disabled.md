---
title: "Error: simulation_disabled"
description: The operator turned off devicesdk_simulate.
sidebar:
  label: simulation_disabled
  order: 999
---

## What it means

The server runs with `SIMULATE_SANDBOX=off`, so `devicesdk_simulate` refuses to
execute any script - deployed or inline. Nothing was run.

## How to fix it

- Run the script locally with [`devicesdk test`](/cli/test/) or the
  `@devicesdk/core/harness` module instead.
- Ask the operator to set `SIMULATE_SANDBOX=auto` (preferred; inline scripts
  then need bubblewrap) and restart the server.

## Related

- [`simulation_inline_disabled`](../simulation_inline_disabled/) - the tool is
  on, but inline scripts are not allowed.
