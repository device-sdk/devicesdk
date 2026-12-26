---
title: "Error: not_found"
description: No project, device, script version, variable or docs page with that name exists for this account (HTTP 404).
sidebar:
  label: not_found
  order: 999
---

## What it means

Nothing in your account has this name. It is misspelled, was deleted, or belongs
to another account.

`not_found` is the code of the MCP tools. The REST API answers HTTP `404`, often
without a `code`.

**Retry:** no, not with the same name.

## How to fix it

1. List what exists, with `devicesdk_list_projects`, `devicesdk_list_devices` or
   `devicesdk_list_versions`, or with:

   ```bash
   devicesdk status
   ```

2. Use the slug, such as `lamp`, not the title or the internal `id`.
3. If the device is new, `devicesdk deploy` creates it.

## Related

- [`invalid_slug`](/errors/invalid_slug/) - you sent an internal id.
- [Identifiers](/concepts/identifiers/)
