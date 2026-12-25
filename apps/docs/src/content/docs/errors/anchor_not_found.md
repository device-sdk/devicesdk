---
title: "Error: anchor_not_found"
description: The requested heading anchor does not exist on that docs page.
sidebar:
  label: anchor_not_found
  order: 999
---

## What it means

`devicesdk_docs_read` was given a page path and an `anchor` (heading slug) that
is not a section of that page. The page itself may exist; nothing was modified.
The error `details.suggestions` may list close anchors when one is similar.

## How to fix it

- Omit `anchor` to read the whole page (capped at 32,000 characters).
- Use the `anchor` returned by `devicesdk_docs_search`, or list the sections
  from the `devicesdk://docs/index` resource or the path's search result.
- Pick from `details.suggestions` when present; headings are slugified (for
  example `Backup and restore` becomes `backup-and-restore`).

## Example

```json
{
  "success": false,
  "error": {
    "code": "anchor_not_found",
    "message": "No section \"backup\" in /cli/backup/",
    "hint": "That heading anchor does not exist on the page. Use an anchor from devicesdk_docs_search, or read the whole page by omitting `anchor`.",
    "docs": "https://docs.devicesdk.com/errors/anchor_not_found/",
    "retryable": false
  }
}
```

Retry with `devicesdk_docs_read({ "path": "/cli/backup/" })` or
`devicesdk_docs_read({ "path": "/cli/backup/", "anchor": "backup-create" })`.

## Related

- [`not_found`](../not_found/) - the page path itself does not exist.
- [MCP guide](/mcp/#errors) - the tool error envelope.
