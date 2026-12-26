---
title: Rate Limits
description: The request limits of a DeviceSDK server - login and token routes per IP address, MCP tools per token - what a 429 answer looks like, and how to change the MCP limits.
sidebar:
  order: 9
---

The server limits requests in two places: routes that someone could use to guess passwords, and [MCP tools](#mcp-rate-limits), which an agent could call in a loop. A request above the limit gets `429 Too Many Requests`.

Nothing else is limited: not the messages of your devices, not your deploys, not the rest of the API.

## Handling 429 responses

The header `Retry-After` says how many seconds to wait. Wait that long and send the request again:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 12
Content-Type: application/json

{
  "success": false,
  "error": "Rate limit exceeded. Try again shortly."
}
```

## Limits per IP address

These limits count per IP address and path, in windows of one minute. You cannot change them.

| Route | Requests per minute |
|----------|-------|
| `POST /v1/auth/register` | 10 |
| `POST /v1/auth/login` | 20 |
| `POST /v1/auth/change-password` | 10 |
| `DELETE /v1/user/me` | 10 |
| `/v1/cli/auth/start` | 10 |
| `/v1/cli/auth/poll` | 60 |
| `/v1/cli/auth/refresh` | 10 |
| `/oauth/register` | 10 |
| `/oauth/token` | 30 |
| `POST /v1/hooks/:webhookId` | 120 for each webhook |
| `/v1/projects/:projectId/devices/:deviceId/ota` | 20 for each device |
| `/v1/admin/ota/*` | 20 |
| `/v1/admin/tls/standby/*` | 10 |
| `POST /v1/admin/backup` | 6 |
| `/v1/admin/alerts/test` | 6 |
| `/v1/admin/backups` | 120 |

### Behind a reverse proxy

Without configuration, the server sees every request as coming from the proxy, so all users share one limit. Set `TRUST_PROXY=true`: the server then reads the address of the client from `X-Forwarded-For` or `X-Real-IP`. Do this only when the proxy always replaces those headers, because otherwise a client can invent an address. See [Self-hosting](/guides/self-hosting/#reverse-proxy-and-https).

## MCP rate limits

The MCP server at `/mcp` counts per token, or per account when a browser session is used, in windows of one minute. One busy agent does not slow down another.

| What | Default per minute | Environment variable |
|----------|-------|-------|
| Read tools | 120 | `MCP_RATE_LIMIT_READ_PER_MIN` |
| Write tools | 30 | `MCP_RATE_LIMIT_WRITE_PER_MIN` |
| Hardware tools | 20 | `MCP_RATE_LIMIT_HARDWARE_PER_MIN` |
| Admin tools | 10 | `MCP_RATE_LIMIT_ADMIN_PER_MIN` |
| All requests to `/mcp` | 240 | `MCP_RATE_LIMIT_REQUESTS_PER_MIN` |

Set a variable to `0` to remove that limit.

A tool above its limit returns the error [`rate_limited`](/errors/rate_limited/), with `retryable: true` and the seconds to wait in `details.retry_after_seconds`. A whole request above the limit gets HTTP `429` with `Retry-After`.

## Deployment limits

You can deploy as often as you like. One script can have up to 1 MiB, and the server keeps the last 20 [versions](/concepts/versioning/#limits) of each device.

## Related

- [Limits of a server](/concepts/architecture/#limits) - how many projects, devices and versions
- [MCP](/mcp/) - connect an AI agent
