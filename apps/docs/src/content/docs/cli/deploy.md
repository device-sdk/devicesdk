---
title: devicesdk deploy
description: "Send device scripts to your server with devicesdk deploy, go back to an earlier version with devicesdk rollback, and deploy from GitHub Actions or GitLab CI"
sidebar:
  order: 999
---

`devicesdk deploy` sends the scripts of your project to your server. Connected devices restart with the new version within seconds. The scripts run on the server, so a deploy never needs a USB cable.

## Usage

```bash
devicesdk deploy
devicesdk deploy --device sensor-1 --message "Fix temperature drift"
devicesdk deploy --dry-run
```

You must be [logged in](/cli/login/), also for a dry run.

## Flags

| Flag | Description |
|---|---|
| `-d, --device <id>` | Deploy one device. Without it, all the devices of `devicesdk.ts` |
| `-m, --message <text>` | Note shown in the version history |
| `--dry-run` | Check and bundle, but don't upload |
| `-c, --config <path>` | Path of `devicesdk.ts` |
| `--skip-typecheck` | Don't check the types |
| `--json` | Print a [JSON document](/cli/#machine-readable-output) |

## What happens in a deploy

1. The CLI checks the types and bundles each script. A script can have up to 1 MB. If something fails here, nothing is uploaded and the exit code is `5`.
2. It uploads the scripts. It creates the project and the devices that don't exist.
3. The server saves each script as a new version and activates it, with the [alerts](/guides/alerts/#alerts-in-code) of `devicesdk.ts`.
4. Connected devices restart to load it. A device that is offline gets it when it connects.
5. The CLI uploads the [Home Assistant](/guides/home-assistant/) entities of the config, if there are any.

If the new version fails in its first minute, the server goes back to the last one that worked. See [automatic rollback](/concepts/versioning/#automatic).

Check the result:

```bash
devicesdk status
devicesdk logs sensor-1
```

## JSON output of deploy

```json
{
  "ok": true,
  "command": "deploy",
  "data": {
    "projectId": "greenhouse",
    "versions": [
      { "deviceId": "sensor-1", "versionId": "2f4c9a1e-...", "status": "updated", "deviceRebooted": true, "rebootReason": "...", "alerts": 1 }
    ]
  }
}
```

`status` is `created` for the first version of a device. `alerts` is how many alerts the version has. `data.entities` lists the uploaded Home Assistant entities, if there are any.

When only some devices fail, the exit code is `6`, `error.code` is `deploy_partial_failure`, and `data.versions` lists the devices that were deployed.

## Rollback

`devicesdk rollback <device>` activates an earlier version of the script, with its alerts. It uploads nothing, and a connected device restarts.

```bash
# The version before the current one
devicesdk rollback sensor-1

# A specific version, older or newer
devicesdk rollback sensor-1 --version 2f4c9a1e-0000-4000-8000-000000000000
```

| Flag | Description |
|---|---|
| `--version <id>` | Version to activate. Copy it from the **Versions** page in the dashboard |
| `-p, --project <id>` | Project, instead of the one in `devicesdk.ts` |
| `-c, --config <path>` | Path of `devicesdk.ts` |
| `--json` | Print `projectId`, `deviceId`, `versionId`, `previousVersionId`, `deployedAt`, `deviceRebooted` and `rebootReason` |

It fails with `no_previous_version` when there is nothing older, `no_current_version` when the device never got a script, and `version_not_found` when that version does not exist.

You can also activate a version on the **Versions** page. A rollback doesn't change the firmware of the board.

## Deploy from CI

The CI machine needs three things:

- **Access to your server.** A hosted runner can't reach a server in your home network. Use a self-hosted runner, a VPN or a reverse proxy.
- **A token** with the `read` and `write` scopes, from the **API Tokens** page of the dashboard.
- **Trust in the certificate.** If the server uses its own CA, save `ca.pem` as a file and point `NODE_EXTRA_CA_CERTS` to it.

The CLI also refuses a config that still has the sample Wi-Fi values.

### GitHub Actions

```yaml
name: Deploy
on:
  push:
    branches: [main]

jobs:
  deploy:
    runs-on: self-hosted
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - run: printf '%s' "$DEVICESDK_CA" > "$RUNNER_TEMP/ca.pem"
        env:
          DEVICESDK_CA: ${{ secrets.DEVICESDK_CA }}
      - run: npx devicesdk deploy --message "$GITHUB_SHA"
        env:
          DEVICESDK_API_URL: ${{ secrets.DEVICESDK_API_URL }}
          DEVICESDK_TOKEN: ${{ secrets.DEVICESDK_TOKEN }}
          NODE_EXTRA_CA_CERTS: ${{ runner.temp }}/ca.pem
```

`DEVICESDK_CA` is the content of `ca.pem`. Leave that step and `NODE_EXTRA_CA_CERTS` out if the server has a publicly trusted certificate.

### GitLab CI

Add `DEVICESDK_API_URL` and `DEVICESDK_TOKEN` as variables, and `NODE_EXTRA_CA_CERTS` as a variable of type File with the content of `ca.pem`.

```yaml
deploy:
  image: node:22
  script:
    - npm ci
    - npx devicesdk deploy --message "$CI_COMMIT_SHA"
  only:
    - main
```

## Problems

| Problem | What to do |
|---|---|
| Exit code `3` | Run `devicesdk login`, or create a new token |
| Exit code `4` | Correct `devicesdk.ts`. The message names the field. See [the devicesdk.ts file](/cli/init/#the-devicesdkts-file) |
| "Device not found" with `--device` | Run `devicesdk deploy` once without `--device`, or flash the device |
| Exit code `5` | Fix the type or build errors. `devicesdk build` shows them too |
| The device still runs the old version | Run `devicesdk status`. It may be offline, or the server may have gone back because the new version failed |

## Related

- [Versioning](/concepts/versioning/) - versions, activation and automatic rollback
- [`devicesdk test`](/cli/test/) - try a script before you deploy it
