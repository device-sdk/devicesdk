#!/usr/bin/env bash
# Build every supported target x flash-size variant and the release assets
# (merged image, app image for OTA-capable variants, sidecar, SHA256SUMS).
#
# Mirrors the CI matrix in .github/workflows/firmware-esp32.yml; run from
# firmware/esp32 with ESP-IDF exported (and IDF_TOOLS_PATH set when the tools
# live outside $HOME).
set -euo pipefail
cd "$(dirname "$0")/.."

rm -rf dist && mkdir -p dist

build_variant() {
  local target="$1" size="$2" bootloader_offset="$3"
  local app_offset="$4" slot_bytes="$5" esptool_size="$6"
  local label="$target-$size" layout="factory-$size"
  [ "$size" = "8mb" ] && layout="ota-$size"

  echo "== $label =="
  rm -rf build sdkconfig
  local defaults="sdkconfig.defaults"
  [ -f "sdkconfig.defaults.$target" ] && defaults="$defaults;sdkconfig.defaults.$target"
  defaults="$defaults;sdkconfig.defaults.$size"
  SDKCONFIG_DEFAULTS="$defaults" idf.py set-target "$target"
  idf.py build

  local app_bytes limit table_sha
  app_bytes=$(stat -c %s build/devicesdk-client.bin)
  # TRUST_BLOCK must occur exactly once: the download patcher refuses duplicate
  # candidates, and a missing block means USB provisioning silently stops.
  python3 - build/devicesdk-client.bin <<'PY'
import sys
from pathlib import Path
data = Path(sys.argv[1]).read_bytes()
count = data.count(b"TRST\x01\x00\x00\x00")
if count != 1:
    sys.exit(f"expected exactly one TRUST_BLOCK, found {count}")
PY
  # Double-check: no test-only fault injection string may survive in a
  # release/CI client binary, even if Kconfig drift slipped past set-target.
  python3 scripts/check-fault-strings.py build/devicesdk-client.bin

  limit=$(( slot_bytes * 90 / 100 ))
  if [ "$app_bytes" -gt "$limit" ]; then
    echo "$label: app $app_bytes B exceeds 90% of slot $slot_bytes B ($limit B)" >&2
    exit 1
  fi

  esptool.py --chip "$target" merge_bin \
    --flash_mode dio --flash_freq 40m --flash_size "$esptool_size" \
    -o "dist/$label-client.bin" \
    "$bootloader_offset" build/bootloader/bootloader.bin \
    0x8000 build/partition_table/partition-table.bin \
    "$app_offset" build/devicesdk-client.bin
  if [ "$size" = "8mb" ]; then
    cp build/devicesdk-client.bin "dist/$label-app.bin"
  fi

  table_sha=$(sha256sum build/partition_table/partition-table.bin | awk '{print $1}')
  local flash_size=4194304
  [ "$size" = "8mb" ] && flash_size=8388608
  # Sidecars: `kind` keeps merged and app-only artifacts apart (both start with
  # 0xE9) and `slot_bytes` lets the flasher bound-check the app.
  printf '{"target":"%s","flash_size":%d,"layout":"%s","app_offset":%d,"kind":"merged","slot_bytes":%d,"table_sha256":"%s"}\n' \
    "$target" "$flash_size" "$layout" "$(( app_offset ))" "$slot_bytes" "$table_sha" \
    > "dist/$label.json"
  # Guarded flashers look for <artifact>.json next to the binary.
  cp "dist/$label.json" "dist/$label-client.bin.json"
  if [ "$size" = "8mb" ]; then
    printf '{"target":"%s","flash_size":%d,"layout":"%s","app_offset":%d,"kind":"app","slot_bytes":%d,"table_sha256":"%s"}\n' \
      "$target" "$flash_size" "$layout" "$(( app_offset ))" "$slot_bytes" "$table_sha" \
      > "dist/$label-app.bin.json"
  fi

  python3 scripts/check-sdkconfig.py sdkconfig "$size"
  echo "$label: app $app_bytes B of $slot_bytes B ($(( app_bytes * 100 / slot_bytes ))%)"
}

build_variant esp32   4mb 0x1000 0x10000 0x1F0000 4MB
build_variant esp32c3 4mb 0x0    0x10000 0x1F0000 4MB
build_variant esp32c61 8mb 0x0   0x20000 0x300000 8MB

(cd dist && sha256sum ./*.bin ./*.json > SHA256SUMS)
cat dist/SHA256SUMS
