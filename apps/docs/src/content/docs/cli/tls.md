---
title: devicesdk tls
description: "Check the server's certificate and CA fingerprint with devicesdk tls status and fingerprint, and export the standby CA key"
sidebar:
  order: 999
---

`devicesdk tls` shows the TLS identity of your server and exports the standby key of its certificate authority (CA). Your devices only trust that CA. See [TLS with a pinned CA](/guides/self-hosting/#tls-with-a-pinned-ca).

> These commands don't create trust. First copy `ca.pem` from the server and set `NODE_EXTRA_CA_CERTS`, as in [Log in for the first time](/cli/login/#log-in-for-the-first-time).

`tls status`, `tls export-standby` and `tls confirm-standby` need the `admin` scope. Only the [owner of the server](/guides/security/#account-model) can export and confirm the standby key.

## `tls status`

```bash
devicesdk tls status
```

Shows whether TLS is on, the fingerprint of the CA, when the certificate expires, and the names and IPs it covers (SANs).

The first time, the CLI saves the fingerprint of the CA in `~/.devicesdk/known_hosts.json`. If the fingerprint is different later, the command fails. When you changed the CA on purpose, use `--insecure` to skip the comparison; otherwise, find out why it changed.

With `--json`, `data` has `tls` and `fingerprint`.

## `tls fingerprint`

```bash
devicesdk tls fingerprint
```

Prints the fingerprint of the CA, and saves and compares it like `tls status`. With `--json`, it is in `data.fingerprint`.

`tls status` without `--insecure` and `tls fingerprint` need an `https://` address. With `http://` they fail with `tls_required`, or with `tls_identity_unavailable` when there is no TLS at that address.

## `tls export-standby`

Save the private key of the standby CA in an encrypted file, to keep offline. Do it once:

```bash
devicesdk tls export-standby --passphrase-file ~/.tls-pass --out ./tls-standby.json
```

The passphrase needs at least 12 characters. The CLI checks that it can decrypt the file and tells the server, which then deletes its copy. Your file is then the only one. With `--json`, `data` has `keyId` and `path`.

## `tls confirm-standby`

Finish an export that was interrupted after the file was written:

```bash
devicesdk tls confirm-standby --file ./tls-standby.json --passphrase-file ~/.tls-pass
```

With `--json`, `data` has `keyId` and `confirmed`.

## Related

- [TLS errors](/cli/login/#tls-and-connection-errors) - what each error code means
- [CLI reference](/cli/)
