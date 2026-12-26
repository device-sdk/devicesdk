---
title: "Error: invalid_slug"
description: projectId or deviceId is an internal UUID; use the slug of the project or device instead.
sidebar:
  label: invalid_slug
  order: 999
---

## What it means

You sent an internal UUID, like `a1b2c3d4-...`, where a **slug** belongs. The slug
is the short name you chose, such as `home` or `lamp`.

**Retry:** no, not with the UUID.

## How to fix it

| Argument | Take it from |
| --- | --- |
| `projectId` | `project_slug` in `devicesdk_list_projects` |
| `deviceId` | `device_id` in `devicesdk_list_devices` |

In `devicesdk.ts`, the same names are `projectId` and the keys of `devices`.

## Related

- [Identifiers](/concepts/identifiers/)
- [`not_found`](/errors/not_found/) - the slug has the right form, but nothing has it.
