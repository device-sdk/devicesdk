#!/usr/bin/env python3
"""Print one field of an artifact sidecar; exit 1 with a clean message."""
import json
import sys

try:
    with open(sys.argv[1], "r", encoding="utf-8") as fh:
        data = json.load(fh)
except Exception as exc:  # noqa: BLE001 - report, never traceback
    print(f"sidecar ilegivel ({exc.__class__.__name__}): {sys.argv[1]}", file=sys.stderr)
    raise SystemExit(1)
if sys.argv[2] not in data:
    print(
        f"sidecar sem o campo '{sys.argv[2]}': {sys.argv[1]} "
        "(artefacto de um build antigo? gere de novo com scripts/build-variants.sh)",
        file=sys.stderr,
    )
    raise SystemExit(1)
print(data[sys.argv[2]])
