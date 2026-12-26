---
title: "Error: unavailable"
description: The server could not finish the request because of a temporary failure (HTTP 503 without a more specific code).
sidebar:
  label: unavailable
  order: 999
---

## What it means

Something inside the server did not answer in time. This says nothing about your
device: if the device were the problem, the code would be
[`device_offline`](/errors/device_offline/).

**Retry:** yes, after a few seconds. Before you repeat a change, such as a deploy
or a command, check if the first try already did it.

## How to fix it

1. Wait a few seconds and try again.
2. If it continues, read the server log. It is `server.log` in the data
   directory, or with Docker Compose:

   ```bash
   docker compose logs --tail 100
   ```

3. Restart the server. If the error comes back,
   [open an issue](https://github.com/device-sdk/devicesdk/issues).

## Related

- [`internal_error`](/errors/internal_error/) - a failure that does not go away alone.
