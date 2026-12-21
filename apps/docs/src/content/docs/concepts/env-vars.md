---
title: Environment Variables
description: Store secrets and configuration outside your device script source code
sidebar:
  order: 999
---


Environment variables let you store secrets - API keys, webhook URLs, credentials - at the project level and access them from device scripts at runtime. Variables are never stored in your source code or script bundles.

## Why use environment variables?

Without environment variables, secrets end up hardcoded in your source:

```typescript
// ❌ Secret in source code - visible in version history
const DISCORD_WEBHOOK_URL = "https://discord.com/api/webhooks/YOUR_WEBHOOK_URL";
```

With environment variables:

```typescript
// ✅ Secret stored securely, not in source
const webhookUrl = await this.env.VARS.get("DISCORD_WEBHOOK_URL");
```

Benefits:
- Rotate credentials without redeploying your script
- Share a secret across multiple devices in the same project
- Keep secrets out of version control and script storage

## Managing variables with the CLI

### Set variables

```bash
# Set a single variable
devicesdk env set DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...

# Set multiple variables at once
devicesdk env set API_KEY=abc123 REGION=us-east-1

# Target a specific project
devicesdk env set API_KEY=abc123 --project my-project

# Mark secrets (encrypted at rest) or clear the flag
devicesdk env set API_KEY=abc123 --secret
devicesdk env set API_KEY=abc123 --no-secret
```

`--secret` and `--no-secret` apply to every pair in the call. Without either
flag, existing keys keep their current secret state and new keys are
non-secret.

**Key naming rules:**
- Uppercase letters, digits, and underscores only
- Must start with a letter
- Maximum 64 characters
- Examples: `API_KEY`, `WEBHOOK_URL`, `DB_PASSWORD_2`

**Value limits:**
- Maximum 4096 bytes per value (UTF-8 encoded)
- Maximum 50 variables per project

### List variables

```bash
devicesdk env list

# Output:
# KEY                   SECRET  UPDATED AT
# ─────────────────────────────────────────────────
# DISCORD_WEBHOOK_URL   yes     2024-01-15 10:23:00
# API_KEY               no      2024-01-10 09:00:00
```

Values are never shown in list output. Access them only from within device scripts.

### Remove a variable

```bash
devicesdk env unset DISCORD_WEBHOOK_URL
```

## Accessing variables in device scripts

Variables are available via `this.env.VARS` inside any device class:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

export class MySensor extends DeviceEntrypoint {
  async onDeviceConnect() {
    // Get a single variable
    const apiKey = await this.env.VARS.get("API_KEY");

    // Get all variables as a key-value object
    const allVars = await this.env.VARS.getAll();
  }
}
```

`get(key)` returns `string | undefined` - always check for `undefined` before using the value.

## When do changes take effect?

Environment variables are injected once when the device session is created on the server. Changes take effect on the **next device reconnect or reboot**.

Running `devicesdk deploy` triggers a reboot, so a deploy automatically picks up any new or updated variables.

To update variables without redeploying your script, update them with the CLI and then power-cycle your device or use `devicesdk deploy` to trigger a reboot.

## Secret variables

Mark a variable as **secret** when setting it: the server stores its value
encrypted at rest (AES-256-GCM), never returns it in clear, and the dashboard
shows only a masked marker and a `Secret` badge. Device scripts still read the
real value through `this.env.VARS`.

```bash
# From the CLI: --secret marks every pair in the call as secret
# (--no-secret clears it; omitting both keeps the existing state)
devicesdk env set API_KEY=abc123 --secret

# With the REST API (or the devicesdk_env_set MCP tool), pass the `secret` flag
# alongside `vars`: an array of keys, a boolean for all vars in the call, or a
# per-key object such as {"API_KEY": true}. Updating a key without the flag
# preserves its existing secret state.
curl -X PUT "$HOST/v1/projects/my-project/env" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"vars":{"API_KEY":"abc123","REGION":"eu-west"},"secret":["API_KEY"]}'
```

`GET /v1/projects/:projectId/env` returns only `key`, `updated_at` and
`secret`; values are never part of any response (secret or not). The same
applies to MCP, CLI `--json` output coming from the server, and server logs.
CLI `env list` shows a `SECRET` column with `yes`/`no`.

The dashboard's project **Settings** tab has an Environment Variables panel to
create, update and delete keys; it transmits values write-only and never
renders them.

Secret values are encrypted with an HKDF-SHA256 key derived from the server's
`API_TOKEN_SECRET` (persisted in `DATA_DIR/.api-token-secret`), with the
project and variable key bound as AES-GCM associated data. Backups carry the
encrypted database **and** that secret file - the key material needed to
decrypt the ciphertexts - so a restore keeps secrets usable. The archive does
not contain the plaintext values, but it does contain everything needed to
recover them: treat every backup as sensitive and keep off-site copies
encrypted with a passphrase. Rotating `API_TOKEN_SECRET` therefore invalidates
existing secret env values too - set them again after rotating.

## Security notes

- Variable **values are never returned** by the list API - they are only accessible inside the device script running on the server.
- Secret values are encrypted at rest; backups contain ciphertext only, but also the server secret file that can decrypt them, so protect the archive like any other credential store.
- Variables are stored at the project level; all devices in a project share the same set of variables.
- Device-level overrides (different values per device) are not supported in the current version.
