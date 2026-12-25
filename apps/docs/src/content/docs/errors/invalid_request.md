---
title: "Error: invalid_request"
description: The request body or query was rejected before anything changed.
sidebar:
  label: invalid_request
  order: 999
---

## What it means

The server refused the arguments: a value failed validation (wrong type, too
long, unknown command type, malformed cursor). Nothing was written and no
device was contacted.

## How to fix it

- Re-read the tool/endpoint schema (MCP: `tools/list`, REST: OpenAPI at
  `/api-docs`) and send the documented shape.
- Command types must come from the device command reference; a command the
  connected firmware does not implement is `command_not_supported`, not
  `invalid_request`.

## Related

- [`invalid_slug`](../invalid_slug/) - an id where a slug was expected.
- [`command_not_supported`](../command_not_supported/) - valid command, missing firmware support.
