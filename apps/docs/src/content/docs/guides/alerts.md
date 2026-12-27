---
title: Alerts
description: Get a webhook or ntfy notification when a device goes offline, its script fails, a value crosses a limit or a backup fails - ALERT_* settings, rules by value in devicesdk.ts or by hand, payload and signature
sidebar:
  order: 998
---

The server can tell you when a device goes offline, when its script fails, when a [value crosses a limit](#alerts-by-value) or when the daily backup fails. It sends a notification to your phone with [ntfy](https://ntfy.sh), or a JSON request to a URL of yours.

Alerts are off until you choose where to send them.

## Set up alerts

1. Install the ntfy app on your phone and subscribe to a topic with a name that nobody can guess. On `ntfy.sh`, anyone who knows the name can read the messages, which contain device names and error texts. You can also run your own ntfy server.
2. Set the topic on the server and restart it:

   ```yaml
   environment:
     ALERT_NTFY_URL: https://ntfy.sh/my-devices-x7k2m9q4
   ```

3. Send a test with an `admin` token:

   ```bash
   curl -X POST https://devicesdk.local:8080/v1/admin/alerts/test \
     -H "Authorization: Bearer $DEVICESDK_TOKEN"
   ```

   ```json
   {
     "success": true,
     "result": {
       "deliveries": [{ "target": "ntfy", "ok": true, "status": 200, "error": null }]
     }
   }
   ```

   Without a target, the answer is `409` with the code `alerts_disabled`.

## Configuration

Environment variables of the server. Set `ALERT_NTFY_URL`, `ALERT_WEBHOOK_URL` or both.

| Variable | Default | Meaning |
|---|---|---|
| `ALERT_NTFY_URL` | - | URL of an ntfy topic, for example `https://ntfy.sh/my-topic`. |
| `ALERT_NTFY_TOKEN` | - | Access token, for a protected topic. |
| `ALERT_WEBHOOK_URL` | - | URL that receives a JSON `POST` for each alert. |
| `ALERT_WEBHOOK_SECRET` | - | [Signs](#webhook-signature) those requests. |
| `ALERT_OFFLINE_DELAY_SECONDS` | `120` | How long a device stays offline before the alert. Up to `604800` (a week). |
| `ALERT_ERROR_COOLDOWN_SECONDS` | `3600` | Shortest time between two script-error alerts of the same device. Up to `604800`. |

## When an alert fires

- **Offline**: once, after the device was offline for `ALERT_OFFLINE_DELAY_SECONDS`. The restart after a deploy and short Wi-Fi problems send nothing. When a device loses power, the server needs up to 60 seconds to notice, and the delay starts then. A device in [deep sleep](/guides/battery/) only counts as offline when it does not wake up in time.
- **Back online**: only after an offline alert.
- **Script error**: a method, a cron or a timer of the script failed, or the script does not load. More errors of the same device are not sent until the cooldown ends. They are all in the **Logs** page.
- **Rollback**: a new script version failed right after its deploy, and the server went back to the [previous one](/concepts/versioning/#automatic).
- **Value**: see [Alerts by value](#alerts-by-value).
- **Backup failed**: the [daily backup](/guides/self-hosting/#daily-backup) or one of its copies failed. At most once a day.

A restart of the server does not lose or repeat offline and value alerts.

If a target does not answer within 10 seconds, or answers `408`, `429` or `5xx`, the server tries again after 5 seconds, 30 seconds and 2 minutes. It does not follow redirects.

## Alerts by value

Get an alert when a value crosses a limit, for example when it is above 30 degrees for 5 minutes. The script only sends the value with [`emitState`](/concepts/emit-state/). You can keep the alerts [in your code](#alerts-in-code), or add them on the **Alerts** page of the device, with the API or with [MCP](/mcp/).

### Alerts in code

Put the alerts of a device in `devicesdk.ts`, next to its script:

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "home",
  devices: {
    shed: {
      main: "./src/devices/shed.ts",
      className: "Shed",
      deviceType: "esp32",
      wifi: { ssid: "MyNetwork", password: "my-password" },
      alerts: [
        { name: "Shed too hot", entity_id: "temperature", condition: "above", value: 30, for_seconds: 300 },
        { entity_id: "door", condition: "equals", value: "open", for_seconds: 600 },
      ],
    },
  },
});
```

`devicesdk deploy` sends them with the script, and they belong to that version:

- An alert that you change or remove in the file changes or goes away with the next deploy. One that did not change keeps its state, so you do not get it again.
- A [rollback](/concepts/versioning/#rollback), also an automatic one, brings back the alerts of the earlier version.
- The alerts that you added by hand stay. If the file has the same alert, the two become one, and it belongs to the file.
- The **Alerts** page shows these alerts with **From code**. If you delete one there, the next deploy brings it back.

### Alerts by hand

Use the **Alerts** page of the device, or the API. This needs no deploy:

```bash
curl -X POST https://devicesdk.local:8080/v1/projects/home/devices/shed/alerts \
  -H "Authorization: Bearer $DEVICESDK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"entity_id": "temperature", "condition": "above", "value": 30, "for_seconds": 300}'
```

### Fields

The fields are the same in `devicesdk.ts`, in the API and in MCP:

| Field | Meaning |
|---|---|
| `entity_id` | The name in `emitState`. For readings of the board: `temperature`, `gpio_pin_<n>` (`high` or `low`) or `gpio_pin_<n>_analog`. |
| `condition` | `above`, `below`, `equals` or `not_equals`. |
| `value` | The limit: a number, a text or `true`/`false`. `above` and `below` need a number. |
| `for_seconds` | How long the condition must hold, 0 to 86400 (a day). Default `0`: alert at once. |
| `name` | Optional. Shown in the alert instead of `entity_id`. |

You get one alert when the condition starts and one when the value is back to normal. Both wait for `for_seconds`, so a value that moves around the limit does not send many alerts. While the device is offline, nothing changes.

| Request | Scope | What it does |
|---|---|---|
| `GET /v1/projects/{project}/devices/{device}/alerts` | `read` | Lists the alerts. `firing` says which ones are active; `source` is `code` or `manual`; `delivery` is `false` when the server has no target. |
| `POST` on the same path | `write` | Adds one. A device can have 50, and 50 more from code. |
| `DELETE` on the same path plus `/{id}` | `write` | Removes one. |

The [MCP](/mcp/) tools are `devicesdk_list_alerts`, `devicesdk_create_alert` and `devicesdk_delete_alert`. To send alerts with a script, as the CLI does, use the `alerts` field of `devicesdk_upload_script`, `devicesdk_deploy_batch` or `PUT .../script`.

## Mute a device

Turn on **Mute alerts** on the **Settings** page of the device and click **Save Changes**, or use the API:

```bash
curl -X PUT https://devicesdk.local:8080/v1/projects/home/devices/shed \
  -H "Authorization: Bearer $DEVICESDK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"alerts_muted": true}'
```

This stops every alert of that device, including those by value.

## Webhook payload

The server sends this to `ALERT_WEBHOOK_URL`:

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
| `device.value_alert`, `device.value_normal` | `rule_id`, `name`, `entity_id`, `condition`, `limit`, `for_seconds`, `value` |
| `server.backup_failed` | `error`; `project` and `device` are `null` |
| `test` | empty; `project` and `device` are `null` |

### Webhook signature

With `ALERT_WEBHOOK_SECRET`, each request has the header `X-DeviceSDK-Signature: t=<unix seconds>,v1=<hex>`. The hex value is the HMAC-SHA-256 of `<t>.<raw body>` with your secret. Calculate it again, compare the two in constant time, and refuse a `t` that is more than 5 minutes old.
