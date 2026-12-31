---
title: devicesdk login
description: "Log the CLI in to your server with login, logout and whoami: trust the server's certificate, use DEVICESDK_TOKEN in CI, and fix TLS errors"
sidebar:
  order: 999
---

`devicesdk login` connects the CLI to the DeviceSDK server you run. You need it once per computer, before commands such as `init`, `deploy` and `flash`.

## Usage

```bash
devicesdk login [--host <url>] [--verbose] [--json]
devicesdk logout [--json]
devicesdk whoami [--json]
```

| Flag of `login` | Description |
|---|---|
| `-H, --host <url>` | Server URL, for example `https://devicesdk.local:8080`. It is saved for the next commands |
| `-v, --verbose` | Print more detail |
| `--json` | Print events and a final [JSON document](/cli/#machine-readable-output); doesn't open a browser |

## Log in for the first time

The server uses HTTPS with its own certificate authority (CA). Your computer doesn't know that CA, so give Node.js a copy of it first.

1. Copy `tls/ca.pem` from the data directory of the server, over a channel you trust such as SSH:

   ```bash
   mkdir -p ~/.devicesdk
   scp user@server:/path/to/data/tls/ca.pem ~/.devicesdk/ca.pem
   ```

2. Check that you got the right file. Run this command on the server and on your computer, each with its own path, and compare the results:

   ```bash
   openssl x509 -in ~/.devicesdk/ca.pem -noout -fingerprint -sha256
   ```

3. Tell Node.js to trust it. Add this line to your shell profile, because Node.js reads the variable when a command starts:

   ```bash
   export NODE_EXTRA_CA_CERTS="$HOME/.devicesdk/ca.pem"
   ```

4. Log in, and approve the code in the browser page that opens:

   ```bash
   devicesdk login --host https://devicesdk.local:8080
   devicesdk whoami
   ```

You can skip steps 1 to 3 when a [reverse proxy](/guides/self-hosting/#reverse-proxy-and-https) with a publicly trusted certificate is in front of the server.

The code is valid for up to 10 minutes. The CLI saves the server address and the tokens in `~/.devicesdk/credentials.json`, which only your user can read, and renews the access token by itself.

## How the CLI finds the server

The first one that exists wins:

1. `DEVICESDK_API_URL`
2. `--host`, in the commands that have it
3. The address saved by `devicesdk login`
4. A search on the local network (mDNS). It waits up to 1.5 seconds.

The search finds servers with any name and port, and knows if they use HTTPS. It takes the one called `devicesdk`, or the only one that answers. If there are several and none has that name, the CLI lists them and you choose one with `--host`. To always use another name, set `DEVICESDK_MDNS_HOSTNAME`, without `.local`.

A server that is too old to announce its port is found only by its name, and the CLI then uses `http://<ip>:8080`. If it answers with the error `tls_required`, use `--host https://...`.

Write the scheme in the URL: the CLI reads `192.168.1.42:8080` as `http://192.168.1.42:8080`.

## Switch to another server

Run `login` again with the other address. A token from one server doesn't work on another:

```bash
devicesdk login --host https://192.168.1.50:8080
```

## logout

`devicesdk logout` revokes the tokens on the server and deletes `~/.devicesdk/credentials.json`, with the saved server address.

```bash
devicesdk logout
```

With `--json`, `data` has `loggedOut`, `credentialsRemoved`, `hadCredentials` and `tokenRevoked`.

## whoami

`devicesdk whoami` shows the user you are logged in as. Use it to check that the login works.

```bash
devicesdk whoami --json
```

```json
{ "ok": true, "command": "whoami", "data": { "id": "3f0c...", "email": "you@example.com" } }
```

## Use a token in CI

Set two variables instead of running `login`. `DEVICESDK_TOKEN` wins over the saved login:

```bash
export DEVICESDK_API_URL=https://devicesdk.example.com
export DEVICESDK_TOKEN=dsdk_your_token
devicesdk deploy
```

Create the token on the **API Tokens** page of the dashboard with the smallest scopes that work. `deploy` needs `read` and `write`; `flash` also needs `hardware`. See the [scope reference](/concepts/auth/#scope-reference). The CI machine must reach the server and trust its certificate.

## Log in from a script or an agent

`devicesdk login --json` prints the address to open and then waits for the approval:

```json
{ "event": "auth_url", "url": "https://devicesdk.local:8080/...", "code": "ABCD-1234" }
{ "ok": true, "command": "login", "data": { "email": "you@example.com", "host": "https://devicesdk.local:8080", "expiresAt": 1765450000000 } }
```

If it fails, `error.code` is `login_denied`, `login_timeout` or `auth_failed`, or one of the TLS codes below.

## TLS and connection errors

Every command returns these codes when it can't connect safely. Never turn off TLS verification to get past them.

| `error.code` | Meaning | What to do |
|---|---|---|
| `tls_untrusted_ca` | Node.js doesn't trust the CA of the server | Follow [Log in for the first time](#log-in-for-the-first-time) |
| `tls_hostname_mismatch` | The certificate doesn't cover the name or IP you used | Use a name or IP that the certificate has, or create a certificate for that name |
| `tls_cert_expired`, `tls_cert_not_yet_valid` | The certificate is out of its dates, or a clock is wrong | Check both clocks. Restart the server to renew its certificate |
| `tls_required` | You used `http://` and the server uses TLS | Use `https://`. If you sent a token over `http://` on a network you don't trust, revoke it |
| `plaintext_server` | You used `https://` and the server answers plain HTTP | Turn on TLS. Use `http://` only with your own development server (`TLS_ENABLED=0` and `DEVICESDK_ALLOW_PLAINTEXT=1`) |
| `tls_identity_changed` | The CA is not the one that `tls status` saw the first time | Find out why. If you changed it on purpose, use `--insecure` |
| `tls_identity_unavailable` | `tls status` or `tls fingerprint` found no TLS at that address | Use the `https://` address of the server or of its reverse proxy |

## Related

- [`missing_credentials`](/errors/missing_credentials/) - you are not logged in
- [`invalid_cli_token`](/errors/invalid_cli_token/) - the login expired or was revoked
- [Authentication](/concepts/auth/) - token types and scopes
- [TLS with a pinned CA](/guides/self-hosting/#tls-with-a-pinned-ca) - how the server creates its certificates
