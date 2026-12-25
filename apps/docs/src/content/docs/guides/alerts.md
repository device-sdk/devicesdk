---
title: Alerts
description: Get a webhook or ntfy notification when a device goes offline, its script fails or a backup fails
sidebar:
  order: 998
---

The server can notify you when a device stays offline, when it comes back, and
when its script throws, or when the daily backup fails. Alerts are **off by default**: nothing leaves your
server until you configure a target.

## Configuration

Set at least one target on the server process and restart it:

| Variable | Default | Meaning |
|---|---|---|
| `ALERT_WEBHOOK_URL` | - | URL that receives a JSON `POST` per alert. |
| `ALERT_WEBHOOK_SECRET` | - | Signs webhook requests (see below). |
| `ALERT_NTFY_URL` | - | Full [ntfy](https://ntfy.sh) topic URL, e.g. `https://ntfy.sh/my-topic`. |
| `ALERT_NTFY_TOKEN` | - | Access token for a protected ntfy topic. |
| `ALERT_OFFLINE_DELAY_SECONDS` | `120` | How long a device must stay offline before it alerts. |
| `ALERT_ERROR_COOLDOWN_SECONDS` | `3600` | Minimum time between two script-error alerts of the same device. |

Topics on the public `ntfy.sh` server are readable by anyone who knows the
name: pick an unguessable one or host ntfy yourself. Alerts contain project and
device names and the script error text.

Send a test alert with an admin token. The response reports each target:

```bash
curl -X POST https://devicesdk.local:8080/v1/admin/alerts/test \
  -H "Authorization: Bearer $DEVICESDK_TOKEN"
```

## When an alert fires

- **Offline**: once per outage, after the delay. Deploy reboots and short Wi-Fi
  drops stay silent. A server restart neither loses nor repeats the alert. A
  device that loses power is only detected after up to 60 seconds of silence,
  and the delay starts then.
- **Back online**: only after an outage that alerted.
- **Script error**: a failing handler, cron, load or timer callback. Further
  errors of that device are dropped until the cooldown ends; all of them are
  still in the device logs.
- **Rollback**: a new script version failed right after its deploy and the server went back to the
  [previous one](/concepts/versioning/#automatic).
- **Backup failed**: the [daily backup](/guides/self-hosting/#daily-backup) or one of its copies
  failed. At most once a day while it keeps failing.

Failed deliveries are retried after 5 seconds, 30 seconds and 2 minutes for
network errors, `408`, `429` and `5xx`. Redirects are not followed.

## Mute a device

Turn on **Mute offline and script-error alerts** in the device's Settings tab,
or use the API:

```bash
curl -X PUT https://devicesdk.local:8080/v1/projects/home/devices/shed \
  -H "Authorization: Bearer $DEVICESDK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"alerts_muted": true}'
```

## Webhook payload

```json
{
  "event": "device.offline",
  "message": "Shed (home/shed) is offline since 2026-12-24T21:00:00.000Z",
  "at": "2026-12-24T21:02:00.000Z",
  "project": { "slug": "home", "name": "Home" },
  "device": { "slug": "shed", "name": "Shed" },
  "details": { "offline_since": "2026-12-24T21:00:00.000Z" }
}
```

| `event` | `details` |
|---|---|
| `device.offline` | `offline_since` |
| `device.online` | `offline_since`, `offline_seconds` |
| `device.script_error` | `kind` (`onMessage`, `onCron`, `load`, `async`, ...), `error` |
| `device.script_rolled_back` | `from_version_id`, `to_version_id`, `reason` |
| `server.backup_failed` | `error`; `project` and `device` are `null` |
| `test` | empty; `project` and `device` are `null` |

With `ALERT_WEBHOOK_SECRET` set, each request carries
`X-DeviceSDK-Signature: t=<unix seconds>,v1=<hex>`, an HMAC-SHA-256 of
`<t>.<raw body>`. Compare it in constant time and reject old timestamps.
