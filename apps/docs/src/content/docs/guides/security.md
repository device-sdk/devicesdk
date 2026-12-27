---
title: Security guide
description: What protects a DeviceSDK server and what does not - accounts without a server administrator, ALLOW_REGISTRATION, token scopes, scripts with full server access, device credentials, and a checklist
sidebar:
  order: 6
---

You run the server, so you decide who can reach it and what they can do. This page explains what an account, a token and a script can do, and ends with a [checklist](#checklist).

The most important rule: only give an account, or a token with the `write` scope, to someone you would let use the server computer itself.

## Account model

Accounts are local: an email address and a password, stored on your server. The password is stored as an argon2id hash. There is no external login service.

- **The oldest account owns the server.** Only the owner can create, list and download [backups](/guides/self-hosting/#backup-and-restore), which contain the data of all accounts, and export the [standby keys](/guides/ota-signing/). If you delete that account, the next oldest one becomes the owner.
- **Each account sees only its own projects**, and those that other people [share](/guides/sharing/) with it to view or to edit.
- **Every account can sign firmware releases**, because it needs that to update its devices. The server only signs what the DeviceSDK release workflow built.
- **Every account can deploy scripts, and [a script can do anything on the server](#script-trust-model).**

So separate accounts keep projects tidy, but they do not protect people from each other. Run one server for each group that must be separate.

## Closing sign-ups

`ALLOW_REGISTRATION` controls who can create an account:

- The first account can always be created, even with `ALLOW_REGISTRATION=false`. Until it exists, anyone who can reach the server can create it.
- After the first one, `ALLOW_REGISTRATION=false` closes sign-ups. The default is `true`, so set it:

```yaml
environment:
  ALLOW_REGISTRATION: "false"
```

You can set this before the first start. Create your account right after it, and only then open the server to other networks.

To add another person later, set it to `true`, let them sign up, and set it back.

## Script trust model

**A device script runs on the server with the full rights of the server process.** It can read and write the files of the server, including its keys, and use the network.

Each script has its own thread. This protects against mistakes, not against bad intent: a script that loops forever or calls `process.exit()` only stops itself. All scripts share the memory of the server, so one that keeps using more can still bring it down.

- Read a script before you deploy it, also when an AI agent wrote it.
- Test code that you do not trust on another server, without your data.

## Tokens

Programs use a token instead of a password. The dashboard shows an API token once, when you create it on the **API Tokens** page. The server only keeps a hash.

| Credential | What it can do | How to revoke it |
|---|---|---|
| Dashboard session | Everything, for 7 days | Sign out. A password change ends the other sessions. |
| CLI token, from `devicesdk login` | Everything | **API Tokens** page |
| API token | The scopes that you choose | **API Tokens** page |
| OAuth token of an MCP client | `read`, `write` and `hardware` at most, for 30 days | **API Tokens** page |
| Device credential, inside the firmware | Connect that one device | [Rotate it](/concepts/auth/#device-tokens), or flash the device again |

Give each program its own token with the fewest scopes that it needs:

- `read` - look at projects, devices, scripts, logs and values. The values of environment variables are never shown.
- `write` - also change things and deploy scripts. This means running code on your server.
- `hardware` - also send commands to devices, download firmware and start firmware updates.
- `admin` - everything, including deleting, tokens, webhooks and backups.

See [Authentication and token scopes](/concepts/auth/) for the details.

The CLI keeps its token in `~/.devicesdk/credentials.json`. Protect that file like a password.

If a token leaks, revoke it. It stops working at once. Changing `API_TOKEN_SECRET` invalidates everything at the same time, including the credentials of all devices, which you then have to flash again. Only do that if the secret itself leaked.

## What someone with your board can read

The Wi-Fi password and the device credential are in the flash memory of the board, not encrypted. Someone who takes the board can read them. The credential only lets them connect as that device. Rotate it, and change your Wi-Fi password.

## TLS, OTA trust and backups

- **HTTPS is on from the start**, with a CA that the server creates. Devices only accept a certificate from that CA and never fall back to an unencrypted connection. Devices have no clock, so they ignore the dates of a certificate. See [TLS with a pinned CA](/guides/self-hosting/#tls-with-a-pinned-ca).
- **Firmware updates over the network are signed** with a key that is only on your server. See [OTA signing](/guides/ota-signing/).
- **Backups contain all these keys** and the data of all accounts. The server refuses to create one without a passphrase. The exception is the backup made before a restore, `pre-restore-…`, which is not encrypted. See [Backup and restore](/guides/self-hosting/#backup-and-restore).

## From the internet

Prefer a VPN to reach the server from outside. If you publish it, use a [reverse proxy](/guides/self-hosting/#reverse-proxy-and-https) with a public certificate, or a tunnel, and do not open port 8080 to the internet.

The server limits login attempts for each client address (see [Rate limits](/concepts/rate-limits/)). It has no two-factor login, so use a long password, or put a login in front of it.

## Checklist

- [ ] Your account exists and `ALLOW_REGISTRATION` is `false`.
- [ ] Port 8080 is only open to your own network.
- [ ] Devices, computers and agents use `https://`, and trust the CA of the server.
- [ ] `TRUST_PROXY` is only on behind a proxy that replaces the `X-Forwarded-*` headers.
- [ ] Each program has its own token, and only backup or administration tools have `admin`.
- [ ] `DATA_DIR` is readable only by the user of the server.
- [ ] A copy of the backups is on another machine, and the passphrase is somewhere else.
- [ ] No token, password or `ca-key.pem` is in a git repository.

## Reporting vulnerabilities

Write to **security@devicesdk.com** and do not open a public issue. See [SECURITY.md](https://github.com/device-sdk/devicesdk/blob/main/SECURITY.md).
