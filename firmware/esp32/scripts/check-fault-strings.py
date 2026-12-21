#!/usr/bin/env python3
"""Fail when a client image contains test-only FAULT_INJECT strings (pure Python)."""
import sys
from pathlib import Path

path = Path(sys.argv[1])
data = path.read_bytes()
needles = (
    b"FAULT_INJECT",
    b"CONFIG_DEVICESDK_FAULT_INJECT",
    b"DEVICESDK_FAULT_INJECT",
)
hits = [needle.decode("ascii") for needle in needles if needle in data]
if hits:
    print(
        f"{path}: test-only fault-injection strings found in release/CI image: "
        + ", ".join(hits),
        file=sys.stderr,
    )
    sys.exit(1)
