#!/usr/bin/env bash
# Builds the firmware for both boards into dist/, with sidecars and checksums.
# CI and local builds use this script. Arguments go to CMake, for example
# -DDEVICESDK_BOOT_TESTS=ON. The build directories are build/pico_w and
# build/pico2_w.
set -euo pipefail
cd "$(dirname "$0")/.."

rm -rf build dist
mkdir -p dist

build_board() {
  local board="$1" type="$2"
  shift 2
  DEVICESDK_BOARD="$board" cmake -S . -B "build/$board" -G Ninja "$@"
  ninja -C "build/$board"
  cp "build/$board/devicesdk-client.uf2" "dist/devicesdk-$type-client.uf2"
  cp "build/$board/devicesdk-app.bin" "dist/$type-app.bin"
  python3 ../scripts/pico_app_image.py sidecar --target "$type" --kind merged \
    > "dist/devicesdk-$type-client.uf2.json"
  python3 ../scripts/pico_app_image.py sidecar --target "$type" --kind app \
    > "dist/$type-app.bin.json"
}

build_board pico_w pico-w "$@"
build_board pico2_w pico2-w "$@"

(cd dist && sha256sum ./*.uf2 ./*.bin ./*.json > SHA256SUMS)
cat dist/SHA256SUMS
