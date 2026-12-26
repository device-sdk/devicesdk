---
title: "Error: action_timeout"
description: A device script method called over HTTP, MCP, the CLI or a webhook gave no result within 30 seconds (HTTP 504).
sidebar:
  label: action_timeout
  order: 999
---

## What it means

You called a method of the device script and it gave no result in 30 seconds. The
method was not stopped: it can still be running.

**Retry:** not before you check. The method can run twice.

## How to fix it

1. Read the log of the device to see how far the method got:

   ```bash
   devicesdk logs lamp
   ```

2. Make the method return at once, and do the long work later, for example in
   [`onCron`](/concepts/cron-scheduling/).

## Related

- [Actions and webhooks](/guides/actions/)
- [`script_error`](/errors/script_error/) - the method failed instead of taking too long.
