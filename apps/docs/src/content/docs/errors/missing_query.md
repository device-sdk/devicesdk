---
title: "Error: missing_query"
description: devicesdk_docs_search was called with an empty query.
sidebar:
  label: missing_query
  order: 999
---

## What it means

The MCP tool `devicesdk_docs_search` needs words to search for, and `query` was
empty or had only spaces.

**Retry:** no, not without a query.

## How to fix it

Send a few words or the name of a command:

```json
{ "query": "backup restore" }
```

If you know the page, read it with `devicesdk_docs_read` and its `path`.

## Related

- [MCP docs tools](/mcp/#search-the-docs)
