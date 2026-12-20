---
"@devicesdk/firmware-esp32": major
"@devicesdk/firmware-pico": major
"@devicesdk/server": major
"@devicesdk/cli": major
"@devicesdk/docs": patch
---

Pinned-CA TLS and WSS by default (P4 of plans/017).

- Server: minimal zero-dependency X.509 builder with active/standby ECDSA
  P-256 CAs, cross-signed standby, rotatable 90-day leaf and SANs from the
  configured hostname/.local/real interface IPs plus loopback (Docker/bridge
  excluded). The listener serves leaf+active CA (the standby/cross stay on disk
  for rotation; the C61 measured ~2 KB more free heap than the 4-cert chain);
  rotation compares the
  in-memory leaf, serializes material generation and falls back to the previous
  leaf if the rebind fails and closes active WS (they reconnect). `Bun.serve`
  listens with TLS; a corrupt trust document or failed CA trust update logs and
  keeps serving, with OTA/ESP32 downloads returning 503; an operator CA can be
  replaced without exceeding the 3 slots. Production requires WSS; plaintext needs the
  explicit `DEVICESDK_ALLOW_PLAINTEXT=1` development flag. `TLS_PINNED_CA_FILE`
  supports an operator CA/proxy. Only `tls/` private files are 0600 and in the
  encrypted backup.
- Trust/download: active+standby CA DERs enter the signed trust_update (new
  trust_seq for existing P2 data) and USB downloads patch both CA slots. Pico
  downloads reject legacy UF2 images without the CA slots with an actionable
  error (no compatibility path), and markers split across a UF2 payload
  boundary are still found.
- ESP32: pinned CA PEM from the trust store, `cert_pem`/`cert_len`,
  `skip_cert_common_name_check=false`, public crt bundle removed; no automatic
  `wss`→`ws`; certificate dates ignored (no RTC/SNTP) and no revocation.
- Pico: Google GTS root removed; two placeholder CA PEMs (with an operator
  pin: operator + server active CA; without: active + standby), hostname/SNI
  kept and plaintext behind `PICO_ALLOW_PLAINTEXT`; legacy/oversized CA errors
  return an actionable 400. Changing `TLS_PINNED_CA_FILE` replaces the old
  operator CA, so installed devices keep their old pin until reflashed.
- CLI `devicesdk tls status|fingerprint` verifies the chain against the
  presented self-signed CA before any authenticated request, then pins the CA
  fingerprint (not the leaf) in `known_hosts.json`; a leaf rotation keeps the
  pin, a different CA or a leaf-only server is refused. Standby CA confirm keeps
  the P2 error codes and disk errors map to 500.
- **BREAKING / migration:** firmware now refuses `ws://` on a `host:port`
  unless built with `CONFIG_DEVICESDK_ALLOW_PLAINTEXT`; previously flashed
  LAN devices must be reflashed with the new image and the server CA. Servers
  behind a TLS proxy must set `TLS_ENABLED=0`,
  `DEVICESDK_ALLOW_PLAINTEXT=1`, `TLS_PINNED_CA_FILE` and `TRUST_PROXY=1`.
  `ENV=local` servers without `TLS_ENABLED=1` now require
  `DEVICESDK_ALLOW_PLAINTEXT=1`; sessions/cookies are no longer Secure on
  plaintext. Server backups now include `tls/` and need a passphrase when
  signing keys exist. Old release binaries cannot be attested/signed.
- Tests: X.509 chain/SAN/openssl verification, host mbedTLS chain and shared
  OTA vectors, three target builds, a real CLI-vs-server TLS e2e (pin, wrong
  CA, leaf rotation), and a C61 wss handshake with the leaf+CA chain, wrong-CA
  refusal and a 20+ minute soak. Heap thresholds are Kconfig per target
  (C61 measured; ESP32/C3 defaults still to measure) and a low-heap device
  degrades to retrying instead of rebooting forever.
