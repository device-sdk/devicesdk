---
title: "Error: rate_limited"
description: This token exceeded its per-class request budget for the MCP server.
sidebar:
  label: rate_limited
  order: 999
---

## What it means

The MCP server limits tool calls per token and per class (`read`, `write`,
`hardware`) with a fixed one-minute window, so a runaway agent cannot hammer
the server or a device. Nothing was executed.

Response: HTTP `429` with a `Retry-After` header (seconds). Inside a tool call
the error envelope carries `retryable: true` and
`details.retry_after_seconds`.

## Limits

| Class | Default per minute | Environment variable |
| --- | --- | --- |
| read | 120 | `MCP_RATE_LIMIT_READ_PER_MIN` |
| write | 30 | `MCP_RATE_LIMIT_WRITE_PER_MIN` |
| hardware | 20 | `MCP_RATE_LIMIT_HARDWARE_PER_MIN` |
| all `/mcp` requests | 240 | `MCP_RATE_LIMIT_REQUESTS_PER_MIN` |

Set a value to `0` to disable that bucket. Buckets are keyed by token id (or
by account for dashboard sessions), so one noisy client never starves another
token.

## How to fix it

Wait for `Retry-After`, then retry. If a legitimate workflow needs more, raise
the corresponding variable and restart the server, or spread work out over
time.

## Related

- [Rate limits](/concepts/rate-limits/)
- [`device_timeout`](../device_timeout/) - one slow device, not too many calls.
