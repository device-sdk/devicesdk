---
title: "Error: missing_query"
description: devicesdk_docs_search was called without a non-empty query.
sidebar:
  label: missing_query
  order: 999
---

## What it means

A docs search call reached the docs index without a usable `query` string
(empty or only whitespace). No search ran and nothing was modified.

## How to fix it

Pass a non-empty query of plain words or identifiers - a few keywords or one
API/command name usually works best. Omit stopwords and FTS syntax. To read a
known page directly, use `devicesdk_docs_read` with its `path` instead.

## Example

```json
{
  "success": false,
  "error": {
    "code": "missing_query",
    "message": "query is required",
    "hint": "Pass a non-empty search query.",
    "docs": "https://docs.devicesdk.com/errors/missing_query/",
    "retryable": false
  }
}
```

Retry with a query, for example `devicesdk_docs_search({ "query": "backup restore" })`.

## Related

- [`docs_index_missing`](../docs_index_missing/) - the index file is absent.
- [`anchor_not_found`](../anchor_not_found/) - the page exists but that section does not.
- [MCP guide](/mcp/#errors) - the tool error envelope.
