---
title: "Error: internal_error"
description: The server failed while handling a request that passed validation.
sidebar:
  label: internal_error
  order: 999
---

## What it means

The request was authenticated and validated, but the server hit an unexpected
failure (a bug, a storage error, or a non-JSON response from an internal call).
The MCP envelope marks it `retryable: false`: retrying blindly can duplicate a
write.

## How to fix it

1. Check the server log (`DATA_DIR/server.log` or `journalctl` for the
   container) for the matching stack trace.
2. Re-read the resource to see whether the write landed.
3. If it persists, open an issue at
   https://github.com/device-sdk/devicesdk/issues with the tool name, the
   error code and the server version.

## Related

- [`not_found`](../not_found/) - the resource does not exist.
- [Troubleshooting](/resources/troubleshooting/)
