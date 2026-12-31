---
title: Self-hosting guide
description: Run the DeviceSDK server with Docker Compose - every environment variable, HTTPS and the server's own CA, reverse proxy (Caddy, nginx), daily backups, restore, updates and mDNS
sidebar:
  order: 5
---

The DeviceSDK server is one Docker image and one port (8080). It serves the dashboard, the API, the MCP endpoint and the WebSocket that your devices connect to. All its data is in one folder.

You need a computer that is always on and runs Docker: a Raspberry Pi 4 or 5, a mini PC, a NAS or a virtual machine. The image exists for `amd64` and `arm64`.

## Docker Compose (recommended)

These steps are for Linux. See [Docker without host networking](#docker-without-host-networking) for Docker Desktop.

1. Save this as `docker-compose.yml`:

   ```yaml
   services:
     devicesdk:
       image: ghcr.io/device-sdk/devicesdk:latest
       restart: unless-stopped
       network_mode: host
       volumes:
         - ./data:/data
       environment:
         ALLOW_REGISTRATION: "false"
         TZ: Europe/Lisbon
   ```

2. Create the data folder. The server runs as user 1000 and must be able to write to it:

   ```bash
   mkdir -p data && sudo chown -R 1000:1000 data
   ```

3. Start the server and check that it answers:

   ```bash
   docker compose up -d
   curl -k https://localhost:8080/health
   ```

   The answer is `{"success":true,"result":{"status":"ok"}}`.

4. Open `https://devicesdk.local:8080` or `https://<server-ip>:8080` and create the first account.

The browser warns about the certificate, because the server made it itself. Accept it, or [trust the CA of the server](#trust-the-ca-on-your-computers).

The first account can always be created, also with `ALLOW_REGISTRATION: "false"`. After it, sign-ups are closed. Create it right away: until then, anyone who can reach the server can. See the [security guide](/guides/security/#account-model) for what an account can do.

Next, [connect the CLI](/quickstart/) and [flash a device](/cli/flash/).

### Docker without host networking

With `network_mode: host`, the container uses the network of the computer. The server needs that for two things: to announce `devicesdk.local` on your network, and to put the address of the computer in its certificate.

If you publish the port instead (`ports: ["8080:8080"]`), `https://localhost:8080` works, but devices and other computers cannot find `devicesdk.local` and the certificate does not include the IP address of the computer. Devices refuse a certificate for another name. To make it work:

1. Choose a name, and point it to the IP address of the computer in the DNS of your router.
2. Give the container that name. The server puts it in the certificate:

   ```yaml
   services:
     devicesdk:
       image: ghcr.io/device-sdk/devicesdk:latest
       restart: unless-stopped
       hostname: devicesdk.home.arpa
       ports:
         - "8080:8080"
       volumes:
         - ./data:/data
       environment:
         ALLOW_REGISTRATION: "false"
   ```

3. Use `devicesdk.home.arpa:8080` as the server address when you flash a device. The address can have up to 32 characters.

## Environment variables

Set them under `environment:` in `docker-compose.yml`, then run `docker compose up -d`. For on/off settings, `false`, `0`, `no` and `off` mean off; any other value means on. An invalid number, URL or choice stops the server at start, with the reason in the log.

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `8080` | Port of the server. |
| `DATA_DIR` | `/data` in Docker, `./data` otherwise | Folder with the database, scripts, keys, firmware cache and backups. |
| `ALLOW_REGISTRATION` | `true` | `false` closes sign-ups after the first account. |
| `TZ` | UTC in Docker | Time zone of the server, for `BACKUP_HOUR`. Crons have [their own](/concepts/cron-scheduling/#time-zones). |
| `LOG_FILE` | `DATA_DIR/server.log` | Server log. A new file starts at 10 MB and 5 old ones are kept. `docker compose logs` shows the same lines. |
| `SCRIPT_BLOCK_TIMEOUT_MS` | `10000` | A device script that blocks its thread for this long is stopped and started again. Lowest value: `1000`. |
| `API_TOKEN_SECRET` | created in `DATA_DIR/.api-token-secret` | Key for token hashes and for [secret variables](/concepts/env-vars/#secret-variables). A new value invalidates every token, session and device credential. If you set it, keep a copy: backups do not include it. |
| `MDNS_ENABLED` | `true` | Announces the server on the network as `<MDNS_HOSTNAME>.local`, and as the service `_devicesdk._tcp`. |
| `MDNS_HOSTNAME` | `devicesdk` | Name for mDNS, without `.local`. It is also in the certificate. |
| `TLS_ENABLED` | `true` | HTTPS with the server's own certificate. `false` also needs `DEVICESDK_ALLOW_PLAINTEXT=true`. |
| `DEVICESDK_ALLOW_PLAINTEXT` | `false` | Allows `TLS_ENABLED=false`. |
| `SECURE_COOKIES` | `true`; `false` on a plain HTTP server without `TRUST_PROXY` | Browsers only send the session cookie over HTTPS. Set `false` only for a [plain HTTP server](#plain-http-for-development). |
| `TLS_PINNED_CA_FILE` | - | Extra CA that devices trust. See [Devices through the proxy](#devices-through-the-proxy). |
| `TLS_ROTATION_INTERVAL_MS` | `43200000` (12 h) | How often the server checks if its certificate needs to be renewed. |
| `MQTT_ENABLED` | `false` | `true` lets boards connect with [MQTT](/guides/mqtt/) too. |
| `MQTT_PORT` | `8883`; `1883` without TLS | Port of the MQTT broker. |
| `PLUGINS_DIR` | `DATA_DIR/plugins` | Folder with [other transports](/guides/mqtt/#other-transports) as `.js` files. |
| `TRUST_PROXY` | `false` | Reads the client address and protocol from `X-Forwarded-For` and `X-Forwarded-Proto`. Only behind a [reverse proxy](#reverse-proxy-and-https). |
| `PUBLIC_URL` | - | Address that people use from outside, for example `https://devicesdk.example.com`. Allows that name on `/mcp`; an `https` address is also the OAuth issuer. |
| `BACKUP_DAILY` | `true` | `false` turns the [daily backup](#daily-backup) off. |
| `BACKUP_HOUR` | `3` | Hour of the daily backup, 0 to 23, in the time zone of `TZ`. |
| `BACKUP_KEEP_DAILY` | `7` | Days of daily backups to keep, on the server and in each copy. `0` keeps all. |
| `BACKUP_PASSPHRASE` | created in `DATA_DIR/.backup-passphrase` | Passphrase of the daily backup, at least 12 characters. |
| `BACKUP_PASSPHRASE_FILE` | - | File to read the passphrase from. |
| `BACKUP_COPY_DIR` | - | Folder that receives a copy of each daily backup. It must exist. |
| `BACKUP_S3_BUCKET` | - | S3 bucket that receives a copy. Needs the two keys. |
| `BACKUP_S3_ACCESS_KEY_ID` | - | Access key of the bucket. |
| `BACKUP_S3_SECRET_ACCESS_KEY` | - | Secret key of the bucket. |
| `BACKUP_S3_ENDPOINT` | AWS | URL of another S3 service, such as R2, B2 or MinIO. |
| `BACKUP_S3_REGION` | - | Region of the bucket. |
| `BACKUP_S3_PREFIX` | - | Folder inside the bucket. |
| `BACKUP_KEEP` | `10` | How many backups made by hand to keep. `0` keeps all. |
| `BACKUP_KEEP_PRE_RESTORE` | `3` | How many of the backups made before a restore to keep. `0` keeps all. |
| `ALERT_WEBHOOK_URL` | - | Sends [alerts](/guides/alerts/) to this URL as JSON. |
| `ALERT_WEBHOOK_SECRET` | - | Signs those requests. |
| `ALERT_NTFY_URL` | - | Sends alerts to this ntfy topic. |
| `ALERT_NTFY_TOKEN` | - | Access token of the ntfy topic. |
| `ALERT_OFFLINE_DELAY_SECONDS` | `120` | How long a device is offline before the alert, up to a week. |
| `ALERT_ERROR_COOLDOWN_SECONDS` | `3600` | Shortest time between two script-error alerts of a device, up to a week. |
| `METRICS_TOKEN` | - | Turns on [Prometheus metrics](/guides/prometheus-metrics/) with this token. |
| `METRICS_TOKEN_FILE` | - | File to read that token from. |
| `MCP_ALLOWED_HOSTS` | - | More names that `/mcp` accepts, separated by commas, without scheme or port. See [Host and Origin checks](/mcp/#host-and-origin-checks). |
| `MCP_LEGACY_CLIENTS` | `stateless` | `reject` refuses MCP clients of the 2025 protocol. |
| `MCP_RATE_LIMIT_REQUESTS_PER_MIN` | `240` | Requests to `/mcp` per minute and token. `0` turns a limit off, here and in the next four. |
| `MCP_RATE_LIMIT_READ_PER_MIN` | `120` | Calls to tools that read. |
| `MCP_RATE_LIMIT_WRITE_PER_MIN` | `30` | Calls to tools that write. |
| `MCP_RATE_LIMIT_HARDWARE_PER_MIN` | `20` | Calls to tools that command a device. |
| `MCP_RATE_LIMIT_ADMIN_PER_MIN` | `10` | Calls to admin tools. |
| `SIMULATE_SANDBOX` | `auto` | `auto`, `off` or `unsafe`. See [Simulation](#simulation-devicesdk_simulate). |
| `SIMULATE_INLINE` | `true` | `false` only lets the simulation run the deployed script. |
| `OAUTH_CIMD_ENABLED` | `false` | Accepts OAuth clients that identify themselves with a [metadata document](/concepts/auth/#oauth-client-registration-and-issuer-identification). Needs an `https` `PUBLIC_URL` and the next variable, and no `HTTP_PROXY`, `HTTPS_PROXY` or `ALL_PROXY`. |
| `OAUTH_CIMD_ALLOWED_HOSTS` | - | Hosts of those documents, separated by commas: a name, `*.example.com` or `*`. |
| `OAUTH_CIMD_CACHE_TTL_SECONDS` | `3600` | How long a document is kept, 60 to 86400. |
| `OAUTH_CIMD_CACHE_MAX_ENTRIES` | `256` | How many documents are kept. |
| `OAUTH_CIMD_MAX_CONCURRENCY` | `8` | Downloads at the same time. |
| `OAUTH_CIMD_RATE_PER_URL_PER_MIN` | `20` | Lookups per minute of one document. `0` turns a limit off, here and in the next three. |
| `OAUTH_CIMD_RATE_PER_HOST_PER_MIN` | `60` | Lookups per minute on one host. |
| `OAUTH_CIMD_RATE_PER_IP_PER_MIN` | `60` | Lookups per minute from one client address. |
| `OAUTH_CIMD_RATE_GLOBAL_PER_MIN` | `240` | Lookups per minute in total. |
| `FIRMWARE_REPO` | `device-sdk/devicesdk` | GitHub repository with the firmware releases. Only for a fork. |
| `ENV` | `production` | `local` is for the development of DeviceSDK. |

The image also sets `PUBLIC_DIR`, `MIGRATIONS_DIR`, `DOCS_INDEX_PATH`, `SCRIPT_WORKER_BUNDLE` and `SIMULATE_CHILD_BUNDLE`, the locations of its own files. Do not change them.

### Simulation (`devicesdk_simulate`)

AI agents can run a script without a board, with the [MCP](/mcp/#simulating-without-hardware) tool `devicesdk_simulate`. `SIMULATE_SANDBOX` controls what it may run:

- `auto` - the deployed script always. Code that the agent sends only runs inside a [bubblewrap](https://github.com/containers/bubblewrap) sandbox, if the server finds one that works. The Docker image has none, so there it is refused with `simulation_inline_disabled`.
- `off` - nothing.
- `unsafe` - also code that the agent sends, without a sandbox. That code can read the files of the server.

Without bubblewrap, the deployed script has the same access to the server as it normally has.

## TLS with a pinned CA

The server uses HTTPS from the first start. It creates its own certificate authority (CA) in `DATA_DIR/tls/` and signs its certificate with it. A device gets this CA when you flash it, and only connects to a server with a certificate from it. This is called pinning.

The certificate is valid for `localhost`, `<MDNS_HOSTNAME>.local`, the host name and the IP addresses of the server. The server renews it by itself: 30 days before it expires, or when a name or address changes. Devices reconnect after that, and nothing has to be flashed again, because the CA stays the same.

Keep `DATA_DIR/tls/` safe, in a [backup](#backup-and-restore). Without it, the server creates a new CA and you have to flash every device over USB again.

### Trust the CA on your computers

Do this on each computer that uses the CLI, an MCP client or the dashboard without a warning.

1. Copy `ca.pem` from the server in a way that you already trust, such as SSH:

   ```bash
   ssh my-server 'sudo cat /path/to/data/tls/ca.pem' > devicesdk-ca.pem
   ```

2. Compare its fingerprint with the one of the original file. Run this on both computers:

   ```bash
   openssl x509 -in devicesdk-ca.pem -noout -fingerprint -sha256
   ```

3. For the CLI and other Node.js programs, set this before you start them:

   ```bash
   export NODE_EXTRA_CA_CERTS="$PWD/devicesdk-ca.pem"
   npx @devicesdk/cli tls status
   ```

   For the browser, import the file as a certificate authority in the browser or the operating system.

[`devicesdk tls`](/cli/tls/) shows the names in the certificate and warns when the CA of a known server changes.

### Plain HTTP for development

The server can run without TLS, for example to work on the dashboard:

```yaml
environment:
  TLS_ENABLED: "false"
  DEVICESDK_ALLOW_PLAINTEXT: "true"
```

Do not use this for a real installation. Passwords and tokens travel unencrypted, and the released firmware does not connect: it always uses TLS.

## Reverse proxy and HTTPS

You need a reverse proxy to reach the dashboard with a certificate that every browser trusts, on port 443 or from the internet. On your own network you do not need one.

The simplest setup leaves TLS on in the server. People and agents use the proxy; devices keep connecting directly to port 8080.

1. Add this to the server and restart it:

   ```yaml
   environment:
     TRUST_PROXY: "true"
     PUBLIC_URL: "https://devicesdk.example.com"
   ```

2. Copy `DATA_DIR/tls/ca.pem` to a place that the proxy can read, for example `/etc/devicesdk-ca.pem`. The proxy uses it to check the server.
3. Configure [Caddy](#caddy) or [nginx](#nginx). The examples run on the same computer as the server.
4. When you flash a device from the dashboard, enter the direct address of the server, for example `devicesdk.local:8080`, instead of the name of the proxy. With the CLI, use `devicesdk flash <device> --host https://devicesdk.local:8080`.

The proxy must replace `X-Forwarded-For` and `X-Forwarded-Proto` with its own values. If it passes on what the client sent, anyone can get around the login rate limit.

### Caddy

Caddy gets and renews the certificate by itself:

```caddyfile
devicesdk.example.com {
	reverse_proxy https://localhost:8080 {
		header_up Host {host}
		transport http {
			tls_trust_pool file /etc/devicesdk-ca.pem
		}
	}
}
```

### nginx

Get a certificate first, for example with `certbot certonly --standalone -d devicesdk.example.com`.

```nginx
server {
    listen 443 ssl;
    server_name devicesdk.example.com;

    ssl_certificate     /etc/letsencrypt/live/devicesdk.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/devicesdk.example.com/privkey.pem;

    client_max_body_size 16m;

    location / {
        proxy_pass https://127.0.0.1:8080;
        proxy_ssl_trusted_certificate /etc/devicesdk-ca.pem;
        proxy_ssl_verify on;
        proxy_ssl_name localhost;
        proxy_ssl_server_name on;

        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 3600s;
    }
}
```

Check the result with `curl https://devicesdk.example.com/health`.

### Devices through the proxy

Devices can also connect through the proxy, for example from another place. They only trust pinned CAs, not the public ones, so this does not work with a Let's Encrypt certificate. The proxy needs a certificate from your own CA:

- Set `TLS_PINNED_CA_FILE` to the PEM file of that CA. It must contain one CA certificate with an EC P-256 key, of up to 1536 bytes. The server does not start with another kind.
- Flash each device over USB with the address of the proxy.
- When you change this CA, flash the devices again.

If the proxy connects to the server without TLS, also set `TLS_ENABLED=false`, `DEVICESDK_ALLOW_PLAINTEXT=true` and `TRUST_PROXY=true`, leave `SECURE_COOKIES` on, and do not let anything else reach port 8080.

## MCP over the LAN

MCP clients can sign in with OAuth, which needs HTTPS. The server has it from the start, so [trust its CA](#trust-the-ca-on-your-computers) on the computer of the client and use:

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

Over plain HTTP, the OAuth addresses answer `403 oauth_requires_https`, except from the server itself (`localhost`). Behind a proxy, this also happens when `TRUST_PROXY` is off or the proxy does not send `X-Forwarded-Proto: https`.

Without OAuth, use an API token. Create one on the **API Tokens** page of the dashboard and send it as a header:

```json
{
  "mcpServers": {
    "devicesdk": {
      "type": "http",
      "url": "https://devicesdk.local:8080/mcp",
      "headers": { "Authorization": "Bearer YOUR_API_TOKEN" }
    }
  }
}
```

If `/mcp` answers `403` with `Invalid Host`, add the name to `PUBLIC_URL` or `MCP_ALLOWED_HOSTS`. See the [MCP guide](/mcp/) for clients, scopes and limits.

## Backup and restore

A backup is one `.tar.gz` file with the whole server: the database, every deployed script, `.api-token-secret`, the firmware signing keys and `tls/`. It does not include the server log or the firmware cache, which the server downloads again.

Only the owner of the server, its oldest account, can create, list and download backups.

Whoever can open a backup can read your secret variables and act as your server. Keep it encrypted, and keep the passphrase in another place.

### Daily backup

The server creates an encrypted backup every day at 03:00 in `DATA_DIR/backups/` and keeps the last 7 days. If it is off at that hour, it does it after the next start.

This helps after a bad change, but not when the disk fails: the backups and the passphrase (`DATA_DIR/.backup-passphrase`) are on it. So set your own passphrase and a place for a copy:

```yaml
services:
  devicesdk:
    volumes:
      - ./data:/data
      - /mnt/nas/devicesdk:/backups
    environment:
      BACKUP_PASSPHRASE: "a long passphrase that you also keep elsewhere"
      BACKUP_COPY_DIR: /backups
```

Or copy to a bucket on AWS S3, Cloudflare R2, Backblaze B2 or MinIO, instead of the folder or as well:

```yaml
environment:
  BACKUP_PASSPHRASE: "a long passphrase that you also keep elsewhere"
  BACKUP_S3_BUCKET: my-backups
  BACKUP_S3_ENDPOINT: https://ACCOUNT_ID.r2.cloudflarestorage.com
  BACKUP_S3_ACCESS_KEY_ID: "..."
  BACKUP_S3_SECRET_ACCESS_KEY: "..."
```

Test it with `devicesdk backup run`, or with **Back up now** on the **Settings** page of the dashboard. That page and `devicesdk backup list` show the last backup and the state of each copy.

- The folder must exist and user 1000 must be able to write to it. The server does not create it, because a missing folder usually is a disk that is not mounted.
- Give each server its own folder or `BACKUP_S3_PREFIX`: the server deletes the old daily backups that it finds there.
- A failed backup or copy is tried again every hour. You get an [alert](/guides/alerts/) at most once a day.
- The S3 copy is a single upload, and most services limit that to 5 GB.

### Back up by hand

```bash
printf '%s' 'a long passphrase' > ~/.devicesdk-backup.pass
chmod 600 ~/.devicesdk-backup.pass

devicesdk backup create --passphrase-file ~/.devicesdk-backup.pass
devicesdk backup list
devicesdk backup download <id> --out devicesdk-backup.tar.gz
devicesdk backup verify devicesdk-backup.tar.gz --passphrase-file ~/.devicesdk-backup.pass
```

The passphrase is required and needs at least 12 characters. See [`devicesdk backup`](/cli/backup/) for the options. The same is in the API (`POST /v1/admin/backup`, `GET /v1/admin/backups`, `GET /v1/admin/backups/<id>`) and needs the `admin` scope.

Do not copy `devicesdk.sqlite` while the server runs. The copy can be damaged.

### Restore

A restore replaces the data of the server, so you run it on the server computer while the server is stopped. The Docker image does not include the command: you need [Bun](https://bun.sh) 1.3.14 or later, Node.js 22 or later, pnpm and the source code.

1. Prepare the source code, in the same version as the server:

   ```bash
   git clone https://github.com/device-sdk/devicesdk.git
   cd devicesdk
   pnpm install --frozen-lockfile
   pnpm build --filter @devicesdk/core
   cd apps/server
   ```

2. Stop the server, with `docker compose stop devicesdk` in the folder of `docker-compose.yml`. Always do this first: the command cannot see a server that runs in a container.
3. Check the backup. This changes nothing. Use absolute paths; `DATA_DIR` is the folder that you mounted as `/data`:

   ```bash
   DATA_DIR=/path/to/data bun run restore -- /path/to/backup.tar.gz \
     --passphrase-file /path/to/passphrase --dry-run
   ```

   For a daily backup without `BACKUP_PASSPHRASE`, the passphrase file is `/path/to/data/.backup-passphrase`.

4. Restore it:

   ```bash
   DATA_DIR=/path/to/data bun run restore -- /path/to/backup.tar.gz \
     --passphrase-file /path/to/passphrase --force
   sudo chown -R 1000:1000 /path/to/data
   ```

5. Start the server with `docker compose start devicesdk`.

The command checks every file before it changes anything, and first saves the current data as `backups/pre-restore-….tar.gz`. That file is **not encrypted**. If a step fails, the old data comes back.

- A backup from a newer server is refused: update the server first. A backup from an older one is upgraded.
- Without `--force`, the command stops with exit code 3 when `DATA_DIR` already has data.
- If the restore was interrupted, for example by a power cut, the server does not start. Bring the old data back with `DATA_DIR=/path/to/data bun run restore -- --recover`.
- If you set `API_TOKEN_SECRET`, use the same value on the restored server.

### Automated restore drill

To see that backup and restore work, without touching your data, run this in the source code:

```bash
bun scripts/restore-drill.ts
```

It starts a temporary server, fills it with test data, creates an encrypted backup and restores it to a second server. Then it checks the database, secrets, keys and tokens, and connects a simulated device. It deletes its files at the end; `--keep` keeps them, and `--root <dir>` chooses where they go.

## Updating

```bash
devicesdk backup run
docker compose pull
docker compose up -d
```

The server updates its database at the start. It cannot go back: to return to an older version, restore a backup that you made with it.

Each version brings the matching device firmware, which the server downloads from GitHub. Your devices keep their firmware until you update them.

### Over-the-air updates

Boards get new firmware over the network, from the **Firmware** page of the project or with `devicesdk ota update`. See [Updating firmware](/guides/updating-firmware/) for the steps and [OTA signing](/guides/ota-signing/) for how updates are verified.

## Network and firewall

| Port | For | Open it to |
|---|---|---|
| 8080/TCP | Dashboard, API and devices | Your network |
| 5353/UDP | mDNS (`devicesdk.local`) | Your network |
| 443/TCP | The reverse proxy, if you have one | Who needs it |

The server needs the internet to download the device firmware from GitHub, and to check a release before it updates devices over the network. It works without internet otherwise.

### mDNS hostnames

The server announces itself as `devicesdk.local`. If you have more than one server on the same network, give each its own mDNS hostname:

```yaml
environment:
  MDNS_HOSTNAME: "devicesdk-lab" # https://devicesdk-lab.local:8080
```

The CLI [finds them](/cli/login/#how-the-cli-finds-the-server) by themselves. To list them with another tool, run `avahi-browse -r _devicesdk._tcp` on Linux or `dns-sd -B _devicesdk._tcp` on a Mac.

A device belongs to the server that it was flashed for. Flash it again after you change the name.

Each server needs its own `DATA_DIR` and its own `API_TOKEN_SECRET`. Do not put `DATA_DIR` on a network share (NFS, SMB): SQLite can lose data there.

## Troubleshooting

Start with `docker compose logs --tail 50 devicesdk`.

| Problem | Reason and solution |
|---|---|
| The container restarts, and the log says `EACCES` or `unable to open database file` | User 1000 cannot write to the data folder. Run `sudo chown -R 1000:1000 data`. |
| The log says `Refusing to start` | Another server uses the same `DATA_DIR`, or a restore was interrupted. The message says which file or command solves it. |
| `devicesdk.local` is not found | The container does not use [host networking](#docker-without-host-networking), or the network blocks mDNS. Use the IP address or a DNS name. |
| `tls_untrusted_ca` or a browser warning | [Trust the CA](#trust-the-ca-on-your-computers) on that computer. |
| `tls_hostname_mismatch` | The certificate does not include the address that you use. `devicesdk tls status` with an address that works lists the ones it has. |
| The login page comes back after you sign in | You use plain HTTP, but the server has `TRUST_PROXY` or `SECURE_COOKIES` on. Use HTTPS. |
| A device does not connect after flashing | It cannot reach the address that it was flashed with, or the certificate does not include it. Flash it with one that `devicesdk tls status` lists. |
| "Firmware is not currently published" when you flash | The server could not download the firmware from GitHub. Check its internet access and restart it. |

To monitor the server, use `GET /health` (it runs) and `GET /ready` (it can write to the database), [Prometheus metrics](/guides/prometheus-metrics/) and [alerts](/guides/alerts/).
