---
title: "Error: not_found"
description: The project, device, version or env key does not exist for this account.
sidebar:
  label: not_found
  order: 999
---

## What it means

The path resolved, but no row matched: wrong slug, a typo, deleted resource, or
a slug that belongs to another account (the API never reveals that
distinction). Nothing was changed.

## How to fix it

1. List what exists: `devicesdk_list_projects`, `devicesdk_list_devices`,
   `devicesdk_list_versions`, `devicesdk_env_list`.
2. Pass the slug (`project_slug`, `device_id`), not the `id` UUID.
3. For versions, copy `version_id` exactly from the versions list.

## Related

- [`invalid_slug`](../invalid_slug/) - the value was an internal id.
- [`insufficient_scope`](../insufficient_scope/) - the credential is too narrow, not the path.
