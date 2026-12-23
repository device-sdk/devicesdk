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
reverse proxy with a publicly trusted certificate. Copy `DATA_DIR/tls/ca.pem`
from the server over a channel you already trust (e.g. `scp`/SSH) and verify it
by comparing `openssl x509 -in <DATA_DIR>/tls/ca.pem -noout -fingerprint -sha256`
on the server with the same command on the received file.
`NODE_EXTRA_CA_CERTS` must be set **before** the Node process starts (export it
in the shell or prefix the command). Plain `http://` hosts work only on an
explicit development server (`TLS_ENABLED=0` and `DEVICESDK_ALLOW_PLAINTEXT=1`).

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

## TLS and connection errors

`login` and every other command return stable JSON error codes with an
actionable `hint` when TLS or the URL scheme is wrong:

| `error.code` | Meaning | What to do |
|---|---|---|
| `tls_untrusted_ca` | The server's CA is not trusted by Node | Copy `DATA_DIR/tls/ca.pem` from the server over a channel you already trust (e.g. `scp`/SSH), compare `openssl x509 -in <DATA_DIR>/tls/ca.pem -noout -fingerprint -sha256` on the server with the same command on the received file, and set `NODE_EXTRA_CA_CERTS=/path/to/ca.pem` before Node starts. Use `devicesdk tls status`/`GET /v1/admin/tls` only from a machine that already trusts the CA (never run client-side `tls fingerprint` to bootstrap trust). Never disable TLS verification. |
| `tls_hostname_mismatch` | The certificate SANs do not cover the host | Use a hostname/IP listed in the SANs, or regenerate the server certificate/reverse-proxy certificate for that name. |
| `tls_cert_expired` / `tls_cert_not_yet_valid` | Certificate clock/validity problem | Restart the server to rotate the leaf under `DATA_DIR/tls/` or fix the client clock; trust the CA with `NODE_EXTRA_CA_CERTS` if it changed. |
| `tls_required` | `http://` was used against a TLS server | Switch to `https://<host>:<port>` and trust `DATA_DIR/tls/ca.pem` with `NODE_EXTRA_CA_CERTS` before Node starts. If any request went over `http://` on an untrusted network, revoke/rotate the token you used: it may have been sent in cleartext. |
| `plaintext_server` | `https://` was used against a server answering plain HTTP | Use `http://<host>:<port>` only if this is your own server in explicit plaintext mode (`TLS_ENABLED=0` + `DEVICESDK_ALLOW_PLAINTEXT=1`), or enable TLS. |
| `tls_identity_unavailable` | `tls status` (without `--insecure`) or `tls fingerprint` was pointed at `http://` where no TLS identity could be inspected | Use an `https://` URL for a server with TLS enabled or an HTTPS reverse proxy; a plain HTTP endpoint has no TLS identity to inspect at that URL. |

When no scheme is given (`--host <host:port>` or `DEVICESDK_API_URL`), the CLI
keeps assuming `http://` for backwards compatibility with plaintext servers;
mDNS discovery also returns `http://<ip>:<port>` because the server advertises
only its address. Against a default TLS server this fails with `tls_required`
and the hint tells you to use `https://` plus `NODE_EXTRA_CA_CERTS`.

## Related

- [`missing_credentials`](/errors/missing_credentials/) - error reference for the unauthenticated path.
- [`invalid_cli_token`](/errors/invalid_cli_token/) - error reference for the expired/revoked path.
- [`devicesdk env`](/concepts/env-vars/) - for project-scoped *secrets*; tokens are user-scoped.
