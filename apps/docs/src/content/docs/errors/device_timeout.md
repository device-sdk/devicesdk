---
title: "Error: device_timeout"
description: The command was delivered but the device did not answer in time.
sidebar:
  label: device_timeout
  order: 999
---

## What it means

The device socket is open and the command was written, but no response arrived
within the 5 second acknowledgement window. The command may or may not have
run.

## How to fix it

- Check `devicesdk_device_logs` for a stuck handler or a long blocking call in
  the device script.
- Read state back with a cheap command (`get_pin_state`, `onewire_read_temp`)
  before assuming the original command failed.
- Retry, but remember hardware commands are not idempotent in general: a reboot
  or a PWM write that timed out may still have happened.

## Related

- [`device_offline`](../device_offline/) - no connection at all.
