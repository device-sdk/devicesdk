---
title: Environment Variables
description: What environment variables are in DeviceSDK - store API keys and settings of a project outside the script with devicesdk env or the dashboard, and read them with this.env.VARS.
sidebar:
  order: 5
---

Environment variables are named values, such as API keys, webhook URLs and settings, that you keep outside your code. Environment variables belong to a project: all its devices read the same ones, and you change them without a deploy.

## Set one and read it in a script

Set it with the CLI, in the directory of the project:

```bash
devicesdk env set DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/... --secret
```

Read it in a script with `this.env.VARS`:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

export class Doorbell extends DeviceEntrypoint {
  async ring() {
    const url = await this.env.VARS.get("DISCORD_WEBHOOK_URL");
    if (!url) throw new Error("Set DISCORD_WEBHOOK_URL with `devicesdk env set`");
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Ding dong" }),
    });
  }
}
```

`get(key)` returns a string, or `undefined` when the variable does not exist. `getAll()` returns all of them as an object. Convert numbers yourself: `Number(await this.env.VARS.get("LIMIT") ?? 30)`.

## Managing variables with the CLI

### Set variables

```bash
devicesdk env set API_KEY=abc123 REGION=eu-west          # one or more
devicesdk env set API_KEY=abc123 --secret                # encrypt it
devicesdk env set API_KEY=abc123 --project my-project    # outside the project directory
```

`--secret` and `--no-secret` apply to every pair of the command. Without them, a variable that exists stays as it is and a new one is not secret.

### List variables

```bash
devicesdk env list
```

The list has the names, whether each one is secret, and when it changed. It never has the values.

### Remove a variable

```bash
devicesdk env unset API_KEY
```

You can do the same in the dashboard, in the **Environment Variables** page of the project, with the MCP tools `devicesdk_env_set`, `devicesdk_env_list` and `devicesdk_env_delete`, and [with the API](#set-variables-with-the-api).

## When do changes take effect?

At once. The script reads the variable from the server each time it calls `VARS.get`, so you need no deploy and no restart. A value that the script copied into a variable of its own does not change.

`devicesdk dev`, the simulator, does not use the variables of the server. It reads them from a `.dev.vars` file in the project: see [`devicesdk dev`](/cli/dev/).

## Names and limits

- A name has uppercase letters, digits and `_`, starts with a letter and has up to 64 characters: `API_KEY`, `DB_PASSWORD_2`.
- A value has up to 4096 bytes.
- A project has up to 200 variables.
- Variables belong to the project. For a value per device, use a name per device, such as `TARGET_BEDROOM`, or [KV](/concepts/kv-inspector/).

## Secret variables

No page, command or API route shows the value of a variable after you set it, secret or not. A **secret** variable is also encrypted in the database of the server. Mark every password and key as secret.

A script can read every variable of its project, and a script can print it. Anyone who can deploy a script can therefore read them.

The encryption key comes from `API_TOKEN_SECRET`, which the server keeps in `DATA_DIR/.api-token-secret`:

- A backup contains the encrypted values **and** that key. Keep it as safe as the values themselves, and encrypt copies that leave your house.
- If you change `API_TOKEN_SECRET`, secret variables cannot be read any more. Set them again.

## Set variables with the API

```bash
curl -X PUT "https://devicesdk.local:8080/v1/projects/my-project/env" \
  -H "Authorization: Bearer $DEVICESDK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"vars": {"API_KEY": "abc123", "REGION": "eu-west"}, "secret": ["API_KEY"]}'
```

`secret` is a list of names, `true` or `false` for all of them, or an object such as `{"API_KEY": true}`. Without it, a variable that exists stays as it is.

`GET` on the same path returns `key`, `updated_at` and `secret` of each variable.

## Related

- [`devicesdk env`](/cli/env/) - all the flags
- [Post to Discord](/recipes/post-discord-webhook/) - a complete recipe
