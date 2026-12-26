---
title: CLI Reference
description: "All devicesdk CLI commands in one table, plus installation, global options, environment variables, the --json output format and the exit codes"
sidebar:
  order: 0
---

The `devicesdk` CLI creates projects, tests and deploys scripts, flashes boards and manages your server from a terminal.

## Installation

The CLI needs Node.js 22 or later.

```bash
npm install -g @devicesdk/cli
devicesdk --version
```

To run it without installing, put `npx @devicesdk/cli` in place of `devicesdk`. Projects created with [`devicesdk init`](/cli/init/) already have the CLI as a dev dependency, so `npx devicesdk <command>` works inside them.

Then log in to your server once:

```bash
devicesdk login --host https://devicesdk.local:8080
```

The server uses its own certificate authority, so Node.js must trust it first: see [Log in for the first time](/cli/login/#log-in-for-the-first-time).

## Command index

Every command accepts `--json`; see [Machine-readable output](#machine-readable-output).
Group commands (`env`, `webhook`, `backup`, `ota`, `tls`) do nothing on their own:
run one of their subcommands. `devicesdk <command> --help` prints the flags and
examples of any command.

### Authentication and projects

| Command | Description | `--json` | Reference |
|---|---|---|---|
| `devicesdk login` | Log in to your server and save its address (`--host <url>`) | Yes (`--json`) | [login](/cli/login/) |
| `devicesdk logout` | Remove the saved server address and tokens | Yes (`--json`) | [logout](/cli/login/#logout) |
| `devicesdk whoami` | Show which user you are logged in as | Yes (`--json`) | [whoami](/cli/login/#whoami) |
| `devicesdk init [project-id]` | Create a project: config, sample device, first test and files for coding agents | Yes (`--json`) | [init](/cli/init/) |

### Develop, deploy and inspect

| Command | Description | `--json` | Reference |
|---|---|---|---|
| `devicesdk dev` | Run your scripts in a local simulator that reloads on save | Yes (`--json`) | [dev](/cli/dev/) |
| `devicesdk build` | Typecheck and bundle the scripts into `.devicesdk/build/`, and regenerate `devicesdk-env.d.ts` | Yes (`--json`) | [build](/cli/build/) |
| `devicesdk test [device]` | Typecheck and run the scripts without hardware (smoke test or scenario) | Yes (`--json`) | [test](/cli/test/) |
| `devicesdk deploy` | Typecheck, bundle, upload and activate the scripts | Yes (`--json`) | [deploy](/cli/deploy/) |
| `devicesdk rollback <device>` | Go back to the previous script version, or to `--version <id>` | Yes (`--json`) | [rollback](/cli/deploy/#rollback) |
| `devicesdk logs [project-id] [device-id]` | Show or follow the logs of a device (`--tail`, `--level`, `-n`) | Yes (`--json`) | [logs](/cli/logs/) |
| `devicesdk flash <device-id>` | Download the firmware for a Pico or ESP32 and write it over USB | Yes (`--json`) | [flash](/cli/flash/) |
| `devicesdk status` | Show which devices are online, their versions and their last error | Yes (`--json`) | [status](/cli/status/) |
| `devicesdk state [device-id] [entity]` | Read the values a script publishes with `emitState`: latest, history or live | Yes (`--json`) | [state](/cli/state/) |
| `devicesdk inspect <device-id>` | Send hardware commands to a connected device, at a prompt or with `--json --command` | Yes (`--json`) | [inspect](/cli/inspect/) |

### Call a script, webhooks and Wi-Fi

| Command | Description | `--json` | Reference |
|---|---|---|---|
| `devicesdk call <device> <method> [args...]` | Call a public method of the deployed script | Yes (`--json`) | [actions](/guides/actions/#from-the-cli) |
| `devicesdk wifi <device>` | Show the network an ESP32 opens to change its Wi-Fi settings | Yes (`--json`) | [Wi-Fi setup](/guides/wifi-setup/) |
| `devicesdk webhook` | Manage signed webhooks that call a device method | Subcommands (`--json`) | [webhooks](/guides/actions/#webhooks) |
| `devicesdk webhook create <device> <method>` | Create a webhook; prints its URL and secret once | Yes (`--json`) | [webhooks](/guides/actions/#webhooks) |
| `devicesdk webhook list <device>` | List a device's webhooks (never secrets) | Yes (`--json`) | [webhooks](/guides/actions/#webhooks) |
| `devicesdk webhook delete <device> <webhook-id>` | Delete a webhook | Yes (`--json`) | [webhooks](/guides/actions/#webhooks) |

### Environment variables

| Command | Description | `--json` | Reference |
|---|---|---|---|
| `devicesdk env` | Manage project-scoped environment variables (values are never returned) | Subcommands (`--json`) | [env](/cli/env/) |
| `devicesdk env set <pairs...>` | Set one or more `KEY=VALUE` variables (`--secret` / `--no-secret`) | Yes (`--json`) | [env set](/cli/env/#env-set) |
| `devicesdk env list` | List variable keys and secret flags for the project (never values) | Yes (`--json`) | [env list](/cli/env/#env-list) |
| `devicesdk env unset <key>` | Remove a project environment variable | Yes (`--json`) | [env unset](/cli/env/#env-unset) |

### Backups

| Command | Description | `--json` | Reference |
|---|---|---|---|
| `devicesdk backup` | Back up the whole server; restoring runs on the server host | Subcommands (`--json`) | [backup](/cli/backup/) |
| `devicesdk backup create` | Create a server archive (optionally encrypted with `--passphrase-file`) | Yes (`--json`) | [backup create](/cli/backup/#backup-create) |
| `devicesdk backup run` | Run the daily backup and its copies now | Yes (`--json`) | [backup run](/cli/backup/#backup-run) |
| `devicesdk backup list` | List stored archives and their metadata | Yes (`--json`) | [backup list](/cli/backup/#backup-list) |
| `devicesdk backup download <id>` | Download one archive and check its SHA-256 (`--out <path>`) | Yes (`--json`) | [backup download](/cli/backup/#backup-download) |
| `devicesdk backup verify <file>` | Verify an archive locally (manifest, checksums, passphrase) | Yes (`--json`) | [backup verify](/cli/backup/#backup-verify) |

### Signed OTA (ESP32 8 MB)

| Command | Description | `--json` | Reference |
|---|---|---|---|
| `devicesdk ota` | Sign firmware releases and update devices over the network | Subcommands (`--json`) | [ota](/cli/ota/) |
| `devicesdk ota keys` | List the public signing keys of the server | Yes (`--json`) | [ota keys](/cli/ota/#ota-keys) |
| `devicesdk ota trust` | List the signed history of trusted keys | Yes (`--json`) | [ota trust](/cli/ota/#ota-trust) |
| `devicesdk ota releases` | List the signed firmware releases | Yes (`--json`) | [ota releases](/cli/ota/#ota-releases) |
| `devicesdk ota sign <target>` | Sign the firmware release the server has downloaded | Yes (`--json`) | [ota sign](/cli/ota/#ota-sign) |
| `devicesdk ota export-standby` | Export the standby signing key, encrypted (`--passphrase-file`, `--out`) | Yes (`--json`) | [ota export-standby](/cli/ota/#ota-export-standby) |
| `devicesdk ota update <project> [device]` | Update one device or the whole project (shows the plan unless `--yes`) | Yes (`--json`) | [ota update](/cli/ota/#ota-update) |
| `devicesdk ota status <project> [device]` | Show the firmware of every device in a project, or the last update of one device | Yes (`--json`) | [ota status](/cli/ota/#ota-status) |
| `devicesdk ota plan <project> <device>` | Check whether one device can be updated (`--confirm` sends the update) | Yes (`--json`) | [ota plan](/cli/ota/#ota-plan) |

### TLS identity and CA

| Command | Description | `--json` | Reference |
|---|---|---|---|
| `devicesdk tls` | Inspect the server's TLS identity and export the standby CA | Subcommands (`--json`) | [tls](/cli/tls/) |
| `devicesdk tls status` | Show the TLS state of the server and pin its CA (`--insecure` skips the pin check) | Yes (`--json`) | [tls status](/cli/tls/#tls-status) |
| `devicesdk tls fingerprint` | Print the fingerprint of the server's CA and pin it | Yes (`--json`) | [tls fingerprint](/cli/tls/#tls-fingerprint) |
| `devicesdk tls export-standby` | Export the standby CA private key, encrypted (`--passphrase-file`, `--out`) | Yes (`--json`) | [tls export-standby](/cli/tls/#tls-export-standby) |
| `devicesdk tls confirm-standby` | Confirm a standby CA export that was interrupted (`--file`, `--passphrase-file`) | Yes (`--json`) | [tls confirm-standby](/cli/tls/#tls-confirm-standby) |

## Which project and device a command uses

Commands that need a project read `projectId` from `devicesdk.ts`. The CLI looks for the file in the current directory and then in each parent, up to the first directory with a `.git` or a `package.json`.

- `-c, --config <path>` selects another file.
- `-p, --project <id>` selects a project without a config file, in the commands that have the flag. In `inspect` it only has the long form, `--project`.
- `logs` and `state` use the only device of the config when you don't name one.

## Environment variables

| Variable | Effect | Default |
|---|---|---|
| `DEVICESDK_API_URL` | Server URL. Wins over `--host` and over the saved address | not set |
| `DEVICESDK_TOKEN` | API token to use instead of the saved login, for CI | not set |
| `DEVICESDK_CONFIG` | Path of the config file, or of the directory that contains `devicesdk.ts`, when `--config` is not used | not set |
| `DEVICESDK_OUTPUT` | `json` turns on `--json` for every command | not set |
| `DEVICESDK_MDNS_HOSTNAME` | Name to look for on the network when no server is configured, without `.local` | `devicesdk` |
| `DEVICESDK_MDNS_PORT` | Port to use with a server found on the network | `8080` |
| `DEVICESDK_DEV_BLOCK_TIMEOUT_MS` | Same as `devicesdk dev --block-timeout` | `10000` |
| `NODE_EXTRA_CA_CERTS` | Node.js variable: path of the server's `ca.pem`, so HTTPS works. Set it before the command starts | not set |

## Machine-readable output

Add `--json` to a command, or set `DEVICESDK_OUTPUT=json`. The CLI then writes one JSON document per line to **stdout**, including errors, and prints no colors. The exit codes don't change.

### Envelope

A command that finishes writes one document. This is a success:

```json
{ "ok": true, "command": "deploy", "data": { "projectId": "greenhouse", "versions": [] } }
```

This is a failure:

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

| Field | Meaning |
|---|---|
| `command` | The command, with its subcommand: `deploy`, `env set` |
| `data` | The result. On a failure, only when part of the work was done, for example a `deploy` where some devices failed |
| `error.code` | Stable identifier to compare against. Codes from the server are in the [error reference](/errors/) |
| `error.message` | What went wrong, for people |
| `error.hint` | Optional: one sentence about how to fix it |
| `error.docs` | Optional: page about the error |
| `error.details` | Optional: structured data, for example the TypeScript errors of `build`, `deploy` and `test` |

### Events

Commands that take a while write one event per line. An event has an `event` field and no `ok` field:

```json
{ "event": "auth_url", "url": "https://devicesdk.local:8080/...", "code": "ABCD-1234" }
{ "event": "log", "entry": { "level": "info", "message": "hello" } }
```

| Command | Events | How it ends |
|---|---|---|
| `login` | `auth_url` | Envelope |
| `flash` | `project_created`, `device_created`, `firmware_download`, `flashing` | Envelope |
| `inspect` | `result` or `error` for each command | Envelope |
| `logs --tail` | `log` | `stopped` event |
| `state --tail` | `state`, `state_warning`, `state_session_error` | When you stop it, with no last event |
| `dev` | See [`dev` events](/cli/dev/#json-events) | `stopped` event |

`init --json` needs a project id and `--yes`, and `inspect --json` never asks for a confirmation.

### Exceptions

Skip the lines of stdout that are not JSON, and check the exit code. These commands don't follow the format completely:

- `flash --json` also prints a few lines of plain text while it writes the firmware.
- `tls export-standby` and `tls confirm-standby` print plain text when they succeed.
- Some argument errors of `ota` and `tls` are plain text on stderr.
- `backup download --out -` writes the archive to stdout, so don't combine it with `--json`.

## Exit codes

The exit codes are the same with and without `--json`:

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | General failure, for example a network error |
| `2` | Invalid argument or value |
| `3` | Not logged in: run `devicesdk login` |
| `4` | `devicesdk.ts` is missing or not valid |
| `5` | The typecheck or the build failed |
| `6` | A deploy, a flash or a request to a device failed |
| `7` | `devicesdk test` ran and a device failed |
