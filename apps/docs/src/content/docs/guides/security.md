---
title: Security guide
description: Account model, first-user bootstrap, API token scoping, script trust model, and ALLOW_REGISTRATION
sidebar:
  order: 6
---


DeviceSDK is a self-hosted, single-tenant server. Security decisions that cloud platforms handle for you become your responsibility as the operator. This guide covers the account model, authentication, API token scoping, the script execution trust model, and hardening recommendations.

## Account model

DeviceSDK uses a **local account model** - there is no third-party identity provider, OAuth sign-in, or phone-home to devicesdk.com. All accounts and credentials are stored in the SQLite database on your server.

- Accounts are created through the dashboard sign-up page.
- The first account created on a fresh server is always allowed, regardless of `ALLOW_REGISTRATION`.
- After the first account is created, set `ALLOW_REGISTRATION=false` to prevent further sign-ups.
- There is no built-in role system - all accounts have equal access to all devices and scripts on the server.

## First-user bootstrap risk

On a fresh install, **registration is open until the first account is created**. If your server is reachable from the internet before you complete setup, an attacker could claim the first account.

**Mitigate this:**
1. Keep the server firewalled or LAN-only during initial setup.
2. Immediately create your admin account after the container first starts.
3. Set `ALLOW_REGISTRATION=false` in your environment and restart the container.

```yaml
environment:
  ALLOW_REGISTRATION: "false"
```

The first registered user is always permitted even with `ALLOW_REGISTRATION=false`, so this setting is safe to use from day one.

## Session cookies

Dashboard logins produce a session cookie. The `Secure` flag defaults to on when TLS is enabled (the production default); set `SECURE_COOKIES=true` explicitly when TLS terminates at a reverse proxy. Plain HTTP is development-only and requires explicit flags (`TLS_ENABLED=0` and `DEVICESDK_ALLOW_PLAINTEXT=1`). See the [self-hosting guide](/guides/self-hosting/) for TLS and reverse proxy setup.

## API tokens

API tokens (created in the dashboard's **Tokens** page) are long-lived credentials for programmatic access. They are stored as HMAC-SHA-256 hashes keyed with a server-side secret (`API_TOKEN_SECRET`). The raw token is shown once at creation time.

**Scoping:** Every API token carries explicit scopes - `read`, `write`, `hardware` and/or `admin` - enforced by route (see [Authentication and token scopes](/concepts/auth/)). `write` executes scripts on your devices; `hardware` sends physical commands and OTA offers; `admin` deletes resources, manages tokens, creates backups and manages OTA/TLS keys. OAuth grants only `read`/`write`/`hardware` and can never grant `admin`.

**Revocation:** Tokens can be revoked individually in the dashboard's Tokens page or with `DELETE /v1/tokens/:id`. Revocation takes effect immediately.

**Rotation:** If you suspect a token is compromised, revoke it and create a new one with the minimum scope needed. Rotating `API_TOKEN_SECRET` invalidates every existing token hash - use this only if you believe the secret itself is compromised.

## CLI tokens and device tokens

`devicesdk login` issues access/refresh credentials stored in `~/.devicesdk/credentials.json`; CLI tokens carry the `admin` scope because they act for the local machine's user. Every firmware download also mints a per-device credential with the `device` scope, bound to that one project/device WebSocket; rotating or revoking it (`POST/DELETE .../devices/:deviceId/token`) cuts the live device connection and requires reflashing the device with a new firmware download.

## Script trust model

> **Important:** Deployed device scripts run **with full server privileges**.

Each device script runs in its own thread of the server process. That protects the server from mistakes, not from malicious code: a script that loops forever or calls `process.exit()` only stops its own thread, but it has the same file system and network access as the server.

**What this means in practice:**
- A script can read files from `DATA_DIR`, make outbound network requests, or interact with the host system.
- There is **no sandbox** or container isolation between user scripts and the server.
- Memory is shared by the whole process: a script that keeps allocating can still make the server run out of it.
- This is intentional for a self-hosted, user-owned stack: you control both the server and the scripts you deploy.

**Trust model:**
- The server trusts all deployed scripts fully. Review scripts before deploying them.
- Only give dashboard access to people you trust to run arbitrary code on your server.
- If you need to run scripts from an untrusted source, use a separate DeviceSDK instance.

This design matches how other self-hosted automation platforms (Home Assistant, Node-RED) work: the server trusts the operator, and the operator is responsible for the scripts they run.

## `ALLOW_REGISTRATION` and multi-user scenarios

DeviceSDK is designed for single-user or small trusted-group deployments. If you share your server with family or teammates:

- All accounts have equal access - any user can see and modify all devices and scripts.
- Consider giving each user their own server instance if you need isolation.
- Keep `ALLOW_REGISTRATION=false` after provisioning accounts to prevent unauthorized sign-ups.

## TLS, OTA trust and backups

Production servers serve HTTPS/WSS directly with a generated self-signed CA in
`DATA_DIR/tls/`; devices pin that CA from their signed trust store and there is
no plaintext fallback. Public clients (browsers, CLI, MCP hosts) must trust the
CA (`DATA_DIR/tls/ca.pem` / `NODE_EXTRA_CA_CERTS`) or use a reverse proxy with a
publicly trusted certificate (`TLS_PINNED_CA_FILE` points the device trust at
the operator CA). Certificate dates are ignored on devices (no RTC/SNTP), so
rotation - not revocation - replaces a compromised leaf or CA.

OTA firmware images are signed with ECDSA P-256 keys generated on the server
(`.ota-signing-key`, `.ota-signing-key.standby`, mode 0600). The standby key can
be exported once, encrypted with a passphrase; private keys are never returned
by an API or MCP tool. Backup archives include the OTA signing keys, TLS material
and the device/token secret, and are refused unencrypted once OTA keys exist
(`passphrase_required`): store them encrypted, mode 0600, and keep the
passphrase separate from the archive. See [OTA signing and trust keys](/guides/ota-signing/).

## Transport security checklist

- [ ] Built-in TLS is enabled (default) and clients trust `DATA_DIR/tls/ca.pem`, or a reverse proxy terminates TLS with `TLS_ENABLED=0`, `DEVICESDK_ALLOW_PLAINTEXT=1`, `TLS_PINNED_CA_FILE` and `TRUST_PROXY=true`.
- [ ] `SECURE_COOKIES=true` (the default with TLS).
- [ ] `ALLOW_REGISTRATION=false` after first account creation.
- [ ] API tokens use the minimum scope (`read`/`write`/`hardware`/`admin`); `admin` is limited to operators/agents that need backups, OTA signing or token management.
- [ ] `DATA_DIR` volume and backups are protected with filesystem permissions 0600/0700 and encrypted copies leave the host.
- [ ] `DATA_DIR/tls/` and `.ota-signing-key*` private files stay mode 0600 and are never committed.
- [ ] API tokens and CLI credentials are not committed to version control.

## Reporting vulnerabilities

Report security issues to **security@devicesdk.com**. See [SECURITY.md](https://github.com/device-sdk/devicesdk/blob/main/SECURITY.md) for the full policy.
