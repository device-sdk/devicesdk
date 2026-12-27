---
title: Authentication and token scopes
description: Accounts, API tokens, CLI, OAuth and device tokens of a DeviceSDK server - what the scopes read, write, hardware and admin allow, how to create a token, and what a 403 means.
sidebar:
  order: 8
---

Every request to the API needs a credential: a dashboard session or a **token** in `Authorization: Bearer <token>`. A token has **scopes**, which say what it may do. For a script or an agent of your own, [create an API token](#creating-a-scoped-api-token) with only the scopes it needs.

## Accounts

You sign in to the dashboard with an email and a password, stored on your server. Each account sees only its own projects and tokens, and the projects that other people [share](/guides/sharing/) with it.

Anyone who reaches the server can create an account, until you set `ALLOW_REGISTRATION=false`. The first account can always be created.

The oldest account owns the server. Only the owner can create, list and download [backups](/cli/backup/), because they contain the data of all accounts, and export the [standby keys](/guides/ota-signing/).

> Every account can deploy scripts, and [a script can do anything on the server](/guides/security/#script-trust-model). Give accounts only to people you trust with the whole server.

## Credentials and their scopes

| Credential | How it is created | Scopes |
| --- | --- | --- |
| Dashboard session | Signing in. Lasts 7 days | `admin` |
| CLI token (starts with `dsdk_`) | `devicesdk login` | `admin` |
| API token | **API Tokens** page of the dashboard, or `POST /v1/tokens` | You choose. `read` and `write` by default |
| OAuth token | An app, such as an [MCP client](/mcp/), asks and you approve it in the browser. Lasts 30 days | What you approve. `read` and `write` by default, never `admin` |
| Device token | Each firmware download, also by `devicesdk flash` | `device`: the connection of that one device |

## Scope reference

| Scope | Allows |
| --- | --- |
| `read` | Reading: projects, devices, status, logs, state, metrics, KV, scripts, and the names of environment variables |
| `write` | Creating and changing projects, devices, environment variables, KV and alerts; uploading and deploying scripts; calling methods of a script |
| `hardware` | Sending commands to a board, downloading firmware, updating firmware over Wi-Fi |
| `admin` | Everything, also: deleting projects and devices, managing tokens, webhooks, backups and keys, and the account |
| `device` | Only the connection of one board. You cannot give it to a token |

`write` is **not** a safe scope. A script that you deploy controls the board and runs on your server, so `write` means running code there. For something that only looks, use `read`.

## Creating a scoped API token

In the dashboard, open **API Tokens**, click **Create Token** and select the scopes. The token is shown **once**: copy it then.

With the API, using a token that has `admin`:

```bash
curl -X POST https://devicesdk.local:8080/v1/tokens \
  -H "Authorization: Bearer $DEVICESDK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"description": "monitoring", "scopes": ["read"]}'
```

Use the token in any request:

```bash
curl https://devicesdk.local:8080/v1/projects -H "Authorization: Bearer $DEVICESDK_TOKEN"
```

`curl` must trust the certificate of the server: add `--cacert` with a copy of `DATA_DIR/tls/ca.pem`. See [TLS with a pinned CA](/guides/self-hosting/#tls-with-a-pinned-ca).

The CLI uses the token in the environment variable `DEVICESDK_TOKEN` instead of a login, for example [in CI](/cli/login/#use-a-token-in-ci).

To revoke a token, delete it in the same page or with `DELETE /v1/tokens/:tokenId`. It stops working at once.

## Denied requests

- **`401`**: the credential is missing, wrong, expired or revoked. See [`missing_credentials`](/errors/missing_credentials/) and [`invalid_token`](/errors/invalid_token/).
- **`403 insufficient_scope`**: the token works, but lacks the scope. The answer says which one:

```json
{
  "success": false,
  "error": "This request needs the `hardware` scope.",
  "code": "insufficient_scope",
  "required": ["hardware"],
  "granted": ["read", "write"],
  "docs": "https://docs.devicesdk.com/errors/insufficient_scope/"
}
```

Create a token that has the scope. For an MCP client that uses OAuth, connect it again and approve the scope. MCP tools return the same information in their result.

- **`403 session_required`**: the page that approves a CLI login or an app needs a browser where you are signed in, not a token.
- **`403 insufficient_role`**: the project is [shared](/guides/sharing/) with you, but your role does not allow this. No token of yours changes that: ask the owner.
- **`404`** for something that exists: it belongs to another account.

## Device tokens

Each firmware download creates a new token for its device and puts it in the firmware. The token opens only the connection of that device.

- **Flashing again replaces it.** Another board that runs as the same device stops connecting.
- **`POST /v1/projects/:projectId/devices/:deviceId/token`** (`admin`) creates a new one, shows it once and closes the current connection. **`DELETE`** on the same path revokes it without a new one. After either, flash the board again.
- Deleting the device, the project or the account revokes it.

## OAuth requires HTTPS

Apps such as MCP clients can ask for access with OAuth. This works only over HTTPS, which is the default, or on `localhost`. On plain HTTP, the OAuth addresses answer `403 oauth_requires_https`, and there is no setting to change that. Use an API token there: see [MCP over the LAN](/guides/self-hosting/#mcp-over-the-lan).

## OAuth client registration and issuer identification

This section is for people who write an app that connects to DeviceSDK.

- The flow is an authorization code with PKCE. The metadata is at `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource`.
- A code is valid for 10 minutes and a token for 30 days. There are no refresh tokens.
- You can ask for `read`, `write` and `hardware`. Asking for `admin` fails with `invalid_scope`.
- A `403 insufficient_scope` has a `WWW-Authenticate` header with the missing scope (RFC 6750).
- When `PUBLIC_URL` is an `https` URL, it is the issuer, and redirects have the `iss` parameter (RFC 9207). Otherwise the issuer comes from the address of the request and there is no `iss`.
- Resource indicators (RFC 8707) are not supported: a token is for one user on one server.

A client registers in one of two ways:

- **Dynamic Client Registration** (RFC 7591): `POST /oauth/register`. Always on. Redirect addresses can be `https`, `http` on the local network, or the scheme of a native app. MCP 2026-07-28 deprecates it.
- **Client ID Metadata Documents**: the `client_id` is an `https` URL where the server reads the data of your app. Off by default.

### Turning on Client ID Metadata Documents

The person who runs the server sets [these variables](/guides/self-hosting/#environment-variables): `OAUTH_CIMD_ENABLED=true`, an `https` `PUBLIC_URL`, and `OAUTH_CIMD_ALLOWED_HOSTS` with the hosts to accept (exact names, `*.example.com` for subdomains, or `*`). The server refuses to start when one is missing, or when `HTTP_PROXY`, `HTTPS_PROXY` or `ALL_PROXY` is set, because it reads the documents without a proxy.

Rules for the document:

- The URL has a path, uses port 443 and a public IP address, and does not redirect. The server waits 5 seconds and reads up to 5,120 bytes.
- `client_id` in the document is the same URL, and the client is public, without a secret.
- `redirect_uris` are `https`, or `http` on `127.0.0.1` or `[::1]` with any port. `localhost` and schemes of native apps are refused.

The page where the user approves shows the host of the app and marks its name as not verified. If the document changes in between, the user has to approve again. The server respects `Cache-Control` of the document.

## Access outside /v1

| Path | Who |
| --- | --- |
| `POST /mcp` | Any API, CLI or OAuth token. Each tool needs the scope of what it does |
| `/cli/auth`, `/oauth/authorize` | Only a browser that is signed in |
| `/oauth/register`, `/oauth/token`, `/.well-known/*` | Everyone, as OAuth requires, with [rate limits](/concepts/rate-limits/) |
| `POST /v1/hooks/:webhookId` | Who has the [signature of the webhook](/guides/actions/#webhooks) |
| `/health`, `/ready`, `/api-docs`, the dashboard page itself | Everyone. No data of accounts |

## Related

- [Security](/guides/security/) - how to protect the server
- [Rate limits](/concepts/rate-limits/) - limits on login attempts and on agents
- [Error: insufficient_scope](/errors/insufficient_scope/)
- [Error: token_scope_missing](/errors/token_scope_missing/)
