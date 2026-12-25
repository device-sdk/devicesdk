---
title: "Error: invalid_slug"
description: A projectId/deviceId looked like an internal UUID instead of a slug.
sidebar:
  label: invalid_slug
  order: 999
---

## What it means

The MCP server received something shaped like an internal id
(`a1b2c3d4-...`) where a project or device slug belongs, and the lookup
returned 404. The API routes take slugs in the path (`/v1/projects/<slug>/...`),
not the `id` UUID from list responses.

## How to fix it

Use the slugs the list tools return:

- `projectId` = `project_slug` from `devicesdk_list_projects`
- `deviceId` = `device_id` from `devicesdk_list_devices`

The `id` field in those responses is internal and never appears in a URL.

## Related

- [Identifiers](/concepts/identifiers/)
- [`not_found`](../not_found/) - correct slug, nothing exists (yet).
