---
title: "Error: simulation_inline_disabled"
description: This server has no sandbox, so devicesdk_simulate can only run the deployed script and refuses code in the script argument.
sidebar:
  label: simulation_inline_disabled
  order: 999
---

## What it means

You sent code in `script` to `devicesdk_simulate`. The server runs such code only
inside a sandbox (bubblewrap), and this server has none. This is normal in the
default Docker container.

**Retry:** no, not with `script`.

## How to fix it

- **To test new code**, run it on your computer:

  ```bash
  devicesdk test
  ```

- **To simulate the script that is deployed now**, leave out `script`.
- **To allow it on your server**, install `bubblewrap`, allow unprivileged user
  namespaces and restart. If `SIMULATE_INLINE=false` is set, remove it.

`SIMULATE_SANDBOX=unsafe` also allows it, but then the code can read all files of
the server. Use it only on a computer where you trust everyone.

## Related

- [Simulating without hardware](/mcp/#simulating-without-hardware)
- [Simulation settings](/guides/self-hosting/#simulation-devicesdk_simulate)
