---
title: devicesdk env
description: "Set, list and remove the environment variables of a project with devicesdk env set, env list and env unset, including encrypted secrets"
sidebar:
  order: 999
---

`devicesdk env` manages the environment variables of a project, such as API keys. All the devices of the project can read them with `await this.env.VARS.get("API_KEY")`. See [Environment variables](/concepts/env-vars/) for the limits.

No command shows a value again after you set it. A connected device gets a change when it reconnects or restarts; a deploy restarts it.

These flags work in the three subcommands:

| Flag | Description |
|---|---|
| `-p, --project <id>` | Project, instead of the one in `devicesdk.ts` |
| `-c, --config <path>` | Path of `devicesdk.ts` |
| `--json` | Print a [JSON document](/cli/#machine-readable-output) |

## `env set`

Set one or more variables:

```bash
devicesdk env set API_KEY=abc123 --secret
devicesdk env set TARGET=22 DEBUG=true
```

A name has capital letters, digits and `_`, starts with a letter, and has up to 64 characters.

`--secret` encrypts the values on the server, and `--no-secret` stops doing so. The flag applies to all the variables of the command. Without a flag, a new variable is not secret, and an existing one stays as it is.

With `--json`, `data` has `projectId`, `count`, `keys` and `secretKeys`, the names that are secret.

> The value stays in the history of your shell. For a sensitive value, use the dashboard.

## `env list`

List the names, whether each one is secret, and when it changed:

```bash
devicesdk env list
devicesdk env list --project greenhouse --json
```

With `--json`, `data` has `projectId` and `vars`, each with `key`, `updatedAt` and `secret`.

## `env unset`

Remove one variable:

```bash
devicesdk env unset API_KEY
```

With `--json`, `data` has `projectId`, `key` and `deleted`.

## Related

- [Environment variables](/concepts/env-vars/) - limits, secrets and use in a script
- [`.dev.vars`](/cli/dev/#environment-variables-in-the-simulator) - values for the simulator and the tests
