---
title: "Error: handshake_incomplete"
description: The device WebSocket opened but the firmware never announced its capabilities.
sidebar:
  label: handshake_incomplete
  order: 999
---

## What it means

The server accepts device commands only from firmware that completed the
capability handshake (`device_connected` with `protocol`, `firmware_version`,
`device_type`, `capabilities` and `limits`). This socket opened but never sent
one, so the server cannot tell what the device supports and sent nothing.

## How to fix it

- Wait for the device to reconnect and send `device_connected`; retry.
- If it never completes the handshake, the firmware predates capabilities:
  reflash it with the current release (`devicesdk flash <device>`).

## Related

- [`firmware_too_old`](../firmware_too_old/) - handshake announced an older protocol.
- [`command_not_supported`](../command_not_supported/) - handshake done, command absent.
