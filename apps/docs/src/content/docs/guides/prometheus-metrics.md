---
title: Prometheus metrics
description: Scrape DeviceSDK server metrics safely from /metrics
sidebar:
  order: 999
---

DeviceSDK can expose aggregate server metrics in Prometheus text exposition
format `0.0.4` at `GET /metrics`. The endpoint is **disabled by default** and
returns `404` unless a dedicated metrics token is configured.

## Configuration

Set one of these on the server process (environment or systemd
`EnvironmentFile`, mode `0600`):

| Variable | Meaning |
|---|---|
| `METRICS_TOKEN` | Dedicated bearer token that unlocks `/metrics`. Takes precedence over the file. |
| `METRICS_TOKEN_FILE` | Path to a file containing the token (trailing whitespace trimmed). Useful with Docker/systemd secrets. An unreadable configured file fails boot. |

Use a long random value, e.g. `openssl rand -hex 32`. The token **must not
contain spaces/whitespace** (a value with whitespace is rejected at boot; outer
whitespace from a token file is trimmed). The token is never logged. No user
account, API token or OAuth scope can access `/metrics`; when enabled it
accepts **only** `Authorization: Bearer <token>`, compared in constant time.
Missing or wrong credentials get `401` with
`WWW-Authenticate: Bearer realm="metrics"`. A blank `METRICS_TOKEN` falls back
to `METRICS_TOKEN_FILE`; an empty token file leaves metrics disabled (`404`).

The rendered response is cached per server process for **10 seconds** after a
successful authentication, so repeated scrapes and bursts cannot block the
event loop with repeated SQLite/backup scans. Metrics can therefore lag by up
to 10 seconds.

### Network and firewall

`/metrics` is served by the **same listener/port** as the API. No new port is
opened and, in this reference installation, no firewall rule is changed. Scrape
it only over loopback (`127.0.0.1:<port>`) or through a reverse proxy that
enforces authentication/TLS. Do not publish `/metrics` directly on a public or
untrusted interface; the metrics token is a bearer secret.

## Example scrape

On the same host as the server, point Prometheus at loopback. Keep the token in
a file readable only by the Prometheus user (`0600`):

```yaml
# /etc/prometheus/prometheus.yml
scrape_configs:
  - job_name: devicesdk
    metrics_path: /metrics
    scheme: http
    static_configs:
      - targets: ["127.0.0.1:8080"]
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/devicesdk-metrics-token
```

If Prometheus runs elsewhere, scrape a TLS reverse proxy in front of the server
that requires its own authentication and forwards only `/metrics`; do not
expose the metrics token over plaintext.

## Metrics

All series are global aggregates. There are **no labels with user, project or
device identifiers** (avoiding high cardinality and PII); the only label is the
constant build version on `devicesdk_build_info`.

| Metric | Type | Meaning |
|---|---|---|
| `devicesdk_build_info{version="..."}` | gauge | Build info, always `1`. |
| `devicesdk_devices_total` | gauge | Registered devices. |
| `devicesdk_devices_connected` | gauge | Devices currently connected. |
| `devicesdk_devices_with_error` | gauge | Devices with a recorded last script error. |
| `devicesdk_messages_in`, `devicesdk_messages_out` | gauge | Messages in/out across the retained usage window (up to 7 days). |
| `devicesdk_bytes_in`, `devicesdk_bytes_out` | gauge | Bytes in/out across the retained usage window. |
| `devicesdk_cron_fires` | gauge | Cron executions in the retained usage window. |
| `devicesdk_connected_seconds` | gauge | Accumulated connected device seconds in the retained window. |
| `devicesdk_error_logs` | gauge | Error-level device log lines currently retained (up to 24 hours). |
| `devicesdk_ota_requests_total` | counter | Recorded OTA attempts. |
| `devicesdk_ota_successes_total` | counter | OTA attempts committed. |
| `devicesdk_ota_failures_total` | counter | OTA attempts failed or rolled back. |
| `devicesdk_ota_active` | gauge | OTA attempts offered/downloading/verifying. |
| `devicesdk_backups_last_success_timestamp_seconds` | gauge | Unix timestamp of the newest normal backup, or `0`. |
| `devicesdk_backup_failures_total` | counter | Backup creation failures since the server process started. |

The usage gauges sum the rows still retained in `device_usage` (the janitor
prunes older buckets), so they are windowed totals rather than lifetime
counters. The `devicesdk_ota_*_total` series are derived from `ota_attempts`
rows, so deleting a device can make them decrease/reset like a counter reset;
PromQL `rate()`/`increase()` handle counter resets automatically. Backup
failure counts reset on server restart; the last-success timestamp comes from
the backup sidecar metadata under `DATA_DIR/backups`.
