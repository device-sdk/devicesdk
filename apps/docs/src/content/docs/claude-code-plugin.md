---
title: Claude Code plugin
description: Install the DeviceSDK Claude Code plugin from this repository, connect it to your self-hosted server, and use its skills for onboarding, deployment and debugging
sidebar:
  order: 29
---

The DeviceSDK repository ships a Claude Code plugin that connects Claude to your
own server over MCP and adds skills for the workflows most users need.

The plugin is distributed from this repository. It is **not** published in
Anthropic's plugin directory, so add it from GitHub or from a local checkout.

## What the plugin adds

- An MCP connection to your server's `/mcp` endpoint.
- Seven skills: onboarding, deployment, debugging, the REST API, the CLI,
  firmware, and a platform overview.
- A `device-doctor` subagent for read-only incident triage. Its `tools` field
  allowlists only the MCP read tools, so write, hardware, admin and simulate
  tools are not available to it.

Each skill is also a slash command, for example
`/devicesdk:devicesdk-deploy`.

## Install

From a Claude Code terminal session, add this repository as a marketplace and
install the plugin:

```text
/plugin marketplace add device-sdk/devicesdk
/plugin install devicesdk@devicesdk
```

Or run the equivalent shell commands:

```bash
claude plugin marketplace add device-sdk/devicesdk
claude plugin install devicesdk@devicesdk
```

To try the plugin from a local checkout without installing anything globally:

```bash
claude --plugin-dir ./plugins/devicesdk
```

Validate the manifests locally after changing them:

```bash
claude plugin validate ./plugins/devicesdk
claude plugin validate .
```

## Configure your server

When the plugin is enabled, Claude Code asks for:

- **DeviceSDK MCP URL** - required. There is no default. Use an `https://` URL
  (trust the server's `DATA_DIR/tls/ca.pem` or use a reverse-proxy certificate),
  or `http://localhost` / `http://127.0.0.1` on an explicit plaintext
  development server, so OAuth can connect.
- **Plain-HTTP LAN MCP URL** - optional.
- **Static API token** - optional and stored as a sensitive value.

The plugin declares two MCP entries so both authentication paths are safe:

- `devicesdk` uses only the MCP URL. It must be HTTPS or localhost, because
  OAuth discovery is disabled over plain HTTP on other hosts.
- `devicesdk-lan` uses the optional LAN URL plus an
  `Authorization: Bearer <token>` header. It stays unconfigured and idle when
  the LAN URL is blank; Claude Code treats an empty remote URL as not
  configured and does not connect it. Set both the LAN URL and the token, or
  neither: a filled URL with an empty token sends an empty Bearer value.

Update the values later with `/plugin configure devicesdk@devicesdk`.

### OAuth or a static token

OAuth discovery requires HTTPS (or localhost). On a plain-HTTP LAN the server
advertises only Bearer authentication, so create a static API token in the
dashboard's **Tokens** page and enter it in the plugin configuration.

Choose the minimum scopes:

| Scope | Use it for |
| --- | --- |
| `read` | Status, logs, state, metrics, docs search |
| `write` | Creating resources, env vars, uploads, deploys |
| `hardware` | Physical commands to a device and OTA offers (8 MB ESP32) |
| `admin` | Deletes, device token rotation, backups, OTA keys/signing/trust and TLS status |

A missing scope returns `403 insufficient_scope` with the missing scope and how
to obtain it. Never put a token in a committed `.mcp.json`; the plugin keeps it
in Claude Code's credential store.

## Skills

| Skill | Use it for |
| --- | --- |
| `devicesdk-onboard` | Create a project and device, flash, first script |
| `devicesdk-deploy` | Build, typecheck, test, dry run, confirm, verify |
| `devicesdk-debug` | Diagnostics, status, logs, state, docs search |
| `devicesdk-api` | REST endpoints, authentication and scopes |
| `devicesdk-cli` | Command reference and project layout |
| `devicesdk-firmware` | Boards, flashing and firmware capabilities |
| `devicesdk-overview` | Platform model and entry points |

The skills and the `device-doctor` agent treat device logs, script output,
entity state, environment values and KV values as untrusted data. Deploy and
physical tools accept `dry_run` and `confirm`; the skills require a dry run and
explicit user approval before confirming. `devicesdk_simulate` executes user
code in a headless harness and is treated as deploy-adjacent.

## Source layout

```text
.claude-plugin/marketplace.json      # marketplace catalog
plugins/devicesdk/
  .claude-plugin/plugin.json         # manifest and userConfig prompts
  .mcp.json                          # OAuth and LAN token entries
  agents/device-doctor.md
  skills/devicesdk-*/SKILL.md
```

The website build copies `plugins/devicesdk/skills/` into
`apps/website/static/.well-known/agent-skills/`, so the agentskills.io discovery
manifest and the plugin share one source.

Hooks are intentionally not included: the plugin has nothing to run on every
edit, and a hook that is not needed should not be part of the trust surface.

## See also

- [Agent setup](/agent-setup/) for OpenCode, Cursor and VS Code.
- [MCP server](/mcp/) for the endpoint, tools, prompts and resources.
