# Artifact validation without publishing

`firmware/scripts/validate-artifacts.py` is a reusable check for a DeviceSDK
checkout. It builds (or validates already-built) firmware and package artifacts
and verifies everything that can be checked locally, without publishing a
release, tag, npm package or attestation.

## Running it

```bash
# Full local run: export ESP-IDF 5.5.1 and provide the Pico toolchain +
# PICO_SDK_PATH, then run from the repository root:
python3 firmware/scripts/validate-artifacts.py --work-dir /path/on/a/disk

# Validate existing artifacts only (no compilers):
python3 firmware/scripts/validate-artifacts.py --skip-build \
  --esp-dist firmware/esp32/dist --pico-dist firmware/pico/dist

# Skip parts not available in a given environment:
python3 firmware/scripts/validate-artifacts.py --skip-pico --skip-packages
```

Useful options:

- `--help` — full usage.
- `--json` — emit one JSON object with every check (`area`, `name`, `status`,
  `detail`) and a summary; exit code `0` only when no check failed.
- `--skip-build` — do not compile firmware; validate the existing
  `firmware/esp32/dist` / `firmware/pico/dist` directories (or the paths given
  by `--esp-dist` / `--pico-dist`).
- `--esp-dist DIR`, `--pico-dist DIR` — validate artifacts from another
  directory (for example a CI artifacts download).
- `--skip-esp`, `--skip-pico`, `--skip-packages`, `--skip-signing`,
  `--skip-gtest`, `--skip-server-tests` — opt out of individual stages.
- `--work-dir DIR`, `--keep-work` — choose where the temporary directory
  (ephemeral key, gtests, package install) goes, and optionally keep it. Use a
  disk-backed directory, not a small tmpfs.

Prerequisites for a full run:

- Python 3.11+, git with repository tags fetched (`fetch-depth: 0` in CI).
- ESP-IDF **5.5.1** exported for the ESP32 build (`idf.py`, `esptool.py`).
- For the Pico build: `arm-none-eabi-gcc`, `cmake`, `ninja`, and
  `PICO_SDK_PATH` pointing at pico-sdk **2.3.0** (the CI pin).
- For signing/attestation checks: Bun and the workspace dependencies
  (`pnpm install --frozen-lockfile`); cmake/ninja for the host gtest build.
- For package checks: Node 22+, pnpm 9.15.4 and installed workspace
  dependencies. A pnpm store can be reused for the offline install.

The script **refuses to run** when `NODE_AUTH_TOKEN` or `NPM_TOKEN` is defined
in the environment, even if empty (`--json` reports the error and exit code is
`2`). That guard covers environment variables only; a token in `~/.npmrc` is
not inspected. The package-install subprocess disables the user npmrc
(`NPM_CONFIG_USERCONFIG=/dev/null`, `npm_config_userconfig=/dev/null`) so pnpm
does not read it. It contains no publish, release, tag or deploy path.

## What it covers

### ESP32 targets and flash layouts

- Builds `esp32-4mb`, `esp32c3-4mb` and `esp32c61-8mb` with
  `firmware/esp32/scripts/build-variants.sh`, which runs the per-variant
  `check-sdkconfig.py` guard (no secure boot, flash encryption or eFuse
  anti-rollback; pinned-CA TLS; stack/heap settings).
- Parses `partitions-4mb-ota.csv` and `partitions-8mb-ota.csv` and compares
  them byte-for-byte with the partition table embedded at `0x8000` in every
  merged image (including its MD5 record). Verifies no overlaps, all
  partitions inside flash, the exact 4 MB and 8 MB A/B layouts, app offset
  `0x20000` and slot size `0x1E0000` / `0x300000`.
- Reads `esp_app_desc_t` from each binary, checks the image magic and that the
  version equals `<package.json version>+<10-digit BUILD_SEQ>` (pre-releases
  keep the package version).
- Enforces the 90% slot gate for every target and reports the exact app
  size/percentage.
- Validates every sidecar JSON (`<label>.json`, `<label>-client.bin.json`,
  and `<label>-app.bin.json` for the app): exact keys, target, flash
  size, layout, app offset, kind (`merged`/`app`), `slot_bytes`, and
  `table_sha256` equal to SHA-256 of the partition table in the image. The
  standalone app must equal the app region embedded in the merged image.
- Checks `DEVICESDK_UNPATCHED_IMG`, the `TRUST_BLOCK` prefix and all six
  credential placeholders occur **exactly once** in every relevant image; the
  `TRUST_BLOCK` must be the pristine zero-tail placeholder (invalid CRC).
- Runs `firmware/scripts/check_build_seq.py` against the release tags and
  compares the binary version suffix with `firmware/BUILD_SEQ`.

### Workflow / asset / checksum integration

- Compares the 12 firmware assets built in `dist/` with both the upload list
  and the publish `assets=()` list in `.github/workflows/firmware-esp32.yml`.
- Requires the ESP32 workflow to use GitHub-hosted runners (no `self-hosted`).
- Verifies `SHA256SUMS` includes exactly the 11 `.bin`/`.json` files (it does
  not include itself), matches every digest and passes `sha256sum -c`.
- Parses `.github/workflows/firmware-esp32.yml` and `firmware-pico.yml` and
  fails if a job with `contents: write`, `attestations: write` or `id-token:
  write` can run without a `github.ref == 'refs/heads/main'` guard. This
  covers job-level permissions, workflow-level permissions inherited by a job,
  and `permissions: write-all`. `contents: write` jobs need the job-level
  guard; jobs carrying OIDC or attestation permissions need either the job
  guard or a guarded `actions/attest-build-provenance` step, and every
  attestation step must be guarded.
- The main-ref guard only counts as an exact top-level conjunct of an `&&`
  conjunction. A guard behind `||`, under `!(...)`, expressed with `!=`, or
  otherwise not a top-level term is rejected. The YAML parser (stdlib only,
  no PyYAML) also rejects YAML anchors (`&`), aliases (`*`) and merge keys
  (`<<`) in values instead of misreading them.
- `publish-release` is restricted to `github.ref == 'refs/heads/main'`.
  Manual `workflow_dispatch` additionally requires the boolean `publish`
  input, which defaults to `false`; pushes to `main` publish as before when
  `needs-release.publish == 'true'`. The separate host `attest` job (and its
  `attest-build-provenance` step) is also restricted to `refs/heads/main` and
  non-PR events. On a manual `workflow_dispatch` from `main`, that job still
  runs even when `publish` is `false`; it only attests the built binaries and
  is harmless because no release is created or uploaded. The guard validator
  requires ESP32 `publish-release` to depend on `build`, `validate-artifacts`,
  `attest` and `needs-release`, so publishing cannot bypass validation or
  attestation.
- Before adding `environment: release` to the publish jobs, the repository
  owner must create a GitHub environment named `release` with required
  reviewers (the checker does not create environments or change repo
  settings). A missing environment is auto-created by GitHub without
  protection, so the workflows do not reference it yet; the explicit dispatch
  input plus the ref guard is the temporary equivalent. Setup steps for the
  repository owner:
  1. Open the repository **Settings > Environments** and choose **New
     environment**, naming it `release`.
  2. Enable **Required reviewers** and add the reviewer(s) (optionally
     checking **Prevent self-review**).
  3. Under **Deployment branches**, select **Selected branches** and allow
     only `main`.
  4. Then add `environment: release` to `publish-release` in both firmware
     workflows so publishing waits for approval.
- In `firmware-pico.yml` the emulator tests are a job of their own, so that no npm package runs
  where the release files are made. `validate-artifacts` depends on it. The `attest` job runs
  on `main` only, for a version without a release or a `workflow_dispatch`.
- Both firmware workflows are path-filtered to `firmware/esp32/**` or
  `firmware/pico/**` plus `firmware/scripts/**` (and the ESP32 workflow file
  itself). Changes under `packages/*` do not trigger them, so package
  validation only runs on those paths (or a manual dispatch).
- `firmware-esp32.yml` runs on GitHub-hosted `ubuntu-latest`; its ESP-IDF build
  jobs use the official `espressif/idf:v5.5.1` container, pinned by digest. To
  save hosted minutes, PRs run only one representative target (`esp32c61-8mb`
  via `build-quick`), non-release main pushes run only tests, and the full
  three-target build plus `validate-artifacts` runs only for pending releases or
  a `workflow_dispatch`. A separate host `attest` job (no container, main ref
  only) downloads the uploaded artifact, checks SHA256SUMS and attests the four
  signable binaries. `publish-release` must depend on `build`,
  `validate-artifacts`, `attest` and `needs-release`, and re-checks
  SHA256SUMS before uploading; the guard validator enforces this dependency.
  Run a manual full build without publishing via
  `gh workflow run firmware-esp32.yml --ref main -f publish=false`.

### Pico

- Builds both boards with `firmware/pico/scripts/build-boards.sh` when the toolchain and
  `PICO_SDK_PATH` are present, or validates files supplied with `--pico-dist` / existing
  `dist/`. The checks are in `firmware/scripts/pico_artifacts.py`.
- Requires exactly 9 files: the two `devicesdk-<type>-client.uf2`, the two `<type>-app.bin`,
  a sidecar `<file>.json` for each, and `SHA256SUMS`. The lists of the upload and publish steps
  in `firmware-pico.yml` must be the same, and the `attest` job must have the two `app.bin`.
- Requires GitHub-hosted runners, and `publish-release` to depend on `build`,
  `validate-artifacts`, `attest` and `needs-release`, like the ESP32 workflow.
- Runs `check_build_seq.py` for the Pico version. Both firmware families share `BUILD_SEQ`.
- Parses every 512-byte UF2 block: magic numbers, familyID flag and value (RP2040
  `0xe48bff56`, RP2350 ARM Secure `0xe48bff59`), block numbers, payload size, aligned and
  contiguous addresses from `0x10000000`, flash bounds. The Pico 2 W UF2 must start with the
  single RP2350-E10 block (`0xe48bff57`, address `0x10ffff00`).
- Checks the flash image in the UF2: a bootloader of at most 32 KB, a boot state that is all
  `0xFF`, and a slot A that is equal to slot A in `<type>-app.bin`.
- Checks `<type>-app.bin`: header, version with `BUILD_SEQ`, a stack in RAM and a reset handler
  inside its own slot for both images, and at most 90% of a slot.
- Finds the `PICO-CA0` / `PICO-CA1` markers and every settings placeholder exactly once in the
  UF2 image and in each slot of `<type>-app.bin`, with two empty 2048-byte CA slots next to
  each other. So the update file has no settings of anybody.

### OTA signing and attestation (local part only)

- Creates an ephemeral P-256 signing key pair in a temporary `0700` directory
  with `0600` private key files via the server's `otaKeys` code, signs a
  canonical `ota_manifest` and verifies it with the server's WebCrypto helper.
  Tampered manifests and signatures from the wrong key are rejected.
- Verifies the shared vectors in
  `firmware/esp32/test/vectors/ota_signing_vectors.json` (canonical form,
  `key_id`, manifest and trust-update signatures, tamper/type swap rejection).
- Builds and runs the ESP32 host gtest suite (`run_tests` and
  `run_tests_addressable`), which verifies the same vectors with mbedTLS as
  linked by the firmware (skip with `--skip-gtest`).
- Runs server tests for `otaSigning`, `trustBlock`, Pico trust patching and the
  OTA e2e suite (skip with `--skip-server-tests`). These cover the test-only
  attestation/error hooks.
- Explicitly checks that `NODE_ENV=production` ignores
  `DEVICESDK_OTA_ATTESTATION_CMD` (still asks GitHub, with the pinned workflow
  and `refs/heads/main`), fails closed with `attestation_failed` when no
  attestation matches, and with `attestation_unavailable` when GitHub is
  unreachable. In `NODE_ENV=test`, the override works, failures propagate and the
  timeout kills a hung verifier. The corrupt-download hook is covered by the
  server e2e test (only active in `NODE_ENV=test`).

### Publishable packages (no publish)

- Discovers every workspace package with `"private": false` (currently
  `@devicesdk/core` and `@devicesdk/cli`), builds them and their workspace
  dependencies, and runs `pnpm pack` into a temporary directory.
- Inspects each tarball: required `dist` files and every `@devicesdk/core`
  `exports` target exist; `@devicesdk/core` has no dependencies (no workerd).
- Installs the tarballs into a clean temporary project with pnpm
  `overrides` forcing internal dependencies to the packed tarballs (so the
  CLI tests the local core, not a published registry version with the same
  version number). The install tries `--offline` from the configured store and
  falls back to a registry resolve if the store lacks metadata (best-effort;
  the fallback may use the network, with publish-token env vars stripped and
  the user npmrc disabled). It then runs the installed `devicesdk --help` /
  `devicesdk --version` under Node and imports `@devicesdk/core`, `/engine`,
  `/harness`, `/backup`, `/engine/testing`, `/i2c`, `/nextion`,
  `/devices/pico` and `/devices/esp32` under plain Node.
- Note: the published `@devicesdk/core@1.6.0` on npm may not export
  `./backup`; this check validates the local packed tarballs, not the
  published registry package.
- Never calls `npm publish`, `pnpm publish`, `gh release create`, tags or
  release workflows.

## What it does NOT cover

- **No physical hardware:** no radio, USB flash, real peripherals, bootloader
  panic/WDT rollback, physical power loss or Pico TLS on a board. See the
  [Support Matrix](https://docs.devicesdk.com/hardware/support-matrix/) for what
  has been validated on hardware.
- **No real publication:** no npm publish, GitHub Release, tag or deploy path
  exists in the script; it also refuses to start with npm publish tokens set.
- **No real attestation:** it does not verify a GitHub build attestation against
  GitHub's service. Real signing with `gh attestation verify` requires network,
  the real release and repository permissions; the script verifies the
  fail-closed and test-mode behavior locally instead.
- **No long soak or fleet/rollout test:** soak, forced rollback timing and real
  OTA install are hardware-dependent and are recorded separately.
- **Pico without a local toolchain:** the script cannot compile Pico firmware
  without `arm-none-eabi-gcc` and pico-sdk 2.3.0 in `PICO_SDK_PATH`. In that
  case it can only validate files produced by CI (or skip Pico with
  `--skip-pico`); Pico hardware behavior remains untested.
- **No publish dry-run:** package metadata is validated through `pnpm pack` and
  a clean install; the script deliberately has no publish command at all.
