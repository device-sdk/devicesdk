---
title: "Error: simulation_inline_disabled"
description: This server cannot sandbox an inline script, so it only simulates the deployed version.
sidebar:
  label: simulation_inline_disabled
  order: 999
---

## What it means

`devicesdk_simulate` received a `script` inline, but the server is in `auto`
mode and bubblewrap (or its startup self-test) is unavailable, so it cannot
run foreign code with an OS sandbox. Inline execution is refused rather than
run unsandboxed. Simulating the device's **deployed** script is still allowed:
that code already runs on the server in production.

This is the normal result in a default Docker container, where user namespaces
are usually blocked and bubblewrap cannot create its namespaces.

## How to fix it

- Omit `script` to simulate the deployed version (the result reports
  `script_source: "deployed"`).
- To test a new bundle, run [`devicesdk test`](/cli/test/) locally (it uses the
  same harness), then deploy it and simulate the deployed version.
- Operators who control the host can install bubblewrap (`bubblewrap` package)
  and enable unprivileged user namespaces; the server self-tests it on the first
  request.
- `SIMULATE_SANDBOX=unsafe` exists as an explicit, documented opt-in that runs
  inline code **without** a sandbox. Do not use it on a shared or
  multi-tenant server.

## Related

- [`simulation_disabled`](../simulation_disabled/) - the whole tool is off.
- [`simulation_timeout`](../simulation_timeout/) - the script never yielded.
