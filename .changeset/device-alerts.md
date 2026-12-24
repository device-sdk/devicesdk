---
"@devicesdk/server": minor
"@devicesdk/dashboard": minor
"@devicesdk/docs": patch
---

Add opt-in alerts: the server sends a webhook (optionally HMAC-signed) and/or an ntfy notification when a device stays offline, comes back online or its script fails. Configure with `ALERT_WEBHOOK_URL` / `ALERT_NTFY_URL`, tune with `ALERT_OFFLINE_DELAY_SECONDS` and `ALERT_ERROR_COOLDOWN_SECONDS`, check with `POST /v1/admin/alerts/test`, and mute a device from its Settings tab or with `alerts_muted` on the device update endpoint. A device that loses power is now marked offline within 60 seconds instead of 120.
