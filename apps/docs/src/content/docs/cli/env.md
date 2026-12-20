---
title: devicesdk env
description: Manage project-scoped environment variables from the CLI
sidebar:
  order: 999
---

`devicesdk env` manages project-scoped environment variables. Values are never returned by the API or printed by `env list`; read them inside a device script with `await this.env.VARS.get("KEY")`. See the [environment variables guide](/concepts/env-vars/) for limits, naming rules and when changes take effect.

All subcommands accept `--json` and `-p, --project <id>` (overrides `devicesdk.ts`) plus `-c, --config <path>`.

## `env set`

Set one or more variables from `KEY=VALUE` pairs:

```bash
devicesdk env set DISCORD_WEBHOOK=https://discord.com/api/webhooks/... API_KEY=abc123
devicesdk env set API_KEY=abc123 --json
```

## `env list`

List variable keys with their update time; values are never shown:

```bash
devicesdk env list
devicesdk env list --project my-project --json
```

## `env unset`

Remove one variable by key:

```bash
devicesdk env unset DISCORD_WEBHOOK
devicesdk env unset DISCORD_WEBHOOK --json
```

Changes are picked up by the device on the next reconnect or reboot; a deploy restarts connected devices and picks them up.

Values are always write-only: the CLI never prints or persists a stored value.
To mark a key as secret, use the dashboard's project settings or the REST API /
MCP `devicesdk_env_set` with the `secret` flag; the CLI `env` commands send the
plain `{ vars }` payload and preserve an existing secret flag on update.

## Related

- [Environment variables](/concepts/env-vars/)
- [CLI command index](/cli/)
