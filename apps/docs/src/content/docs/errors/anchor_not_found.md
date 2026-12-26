---
title: "Error: anchor_not_found"
description: devicesdk_docs_read got an anchor that is not a heading of the requested docs page.
sidebar:
  label: anchor_not_found
  order: 999
---

## What it means

The MCP tool `devicesdk_docs_read` found the page, but the page has no heading
with that `anchor`.

**Retry:** no. Use another anchor.

## How to fix it

- Use an anchor from `details.suggestions` in the error, if there is one.
- Read the whole page without `anchor`: `{ "path": "/cli/backup/" }`.
- Find the section again with `devicesdk_docs_search` and use the `path` and
  `anchor` from the result.

## Related

- [`not_found`](/errors/not_found/) - the page itself does not exist.
- [MCP errors](/mcp/#errors)
