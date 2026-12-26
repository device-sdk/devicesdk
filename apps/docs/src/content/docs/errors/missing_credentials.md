---
title: "Error: missing_credentials"
description: The request has no API token, dashboard login or CLI login (HTTP 401).
sidebar:
  label: missing_credentials
  order: 999
---

## What it means

The server needs to know who you are, and the request had no token and no
dashboard login.

**Retry:** no, not without a credential.

## How to fix it

- **CLI:** run `devicesdk login`.
- **REST API:** create a token on the **API Tokens** page of the dashboard and
  send it in each request:

  ```bash
  curl https://devicesdk.local:8080/v1/projects \
    --cacert ca.pem \
    -H "Authorization: Bearer $DEVICESDK_API_TOKEN"
  ```

- **CI:** set `DEVICESDK_TOKEN` to an API token and `DEVICESDK_API_URL` to the
  address of your server.
- **MCP:** finish the login in the browser, or
  [use an API token](/agent-setup/#use-an-api-token).

## Related

- [`invalid_token`](/errors/invalid_token/) - a token was sent, but it is not valid.
- [Authentication and token scopes](/concepts/auth/)
