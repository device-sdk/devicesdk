---
title: devicesdk tls
description: Inspect the server TLS identity, verify and pin its CA, and manage the standby CA export
sidebar:
  order: 999
---

Production DeviceSDK servers serve HTTPS/WSS with a self-signed CA, and devices pin that CA (never the leaf). `devicesdk tls` verifies the chain before any authenticated request, records the CA fingerprint in `~/.devicesdk/known_hosts.json` (mode `0600`, TOFU) and manages the encrypted standby CA export. See [self-hosting → TLS with a pinned CA](/guides/self-hosting/#tls-with-a-pinned-ca).

`tls status` and `tls fingerprint` use trust-on-first-use against the CA presented by the peer; they are not a way to establish or confirm trust, and `tls status` sends your admin token after that check. Run them only from a machine that already trusts `DATA_DIR/tls/ca.pem`. Obtain that CA by copying it from the server over a channel you already trust (e.g. `scp`/SSH), and verify it by comparing `openssl x509 -in <DATA_DIR>/tls/ca.pem -noout -fingerprint -sha256` on the server with the same command on the received file.

`tls status` (without `--insecure`) and `tls fingerprint` need an `https://` URL for a server with TLS or an HTTPS reverse proxy. Against `http://` they return `tls_required` only when a probe confirms TLS on that host/port; a plain HTTP endpoint has no TLS identity to inspect and returns `tls_identity_unavailable` with the URL requirement, while an unreachable endpoint also returns `tls_identity_unavailable` without claiming anything about TLS. `tls status --insecure`, `tls export-standby` and `tls confirm-standby` keep their existing behavior over `http://`; when the endpoint actually speaks TLS, the shared transport classifier still reports `tls_required`.

All subcommands accept `--json` and emit the standard CLI envelope. Server routes are `admin`.

## `tls status`

Connect to the configured server, read the peer chain without trusting it, verify the leaf against the presented self-signed CA and pin the CA fingerprint before the authenticated status request:

```bash
devicesdk tls status
devicesdk tls status --json
```

The command prints whether TLS and plaintext are enabled, the leaf and CA fingerprints, leaf expiry and SANs, and whether an operator pinned CA is active. A different CA fingerprint on the same host:port fails with an error; `--insecure` skips only the pin check for a deliberate rotation. A leaf-only server (no presented CA) is refused.

## `tls fingerprint`

Verify the peer chain and print the CA fingerprint (and record the TOFU pin):

```bash
devicesdk tls fingerprint
devicesdk tls fingerprint --json
```

## `tls export-standby`

Export the standby CA private key once, encrypted with scrypt/AES-256-GCM (passphrase at least 12 characters):

```bash
devicesdk tls export-standby --passphrase-file ~/.tls-pass --out ./tls-standby.json
```

The file is written mode `0600`, checked locally by decrypting it, then confirmed to the server, which deletes its copy only after that proof. Keep it offline with the passphrase.

## `tls confirm-standby`

Confirm a standby CA export that was written locally but not yet acknowledged by the server:

```bash
devicesdk tls confirm-standby --file ./tls-standby.json --passphrase-file ~/.tls-pass
```

## Related

- [Self-hosting: TLS with a pinned CA](/guides/self-hosting/#tls-with-a-pinned-ca)
- [CLI command index](/cli/)
