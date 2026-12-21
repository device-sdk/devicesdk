---
title: devicesdk env
description: Manage project-scoped environment variables from the CLI
sidebar:
  order: 999
---

`devicesdk env` manages project-scoped environment variables. Values are never returned by the API or printed by `env list` or `env set`; read them inside a device script with `await this.env.VARS.get("KEY")`. See the [environment variables guide](/concepts/env-vars/) for limits, naming rules and when changes take effect.

All subcommands accept `--json` and `-p, --project <id>` (overrides `devicesdk.ts`) plus `-c, --config <path>`.

## `env set`

Set one or more variables from `KEY=VALUE` pairs:

```bash
devicesdk env set DISCORD_WEBHOOK=https://discord.com/api/webhooks/... API_KEY=abc123
devicesdk env set API_KEY=abc123 --json
```

Mark variables as secret with `--secret` (encrypted at rest on the server), or
clear the flag with `--no-secret`:

```bash
devicesdk env set API_KEY=abc123 --secret
devicesdk env set API_KEY=new-value --no-secret
```

The flags apply to every variable in that call. Without either flag, new keys
are non-secret and existing keys keep their current secret state. The `--json`
output includes `projectId`, `count`, `keys` and `secretKeys` - never values.
If the server does not report `secret_keys`, `secretKeys` is `null` and human
output says the secret state is unknown instead of guessing; run `env list` to
check the current flags.

## `env list`

List variable keys with their `SECRET` flag and update time; values are never shown:

```bash
devicesdk env list
devicesdk env list --project my-project --json
```

`--json` returns `vars[]` with `key`, `updatedAt` and `secret` - never values.

## `env unset`

Remove one variable by key:

```bash
devicesdk env unset DISCORD_WEBHOOK
devicesdk env unset DISCORD_WEBHOOK --json
```

Changes are picked up by the device on the next reconnect or reboot; a deploy restarts connected devices and picks them up.

Values are always write-only: the CLI never prints or persists a stored value.
The dashboard's project settings and the REST API / MCP `devicesdk_env_set`
also accept the `secret` flag.

## Related

- [Environment variables](/concepts/env-vars/)
- [CLI command index](/cli/)
