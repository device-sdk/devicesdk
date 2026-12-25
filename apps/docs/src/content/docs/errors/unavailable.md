---
title: "Error: unavailable"
description: The server could not complete the request because a backend or the device service failed.
sidebar:
  label: unavailable
  order: 999
---

## What it means

The request was authenticated and validated, but the server could not finish it:
the device session layer failed to answer, a dependency timed out, or the
process hit a transient error. Unlike [`device_offline`](../device_offline/),
the server is **not** saying the device you named is disconnected - it could not
determine the device state at all.

Retry is safe for reads. For writes (`send_command`, `upload_script`,
`deploy_version`) re-read state first: the write may have landed before the
failure.

## How to fix it

1. Retry after a short delay (`retryable: true`).
2. Check the server log (`DATA_DIR/server.log` or `journalctl`) for the real
   error; the HTTP response deliberately carries a generic message so internal
   paths and database detail never reach a client.
3. If it persists, restart the server and report it at
   https://github.com/device-sdk/devicesdk/issues.

## Related

- [`device_offline`](../device_offline/) - the device really is not connected.
- [`device_timeout`](../device_timeout/) - the device is connected but silent.
- [`internal_error`](../internal_error/) - a non-retryable server failure.
