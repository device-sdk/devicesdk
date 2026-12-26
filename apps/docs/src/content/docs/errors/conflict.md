---
title: "Error: conflict"
description: The request does not fit the current state of the resource (HTTP 409), for example because it already exists.
sidebar:
  label: conflict
  order: 999
---

## What it means

The request is valid, but the project, device or server is in a state that does
not allow it. The usual reasons are:

- You created a project or device that already exists.
- Another person, agent or deploy changed the same thing at the same moment.
- A firmware update or a backup is already running.

`conflict` is the code of the MCP tools. The REST API answers HTTP `409`, often
with a more specific code from the [error reference](/errors/).

**Retry:** only after you read the current state. If the thing already exists,
the same request always fails.

## How to fix it

1. Read `message`: it names the reason.
2. Read the current state, for example with `devicesdk_list_devices` or:

   ```bash
   devicesdk status
   ```

3. If it already exists, use it or choose another name. If something is running,
   wait until it ends and try again.

## Related

- [`plan_state_changed`](/errors/plan_state_changed/) - the same problem between a plan and its confirmation.
