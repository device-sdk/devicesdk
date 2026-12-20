---
title: devicesdk login
description: Authenticate the CLI against the DeviceSDK server you run
sidebar:
  order: 999
---


## Usage

```bash
devicesdk login [--host https://<server>:8080] [--json]
devicesdk logout [--json]
devicesdk whoami [--json]
```

## Description

DeviceSDK is self-hosted, so the CLI needs to know which server to talk to. On most networks you can just run:

```bash
devicesdk login
```

The CLI auto-discovers your server over mDNS (default name: `devicesdk.local`). Pass `--host` when:

- your network doesn't support mDNS (common on some corporate or VPN setups)
- you set a custom `MDNS_HOSTNAME` on the server
- the CLI is running on the same machine as the server
- you want to target a server that isn't the default `devicesdk.local`

```bash
devicesdk login                                       # mDNS auto-discovery (devicesdk.local) - the default, no flag needed
devicesdk login --host https://localhost:8080          # CLI on same machine as the server
devicesdk login --host https://192.168.1.42:8080       # by IP
```

`devicesdk login` opens your browser to run a device-code flow against **your** server, then writes the access/refresh token pair **and the host** to `~/.devicesdk/credentials.json` (file mode `0600`). Subsequent CLI calls reuse the saved host and tokens automatically; the access token rotates on its own via the refresh token.

## logout

Production servers use built-in HTTPS with a self-signed CA; make Node trust the
server CA before logging in (for example
`export NODE_EXTRA_CA_CERTS=/path/to/data/tls/ca.pem`), or terminate TLS at a
reverse proxy with a publicly trusted certificate. Plain `http://` hosts work
only on an explicit development server (`TLS_ENABLED=0` and
`DEVICESDK_ALLOW_PLAINTEXT=1`).

`devicesdk logout` removes `~/.devicesdk/credentials.json` and revokes the refresh token server-side.

## whoami

`devicesdk whoami` prints the currently-authenticated user. Pass `--json` for machine-readable output:

```json
{ "ok": true, "command": "whoami", "data": { "id": "user_…", "email": "you@example.com" } }
```

`devicesdk login --json` is non-interactive: it does not open a browser, emits
`{"event":"auth_url","url":…,"code":…}`, keeps polling the device-code flow,
and finishes with the standard success envelope once you approve the code. See
[Machine-readable output](/cli/#machine-readable-output) for the full contract.

## CI / non-interactive auth

Set `DEVICESDK_TOKEN` to a `dsdk_…` API token issued from your dashboard's *Tokens* page (the dashboard your server serves). The CLI checks this env var before falling back to `~/.devicesdk/credentials.json`. In CI, also set the server URL with `DEVICESDK_API_URL` since there's no saved credentials file there:

```bash
export DEVICESDK_API_URL=https://<server>:8080
export DEVICESDK_TOKEN=dsdk_…
devicesdk deploy
```

Use a token with the *minimum* scope needed - most CI flows only need `deploy` and `flash`.

## Switching servers

`DEVICESDK_API_URL` overrides the host saved in `~/.devicesdk/credentials.json`. A token issued against one server is **not** accepted by another, so re-run `login` if you switch:

```bash
devicesdk login --host https://192.168.1.50:8080
```

## Related

- [`missing_credentials`](/errors/missing_credentials/) - error reference for the unauthenticated path.
- [`invalid_cli_token`](/errors/invalid_cli_token/) - error reference for the expired/revoked path.
- [`devicesdk env`](/concepts/env-vars/) - for project-scoped *secrets*; tokens are user-scoped.
