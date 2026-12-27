---
title: Script Versioning
description: Every deploy of a device script is a saved version - how to list versions, roll back with devicesdk rollback or the dashboard, and when the server rolls back by itself.
sidebar:
  order: 5
---

Each deploy saves the script of a device as a new **version**. The device runs the current one, and you can go back to an earlier one at any time.

## Create a version

```bash
devicesdk deploy --message "Add the temperature sensor"
```

The message is optional and helps you find the version later. A deploy from the [dashboard editor](/guides/script-editor/) or an [AI agent](/mcp/) creates a version too.

The server checks the script, saves it and restarts the board, which connects again and runs it. A board that is offline gets the new version when it connects.

A version never changes. It has an ID, a date, the hash of its content, the message and the [alerts](/guides/alerts/#alerts-in-code) of `devicesdk.ts`. To see the versions of a device, open its **Versions** page, or use `GET /v1/projects/:projectId/devices/:deviceId/script/versions`.

## Rollback

A rollback makes an earlier version the current one and restarts the board. It takes a few seconds and does not change the versions themselves.

### Via CLI

```bash
# The version before the current one
devicesdk rollback garden-sensor

# A certain version
devicesdk rollback garden-sensor --version <version-id>
```

### Via Dashboard

1. Open the device and then **Versions**.
2. Click **Deploy this version** on the version that you want.
3. Confirm with **Deploy version**.

A rollback changes the script and the alerts that came with it. Your files, the alerts that you added by hand, KV data, environment variables and the firmware stay as they are, so the next `devicesdk deploy` sends the code of your files again.

### Automatic

The server goes back by itself when a new version fails right after its deploy. A version is on
trial for its first minute on the device, and it fails when:

- it does not load, or it blocks its thread;
- its `onDeviceConnect` throws;
- its other handlers and timers throw three times.

The server activates the last version that ran for a minute without failing and restarts the
device. The device log, `devicesdk status` and the dashboard say which version failed and why, and
you get an [alert](/guides/alerts/) if you configured them. There is no rollback when no earlier version worked, and none
after the first minute.

The version that failed stays in the list. If the reason was the hardware, for example a sensor
that was not connected, deploy it again.

To turn this off for a device, use **Automatic rollback** in its **Settings** page, or:

```bash
curl -X PUT https://devicesdk.local:8080/v1/projects/home/devices/shed \
  -H "Authorization: Bearer $DEVICESDK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"auto_rollback": false}'
```

## Deploy from CI

The CLI uses the token in `DEVICESDK_TOKEN` and the server in `DEVICESDK_API_URL`. The [API token](/concepts/auth/#creating-a-scoped-api-token) needs `read` and `write`. This is a step of GitHub Actions:

```yaml
- name: Deploy
  env:
    DEVICESDK_TOKEN: ${{ secrets.DEVICESDK_TOKEN }}
    DEVICESDK_API_URL: https://devicesdk.example.com
  run: npx @devicesdk/cli deploy --message "$GITHUB_SHA"
```

The runner must reach your server and trust its certificate. For a server that is only on your network, use a self-hosted runner there.

## Limits

- The server keeps the last **20** versions of each device and deletes older ones. It never deletes the current version, nor the last one that worked.
- A script can have up to 1 MiB.

## Firmware versions are separate

The firmware on the board has its own version, which a deploy does not change. See [Updating the firmware](/guides/updating-firmware/).

## Next steps

- [`devicesdk deploy`](/cli/deploy/) - all the flags
- [Test a script](/cli/test/) before you deploy it
- [Alerts](/guides/alerts/) - hear about a script that fails
