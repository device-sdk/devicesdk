#!/usr/bin/env python3
"""Validate firmware/BUILD_SEQ and the monotonic release gate.

Usage: check_build_seq.py <BUILD_SEQ file> [previous value]

The firmware version is MAJOR.MINOR.PATCH+SSSSSSSSSS. CI passes the BUILD_SEQ
value from the last firmware-esp32@v* tag as the second argument; the current
value must be strictly greater (plans/017 D3).
"""
import sys

path = sys.argv[1]
previous = int(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2] else 0

with open(path, "r", encoding="utf-8") as fh:
    raw = fh.read().strip()

if not raw.isdigit():
    sys.exit(f"BUILD_SEQ must contain only decimal digits, got {raw!r}")
value = int(raw)
if value < 1 or value > 0xFFFFFFFF:
    sys.exit(f"BUILD_SEQ {value} is outside 1..4294967295")
if value <= previous:
    sys.exit(f"BUILD_SEQ {value} did not advance past the last release ({previous})")

print(f"BUILD_SEQ {value} is valid (previous release: {previous})")
