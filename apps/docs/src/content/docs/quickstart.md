---
title: Quickstart
description: Get from zero to your first deployment in under 15 minutes
sidebar:
  order: 1
---


## Prerequisites

- **A running DeviceSDK server** - you host it yourself. [Step 1](#step-1-run-the-server) below stands one up with Docker Compose in a couple of minutes.
- **Node.js 22 or newer** - [Download Node.js](https://nodejs.org/) - for the CLI.

## Step 1: Run the Server

DeviceSDK is self-hosted: you run the server, and everything (API, dashboard, device WebSockets) lives in one process on one port. The quickest path is Docker Compose - no repo clone needed.

Copy the following into a file named `docker-compose.yml`:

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
      ALLOW_REGISTRATION: "true"
```

Then start it:

```bash
mkdir -p data && sudo chown -R 1000:1000 data   # bind mount is root-owned by default
docker compose up -d
```

Open `https://localhost:8080` in your browser (production TLS is on by default with a self-signed CA under `./data/tls/`; trust `./data/tls/ca.pem` or accept the one-time warning) and **create the first account** - the first registered user becomes the admin. After that you can set `ALLOW_REGISTRATION=false` to close signups. For a publicly trusted certificate, put a reverse proxy in front and see [TLS with a pinned CA](/guides/self-hosting/#tls-with-a-pinned-ca).

The server runs anywhere Docker does - Raspberry Pi, NUC, or NAS. Behind an HTTPS reverse proxy, also set `SECURE_COOKIES=true`. State persists under `DATA_DIR` (`/data` in the container).

The server advertises itself over **mDNS** as `devicesdk.local`, so once it's up you can reach it at `https://devicesdk.local:8080` from any machine on the LAN - no static IP needed (trust the server CA on each client). To run more than one DeviceSDK server on the same network, give each a distinct name with `MDNS_HOSTNAME` (e.g. `devicesdk-garage` → `devicesdk-garage.local`), or set `MDNS_ENABLED=false` to turn it off.

## Step 2: Connect the CLI to Your Server

Authenticate the CLI against the server you just started:

```bash
npx @devicesdk/cli login
```

The default server uses its built-in HTTPS/WSS certificate, so make Node trust the generated CA and pass the `https://` host. If you put a reverse proxy with a publicly trusted certificate in front, use that URL instead; on an explicit plain-HTTP development server (`TLS_ENABLED=0` + `DEVICESDK_ALLOW_PLAINTEXT=1`) use `http://`.

Copy `DATA_DIR/tls/ca.pem` from the server over a channel you already trust (e.g. scp/SSH) and, if needed, verify it by comparing `openssl x509 -in <DATA_DIR>/tls/ca.pem -noout -fingerprint -sha256` on the server with the same command on the received file.

```bash
export NODE_EXTRA_CA_CERTS=./data/tls/ca.pem        # Node CLI trusts the generated DeviceSDK CA
npx @devicesdk/cli login --host https://localhost:8080  # or your reverse-proxy URL
```

Either way, this runs a browser device-code flow against **your** server and saves an access/refresh token plus the host to `~/.devicesdk/credentials.json`.

## Step 3: Create Your First Project

Initialize a new project:

```bash
npx @devicesdk/cli init hello-world
```

This creates a new directory with:
- `devicesdk.ts` - Project configuration
- `src/devices/` - Your device entrypoints
- Example device code to get started

Navigate into your project:

```bash
cd hello-world
```

## Step 4: Deploy

Deploy your code to your server:

```bash
npx @devicesdk/cli deploy
```

Your scripts are uploaded to your server as a new immutable version, and connected devices reconnect to it.

## Step 5: Stream Logs

Tail device output directly from the terminal - the recommended debugging workflow after deploying:

```bash
npx @devicesdk/cli logs <project-id> <device-id> --tail
```

New log entries stream in as they arrive. Press **Ctrl-C** to stop. See [`devicesdk logs`](/cli/logs/) for filtering by level and other options.

## Step 6: View in Dashboard

Open your server's URL - `https://localhost:8080` (or your server's hostname, accepting/trusting the CA as above) - to reach the dashboard your server serves. From there you can:
- See your deployed projects
- Monitor device connections
- View message logs
- Manage device credentials and API tokens
- Track version history

## Step 7: Store Secrets with Environment Variables

Keep API keys and credentials out of your source code using project-scoped environment variables:

```bash
npx @devicesdk/cli env set DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...
```

Access them in your device script:

```typescript
const webhookUrl = await this.env.VARS.get("DISCORD_WEBHOOK_URL");
```

See [**Environment Variables**](/concepts/env-vars/) for the full reference.

## Next Steps

Now that you have a working project:

- [**Your First Device**](/first-device/) - Learn how to build device entrypoints
- [**CLI Reference**](/cli/) - Explore all available commands
- [**Environment Variables**](/concepts/env-vars/) - Store secrets outside your code
- [**Platform Architecture**](/concepts/architecture/) - Understand how DeviceSDK works

## Need Help?

- [Join our Discord](https://discord.gg/WuNhbXGsBy) for community support
- [Check the FAQ](/resources/faq/) for common questions
- [View troubleshooting guide](/resources/troubleshooting/) if you encounter issues
