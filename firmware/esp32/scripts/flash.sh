#!/usr/bin/env bash
# Guarded flashing entry point. Refuses `app-flash`-style direct writes and
# routes the supported flows through `esp32dev` (which enforces the sidecar and
# partition-table checks from plans/017):
#
#   flash.sh merged <artefacto-client.bin> [--change-layout]
#   flash.sh app    <artefacto-app.bin>      # preserva NVS/piso, repoe otadata
#   flash.sh reset-otadata
#   flash.sh ota-state
#
# `idf.py app-flash` / `idf.py flash` are refused: they ignore the device
# partition table, can pair a stale otadata with a new app and wipe NVS/piso
# depending on the layout. See plans/017 ("Escrita da flash").
set -euo pipefail
ESP32DEV="${ESP32DEV:-/srv/dev/esp32-devkit/esp32dev}"

usage() { sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; }

case "${1:-}" in
  merged)
    [ $# -ge 2 ] || { usage >&2; exit 64; }
    shift
    exec "$ESP32DEV" flash-merged "$@"
    ;;
  app)
    [ $# -eq 2 ] || { usage >&2; exit 64; }
    exec "$ESP32DEV" flash-app "$2"
    ;;
  reset-otadata) exec "$ESP32DEV" reset-otadata ;;
  ota-state)     exec "$ESP32DEV" ota-state ;;
  app-flash|flash|idf-app-flash|idf-flash)
    echo "flash.sh: recusado '$1' — use 'merged' ou 'app' (plans/017)" >&2
    exit 64
    ;;
  *) usage >&2; exit 64 ;;
esac
