---
title: Prometheus metrics
description: Turn on GET /metrics with METRICS_TOKEN, scrape it with Prometheus over HTTPS, and look up every devicesdk_* metric
sidebar:
  order: 999
---

The server can give [Prometheus](https://prometheus.io) its numbers: how many devices are connected, messages, script errors, firmware updates and backups. Use it if you already run Prometheus or Grafana. For a notification when something fails, [alerts](/guides/alerts/) are simpler.

## Turn on /metrics

`GET /metrics` answers `404` until you set a token for it.

1. Create a token:

   ```bash
   openssl rand -hex 32
   ```

2. Set it on the server and restart it:

   ```yaml
   environment:
     METRICS_TOKEN: "the token"
   ```

3. Check it:

   ```bash
   curl --cacert devicesdk-ca.pem -H "Authorization: Bearer $METRICS_TOKEN" \
     https://devicesdk.local:8080/metrics
   ```

`devicesdk-ca.pem` is the [CA of your server](/guides/self-hosting/#trust-the-ca-on-your-computers).

| Variable | Meaning |
|---|---|
| `METRICS_TOKEN` | The token. It cannot contain spaces. |
| `METRICS_TOKEN_FILE` | A file with the token, used when `METRICS_TOKEN` is empty. The server does not start if it cannot read the file. An empty file leaves the metrics off. |

This token only opens `/metrics`, and no other token does: API tokens, CLI tokens and sessions get `401`.

## Scrape it with Prometheus

Put the token and the CA of the server in files that Prometheus can read:

```yaml
# prometheus.yml
scrape_configs:
  - job_name: devicesdk
    scheme: https
    metrics_path: /metrics
    static_configs:
      - targets: ["devicesdk.local:8080"]
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/devicesdk-metrics-token
    tls_config:
      ca_file: /etc/prometheus/devicesdk-ca.pem
```

The target must be a name or address in the certificate of the server. On the same computer, `localhost:8080` works too.

`/metrics` uses the same port as the rest of the server. The answer is kept for 10 seconds, so a shorter scrape interval gives no newer values.

## Metrics

The numbers are for the whole server. No metric has the name of a user, project or device.

| Metric | Type | Meaning |
|---|---|---|
| `devicesdk_build_info{version="..."}` | gauge | Always `1`; the label has the server version. |
| `devicesdk_devices_total` | gauge | Devices that exist. |
| `devicesdk_devices_connected` | gauge | Devices connected now. A device in deep sleep is not connected. |
| `devicesdk_devices_with_error` | gauge | Devices with a last script error. |
| `devicesdk_messages_in`, `devicesdk_messages_out` | gauge | Messages from and to devices in the last 7 days. |
| `devicesdk_bytes_in`, `devicesdk_bytes_out` | gauge | Bytes from and to devices in the last 7 days. |
| `devicesdk_cron_fires` | gauge | Cron runs in the last 7 days. |
| `devicesdk_connected_seconds` | gauge | Seconds connected, all devices together, in the last 7 days. |
| `devicesdk_error_logs` | gauge | Stored log lines with the level `error`, at most 24 hours old. |
| `devicesdk_ota_requests_total` | counter | Firmware updates offered to devices. |
| `devicesdk_ota_successes_total` | counter | Updates that succeeded. |
| `devicesdk_ota_failures_total` | counter | Updates that failed or were rolled back. |
| `devicesdk_ota_active` | gauge | Updates in progress. |
| `devicesdk_backups_last_success_timestamp_seconds` | gauge | Unix time of the newest backup, daily or by hand. `0` when there is none. |
| `devicesdk_backup_failures_total` | counter | Backups or copies that failed since the server started. |

The metrics "in the last 7 days" go down when old data is deleted. Read them as they are and do not use `rate()`. The `_ota_` counters go down when you delete a device; `rate()` and `increase()` handle that.

For example, this is true when there was no backup for two days:

```promql
time() - devicesdk_backups_last_success_timestamp_seconds > 2 * 86400
```
