---
title: Self-hosting guide
description: Deploy DeviceSDK on your own server with Docker, configure a reverse proxy, TLS, backups, and multi-server LAN setups
sidebar:
  order: 5
---


DeviceSDK ships as a single Docker image that serves the API, WebSocket endpoint, and dashboard from one port. This guide covers a production-grade self-hosted setup: reverse proxy, HTTPS, backups, and multi-server LAN configurations.

## Prerequisites

- A host running Docker (Linux recommended). Works on a home server, NUC, Raspberry Pi 4/5, VPS, or any VM.
- Ports 80 and 443 reachable from your clients (or just the LAN port if you skip TLS for a private network install).
- A domain name pointing at the host (required for HTTPS).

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

Open `http://localhost:8080` - the first visit creates the admin account. After that, `ALLOW_REGISTRATION=false` prevents further sign-ups.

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
| `SECURE_COOKIES` | `false` | Set `Secure` flag on session cookies - **must be `true` behind TLS** |
| `TRUST_PROXY` | `false` | Trust `X-Forwarded-For`/`X-Forwarded-Proto` headers - enable only behind a reverse proxy that overwrites them |
| `API_TOKEN_SECRET` | auto-generated | HMAC secret for token hashing. Auto-generated and persisted to `DATA_DIR/.api-token-secret` on first start; override for multi-instance or reproducible deployments |
| `MDNS_ENABLED` | `true` | Advertise server over mDNS for device auto-discovery |
| `MDNS_HOSTNAME` | `devicesdk` | mDNS short hostname (devices reach `devicesdk.local`) |
| `LOG_FILE` | `DATA_DIR/server.log` | Server log path |
| `BACKUP_KEEP` | `10` | How many normal backup archives to keep under `DATA_DIR/backups` (`0` keeps all). Oldest are pruned after a successful backup |
| `BACKUP_KEEP_PRE_RESTORE` | `3` | How many automatic `pre-restore-…` snapshots to keep (`0` keeps all). They have their own budget and never occupy a `BACKUP_KEEP` slot |
| `SIMULATE_SANDBOX` | `auto` | `devicesdk_simulate` policy: `auto` (inline scripts only when bubblewrap passes its startup self-test), `off` (tool disabled) or `unsafe` (inline scripts run **without** an OS sandbox - explicit opt-in) |
| `SIMULATE_INLINE` | `true` | Set to `false` to allow only the deployed script, even when a sandbox is available |

### Simulation (`devicesdk_simulate`)

The MCP simulation tool executes device scripts away from the main event loop.
By default (`SIMULATE_SANDBOX=auto`) it allows inline scripts only if
[bubblewrap](https://github.com/containers/bubblewrap) is installed and its
startup self-test passes: every namespace is unshared, no `/proc` of the
server, no `DATA_DIR`, home or `/srv` mounts are visible, network is
unavailable, `/tmp` is a size-capped tmpfs and the environment is cleared. If
bubblewrap is missing or cannot create user namespaces (the common case in a
default Docker container), inline execution is disabled and the tool simulates
only the device's own deployed script, which already runs in-process.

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

For LAN-only installs you can skip TLS, but for anything reachable from the internet you **must** terminate TLS at a reverse proxy.

### Caddy (simplest - automatic TLS)

```caddyfile
devicesdk.example.com {
  reverse_proxy localhost:8080
}
```

Caddy auto-provisions and renews Let's Encrypt certificates. No other TLS config needed.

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

After adding the reverse proxy, set `TRUST_PROXY=true` and `SECURE_COOKIES=true` in your container environment.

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

**Option 1 - plain HTTP LAN (static token, recommended default).** Create an API
token on the dashboard's **Tokens** page with the scopes the agent needs
(`read` + `write` by default; add `hardware` for device commands) and point the
MCP client at it:

```json
{
  "mcpServers": {
    "devicesdk": {
      "type": "http",
      "url": "http://devicesdk.local:8080/mcp",
      "headers": { "Authorization": "Bearer <your-api-token>" }
    }
  }
}
```

`devicesdk init` writes this shape (with a
`Bearer ${DEVICESDK_API_TOKEN}` placeholder) when the host is HTTP and not
loopback; HTTPS and `localhost` hosts get the plain URL so the MCP client can
run OAuth.

**Option 2 - HTTPS (OAuth works).** Terminate TLS at a reverse proxy (Caddy,
nginx, Traefik), with Tailscale, or on the server itself, and set:

```bash
TRUST_PROXY=true      # trusted X-Forwarded-Proto enables the secure path
SECURE_COOKIES=true   # session/consent cookies get the Secure flag
```

`TRUST_PROXY` and `SECURE_COOKIES` go together for a TLS-terminating proxy: if
the proxy runs on the same machine (the usual setup), enable `TRUST_PROXY`;
without it the server sees the proxy as a local client (loopback) and lets OAuth
through over plain HTTP even when the external client arrived over HTTP.
`SECURE_COOKIES` keeps the session and OAuth consent cookies from ever being
sent over plain HTTP.

The proxy must **overwrite** `X-Forwarded-Proto` and `X-Forwarded-For` on every
request (nginx: `proxy_set_header X-Forwarded-Proto $scheme;` plus
`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`; Caddy does this
by default). Do not forward client-supplied copies - a client that can set
`X-Forwarded-Proto: https` through a trusted proxy would re-enable OAuth on a
plain-HTTP connection. The server reads the first value of
`X-Forwarded-Proto`; when it says `http`, the request is treated as insecure
even if the proxy itself connects over loopback. With `TRUST_PROXY` on, the
loopback shortcut also requires the first `X-Forwarded-For` address to be
loopback (or absent), so a local proxy in front of external traffic cannot
masquerade as a local client by rewriting `Host`.

With HTTPS in place the normal OAuth consent flow works and the `.mcp.json`
needs no `Authorization` header.

If you front the server with the Cloudflare tunnel (this machine's setup),
requests arrive on loopback, which counts as secure, and the tunnel already
validates Access/JWT at the edge.

## Backup and restore

`devicesdk backup` exports and imports the **whole server**: the SQLite database, every
deployed device script, and the server secrets (`DATA_DIR/.api-token-secret`, plus the OTA
signing key and TLS material once those features are enabled). The firmware release cache
is not included - the server downloads it again at boot.

The archive is a single `tar.gz` with a versioned `manifest.json`: format version, schema
(where the migration table stood), timestamp, row counts, and the size and SHA-256 of every
file. It can be encrypted with AES-256-GCM and a scrypt-derived key. Because it contains
password/token hashes, env-var values and your device scripts, **treat it as a secret**: keep
it mode `0600` and, whenever it leaves the host, encrypt it with a passphrase.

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
token. The MCP tools `devicesdk_backup_create` and `devicesdk_backup_list` wrap the same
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

### Scheduling and off-site copies

A user systemd timer on the host is enough:

```ini
# ~/.config/systemd/user/devicesdk-backup.service
[Service]
Type=oneshot
WorkingDirectory=%h/devicesdk
ExecStart=/usr/bin/env devicesdk backup create --json
# Then copy the newest archive off the machine (rsync/rclone/restic), e.g.:
# ExecStartPost=/usr/bin/rsync -a %h/devicesdk/data/backups/ backup-host:/srv/backups/
```

```ini
# ~/.config/systemd/user/devicesdk-backup.timer
[Timer]
OnCalendar=*-*-* 03:00:00
Persistent=true
[Install]
WantedBy=timers.target
```

```bash
systemctl --user enable --now devicesdk-backup.timer
```

Cron works the same way (`0 3 * * * devicesdk backup create --json`); `--json` prints one
envelope so a failed run is easy to alert on. `BACKUP_KEEP` (default 10) bounds local disk
usage - keep enough copies locally for a quick rollback and push the rest off-site.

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

## TLS with a pinned CA (P4)

Production servers serve HTTPS/WSS directly with a self-signed DeviceSDK CA.
On first boot `DATA_DIR/tls/` contains the active CA, a standby CA, a
cross-signed standby and a 90-day server leaf (private files mode 0600). The
leaf SANs include the configured hostname, `<MDNS_HOSTNAME>.local`, the OS
hostname, the real interface IPs and loopback (`127.0.0.1`/`::1`, used by local
CLI tools). Docker/bridge addresses are excluded. Devices pin the CA from the
signed trust store, so a public CA bundle is not used. The TLS listener sends
the leaf plus the active CA (and the standby/cross certificates), so peer-chain
verification never mistakes the leaf for a CA.

- `TLS_ENABLED` defaults to true in production. `TLS_ENABLED=0` is only accepted
  with the explicit development flag `DEVICESDK_ALLOW_PLAINTEXT=1`; there is no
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
- `devicesdk tls status` verifies the leaf against the self-signed CA the
  server presents **before** any authenticated request (including token
  refresh), then performs TOFU into `~/.devicesdk/known_hosts.json` (0600). It
  pins the CA fingerprint, never the leaf: a leaf rotation under the same CA
  keeps the pin, while a different CA on the same host is refused. The status
  call itself uses the verified CA; `--insecure` skips only the pin comparison.
- A listener restart for leaf rotation drops active WebSockets; firmware
  reconnects with its existing backoff ladder. If the new bind fails, the
  server resumes the previous leaf and logs the error.
- Pico UF2 images carry two 2 KiB inert CA slots. Firmware releases before
  these slots cannot be flashed: the download is refused with an actionable
  error, so rebuild/re-download the current Pico firmware instead of using a
  legacy asset.
- Backups include `tls/`; they must be encrypted because private CA/leaf keys
  are present.

## Over-the-air updates (P3)

Only 8 MB boards with the `ota_0`/`ota_1` layout advertise the `ota`
capability; 4 MB boards stay on USB updates. OTA images are the signed
`<target>-app.bin` release artifacts, never credential-patched: Wi-Fi/token/
host/IDs are read from NVS seeded by the previous USB image, and the pinned CA
stays in the trust store.

1. Sign the cached app with `devicesdk ota sign <target> --build N --file ...`
   (attestation required).
2. `devicesdk ota update <project> <device>` is a dry run; repeat with
   `--yes` (hardware + confirm) to send the offer. The device closes WS,
   downloads over HTTPS with its device token and the nonce, and reboots only
   after signature, SHA, image build and anti-downgrade checks pass. A dropped
   download can retry with the same nonce (up to 5 requests, 15-minute TTL).
3. On reconnect the server sends `ota_commit`; the device marks the image valid
   and raises its build floor. Without a commit within ~10 minutes of boot it
   rolls back, even if the image never reaches Wi-Fi or the server (a server
   outage shorter than that is tolerated).

Limits: no POST progress (the server reports bytes served); cancel by closing
the stream; one active attempt per device; no revoke-by-date (TLS dates are
ignored); a device that never gets an IP rolls back after ~10 minutes and
returns to the previous image (no UART recovery needed). NVS values (Wi-Fi
password, device token) are stored unencrypted, as on any ESP32 NVS without
flash encryption; protect physical/UART access. Use `devicesdk flash` for 4 MB boards and recovery.
