---
title: "Error: rate_limited"
description: Too many requests with the same token or from the same address in one minute; wait the time in Retry-After.
sidebar:
  label: rate_limited
  order: 999
---

## What it means

You sent more requests in one minute than the server allows. This one was not
executed.

**Retry:** yes, after the wait time.

## How to fix it

1. Wait the number of seconds in `details.retry_after_seconds` (MCP tools) or in
   the `Retry-After` header (HTTP `429`).
2. Ask for less: use `devicesdk_diagnostics` instead of many single reads, and do
   not poll in a loop.
3. If you need more, raise the limit and restart the server.

## Limits of the MCP server

| Budget, for each token | Default per minute | Environment variable |
| --- | --- | --- |
| Tools with scope `read` | 120 | `MCP_RATE_LIMIT_READ_PER_MIN` |
| Tools with scope `write` | 30 | `MCP_RATE_LIMIT_WRITE_PER_MIN` |
| Tools with scope `hardware` | 20 | `MCP_RATE_LIMIT_HARDWARE_PER_MIN` |
| Tools with scope `admin` | 10 | `MCP_RATE_LIMIT_ADMIN_PER_MIN` |
| All requests to `/mcp` | 240 | `MCP_RATE_LIMIT_REQUESTS_PER_MIN` |

`0` removes a limit. `devicesdk_simulate` returns the same code when another
simulation is running: one at a time for each token, two for the server.

## Related

- [Rate limits](/concepts/rate-limits/) - the limits of login and other REST routes.
- [MCP rate limits](/mcp/#rate-limits)
