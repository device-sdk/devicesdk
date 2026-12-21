#!/usr/bin/env python3
"""Fail when a client image still contains test-only FAULT_INJECT strings."""
import subprocess
import sys
from pathlib import Path

path = Path(sys.argv[1])
result = subprocess.run(["strings", str(path)], capture_output=True, text=True)
if result.returncode != 0:
    sys.exit(f"strings failed for {path}: {result.stderr.strip()}")
lines = [line for line in result.stdout.splitlines() if "FAULT_INJECT" in line]
if lines:
    print(
        f"{path}: test-only FAULT_INJECT strings found in release/CI image:",
        file=sys.stderr,
    )
    for line in lines[:10]:
        print(f"  - {line}", file=sys.stderr)
    sys.exit(1)
