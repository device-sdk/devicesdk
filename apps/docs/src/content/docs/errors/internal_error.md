---
title: "Error: internal_error"
description: The server failed while it handled a valid request (HTTP 500); check the server log before you repeat a write.
sidebar:
  label: internal_error
  order: 999
---

## What it means

Your request was fine, but something failed inside the server.

**Retry:** a read, yes. Before you repeat a change, check if the first try
already did it.

## How to fix it

1. Look for the error in the server log. It is `server.log` in the data
   directory, or with Docker Compose:

   ```bash
   docker compose logs --tail 100
   ```

2. Check that the disk of the server is not full.
3. If it happens again, [open an issue](https://github.com/device-sdk/devicesdk/issues)
   with the request, the error and the server version. Remove tokens and
   passwords first.

## Related

- [`unavailable`](/errors/unavailable/) - a failure that usually goes away alone.
- [Troubleshooting](/resources/troubleshooting/)
