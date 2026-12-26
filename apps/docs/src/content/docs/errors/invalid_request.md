---
title: "Error: invalid_request"
description: The arguments of the request are not valid (HTTP 400); nothing was changed and no device was contacted.
sidebar:
  label: invalid_request
  order: 999
---

## What it means

A value in the request has the wrong type, is too long, is missing or is not
allowed. Nothing was changed.

`invalid_request` is the code of the MCP tools. The REST API answers HTTP `400`,
often without a `code`.

**Retry:** no, not with the same values.

## How to fix it

1. Read `message`. `details.errors`, if present, lists each problem.
2. Compare your values with the schema: the input schema of the MCP tool, or
   `/api-docs` on your server for the REST API.
3. For a script, find the error with its line in the script editor, or with:

   ```bash
   devicesdk build
   ```

## Related

- [`invalid_slug`](/errors/invalid_slug/) - an internal id instead of a slug.
- [Device API](/concepts/device-api/) - commands and their values.
