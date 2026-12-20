---
"@devicesdk/server": minor
---

Add an opt-in, authenticated Prometheus `/metrics` endpoint (text exposition
0.0.4):

- Disabled by default (`404`); enable with `METRICS_TOKEN` or
  `METRICS_TOKEN_FILE`. When enabled it requires the dedicated bearer token,
  compared in constant time, and returns `401` otherwise.
- Exposes only global aggregate metrics: build info (version label only),
  device totals/connected/with-error, retained usage messages/bytes/cron/
  connected-seconds, retained error logs, OTA requests/successes/failures/
  active, and backup last-success timestamp plus process-lifetime failures.
- No high-cardinality or PII labels (no user/project/device ids).
- Same listener/port; no firewall change. Documented loopback/authenticated
  proxy scraping. Authenticated responses are cached for 10 seconds to bound
  scrape work; metrics tokens with whitespace are rejected at boot.
