# P4 TLS implementation notes

- Server TLS is built without new dependencies: WebCrypto P-256 keys plus a
  minimal DER/X.509 writer (`foundation/tlsCerts.ts`). Active CA (10 years),
  standby CA (10 years, self-signed) and a cross-signed standby CA are written
  under `DATA_DIR/tls/` (0700; private files 0600). A 90-day leaf is issued by
  the active CA and regenerated when SANs change or <30 days remain.
- SANs: configured hostname, `<MDNS_HOSTNAME>.local`, OS hostname and the real
  non-internal interface IPs. Interface names matching lo/docker/br-/veth/
  virbr are excluded. The C61 proved an IP-SAN `wss://` handshake against the
  local server, so ESP-IDF 5.5.1 accepts our IP SAN.
- Trust: P2's initial trust_update is extended with active+standby CA DERs at
  trust_seq 1 (new installs) or a new signed trust_update (existing P2 data).
  USB downloads patch both CA slots. CA rotation via trust_update remains P3.
- Firmware: `esp_websocket_client` gets `cert_pem`/`cert_len` from the trust
  store (PEM built in RAM), `skip_cert_common_name_check=false`, no public
  crt bundle; plaintext requires `CONFIG_DEVICESDK_ALLOW_PLAINTEXT`. Dates are
  ignored (`CONFIG_MBEDTLS_HAVE_TIME_DATE=n`); there is no revocation.
- Proxy mode: `TLS_ENABLED=0` behind an operator TLS terminator requires the
  explicit `DEVICESDK_ALLOW_PLAINTEXT=1`; `TLS_PINNED_CA_FILE` selects the
  operator CA placed in the trust block and CLI TOFU.
- Pico: two placeholder CA PEMs replace the Google GTS root; hostname/SNI is
  set, plaintext needs `PICO_ALLOW_PLAINTEXT`. Not hardware-tested (no Pico
  board on this host); compile is delegated to CI unless the Pico SDK is
  present.
- `devicesdk tls status|fingerprint` pins the CA fingerprint in
  `~/.devicesdk/known_hosts.json` (TOFU; `--insecure` only for deliberate
  rotation).
- Pending: client-certificate revocation is out of scope; CA/leaf rotation
  via `trust_update` is P3; Pico compile/hardware and a multi-CA cross-sign
  spike on real pico-sdk mbedTLS remain for CI/hardware.

## Measurements (C61 DevKitC, 8 MB)

- USB download patched trust_seq=1, two key slots and two CA slots; the device
  reported `ota_key_ids` 2 and `ca_ids` 2 and completed a `wss://` handshake
  with the IP-SAN certificate.
- Heap around the TLS/WS connect: free 43,580 -> 19,016 bytes; largest block
  40,960 -> 15,872 bytes (cost ~24.6 KB free, ~25.6 KB largest). The public
  certificate bundle was removed, reducing the app image by ~70 KB.
- Soak: 3 x 10 min monitor segments, 3 reconnects, 0 disconnects/crashes/panics.
- Wrong-CA image: TLS handshake refused with `Failed to verify peer certificate`.
- ESP32/C3 heap: not measured (only the C61 is attached). They use the same
  mbedTLS TLS stack and the same removed bundle; expect a similar ~25 KB
  transient cost, within the existing ~90 KB minimum free heap budget. Recheck
  on hardware before a fleet rollout.
- Pico: no arm-none-eabi toolchain/pico-sdk on this host; CA bundle/hostname
  changes were not compiled or hardware-tested here (CI covers compilation).
- Plaintext `ws://` was not used by the C61 even with `host:port`; the build has
  no `CONFIG_DEVICESDK_ALLOW_PLAINTEXT`.

## Deliberate limits

- The cross-signed standby CA is stored (`tls/ca-standby-cross.pem`) and tested,
  but not sent in the current TLS chain; it exists for the P3 rotation window.
- Bun's `Bun.serve` API exposes no explicit minimum TLS-version switch in this
  version; no version pin is claimed.
- No revocation: certificate dates are ignored by design and a compromised leaf
  is replaced by rotation, not a CRL.
- The Pico CA slots are patched by the server UF2 patcher; untested on Pico
  hardware (no board/toolchain here), compile is CI-only.

## Rotation and shared code

- CA validity is 10 years (expires around 2036), leaf 90 days. Rotate the CA
  with an explicit trust_update before expiry; there is no revocation.
- The TLS standby export/confirm duplicates the P2 OTA standby state machine
  on purpose: the P2 branch is frozen and must not be edited. TODO when P2 is
  unfrozen: extract `foundation/standbyExport.ts` and switch both callers.
- The P2 download 503 guard was moved inside the ESP32 branch in this P4
  branch (Pico/legacy downloads keep working); the P2 branch itself is untouched.

## Verification additions (review round 2)

- Pico C++: `ca_cert.h` uses separate C/C++ arrays; `ca_bundle.cpp` mounts
  both slots with a trailing NUL and len+1; `g++ -fsyntax-only` passed and the
  Pico host gtest (199 tests, incl. CaBundle) passed. Full Pico SDK build was
  not possible here (no arm-none-eabi toolchain/pico-sdk; no sudo installs).
- TLS listener rotation: Bun's `server.reload({tls})` was measured NOT to
  change the served certificate; the server now stops and restarts the
  listener on the same port. A test starts a listener, swaps certs and proves
  the served certificate fingerprint changes.
- HEAP guard thresholds are 32 KB free / 28 KB largest (above the measured
  ~24.6/25.6 KB TLS cost); a NVS counter caps reboots at three and the socket
  start is refused/retried after that. It also runs on reconnects.
- CA standby: two-step export with decrypted-PEM proof, TTL/attempts, marker
  before deletion, 409 when already exported; CA validity is 10 years (rotate
  before ~2036), leaf 90 days.
