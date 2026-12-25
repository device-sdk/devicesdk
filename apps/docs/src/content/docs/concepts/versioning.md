---
title: Script Versioning
description: Understanding deployment versions and rollback
sidebar:
  order: 999
---


## Version Model

Every deployment creates a new immutable version:

```
Version 1 → Version 2 → Version 3
  (v1.0)     (v1.1)      (v2.0)
```

Each version is:
- **Immutable** - Cannot be changed after creation
- **Timestamped** - Creation time recorded
- **Attributed** - Creator tracked
- **Described** - Optional deployment message

## Creating Versions

### Via CLI

```bash
devicesdk deploy --message "Add temperature sensor support"
```

This creates a new version with your message.

### Automatic Versioning

DeviceSDK automatically assigns version identifiers:
- Incrementing version numbers
- SHA-256 content hash
- Timestamp

## Deployment Process

When you deploy:

1. **Build** - Code compiled and bundled
2. **Upload** - Sent to your DeviceSDK server
3. **Validate** - Checked for errors
4. **Activate** - Stored as the new active version on the server
5. **Notify** - Connected devices are sent a reboot and pick up the new version on reconnect

Deployment typically completes in 10-30 seconds.

## Version Activation

### All Devices (Default)

All devices get the new version on their next reconnect:
```bash
devicesdk deploy
```

## Rollback

Need to revert to a previous version?

### Via CLI

```bash
# Activate the version created before the currently deployed one
devicesdk rollback sensor-1

# Activate a specific version
devicesdk rollback sensor-1 --version <version-id>
```

### Via Dashboard

1. Navigate to version history
2. Select previous version
3. Click "Rollback"
4. Confirm rollback

Devices reconnect and receive the previous version.

### Automatic

The server goes back by itself when a new version fails right after its deploy. A version is on
trial for its first minute on the device, and it fails when:

- it does not load, or it blocks its thread;
- its `onDeviceConnect` throws;
- its other handlers and timers throw three times.

The server activates the last version that ran for a minute without failing and restarts the
device. The device log, `devicesdk status` and the dashboard say which version failed and why, and
you get an [alert](/guides/alerts/). There is no rollback when no earlier version worked, and none
after the first minute.

The version that failed stays in the history. If the reason was the hardware, for example a sensor
that was not connected, deploy it again.

To turn it off for a device, use the switch in its Settings page, or:

```bash
curl -X PUT https://devicesdk.local:8080/v1/projects/home/devices/shed \
  -H "Authorization: Bearer $DEVICESDK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"auto_rollback": false}'
```

Script rollback is separate from firmware updates: `devicesdk rollback` changes
only the deployed script version on the current firmware. Signed OTA firmware
(8 MB ESP32 boards) has its own automatic rollback: a new image that is not
confirmed with `ota_commit` within about 10 minutes of boot returns to the
previous slot, and OTA never downgrades to an older build.

## CI/CD Integration

### GitHub Actions

```yaml
- name: Deploy
  env:
    DEVICESDK_TOKEN: ${{ secrets.DEVICESDK_TOKEN }}
  run: |
    VERSION=$(git describe --tags)
    npx @devicesdk/cli deploy --message "Release $VERSION"
```

## Version Limits

- **Maximum versions**: Last 10 versions per device
- **Retention**: Forever (unless deleted or expired after 10 new versions)
- **Script size**: 1 MB per version

## Next Steps

- [Platform Architecture](/concepts/architecture/) - System overview
- [CLI Deploy Command](/cli/deploy/) - Deployment options
- [Your First Device](/first-device/) - Build and deploy
