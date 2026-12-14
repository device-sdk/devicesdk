---
"@devicesdk/firmware-esp32": minor
"@devicesdk/firmware-pico": minor
"@devicesdk/server": minor
"@devicesdk/cli": minor
"@devicesdk/docs": patch
---

Pinned-CA TLS and WSS by default (P4 of plans/017).

- Server: minimal zero-dependency X.509 builder with active/standby ECDSA
  P-256 CAs, cross-signed standby, rotatable 90-day leaf and SANs from the
  configured hostname/.local/real interface IPs (no Docker/bridge/loopback).
  `Bun.serve` listens with TLS; production requires WSS, plaintext needs the
  explicit `DEVICESDK_ALLOW_PLAINTEXT=1` development flag. `TLS_PINNED_CA_FILE`
  supports an operator CA/proxy. Only `tls/` private files are 0600 and in the
  encrypted backup.
- Trust/download: active+standby CA DERs enter the signed trust_update (new
  trust_seq for existing P2 data) and USB downloads patch both CA slots.
- ESP32: pinned CA PEM from the trust store, `cert_pem`/`cert_len`,
  `skip_cert_common_name_check=false`, public crt bundle removed; no automatic
  `wss`→`ws`; certificate dates ignored (no RTC/SNTP) and no revocation.
- Pico: Google GTS root removed; two placeholder CA PEMs, hostname/SNI kept and
  plaintext behind `PICO_ALLOW_PLAINTEXT`.
- CLI `devicesdk tls status|fingerprint` with TOFU `known_hosts.json`.
- Tests: X.509 chain/SAN/openssl verification, host mbedTLS chain and shared
  OTA vectors, three target builds, and a C61 wss handshake with CA/ID-SAN plus
  a 30-minute soak.
