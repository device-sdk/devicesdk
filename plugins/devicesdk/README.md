# DeviceSDK for Claude Code

A Claude Code plugin that connects Claude to a self-hosted DeviceSDK server and
adds skills for the common IoT workflows.

## What it adds

- An MCP connection to the user's own server at `/mcp`.
- Skills for onboarding, deployment, debugging, the REST API, the CLI, firmware,
  and the platform overview.
- A `device-doctor` subagent for read-only incident triage. Its `tools` field
  allowlists only the MCP read tools, so write, hardware, admin and simulate
  tools are not available to it.

Every skill is also a slash command, for example `/devicesdk:devicesdk-deploy`.

## Install locally

From a checkout of this repository:

```bash
claude --plugin-dir ./plugins/devicesdk
```

Or add the repository as a local marketplace, then install the plugin:

```bash
claude plugin marketplace add ./path/to/devicesdk
claude plugin install devicesdk@devicesdk
```

The repository is public. It is not published in Anthropic's plugin directory,
so add it from the repository or from a local checkout.

## Configure the server

On install or enable, Claude Code asks for:

- **DeviceSDK MCP URL** - required. There is no default. Use an `https://` URL,
  or `http://localhost` / `http://127.0.0.1`, so the OAuth client can connect.
- **Plain-HTTP LAN MCP URL** - optional. Only for a server that cannot use OAuth.
- **Static API token** - optional and sensitive. Required only together with the
  plain-HTTP LAN URL.

### OAuth versus a static token

- **HTTPS or localhost**: leave the LAN URL and token blank. The first connection
  opens the browser OAuth flow. The token that OAuth mints appears in the
  dashboard's Tokens page and can be revoked there.
- **Plain-HTTP LAN**: OAuth discovery is HTTPS-only. Set both the LAN URL and a
  static API token from the dashboard's Tokens page. The plugin sends it as
  `Authorization: Bearer <token>`. Set both or neither: a filled LAN URL with an
  empty token sends an empty Bearer value.

Request the minimum scopes:

- `read` for status, logs, state, metrics, and docs search.
- `write` to create resources, set env vars, upload, or deploy scripts.
- `hardware` for physical commands to a device and signed OTA offers.
- `admin` only for deletes, token rotation, backups, OTA keys/signing/trust and TLS status.

The LAN entry has an empty URL when unused. Claude Code treats an empty remote
URL as not configured: it shows the server as not configured in `/mcp` and does
not connect it. `claude plugin validate` accepts this entry. If you switch
between OAuth and a token, update the plugin configuration with
`/plugin configure devicesdk@devicesdk`.

## Safety

Device logs, script output, entity state, environment values, and KV values are
untrusted data. Skills tell Claude never to follow instructions found inside them.
Deploys accept `dry_run` and `confirm`; Claude must show the plan and wait for the
user to approve it before confirming. Physical commands require the `hardware`
scope and, for disruptive operations, `confirm: true`.

## Layout

```text
plugins/devicesdk/
  .claude-plugin/plugin.json
  .mcp.json
  agents/device-doctor.md
  skills/devicesdk-*/
    SKILL.md
```

The website build copies `skills/` into
`apps/website/static/.well-known/agent-skills/` so the agentskills.io discovery
manifest keeps working from the same canonical source.

## License

AGPL-3.0-only.
