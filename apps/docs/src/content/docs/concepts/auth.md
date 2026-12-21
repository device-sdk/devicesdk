---
title: Authentication and token scopes
description: How requests authenticate to a DeviceSDK server, and what each credential's scopes allow
sidebar:
  order: 2
---

Every request to the REST API authenticates with a bearer credential, and every
credential carries a set of **scopes**. A route declares the scope it needs;
a request without it is refused with `403 insufficient_scope` before the
handler runs.

## Credentials and their scopes

| Credential | How it is created | Scopes |
| --- | --- | --- |
| Dashboard session | Signing in to the dashboard | `admin` |
| CLI token (`devicesdk login`, starts with `dsdk_`) | Device-code flow | `admin` (it is the user's own machine) |
| API token | Dashboard **Tokens** page or `POST /v1/tokens` | Chosen by the user, default `read` + `write` |
| OAuth / MCP token | OAuth 2.1 + PKCE authorization code | The scopes the user grants on the consent screen (default `read` + `write`) |
| Device firmware token | Issued by every firmware download or `POST .../token` | `device` only, bound to that one (project, device); it can open that device's WebSocket and nothing else. Rotation revokes the previous token and closes the live socket. |

`admin` implies every other scope. It is never granted to OAuth clients: the
authorization server rejects an `admin` scope request with `invalid_scope`, and
the consent screen only offers `read`, `write` and `hardware`. `device` is never
grantable to API tokens or OAuth clients - it exists only for firmware.

## Scope reference

Token scopes are `read`, `write`, `hardware`, `device` and `admin`; the table
shows what each credential scope allows.

| Scope | Allows |
| --- | --- |
| `read` | `GET`/`HEAD`: projects, devices, status, logs, metrics, entities, scripts and env var keys. |
| `write` | Creating/updating projects, devices, env vars and script versions, uploading and deploying scripts. **Scripts run on your devices, so `write` is code execution on your hardware** - grant it only to agents you trust with your scripts. |
| `hardware` | Anything that reaches the physical device: `POST .../command` (GPIO, I2C, reboot, ...) and firmware downloads (which rotate the device token). |
| `device` | Firmware-only: connect the one device WebSocket it is bound to. Any other route, or another device's WebSocket, returns `403 device_token_scope`. |
| `admin` | Everything above, plus deleting projects/devices/account, managing tokens and changing the password. |

Uploading and deploying a script needs `write`, not `hardware`: it is the normal
agent workflow. It also restarts the device with the new script, and the script
itself can command hardware, so `write` is not a "safe" scope. Pick `read` for
a monitoring agent and add `write` only when it must publish code.

## Device tokens

A device token is a leaf credential, not an account token:

- **Bound:** every firmware download mints a fresh token and stores it against
  that `(project, device)`. A token from one device is refused on another
  device's socket (and on another project), and refused on every REST route.
- **Rotatable without reflashing:** `POST /v1/projects/:project/.../devices/:device/token`
  (admin) revokes the old token, returns the new one once and closes the live
  socket. `DELETE` on the same path revokes without issuing a new token. Both
  cut the current WebSocket immediately, not just future connections.
- **Lifetime:** deleting the device, the project or the account deletes its
  tokens. A token that was revoked cannot reconnect.
- **Breaking upgrade:** tokens issued before this change were account-wide; the
  migration deletes them, so firmware flashed earlier must be reflashed (or its
  token rotated and reflashed) to connect again.

## OAuth requires HTTPS

Discovery and the OAuth endpoints exist only on a secure transport: `https:`, a
trusted proxy (`TRUST_PROXY=true` + `X-Forwarded-Proto: https`), or loopback
(the MCP spec exempts `localhost`). On plain HTTP to a LAN host,
`/.well-known/oauth-*`, `/oauth/register`, `/oauth/authorize` and `/oauth/token`
return **`403 oauth_requires_https`**, and a `401` from `/mcp` advertises only
`Bearer` so clients fall back to a static scoped API token instead of entering a
discovery flow that cannot work. There is deliberately no override to force
OAuth over insecure HTTP; see the
[self-hosting guide](/guides/self-hosting/#mcp-over-the-lan-static-token-or-https)
for both options.

## OAuth client registration and issuer identification

The built-in authorization server supports two client registration mechanisms:

- **Client ID Metadata Documents (CIMD)** (draft-ietf-oauth-client-id-metadata-document-03)
  is the MCP 2026-07-28 preference. The client's `client_id` is an `https` URL
  with a non-root path; the server fetches the JSON document under strict SSRF
  controls (public IPs only, pinned DNS lookup, port 443, no redirects or
  compression, 5 s / 5120-byte limits) and validates `client_id`, required
  fields and public-client-only rules before consent. CIMD is opt-in and fails
  at boot unless `OAUTH_CIMD_ENABLED=true` is paired with an https
  `PUBLIC_URL` and a non-empty `OAUTH_CIMD_ALLOWED_HOSTS` allowlist (exact
  hosts, `*.suffix` for real subdomains only, or explicit `*`). It also refuses
  to boot when any non-empty `HTTP_PROXY`, `HTTPS_PROXY` or `ALL_PROXY`
  variable (upper or lower case) is present: the CIMD fetcher must connect
  directly, `NO_PROXY` is not trusted, and the environment is assumed
  immutable after startup; as defense in depth the transport re-checks these
  variables on every request and fails closed if one appears. Allowlist
  changes require a restart; eligibility is re-checked on every use. Valid
  documents are cached in a bounded LRU respecting `Cache-Control`
  (`no-store`/`no-cache` are never cached, errors are never cached), with
  in-flight request deduplication, bounded concurrency and per-URL, per-host,
  global and per-IP rate limits. CIMD `redirect_uris` are strict: `https`, or
  `http` only on literal loopback (`127.0.0.1` / `[::1]`, never `localhost`),
  with the loopback port variable per RFC 8252; native/custom schemes such as
  `app://` are rejected for CIMD (legacy DCR keeps its native-scheme support);
  the consent page shows the
  client hostname prominently, marks `client_name` as unverified, warns on
  loopback redirects and requires fresh consent if metadata changes between
  GET and POST. A metadata document failure shows an error page without
  redirecting to the client. The minimal CIMD client row is created only when
  a code is issued; the document itself is never stored or re-fetched at the
  token endpoint.
- **Dynamic Client Registration (DCR, RFC 7591)** at `POST /oauth/register` is
  still functional for backwards compatibility, but **deprecated by MCP
  2026-07-28**. It keeps its own redirect-URI allowlist (https, loopback/LAN
  http, native schemes) and a generated non-URL `client_id`; CIMD and DCR
  never fall back to each other, and with CIMD disabled an https `client_id`
  (or persisted CIMD row) is rejected.

When `PUBLIC_URL` is an `https` URL it is the canonical OAuth issuer: metadata
uses it and every authorization redirect (success and error, for CIMD and DCR)
carries the RFC 9207 `iss` parameter, with
`authorization_response_iss_parameter_supported: true` advertised in
`/.well-known/oauth-authorization-server`. Without an https `PUBLIC_URL`,
metadata derives the issuer from the request origin and no `iss` is emitted.
RFC 8707 `resource` indicators are not implemented yet (deferred); tokens remain
scoped per user and server rather than per audience.

## Surfaces outside `/v1`

The route table covers every `/v1` endpoint. The remaining surfaces have an
explicit policy:

| Surface | Policy |
| --- | --- |
| `POST /mcp` | Any valid token; each tool re-enters a `/v1` route whose scope applies (and `devicesdk_docs_search` checks `read` locally). |
| `GET`/`DELETE /mcp` | 405 without credentials (stateless server). |
| `GET`/`POST /cli/auth`, `GET`/`POST /oauth/authorize` | **Dashboard session only.** These pages mint CLI tokens (admin) and OAuth tokens, so a Bearer API/OAuth/CLI/firmware token is refused with `403 session_required`; a browser without a session is redirected to the dashboard login. |
| `POST /oauth/register`, `POST /oauth/token`, `/.well-known/*` | Public per the OAuth spec (rate-limited where they allocate state). `/oauth/register` is DCR (RFC 7591), deprecated by MCP 2026-07-28 but still supported alongside CIMD. |
| `/health`, `/ready`, `/api-docs`, `/redocs`, `/openapi.*`, SPA shell | Public, read-only; no account data. |

## Creating a scoped API token

The dashboard's **Tokens** page lets you tick the scopes (read + write are
pre-selected; `hardware` and `admin` are called out because they are more
powerful). The API is the same choice:

```bash
curl -X POST https://devicesdk.local:8080/v1/tokens \
  -H "Authorization: Bearer $SESSION_OR_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"description": "ci", "scopes": ["read", "write"]}'
```

The response returns the raw token once; the list endpoint shows the scopes of
every token (`scopes: ["read", "write"]`). Creating a token requires `admin`.

## Denied requests

A request whose token lacks the required scope returns `403` with an actionable
body and a `WWW-Authenticate` header (RFC 6750) so MCP and OAuth clients can
react:

```http
HTTP/1.1 403 Forbidden
WWW-Authenticate: Bearer error="insufficient_scope", error_description="This token lacks the hardware scope.", scope="hardware", resource_metadata="https://devicesdk.local:8080/.well-known/oauth-protected-resource"
```

```json
{
  "success": false,
  "error": "This request needs the `hardware` scope.",
  "code": "insufficient_scope",
  "required": ["hardware"],
  "granted": ["read", "write"],
  "hint": "This token has the scopes [read, write] but this action needs `hardware`. Create a new API token with the `hardware` scope on the dashboard's Tokens page, run `devicesdk login` (CLI tokens are admin), or, for MCP, restart the OAuth flow and grant `hardware` on the consent screen.",
  "docs": "https://docs.devicesdk.com/errors/insufficient_scope/"
}
```

MCP tools surface the same body as the tool result text with `isError: true`,
so an agent can read the hint and mint a broader token or ask its user.

## Upgrading from token-less versions

There is no legacy path. Every token issued before scopes existed (dashboard API
tokens, CLI tokens, OAuth access tokens and pending authorization codes) was
deleted by the scopes migration:

- Recreate API tokens on the dashboard's **Tokens** page, choosing scopes.
- Run `devicesdk login` again for the CLI.
- Reconnect MCP clients so they restart the OAuth flow.

Reusing an old raw value returns `401 invalid_token`. A token row that somehow
has no recorded scope is rejected with `401 token_scope_missing` and a hint;
it is never treated as `admin`.

## Related

- [Rate limits](../rate-limits/) - brute-force protection on auth endpoints.
- [Error: insufficient_scope](/errors/insufficient_scope/)
- [Error: token_scope_missing](/errors/token_scope_missing/)
