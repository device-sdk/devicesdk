---
title: "Error: conflict"
description: The resource changed while the request was running; retry after re-reading.
sidebar:
  label: conflict
  order: 999
---

## What it means

The server rejected the write because the resource is no longer in the state
the request assumed (concurrent update, duplicate create, or a device that
reconnected mid-operation). The request is safe to retry after re-reading.

## How to fix it

- Re-read the resource (`devicesdk_device_status`, list tools).
- Retry once with the fresh state.
- Avoid running two agents against the same device at the same time.

## Related

- [`rate_limited`](../rate_limited/) - too many requests per token.
