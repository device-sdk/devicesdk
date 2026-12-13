---
title: CLI Reference
description: Complete command-line interface reference for DeviceSDK
sidebar:
  order: 0
---


The `devicesdk` CLI is the main way to create projects, deploy scripts, flash firmware, and inspect devices.

## Installation

Install the CLI via npm:

```bash
npm install -g @devicesdk/cli
```

Or use it directly with npx:

```bash
npx @devicesdk/cli [command]
```

## Authenticating

Run `devicesdk login` to authenticate against your self-hosted server - the CLI auto-discovers it via mDNS. Use `--host <url>` if mDNS isn't available on your network, you're using a custom `MDNS_HOSTNAME`, or the CLI runs on the same machine as the server. Credentials are stored in `~/.devicesdk/credentials.json`.

## Machine-readable output

Every command accepts `--json`, and `DEVICESDK_OUTPUT=json` enables it globally.
In JSON mode the CLI writes only JSON to **stdout** (human logging, colors and
spinners are off), so a caller can parse the stream line by line. Errors are
reported in the same stream, never on stderr, and the process exit code stays
the same as in human mode.

### Envelope

A command that runs to completion writes exactly one document:

```json
{ "ok": true, "command": "deploy", "data": { "projectId": "greenhouse", "versions": [] } }
```

```json
{
  "ok": false,
  "command": "env set",
  "error": {
    "code": "insufficient_scope",
    "message": "This request needs the `write` scope.",
    "hint": "Create an API token with the `write` scope on the dashboard's Tokens page.",
    "docs": "https://docs.devicesdk.com/errors/insufficient_scope/"
  }
}
```

- `command` is the command path (`deploy`, `env set`, `logs`).
- `error.code` is a stable identifier (`insufficient_scope`, `not_authenticated`,
  `device_offline`, `command_not_supported`, ...). API errors pass through the
  server's `code`, `hint` and `docs` unchanged.
- `error.hint` is one actionable sentence telling the caller how to unblock.
- `error.details` is optional, error-specific structured data (for example the
  TypeScript diagnostics from `build`/`deploy`/`test`).
- `data` is present on failure only for commands that partially succeeded (for
  example a batch `deploy` where some devices were published).

### Events (long-running commands)

`logs --tail`, `dev`, `flash`, `login`, and non-interactive `inspect` stream
newline-delimited JSON: one object per line, always with an `event` field.
Examples:

```json
{ "event": "log", "entry": { "id": "…", "level": "info", "message": "…" } }
{ "event": "auth_url", "url": "https://…?code=ABCD-1234", "code": "ABCD-1234" }
{ "event": "error", "error": { "code": "device_offline", "message": "…", "hint": "…" } }
```

`login --json` never opens a browser: it emits `auth_url` and keeps polling the
device-code flow. `dev --json` emits NDJSON events: `devices_loaded`,
`dev_started`, `file_changed`, `rebuilding`, `dev_reloaded`, `dev_log`,
`dev_state`, `dev_error`, `script_blocked`, `worker_restart`, and `stopped`.
`inspect --json` never prompts: pass `--command "gpio read 15"` (repeatable) or
pipe one command per line on stdin (`{"command": "temperature"}` objects are
also accepted), then read one `result`/`error` event per command and a final
envelope.

`init --json` is strict: it requires an explicit project id and `--yes`, so it
never guesses where to write files or runs `git init`/dependency installs
unasked.

### Exit codes

These values are a public contract and do not change between human and JSON
mode:

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | Generic failure (network, unexpected error) |
| `2` | Invalid argument or configuration value |
| `3` | Not authenticated - run `devicesdk login` |
| `4` | `devicesdk.ts` missing or invalid |
| `5` | Build failed (bundling or typecheck) |
| `6` | Deploy, flash, or device communication failed |
| `7` | `devicesdk test` failed (smoke or scenario) |

