---
title: CLI Reference
description: Complete command-line interface reference for DeviceSDK
sidebar:
  order: 0
---


The `devicesdk` CLI is the main way to create projects, deploy scripts, flash firmware, and inspect devices.

## Command index

Every command and subcommand supports `--json` (or `DEVICESDK_OUTPUT=json` for
the whole session); see [Machine-readable output](#machine-readable-output).
Group commands (`env`, `backup`, `ota`, `tls`) have no action of their own -
run one of their subcommands.

### Authentication and projects

| Command | Description | `--json` | Reference |
|---|---|---|---|
| `devicesdk login` | Authenticate against a self-hosted server (mDNS discovery, or `--host <url>`) | Sim (`--json`) | [login](/cli/login/) |
| `devicesdk logout` | Remove the stored host and tokens | Sim (`--json`) | [logout](/cli/login/#logout) |
| `devicesdk whoami` | Show the authenticated user | Sim (`--json`) | [whoami](/cli/login/#whoami) |
| `devicesdk init [project-id]` | Scaffold a project (`devicesdk.ts`, sample device, `AGENTS.md`, `.mcp.json`, `opencode.json`; `--json` needs explicit id and `--yes`; `--no-git`/`--no-install` skip side effects) | Sim (`--json`) | [init](/cli/init/) |

### Develop, deploy and inspect

| Command | Description | `--json` | Reference |
|---|---|---|---|
| `devicesdk dev` | Run the local simulator and dev server with live reload | Sim (`--json`) | [dev](/cli/dev/) |
| `devicesdk build` | Bundle device entrypoints into `.devicesdk/build/` and regenerate `devicesdk-env.d.ts` | Sim (`--json`) | [build](/cli/build/) |
| `devicesdk test [device]` | Typecheck and run scripts in the headless harness (smoke or scenario, no hardware) | Sim (`--json`) | [test](/cli/test/) |
| `devicesdk deploy` | Typecheck, upload and activate a script version | Sim (`--json`) | [deploy](/cli/deploy/) |
| `devicesdk rollback <device>` | Activate the previous or a specific (`--version <id>`) deployed script version | Sim (`--json`) | [rollback](/cli/deploy/#rollback) |
| `devicesdk logs [project-id] [device-id]` | View or tail persisted device logs (`--tail`, `--level`, `-n`) | Sim (`--json`) | [logs](/cli/logs/) |
| `devicesdk flash <device-id>` | Download and flash Pico or ESP32 firmware, patching config/trust slots | Sim (`--json`) | [flash](/cli/flash/) |
| `devicesdk status` | Live connection status for the devices in a project | Sim (`--json`) | [status](/cli/status/) |
| `devicesdk state [device-id] [entity]` | Read last-known entity values, history or a live tail | Sim (`--json`) | [state](/cli/state/) |
| `devicesdk inspect <device-id>` | Interactive hardware command REPL (or non-interactive with `--json --command`) | Sim (`--json`) | [inspect](/cli/inspect/) |

### Environment variables

| Command | Description | `--json` | Reference |
|---|---|---|---|
| `devicesdk call <device> <method> [args...]` | Call a public method of the deployed script | Sim (`--json`) | [actions](/guides/actions/#from-the-cli) |
| `devicesdk wifi <device>` | Show the network an ESP32 opens to change its Wi-Fi settings | Sim (`--json`) | [Wi-Fi setup](/guides/wifi-setup/) |
| `devicesdk webhook` | Manage signed webhooks that call a device method | Subcomandos (`--json`) | [webhooks](/guides/actions/#webhooks) |
| `devicesdk webhook create <device> <method>` | Create a webhook; prints its URL and secret once | Sim (`--json`) | [webhooks](/guides/actions/#webhooks) |
| `devicesdk webhook list <device>` | List a device's webhooks (never secrets) | Sim (`--json`) | [webhooks](/guides/actions/#webhooks) |
| `devicesdk webhook delete <device> <webhook-id>` | Delete a webhook | Sim (`--json`) | [webhooks](/guides/actions/#webhooks) |
| `devicesdk env` | Manage project-scoped environment variables (values are never returned) | Subcomandos (`--json`) | [env](/cli/env/) |
| `devicesdk env set <pairs...>` | Set one or more `KEY=VALUE` variables (`--secret` / `--no-secret`) | Sim (`--json`) | [env set](/cli/env/#env-set) |
| `devicesdk env list` | List variable keys and secret flags for the project (never values) | Sim (`--json`) | [env list](/cli/env/#env-list) |
| `devicesdk env unset <key>` | Remove a project environment variable | Sim (`--json`) | [env unset](/cli/env/#env-unset) |

### Backups

| Command | Description | `--json` | Reference |
|---|---|---|---|
| `devicesdk backup` | Full server backup commands; restore is offline on the server host (`bun run restore`) | Subcomandos (`--json`) | [backup](/cli/backup/) |
| `devicesdk backup create` | Create a server archive (optionally encrypted with `--passphrase-file`) | Sim (`--json`) | [backup create](/cli/backup/#backup-create) |
| `devicesdk backup run` | Run the daily backup and its copies now | Sim (`--json`) | [backup run](/cli/backup/#backup-run) |
| `devicesdk backup list` | List stored archives and their metadata | Sim (`--json`) | [backup list](/cli/backup/#backup-list) |
| `devicesdk backup download <id>` | Stream and SHA-256-verify one archive (`--out <path>`) | Sim (`--json`) | [backup download](/cli/backup/#backup-download) |
| `devicesdk backup verify <file>` | Verify an archive locally (manifest, checksums, passphrase) | Sim (`--json`) | [backup verify](/cli/backup/#backup-verify) |

### Signed OTA (ESP32 8 MB)

| Command | Description | `--json` | Reference |
|---|---|---|---|
| `devicesdk ota` | OTA signing keys, trust history, signed releases and install offers | Subcomandos (`--json`) | [ota](/cli/ota/) |
| `devicesdk ota keys` | List the active and standby signing public keys and `trust_seq` | Sim (`--json`) | [ota keys](/cli/ota/#ota-keys) |
| `devicesdk ota trust` | List signed `trust_update` history | Sim (`--json`) | [ota trust](/cli/ota/#ota-trust) |
| `devicesdk ota releases` | List signed OTA manifests | Sim (`--json`) | [ota releases](/cli/ota/#ota-releases) |
| `devicesdk ota sign <target>` | Sign the cached firmware release (admin, attestation required) | Sim (`--json`) | [ota sign](/cli/ota/#ota-sign) |
| `devicesdk ota export-standby` | Export the standby signing key once, encrypted (`--passphrase-file`, `--out`) | Sim (`--json`) | [ota export-standby](/cli/ota/#ota-export-standby) |
| `devicesdk ota update <project> [device]` | Update one device, or the whole project, to the newest signed release (dry run unless `--yes`; explicit `--build` is admin) | Sim (`--json`) | [ota update](/cli/ota/#ota-update) |
| `devicesdk ota status <project> [device]` | Show the firmware state of a project, or the latest OTA attempt for a device | Sim (`--json`) | [ota status](/cli/ota/#ota-status) |
| `devicesdk ota plan <project> <device>` | Validate and prepare an OTA install (`--confirm` sends the offer; explicit `--build` is admin) | Sim (`--json`) | [ota plan](/cli/ota/#ota-plan) |

### TLS identity and CA

| Command | Description | `--json` | Reference |
|---|---|---|---|
| `devicesdk tls` | Inspect the server TLS identity, verify/pin its CA (TOFU) and export the standby CA | Subcomandos (`--json`) | [tls](/cli/tls/) |
| `devicesdk tls status` | Verify the chain, show TLS status/SANs/fingerprint and pin the CA (`--insecure` skips pin comparison) | Sim (`--json`) | [tls status](/cli/tls/#tls-status) |
| `devicesdk tls fingerprint` | Print the verified server CA fingerprint (and pin it) | Sim (`--json`) | [tls fingerprint](/cli/tls/#tls-fingerprint) |
| `devicesdk tls export-standby` | Export the standby CA private key once, encrypted (`--passphrase-file`, `--out`) | Sim (`--json`) | [tls export-standby](/cli/tls/#tls-export-standby) |
| `devicesdk tls confirm-standby` | Confirm a written standby CA export (`--file`, `--passphrase-file`) | Sim (`--json`) | [tls confirm-standby](/cli/tls/#tls-confirm-standby) |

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

