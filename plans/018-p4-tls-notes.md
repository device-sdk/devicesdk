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

- The TLS listener sends leaf + active CA only (measured chain reduction): on
  the C61 free heap after the handshake rose from 15,748/12,800 B
  (free/largest) with all four certificates to **17,844/16,384 B**, and a
  post-rotation reconnect measured 17,744/14,336 B. Standby/cross certificates
  stay on disk for a future CA rotation; ESP32/C3 are still unmeasured (use
  CONFIG_DEVICESDK_HEARTBEAT_INTERVAL_S over a soak). The CLI verifies the
  chain against the presented self-signed CA and pins that CA (not the leaf)
  before any authenticated request; a leaf-only server is refused.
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

- Pico C++: the inert slots are declared `extern` in `ca_cert.h` and defined
  once in `ca_cert.cpp` with `__attribute__((used))`; `ca_bundle.cpp` mounts
  both slots with a trailing NUL and len+1; `g++ -fsyntax-only` and the Pico
  host gtest (including CaBundle) cover the single-definition link. The UF2
  patcher searches markers over reconstructed addresses (a marker split at the
  256-byte payload boundary is found), validates both PEM lengths before
  writing, and refuses legacy UF2 assets without slots with an actionable 400. Full Pico SDK build was
  not possible here (no arm-none-eabi toolchain/pico-sdk; no sudo installs).
- TLS listener rotation: Bun's `server.reload({tls})` was measured NOT to
  change the served certificate; the server stops and restarts the listener on
  the same port with `stop(true)` (closes active WebSockets; measured: C61
  reconnected after a forced leaf change), comparing the **in-memory served
  leaf**, not the disk copy. `rotateTlsListener` unit-tests the no-op, success
  and EADDRINUSE fallback. `TLS_ROTATION_INTERVAL_MS` shortens the 12 h check
  for tests/soaks.
- HEAP guard thresholds are Kconfig per target: 32 KB free / 28 KB largest on
  the C61 (measured ~24.6/25.6 KB TLS cost), 24/20 KB defaults for ESP32/C3.
  A NVS counter caps restarts at three; after that the firmware **attempts TLS
  anyway in degraded mode** (warning + heap_low counter) instead of staying
  offline. Reconnects run the guard too. If `ws_client_start` returns false the
  websocket task retries in 5 s (or the client-task error path restarts the task
  after 2 s), so a failed start never permanently stops the device.
- ESP32/C3 heap is still unmeasured; measure with
  `CONFIG_DEVICESDK_HEARTBEAT_INTERVAL_S` enabled (logs free/min free/largest
  and task stack high-water marks) plus `heap_low`/reset logs over a TLS soak,
  then adjust `DEVICESDK_HEAP_MIN_FREE`/`_MIN_LARGEST` before a fleet rollout.
- Pico CA slots: with `TLS_PINNED_CA_FILE` the trust has 3 CAs but Pico has
  two slots, so downloads pick operator + server active CA (without a pin:
  active + standby). Changing the pin file replaces the operator slot in the
  trust document; installed ESP32 devices keep the old pinned CA until
  reflashed (and lose the old operator CA). Pico UF2 provisioning errors
  (legacy/markers, PEM size, pinned-CA validation) map to an actionable 400
  `uf2_ca_slots`.
- Listener rotation `stop(true)` was exercised against a real WSS device
  socket in an e2e test (socket closed, listener restarted with the new leaf,
  client reconnected).
- Startup trust: a corrupt trust document or a failed CA trust update now logs
  and keeps the server running; OTA/ESP32 downloads answer 503
  `ota_unavailable`, while Pico/UF2 downloads continue. With
  `TLS_PINNED_CA_FILE`, the trust document carries server active/standby plus
  one operator CA; changing the file replaces the previous operator slot
  instead of exceeding the 3-slot limit.
- CA standby confirm keeps the P2 codes (`mismatch`/`expired`/`locked`/
  `no_pending` -> 409, disk errors -> 500) and reconcile uses the server log.
- CA standby: two-step export with decrypted-PEM proof, TTL/attempts, marker
  before deletion, 409 when already exported; CA validity is 10 years (rotate
  before ~2036), leaf 90 days.
