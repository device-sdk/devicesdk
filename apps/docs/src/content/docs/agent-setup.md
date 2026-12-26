---
title: Agent setup
description: Connect Claude Code, OpenCode, Cursor or VS Code to the /mcp endpoint of your DeviceSDK server - config files, server certificate, OAuth or API token
sidebar:
  order: 30
---

Connect your AI coding agent to your own DeviceSDK server. You need the address
of the server and an account on it; there is nothing to install on the server.
What the agent can do afterwards is in [MCP server](/mcp/).

1. [Trust the certificate](#trust-the-certificate) of the server.
2. Add the server to your client: [Claude Code](#claude-code),
   [OpenCode](#opencode), [Cursor](#cursor) or [VS Code](#vs-code).
3. Sign in when the browser opens, or [use an API token](#use-an-api-token).
4. [Check that it works](#check-that-it-works).

> `devicesdk init` writes `.mcp.json` (Claude Code) and `opencode.json`
> (OpenCode) for a new project. With those, skip step 2.

The examples use `https://devicesdk.local:8080/mcp`. If your computer cannot
resolve `devicesdk.local`, use the IP address or the hostname of your server.

## Trust the certificate

The server creates its own certificate authority (CA), which your computer does
not know. Copy `tls/ca.pem` from the data directory of the server (`/data` in
Docker) over a channel you trust, such as SSH. Then start the client with it. For
clients that run on Node.js:

```bash
export NODE_EXTRA_CA_CERTS=/path/to/ca.pem
```

You do not need this if a reverse proxy with a public certificate is in front of
the server. How to check the copy is in
[TLS with a pinned CA](/guides/self-hosting/#tls-with-a-pinned-ca).

## Claude Code

```bash
claude mcp add --transport http devicesdk https://devicesdk.local:8080/mcp
```

Or install the [Claude Code plugin](/claude-code-plugin/), which also adds skills
for deploys and debugging.

## OpenCode

Add this to `opencode.json` in the project, or to
`~/.config/opencode/opencode.json` for all projects:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "devicesdk": {
        "type": "remote",
        "url": "https://devicesdk.local:8080/mcp"
      }
    }
  }
}
```

OpenCode 1 has no `servers` level: put `devicesdk` directly under `mcp`. To sign
in, run `/mcps` in OpenCode and select the server.

## Cursor

Add this to `.cursor/mcp.json` in the project, or to `~/.cursor/mcp.json` for all
projects:

```json
{
  "mcpServers": {
    "devicesdk": {
      "url": "https://devicesdk.local:8080/mcp"
    }
  }
}
```

## VS Code

Add this to `.vscode/mcp.json`. The first key is `servers`, not `mcpServers`:

```json
{
  "servers": {
    "devicesdk": {
      "type": "http",
      "url": "https://devicesdk.local:8080/mcp"
    }
  }
}
```

## Other clients

Any client that supports remote MCP servers over Streamable HTTP works. Give it
the URL and, if it cannot do OAuth, the `Authorization` header below.

## Use an API token

Use a token instead of the browser login for CI, for a computer without a
browser, for the `admin` scope, or for a development server on plain HTTP, where
OAuth does not work.

1. In the dashboard, open **API Tokens** and create a token.
2. Select only the scopes the agent needs:

   | Scope | Allows |
   | --- | --- |
   | `read` | Look at devices, logs, state, metrics and docs |
   | `write` | Create things, set variables, deploy and call scripts |
   | `hardware` | Send commands to a device and update its firmware |
   | `admin` | Everything, including deletes, tokens, webhooks and backups |

3. Put the token in an environment variable:

   ```bash
   export DEVICESDK_API_TOKEN=<your-token>
   ```

4. Send it as a header.

Claude Code:

```bash
claude mcp add --transport http devicesdk http://192.168.1.50:8080/mcp \
  --header "Authorization: Bearer $DEVICESDK_API_TOKEN"
```

Claude Code, in a project `.mcp.json`:

```json
{
  "mcpServers": {
    "devicesdk": {
      "type": "http",
      "url": "http://192.168.1.50:8080/mcp",
      "headers": { "Authorization": "Bearer ${DEVICESDK_API_TOKEN}" }
    }
  }
}
```

OpenCode:

```json
{
  "mcp": {
    "servers": {
      "devicesdk": {
        "type": "remote",
        "url": "http://192.168.1.50:8080/mcp",
        "oauth": false,
        "headers": { "Authorization": "Bearer {env:DEVICESDK_API_TOKEN}" }
      }
    }
  }
}
```

Cursor and VS Code also accept a `headers` object next to `url`.

> Do not write the token itself in a file that you commit.

## Check that it works

Ask the agent: "Call `devicesdk_whoami`". It must return your account.

| Result | Reason |
| --- | --- |
| Certificate error | The client does not [trust the certificate](#trust-the-certificate). |
| `401` | No token, or a wrong one. On plain HTTP you need an [API token](#use-an-api-token). |
| `403 insufficient_scope` | The token has no `read` scope. The error names the missing scope. |
| Timeout | Wrong address or port, or the name does not resolve. |

More problems are in [MCP server](/mcp/#troubleshooting).
