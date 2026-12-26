---
title: "Error: device_token_scope"
description: The credential of a device was used for something other than connecting that one device (HTTP 401 or 403).
sidebar:
  label: device_token_scope
  order: 999
---

## What it means

Each device has its own token inside its firmware. That token can only connect
that one device. It was used for something else: another device, the REST API or
MCP.

The code is `device_token_scope` with HTTP `403`. A token that belongs to another
device can also appear as `invalid_device_token` with HTTP `401`, which links to
this page.

**Retry:** no. Use another credential.

## How to fix it

- **For your own requests**, use an API token. Create it on the **API Tokens**
  page of the dashboard.
- **If a device cannot connect**, it has the firmware of another device or an old
  token. Flash it again with its own name:

  ```bash
  devicesdk flash lamp
  ```

## Related

- [Device tokens](/concepts/auth/#device-tokens)
- [`insufficient_scope`](/errors/insufficient_scope/) - an API token without the right scope.
