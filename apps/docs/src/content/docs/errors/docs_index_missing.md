---
title: "Error: docs_index_missing"
description: The server has no docs search index to answer devicesdk_docs_search or devicesdk_docs_read.
sidebar:
  label: docs_index_missing
  order: 999
---

## What it means

The built-in docs tools read a local SQLite index generated from
`apps/docs/src/content/docs`. The server could not find that file, so it cannot
search or read docs. Nothing was modified; the rest of the API is unaffected.

## How to fix it

- Build the server from a checkout (`pnpm --filter @devicesdk/server build`) or
  generate only the index in `apps/server` with
  `bun run scripts/build-docs-index.ts`; this writes
  `apps/server/dist/docs-index.sqlite`.
- Set `DOCS_INDEX_PATH` to an existing index file when the server runs from a
  different layout, then restart the server.
- The official Docker image ships the index; if it is missing there, rebuild or
  re-pull the image.

## Example

```json
{
  "success": false,
  "error": {
    "code": "docs_index_missing",
    "message": "Docs index not found.",
    "hint": "Run the server build (`pnpm --filter @devicesdk/server build`) or set DOCS_INDEX_PATH.",
    "docs": "https://docs.devicesdk.com/errors/docs_index_missing/",
    "retryable": false
  }
}
```

## Related

- [`missing_query`](../missing_query/) - the index exists but the query was empty.
- [MCP guide](/mcp/#errors) - the tool error envelope.
