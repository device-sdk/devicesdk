#!/usr/bin/env bash
# Guarded ESP32 flashing (plans/017). Repo-local: no private paths, and every
# write checks a sidecar (`<artifact>.json`) against the device before touching
# flash.
#
#   flash.sh flash-merged <artifact-client.bin> [--change-layout]
#   flash.sh flash-app    <artifact-app.bin>        # preserves NVS/OTA floor
#   flash.sh reset-otadata
#   flash.sh ota-state
#
# Never use `idf.py app-flash`/`idf.py flash`: they ignore the device partition
# table, can pair a stale otadata with a new app and (depending on the layout)
# wipe NVS. Use this script, or `esp32dev` which delegates to it.
#
# Environment:
#   FLASH_PORT (required unless FLASH_DRY_RUN=1), ESPTOOL (default esptool.py),
#   ESPTOOL_CHIP (default esp32c61), ESPTOOL_BAUD (default 921600),
#   FLASH_DRY_RUN=1 (print commands only). Test-only overrides:
#   FLASH_DEVICE_FLASH_BYTES/FLASH_DEVICE_TABLE_SHA replace the flash-id and
#   partition-table probes so the dry-run tests never touch a device.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ESPTOOL="${ESPTOOL:-esptool.py}"
CHIP="${ESPTOOL_CHIP:-esp32c61}"
BAUD="${ESPTOOL_BAUD:-921600}"
DRY_RUN="${FLASH_DRY_RUN:-0}"
PORT="${FLASH_PORT:-}"

usage() { sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; }
die() { echo "flash.sh: $*" >&2; exit 64; }

esptool_() {
  if [ "$DRY_RUN" = "1" ]; then
    echo "DRY-RUN esptool ${CHIP} $*" >&2
    return 0
  fi
  [ -n "$PORT" ] || die "FLASH_PORT nao definido (ou FLASH_DRY_RUN=1)"
  "$ESPTOOL" -p "$PORT" -c "$CHIP" -b "$BAUD" "$@"
}

sidecar_field() { # $1 json, $2 key
  local value
  value="$(python3 "$HERE/sidecar_field.py" "$1" "$2")" \
    || die "metadados invalidos em $1 (ver mensagem acima)"
  printf '%s' "$value"
}

device_flash_bytes() {
  if [ -n "${FLASH_DEVICE_FLASH_BYTES:-}" ]; then echo "$FLASH_DEVICE_FLASH_BYTES"; return; fi
  local out
  out="$(esptool_ flash-id 2>&1 || true)"
  case "$out" in
    *8MB*|*"8 MB"*) echo 8388608 ;;
    *4MB*|*"4 MB"*) echo 4194304 ;;
    *) echo 0 ;;
  esac
}

device_table_sha() {
  if [ -n "${FLASH_DEVICE_TABLE_SHA:-}" ]; then echo "$FLASH_DEVICE_TABLE_SHA"; return; fi
  local tmp out
  tmp="$(mktemp "${TMPDIR:-/tmp}/devtable.XXXXXX")"
  trap 'rm -f "$tmp"' RETURN
  esptool_ read-flash 0x8000 0xC00 "$tmp" >/dev/null 2>&1 || true
  [ -s "$tmp" ] || { echo ""; return; }
  sha256sum "$tmp" | awk '{print $1}'
}

cmd="${1:-}"
case "$cmd" in
  flash-merged)
    [ $# -ge 2 ] || { usage >&2; exit 64; }
    bin="$2"
    change_layout=0
    [ "${3:-}" = "--change-layout" ] && change_layout=1
    [ -f "$bin" ] || die "ficheiro nao existe: $bin"
    [ -f "$bin.json" ] || die "sidecar em falta: $bin.json (recuso gravar sem metadados)"
    side_kind="$(sidecar_field "$bin.json" kind)"
    [ "$side_kind" = "merged" ] || die "artefacto '$side_kind': flash-merged exige um merged image"
    side_flash="$(sidecar_field "$bin.json" flash_size)"
    side_layout="$(sidecar_field "$bin.json" layout)"
    side_table="$(sidecar_field "$bin.json" table_sha256)"
    detected="$(device_flash_bytes)"
    [ "${detected:-0}" -gt 0 ] || die "nao consegui detetar o tamanho da flash"
    [ "$side_flash" -le "$detected" ] || die "artefacto ($side_flash B) maior que a flash detetada ($detected B)"
    current_table="$(device_table_sha || true)"
    if [ "$current_table" != "$side_table" ]; then
      [ "$change_layout" -eq 1 ] || die "tabela de particoes diferente da do artefacto ($side_layout); use --change-layout (apaga a flash inteira, incluindo NVS)"
      echo "flash.sh: --change-layout: erase-flash completo antes de gravar" >&2
      esptool_ erase-flash
    fi
    esptool_ write-flash 0x0 "$bin"
    esptool_ verify-flash 0x0 "$bin"
    ;;
  flash-app)
    [ $# -ge 2 ] || { usage >&2; exit 64; }
    bin="$2"
    [ -f "$bin" ] || die "ficheiro nao existe: $bin"
    [ -f "$bin.json" ] || die "sidecar em falta: $bin.json"
    side_kind="$(sidecar_field "$bin.json" kind)"
    [ "$side_kind" = "app" ] || die "artefacto '$side_kind': flash-app exige uma app image"
    side_slot="$(sidecar_field "$bin.json" slot_bytes)"
    size_bytes="$(stat -c %s "$bin")"
    [ "$size_bytes" -le "$side_slot" ] || die "app ($size_bytes B) nao cabe no slot ($side_slot B)"
    side_offset="$(sidecar_field "$bin.json" app_offset)"
    side_offset="$(printf '0x%x' "$side_offset")"
    side_table="$(sidecar_field "$bin.json" table_sha256)"
    current_table="$(device_table_sha || true)"
    [ "$current_table" = "$side_table" ] || die "a tabela do device nao corresponde ao layout do artefacto; use flash-merged --change-layout"
    # Two separate writes ordered by address: the app must never boot with a
    # stale otadata from the previous image.
    [ -f "$HERE/ota_data_initial.bin" ] || die "ota_data_initial.bin em falta em scripts/"
    esptool_ write-flash "$side_offset" "$bin"
    esptool_ verify-flash "$side_offset" "$bin"
    esptool_ write-flash 0x11000 "$HERE/ota_data_initial.bin"
    esptool_ verify-flash 0x11000 "$HERE/ota_data_initial.bin"
    ;;
  reset-otadata)
    [ -f "$HERE/ota_data_initial.bin" ] || die "ota_data_initial.bin em falta em scripts/ (versionado, 8 KB de 0xFF)"
    [ "$(stat -c %s "$HERE/ota_data_initial.bin")" -eq 8192 ] || die "ota_data_initial.bin tem de ter 8192 bytes"
    esptool_ write-flash 0x11000 "$HERE/ota_data_initial.bin"
    esptool_ verify-flash 0x11000 "$HERE/ota_data_initial.bin"
    ;;
  ota-state)
    if [ "$DRY_RUN" = "1" ]; then
      echo "DRY-RUN ota-state (leitura de otadata 0x0/0x1000)" >&2
      exit 0
    fi
    [ -n "$PORT" ] || die "FLASH_PORT nao definido"
    python3 "$HERE/ota_state.py" "$ESPTOOL" "$PORT" "$CHIP" "$BAUD"
    ;;
  idf-app-flash|app-flash|flash)
    die "recusado '$cmd': use flash-merged, flash-app, reset-otadata ou ota-state (plans/017)"
    ;;
  *)
    usage >&2
    exit 64
    ;;
esac
