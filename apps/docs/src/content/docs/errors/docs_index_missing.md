---
title: "Error: docs_index_missing"
description: The server has no docs index, so devicesdk_docs_search and devicesdk_docs_read cannot work; other tools are not affected.
sidebar:
  label: docs_index_missing
  order: 999
---

## What it means

The MCP tools `devicesdk_docs_search` and `devicesdk_docs_read` read a file that
is made when the server is built. This server does not have it. All other tools
work.

**Retry:** no, not until the file exists.

## How to fix it

- **Docker:** the official image has the file. Pull the image again and restart.
- **From source:** build the file and restart the server:

  ```bash
  cd apps/server
  bun run scripts/build-docs-index.ts
  ```

- If the file is in another place, set `DOCS_INDEX_PATH` to its path.

Until then, read the docs at `https://docs.devicesdk.com/llms.txt`.

## Related

- [MCP docs tools](/mcp/#search-the-docs)
