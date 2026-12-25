---
title: Self-hosting guide
description: Deploy DeviceSDK on your own server with Docker, configure a reverse proxy, TLS, backups, and multi-server LAN setups
sidebar:
  order: 5
---


DeviceSDK ships as a single Docker image that serves the API, WebSocket endpoint, and dashboard from one port. This guide covers a production-grade self-hosted setup: reverse proxy, HTTPS, backups, and multi-server LAN configurations.

## Prerequisites

- A host running Docker (Linux recommended). Works on a home server, NUC, Raspberry Pi 4/5, VPS, or any VM.
- The LAN port (`8080` by default) reachable from your clients; TLS is built in and on by default. Use ports 80/443 only when you put a reverse proxy/ACME certificate in front.
- A domain name pointing at the host if you use a publicly trusted certificate or expose it beyond the LAN.

## Quick start

```bash
# Create a data directory for the SQLite database and scripts
mkdir -p ~/devicesdk-data

docker run -d \
  --name devicesdk \
  --restart unless-stopped \
  -p 8080:8080 \
  -v ~/devicesdk-data:/data \
  -e ALLOW_REGISTRATION=false \
  -e SECURE_COOKIES=true \
  ghcr.io/device-sdk/devicesdk:latest
```

Open `https://localhost:8080` - the built-in self-signed CA triggers a one-time browser warning unless you trust `DATA_DIR/tls/ca.pem` (see [TLS with a pinned CA](#tls-with-a-pinned-ca)). The first visit creates the admin account; after that, `ALLOW_REGISTRATION=false` prevents further sign-ups.

## Docker Compose (recommended)

Save this as `docker-compose.yml` and run `docker compose up -d`:

```yaml
services:
  devicesdk:
    image: ghcr.io/device-sdk/devicesdk:latest
    restart: unless-stopped
    ports:
      - "8080:8080"
    volumes:
      - ./data:/data
    environment:
      ALLOW_REGISTRATION: "false"
      SECURE_COOKIES: "true"
```

Docker creates the `./data` bind mount as root:root, but the container runs as uid 1000. Before the first start, make it writable:

```bash
mkdir -p data && sudo chown -R 1000:1000 data
```

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8080` | HTTP port the server listens on |
| `DATA_DIR` | `./data` | Root for SQLite DB, scripts, firmware |
| `ALLOW_REGISTRATION` | `true` | Allow new account sign-ups |
| `SECURE_COOKIES` | `true` when TLS is enabled | `Secure` flag on session cookies; the default follows the transport (`TLS_ENABLED` or the plaintext dev flag) |
| `TRUST_PROXY` | `false` | Trust `X-Forwarded-For`/`X-Forwarded-Proto` headers - enable only behind a reverse proxy that overwrites them |
| `TLS_ENABLED` | `true` in production | Serve HTTPS/WSS with the generated CA and leaf in `DATA_DIR/tls/`. `0` is development/lab-only and requires `DEVICESDK_ALLOW_PLAINTEXT=1` |
| `DEVICESDK_ALLOW_PLAINTEXT` | `false` | Explicit opt-in to plaintext HTTP/WS; there is no automatic WSS→WS fallback |
| `TLS_PINNED_CA_FILE` | empty | Path to one operator CA certificate (PEM) used as the pinned CA slot when a proxy terminates TLS; changing it replaces the operator slot |
| `TLS_ROTATION_INTERVAL_MS` | `43200000` (12 h) | How often the listener checks leaf expiry/SAN changes and rotates the 90-day leaf |
| `API_TOKEN_SECRET` | auto-generated | HMAC secret for token hashing and key derivation for secret env vars. Auto-generated and persisted to `DATA_DIR/.api-token-secret` on first start; override for multi-instance or reproducible deployments. Rotating it invalidates tokens and requires re-entering secret env vars |
| `MDNS_ENABLED` | `true` | Advertise server over mDNS for device auto-discovery |
| `MDNS_HOSTNAME` | `devicesdk` | mDNS short hostname (devices reach `devicesdk.local`) |
| `LOG_FILE` | `DATA_DIR/server.log` | Server log path |
| `SCRIPT_BLOCK_TIMEOUT_MS` | `10000` | A device script that blocks its thread for this long is stopped and started again (minimum `1000`) |
| `BACKUP_KEEP` | `10` | How many normal backup archives to keep under `DATA_DIR/backups` (`0` keeps all). Oldest are pruned after a successful backup |
| `BACKUP_KEEP_PRE_RESTORE` | `3` | How many automatic `pre-restore-…` snapshots to keep (`0` keeps all). They have their own budget and never occupy a `BACKUP_KEEP` slot |
| `BACKUP_DAILY`, `BACKUP_COPY_DIR`, `BACKUP_S3_…` | | See [Daily backup](#daily-backup) |
| `SIMULATE_SANDBOX` | `auto` | `devicesdk_simulate` policy: `auto` (inline scripts only when bubblewrap passes its startup self-test), `off` (tool disabled) or `unsafe` (inline scripts run **without** an OS sandbox - explicit opt-in) |
| `SIMULATE_INLINE` | `true` | Set to `false` to allow only the deployed script, even when a sandbox is available |
| `PUBLIC_URL` | empty | Externally visible base URL (for example `https://devicesdk.example.com`); its hostname is added to the `/mcp` Host/Origin allowlist. When it is an `https` URL it is also the canonical OAuth issuer: metadata uses it and authorization redirects include `iss` (RFC 9207). Required to be `https` when `OAUTH_CIMD_ENABLED=true` |
| `OAUTH_CIMD_ENABLED` | `false` | Enable OAuth Client ID Metadata Documents (`draft-ietf-oauth-client-id-metadata-document-03`, preferred by MCP 2026-07-28). Requires an `https` `PUBLIC_URL` and `OAUTH_CIMD_ALLOWED_HOSTS`; boot fails otherwise. Also refuses to boot if any non-empty `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` (upper or lower case) is set: CIMD connects directly and `NO_PROXY` is not trusted (per-request defense closes if one appears). DCR (`POST /oauth/register`) stays available but is deprecated by MCP |
| `OAUTH_CIMD_ALLOWED_HOSTS` | empty | Required when CIMD is enabled: comma-separated destination hosts allowed to serve metadata documents. Exact hostnames, `*.suffix` for real subdomains only (not the apex, not `badexample.com` for `example.com`), or an explicit `*` wildcard |
| `OAUTH_CIMD_CACHE_TTL_SECONDS` | `3600` | Default metadata cache TTL when no `Cache-Control: max-age` is present, in seconds (`60`..`86400`). Response max-age is clamped to `[60, 86400]`; `no-store`/`no-cache` are never cached and errors are never cached |
| `OAUTH_CIMD_CACHE_MAX_ENTRIES` | `256` | Maximum valid metadata documents kept in the LRU cache (`>= 1`) |
| `OAUTH_CIMD_MAX_CONCURRENCY` | `8` | Maximum concurrent metadata fetches including in-flight DNS resolutions (`>= 1`) |
| `OAUTH_CIMD_RATE_PER_URL_PER_MIN` | `20` | Per-minute metadata lookup limit per `client_id` URL (`0` disables) |
| `OAUTH_CIMD_RATE_PER_HOST_PER_MIN` | `60` | Per-minute metadata lookup limit per destination hostname (`0` disables) |
| `OAUTH_CIMD_RATE_GLOBAL_PER_MIN` | `240` | Global per-minute metadata lookup limit (`0` disables) |
| `OAUTH_CIMD_RATE_PER_IP_PER_MIN` | `60` | Per-minute metadata lookup limit per source IP (`0` disables) |
| `MCP_LEGACY_CLIENTS` | `stateless` | MCP `/mcp` legacy posture: `stateless` serves both 2025-era and modern 2026-07-28 clients; `reject` makes `/mcp` modern-only (`-32022` for legacy clients) |
| `MCP_ALLOWED_HOSTS` | empty | Extra comma-separated hostnames allowed in `/mcp` `Host`/`Origin` headers (reverse-proxy/custom DNS names; hostnames only, no scheme or port). Loopback, `<MDNS_HOSTNAME>.local`, OS hostname, local interface IPs and the `PUBLIC_URL` hostname are always included |

### Simulation (`devicesdk_simulate`)

The MCP simulation tool executes device scripts away from the main event loop.
By default (`SIMULATE_SANDBOX=auto`) it allows inline scripts only if
[bubblewrap](https://github.com/containers/bubblewrap) is installed and its
startup self-test passes: every namespace is unshared, no `/proc` of the
server, no `DATA_DIR`, home or `/srv` mounts are visible, network is
unavailable, `/tmp` is a size-capped tmpfs and the environment is cleared. If
bubblewrap is missing or cannot create user namespaces (the common case in a
default Docker container), inline execution is disabled and the tool simulates
only the device's own deployed script, which already runs on the server.

The auto self-test runs the child under the real namespace/mount set and checks
pid count, absence of `/etc/passwd`, `/srv` and `/home`, a cleared environment,
only the `lo` interface, no loopback connection and a clean `/proc/1/environ`;
if it fails, inline execution stays disabled. Without an OS sandbox (including
`unsafe`), the **deployed** script has the same full OS-user filesystem access
it has in production. There is no seccomp filter in any mode. Each simulation is
capped at 5 s (max 15 s), one per credential and two per server, with
CPU/file/socket limits, cgroup `TasksMax=64` when available (otherwise a
per-run `ulimit -u` of current uid tasks + 128), plus process-group/descendant
cleanup.

## Reverse proxy and HTTPS/TLS

Production servers serve HTTPS/WSS directly on port 8080 with a self-signed CA, so a LAN-only install needs no proxy. Use Caddy/nginx below when you need a publicly trusted certificate (ACME) or standard port 443. Plaintext HTTP/WS is development-only (`TLS_ENABLED=0` plus `DEVICESDK_ALLOW_PLAINTEXT=1`).

When a reverse proxy terminates TLS, disable the built-in listener and give the server the operator CA the devices should pin:

```yaml
environment:
  TLS_ENABLED: "0"
  DEVICESDK_ALLOW_PLAINTEXT: "1"
  TLS_PINNED_CA_FILE: "/path/operator-ca.pem"  # CA that signs the proxy certificate
  TRUST_PROXY: "true"
  SECURE_COOKIES: "true"
```

The file must contain exactly one CA certificate (PEM). Devices pin it instead of a public bundle; see [TLS with a pinned CA](#tls-with-a-pinned-ca) for the slot rules.

### Caddy (simplest - automatic TLS)

```caddyfile
devicesdk.example.com {
  reverse_proxy localhost:8080
}
```

Caddy auto-provisions and renews Let's Encrypt certificates. Set the proxy-mode environment block above on the server container (choose the CA your devices should pin).

### nginx

```nginx
server {
    listen 443 ssl;
    server_name devicesdk.example.com;

    ssl_certificate     /etc/ssl/certs/devicesdk.crt;
    ssl_certificate_key /etc/ssl/private/devicesdk.key;

    # WebSocket upgrade for device connections
    location / {
        proxy_pass http://localhost:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 3600s;
    }
}

server {
    listen 80;
    server_name devicesdk.example.com;
    return 301 https://$host$request_uri;
}
```

After adding the reverse proxy, set the proxy-mode environment block above (`TLS_ENABLED=0`, `DEVICESDK_ALLOW_PLAINTEXT=1`, `TLS_PINNED_CA_FILE`, `TRUST_PROXY=true`, `SECURE_COOKIES=true`).

### Let's Encrypt with Certbot

```bash
certbot certonly --standalone -d devicesdk.example.com
```

Then reference the generated files from your nginx/Apache config. Certbot renews certificates automatically via a systemd timer or cron job.

## MCP over the LAN: static token or HTTPS

OAuth 2.1 and the MCP authorization spec require HTTPS for the authorization
server (only `localhost` is exempt). DeviceSDK enforces this: on plain HTTP to
a non-loopback host, `/.well-known/oauth-authorization-server`,
`/.well-known/oauth-protected-resource*`, `/oauth/register`,
`/oauth/authorize` and `/oauth/token` return `403 oauth_requires_https`, and a
`401` from `/mcp` announces only `Bearer` (no OAuth discovery pointer). There is
no override to force OAuth over insecure HTTP.

**Default - built-in HTTPS/WSS.** The server generates its own CA and a 90-day
leaf under `DATA_DIR/tls/` and serves HTTPS/WSS on port 8080. Trust
`DATA_DIR/tls/ca.pem` on client hosts (browser/OS trust store, or
`NODE_EXTRA_CA_CERTS` for Node-based CLI/agents); devices pin the CA from their
signed trust block. With the CA trusted, point MCP clients at
`https://devicesdk.local:8080/mcp` and OAuth works normally:

```json
{
  "mcpServers": {
    "devicesdk": {
      "type": "http",
      "url": "https://devicesdk.local:8080/mcp"
    }
  }
}
```

A static scoped API token from the dashboard's **Tokens** page also works over
HTTPS (`headers: { "Authorization": "Bearer <token>" }`). `devicesdk init`
writes that Bearer placeholder when the configured host is plain HTTP and not
loopback (an explicit development server); HTTPS and `localhost` hosts get the
plain URL so the MCP client can run OAuth.

**Plain-HTTP development server.** Plain HTTP is not the default: it requires
`TLS_ENABLED=0` and `DEVICESDK_ALLOW_PLAINTEXT=1`. On such a server OAuth is
refused on non-loopback hosts, so create an API token (`read` + `write` by
default; add `hardware` for device commands/OTA offers) and send it as
`Authorization: Bearer <token>`.

**Publicly trusted certificate (reverse proxy).** To use ACME/Let's Encrypt or
a corporate CA, terminate TLS at Caddy, nginx, Traefik or a tunnel, and run the
server with `TLS_ENABLED=0`, `DEVICESDK_ALLOW_PLAINTEXT=1`,
`TLS_PINNED_CA_FILE=/path/operator-ca.pem`, `TRUST_PROXY=true` and
`SECURE_COOKIES=true` (see [Reverse proxy and HTTPS/TLS](#reverse-proxy-and-httpstls)).
The server reads the first value of `X-Forwarded-Proto`; when it says `http`,
the request is treated as insecure even if the proxy itself connects over
loopback. The proxy must **overwrite** `X-Forwarded-Proto` and
`X-Forwarded-For` on every request (nginx:
`proxy_set_header X-Forwarded-Proto $scheme;` plus
`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`; Caddy does this
by default). Do not forward client-supplied copies - a client that can set
`X-Forwarded-Proto: https` through a trusted proxy would re-enable OAuth on a
plain-HTTP connection. With `TRUST_PROXY` on, the loopback shortcut also
requires the first `X-Forwarded-For` address to be loopback (or absent), so a
local proxy in front of external traffic cannot masquerade as a local client
by rewriting `Host`. With HTTPS in place the normal OAuth consent flow works
and `.mcp.json` needs no `Authorization` header.

**OAuth client registration and `iss`.** For MCP 2026-07-28 clients, enable
CIMD with `OAUTH_CIMD_ENABLED=true`, an `https` `PUBLIC_URL` (also the
canonical issuer, so authorization redirects carry RFC 9207 `iss`) and an
`OAUTH_CIMD_ALLOWED_HOSTS` allowlist. Metadata documents are fetched only from
port 443 public addresses (pinned DNS, no redirects, 5 s / 5120 bytes, no
compression), validated as public clients with strict redirect URIs (https or
http on literal loopback `127.0.0.1`/`[::1]`, variable loopback port; native or
custom schemes such as `app://` are rejected for CIMD), cached with bounded
concurrency and rate limits, and never stored in the database. Because Bun
1.3.14's `node:https` can honor environment proxies, enabling CIMD refuses
startup if any non-empty `HTTP_PROXY`, `HTTPS_PROXY` or `ALL_PROXY` variable
(any capitalization) is present; `NO_PROXY` is not relied on, and the fetcher
re-checks and fails closed on every request.
Legacy Dynamic Client Registration (`POST /oauth/register`) remains available
for backwards compatibility but is deprecated by the MCP specification and
keeps its older redirect policy. Without an `https` `PUBLIC_URL`, no `iss` is
emitted and metadata uses the request origin.

### MCP Host and Origin policy

`/mcp` validates `Host` and `Origin` in both protocol eras. The allowlist is
computed once at startup (and logged at startup) from loopback, the local mDNS
name, the OS hostname, local interface IPs, the `PUBLIC_URL` hostname and the
extra hostnames in `MCP_ALLOWED_HOSTS`; restart after network/DNS changes or
add the name explicitly. Literal IP `Host` values are always accepted (DNS
rebinding requires a DNS name).

- Requests authenticated with `Authorization: Bearer` (API/OAuth/CLI token)
  are accepted even on an unlisted Host; the server logs a `warn` once per
  hostname (hostname only, never the token). This preserves existing
  reverse-proxy and tunnel deployments for token clients.
- Requests authenticated by the dashboard session cookie (no Bearer header)
  must use an allowlisted Host and otherwise receive `403`.
- A present `Origin` header must be in the allowlist or match the request
  `Host` (host including port); otherwise `/mcp` returns `403` for both eras.
  Non-browser MCP clients without `Origin` pass this check.

For a reverse proxy or custom DNS name, set `PUBLIC_URL` to the public base URL
and/or add the hostname to `MCP_ALLOWED_HOSTS`. Request bodies over 16 MiB are
rejected with `413` (declared `Content-Length` early, streamed bodies cut at
the cap); legacy SSE-to-JSON response buffering is capped at 8 MiB.

If you front the server with the Cloudflare tunnel (this machine's setup),
requests arrive on loopback, which counts as secure, and the tunnel already
validates Access/JWT at the edge.

## Monitoring

The optional Prometheus endpoint `/metrics` is disabled by default and uses a
dedicated bearer token (`METRICS_TOKEN` or `METRICS_TOKEN_FILE`) on the same
listener; see [Prometheus metrics](/guides/prometheus-metrics/) for
configuration, scrape examples and the no-new-port/no-firewall-change note.

The server can also notify you by webhook or [ntfy](https://ntfy.sh) when a device
goes offline or its script fails; see [Alerts](/guides/alerts/).

## Backup and restore

`devicesdk backup` exports and imports the **whole server**: the SQLite database (including
the signed OTA trust history and OTA attempts), every deployed script, and the server secrets
(`DATA_DIR/.api-token-secret`, the OTA signing keys `.ota-signing-key*`, and the `tls/`
directory with CA/leaf keys). The firmware release cache is not included - the server
downloads it again at boot.

The archive is a single `tar.gz` with a versioned `manifest.json`: format version, schema
(where the migration table stood), timestamp, row counts, and the size and SHA-256 of every
file. It can be encrypted with AES-256-GCM and a scrypt-derived key. Once the server has
created `.ota-signing-key` (on first boot), an unencrypted backup is **refused** with 400
`passphrase_required`; pass a passphrase with `--passphrase-file` (CLI) or `passphrase`
(REST). Because it contains password/token hashes, env-var values, keys and your device
scripts, **treat it as a secret**: keep it mode `0600` and keep off-site copies encrypted.
In particular, `.api-token-secret` is the key material for encrypted secret env vars, so an
archive holds both the ciphertexts and the key that decrypts them: anyone with the backup
can recover those secrets. Encryption of the archive is strongly recommended whenever it
leaves the host.

### Daily backup

The server creates one encrypted backup every day at 03:00 in its own time zone, under
`DATA_DIR/backups/daily-…`, and keeps the last 7 days. Nothing to configure. If the server is off
at that hour, the backup runs after the next start.

The server creates a passphrase in `DATA_DIR/.backup-passphrase`. That protects you from a bad
change, but not from a dead disk: the passphrase and the backups are on it. Set your own
passphrase, keep it somewhere else, and choose a place for a copy:

```yaml
environment:
  BACKUP_PASSPHRASE: "a long passphrase that you also keep elsewhere"
  # A folder on another disk or a network share, mounted into the container:
  BACKUP_COPY_DIR: /backups
  # And/or a bucket on AWS S3, Cloudflare R2, Backblaze B2, MinIO...
  BACKUP_S3_BUCKET: my-backups
  BACKUP_S3_ENDPOINT: https://ACCOUNT_ID.r2.cloudflarestorage.com
  BACKUP_S3_ACCESS_KEY_ID: "..."
  BACKUP_S3_SECRET_ACCESS_KEY: "..."
```

Then run `devicesdk backup run` once to test it, or use **Back up now** in the dashboard under
**Settings**, which also shows the last backup, the next one and the state of each copy.

| Variable | Default | Description |
|---|---|---|
| `BACKUP_DAILY` | `true` | `false` turns the daily backup off |
| `BACKUP_HOUR` | `3` | Hour of the day, 0 to 23. A container uses UTC unless you set `TZ` |
| `BACKUP_KEEP_DAILY` | `7` | Days to keep, on the server and in each copy. `0` keeps everything |
| `BACKUP_PASSPHRASE` | created by the server | At least 12 characters. `BACKUP_PASSPHRASE_FILE` reads it from a file |
| `BACKUP_COPY_DIR` | - | Folder that receives a copy. It must exist: the server does not create it, because a missing folder usually is a disk that is not mounted |
| `BACKUP_S3_BUCKET` | - | Bucket that receives a copy, with `BACKUP_S3_ACCESS_KEY_ID` and `BACKUP_S3_SECRET_ACCESS_KEY` |
| `BACKUP_S3_ENDPOINT` | AWS | URL of an S3-compatible service |
| `BACKUP_S3_REGION` | - | Region of the bucket |
| `BACKUP_S3_PREFIX` | - | Folder inside the bucket |

- Give each server its own folder or prefix: the server deletes the old daily backups that it
  finds there. It does not touch other files.
- A backup or a copy that fails is tried again every hour, and you get an
  [alert](/guides/alerts/) at most once a day. `devicesdk backup list` shows the last error.
- The database is locked for writes for a moment while the backup starts.
- A copy to S3 is one upload, so the archive can have up to 5 GB there.

### Create, list, download, verify

```bash
# Create an archive (stored under DATA_DIR/backups, mode 0600)
devicesdk backup create

# Recommended for anything you copy off-site: encrypted with a passphrase
printf '%s' 'a long passphrase' > ~/.config/devicesdk-backup.pass
chmod 600 ~/.config/devicesdk-backup.pass
devicesdk backup create --passphrase-file ~/.config/devicesdk-backup.pass

devicesdk backup list
devicesdk backup download <id> --out /mnt/usb/devicesdk-backup.tar.gz
devicesdk backup verify /mnt/usb/devicesdk-backup.tar.gz   --passphrase-file ~/.config/devicesdk-backup.pass
```

Everything is available over REST too (`POST /v1/admin/backup`,
`GET /v1/admin/backups`, `GET /v1/admin/backups/<id>`); every route needs an `admin`
token. The MCP tools `devicesdk_backup_create`, `devicesdk_backup_run` and `devicesdk_backup_list` wrap the same
routes, but the agent only creates and lists: the archive stays on the server, and no tool
accepts or returns a passphrase. One backup runs at a time.

The database is snapshot with `VACUUM INTO`, never by copying the live file: a `cp` of
`devicesdk.sqlite` plus its `-wal` can capture a torn state. Scripts are read right after the
snapshot; a blob deleted concurrently by a purge is reported as missing in the manifest
instead of silently truncating the archive.

### Restore (offline only)

Restore replaces server state, so it is a local command with the server **stopped** - there
is no REST or MCP restore. The command refuses to touch a `DATA_DIR` owned by a live process
(checks `DATA_DIR/server.pid`) and creates `DATA_DIR/.restore.lock` so a server cannot start
half-way through.

```bash
# Docker Compose: stop the service, then run from a checkout of this repo
docker compose stop devicesdk
cd apps/server
DATA_DIR=/path/to/data bun run restore -- /backups/devicesdk-backup.tar.gz --force
# or, only to roll back a restore that was killed mid-swap:
DATA_DIR=/path/to/data bun run restore -- --recover
cd ../..
docker compose start devicesdk
```

`DATA_DIR` must point at the host directory bind-mounted as `/data` (or `./data` for a
checkout install). `MIGRATIONS_DIR` defaults to the checkout's `apps/server/migrations`,
so no Docker image change is required.

What it does, in order:

1. reads the manifest and **refuses an archive from a newer server** (migrations are
   forward-only; upgrade the server first);
2. verifies every entry's size and SHA-256 while extracting into
   `DATA_DIR/.restore-staging-<id>/` (paths validated, symlinks rejected, no file can
   escape the staging directory);
3. runs `PRAGMA integrity_check` and compares row counts with the manifest;
4. writes an automatic **pre-restore backup** of the current state into
   `DATA_DIR/backups/`;
5. swaps files with renames, keeping the previous data in `.restore-undo-<id>/` until every
   move succeeded, then migrates an older database forward and removes the debris.

Without `--force` it prints the plan and exits with code 3 when `DATA_DIR` already holds
state. `--dry-run` verifies the archive (including `PRAGMA integrity_check`) and prints the
plan while writing nothing to `DATA_DIR` at all - no lock, no staging, not even a stale
`server.pid` cleanup. An encrypted archive needs `--passphrase-file`.

If a restore is killed mid-swap, the server refuses to boot while the `.restore-undo-<id>/`
directory exists (it would serve a mix of old and new data). Run the rollback alone, without
an archive:

```bash
DATA_DIR=/path/to/data bun run restore -- --recover
```

The next normal restore also performs that rollback automatically before restoring. The
automatic pre-restore archive is named `pre-restore-…`, has its own retention budget
(`BACKUP_KEEP_PRE_RESTORE`, default 3) and never occupies a `BACKUP_KEEP` slot. Those
snapshots are written **unencrypted** (they exist to be restored immediately, and an
unknown passphrase would make them useless), so they contain secrets: keep the volume's
permissions tight.

If the server runs in a container and you restore from the host (or another container), stop
that container first: from a different PID namespace the `server.pid` check cannot see the
container's process, so only `docker compose stop devicesdk` guarantees the database is not
open. Inside the container the server is PID 1, so a `server.pid` seen from the host points at
an unrelated process: run the restore from a host checkout with the bind-mounted `DATA_DIR`
and never delete `server.pid` until `docker compose ps` shows the container stopped. The same
applies to `--recover`.

### Automated restore drill

Before relying on a backup procedure (or after changing backup/restore code), run the
disposable drill from a repository checkout:

```bash
# From the repository root (Bun 1.3.14+)
bun scripts/restore-drill.ts
# Same drill through the server e2e suite
bun test apps/server/tests/e2e/restore-drill.test.ts
```

The drill never touches an existing data directory. It creates one throwaway directory
under `DEVICESDK_RESTORE_DRILL_ROOT` (or `--root <dir>`; `/srv/dev/devicesdk-restore-drill`
when `/srv/dev` exists, otherwise `.restore-drill/` in the checkout), removes the run
directory at the end, and leaves it for inspection only when `--keep` is passed.

It boots two real server processes with separate `DATA_DIR`s and seeds synthetic state through
the API and device WebSocket: a user and project, two devices with device credentials, normal
and secret env vars, device KV entries, multiple deployed script versions, and the
boot-generated OTA signing keys and TLS CA/leaf. It takes an encrypted backup through
`POST /v1/admin/backup`, downloads the archive, restores it into the fresh target with the
documented `bun run restore -- <archive> --passphrase-file <file>` command, then boots the
second server and checks:

- `PRAGMA integrity_check`, manifest row counts, per-table row digests and every restored file
  against the archive manifest;
- secret env vars stay `enc:v1:` ciphertext in SQLite, the env API never returns their values,
  and the restored device runtime decrypts the exact values;
- OTA signing keys and signed trust history are preserved and every trust signature verifies;
- TLS CA/leaf material is preserved and the restored certificate chain validates;
- API tokens (admin and read-only scopes) still authenticate, scripts/versions and KV survive,
  and simulated devices reconnect with their old credentials and receive the restored script
  and env vars;
- negative cases fail without partial state: missing/wrong passphrase, truncated archive,
  tampered archive, and `--dry-run` writing nothing to the target.

Restoring also needs the archive, so store it somewhere the server host is not the only
copy. A passphrase-protected archive is safe to hand to object storage; an unencrypted one
is not.

## Multi-server LAN considerations

You can run multiple DeviceSDK servers on the same LAN. Each server is independent - devices connect to exactly one server.

### mDNS hostnames

By default each server advertises itself as `devicesdk.local`. To avoid conflicts, give each server a unique hostname:

```yaml
environment:
  MDNS_HOSTNAME: "devicesdk-lab"    # → lab.local
```

Devices will discover the correct server at `devicesdk-lab.local`.

### Shared network storage

If you mount `DATA_DIR` on a network share (NFS, SMB) shared by multiple servers, each server must have its own subdirectory and **must not share the SQLite file**. SQLite does not support concurrent writes from multiple processes across a network filesystem.

### `API_TOKEN_SECRET`

HMAC token hashes are keyed with `API_TOKEN_SECRET`. If you run two servers, do **not** share the same secret - tokens issued by one server must not be accepted by the other. Each server auto-generates a unique secret and persists it under `DATA_DIR/.api-token-secret`.

## Updating

```bash
docker compose pull
docker compose up -d
```

The server applies database migrations on startup automatically.

## Firewall recommendations

| Port | Protocol | Purpose | Expose to |
|---|---|---|---|
| 8080 (or your proxy port) | TCP | API + dashboard + WS | LAN or internet (behind TLS) |
| 443 | TCP | HTTPS (reverse proxy) | Internet |
| 5353 | UDP | mDNS device discovery | LAN only |

Close port 8080 on the internet-facing interface if you use a reverse proxy on 443.

## TLS with a pinned CA

Production servers serve HTTPS/WSS directly by default with a generated,
self-signed DeviceSDK CA. On first boot `DATA_DIR/tls/` contains the active CA,
a standby CA, a cross-signed standby and a 90-day server leaf (private files
mode `0600`). The leaf SANs include the configured hostname,
`<MDNS_HOSTNAME>.local`, the OS hostname, the real interface IPs and loopback
(`127.0.0.1`/`::1`, used by local CLI tools). Docker/bridge addresses are
excluded. Devices pin the CA from the signed trust store, so a public CA bundle
is not used. The listener serves the leaf plus the active CA only; the standby
and cross-signed CA stay on disk for future CA rotation (sending all four costs
2-3 KB of heap on the constrained TLS clients).

- Clients must trust the server CA to use the built-in HTTPS/WSS listener:
  copy `DATA_DIR/tls/ca.pem` from the server over a channel you already trust
  (e.g. `scp`/SSH), verify it by comparing
  `openssl x509 -in <DATA_DIR>/tls/ca.pem -noout -fingerprint -sha256` on the
  server with the same command on the received file, then import it into the
  browser/OS/client trust store, or for Node-based tools point
  `NODE_EXTRA_CA_CERTS` at that file before starting the process. The CLI's
  `devicesdk tls status` verifies the presented chain and pins the CA
  fingerprint in `~/.devicesdk/known_hosts.json` (`0600`, TOFU);
  `devicesdk tls fingerprint` prints that fingerprint. TOFU only detects a
  later CA change for a host you already trusted; it is not a way to establish
  or confirm trust, and `tls status` sends your admin token after that check.
  Run them only from a machine that already trusts the CA. It pins the CA,
  never the leaf, so a leaf rotation under the same CA keeps the pin; a
  different CA on the same host is refused. `--insecure` skips only the pin
  comparison for a deliberate rotation, and a leaf-only server is refused.
- `TLS_ENABLED` defaults to true in production. `TLS_ENABLED=0` requires the
  explicit development flag `DEVICESDK_ALLOW_PLAINTEXT=1`; there is no
  automatic WSS→WS fallback.
- Behind an operator TLS terminator (proxy/Docker), set `TLS_ENABLED=0`,
  `DEVICESDK_ALLOW_PLAINTEXT=1`, `TLS_PINNED_CA_FILE=/path/operator-ca.pem` and
  the usual `TRUST_PROXY=1`. The trust document then carries the server's
  active + standby CAs plus the operator CA; changing the file **replaces the
  previous operator slot**, so already-installed ESP32 devices keep their old
  pinned CA until reflashed and lose trust in the new operator CA. Pico has
  two slots and is provisioned with the operator CA plus the server's active
  CA (without a pin: active + standby).
- The server has no RTC/SNTP trust in the device: certificate dates are
  ignored and revoked leaves are not detectable. Rotate the leaf/CA instead.
- The leaf is valid for 90 days. Every 12 hours (`TLS_ROTATION_INTERVAL_MS`)
  the server checks SAN changes and remaining validity, regenerates the leaf
  when the SANs change or less than 30 days remain, and restarts the listener
  to serve it. Active WebSockets are closed and reconnect with their backoff;
  if the new bind fails the previous leaf is resumed and the error logged.
- CA rotation through the signed `trust_update` mechanism is designed but not
  yet wired end to end in this release (`plans/016-agent-first-revamp.md`
  remaining work). Until then, changing the active CA requires re-downloading
  and reflashing device firmware over USB (the USB image patches the trust
  block with the current CA slots).
- Existing devices must be reflashed once over USB to install the pinned-CA
  trust store; firmware predating it does not connect over WSS and has no
  plaintext fallback. Pico UF2 images carry two 2 KiB inert CA slots; legacy
  UF2 assets without those slots are refused with `uf2_ca_slots`.
- Backups include `tls/` and the OTA signing keys; while `.ota-signing-key`
  exists the archive must be encrypted (see [Backup and restore](#backup-and-restore)).

## Over-the-air updates

Only 8 MB ESP32 boards with the `ota_0`/`ota_1` layout advertise the `ota`
capability; 4 MB ESP32 boards stay on USB updates and Pico has no OTA. OTA
images are the signed `<target>-8mb-app.bin` release artifacts, never
credential-patched: Wi-Fi/token/host/IDs are read from NVS seeded by the
previous USB image, and the pinned CA stays in the trust store. ESP32 images
without the config marker are refused with `firmware_predates_config_marker`.

The dashboard does all of this from the project's **Firmware** page; see
[Updating firmware](/guides/updating-firmware/). With the CLI:

1. Sign the cached app with `devicesdk ota sign <target>` (attestation required;
   the server needs internet access).
2. `devicesdk ota update <project> [device]` is a dry run; repeat with
   `--yes` (hardware + confirm) to send the offer. The device closes WS,
   downloads over HTTPS with its pinned CA, device token and nonce, and reboots
   only after signature, SHA-256, image build and anti-downgrade checks pass. A
   dropped download can retry with the same nonce (up to 5 requests, 15-minute
   TTL; one active attempt per device). Follow it with
   `devicesdk ota status <project> <device>`.
3. On reconnect the server sends `ota_commit`; the device marks the image valid
   and raises its build floor. Without a commit within ~10 minutes of boot it
   rolls back, even if the image never reaches Wi-Fi or the server (a server
   outage shorter than that is tolerated).

There is no OTA downgrade: sign a new higher build sequence to roll forward, or
reflash over USB. **Script rollback** (`devicesdk rollback <device>`) is
separate and only activates an older deployed script version on the current
firmware.

Limits: no POST progress (the server reports bytes served); cancel by closing
the stream; one active attempt per device; no revoke-by-date (TLS dates are
ignored); a device that never gets an IP rolls back after ~10 minutes and
returns to the previous image (no UART recovery needed). NVS values (Wi-Fi
password, device token) are stored unencrypted, as on any ESP32 NVS without
flash encryption; protect physical/UART access. Use `devicesdk flash` for 4 MB
boards, Pico and USB recovery. Online rotation of the signing key or CA through
`trust_update` is not yet wired end to end in this release; see
[OTA signing and trust keys](/guides/ota-signing/).
